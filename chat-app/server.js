const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const logger = require('./logger');
const { registerGroupRoutes, groupUnreadCount } = require('./groups');
const { readChatImage, dmStreak, addScore } = require('./chat-extras');

const {
  db,
  dataDir,
  RANKS,
  rankOf,
  verifyPassword,
  publicUser,
  createUser,
  hashPassword,
  createSignupRequest,
  listSignupRequests,
  signupRequest,
  deleteSignupRequest,
  grantCreatorBanners,
  blockSignup,
  blockAccount,
  signupBlock,
  setLastIp,
} = require('./db');

const app = express();
app.disable('x-powered-by');
// Pictures arrive as text, so the body limit is a little higher.
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Browser telemetry settings. The public key only sends telemetry, so the page
// may hold it; the server key stays in the environment.
app.get('/api/telemetry/config', (req, res) => {
  const ingestKey = process.env.PUBLIC_SUPERLOG_INGEST_KEY || '';
  if (!ingestKey) return res.json({});
  res.json({ ingestKey, environment: process.env.NODE_ENV || 'development' });
});

const PORT = Number(process.env.PORT || 3000);
const SESSION_TTL = 1000 * 60 * 60 * 24 * 30;
const CHANNELS = [
  { slug: 'public-lobby', name: '#public-lobby', topic: 'Say hello. Keep it friendly.' },
];
const CHANNEL_SLUGS = new Set(CHANNELS.map((c) => c.slug));
const ROLES = ['member', 'allseeingeye', 'moderator', 'admin', 'netanyahu', 'cocreator', 'creator'];
const ROLE_LABELS = { member: 'Member', allseeingeye: 'All Seeing Eye', moderator: 'Moderator', admin: 'Admin', netanyahu: 'Netanyahu access', cocreator: 'Co-Creator', creator: 'Creator' };

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function fail(status, error, extra = {}) {
  return { status, body: { error, ...extra } };
}

// Sessions use a bearer token, so they work inside the preview frame too.
function readBearer(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
}

function newSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    token,
    userId,
    now,
    now + SESSION_TTL
  );
  return token;
}

function audit(actor, action, target, detail) {
  db.prepare(
    'INSERT INTO audit (actor_id, actor_name, action, target_id, target_name, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(
    actor ? actor.id : null,
    actor ? actor.username : null,
    action,
    target ? target.id : null,
    target ? target.username : null,
    detail || null,
    Date.now()
  );
}

function latestAnnouncement() {
  return (
    db
      .prepare(
        'SELECT id, username, body, created_at FROM announcements ORDER BY id DESC LIMIT 1'
      )
      .get() || null
  );
}

// The network address a request came from. Fly puts the real one in the header.
function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = typeof forwarded === 'string' && forwarded ? forwarded.split(',')[0] : req.ip || '';
  return raw.trim();
}

function publicUserRows(rows) {
  return rows.map((u) => ({
    ...publicUser(u),
    activeMute: u.muted_until > Date.now(),
  }));
}

// ---------------------------------------------------------------------------
// presence: who is online, and what they are doing
// ---------------------------------------------------------------------------
// Kept in memory. A user counts as online for a minute after their last request.
const PRESENCE_WINDOW = 60 * 1000;
const presence = new Map();

// What one user may see about another. Staff see the truth; others see nothing
// when the person turned their activity off.
function presenceFor(viewer, target) {
  const entry = presence.get(target.id);
  const online = Boolean(entry && Date.now() - entry.seen <= PRESENCE_WINDOW);
  if (!online) return { online: false, activity: '', hidden: false };
  const own = viewer && viewer.id === target.id;
  const staff = viewer && rankOf(viewer.role) >= RANKS.moderator;
  const off = target.activity_visible === 0;
  if (off && !own && !staff) return { online: true, activity: '', hidden: true };
  return { online: true, activity: entry.activity || '', hidden: false };
}

function touchPresence(user, activity) {
  const prev = presence.get(user.id) || null;
  presence.set(user.id, {
    seen: Date.now(),
    activity: activity === undefined ? (prev ? prev.activity : '') : activity,
  });
}

app.use((req, res, next) => {
  req.user = null;
  const token = readBearer(req);
  if (token) {
    const session = db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);
    if (session && session.expires_at > Date.now()) {
      req.user = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user_id) || null;
    } else if (session) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    }
  }
  if (req.user) touchPresence(req.user);
  next();
});

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in first.' });
  if (req.user.banned) {
    return res.status(403).json({ error: 'Your account is banned.', banned: true });
  }
  next();
}

function requireRank(minimum) {
  const floor = RANKS[minimum];
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Sign in first.' });
    if (req.user.banned) {
      return res.status(403).json({ error: 'Your account is banned.', banned: true });
    }
    if (rankOf(req.user.role) < floor) {
      return res.status(403).json({ error: 'You do not have permission for this.' });
    }
    next();
  };
}

// The core rule: a user can only act on someone with a lower rank.
function canActOn(actor, target) {
  return rankOf(actor.role) > rankOf(target.role);
}

// One named account may also change the role of a Creator, so it can demote
// one. It never changes its own role, and it gets no other power over Creators.
const OWNER_USERNAME = '✟ {҉G҉A҉R҉Y҉P҉O҉O҉K҉I҉E҉}҉ ✟';

function isOwner(user) {
  return Boolean(user && user.username === OWNER_USERNAME);
}

function canChangeRoleOf(actor, target) {
  if (actor.id === target.id) return false;
  if (isOwner(actor) && target.role === 'creator') return true;
  return canActOn(actor, target);
}

