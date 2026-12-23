'use strict';

// The Stream tab. Uses $, esc, api, openModal and state from app.js.

const STREAM_RECENT = 'aster-stream-recent';
const stream = { home: null, query: '', results: null, error: '', slide: 0, items: new Map(), films: [] };

// Public-domain and Creative Commons films, played by the Internet Archive.
const FREE_FILMS = [
  ['his_girl_friday', 'His Girl Friday', '1940 · Public domain'],
  ['house_on_haunted_hill_ipod', 'House on Haunted Hill', '1959 · Public domain'],
  ['TheLittleShopOfHorrors', 'The Little Shop of Horrors', '1960 · Public domain'],
  ['TheGeneral', 'The General', '1926 · Public domain'],
  ['BigBuckBunny_124', 'Big Buck Bunny', '2008 · CC BY, Blender Foundation'],
  ['Sintel', 'Sintel', '2010 · CC BY, Blender Foundation'],
];

function freeRow() {
  return `<section class="stream-section"><h3>Watch free</h3><div class="stream-row">${FREE_FILMS.map(
    ([id, name, meta]) => `<button class="stream-card" data-free="${id}">
      <span class="stream-art" style="background-image:url('https://archive.org/services/img/${id}')"></span>
      <span class="stream-name">${esc(name)}</span>
      <span class="stream-meta">${esc(meta)}</span>
    </button>`
  ).join('')}</div></section>`;
}

function freePlay(id) {
  const film = FREE_FILMS.find((f) => f[0] === id);
  if (!film) return;
  openModal(`<div class="modal wide" role="dialog" aria-modal="true" aria-label="${esc(film[1])}">
    <div class="modal-head"><h3>${esc(film[1])}</h3><button class="btn btn-sm btn-ghost" data-stream-close>Close</button></div>
    <div class="modal-body"><iframe class="stream-player" src="https://archive.org/embed/${id}" title="${esc(film[1])}" allow="fullscreen" allowfullscreen></iframe></div>
  </div>`);
}

// Results from the files in sources/.
function filmRow() {
  if (!stream.films.length) return '';
  return `<section class="stream-section"><h3>Watch here</h3><div class="stream-grid">${stream.films
    .map(
      (film, i) => `<button class="stream-card" data-film="${i}">
      <span class="stream-art" style="background-image:url('${esc(encodeURI(film.image || '').replaceAll("'", '%27'))}')"></span>
      <span class="stream-name">${esc(film.title)}</span>
      <span class="stream-meta">${esc([film.year, film.source].filter(Boolean).join(' · '))}</span>
    </button>`
    )
    .join('')}</div></section>`;
}

function filmPlay(film) {
  const player = film.video
    ? `<video class="stream-player" src="${esc(film.video)}" controls autoplay></video>`
    : `<iframe class="stream-player" src="${esc(film.embed)}" title="${esc(film.title)}" allow="fullscreen" allowfullscreen></iframe>`;
  openModal(`<div class="modal wide" role="dialog" aria-modal="true" aria-label="${esc(film.title)}">
    <div class="modal-head"><h3>${esc(film.title)}</h3><button class="btn btn-sm btn-ghost" data-stream-close>Close</button></div>
    <div class="modal-body">${player}</div>
  </div>`);
}

function streamRecent() {
  try {
    return JSON.parse(localStorage.getItem(STREAM_RECENT)) || [];
  } catch {
    return [];
  }
}

function streamCard(item) {
  const key = `${item.type}-${item.id}`;
  stream.items.set(key, item);
  return `<button class="stream-card" data-stream="${esc(key)}">
    <span class="stream-art" style="background-image:url('${esc(item.image)}')">${item.rating ? `<span class="stream-rating">★ ${esc(item.rating)}</span>` : ''}</span>
    <span class="stream-name">${esc(item.name)}</span>
    <span class="stream-meta">${esc(item.year)} · ${item.type === 'tv' ? 'Series' : 'Movie'}</span>
  </button>`;
}

function streamRow(title, items, grid) {
  if (!items.length) return '';
  return `<section class="stream-section"><h3>${esc(title)}</h3>
    <div class="${grid ? 'stream-grid' : 'stream-row'}">${items.map(streamCard).join('')}</div></section>`;
}

function streamHero() {
  const slides = stream.home.movies.slice(0, 5);
  if (!slides.length) return '';
  const item = slides[stream.slide % slides.length];
  const key = `${item.type}-${item.id}`;
  stream.items.set(key, item);
  return `<div class="stream-hero" style="background-image:linear-gradient(90deg,rgba(6,7,15,.95) 20%,rgba(6,7,15,.2) 70%),url('${esc(item.image)}')">
    <div class="stream-hero-text">
      <div class="stream-meta">${esc(item.year)} · Movie${item.rating ? ` · ★ ${esc(item.rating)}` : ''}</div>
      <h2>${esc(item.name)}</h2>
      <p>${esc(item.overview)}</p>
      <button class="btn btn-primary" data-stream="${esc(key)}">Where to watch</button>
    </div>
    <div class="stream-dots">${slides
      .map((_, i) => `<button class="${i === stream.slide % slides.length ? 'active' : ''}" data-stream-slide="${i}" aria-label="Slide ${i + 1}"></button>`)
      .join('')}</div>
  </div>`;
}

