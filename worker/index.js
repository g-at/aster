// The published site serves the Aster front end from public/.
//
// The full app is an Express server with a SQLite file (see server.js and
// db.js). That server does not run on Workers, so the API routes answer with a
// clear message instead of an HTML page. Point the front end at a running
// Aster server to use chat, the casino and the rest.

const API_DOWN = {
  error: 'The Aster server is not running on this site. Sign in and chat need the Node server.',
};

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
      return new Response(JSON.stringify(API_DOWN), { status: 503, headers });
    }

    return env.ASSETS.fetch(request);
  },
};
