'use strict';

// Shared helpers for chat pictures, streaks and the activity score.

const DAY = 24 * 60 * 60 * 1000;

// A picture the browser already shrank. About 1.1 MB of picture data.
const CHAT_IMAGE_MAX = 1_500_000;
const PHOTO_PATTERN = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

// Returns { image } on success, or { error, status } when the value is bad.
function readChatImage(raw) {
  if (raw === undefined || raw === null || raw === '') return { image: '' };
  if (typeof raw !== 'string') return { error: 'That picture could not be read.' };
  const image = raw.trim();
  if (!image) return { image: '' };
  if (!PHOTO_PATTERN.test(image)) {
    return { error: 'Use a PNG, JPEG or WebP picture.' };
  }
  if (image.length > CHAT_IMAGE_MAX) {
    return { error: 'That picture is too big. Use a smaller one.', status: 413 };
  }
  return { image };
}

function dayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

// A streak is the run of days with a message from at least two people.
// It still counts when the last such day was yesterday.
function streakFromDays(days) {
  const active = new Set(days);
  const today = Date.now();
  const todayKey = dayKey(today);
  const yesterday = today - DAY;
  let cursor = null;
  if (active.has(todayKey)) cursor = today;
  else if (active.has(dayKey(yesterday))) cursor = yesterday;
  if (cursor === null) return { days: 0, activeToday: false };
  let count = 0;
  while (active.has(dayKey(cursor))) {
    count += 1;
    cursor -= DAY;
  }
  return { days: count, activeToday: active.has(todayKey) };
}

function dmStreak(db, a, b) {
  const rows = db
    .prepare(
      `SELECT day FROM (
         SELECT date(m.created_at / 1000, 'unixepoch') AS day, m.sender_id AS who
         FROM dm_messages m
         WHERE (m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?)
       ) GROUP BY day HAVING COUNT(DISTINCT who) >= 2`
    )
    .all(a, b, b, a);
  return streakFromDays(rows.map((row) => row.day));
}

function groupStreak(db, groupId) {
  const rows = db
    .prepare(
      `SELECT date(m.created_at / 1000, 'unixepoch') AS day
       FROM group_messages m WHERE m.group_id = ?
       GROUP BY day HAVING COUNT(DISTINCT m.user_id) >= 2`
    )
    .all(groupId);
  return streakFromDays(rows.map((row) => row.day));
}

// One point for a message you send, and one for a message you get.
function addScore(db, userId, points = 1) {
  if (!userId || !points) return;
  db.prepare('UPDATE users SET score = score + ? WHERE id = ?').run(points, userId);
}

module.exports = { readChatImage, dmStreak, groupStreak, addScore, CHAT_IMAGE_MAX };