function streamBody() {
  const body = $('#stream-body');
  if (!body) return;
  if (stream.error) body.innerHTML = `<div class="music-note">${esc(stream.error)}</div>${filmRow()}${freeRow()}`;
  else if (stream.results) {
    body.innerHTML =
      filmRow() + streamRow(`Results for “${stream.query}”`, stream.results, true) ||
      '<div class="empty">No titles found.</div>';
  } else if (!stream.home) body.innerHTML = '<div class="empty">Loading titles…</div>';
  else {
    body.innerHTML =
      streamHero() +
      freeRow() +
      streamRow('Recently viewed', streamRecent()) +
      streamRow('Trending movies', stream.home.movies) +
      streamRow('Trending shows', stream.home.shows);
  }
}

async function streamLoad() {
  const query = stream.query;
  stream.error = '';
  stream.results = null;
  stream.films = [];
  streamBody();
  if (query) {
    api(`/stream/sources/search?q=${encodeURIComponent(query)}`)
      .then((data) => {
        if (query !== stream.query) return;
        stream.films = data.results;
        streamBody();
      })
      .catch(() => {});
  }
  try {
    if (query) {
      const data = await api(`/stream/search?q=${encodeURIComponent(query)}`);
      if (query !== stream.query) return;
      stream.results = data.results;
    } else if (!stream.home) {
      stream.home = await api('/stream/home');
    }
  } catch (error) {
    stream.error = error.message;
  }
  streamBody();
}

function renderStream() {
  $('#view').innerHTML = `
    <div class="view-head">
      <div>
        <div class="eyebrow">Stream</div>
        <h1>Movies and shows</h1>
        <p>Play free classics, or see which services carry a title.</p>
      </div>
    </div>
    <div class="scroll">
      <form class="music-search" id="stream-search">
        <input class="input" name="q" type="search" placeholder="Search movies and shows" value="${esc(stream.query)}" aria-label="Search movies and shows">
        <button class="btn btn-primary" type="submit">Search</button>
      </form>
      <div id="stream-body"></div>
      <p class="stream-credit">This product uses the TMDB API but is not endorsed or certified by TMDB. Availability data by JustWatch.</p>
    </div>`;
  $('#stream-search').addEventListener('submit', (event) => {
    event.preventDefault();
    stream.query = event.target.elements.q.value.trim();
    streamLoad();
  });
  streamLoad();
}

async function streamOpen(item) {
  const recent = [item, ...streamRecent().filter((r) => r.id !== item.id || r.type !== item.type)];
  localStorage.setItem(STREAM_RECENT, JSON.stringify(recent.slice(0, 8)));
  const show = (inner) =>
    openModal(`<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(item.name)}" data-stream-open="${esc(`${item.type}-${item.id}`)}">
      <div class="modal-head"><h3>${esc(item.name)}</h3><button class="btn btn-sm btn-ghost" data-stream-close>Close</button></div>
      <div class="modal-body"><p>${esc(item.overview)}</p>${inner}</div>
    </div>`);
  show('<div class="empty">Checking services…</div>');
  let inner;
  try {
    const data = await api(`/stream/${item.type}/${item.id}`);
    inner = data.groups.length
      ? data.groups.map(([label, names]) => `<p><b>${esc(label)}:</b> ${names.map(esc).join(', ')}</p>`).join('')
      : `<p>No services listed for ${esc(data.region)}.</p>`;
    // {title} in a provider link becomes the name of this movie or show.
    inner += data.providers
      .map((p) => `<p><a class="btn" href="${esc(p.url.replaceAll('{title}', encodeURIComponent(item.name)))}" target="_blank" rel="noopener noreferrer">Watch on ${esc(p.name)}</a></p>`)
      .join('');
    if (data.link.startsWith('https://')) {
      inner += `<p><a class="btn btn-primary" href="${esc(data.link)}" target="_blank" rel="noopener noreferrer">Open watch options</a></p>`;
    }
  } catch (error) {
    inner = `<div class="music-note">${esc(error.message)}</div>`;
  }
  // Skip if the window was closed or another title opened meanwhile.
  if (document.querySelector(`[data-stream-open="${item.type}-${item.id}"]`)) show(inner);
}

document.addEventListener('click', (event) => {
  if (event.target.closest('[data-stream-close]')) return closeModal();
  const free = event.target.closest('[data-free]');
  if (free) return freePlay(free.dataset.free);
  const film = event.target.closest('[data-film]');
  if (film) return filmPlay(stream.films[Number(film.dataset.film)]);
  const slide = event.target.closest('[data-stream-slide]');
  if (slide) {
    stream.slide = Number(slide.dataset.streamSlide);
    return streamBody();
  }
  const card = event.target.closest('[data-stream]');
  const item = card && stream.items.get(card.dataset.stream);
  if (item) streamOpen(item);
});
