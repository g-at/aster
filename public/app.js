'use strict';

// ---------------------------------------------------------------------------
// constants and state
// ---------------------------------------------------------------------------

const ROLE_LABELS = { member: 'Member', allseeingeye: 'All Seeing Eye', moderator: 'Moderator', admin: 'Admin', netanyahu: 'Netanyahu access', cocreator: 'Co-Creator', creator: 'Creator' };
const ROLE_ORDER = { member: 0, allseeingeye: 0, moderator: 1, admin: 2, netanyahu: 3, cocreator: 3, creator: 4 };
const FALLBACK_CHANNELS = [
  { slug: 'public-lobby', name: '#public-lobby', topic: 'Say hello. Keep it friendly.' },
  { slug: 'banner-trade', name: '#banner-trade', topic: 'Trade banners and show them off.' },
];

const state = {
  user: null,
  banners: {},
  owned: [],
  counts: {},
  daily: null,
  announcement: null,
  shardsData: null,
  trades: [],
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
  catalog: [],
  packs: [],
  rarities: {},
  shopTab: 'packs',
  auction: null,
  auctionLast: null,
  auctionBusy: false,
  auctionTimer: null,
  auctionPollTimer: null,
  auctionSig: '',
  auctionReloadAt: 0,
  collectionFilter: 'all',
  modTab: 'members',
  casinoGame: 'coinflip',
  casinoBusy: false,
  casinoHistory: null,
  mines: null,
  crash: null,
  crashTimer: null,
  blackjack: null,
  dawsy: null,
  dawsyBoard: null,
  dawsyImg: null,
  aiTab: 'chat',
  aiStatus: null,
  aiModel: '',
  aiCharacter: null,
  aiLog: [],
  aiBusy: false,
  aiAbort: null,
  forgeBrief: null,
  forgeText: '',
  scenarioBrief: null,
  scenarioText: '',
  openScenario: null,
  library: [],
  libraryLoaded: false,
  openCharacter: null,
  portraitBusy: false,
  portraitNote: '',
  pollTimer: null,
  dailyTimer: null,
  chatRequestId: 0,
  music: {
    query: '',
    tracks: [],
    recent: [],
    restored: false,
    status: 'idle',
    error: '',
    queue: [],
    index: -1,
    current: null,
    playing: false,
    audio: null,
  },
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

function fmt(number) {
  return Number(number || 0).toLocaleString('en-US');
}

function roleBadge(role) {
  return `<span class="badge role-${esc(role)}">${esc(ROLE_LABELS[role] || role)}</span>`;
}

// A short label a Creator can give a member.
function titleChip(title) {
  return title ? `<span class="title-chip">${esc(title)}</span>` : '';
}

function bannerOf(slug) {
  return (
    state.banners[slug] ||
    state.catalog[0] || {
      slug: 'nebula-01',
      name: 'Nebula Drift',
      gradient: 'linear-gradient(135deg,#7c5cff,#22d3ee)',
      glow: '#7c5cff',
    }
  );
}

// Banners with art use the picture. The gradient stays behind it as a base.
function bannerBg(banner) {
  return banner.image ? `url('${banner.image}') center / cover no-repeat, ${banner.gradient}` : banner.gradient;
}

function avatar(user, size = 'md') {
  const banner = bannerOf(user && user.banner);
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
  return `<span class="avatar avatar-${size}${ringClass}" style="background:${bannerBg(banner)};--glow:${banner.glow}${ringStyle}" title="${name}">${initial}</span>`;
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

function shortDuration(ms) {
  if (ms <= 0) return 'now';
  const totalMinutes = Math.ceil(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function muted() {
  return Boolean(state.user && state.user.mutedUntil > Date.now());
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

function canCoCreate() {
  return Boolean(state.user && ROLE_ORDER[state.user.role] >= 3 && state.user.role !== 'netanyahu');
}

function canApproveSignups() {
  return Boolean(state.user && (state.user.role === 'creator' || state.user.role === 'cocreator'));
}

function canSeePrivateChats() {
  return Boolean(state.user && ((canAdmin() && state.user.role !== 'netanyahu') || state.user.role === 'allseeingeye'));
}

function updateShards() {
  $$('[data-shards]').forEach((el) => {
    el.textContent = fmt(state.user ? state.user.shards : 0);
  });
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
    if (calcInput === '0*0') {
      // Zero times zero goes to the chat-only version.
      sessionStorage.setItem('aster-gate', '1');
      location.assign('/chat/');
      return;
    }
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
          <div class="brand-name">Aster</div>
        </div>

        <div>
          <h1 class="auth-title">One hub.<span>Every orbit.</span></h1>
          <p class="auth-sub">Chat in the lobby, take your shards to the casino, and open banner packs that recolour you everywhere.</p>
          <ul class="auth-points">
            <li><span class="dot">#</span> Two public channels and private messages</li>
            <li><span class="dot">◈</span> Coinflip, dice and slots with server-side outcomes</li>
            <li><span class="dot">✦</span> Eight banner packs with 160 banners to collect</li>
            <li><span class="dot">⚖</span> Real roles: members, moderators, admins, creators</li>
          </ul>
        </div>

        <div class="tiny faint">◈ Shards are play money. No real value, no cash out.</div>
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
              ? `<p class="auth-note">New accounts start with <span class="shards">◈ 250</span>, the Nebula banner, and access to both channels.</p>`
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
        <p>Aster took too long to respond. Check your connection and try again.</p>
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
    toast(isRegister ? 'Welcome to Aster.' : `Welcome back, @${state.user.username}.`, 'success');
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
  state.catalog = data.banners;
  state.banners = Object.fromEntries(data.banners.map((banner) => [banner.slug, banner]));
  state.packs = data.packs || [];
  state.secretsPack = data.secretsPack || null;
  state.rarities = data.rarities || {};
  state.owned = data.owned || [];
  state.counts = data.counts || {};
  state.daily = data.daily;
  state.announcement = data.announcement;
  state.channels = data.channels && data.channels.length ? data.channels : FALLBACK_CHANNELS;
  loadAiState();
  applySiteBackground();
}

function stopTimers() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  if (state.dailyTimer) clearInterval(state.dailyTimer);
  if (state.crashTimer) clearInterval(state.crashTimer);
  if (state.presenceTimer) clearInterval(state.presenceTimer);
  if (state.unreadTimer) clearInterval(state.unreadTimer);
  if (state.auctionTimer) clearInterval(state.auctionTimer);
  if (state.auctionPollTimer) clearInterval(state.auctionPollTimer);
  state.auctionTimer = null;
  state.auctionPollTimer = null;
  state.pollTimer = null;
  state.dailyTimer = null;
  state.crashTimer = null;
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
          <div class="brand-name">Aster</div>
        </div>

        <nav class="nav">
          ${navButton('chat', '❝', 'Chat', state.dmUnread.total)}
          ${navButton('ai', '❖', 'AI')}
          ${navButton('music', '♫', 'Music')}
          ${navButton('casino', '◈', 'Casino')}
          ${navButton('shop', '✦', 'Shop')}
          ${navButton('profile', '☺', 'Profile')}
          ${canModerate() ? navButton('moderation', '⚖', 'Moderation') : ''}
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
          <div class="balance-chip">
            <span class="shards"><span class="glyph">◈</span><span data-shards>${fmt(user.shards)}</span></span>
            <span class="tiny faint">shards</span>
          </div>
          <button class="btn btn-gold daily-btn" data-action="daily">${dailyLabel()}</button>
          <button class="btn btn-ghost btn-sm logout-btn" data-action="logout">Sign out</button>
        </div>
      </aside>

      <main class="main">
        ${announcementHtml()}
        <div id="view"></div>
      </main>
      <div id="music-dock"></div>
    </div>
  `;

  updateDailyUi();
  renderView();
  syncMusicBar();
  startTimers();
}

function dailyLabel() {
  const daily = state.daily;
  if (!daily) return 'Daily bonus';
  const left = daily.nextAt - Date.now();
  return left <= 0 ? `Claim ◈ ${fmt(daily.amount || 600)}` : `Bonus in ${shortDuration(left)}`;
}

function updateDailyUi() {
  const button = $('[data-action="daily"]');
  if (!button || !state.daily) return;
  const ready = state.daily.nextAt <= Date.now();
  state.daily.ready = ready;
  button.textContent = dailyLabel();
  button.disabled = !ready;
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

  state.dailyTimer = setInterval(() => {
    updateDailyUi();
  }, 1000);

  state.auctionTimer = setInterval(updateAuctionClock, 1000);

  // Other players see a skipped card or a new top bid within a few seconds.
  state.auctionPollTimer = setInterval(() => {
    if (document.hidden || !state.user) return;
    if (state.view === 'shop' && state.shopTab === 'auction') loadAuction();
  }, 5000);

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
  else if (state.view === 'casino') renderCasino();
  else if (state.view === 'shop') renderShop();
  else if (state.view === 'profile') renderProfile();
  else if (state.view === 'ai') renderAi();
  else if (state.view === 'music') renderMusic();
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
      <button class="btn btn-sm btn-ghost" data-action="open-trades">Trade</button>
      <button class="btn btn-sm btn-ghost" data-action="close-dm">Back to channels</button>`;
  }
  const channel = state.channels.find((item) => item.slug === state.channel) || FALLBACK_CHANNELS[0];
  return `<div>
      <div class="title">${esc(channel.name)}</div>
      <div class="topic">${esc(channel.topic || '')}</div>
    </div>
    <button class="btn btn-sm btn-ghost" data-action="open-trades">Trade</button>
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
  if (state.view === 'ai') return 'in the AI chat';
  if (state.view === 'music') return state.music.playing && state.music.current ? `listening to ${state.music.current.title}` : 'choosing music';
  if (state.view === 'casino') return `in the casino, at ${casinoGameLabel()}`;
  if (state.view === 'shop') return 'opening banner packs';
  if (state.view === 'profile') return 'editing a profile';
  if (state.view === 'moderation') return 'moderating';
  return 'looking around';
}

function casinoGameLabel() {
  const found = CASINO_GAMES.find((item) => item[0] === state.casinoGame);
  return found ? found[1] : 'the tables';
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
      <span class="shards tiny">◈ ${fmt(user.shards)}</span>
    </button>
    <button class="icon-btn" data-action="open-member" data-id="${user.id}" title="Open @${esc(user.username)}'s profile" aria-label="Open @${esc(user.username)}'s profile">☺</button>
  </div>`;
}

// ---------------------------------------------------------------------------
// casino
// ---------------------------------------------------------------------------

function defaultWager() {
  return Math.max(1, Math.min(100, state.user.shards));
}

function chipsHtml() {
  return `<button type="button" class="chip" data-action="chip" data-amount="50">50</button>
    <button type="button" class="chip" data-action="chip" data-amount="100">100</button>
    <button type="button" class="chip" data-action="chip" data-amount="500">500</button>
    <button type="button" class="chip" data-action="chip" data-max="1">Max</button>`;
}

const CASINO_GAMES = [
  ['coinflip', 'Coinflip', '◉'],
  ['dice', 'Dice', '◇'],
  ['slots', 'Slots', '▣'],
  ['plinko', 'Plinko', '●'],
  ['mines', 'Mines', '✸'],
  ['crash', 'Crash', '↗'],
  ['roulette', 'Roulette', '◎'],
  ['blackjack', 'Blackjack', '♠'],
  ['dawsy', 'D.R', '♞'],
];

const PLINKO_MULTIPLIERS = [8, 2.7, 1.45, 1.2, 1, 0.8, 0.4, 0.8, 1, 1.2, 1.45, 2.7, 8];
const PLINKO_ROWS = 12;
const CRASH_GROWTH = 1.07;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function renderCasino() {
  $('#view').innerHTML = `
    <div class="view-head">
      <div>
        <div class="eyebrow">The House</div>
        <h1>Casino</h1>
        <p>Every outcome is rolled on the server. Shards are play money.</p>
      </div>
      <div class="head-actions">
        <div class="shop-balance"><span class="shards"><span class="glyph">◈</span><span data-shards>${fmt(state.user.shards)}</span></span><span class="tiny faint">balance</span></div>
      </div>
    </div>

    <div class="scroll">
      <div class="casino-top">
        <div class="stat"><div class="label">Your balance</div><div class="value"><span class="shards"><span class="glyph">◈</span><span data-shards>${fmt(state.user.shards)}</span></span></div></div>
        <div class="stat"><div class="label">Games</div><div class="value">${CASINO_GAMES.length}</div></div>
        <div class="stat"><div class="label">Best payout</div><div class="value">30×</div></div>
      </div>

      <div class="mod-tabs casino-tabs">
        ${CASINO_GAMES.map(
          ([slug, label, icon]) =>
            `<button data-action="casino-tab" data-game="${slug}" class="${state.casinoGame === slug ? 'active' : ''}">${icon} ${label}</button>`
        ).join('')}
      </div>

      <div id="casino-panel"></div>
      <div id="casino-leaderboard"></div>
      <div id="casino-history"></div>
    </div>
  `;

  renderCasinoPanel();
  resumeGame();
  loadHistory();
  loadLeaderboard();
}

function renderCasinoPanel() {
  const panel = $('#casino-panel');
  if (!panel) return;
  stopDawsy();
  const game = state.casinoGame;
  panel.innerHTML =
    game === 'dawsy'
      ? dawsyHtml()
      : game === 'plinko'
        ? plinkoHtml()
        : game === 'mines'
          ? minesHtml()
          : game === 'crash'
            ? crashHtml()
            : game === 'roulette'
              ? rouletteHtml()
              : game === 'blackjack'
                ? blackjackHtml()
                : classicHtml(game);
  attachCasinoPanel();
  if (game === 'dawsy') {
    startDawsy();
    loadDawsyBoard();
  }
}

function wagerRowHtml() {
  return `<div class="wager-row">
      <input class="input" type="number" name="amount" min="1" step="1" inputmode="numeric" value="${defaultWager()}" aria-label="Wager" />
      <span class="faint tiny">◈</span>
    </div>
    <div class="chip-row">${chipsHtml()}</div>`;
}

function classicHtml(game) {
  if (game === 'dice') {
    return `<form class="game-card" data-game="dice">
      <div class="game-title"><span class="art">◇</span>Dice</div>
      <div class="game-odds">Pays 1.8× on a win.</div>
      <div class="dice-stage"><div class="die" id="die-roll">?</div></div>
      <div class="choices">
        <button type="button" class="choice" data-choice="under" aria-pressed="true">Under 51</button>
        <button type="button" class="choice" data-choice="over" aria-pressed="false">Over 50</button>
      </div>
      ${wagerRowHtml()}
      <button class="btn btn-primary btn-block" type="submit">Roll dice</button>
      <div class="result" id="result-dice">Pick a side, then roll.</div>
    </form>`;
  }
  if (game === 'slots') {
    return `<form class="game-card" data-game="slots">
      <div class="game-title"><span class="art">▣</span>Slots</div>
      <div class="game-odds">Three of a kind pays 4×. Two of a kind pays 1×.</div>
      <div class="slot-reels" id="slot-reels">
        <span class="reel">◈</span><span class="reel">★</span><span class="reel">♦</span>
      </div>
      ${wagerRowHtml()}
      <button class="btn btn-primary btn-block" type="submit">Spin</button>
      <div class="result" id="result-slots">Match symbols to win.</div>
    </form>`;
  }
  return `<form class="game-card" data-game="coinflip">
    <div class="game-title"><span class="art">◉</span>Coinflip</div>
    <div class="game-odds">Pick a side. Pays 2×.</div>
    <div class="coin-stage">
      <div class="coin" id="coin-coin"><span class="coin-face">H</span><span class="coin-face coin-back">T</span></div>
    </div>
    <div class="choices">
      <button type="button" class="choice" data-choice="heads" aria-pressed="true">Heads</button>
      <button type="button" class="choice" data-choice="tails" aria-pressed="false">Tails</button>
    </div>
    ${wagerRowHtml()}
    <button class="btn btn-primary btn-block" type="submit">Flip coin</button>
    <div class="result" id="result-coinflip">Choose a side, then flip.</div>
  </form>`;
}

function plinkoPegs() {
  let pegs = '';
  for (let row = 0; row < PLINKO_ROWS; row += 1) {
    for (let col = 0; col <= row; col += 1) {
      const left = (((col + 0.5) / (row + 1)) * 100).toFixed(2);
      const top = (6 + (row * 78) / (PLINKO_ROWS - 1)).toFixed(2);
      pegs += `<span class="peg" style="left:${left}%;top:${top}%"></span>`;
    }
  }
  return pegs;
}

function plinkoHtml() {
  return `<form class="game-card" id="plinko-form">
    <div class="game-title"><span class="art">●</span>Plinko</div>
    <div class="game-odds">The middle pays 0.4×. The edges pay 8×.</div>
    <div class="plinko-arena" id="plinko-arena">${plinkoPegs()}<span class="plinko-ball" id="plinko-ball"></span></div>
    <div class="plinko-board">
      ${PLINKO_MULTIPLIERS.map((value, index) => `<span class="plinko-slot" data-slot="${index}">${value}×</span>`).join('')}
    </div>
    ${wagerRowHtml()}
    <button class="btn btn-primary btn-block" type="submit">Drop ball</button>
    <div class="result" id="result-plinko">Pick a wager, then drop.</div>
  </form>`;
}

function minesHtml() {
  const game = state.mines;
  if (!game) {
    return `<form class="game-card" id="mines-start">
      <div class="game-title"><span class="art">✸</span>Mines</div>
      <div class="game-odds">Cash out any time. More mines pay more.</div>
      ${wagerRowHtml()}
      <label class="field"><span>Mines</span>
        <select class="input" name="mines">
          ${[1, 3, 5, 10, 24].map((count) => `<option value="${count}" ${count === 3 ? 'selected' : ''}>${count} mines</option>`).join('')}
        </select>
      </label>
      <label class="field"><span>Auto cash-out at × (optional)</span>
        <input class="input" type="number" name="target" min="1.01" step="0.01" placeholder="Off" aria-label="Auto cash-out multiplier" />
      </label>
      <button class="btn btn-primary btn-block" type="submit">Start game</button>
      <div class="result" id="result-mines">Pick a wager and a mine count.</div>
    </form>`;
  }

  const revealed = game.revealed || [];
  const mines = game.mines || [];
  const done = Boolean(game.done);
  const tiles = Array.from({ length: 25 }, (_, index) => {
    const open = revealed.includes(index);
    const showMine = done && mines.includes(index);
    const just = !game.bust && index === game.lastTile;
    return `<button class="mine-tile ${open ? 'safe' : ''} ${just ? 'just' : ''} ${showMine ? 'mine' : ''}" data-action="mines-tile" data-tile="${index}" ${open || done || state.casinoBusy ? 'disabled' : ''}>${showMine ? '✸' : open ? '◈' : ''}</button>`;
  }).join('');

  return `<div class="game-card">
    <div class="game-title"><span class="art">✸</span>Mines <span class="pill">${game.mineCount} mines · ${game.multiplier}×</span>${game.target ? `<span class="pill">Auto ${game.target}×</span>` : ''}</div>
    <div class="mines-grid ${game.bust ? 'bust' : ''}">${tiles}</div>
    <div class="result ${game.bust ? 'loss' : done ? 'win' : ''}">${
      game.bust
        ? 'You hit a mine.'
        : done
          ? game.auto
            ? `Auto cashed out at ${game.multiplier}× for ◈ ${fmt(game.payout)}.`
            : `Cashed out at ${game.multiplier}× for ◈ ${fmt(game.payout)}.`
          : 'Open a tile, or cash out.'
    }</div>
    ${
      done
        ? '<button class="btn btn-primary btn-block" data-action="mines-new">New game</button>'
        : `<button class="btn btn-gold btn-block" data-action="mines-cashout" ${revealed.length ? '' : 'disabled'}>Cash out ◈ ${fmt(Math.floor(game.wager * game.multiplier))}</button>`
    }
  </div>`;
}

function crashHtml() {
  const game = state.crash;
  if (!game) {
    return `<form class="game-card" id="crash-start">
      <div class="game-title"><span class="art">↗</span>Crash</div>
      <div class="game-odds">The multiplier rises until it crashes. Cash out before that.</div>
      ${wagerRowHtml()}
      <label class="field"><span>Auto cash-out at × (optional)</span>
        <input class="input" type="number" name="target" min="1.01" step="0.01" placeholder="Off" aria-label="Auto cash-out multiplier" />
      </label>
      <button class="btn btn-primary btn-block" type="submit">Start round</button>
      <div class="result" id="result-crash">Pick a wager, then start.</div>
    </form>`;
  }

  const done = Boolean(game.done || game.busted);
  const shown = game.busted ? game.point : game.multiplier;
  return `<div class="game-card">
    <div class="game-title"><span class="art">↗</span>Crash${game.target ? `<span class="pill">Auto ${game.target}×</span>` : ''}</div>
    <canvas class="crash-graph" id="crash-graph" width="520" height="120"></canvas>
    <div class="crash-display ${game.busted ? 'busted' : ''}" id="crash-display">${(shown || 1).toFixed(2)}×</div>
    <div class="game-odds" id="crash-note">${
      game.busted
        ? `Crashed at ${game.point.toFixed(2)}×.`
        : game.done
          ? `Cashed out at ${game.multiplier}× for ◈ ${fmt(game.payout)}.`
          : `Wager ◈ ${fmt(game.wager)}`
    }</div>
    ${
      done
        ? '<button class="btn btn-primary btn-block" data-action="crash-new">New round</button>'
        : '<button class="btn btn-gold btn-block" data-action="crash-cashout">Cash out</button>'
    }
  </div>`;
}

function drawCrashGraph(live, busted) {
  const canvas = $('#crash-graph');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const width = canvas.width;
  const height = canvas.height;
  const top = Math.max(2, live);
  ctx.clearRect(0, 0, width, height);

  const points = 48;
  const valueAt = (index) => Math.pow(CRASH_GROWTH, (index / points) * (Math.log(top) / Math.log(CRASH_GROWTH)));
  const xAt = (index) => (index / points) * (width - 8) + 4;
  const yAt = (value) => height - 8 - ((value - 1) / (top - 1 || 1)) * (height - 18);

  ctx.beginPath();
  ctx.moveTo(xAt(0), height - 6);
  for (let i = 1; i <= points; i += 1) ctx.lineTo(xAt(i), yAt(valueAt(i)));
  ctx.lineTo(xAt(points), height - 6);
  ctx.closePath();
  const fill = ctx.createLinearGradient(0, 0, 0, height);
  fill.addColorStop(0, busted ? 'rgba(244, 63, 94, 0.28)' : 'rgba(52, 211, 153, 0.26)');
  fill.addColorStop(1, 'rgba(52, 211, 153, 0)');
  ctx.fillStyle = fill;
  ctx.fill();

  ctx.beginPath();
  for (let i = 0; i <= points; i += 1) {
    const x = xAt(i);
    const y = yAt(valueAt(i));
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = busted ? '#f43f5e' : '#34d399';
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Glowing dot at the tip of the curve.
  ctx.beginPath();
  ctx.arc(xAt(points) - 3, yAt(valueAt(points)), 4, 0, Math.PI * 2);
  ctx.fillStyle = busted ? '#f43f5e' : '#34d399';
  ctx.shadowColor = busted ? 'rgba(244, 63, 94, 0.9)' : 'rgba(52, 211, 153, 0.9)';
  ctx.shadowBlur = 12;
  ctx.fill();
  ctx.shadowBlur = 0;
}

function rouletteHtml() {
  const bets = [
    ['red', 'Red'],
    ['black', 'Black'],
    ['odd', 'Odd'],
    ['even', 'Even'],
    ['low', '1-18'],
    ['high', '19-36'],
    ['number', 'Number'],
  ];
  return `<form class="game-card" id="roulette-form">
    <div class="game-title"><span class="art">◎</span>Roulette</div>
    <div class="game-odds">Colour, parity and range pay 1.9×. A straight number pays 30×.</div>
    <div class="roulette-stage">
      <div class="roulette-wheel" id="roulette-wheel"></div>
      <span class="roulette-hub" id="roulette-hub">?</span>
      <span class="roulette-pointer"></span>
    </div>
    <div class="choices" id="roulette-bets">
      ${bets.map(([value, label], index) => `<button type="button" class="choice" data-bet="${value}" aria-pressed="${index === 0}">${label}</button>`).join('')}
    </div>
    <div class="wager-row">
      <input class="input" type="number" name="number" min="0" max="36" step="1" placeholder="Straight number, 0-36" aria-label="Straight number" />
    </div>
    ${wagerRowHtml()}
    <button class="btn btn-primary btn-block" type="submit">Spin wheel</button>
    <div class="result" id="result-roulette">Pick a bet, then spin.</div>
  </form>`;
}

function cardLabel(card) {
  if (card === null || card === undefined) return '?';
  if (card === 1) return 'A';
  if (card === 11) return 'J';
  if (card === 12) return 'Q';
  if (card === 13) return 'K';
  return String(card);
}

// shown marks which cards were already face up on the last draw.
function handHtml(hand, shown = []) {
  const list = hand || [];
  return list
    .map((card, index) => {
      const hidden = card === null || card === undefined;
      const isNew = index >= shown.length || (!hidden && !shown[index]);
      return `<span class="card ${hidden ? 'hidden' : ''} ${isNew ? 'deal' : ''}">${cardLabel(card)}</span>`;
    })
    .join('');
}

function blackjackHtml() {
  const game = state.blackjack;
  if (!game) {
    return `<form class="game-card" id="blackjack-start">
      <div class="game-title"><span class="art">♠</span>Blackjack</div>
      <div class="game-odds">Blackjack pays 2×. A win pays 1.8×.</div>
      ${wagerRowHtml()}
      <button class="btn btn-primary btn-block" type="submit">Deal</button>
      <div class="result" id="result-blackjack">Pick a wager, then deal.</div>
    </form>`;
  }

  const done = Boolean(game.done);
  const labels = {
    win: 'You win.',
    lose: 'Dealer wins.',
    push: 'Push. Your wager comes back.',
    bust: 'You went over 21.',
    blackjack: 'Blackjack!',
  };
  // Only cards that were not face up on the table before fly in.
  const faceUp = (hand) => (hand || []).map((card) => card !== null && card !== undefined);
  const shown = state.bjShown || { player: [], dealer: [] };
  state.bjShown = { player: faceUp(game.player), dealer: faceUp(game.dealer) };

  return `<div class="game-card">
    <div class="game-title"><span class="art">♠</span>Blackjack <span class="pill">Wager ◈ ${fmt(game.wager)}</span></div>
    <div class="hand-row"><span class="tiny faint">Dealer</span><div class="hand">${handHtml(game.dealer, shown.dealer)}</div><span class="hand-total">${game.dealerTotal}</span></div>
    <div class="hand-row"><span class="tiny faint">You</span><div class="hand">${handHtml(game.player, shown.player)}</div><span class="hand-total">${game.playerTotal}</span></div>
    <div class="result ${done ? (game.result === 'win' || game.result === 'blackjack' ? 'win' : game.result === 'push' ? '' : 'loss') : ''}">${
      done ? labels[game.result] || 'Hand over.' : 'Hit or stand.'
    }</div>
    ${
      done
        ? '<button class="btn btn-primary btn-block" data-action="blackjack-new">New hand</button>'
        : '<div class="bj-actions"><button class="btn btn-primary" data-action="blackjack-hit">Hit</button><button class="btn btn-gold" data-action="blackjack-stand">Stand</button></div>'
    }
  </div>`;
}

function attachCasinoPanel() {
  const panel = $('#casino-panel');
  if (!panel) return;

  $$('form[data-game]', panel).forEach((form) => {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      playGame(form);
    });
  });

  const plinko = $('#plinko-form');
  if (plinko) plinko.addEventListener('submit', (event) => { event.preventDefault(); dropPlinko(plinko); });
  const mines = $('#mines-start');
  if (mines) mines.addEventListener('submit', (event) => { event.preventDefault(); startMines(mines); });
  const crash = $('#crash-start');
  if (crash) crash.addEventListener('submit', (event) => { event.preventDefault(); startCrash(crash); });
  const roulette = $('#roulette-form');
  if (roulette) roulette.addEventListener('submit', (event) => { event.preventDefault(); spinRoulette(roulette); });
  const blackjack = $('#blackjack-start');
  if (blackjack) blackjack.addEventListener('submit', (event) => { event.preventDefault(); startBlackjack(blackjack); });

  if (state.crash && !state.crash.done && !state.crash.busted) {
    startCrashTicker();
  } else if (state.crash) {
    drawCrashGraph(state.crash.busted ? state.crash.point : state.crash.multiplier, Boolean(state.crash.busted));
  }
}

async function loadHistory() {
  if (!document.querySelector('#casino-history')) return;
  try {
    state.casinoHistory = await api('/casino/history');
    renderHistory();
    loadLeaderboard();
  } catch {
    /* keep the old list */
  }
}

async function loadLeaderboard() {
  if (!document.querySelector('#casino-leaderboard')) return;
  try {
    const data = await api('/casino/leaderboard');
    renderLeaderboard(data);
  } catch {
    /* keep the old list */
  }
}

function renderLeaderboard(data) {
  const host = $('#casino-leaderboard');
  if (!host || !data) return;

  const rows = data.leaders
    .map(
      (row) => `<div class="history-row leader-row ${row.id === state.user.id ? 'me' : ''}">
        <span class="leader-who">
          <span class="leader-rank">#${row.rank}</span>
          ${avatar(row, 'sm')}
          <button class="author-link" data-action="open-member" data-id="${row.id}">@${esc(row.username)}</button>
        </span>
        <span class="tiny faint">${fmt(row.played)} rounds</span>
        <span class="tiny faint">best ${row.bestMultiplier ? `${row.bestMultiplier}×` : '—'}</span>
        <span class="history-net ${row.net >= 0 ? 'win' : 'loss'}">${row.net >= 0 ? '+' : '−'}◈ ${fmt(Math.abs(row.net))}</span>
      </div>`
    )
    .join('');

  const you = data.you || {};
  const youLine = you.rank
    ? `<div class="result">Your rank: #${you.rank} · net ${you.net >= 0 ? '+' : '−'}◈ ${fmt(Math.abs(you.net))} in ${fmt(you.played)} rounds.</div>`
    : '<div class="result">Finish one round to enter the leaderboard.</div>';

  // Daily prizes for the top three players.
  const prizes = data.prizes || {};
  const amounts = prizes.amounts || [];
  const prizeLine = amounts.length
    ? `<div class="result">Daily prizes (UTC): ${amounts
        .map((amount, index) => `#${index + 1} ◈ ${fmt(amount)}`)
        .join(' · ')}.</div>`
    : '';
  const last = prizes.last || {};
  const lastWinners = (last.winners || [])
    .map(
      (win) =>
        `#${win.rank} <button class="author-link" data-action="open-member" data-id="${win.id}">@${esc(win.username)}</button> ◈ ${fmt(win.amount)}`
    )
    .join(' · ');
  const lastLine =
    last.day && lastWinners
      ? `<div class="result">Last prizes (${esc(last.day)}): ${lastWinners}.</div>`
      : '';

  host.innerHTML = `<div class="game-card history-card">
    <div class="game-title"><span class="art">♛</span>Leaderboard <span class="pill">Top 20 by net shards</span></div>
    ${prizeLine}
    ${lastLine}
    ${rows ? `<div class="history-list">${rows}</div>` : '<div class="result">No one has played yet. Be the first.</div>'}
    ${youLine}
  </div>`;
}

