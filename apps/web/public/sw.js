/* Shows Koliseum's alerts when the app is closed, and opens the right page on a tap. */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let alert = {};
  try { alert = event.data.json(); } catch { /* A phone wants something shown either way. */ }
  event.waitUntil(self.registration.showNotification(alert.title ?? "Koliseum", {
    body: alert.body ?? "Something new in Koliseum",
    icon: "/icon-192.png",
    // The same alert again takes the old one's place, and pops up again. Without a tag, renotify is refused.
    tag: alert.id ?? "koliseum",
    renotify: true,
    data: { url: `/alerts/open?id=${encodeURIComponent(alert.id ?? "")}` },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data.url, self.location.origin).href;
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window" });
    try {
      if (!open) throw new Error("no window");
      await open.navigate(url);
      await open.focus();
    } catch {
      await self.clients.openWindow(url);
    }
  })());
});
