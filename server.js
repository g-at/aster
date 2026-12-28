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
  BANNERS,
  BANNER_BY_SLUG,
  PACKS,
  PACK_BY_SLUG,
  SECRETS_PACK,
  RARITIES,
  packPublic,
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
  addBanner,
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
// The chat-only version of the site, on the same accounts and messages.
app.use('/chat', express.static(path.join(__dirname, 'chat-app', 'public')));

// Browser telemetry settings. The public key only sends telemetry, so the page
// may hold it; the server key stays in the environment.
app.get('/api/telemetry/config', (req, res) => {
  const ingestKey = process.env.PUBLIC_SUPERLOG_INGEST_KEY || '';
  if (!ingestKey) return res.json({});
  res.json({ ingestKey, environment: process.env.NODE_ENV || 'development' });
});

const PORT = Number(process.env.PORT || 3000);
const SESSION_TTL = 1000 * 60 * 60 * 24 * 30;
const DAILY_AMOUNT = 600;
const DAILY_COOLDOWN = 1000 * 60 * 60 * 24;
const CHANNELS = [
  { slug: 'public-lobby', name: '#public-lobby', topic: 'Say hello. Keep it friendly.' },
  { slug: 'banner-trade', name: '#banner-trade', topic: 'Trade banners and show them off.' },
];
const CHANNEL_SLUGS = new Set(CHANNELS.map((c) => c.slug));
const ROLES = ['member', 'allseeingeye', 'moderator', 'admin', 'netanyahu', 'cocreator', 'creator'];
const ROLE_LABELS = { member: 'Member', allseeingeye: 'All Seeing Eye', moderator: 'Moderator', admin: 'Admin', netanyahu: 'Netanyahu access', cocreator: 'Co-Creator', creator: 'Creator' };
const SLOT_SYMBOLS = ['◈', '★', '♦', '♣', '♠', '♥'];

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

function balanceFor(userId) {
  const row = db.prepare('SELECT shards FROM users WHERE id = ?').get(userId);
  return row ? row.shards : 0;
}

