// 대장 아파트 서비스 워커
// 1) 웹 푸시 알림  2) 홈 화면 아이콘으로 열 때 빨리 뜨도록 큰 데이터 파일을 폰에 저장해 둬요
//    · /data/* (주소에 ?v= 버전이 붙어 바뀌면 새로 받음)·글꼴: 저장본 먼저
//    · 첫 화면(HTML): 네트워크 먼저, 3초 안에 안 오면 저장본
//    · /api/ 는 손대지 않아요
const CV = "dj-v1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CV) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("fetch", (e) => {
  const r = e.request; if (r.method !== "GET") return;
  const u = new URL(r.url);
  if (u.origin === self.location.origin && u.pathname.startsWith("/api/")) return;
  const font = /fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if ((u.origin === self.location.origin && u.pathname.startsWith("/data/")) || font) {
    e.respondWith((async () => {
      const c = await caches.open(CV), hit = await c.match(r);
      if (hit) return hit;
      const res = await fetch(r);
      if (res.ok || res.type === "opaque") {
        c.put(r, res.clone()).catch(() => {});
        // 같은 파일의 옛 버전(?v= 다른 것)은 지워요
        if (!font) c.keys().then((ks) => ks.forEach((k) => { const ku = new URL(k.url); if (ku.pathname === u.pathname && ku.search !== u.search) c.delete(k); })).catch(() => {});
      }
      return res;
    })());
    return;
  }
  if (r.mode === "navigate" && u.origin === self.location.origin) {
    e.respondWith((async () => {
      const c = await caches.open(CV);
      const net = fetch(r).then((res) => { if (res.ok) c.put("/", res.clone()).catch(() => {}); return res; });
      const timer = new Promise((ok) => setTimeout(ok, 3000));
      try {
        const first = await Promise.race([net, timer.then(() => null)]);
        if (first) return first;
        return (await c.match("/")) || await net;
      } catch (_) { return (await c.match("/")) || Response.error(); }
    })());
  }
});
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (_) { m = { t: "대장 아파트", b: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(m.t || "대장 아파트", { body: m.b || "", icon: "/icon-192.png?v=2", badge: "/icon-192.png?v=2", data: { u: m.u || "/" }, tag: m.u || "dj" }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const u = new URL((e.notification.data && e.notification.data.u) || "/", self.location.origin).href;
  e.waitUntil((async () => {
    const L = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of L) if (new URL(c.url).origin === self.location.origin) { await c.focus(); try { await c.navigate(u); } catch (_) {} return; }
    await self.clients.openWindow(u);
  })());
});
