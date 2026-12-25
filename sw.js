// Service worker расписания: приложение открывается с главного экрана даже без сети.
// HTML и файлы кабинета меняются вместе при установке сборки. Значки и шрифты
// берём из кэша. Офлайн-копией расписания (data/*.json) управляет сама страница.
const CACHE = "shell-v114-4f7df170d8aa";
const cabinetHash = "4f7df170d8aade8ade1b36594cb91e2e13db2254356a9ef59ed1b0b145a67636";
async function checkCabinet(response) {
  if (!response.ok || response.redirected || response.status === 206) throw new Error("Кабинет недоступен");
  const buffer = await response.clone().arrayBuffer();
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  const hash = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  if (hash !== cabinetHash) throw new Error("Файл кабинета от другой сборки");
  return response;
}
const core = new Set(["./", "cabinet.css", "cabinet.js"]);
let cacheTask;
function shellCache() {
  if (!cacheTask) cacheTask = caches.open(CACHE).catch(() => { cacheTask = null; return null; });
  return cacheTask;
}
const ICONS = ["icon-192", "icon-512", "maskable-512", "apple-touch-icon", "favicon-64"];
const SHELL = [
  "./",
  "fonts/fonts.css",
  "fonts/onest-cyrillic.woff2", "fonts/onest-latin.woff2",
  "cabinet.css",
  "cabinet.js",
  "telegram-web-app.js",   // копия скрипта Telegram (v1.8.6): запуск в Telegram не ждёт telegram.org
  "icons/badge-96.png",
  ...["", "-light", "-dark"].flatMap((s) => [`manifest${s}.webmanifest`, ...ICONS.map((n) => `icons/${n}${s}.png`)]),
];
const appURL = new URL("./", self.registration.scope);
const shellPaths = new Set(SHELL.map((path) => new URL(path, appURL).pathname));
const appIndex = new URL("index.html", appURL).pathname;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await shellCache();
    if (!cache) throw new Error("Нет доступа к кэшу приложения");
    // Старая версия продолжает работать при сбое загрузки обязательных файлов.
    const requests = [...core].map(path => new Request(new URL(path, appURL), {cache:"reload"}));
    const files = await Promise.all(requests.map(request => fetch(request)));
    const build = CACHE.split("-").pop();
    if (files.some(r => !r.ok || r.redirected || r.status === 206) ||
        files.slice(1).some(r => /text\/html/i.test(r.headers.get("content-type") || "")) ||
        !(await files[0].clone().text()).includes(`name="app-ver" content="${build}"`))
      throw new Error("Сборка ещё не полностью доступна");
    await checkCabinet(files[2]);
    await Promise.all(files.map((file,i) => cache.put(requests[i], file)));
    const optional = SHELL.filter(path => !core.has(path));
    async function worker() {
      while (optional.length) {
        const path = optional.shift();
        try { await cache.add(new Request(new URL(path, appURL), {cache:"reload"})); }
        catch { /* Можно получить при первом обращении */ }
      }
    }
    await Promise.all(Array.from({length:4}, worker));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("shell-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || req.headers.has("Range")) return;
  const url = new URL(req.url);
  if (url.origin !== appURL.origin || req.headers.has("Authorization")) return;
  const page = req.mode === "navigate";
  if (page ? url.pathname !== appURL.pathname && url.pathname !== appIndex : !shellPaths.has(url.pathname)) return;
  // Одна запись для значка или шрифта независимо от параметров ссылки.
  const cabinet = url.pathname === appURL.pathname + "cabinet.js";
  if (cabinet && url.search && url.searchParams.get("v") !== cabinetHash.slice(0,12)) return;
  const key = page ? appURL.href : (cabinet || /[.](woff2|png)$/i.test(url.pathname)) ? url.origin + url.pathname : req;
  // Регистрируем время жизни задачи синхронно. Ответ при промахе не ждёт записи на диск.
  const task = resolveShell(req, key, page);
  event.respondWith(task.then(t => t.response));
  event.waitUntil(task.then(t => t.saved).catch(() => {}));
});

