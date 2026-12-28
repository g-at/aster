// The published site serves the Aster front end from public/ and sends the
// app's own paths to the Aster Node server on Railway. Accounts, chat, shards,
// characters and pictures all come from that server, so the site works from
// this address while the server runs on Railway with its /data disk.

const UPSTREAM = 'https://astercalculator.up.railway.app';
const SERVER_PATHS = ['/api', '/portraits', '/pictures'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const onServer = SERVER_PATHS.some((path) => url.pathname === path || url.pathname.startsWith(`${path}/`));

    if (onServer) {
      const target = new URL(url.pathname + url.search, UPSTREAM);
      const headers = new Headers(request.headers);
      const method = request.method;
      try {
        return await fetch(target, {
          method,
          headers,
          body: method === 'GET' || method === 'HEAD' ? undefined : request.body,
        });
      } catch {
        const body = JSON.stringify({ error: 'The Aster server is not answering right now. Try again in a minute.' });
        return new Response(body, {
          status: 503,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
    }

    return env.ASSETS.fetch(request);
  },
};
