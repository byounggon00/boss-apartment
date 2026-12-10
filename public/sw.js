// 대장 아파트 서비스 워커: 웹 푸시 알림만 다뤄요 (화면 캐시는 하지 않아요)
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (_) { m = { t: "대장 아파트", b: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(m.t || "대장 아파트", { body: m.b || "", icon: "/icon-192.png", badge: "/icon-192.png", data: { u: m.u || "/" }, tag: m.u || "dj" }));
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