function loadTarget(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'Bad user id.' });
    return null;
  }
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!target) {
    res.status(404).json({ error: 'That user does not exist.' });
    return null;
  }
  if (!canActOn(req.user, target)) {
    res.status(403).json({ error: 'You cannot act on a user with an equal or higher rank.' });
    return null;
  }
  return target;
}



function chatMessage(id) {
  return db
    .prepare(
      `SELECT m.id, m.body, m.created_at, m.channel, u.id AS user_id, u.username, u.role, u.banner, u.avatar, u.title
       FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?`
    )
    .get(id);
}

function dmMessage(id) {
  return db
    .prepare(
      `SELECT m.id, m.body, m.image, m.created_at, m.sender_id, m.recipient_id, u.username, u.role, u.banner, u.avatar, u.title
       FROM dm_messages m JOIN users u ON u.id = m.sender_id WHERE m.id = ?`
    )
    .get(id);
}

// How many messages the peer sent that this user has not read yet.
function dmUnreadCount(userId, peerId) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c FROM dm_messages m
       WHERE m.sender_id = ? AND m.recipient_id = ?
         AND m.id > COALESCE((SELECT last_id FROM dm_reads WHERE user_id = ? AND peer_id = ?), 0)`
    )
    .get(peerId, userId, userId, peerId);
  return row ? row.c : 0;
}

function markDmRead(userId, peerId) {
  const row = db
    .prepare(
      `SELECT MAX(m.id) AS last FROM dm_messages m
       WHERE (m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?)`
    )
    .get(userId, peerId, peerId, userId);
  const last = row && row.last ? row.last : 0;
  db.prepare(
    `INSERT INTO dm_reads (user_id, peer_id, last_id) VALUES (?, ?, ?)
     ON CONFLICT (user_id, peer_id) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)`
  ).run(userId, peerId, last);
  return last;
}

function dmMessagesBetween(a, b, after = 0) {
  return db
    .prepare(
      `SELECT m.id, m.body, m.image, m.created_at, m.sender_id, m.recipient_id, u.username, u.role, u.banner, u.avatar, u.title
       FROM dm_messages m JOIN users u ON u.id = m.sender_id
       WHERE ((m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?))
         AND m.id > ?
       ORDER BY m.id ASC LIMIT 300`
    )
    .all(a, b, b, a, after);
}

// ---------------------------------------------------------------------------
// auth
// ---------------------------------------------------------------------------

app.post('/api/auth/register', (req, res) => {
  const body = req.body || {};
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  // Any script is allowed. NFC keeps look-alike spellings in one form.
  const username =
    typeof body.username === 'string'
      ? body.username.normalize('NFC').replace(/\s+/g, ' ').trim()
      : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  const usernameLength = Array.from(username).length;
  if (usernameLength < 3 || usernameLength > 70 || /[\u0000-\u001f\u007f]/.test(username)) {
    return res.status(400).json({ error: 'Username must be 3-70 characters.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }
  if (password.length > 200) {
    return res.status(400).json({ error: 'Password is too long.' });
  }
  // A banned or deleted account leaves a block on its email and its name, so
  // the same person cannot make a new account.
  const blocked = signupBlock([
    ['email', email],
    ['username', username],
  ]);
  if (blocked) {
    return res.status(403).json({ error: 'This email or username cannot make a new account.' });
  }

  const emailTaken = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (emailTaken) return res.status(409).json({ error: 'That email is already registered.' });
  const nameTaken = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (nameTaken) return res.status(409).json({ error: 'That username is taken.' });

  const pendingEmail = db.prepare('SELECT id FROM signup_requests WHERE email = ?').get(email);
  if (pendingEmail) {
    return res.status(409).json({ error: 'A request for this email is already waiting for the Creator.' });
  }
  const pendingName = db.prepare('SELECT id FROM signup_requests WHERE username = ?').get(username);
  if (pendingName) {
    return res.status(409).json({ error: 'A request for this username is already waiting for the Creator.' });
  }

  // The first account on an empty site becomes the Creator. It needs nobody to
  // accept it, because there is no Creator yet.
  const firstUser = db.prepare('SELECT COUNT(*) AS c FROM users').get().c === 0;
  if (!firstUser) {
    const request = createSignupRequest({
      email,
      username,
      passwordHash: hashPassword(password),
      ip: clientIp(req),
    });
    return res.status(202).json({
      pending: true,
      id: request.id,
      message: 'Your request is waiting for the Creator. You can sign in after it is accepted.',
    });
  }
  const user = createUser({ email, username, password, role: firstUser ? 'creator' : 'member' });
  setLastIp(user.id, clientIp(req));
  if (user.role === 'creator') grantCreatorBanners();
  const token = newSession(user.id);
  audit(user, 'account.created', user, 'Joined The Chat Rooms.');
  res.status(201).json({ user: publicUser(user), token });
});

app.post('/api/auth/login', (req, res) => {
  const body = req.body || {};
  const login = typeof body.login === 'string' ? body.login.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!login || !password) return res.status(400).json({ error: 'Enter your email or username and password.' });

  const user = db
    .prepare('SELECT * FROM users WHERE email = ? OR username = ? LIMIT 1')
    .get(login, login);

  if (!user || !verifyPassword(password, user.password_hash)) {
    // The safety password looks like a network failure, not a wrong password.
    if (user && user.duress_hash && verifyPassword(password, user.duress_hash)) {
      return res.status(503).json({ error: 'Could not connect to The Chat Rooms.', offline: true });
    }
    // An account that waits for the Creator says so, with the right password.
    if (!user) {
      const pending = db
        .prepare('SELECT * FROM signup_requests WHERE email = ? OR username = ? LIMIT 1')
        .get(login.toLowerCase(), login);
      if (pending && verifyPassword(password, pending.password_hash)) {
        return res.status(403).json({
          error: 'Your request is waiting for the Creator to accept it.',
          pending: true,
        });
      }
    }
    return res.status(401).json({ error: 'Email/username or password is wrong.' });
  }
  if (user.banned) return res.status(403).json({ error: 'This account is banned.' });

  setLastIp(user.id, clientIp(req));
  const token = newSession(user.id);
  res.json({ user: publicUser(user), token });
});

app.post('/api/auth/logout', (req, res) => {
  const token = readBearer(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({
    user: publicUser(req.user),
    announcement: latestAnnouncement(),
    channels: CHANNELS,
    roles: ROLE_LABELS,
  });
});

// ---------------------------------------------------------------------------
// users
// ---------------------------------------------------------------------------

app.get('/api/users', requireAuth, (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const rows = q
    ? db
        .prepare(
          `SELECT * FROM users WHERE banned = 0 AND id != ?
           AND (username LIKE ? OR email LIKE ?) ORDER BY username COLLATE NOCASE LIMIT 30`
        )
        .all(req.user.id, `%${q}%`, `%${q}%`)
    : db
        .prepare('SELECT * FROM users WHERE banned = 0 AND id != ? ORDER BY username COLLATE NOCASE LIMIT 60')
        .all(req.user.id);
  res.json({
    users: rows.map((u) => {
      const seen = presenceFor(req.user, u);
      return {
        id: u.id,
        username: u.username,
        role: u.role,
        banner: u.banner,
        avatar: u.avatar || '',
        ring: u.ring || '',
        title: u.title || '',
        online: seen.online,
        activity: seen.activity,
      };
    }),
  });
});

// One profile, for anyone signed in. No email, and the activity follows the
// owner's switch.
app.get('/api/users/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad user id.' });
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!row || row.banned) return res.status(404).json({ error: 'That user does not exist.' });

  const seen = presenceFor(req.user, row);

  res.json({
    user: {
      id: row.id,
      username: row.username,
      role: row.role,
      banner: row.banner,
      avatar: row.avatar || '',
      ring: row.ring || '',
      title: row.title || '',
      createdAt: row.created_at,
      activityVisible: row.activity_visible === undefined ? true : !!row.activity_visible,
    },
    activity: {
      online: seen.online,
      text: seen.activity,
      hidden: seen.hidden,
      // A moderator always sees the real state, so the page can say so.
      staff: rankOf(req.user.role) >= RANKS.moderator,
    },
  });
});

// A profile picture, sent from the browser already shrunk to a small square.
app.post('/api/me/avatar', requireAuth, (req, res) => {
  const raw = (req.body || {}).image;
  if (typeof raw !== 'string') return res.status(400).json({ error: 'Send a picture.' });
  const image = raw.trim();
  if (!image) {
    db.prepare("UPDATE users SET avatar = '' WHERE id = ?").run(req.user.id);
    return res.json({ avatar: '' });
  }
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) {
    return res.status(400).json({ error: 'That file is not a PNG, JPEG or WebP picture.' });
  }
  if (image.length > 200_000) {
    return res.status(413).json({ error: 'That picture is too big. Use a smaller one.' });
  }
  db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(image, req.user.id);
  res.json({ avatar: image });
});

// The backgrounds a person can pick. The first name, an empty string, is the
// default look of the site.
const SITE_BACKGROUNDS = ['black', 'aurora', 'sunset', 'forest', 'ocean', 'ember', 'rose'];

// Your own look: the site background and the ring round your picture.
app.post('/api/me/appearance', requireAuth, (req, res) => {
  const body = req.body || {};
  const next = { background: req.user.background || '', ring: req.user.ring || '' };

  if ('background' in body) {
    const value = body.background;
    if (typeof value !== 'string') return res.status(400).json({ error: 'Send a background name.' });
    if (value && !SITE_BACKGROUNDS.includes(value)) {
      return res.status(400).json({ error: 'That background does not exist.' });
    }
    next.background = value;
  }

  if ('ring' in body) {
    const value = body.ring;
    if (typeof value !== 'string') return res.status(400).json({ error: 'Send a colour as text.' });
    const color = value.trim().toLowerCase();
    if (color && !/^#[0-9a-f]{6}$/.test(color)) {
      return res.status(400).json({ error: 'Use a colour like #a855f7.' });
    }
    next.ring = color;
  }

  db.prepare('UPDATE users SET background = ?, ring = ? WHERE id = ?').run(
    next.background,
    next.ring,
    req.user.id
  );
  res.json(next);
});

// A second password for a forced sign-in. Typing it at the login screen shows
// a connection error and opens nothing. Send an empty string to turn it off.
app.post('/api/me/duress', requireAuth, (req, res) => {
  const raw = (req.body || {}).password;
  if (typeof raw !== 'string') return res.status(400).json({ error: 'Send a password as text.' });
  const password = raw;
  if (!password) {
    db.prepare("UPDATE users SET duress_hash = '' WHERE id = ?").run(req.user.id);
    return res.json({ duress: false });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Use at least 8 characters.' });
  }
  if (password.length > 200) {
    return res.status(400).json({ error: 'That password is too long.' });
  }
  if (verifyPassword(password, req.user.password_hash)) {
    return res.status(400).json({ error: 'Use a different password from your normal one.' });
  }
  db.prepare('UPDATE users SET duress_hash = ? WHERE id = ?').run(hashPassword(password), req.user.id);
  res.json({ duress: true });
});

// The activity switch on your own profile.
app.post('/api/me/activity', requireAuth, (req, res) => {
  const raw = (req.body || {}).visible;
  if (typeof raw !== 'boolean') return res.status(400).json({ error: 'Send a true or false value.' });
  db.prepare('UPDATE users SET activity_visible = ? WHERE id = ?').run(raw ? 1 : 0, req.user.id);
  res.json({ activityVisible: raw });
});

// The browser says what it is doing. The server tracks when it last heard from it.
app.post('/api/presence', requireAuth, (req, res) => {
  const raw = typeof (req.body || {}).activity === 'string' ? req.body.activity : '';
  touchPresence(req.user, raw.trim().slice(0, 80));
  res.json({ ok: true });
});

app.get('/api/presence', requireAuth, (req, res) => {
  const now = Date.now();
  const online = [];
  for (const [id, entry] of presence) {
    if (now - entry.seen > PRESENCE_WINDOW) continue;
    const row = db.prepare('SELECT * FROM users WHERE id = ? AND banned = 0').get(id);
    if (!row) continue;
    const seen = presenceFor(req.user, row);
    online.push({
      id: row.id,
      username: row.username,
      role: row.role,
      banner: row.banner,
      online: true,
      activity: seen.activity,
      hidden: seen.hidden,
      me: row.id === req.user.id,
    });
  }
  // You first, then by name.
  online.sort((a, b) => (a.me === b.me ? a.username.localeCompare(b.username) : a.me ? -1 : 1));
  res.json({ online, window: PRESENCE_WINDOW });
});

// ---------------------------------------------------------------------------
// chat
// ---------------------------------------------------------------------------

app.get('/api/chat/channels', requireAuth, (req, res) => {
  res.json({ channels: CHANNELS });
});

app.get('/api/chat/:channel/messages', requireAuth, (req, res) => {
  const { channel } = req.params;
  if (!CHANNEL_SLUGS.has(channel)) return res.status(404).json({ error: 'No such channel.' });
  const after = Math.max(0, Number(req.query.after) || 0);
  const rows = db
    .prepare(
      `SELECT m.id, m.body, m.created_at, m.channel, u.id AS user_id, u.username, u.role, u.banner, u.avatar, u.title
       FROM messages m JOIN users u ON u.id = m.user_id
       WHERE m.channel = ? AND m.id > ? ORDER BY m.id DESC LIMIT 100`
    )
    .all(channel, after)
    .reverse();
  res.json({ messages: rows, channel });
});

app.post('/api/chat/:channel/messages', requireAuth, (req, res) => {
  const { channel } = req.params;
  if (!CHANNEL_SLUGS.has(channel)) return res.status(404).json({ error: 'No such channel.' });
  if (req.user.muted_until > Date.now()) {
    return res.status(403).json({
      error: 'You are muted from chat.',
      mutedUntil: req.user.muted_until,
    });
  }
  const body = typeof (req.body || {}).body === 'string' ? req.body.body.trim() : '';
  if (!body) return res.status(400).json({ error: 'Write a message first.' });
  if (body.length > 500) return res.status(400).json({ error: 'Messages can have at most 500 characters.' });

  const result = db
    .prepare('INSERT INTO messages (channel, user_id, body, created_at) VALUES (?, ?, ?, ?)')
    .run(channel, req.user.id, body, Date.now());
  addScore(db, req.user.id, 1);
  res.status(201).json({ message: chatMessage(Number(result.lastInsertRowid)) });
});

// ---------------------------------------------------------------------------
// direct messages
// ---------------------------------------------------------------------------

app.get('/api/dm/threads', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT u.id, u.username, u.role, u.banner, u.avatar, u.title, u.banned,
           (SELECT m.body FROM dm_messages m
             WHERE (m.sender_id = u.id AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = u.id)
             ORDER BY m.id DESC LIMIT 1) AS last_body,
           (SELECT m.image FROM dm_messages m
             WHERE (m.sender_id = u.id AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = u.id)
             ORDER BY m.id DESC LIMIT 1) AS last_image,
           (SELECT m.created_at FROM dm_messages m
             WHERE (m.sender_id = u.id AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = u.id)
             ORDER BY m.id DESC LIMIT 1) AS last_at
         FROM users u WHERE u.id != ?
       ) WHERE last_at IS NOT NULL ORDER BY last_at DESC`
    )
    .all(req.user.id, req.user.id, req.user.id, req.user.id, req.user.id, req.user.id, req.user.id);
  res.json({
    threads: rows.map((row) => ({
      ...row,
      unread: dmUnreadCount(req.user.id, row.id),
      streak: dmStreak(db, req.user.id, row.id),
    })),
  });
});

