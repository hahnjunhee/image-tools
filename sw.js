const prefix = 'image-tools-';
const version = prefix + 'v1.1.0-rc2';
const shell = ['index.html', 'style.css', 'app.js', 'engine.js', 'zip.js',
  ...['index','policy','bytes','exif','xmp','iptc','jpeg','png','webp','model','select','audit'].map(n=>'meta/'+n+'.js'), 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
const scope = self.registration.scope;
self.addEventListener('install', event => {
  event.waitUntil((async()=>{try{const cache=await caches.open(version);await cache.addAll(shell.map(path=>new Request(new URL(path,scope),{cache:'reload'})));}catch(error){await caches.delete(version);throw error;}})());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== version) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  const relative = request.mode === 'navigate' ? 'index.html' : request.url.slice(scope.length);
  if (!shell.includes(relative)) return;
  event.respondWith((async () => {
    const cache = await caches.open(version);
    return (await cache.match(new URL(relative, scope))) || fetch(request);
  })());
});

self.addEventListener('message',event=>{if(event.data?.type==='ACTIVATE_UPDATE')event.waitUntil(self.skipWaiting());});