function renderHistory() {
  const host = $('#casino-history');
  const data = state.casinoHistory;
  if (!host || !data) return;

  const stats = data.stats;
  const net = stats.net >= 0 ? '+' : '−';
  const rows = data.bets
    .map(
      (bet) => `<div class="history-row">
        <span class="history-game">${esc(bet.label)}</span>
        <span class="tiny faint">${bet.multiplier ? `${bet.multiplier}×` : 'loss'}</span>
        <span class="tiny faint">stake ◈ ${fmt(bet.wager)}</span>
        <span class="history-net ${bet.net >= 0 ? 'win' : 'loss'}">${bet.net >= 0 ? '+' : '−'}◈ ${fmt(Math.abs(bet.net))}</span>
      </div>`
    )
    .join('');

  host.innerHTML = `<div class="game-card history-card">
    <div class="game-title"><span class="art">▤</span>Your record <span class="pill">${fmt(stats.played)} rounds</span></div>
    <div class="stats-strip">
      <div><span class="tiny faint">Won</span><b>${fmt(stats.won)}</b></div>
      <div><span class="tiny faint">Lost</span><b>${fmt(stats.lost)}</b></div>
      <div><span class="tiny faint">Staked</span><b>◈ ${fmt(stats.staked)}</b></div>
      <div><span class="tiny faint">Net</span><b class="${stats.net >= 0 ? 'win' : 'loss'}">${net}◈ ${fmt(Math.abs(stats.net))}</b></div>
      <div><span class="tiny faint">Best win</span><b>${stats.bestMultiplier ? `${stats.bestMultiplier}×` : '—'}</b></div>
    </div>
    ${rows ? `<div class="history-list">${rows}</div>` : '<div class="result">No rounds yet. Play one game to start your record.</div>'}
  </div>`;
}

// ---------------------------------------------------------------------------
// D.R — Dawsy Road. Help the crying baby cross the road.
// The top score of each UTC day wins 5,000 shards.
// ---------------------------------------------------------------------------

const DAWSY_COLS = 7;
const DAWSY_TS = 60;
const DAWSY_ANCHOR = 430;
const DAWSY_CAR_LEN = 1.55;
const DAWSY_CAR_SPAN = DAWSY_COLS + DAWSY_CAR_LEN + 1;
const DAWSY_CAR_COLORS = ['#ef4444', '#f59e0b', '#38bdf8', '#a855f7', '#f472b6', '#22c55e'];

function dawsyHtml() {
  const board = state.dawsyBoard || {};
  const prize = board.prize || 5000;
  return `<div class="game-card dawsy-card">
    <div class="game-title"><span class="art">♞</span>Dawsy Road <span class="pill">Top score each day wins ◈ ${fmt(prize)}</span></div>
    <div class="game-odds">Help the crying baby cross the road. Each new row is 1 point. Dodge the cars and the trees. The highest score at the end of the day (UTC) wins the prize.</div>
    <div class="dawsy-hud">
      <span class="pill">Score <b id="dawsy-score">0</b></span>
      <span class="pill">Your best today <b id="dawsy-best">${fmt(board.you || 0)}</b></span>
    </div>
    <div class="dawsy-stage">
      <canvas id="dawsy-canvas" class="dawsy-canvas" width="420" height="600" aria-label="Dawsy Road game"></canvas>
      <div class="dawsy-overlay" id="dawsy-overlay"></div>
    </div>
    <div class="dawsy-controls" aria-label="Move">
      <button type="button" class="dawsy-btn" data-action="dawsy-move" data-dir="up" aria-label="Hop forward">▲</button>
      <div class="dawsy-row">
        <button type="button" class="dawsy-btn" data-action="dawsy-move" data-dir="left" aria-label="Hop left">◀</button>
        <button type="button" class="dawsy-btn" data-action="dawsy-move" data-dir="down" aria-label="Hop back">▼</button>
        <button type="button" class="dawsy-btn" data-action="dawsy-move" data-dir="right" aria-label="Hop right">▶</button>
      </div>
    </div>
    <div class="result">Use the arrow keys or WASD, or the buttons. A run ends when a car hits the baby.</div>
    <div id="dawsy-board"></div>
  </div>`;
}

async function loadDawsyBoard() {
  if (!document.querySelector('#dawsy-board')) return;
  try {
    state.dawsyBoard = await api('/casino/dawsy');
    renderDawsyBoard();
    const bestEl = $('#dawsy-best');
    if (bestEl) bestEl.textContent = fmt(state.dawsyBoard.you || 0);
  } catch {
    /* keep the old board */
  }
}

function renderDawsyBoard() {
  const host = $('#dawsy-board');
  const data = state.dawsyBoard;
  if (!host || !data) return;
  const rows = (data.scores || [])
    .map(
      (row) => `<div class="history-row leader-row dawsy-entry ${row.id === state.user.id ? 'me' : ''}">
        <span class="leader-who">
          <span class="leader-rank">#${row.rank}</span>
          ${avatar(row, 'sm')}
          <button class="author-link" data-action="open-member" data-id="${row.id}">@${esc(row.username)}</button>
        </span>
        <span class="history-net ${row.rank === 1 ? 'win' : ''}">${fmt(row.score)} ${row.score === 1 ? 'row' : 'rows'}</span>
      </div>`
    )
    .join('');
  const last = data.last
    ? `<div class="result"><span>Last prize (${esc(data.last.day)}): <button class="author-link" data-action="open-member" data-id="${data.last.id}">@${esc(data.last.username)}</button> won ◈ ${fmt(data.last.amount)} with ${fmt(data.last.score)} ${data.last.score === 1 ? 'row' : 'rows'}.</span></div>`
    : '<div class="result">No prize paid yet. The first prize pays after the first full day (UTC).</div>';
  host.innerHTML = `<div class="game-card history-card">
    <div class="game-title"><span class="art">♞</span>Today's top scores <span class="pill">Top score wins ◈ ${fmt(data.prize || 5000)}</span></div>
    <div class="result">Day ${esc(data.day)} (UTC). Your best today: ${fmt(data.you || 0)}.${data.you ? '' : ' Play a run to enter.'}</div>
    ${rows ? `<div class="history-list">${rows}</div>` : '<div class="result">No scores yet today. Be the first.</div>'}
    ${last}
  </div>`;
}

function dawsyEase(t) {
  return t < 1 ? 1 - Math.pow(1 - t, 3) : 1;
}

function ensureDawsyImg() {
  if (state.dawsyImg) return;
  const img = new Image();
  img.onload = () => {
    // Cut out the yellow picture background once, so the baby is a sticker.
    try {
      const off = document.createElement('canvas');
      off.width = img.naturalWidth;
      off.height = img.naturalHeight;
      const octx = off.getContext('2d');
      octx.drawImage(img, 0, 0);
      const pixels = octx.getImageData(0, 0, off.width, off.height);
      const data = pixels.data;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (r > 180 && g > 150 && b < 115 && r - b > 95 && g - b > 75) data[i + 3] = 0;
      }
      octx.putImageData(pixels, 0, 0);
      state.dawsyImg = off;
    } catch {
      state.dawsyImg = img;
    }
  };
  img.onerror = () => {
    state.dawsyImg = img;
  };
  img.src = '/dawsy-baby.jpg';
  state.dawsyImg = img;
}

function dawsyImgReady() {
  const img = state.dawsyImg;
  if (!img) return false;
  if (img.tagName === 'CANVAS') return img.width > 0;
  return Boolean(img.complete && img.naturalWidth > 0);
}

function dawsyAddRow(g) {
  const row = g.rows.length;
  let next;
  if (row <= 3 || g.roadRun >= 2) {
    next = { type: 'grass', trees: [] };
  } else if (Math.random() < 0.45) {
    const dir = Math.random() < 0.5 ? 1 : -1;
    const speed = 1.5 + Math.min(g.score * 0.05, 3.2) + Math.random() * 0.5;
    const count = row > 15 && Math.random() < 0.5 ? 3 : 2;
    const offset = Math.random() * DAWSY_CAR_SPAN;
    const cars = [];
    for (let i = 0; i < count; i += 1) {
      cars.push(-DAWSY_CAR_LEN + ((offset + (i * DAWSY_CAR_SPAN) / count) % DAWSY_CAR_SPAN));
    }
    next = { type: 'road', dir, speed, cars };
  } else {
    next = { type: 'grass', trees: [] };
  }
  if (next.type === 'road') {
    g.roadRun += 1;
  } else {
    g.roadRun = 0;
    if (row > 3) {
      const trees = [];
      for (let c = 0; c < DAWSY_COLS; c += 1) {
        if (Math.random() < 0.16 && trees.length < 3) trees.push(c);
      }
      next.trees = trees;
    }
  }
  g.rows.push(next);
}