const refreshing = new Map();
// После успешной проверки не запрашиваем стили и манифест заново
// при каждом возврате. У новой сборки собственный кэш.
const verifiedAt = new Map();
async function resolveShell(req, key, page) {
  const cache = await shellCache();
  const hit = cache && await cache.match(key).catch(() => null);
  const url = new URL(req.url);
  // HTML и кабинет обновляются согласованно при установке sw.js.
  // Во время обычного запуска повторные запросы этих файлов не нужны.
  if (hit && (page || core.has(url.pathname.slice(appURL.pathname.length)) || /[.](woff2|png)$/i.test(url.pathname)))
    return { response: hit };
  if (hit && (self.navigator.onLine === false || Date.now() - (verifiedAt.get(req.url) || 0) < 60000))
    return { response: hit };
  if (hit && refreshing.has(req.url)) return { response: hit, saved: refreshing.get(req.url) };
  const network = fetch(req, { cache: "no-cache" }).then(response => {
    if (url.pathname === appURL.pathname + "cabinet.js") return checkCabinet(response);
    if (page && response.ok) return response.clone().text().then(html => {
      if (!html.includes(`name="app-ver" content="${CACHE.split("-").pop()}"`))
        throw new Error("Страница от другой сборки");
      return response;
    });
    return response;
  });
  const saved = network.then(async response => {
    if (!cache || !response.ok || response.status === 206 || response.redirected) return;
    if (page && !response.headers.get("content-type")?.includes("text/html")) return;
    const tag = response.headers.get("etag");
    if (!(tag && hit && tag === hit.headers.get("etag")))
      await cache.put(key, hit ? response : response.clone());
    if (!page && !url.search) verifiedAt.set(req.url, Date.now());
  }).catch(() => {});
  if (hit) {
    refreshing.set(req.url, saved);
    saved.finally(() => refreshing.delete(req.url));
  }
  return { response: hit || network.catch(() => Response.error()), saved };
}

// ---------- push-уведомления от бота (ярлык на экране «Домой») ----------
// Число на иконке: сколько изменений в расписании пришло, пока приложение не открывали.
async function badgeGet() {
  try { const r = await (await caches.open("badge")).match("n"); return r ? +(await r.text()) || 0 : 0; } catch (e) { return 0; }
}
async function badgeSet(n) {
  try { await (await caches.open("badge")).put("n", new Response(String(n))); } catch (e) { /* не страшно */ }
  try { if (n > 0 && self.navigator.setAppBadge) await self.navigator.setAppBadge(n); else if (self.navigator.clearAppBadge) await self.navigator.clearAppBadge(); } catch (e) { /* не поддерживается */ }
}
let badgeQueue = Promise.resolve();
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { title: "Расписание", body: event.data ? event.data.text() : "" }; }
  const title = d.title || "Расписание";
  // Короткий текст готовит бот. tag: напоминание о той же паре или новая сводка заменяют старое уведомление,
  // а не копятся стопкой. badge — белый силуэт для строки состояния Android.
  const opts = {
    body: d.body || "", tag: d.tag || d.kind || "info", renotify: true, lang: "ru", dir: "ltr",
    icon: "icons/icon-192.png", badge: "icons/badge-96.png",
    timestamp: d.ts || Date.now(),
    vibrate: d.kind === "remind" || d.kind === "changes" ? [70, 50, 70] : [40],
    data: { url: d.url || "./" },
  };
  event.waitUntil((async () => {
    if (d.kind === "changes") {
      badgeQueue = badgeQueue.catch(() => {}).then(async () => badgeSet((await badgeGet()) + 1));
      await badgeQueue;
    }
    await self.registration.showNotification(title, opts);
  })());
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "./", self.registration.scope).href;
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope)) {
        try { c.postMessage({ type: "open", url }); } catch (e) { /* старый браузер */ }
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});
