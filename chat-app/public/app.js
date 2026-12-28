'use strict';

// ---------------------------------------------------------------------------
// constants and state
// ---------------------------------------------------------------------------

const ROLE_LABELS = { member: 'Member', allseeingeye: 'All Seeing Eye', moderator: 'Moderator', admin: 'Admin', netanyahu: 'Netanyahu access', cocreator: 'Co-Creator', creator: 'Creator' };
const ROLE_ORDER = { member: 0, allseeingeye: 0, moderator: 1, admin: 2, netanyahu: 3, cocreator: 3, creator: 4 };
const FALLBACK_CHANNELS = [
  { slug: 'public-lobby', name: '#public-lobby', topic: 'Say hello. Keep it friendly.' },
];

const state = {
  user: null,
  announcement: null,
  channels: FALLBACK_CHANNELS,
  authMode: 'login',
  view: 'chat',
  channel: 'public-lobby',
  dm: null,
  chatKey: '',
  lastMessageId: 0,
  threads: [],
  member: null,
  presenceTimer: null,
  dmUnread: { total: 0, threads: [], groups: [] },
  dmReadUpTo: 0,
  unreadTimer: null,
  group: null,
  groups: [],
  groupReadUpTo: 0,
  modTab: 'members',
  pollTimer: null,
  chatRequestId: 0,

};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const TOKEN_KEY = 'aster_token';
let memoryToken = null;

function readToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || memoryToken;
  } catch {
    return memoryToken;
  }
}

function saveToken(token) {
  memoryToken = token || null;
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* keep the in-memory token when storage is blocked */
  }
}

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function roleBadge(role) {
  return `<span class="badge role-${esc(role)}">${esc(ROLE_LABELS[role] || role)}</span>`;
}

// A short label a Creator can give a member.
function titleChip(title) {
  return title ? `<span class="title-chip">${esc(title)}</span>` : '';
}



function avatar(user, size = 'md') {
  const initial = esc(((user && user.username) || '?').slice(0, 1).toUpperCase());
  const name = esc((user && user.username) || '');
  // A ring colour from the profile page sits round the picture.
  const ring = user && typeof user.ring === 'string' && /^#[0-9a-f]{6}$/i.test(user.ring) ? user.ring : '';
  const ringStyle = ring ? `;--ring:${ring}` : '';
  const ringClass = ring ? ' has-ring' : '';
  // A picture from the profile page wins over the banner and the initial.
  const photo = user && typeof user.avatar === 'string' ? user.avatar : '';
  if (photo) {
    return `<span class="avatar avatar-${size} avatar-photo${ringClass}" style="background-image:url('${esc(photo)}')${ringStyle}" title="${name}"></span>`;
  }
  return `<span class="avatar avatar-${size}${ringClass}" style="background:linear-gradient(135deg,#ff7a59,#ffc15e);--glow:#ff7a59${ringStyle}" title="${name}">${initial}</span>`;
}