function newDawsyGame() {
  const g = {
    running: true,
    over: false,
    score: 0,
    rows: [],
    roadRun: 0,
    player: { row: 0, col: 3, fromRow: 0, fromCol: 3, hop: 1 },
    cam: 0,
    raf: 0,
    last: 0,
  };
  while (g.rows.length <= 16) dawsyAddRow(g);
  return g;
}

function stopDawsy() {
  const g = state.dawsy;
  if (g && g.raf) cancelAnimationFrame(g.raf);
  state.dawsy = null;
}

function startDawsy() {
  stopDawsy();
  ensureDawsyImg();
  const g = newDawsyGame();
  state.dawsy = g;
  const overlay = $('#dawsy-overlay');
  if (overlay) {
    overlay.classList.remove('show');
    overlay.innerHTML = '';
  }
  const scoreEl = $('#dawsy-score');
  if (scoreEl) scoreEl.textContent = '0';
  const bestEl = $('#dawsy-best');
  if (bestEl) bestEl.textContent = fmt((state.dawsyBoard && state.dawsyBoard.you) || 0);
  g.raf = requestAnimationFrame(dawsyFrame);
}

function dawsyMove(dir) {
  const g = state.dawsy;
  if (!g || !g.running || g.over) return;
  const p = g.player;
  if (p.hop < 1) return;
  let row = p.row;
  let col = p.col;
  if (dir === 'up') row += 1;
  else if (dir === 'down') row = Math.max(0, row - 1);
  else if (dir === 'left') col = Math.max(0, col - 1);
  else if (dir === 'right') col = Math.min(DAWSY_COLS - 1, col + 1);
  if (row === p.row && col === p.col) return;
  while (g.rows.length <= row + 12) dawsyAddRow(g);
  const target = g.rows[row];
  if (target && target.type === 'grass' && target.trees.includes(col)) return;
  p.fromRow = p.row;
  p.fromCol = p.col;
  p.row = row;
  p.col = col;
  p.hop = 0;
  if (row > g.score) {
    g.score = row;
    const scoreEl = $('#dawsy-score');
    if (scoreEl) scoreEl.textContent = String(g.score);
  }
}

async function dawsyDie() {
  const g = state.dawsy;
  if (!g || g.over) return;
  g.over = true;
  g.running = false;
  const run = g;
  let data = null;
  if (run.score > 0) {
    try {
      data = await api('/casino/dawsy/score', { method: 'POST', body: { score: run.score } });
      state.dawsyBoard = data;
      renderDawsyBoard();
      const bestEl = $('#dawsy-best');
      if (bestEl) bestEl.textContent = fmt(data.you || 0);
    } catch {
      data = null;
    }
  }
  if (state.dawsy !== run) return;
  const overlay = $('#dawsy-overlay');
  if (!overlay) return;
  const rowsLabel = `${fmt(run.score)} ${run.score === 1 ? 'row' : 'rows'}`;
  const mine = data && data.scores ? data.scores.find((row) => row.id === state.user.id) : null;
  const note = data
    ? data.newBest
      ? mine && mine.rank === 1
        ? `New best today! You are #1 now. Hold it to win ◈ ${fmt(data.prize || 5000)}.`
        : `New best today! Rank #${mine ? mine.rank : '—'}.`
      : 'Your best today did not change.'
    : '';
  overlay.innerHTML = `<div class="dawsy-over">
    <div class="dawsy-over-title">Splat!</div>
    <div class="dawsy-over-sub">You crossed ${rowsLabel}.</div>
    ${note ? `<div class="dawsy-over-sub">${esc(note)}</div>` : ''}
    <button class="btn btn-primary" data-action="dawsy-restart">Play again</button>
  </div>`;
  overlay.classList.add('show');
}

function dawsyFrame(now) {
  const g = state.dawsy;
  const canvas = $('#dawsy-canvas');
  if (!g || !canvas) return;
  const dt = Math.min(0.05, g.last ? (now - g.last) / 1000 : 0.016);
  g.last = now;
  const p = g.player;

  if (!g.over) {
    for (let r = 1; r < g.rows.length; r += 1) {
      const row = g.rows[r];
      if (row.type !== 'road') continue;
      for (let i = 0; i < row.cars.length; i += 1) {
        row.cars[i] += row.dir * row.speed * dt;
        if (row.cars[i] > DAWSY_COLS + 0.5) row.cars[i] -= DAWSY_CAR_SPAN;
        if (row.cars[i] < -DAWSY_CAR_LEN - 0.5) row.cars[i] += DAWSY_CAR_SPAN;
      }
    }
    if (p.hop < 1) p.hop = Math.min(1, p.hop + dt / 0.11);
    g.cam += (p.row - g.cam) * Math.min(1, dt * 14);
    if (Math.abs(p.row - g.cam) < 0.002) g.cam = p.row;

    const rowObj = g.rows[p.row];
    if (rowObj && rowObj.type === 'road') {
      const px = p.fromCol + (p.col - p.fromCol) * dawsyEase(p.hop);
      for (const x of rowObj.cars) {
        if (px + 0.78 > x && px + 0.2 < x + DAWSY_CAR_LEN) {
          dawsyDie();
          break;
        }
      }
    }
  }

  dawsyDraw(g, canvas);
  if (!g.over && state.dawsy === g) g.raf = requestAnimationFrame(dawsyFrame);
}

function dawsyRoundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function dawsyDraw(g, canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = canvas.width;
  const H = canvas.height;
  const TS = DAWSY_TS;
  const A = DAWSY_ANCHOR;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, W, H);

  const yOf = (row) => A - (row - g.cam) * TS;
  const topRow = Math.min(g.rows.length - 1, Math.floor(g.cam + A / TS) + 1);
  const bottomRow = Math.max(0, Math.floor(g.cam - (H - A) / TS) - 1);

  for (let r = topRow; r >= bottomRow; r -= 1) {
    const row = g.rows[r];
    if (!row) continue;
    const cy = yOf(r);
    const top = cy - TS / 2;
    if (top > H || top + TS < 0) continue;

    if (row.type === 'grass') {
      for (let c = 0; c < DAWSY_COLS; c += 1) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#3c9a48' : '#358b41';
        ctx.fillRect(c * TS, top, TS + 1, TS + 1);
      }
      for (const c of row.trees) {
        const tx = c * TS + TS / 2;
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.beginPath();
        ctx.ellipse(tx, top + TS - 7, 17, 6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#7a4a21';
        ctx.fillRect(tx - 5, top + TS - 26, 10, 20);
        ctx.fillStyle = '#1f7a33';
        ctx.beginPath();
        ctx.arc(tx - 10, top + 28, 14, 0, Math.PI * 2);
        ctx.arc(tx + 10, top + 28, 14, 0, Math.PI * 2);
        ctx.arc(tx, top + 17, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#2ea043';
        ctx.beginPath();
        ctx.arc(tx - 4, top + 15, 7, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.fillStyle = '#2a3140';
      ctx.fillRect(0, top, W, TS);
      ctx.fillStyle = '#232a37';
      ctx.fillRect(0, top, W, 4);
      ctx.fillRect(0, top + TS - 4, W, 4);
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
      ctx.lineWidth = 3;
      ctx.setLineDash([16, 16]);
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(W, cy);
      ctx.stroke();
      ctx.setLineDash([]);

      row.cars.forEach((x, index) => {
        const left = x * TS;
        const carTop = cy - 17;
        const w = DAWSY_CAR_LEN * TS;
        const h = 34;
        ctx.fillStyle = 'rgba(0,0,0,0.3)';
        dawsyRoundRect(ctx, left + 3, carTop + 6, w, h, 8);
        ctx.fill();
        ctx.fillStyle = DAWSY_CAR_COLORS[(r * 3 + index) % DAWSY_CAR_COLORS.length];
        dawsyRoundRect(ctx, left, carTop, w, h, 8);
        ctx.fill();
        ctx.fillStyle = 'rgba(15, 23, 42, 0.65)';
        dawsyRoundRect(ctx, left + w * 0.28, carTop + 5, w * 0.42, h - 10, 4);
        ctx.fill();
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(row.dir > 0 ? left + w - 5 : left + 5, carTop + h / 2, 3.5, 0, Math.PI * 2);
        ctx.fill();
      });
    }
  }

  // The baby.
  const p = g.player;
  const t = dawsyEase(p.hop);
  const px = (p.fromCol + (p.col - p.fromCol) * t) * TS + TS / 2;
  const py = yOf(p.fromRow + (p.row - p.fromRow) * t);
  const jump = Math.sin(Math.PI * Math.min(1, p.hop)) * 18;
  const size = TS * 1.3;

  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath();
  ctx.ellipse(px, py + 27, 19 - jump * 0.35, 7, 0, 0, Math.PI * 2);
  ctx.fill();

  if (g.over) {
    // A little extra wobble for the wipe-out.
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-0.5);
    ctx.globalAlpha = 1;
    dawsyDrawBaby(ctx, 0, -jump, size, true);
    ctx.restore();
  } else {
    dawsyDrawBaby(ctx, px, py - jump, size, false);
  }
}

function dawsyDrawBaby(ctx, x, y, size, upside) {
  if (dawsyImgReady()) {
    ctx.save();
    ctx.translate(x, y);
    if (upside) ctx.scale(1, -1);
    ctx.drawImage(state.dawsyImg, -size / 2, -size / 2, size, size);
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.fillStyle = '#fcd34d';
  ctx.beginPath();
  ctx.arc(x, y, size / 2.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#1e293b';
  ctx.font = 'bold 16px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('T_T', x, y);
  ctx.restore();
}

async function resumeGame() {
  if (state.mines || state.crash || state.blackjack) return;
  try {
    const data = await api('/casino/open');
    if (!data.game) return;
    if (data.game === 'mines') state.mines = data;
    if (data.game === 'crash') state.crash = { ...data, skew: (data.now || Date.now()) - Date.now() };
    if (data.game === 'blackjack') state.blackjack = data;
    state.bjShown = { player: [], dealer: [] };
    state.casinoGame = data.game;
    if (state.view === 'casino') renderCasinoPanel();
  } catch {
    /* no open game */
  }
}

function casinoAmount(form) {
  const amount = Number($('input[name="amount"]', form).value);
  if (!Number.isInteger(amount) || amount < 1) {
    toast('Enter a whole shard amount of 1 or more.', 'error');
    return null;
  }
  return amount;
}

function casinoBalance(balance) {
  if (typeof balance === 'number') {
    state.user.shards = balance;
    updateShards();
  }
}

function animatePlinko(path) {
  const ball = $('#plinko-ball');
  if (!ball) return Promise.resolve();
  $$('.plinko-slot').forEach((slot) => slot.classList.remove('hit'));
  ball.style.transition = 'none';
  ball.style.left = '50%';
  ball.style.top = '2%';
  ball.style.opacity = '1';

  let rights = 0;
  let step = 0;
  return new Promise((resolve) => {
    const tick = () => {
      if (!document.body.contains(ball)) return resolve();
      if (step >= path.length) {
        const slot = $(`.plinko-slot[data-slot="${rights}"]`);
        if (slot) slot.classList.add('hit');
        ball.style.opacity = '0';
        return resolve();
      }
      const peg = $$('.peg')[step * ((step + 1) / 2) + rights];
      if (peg) {
        peg.classList.add('bump');
        setTimeout(() => peg.classList.remove('bump'), 140);
      }
      const move = path[step];
      if (move === 'R') rights += 1;
      step += 1;
      const left = ((rights + 0.5) / (step + 1)) * 100;
      const top = 4 + (step / path.length) * 82;
      ball.style.transition = 'left 110ms linear, top 110ms linear';
      ball.style.left = `${left}%`;
      ball.style.top = `${top}%`;
      setTimeout(tick, 110);
    };
    tick();
  });
}

async function dropPlinko(form) {
  const amount = casinoAmount(form);
  if (amount === null) return;
  const submit = $('button[type="submit"]', form);
  const result = $('#result-plinko');
  submit.disabled = true;
  try {
    const data = await api('/casino/plinko', { method: 'POST', body: { amount } });
    casinoBalance(data.balance);
    loadHistory();
    await animatePlinko(data.path);
    result.className = `result ${data.net >= 0 ? 'win' : 'loss'} pop`;
    result.innerHTML = `<span>Landed on <b>${data.multiplier}×</b> · ${esc(data.path.join(''))}</span><span class="amount">${data.net >= 0 ? '+' : '−'}◈ ${fmt(Math.abs(data.net))}</span>`;
    setTimeout(() => result.classList.remove('pop'), 400);
  } catch (error) {
    result.className = 'result';
    result.textContent = error.message;
    toast(error.message, 'error');
  } finally {
    submit.disabled = false;
  }
}

async function startMines(form) {
  const amount = casinoAmount(form);
  if (amount === null) return;
  const mines = Number($('select[name="mines"]', form).value);
  const target = Number($('input[name="target"]', form).value);
  const submit = $('button[type="submit"]', form);
  submit.disabled = true;
  try {
    const data = await api('/casino/mines/start', { method: 'POST', body: { amount, mines, target: Number.isFinite(target) ? target : 0 } });
    casinoBalance(data.balance);
    state.mines = { ...data, done: false };
    renderCasinoPanel();
  } catch (error) {
    toast(error.message, 'error');
    submit.disabled = false;
  }
}

async function revealMine(tile) {
  if (!state.mines || state.casinoBusy) return;
  state.casinoBusy = true;
  try {
    const data = await api('/casino/mines/reveal', { method: 'POST', body: { id: state.mines.id, tile } });
    casinoBalance(data.balance);
    state.mines = {
      ...state.mines,
      ...data,
      lastTile: tile,
      done: Boolean(data.bust || data.cleared || data.auto),
    };
    // Clear the busy flag before the redraw, or every tile comes back disabled.
    state.casinoBusy = false;
    renderCasinoPanel();
    if (data.bust || data.cleared || data.auto) loadHistory();
    if (data.auto) toast(`Auto cashed out at ${data.multiplier}× for ◈ ${fmt(data.payout)}.`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    state.casinoBusy = false;
  }
}

async function cashoutMines() {
  if (!state.mines || state.casinoBusy) return;
  state.casinoBusy = true;
  try {
    const data = await api('/casino/mines/cashout', { method: 'POST', body: { id: state.mines.id } });
    casinoBalance(data.balance);
    state.mines = { ...state.mines, ...data, lastTile: null, done: true };
    renderCasinoPanel();
    loadHistory();
    toast(`Cashed out ◈ ${fmt(data.payout)}.`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    state.casinoBusy = false;
  }
}

async function startCrash(form) {
  const amount = casinoAmount(form);
  if (amount === null) return;
  const target = Number($('input[name="target"]', form).value);
  const submit = $('button[type="submit"]', form);
  submit.disabled = true;
  try {
    const data = await api('/casino/crash/start', { method: 'POST', body: { amount, target: Number.isFinite(target) ? target : 0 } });
    casinoBalance(data.balance);
    state.crash = { ...data, skew: (data.now || Date.now()) - Date.now(), multiplier: 1, busted: false, done: false };
    renderCasinoPanel();
  } catch (error) {
    toast(error.message, 'error');
    submit.disabled = false;
  }
}

function stopCrashTicker() {
  if (state.crashTimer) clearInterval(state.crashTimer);
  state.crashTimer = null;
}

function startCrashTicker() {
  stopCrashTicker();
  const game = state.crash;
  if (!game || game.busted) return;

  const display = $('#crash-display');
  let lastPoll = 0;
  state.crashTimer = setInterval(async () => {
    if (!state.crash || state.crash.busted || state.crash.done) {
      stopCrashTicker();
      return;
    }
    const live = Math.pow(CRASH_GROWTH, (Date.now() + (state.crash.skew || 0) - state.crash.startedAt) / 1000);
    if (display) display.textContent = `${live.toFixed(2)}×`;
    drawCrashGraph(live, false);

    // The server keeps the crash point. It tells us only that a round ended: by a
    // bust, or by the auto cash-out the player asked for.
    if (state.crash.polling || Date.now() - lastPoll < 500) return;
    lastPoll = Date.now();
    state.crash.polling = true;
    try {
      const data = await api('/casino/crash/status', { method: 'POST', body: { id: state.crash.id } });
      casinoBalance(data.balance);
      if (data.busted) {
        stopCrashTicker();
        state.crash = { ...state.crash, busted: true, point: data.point, multiplier: data.point, done: true };
        renderCasinoPanel();
        loadHistory();
      } else if (data.cashedOut) {
        stopCrashTicker();
        state.crash = { ...state.crash, busted: false, done: true, auto: true, multiplier: data.multiplier, payout: data.payout };
        renderCasinoPanel();
        loadHistory();
        toast(`Auto cashed out at ${data.multiplier}× for ◈ ${fmt(data.payout)}.`, 'success');
      }
    } catch {
      /* keep ticking */
    } finally {
      if (state.crash) state.crash.polling = false;
    }
  }, 120);
}

async function cashoutCrash() {
  if (!state.crash) return;
  stopCrashTicker();
  try {
    const data = await api('/casino/crash/cashout', { method: 'POST', body: { id: state.crash.id } });
    casinoBalance(data.balance);
    state.crash = { ...state.crash, busted: data.busted, done: true, point: data.point, multiplier: data.multiplier, payout: data.payout };
    renderCasinoPanel();
    loadHistory();
    if (!data.busted) toast(`Cashed out at ${data.multiplier}× for ◈ ${fmt(data.payout)}.`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function spinRoulette(form) {
  const amount = casinoAmount(form);
  if (amount === null) return;
  const pressed = $('#roulette-bets [aria-pressed="true"]');
  const bet = pressed ? pressed.dataset.bet : 'red';
  const number = Number($('input[name="number"]', form).value);
  if (bet === 'number' && (!Number.isInteger(number) || number < 0 || number > 36)) {
    toast('Type a number from 0 to 36.', 'error');
    return;
  }

  const submit = $('button[type="submit"]', form);
  const result = $('#result-roulette');
  const wheel = $('#roulette-wheel');
  const hub = $('#roulette-hub');
  submit.disabled = true;
  if (wheel) wheel.classList.add('spinning');
  const started = Date.now();
  try {
    const data = await api('/casino/roulette', { method: 'POST', body: { amount, bet, number } });
    const label = data.spinLabel || (data.spin === 37 ? '00' : String(data.spin));
    const colour = data.red ? 'red' : data.spin === 0 || data.spin === 37 ? 'green' : 'black';
    if (wheel) {
      await sleep(Math.max(0, 950 - (Date.now() - started)));
      wheel.classList.remove('spinning');
      if (hub) {
        hub.className = `roulette-hub ${colour}`;
        hub.textContent = label;
        void hub.offsetWidth;
        hub.classList.add('landed');
      }
    }
    casinoBalance(data.balance);
    loadHistory();
    result.className = `result ${data.win ? 'win' : 'loss'} pop`;
    result.innerHTML = `<span>Wheel landed on <b>${esc(label)}</b> ${colour}.</span><span class="amount">${data.net >= 0 ? '+' : '−'}◈ ${fmt(Math.abs(data.net))}</span>`;
    setTimeout(() => result.classList.remove('pop'), 400);
  } catch (error) {
    result.className = 'result';
    result.textContent = error.message;
    toast(error.message, 'error');
  } finally {
    if (wheel) wheel.classList.remove('spinning');
    submit.disabled = false;
  }
}

async function startBlackjack(form) {
  const amount = casinoAmount(form);
  if (amount === null) return;
  const submit = $('button[type="submit"]', form);
  submit.disabled = true;
  try {
    const data = await api('/casino/blackjack/start', { method: 'POST', body: { amount } });
    casinoBalance(data.balance);
    state.bjShown = { player: [], dealer: [] };
    state.blackjack = data;
    renderCasinoPanel();
    if (data.done) loadHistory();
  } catch (error) {
    toast(error.message, 'error');
    submit.disabled = false;
  }
}

async function blackjackMove(move) {
  if (!state.blackjack || state.casinoBusy) return;
  state.casinoBusy = true;
  try {
    const data = await api(`/casino/blackjack/${move}`, { method: 'POST', body: { id: state.blackjack.id } });
    casinoBalance(data.balance);
    state.blackjack = { ...state.blackjack, ...data };
    renderCasinoPanel();
    if (data.done) loadHistory();
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    state.casinoBusy = false;
  }
}

async function playGame(form) {
  const game = form.dataset.game;
  const amount = Number($('input[name="amount"]', form).value);
  const result = $(`#result-${game}`);
  const submit = $('button[type="submit"]', form);

  if (!Number.isInteger(amount) || amount < 1) {
    toast('Enter a whole shard amount of 1 or more.', 'error');
    return;
  }

  const payload = { amount };
  if (game === 'coinflip') {
    payload.choice = $('[data-choice][aria-pressed="true"]', form).dataset.choice;
  }
  if (game === 'dice') {
    payload.direction = $('[data-choice][aria-pressed="true"]', form).dataset.direction || $('[data-choice][aria-pressed="true"]', form).dataset.choice;
  }

  submit.disabled = true;
  const reels = game === 'slots' ? $('.slot-reels', form) : null;
  const die = game === 'dice' ? $('#die-roll', form) : null;
  const coin = game === 'coinflip' ? $('#coin-coin', form) : null;
  let cycleTimer = null;
  if (reels) {
    reels.classList.add('spin');
    reels.classList.remove('win');
    const symbols = ['◈', '★', '♦', '♣', '♠', '♥'];
    cycleTimer = setInterval(() => {
      $$('.reel', reels).forEach((reel) => {
        if (!reel.classList.contains('stopped')) reel.textContent = symbols[Math.floor(Math.random() * symbols.length)];
      });
    }, 70);
  }
  if (die) {
    die.classList.remove('landed');
    die.classList.add('rolling');
    cycleTimer = setInterval(() => {
      die.textContent = String(1 + Math.floor(Math.random() * 100));
    }, 70);
  }

  const started = Date.now();
  try {
    const data = await api(`/casino/${game}`, { method: 'POST', body: payload });
    if (reels) {
      const reelEls = $$('.reel', reels);
      for (let index = 0; index < reelEls.length; index += 1) {
        await sleep(Math.max(0, 520 + index * 190 - (Date.now() - started)));
        reelEls[index].classList.add('stopped');
        reelEls[index].textContent = data.detail.reels[index];
        reelEls[index].classList.remove('land');
        void reelEls[index].offsetWidth;
        reelEls[index].classList.add('land');
      }
      clearInterval(cycleTimer);
      cycleTimer = null;
      reels.classList.remove('spin');
      if (data.win) {
        reels.classList.add('win');
        setTimeout(() => reels.classList.remove('win'), 900);
      }
    }
    if (die) {
      await sleep(Math.max(0, 650 - (Date.now() - started)));
      clearInterval(cycleTimer);
      cycleTimer = null;
      die.classList.remove('rolling');
      die.textContent = String(data.detail.roll);
      die.classList.add('landed');
    }
    if (coin) {
      coin.style.setProperty('--spin', data.detail.landed === 'tails' ? '1980deg' : '1800deg');
      coin.classList.remove('flipping');
      void coin.offsetWidth;
      coin.classList.add('flipping');
      await sleep(900);
    }

    state.user.shards = data.balance;
    updateShards();
    loadHistory();

    let text = '';
    if (game === 'coinflip') {
      text = `Coin landed on <b>${esc(data.detail.landed)}</b>.`;
    } else if (game === 'dice') {
      text = `Rolled <b>${data.detail.roll}</b>. ${data.detail.direction === 'over' ? 'Over 50' : 'Under 51'} ${data.win ? 'wins' : 'loses'}.`;
    } else {
      text = `${esc(data.detail.reels.join(' '))} · ${esc(data.detail.result)}.`;
    }

    result.className = `result ${data.win ? 'win' : 'loss'} pop`;
    result.innerHTML = `<span>${text}</span><span class="amount">${data.win ? '+' : '−'}◈ ${fmt(Math.abs(data.net))}</span>`;
    setTimeout(() => result.classList.remove('pop'), 400);

    if (data.win) toast(`You won ◈ ${fmt(data.net)}.`, 'success');
  } catch (error) {
    result.className = 'result';
    result.textContent = error.message;
    toast(error.message, 'error');
  } finally {
    if (cycleTimer) clearInterval(cycleTimer);
    if (reels) reels.classList.remove('spin');
    if (die) die.classList.remove('rolling');
    submit.disabled = false;
    $('input[name="amount"]', form).value = Math.max(1, Math.min(Number($('input[name="amount"]', form).value), state.user.shards));
  }
}

// ---------------------------------------------------------------------------
// shop — banner packs
// ---------------------------------------------------------------------------

function rarityChip(rarity) {
  const meta = state.rarities[rarity];
  return `<span class="rarity-chip ${rarity}">${esc(meta ? meta.label : rarity)}</span>`;
}

function packOwnedCount(pack) {
  return state.owned.reduce((count, slug) => {
    const banner = state.banners[slug];
    const inPack = pack.slug === 'secrets' ? banner?.secret : banner && banner.pack === pack.slug && !banner.secret;
    return count + (inPack ? 1 : 0);
  }, 0);
}

function bannerGlyph(banner, size = 'xl') {
  return `<span class="avatar avatar-${size}" style="background:${bannerBg(banner)};--glow:${banner.glow}">${banner.image ? '' : esc(banner.name.slice(0, 1).toUpperCase())}</span>`;
}

function renderShop() {
  $('#view').innerHTML = `
    <div class="view-head">
      <div>
        <div class="eyebrow">Card shop</div>
        <h1>Banner packs</h1>
        <p>Buy a pack from a set. Each pack holds 20 or more banners. Cooler banners are harder to pull.</p>
      </div>
      <div class="head-actions"><div class="shop-balance"><span class="shards"><span class="glyph">◈</span><span data-shards>${fmt(state.user.shards)}</span></span><span class="tiny faint">balance</span></div></div>
    </div>
    <div class="scroll" id="shop-body"></div>
  `;
  renderShopBody();
}

function renderShopBody() {
  const body = $('#shop-body');
  if (!body) return;
  const ownedTotal = state.owned.length;
  body.innerHTML = `
    <div class="mod-tabs" style="margin-bottom:14px">
      <button data-action="shop-tab" data-tab="packs" class="${state.shopTab === 'packs' ? 'active' : ''}">Packs</button>
      <button data-action="shop-tab" data-tab="auction" class="${state.shopTab === 'auction' ? 'active' : ''}">Auction</button>
      <button data-action="shop-tab" data-tab="collection" class="${state.shopTab === 'collection' ? 'active' : ''}">Collection · ${ownedTotal}/${state.catalog.length}</button>
      <button data-action="shop-tab" data-tab="trades" class="${state.shopTab === 'trades' ? 'active' : ''}">Trades</button>
    </div>
    ${
      state.shopTab === 'collection'
        ? collectionHtml()
        : state.shopTab === 'auction'
          ? `<div id="auction-panel">${auctionHtml()}</div>`
          : state.shopTab === 'trades'
            ? tradesHtml()
            : packsHtml()
    }
  `;
  if (state.shopTab === 'auction') loadAuction();
  if (state.shopTab === 'trades') loadTrades();
}

function packsHtml() {
  return `<div class="pack-grid">
      ${[...state.packs, state.secretsPack]
        .filter(Boolean)
        .map((pack) => {
          const owned = packOwnedCount(pack);
          return `<article class="pack-card">
            <div class="pack-art" style="background:${pack.gradient}">
              <span class="pack-star">✳</span>
              <span class="pack-progress">${owned} / ${pack.total}</span>
              <span class="pack-ribbon">${esc(pack.name)} Pack</span>
            </div>
            <div class="pack-info">
              <div class="pack-line"><span class="pack-name">${esc(pack.name)}</span><span class="pack-odds">Legendary+ ${pack.legendaryOdds}%</span></div>
              <p class="pack-tag">${esc(pack.tagline)}</p>
              <div class="pack-chase">Chase <b>${esc(pack.chase.name)}</b> ${rarityChip(pack.chase.rarity)}</div>
              <button class="btn btn-gold btn-block" data-action="open-pack" data-pack="${pack.slug}">Open pack · ◈ ${fmt(pack.price)}</button>
            </div>
          </article>`;
        })
        .join('')}
    </div>
    <p class="tiny faint" style="margin:14px 2px 0">A pack can give a banner you already own. You get an extra copy, and you can sell it for shards. A rare banner sells for more.</p>`;
}

function auctionTimeLeft(endsAt) {
  const left = endsAt - Date.now();
  return left <= 0 ? 'Ending now…' : `Ends in ${shortDuration(left)}`;
}

function updateAuctionClock() {
  const el = $('#auction-countdown');
  if (!el) return;
  const endsAt = Number(el.dataset.ends);
  const left = endsAt - Date.now();
  el.textContent = left <= 0 ? 'Ending now…' : `· ${auctionTimeLeft(endsAt)}`;
  if (left <= 0 && state.auctionReloadAt !== endsAt) {
    state.auctionReloadAt = endsAt;
    setTimeout(() => {
      if (state.view === 'shop' && state.shopTab === 'auction') loadAuction();
    }, 4000);
  }
}

function auctionHtml() {
  const a = state.auction;
  if (!a) return '<p class="tiny faint">Loading the auction…</p>';
  const banner = a.banner;
  if (!banner) return '<p class="tiny faint">There is no auction right now.</p>';
  const last = state.auctionLast;
  const top = a.top
    ? `<button class="author-link" data-action="open-member" data-id="${a.top.id}">@${esc(a.top.username)}</button> with <span class="shards"><span class="glyph">◈</span>${fmt(a.top.amount)}</span>`
    : 'No bids yet.';
  const status = a.youAreTop
    ? '<span class="auction-you">You are the highest bidder.</span>'
    : a.yourBid
      ? `<span class="auction-out">You were outbid. Your last bid of ◈ ${fmt(a.yourBid)} went back to your balance.</span>`
      : '';
  const skip = a.canSkip
    ? `<button class="btn btn-ghost btn-sm auction-skip" data-action="skip-auction">Skip card · swap for a new one</button>
        <p class="tiny faint">Skip swaps this hour's card for another random Mythic or Secret. All bids go back to their bidders.</p>`
    : '';
  return `<div class="auction-wrap">
    <div class="auction-card">
      <div class="auction-art" style="background:${bannerBg(banner)};--glow:${banner.glow}">${bannerGlyph(banner, 'xl')}</div>
      <div class="auction-info">
        <div class="eyebrow">Auction · ${esc(a.label || a.day)}</div>
        <h2 class="auction-name">${esc(banner.name)}</h2>
        <div class="auction-meta">${rarityChip(banner.rarity)}<span class="tiny faint">${esc(banner.packName)} Pack</span></div>
        <p class="tiny faint">One random Mythic or Secret card is up for auction each hour. The highest bid when the hour ends wins the card.</p>
        <div class="auction-top">Highest bid: ${top}</div>
        <div class="tiny faint">${a.bidCount} bid${a.bidCount === 1 ? '' : 's'} <span id="auction-countdown" data-ends="${a.endsAt}">· ${auctionTimeLeft(a.endsAt)}</span></div>
        ${status}
        <div class="auction-bid-row">
          <input class="input" id="auction-bid" type="number" min="${a.minBid}" step="1" inputmode="numeric" placeholder="Bid at least ◈ ${fmt(a.minBid)}" aria-label="Your bid" />
          <button class="btn btn-gold" data-action="bid-auction">Place bid</button>
        </div>
        <p class="tiny faint">A bid must be at least ◈ ${fmt(a.minBid)}. Your bid is held from your balance. If someone bids higher, your shards come back at once.</p>
        ${skip}
      </div>
    </div>
    ${
      last
        ? `<div class="auction-last">Last winner: <button class="author-link" data-action="open-member" data-id="${last.winner.id}">@${esc(last.winner.username)}</button> won <b>${esc(last.banner.name)}</b> for ◈ ${fmt(last.winner.amount)} (${esc(last.label || last.day)}).</div>`
        : ''
    }
  </div>`;
}

// Changes only when the page needs to draw the auction again.
function auctionSignature(auction, last) {
  if (!auction) return '';
  const top = auction.top || {};
  const winner = auction.winner || {};
  return JSON.stringify([
    auction.day,
    auction.endsAt,
    auction.banner && auction.banner.slug,
    top.id,
    top.amount,
    auction.bidCount,
    auction.minBid,
    auction.yourBid,
    auction.youAreTop,
    auction.canSkip,
    winner.id,
    winner.amount,
    last && last.day,
    last && last.label,
    last && last.winner && last.winner.id,
    last && last.winner && last.winner.amount,
  ]);
}

function drawAuctionPanel() {
  const panel = $('#auction-panel');
  if (!panel) return;
  // Keep a bid the player is typing while the panel redraws.
  const typed = $('#auction-bid');
  const keep = typed ? typed.value : '';
  panel.innerHTML = auctionHtml();
  if (keep) {
    const next = $('#auction-bid');
    if (next) next.value = keep;
  }
}

// Use the auction data that came back with a bid or a skip.
function applyAuctionResult(data) {
  state.auction = data.auction;
  state.auctionLast = data.last || state.auctionLast;
  state.auctionSig = auctionSignature(state.auction, state.auctionLast);
  drawAuctionPanel();
}

async function loadAuction() {
  if (state.auctionBusy) return;
  state.auctionBusy = true;
  try {
    const data = await api('/shop/auction');
    const sig = auctionSignature(data.auction, data.last);
    const changed = sig !== state.auctionSig;
    state.auction = data.auction;
    state.auctionLast = data.last || null;
    state.auctionSig = sig;
    if (changed) drawAuctionPanel();
  } catch (error) {
    const panel = $('#auction-panel');
    if (panel) panel.innerHTML = `<p class="tiny faint">${esc(error.message)}</p>`;
  } finally {
    state.auctionBusy = false;
  }
}

function collectionHtml() {
  const filters = [{ slug: 'all', name: 'All' }, ...state.packs];
  const chips = filters
    .map((pack) => {
      const owned = pack.slug === 'all' ? state.owned.length : packOwnedCount(pack);
      const total = pack.slug === 'all' ? state.catalog.length : pack.total;
      return `<button class="filter-chip ${state.collectionFilter === pack.slug ? 'active' : ''}" data-action="filter-pack" data-pack="${pack.slug}">${esc(pack.name)} <span>${owned}/${total}</span></button>`;
    })
    .join('');

  const items = state.catalog.filter(
    (banner) => state.collectionFilter === 'all' || banner.pack === state.collectionFilter
  );
  const ownedInView = items.filter((banner) => state.owned.includes(banner.slug)).length;
  const dupes = duplicatesSummary();

  return `<div class="collection-bar">${chips}</div>
    <div class="banner-line" style="margin-bottom:10px">
      <span class="tiny faint">${ownedInView} of ${items.length} owned in this view</span>
      <span class="collection-tools">
        <span class="tiny faint">Click an owned banner to equip it.</span>
        ${
          dupes.copies
            ? `<button class="btn btn-ghost btn-sm" data-action="sell-duplicates">Sell all duplicates (${dupes.copies}) · ◈ ${fmt(dupes.total)}</button>`
            : ''
        }
      </span>
    </div>
    <div class="collection-grid">${items.map(collectionCard).join('')}</div>`;
}

// Every spare copy across the whole collection, and what they sell for.
function duplicatesSummary() {
  let copies = 0;
  let total = 0;
  for (const slug of state.owned) {
    const banner = state.banners[slug];
    if (!banner || banner.creatorOnly) continue;
    const extra = Math.max(0, (state.counts[slug] || 1) - 1);
    if (!extra) continue;
    copies += extra;
    total += extra * (banner.sell || 0);
  }
  return { copies, total };
}

async function loadTrades() {
  try {
    const data = await api('/trades');
    state.trades = data.trades || [];
    const body = $('#shop-body');
    if (body && state.shopTab === 'trades') body.innerHTML = `
      <div class="mod-tabs" style="margin-bottom:14px">
        <button data-action="shop-tab" data-tab="packs" class="">Packs</button>
        <button data-action="shop-tab" data-tab="auction" class="">Auction</button>
        <button data-action="shop-tab" data-tab="collection" class="">Collection</button>
        <button data-action="shop-tab" data-tab="trades" class="active">Trades</button>
      </div>
      ${tradesHtml()}
    `;
  } catch (error) {
    toast(error.message, 'error');
  }
}

function tradesHtml() {
  const bannerName = (slug) => (state.banners[slug] ? state.banners[slug].name : slug);
  const pending = (state.trades || []).filter((t) => t.status === 'pending');
  const history = (state.trades || []).filter((t) => t.status !== 'pending');

  const ownedSpare = state.owned.filter((slug) => (state.counts[slug] || 1) >= 1);

  const postForm = `
    <div class="panel" style="margin-bottom:14px">
      <div class="eyebrow">Post a trade offer</div>
      <div style="display:grid;gap:8px;margin-top:8px">
        <select class="input input-sm" id="trade-offered" aria-label="Offered banner">
          ${ownedSpare.map((slug) => `<option value="${slug}">${esc(bannerName(slug))}</option>`).join('')}
        </select>
        <select class="input input-sm" id="trade-requested" aria-label="Requested banner (optional)">
          <option value="">No banner requested</option>
          ${state.catalog.map((b) => `<option value="${b.slug}">${esc(b.name)}</option>`).join('')}
        </select>
        <input class="input input-sm" id="trade-shards" type="number" min="0" placeholder="Requested shards (optional)" />
        <button class="btn btn-primary btn-sm" data-action="trade-create">Post offer</button>
      </div>
    </div>
  `;

  const offerRow = (t) => {
    const isMine = t.from_id === state.user.id;
    return `
    <div class="member-row" style="margin-bottom:8px">
      <div style="min-width:0">
        <div class="name">@${esc(t.from_name)} <span class="tiny faint">offers</span> <b>${esc(bannerName(t.offered_slug))}</b></div>
        <div class="sub">${t.requested_slug ? `Wants: <b>${esc(bannerName(t.requested_slug))}</b>` : ''}${t.requested_shards ? ` ${t.requested_slug ? '·' : ''} Wants: ◈ ${fmt(t.requested_shards)}` : ''}${!t.requested_slug && !t.requested_shards ? '· free' : ''}</div>
        <div class="tiny faint">${new Date(t.created_at).toLocaleString()}${t.accepted_name ? ` · accepted by @${esc(t.accepted_name)}` : ''}</div>
      </div>
      <div class="member-actions">
        ${isMine && t.status === 'pending' ? `<button class="btn btn-sm btn-ghost" data-action="trade-cancel" data-id="${t.id}">Cancel</button>` : ''}
        ${!isMine && t.status === 'pending' ? `<button class="btn btn-sm btn-primary" data-action="trade-accept" data-id="${t.id}">Accept</button><button class="btn btn-sm btn-ghost" data-action="trade-decline" data-id="${t.id}">Decline</button>` : ''}
        ${t.status !== 'pending' ? `<span class="tiny faint">${esc(t.status)}</span>` : ''}
      </div>
    </div>
  `;
  };

  return `
    ${postForm}
    <div class="eyebrow" style="margin-top:8px">Open trade offers</div>
    ${pending.length ? pending.map(offerRow).join('') : '<div class="empty"><strong>No open offers</strong><span>Be the first to post one.</span></div>'}
    ${history.length ? `<div class="eyebrow" style="margin-top:14px">History</div>${history.map(offerRow).join('')}` : ''}
  `;
}

function bannerCount(slug) {
  return state.counts[slug] || (state.owned.includes(slug) ? 1 : 0);
}

function collectionCard(banner) {
  const count = bannerCount(banner.slug);
  const owned = count > 0;
  const equipped = state.user.banner === banner.slug;
  const content = `
    <span class="tile-art">
      <span class="tile-orb ${banner.image ? 'tile-art-img' : ''}" style="background:${owned ? bannerBg(banner) : 'linear-gradient(135deg, #1a2336, #0b1020)'};--glow:${banner.glow}">${!owned ? '?' : banner.image ? '' : esc(banner.name.slice(0, 1).toUpperCase())}</span>
      ${equipped ? '<span class="tile-flag">Equipped</span>' : ''}
      ${count > 1 ? `<span class="tile-count" title="You own ${count} copies">×${count}</span>` : ''}
    </span>
    <span class="tile-name">${esc(banner.name)}</span>
    <span class="tile-meta">${rarityChip(banner.rarity)}${owned ? '' : '<span class="tile-lock">Locked</span>'}</span>
    ${owned && !equipped ? '<span class="tile-equip">Equip</span>' : ''}
  `;
  if (!owned) {
    return `<div class="collection-card locked rarity-${banner.rarity}" title="${esc(banner.name)} is still in its pack"><div class="tile-main">${content}</div></div>`;
  }
  return `<div class="collection-card owned rarity-${banner.rarity} ${equipped ? 'equipped' : ''}">
    <button class="tile-main" data-action="equip" data-slug="${banner.slug}" title="Equip ${esc(banner.name)}">${content}</button>
    ${count > 1 ? `<button class="tile-sell" data-action="sell-banner" data-slug="${banner.slug}" title="Sell one extra copy">Sell ◈ ${fmt(banner.sell)}</button>` : ''}
  </div>`;
}

async function sellBanner(slug) {
  try {
    const data = await api('/shop/sell', { method: 'POST', body: { slug } });
    state.user.shards = data.balance;
    state.counts[slug] = data.count;
    updateShards();
    closeModal();
    if ($('#shop-body')) renderShopBody();
    toast(`Sold one ${data.banner.name} for ◈ ${fmt(data.value)}.`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function openPack(packSlug) {
  const pack = [...state.packs, state.secretsPack].find((item) => item?.slug === packSlug);
  if (!pack) return;

  openModal(`<div class="modal pack-modal" role="dialog" aria-modal="true" aria-label="Opening pack">
    <div class="pack-open-stage">
      <div class="pack-open-art" style="background:${pack.gradient}"><span>✳</span></div>
      <div class="pack-open-title">Opening ${esc(pack.name)} Pack…</div>
      <div class="pack-open-hint">Cooler banners are rarer.</div>
    </div>
  </div>`);

  const started = Date.now();
  try {
    const data = await api('/shop/open', { method: 'POST', body: { pack: packSlug } });
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, 850 - (Date.now() - started))));

    state.user.shards = data.balance;
    state.user.banner = data.equipped;
    if (!state.owned.includes(data.banner.slug)) state.owned.push(data.banner.slug);
    state.counts[data.banner.slug] = data.banner.count;
    pack.owned = data.pack.owned;

    if (data.banner.rarity === 'godly') await playGodlyIntro(data.banner);

    updateShards();
    refreshUserAvatar();
    if ($('#shop-body')) renderShopBody();
    showReveal(data.banner, pack);

    if (data.banner.rarityRank >= 4) {
      toast(`${data.banner.rarityLabel}: ${data.banner.name}!`, 'success');
    }
  } catch (error) {
    closeModal();
    toast(error.message, 'error');
  }
}

// The full-screen intro for a Godly pull. It ends by itself, or on a click or Escape.
function playGodlyIntro(banner) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();

  const sparks = Array.from({ length: 60 }, (_, i) => {
    const angle = (i / 60) * 360 + Math.random() * 6;
    const distance = 30 + Math.random() * 45;
    const delay = 1.4 + Math.random() * 0.9;
    return `<i style="--a:${angle}deg;--d:${distance}vmax;--t:${delay}s"></i>`;
  }).join('');
  const letters = [...'GODLY'].map((letter, i) => `<b style="--i:${i}">${letter}</b>`).join('');

  const overlay = document.createElement('div');
  overlay.className = 'godly-intro';
  overlay.setAttribute('role', 'status');
  overlay.innerHTML = `
    <div class="godly-shake">
      <div class="godly-rays"></div>
      <div class="godly-core"></div>
      <div class="godly-ring"></div>
      <div class="godly-ring"></div>
      <div class="godly-ring"></div>
      <div class="godly-sparks">${sparks}</div>
      <div class="godly-center">
        <div class="godly-title" aria-label="Godly">${letters}</div>
        ${bannerGlyph(banner, 'xl')}
        <div class="godly-name">${esc(banner.name)}</div>
      </div>
    </div>
    <div class="godly-flash"></div>
    <div class="godly-skip">Click to skip</div>`;
  document.body.appendChild(overlay);

  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve();
    };
    const onKey = (event) => {
      if (event.key === 'Escape') finish();
    };
    const timer = setTimeout(finish, 5600);
    overlay.addEventListener('click', finish);
    document.addEventListener('keydown', onKey);
  });
}

function showReveal(banner, pack) {
  const owned = packOwnedCount(pack);
  const canOpenAgain = state.user.shards >= pack.price;
  const againLabel = canOpenAgain
    ? `Open another · ◈ ${fmt(pack.price)}`
    : 'Not enough shards';
  const flag = banner.duplicate
    ? `Duplicate · ×${banner.count}`
    : banner.rarity === 'godly'
      ? 'Godly banner'
      : banner.rarity === 'secret'
      ? 'Secret banner'
      : banner.rarity === 'creator'
        ? 'Creator banner'
        : 'New banner';
  const note = banner.duplicate
    ? 'You already own this banner. The spare copy can sell for shards.'
    : banner.rarity === 'godly'
      ? pack.slug === 'secrets'
        ? 'A Godly banner, above Secret. Equipped automatically.'
        : `A Godly banner, above Secret. It drops on ${banner.oddsLabel} of pack opens.`
      : banner.rarity === 'secret'
        ? pack.slug === 'secrets'
          ? 'A secret banner. Equipped automatically.'
          : `A secret banner. It drops on ${banner.oddsLabel} of pack opens.`
      : banner.rarity === 'creator'
        ? 'The Creator banner. Only a Creator account can own it.'
        : 'Equipped automatically.';

  openModal(`<div class="modal pack-modal" role="dialog" aria-modal="true" aria-label="Banner unlocked">
    <button class="icon-btn modal-close" data-action="close-modal" aria-label="Close">✕</button>
    <div class="reveal-stage">
      <div class="reveal-card rarity-${banner.rarity}">
        <span class="reveal-flag">${flag}</span>
        ${bannerGlyph(banner, 'xl')}
        ${rarityChip(banner.rarity)}
        <h2 class="reveal-name">${esc(banner.name)}</h2>
        <p class="reveal-pack">${esc(pack.name)} Pack · ${owned} / ${pack.total} collected</p>
        <p class="reveal-note">${note}</p>
        <button class="tile-sell tile-sell-wide" data-action="sell-banner" data-slug="${banner.slug}" ${banner.count > 1 ? '' : 'disabled'}>Sell a copy for ◈ ${fmt(banner.sell)}</button>
        <div class="reveal-actions">
          <button class="btn btn-primary btn-block" data-action="open-pack" data-pack="${pack.slug}" ${canOpenAgain ? '' : 'disabled'}>${againLabel}</button>
          <button class="btn btn-ghost btn-block" data-action="view-collection">View collection</button>
        </div>
      </div>
    </div>
  </div>`);
}

async function equipBanner(slug) {
  try {
    const data = await api('/shop/equip', { method: 'POST', body: { slug } });
    state.user.banner = data.equipped;
    refreshUserAvatar();
    renderShopBody();
    toast(`${data.banner.name} equipped.`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function refreshUserAvatar() {
  const slot = $('[data-user-avatar]');
  if (slot) slot.innerHTML = avatar(state.user, 'md');
}

// ---------------------------------------------------------------------------
// music — song previews from the iTunes Search API, played in this browser
// ---------------------------------------------------------------------------

const MUSIC_SEARCH_API = 'https://itunes.apple.com/search';
const MUSIC_RECENT_KEY = 'aster_music_recent_itunes';
// Songs shown on the music tab before you search for something.
const MUSIC_FAVORITES = [
  'Nights Frank Ocean',
  '505 Arctic Monkeys',
  'Redbone Childish Gambino',
  'Blinding Lights The Weeknd',
  'bad guy Billie Eilish',
  'As It Was Harry Styles',
];

function musicClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function musicTrack(raw) {
  return {
    id: String(raw.trackId || raw.previewUrl || ''),
    title: raw.trackName || 'Untitled',
    artist: raw.artistName || 'Unknown artist',
    // The API gives 100x100 art; swap in the 600x600 image.
    art: String(raw.artworkUrl100 || '').replace('100x100', '600x600'),
    duration: 30,
    genre: raw.primaryGenreName || '',
    preview: raw.previewUrl || '',
  };
}

async function musicFetch(term, limit) {
  const url = `${MUSIC_SEARCH_API}?term=${encodeURIComponent(term)}&entity=song&limit=${limit}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error('bad answer');
  const data = await response.json();
  return (data.results || [])
    .filter((item) => item && item.previewUrl)
    .map(musicTrack);
}

function musicRestore() {
  const m = state.music;
  if (m.restored) return;
  m.restored = true;
  try {
    const saved = JSON.parse(localStorage.getItem(MUSIC_RECENT_KEY) || '[]');
    if (Array.isArray(saved)) m.recent = saved.filter((track) => track && track.id && track.preview).slice(0, 10);
  } catch {
    m.recent = [];
  }
}

function musicRemember(track) {
  const m = state.music;
  m.recent = [track, ...m.recent.filter((item) => item.id !== track.id)].slice(0, 10);
  try {
    localStorage.setItem(MUSIC_RECENT_KEY, JSON.stringify(m.recent));
  } catch {
    /* saving is optional */
  }
}

async function musicLoad(query) {
  const m = state.music;
  m.query = query;
  m.status = 'loading';
  m.error = '';
  if (state.view === 'music') renderMusic();
  try {
    if (query) {
      m.tracks = await musicFetch(query, 30);
      if (!m.tracks.length) m.error = 'No songs for that search.';
    } else {
      const lists = await Promise.all(MUSIC_FAVORITES.map((term) => musicFetch(term, 1)));
      m.tracks = lists.flat();
      if (!m.tracks.length) m.error = 'No songs right now.';
    }
    m.status = 'ready';
  } catch {
    m.status = 'error';
    m.error = 'Could not reach the music service. Try again.';
  }
  if (state.view === 'music') renderMusic();
}

function musicAudio() {
  const m = state.music;
  if (m.audio) return m.audio;
  const audio = new Audio();
  audio.preload = 'none';
  audio.addEventListener('timeupdate', syncMusicBar);
  audio.addEventListener('loadedmetadata', syncMusicBar);
  audio.addEventListener('ended', () => musicStep(1));
  audio.addEventListener('play', () => {
    m.playing = true;
    syncMusicBar();
  });
  audio.addEventListener('pause', () => {
    m.playing = false;
    syncMusicBar();
  });
  m.audio = audio;
  return audio;
}

function musicPlay(track, queue) {
  const m = state.music;
  if (m.current && m.current.id === track.id && m.audio && !m.audio.paused) {
    m.audio.pause();
    return;
  }
  const list = Array.isArray(queue) && queue.length ? queue : [track];
  m.queue = list.slice();
  m.index = Math.max(0, list.findIndex((item) => item.id === track.id));
  m.current = track;
  if (!track.preview) {
    toast('This song has no preview. Try another one.', 'error');
    return;
  }
  const audio = musicAudio();
  audio.src = track.preview;
  audio.play().catch(() => toast('The song did not start. Try again.', 'error'));
  musicRemember(track);
  if (state.view === 'music') renderMusic();
  syncMusicBar();
}

function musicStep(direction) {
  const m = state.music;
  if (!m.queue.length) return;
  const next = (m.index + direction + m.queue.length) % m.queue.length;
  musicPlay(m.queue[next], m.queue);
}

function musicBarHtml() {
  const track = state.music.current;
  return `<div class="music-bar" role="region" aria-label="Music player">
    ${track.art ? `<img class="music-bar-art" src="${esc(track.art)}" alt="">` : '<span class="music-bar-art"></span>'}
    <div class="music-bar-info">
      <div class="music-title">${esc(track.title)}</div>
      <div class="music-artist">${esc(track.artist)}</div>
    </div>
    <div class="music-bar-buttons">
      <button class="music-btn" data-action="music-prev" aria-label="Previous track" title="Previous">⏮</button>
      <button class="music-btn music-btn-main" id="music-toggle" data-action="music-toggle" aria-label="Play or pause">▶</button>
      <button class="music-btn" data-action="music-next" aria-label="Next track" title="Next">⏭</button>
    </div>
    <div class="music-bar-seek">
      <span class="music-clock" data-music-time>0:00</span>
      <input class="music-seek" type="range" min="0" max="1000" step="1" value="0" data-music-seek aria-label="Track position">
      <span class="music-clock" data-music-duration>0:00</span>
    </div>
  </div>`;
}

function musicMarkRows() {
  const m = state.music;
  $$('[data-action="music-play"]').forEach((button) => {
    const list = button.dataset.list === 'recent' ? 'recent' : 'tracks';
    const track = m[list][Number(button.dataset.index)];
    const on = Boolean(track && m.current && track.id === m.current.id);
    button.textContent = on && m.playing ? '❚❚' : '▶';
    const row = button.closest('.music-row');
    if (row) row.classList.toggle('active', on);
  });
}

function syncMusicBar() {
  const dock = $('#music-dock');
  if (!dock) return;
  const m = state.music;
  const track = m.current;
  if (!track) {
    dock.innerHTML = '';
    document.body.classList.remove('has-music');
    return;
  }
  if (dock.dataset.track !== track.id) {
    dock.dataset.track = track.id;
    dock.innerHTML = musicBarHtml();
    const seek = $('[data-music-seek]', dock);
    if (seek) {
      seek.addEventListener('input', () => {
        const audio = m.audio;
        if (!audio || !Number.isFinite(audio.duration) || !audio.duration) return;
        audio.currentTime = (Number(seek.value) / 1000) * audio.duration;
      });
    }
  }
  document.body.classList.add('has-music');
  const audio = m.audio;
  const toggle = $('#music-toggle', dock);
  if (toggle) toggle.textContent = m.playing ? '❚❚' : '▶';
  const duration =
    audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : track.duration;
  const seek = $('[data-music-seek]', dock);
  if (seek && document.activeElement !== seek) {
    const position = audio ? audio.currentTime : 0;
    seek.value = String(duration ? Math.round((position / duration) * 1000) : 0);
  }
  const time = $('[data-music-time]', dock);
  if (time) time.textContent = musicClock(audio ? audio.currentTime : 0);
  const total = $('[data-music-duration]', dock);
  if (total) total.textContent = musicClock(duration);
  musicMarkRows();
}

function musicRow(track, index, list) {
  const m = state.music;
  const active = Boolean(m.current && m.current.id === track.id);
  return `<div class="music-row ${active ? 'active' : ''}">
    <button class="music-play" data-action="music-play" data-list="${list}" data-index="${index}" aria-label="Play ${esc(track.title)}">${active && m.playing ? '❚❚' : '▶'}</button>
    ${track.art ? `<img class="music-art" src="${esc(track.art)}" alt="" loading="lazy">` : '<span class="music-art"></span>'}
    <div class="music-meta">
      <div class="music-title">${esc(track.title)}</div>
      <div class="music-artist">${esc(track.artist)}</div>
    </div>
    <span class="music-genre">${esc(track.genre)}</span>
    <span class="music-clock">${musicClock(track.duration)}</span>
  </div>`;
}

function renderMusic() {
  const m = state.music;
  musicRestore();
  if (m.status === 'idle') musicLoad('');
  const heading = m.query ? `Results for “${esc(m.query)}”` : 'Songs to try';
  $('#view').innerHTML = `
    <div class="view-head">
      <div>
        <div class="eyebrow">Music</div>
        <h1>Listen</h1>
        <p>30-second song previews from the iTunes Store. Search, press play, and the next song follows.</p>
      </div>
    </div>
    <div class="scroll">
      <form class="music-search" id="music-search">
        <input class="input" name="q" type="search" placeholder="Search songs or artists" value="${esc(m.query)}" aria-label="Search music">
        <button class="btn btn-primary" type="submit">Search</button>
      </form>
      ${m.status === 'loading' ? '<div class="empty">Loading tracks…</div>' : ''}
      ${m.error ? `<div class="music-note">${esc(m.error)}</div>` : ''}
      ${m.status === 'ready' && m.tracks.length ? `<div class="music-head"><h3>${heading}</h3>${m.query ? '<button class="btn btn-sm btn-ghost" data-action="music-clear">Clear</button>' : ''}</div>` : ''}
      <div class="music-list">${m.tracks.map((track, index) => musicRow(track, index, 'tracks')).join('')}</div>
      ${m.recent.length ? `<section class="music-section"><h3>Recently played</h3><div class="music-list">${m.recent.map((track, index) => musicRow(track, index, 'recent')).join('')}</div></section>` : ''}
    </div>`;
  const form = $('#music-search');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    musicLoad(form.querySelector('input').value.trim());
  });
  musicMarkRows();
  syncMusicBar();
}

// ---------------------------------------------------------------------------
// profile
// ---------------------------------------------------------------------------

function renderProfile() {
  const user = state.user;
  const banner = bannerOf(user.banner);
  const total = state.catalog.length || 1;
  const owned = state.owned.length;
  const percent = Math.round((owned / total) * 100);
  const started = state.packs.filter((pack) => packOwnedCount(pack) > 0).length;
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
        <p>Your banner, your rank and your collection in one place.</p>
      </div>
      <div class="head-actions">
        <button class="btn btn-sm" data-action="open-packs">Open packs</button>
      </div>
    </div>

    <div class="scroll">
      <section class="panel profile-hero">
        <div class="profile-banner" style="background:${banner.image ? `url('${banner.image}') center / contain no-repeat, ${banner.gradient}` : banner.gradient}"></div>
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
              <button class="btn btn-sm btn-ghost" data-action="open-collection">View collection</button>
              <input type="file" id="avatar-file" accept="image/png,image/jpeg,image/webp" hidden />
            </div>
          </div>

          <div class="profile-stats">
            <div class="profile-stat"><span class="label">Score</span><span class="value score">${fmt(user.score || 0)}</span></div>
            <div class="profile-stat"><span class="label">Shards</span><span class="value shards"><span class="glyph">◈</span>${fmt(user.shards)}</span></div>
            <div class="profile-stat"><span class="label">Banners</span><span class="value">${owned} / ${total}</span></div>
            <div class="profile-stat"><span class="label">Sets started</span><span class="value">${started} / ${state.packs.length}</span></div>
          </div>
          <p class="tiny faint" style="margin:8px 0 0">Score grows by one when you send a message and one when you get one in a private chat or a group.</p>
        </div>
      </section>

      <div class="profile-grid">
        <section class="panel profile-panel">
          <div class="panel-head">
            <div><div class="eyebrow">Collection</div><h3>Banner progress</h3></div>
            <span class="pill">${percent}%</span>
          </div>
          <div class="progress"><span style="width:${percent}%"></span></div>
          <p class="tiny faint" style="margin:8px 0 0">${owned} of ${total} banners collected.</p>
          <div class="pack-progress-list">
            ${state.packs
              .map((pack) => {
                const count = packOwnedCount(pack);
                const pct = Math.round((count / pack.total) * 100);
                return `<button class="pack-progress-row" data-action="profile-pack" data-pack="${pack.slug}" title="Show ${esc(pack.name)} banners">
                  <span class="name">${esc(pack.name)}</span>
                  <span class="bar"><span style="width:${pct}%;background:${pack.gradient}"></span></span>
                  <span class="count">${count}/${pack.total}</span>
                </button>`;
              })
              .join('')}
          </div>
        </section>

        <section class="panel profile-panel">
          <div class="eyebrow">Equipped banner</div>
          <div class="equipped-showcase">
            ${bannerGlyph(banner, 'xl')}
            <div>
              <div class="equipped-name">${esc(banner.name)}</div>
              <div class="tiny faint">${esc(banner.packName)} Pack</div>
              <div style="margin-top:5px">${rarityChip(banner.rarity)}</div>
            </div>
          </div>
          <div class="profile-actions-col">
            <button class="btn btn-primary btn-block" data-action="open-collection">View collection</button>
            <button class="btn btn-ghost btn-block" data-action="open-packs">Open packs</button>
          </div>
        </section>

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

function memberCardHtml(banner, count) {
  return `<div class="collection-card owned rarity-${banner.rarity}">
    <div class="tile-main">
      <span class="tile-art">
        <span class="tile-orb ${banner.image ? 'tile-art-img' : ''}" style="background:${bannerBg(banner)};--glow:${banner.glow}">${banner.image ? '' : esc(banner.name.slice(0, 1).toUpperCase())}</span>
        ${count > 1 ? `<span class="tile-count" title="${count} copies">×${count}</span>` : ''}
      </span>
      <span class="tile-name">${esc(banner.name)}</span>
      <span class="tile-meta">${rarityChip(banner.rarity)}</span>
    </div>
  </div>`;
}

function renderMember() {
  const data = state.member;
  if (!data) {
    $('#view').innerHTML = '<div class="empty">Pick a person first.</div>';
    return;
  }
  const user = data.user;
  const banner = bannerOf(user.banner);
  const ownedSet = data.owned || [];
  const counts = data.counts || {};
  const total = state.catalog.length || 1;
  const owned = ownedSet.length;
  const percent = Math.round((owned / total) * 100);
  const joined = new Date(user.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  const mine = user.id === state.user.id;
  const items = state.catalog.filter((item) => ownedSet.includes(item.slug));

  $('#view').innerHTML = `
    <div class="view-head">
      <div>
        <div class="eyebrow">Member profile</div>
        <h1>@${esc(user.username)}</h1>
        <p>Their banner, their activity and their collection.</p>
      </div>
      <div class="head-actions">
        ${mine ? '<button class="btn btn-sm" data-action="nav" data-view="profile">Your profile</button>' : `<button class="btn btn-sm" data-action="open-thread" data-id="${user.id}" data-username="${esc(user.username)}" data-role="${esc(user.role)}" data-banner="${esc(user.banner)}">Message</button>`}
      </div>
    </div>

    <div class="scroll">
      <section class="panel profile-hero">
        <div class="profile-banner" style="background:${banner.image ? `url('${banner.image}') center / contain no-repeat, ${banner.gradient}` : banner.gradient}"></div>
        <div class="profile-body">
          <div class="profile-top">
            <span class="profile-avatar">${avatar(user, 'xl')}</span>
            <div class="profile-id">
              <h2>@${esc(user.username)}</h2>
              <div class="profile-meta">${titleChip(user.title)}${roleBadge(user.role)}<span>Joined ${esc(joined)}</span></div>
              <div style="margin-top:6px">${memberActivityLine(data)}</div>
            </div>
          </div>

          <div class="profile-stats">
            <div class="profile-stat"><span class="label">Score</span><span class="value score">${fmt(user.score || 0)}</span></div>
            <div class="profile-stat"><span class="label">Shards</span><span class="value shards"><span class="glyph">◈</span>${fmt(user.shards)}</span></div>
            <div class="profile-stat"><span class="label">Banners</span><span class="value">${owned} / ${total}</span></div>
            <div class="profile-stat"><span class="label">Equipped</span><span class="value">${esc(banner.name)}</span></div>
          </div>
        </div>
      </section>

      <section class="panel profile-panel">
        <div class="panel-head">
          <div><div class="eyebrow">Collection</div><h3>Banners ${percent}%</h3></div>
          <span class="pill">${owned} / ${total}</span>
        </div>
        <div class="progress"><span style="width:${percent}%"></span></div>
        <p class="tiny faint" style="margin:8px 0 12px">${owned} of ${total} banners collected.</p>
        ${items.length ? `<div class="collection-grid">${items.map((item) => memberCardHtml(item, counts[item.slug] || 1)).join('')}</div>` : '<div class="empty">No banners yet.</div>'}
      </section>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// AI — character chat and character forge
// ---------------------------------------------------------------------------

function aiStoreKey() {
  return `aster_ai_${state.user ? state.user.id : 'anon'}`;
}

function loadAiState() {
  try {
    const raw = localStorage.getItem(aiStoreKey());
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (Array.isArray(saved.log)) {
      state.aiLog = saved.log
        .filter((entry) => entry && (entry.role === 'user' || entry.role === 'assistant'))
        .map((entry) => {
          const item = { role: entry.role, content: String(entry.content || '') };
          if (entry.role === 'assistant' && typeof entry.image === 'string' && entry.image.startsWith('/pictures/')) {
            item.image = entry.image;
          }
          return item;
        })
        .slice(-40);
    }
    if (typeof saved.model === 'string') state.aiModel = saved.model;
    if (saved.character && typeof saved.character.id === 'number' && typeof saved.character.name === 'string') {
      state.aiCharacter = { id: saved.character.id, name: saved.character.name };
    }
    // A chat saved with no character has nothing to continue.
    if (!state.aiCharacter) state.aiLog = [];
    if (saved.brief && typeof saved.brief === 'object') state.forgeBrief = saved.brief;
    if (typeof saved.forgeText === 'string') state.forgeText = saved.forgeText;
    if (saved.scenarioBrief && typeof saved.scenarioBrief === 'object') state.scenarioBrief = saved.scenarioBrief;
    if (typeof saved.scenarioText === 'string') state.scenarioText = saved.scenarioText;
    if (saved.openScenario && typeof saved.openScenario.id === 'number') state.openScenario = saved.openScenario;
    if (saved.openCharacter && typeof saved.openCharacter.id === 'number') state.openCharacter = saved.openCharacter;
  } catch {
    /* storage can be blocked */
  }
}

function saveAiState() {
  try {
    localStorage.setItem(
      aiStoreKey(),
      JSON.stringify({
        log: state.aiLog.slice(-40),
        model: state.aiModel,
        character: state.aiCharacter,
        brief: state.forgeBrief,
        forgeText: state.forgeText,
        scenarioBrief: state.scenarioBrief,
        scenarioText: state.scenarioText,
        openScenario: state.openScenario,
        openCharacter: state.openCharacter,
      })
    );
  } catch {
    /* storage can be blocked */
  }
}

function aiModels() {
  return (state.aiStatus && state.aiStatus.models) || [];
}

function currentModel() {
  const models = aiModels();
  if (state.aiModel && models.some((model) => model.id === state.aiModel)) return state.aiModel;
  if (state.aiStatus && state.aiStatus.defaultModel) return state.aiStatus.defaultModel;
  return models[0] ? models[0].id : '';
}

function inlineMd(text) {
  return esc(text)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*([^*\n]+)\*/g, '<i>$1</i>');
}

function mdLite(text) {
  const lines = String(text || '').split('\n');
  let html = '';
  let list = null;
  const closeList = () => {
    if (list) {
      html += `</${list}>`;
      list = null;
    }
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) {
      closeList();
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = Math.min(5, heading[1].length + 1);
      html += `<h${level} class="ai-h">${inlineMd(heading[2])}</h${level}>`;
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      if (list !== 'ul') {
        closeList();
        html += '<ul>';
        list = 'ul';
      }
      html += `<li>${inlineMd(bullet[1])}</li>`;
      continue;
    }
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (numbered) {
      if (list !== 'ol') {
        closeList();
        html += '<ol>';
        list = 'ol';
      }
      html += `<li>${inlineMd(numbered[1])}</li>`;
      continue;
    }
    closeList();
    html += `<p>${inlineMd(line)}</p>`;
  }
  closeList();
  return html;
}

let aiCodeSeq = 0;

function aiFormat(text) {
  return String(text || '')
    .split('```')
    .map((block, index) => {
      if (index % 2 === 0) return mdLite(block);
      const lines = block.replace(/^\n/, '').split('\n');
      const lang = /^[\w+#-]{1,18}$/.test(lines[0].trim()) ? lines.shift().trim() : '';
      const preId = `ai-code-${(aiCodeSeq += 1)}`;
      return `<div class="ai-code">
        <div class="ai-code-head"><span>${esc(lang || 'text')}</span><button type="button" class="ai-copy" data-action="ai-copy" data-copy-id="${preId}">Copy</button></div>
        <pre id="${preId}">${esc(lines.join('\n'))}</pre>
      </div>`;
    })
    .join('');
}

async function streamAi(payload, onDelta, signal) {
  const token = readToken();
  const response = await fetch('/api/ai/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `The AI service answered ${response.status}.`);
  }
  if (!response.body) throw new Error('This browser cannot read the answer stream.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() || '';
    for (const frame of frames) {
      const line = frame.split('\n').find((item) => item.startsWith('data:'));
      if (!line) continue;
      let chunk;
      try {
        chunk = JSON.parse(line.slice(5).trim());
      } catch {
        continue;
      }
      if (chunk.error) throw new Error(chunk.error);
      if (chunk.delta) onDelta(chunk.delta);
    }
  }
}

// One place for the stop flag, the one error toast, and the cleanup.
async function runAiStream(payload, onDelta) {
  const controller = new AbortController();
  state.aiAbort = controller;
  try {
    await streamAi(payload, onDelta, controller.signal);
  } catch (error) {
    if (error.name !== 'AbortError') toast(error.message, 'error');
  } finally {
    state.aiAbort = null;
    state.aiBusy = false;
    saveAiState();
  }
}

async function renderAi() {
  if (!state.aiStatus) {
    try {
      state.aiStatus = await api('/ai/status');
    } catch {
      state.aiStatus = { ready: false, characterReady: false, models: [], defaultModel: null };
    }
    if (state.view !== 'ai') return;
  }
  if (!state.aiModel) state.aiModel = currentModel();
  if (!state.libraryLoaded) await loadLibrary();
  if (state.view !== 'ai') return;

  $('#view').innerHTML = `
    <div class="view-head">
      <div>
        <div class="eyebrow">Built in</div>
        <h1>AI</h1>
        <p>Talk to your saved characters and scenarios, or write new ones in the Forges.</p>
      </div>
      <div class="head-actions">
        <span class="pill">${state.aiStatus && state.aiStatus.ready ? 'Models online' : state.aiStatus && state.aiStatus.characterReady ? 'Character chat online' : 'Key needed'}</span>
      </div>
    </div>
    <div class="scroll">
      <div class="mod-tabs">
        <button data-action="ai-tab" data-tab="chat" class="${state.aiTab === 'chat' ? 'active' : ''}">Character AI</button>
        <button data-action="ai-tab" data-tab="forge" class="${state.aiTab === 'forge' ? 'active' : ''}">Character Forge</button>
        <button data-action="ai-tab" data-tab="scenario" class="${state.aiTab === 'scenario' ? 'active' : ''}">Scenario Forge</button>
      </div>
      <div id="ai-body"></div>
    </div>
  `;

  renderAiBody();
}

function renderAiBody() {
  const box = $('#ai-body');
  if (!box) return;
  box.innerHTML = state.aiTab === 'forge' ? forgeHtml() : state.aiTab === 'scenario' ? scenarioHtml() : characterChatHtml();
  if (state.aiTab === 'forge') attachForge();
  else if (state.aiTab === 'scenario') attachScenarioForge();
  else attachCharacterChat();
}

function aiSetupHtml() {
  return `<section class="panel ai-notice">
    <div class="eyebrow">One key needed</div>
    <h3>The AI tab is built and waiting for a model key</h3>
    <ol class="ai-steps">
      <li>Make a free key at Groq. No card needed.</li>
      <li>Save it in Settings → Project settings → Secrets as <code>GROQ_API_KEY</code>.</li>
      <li>Tell me it is saved. I will restart the server and reload this page.</li>
    </ol>
    <p class="tiny faint" style="margin:0">Groq is the default free service: 1,000 requests a day per model. For another service, save <code>AI_BASE_URL</code> and <code>AI_MODEL</code> instead. The key stays on the server.</p>
    <p style="margin:10px 0 0"><a href="https://console.groq.com/keys" target="_blank" rel="noopener noreferrer">Open Groq and make a free key →</a></p>
  </section>`;
}

function aiModelSelectHtml() {
  const models = aiModels();
  if (!models.length) return '';
  const active = currentModel();
  return `<label class="ai-model">
    <span class="tiny faint">Model</span>
    <select class="input input-sm" data-ai-model aria-label="AI model">
      ${models
        .map(
          (model) =>
            `<option value="${esc(model.id)}" ${model.id === active ? 'selected' : ''}>${esc(model.label)} · ${esc(model.note)}</option>`
        )
        .join('')}
    </select>
  </label>`;
}

// Pick a saved character to talk to.
function aiCharacterSelectHtml() {
  const active = state.aiCharacter ? state.aiCharacter.id : '';
  const group = (label, kind) => {
    const options = libraryOf(kind).map(
      (item) => `<option value="${item.id}" ${String(item.id) === String(active) ? 'selected' : ''}>${esc(item.name)}</option>`
    );
    return options.length ? `<optgroup label="${label}">${options.join('')}</optgroup>` : '';
  };
  return `<label class="ai-model">
    <span class="tiny faint">Chat as</span>
    <select class="input input-sm" data-ai-character aria-label="Chat as a character">
      <option value="" ${active === '' ? 'selected' : ''}>Pick a character</option>
      ${group('Characters', 'character')}${group('Scenarios', 'scenario')}
    </select>
  </label>`;
}

function characterInitials(name) {
  return String(name || '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join('') || 'C';
}

// Shown until a saved character is picked.
function characterPickHtml() {
  const hint = state.library.length
    ? 'Pick a saved character above to start.'
    : 'Your library is empty. Save a character from the Character Forge first.';
  return `<section class="panel ai-notice">
    <div class="eyebrow">Character AI</div>
    <h3>Talk to a saved character</h3>
    <p class="tiny faint" style="margin:0 0 12px">${hint}</p>
    ${aiCharacterSelectHtml()}
  </section>`;
}

function characterChatHtml() {
  const status = state.aiStatus || {};
  const as = state.aiCharacter;
  if (!status.ready && !status.characterReady) return aiSetupHtml();
  if (!as) return characterPickHtml();

  return `<section class="panel ai-chat">
    <div class="ai-bar">
      ${aiCharacterSelectHtml()}
      ${status.characterReady ? '' : aiModelSelectHtml()}
      <div class="ai-bar-actions">
        ${state.aiBusy ? '<button class="btn btn-sm btn-ghost" data-action="ai-stop">Stop</button>' : ''}
        <button class="btn btn-sm btn-ghost" data-action="ai-clear" ${state.aiLog.length ? '' : 'disabled'}>Clear chat</button>
      </div>
    </div>
    <div class="ai-as">${libraryOf('scenario').some((item) => item.id === as.id) ? 'Playing' : 'Talking as'} <b>${esc(as.name)}</b>. This chat stays in character until you pick another.</div>
    <div class="ai-log" id="ai-log">${aiLogHtml()}</div>
    <form class="ai-composer" id="ai-form">
      <textarea class="input" id="ai-input" rows="2" maxlength="4000" placeholder="Write to ${esc(as.name)}… Enter sends, Shift+Enter makes a new line." ${state.aiBusy ? 'disabled' : ''}></textarea>
      <button class="btn btn-ghost" type="button" id="ai-picture" ${state.aiBusy ? 'disabled' : ''}>Make picture</button>
      <button class="btn btn-primary" type="submit" ${state.aiBusy ? 'disabled' : ''}>Send</button>
    </form>
  </section>`;
}

function aiLogHtml() {
  if (!state.aiLog.length) {
    return `<div class="ai-empty">
      <div class="ai-empty-mark">${esc(characterInitials(state.aiCharacter.name))}</div>
      <h3>Talk to ${esc(state.aiCharacter.name)}</h3>
      <p class="tiny faint">Your saved character answers as itself. Nothing is copied or pasted.</p>
      <div class="ai-starters">
        <button class="chip" data-action="ai-starter" data-text="Hello. Who are you?">Say hello</button>
        <button class="chip" data-action="ai-starter" data-text="Set the scene. Where are you right now, and what are you doing?">Set the scene</button>
      </div>
    </div>`;
  }

  return state.aiLog
    .map((entry, index) => {
      const live = state.aiBusy && index === state.aiLog.length - 1 && entry.role === 'assistant';
      const bubble = entry.image
        ? `<img class="ai-pic" src="${esc(entry.image)}" alt="Picture made in the chat" />`
        : entry.role === 'assistant'
          ? live
            ? `<p id="ai-live">${esc(entry.content || (entry.pictureBusy ? 'Making picture…' : 'Thinking…'))}</p>`
            // Actions stay in italics and keep their asterisks on screen.
            : aiFormat(entry.content).replace(/<i>(.*?)<\/i>/g, '<i>*$1*</i>')
          : `<p>${esc(entry.content)}</p>`;
      return `<div class="ai-msg ${entry.role}">
        <div class="ai-who">${entry.role === 'user' ? 'You' : esc(characterInitials(state.aiCharacter.name))}</div>
        <div class="ai-bubble${live && !entry.image ? ' streaming' : ''}">${bubble}</div>
      </div>`;
    })
    .join('');
}

function scrollAiLog() {
  const log = $('#ai-log');
  if (log) log.scrollTop = log.scrollHeight;
}

function attachCharacterChat() {
  const form = $('#ai-form');
  if (!form) return;
  const input = $('#ai-input');
  if (input && !state.aiBusy) input.focus();
  scrollAiLog();

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || state.aiBusy) return;
    input.value = '';
    sendToCharacter(text);
  });

  const picture = $('#ai-picture');
  if (picture) {
    picture.addEventListener('click', () => {
      const text = input.value.trim();
      if (!text) {
        toast('Write what the picture should show first.', 'error');
        input.focus();
        return;
      }
      if (state.aiBusy) return;
      input.value = '';
      makeChatPicture(text);
    });
  }
}

// Make a picture from the typed words with AI Horde and show it in the chat.
// The picture is saved on the server, so it stays after a restart. A free
// Horde key can wait in the queue for a while, so the page checks the job for
// up to 30 minutes.
async function makeChatPicture(text) {
  if (!text || state.aiBusy) return;
  const history = [...state.aiLog, { role: 'user', content: text }];
  const entry = { role: 'assistant', content: '', image: '', pictureBusy: true };
  state.aiBusy = true;
  state.aiLog = [...history, entry];
  saveAiState();
  renderAiBody();
  scrollAiLog();
  const live = $('#ai-live');
  try {
    const payload = { prompt: text };
    if (state.aiCharacter) payload.characterId = state.aiCharacter.id;
    const started = await api('/ai/picture', { method: 'POST', body: payload });
    let result = null;
    for (let i = 0; i < 600 && !result; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const data = await api(`/ai/picture/${started.job}`);
      if (data.done) result = data;
      else if (live && data.wait) live.textContent = `In queue · about ${Math.max(1, Math.round(data.wait / 60))} min`;
    }
    if (!result) throw new Error('The picture is taking too long. Try again in a minute.');
    entry.image = result.picture;
    toast('Picture is ready.', 'success');
  } catch (error) {
    state.aiLog = state.aiLog.filter((item) => item !== entry);
    toast(error.message, 'error');
  } finally {
    entry.pictureBusy = false;
    state.aiBusy = false;
    saveAiState();
    if (state.view === 'ai') renderAiBody();
    scrollAiLog();
  }
}

async function sendToCharacter(text) {
  const history = [...state.aiLog, { role: 'user', content: text }]
    .filter((entry) => !entry.image && String(entry.content || '').trim())
    .map(({ role, content }) => ({ role, content }));
  const reply = { role: 'assistant', content: '' };
  state.aiBusy = true;
  state.aiLog = [...history, reply];
  saveAiState();
  renderAiBody();
  scrollAiLog();
  const live = $('#ai-live');

  const payload = { kind: 'chat', model: currentModel(), messages: history };
  if (state.aiCharacter) payload.characterId = state.aiCharacter.id;

  await runAiStream(payload, (delta) => {
    reply.content += delta;
    if (live) {
      live.textContent = reply.content;
      scrollAiLog();
    }
  });

  if (!reply.content) state.aiLog = state.aiLog.filter((entry) => entry !== reply);
  if (state.view === 'ai') renderAiBody();
}

function forgeHtml() {
  const brief = state.forgeBrief || {};
  const tone = brief.tone || 'gritty';
  const tones = [
    ['gritty', 'Gritty'],
    ['dark', 'Dark'],
    ['cozy', 'Cozy'],
    ['romantic', 'Romantic'],
    ['comic', 'Comic'],
    ['mythic', 'Mythic'],
  ];
  const field = (name, label, value, placeholder, rows) =>
    `<label class="field">
      <span>${label}</span>
      <textarea class="input" name="${name}" rows="${rows || 2}" maxlength="1200" placeholder="${esc(placeholder)}">${esc(value || '')}</textarea>
    </label>`;
  const line = (name, label, value, placeholder) =>
    `<label class="field">
      <span>${label}</span>
      <input class="input" name="${name}" maxlength="200" value="${esc(value || '')}" placeholder="${esc(placeholder)}" />
    </label>`;

  const body = !state.aiStatus || !state.aiStatus.ready
    ? aiSetupHtml()
    : `<form class="panel forge-form" id="forge-form">
        <div class="eyebrow">The brief</div>
        <p class="tiny faint" style="margin:0 0 12px">Fill what you care about, leave the rest blank. The forge invents the gaps and never adds warnings.</p>
        <div class="forge-grid">
          ${line('name', 'Name or title', brief.name, 'Leave blank to invent one')}
          ${line('archetype', 'Role or archetype', brief.archetype, 'Exiled medic, debt collector, arena champion')}
          ${line('setting', 'Setting and genre', brief.setting, 'Space station noir, high fantasy, modern crime')}
          ${line('voice', 'Voice', brief.voice, 'Clipped, sarcastic, never says names')}
        </div>
        <div class="field">
          <span>Tone</span>
          <div class="choices" id="forge-tone">
            ${tones
              .map(
                ([value, label]) =>
                  `<button type="button" class="choice" data-tone="${value}" aria-pressed="${tone === value}">${label}</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="forge-grid">
          ${field('traits', 'Core traits', brief.traits, 'Stubborn, generous with strangers, cruel when tired')}
          ${field('look', 'Appearance', brief.look, 'Scarred hands, borrowed coat, always cold')}
        </div>
        ${field('backstory', 'Backstory seeds', brief.backstory, 'What made them this way? Any beats you want kept.', 3)}
        ${field('secrets', 'Secrets and moral edges', brief.secrets, 'What do they hide? What will they do when cornered?', 3)}
        ${field('themes', 'Themes to push', brief.themes, 'Debt, loyalty, addiction, revenge, found family')}
        <div class="forge-foot">
          <label class="ai-model">
            <span class="tiny faint">Depth</span>
            <select class="input input-sm" name="depth">
              <option value="sketch" ${brief.depth === 'sketch' ? 'selected' : ''}>Sketch · quick</option>
              <option value="standard" ${!brief.depth || brief.depth === 'standard' ? 'selected' : ''}>Standard · full sheet</option>
              <option value="deep" ${brief.depth === 'deep' ? 'selected' : ''}>Deep dossier · long</option>
            </select>
          </label>
          <div class="ai-bar-actions">
            ${state.aiBusy ? '<button type="button" class="btn btn-sm btn-ghost" data-action="ai-stop">Stop</button>' : ''}
            <button class="btn btn-primary" type="submit" ${state.aiBusy ? 'disabled' : ''}>Forge character</button>
          </div>
        </div>
      </form>`;

  return `${body}
    ${libraryHtml()}
    ${state.forgeText || state.aiBusy ? forgeOutputHtml() : `<section class="panel ai-empty forge-empty">
      <div class="ai-empty-mark">❖</div>
      <h3>No character yet</h3>
      <p class="tiny faint">Deep dossier gives you history beats, secrets with consequences, story hooks and a paste-ready system prompt.</p>
    </section>`}`;
}

function forgeOutputHtml() {
  const saved = state.openCharacter;
  return `<section class="panel ai-output">
    <div class="ai-output-head">
      <div class="eyebrow">${saved ? `Saved · ${esc(saved.name)}` : 'Character sheet'}</div>
      <div class="ai-bar-actions">
        ${
          saved
            ? `<button class="btn btn-sm btn-ghost" data-action="char-portrait" ${state.portraitBusy ? 'disabled' : ''}>${state.portraitBusy ? esc(state.portraitNote || 'Making picture…') : 'Make portrait'}</button>`
            : `<button class="btn btn-sm btn-primary" data-action="char-save" ${state.forgeText && !state.aiBusy ? '' : 'disabled'}>Save to library</button>`
        }
        <button class="btn btn-sm btn-ghost" data-action="forge-copy" ${state.forgeText ? '' : 'disabled'}>Copy all</button>
        <button class="btn btn-sm btn-ghost" data-action="forge-clear" ${state.forgeText ? '' : 'disabled'}>Clear</button>
      </div>
    </div>
    ${
      saved && saved.portrait
        ? `<figure class="ai-portrait"><img src="${esc(saved.portrait)}" alt="Portrait of ${esc(saved.name)}" /></figure>`
        : ''
    }
    <div class="ai-sheet" id="forge-text">${state.forgeText ? aiFormat(state.forgeText) : '<p class="faint">Forging…</p>'}</div>
  </section>`;
}

function scenarioHtml() {
  const status = state.aiStatus || {};
  if (!status.ready && !status.characterReady) return aiSetupHtml();
  const brief = state.scenarioBrief || {};
  const line = (name, label, placeholder) =>
    `<label class="field">
      <span>${label}</span>
      <input class="input" name="${name}" maxlength="200" value="${esc(brief[name] || '')}" placeholder="${esc(placeholder)}" />
    </label>`;
  const area = (name, label, placeholder) =>
    `<label class="field">
      <span>${label}</span>
      <textarea class="input" name="${name}" rows="3" maxlength="1200" placeholder="${esc(placeholder)}">${esc(brief[name] || '')}</textarea>
    </label>`;
  const saved = state.openScenario;
  const done = state.scenarioText && !state.aiBusy;

  const form = `<form class="panel forge-form" id="scenario-form">
    <div class="eyebrow">The scenario</div>
    <p class="tiny faint" style="margin:0 0 12px">Set up a scene with several characters. Anything you leave blank gets invented.</p>
    <div class="forge-grid">
      ${line('name', 'Title', 'Leave blank to invent one')}
      ${line('setting', 'Setting and genre', 'Space station noir, high fantasy, modern crime')}
      ${line('tone', 'Tone', 'Tense, cozy, comic, romantic')}
      ${line('role', 'Your role', 'New crew member, detective, yourself')}
    </div>
    ${area('premise', 'What is happening', 'A card game goes wrong when the station loses power.')}
    ${area('cast', 'Characters', 'A nervous dealer, a smuggler who owes money, her older brother…')}
    <div class="forge-foot">
      <label class="ai-model">
        <span class="tiny faint">Cast size</span>
        <select class="input input-sm" name="count">
          ${[2, 3, 4, 5, 6].map((n) => `<option value="${n}" ${String(n) === String(brief.count || 3) ? 'selected' : ''}>${n} characters</option>`).join('')}
        </select>
      </label>
      <div class="ai-bar-actions">
        ${state.aiBusy ? '<button type="button" class="btn btn-sm btn-ghost" data-action="ai-stop">Stop</button>' : ''}
        <button class="btn btn-primary" type="submit" ${state.aiBusy ? 'disabled' : ''}>Forge scenario</button>
      </div>
    </div>
  </form>`;

  const output = `<section class="panel ai-output">
    <div class="ai-output-head">
      <div class="eyebrow">${saved ? `Saved · ${esc(saved.name)}` : 'Scenario'}</div>
      <div class="ai-bar-actions">
        ${
          saved
            ? '<button class="btn btn-sm btn-primary" data-action="scenario-play">Play scenario</button>'
            : `<button class="btn btn-sm btn-primary" data-action="scenario-save" ${done ? '' : 'disabled'}>Save to library</button>`
        }
        <button class="btn btn-sm btn-ghost" data-action="scenario-clear" ${done ? '' : 'disabled'}>Clear</button>
      </div>
    </div>
    <div class="ai-sheet" id="forge-text">${state.scenarioText ? aiFormat(state.scenarioText) : '<p class="faint">Forging…</p>'}</div>
  </section>`;

  return `${form}
    ${libraryHtml('scenario')}
    ${state.scenarioText || state.aiBusy ? output : ''}`;
}

function attachScenarioForge() {
  const form = $('#scenario-form');
  if (!form) return;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.aiBusy) return;
    state.scenarioBrief = { ...Object.fromEntries(new FormData(form)), kind: 'scenario' };
    forgeScenario();
  });
}

async function forgeScenario() {
  state.aiBusy = true;
  state.scenarioText = '';
  state.openScenario = null;
  saveAiState();
  renderAiBody();
  const target = $('#forge-text');
  if (target) target.classList.add('streaming');
  await runAiStream({ kind: 'scenario', model: currentModel(), brief: state.scenarioBrief }, (delta) => {
    state.scenarioText += delta;
    if (target) target.textContent = state.scenarioText;
  });
  if (!state.scenarioText) toast('The model sent nothing. Try again.', 'error');
  saveAiState();
  if (state.view === 'ai') renderAiBody();
}

async function saveScenario() {
  if (!state.scenarioText || state.aiBusy) return;
  const title = state.scenarioText.match(/^##\s*Title\s*\n+(.+)$/im);
  const name = ((state.scenarioBrief || {}).name || (title && title[1]) || 'Untitled scenario')
    .replace(/[*_`#]/g, '')
    .trim()
    .slice(0, 80);
  try {
    const data = await api('/characters', {
      method: 'POST',
      body: { name, body: state.scenarioText, brief: { ...state.scenarioBrief, kind: 'scenario' } },
    });
    const { id, createdAt, updatedAt } = data.character;
    state.openScenario = { id, name: data.character.name };
    state.library.unshift({ id, name: data.character.name, kind: 'scenario', portrait: '', createdAt, updatedAt });
    saveAiState();
    renderAiBody();
    toast(`Saved “${data.character.name}” to your library.`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

// Open the chat on the saved scenario, with a fresh log.
function playScenario() {
  if (!state.openScenario || state.aiBusy) return;
  state.aiCharacter = { id: state.openScenario.id, name: state.openScenario.name };
  state.aiLog = [];
  state.aiTab = 'chat';
  saveAiState();
  renderAi();
}

// Make a portrait with AI Horde. The picture is saved on the server, so it
// stays after a restart. The page asks for the job every two seconds.
function setPortraitNote(text) {
  state.portraitNote = text;
  const button = document.querySelector('[data-action="char-portrait"]');
  if (button) button.textContent = text;
}

// Make a portrait with AI Horde. The picture is saved on the server, so it
// stays after a restart. A free Horde key can wait in the queue for a while,
// so the button shows the wait and the page checks the job for up to 30 minutes.
async function makePortrait() {
  const saved = state.openCharacter;
  if (!saved || state.portraitBusy) return;
  state.portraitBusy = true;
  state.portraitNote = 'Making picture…';
  renderAiBody();
  try {
    const started = await api(`/characters/${saved.id}/portrait`, { method: 'POST' });
    let result = null;
    for (let i = 0; i < 600 && !result; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const data = await api(`/characters/${saved.id}/portrait/${started.job}`);
      if (data.done) result = data;
      else if (data.wait) setPortraitNote(`In queue · about ${Math.max(1, Math.round(data.wait / 60))} min`);
    }
    if (!result) throw new Error('The picture is taking too long. Try again in a minute.');
    if (state.openCharacter && state.openCharacter.id === saved.id) {
      state.openCharacter.portrait = result.portrait;
    }
    const item = state.library.find((entry) => entry.id === saved.id);
    if (item) item.portrait = result.portrait;
    saveAiState();
    toast(`Portrait of ${saved.name} is ready.`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    state.portraitBusy = false;
    state.portraitNote = '';
    if (state.view === 'ai') renderAiBody();
  }
}

function attachForge() {
  if (!state.aiStatus || !state.aiStatus.ready) return;
  const form = $('#forge-form');
  if (!form) return;

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.aiBusy) return;
    const values = new FormData(form);
    const pressed = $('#forge-tone [aria-pressed="true"]');
    state.forgeBrief = {
      name: String(values.get('name') || ''),
      archetype: String(values.get('archetype') || ''),
      setting: String(values.get('setting') || ''),
      voice: String(values.get('voice') || ''),
      traits: String(values.get('traits') || ''),
      look: String(values.get('look') || ''),
      backstory: String(values.get('backstory') || ''),
      secrets: String(values.get('secrets') || ''),
      themes: String(values.get('themes') || ''),
      depth: String(values.get('depth') || 'standard'),
      tone: pressed ? pressed.dataset.tone : 'gritty',
    };
    forgeCharacter();
  });

  loadLibrary();
}

async function loadLibrary() {
  try {
    const data = await api('/characters');
    state.library = data.characters;
  } catch {
    state.library = [];
  }
  state.libraryLoaded = true;
  if (state.aiCharacter && !state.library.some((item) => item.id === state.aiCharacter.id)) {
    state.aiCharacter = null;
    saveAiState();
  }
  const list = $('#library-list');
  if (list) list.innerHTML = libraryListHtml(state.aiTab === 'scenario' ? 'scenario' : 'character');
}

function libraryOf(kind) {
  return state.library.filter((item) => (item.kind || 'character') === kind);
}

function libraryHtml(kind = 'character') {
  return `<section class="panel ai-library">
    <div class="ai-library-head">
      <div class="eyebrow">Your library</div>
      <span class="pill">${libraryOf(kind).length} saved</span>
    </div>
    <div id="library-list">${libraryListHtml(kind)}</div>
  </section>`;
}

function libraryListHtml(kind = 'character') {
  if (!state.libraryLoaded) return '<div class="tiny faint">Loading…</div>';
  if (!libraryOf(kind).length) {
    return `<div class="tiny faint">No saved ${kind}s yet. Forge one, then press Save to library.</div>`;
  }
  const current = kind === 'scenario' ? state.openScenario : state.openCharacter;
  return `<div class="library-list">${libraryOf(kind)
    .map((item) => {
      const open = current && current.id === item.id;
      return `<div class="library-row ${open ? 'active' : ''}">
        <button class="library-open" data-action="char-open" data-id="${item.id}">
          <span class="name">${esc(item.name)}</span>
          <span class="tiny faint">${new Date(item.updatedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
        </button>
        <button class="btn btn-sm btn-ghost" data-action="char-rename" data-id="${item.id}" data-name="${esc(item.name)}">Rename</button>
        <button class="btn btn-sm btn-danger" data-action="char-delete" data-id="${item.id}" data-name="${esc(item.name)}">Delete</button>
      </div>`;
    })
    .join('')}</div>`;
}

function defaultCharacterName() {
  const brief = state.forgeBrief || {};
  if (brief.name && brief.name.trim()) return brief.name.trim().slice(0, 80);
  const line = state.forgeText.split('\n').find((row) => row.trim() && !row.trim().startsWith('#'));
  return (line || 'Untitled character').replace(/[*_`]/g, '').trim().slice(0, 80);
}

async function saveCharacter() {
  if (!state.forgeText || state.aiBusy) return;
  try {
    const data = await api('/characters', {
      method: 'POST',
      body: { name: defaultCharacterName(), body: state.forgeText, brief: state.forgeBrief },
    });
    state.openCharacter = { id: data.character.id, name: data.character.name, portrait: data.character.portrait || '' };
    state.library.unshift({
      id: data.character.id,
      name: data.character.name,
      portrait: data.character.portrait || '',
      createdAt: data.character.createdAt,
      updatedAt: data.character.updatedAt,
    });
    saveAiState();
    renderAiBody();
    toast(`Saved “${data.character.name}” to your library.`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function openCharacter(id) {
  try {
    const data = await api(`/characters/${id}`);
    if (data.character.brief && data.character.brief.kind === 'scenario') {
      state.scenarioText = data.character.body;
      state.scenarioBrief = data.character.brief;
      state.openScenario = { id: data.character.id, name: data.character.name };
      saveAiState();
      renderAiBody();
      const sheet = $('.ai-output');
      if (sheet) sheet.scrollIntoView({ block: 'start' });
      return;
    }
    state.forgeText = data.character.body;
    state.forgeBrief = data.character.brief || state.forgeBrief;
    state.openCharacter = {
      id: data.character.id,
      name: data.character.name,
      portrait: data.character.portrait || '',
    };
    const item = state.library.find((entry) => entry.id === data.character.id);
    if (item) item.portrait = data.character.portrait || '';
    saveAiState();
    renderAiBody();
    const out = $('.ai-output');
    if (out) out.scrollIntoView({ block: 'start' });
  } catch (error) {
    toast(error.message, 'error');
  }
}

function renameCharacter(id, current) {
  openModal(`<div class="modal" role="dialog" aria-modal="true" aria-label="Rename">
    <div class="modal-head">
      <h3>Rename</h3>
      <button class="icon-btn" data-action="close-modal" aria-label="Close">✕</button>
    </div>
    <div class="modal-body">
      <label class="field"><span>Name</span><input class="input" id="rename-input" maxlength="80" value="${esc(current)}" /></label>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
      <button class="btn btn-primary" id="rename-save">Save name</button>
    </div>
  </div>`);

  const input = $('#rename-input');
  input.focus();
  input.select();
  $('#rename-save').addEventListener('click', async () => {
    const name = input.value.trim();
    if (!name) {
      toast('Give it a name first.', 'error');
      return;
    }
    try {
      const data = await api(`/characters/${id}`, { method: 'PATCH', body: { name } });
      const item = state.library.find((entry) => entry.id === id);
      if (item) {
        item.name = data.character.name;
        item.updatedAt = data.character.updatedAt;
      }
      if (state.openCharacter && state.openCharacter.id === id) state.openCharacter.name = data.character.name;
      if (state.openScenario && state.openScenario.id === id) state.openScenario.name = data.character.name;
      if (state.aiCharacter && state.aiCharacter.id === id) state.aiCharacter.name = data.character.name;
      closeModal();
      renderAiBody();
      toast('Name saved.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

function deleteCharacter(id, name) {
  confirmDialog('Delete from library', `This deletes “${name}” from your library. This cannot be undone.`, async () => {
    try {
      await api(`/characters/${id}`, { method: 'DELETE' });
      state.library = state.library.filter((entry) => entry.id !== id);
      if (state.openCharacter && state.openCharacter.id === id) state.openCharacter = null;
      if (state.openScenario && state.openScenario.id === id) state.openScenario = null;
      if (state.aiCharacter && state.aiCharacter.id === id) {
        state.aiCharacter = null;
        state.aiLog = [];
      }
      saveAiState();
      renderAiBody();
      toast('Deleted.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

async function forgeCharacter() {
  if (state.aiBusy || !state.forgeBrief) return;
  state.aiBusy = true;
  state.forgeText = '';
  state.openCharacter = null;
  saveAiState();
  renderAiBody();
  const target = $('#forge-text');
  if (target) target.classList.add('streaming');

  await runAiStream({ kind: 'character', model: currentModel(), brief: state.forgeBrief }, (delta) => {
    state.forgeText += delta;
    if (target) target.textContent = state.forgeText;
  });

  if (!state.forgeText) toast('The model sent nothing. Try again.', 'error');
  if (state.view !== 'ai') return;
  renderAiBody();
  const out = $('.ai-output');
  if (out) out.scrollIntoView({ block: 'start' });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied.', 'success');
  } catch {
    toast('Could not copy. Select the text and copy it by hand.', 'error');
  }
}

// ---------------------------------------------------------------------------
// moderation
// ---------------------------------------------------------------------------

function renderModeration() {
  if (!canModerate()) {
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
    ['shards', 'Shards', state.user.role === 'creator' || state.user.role === 'allseeingeye'],
  ].filter((tab) => tab[2]);

     if (!tabs.some((tab) => tab[0] === state.modTab)) state.modTab = tabs.length ? tabs[0][0] : 'members';

  $('#view').innerHTML = `
    <div class="view-head">
      <div>
        <div class="eyebrow">${esc(ROLE_LABELS[state.user.role])} tools</div>
        <h1>Moderation</h1>
        <p>The rank rule always applies: you cannot act on a user with an equal or higher rank. Creators can still top up their own shards.</p>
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
    } else if (state.modTab === 'shards') {
      const data = await api('/mod/shards');
      state.shardsData = data;
      box.innerHTML = shardsHtml(data, '');
      attachShardsSearch();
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
    user.canAdminister || user.canAdjustBalance || user.canChangeRole
      ? `<span class="creator-tools">
          ${
            user.canAdminister || user.canChangeRole
              ? `<select class="input input-sm role-select" data-role-select data-id="${user.id}" aria-label="Role for @${esc(user.username)}">${roleOptions}</select>`
              : ''
          }
          ${
            user.canAdjustBalance
              ? `<input class="input input-sm" type="number" step="1" placeholder="± shards" data-balance-input data-id="${user.id}" aria-label="Balance change" />
                 <button class="btn btn-sm" data-action="balance-apply" data-id="${user.id}">Apply</button>`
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
    <div class="member-balance">
      <span class="shards"><span class="glyph">◈</span>${fmt(user.shards)}</span>
      <div class="tiny faint">joined ${new Date(user.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}</div>
    </div>
    <div class="member-actions">${actions}${state.user.role === 'creator' ? `<button class="btn btn-sm" data-action="manage-banners" data-id="${user.id}" data-username="${esc(user.username)}">Banners</button>` : ''}${creatorTools}${titleTools}${usernameTools}</div>
  </div>`;
}

// The Creator's window for giving and taking one person's banners.
function showBannerManager(id, username, data) {
  const held = data.banners.filter((banner) => data.counts[banner.slug]);
  openModal(`
    <div class="modal" role="dialog" aria-modal="true" aria-label="Banners for @${esc(username)}">
      <div class="modal-head"><h3>Banners for @${esc(username)}</h3></div>
      <div class="modal-body" style="padding:16px 18px">
      <div style="display:flex;gap:8px;margin-bottom:12px">
        <select class="input" id="give-banner" aria-label="Banner to give" style="flex:1;min-width:0">
          ${data.banners.map((banner) => `<option value="${esc(banner.slug)}">${esc(banner.name)}</option>`).join('')}
        </select>
        <button class="btn btn-primary" data-action="banner-give" data-id="${id}" data-username="${esc(username)}">Give</button>
      </div>
      <div style="max-height:45vh;overflow-y:auto">
        ${held.map((banner) => `<div style="display:flex;align-items:center;gap:10px;padding:6px 0">
          <span style="width:44px;height:26px;border-radius:6px;flex:none;background:${banner.gradient}"></span>
          <span style="flex:1;min-width:0">${esc(banner.name)}${data.counts[banner.slug] > 1 ? ` ×${data.counts[banner.slug]}` : ''}${data.equipped === banner.slug ? ' <span class="tiny faint">equipped</span>' : ''}</span>
          <button class="btn btn-sm btn-danger" data-action="banner-take" data-id="${id}" data-username="${esc(username)}" data-slug="${esc(banner.slug)}">Take away</button>
        </div>`).join('') || '<div class="empty">No banners.</div>'}
      </div>
      <div style="text-align:right;margin-top:12px"><button class="btn btn-sm" data-action="banner-close">Close</button></div>
      </div>
    </div>`);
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

function shardsUsersHtml(users) {
  if (!users.length) return '<div class="empty">No matching accounts.</div>';
  return `<div class="mod-list">
    ${users
      .map(
        (user) => `<div class="member-row">
          <div class="member-id">
            <div style="min-width:0">
              <div class="name">@${esc(user.username)} ${roleBadge(user.role)}</div>
              <div class="sub">#${user.id}</div>
            </div>
          </div>
          <div class="member-balance">
            <span class="shards"><span class="glyph">◈</span>${fmt(user.shards)}</span>
          </div>
        </div>`
      )
      .join('')}
  </div>`;
}

function shardsGrantsHtml(grants) {
  if (!grants.length) return '<div class="empty">No matching shard grants.</div>';
  return `<div class="mod-list">
    ${grants
      .map(
        (entry) => `<div class="audit-row">
          <span class="when">${fmtTime(entry.created_at)}</span>
          <span class="action">shards</span>
          <span class="tiny">@${esc(entry.actor_name || 'System')} → @${esc(entry.target_name || '')}</span>
          <span class="detail">${esc(entry.detail || '—')}</span>
        </div>`
      )
      .join('')}
  </div>`;
}

function shardsHtml(data, query) {
  const users = data.users || [];
  const grants = data.grants || [];
  const total = users.reduce((sum, user) => sum + (user.shards || 0), 0);
  const q = (query || '').trim().toLowerCase();
  const filteredUsers = q
    ? users.filter((user) => String(user.username || '').toLowerCase().includes(q))
    : users;
  const filteredGrants = q
    ? grants.filter(
        (entry) =>
          String(entry.target_name || '').toLowerCase().includes(q) ||
          String(entry.actor_name || '').toLowerCase().includes(q)
      )
    : grants;
  return `<div class="mod-summary">
      <span class="pill">${users.length} accounts</span>
      <span class="pill">Total shards: ${fmt(total)}</span>
    </div>
    <input class="input" id="shards-search" placeholder="Search by username…" autocomplete="off" value="${esc(query || '')}" />
    <div class="live-head" style="margin-top:12px"><div class="eyebrow">Accounts</div></div>
    <div id="shards-users-list">${shardsUsersHtml(filteredUsers)}</div>
    <div class="live-head" style="margin-top:16px"><div class="eyebrow">Shard grants</div></div>
    <div id="shards-grants-list">${shardsGrantsHtml(filteredGrants)}</div>`;
}

function attachShardsSearch() {
  const input = $('#shards-search');
  if (!input) return;
  input.focus();
  input.addEventListener('input', () => {
    const data = state.shardsData;
    if (!data) return;
    const q = input.value.trim().toLowerCase();
    const users = data.users || [];
    const grants = data.grants || [];
    const filteredUsers = q
      ? users.filter((user) => String(user.username || '').toLowerCase().includes(q))
      : users;
    const filteredGrants = q
      ? grants.filter(
          (entry) =>
            String(entry.target_name || '').toLowerCase().includes(q) ||
            String(entry.actor_name || '').toLowerCase().includes(q)
        )
      : grants;
    const usersList = $('#shards-users-list');
    const grantsList = $('#shards-grants-list');
    if (usersList) usersList.innerHTML = shardsUsersHtml(filteredUsers);
    if (grantsList) grantsList.innerHTML = shardsGrantsHtml(filteredGrants);
  });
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

  if (action === 'open-packs') {
    state.view = 'shop';
    state.shopTab = 'packs';
    renderShell();
    return;
  }

  if (action === 'open-collection') {
    state.view = 'shop';
    state.shopTab = 'collection';
    state.collectionFilter = 'all';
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

  if (action === 'profile-pack') {
    state.view = 'shop';
    state.shopTab = 'collection';
    state.collectionFilter = actionButton.dataset.pack;
    renderShell();
    return;
  }

  if (action === 'music-play') {
    const list = actionButton.dataset.list === 'recent' ? 'recent' : 'tracks';
    const items = state.music[list];
    const track = items[Number(actionButton.dataset.index)];
    if (track) musicPlay(track, items);
    return;
  }

  if (action === 'music-toggle') {
    const audio = state.music.audio;
    if (!audio) return;
    if (audio.paused) audio.play().catch(() => toast('The track did not start. Try again.', 'error'));
    else audio.pause();
    return;
  }

  if (action === 'music-next') {
    musicStep(1);
    return;
  }

  if (action === 'music-prev') {
    musicStep(-1);
    return;
  }

  if (action === 'music-clear') {
    musicLoad('');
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

  if (action === 'daily') {
    actionButton.disabled = true;
    try {
      const data = await api('/daily', { method: 'POST' });
      state.user.shards = data.balance;
      state.daily = { ...(state.daily || {}), ready: false, nextAt: data.nextAt, amount: data.amount };
      updateShards();
      updateDailyUi();
      toast(`Daily bonus claimed: +◈ ${fmt(data.amount)}.`, 'success');
    } catch (error) {
      toast(error.message, 'error');
      updateDailyUi();
    }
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

  if (action === 'chip') {
    const form = actionButton.closest('form');
    const input = form && $('input[name="amount"]', form);
    if (!input) return;
    input.value = actionButton.dataset.max ? Math.max(1, state.user.shards) : actionButton.dataset.amount;
    return;
  }

  if (action === 'open-pack') {
    openPack(actionButton.dataset.pack);
    return;
  }

  if (action === 'equip') {
    equipBanner(actionButton.dataset.slug);
    return;
  }

  if (action === 'sell-banner') {
    sellBanner(actionButton.dataset.slug);
    return;
  }

  if (action === 'sell-duplicates') {
    actionButton.disabled = true;
    try {
      const data = await api('/shop/sell-duplicates', { method: 'POST', body: {} });
      state.user.shards = data.balance;
      state.counts = data.counts || state.counts;
      updateShards();
      closeModal();
      if ($('#shop-body')) renderShopBody();
      toast(`Sold ${data.copies} extra copies for ◈ ${fmt(data.total)}.`, 'success');
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'trade-create') {
    actionButton.disabled = true;
    try {
      const offeredSlug = $('#trade-offered').value;
      const requestedSlug = $('#trade-requested').value;
      const shardsRaw = $('#trade-shards').value.trim();
      const requestedShards = shardsRaw ? Number(shardsRaw) : 0;
      await api('/trades', {
        method: 'POST',
        body: {
          offeredSlug,
          requestedSlug: requestedSlug || '',
          requestedShards: requestedShards || 0,
        },
      });
      toast('Trade offer sent.', 'success');
      await loadTrades();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'trade-accept') {
    const id = actionButton.dataset.id;
    actionButton.disabled = true;
    try {
      const data = await api(`/trades/${id}/accept`, { method: 'POST', body: {} });
      if (data.balance != null) { state.user.shards = data.balance; updateShards(); }
      toast('Trade accepted.', 'success');
      // refresh owned counts via shop
      const shop = await api('/shop');
      state.owned = shop.owned || state.owned;
      state.counts = shop.counts || state.counts;
      state.catalog = shop.banners || state.catalog;
      await loadTrades();
      if ($('#shop-body')) renderShopBody();
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'trade-decline' || action === 'trade-cancel') {
    const id = actionButton.dataset.id;
    actionButton.disabled = true;
    try {
      await api(`/trades/${id}/decline`, { method: 'POST', body: {} });
      toast('Trade updated.', 'success');
      await loadTrades();
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'open-trades') {
    state.view = 'shop';
    state.shopTab = 'trades';
    renderShell();
    return;
  }

  if (action === 'shop-tab') {
    state.shopTab = actionButton.dataset.tab;
    renderShopBody();
    return;
  }

  if (action === 'bid-auction') {
    const input = $('#auction-bid');
    const amount = Number(input && input.value);
    if (!Number.isInteger(amount) || amount < 1) {
      toast('Enter a whole shard amount of 1 or more.', 'error');
      return;
    }
    actionButton.disabled = true;
    try {
      const data = await api('/shop/auction/bid', { method: 'POST', body: { amount } });
      state.user.shards = data.balance;
      updateShards();
      applyAuctionResult(data);
      toast(`You are the highest bidder at ◈ ${fmt(amount)}.`, 'success');
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'skip-auction') {
    actionButton.disabled = true;
    try {
      const data = await api('/shop/auction/skip', { method: 'POST', body: {} });
      state.user.shards = data.balance;
      updateShards();
      applyAuctionResult(data);
      toast(`New auction card: ${data.auction.banner.name}.`, 'success');
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
    }
    return;
  }

  if (action === 'filter-pack') {
    state.collectionFilter = actionButton.dataset.pack;
    renderShopBody();
    return;
  }

  if (action === 'view-collection') {
    state.shopTab = 'collection';
    state.collectionFilter = 'all';
    closeModal();
    renderShopBody();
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

  if (action === 'banner-close') {
    closeModal();
    return;
  }

  if (action === 'manage-banners' || action === 'banner-give' || action === 'banner-take') {
    const { id, username } = actionButton.dataset;
    const give = action === 'banner-give';
    const body = action === 'manage-banners' ? null : { action: give ? 'give' : 'take', slug: give ? $('#give-banner').value : actionButton.dataset.slug };
    try {
      const data = await api(`/mod/users/${id}/banners`, body ? { method: 'POST', body } : undefined);
      // A change to your own banners shows straight away.
      if (body && Number(id) === state.user.id) {
        applyMe(await api('/me'));
        renderShell();
      }
      showBannerManager(id, username, data);
      if (give) $('#give-banner').value = body.slug;
      if (body) toast(give ? 'Banner given.' : 'Banner taken away.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
    return;
  }

  if (action === 'balance-apply') {
    const id = actionButton.dataset.id;
    const input = $(`[data-balance-input][data-id="${id}"]`);
    const delta = Number(input && input.value);
    if (!Number.isInteger(delta) || delta === 0) {
      toast('Enter a whole, non-zero shard amount.', 'error');
      return;
    }
    actionButton.disabled = true;
    try {
      const data = await api(`/mod/users/${id}/balance`, { method: 'POST', body: { delta } });
      toast(`Balance updated to ◈ ${fmt(data.balance)}.`, 'success');
      if (Number(id) === state.user.id) {
        state.user.shards = data.balance;
        updateShards();
      }
      if (input) input.value = '';
      loadModTab();
    } catch (error) {
      toast(error.message, 'error');
      actionButton.disabled = false;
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

  if (action === 'casino-tab') {
    const nextGame = actionButton.dataset.game;
    // Tapping the open D.R tab must not restart a live run.
    if (nextGame === 'dawsy' && state.casinoGame === 'dawsy' && state.dawsy && !state.dawsy.over) return;
    stopCrashTicker();
    stopDawsy();
    state.casinoGame = nextGame;
    $$('[data-action="casino-tab"]').forEach((button) => {
      button.classList.toggle('active', button.dataset.game === state.casinoGame);
    });
    renderCasinoPanel();
    return;
  }

  if (action === 'dawsy-move') {
    dawsyMove(actionButton.dataset.dir);
    return;
  }

  if (action === 'dawsy-restart') {
    startDawsy();
    loadDawsyBoard();
    return;
  }

  if (action === 'mines-tile') {
    revealMine(Number(actionButton.dataset.tile));
    return;
  }

  if (action === 'mines-cashout') {
    cashoutMines();
    return;
  }

  if (action === 'mines-new') {
    state.mines = null;
    renderCasinoPanel();
    return;
  }

  if (action === 'crash-cashout') {
    cashoutCrash();
    return;
  }

  if (action === 'crash-new') {
    state.crash = null;
    renderCasinoPanel();
    return;
  }

  if (action === 'blackjack-hit') {
    blackjackMove('hit');
    return;
  }

  if (action === 'blackjack-stand') {
    blackjackMove('stand');
    return;
  }

  if (action === 'blackjack-new') {
    state.blackjack = null;
    state.bjShown = { player: [], dealer: [] };
    renderCasinoPanel();
    return;
  }

  if (action === 'ai-tab') {
    state.aiTab = ['forge', 'scenario'].includes(actionButton.dataset.tab) ? actionButton.dataset.tab : 'chat';
    $$('[data-action="ai-tab"]').forEach((button) => {
      button.classList.toggle('active', button.dataset.tab === state.aiTab);
    });
    renderAiBody();
    return;
  }

  if (action === 'ai-starter') {
    const input = $('#ai-input');
    if (input) input.value = actionButton.dataset.text || '';
    if (input) input.focus();
    return;
  }

  if (action === 'ai-clear') {
    state.aiLog = [];
    saveAiState();
    renderAiBody();
    return;
  }

  if (action === 'ai-stop') {
    if (state.aiAbort) state.aiAbort.abort();
    return;
  }

  if (action === 'ai-copy') {
    const target = document.getElementById(actionButton.dataset.copyId || '');
    if (target) copyText(target.textContent);
    return;
  }

  if (action === 'forge-copy') {
    copyText(state.forgeText);
    return;
  }

  if (action === 'forge-clear') {
    state.forgeText = '';
    state.openCharacter = null;
    saveAiState();
    renderAiBody();
    return;
  }

  if (action === 'scenario-save') {
    saveScenario();
    return;
  }

  if (action === 'scenario-play') {
    playScenario();
    return;
  }

  if (action === 'scenario-clear') {
    state.scenarioText = '';
    state.openScenario = null;
    saveAiState();
    renderAiBody();
    return;
  }

  if (action === 'char-save') {
    saveCharacter();
    return;
  }

  if (action === 'char-open') {
    openCharacter(Number(actionButton.dataset.id));
    return;
  }

  if (action === 'char-portrait') {
    makePortrait();
    return;
  }

  if (action === 'char-rename') {
    renameCharacter(Number(actionButton.dataset.id), actionButton.dataset.name);
    return;
  }

  if (action === 'char-delete') {
    deleteCharacter(Number(actionButton.dataset.id), actionButton.dataset.name);
    return;
  }
});

document.addEventListener('change', async (event) => {
  const modelSelect = event.target.closest('[data-ai-model]');
  if (modelSelect) {
    state.aiModel = modelSelect.value;
    saveAiState();
    return;
  }

  const characterSelect = event.target.closest('[data-ai-character]');
  if (characterSelect) {
    const id = Number(characterSelect.value);
    const item = id ? state.library.find((entry) => entry.id === id) : null;
    state.aiCharacter = item ? { id: item.id, name: item.name } : null;
    saveAiState();
    renderAiBody();
    if (item) toast(`Now chatting with ${item.name}.`, 'success');
    return;
  }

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

// Arrow keys and WASD move the baby in D.R.
document.addEventListener('keydown', (event) => {
  if (state.view !== 'casino' || state.casinoGame !== 'dawsy') return;
  const tag = (event.target && event.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (!state.dawsy || state.dawsy.over) return;
  const map = {
    ArrowUp: 'up',
    w: 'up',
    W: 'up',
    ArrowDown: 'down',
    s: 'down',
    S: 'down',
    ArrowLeft: 'left',
    a: 'left',
    A: 'left',
    ArrowRight: 'right',
    d: 'right',
    D: 'right',
  };
  const dir = map[event.key];
  if (!dir || !$('#dawsy-canvas')) return;
  event.preventDefault();
  dawsyMove(dir);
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
