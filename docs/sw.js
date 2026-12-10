// Service worker: makes the app open instantly and work offline.
// Network-first (always revalidated) so a new push shows up the next time the
// app opens, falling back to the cached copy when there's no signal.
importScripts('js/config.js');

var CACHE = 'intervaltimer-' + self.IT.VERSION;
var ASSETS = [
  './', 'index.html', 'manifest.json', 'css/style.css',
  'js/config.js', 'js/model.js', 'js/store.js', 'js/ui.js', 'js/audio.js', 'js/voice.js',
  'js/library.js', 'js/builder.js', 'js/native.js', 'js/pro.js', 'js/player.js', 'js/app.js',
  'voices/female/finish.mp3', 'voices/female/getready.mp3', 'voices/female/half.mp3', 'voices/female/n1.mp3', 'voices/female/n2.mp3', 'voices/female/n3.mp3', 'voices/female/reset.mp3', 'voices/female/rest.mp3', 'voices/female/work.mp3', 'voices/male/finish.mp3', 'voices/male/getready.mp3', 'voices/male/half.mp3', 'voices/male/n1.mp3', 'voices/male/n2.mp3', 'voices/male/n3.mp3', 'voices/male/reset.mp3', 'voices/male/rest.mp3', 'voices/male/work.mp3',
  'voices/drill/finish.mp3', 'voices/drill/getready.mp3', 'voices/drill/half.mp3', 'voices/drill/n1.mp3', 'voices/drill/n2.mp3', 'voices/drill/n3.mp3', 'voices/drill/reset.mp3', 'voices/drill/rest.mp3', 'voices/drill/work.mp3', 'voices/hype/finish.mp3', 'voices/hype/getready.mp3', 'voices/hype/half.mp3', 'voices/hype/n1.mp3', 'voices/hype/n2.mp3', 'voices/hype/n3.mp3', 'voices/hype/reset.mp3', 'voices/hype/rest.mp3', 'voices/hype/work.mp3', 'voices/calm/finish.mp3', 'voices/calm/getready.mp3', 'voices/calm/half.mp3', 'voices/calm/n1.mp3', 'voices/calm/n2.mp3', 'voices/calm/n3.mp3', 'voices/calm/reset.mp3', 'voices/calm/rest.mp3', 'voices/calm/work.mp3', 'voices/cheeky/finish.mp3', 'voices/cheeky/getready.mp3', 'voices/cheeky/half.mp3', 'voices/cheeky/n1.mp3', 'voices/cheeky/n2.mp3', 'voices/cheeky/n3.mp3', 'voices/cheeky/reset.mp3', 'voices/cheeky/rest.mp3', 'voices/cheeky/work.mp3',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return Promise.all(ASSETS.map(function (u) {
        return fetch(new Request(u, { cache: 'reload' })).then(function (r) { if (r.ok) return c.put(u, r); });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k.indexOf('intervaltimer-') === 0 && k !== CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(networkFirst(req));
});

function networkFirst(req) {
  return new Promise(function (resolve) {
    var settled = false;
    var timer = setTimeout(function () { fromCache(); }, 3000);
    function fromCache() {
      caches.match(req, { ignoreSearch: true }).then(function (hit) {
        if (hit && !settled) { settled = true; resolve(hit); }
      });
    }
    fetch(req, { cache: 'no-cache' }).then(function (res) {
      clearTimeout(timer);
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      if (!settled) { settled = true; resolve(res); }
    }).catch(function () {
      clearTimeout(timer);
      caches.match(req, { ignoreSearch: true }).then(function (hit) {
        if (!settled) { settled = true; resolve(hit || Response.error()); }
      });
    });
  });
}
