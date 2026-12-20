const CACHE = "aykut-cekici-v20";
const SHELL = ["./","./index.html","./manifest.json","./icons/icon-192.png","./icons/icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.hostname.includes("firebaseio.com")) return; // canlı veri her zaman ağdan
  if (url.pathname.startsWith("/api/")) return; // sunucu cevapları (kişisel veri) asla önbelleğe alınmaz
  e.respondWith(
    fetch(req).then(res => {
      if (res && (res.ok || res.type === "opaque")) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy));
      }
      return res;
    }).catch(() => caches.match(req).then(r => r || caches.match("./index.html")))
  );
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "./";
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    for (const c of list) { if ("focus" in c) return c.focus(); }
    return clients.openWindow(url);
  }));
});
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data.json(); } catch (x) { d = { title: "Aykut Oto Çekici", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    // Uygulama önde ve odakta ise uygulama içi uyarı zaten çalışır
    list.forEach(c => c.postMessage({ type: "push", tag: d.tag }));
    if (d.tag !== "test" && list.some(c => c.visibilityState === "visible" && c.focused)) return;
    return self.registration.showNotification(d.title || "Aykut Oto Çekici", {
      body: d.body || "", tag: d.tag || "aykut", icon: "icons/icon-192.png", badge: "icons/icon-192.png",
      vibrate: [300, 120, 300, 120, 500], requireInteraction: true, renotify: true, data: { url: d.url || "./" }
    });
  }));
});