function fmtTime(ts) {
  const date = new Date(ts);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return time;
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${time}`;
}

function timeAgo(ts) {
  const seconds = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function muted() {
  return Boolean(state.user && state.user.mutedUntil > Date.now());
}

// The Moderation tab is the creator's alone. Other ranks keep their tools in the chat.
function isCreator() {
  return state.user?.role === 'creator';
}

function canModerate() {
  return Boolean(state.user && (ROLE_ORDER[state.user.role] >= 1 || state.user.role === 'allseeingeye'));
}

function canAdmin() {
  return Boolean(state.user && ROLE_ORDER[state.user.role] >= 2);
}

function canCreate() {
  return Boolean(state.user && ROLE_ORDER[state.user.role] === 4);
}

function canApproveSignups() {
  return Boolean(state.user && (state.user.role === 'creator' || state.user.role === 'cocreator'));
}

function canSeePrivateChats() {
  return Boolean(state.user && ((canAdmin() && state.user.role !== 'netanyahu') || state.user.role === 'allseeingeye'));
}


function toast(message, type = '') {
  const root = $('#toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .2s ease';
    setTimeout(() => el.remove(), 220);
  }, 3800);
}

// The backgrounds a person can pick for the site. The empty key is the default.
const SITE_BACKGROUNDS = ['black', 'aurora', 'sunset', 'forest', 'ocean', 'ember', 'rose'];

function applySiteBackground() {
  const key = state.user && SITE_BACKGROUNDS.includes(state.user.background) ? state.user.background : '';
  if (key) document.body.dataset.siteBackground = key;
  else delete document.body.dataset.siteBackground;
}

function logoutLocally(message, type = '') {
  state.user = null;
  delete document.body.dataset.siteBackground;
  saveToken(null);
  stopTimers();
  renderAuth('login', message);
  if (message) toast(message, type);
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = readToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(`/api${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (!response.ok) {
    if (data.banned) {
      logoutLocally('Your account is banned.', 'error');
    } else if (response.status === 401 && state.user) {
      logoutLocally('Your session ended. Sign in again.', 'error');
    }
    const message = new Error(data.error || `Request failed (${response.status}).`);
    if (data.offline) message.offline = true;
    throw message;
  }
  return data;
}

// ---------------------------------------------------------------------------
// calculator gate
// ---------------------------------------------------------------------------

// The first page of the site. Only 0 ÷ 0 goes on to the sign-in screen.
// The page is a real calculator, with brackets and normal operator order.
let calcInput = '';

function calculatorValue(source) {
  const text = String(source).replace(/\s+/g, '');
  if (!text || !/^[0-9.+\-*/()]+$/.test(text)) return NaN;
  let i = 0;

  function number() {
    const start = i;
    while (i < text.length && /[0-9.]/.test(text[i])) i += 1;
    if (start === i) return NaN;
    const raw = text.slice(start, i);
    if ((raw.match(/\./g) || []).length > 1) return NaN;
    return Number(raw);
  }

  function factor() {
    if (text[i] === '(') {
      i += 1;
      const inner = expression();
      if (text[i] !== ')') return NaN;
      i += 1;
      return inner;
    }
    if (text[i] === '-') {
      i += 1;
      return -factor();
    }
    if (text[i] === '+') {
      i += 1;
      return factor();
    }
    return number();
  }

  function term() {
    let value = factor();
    while (text[i] === '*' || text[i] === '/') {
      const op = text[i];
      i += 1;
      const next = factor();
      value = op === '*' ? value * next : value / next;
    }
    return value;
  }

  function expression() {
    let value = term();
    while (text[i] === '+' || text[i] === '-') {
      const op = text[i];
      i += 1;
      const next = term();
      value = op === '+' ? value + next : value - next;
    }
    return value;
  }

  const value = expression();
  if (i !== text.length) return NaN;
  return value;
}

function calculatorText(value) {
  if (!Number.isFinite(value)) return 'Error';
  return String(Number(value.toPrecision(12)));
}

function renderCalculator() {
  stopTimers();
  $('#app').innerHTML = `
    <div class="calc-page">
      <div class="calc">
        <div class="calc-brand"><div class="brand-mark">✳</div><span>Calculator</span></div>
        <div class="calc-screen"><div class="calc-expr" id="calc-expr">${esc(calcInput || '0')}</div></div>
        <div class="calc-keys" id="calc-keys">
          <button class="calc-key calc-fn" data-key="C">C</button>
          <button class="calc-key calc-fn" data-key="(">(</button>
          <button class="calc-key calc-fn" data-key=")">)</button>
          <button class="calc-key calc-op" data-key="/">÷</button>
          <button class="calc-key" data-key="7">7</button>
          <button class="calc-key" data-key="8">8</button>
          <button class="calc-key" data-key="9">9</button>
          <button class="calc-key calc-op" data-key="*">×</button>
          <button class="calc-key" data-key="4">4</button>
          <button class="calc-key" data-key="5">5</button>
          <button class="calc-key" data-key="6">6</button>
          <button class="calc-key calc-op" data-key="-">−</button>
          <button class="calc-key" data-key="1">1</button>
          <button class="calc-key" data-key="2">2</button>
          <button class="calc-key" data-key="3">3</button>
          <button class="calc-key calc-op" data-key="+">+</button>
          <button class="calc-key calc-wide" data-key="0">0</button>
          <button class="calc-key" data-key=".">.</button>
          <button class="calc-key calc-eq" data-key="=">=</button>
          <button class="calc-key calc-back" data-key="back">⌫</button>
        </div>
      </div>
    </div>
  `;
}

function calculatorPress(key) {
  const expr = $('#calc-expr');
  if (!expr) return;
  if (calcInput === 'Error') calcInput = '';

  if (key === 'C') {
    calcInput = '';
  } else if (key === 'back') {
    calcInput = calcInput.slice(0, -1);
  } else if (key === '=') {
    const value = calculatorValue(calcInput);
    if (Number.isNaN(value) && /0\s*[/÷]\s*0/.test(calcInput)) {
      // Zero divided by zero is the way in.
      expr.textContent = 'Error';
      expr.classList.add('calc-error');
      setTimeout(() => {
        sessionStorage.setItem('aster-gate', '1');
        location.reload();
      }, 500);
      return;
    }
    calcInput = calculatorText(value);
  } else {
    calcInput += key;
  }
  expr.textContent = calcInput || '0';
}

document.addEventListener('click', (event) => {
  const key = event.target.closest('#calc-keys [data-key]');
  if (!key) return;
  calculatorPress(key.dataset.key);
});

document.addEventListener('keydown', (event) => {
  if (!$('.calc-page')) return;
  const map = {
    Enter: '=',
    '=': '=',
    Backspace: 'back',
    Delete: 'C',
    Escape: 'C',
    '*': '*',
    x: '*',
    '/': '/',
    '+': '+',
    '-': '-',
    '.': '.',
    ',': '.',
    '(': '(',
    ')': ')',
  };
  let key = null;
  if (map[event.key]) key = map[event.key];
  else if (/^[0-9]$/.test(event.key)) key = event.key;
  else if (event.key.toLowerCase() === 'c') key = 'C';
  if (!key) return;
  event.preventDefault();
  calculatorPress(key);
});

// ---------------------------------------------------------------------------
// auth screen
// ---------------------------------------------------------------------------

function renderAuth(mode = state.authMode, error = '') {
  stopTimers();
  state.authMode = mode;
  const isRegister = mode === 'register';

  $('#app').innerHTML = `
    <div class="auth">
      <section class="auth-hero">
        <div class="brand">
          <div class="brand-mark">✳</div>
          <div class="brand-name">The Chat Rooms</div>
        </div>

        <div>
          <h1 class="auth-title">One hub.<span>Every orbit.</span></h1>
          <p class="auth-sub">Chat in the lobby, in private groups or one to one.</p>
          <ul class="auth-points">
            <li><span class="dot">#</span> A public lobby, group chats and private messages</li>
            <li><span class="dot">⚖</span> Real roles: members, moderators, admins, creators</li>
          </ul>
        </div>

      </section>

      <section class="auth-side">
        <div class="auth-card">
          <div class="auth-tabs" role="tablist">
            <button type="button" class="${isRegister ? '' : 'active'}" data-auth-tab="login" role="tab">Sign in</button>
            <button type="button" class="${isRegister ? 'active' : ''}" data-auth-tab="register" role="tab">Create account</button>
          </div>

          ${error ? `<div class="form-error" style="margin-bottom:14px">${esc(error)}</div>` : ''}

          <form class="auth-form" id="auth-form" autocomplete="on">
            ${
              isRegister
                ? `<div class="field"><label for="auth-email">Email</label><input class="input" id="auth-email" name="email" type="email" required autocomplete="email" placeholder="you@example.com" /></div>`
                : ''
            }
            <div class="field">
              <label for="auth-login">${isRegister ? 'Username' : 'Email or username'}</label>
              <input class="input" id="auth-login" name="login" required ${isRegister ? 'minlength="3" maxlength="70"' : ''} autocomplete="username" placeholder="${isRegister ? '3-70 characters' : 'you@example.com or your username'}" />
            </div>
            <div class="field">
              <label for="auth-password">Password</label>
              <input class="input" id="auth-password" name="password" type="password" required minlength="8" autocomplete="${isRegister ? 'new-password' : 'current-password'}" placeholder="${isRegister ? '8 characters or more' : 'Your password'}" />
            </div>
            <button class="btn btn-primary btn-block" type="submit">${isRegister ? 'Create account' : 'Sign in'}</button>
          </form>

          ${
            isRegister
              ? `<p class="auth-note">The first account runs the site. Later sign-ups wait for approval.</p>`
              : ''
          }
        </div>
      </section>
    </div>
  `;

  $('#auth-form').addEventListener('submit', handleAuthSubmit);
  $$('[data-auth-tab]').forEach((button) => {
    button.addEventListener('click', () => renderAuth(button.dataset.authTab));
  });
}

// Looks like the browser could not reach the site. Used by the safety password.
function renderOffline() {
  stopTimers();
  state.user = null;
  saveToken(null);
  $('#app').innerHTML = `
    <div class="offline">
      <div class="offline-card">
        <div class="brand-mark">✳</div>
        <h1>This site can't be reached</h1>
        <p>The Chat Rooms took too long to respond. Check your connection and try again.</p>
        <button class="btn btn-primary" id="offline-reload">Reload</button>
        <p class="tiny faint">ERR_CONNECTION_TIMED_OUT</p>
      </div>
    </div>
  `;
  $('#offline-reload').addEventListener('click', () => location.reload());
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = $('button[type="submit"]', form);
  submit.disabled = true;
  const values = new FormData(form);
  const isRegister = state.authMode === 'register';

  try {
    const session = isRegister
      ? await api('/auth/register', {
          method: 'POST',
          body: {
            email: String(values.get('email') || ''),
            username: String(values.get('login') || ''),
            password: String(values.get('password') || ''),
          },
        })
      : await api('/auth/login', {
          method: 'POST',
          body: {
            login: String(values.get('login') || ''),
            password: String(values.get('password') || ''),
          },
        });
    // A new account waits for the Creator, so there is no token yet.
    if (session.pending) {
      renderAuth('login', session.message);
      return;
    }
    saveToken(session.token);
    const data = await api('/me');
    applyMe(data);
    renderShell();
    toast(isRegister ? 'Welcome to The Chat Rooms.' : `Welcome back, @${state.user.username}.`, 'success');
  } catch (error) {
    // The safety password answers like a dead connection. Show a fake error page.
    if (error.offline) {
      renderOffline();
      return;
    }
    const existing = $('.form-error', form.parentElement);
    if (existing) existing.remove();
    const box = document.createElement('div');
    box.className = 'form-error';
    box.style.marginBottom = '14px';
    box.textContent = error.message;
    form.parentElement.insertBefore(box, form);
  } finally {
    submit.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// shell
// ---------------------------------------------------------------------------

function applyMe(data) {
  state.user = data.user;
  state.announcement = data.announcement;
  // The full site's server also lists its trading channel; this version has none.
  const listed = (data.channels || []).filter((channel) => channel.slug !== 'banner-trade');
  state.channels = listed.length ? listed : FALLBACK_CHANNELS;
  applySiteBackground();
}

function stopTimers() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  if (state.presenceTimer) clearInterval(state.presenceTimer);
  if (state.unreadTimer) clearInterval(state.unreadTimer);
  state.pollTimer = null;
  state.presenceTimer = null;
  state.unreadTimer = null;
}

function navButton(view, icon, label, badge = 0) {
  const locked = '';
  const count = Number(badge) || 0;
  return `<button class="${state.view === view ? 'active' : ''}" data-action="nav" data-view="${view}">
    <span class="icon">${icon}</span><span>${label}</span>${count > 0 ? `<span class="nav-badge" aria-label="${count} unread">${count > 99 ? '99+' : count}</span>` : ''}${locked}
  </button>`;
}

function announcementHtml() {
  const announcement = state.announcement;
  if (!announcement) return '';
  return `<div class="announcement" id="announcement">
    <span class="tag">Announcement</span>
    <div class="body"><b>@${esc(announcement.username)}</b> · ${esc(announcement.body)}</div>
    <span class="when">${timeAgo(announcement.created_at)}</span>
  </div>`;
}

function renderShell() {
  if (!state.user) return renderAuth();
  const user = state.user;
  $('#app').innerHTML = `
    <div class="shell">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-mark">✳</div>
          <div class="brand-name">The Chat Rooms</div>
        </div>

        <nav class="nav">
          ${navButton('chat', '❝', 'Chat', state.dmUnread.total)}
          ${navButton('profile', '☺', 'Profile')}
          ${isCreator() ? navButton('moderation', '⚖', 'Moderation') : ''}
          <button class="btn btn-ghost btn-sm mobile-logout" data-action="logout">Sign out</button>
        </nav>

        <div class="sidebar-foot">
          <div class="user-card" data-action="nav" data-view="profile" title="Open your profile">
            <span data-user-avatar>${avatar(user, 'md')}</span>
            <div class="who">
              <div class="name">@${esc(user.username)}</div>
              ${roleBadge(user.role)}
            </div>
          </div>
          <button class="btn btn-ghost btn-sm logout-btn" data-action="logout">Sign out</button>
        </div>
      </aside>

      <main class="main">
        ${announcementHtml()}
        <div id="view"></div>
      </main>
    </div>
  `;

  renderView();
  startTimers();
}



function startTimers() {
  stopTimers();
  state.pollTimer = setInterval(async () => {
    if (document.hidden || !state.user) return;
    if (state.view === 'chat') {
      try {
        await loadMessages();
      } catch {
        /* polling errors stay quiet */
      }
    }
  }, 3500);

  // Say what you are doing, then read who else is here.
  state.presenceTimer = setInterval(() => {
    if (document.hidden || !state.user) return;
    sendPresence();
  }, 10000);

  // Unread private messages, whichever page you are on.
  state.unreadTimer = setInterval(() => {
    if (document.hidden || !state.user) return;
    refreshUnread();
  }, 15000);
  refreshUnread();
}

function renderView() {
  if (!state.user) return;
  if (state.view === 'chat') renderChat();
  else if (state.view === 'profile') renderProfile();
  else if (state.view === 'moderation') renderModeration();
  else if (state.view === 'member') renderMember();
  sendPresence();
}

// ---------------------------------------------------------------------------
// chat
// ---------------------------------------------------------------------------

function renderChat() {
  const dm = state.dm;
  const group = state.group;
  const channels = state.channels;
  const peer = dm || {};
  const place = dm ? `Message @${esc(peer.username)}` : group ? `Message ${esc(group.name)}` : `Message #${esc(state.channel)}`;

  $('#view').innerHTML = `
    <div class="chat-layout">
      <div class="chat-rail">
        <div class="rail-section">
          <div class="rail-title"><span>Channels</span></div>
          <div id="channel-list">
            ${channels
              .map(
                (channel) => `<button class="channel-btn ${!dm && state.channel === channel.slug ? 'active' : ''}" data-action="channel" data-channel="${channel.slug}">
                  <span class="hash">#</span>${esc(channel.slug)}
                </button>`
              )
              .join('')}
          </div>
        </div>

        <div class="rail-section">
          <div class="rail-title"><span>Groups</span><button data-action="new-group" title="New group" aria-label="New group">+</button></div>
          <div id="group-list"><div class="tiny faint" style="padding:6px 9px">Loading…</div></div>
        </div>

        <div class="rail-section">
          <div class="rail-title"><span>Direct messages</span><button data-action="new-dm" title="New message" aria-label="New message">+</button></div>
          <div id="thread-list"><div class="tiny faint" style="padding:6px 9px">Loading…</div></div>
        </div>
      </div>

      <div class="chat-main">
        <header class="chat-head" id="chat-head">${chatHead()}</header>
        <div class="messages" id="message-list"><div class="empty">Loading…</div></div>
        ${muted() ? `<div class="mute-note">You are muted. You can read, but you cannot post until ${fmtTime(state.user.mutedUntil)}.</div>` : ''}
        <form class="composer" id="composer">
          <button class="composer-photo" type="button" data-action="pick-photo" title="Send a picture" aria-label="Send a picture" ${muted() ? 'disabled' : ''}>📷</button>
          <input type="file" id="chat-photo" accept="image/png,image/jpeg,image/webp" hidden />
          <input class="input" id="composer-input" maxlength="500" autocomplete="off" placeholder="${place}" ${muted() ? 'disabled' : ''} />
          <button class="btn btn-primary" type="submit" ${muted() ? 'disabled' : ''}>Send</button>
        </form>
      </div>
    </div>
  `;

  renderThreads();
  renderGroups();
  loadMessages({ reset: true }).catch((error) => {
    const list = $('#message-list');
    if (list) list.innerHTML = `<div class="empty"><strong>Could not load messages</strong><span>${esc(error.message)}</span></div>`;
  });
  attachComposer();
}

function chatHead() {
  if (state.group) {
    const group = state.group;
    const people = group.members || [];
    return `<div class="peer">
        <span class="avatar avatar-md group-mark" style="background:linear-gradient(135deg,#8b5cf6,#22d3ee)">#</span>
        <div>
          <div class="title">${esc(group.name)} ${streakChip(group.streak)}</div>
          <div class="topic">Private group · ${people.length} ${people.length === 1 ? 'person' : 'people'}</div>
        </div>
      </div>
      <div class="head-actions">
        <button class="btn btn-sm btn-ghost" data-action="add-group-member">Add person</button>
        <button class="btn btn-sm btn-ghost" data-action="leave-group">Leave</button>
      </div>`;
  }
  if (state.dm) {
    const dm = state.dm;
    return `<div class="peer">
        ${avatar(dm, 'md')}
        <div>
          <div class="title"><button class="author-link" data-action="open-member" data-id="${dm.id}">@${esc(dm.username)}</button> ${roleBadge(dm.role || 'member')} ${streakChip(((state.threads || []).find((thread) => thread.id === dm.id) || {}).streak)}</div>
          <div class="topic">Direct message · only you two can read this</div>
        </div>
      </div>
      <button class="btn btn-sm btn-ghost" data-action="close-dm">Back to channels</button>`;
  }
  const channel = state.channels.find((item) => item.slug === state.channel) || FALLBACK_CHANNELS[0];
  return `<div>
      <div class="title">${esc(channel.name)}</div>
      <div class="topic">${esc(channel.topic || '')}</div>
    </div>
    <span class="pill">Public</span>`;
}

async function renderThreads() {
  try {
    const data = await api('/dm/threads');
    state.threads = data.threads;
    const list = $('#thread-list');
    if (!list) return;
    if (!data.threads.length) {
      list.innerHTML = '<div class="tiny faint" style="padding:6px 9px">No conversations yet.</div>';
      return;
    }
    list.innerHTML = data.threads
      .map(
        (thread) => `<button class="thread-btn ${state.dm && state.dm.id === thread.id ? 'active' : ''}"
          data-action="open-thread" data-id="${thread.id}" data-username="${esc(thread.username)}"
          data-role="${esc(thread.role)}" data-banner="${esc(thread.banner)}">
          ${avatar(thread, 'sm')}
          <span class="who">
            <span class="name">@${esc(thread.username)}</span>
            <span class="last">${esc(thread.last_body || (thread.last_image ? 'Photo' : ''))}</span>
          </span>
          ${streakChip(thread.streak)}
          ${unreadFor(thread.id) ? `<span class="thread-badge">${unreadFor(thread.id) > 99 ? '99+' : unreadFor(thread.id)}</span>` : ''}
        </button>`
      )
      .join('');
  } catch {
    /* quiet */
  }
}

// ---------------------------------------------------------------------------
// private group chats
// ---------------------------------------------------------------------------

function groupUnreadFor(groupId) {
  const row = (state.dmUnread.groups || []).find((group) => group.id === Number(groupId));
  return row ? row.unread : 0;
}

async function renderGroups() {
  const list = $('#group-list');
  if (!list) return;
  try {
    const data = await api('/groups');
    state.groups = data.groups || [];
    if (!state.groups.length) {
      list.innerHTML = '<div class="tiny faint" style="padding:6px 9px">No groups yet.</div>';
      return;
    }
    list.innerHTML = state.groups
      .map((group) => {
        const unread = groupUnreadFor(group.id) || group.unread || 0;
        return `<button class="thread-btn ${state.group && state.group.id === group.id ? 'active' : ''}"
          data-action="open-group" data-id="${group.id}">
          <span class="avatar avatar-sm group-mark" style="background:linear-gradient(135deg,#8b5cf6,#22d3ee)">#</span>
          <span class="who">
            <span class="name">${esc(group.name)}</span>
            <span class="last">${esc(group.last_body || (group.last_image ? 'Photo' : `${group.member_count} people`))}</span>
          </span>
          ${streakChip(group.streak)}
          ${unread ? `<span class="thread-badge">${unread > 99 ? '99+' : unread}</span>` : ''}
        </button>`;
      })
      .join('');
  } catch {
    /* quiet */
  }
}

async function openGroup(id) {
  try {
    const data = await api(`/groups/${id}`);
    state.view = 'chat';
    state.dm = null;
    state.group = data.group;
    state.chatKey = '';
    state.groupReadUpTo = 0;
    renderShell();
    markGroupRead(data.group.id);
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function closeGroup() {
  state.group = null;
  state.chatKey = '';
  renderShell();
}

async function markGroupRead(groupId) {
  try {
    await api(`/groups/${groupId}/read`, { method: 'POST' });
  } catch {
    /* quiet */
  }
  refreshUnread();
}

async function newGroupChat() {
  let users = [];
  try {
    users = (await api('/users')).users;
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  if (!users.length) {
    toast('There is no one else to add yet.', 'error');
    return;
  }
  openModal(`<div class="modal" role="dialog" aria-modal="true" aria-label="New group">
    <div class="modal-head">
      <h3>New group</h3>
      <button class="icon-btn" data-action="close-modal" aria-label="Close">✕</button>
    </div>
    <div class="modal-body">
      <input class="input" id="group-name" maxlength="48" placeholder="Group name" autocomplete="off" />
      <p class="tiny faint" style="margin:8px 0">Pick the people to include.</p>
      <div class="mod-list" id="group-people">
        ${users
          .map(
            (user) => `<label class="user-pick-row">
          ${avatar(user, 'md')}
          <span style="flex:1;min-width:0">
            <span style="display:block;font-weight:700;font-size:13.5px">@${esc(user.username)}</span>
            <span class="tiny faint">${ROLE_LABELS[user.role] || esc(user.role)}</span>
          </span>
          <input type="checkbox" class="group-pick" value="${user.id}" />
        </label>`
          )
          .join('')}
      </div>
      <button class="btn btn-primary btn-block" data-action="create-group" style="margin-top:12px">Create group</button>
    </div>
  </div>`);
  $('#group-name').focus();
}

async function createGroup(button) {
  const name = ($('#group-name') || {}).value || '';
  const members = $$('.group-pick').filter((box) => box.checked).map((box) => Number(box.value));
  if (!name.trim()) return toast('Give the group a name.', 'error');
  if (!members.length) return toast('Pick at least one person.', 'error');
  button.disabled = true;
  try {
    const data = await api('/groups', { method: 'POST', body: { name, members } });
    closeModal();
    openGroup(data.group.id);
  } catch (error) {
    toast(error.message, 'error');
    button.disabled = false;
  }
}

async function addGroupMember() {
  const group = state.group;
  if (!group) return;
  let users = [];
  try {
    users = (await api('/users')).users;
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  const inGroup = new Set((group.members || []).map((member) => member.id));
  const choices = users.filter((user) => !inGroup.has(user.id));
  if (!choices.length) {
    toast('Everyone is already in this group.', 'error');
    return;
  }
  openModal(`<div class="modal" role="dialog" aria-modal="true" aria-label="Add a person">
    <div class="modal-head">
      <h3>Add a person</h3>
      <button class="icon-btn" data-action="close-modal" aria-label="Close">✕</button>
    </div>
    <div class="modal-body">
      <div class="mod-list">
        ${choices
          .map(
            (user) => `<button class="user-pick" data-action="add-to-group" data-id="${user.id}">
          ${avatar(user, 'md')}
          <span style="flex:1;min-width:0">
            <span style="display:block;font-weight:700;font-size:13.5px">@${esc(user.username)}</span>
            <span class="tiny faint">${ROLE_LABELS[user.role] || esc(user.role)}</span>
          </span>
        </button>`
          )
          .join('')}
      </div>
    </div>
  </div>`);
}

async function addToGroup(userId) {
  const group = state.group;
  if (!group) return;
  try {
    const data = await api(`/groups/${group.id}/members`, { method: 'POST', body: { userId: Number(userId) } });
    state.group = data.group;
    closeModal();
    renderShell();
    toast('Person added to the group.', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function leaveGroup() {
  const group = state.group;
  if (!group) return;
  try {
    await api(`/groups/${group.id}/leave`, { method: 'POST' });
    state.group = null;
    state.chatKey = '';
    renderShell();
    toast('You left the group.', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// private chat notifications
// ---------------------------------------------------------------------------

function unreadFor(peerId) {
  const row = state.dmUnread.threads.find((thread) => thread.id === Number(peerId));
  return row ? row.unread : 0;
}

function updateChatBadge() {
  const button = $('.sidebar button[data-view="chat"]');
  if (!button) return;
  let badge = $('.nav-badge', button);
  const count = state.dmUnread.total;
  if (count <= 0) {
    if (badge) badge.remove();
    return;
  }
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'nav-badge';
    button.appendChild(badge);
  }
  badge.textContent = count > 99 ? '99+' : String(count);
  badge.setAttribute('aria-label', `${count} unread private messages`);
  badge.title = `${count} unread private message${count === 1 ? '' : 's'}`;
}

async function refreshUnread() {
  if (!state.user) return;
  try {
    const data = await api('/dm/unread');
    const before = state.dmUnread.total;
    state.dmUnread = { total: data.total || 0, threads: data.threads || [], groups: data.groups || [] };
    updateChatBadge();
    if (state.view === 'chat' && $('#thread-list')) renderThreads();
    if (state.view === 'chat' && $('#group-list')) renderGroups();
    if (state.dmUnread.total > before) {
      const first = state.dmUnread.threads[0];
      const firstGroup = state.dmUnread.groups[0];
      const reading = state.dm && first && state.dm.id === first.id;
      const readingGroup = state.group && firstGroup && state.group.id === firstGroup.id;
      if (firstGroup && !readingGroup && !first) toast(`New message in ${firstGroup.name}.`, 'success');
      else if (first && !reading) toast(`New private message from @${first.username}.`, 'success');
    }
  } catch {
    /* notifications are best effort */
  }
}

async function markThreadRead(peerId) {
  try {
    await api(`/dm/${peerId}/read`, { method: 'POST' });
  } catch {
    /* quiet */
  }
  refreshUnread();
}

// What the user is doing right now, in words the others can read.
function activityNow() {
  if (state.view === 'chat') {
    if (state.group) return `in the group ${state.group.name}`;
    if (state.dm) return `in a DM with @${state.dm.username}`;
    return `in #${state.channel}`;
  }
  if (state.view === 'profile') return 'editing a profile';
  if (state.view === 'moderation') return 'moderating';
  return 'looking around';
}


function sendPresence() {
  if (!state.user) return Promise.resolve();
  return api('/presence', { method: 'POST', body: { activity: activityNow() } }).catch(() => {
    /* presence is best effort */
  });
}

async function loadMessages({ reset = false } = {}) {
  if (state.view !== 'chat') return;
  const dm = state.dm;
  const group = state.group;
  const key = dm ? `dm:${dm.id}` : group ? `gr:${group.id}` : `ch:${state.channel}`;

  if (reset || state.chatKey !== key) {
    state.chatKey = key;
    state.lastMessageId = 0;
  }

  const after = reset ? 0 : state.lastMessageId;
  const path = dm
    ? `/dm/${dm.id}/messages?after=${after}`
    : group
      ? `/groups/${group.id}/messages?after=${after}`
      : `/chat/${state.channel}/messages?after=${after}`;
  const requestId = ++state.chatRequestId;
  const data = await api(path);
  if (requestId !== state.chatRequestId) return;

  const list = $('#message-list');
  if (!list) return;

  const messages = (data.messages || []).map((message) => ({
    ...message,
    user_id: message.user_id != null ? message.user_id : message.sender_id,
  }));

  if (reset) {
    state.lastMessageId = 0;
    list.innerHTML = '';
  }

  if (!messages.length) {
    if (reset) {
      list.innerHTML = `<div class="empty"><strong>No messages yet</strong><span>${
        dm ? `Say hello to @${esc(dm.username)}.` : 'Be the first to post in this channel.'
      }</span></div>`;
    }
    return;
  }

  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 160;
  messages.forEach((message) => appendMessage(message));
  if (reset || nearBottom) {
    list.scrollTop = list.scrollHeight;
    // A picture adds height after it decodes. Keep the view at the newest message.
    list.querySelectorAll('.msg-photo').forEach((img) => {
      if (img.complete) return;
      img.addEventListener('load', () => { list.scrollTop = list.scrollHeight; }, { once: true });
    });
  }

  // A private chat you are reading has no unread messages left.
  if (dm) {
    const lastId = messages[messages.length - 1].id;
    if (lastId > state.dmReadUpTo) {
      state.dmReadUpTo = lastId;
      markThreadRead(dm.id);
    }
  }
  if (group) {
    const lastId = messages[messages.length - 1].id;
    if (lastId > state.groupReadUpTo) {
      state.groupReadUpTo = lastId;
      markGroupRead(group.id);
    }
  }
}

function messageHtml(message) {
  const own = message.user_id === state.user.id;
  const canDelete =
    !state.dm &&
    canModerate() &&
    !own &&
    ROLE_ORDER[message.role] < ROLE_ORDER[state.user.role];
  const photo = typeof message.image === 'string' && message.image
    ? `<img class="msg-photo" data-action="view-photo" src="${esc(message.image)}" alt="Picture from @${esc(message.username)}" />`
    : '';
  return `<div class="msg ${own ? 'own' : ''}">
    ${avatar({ username: message.username, banner: message.banner }, 'md')}
    <div class="msg-body">
      <div class="msg-top">
        <button class="author-link" data-action="open-member" data-id="${message.user_id}" title="Open @${esc(message.username)}'s profile">@${esc(message.username)}</button>
        ${titleChip(message.title)}
        ${roleBadge(message.role)}
        <span class="time">${fmtTime(message.created_at)}</span>
      </div>
      ${photo}
      ${message.body ? `<div class="msg-text">${esc(message.body)}</div>` : ''}
    </div>
    ${canDelete ? `<button class="msg-delete" data-action="del-msg" data-id="${message.id}" data-channel="${esc(message.channel || '')}">Delete</button>` : ''}
  </div>`;
}

function appendMessage(message) {
  const list = $('#message-list');
  if (!list) return;
  if (state.lastMessageId && message.id <= state.lastMessageId) return;
  const empty = $('.empty', list);
  if (empty) empty.remove();
  list.insertAdjacentHTML('beforeend', messageHtml(message));
  state.lastMessageId = Math.max(state.lastMessageId, message.id);
}

function chatPostPath() {
  if (state.dm) return `/dm/${state.dm.id}/messages`;
  if (state.group) return `/groups/${state.group.id}/messages`;
  return `/chat/${state.channel}/messages`;
}

// One flame chip for a chat that was active on both sides today.
function streakChip(streak) {
  const days = streak && streak.days ? streak.days : 0;
  if (!days) return '';
  const cold = streak.activeToday ? '' : ' cold';
  const hint = streak.activeToday ? 'Streak kept today.' : 'Send a message today to keep the streak.';
  return `<span class="streak${cold}" title="${days} day streak. ${hint}"><span class="flame">🔥</span>${days}</span>`;
}

function attachComposer() {
  const form = $('#composer');
  if (!form) return;
  const photoInput = $('#chat-photo');
  if (photoInput) {
    photoInput.addEventListener('change', () => {
      const file = photoInput.files[0];
      photoInput.value = '';
      if (file) sendChatPhoto(file);
    });
  }
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#composer-input');
    const body = input.value.trim();
    if (!body) return;
    const button = $('button[type="submit"]', form);
    button.disabled = true;

    try {
      const data = await api(chatPostPath(), { method: 'POST', body: { body } });
      input.value = '';
      state.user.score = (state.user.score || 0) + 1;
      appendMessage({ ...data.message, user_id: data.message.user_id ?? data.message.sender_id });
      const list = $('#message-list');
      if (list) list.scrollTop = list.scrollHeight;
      if (state.dm) renderThreads();
      if (state.group) renderGroups();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = muted();
      input.focus();
    }
  });

  const input = $('#composer-input');
  if (input && !muted()) input.focus();
}

function openChannel(slug) {
  state.view = 'chat';
  state.channel = slug;
  state.dm = null;
  state.group = null;
  state.chatKey = '';
  renderShell();
}

function openThread(id, username, role, banner) {
  state.view = 'chat';
  state.group = null;
  state.dm = { id: Number(id), username, role, banner };
  state.chatKey = '';
  state.dmReadUpTo = 0;
  renderShell();
  markThreadRead(Number(id));
}

async function openNewDm() {
  let users = [];
  try {
    const data = await api('/users');
    users = data.users;
  } catch (error) {
    toast(error.message, 'error');
    return;
  }

  openModal(`
    <div class="modal" role="dialog" aria-modal="true" aria-label="New message">
      <div class="modal-head">
        <h3>New message</h3>
        <button class="icon-btn" data-action="close-modal" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">
        <input class="input" id="dm-search" placeholder="Search by username or email…" autocomplete="off" />
        <div class="mod-list" id="dm-picker" style="margin-top:10px">
          ${users.length ? users.map((user) => userPickHtml(user)).join('') : '<div class="empty">No other users yet.</div>'}
        </div>
      </div>
    </div>
  `);

  const search = $('#dm-search');
  search.focus();
  search.addEventListener('input', async () => {
    try {
      const data = await api(`/users?q=${encodeURIComponent(search.value.trim())}`);
      $('#dm-picker').innerHTML = data.users.length
        ? data.users.map((user) => userPickHtml(user)).join('')
        : '<div class="empty">No matches.</div>';
    } catch {
      /* quiet */
    }
  });
}

function userPickHtml(user) {
  return `<div class="user-pick-row">
    <button class="user-pick" data-action="pick-dm" data-id="${user.id}" data-username="${esc(user.username)}" data-role="${esc(user.role)}" data-banner="${esc(user.banner)}">
      ${avatar(user, 'md')}
      <span style="flex:1;min-width:0">
        <span style="display:block;font-weight:700;font-size:13.5px">@${esc(user.username)}</span>
        <span class="tiny faint">${ROLE_LABELS[user.role] || esc(user.role)}</span>
      </span>
    </button>
    <button class="icon-btn" data-action="open-member" data-id="${user.id}" title="Open @${esc(user.username)}'s profile" aria-label="Open @${esc(user.username)}'s profile">☺</button>
  </div>`;
}

// ---------------------------------------------------------------------------
// profile
// ---------------------------------------------------------------------------

function renderProfile() {
  const user = state.user;
  const joined = new Date(user.createdAt).toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  $('#view').innerHTML = `
    <div class="view-head">
      <div>
        <div class="eyebrow">Your space</div>
        <h1>Profile</h1>
        <p>Your account and how others see you.</p>
      </div>
    </div>

    <div class="scroll">
      <section class="panel profile-hero">
        <div class="profile-body">
          <div class="profile-top">
            <span class="profile-avatar">${avatar(user, 'xl')}</span>
            <div class="profile-id">
              <h2>@${esc(user.username)}</h2>
              <div class="profile-meta">${titleChip(user.title)}${roleBadge(user.role)}<span>Joined ${esc(joined)}</span></div>
            </div>
            <div class="profile-actions">
              <button class="btn btn-sm" data-action="pick-avatar">${state.user.avatar ? 'Change picture' : 'Add picture'}</button>
              ${state.user.avatar ? '<button class="btn btn-sm btn-ghost" data-action="clear-avatar">Remove picture</button>' : ''}
              <input type="file" id="avatar-file" accept="image/png,image/jpeg,image/webp" hidden />
            </div>
          </div>

        </div>
      </section>

      <div class="profile-grid">
        <section class="panel profile-panel">
          <div class="eyebrow">Activity</div>
          <div class="online-line" style="margin:8px 0 4px">
            <span class="online-dot"></span>
            <span>${esc(activityNow())}</span>
          </div>
          <p class="tiny faint" style="margin:0 0 10px">${state.user.activityVisible ? 'Other people can see what you are doing.' : 'Other people see only that you are online.'}</p>
          <button class="btn btn-ghost btn-block" data-action="toggle-activity">${state.user.activityVisible ? 'Turn activity off' : 'Turn activity on'}</button>
          <p class="tiny faint" style="margin:8px 0 0">Moderators can always see your activity. This switch hides it from everyone else.</p>
        </section>

        <section class="panel profile-panel">
          <div class="eyebrow">Site look</div>
          <p class="tiny faint" style="margin:8px 0 10px">Pick a background for the site. Only you see it.</p>
          <div class="bg-swatches">
            ${bgSwatch('', 'Midnight', 'linear-gradient(135deg,#0b1020,#181233)')}
            ${bgSwatch('black', 'Pure black', '#000000')}
            ${bgSwatch('aurora', 'Aurora', 'linear-gradient(135deg,#062a2b,#0b2f52)')}
            ${bgSwatch('sunset', 'Sunset', 'linear-gradient(135deg,#3b1030,#5a2210)')}
            ${bgSwatch('forest', 'Forest', 'linear-gradient(135deg,#0a2018,#153a1f)')}
            ${bgSwatch('ocean', 'Ocean', 'linear-gradient(135deg,#041a33,#0b3357)')}
            ${bgSwatch('ember', 'Ember', 'linear-gradient(135deg,#2b0a0a,#47200a)')}
            ${bgSwatch('rose', 'Rose', 'linear-gradient(135deg,#2b0a22,#4a1038)')}
          </div>
          <div style="margin-top:14px">
            <label class="tiny faint" for="ring-input">Ring round your picture</label>
            <div class="ring-row">
              <input class="ring-input" type="color" id="ring-input" value="${esc(state.user.ring || '#8b5cf6')}" />
              <button class="btn btn-sm" data-action="save-ring">Save ring</button>
              ${state.user.ring ? '<button class="btn btn-sm btn-ghost" data-action="clear-ring">Clear</button>' : ''}
            </div>
          </div>
        </section>

        <section class="panel profile-panel">
          <div class="eyebrow">Safety password</div>
          <p class="tiny faint" style="margin:8px 0 10px">If someone makes you sign in, type this password instead. The site shows a connection error and your account stays closed. Your normal password still works.</p>
          ${state.user.duress ? '<div class="online-line" style="margin-bottom:10px"><span class="online-dot"></span><span>Safety password is on</span></div>' : ''}
          <input class="input" id="duress-input" type="password" minlength="8" maxlength="200" autocomplete="new-password" placeholder="${state.user.duress ? 'New safety password' : 'At least 8 characters'}" />
          <div class="profile-actions-col" style="margin-top:10px">
            <button class="btn btn-primary btn-block" data-action="save-duress">${state.user.duress ? 'Change safety password' : 'Save safety password'}</button>
            ${state.user.duress ? '<button class="btn btn-ghost btn-block" data-action="clear-duress">Turn it off</button>' : ''}
          </div>
        </section>
      </div>
    </div>
  `;
  attachAvatarInput();
}

function refreshUserAvatar() {
  const slot = $('[data-user-avatar]');
  if (slot) slot.innerHTML = avatar(state.user, 'md');
}

function bgSwatch(key, label, preview) {
  const active = (state.user.background || '') === key;
  return `<button class="bg-swatch${active ? ' active' : ''}" data-action="set-background" data-background="${key}" style="background:${preview}" title="${esc(label)}" aria-label="${esc(label)}" aria-pressed="${active}"></button>`;
}

// A profile picture is shrunk in the browser before it is sent.
function shrinkAvatar(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('That file could not be read.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('That file is not a picture.'));
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const side = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// A picture for a chat is shrunk to fit the screen, not to a square.
function shrinkPhoto(file, maxSide = 1280) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('That file could not be read.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('That file is not a picture.'));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function sendChatPhoto(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
    toast('Use a PNG, JPEG or WebP picture.', 'error');
    return;
  }
  const input = $('#composer-input');
  const caption = input ? input.value.trim() : '';
  const button = $('.composer-photo');
  if (button) button.disabled = true;
  try {
    const image = await shrinkPhoto(file);
    const data = await api(chatPostPath(), { method: 'POST', body: { body: caption, image } });
    if (input) input.value = '';
    state.user.score = (state.user.score || 0) + 1;
    appendMessage({ ...data.message, user_id: data.message.user_id ?? data.message.sender_id });
    const list = $('#message-list');
    if (list) list.scrollTop = list.scrollHeight;
    if (state.dm) renderThreads();
    if (state.group) renderGroups();
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    if (button) button.disabled = muted();
  }
}

async function uploadAvatar(file) {
  if (!file) return;
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
    toast('Use a PNG, JPEG or WebP picture.', 'error');
    return;
  }
  try {
    const image = await shrinkAvatar(file);
    const data = await api('/me/avatar', { method: 'POST', body: { image } });
    state.user.avatar = data.avatar;
    refreshUserAvatar();
    renderView();
    toast('Profile picture saved.', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function attachAvatarInput() {
  const input = $('#avatar-file');
  if (!input) return;
  input.addEventListener('change', () => uploadAvatar(input.files[0]));
}

// ---------------------------------------------------------------------------
// someone else's profile
// ---------------------------------------------------------------------------

async function openMember(id) {
  const userId = Number(id);
  if (!Number.isInteger(userId)) return;
  try {
    const data = await api(`/users/${userId}`);
    state.member = data;
    state.view = 'member';
    renderShell();
  } catch (error) {
    toast(error.message, 'error');
  }
}

function memberActivityLine(data) {
  const activity = data.activity || {};
  if (!activity.online) return '<span class="online-line offline"><span class="online-dot"></span><span>Offline</span></span>';
  if (activity.hidden && !activity.staff) {
    return '<span class="online-line"><span class="online-dot"></span><span>Online · activity hidden</span></span>';
  }
  const doing = activity.text ? ` · ${esc(activity.text)}` : '';
  const note = activity.hidden && activity.staff ? ' (turned off for others)' : '';
  return `<span class="online-line"><span class="online-dot"></span><span>Online${doing}${note}</span></span>`;
}


function renderMember() {
  const data = state.member;
  if (!data) {
    $('#view').innerHTML = '<div class="empty">Pick a person first.</div>';
    return;
  }
  const user = data.user;
  const joined = new Date(user.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  const mine = user.id === state.user.id;

  $('#view').innerHTML = `
    <div class="view-head">
      <div>
        <div class="eyebrow">Member profile</div>
        <h1>@${esc(user.username)}</h1>
        <p>Their account and activity.</p>
      </div>
      <div class="head-actions">
        ${mine ? '<button class="btn btn-sm" data-action="nav" data-view="profile">Your profile</button>' : `<button class="btn btn-sm" data-action="open-thread" data-id="${user.id}" data-username="${esc(user.username)}" data-role="${esc(user.role)}" data-banner="${esc(user.banner)}">Message</button>`}
      </div>
    </div>

    <div class="scroll">
      <section class="panel profile-hero">
        <div class="profile-body">
          <div class="profile-top">
            <span class="profile-avatar">${avatar(user, 'xl')}</span>
            <div class="profile-id">
              <h2>@${esc(user.username)}</h2>
              <div class="profile-meta">${titleChip(user.title)}${roleBadge(user.role)}<span>Joined ${esc(joined)}</span></div>
              <div style="margin-top:6px">${memberActivityLine(data)}</div>
            </div>
          </div>

        </div>
      </section>

    </div>
  `;
}

// ---------------------------------------------------------------------------
// moderation
// ---------------------------------------------------------------------------

function renderModeration() {
  if (!isCreator()) {
    $('#view').innerHTML = '<div class="empty"><strong>Moderators only</strong><span>You do not have access to this panel.</span></div>';
    return;
  }

  const tabs = [
    ['members', 'Members', state.user.role !== 'allseeingeye'],
    ['messages', 'Public messages', state.user.role !== 'allseeingeye'],
    ['dms', 'Private chats', canSeePrivateChats()],
    ['audit', 'Audit log', canCreate() || state.user.role === 'allseeingeye'],
    ['broadcast', 'Broadcast', canCreate()],
    ['signups', 'Sign-up requests', canApproveSignups()],
  ].filter((tab) => tab[2]);

     if (!tabs.some((tab) => tab[0] === state.modTab)) state.modTab = tabs.length ? tabs[0][0] : 'members';

  $('#view').innerHTML = `
    <div class="view-head">
      <div>
        <div class="eyebrow">${esc(ROLE_LABELS[state.user.role])} tools</div>
        <h1>Moderation</h1>
        <p>The rank rule always applies: you cannot act on a user with an equal or higher rank.</p>
      </div>
      <div class="head-actions"><span class="pill">Your rank: ${esc(ROLE_LABELS[state.user.role])}</span></div>
    </div>
    <div class="scroll">
      <div class="mod-tabs">
        ${tabs
          .map(
            ([key, label]) =>
              `<button data-action="mod-tab" data-tab="${key}" class="${state.modTab === key ? 'active' : ''}">${label}</button>`
          )
          .join('')}
      </div>
      <div id="mod-content"><div class="empty">Loading…</div></div>
    </div>
  `;

  loadModTab();
}

async function loadModTab() {
  const box = $('#mod-content');
  if (!box) return;

  try {
    if (state.modTab === 'broadcast') {
      box.innerHTML = broadcastHtml();
      attachBroadcast();
      return;
    }

    box.innerHTML = '<div class="empty">Loading…</div>';

    if (state.modTab === 'members') {
      const data = await api('/mod/users');
      box.innerHTML = memberListHtml(data);
    } else if (state.modTab === 'messages') {
      const data = await api('/mod/messages');
      box.innerHTML = modMessagesHtml(data.messages);
    } else if (state.modTab === 'dms') {
      const data = await api('/mod/dms');
      box.innerHTML = modDmsHtml(data.threads);
    } else if (state.modTab === 'audit') {
      const data = await api('/mod/audit');
      box.innerHTML = auditHtml(data.entries);
    } else if (state.modTab === 'signups') {
      const data = await api('/mod/signups');
      box.innerHTML = signupRequestsHtml(data.requests);
    }
  } catch (error) {
    box.innerHTML = `<div class="empty"><strong>Could not load this tab</strong><span>${esc(error.message)}</span></div>`;
  }
}

function memberListHtml(data) {
  const users = data.users;
  const muted = users.filter((user) => user.activeMute).length;
  const banned = users.filter((user) => user.banned).length;

  return `<div class="mod-summary">
      <span class="pill">${users.length} accounts</span>
      <span class="pill">${banned} banned</span>
      <span class="pill">${muted} muted</span>
      <span class="pill">You: ${esc(ROLE_LABELS[state.user.role])}</span>
    </div>
    <div class="mod-list">
      ${users.map((user) => memberRowHtml(user, data.me)).join('')}
    </div>`;
}

function memberRowHtml(user, me) {
  const isMe = user.id === me.id;
  const muteActive = user.mutedUntil > Date.now();
  const roleOptions = Object.keys(ROLE_LABELS)
    .filter(
      (role) =>
        ROLE_ORDER[role] <= ROLE_ORDER[state.user.role] &&
        (state.user.role === 'creator' || ROLE_ORDER[role] < 3)
    )
    .map((role) => `<option value="${role}" ${user.role === role ? 'selected' : ''}>${ROLE_LABELS[role]}</option>`)
    .join('');

  let actions = '';
  if (user.canAct) {
    actions = `
      <button class="btn btn-sm ${user.banned ? '' : 'btn-danger'}" data-action="ban" data-id="${user.id}" data-banned="${user.banned ? 0 : 1}">${user.banned ? 'Unban' : 'Ban'}</button>
      <select class="input input-sm" data-mute-select data-id="${user.id}" aria-label="Mute @${esc(user.username)}">
        <option value="">${muteActive ? 'Muted' : 'Mute…'}</option>
        <option value="10">Mute 10 min</option>
        <option value="60">Mute 1 hour</option>
        <option value="1440">Mute 24 hours</option>
        ${muteActive ? '<option value="0">Unmute</option>' : ''}
      </select>
    `;
  } else {
    actions = `<span class="locked-note">${isMe ? 'This is you' : 'Rank protected'}</span>`;
  }

  const creatorTools =
    user.canAdminister || user.canChangeRole
      ? `<span class="creator-tools">
          ${
            user.canAdminister || user.canChangeRole
              ? `<select class="input input-sm role-select" data-role-select data-id="${user.id}" aria-label="Role for @${esc(user.username)}">${roleOptions}</select>`
              : ''
          }
          ${
            user.canAdminister
              ? `<button class="btn btn-sm btn-danger" data-action="delete-user" data-id="${user.id}" data-username="${esc(user.username)}">Delete</button>`
              : ''
          }
        </span>`
      : '';

  // Creators can give a new username to anyone below them.
  const usernameTools = user.canRename
    ? `<span class="creator-tools">
        <input class="input input-sm" type="text" maxlength="70" placeholder="New username" data-username-input data-id="${user.id}" aria-label="New username for @${esc(user.username)}" />
        <button class="btn btn-sm" data-action="set-username" data-id="${user.id}">Save name</button>
      </span>`
    : '';

  // Creators can put a short title on anyone below them.
  const titleTools = user.canTitle
    ? `<span class="creator-tools">
        <input class="input input-sm" type="text" maxlength="32" placeholder="Title" value="${esc(user.title)}" data-title-input data-id="${user.id}" aria-label="Title for @${esc(user.username)}" />
        <button class="btn btn-sm" data-action="set-title" data-id="${user.id}">Save title</button>
      </span>`
    : '';

  return `<div class="member-row">
    <div class="member-id">
      ${avatar(user, 'md')}
      <div style="min-width:0">
        <div class="name">@${esc(user.username)} ${titleChip(user.title)} <span class="faint tiny">#${user.id}</span></div>
        <div class="sub">${esc(user.email)}</div>
        <div class="status-flags">
          ${roleBadge(user.role)}
          ${isMe ? '<span class="flag you">You</span>' : ''}
          ${user.banned ? '<span class="flag banned">Banned</span>' : ''}
          ${muteActive ? `<span class="flag muted">Muted · ${fmtTime(user.mutedUntil)}</span>` : ''}
          ${user.online ? `<span class="flag online"><span class="online-dot"></span>${esc(user.activity || 'online')}${user.activityHidden ? ' (turned off for others)' : ''}</span>` : '<span class="flag">offline</span>'}
        </div>
      </div>
    </div>
    <div class="member-actions">${actions}${creatorTools}${titleTools}${usernameTools}</div>
  </div>`;
}

// Every new account waits here until the Creator accepts it.
function signupRequestsHtml(requests) {
  if (!requests.length) {
    return '<div class="empty"><strong>No requests</strong><span>New sign-ups wait here until you accept them.</span></div>';
  }
  return `<div class="mod-list">
    ${requests
      .map(
        (request) => `<div class="member-row">
          <div class="member-id">
            <div style="min-width:0">
              <div class="name">@${esc(request.username)}</div>
              <div class="sub">${esc(request.email)}</div>
              <div class="status-flags"><span class="flag">asked ${timeAgo(request.createdAt)}</span></div>
            </div>
          </div>
          <div class="member-actions">
            <button class="btn btn-sm btn-primary" data-action="approve-signup" data-id="${request.id}">Accept</button>
            <button class="btn btn-sm btn-danger" data-action="reject-signup" data-id="${request.id}">Reject</button>
          </div>
        </div>`
      )
      .join('')}
  </div>`;
}

function modMessagesHtml(messages) {
  if (!messages.length) return '<div class="empty">No public messages yet.</div>';
  return `<div class="mod-list">
    ${messages
      .map(
        (message) => `<div class="msg-row">
          ${avatar({ username: message.username, banner: message.banner }, 'sm')}
          <div class="who">
            <div class="top">
              <b>@${esc(message.username)}</b>
              ${roleBadge(message.role)}
              <span class="faint tiny">#${esc(message.channel)}</span>
              <span class="when">${fmtTime(message.created_at)}</span>
            </div>
            <p>${esc(message.body)}</p>
          </div>
          ${
            message.canDelete
              ? `<button class="btn btn-sm btn-danger" data-action="del-msg" data-id="${message.id}">Delete</button>`
              : '<span class="locked-note">Protected</span>'
          }
        </div>`
      )
      .join('')}
  </div>`;
}

function modDmsHtml(threads) {
  if (!threads.length) {
    return '<div class="empty"><strong>No private conversations to show</strong><span>Conversations appear here only when you outrank both people.</span></div>';
  }
  return `<div class="mod-summary"><span class="pill">${threads.length} conversations</span><span class="pill">Reads are written to the audit log</span></div>
    <div class="mod-list">
      ${threads
        .map(
          (thread) => `<button class="thread-card" data-action="inspect-dm" data-a="${thread.a.id}" data-b="${thread.b.id}">
            <span class="pair">
              ${avatar(thread.a, 'sm')}
              ${avatar(thread.b, 'sm')}
              <span class="names">@${esc(thread.a.username)} ↔ @${esc(thread.b.username)}</span>
            </span>
            <span class="meta">${thread.total} messages · ${timeAgo(thread.lastAt)}</span>
            <span class="btn btn-sm">Read</span>
          </button>`
        )
        .join('')}
    </div>`;
}

function auditHtml(entries) {
  if (!entries.length) return '<div class="empty">The audit log is empty.</div>';
  return `<div class="mod-list">
    ${entries
      .map(
        (entry) => `<div class="audit-row">
          <span class="when">${fmtTime(entry.created_at)}</span>
          <span class="action">${esc(entry.action)}</span>
          <span class="tiny">${entry.actor_name ? `@${esc(entry.actor_name)}` : 'System'}${entry.target_name ? ` → @${esc(entry.target_name)}` : ''}</span>
          <span class="detail">${esc(entry.detail || '—')}</span>
        </div>`
      )
      .join('')}
  </div>`;
}





function broadcastHtml() {
  return `<div class="broadcast-box">
      <div class="eyebrow">Creator broadcast</div>
      <p class="tiny muted" style="margin:0">The message shows at the top of every screen for every signed-in user.</p>
      <form id="broadcast-form">
        <textarea class="input" maxlength="300" placeholder="Write the announcement…" required></textarea>
        <div class="banner-line" style="margin-top:10px">
          <span class="tiny faint">Up to 300 characters.</span>
          <button class="btn btn-gold btn-sm" type="submit">Send announcement</button>
        </div>
      </form>
    </div>
    <div class="live-head">
      <div class="eyebrow">Currently live</div>
      ${state.announcement ? `<button class="btn btn-sm btn-ghost" data-action="delete-announcement" data-id="${state.announcement.id}">Delete announcement</button>` : ''}
    </div>
    ${
      state.announcement
        ? `<div class="announcement" style="margin:0"><span class="tag">Announcement</span><div class="body"><b>@${esc(state.announcement.username)}</b> · ${esc(state.announcement.body)}</div><span class="when">${timeAgo(state.announcement.created_at)}</span></div>`
        : '<div class="empty">No announcement yet.</div>'
    }`;
}

function attachBroadcast() {
  const form = $('#broadcast-form');
  if (!form) return;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const textarea = $('textarea', form);
    const body = textarea.value.trim();
    if (!body) return;
    const submit = $('button[type="submit"]', form);
    submit.disabled = true;
    try {
      const data = await api('/mod/broadcast', { method: 'POST', body: { body } });
      state.announcement = data.announcement;
      state.modTab = 'broadcast';
      renderShell();
      toast('Announcement sent to every user.', 'success');
    } catch (error) {
      toast(error.message, 'error');
      submit.disabled = false;
    }
  });
}

async function openDmInspect(aId, bId) {
  try {
    const data = await api(`/mod/dms/${aId}/${bId}`);
    openModal(`
      <div class="modal wide" role="dialog" aria-modal="true" aria-label="Private conversation">
        <div class="modal-head">
          <h3>@${esc(data.a.username)} ↔ @${esc(data.b.username)}</h3>
          <button class="icon-btn" data-action="close-modal" aria-label="Close">✕</button>
        </div>
        <div class="modal-body">
          <div class="inspect-note">Private conversation. Admin access is logged in the audit log.</div>
          ${data.messages
            .map(
              (message) => `<div class="inspect-msg">
                ${avatar({ username: message.username, banner: message.banner }, 'sm')}
                <div class="body">
                  <div class="top"><b>@${esc(message.username)}</b>${roleBadge(message.role)}<span class="faint tiny">${fmtTime(message.created_at)}</span></div>
                  <p>${esc(message.body)}</p>
                </div>
              </div>`
            )
            .join('')}
        </div>
      </div>
    `);
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function deleteMember(userId, username) {
  confirmDialog(
    'Delete account',
    `This permanently deletes @${username}, their messages and their sessions. This cannot be undone.`,
    async () => {
      try {
        await api(`/mod/users/${userId}`, { method: 'DELETE' });
        toast(`@${username} was deleted.`, 'success');
        loadModTab();
      } catch (error) {
        toast(error.message, 'error');
      }
    }
  );
}

// ---------------------------------------------------------------------------
// modal
// ---------------------------------------------------------------------------

function openModal(html) {
  $('#modal-root').innerHTML = `<div class="modal-backdrop" data-close-modal>${html}</div>`;
}

function closeModal() {
  $('#modal-root').innerHTML = '';
}

function confirmDialog(title, message, onConfirm) {
  openModal(`
    <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head">
        <h3>${esc(title)}</h3>
        <button class="icon-btn" data-action="close-modal" aria-label="Close">✕</button>
      </div>
      <div class="modal-body"><p class="muted" style="margin:0">${esc(message)}</p></div>
      <div class="modal-foot">
        <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
        <button class="btn btn-danger" id="confirm-yes">Delete</button>
      </div>
    </div>
  `);
  $('#confirm-yes').addEventListener('click', async () => {
    closeModal();
    await onConfirm();
  });
}

// ---------------------------------------------------------------------------
// global events
// ---------------------------------------------------------------------------

document.addEventListener('click', async (event) => {
  const modalBackdrop = event.target.closest('[data-close-modal]');
  if (modalBackdrop && (event.target === modalBackdrop || event.target.closest('[data-action="close-modal"]'))) {
    closeModal();
    return;
  }

  const choice = event.target.closest('.choice');
  if (choice) {
    const group = choice.closest('.choices');
    if (group) {
      $$('.choice', group).forEach((button) => {
        button.setAttribute('aria-pressed', String(button === choice));
      });
    }
    return;
  }

  const actionButton = event.target.closest('[data-action]');
  if (!actionButton) return;
  const action = actionButton.dataset.action;

  if (action === 'close-modal') {
    closeModal();
    return;
  }

  if (action === 'nav') {
    state.view = actionButton.dataset.view;
    if (state.view === 'chat' && !state.dm) state.chatKey = '';
    renderShell();
    return;
  }

  if (action === 'set-username') {
    const id = Number(actionButton.dataset.id);
    const input = $(`[data-username-input][data-id="${id}"]`);
    if (!Number.isInteger(id) || !input) return;
    const username = input.value.trim();
    if (!username) {
      toast('Type the new username first.', 'error');
      return;
    }
    actionButton.disabled = true;
    try {
      const data = await api(`/mod/users/${id}/username`, { method: 'POST', body: { username } });
      toast(`Username is now @${data.username}.`, 'success');
      loadModTab();
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'set-title') {
    const id = Number(actionButton.dataset.id);
    const input = $(`[data-title-input][data-id="${id}"]`);
    if (!Number.isInteger(id) || !input) return;
    actionButton.disabled = true;
    try {
      const data = await api(`/mod/users/${id}/title`, { method: 'POST', body: { title: input.value } });
      toast(data.title ? `Title saved: ${data.title}.` : 'Title removed.', 'success');
      loadModTab();
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'pick-avatar') {
    const input = $('#avatar-file');
    if (input) input.click();
    return;
  }

  if (action === 'pick-photo') {
    const input = $('#chat-photo');
    if (input) input.click();
    return;
  }

  if (action === 'view-photo') {
    const src = actionButton.getAttribute('src') || '';
    if (!src) return;
    openModal(`<div class="photo-view">
      <img src="${esc(src)}" alt="Picture" />
      <button class="icon-btn photo-close" data-action="close-modal" aria-label="Close">✕</button>
    </div>`);
    return;
  }

  if (action === 'clear-avatar') {
    actionButton.disabled = true;
    try {
      const data = await api('/me/avatar', { method: 'POST', body: { image: '' } });
      state.user.avatar = data.avatar;
      refreshUserAvatar();
      renderView();
      toast('Profile picture removed.', 'success');
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'approve-signup' || action === 'reject-signup') {
    const approve = action === 'approve-signup';
    actionButton.disabled = true;
    try {
      await api(`/mod/signups/${actionButton.dataset.id}/${approve ? 'approve' : 'reject'}`, { method: 'POST' });
      toast(approve ? 'Account accepted.' : 'Request rejected.', 'success');
      loadModTab();
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'set-background') {
    const value = actionButton.dataset.background || '';
    actionButton.disabled = true;
    try {
      const data = await api('/me/appearance', { method: 'POST', body: { background: value } });
      state.user.background = data.background;
      applySiteBackground();
      renderView();
      toast(value ? 'Background saved.' : 'Background set to Midnight.', 'success');
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'save-ring' || action === 'clear-ring') {
    const input = $('#ring-input');
    const color = action === 'clear-ring' ? '' : input ? input.value : '';
    actionButton.disabled = true;
    try {
      const data = await api('/me/appearance', { method: 'POST', body: { ring: color } });
      state.user.ring = data.ring;
      refreshUserAvatar();
      renderView();
      toast(color ? 'Ring colour saved.' : 'Ring removed.', 'success');
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'save-duress') {
    const input = $('#duress-input');
    const password = input ? input.value : '';
    if (password.length < 8) {
      toast('Use at least 8 characters.', 'error');
      return;
    }
    actionButton.disabled = true;
    try {
      const data = await api('/me/duress', { method: 'POST', body: { password } });
      state.user.duress = data.duress;
      renderView();
      toast('Safety password saved.', 'success');
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'clear-duress') {
    actionButton.disabled = true;
    try {
      const data = await api('/me/duress', { method: 'POST', body: { password: '' } });
      state.user.duress = data.duress;
      renderView();
      toast('Safety password turned off.', 'success');
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'open-member') {
    openMember(actionButton.dataset.id);
    return;
  }

  if (action === 'toggle-activity') {
    const next = !state.user.activityVisible;
    actionButton.disabled = true;
    try {
      const data = await api('/me/activity', { method: 'POST', body: { visible: next } });
      state.user.activityVisible = data.activityVisible;
      toast(data.activityVisible ? 'Others can see what you are doing again.' : 'Activity hidden from others.', 'success');
      renderView();
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'logout') {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    logoutLocally();
    return;
  }

  if (action === 'channel') {
    openChannel(actionButton.dataset.channel);
    return;
  }

  if (action === 'close-dm') {
    state.dm = null;
    state.chatKey = '';
    renderShell();
    return;
  }

  if (action === 'open-thread') {
    openThread(actionButton.dataset.id, actionButton.dataset.username, actionButton.dataset.role, actionButton.dataset.banner);
    return;
  }

  if (action === 'new-dm') {
    openNewDm();
    return;
  }

  if (action === 'new-group') {
    newGroupChat();
    return;
  }

  if (action === 'create-group') {
    createGroup(actionButton);
    return;
  }

  if (action === 'open-group') {
    openGroup(actionButton.dataset.id);
    return;
  }

  if (action === 'add-group-member') {
    addGroupMember();
    return;
  }

  if (action === 'add-to-group') {
    addToGroup(actionButton.dataset.id);
    return;
  }

  if (action === 'leave-group') {
    leaveGroup();
    return;
  }

  if (action === 'pick-dm') {
    openThread(actionButton.dataset.id, actionButton.dataset.username, actionButton.dataset.role, actionButton.dataset.banner);
    closeModal();
    return;
  }

  if (action === 'mod-tab') {
    state.modTab = actionButton.dataset.tab;
    $$('[data-action="mod-tab"]').forEach((button) => {
      button.classList.toggle('active', button.dataset.tab === state.modTab);
    });
    loadModTab();
    return;
  }

  if (action === 'ban') {
    const banned = actionButton.dataset.banned === '1';
    actionButton.disabled = true;
    try {
      await api(`/mod/users/${actionButton.dataset.id}/ban`, { method: 'POST', body: { banned } });
      toast(banned ? 'Account banned.' : 'Ban lifted.', 'success');
      loadModTab();
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'del-msg') {
    const id = actionButton.dataset.id;
    try {
      await api(`/mod/messages/${id}`, { method: 'DELETE' });
      const row = actionButton.closest('.msg-row');
      if (row) row.remove();
      if (state.view === 'chat') {
        const message = actionButton.closest('.msg');
        if (message) message.remove();
      }
      if (state.modTab === 'messages') loadModTab();
      toast('Message deleted.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
    return;
  }

  if (action === 'delete-user') {
    deleteMember(Number(actionButton.dataset.id), actionButton.dataset.username);
    return;
  }

  if (action === 'delete-announcement') {
    const id = Number(actionButton.dataset.id);
    if (!Number.isInteger(id)) return;
    actionButton.disabled = true;
    try {
      const data = await api(`/mod/broadcast/${id}`, { method: 'DELETE' });
      state.announcement = data.announcement;
      toast(data.announcement ? 'Announcement removed. An older one is live.' : 'Announcement removed.', 'success');
      renderShell();
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'inspect-dm') {
    openDmInspect(actionButton.dataset.a, actionButton.dataset.b);
    return;
  }

});

document.addEventListener('change', async (event) => {
  const muteSelect = event.target.closest('[data-mute-select]');
  if (muteSelect && muteSelect.value !== '') {
    const minutes = Number(muteSelect.value);
    muteSelect.disabled = true;
    try {
      await api(`/mod/users/${muteSelect.dataset.id}/mute`, { method: 'POST', body: { minutes } });
      toast(minutes === 0 ? 'Mute lifted.' : `Muted for ${minutes} minutes.`, 'success');
      loadModTab();
    } catch (error) {
      toast(error.message, 'error');
      muteSelect.disabled = false;
      muteSelect.value = '';
    }
    return;
  }

  const roleSelect = event.target.closest('[data-role-select]');
  if (roleSelect) {
    const role = roleSelect.value;
    roleSelect.disabled = true;
    try {
      await api(`/mod/users/${roleSelect.dataset.id}/role`, { method: 'POST', body: { role } });
      toast(`Role changed to ${ROLE_LABELS[role]}.`, 'success');
      loadModTab();
    } catch (error) {
      toast(error.message, 'error');
      roleSelect.disabled = false;
      loadModTab();
    }
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeModal();
});

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------

(async function boot() {
  // The calculator comes first, once per browser tab.
  if (sessionStorage.getItem('aster-gate') !== '1') {
    renderCalculator();
    return;
  }
  try {
    const data = await api('/me');
    applyMe(data);
    renderShell();
  } catch {
    renderAuth('login');
  }
})();
