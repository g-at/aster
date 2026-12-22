// Build entry for public/vendor/superlog.js. The bundle is plain script so
// index.html can load it without a bundler at run time.
export { init, captureException, setUser } from '@superlog/browser';