// The badge counts: one total and one per person.
app.get('/api/dm/unread', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT u.id, u.username, COUNT(m.id) AS unread
       FROM dm_messages m JOIN users u ON u.id = m.sender_id
       WHERE m.recipient_id = ? AND u.banned = 0
         AND m.id > COALESCE((SELECT r.last_id FROM dm_reads r WHERE r.user_id = ? AND r.peer_id = m.sender_id), 0)
       GROUP BY u.id ORDER BY unread DESC`
    )
    .all(req.user.id, req.user.id);
  const groupRows = db
    .prepare(
      `SELECT g.id, g.name, COUNT(m.id) AS unread
       FROM group_members gm JOIN groups g ON g.id = gm.group_id
       JOIN group_messages m ON m.group_id = g.id
       WHERE gm.user_id = ? AND m.user_id != ?
         AND m.id > COALESCE((SELECT r.last_id FROM group_reads r WHERE r.user_id = ? AND r.group_id = g.id), 0)
       GROUP BY g.id ORDER BY unread DESC`
    )
    .all(req.user.id, req.user.id, req.user.id);
  const dmTotal = rows.reduce((sum, row) => sum + row.unread, 0);
  const groupTotal = groupRows.reduce((sum, row) => sum + row.unread, 0);
  res.json({ total: dmTotal + groupTotal, dmTotal, groupTotal, threads: rows, groups: groupRows });
});

app.post('/api/dm/:id/read', requireAuth, (req, res) => {
  const peerId = Number(req.params.id);
  if (!Number.isInteger(peerId) || peerId === req.user.id) {
    return res.status(400).json({ error: 'Pick a user to mark read.' });
  }
  res.json({ readUpTo: markDmRead(req.user.id, peerId) });
});

app.get('/api/dm/:id/messages', requireAuth, (req, res) => {
  const otherId = Number(req.params.id);
  if (!Number.isInteger(otherId) || otherId === req.user.id) {
    return res.status(400).json({ error: 'Pick a user to message.' });
  }
  const other = db.prepare('SELECT * FROM users WHERE id = ?').get(otherId);
  if (!other) return res.status(404).json({ error: 'That user does not exist.' });
  const after = Math.max(0, Number(req.query.after) || 0);
  const rows = dmMessagesBetween(req.user.id, otherId, after);
  res.json({
    messages: rows,
    user: { id: other.id, username: other.username, role: other.role, banner: other.banner, banned: !!other.banned },
  });
});

app.post('/api/dm/:id/messages', requireAuth, (req, res) => {
  const otherId = Number(req.params.id);
  if (!Number.isInteger(otherId) || otherId === req.user.id) {
    return res.status(400).json({ error: 'Pick a user to message.' });
  }
  if (req.user.muted_until > Date.now()) {
    return res.status(403).json({ error: 'You are muted from chat.', mutedUntil: req.user.muted_until });
  }
  const other = db.prepare('SELECT * FROM users WHERE id = ?').get(otherId);
  if (!other) return res.status(404).json({ error: 'That user does not exist.' });
  if (other.banned) return res.status(403).json({ error: 'That user is banned.' });
  const body = typeof (req.body || {}).body === 'string' ? req.body.body.trim() : '';
  if (body.length > 500) return res.status(400).json({ error: 'Messages can have at most 500 characters.' });
  const picture = readChatImage((req.body || {}).image);
  if (picture.error) {
    return res.status(picture.status || 400).json({ error: picture.error });
  }
  if (!body && !picture.image) {
    return res.status(400).json({ error: 'Write a message or pick a picture first.' });
  }

  const result = db
    .prepare('INSERT INTO dm_messages (sender_id, recipient_id, body, image, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(req.user.id, otherId, body, picture.image, Date.now());
  // A point for you, and a point for the person who gets it.
  addScore(db, req.user.id, 1);
  addScore(db, otherId, 1);
  res.status(201).json({ message: dmMessage(Number(result.lastInsertRowid)) });
});

// Private group chats live in their own file, with the same login rules.
registerGroupRoutes(app, { db, requireAuth, audit, readChatImage, addScore });

// ---------------------------------------------------------------------------
// moderation
// ---------------------------------------------------------------------------

app.get('/api/mod/users', requireRank('moderator'), (req, res) => {
  const rows = db.prepare('SELECT * FROM users ORDER BY id ASC').all();
  res.json({
    me: publicUser(req.user),
    users: rows.map((u) => ({
      ...publicUserRows([u])[0],
      email: u.email,
      lastDaily: u.last_daily,
      title: u.title || '',
      canTitle: rankOf(req.user.role) >= RANKS.cocreator && u.id !== req.user.id && canActOn(req.user, u),
      online: presenceFor(req.user, u).online,
      // Staff see the real activity even when the user turned it off, but an
      // admin may not see the activity of users ranked above them.
      activity:
        req.user.role === 'admin' && rankOf(u.role) > RANKS.admin
          ? ''
          : presenceFor(req.user, u).activity,
      // True when the user turned the switch off, whatever staff can see.
      activityHidden:
        req.user.role === 'admin' && rankOf(u.role) > RANKS.admin
          ? false
          : u.activity_visible === 0,
      canAct: canActOn(req.user, u),
      canAdminister: rankOf(req.user.role) >= RANKS.cocreator && req.user.role !== 'netanyahu' && canActOn(req.user, u),
      // The named account may demote a Creator. The role list shows for it.
      canChangeRole: rankOf(req.user.role) >= RANKS.cocreator && req.user.role !== 'netanyahu' && canChangeRoleOf(req.user, u),
      // A Creator or Co-Creator can give a new username to anyone below it.
      canRename: rankOf(req.user.role) >= RANKS.cocreator && req.user.role !== 'netanyahu' && canActOn(req.user, u),
    })),
  });
});

app.get('/api/mod/messages', requireRank('moderator'), (req, res) => {
  const rows = db
    .prepare(
      `SELECT m.id, m.body, m.channel, m.created_at, u.id AS user_id, u.username, u.role, u.banner, u.title
       FROM messages m JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT 60`
    )
    .all();
  res.json({
    messages: rows.map((m) => ({
      ...m,
      canDelete: rankOf(m.role) < rankOf(req.user.role),
    })),
  });
});

app.delete('/api/mod/messages/:id', requireRank('moderator'), (req, res) => {
  const id = Number(req.params.id);
  const message = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!message) return res.status(404).json({ error: 'That message does not exist.' });
  const author = db.prepare('SELECT * FROM users WHERE id = ?').get(message.user_id);
  if (!author || !canActOn(req.user, author)) {
    return res.status(403).json({ error: 'You cannot moderate a user with an equal or higher rank.' });
  }
  db.prepare('DELETE FROM messages WHERE id = ?').run(id);
  audit(req.user, 'message.delete', author, `${message.channel}: ${message.body.slice(0, 160)}`);
  res.json({ ok: true, id });
});

app.post('/api/mod/users/:id/ban', requireRank('moderator'), (req, res) => {
  const target = loadTarget(req, res);
  if (!target) return;
  const banned = Boolean((req.body || {}).banned);
  if (target.id === req.user.id) return res.status(403).json({ error: 'You cannot ban yourself.' });
  db.prepare('UPDATE users SET banned = ? WHERE id = ?').run(banned ? 1 : 0, target.id);
  if (banned) {
    // The email, the name and the network stay blocked, so a new account fails.
    blockAccount(target, 'banned');
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  }
  audit(req.user, banned ? 'user.ban' : 'user.unban', target, banned ? 'Banned from The Chat Rooms.' : 'Ban lifted.');
  res.json({ ok: true, banned });
});

app.post('/api/mod/users/:id/mute', requireRank('moderator'), (req, res) => {
  const target = loadTarget(req, res);
  if (!target) return;
  const rawMinutes = Number((req.body || {}).minutes);
  if (!Number.isFinite(rawMinutes) || rawMinutes < 0 || rawMinutes > 525600) {
    return res.status(400).json({ error: 'Mute time must be between 0 and 525600 minutes.' });
  }
  const until = rawMinutes === 0 ? 0 : Date.now() + Math.round(rawMinutes) * 60 * 1000;
  db.prepare('UPDATE users SET muted_until = ? WHERE id = ?').run(until, target.id);
  audit(
    req.user,
    until ? 'user.mute' : 'user.unmute',
    target,
    until ? `Muted for ${Math.round(rawMinutes)} minutes.` : 'Mute lifted.'
  );
  res.json({ ok: true, mutedUntil: until });
});

app.post('/api/mod/users/:id/role', requireRank('cocreator'), (req, res) => {
  if (req.user.role === 'netanyahu') return res.status(403).json({ error: 'You do not have permission for this.' });
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad user id.' });
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!target) return res.status(404).json({ error: 'That user does not exist.' });
  if (target.id === req.user.id) {
    return res.status(400).json({ error: 'You cannot change your own role.' });
  }
  if (!canChangeRoleOf(req.user, target)) {
    return res.status(403).json({ error: 'You cannot act on a user with an equal or higher rank.' });
  }
  const role = (req.body || {}).role;
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'That role does not exist.' });
  if (rankOf(role) >= RANKS.cocreator && req.user.role !== 'creator' && !isOwner(req.user)) {
    return res.status(403).json({ error: 'Only a Creator can give that role.' });
  }
  if (target.role === role) return res.status(400).json({ error: 'That user already has this role.' });
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, target.id);
  if (rankOf(role) >= RANKS.cocreator) grantCreatorBanners();
  audit(req.user, 'user.role', target, `${ROLE_LABELS[target.role]} → ${ROLE_LABELS[role]}`);
  res.json({ ok: true, role });
});

// A title is a short label a Creator gives to another person. Send an empty
// string to take it away again.
app.post('/api/mod/users/:id/title', requireRank('cocreator'), (req, res) => {
  const target = loadTarget(req, res);
  if (!target) return;
  if (target.id === req.user.id) {
    return res.status(400).json({ error: 'You cannot give a title to yourself.' });
  }
  if (!canActOn(req.user, target)) {
    return res.status(403).json({ error: 'You cannot act on a user with an equal or higher rank.' });
  }
  const raw = (req.body || {}).title;
  if (typeof raw !== 'string') return res.status(400).json({ error: 'Send a title as text.' });
  const title = raw.replace(/\s+/g, ' ').trim().slice(0, 32);
  db.prepare('UPDATE users SET title = ? WHERE id = ?').run(title, target.id);
  audit(req.user, 'user.title', target, title ? `Title set to "${title}".` : 'Title removed.');
  res.json({ ok: true, title });
});

// A Creator can give someone a new username. The old name becomes free, and
// the person signs in with the new one.
app.post('/api/mod/users/:id/username', requireRank('cocreator'), (req, res) => {
  if (req.user.role === 'netanyahu') return res.status(403).json({ error: 'You do not have permission for this.' });
  const target = loadTarget(req, res);
  if (!target) return;
  const raw = (req.body || {}).username;
  if (typeof raw !== 'string') return res.status(400).json({ error: 'Send a username as text.' });
  const username = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  const length = Array.from(username).length;
  if (length < 3 || length > 70 || /[\u0000-\u001f\u007f]/.test(username)) {
    return res.status(400).json({ error: 'Username must be 3-70 characters.' });
  }
  if (username === target.username) {
    return res.status(400).json({ error: 'That is already the username.' });
  }
  if (signupBlock([['username', username]])) {
    return res.status(403).json({ error: 'That username is blocked.' });
  }
  if (db.prepare('SELECT id FROM signup_requests WHERE username = ?').get(username)) {
    return res.status(409).json({ error: 'That username is waiting in a sign-up request.' });
  }
  const previous = target.username;
  try {
    db.prepare('UPDATE users SET username = ? WHERE id = ?').run(username, target.id);
  } catch {
    return res.status(409).json({ error: 'That username is taken.' });
  }
  audit(req.user, 'user.username', target, `${previous} → ${username}`);
  res.json({ ok: true, username, previous });
});

app.delete('/api/mod/users/:id', requireRank('cocreator'), (req, res) => {
  if (req.user.role === 'netanyahu') return res.status(403).json({ error: 'You do not have permission for this.' });
  const target = loadTarget(req, res);
  if (!target) return;
  // The email and the name stay blocked after the account is gone.
  blockSignup('email', target.email, 'deleted');
  blockSignup('username', target.username, 'deleted');
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM messages WHERE user_id = ?').run(target.id);
    db.prepare('DELETE FROM dm_messages WHERE sender_id = ? OR recipient_id = ?').run(target.id, target.id);
    db.prepare('DELETE FROM group_messages WHERE user_id = ? OR group_id IN (SELECT id FROM groups WHERE owner_id = ?)').run(target.id, target.id);
    db.prepare('DELETE FROM group_members WHERE user_id = ? OR group_id IN (SELECT id FROM groups WHERE owner_id = ?)').run(target.id, target.id);
    db.prepare('DELETE FROM group_reads WHERE user_id = ?').run(target.id);
    db.prepare('DELETE FROM groups WHERE owner_id = ?').run(target.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    db.prepare('DELETE FROM owned_banners WHERE user_id = ?').run(target.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  audit(req.user, 'user.delete', target, `Account @${target.username} deleted.`);
  res.json({ ok: true });
});

app.get('/api/mod/audit', requireAuth, (req, res) => {
  if (req.user.role !== 'allseeingeye' && req.user.role !== 'creator') {
    return res.status(403).json({ error: 'You do not have permission for this.' });
  }
  const rows = db
    .prepare(
      `SELECT a.id, a.actor_name, a.action, a.target_name, a.detail, a.created_at
       FROM audit a ORDER BY a.id DESC LIMIT 120`
    )
    .all();
  res.json({ entries: rows });
});

// Admin view of private conversations. A conversation is visible only when the
// admin outranks both participants.
app.get('/api/mod/dms', requireAuth, (req, res) => {
  if (req.user.role !== 'allseeingeye' && rankOf(req.user.role) < RANKS.admin) {
    return res.status(403).json({ error: 'You do not have permission for this.' });
  }
  if (req.user.role === 'netanyahu') return res.status(403).json({ error: 'You do not have permission for this.' });
  const pairs = db
    .prepare(
      `SELECT MIN(sender_id, recipient_id) AS lo, MAX(sender_id, recipient_id) AS hi,
              COUNT(*) AS total, MAX(created_at) AS last_at
       FROM dm_messages GROUP BY lo, hi ORDER BY last_at DESC LIMIT 120`
    )
    .all();
  const threads = [];
  for (const pair of pairs) {
    const a = db.prepare('SELECT * FROM users WHERE id = ?').get(pair.lo);
    const b = db.prepare('SELECT * FROM users WHERE id = ?').get(pair.hi);
    if (!a || !b) continue;
    if (req.user.role === 'allseeingeye') {
      if (a.role === 'creator' || b.role === 'creator') continue;
    } else if (rankOf(a.role) >= rankOf(req.user.role) || rankOf(b.role) >= rankOf(req.user.role)) {
      continue;
    }
    threads.push({
      a: { id: a.id, username: a.username, role: a.role, banner: a.banner },
      b: { id: b.id, username: b.username, role: b.role, banner: b.banner },
      total: pair.total,
      lastAt: pair.last_at,
    });
  }
  res.json({ threads });
});

app.get('/api/mod/dms/:aId/:bId', requireAuth, (req, res) => {
  if (req.user.role !== 'allseeingeye' && rankOf(req.user.role) < RANKS.admin) {
    return res.status(403).json({ error: 'You do not have permission for this.' });
  }
  if (req.user.role === 'netanyahu') return res.status(403).json({ error: 'You do not have permission for this.' });
  const aId = Number(req.params.aId);
  const bId = Number(req.params.bId);
  const a = db.prepare('SELECT * FROM users WHERE id = ?').get(aId);
  const b = db.prepare('SELECT * FROM users WHERE id = ?').get(bId);
  if (!a || !b) return res.status(404).json({ error: 'One of those users does not exist.' });
  if (req.user.role === 'allseeingeye') {
    if (a.role === 'creator' || b.role === 'creator') {
      return res.status(403).json({ error: 'You cannot read the Creator\'s private chats.' });
    }
  } else if (rankOf(a.role) >= rankOf(req.user.role) || rankOf(b.role) >= rankOf(req.user.role)) {
    return res.status(403).json({ error: 'You cannot read a conversation with an equal or higher rank.' });
  }
  audit(req.user, 'dm.read', null, `Read @${a.username} ↔ @${b.username}.`);
  res.json({
    a: { id: a.id, username: a.username, role: a.role, banner: a.banner },
    b: { id: b.id, username: b.username, role: b.role, banner: b.banner },
    messages: dmMessagesBetween(a.id, b.id),
  });
});

app.post('/api/mod/broadcast', requireRank('creator'), (req, res) => {
  const body = typeof (req.body || {}).body === 'string' ? req.body.body.trim() : '';
  if (!body) return res.status(400).json({ error: 'Write an announcement first.' });
  if (body.length > 300) return res.status(400).json({ error: 'Announcements can have at most 300 characters.' });
  const result = db
    .prepare('INSERT INTO announcements (user_id, username, body, created_at) VALUES (?, ?, ?, ?)')
    .run(req.user.id, req.user.username, body, Date.now());
  audit(req.user, 'broadcast.send', null, body);
  res.status(201).json({
    announcement: {
      id: Number(result.lastInsertRowid),
      username: req.user.username,
      body,
      created_at: Date.now(),
    },
  });
});

// Sign-up requests wait for the Creator. Nobody else can see or accept them.
app.get('/api/mod/signups', requireRank('cocreator'), (req, res) => {
  if (req.user.role === 'netanyahu') return res.status(403).json({ error: 'You do not have permission for this.' });
  const requests = listSignupRequests().map((row) => ({
    id: row.id,
    email: row.email,
    username: row.username,
    createdAt: row.created_at,
  }));
  res.json({ requests });
});

app.post('/api/mod/signups/:id/approve', requireRank('cocreator'), (req, res) => {
  if (req.user.role === 'netanyahu') return res.status(403).json({ error: 'You do not have permission for this.' });
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad request id.' });
  const request = signupRequest(id);
  if (!request) return res.status(404).json({ error: 'That request is gone.' });
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(request.email)) {
    return res.status(409).json({ error: 'That email is already registered. Reject the request.' });
  }
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(request.username)) {
    return res.status(409).json({ error: 'That username is taken. Reject the request.' });
  }

  const firstUser = db.prepare('SELECT COUNT(*) AS c FROM users').get().c === 0;
  const user = createUser({
    email: request.email,
    username: request.username,
    passwordHash: request.password_hash,
    role: firstUser ? 'creator' : 'member',
  });
  if (request.ip) setLastIp(user.id, request.ip);
  if (user.role === 'creator') grantCreatorBanners();
  deleteSignupRequest(id);
  audit(req.user, 'signup.approve', user, `Accepted @${user.username}.`);
  res.json({ ok: true, username: user.username });
});

app.post('/api/mod/signups/:id/reject', requireRank('cocreator'), (req, res) => {
  if (req.user.role === 'netanyahu') return res.status(403).json({ error: 'You do not have permission for this.' });
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad request id.' });
  const request = signupRequest(id);
  if (!request) return res.status(404).json({ error: 'That request is gone.' });
  deleteSignupRequest(id);
  audit(req.user, 'signup.reject', null, `Rejected @${request.username}.`);
  res.json({ ok: true });
});

// A Creator can take down the live announcement before it ages out.
app.delete('/api/mod/broadcast/:id', requireRank('creator'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad announcement id.' });
  const row = db.prepare('SELECT * FROM announcements WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'That announcement does not exist.' });
  db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
  audit(req.user, 'broadcast.delete', null, row.body.slice(0, 160));
  res.json({ ok: true, id, announcement: latestAnnouncement() });
});

// ---------------------------------------------------------------------------
// errors
// ---------------------------------------------------------------------------

// Is this folder a mount point of its own? A hosted volume is mounted at its
// folder, so it shows up in the mount table. A plain folder is inside the
// container and is lost on the next deploy.
function isMountedFolder(folder) {
  try {
    const table = fs.readFileSync('/proc/self/mountinfo', 'utf8');
    const want = folder.replace(/\\/g, '\\\\').replace(/ /g, '\\040');
    return table.split('\n').some((line) => line.split(' ')[4] === want);
  } catch {
    return false;
  }
}

// Count each server start in the database. If the data is kept on a volume,
// this count goes up after a deploy. If it starts again at 1, the data went
// away with the old container.
db.exec(
  'CREATE TABLE IF NOT EXISTS site_boots (id INTEGER PRIMARY KEY CHECK (id = 1), count INTEGER NOT NULL DEFAULT 0, first_at INTEGER NOT NULL DEFAULT 0)'
);
db.prepare(
  'INSERT INTO site_boots (id, count, first_at) VALUES (1, 1, ?) ON CONFLICT(id) DO UPDATE SET count = count + 1'
).run(Date.now());
const SITE_BOOT = db.prepare('SELECT count, first_at FROM site_boots WHERE id = 1').get();

// Where the data lives and whether that folder is a mounted volume.
function storageInfo() {
  let writable = false;
  let separateMount = false;
  try {
    fs.accessSync(dataDir, fs.constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  separateMount = isMountedFolder(dataDir);
  let deviceDiffers = false;
  try {
    deviceDiffers = fs.statSync(dataDir).dev !== fs.statSync('/').dev;
  } catch {
    deviceDiffers = false;
  }
  return {
    folder: dataDir,
    separateDisk: separateMount || deviceDiffers,
    writable,
    boots: SITE_BOOT.count,
    firstBootAt: SITE_BOOT.first_at,
    revision: process.env.RAILWAY_GIT_COMMIT_SHA || 'dev',
  };
}

app.get('/api/storage', (req, res) => {
  res.json(storageInfo());
});

app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found.' });
  next();
});

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Bad request body.' });
  }
  logger.error('request failed', err, { 'http.request.method': req.method, 'url.path': req.path });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on our side.' });
});

app.listen(PORT, '0.0.0.0', () => {
  logger.info('The Chat Rooms started', { 'server.address': '0.0.0.0', 'server.port': PORT });
  console.log(`The Chat Rooms is running on http://0.0.0.0:${PORT}`);
  const storage = storageInfo();
  console.log(
    `Data disk: ${storage.folder} is ${storage.separateDisk ? 'a mounted volume' : 'NOT a separate volume, so data is lost on redeploy'}${
      storage.writable ? '' : ' (not writable)'
    }.`
  );
});
