import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { cabinetEvents, checkRelay, sendToBot } from './notify.mjs';
import { collectCabinet, loadParser, openPortal, SessionExpired, signInToPortal, SignInFailed } from './portal.mjs';
import { openStore } from './state.mjs';

const snapshotPath = '/cabinet/v1/snapshot';
const loginPath = '/cabinet/v1/login';
const refreshPath = '/cabinet/v1/refresh';
const notifyPath = '/cabinet/v1/notify';
// Ручное обновление (свайп) — каждый раз сразу на сайт вуза; параллельно для одного подключения идёт только одно.
// Защита от «дёрганья»: если обновление началось меньше 30 секунд назад, данные и так свежие — второе не запускаем
// (иначе частые свайпы давали бы десятки запросов к сайту вуза, а с ним и риск блокировки адреса сервера).
export const manualRefreshInterval = 0;   // ручное обновление — каждый раз (так решил владелец); параллельно — одно
// Причина сбоя для журнала: класс, код и текст ошибки. Раньше вход и обновление падали молча («не удалось…»),
// и понять по журналу, что сломалось — сайт, ключ шифрования или разбор страницы, — было нельзя.
// Логин и пароль в текст не попадают: если вдруг встретятся — вырезаем.
export function reason(error, secrets = []) {
  let text = `${error?.name || 'Error'}${error?.code ? ` [${error.code}]` : ''}: ${String(error?.message ?? error).replace(/\s+/g, ' ')}`;
  for (const secret of secrets) if (secret && secret.length > 2) text = text.split(secret).join('…');
  return text.slice(0, 400);
}
const bearer = request => /^Bearer (\S+)$/.exec(request.headers.authorization || '')?.[1] || '';
// Как часто обновлять кабинет каждого подключения: обычно раз в 3 дня,
// в декабре и январе (зимняя сессия) — каждые 4 часа, чтобы новые оценки приходили сразу
export const refreshInterval = 3 * 24 * 60 * 60 * 1000;
export const sessionRefreshInterval = 4 * 60 * 60 * 1000;
const sessionMonths = new Set([11, 0]);   // декабрь, январь
export function refreshIntervalAt(time) {
  const month = new Date(time + 4 * 60 * 60 * 1000).getUTCMonth();   // по самарскому времени (UTC+4)
  return sessionMonths.has(month) ? sessionRefreshInterval : refreshInterval;
}
const dueCheckInterval = 5 * 60 * 1000;
// Сайт вуза не ответил (или ответил не всё) — не ждём 3 дня, а пробуем снова: через 15 минут, 30, час, 2 часа…
// но не реже обычного срока. Счётчик неудач подряд хранится в сессии и сбрасывается после удачного обновления.
export const retryDelays = [15, 30, 60, 120, 240].map(minutes => minutes * 60 * 1000);
export function retryDelay(failures, time) {
  const normal = refreshIntervalAt(time);
  // повторы кончились (раздел сломан надолго, например вуз поменял страницу) — дальше обычный срок,
  // а не каждые 4 часа бесконечно
  if (failures > retryDelays.length) return normal;
  return Math.min(normal, retryDelays[Math.max(failures, 1) - 1]);
}

async function readJson(request, limit = 4096) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) { request.resume(); return null; }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; }
}

async function readCredentials(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8192) { request.resume(); return null; }
    chunks.push(chunk);
  }
  try {
    const { login, password } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const username = typeof login === 'string' ? login.trim() : '';
    if (!username || username.length > 256 || typeof password !== 'string' || !password || password.length > 1024) return null;
    return { login: username, password };
  } catch { return null; }
}