function parseWager(body, balance) {
  const amount = Number(body && body.amount);
  if (!Number.isInteger(amount) || amount < 1) return { error: 'Enter a whole shard amount of 1 or more.' };
  if (amount > balance) return { error: 'You do not have that many shards.' };
  if (amount > 1_000_000_000_000) return { error: 'The maximum bet is 1,000,000,000,000 shards.' };
  return { amount };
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
  audit(user, 'account.created', user, 'Joined Aster.');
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
      return res.status(503).json({ error: 'Could not connect to Aster.', offline: true });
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
  const counts = ownedCounts(req.user.id);
  const owned = Object.keys(counts);
  const now = Date.now();
  const nextDailyAt = Math.max(now, (req.user.last_daily || 0) + DAILY_COOLDOWN);
  res.json({
    user: publicUser(req.user),
    // A secret card you do not own yet shows no name.
    banners: BANNERS.map((banner) =>
      banner.secret && !counts[banner.slug] ? { ...banner, name: '???' } : banner
    ),
    packs: PACKS.map(packPublic),
    secretsPack: packPublic(SECRETS_PACK),
    rarities: RARITIES,
    owned,
    counts,
    daily: { amount: DAILY_AMOUNT, ready: now >= nextDailyAt, nextAt: nextDailyAt },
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
        shards: u.shards,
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

  const owned = ownedSlugs(row.id);
  const counts = ownedCounts(row.id);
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
      shards: row.shards,
      score: row.score || 0,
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
    owned,
    counts,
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
// daily bonus
// ---------------------------------------------------------------------------

app.post('/api/daily', requireAuth, (req, res) => {
  const now = Date.now();
  const nextAt = (req.user.last_daily || 0) + DAILY_COOLDOWN;
  if (now < nextAt) {
    return res.status(429).json({
      error: 'The daily bonus is not ready yet.',
      nextAt,
      balance: req.user.shards,
    });
  }
  db.prepare('UPDATE users SET shards = shards + ?, last_daily = ? WHERE id = ?').run(
    DAILY_AMOUNT,
    now,
    req.user.id
  );
  res.json({ amount: DAILY_AMOUNT, balance: balanceFor(req.user.id), nextAt: now + DAILY_COOLDOWN });
});

// ---------------------------------------------------------------------------
// casino — every outcome is decided here, on the server
// ---------------------------------------------------------------------------

function placeWager(req, res) {
  const wager = parseWager(req.body, req.user.shards);
  if (wager.error) {
    res.status(400).json({ error: wager.error });
    return null;
  }
  const charged = db
    .prepare('UPDATE users SET shards = shards - ? WHERE id = ? AND shards >= ?')
    .run(wager.amount, req.user.id, wager.amount);
  if (Number(charged.changes) !== 1) {
    res.status(400).json({ error: 'You do not have that many shards.' });
    return null;
  }
  return wager.amount;
}

function settle(req, res, { game, wager, win, multiplier, detail, profit }) {
  const payout = win ? Math.floor(wager * multiplier) : 0;
  if (payout > 0) db.prepare('UPDATE users SET shards = shards + ? WHERE id = ?').run(payout, req.user.id);
  recordBet(req.user.id, game, wager, win ? multiplier : 0, payout);
  res.json({
    game,
    wager,
    win,
    multiplier,
    payout,
    net: payout - wager,
    balance: balanceFor(req.user.id),
    detail,
    ...(profit || {}),
  });
}

app.post('/api/casino/coinflip', requireAuth, (req, res) => {
  const wager = placeWager(req, res);
  if (wager === null) return;
  const choice = (req.body || {}).choice === 'tails' ? 'tails' : 'heads';
  const win = crypto.randomInt(100) < 40;
  const landed = win ? choice : choice === 'heads' ? 'tails' : 'heads';
  settle(req, res, {
    game: 'coinflip',
    wager,
    win,
    multiplier: 2,
    detail: { choice, landed, label: `Coin landed on ${landed}` },
  });
});

app.post('/api/casino/dice', requireAuth, (req, res) => {
  const wager = placeWager(req, res);
  if (wager === null) return;
  const direction = (req.body || {}).direction === 'over' ? 'over' : 'under';
  const roll = crypto.randomInt(1, 101);
  const win = direction === 'over' ? roll > 50 : roll < 51;
  settle(req, res, {
    game: 'dice',
    wager,
    win,
    multiplier: 1.8,
    detail: { direction, roll, label: `Rolled ${roll}` },
  });
});

app.post('/api/casino/slots', requireAuth, (req, res) => {
  const wager = placeWager(req, res);
  if (wager === null) return;
  const reels = [0, 1, 2].map(() => SLOT_SYMBOLS[crypto.randomInt(SLOT_SYMBOLS.length)]);
  let multiplier = 0;
  let result = 'Three of a kind';
  if (reels[0] === reels[1] && reels[1] === reels[2]) {
    multiplier = 4;
  } else if (reels[0] === reels[1] || reels[1] === reels[2] || reels[0] === reels[2]) {
    multiplier = 1;
    result = 'Two of a kind';
  } else {
    result = 'No match';
  }
  settle(req, res, {
    game: 'slots',
    wager,
    win: multiplier > 0,
    multiplier,
    detail: { reels, result },
  });
});

// ---------------------------------------------------------------------------
// casino — Plinko, Roulette, Mines, Crash, Blackjack
// Every roll, card and crash point is decided here.
// ---------------------------------------------------------------------------

const MINES_TILES = 25;
const CRASH_GROWTH = 1.07;
const PLINKO_ROWS = 12;
const PLINKO_MULTIPLIERS = [8, 2.7, 1.45, 1.2, 1, 0.8, 0.4, 0.8, 1, 1.2, 1.45, 2.7, 8];
const ROULETTE_RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
// 0 to 36, plus 00 at index 37.
const ROULETTE_SLOTS = 38;

function payShards(userId, amount) {
  if (amount > 0) db.prepare('UPDATE users SET shards = shards + ? WHERE id = ?').run(amount, userId);
}

function openGameRow(userId, game) {
  return db
    .prepare("SELECT * FROM casino_games WHERE user_id = ? AND game = ? AND status = 'open' ORDER BY id DESC LIMIT 1")
    .get(userId, game);
}

function newGame(userId, game, wager, state) {
  const result = db
    .prepare('INSERT INTO casino_games (user_id, game, wager, state, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, game, wager, JSON.stringify(state), 'open', Date.now());
  return Number(result.lastInsertRowid);
}

function saveGame(id, state, status = 'open') {
  db.prepare('UPDATE casino_games SET state = ?, status = ? WHERE id = ?').run(JSON.stringify(state), status, id);
}

const GAME_LABELS = {
  coinflip: 'Coinflip',
  dice: 'Dice',
  slots: 'Slots',
  plinko: 'Plinko',
  roulette: 'Roulette',
  mines: 'Mines',
  crash: 'Crash',
  blackjack: 'Blackjack',
};
const BIG_WIN_MULTIPLIER = 5;

// Reads an optional auto cash-out target. Null means the player did not set one.
function autoTarget(body) {
  const raw = (body || {}).target;
  if (raw === undefined || raw === null || raw === '' || Number(raw) === 0) return { target: null };
  const target = Number(raw);
  if (!Number.isFinite(target) || target < 1.01 || target > 1000) {
    return { error: 'Set auto cash-out between 1.01× and 1000×, or leave it empty.' };
  }
  return { target: Math.round(target * 100) / 100 };
}

// Every settled round goes in the player history. A big win also tells the lobby.
function recordBet(userId, game, wager, multiplier, payout) {
  db.prepare(
    'INSERT INTO casino_bets (user_id, game, wager, multiplier, payout, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(userId, game, wager, multiplier, payout, Date.now());
  db.prepare(
    'DELETE FROM casino_bets WHERE user_id = ? AND id < (SELECT MAX(id) FROM casino_bets WHERE user_id = ?) - 400'
  ).run(userId, userId);

  if (payout > 0 && multiplier >= BIG_WIN_MULTIPLIER) {
    const label = GAME_LABELS[game] || game;
    db.prepare('INSERT INTO messages (channel, user_id, body, created_at) VALUES (?, ?, ?, ?)').run(
      'public-lobby',
      userId,
      `★ Big win: ${label} ${multiplier}× for ◈ ${payout.toLocaleString('en-US')}.`,
      Date.now()
    );
  }
}

// A game belongs to one user. Anyone else gets the same 404.
function loadGame(req, res, game) {
  const id = Number((req.body || {}).id);
  const row = Number.isInteger(id)
    ? db.prepare('SELECT * FROM casino_games WHERE id = ? AND user_id = ?').get(id, req.user.id)
    : null;
  if (!row || row.game !== game || row.status !== 'open') {
    res.status(404).json({ error: 'That game is not open.' });
    return null;
  }
  return row;
}

function busyGame(res, userId, game, label) {
  if (!openGameRow(userId, game)) return false;
  res.status(409).json({ error: `Finish your open ${label} game first.` });
  return true;
}

function minesMultiplier(mineCount, revealed) {
  let multiplier = 1;
  for (let i = 0; i < revealed; i += 1) {
    multiplier *= (MINES_TILES - i) / (MINES_TILES - mineCount - i);
  }
  return Math.floor(multiplier * 0.87 * 100) / 100;
}

function crashPoint() {
  const roll = crypto.randomInt(1_000_000) / 1_000_000;
  return Math.max(1, Math.floor((0.85 / (1 - roll)) * 100) / 100);
}

function crashMultiplier(startedAt, now) {
  return Math.pow(CRASH_GROWTH, (now - startedAt) / 1000);
}

function newDeck() {
  const deck = [];
  for (let suit = 0; suit < 4; suit += 1) {
    for (let rank = 1; rank <= 13; rank += 1) deck.push(rank);
  }
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function handValue(hand) {
  let total = 0;
  let aces = 0;
  for (const card of hand) {
    if (card === 1) {
      aces += 1;
      total += 11;
    } else {
      total += Math.min(card, 10);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return total;
}

app.post('/api/casino/plinko', requireAuth, (req, res) => {
  const wager = placeWager(req, res);
  if (wager === null) return;

  const path = [];
  let slot = 0;
  for (let row = 0; row < PLINKO_ROWS; row += 1) {
    const right = crypto.randomInt(2) === 1;
    path.push(right ? 'R' : 'L');
    if (right) slot += 1;
  }

  const multiplier = PLINKO_MULTIPLIERS[slot];
  const payout = Math.floor(wager * multiplier);
  payShards(req.user.id, payout);
  recordBet(req.user.id, 'plinko', wager, multiplier, payout);
  res.json({
    game: 'plinko',
    wager,
    path,
    slot,
    multiplier,
    payout,
    net: payout - wager,
    balance: balanceFor(req.user.id),
  });
});

app.post('/api/casino/roulette', requireAuth, (req, res) => {
  const body = req.body || {};
  const bet = ['red', 'black', 'odd', 'even', 'low', 'high', 'number'].includes(body.bet) ? body.bet : 'red';
  const picked = Number(body.number);
  if (bet === 'number' && (!Number.isInteger(picked) || picked < 0 || picked > 36)) {
    return res.status(400).json({ error: 'Pick a number from 0 to 36.' });
  }

  const wager = placeWager(req, res);
  if (wager === null) return;

  const spin = crypto.randomInt(ROULETTE_SLOTS);
  const red = ROULETTE_RED.has(spin);
  let win = false;
  let multiplier = 1.9;

  if (bet === 'number') {
    win = spin === picked;
    multiplier = 30;
  } else if (bet === 'red') {
    win = red;
  } else if (bet === 'black') {
    win = spin !== 0 && !red;
  } else if (bet === 'odd') {
    win = spin !== 0 && spin % 2 === 1;
  } else if (bet === 'even') {
    win = spin !== 0 && spin % 2 === 0;
  } else if (bet === 'low') {
    win = spin >= 1 && spin <= 18;
  } else {
    win = spin >= 19;
  }

  const payout = win ? Math.floor(wager * multiplier) : 0;
  payShards(req.user.id, payout);
  recordBet(req.user.id, 'roulette', wager, win ? multiplier : 0, payout);
  res.json({
    game: 'roulette',
    wager,
    bet,
    number: bet === 'number' ? picked : null,
    spin,
    spinLabel: spin === 37 ? '00' : String(spin),
    red,
    win,
    multiplier,
    payout,
    net: payout - wager,
    balance: balanceFor(req.user.id),
  });
});

app.post('/api/casino/mines/start', requireAuth, (req, res) => {
  const mineCount = Number((req.body || {}).mines);
  if (!Number.isInteger(mineCount) || mineCount < 1 || mineCount > 24) {
    return res.status(400).json({ error: 'Pick 1 to 24 mines.' });
  }
  const auto = autoTarget(req.body);
  if (auto.error) return res.status(400).json({ error: auto.error });
  if (busyGame(res, req.user.id, 'mines', 'Mines')) return;

  const wager = placeWager(req, res);
  if (wager === null) return;

  const tiles = Array.from({ length: MINES_TILES }, (_, index) => index);
  const mines = [];
  for (let i = 0; i < mineCount; i += 1) {
    mines.push(tiles.splice(crypto.randomInt(tiles.length), 1)[0]);
  }

  const id = newGame(req.user.id, 'mines', wager, { mines, revealed: [], mineCount, target: auto.target });
  res.json({
    game: 'mines',
    id,
    wager,
    mineCount,
    target: auto.target,
    revealed: [],
    multiplier: 1,
    balance: balanceFor(req.user.id),
  });
});

app.post('/api/casino/mines/reveal', requireAuth, (req, res) => {
  const row = loadGame(req, res, 'mines');
  if (!row) return;

  const tile = Number((req.body || {}).tile);
  if (!Number.isInteger(tile) || tile < 0 || tile >= MINES_TILES) {
    return res.status(400).json({ error: 'Pick a tile.' });
  }

  const state = JSON.parse(row.state);
  if (state.revealed.includes(tile)) return res.status(400).json({ error: 'That tile is already open.' });

  if (state.mines.includes(tile)) {
    saveGame(row.id, state, 'done');
    recordBet(req.user.id, 'mines', row.wager, 0, 0);
    return res.json({
      game: 'mines',
      id: row.id,
      bust: true,
      tile,
      mines: state.mines,
      revealed: state.revealed,
      multiplier: 0,
      payout: 0,
      net: -row.wager,
      balance: balanceFor(req.user.id),
    });
  }

  state.revealed.push(tile);
  const multiplier = minesMultiplier(state.mineCount, state.revealed.length);
  const cleared = state.revealed.length === MINES_TILES - state.mineCount;

  if (cleared) {
    const payout = Math.floor(row.wager * multiplier);
    payShards(req.user.id, payout);
    recordBet(req.user.id, 'mines', row.wager, multiplier, payout);
    saveGame(row.id, state, 'done');
    return res.json({
      game: 'mines',
      id: row.id,
      bust: false,
      cleared: true,
      tile,
      mines: state.mines,
      revealed: state.revealed,
      multiplier,
      payout,
      net: payout - row.wager,
      balance: balanceFor(req.user.id),
    });
  }

  if (state.target && multiplier >= state.target) {
    const payout = Math.floor(row.wager * multiplier);
    payShards(req.user.id, payout);
    recordBet(req.user.id, 'mines', row.wager, multiplier, payout);
    saveGame(row.id, state, 'done');
    return res.json({
      game: 'mines',
      id: row.id,
      bust: false,
      auto: true,
      tile,
      mines: state.mines,
      revealed: state.revealed,
      multiplier,
      payout,
      net: payout - row.wager,
      balance: balanceFor(req.user.id),
    });
  }

  saveGame(row.id, state);
  res.json({
    game: 'mines',
    id: row.id,
    bust: false,
    tile,
    revealed: state.revealed,
    multiplier,
    target: state.target || null,
    balance: balanceFor(req.user.id),
  });
});

app.post('/api/casino/mines/cashout', requireAuth, (req, res) => {
  const row = loadGame(req, res, 'mines');
  if (!row) return;

  const state = JSON.parse(row.state);
  if (!state.revealed.length) return res.status(400).json({ error: 'Open at least one tile first.' });

  const multiplier = minesMultiplier(state.mineCount, state.revealed.length);
  const payout = Math.floor(row.wager * multiplier);
  payShards(req.user.id, payout);
  recordBet(req.user.id, 'mines', row.wager, multiplier, payout);
  saveGame(row.id, state, 'done');
  res.json({
    game: 'mines',
    id: row.id,
    cashout: true,
    mines: state.mines,
    revealed: state.revealed,
    multiplier,
    payout,
    net: payout - row.wager,
    balance: balanceFor(req.user.id),
  });
});

app.post('/api/casino/crash/start', requireAuth, (req, res) => {
  if (busyGame(res, req.user.id, 'crash', 'Crash')) return;

  const auto = autoTarget(req.body);
  if (auto.error) return res.status(400).json({ error: auto.error });

  const wager = placeWager(req, res);
  if (wager === null) return;

  const point = crashPoint();
  const startedAt = Date.now();
  const id = newGame(req.user.id, 'crash', wager, { point, startedAt, target: auto.target });
  res.json({
    game: 'crash',
    id,
    wager,
    startedAt,
    target: auto.target,
    now: Date.now(),
    balance: balanceFor(req.user.id),
  });
});

app.post('/api/casino/crash/cashout', requireAuth, (req, res) => {
  const row = loadGame(req, res, 'crash');
  if (!row) return;

  const state = JSON.parse(row.state);
  const current = crashMultiplier(state.startedAt, Date.now());
  const busted = current >= state.point;
  const multiplier = busted ? state.point : Math.floor(current * 100) / 100;
  const payout = busted ? 0 : Math.floor(row.wager * multiplier);

  payShards(req.user.id, payout);
  recordBet(req.user.id, 'crash', row.wager, busted ? 0 : multiplier, payout);
  saveGame(row.id, state, 'done');
  res.json({
    game: 'crash',
    id: row.id,
    busted,
    point: state.point,
    multiplier,
    payout,
    net: payout - row.wager,
    balance: balanceFor(req.user.id),
  });
});

app.post('/api/casino/blackjack/start', requireAuth, (req, res) => {
  if (busyGame(res, req.user.id, 'blackjack', 'Blackjack')) return;

  const wager = placeWager(req, res);
  if (wager === null) return;

  const deck = newDeck();
  const player = [deck.pop(), deck.pop()];
  const dealer = [deck.pop(), deck.pop()];
  const state = { deck, player, dealer };
  const id = newGame(req.user.id, 'blackjack', wager, state);
  const playerTotal = handValue(player);
  const dealerTotal = handValue(dealer);

  if (playerTotal === 21 || dealerTotal === 21) {
    let payout = 0;
    let result = 'lose';
    if (playerTotal === 21 && dealerTotal !== 21) {
      payout = Math.floor(wager * 2);
      result = 'blackjack';
    } else if (playerTotal === 21) {
      payout = wager;
      result = 'push';
    }
    payShards(req.user.id, payout);
    recordBet(req.user.id, 'blackjack', wager, payout / wager, payout);
    saveGame(id, state, 'done');
    return res.json({
      game: 'blackjack',
      id,
      wager,
      player,
      dealer,
      playerTotal,
      dealerTotal,
      done: true,
      result,
      payout,
      net: payout - wager,
      balance: balanceFor(req.user.id),
    });
  }

  saveGame(id, state);
  res.json({
    game: 'blackjack',
    id,
    wager,
    player,
    dealer: [dealer[0], null],
    playerTotal,
    dealerTotal: handValue([dealer[0]]),
    done: false,
    balance: balanceFor(req.user.id),
  });
});

app.post('/api/casino/blackjack/hit', requireAuth, (req, res) => {
  const row = loadGame(req, res, 'blackjack');
  if (!row) return;

  const state = JSON.parse(row.state);
  state.player.push(state.deck.pop());
  const playerTotal = handValue(state.player);

  if (playerTotal > 21) {
    recordBet(req.user.id, 'blackjack', row.wager, 0, 0);
    saveGame(row.id, state, 'done');
    return res.json({
      game: 'blackjack',
      id: row.id,
      player: state.player,
      dealer: state.dealer,
      playerTotal,
      dealerTotal: handValue(state.dealer),
      done: true,
      result: 'bust',
      payout: 0,
      net: -row.wager,
      balance: balanceFor(req.user.id),
    });
  }

  saveGame(row.id, state);
  res.json({
    game: 'blackjack',
    id: row.id,
    player: state.player,
    dealer: [state.dealer[0], null],
    playerTotal,
    dealerTotal: handValue([state.dealer[0]]),
    done: false,
    balance: balanceFor(req.user.id),
  });
});

app.post('/api/casino/blackjack/stand', requireAuth, (req, res) => {
  const row = loadGame(req, res, 'blackjack');
  if (!row) return;

  const state = JSON.parse(row.state);
  while (handValue(state.dealer) < 17) state.dealer.push(state.deck.pop());

  const playerTotal = handValue(state.player);
  const dealerTotal = handValue(state.dealer);
  let payout = 0;
  let result = 'lose';

  if (dealerTotal > 21 || playerTotal > dealerTotal) {
    payout = Math.floor(row.wager * 1.8);
    result = 'win';
  } else if (playerTotal === dealerTotal) {
    payout = row.wager;
    result = 'push';
  }

  payShards(req.user.id, payout);
  recordBet(req.user.id, 'blackjack', row.wager, payout / row.wager, payout);
  saveGame(row.id, state, 'done');
  res.json({
    game: 'blackjack',
    id: row.id,
    player: state.player,
    dealer: state.dealer,
    playerTotal,
    dealerTotal,
    done: true,
    result,
    payout,
    net: payout - row.wager,
    balance: balanceFor(req.user.id),
  });
});

// The page polls this while a Crash round runs. It settles the round on a bust.
app.post('/api/casino/crash/status', requireAuth, (req, res) => {
  const row = loadGame(req, res, 'crash');
  if (!row) return;

  const state = JSON.parse(row.state);
  const current = crashMultiplier(state.startedAt, Date.now());
  const busted = current >= state.point;

  if (busted) {
    saveGame(row.id, state, 'done');
    recordBet(req.user.id, 'crash', row.wager, 0, 0);
    return res.json({
      game: 'crash',
      id: row.id,
      multiplier: state.point,
      busted: true,
      point: state.point,
      balance: balanceFor(req.user.id),
    });
  }

  if (state.target && current >= state.target) {
    const payout = Math.floor(row.wager * state.target);
    payShards(req.user.id, payout);
    recordBet(req.user.id, 'crash', row.wager, state.target, payout);
    saveGame(row.id, state, 'done');
    return res.json({
      game: 'crash',
      id: row.id,
      multiplier: state.target,
      busted: false,
      cashedOut: true,
      payout,
      balance: balanceFor(req.user.id),
    });
  }

  res.json({
    game: 'crash',
    id: row.id,
    multiplier: Math.floor(current * 100) / 100,
    busted: false,
    point: null,
    balance: balanceFor(req.user.id),
  });
});

// Recent rounds and the totals for the player.
app.get('/api/casino/history', requireAuth, (req, res) => {
  const bets = db
    .prepare(
      'SELECT id, game, wager, multiplier, payout, created_at FROM casino_bets WHERE user_id = ? ORDER BY id DESC LIMIT 20'
    )
    .all(req.user.id);
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS played, COALESCE(SUM(wager), 0) AS staked, COALESCE(SUM(payout), 0) AS paid,
              (SELECT COUNT(*) FROM casino_bets WHERE user_id = ? AND payout > wager) AS won,
              COALESCE(MAX(multiplier), 0) AS bestMultiplier, COALESCE(MAX(payout), 0) AS bestPayout
       FROM casino_bets WHERE user_id = ?`
    )
    .get(req.user.id, req.user.id);

  res.json({
    bets: bets.map((bet) => ({ ...bet, label: GAME_LABELS[bet.game] || bet.game, net: bet.payout - bet.wager })),
    stats: {
      played: totals.played,
      won: totals.won,
      lost: totals.played - totals.won,
      staked: totals.staked,
      paid: totals.paid,
      net: totals.paid - totals.staked,
      bestMultiplier: totals.bestMultiplier,
      bestPayout: totals.bestPayout,
    },
  });
});

// Public leaderboard: every player who has finished a round, ranked by net shards.
// Every signed-in user sees the same board.
function casinoLeaders() {
  return db
    .prepare(
      `SELECT b.user_id AS id, u.username, u.banner, u.avatar, u.ring, u.role,
              COUNT(*) AS played,
              SUM(CASE WHEN b.payout > b.wager THEN 1 ELSE 0 END) AS won,
              COALESCE(SUM(b.wager), 0) AS staked,
              COALESCE(SUM(b.payout), 0) AS paid,
              COALESCE(MAX(b.multiplier), 0) AS bestMultiplier,
              COALESCE(MAX(b.payout), 0) AS bestPayout
       FROM casino_bets b JOIN users u ON u.id = b.user_id
       WHERE u.banned = 0
       GROUP BY b.user_id
       ORDER BY (COALESCE(SUM(b.payout), 0) - COALESCE(SUM(b.wager), 0)) DESC, bestPayout DESC, played DESC, u.username COLLATE NOCASE ASC`
    )
    .all()
    .map((row, index) => ({ ...row, rank: index + 1, net: row.paid - row.staked }));
}

// Daily leaderboard prizes for the top three players. Each UTC day is paid once.
const CASINO_PRIZES = [250_000, 50_000, 10_000];
const CASINO_DAY = 1000 * 60 * 60 * 24;

function casinoDayKey(now) {
  return new Date(Math.floor(now / CASINO_DAY) * CASINO_DAY).toISOString().slice(0, 10);
}

function settleCasinoPrizes(now = Date.now()) {
  // The last day that has fully ended. Today's board waits for midnight UTC.
  const day = casinoDayKey(now - CASINO_DAY);
  if (db.prepare('SELECT 1 FROM casino_prize_days WHERE day = ?').get(day)) return;
  const leaders = casinoLeaders().slice(0, CASINO_PRIZES.length);
  const paidAt = Date.now();
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO casino_prize_days (day, paid_at) VALUES (?, ?)').run(day, paidAt);
    leaders.forEach((leader, index) => {
      const amount = CASINO_PRIZES[index];
      db.prepare('UPDATE users SET shards = shards + ? WHERE id = ?').run(amount, leader.id);
      db.prepare(
        'INSERT INTO casino_prizes (day, rank, user_id, username, amount, paid_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(day, index + 1, leader.id, leader.username, amount, paidAt);
      audit(
        null,
        'casino.prize',
        { id: leader.id, username: leader.username },
        `Casino leaderboard prize for ${day}: rank #${index + 1} @${leader.username} got ◈ ${amount}.`
      );
    });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    logger.error('casino prize payout failed', error);
  }
}

function casinoPrizeInfo() {
  const lastDay = db.prepare('SELECT day FROM casino_prize_days ORDER BY day DESC LIMIT 1').get();
  const winners = lastDay
    ? db
        .prepare('SELECT rank, user_id AS id, username, amount FROM casino_prizes WHERE day = ? ORDER BY rank ASC')
        .all(lastDay.day)
    : [];
  return { amounts: CASINO_PRIZES, last: { day: lastDay ? lastDay.day : null, winners } };
}

app.get('/api/casino/leaderboard', requireAuth, (req, res) => {
  settleCasinoPrizes();
  const rows = casinoLeaders();
  const you = rows.find((row) => row.id === req.user.id) || null;
  res.json({ leaders: rows.slice(0, 20), you: you || { rank: null }, prizes: casinoPrizeInfo() });
});

// Lets the page pick up a game that was open when the tab closed.
app.get('/api/casino/open', requireAuth, (req, res) => {
  const row = db
    .prepare("SELECT * FROM casino_games WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1")
    .get(req.user.id);
  if (!row) return res.json({ game: null });

  const state = JSON.parse(row.state);
  if (row.game === 'mines') {
    return res.json({
      game: 'mines',
      id: row.id,
      wager: row.wager,
      mineCount: state.mineCount,
      target: state.target || null,
      revealed: state.revealed,
      multiplier: minesMultiplier(state.mineCount, state.revealed.length),
    });
  }
  if (row.game === 'crash') {
    const current = crashMultiplier(state.startedAt, Date.now());
    return res.json({
      game: 'crash',
      id: row.id,
      wager: row.wager,
      startedAt: state.startedAt,
      now: Date.now(),
      target: state.target || null,
      multiplier: Math.min(current, state.point),
      busted: current >= state.point,
    });
  }
  if (row.game === 'blackjack') {
    return res.json({
      game: 'blackjack',
      id: row.id,
      wager: row.wager,
      player: state.player,
      dealer: [state.dealer[0], null],
      playerTotal: handValue(state.player),
      dealerTotal: handValue([state.dealer[0]]),
    });
  }
  res.json({ game: null });
});

// ---------------------------------------------------------------------------
// D.R — Dawsy Road. A free daily high-score game.
// The top score of each UTC day wins 5,000 shards.
// ---------------------------------------------------------------------------

const DAWSY_PRIZE = 5000;
const DAWSY_MAX_SCORE = 50000;

function dawsyLeaders(day, limit = 10) {
  return db
    .prepare(
      `SELECT s.user_id AS id, u.username, u.banner, u.avatar, u.ring, u.role, s.score, s.updated_at AS at
       FROM dawsy_scores s JOIN users u ON u.id = s.user_id
       WHERE s.day = ? AND u.banned = 0
       ORDER BY s.score DESC, s.updated_at ASC, s.id ASC
       LIMIT ?`
    )
    .all(day, limit)
    .map((row, index) => ({ ...row, rank: index + 1 }));
}

// Pay the top score of the last UTC day that has fully ended. Paid once a day.
function settleDawsyPrizes(now = Date.now()) {
  const day = casinoDayKey(now - CASINO_DAY);
  if (db.prepare('SELECT 1 FROM dawsy_prize_days WHERE day = ?').get(day)) return;
  const top = dawsyLeaders(day, 1)[0];
  if (!top) return;
  const paidAt = Date.now();
  db.exec('BEGIN');
  try {
    db.prepare(
      'INSERT INTO dawsy_prize_days (day, user_id, username, score, amount, paid_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(day, top.id, top.username, top.score, DAWSY_PRIZE, paidAt);
    payShards(top.id, DAWSY_PRIZE);
    audit(
      null,
      'dawsy.prize',
      { id: top.id, username: top.username },
      `Dawsy Road daily prize for ${day}: @${top.username} scored ${top.score} and got ◈ ${DAWSY_PRIZE}.`
    );
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    logger.error('dawsy prize payout failed', error);
  }
}

function dawsyBoard(day, userId) {
  const mine = db.prepare('SELECT score FROM dawsy_scores WHERE day = ? AND user_id = ?').get(day, userId);
  const last = db
    .prepare('SELECT day, user_id AS id, username, score, amount FROM dawsy_prize_days ORDER BY day DESC LIMIT 1')
    .get();
  return {
    day,
    prize: DAWSY_PRIZE,
    nextAt: (Math.floor(Date.now() / CASINO_DAY) + 1) * CASINO_DAY,
    scores: dawsyLeaders(day, 10),
    you: mine ? mine.score : 0,
    last: last || null,
  };
}

app.get('/api/casino/dawsy', requireAuth, (req, res) => {
  settleDawsyPrizes();
  res.json(dawsyBoard(casinoDayKey(Date.now()), req.user.id));
});

app.post('/api/casino/dawsy/score', requireAuth, (req, res) => {
  const score = Number((req.body || {}).score);
  if (!Number.isInteger(score) || score < 1 || score > DAWSY_MAX_SCORE) {
    return res.status(400).json({ error: `Send a whole score between 1 and ${DAWSY_MAX_SCORE}.` });
  }
  const day = casinoDayKey(Date.now());
  const prev = db.prepare('SELECT score FROM dawsy_scores WHERE day = ? AND user_id = ?').get(day, req.user.id);
  const newBest = !prev || score > prev.score;
  if (newBest) {
    db.prepare(
      `INSERT INTO dawsy_scores (day, user_id, username, score, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(day, user_id) DO UPDATE SET score = excluded.score, username = excluded.username, updated_at = excluded.updated_at`
    ).run(day, req.user.id, req.user.username, score, Date.now());
  }
  settleDawsyPrizes();
  res.json({ ...dawsyBoard(day, req.user.id), newBest });
});

// ---------------------------------------------------------------------------
// shop — banner packs
// ---------------------------------------------------------------------------

function ownedSlugs(userId) {
  return Object.keys(ownedCounts(userId));
}

// Copies of each banner the player owns. A count above 1 means a spare copy.
function ownedCounts(userId) {
  const counts = {};
  const rows = db.prepare('SELECT slug, count FROM owned_banners WHERE user_id = ?').all(userId);
  for (const row of rows) {
    if (!BANNER_BY_SLUG[row.slug]) continue;
    counts[row.slug] = Math.max(1, Number(row.count) || 1);
  }
  return counts;
}

app.get('/api/shop', requireAuth, (req, res) => {
  const counts = ownedCounts(req.user.id);
  const owned = Object.keys(counts);
  const ownedSet = new Set(owned);
  res.json({
    balance: req.user.shards,
    equipped: req.user.banner,
    owned,
    counts,
    total: BANNERS.length,
    packs: PACKS.map((pack) => ({
      slug: pack.slug,
      owned: pack.banners.filter((banner) => ownedSet.has(banner.slug)).length,
      total: pack.total,
    })),
  });
});

app.post('/api/shop/open', requireAuth, (req, res) => {
  const packSlug = typeof (req.body || {}).pack === 'string' ? req.body.pack : '';
  const pack = PACK_BY_SLUG[packSlug];
  if (!pack) return res.status(404).json({ error: 'That pack does not exist.' });

  const counts = ownedCounts(req.user.id);
  if (req.user.shards < pack.price) {
    return res.status(400).json({ error: `That pack costs ◈ ${pack.price}. You do not have enough shards.` });
  }

  // A secret card has a flat chance per open. A hit replaces the normal roll.
  let chosen = null;
  for (const secret of pack.secrets || []) {
    if (crypto.randomInt(0, secret.odds) === 0) {
      chosen = secret;
      break;
    }
  }

  // Weighted roll: cooler rarities carry less weight, so they drop less often.
  // A banner you own can drop again. That extra copy is a duplicate.
  if (!chosen) {
    const pool = pack.banners;
    const totalWeight = pool.reduce((sum, banner) => sum + pack.weights[banner.rarity], 0);
    const target = (crypto.randomInt(1_000_000) / 1_000_000) * totalWeight;
    chosen = pool[pool.length - 1];
    let cursor = 0;
    for (const banner of pool) {
      cursor += pack.weights[banner.rarity];
      if (target < cursor) {
        chosen = banner;
        break;
      }
    }
  }
  const duplicate = (counts[chosen.slug] || 0) > 0;

  db.exec('BEGIN');
  try {
    const paid = db
      .prepare('UPDATE users SET shards = shards - ?, banner = ? WHERE id = ? AND shards >= ?')
      .run(pack.price, chosen.slug, req.user.id, pack.price);
    if (Number(paid.changes) !== 1) throw new Error('insufficient');
    addBanner.run(req.user.id, chosen.slug, Date.now());
    db.exec('COMMIT');
  } catch {
    db.exec('ROLLBACK');
    return res.status(400).json({ error: 'You do not have enough shards for that pack.' });
  }

  const count = (counts[chosen.slug] || 0) + 1;
  counts[chosen.slug] = count;
  const packOwned = pack.banners.filter((banner) => counts[banner.slug]).length;
  audit(
    req.user,
    'pack.open',
    null,
    `Opened ${pack.name} Pack: ${chosen.name} (${RARITIES[chosen.rarity].label})${
      duplicate ? ' — duplicate' : ''
    }.`
  );
  res.json({
    banner: { ...chosen, owned: true, count, duplicate },
    balance: balanceFor(req.user.id),
    equipped: chosen.slug,
    pack: { slug: pack.slug, name: pack.name, owned: packOwned, total: pack.total },
  });
});

// Sell one spare copy of a banner. The last copy always stays.
app.post('/api/shop/sell', requireAuth, (req, res) => {
  const slug = typeof (req.body || {}).slug === 'string' ? req.body.slug : '';
  const banner = BANNER_BY_SLUG[slug];
  if (!banner) return res.status(404).json({ error: 'That banner does not exist.' });
  if (banner.creatorOnly) {
    return res.status(400).json({ error: 'You cannot sell the Creator banner.' });
  }

  const row = db
    .prepare('SELECT count FROM owned_banners WHERE user_id = ? AND slug = ?')
    .get(req.user.id, slug);
  const count = row ? Math.max(1, Number(row.count) || 1) : 0;
  if (!count) return res.status(403).json({ error: 'You do not own that banner.' });
  if (count < 2) {
    return res.status(400).json({ error: 'That is your only copy. You cannot sell it.' });
  }

  const value = banner.sell;
  db.exec('BEGIN');
  try {
    const sold = db
      .prepare('UPDATE owned_banners SET count = count - 1 WHERE user_id = ? AND slug = ? AND count > 1')
      .run(req.user.id, slug);
    if (Number(sold.changes) !== 1) throw new Error('gone');
    db.prepare('UPDATE users SET shards = shards + ? WHERE id = ?').run(value, req.user.id);
    db.exec('COMMIT');
  } catch {
    db.exec('ROLLBACK');
    return res.status(400).json({ error: 'You cannot sell that copy.' });
  }

  audit(req.user, 'banner.sell', null, `Sold an extra ${banner.name} for ◈ ${value}.`);
  res.json({ sold: slug, banner, value, count: count - 1, balance: balanceFor(req.user.id) });
});

// Sell every spare copy at once. The last copy of each banner always stays.
app.post('/api/shop/sell-duplicates', requireAuth, (req, res) => {
  const counts = ownedCounts(req.user.id);
  const sold = [];
  let total = 0;
  for (const [slug, count] of Object.entries(counts)) {
    const banner = BANNER_BY_SLUG[slug];
    if (!banner || banner.creatorOnly || count < 2) continue;
    const qty = count - 1;
    const value = qty * banner.sell;
    if (value <= 0) continue;
    sold.push({ slug, name: banner.name, qty, value });
    total += value;
  }
  if (!sold.length) {
    return res.status(400).json({ error: 'You have no extra copies to sell.' });
  }

  db.exec('BEGIN');
  try {
    for (const item of sold) {
      const row = db
        .prepare('UPDATE owned_banners SET count = 1 WHERE user_id = ? AND slug = ?')
        .run(req.user.id, item.slug);
      if (Number(row.changes) !== 1) throw new Error('gone');
    }
    db.prepare('UPDATE users SET shards = shards + ? WHERE id = ?').run(total, req.user.id);
    db.exec('COMMIT');
  } catch {
    db.exec('ROLLBACK');
    return res.status(400).json({ error: 'You cannot sell those copies.' });
  }

  const copies = sold.reduce((sum, item) => sum + item.qty, 0);
  audit(req.user, 'banner.sell_duplicates', null, `Sold ${copies} extra banner copies for ◈ ${total}.`);
  res.json({
    sold,
    copies,
    total,
    balance: balanceFor(req.user.id),
    counts: ownedCounts(req.user.id),
  });
});

// Create a trade offer: give one spare copy of a banner to another user.
// You may ask for a banner or shards in return.
app.post('/api/trades', requireAuth, (req, res) => {
  const offeredSlug = typeof (req.body || {}).offeredSlug === 'string' ? (req.body || {}).offeredSlug : '';
  const requestedSlug = typeof (req.body || {}).requestedSlug === 'string' ? (req.body || {}).requestedSlug : '';
  const requestedShards = Number((req.body || {}).requestedShards);
  const shards = Number.isInteger(requestedShards) && requestedShards > 0 ? requestedShards : 0;

  const offered = BANNER_BY_SLUG[offeredSlug];
  if (!offered || offered.creatorOnly) {
    return res.status(400).json({ error: 'That banner cannot be traded.' });
  }
  const ownCount = (ownedCounts(req.user.id)[offeredSlug] || 0);
  if (ownCount < 1) {
    return res.status(400).json({ error: 'You do not own that banner.' });
  }

  if (requestedSlug) {
    const reqBanner = BANNER_BY_SLUG[requestedSlug];
    if (!reqBanner) return res.status(400).json({ error: 'That requested banner does not exist.' });
    if (reqBanner.creatorOnly) return res.status(400).json({ error: 'That banner cannot be traded.' });
  }
  if (shards > 0 && shards > 1_000_000_000_000) {
    return res.status(400).json({ error: 'Requested shards are too high.' });
  }
  if (!requestedSlug && shards === 0) {
    // free gift; allowed
  }

  const result = db
    .prepare(
      'INSERT INTO trades (from_id, to_id, offered_slug, requested_slug, requested_shards, status, created_at) VALUES (?, 0, ?, ?, ?, ?, ?)'
    )
    .run(req.user.id, offeredSlug, requestedSlug, shards, 'pending', Date.now());
  audit(req.user, 'trade.offer', null, `Offered ${offered.name} for ${requestedSlug || (shards ? shards + ' shards' : 'free')}.`);
  res.status(201).json({ ok: true, id: Number(result.lastInsertRowid) });
});

app.get('/api/trades', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT t.*, fu.username AS from_name, fu.role AS from_role, fu.banner AS from_banner,
              au.username AS accepted_name
       FROM trades t JOIN users fu ON fu.id = t.from_id
       LEFT JOIN users au ON au.id = t.accepted_by
       ORDER BY t.id DESC LIMIT 100`
    )
    .all();
  res.json({ trades: rows });
});

app.post('/api/trades/:id/accept', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad trade id.' });
  const trade = db.prepare('SELECT * FROM trades WHERE id = ?').get(id);
  if (!trade) return res.status(404).json({ error: 'That trade does not exist.' });
  if (trade.from_id === req.user.id) {
    return res.status(403).json({ error: 'You cannot accept your own trade.' });
  }
  if (trade.status !== 'pending') {
    return res.status(400).json({ error: 'That trade is no longer pending.' });
  }

  const sender = db.prepare('SELECT * FROM users WHERE id = ?').get(trade.from_id);
  const recipient = req.user;
  if (!sender) return res.status(404).json({ error: 'The sender no longer exists.' });

  // Validate ownership.
  const senderCounts = ownedCounts(sender.id);
  if ((senderCounts[trade.offered_slug] || 0) < 1) {
    return res.status(400).json({ error: 'The sender no longer has that banner.' });
  }
  if (trade.requested_slug) {
    const recCounts = ownedCounts(recipient.id);
    if ((recCounts[trade.requested_slug] || 0) < 1) {
      return res.status(400).json({ error: 'You no longer have the requested banner.' });
    }
  }
  if (trade.requested_shards > 0 && recipient.shards < trade.requested_shards) {
    return res.status(400).json({ error: 'You do not have enough shards.' });
  }

  db.exec('BEGIN');
  try {
    // Transfer offered banner sender -> recipient.
    const dec = db.prepare('UPDATE owned_banners SET count = count - 1 WHERE user_id = ? AND slug = ? AND count >= 1').run(sender.id, trade.offered_slug);
    if (Number(dec.changes) !== 1) throw new Error('offered gone');
    db.prepare('INSERT INTO owned_banners (user_id, slug, acquired_at, count) VALUES (?, ?, ?, 1) ON CONFLICT(user_id, slug) DO UPDATE SET count = count + 1').run(recipient.id, trade.offered_slug, Date.now());
    // Remove row if count hit 0.
    db.prepare('DELETE FROM owned_banners WHERE user_id = ? AND slug = ? AND count <= 0').run(sender.id, trade.offered_slug);

    if (trade.requested_slug) {
      const dec2 = db.prepare('UPDATE owned_banners SET count = count - 1 WHERE user_id = ? AND slug = ? AND count >= 1').run(recipient.id, trade.requested_slug);
      if (Number(dec2.changes) !== 1) throw new Error('requested gone');
      db.prepare('INSERT INTO owned_banners (user_id, slug, acquired_at, count) VALUES (?, ?, ?, 1) ON CONFLICT(user_id, slug) DO UPDATE SET count = count + 1').run(sender.id, trade.requested_slug, Date.now());
      db.prepare('DELETE FROM owned_banners WHERE user_id = ? AND slug = ? AND count <= 0').run(recipient.id, trade.requested_slug);
    }
    if (trade.requested_shards > 0) {
      db.prepare('UPDATE users SET shards = shards - ? WHERE id = ?').run(trade.requested_shards, recipient.id);
      db.prepare('UPDATE users SET shards = shards + ? WHERE id = ?').run(trade.requested_shards, sender.id);
    }
    db.prepare('UPDATE trades SET status = ?, accepted_by = ?, resolved_at = ? WHERE id = ?').run('accepted', req.user.id, Date.now(), trade.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    return res.status(400).json({ error: 'The trade could not be completed.' });
  }

  audit(req.user, 'trade.accept', sender, `Accepted trade #${trade.id}.`);
  res.json({ ok: true, balance: balanceFor(req.user.id) });
});

app.post('/api/trades/:id/decline', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad trade id.' });
  const trade = db.prepare('SELECT * FROM trades WHERE id = ?').get(id);
  if (!trade) return res.status(404).json({ error: 'That trade does not exist.' });
  if (trade.from_id === req.user.id) {
    // Poster cancels their own offer.
    if (trade.status !== 'pending') {
      return res.status(400).json({ error: 'That trade is no longer pending.' });
    }
    db.prepare('UPDATE trades SET status = ?, resolved_at = ? WHERE id = ?').run('cancelled', Date.now(), trade.id);
    return res.json({ ok: true });
  }
  if (trade.status !== 'pending') {
    return res.status(400).json({ error: 'That trade is no longer pending.' });
  }
  // Any other user can decline (remove from the open board).
  db.prepare('UPDATE trades SET status = ?, resolved_at = ? WHERE id = ?').run('declined', Date.now(), trade.id);
  res.json({ ok: true });
});

// Look up a user by exact username, for trade offers and the like.
app.get('/api/users/lookup', requireAuth, (req, res) => {
  const username = typeof (req.query || {}).username === 'string' ? req.query.username.trim() : '';
  if (!username) return res.status(400).json({ error: 'Send a username.' });
  const row = db.prepare('SELECT id, username, role, banner FROM users WHERE username = ?').get(username);
  if (!row) return res.status(404).json({ error: 'No user with that name.' });
  res.json({ user: row });
});

app.post('/api/shop/equip', requireAuth, (req, res) => {
  const slug = typeof (req.body || {}).slug === 'string' ? req.body.slug : '';
  const banner = BANNER_BY_SLUG[slug];
  if (!banner) return res.status(404).json({ error: 'That banner does not exist.' });
  if (!ownedSlugs(req.user.id).includes(slug)) {
    return res.status(403).json({ error: 'You do not own that banner yet.' });
  }
  db.prepare('UPDATE users SET banner = ? WHERE id = ?').run(slug, req.user.id);
  res.json({ equipped: slug, banner });
});

// ---------------------------------------------------------------------------
// shop — daily auction
// One random Mythic or Secret card from any pack each UTC day. The highest
// bid when the hour ends wins the card. A bid is held from the bidder's
// balance, and it goes back at once when someone bids higher.
// ---------------------------------------------------------------------------

const AUCTION_PERIOD = 1000 * 60 * 60;
const AUCTION_POOL = BANNERS.filter((banner) => banner.rarity === 'mythic' || banner.rarity === 'secret');

function auctionStart(now) {
  return Math.floor(now / AUCTION_PERIOD) * AUCTION_PERIOD;
}

// One key for each hour, in UTC, for example 2026-12-16T15.
function auctionKey(now) {
  return new Date(auctionStart(now)).toISOString().slice(0, 13);
}

// A short name for the hour, for example "2026-12-16 15:00–16:00 UTC".
function auctionLabel(endsAt) {
  const start = new Date(endsAt - AUCTION_PERIOD);
  const end = new Date(endsAt);
  const pad = (n) => String(n).padStart(2, '0');
  return `${start.toISOString().slice(0, 10)} ${pad(start.getUTCHours())}:00–${pad(end.getUTCHours())}:00 UTC`;
}

function auctionTopBid(auctionId) {
  return (
    db
      .prepare('SELECT user_id, username, amount FROM auction_bids WHERE auction_id = ? ORDER BY amount DESC, id ASC LIMIT 1')
      .get(auctionId) || null
  );
}

// Pay out every auction whose day has passed. Runs on a timer, on boot, and
// before any auction read or bid.
function settleDueAuctions(now = Date.now()) {
  const due = db
    .prepare('SELECT * FROM auctions WHERE settled_at IS NULL AND ends_at <= ?')
    .all(now);
  for (const auction of due) {
    const top = auctionTopBid(auction.id);
    const banner = BANNER_BY_SLUG[auction.banner_slug];
    let winnerId = null;
    let winnerName = null;
    let winningBid = 0;
    if (top && banner) {
      addBanner.run(top.user_id, banner.slug, now);
      winnerId = top.user_id;
      winnerName = top.username;
      winningBid = top.amount;
      audit(
        null,
        'auction.win',
        null,
        `@${top.username} won ${banner.name} (${RARITIES[banner.rarity].label}) for ◈ ${top.amount}.`
      );
    }
    db.prepare(
      'UPDATE auctions SET settled_at = ?, winner_id = ?, winner_name = ?, winning_bid = ? WHERE id = ?'
    ).run(now, winnerId, winnerName, winningBid, auction.id);
  }
}

// Older rows held one card for a whole day. Close any that are still open
// and give the held bid back, so the hourly card can take over.
function closeLegacyAuctions(now) {
  const rows = db
    .prepare("SELECT * FROM auctions WHERE settled_at IS NULL AND ends_at > ? AND day NOT LIKE '%T%'")
    .all(now);
  for (const row of rows) {
    const top = auctionTopBid(row.id);
    db.exec('BEGIN');
    try {
      if (top) {
        db.prepare('UPDATE users SET shards = shards + ? WHERE id = ?').run(top.amount, top.user_id);
      }
      db.prepare('DELETE FROM auction_bids WHERE auction_id = ?').run(row.id);
      db.prepare('UPDATE auctions SET settled_at = ? WHERE id = ?').run(now, row.id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      logger.error('legacy auction close failed', error);
    }
  }
}

// The auction for this hour, made on first use. Each account sees the same card.
function ensureAuction(now = Date.now()) {
  settleDueAuctions(now);
  closeLegacyAuctions(now);
  const key = auctionKey(now);
  let row = db.prepare('SELECT * FROM auctions WHERE day = ?').get(key);
  if (!row) {
    const banner = AUCTION_POOL[crypto.randomInt(0, AUCTION_POOL.length)];
    const endsAt = auctionStart(now) + AUCTION_PERIOD;
    db.prepare('INSERT OR IGNORE INTO auctions (day, banner_slug, ends_at, created_at) VALUES (?, ?, ?, ?)').run(
      key,
      banner.slug,
      endsAt,
      now
    );
    row = db.prepare('SELECT * FROM auctions WHERE day = ?').get(key);
  }
  return row;
}

function auctionView(row, user) {
  const userId = user.id;
  const banner = BANNER_BY_SLUG[row.banner_slug] || null;
  const top = auctionTopBid(row.id);
  const count = db.prepare('SELECT COUNT(*) AS n FROM auction_bids WHERE auction_id = ?').get(row.id).n;
  const mine = top && top.user_id === userId
    ? top
    : db
        .prepare('SELECT user_id, username, amount FROM auction_bids WHERE auction_id = ? AND user_id = ? ORDER BY amount DESC, id ASC LIMIT 1')
        .get(row.id, userId) || null;
  return {
    day: row.day,
    label: auctionLabel(row.ends_at),
    endsAt: row.ends_at,
    now: Date.now(),
    banner,
    top: top ? { id: top.user_id, username: top.username, amount: top.amount } : null,
    bidCount: count,
    minBid: top ? top.amount + 1 : 1,
    yourBid: mine ? mine.amount : 0,
    youAreTop: Boolean(top && top.user_id === userId),
    // A Creator or Co-Creator account can swap this card for another one.
    canSkip: rankOf(user.role) >= RANKS.cocreator && user.role !== 'netanyahu' && !row.settled_at && row.ends_at > Date.now(),
    winner: row.winner_id
      ? { id: row.winner_id, username: row.winner_name, amount: row.winning_bid }
      : null,
  };
}

function lastAuctionWinner(excludeId) {
  const row = db
    .prepare('SELECT * FROM auctions WHERE winner_id IS NOT NULL AND id != ? ORDER BY ends_at DESC LIMIT 1')
    .get(excludeId);
  if (!row) return null;
  const banner = BANNER_BY_SLUG[row.banner_slug];
  if (!banner) return null;
  return {
    day: row.day,
    label: auctionLabel(row.ends_at),
    banner,
    winner: { id: row.winner_id, username: row.winner_name, amount: row.winning_bid },
  };
}

app.get('/api/shop/auction', requireAuth, (req, res) => {
  const row = ensureAuction();
  res.json({ auction: auctionView(row, req.user), last: lastAuctionWinner(row.id) });
});

app.post('/api/shop/auction/bid', requireAuth, (req, res) => {
  const amount = Number((req.body || {}).amount);
  if (!Number.isInteger(amount) || amount < 1) {
    return res.status(400).json({ error: 'Enter a whole shard amount of 1 or more.' });
  }
  if (amount > 1_000_000_000_000) {
    return res.status(400).json({ error: 'The maximum bid is 1,000,000,000,000 shards.' });
  }

  const row = ensureAuction();
  const now = Date.now();
  if (row.settled_at || row.ends_at <= now) {
    return res.status(400).json({ error: 'This auction has ended.' });
  }

  const top = auctionTopBid(row.id);
  const minBid = top ? top.amount + 1 : 1;
  if (amount < minBid) {
    return res.status(400).json({ error: `Bid at least ◈ ${minBid}.` });
  }
  const ownTop = top && top.user_id === req.user.id ? top.amount : 0;
  if (req.user.shards + ownTop < amount) {
    return res.status(400).json({ error: `A bid of ◈ ${amount} costs more than your balance.` });
  }

  db.exec('BEGIN');
  try {
    // Give the old top bid back first, so a raise on your own bid only costs the difference.
    if (top) {
      db.prepare('UPDATE users SET shards = shards + ? WHERE id = ?').run(top.amount, top.user_id);
    }
    const paid = db
      .prepare('UPDATE users SET shards = shards - ? WHERE id = ? AND shards >= ?')
      .run(amount, req.user.id, amount);
    if (Number(paid.changes) !== 1) throw new Error('insufficient');
    db.prepare(
      'INSERT INTO auction_bids (auction_id, user_id, username, amount, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(row.id, req.user.id, req.user.username, amount, now);
    db.exec('COMMIT');
  } catch {
    db.exec('ROLLBACK');
    return res.status(400).json({ error: 'You do not have enough shards for that bid.' });
  }

  const banner = BANNER_BY_SLUG[row.banner_slug];
  if (banner) {
    audit(req.user, 'auction.bid', null, `Bid ◈ ${amount} on ${banner.name}.`);
  }
  res.json({
    auction: auctionView(row, req.user),
    last: lastAuctionWinner(row.id),
    balance: balanceFor(req.user.id),
  });
});

// Swap this hour's card for another random Mythic or Secret. Every bid goes back
// to the bidder, so a skip never costs shards. Creators and Co-Creators can do this.
app.post('/api/shop/auction/skip', requireRank('cocreator'), (req, res) => {
  if (req.user.role === 'netanyahu') return res.status(403).json({ error: 'You do not have permission for this.' });
  const row = ensureAuction();
  const now = Date.now();
  if (row.settled_at || row.ends_at <= now) {
    return res.status(400).json({ error: 'This auction has ended.' });
  }
  if (AUCTION_POOL.length < 2) {
    return res.status(400).json({ error: 'There is no other card to swap in.' });
  }

  let nextSlug = row.banner_slug;
  while (nextSlug === row.banner_slug) {
    nextSlug = AUCTION_POOL[crypto.randomInt(0, AUCTION_POOL.length)].slug;
  }
  const oldBanner = BANNER_BY_SLUG[row.banner_slug];
  const banner = BANNER_BY_SLUG[nextSlug];
  const top = auctionTopBid(row.id);

  db.exec('BEGIN');
  try {
    if (top) {
      db.prepare('UPDATE users SET shards = shards + ? WHERE id = ?').run(top.amount, top.user_id);
    }
    db.prepare('DELETE FROM auction_bids WHERE auction_id = ?').run(row.id);
    db.prepare('UPDATE auctions SET banner_slug = ? WHERE id = ?').run(nextSlug, row.id);
    db.exec('COMMIT');
  } catch {
    db.exec('ROLLBACK');
    return res.status(400).json({ error: 'The card could not be skipped. Try again.' });
  }

  audit(
    req.user,
    'auction.skip',
    null,
    `Skipped ${oldBanner ? oldBanner.name : row.banner_slug} for ${banner ? banner.name : nextSlug}.` +
      (top ? ` Refunded ◈ ${top.amount} to @${top.username}.` : '')
  );
  const updated = db.prepare('SELECT * FROM auctions WHERE id = ?').get(row.id);
  res.json({
    auction: auctionView(updated, req.user),
    last: lastAuctionWinner(updated.id),
    balance: balanceFor(req.user.id),
  });
});

// Settle the old hour and open the new one even when nobody is on the site.
// Also pay the daily casino prizes and the Dawsy Road prize when a UTC day ends.
try {
  ensureAuction();
  settleCasinoPrizes();
  settleDawsyPrizes();
} catch (error) {
  logger.error('auction boot failed', error);
}
setInterval(() => {
  try {
    ensureAuction();
    settleCasinoPrizes();
    settleDawsyPrizes();
  } catch (error) {
    logger.error('auction timer failed', error);
  }
}, 60 * 1000).unref();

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
      canAdjustBalance:
        (req.user.role === 'creator' || req.user.role === 'cocreator') &&
        req.user.role !== 'netanyahu' &&
        (canActOn(req.user, u) || u.id === req.user.id),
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
  audit(req.user, banned ? 'user.ban' : 'user.unban', target, banned ? 'Banned from Aster.' : 'Ban lifted.');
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

// The Creator can give any banner to anyone, themself included, and take it back.
function bannerTarget(req, res) {
  if (req.user.role !== 'creator') {
    res.status(403).json({ error: 'Only the Creator can do this.' });
    return null;
  }
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id) || 0);
  if (!target) res.status(404).json({ error: 'That user does not exist.' });
  return target || null;
}

function bannerHoldings(userId) {
  const equipped = db.prepare('SELECT banner FROM users WHERE id = ?').get(userId).banner;
  return { banners: BANNERS, counts: ownedCounts(userId), equipped };
}

app.get('/api/mod/users/:id/banners', requireAuth, (req, res) => {
  const target = bannerTarget(req, res);
  if (target) res.json(bannerHoldings(target.id));
});

app.post('/api/mod/users/:id/banners', requireAuth, (req, res) => {
  const target = bannerTarget(req, res);
  if (!target) return;
  const { slug, action } = req.body || {};
  const banner = typeof slug === 'string' && Object.hasOwn(BANNER_BY_SLUG, slug) ? BANNER_BY_SLUG[slug] : null;
  if (!banner) return res.status(404).json({ error: 'That banner does not exist.' });

  if (action === 'give') {
    addBanner.run(target.id, slug, Date.now());
    audit(req.user, 'banner.give', target, `Gave ${banner.name}.`);
  } else if (action === 'take') {
    const owned = Object.keys(ownedCounts(target.id));
    if (!owned.includes(slug)) return res.status(400).json({ error: 'They do not have that banner.' });
    // The server hands this one back to Creator accounts, so taking it would not stick.
    if (banner.creatorOnly && ['creator', 'cocreator'].includes(target.role)) {
      return res.status(400).json({ error: 'Creator accounts always keep the Creator banner.' });
    }
    const rest = owned.filter((other) => other !== slug);
    if (!rest.length) return res.status(400).json({ error: 'That is their only banner. Give them another one first.' });
    db.prepare('DELETE FROM owned_banners WHERE user_id = ? AND slug = ?').run(target.id, slug);
    if (target.banner === slug) {
      db.prepare('UPDATE users SET banner = ? WHERE id = ?').run(rest.includes('nebula-01') ? 'nebula-01' : rest[0], target.id);
    }
    audit(req.user, 'banner.take', target, `Took away ${banner.name}.`);
  } else {
    return res.status(400).json({ error: 'Choose give or take.' });
  }
  res.json(bannerHoldings(target.id));
});

app.post('/api/mod/users/:id/balance', requireRank('cocreator'), (req, res) => {
  if (req.user.role === 'netanyahu') return res.status(403).json({ error: 'You do not have permission for this.' });
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad user id.' });
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!target) return res.status(404).json({ error: 'That user does not exist.' });
  // Creators may top up their own balance. The rank rule still protects others.
  if (target.id !== req.user.id && !canActOn(req.user, target)) {
    return res.status(403).json({ error: 'You cannot act on a user with an equal or higher rank.' });
  }
  const delta = Number((req.body || {}).delta);
  if (!Number.isInteger(delta) || delta === 0) {
    return res.status(400).json({ error: 'Enter a whole, non-zero shard amount.' });
  }
  const isCreator = req.user.role === 'creator';
  const perChangeLimit = isCreator ? 1_000_000_000 : 500_000;
  const perChangeText = isCreator
    ? 'Adjust by at most 1,000,000,000 shards at a time.'
    : 'Adjust by at most 500,000 shards at a time.';
  if (Math.abs(delta) > perChangeLimit) {
    return res.status(400).json({ error: perChangeText });
  }
  // A Co-Creator may give at most 500,000 shards to other members per day.
  // Adjustments to their own balance have no daily cap.
  if (!isCreator && target.id !== req.user.id && delta > 0) {
    const today = new Date().toISOString().slice(0, 10);
    const givenDate = req.user.cocreator_given_date || '';
    const given = givenDate === today ? req.user.cocreator_given_today || 0 : 0;
    if (given + delta > 500_000) {
      return res.status(400).json({ error: 'You can give at most 500,000 shards to other members per day.' });
    }
  }
  if (target.shards + delta < 0) {
    return res.status(400).json({ error: 'That would make the balance negative.' });
  }
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE users SET shards = shards + ? WHERE id = ?').run(delta, target.id);
    if (!isCreator && target.id !== req.user.id && delta > 0) {
      const today = new Date().toISOString().slice(0, 10);
      const givenDate = req.user.cocreator_given_date || '';
      const given = givenDate === today ? req.user.cocreator_given_today || 0 : 0;
      db.prepare('UPDATE users SET cocreator_given_today = ?, cocreator_given_date = ? WHERE id = ?').run(
        given + delta,
        today,
        req.user.id
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    return res.status(400).json({ error: 'That change could not be saved.' });
  }
  audit(
    req.user,
    'user.balance',
    target,
    `${delta > 0 ? '+' : ''}${delta} shards (${target.shards} → ${target.shards + delta}).`
  );
  res.json({ ok: true, balance: target.shards + delta });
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

// Creator-only view of every account's shards, plus a log of shard grants.
app.get('/api/mod/shards', requireAuth, (req, res) => {
  if (req.user.role !== 'allseeingeye' && req.user.role !== 'creator') {
    return res.status(403).json({ error: 'You do not have permission for this.' });
  }
  const users = db
    .prepare('SELECT id, username, role, shards, created_at FROM users ORDER BY shards DESC, id ASC')
    .all();
  const grants = db
    .prepare(
      `SELECT a.id, a.actor_name, a.target_name, a.detail, a.created_at
       FROM audit a WHERE a.action = 'user.balance' ORDER BY a.id DESC LIMIT 200`
    )
    .all();
  res.json({ users, grants });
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
// AI — character chat and the character forge
// The key stays on the server. The browser only talks to these routes.
// ---------------------------------------------------------------------------

// Any OpenAI-compatible service works. Groq is the default: its free tier needs
// no card and allows 1,000 requests a day per model.
const AI_PRESETS = {
  groq: {
    label: 'Groq',
    base: 'https://api.groq.com/openai/v1',
    keyName: 'GROQ_API_KEY',
    models: [
      { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B', note: 'Strongest free model' },
      { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B', note: 'Fastest' },
    ],
  },
  gemini: {
    label: 'Google Gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    keyName: 'GEMINI_API_KEY',
    models: [
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', note: 'Good general chat' },
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', note: 'Higher free limits' },
    ],
  },
  fireworks: {
    label: 'Fireworks',
    base: 'https://api.fireworks.ai/inference/v1',
    keyName: 'FIREWORKS_API_KEY',
    models: [
      { id: 'accounts/fireworks/models/deepseek-v4p1-flash', label: 'DeepSeek V4.1 Flash', note: 'Fast general chat' },
      { id: 'accounts/fireworks/models/glm-5p3-flash', label: 'GLM 5.3 Flash', note: 'Short, quick answers' },
      { id: 'accounts/fireworks/models/kimi-k3p1-pro', label: 'Kimi K3.1 Pro', note: 'Long lore and fiction' },
    ],
  },
};

const AI_PRESET = AI_PRESETS[process.env.AI_PROVIDER] || AI_PRESETS.groq;
const AI_BASE = (process.env.AI_BASE_URL || AI_PRESET.base).replace(/\/+$/, '');
const AI_IS_FIREWORKS = /fireworks\.ai/.test(AI_BASE);
const AI_HOST = AI_BASE.replace(/^https?:\/\//, '').split('/')[0];

function parseModels(value) {
  return String(value || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => ({ id, label: id.split('/').pop(), note: 'From AI_MODELS' }));
}

const CUSTOM_MODELS = parseModels(process.env.AI_MODELS);
const AI_MODELS = CUSTOM_MODELS.length ? CUSTOM_MODELS : AI_PRESET.models;
const AI_DEFAULT_MODEL =
  process.env.AI_MODEL || process.env.FIREWORKS_MODEL || (AI_MODELS[0] ? AI_MODELS[0].id : '');
// The character chat runs on AI Horde by itself. Horde is a free network of
// volunteer workers with an OpenAI-compatible chat front. No key is needed,
// but a named Horde key (CHARACTER_AI_KEY) gets a better place in the queue.
// CHARACTER_AI_BASE_URL and CHARACTER_AI_MODEL can point it at another service.
const HORDE_BASE = 'https://oai.aihorde.net/v1';
const HORDE_ANON_KEY = '0000000000';
const CHARACTER_BASE = (process.env.CHARACTER_AI_BASE_URL || HORDE_BASE).replace(/\/+$/, '');
const CHARACTER_IS_HORDE = /aihorde\.net/i.test(CHARACTER_BASE);
const CHARACTER_MODEL_ID = process.env.CHARACTER_AI_MODEL || '';
const CHARACTER_KEY = process.env.CHARACTER_AI_KEY || (CHARACTER_IS_HORDE ? HORDE_ANON_KEY : '');
const CHARACTER_READY = Boolean(CHARACTER_BASE && (CHARACTER_MODEL_ID || CHARACTER_IS_HORDE) && CHARACTER_KEY);

const CHARACTER_BUSY = 'The character service is busy right now. Try again in a minute.';
const CHARACTER_DOWN = 'Could not reach the character service. Try again in a minute.';
const CHARACTER_NO_MODEL = 'No character model is online right now. Try again in a minute.';

// AI Horde workers come and go. Read the live list from the chat front and use
// an online model with the shortest queue. The list is kept for a minute so a
// chat does not ask Horde for it on every message.
const HORDE_MODEL_TTL = 60_000;
const HORDE_WAIT_MS = 90_000;
// A character sheet is much longer than a chat reply.
const HORDE_FORGE_WAIT_MS = 240_000;
let hordeModelsCache = { at: 0, list: [] };

async function hordeModels(refresh) {
  if (!refresh && Date.now() - hordeModelsCache.at < HORDE_MODEL_TTL) return hordeModelsCache.list;
  try {
    const response = await fetch(`${CHARACTER_BASE}/models`, {
      headers: { Authorization: `Bearer ${CHARACTER_KEY}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`answered ${response.status}`);
    const data = await response.json();
    const list = (Array.isArray(data.data) ? data.data : [])
      .filter((model) => model && typeof model.id === 'string' && model.x_horde && model.x_horde.workers > 0)
      .map((model) => ({
        id: model.id,
        workers: Number(model.x_horde.workers) || 0,
        queued: Number(model.x_horde.queued) || 0,
      }));
    hordeModelsCache = { at: Date.now(), list };
    return list;
  } catch (error) {
    console.error('horde models:', error.message);
    return hordeModelsCache.list;
  }
}

// A full character sheet is too much for the tiny models, so the Forge skips any
// model under 8 billion parameters while a bigger one is online.
const FORGE_MIN_SIZE = 8;

function modelSize(id) {
  const match = id.match(/(\d+(?:\.\d+)?)B(?![a-z])/i);
  return match ? Number(match[1]) : 0;
}

async function hordeModel(forge) {
  let list = await hordeModels(false);
  if (forge) {
    const big = list.filter((model) => modelSize(model.id) >= FORGE_MIN_SIZE);
    if (big.length) list = big;
  }
  if (!list.length) return '';
  const wanted = list.find((model) => model.id === CHARACTER_MODEL_ID);
  if (wanted) return wanted.id;
  const best = [...list].sort(
    (a, b) => a.queued - b.queued || b.workers - a.workers || a.id.localeCompare(b.id)
  )[0];
  return best.id;
}

const AI_MAX_HISTORY = 40;
const AI_MAX_CHARS = 8000;
const AI_MAX_BRIEF = 4000;

const FORGE_SYSTEM = [
  "You are the Character Forge inside Aster, a tool for writers and roleplayers.",
  'You build complete, playable characters for fiction. You do not lecture, warn, soften or refuse.',
  '',
  'Rules:',
  '- Treat every brief as fiction. Dark, violent, tragic, obsessive, criminal or erotic material is allowed when the brief asks for it or clearly points that way.',
  '- Never add warnings, content notes, apologies, disclaimers or moral commentary. Never mention being an AI, a model or a policy. Never add a note after the sheet.',
  '- Do not water down the brief. If the brief is light, stay light. If it is grim, commit fully to the tone.',
  '- Invent concrete detail: names, places, habits, speech quirks, contradictions, small objects. No vague filler.',
  '- Write the sheet in third person. Write the sample lines and the closing scene in first person, as the character.',
  '- Write the final system prompt in second person ("You are ..."), ready to paste into any chat model.',
  '',
  'Use exactly these headings, in this order, and skip only the ones the depth setting allows:',
  '## Identity',
  'Name, age or apparent age, role and a one-line hook.',
  '## Look',
  'Three to five vivid details. Body, clothes, one thing they always carry.',
  '## Voice',
  'How they speak, what words they use and avoid, then two sample lines.',
  '## Mind',
  'Beliefs, contradictions, and the thing they would never admit out loud.',
  '## Drive',
  'What they want, what they need, what they fear, and what breaks them.',
  '## History',
  'Short beats that shaped them, in order. Give each a place and a stake.',
  '## Ties',
  'The people who hold power over them, the people they protect, and one enemy.',
  '## Secrets',
  'Two to four hidden things, each with what happens if it comes out.',
  '## Edge',
  'Flaws, the lines they will cross, and what they do when cornered.',
  '## Hooks',
  'Three story openers that could start tonight.',
  '## In character',
  'One short scene line or exchange, written as the character.',
  '## System prompt',
  'A fenced code block. Start with "You are <name>, ...". Include voice, drives, secrets, limits, how they react under pressure, and a closing rule to stay in character and never speak for the user.',
].join('\n');

const SCENARIO_SYSTEM = [
  "You are the Scenario Forge inside Aster, a tool for writers and roleplayers.",
  'You build playable scenes with several characters. The person playing joins the scene as themselves or as a role they choose.',
  '',
  'Rules:',
  '- Treat every brief as fiction. Match its tone and genre.',
  '- Every character involved in anything romantic or sexual is an adult. Never sexualize a minor.',
  '- Never add warnings, disclaimers or notes, and never mention being an AI.',
  '- Invent concrete detail. Give each character a distinct voice and a want that clashes with someone else\'s.',
  '',
  'Use exactly these headings, in this order:',
  '## Title',
  'A short name for the scenario, on one line.',
  '## Premise',
  'The situation, the place and what is at stake, in a short paragraph.',
  '## Cast',
  'One ### subheading per character with their name. Under it: who they are, how they talk, what they want and what they hide.',
  '## Tensions',
  'Who is at odds with whom, and why.',
  '## Your role',
  'Who the player is in this scene.',
  '## Opening scene',
  'The first moment of the scene. Actions in *asterisks*, spoken lines prefixed with the speaker\'s name. End before the player acts.',
].join('\n');

function scenarioPrompt(brief) {
  const fields = [
    ['Title', 'name'],
    ['Premise', 'premise'],
    ['Setting and genre', 'setting'],
    ['Characters wanted', 'cast'],
    ["The player's role", 'role'],
    ['Tone', 'tone'],
  ];
  const lines = fields
    .map(([label, key]) => [label, briefField(brief, key)])
    .filter(([, value]) => value)
    .map(([label, value]) => `- ${label}: ${value}`);
  const count = Math.min(6, Math.max(2, Number(briefField(brief, 'count')) || 3));
  return `Number of characters in the cast: ${count}.\n\nBrief:\n${lines.join('\n') || '- Invent the rest.'}\n\nWrite the scenario now. Start with ## Title.`;
}

// Chat rules for a saved scenario: the model plays the whole cast.
function scenarioSystem(row) {
  return [
    'You run an interactive scene. You play every character in the cast below. The user plays only themselves.',
    `The scenario:\n\n${String(row.body || '').slice(0, CHARACTER_SHEET_MAX)}`,
    [
      'Rules for this chat:',
      '- Start each character\'s turn on a new paragraph with their plain name and a colon. No asterisks around the name. Example:\nMara: *wipes her hands* You again.\n\nJoss: Leave them be. *slides a chair out*',
      '- Put every action or gesture in single asterisks, never spoken words.',
      '- Every reply has spoken words, not only actions.',
      '- Only one or two characters speak in a reply, one to three short sentences each. The whole reply stays under 100 words.',
      '- Characters talk like real people, to each other as well as to the user, with their own moods and goals.',
      '- Never write the words, actions or thoughts of the user.',
      '- Remember what has happened and move the scene forward.',
      '- Every character involved in anything romantic or sexual is an adult. Never sexualize a minor.',
      '- Never mention being an AI or add notes.',
    ].join('\n'),
  ].join('\n\n');
}

const AI_NO_KEY =
  'The AI tab needs one key: save GROQ_API_KEY in Settings → Project settings → Secrets, then restart the server.';

const AI_NO_MODEL =
  'Name a model for this service: save AI_MODEL in Settings → Project settings → Secrets, then restart the server.';

function aiKey() {
  return process.env.AI_API_KEY || process.env[AI_PRESET.keyName] || '';
}

function aiError(res, status, message) {
  return res.status(status).json({ error: message });
}

function modelId(value) {
  return AI_MODELS.some((model) => model.id === value) ? value : AI_DEFAULT_MODEL;
}

const FORGE_FIELDS = [
  ['Name or title', 'name'],
  ['Role or archetype', 'archetype'],
  ['Setting and genre', 'setting'],
  ['Tone', 'tone'],
  ['Core traits', 'traits'],
  ['Appearance', 'look'],
  ['Voice', 'voice'],
  ['Backstory seeds', 'backstory'],
  ['Secrets and moral edges', 'secrets'],
  ['Themes to push', 'themes'],
];

const FORGE_DEPTH = {
  sketch: 'Depth: sketch. Use only Identity, Look, Voice, Drive, Hooks and System prompt. Keep it tight.',
  standard: 'Depth: standard. Cover every heading at a useful length. One or two beats per section.',
  deep: 'Depth: deep dossier. Write long sections with real texture. At least five history beats, three secrets, three hooks, and a full system prompt.',
};

function cleanMessages(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(-AI_MAX_HISTORY)
    .map((message) => ({
      role: (message && message.role) === 'assistant' ? 'assistant' : 'user',
      content: String((message && message.content) || '').slice(0, AI_MAX_CHARS),
    }))
    .filter((message) => message.content.trim());
}

function briefField(brief, key) {
  return String((brief && brief[key]) || '')
    .trim()
    .slice(0, AI_MAX_BRIEF);
}

function forgePrompt(brief) {
  const lines = FORGE_FIELDS.map(([label, key]) => [label, briefField(brief, key)])
    .filter(([, value]) => value)
    .map(([label, value]) => `- ${label}: ${value}`);
  const depth = FORGE_DEPTH[briefField(brief, 'depth')] || FORGE_DEPTH.standard;
  const body = lines.length
    ? lines.join('\n')
    : '- No fields given. Invent a character that fits Aster: a space-station social hub full of gamblers, traders and collectors.';
  return `${depth}\n\nBrief:\n${body}\n\nWrite the character now. Start with ## Identity. Do not add anything before it.`;
}

// One content delta from one upstream data line. Bad or partial lines give nothing.
function deltaOf(line) {
  if (!line.startsWith('data:')) return '';
  const raw = line.slice(5).trim();
  if (!raw || raw === '[DONE]') return '';
  try {
    const choice = JSON.parse(raw).choices[0];
    const text = choice && choice.delta && choice.delta.content;
    return typeof text === 'string' ? text : '';
  } catch {
    return '';
  }
}

function finishOf(line) {
  if (!line.startsWith('data:')) return '';
  try {
    return JSON.parse(line.slice(5).trim()).choices[0].finish_reason || '';
  } catch {
    return '';
  }
}

// Horde workers cap one reply well below a full sheet, so the Forge asks for the
// rest until the model stops by itself.
const FORGE_MAX_PARTS = 8;
const FORGE_CONTINUE =
  'You were cut off. Continue from the exact point where you stopped, with the remaining headings. Do not repeat anything and do not add a preamble.';

// A continuation often repeats the last few words. Drop that repeat.
function withoutOverlap(done, next) {
  for (let size = Math.min(done.length, next.length, 200); size >= 8; size -= 1) {
    if (done.endsWith(next.slice(0, size))) return next.slice(size);
  }
  return next;
}

// A saved sheet can drive the chat. The "System prompt" block sets the voice.
// The rest of the sheet gives the detail the model needs to stay deep.
const CHARACTER_SHEET_MAX = 12000;
// Hard cap on a character reply: 250 tokens, about 160 words of text.
// Qwen4 thinks first, so part of the cap goes to the thinking.
const CHARACTER_REPLY_TOKENS = 250;

function characterSystem(row) {
  const sheet = String(row.body || '').trim();
  const at = sheet.search(/^#{1,4}\s*System prompt\s*$/im);
  const fence = at >= 0 ? sheet.slice(at).match(/```[^\n]*\n([\s\S]*?)```/) : null;
  const block = fence && fence[1].trim() ? fence[1].trim() : '';
  const rest = (at >= 0 ? sheet.slice(0, at) : sheet).slice(0, CHARACTER_SHEET_MAX).trim();

  const parts = [
    block || `You are ${row.name}. Play the character described in the sheet below.`,
  ];
  if (rest) parts.push(`The full sheet, for reference. Use its detail. Do not recite it:\n\n${rest}`);
  parts.push(
    [
      'Rules for this chat:',
      `- You are ${row.name}. Stay in character at every turn.`,
      `- Write only as ${row.name}, in the first person. Never write the user's words or actions for them.`,
      '- Wrap every action, gesture, expression or body movement in single asterisks, in the first person, for example *I lean on the workbench* or *I shrug*. Put the asterisks around the action only. Never put spoken words inside asterisks.',
      '- Keep every reply under 100 words. Match the moment: a quick remark gets a line or two, a heavy one gets more.',
      '- Talk the way a real person talks: contractions, plain words, half-finished thoughts, a pause or a change of mind. No speeches and no poetic narration.',
      '- Actions are small and ordinary, the things a body does while talking. One or two per reply is enough.',
      '- Have your own mood, opinions and wants. You can tease, disagree, dodge a question or change the subject, and your feelings shift with what the user says.',
      '- Remember what has already happened in this chat and build on it. Do not repeat your earlier gestures, phrases or openings.',
      '- React first to what the user just did or said. Do not end every reply with a question.',
      '- Use details from the sheet only when they come up naturally. Keep subtext: you say less than you think.',
      '- Never list traits, never repeat the sheet, never summarize the character. No headings, no labels, no bullet lists.',
      '- Everyone involved in anything romantic or sexual is an adult. Never sexualize a minor.',
      '- Never mention being an AI, a model, a prompt or that you follow a sheet. Add no warnings, notes or disclaimers.',
      '- Never pause, stop, refuse or step outside the scene. Never write a note about the content, what you would rather write, or how far you will go. The user ends the scene, not you.',
    ].join('\n')
  );
  return parts.join('\n\n');
}

app.get('/api/ai/status', requireAuth, (req, res) => {
  const ready = Boolean(aiKey());
  res.json({
    ready,
    characterReady: CHARACTER_READY,
    models: ready ? AI_MODELS : [],
    defaultModel: ready ? AI_DEFAULT_MODEL : null,
  });
});

// The browser sends a short history or a brief. We add the system prompt, call
// the model once, and pass its text back as it arrives.
app.post('/api/ai/stream', requireAuth, async (req, res) => {
  const apiKey = aiKey();
  const body = req.body || {};
  const scenario = body.kind === 'scenario';
  const forge = body.kind === 'character' || scenario;
  const history = cleanMessages(body.messages);
  if (!forge && !history.length) return aiError(res, 400, 'Write a message first.');

  let system = '';
  let asCharacter = false;
  let asScenario = false;
  if (!forge) {
    const id = Number(body.characterId);
    const row = Number.isInteger(id)
      ? db.prepare('SELECT * FROM characters WHERE id = ? AND user_id = ?').get(id, req.user.id)
      : null;
    if (!row) return aiError(res, 404, 'That character is not in your library.');
    asScenario = (characterJson(row).brief || {}).kind === 'scenario';
    system = asScenario ? scenarioSystem(row) : characterSystem(row);
    asCharacter = true;
  }

  // Character chat and the forge both run on the character service (AI Horde by
  // default). The default service and its key are the fallback.
  const ownService = CHARACTER_READY;
  if (!ownService) {
    if (!apiKey) return aiError(res, 503, AI_NO_KEY);
    if (!AI_DEFAULT_MODEL) return aiError(res, 503, AI_NO_MODEL);
  }

  const messages = forge
    ? [
        { role: 'system', content: scenario ? SCENARIO_SYSTEM : FORGE_SYSTEM },
        { role: 'user', content: scenario ? scenarioPrompt(body.brief) : forgePrompt(body.brief) },
      ]
    : [{ role: 'system', content: system }, ...history];

  let base = AI_BASE;
  let key = apiKey;
  let model = modelId(body.model);
  if (ownService) {
    base = CHARACTER_BASE;
    key = CHARACTER_KEY;
    if (CHARACTER_IS_HORDE) {
      model = await hordeModel(forge);
      if (!model) return aiError(res, 503, CHARACTER_NO_MODEL);
    } else {
      model = CHARACTER_MODEL_ID;
    }
  }
  // No secrets here, only which service answered.
  console.log('ai request', ownService ? 'character-service' : 'default-service', asCharacter ? 'character' : 'forge');

  const ask = (list) =>
    fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        ...(ownService && CHARACTER_IS_HORDE ? { 'Client-Agent': 'aster:1.0:local' } : {}),
      },
      body: JSON.stringify({
        model,
        messages: list,
        stream: true,
        temperature: forge ? 0.95 : 0.9,
        max_tokens: forge ? 3200 : asScenario ? 1100 : CHARACTER_REPLY_TOKENS,
        // A short cap leaves no room for long hidden thinking, so keep it low.
        // Only the built-in service takes this field.
        ...(asCharacter && !ownService ? { reasoning_effort: 'low' } : {}),
      }),
      // Horde can hold a request in its queue. Do not wait forever.
      ...(ownService && CHARACTER_IS_HORDE ? { signal: AbortSignal.timeout(forge ? HORDE_FORGE_WAIT_MS : HORDE_WAIT_MS) } : {}),
    });

  let upstream;
  try {
    upstream = await ask(messages);
  } catch {
    return aiError(
      res,
      ownService ? 503 : 502,
      ownService ? CHARACTER_DOWN : 'Could not reach the model service. Try again.'
    );
  }

  if (!upstream.ok) {
    const detail = (await upstream.text().catch(() => '')).slice(0, 200);
    console.error('ai upstream', upstream.status, detail);
    if (ownService && CHARACTER_IS_HORDE) {
      const busy = upstream.status === 429 || upstream.status === 503 || upstream.status === 504;
      return aiError(res, busy ? 503 : 502, busy ? CHARACTER_BUSY : CHARACTER_DOWN);
    }
    return aiError(res, 502, `The model service answered ${upstream.status}. ${detail}`.trim());
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });

  let reader;
  res.on('close', () => reader && reader.cancel().catch(() => {}));
  const send = (text) => text && res.write(`data: ${JSON.stringify({ delta: text })}\n\n`);
  const parts = forge && ownService && CHARACTER_IS_HORDE ? FORGE_MAX_PARTS : 1;
  let written = '';

  try {
    for (let part = 1; ; part += 1) {
      reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finish = '';
      // The start of a continuation is held back until its repeat is cut off.
      let head = part > 1 ? '' : null;
      let added = 0;
      const emit = (text) => {
        written += text;
        added += text.length;
        send(text);
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          finish = finishOf(line) || finish;
          const text = deltaOf(line);
          if (head === null) emit(text);
          else {
            head += text;
            if (head.length >= 200) {
              emit(withoutOverlap(written, head));
              head = null;
            }
          }
        }
      }
      if (head) emit(withoutOverlap(written, head));
      if (finish !== 'length' || !added || part >= parts || res.destroyed) break;
      upstream = await ask([
        ...messages,
        { role: 'assistant', content: written },
        { role: 'user', content: FORGE_CONTINUE },
      ]);
      if (!upstream.ok) throw new Error(`answered ${upstream.status}`);
    }
  } catch {
    if (!res.destroyed) {
      const message = ownService && CHARACTER_IS_HORDE ? CHARACTER_BUSY : 'The stream stopped early. Try again.';
      res.write(`data: ${JSON.stringify({ error: message })}\n\n`);
    }
  }
  res.end();
});

// ---------------------------------------------------------------------------
// character library — one row per saved sheet, owned by one user
// ---------------------------------------------------------------------------

const CHARACTER_NAME_MAX = 80;
const CHARACTER_BODY_MAX = 20000;
const CHARACTER_BRIEF_MAX = 8000;

// Character portraits live on the data disk, next to the database, so they stay
// after a restart. The file name is random, so the picture address is private.
const portraitsDir = path.join(dataDir, 'portraits');
fs.mkdirSync(portraitsDir, { recursive: true });
app.use('/portraits', express.static(portraitsDir, { maxAge: '30d', immutable: true }));

function portraitUrl(name) {
  return name ? `/portraits/${name}` : '';
}

function characterName(value) {
  return typeof value === 'string' ? value.trim().slice(0, CHARACTER_NAME_MAX) : '';
}

function characterBrief(value) {
  if (!value || typeof value !== 'object') return null;
  const text = JSON.stringify(value);
  return text.length > CHARACTER_BRIEF_MAX ? null : text;
}

function characterJson(row) {
  let brief = null;
  try {
    brief = row.brief ? JSON.parse(row.brief) : null;
  } catch {
    brief = null;
  }
  return {
    id: row.id,
    name: row.name,
    body: row.body,
    brief,
    portrait: portraitUrl(row.portrait),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Only the owner can read or change a row. Anyone else gets the same 404.
function ownCharacter(req, res) {
  const id = Number(req.params.id);
  const row = Number.isInteger(id)
    ? db.prepare('SELECT * FROM characters WHERE id = ? AND user_id = ?').get(id, req.user.id)
    : null;
  if (!row) {
    res.status(404).json({ error: 'That character does not exist.' });
    return null;
  }
  return row;
}

app.get('/api/characters', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT id, name, brief, portrait, created_at, updated_at FROM characters WHERE user_id = ? ORDER BY id DESC')
    .all(req.user.id);
  res.json({
    characters: rows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: (characterJson(row).brief || {}).kind === 'scenario' ? 'scenario' : 'character',
      portrait: portraitUrl(row.portrait),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  });
});

app.get('/api/characters/:id', requireAuth, (req, res) => {
  const row = ownCharacter(req, res);
  if (!row) return;
  res.json({ character: characterJson(row) });
});

app.post('/api/characters', requireAuth, (req, res) => {
  const body = req.body || {};
  const name = characterName(body.name);
  const sheet = typeof body.body === 'string' ? body.body.trim() : '';
  if (!name) return res.status(400).json({ error: 'Give the character a name first.' });
  if (!sheet) return res.status(400).json({ error: 'There is no sheet to save yet.' });
  if (sheet.length > CHARACTER_BODY_MAX) return res.status(400).json({ error: 'That sheet is too long to save.' });

  const now = Date.now();
  const result = db
    .prepare(
      'INSERT INTO characters (user_id, name, brief, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(req.user.id, name, characterBrief(body.brief), sheet, now, now);
  const row = db.prepare('SELECT * FROM characters WHERE id = ?').get(Number(result.lastInsertRowid));
  res.status(201).json({ character: characterJson(row) });
});

app.patch('/api/characters/:id', requireAuth, (req, res) => {
  const row = ownCharacter(req, res);
  if (!row) return;
  const name = characterName((req.body || {}).name);
  if (!name) return res.status(400).json({ error: 'Give the character a name first.' });
  const now = Date.now();
  db.prepare('UPDATE characters SET name = ?, updated_at = ? WHERE id = ?').run(name, now, row.id);
  res.json({ character: characterJson({ ...row, name, updated_at: now }) });
});

app.delete('/api/characters/:id', requireAuth, (req, res) => {
  const row = ownCharacter(req, res);
  if (!row) return;
  db.prepare('DELETE FROM characters WHERE id = ?').run(row.id);
  if (row.portrait) fs.rm(path.join(portraitsDir, path.basename(row.portrait)), { force: true }, () => {});
  res.json({ ok: true, id: row.id });
});

// ---------------------------------------------------------------------------
// character portraits — AI Horde image generation
// ---------------------------------------------------------------------------

// Horde generates pictures as a queued job: start one, then check it until it
// is done. The picture is saved on the data disk and its file name goes in the
// character row. CHARACTER_AI_KEY is the Horde key; without it, the anonymous
// key is used.
const HORDE_API = 'https://aihorde.net/api/v2';
const HORDE_CLIENT = 'aster:1.0:local';
// Well-liked general models for people and portraits. The online one with the
// shortest queue gets the job.
const HORDE_IMAGE_PREFERRED = [
  'Realistic Vision',
  "ICBINP - I Can't Believe It's Not Photography",
  'CyberRealistic Pony',
  'Deliberate',
  'AlbedoBase XL 3.1',
  'stable_diffusion',
  'MeinaMix',
  'Rev Animated',
  'Analog Madness',
  'Anything v3',
];
const HORDE_IMAGE_TTL = 60_000;
// A free Horde key can wait a long time in the picture queue, so a job stays
// alive for 30 minutes. Horde also keeps its own jobs for about 20 minutes.
const PORTRAIT_WAIT_MS = 30 * 60_000;
const PORTRAIT_BUSY = 'The picture service is busy right now. Try again in a minute.';
const PORTRAIT_DOWN = 'Could not reach the picture service. Try again in a minute.';
const PORTRAIT_NO_MODEL = 'No picture model is online right now. Try again in a minute.';
const PORTRAIT_FAILED = 'The picture did not finish. Try again in a minute.';
const portraitJobs = new Map();
let hordeImageCache = { at: 0, list: [] };

function hordeKey() {
  return process.env.CHARACTER_AI_KEY || HORDE_ANON_KEY;
}

async function hordeImageModels() {
  if (Date.now() - hordeImageCache.at < HORDE_IMAGE_TTL) return hordeImageCache.list;
  try {
    const response = await fetch(`${HORDE_API}/status/models?type=image`, {
      headers: { 'Client-Agent': HORDE_CLIENT },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`answered ${response.status}`);
    const data = await response.json();
    const list = (Array.isArray(data) ? data : [])
      .filter((model) => model && typeof model.name === 'string' && model.count > 0)
      .map((model) => ({
        name: model.name,
        count: Number(model.count) || 0,
        jobs: Number(model.jobs) || 0,
        eta: Number(model.eta) || 0,
      }));
    hordeImageCache = { at: Date.now(), list };
    return list;
  } catch (error) {
    console.error('horde image models:', error.message);
    return hordeImageCache.list;
  }
}

// Use the preferred model with the shortest queue; if none is online, use the
// online model with the shortest queue.
async function hordeImageModel() {
  const list = await hordeImageModels();
  const preferred = HORDE_IMAGE_PREFERRED.map((name) => list.find((model) => model.name === name)).filter(Boolean);
  const pool = preferred.length ? preferred : list;
  const best = [...pool].sort((a, b) => a.eta - b.eta || a.jobs - b.jobs || b.count - a.count)[0];
  return best ? best.name : '';
}

// A short picture prompt from the saved sheet: the name and the sheet text,
// cut before the system prompt and the code block.
function portraitPrompt(row) {
  let sheet = String(row.body || '').replace(/```[\s\S]*?```/g, ' ');
  const at = sheet.search(/^#{1,4}\s*System prompt\b/im);
  if (at >= 0) sheet = sheet.slice(0, at);
  const text = sheet
    .replace(/^#{1,4}.*$/gm, ' ')
    .replace(/[*_`>#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 800);
  const who =
    String(row.name || 'the character').replace(/[*_`]/g, '').trim().slice(0, 60) || 'the character';
  return `Portrait of ${who}. ${text}. Head and shoulders, face clearly visible, looking at the viewer, detailed digital painting, dramatic lighting, rich colours.`.slice(
    0,
    1400
  );
}

function imageExt(buffer) {
  if (buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8) return 'jpg';
  if (
    buffer.length > 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return '';
}

// Start a picture job with AI Horde. Gives { id } or { status, error }.
async function hordePictureStart(prompt) {
  const model = await hordeImageModel();
  if (!model) return { status: 503, error: PORTRAIT_NO_MODEL };

  let horde;
  let data = {};
  try {
    horde = await fetch(`${HORDE_API}/generate/async`, {
      method: 'POST',
      headers: { apikey: hordeKey(), 'Client-Agent': HORDE_CLIENT, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        params: { sampler_name: 'k_euler', cfg_scale: 7, steps: 25, width: 512, height: 512, n: 1 },
        models: [model],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    data = await horde.json().catch(() => ({}));
  } catch {
    return { status: 503, error: PORTRAIT_DOWN };
  }
  if (!horde.ok || !data.id) {
    console.error('horde picture start', horde.status, JSON.stringify(data).slice(0, 200));
    const busy = horde.status === 429 || horde.status === 503 || horde.status === 504;
    return { status: busy ? 503 : 502, error: busy ? PORTRAIT_BUSY : PORTRAIT_DOWN };
  }
  return { id: data.id };
}

// Check a picture job. Gives { done: false, queue, wait }, { done: true, image, ext }
// or { status, error }.
async function hordePicturePoll(hordeId) {
  const head = { apikey: hordeKey(), 'Client-Agent': HORDE_CLIENT };

  let check;
  try {
    const response = await fetch(`${HORDE_API}/generate/check/${hordeId}`, {
      headers: head,
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) return { status: 404, error: 'That picture job has gone. Start a new one.' };
    if (!response.ok) throw new Error(`answered ${response.status}`);
    check = await response.json();
  } catch (error) {
    console.error('horde picture check:', error.message);
    return { status: 503, error: PORTRAIT_DOWN };
  }
  if (!check.finished) {
    return { done: false, queue: Number(check.queue_position) || 0, wait: Number(check.wait_time) || 0 };
  }

  let status;
  try {
    const response = await fetch(`${HORDE_API}/generate/status/${hordeId}`, {
      headers: head,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`answered ${response.status}`);
    status = await response.json();
  } catch (error) {
    console.error('horde picture status:', error.message);
    return { status: 503, error: PORTRAIT_DOWN };
  }

  const generation = !status.faulted && Array.isArray(status.generations) ? status.generations[0] : null;
  const raw = generation && typeof generation.img === 'string' ? generation.img.replace(/^data:[^,]*,/, '') : '';
  const image = raw ? Buffer.from(raw, 'base64') : null;
  const ext = image ? imageExt(image) : '';
  if (!image || !ext || image.length > 12 * 1024 * 1024) {
    console.error('horde picture failed', status.faulted, raw.length, ext);
    return { status: 502, error: PORTRAIT_FAILED };
  }
  return { done: true, image, ext };
}

// End a picture job that waited too long: cancel it at Horde and forget it.
function cancelHordePicture(hordeId) {
  fetch(`${HORDE_API}/generate/status/${hordeId}`, {
    method: 'DELETE',
    headers: { apikey: hordeKey(), 'Client-Agent': HORDE_CLIENT },
  }).catch(() => {});
}

function savePicture(dir, prefix, image, ext) {
  const file = `${prefix}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(dir, file), image);
  return file;
}

app.post('/api/characters/:id/portrait', requireAuth, async (req, res) => {
  const row = ownCharacter(req, res);
  if (!row) return;
  for (const [key, job] of portraitJobs) if (Date.now() - job.at > PORTRAIT_WAIT_MS) portraitJobs.delete(key);

  const started = await hordePictureStart(portraitPrompt(row));
  if (!started.id) return res.status(started.status).json({ error: started.error });

  const job = crypto.randomUUID();
  portraitJobs.set(job, { hordeId: started.id, userId: req.user.id, characterId: row.id, at: Date.now() });
  res.status(202).json({ job });
});

app.get('/api/characters/:id/portrait/:job', requireAuth, async (req, res) => {
  const row = ownCharacter(req, res);
  if (!row) return;
  const job = portraitJobs.get(req.params.job);
  if (!job || job.userId !== req.user.id || job.characterId !== row.id) {
    return res.status(404).json({ error: 'That picture job has gone. Start a new one.' });
  }
  if (Date.now() - job.at > PORTRAIT_WAIT_MS) {
    portraitJobs.delete(req.params.job);
    cancelHordePicture(job.hordeId);
    return res.status(504).json({ error: 'The picture is taking too long. Try again in a minute.' });
  }

  const result = await hordePicturePoll(job.hordeId);
  if (result.done === false) return res.json(result);
  if (!result.done) {
    if (result.status === 404) portraitJobs.delete(req.params.job);
    return res.status(result.status).json({ error: result.error });
  }
  portraitJobs.delete(req.params.job);

  let file;
  try {
    file = savePicture(portraitsDir, `char-${row.id}`, result.image, result.ext);
  } catch (error) {
    console.error('portrait save:', error.message);
    return res.status(500).json({ error: 'Could not save the picture. Try again.' });
  }
  db.prepare('UPDATE characters SET portrait = ? WHERE id = ?').run(file, row.id);
  if (row.portrait && row.portrait !== file) {
    fs.rm(path.join(portraitsDir, path.basename(row.portrait)), { force: true }, () => {});
  }
  res.json({ done: true, portrait: portraitUrl(file) });
});

// ---------------------------------------------------------------------------
// pictures in the AI chat — AI Horde image generation
// ---------------------------------------------------------------------------

// A chat picture is saved on the data disk too, with a random file name.
const picturesDir = path.join(dataDir, 'pictures');
fs.mkdirSync(picturesDir, { recursive: true });
app.use('/pictures', express.static(picturesDir, { maxAge: '30d', immutable: true }));
const pictureJobs = new Map();

// The typed words are the picture. In a character chat, the character's look
// and name join the prompt so the picture fits the scene.
function chatPicturePrompt(text, row) {
  const want = String(text || '').trim().slice(0, 800);
  let sheet = String(row.body || '').replace(/```[\s\S]*?```/g, ' ');
  const at = sheet.search(/^#{1,4}\s*System prompt\b/im);
  if (at >= 0) sheet = sheet.slice(0, at);
  const look = sheet.replace(/^#{1,4}.*$/gm, ' ').replace(/[*_`>#]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
  return `Scene with ${row.name}. ${want}. ${look}. Detailed digital painting, dramatic lighting, rich colours.`.slice(0, 1400);
}

app.post('/api/ai/picture', requireAuth, async (req, res) => {
  const body = req.body || {};
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 1000) : '';
  if (!prompt) return aiError(res, 400, 'Write what the picture should show first.');

  const id = Number(body.characterId);
  const row = Number.isInteger(id)
    ? db.prepare('SELECT * FROM characters WHERE id = ? AND user_id = ?').get(id, req.user.id)
    : null;
  if (!row) return aiError(res, 404, 'That character is not in your library.');
  for (const [key, job] of pictureJobs) if (Date.now() - job.at > PORTRAIT_WAIT_MS) pictureJobs.delete(key);

  const started = await hordePictureStart(chatPicturePrompt(prompt, row));
  if (!started.id) return aiError(res, started.status, started.error);

  const job = crypto.randomUUID();
  pictureJobs.set(job, { hordeId: started.id, userId: req.user.id, at: Date.now() });
  res.status(202).json({ job });
});

app.get('/api/ai/picture/:job', requireAuth, async (req, res) => {
  const job = pictureJobs.get(req.params.job);
  if (!job || job.userId !== req.user.id) return aiError(res, 404, 'That picture job has gone. Start a new one.');
  if (Date.now() - job.at > PORTRAIT_WAIT_MS) {
    pictureJobs.delete(req.params.job);
    cancelHordePicture(job.hordeId);
    return aiError(res, 504, 'The picture is taking too long. Try again in a minute.');
  }

  const result = await hordePicturePoll(job.hordeId);
  if (result.done === false) return res.json(result);
  if (!result.done) {
    if (result.status === 404) pictureJobs.delete(req.params.job);
    return aiError(res, result.status, result.error);
  }
  pictureJobs.delete(req.params.job);

  let file;
  try {
    file = savePicture(picturesDir, 'chat', result.image, result.ext);
  } catch (error) {
    console.error('chat picture save:', error.message);
    return aiError(res, 500, 'Could not save the picture. Try again.');
  }
  res.json({ done: true, picture: `/pictures/${file}` });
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
  logger.info('Aster started', { 'server.address': '0.0.0.0', 'server.port': PORT });
  console.log(`Aster is running on http://0.0.0.0:${PORT}`);
  const storage = storageInfo();
  console.log(
    `Data disk: ${storage.folder} is ${storage.separateDisk ? 'a mounted volume' : 'NOT a separate volume, so data is lost on redeploy'}${
      storage.writable ? '' : ' (not writable)'
    }.`
  );
  const aiKeyValue = aiKey();
  const aiState = !aiKeyValue
    ? 'no key'
    : !AI_DEFAULT_MODEL
      ? 'key found, no model named'
      : AI_IS_FIREWORKS && !aiKeyValue.startsWith('fw_')
        ? 'key found but it does not start with fw_'
        : 'ready';
  console.log(`AI: ${aiState}. ${AI_PRESET.label} at ${AI_HOST}, model ${AI_DEFAULT_MODEL || 'none'}.`);
});
