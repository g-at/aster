'use strict';

// Private group chats: a few people in one conversation, with unread counts.
// Registered from server.js so the main file stays short.

const { groupStreak } = require('./chat-extras');

const GROUP_NAME_MAX = 48;
const GROUP_MAX_MEMBERS = 20;
const GROUP_BODY_MAX = 500;

function groupMembers(db, groupId) {
  return db
    .prepare(
      `SELECT u.id, u.username, u.role, u.banner, u.avatar, u.title
       FROM group_members gm JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = ? AND u.banned = 0
       ORDER BY u.username COLLATE NOCASE`
    )
    .all(groupId);
}

function groupInfo(db, groupId) {
  const row = db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId);
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    createdAt: row.created_at,
    members: groupMembers(db, row.id),
    streak: groupStreak(db, row.id),
  };
}

function isGroupMember(db, groupId, userId) {
  return Boolean(
    db.prepare('SELECT 1 AS yes FROM group_members WHERE group_id = ? AND user_id = ?').get(groupId, userId)
  );
}

function groupUnreadCount(db, userId, groupId) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c FROM group_messages m
       WHERE m.group_id = ? AND m.user_id != ?
         AND m.id > COALESCE((SELECT last_id FROM group_reads WHERE user_id = ? AND group_id = ?), 0)`
    )
    .get(groupId, userId, userId, groupId);
  return row ? row.c : 0;
}

function markGroupRead(db, userId, groupId) {
  const row = db.prepare('SELECT MAX(id) AS last FROM group_messages WHERE group_id = ?').get(groupId);
  const last = row && row.last ? row.last : 0;
  db.prepare(
    `INSERT INTO group_reads (user_id, group_id, last_id) VALUES (?, ?, ?)
     ON CONFLICT (user_id, group_id) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)`
  ).run(userId, groupId, last);
  return last;
}

function groupMessage(db, id) {
  return db
    .prepare(
      `SELECT m.id, m.body, m.image, m.created_at, m.group_id, m.user_id,
              u.username, u.role, u.banner, u.avatar, u.title
       FROM group_messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?`
    )
    .get(id);
}

function registerGroupRoutes(app, { db, requireAuth, audit, readChatImage, addScore }) {
  // The groups you are in, newest activity first.
  app.get('/api/groups', requireAuth, (req, res) => {
    const rows = db
      .prepare(
        `SELECT g.id, g.name, g.owner_id, g.created_at,
           (SELECT m.body FROM group_messages m WHERE m.group_id = g.id ORDER BY m.id DESC LIMIT 1) AS last_body,
           (SELECT m.image FROM group_messages m WHERE m.group_id = g.id ORDER BY m.id DESC LIMIT 1) AS last_image,
           (SELECT m.created_at FROM group_messages m WHERE m.group_id = g.id ORDER BY m.id DESC LIMIT 1) AS last_at,
           (SELECT COUNT(*) FROM group_members gm2 WHERE gm2.group_id = g.id) AS member_count
         FROM groups g JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ?
         ORDER BY COALESCE(last_at, g.created_at) DESC`
      )
      .all(req.user.id);
    res.json({
      groups: rows.map((row) => ({
        ...row,
        unread: groupUnreadCount(db, req.user.id, row.id),
        streak: groupStreak(db, row.id),
      })),
    });
  });

  app.post('/api/groups', requireAuth, (req, res) => {
    const rawName = (req.body || {}).name;
    const name = typeof rawName === 'string' ? rawName.replace(/\s+/g, ' ').trim().slice(0, GROUP_NAME_MAX) : '';
    if (!name) return res.status(400).json({ error: 'Give the group a name.' });

    const asked = Array.isArray((req.body || {}).members) ? (req.body || {}).members : [];
    const ids = new Set();
    for (const value of asked) {
      const id = Number(value);
      if (!Number.isInteger(id) || id === req.user.id) continue;
      const row = db.prepare('SELECT id FROM users WHERE id = ? AND banned = 0').get(id);
      if (row) ids.add(id);
    }
    if (!ids.size) return res.status(400).json({ error: 'Pick at least one other person.' });
    if (ids.size + 1 > GROUP_MAX_MEMBERS) {
      return res.status(400).json({ error: `A group can hold ${GROUP_MAX_MEMBERS} people.` });
    }

    const now = Date.now();
    const result = db.prepare('INSERT INTO groups (name, owner_id, created_at) VALUES (?, ?, ?)').run(name, req.user.id, now);
    const groupId = Number(result.lastInsertRowid);
    const add = db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)');
    add.run(groupId, req.user.id, now);
    for (const id of ids) add.run(groupId, id, now);
    markGroupRead(db, req.user.id, groupId);
    res.status(201).json({ group: groupInfo(db, groupId) });
  });

  app.get('/api/groups/:id', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad group id.' });
    if (!isGroupMember(db, id, req.user.id)) return res.status(404).json({ error: 'That group does not exist.' });
    const group = groupInfo(db, id);
    if (!group) return res.status(404).json({ error: 'That group does not exist.' });
    res.json({ group, unread: groupUnreadCount(db, req.user.id, id) });
  });

  app.post('/api/groups/:id/members', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad group id.' });
    if (!isGroupMember(db, id, req.user.id)) return res.status(404).json({ error: 'That group does not exist.' });
    const group = groupInfo(db, id);
    if (!group) return res.status(404).json({ error: 'That group does not exist.' });
    if (group.members.length >= GROUP_MAX_MEMBERS) {
      return res.status(400).json({ error: `A group can hold ${GROUP_MAX_MEMBERS} people.` });
    }
    const userId = Number((req.body || {}).userId);
    if (!Number.isInteger(userId)) return res.status(400).json({ error: 'Pick a person.' });
    const target = db.prepare('SELECT * FROM users WHERE id = ? AND banned = 0').get(userId);
    if (!target) return res.status(404).json({ error: 'That person does not exist.' });
    if (isGroupMember(db, id, userId)) return res.status(409).json({ error: 'They are already in this group.' });
    db.prepare('INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)').run(id, userId, Date.now());
    audit(req.user, 'group.add', target, `Added to group "${group.name}".`);
    res.json({ group: groupInfo(db, id) });
  });

  app.post('/api/groups/:id/leave', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad group id.' });
    if (!isGroupMember(db, id, req.user.id)) return res.status(404).json({ error: 'That group does not exist.' });
    db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(id, req.user.id);
    // A group with nobody left is deleted, with its messages.
    const left = db.prepare('SELECT COUNT(*) AS c FROM group_members WHERE group_id = ?').get(id).c;
    if (!left) {
      db.prepare('DELETE FROM group_messages WHERE group_id = ?').run(id);
      db.prepare('DELETE FROM group_reads WHERE group_id = ?').run(id);
      db.prepare('DELETE FROM groups WHERE id = ?').run(id);
    }
    res.json({ ok: true });
  });

  app.get('/api/groups/:id/messages', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad group id.' });
    if (!isGroupMember(db, id, req.user.id)) return res.status(404).json({ error: 'That group does not exist.' });
    const after = Math.max(0, Number(req.query.after) || 0);
    const rows = db
      .prepare(
        `SELECT m.id, m.body, m.image, m.created_at, m.group_id, m.user_id,
                u.username, u.role, u.banner, u.avatar, u.title
         FROM group_messages m JOIN users u ON u.id = m.user_id
         WHERE m.group_id = ? AND m.id > ? ORDER BY m.id ASC LIMIT 300`
      )
      .all(id, after);
    res.json({ messages: rows, group: groupInfo(db, id) });
  });

  app.post('/api/groups/:id/messages', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad group id.' });
    if (!isGroupMember(db, id, req.user.id)) return res.status(404).json({ error: 'That group does not exist.' });
    if (req.user.muted_until > Date.now()) {
      return res.status(403).json({ error: 'You are muted from chat.', mutedUntil: req.user.muted_until });
    }
    const body = typeof (req.body || {}).body === 'string' ? req.body.body.trim().slice(0, GROUP_BODY_MAX) : '';
    const picture = readChatImage((req.body || {}).image);
    if (picture.error) {
      return res.status(picture.status || 400).json({ error: picture.error });
    }
    if (!body && !picture.image) {
      return res.status(400).json({ error: 'Write a message or pick a picture first.' });
    }
    const result = db
      .prepare('INSERT INTO group_messages (group_id, user_id, body, image, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, req.user.id, body, picture.image, Date.now());
    // A point for the sender and one for each person who gets the message.
    addScore(db, req.user.id, 1);
    for (const member of groupMembers(db, id)) {
      if (member.id !== req.user.id) addScore(db, member.id, 1);
    }
    res.status(201).json({ message: groupMessage(db, Number(result.lastInsertRowid)) });
  });

  app.post('/api/groups/:id/read', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad group id.' });
    if (!isGroupMember(db, id, req.user.id)) return res.status(404).json({ error: 'That group does not exist.' });
    res.json({ readUpTo: markGroupRead(db, req.user.id, id) });
  });
}

module.exports = { registerGroupRoutes, groupUnreadCount };
