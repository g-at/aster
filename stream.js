// Stream tab: what is trending, and which licensed services carry each title.
// Data comes from TMDB; availability comes from JustWatch through TMDB.
// The key stays on the server.

const searchSources = require('./sources');

const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';
const TTL = 1000 * 60 * 30;
const NO_KEY = 'The Stream tab needs a TMDB_API_KEY. Add it, then restart the server.';

const cache = new Map();

async function tmdb(pathname, params = {}) {
  const key = process.env.TMDB_API_KEY || '';
  const url = new URL(API + pathname);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const cacheKey = url.toString();
  const hit = cache.get(cacheKey);
  if (hit && hit.until > Date.now()) return hit.data;

  // TMDB hands out a short API key and a long read token. Either works.
  const headers = { accept: 'application/json' };
  if (key.startsWith('eyJ')) headers.authorization = `Bearer ${key}`;
  else url.searchParams.set('api_key', key);

  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`TMDB answered ${response.status}`);
  const data = await response.json();
  if (cache.size > 500) cache.clear();
  cache.set(cacheKey, { data, until: Date.now() + TTL });
  return data;
}

function titleJson(item, type) {
  const kind = type || item.media_type;
  return {
    id: item.id,
    type: kind,
    name: item.title || item.name || 'Untitled',
    year: String(item.release_date || item.first_air_date || '').slice(0, 4),
    rating: item.vote_average ? Number(item.vote_average).toFixed(1) : '',
    overview: item.overview || '',
    image: item.backdrop_path ? `${IMG}w780${item.backdrop_path}` : '',
  };
}

const usable = (item) => !item.adult && item.backdrop_path;

module.exports = function streamRoutes(app, requireAuth, listProviders) {
  const route = (path, handler) =>
    app.get(path, requireAuth, async (req, res) => {
      if (!process.env.TMDB_API_KEY) return res.status(503).json({ error: NO_KEY });
      try {
        await handler(req, res);
      } catch (error) {
        console.error('stream:', error.message);
        res.status(502).json({ error: 'The movie database did not answer. Try again.' });
      }
    });

  // Films that play on the site. Needs no TMDB key. Keep above /:type/:id.
  app.get('/api/stream/sources/search', requireAuth, async (req, res) => {
    const query = String(req.query.q || '').trim().slice(0, 100);
    res.json({ results: query ? await searchSources(query) : [] });
  });

  route('/api/stream/home', async (req, res) => {
    const [movies, shows] = await Promise.all([tmdb('/trending/movie/week'), tmdb('/trending/tv/week')]);
    res.json({
      movies: movies.results.filter(usable).map((item) => titleJson(item, 'movie')),
      shows: shows.results.filter(usable).map((item) => titleJson(item, 'tv')),
    });
  });

  route('/api/stream/search', async (req, res) => {
    const query = String(req.query.q || '').trim().slice(0, 100);
    if (!query) return res.json({ results: [] });
    const data = await tmdb('/search/multi', { query, include_adult: 'false' });
    const results = data.results
      .filter((item) => (item.media_type === 'movie' || item.media_type === 'tv') && usable(item))
      .map((item) => titleJson(item));
    res.json({ results });
  });

  route('/api/stream/:type/:id', async (req, res) => {
    const { type, id } = req.params;
    if (!['movie', 'tv'].includes(type) || !/^\d{1,10}$/.test(id)) {
      return res.status(404).json({ error: 'Not found.' });
    }
    const data = await tmdb(`/${type}/${id}/watch/providers`);
    const region = process.env.STREAM_REGION || 'US';
    const local = (data.results || {})[region] || {};
    const names = (list) => (list || []).map((p) => p.provider_name);
    res.json({
      region,
      link: local.link || '',
      providers: listProviders(),
      groups: [
        ['Subscription', names(local.flatrate)],
        ['Free', names([...(local.free || []), ...(local.ads || [])])],
        ['Rent', names(local.rent)],
        ['Buy', names(local.buy)],
      ].filter(([, list]) => list.length),
    });
  });
};