// Попытки входа. Вуз может заблокировать адрес сервера, если с него много раз вводят неверный пароль, поэтому:
// • не больше 2 входов одновременно и не два входа одного логина сразу;
// • 5 неверных паролей для одного логина за 15 минут — этот логин ждёт 15 минут;
// • 10 неверных паролей по всем логинам за 15 минут — вход для всех на паузе 15 минут;
// • не больше 30 попыток входа всего за 5 минут.
// Удачный вход неудачи этого логина обнуляет. Логины в памяти — только хешем.
export const signInLimits = { window: 15 * 60 * 1000, perLogin: 5, total: 10, burstWindow: 5 * 60 * 1000, burst: 30, parallel: 2 };
export function signInLimiter(now = Date.now, limits = signInLimits) {
  const failures = new Map();   // логин (хеш) → времена неудач
  let all = [];                 // времена неудач всех логинов
  let tries = [];               // времена всех попыток
  const active = new Set();
  const recent = (list, window) => list.filter(time => now() - time < window);
  const wait = (list, limit, window) => (list.length >= limit ? list[list.length - limit] + window - now() : 0);
  return login => {
    const id = createHash('sha256').update(login.toLowerCase()).digest('hex');
    all = recent(all, limits.window);
    tries = recent(tries, limits.burstWindow);
    for (const [key, history] of failures) {
      const activeFailures = recent(history, limits.window);
      if (activeFailures.length) failures.set(key, activeFailures); else failures.delete(key);
    }
    const mine = failures.get(id) || [];
    const retryAfter = Math.max(wait(mine, limits.perLogin, limits.window), wait(all, limits.total, limits.window), wait(tries, limits.burst, limits.burstWindow));
    if (retryAfter > 0) return { blocked: true, retryAfter: Math.ceil(retryAfter / 1000) };
    if (active.size >= limits.parallel || active.has(id)) return { blocked: true, retryAfter: 5 };
    tries.push(now());
    active.add(id);
    return {
      blocked: false,
      // ok — пароль подошёл; false — неверный пароль; null — сайт вуза не ответил (не считаем)
      done(ok) {
        active.delete(id);
        if (ok === true) failures.delete(id);
        if (ok === false) { failures.set(id, [...(failures.get(id) || []), now()]); all.push(now()); }
      },
    };
  };
}

