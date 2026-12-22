// Browser errors, page loads and traces for Aster, sent to Superlog.
// The browser key arrives from /api/telemetry/config at run time, so this
// file holds no key and the page works when the server has none.
(function () {
  fetch('/api/telemetry/config')
    .then(function (response) {
      return response.ok ? response.json() : null;
    })
    .then(function (config) {
      if (!config || !config.ingestKey || !window.Superlog) return;
      window.Superlog.init({
        service: 'aster-web',
        ingestKey: config.ingestKey,
        endpoint: 'https://superlog.sh/api/ingest',
        environment: config.environment || 'development',
      });
    })
    .catch(function () {
      // Telemetry must never break the page.
    });
})();
