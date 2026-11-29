// 定時報告アプリ: ページ本体を端末に保存して、Wi-Fiが無くても開けるようにする
// (GitHub Pagesは同じドメインを複数のアプリで共有するため、キャッシュ名は定時報告アプリ専用にしてある)
const PREFIX = "teiji-offline-";
const CACHE = PREFIX + "v1";
self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.add("./").catch(() => {})));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // GAS(別ドメイン)の通信には触らない
  if (req.mode !== "navigate" && !/\.(html|js|css|json)$/.test(url.pathname)) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })
      .catch(() =>
        caches.open(CACHE).then((c) => c.match(req, { ignoreSearch: true }).then((r) => r || c.match("./", { ignoreSearch: true })))
      )
  );
});