export function makeApi(store, allowedOrigins, { signIn, onConnected = () => {}, onRefresh, now = Date.now, limits = signInLimits } = {}) {
  const loginSlot = signInLimiter(now, limits);
  const refreshing = new Set();
  return createServer({ requestTimeout: 25000, headersTimeout: 10000 }, async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Vary', 'Origin');
    function send(status, body) {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(body));
    }
    const isLogin = request.url === loginPath;
    const isRefresh = request.url === refreshPath;
    const isNotify = request.url === notifyPath;
    const isPost = isLogin || isRefresh || isNotify;
    if (!isPost && request.url !== snapshotPath) return send(404, { error: 'not_found' });
    const origin = request.headers.origin;
    if ((isPost || origin) && !allowedOrigins.has(origin)) return send(403, { error: 'forbidden_origin' });
    if (origin) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Access-Control-Expose-Headers', 'ETag');
    }
    if (request.method === 'OPTIONS' && origin) {
      response.writeHead(204, { 'Access-Control-Allow-Methods': isPost ? 'POST, OPTIONS' : 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match' });
      return response.end();
    }
    if (request.method !== (isPost ? 'POST' : 'GET')) return send(405, { error: 'method_not_allowed' });
    if (isNotify) {
      // Приложение сообщает, куда слать уведомления о кабинете: {label, relay} или {label: ""} — не слать
      try {
        const account = await store.findByKey(bearer(request));
        if (!account) return send(401, { error: 'invalid_key' });
        const body = await readJson(request);
        if (!body || typeof body.label !== 'string') return send(400, { error: 'bad_request' });
        if (!body.label) {
          if (!await store.setNotify(account.id, null)) return send(401, { error: 'invalid_key' });
          return send(200, { notify: false });
        }
        const relay = checkRelay(body.relay);
        if (!/^[0-9a-f]{64}$/.test(body.label) || !relay) return send(400, { error: 'bad_request' });
        if (!await store.setNotify(account.id, { label: body.label, relay })) return send(401, { error: 'invalid_key' });
        return send(200, { notify: true });
      } catch (error) {
        return send(500, { error: 'unavailable' });
      }
    }
    if (isRefresh) {
      if (!onRefresh) return send(503, { error: 'unavailable' });
      try {
        const account = await store.findByKey(bearer(request));
        if (!account) return send(401, { error: 'invalid_key' });
        const { browserState, snapshot } = await store.session(account);
        if (!browserState || snapshot.status === 'expired') return send(409, { error: 'expired' });
        // Ответ сразу; приложение ждёт новую копию через /snapshot (в ней изменится syncedAt)
        if (refreshing.has(account.id)) return send(202, { status: 'queued' });
        refreshing.add(account.id);
        Promise.resolve().then(() => onRefresh(account)).catch(() => {}).finally(() => refreshing.delete(account.id));
        return send(202, { status: 'queued' });
      } catch (error) {
        return send(500, { error: 'unavailable' });
      }
    }
    if (isLogin) {
      if (!signIn) return send(503, { error: 'portal_unavailable' });
      let credentialsSeen = null;
      try {
        const key = bearer(request);
        const old = key ? await store.findByKey(key) : null;
        if (key && !old) return send(401, { error: 'invalid_key' });
        const credentials = await readCredentials(request);
        credentialsSeen = credentials && { login: credentials.login, password: credentials.password };
        if (!credentials) return send(400, { error: 'bad_request' });
        const slot = loginSlot(credentials.login);
        if (slot.blocked) { credentials.password = ''; return send(429, { error: 'rate_limited', retryAfter: slot.retryAfter }); }
        let outcome = null;
        try {
          let signedIn;
          try { signedIn = await signIn(credentials); }
          catch (error) { if (error instanceof SignInFailed && error.code === 'invalid_credentials') outcome = false; throw error; }
          outcome = true;
          const { identity, browserState } = signedIn;
          if (old && old.identity !== identity) return send(409, { error: 'different_account' });
          let connection;
          if (old) {
            await store.reconnect(old.id, identity, browserState);
            connection = { id: old.id, key };
          } else connection = await store.create(identity, browserState);
          const current = await store.find(connection.id);
          const { snapshot } = await store.session(current);
          onConnected(connection.id);
          return send(200, { key: connection.key, snapshot });
        } finally {
          credentials.password = '';
          slot.done(outcome);
          // пароль в замыкании для журнала не держим дольше запроса
          setImmediate(() => { if (credentialsSeen) credentialsSeen.password = ''; });
        }
      } catch (error) {
        const code = error instanceof SignInFailed ? error.code : 'portal_unavailable';
        const status = { invalid_credentials: 401, interaction_required: 422, rate_limited: 429 }[code] || 503;
        if (code !== 'invalid_credentials') console.error(`Вход не удался (${code}): ${reason(error, [credentialsSeen?.login, credentialsSeen?.password])}`);
        return send(status, { error: code });
      }
    }
    try {
      const key = bearer(request);
      const account = await store.findByKey(key);
      if (!account) return send(401, { error: 'invalid_key' });
      const { snapshot } = await store.session(account);
      const current = await store.findByKey(key);
      if (!current || current.generation !== account.generation) return send(401, { error: 'invalid_key' });
      // Приложение спрашивает снимок раз в минуту, пока открыт кабинет. Метка копии (ETag) — хеш её содержимого:
      // не изменилась — 304 без тела. Метка зависит и от подключения, чтобы не совпадать у разных студентов.
      const body = JSON.stringify(snapshot);
      const etag = `"${createHash('sha256').update(account.id).update('\0').update(body).digest('base64url').slice(0, 27)}"`;
      response.setHeader('ETag', etag);
      const known = String(request.headers['if-none-match'] || '').split(',').map(value => value.trim().replace(/^W\//, ''));
      if (known.includes(etag)) { response.writeHead(304); return response.end(); }
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return response.end(body);
    } catch (error) {
      return send(500, { error: 'unavailable' });
    }
  });
}

export async function dueAccounts(store, accounts, now = Date.now()) {
  const due = [];
  for (const account of accounts ?? await store.accounts()) {
    if (!account || account.disabled) continue;
    const { browserState, snapshot, lastAttemptAt, failures = 0 } = await store.session(account);
    if (!browserState || snapshot.status === 'expired') continue;
    const previous = Date.parse(lastAttemptAt ?? (snapshot.status === 'pending' ? null : snapshot.syncedAt));
    const failed = failures > 0 && (snapshot.status === 'error' || snapshot.status === 'partial');
    const interval = failed ? retryDelay(failures, now) : refreshIntervalAt(now);
    if (!Number.isFinite(previous) || now - previous >= interval) due.push(account);
  }
  return due;
}

// portal — настройки клиента портала (в тестах — адрес макета); по умолчанию настоящий сайт вуза
export async function syncAll(store, portal = {}, accounts, now = Date.now, { notify = sendToBot } = {}) {
  for (const account of accounts ?? await store.accounts()) {
    const session = await store.session(account);
    const { browserState, snapshot } = session;
    if (!browserState || snapshot.status === 'expired') continue;
    const lastAttemptAt = new Date(now()).toISOString();
    if (!await store.saveSession(account, { ...session, lastAttemptAt })) continue;
    const client = openPortal({ ...portal, cookies: browserState.cookies });
    try {
      const { sections, unavailable } = await collectCabinet(client, account.identity, { me: browserState.me, previous: session.snapshot?.sections, now: now(),
        onError: (key, error) => console.error(`Раздел «${key}» не прочитался: ${reason(error)}`) });
      // Сайт обновляет cookie сессии при каждом входе по «Запомнить меня» — сохраняем свежие
      const saved = await store.saveSession(account, {
        browserState: { ...browserState, cookies: client.cookies(), origins: [] },
        lastAttemptAt,
        // часть разделов не прочиталась — это тоже неудача: повторим скоро; всё прочиталось — счётчик сброшен
        ...(unavailable.length ? { failures: (session.failures || 0) + 1 } : {}),
        snapshot: {
          version: 1, status: unavailable.length ? 'partial' : 'ready', syncedAt: new Date().toISOString(),
          sections: { ...snapshot.sections, ...sections }, unavailable,
        },
      });
      if (!saved) continue;
      // Уведомление относится только к успешно записанной актуальной сессии.
      const events = snapshot.sections ? cabinetEvents(snapshot.sections, sections) : [];
      if (events.length) {
        try {
          const current = await store.find(account.id);
          if (current?.generation === account.generation && !current.disabled && current.notify) {
            if ((await notify(current.notify, events)) === false) console.error('Не удалось отправить уведомление о кабинете.');
          }
        } catch { console.error('Не удалось отправить уведомление о кабинете.'); }
      }
    } catch (error) {
      const expired = error instanceof SessionExpired;
      await store.saveSession(account, {
        browserState: expired ? null : { ...browserState, cookies: client.cookies(), origins: [] },
        lastAttemptAt,
        ...(expired ? {} : { failures: (session.failures || 0) + 1 }),
        snapshot: { ...snapshot, status: expired ? 'expired' : 'error' },
      });
      if (!expired) console.error(`Не удалось обновить один из кабинетов: ${reason(error)}. Последняя версия данных сохранена.`);
      else console.log('Вход в кабинет вуза у одного из подключений истёк — нужен новый вход в приложении.');
    }
  }
}

export function scheduleSync(run, interval, onError = () => {}) {
  let timer, cancelled = false;
  async function cycle() {
    try { await run(); }
    catch (error) { onError(error); }
    finally { if (!cancelled) timer = setTimeout(cycle, interval); }
  }
  cycle();
  return () => { cancelled = true; clearTimeout(timer); };
}

async function serve(store) {
  // Разбор страниц вуза нужен при каждом входе и обновлении. Без библиотеки служба раньше запускалась
  // «успешно», а падала только при входе общим «не удалось войти». Теперь — сразу и с понятной причиной.
  try {
    const { parseHTML } = await loadParser();
    if (!parseHTML('<form><input name="login"></form>').document.querySelector('input[name="login"]')) throw new Error('разбор HTML вернул пустую страницу');
  } catch (error) {
    throw new Error(`Не загружается библиотека разбора страниц linkedom (${reason(error)}). Выполните npm install --omit=dev в папке сервера от имени пользователя службы и проверьте права на node_modules.`);
  }
  const origins = new Set((process.env.CABINET_PWA_ORIGIN || '').split(',').map(value => value.trim()).filter(Boolean));
  if (!origins.size || [...origins].some(origin => {
    const url = new URL(origin);
    return url.origin !== origin || (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  })) throw new Error('Укажи CABINET_PWA_ORIGIN без пути, например https://example.github.io');
  const port = Number(process.env.CABINET_PORT || 8776);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Некорректный CABINET_PORT');
  let syncQueue = Promise.resolve();
  const queueSync = (run) => {
    const execution = syncQueue.then(run);
    syncQueue = execution.catch(() => {});
    return execution;
  };
  const syncDue = async (accounts) => {
    const due = await dueAccounts(store, accounts);
    if (due.length) await syncAll(store, {}, due);
  };
  const api = makeApi(store, origins, {
    signIn: credentials => signInToPortal(credentials),
    onConnected: id => {
      queueSync(async () => syncDue([await store.find(id)]))
        .catch(error => console.error(`Не удалось запустить синхронизацию подключённого кабинета: ${reason(error)}`));
    },
    onRefresh: account => queueSync(() => syncAll(store, {}, [account]))
      .catch(error => console.error(`Не удалось обновить кабинет по запросу: ${reason(error)}`)),
  });
  api.listen(port, '127.0.0.1');
  const cancel = scheduleSync(() => queueSync(() => syncDue()), dueCheckInterval,
    error => console.error(`Цикл синхронизации временно недоступен: ${reason(error)}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { cancel(); api.close(); });
  console.log(`Кабинет принимает запросы на 127.0.0.1:${port}`);
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  const [command, id] = process.argv.slice(2);
  try {
    const store = await openStore();
    if (command === 'serve') await serve(store);
    else if (command === 'disable' && id) await store.disable(id);
    else throw new Error('Команды: serve, disable <идентификатор>');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
