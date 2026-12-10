// Single source of truth for the app version (DD.MM.YYYY.HHMM) and release number.
// Loaded by both the page and the service worker, so changing it here
// also makes the browser install a fresh service worker and cache.
(function (g) {
  g.IT = g.IT || {};
  g.IT.RELEASE = 'v1.27';
  g.IT.VERSION = '10.12.2026.1935';
})(self);
