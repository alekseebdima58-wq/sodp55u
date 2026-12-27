import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium, webkit } from 'playwright';
import { createMockPortal } from './mock-portal.mjs';
import { cabinetEvents, checkRelay, sendToBot } from './notify.mjs';
import { collectCabinet, mergeGroup, openPortal, readTables, SessionExpired, signInToPortal, SignInFailed } from './portal.mjs';
import { dueAccounts, makeApi, manualRefreshInterval, refreshInterval, refreshIntervalAt, retryDelay, retryDelays, scheduleSync, signInLimiter, syncAll } from './server.mjs';
import { openStore } from './state.mjs';

const indexFile = fileURLToPath(new URL('../', import.meta.url));
const launchBrowser = () => process.env.CABINET_WEBKIT ? webkit.launch() : chromium.launch({ executablePath: process.env.CABINET_CHROMIUM_PATH || undefined });
const students = () => ({
  alice: { name: 'А', book: 'TEST-А' },
  bob: { name: 'Б', book: 'TEST-Б' },
  verification: { name: 'В', book: 'TEST-В' },
});

// CABINET_PARSER=chromium — разбирать страницы в Chromium вместо linkedom.
// Для сверки: функции чтения не должны зависеть от того, чем разобран HTML.
function chromiumExtract(browser) {
  let page, chain = Promise.resolve();
  return (html, read, args) => {
    const run = chain.then(async () => {
      page ??= await browser.newContext().then(async context => {
        await context.route('**/*', route => route.abort());
        return context.newPage();
      });
      await page.setContent(html, { waitUntil: 'domcontentloaded' });
      return page.evaluate(([source, value]) => (0, eval)(`(${source})`)(document, value), [read.toString(), args]);
    });
    chain = run.catch(() => {});
    return run;
  };
}
const parser = browser => process.env.CABINET_PARSER === 'chromium' ? { extract: chromiumExtract(browser) } : {};

async function signInError(promise) {
  try { await promise; } catch (error) { assert(error instanceof SignInFailed, error); return error.code; }
  assert.fail('Вход должен был завершиться ошибкой');
}


async function address(server) {
  await new Promise((done, fail) => server.listen(0, '127.0.0.1', done).once('error', fail));
  return `http://127.0.0.1:${server.address().port}`;
}

async function waitFor(check, milliseconds = 12000) {
  const deadline = Date.now() + milliseconds;
  do {
    const result = await check();
    if (result) return result;
    await delay(40);
  } while (Date.now() < deadline);
  assert.fail('Не дождались результата фоновой синхронизации');
}
function staticApp(directory) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  return createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const file = resolve(directory, path === '/' ? 'index.html' : `.${path}`);
    if (!file.startsWith(directory + sep)) { response.writeHead(404).end(); return; }
    try {
      const contents = await readFile(file);
      response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' }).end(contents);
    } catch (error) { response.writeHead(404).end(); }
  });
}
async function enterCredentials(page, login, password) {
  await page.getByLabel('Логин', { exact: true }).fill(login);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  const [reply] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/cabinet/v1/login' && response.request().method() === 'POST'),
    page.getByRole('button', { name: 'Войти', exact: true }).click(),
  ]);
  return reply;
}
async function savedKey(page) {
  await page.waitForFunction(() => !!localStorage.getItem('student-cabinet-connection'));
  return page.evaluate(() => JSON.parse(localStorage.getItem('student-cabinet-connection')).key);
}

async function saveMockup(browser, appUrl, directory) {
  await mkdir(directory, { recursive: true });
  const columns = ['Дисциплина', 'Форма контроля', 'Дата', 'Результат'];
  const snapshot = {
    version: 1, status: 'ready', syncedAt: '2026-11-19T05:42:00Z',
    sections: { grades: [
      { title: '3 семестр', columns, rows: [
        ['Рельсовые цепи', 'Экзамен', '18.11.2026', 'Отлично'],
        ['Электрические машины', 'Экзамен', '16.11.2026', 'Хорошо'],
        ['Теория передачи сигналов', 'Зачёт', '14.11.2026', 'Зачтено'],
      ] },
      { title: '2 семестр', columns, rows: [
        ['Электротехника', 'Экзамен', '25.06.2026', 'Отлично'],
        ['Математика', 'Экзамен', '20.06.2026', 'Хорошо'],
      ] },
    ],
    orders: [{ columns: ['Дата', 'Номер приказа', 'Название', 'Содержание'], rows: [
      ['03.09.2026', '104-У', 'О переводе на следующий курс', 'Перевод на второй курс с 1 сентября.'],
      ['21.08.2025', '182-У', 'О зачислении', 'Зачисление на очную форму обучения.'],
    ] }],
    plan: [{ columns: ['Индекс', 'Дисциплина', 'Часы', 'Период', 'Вид контроля'], rows: [
      ['Б1.О.12', 'Рельсовые цепи', '108', '3 семестр', 'Экзамен'],
      ['Б1.О.13', 'Электрические машины', '144', '3 семестр', 'Экзамен'],
      ['Б1.В.04', 'Теория передачи сигналов', '72', '3 семестр', 'Зачёт'],
      ['Б1.О.15', 'Метрология и стандартизация', '72', '4 семестр', 'Зачёт'],
    ] }],
    trajectory: [
      { title: '2026/2027 (зимний)', columns: ['Дисциплина', 'Контроль, нагрузка и статус'], rows: [
        ['Рельсовые цепи', 'Экзамен · 108 ч. · 3 з. е.'],
        ['Теория передачи сигналов', 'Зачёт · 72 ч. · 2 з. е.'],
        ['Статус семестра', 'Обучение продолжается'],
      ] },
      { title: '2025/2026 (летний)', columns: ['Дисциплина', 'Контроль, нагрузка и статус'], rows: [
        ['Электротехника', 'Экзамен · 108 ч. · 3 з. е.'],
        ['Статус семестра', 'Курс полностью пройден'],
      ] },
    ],
    profile: [{ columns: ['Поле', 'Значение'], rows: [
      ['Имя', 'Иван Соколов'], ['Группа', 'СОДП-00у'], ['Курс', '2'],
      ['Направление подготовки', 'Системы обеспечения движения поездов'], ['Форма обучения', 'Очная'],
    ] }],
    group: [{ columns: ['ФИО'], rows: [
      ['Алексеева Анна Игоревна'], ['Белов Максим Олегович'], ['Данилова Софья Павловна'],
      ['Ковалёв Артём Денисович'], ['Соколов Иван Сергеевич'], ['Федорова Полина Андреевна'],
    ] }],
    },
  };
  for (const colorScheme of ['dark', 'light']) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme });
    try {
      let expired = false;
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== appUrl) return route.abort();
        if (url.pathname === '/cabinet-config.json') return route.fulfill({ json: { server: appUrl } });
        if (url.pathname === '/cabinet/v1/login') {
          const key = `sc_00000000-0000-0000-0000-000000000000.${'a'.repeat(43)}`;
          return route.fulfill({ json: { key, snapshot } });
        }
        if (url.pathname === '/cabinet/v1/snapshot') {
          return route.fulfill({ json: expired ? { ...snapshot, status: 'expired' } : snapshot });
        }
        return route.continue();
      });
      const page = await context.newPage();
      const capture = filename => page.screenshot({ path: join(directory, `${filename}.png`), animations: 'disabled' });
      const open = async id => { await page.locator(`.cabinet .item[data-page="${id}"]`).click(); await page.waitForTimeout(500); };
      const back = async () => { await page.getByRole('button', { name: 'Назад' }).click(); await page.locator('.cab-card').waitFor(); };
      await page.goto(`${appUrl}/?now=2026-11-19T09:42`);
      await page.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.getByRole('heading', { name: 'Вход в личный кабинет', exact: true }).waitFor();
      if (colorScheme === 'dark') await capture('cabinet-connect');
      await enterCredentials(page, 'demo', 'fictional-password');
      await page.locator('.cab-card').getByText('Иван Соколов', { exact: true }).waitFor();
      await page.locator('.cab-card').getByText('СОДП-00у · 2 курс', { exact: true }).waitFor();
      await capture(`cabinet-${colorScheme}`);
      if (colorScheme === 'dark') {
        for (const [id, filename, sample] of [
          ['grades', 'cabinet-grades', 'Рельсовые цепи'],
          ['orders', 'cabinet-orders', 'О переводе на следующий курс'],
          ['plan', 'cabinet-plan', 'Метрология и стандартизация'],
          ['trajectory', 'cabinet-trajectory', /^Идёт сейчас(?: ·|$)/],
          ['group', 'cabinet-group', 'Данилова Софья Павловна'],
        ]) {
          await open(id);
          if (id === 'plan') await page.locator('[data-cab="plansem"][data-arg="4"]').click();
          await page.getByText(sample, { exact: true }).first().waitFor();
          await capture(filename);
          await back();
        }
        await page.locator('.cab-card').click();
        await page.getByText('Системы обеспечения движения поездов', { exact: true }).waitFor();
        await capture('cabinet-profile');
        await back();
        expired = true;
        await page.evaluate(() => window.studentCabinet.reload());
        await page.getByText(/Вход в кабинет вуза истёк/).waitFor();
        await capture('cabinet-expired');
        await page.locator('[data-cab="relogin"]').click();
        await capture('cabinet-reauth');
      }
    } finally { await context.close(); }
  }
}

test('обновление раз в 3 дня и сохранение срока после перезапуска', async t => {
  const path = await mkdtemp(join(tmpdir(), 'sodp55u-refresh-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = await openStore(path);
  const browserState = { cookies: [], origins: [] };
  const { id } = await store.create('student', browserState);
  const account = await store.find(id);
  const syncedAt = '2026-11-01T08:00:00Z';
  const now = Date.parse(syncedAt);
  const interval = refreshInterval;
  assert.deepEqual(await dueAccounts(store, undefined, now), [account]);

  const snapshot = { version: 1, status: 'ready', syncedAt, sections: {} };
  await store.saveSession(account, { browserState, snapshot });
  assert.deepEqual(await dueAccounts(store, undefined, now + interval - 1), []);
  assert.deepEqual(await dueAccounts(store, undefined, now + interval), [account]);

  const lastAttemptAt = new Date(now + interval).toISOString();
  await store.saveSession(account, { browserState, snapshot: { ...snapshot, status: 'error' }, lastAttemptAt });
  const restarted = await openStore(path);
  assert.deepEqual(await dueAccounts(restarted, undefined, now + interval * 2 - 1), []);
  assert.deepEqual(await dueAccounts(restarted, undefined, now + interval * 2), [account]);

  await restarted.saveSession(account, { browserState: null, snapshot: { ...snapshot, status: 'expired' }, lastAttemptAt });
  assert.deepEqual(await dueAccounts(restarted, undefined, now + interval * 2), []);
  await restarted.reconnect(id, 'student', browserState);
  assert.deepEqual((await dueAccounts(restarted, undefined, now + interval)).map(item => item.id), [id]);
});

test('в декабре и январе обновление каждые 4 часа', async t => {
  const hours = h => h * 60 * 60 * 1000;
  assert.equal(refreshIntervalAt(Date.parse('2026-11-30T19:59:00Z')), refreshInterval, '30 ноября, 23:59 по Самаре — обычный режим');
  assert.equal(refreshIntervalAt(Date.parse('2026-11-30T20:00:00Z')), hours(4), '1 декабря, 00:00 по Самаре — сессия');
  assert.equal(refreshIntervalAt(Date.parse('2027-01-31T19:59:00Z')), hours(4));
  assert.equal(refreshIntervalAt(Date.parse('2027-01-31T20:00:00Z')), refreshInterval, '1 февраля — снова раз в 3 дня');

  const path = await mkdtemp(join(tmpdir(), 'sodp55u-session-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = await openStore(path);
  const { id } = await store.create('student', { cookies: [], origins: [] });
  const account = await store.find(id);
  const syncedAt = '2026-12-10T06:00:00Z';
  await store.saveSession(account, { browserState: { cookies: [], origins: [] }, snapshot: { version: 1, status: 'ready', syncedAt, sections: {} } });
  assert.deepEqual(await dueAccounts(store, undefined, Date.parse(syncedAt) + hours(4) - 1), []);
  assert.deepEqual(await dueAccounts(store, undefined, Date.parse(syncedAt) + hours(4)), [account]);
});

test('сайт вуза не ответил — повтор через 15 минут, 30, час… но не реже обычного', async t => {
  const minutes = m => m * 60 * 1000;
  assert.equal(retryDelay(1, Date.parse('2026-11-05T10:00:00Z')), minutes(15));
  assert.equal(retryDelay(3, Date.parse('2026-11-05T10:00:00Z')), minutes(60));
  assert.equal(retryDelay(5, Date.parse('2026-11-05T10:00:00Z')), minutes(240));
  assert.equal(retryDelay(9, Date.parse('2026-11-05T10:00:00Z')), refreshInterval, 'повторы кончились — обычный срок');
  assert.equal(retryDelay(9, Date.parse('2026-12-05T10:00:00Z')), minutes(240), 'в сессию тоже не чаще обычных 4 часов');

  const path = await mkdtemp(join(tmpdir(), 'sodp55u-retry-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = await openStore(path);
  const browserState = { cookies: [], origins: [] };
  const { id } = await store.create('student', browserState);
  const account = await store.find(id);
  const start = Date.parse('2026-11-05T10:00:00Z');
  await store.saveSession(account, { browserState, snapshot: { version: 1, status: 'ready', syncedAt: new Date(start).toISOString(), sections: {} } });
  // сайт недоступен (закрытый порт): первая неудача
  const down = { origin: 'http://127.0.0.1:9', timeout: 2000 };
  let clock = start + refreshInterval;
  await syncAll(store, down, [account], () => clock);
  let session = await store.session(account);
  assert.equal(session.snapshot.status, 'error');
  assert.equal(session.failures, 1);
  assert.deepEqual(await dueAccounts(store, undefined, clock + minutes(15) - 1), [], 'раньше 15 минут — ждём');
  assert.deepEqual(await dueAccounts(store, undefined, clock + minutes(15)), [account], 'через 15 минут — снова');
  // вторая неудача подряд — ждём 30 минут
  clock += minutes(15);
  await syncAll(store, down, [account], () => clock);
  assert.equal((await store.session(account)).failures, 2);
  assert.deepEqual(await dueAccounts(store, undefined, clock + minutes(30) - 1), []);
  assert.deepEqual(await dueAccounts(store, undefined, clock + minutes(30)), [account]);
  // вход истёк — повторять нечего, ждём нового входа
  session = await store.session(account);
  await store.saveSession(account, { ...session, browserState: null, snapshot: { ...session.snapshot, status: 'expired' } });
  assert.deepEqual(await dueAccounts(store, undefined, clock + minutes(60)), []);
});

test('вход: неверный пароль 5 раз — логин ждёт 15 минут, 10 раз по всем — пауза для всех', () => {
  let clock = Date.parse('2026-11-05T10:00:00Z');
  const limit = signInLimiter(() => clock);
  const attempt = (login, ok) => { const slot = limit(login); if (slot.blocked) return slot; slot.done(ok); return slot; };
  for (let i = 0; i < 5; i++) assert.equal(attempt('alice', false).blocked, false);
  const blocked = attempt('alice', false);
  assert.equal(blocked.blocked, true, 'шестая попытка alice — отказ');
  assert(blocked.retryAfter > 0 && blocked.retryAfter <= 15 * 60);
  assert.equal(attempt('ALICE', false).blocked, true, 'логин без учёта регистра');
  assert.equal(attempt('bob', true).blocked, false, 'другого логина не касается');
  clock += 15 * 60 * 1000;
  assert.equal(attempt('alice', true).blocked, false, 'через 15 минут — снова можно');
  // удачный вход обнуляет неудачи; ошибки сайта вуза (null) не считаются
  for (let i = 0; i < 4; i++) attempt('alice', false);
  attempt('alice', true);
  for (let i = 0; i < 20; i++) assert.equal(attempt('carol', null).blocked, false);
  // много неверных паролей по разным логинам — пауза для всех, чтобы вуз не заблокировал сервер
  clock += 15 * 60 * 1000;
  for (let i = 0; i < 10; i++) assert.equal(attempt(`user${i}`, false).blocked, false);
  assert.equal(attempt('dave', true).blocked, true);
  // одновременно: не больше двух входов и не два входа одного логина
  clock += 15 * 60 * 1000;
  const one = limit('erin'), two = limit('frank');
  assert.equal(limit('erin').blocked, true);
  assert.equal(limit('gina').blocked, true);
  one.done(true); two.done(true);
  assert.equal(limit('gina').blocked, false);
});

test('портал: вход с «Запомнить меня», разделы, траектория через Livewire, истечение сессии', { timeout: 60000 }, async t => {
  const browser = process.env.CABINET_PARSER === 'chromium' ? await launchBrowser() : null;
  const portal = createMockPortal({ students: students(), marks: { А: 'Отлично', Б: 'Хорошо' } });
  t.after(async () => { await portal.close(); await browser?.close(); });
  const options = { origin: await portal.listen(), ...parser(browser) };

  assert.equal(await signInError(signInToPortal({ login: 'alice', password: 'неверный' }, options)), 'invalid_credentials');
  assert.equal(await signInError(signInToPortal({ login: 'verification', password: 'fictional-verification' }, options)), 'interaction_required');
  portal.state.captcha = true;
  assert.equal(await signInError(signInToPortal({ login: 'alice', password: 'fictional-alice' }, options)), 'interaction_required');
  portal.state.captcha = false;
  await assert.rejects(signInToPortal({ login: 'alice', password: 'x' }, { origin: 'http://example.com' }), SignInFailed);

  const { identity, browserState } = await signInToPortal({ login: 'alice', password: 'fictional-alice' }, options);
  const sent = portal.logins.at(-1);
  assert.equal(sent.remember, 'on', 'вход отправляет «Запомнить меня»');
  assert.deepEqual(sent.fields.sort(), ['_token', 'login', 'password', 'remember']);
  assert(browserState.cookies.some(cookie => cookie.name.startsWith('remember_web_')), 'сайт выдал cookie «Запомнить меня»');
  assert(!JSON.stringify(browserState).includes('fictional-alice'));

  const client = openPortal({ ...options, cookies: browserState.cookies });
  const { sections, unavailable } = await collectCabinet(client, identity);
  assert.deepEqual(unavailable, []);
  assert.deepEqual(sections.grades.map(section => section.title), ['1 семестр', '2 семестр', '3 семестр', '4 семестр']);
  assert.deepEqual(sections.grades.map(s => [s.course, s.term]), [[1,1], [1,2], [2,1], [2,2]]);
  assert.deepEqual(sections.grades[0].columns, ['Дисциплина', 'Форма контроля', 'Часы', 'Зач. ед.', 'Дата', 'Результат', 'Преподаватель']);
  assert.equal(sections.grades[2].rows[0][0], 'Дисциплина А 3', 'первый семестр второго курса');
  // «Моя группа»: таблица + сведения из окна сайта по каждому (openGroupMateModal / openGroupMateCaptainModal)
  const group = sections.group[0];
  const cell = (who, column) => group.rows.find(row => row[0] === who)?.[group.columns.indexOf(column)];
  assert.deepEqual(group.rows.map(row => row[0]), ['Участник А', 'Сосед А', 'Староста А'], 'староста — из своего окна');
  assert.equal(cell('Участник А', 'День рождения'), '01.01', 'дата из таблицы');
  assert.equal(cell('Сосед А', 'День рождения'), '15.03.2004', 'дата — из окна, если человек её не скрыл');
  assert.equal(cell('Участник А', 'Телефон'), '+7 900 000-00-01');
  assert.equal(cell('Сосед А', 'Телефон'), '', '«-» на сайте — пусто');
  assert.equal(cell('Участник А', 'Направление подготовки'), '23.05.05 Автоматика и телемеханика');
  assert.equal(cell('Староста А', 'Староста'), 'да');
  assert.equal(cell('Участник А', 'Это вы'), 'да', 'себя узнаём по личному номеру');
  assert.equal(cell('Сосед А', 'Это вы'), '');
  assert(!group.columns.includes('Тема ВКР'), 'пустые столбцы не держим');
  assert.deepEqual(sections.profile[0].rows, [['Имя', 'Студент А'], ['Курс', '2'], ['Направление подготовки', 'Тестовая программа А']]);
  assert.deepEqual(sections.plan[0].rows, [['Б1.О.1', 'План А', '72', '1', 'Зачёт']]);
  // Сессия: из трёх месяцев «Расписание → Список» — только консультации, экзамены и зачёты, без лекций
  assert.deepEqual(sections.session[0].columns, ['Дата', 'Время', 'Дисциплина', 'Вид', 'Аудитория', 'Преподаватель']);
  assert.equal(sections.session[0].rows.length, 9);
  assert(sections.session[0].rows.every(row => /Консультация|Экзамен|Зачет|Защита/.test(row[3])), 'лекции в сессию не попадают');
  assert.equal(sections.session[0].rows.filter(row => row[3] === 'Защита отчета').length, 3, 'событие, отмеченное фильтром сайта «Экзамены», — в сессии, хоть по названию его не узнать');
  assert.deepEqual(sections.session[0].rows[1].slice(1), ['08:30–12:00', sections.session[0].rows[1][2], sections.session[0].rows[1][3], 'ауд. 1206 · Корпус 1', 'Тарасов Е. М.']);
  assert.equal(new Set(sections.session[0].rows.map(row => row[0].slice(3))).size, 3, 'три разных месяца');
  assert.deepEqual(sections.trajectory.map(section => section.title), ['2025/2026 (зимний)', '2025/2026 (летний)', '2026/2027 (зимний)']);
  // Все дисциплины семестра, а не только первая: на сайте они идут плоским списком с разделителями
  const semester = (n, status) => [['Предмет А ' + n, 'Зачёт · 72 ч. / 2 з.е'], ['Второй предмет А ' + n, 'Экзамен · 108 ч. / 3 з.е'], ['Статус семестра', status]];
  assert.deepEqual(sections.trajectory.map(section => section.rows), [
    semester(0, 'Курс полностью пройден'), semester(1, 'Курс полностью пройден'), semester(2, 'Обучение продолжается'),
  ]);
  // Цепочка как в DevTools: selectSemester → select-semester → четыре события одним запросом
  assert.deepEqual(portal.livewireCalls.filter(call => call.name.startsWith('trajectory')).slice(0, 6).map(call => `${call.name}:${call.method || call.event}`), [
    'trajectory-semesters:selectSemester', 'trajectory:select-semester',
    'trajectory-semester-disciplines:set-semester-key', 'trajectory-semester-disciplines:set-semester',
    'trajectory-semester-disciplines:set-controll-action-types', 'trajectory-semester-disciplines:set-selected-year',
  ]);

  // Сайт ответил 419 на окна одногруппников (устаревшая страница): раздел «группа» остаётся таблицей,
  // а подключение НЕ считается истёкшим — раньше любой 419 Livewire сбрасывал вход целиком
  portal.failLivewire('dashboard.group-mates-section');
  const stale = await collectCabinet(openPortal({ ...options, cookies: client.cookies() }), identity);
  assert.deepEqual(stale.sections.group[0].rows.map(row => row[0]), ['Участник А', 'Сосед А']);
  portal.failLivewire('dashboard.group-mates-section', false);

  // Сведения об одногруппниках не чаще раза в 3 дня: в следующее обновление берутся из прошлой копии, окна не открываются
  assert(sections.group[0].detailsAt, 'время запроса сведений сохранено');
  const opened = () => portal.livewireCalls.filter(call => call.name === 'dashboard.group-mates-section').length;
  const before = opened();
  const t0 = Date.parse(sections.group[0].detailsAt);
  const cached = await collectCabinet(openPortal({ ...options, cookies: client.cookies() }), identity, { previous: sections, now: t0 + 60 * 60 * 1000 });
  assert.equal(opened(), before, 'окна одногруппников не запрашивались');
  assert.deepEqual(cached.sections.group[0].rows, sections.group[0].rows, 'сведения на месте');
  const expired = await collectCabinet(openPortal({ ...options, cookies: client.cookies() }), identity, { previous: sections, now: t0 + 4 * 24 * 60 * 60 * 1000 });
  assert(opened() > before, 'через 3 дня — запросили заново');
  assert.equal(expired.sections.group[0].rows.length, sections.group[0].rows.length);

  // Прошло больше двух часов: сессия истекла, сайт пускает по «Запомнить меня» и выдаёт новую сессию
  portal.expireSessions();
  const later = openPortal({ ...options, cookies: client.cookies() });
  const again = await collectCabinet(later, identity);
  assert.deepEqual(again.unavailable, []);
  const session = cookies => cookies.find(cookie => cookie.name === 'licnyi_kabinet_studenta_session')?.value;
  assert.notEqual(session(later.cookies()), session(client.cookies()), 'после входа по «Запомнить меня» сохраняем новую сессию');
  // Начали с сохранённого семестра, а не с текущего — траектория всё равно в порядке вкладок
  assert.deepEqual(again.sections.trajectory, sections.trajectory);

  // Студент вышел на сайте вуза — «Запомнить меня» сброшен на всех устройствах
  portal.signOutEverywhere('alice');
  portal.expireSessions();
  await assert.rejects(collectCabinet(openPortal({ ...options, cookies: later.cookies() }), identity), SessionExpired);
});

test('зачётка: скрытые панели без обработчика на кнопке и с вложенными x-data', async t => {
  const browser = process.env.CABINET_PARSER === 'chromium' ? await launchBrowser() : null;
  t.after(() => browser?.close());
  const portal = openPortal(parser(browser));
  const table = '<table><thead><tr><th>Дисциплина</th><th>Результат</th></tr></thead>' +
    '<tbody><tr><td>Тестовая дисциплина</td><td>Зачтено</td></tr></tbody></table>';
  const terms = `<h3>1 семестр</h3><div>${table}</div><h3>2 семестр</h3><div>${table}</div>`;
  const parse = html => portal.extract(`<!doctype html><html><body>${html}</body></html>`, readTables,
    { expected: ['Дисциплина', 'Результат'], semester: true });
  const result = await parse(`<div x-data="{activeTab:'2-course'}">
    <nav><button>2 курс</button><button>1 курс</button></nav>
    <div x-data="{}"><div x-show="activeTab === '2-course'">${terms}</div></div>
    <div x-show="('1-course' == activeTab)" hidden>${terms}</div></div>`);
  assert.deepEqual(result.sections.map(s => [s.course, s.term]), [[2,1], [2,2], [1,1], [1,2]]);
  // Две вкладки, три таблицы, 27 x-show. Прежняя проверка ошибочно
  // отклоняла второй семестр первого курса как повтор всей панели.
  const panel = (course, term) => `<div x-show="activeTab === '${course}-course'">
    <div>${term} семестр</div><div>${table}</div></div>`;
  const split = await parse(`<nav><button @click="activeTab = '2-course'">2 курс</button>
    <button @click="activeTab = '1-course'">1 курс</button></nav>
    ${'<span x-show="open"></span>'.repeat(24)}${panel(2, 1)}${panel(1, 1)}${panel(1, 2)}`);
  assert.deepEqual(split.sections.map(s => [s.course, s.term, s.title]),
    [[2, 1, '3 семестр'], [1, 1, '1 семестр'], [1, 2, '2 семестр']]);
  assert.equal(split.sections.flatMap(s => s.rows).length, 3);
  const siblings = await parse(`<div x-show="activeTab == '2-course'">1 семестр</div>
    <div x-show="activeTab == '2-course'">${table}</div>`);
  assert.equal(siblings.sections[0].title, '3 семестр');
  await assert.rejects(parse(panel(1, 1) + panel(1, 1)), /BOOK3-DUPLICATE/);
  const custom = await parse(`<a x-on:click.stop="current = 'opaque'; close()">2 курс</a>
    <section x-show="current == 'opaque'">${terms}</section>`);
  assert.equal(custom.sections[0].course, 2);
  const aria = await parse(`<button aria-controls="alpha">Курс 2</button><div id="alpha">${terms}</div>`);
  assert.equal(aria.sections[1].title, '4 семестр');
  const numeric = await parse(`<button @click="activeTab = 0">2 курс</button><div x-show="activeTab === 0">${terms}</div>`);
  assert.equal(numeric.sections[0].course, 2);
  for (const bad of [`<button @click="activeTab = '1-course'">2 курс</button><div x-show="activeTab == '1-course'">${terms}</div>`,
    `<div x-show="activeTab == '2-course'">${terms}</div><div x-show="activeTab == '2-course'">${terms}</div>`,
    `<section>${terms}</section>`, `<h3>1 семестр</h3><div x-show="activeTab == '2-course'">${table}</div>`]) {
    await assert.rejects(parse(bad), err => /BOOK3-[A-Z]+-\d+-\d+-\d+-\d+/.test(err.message) && !err.message.includes('Тестовая дисциплина'));
  }
});

test('обновление свайпом: каждый раз сразу на сайт вуза, одновременно — одно', { timeout: 60000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sodp55u-refresh-now-'));
  const browser = process.env.CABINET_PARSER === 'chromium' ? await launchBrowser() : null;
  const marks = { А: 'Отлично', Б: 'Хорошо' };
  const portal = createMockPortal({ students: students(), marks });
  const pwa = 'https://pwa.example';
  let clock = Date.parse('2026-11-05T10:00:00Z'), api;
  t.after(async () => { await portal.close(); await browser?.close(); await new Promise(done => api?.close(done)); await rm(dir, { recursive: true, force: true }); });
  const options = { origin: await portal.listen(), ...parser(browser) };
  const store = await openStore(dir);
  const synced = [];
  let hold = null;
  api = makeApi(store, new Set([pwa]), {
    signIn: credentials => signInToPortal(credentials, options),
    onRefresh: async account => { if (hold) await hold; await syncAll(store, options, [account], () => clock); synced.push(account.id); },
    now: () => clock,
  });
  const apiUrl = await address(api);
  const call = (path, init = {}) => fetch(`${apiUrl}/cabinet/v1/${path}`, { ...init, headers: { Origin: pwa, ...init.headers } });
  const login = await call('login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'alice', password: 'fictional-alice' }) });
  assert.equal(login.status, 200);
  const { key } = await login.json();
  const auth = { Authorization: `Bearer ${key}` };
  const snapshot = async () => (await call('snapshot', { headers: auth })).json();

  assert.equal((await call('refresh', { method: 'POST' })).status, 401, 'без ключа нельзя');
  assert.equal((await fetch(`${apiUrl}/cabinet/v1/refresh`, { method: 'POST', headers: { ...auth, Origin: 'https://other.invalid' } })).status, 403);
  assert.equal((await call('refresh', { headers: auth })).status, 405, 'только POST');

  const first = await call('refresh', { method: 'POST', headers: auth });
  assert.equal(first.status, 202);
  await waitFor(() => synced.length === 1);
  assert.equal((await snapshot()).sections.grades[0].rows[0][5], 'Отлично');

  // Сразу же ещё раз — тоже идём на сайт, новая оценка приходит сразу
  marks.А = 'Хорошо';
  clock += 60 * 1000;
  assert.equal((await call('refresh', { method: 'POST', headers: auth })).status, 202);
  await waitFor(() => synced.length === 2);
  assert.equal((await snapshot()).sections.grades[0].rows[0][5], 'Хорошо');

  // Пока обновление идёт, второе параллельно не запускается
  let release; const gate = new Promise(r => (release = r));
  clock += 10 * 1000;   // хоть через 10 секунд — снова на сайт: ограничения по времени нет
  hold = gate;
  assert.equal((await call('refresh', { method: 'POST', headers: auth })).status, 202);
  assert.equal((await call('refresh', { method: 'POST', headers: auth })).status, 202);
  release(); hold = null;
  await waitFor(() => synced.length === 3);
  await new Promise(r => setTimeout(r, 200));
  assert.equal(synced.length, 3, 'одновременно — одно обращение к сайту');

  const prior = (await snapshot()).sections.grades;
  marks.А = 'Отлично';
  for (const problem of ['badPanel', 'badHeading']) {
    portal.state[problem] = true;
    const count = synced.length;
    await call('refresh', { method: 'POST', headers: auth });
    await waitFor(() => synced.length === count + 1);
    const partial = await snapshot();
    assert.equal(partial.status, 'partial');
    assert.deepEqual(partial.unavailable, ['grades']);
    assert.deepEqual(partial.sections.grades, prior);
    portal.state[problem] = false;
  }

  // Вход в вуз истёк — обновлять нечего, приложение попросит войти снова
  portal.signOutEverywhere('alice');
  clock += manualRefreshInterval;
  assert.equal((await call('refresh', { method: 'POST', headers: auth })).status, 202);
  await waitFor(() => synced.length === 6);
  assert.equal((await snapshot()).status, 'expired');
  assert.equal((await call('refresh', { method: 'POST', headers: auth })).status, 409);
});

test('уведомления о кабинете: метка от приложения, новые оценки и сессия уходят боту', { timeout: 60000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sodp55u-notify-'));
  const browser = process.env.CABINET_PARSER === 'chromium' ? await launchBrowser() : null;
  const marks = { А: 'Отлично', Б: 'Хорошо' };
  const portal = createMockPortal({ students: students(), marks });
  const pwa = 'https://pwa.example';
  let clock = Date.parse('2026-11-05T10:00:00Z'), api, relay;
  // «канал бота» — свой маленький сервер вместо ntfy.sh
  const posted = [];
  relay = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    posted.push({ path: request.url, body: JSON.parse(body) }); response.writeHead(200).end('{}');
  });
  const relayUrl = await address(relay);
  const hosts = process.env.CABINET_RELAY_HOSTS;
  process.env.CABINET_RELAY_HOSTS = new URL(relayUrl).host;
  t.after(async () => {
    if (hosts === undefined) delete process.env.CABINET_RELAY_HOSTS; else process.env.CABINET_RELAY_HOSTS = hosts;
    await portal.close(); await browser?.close();
    await Promise.all([api, relay].filter(Boolean).map(server => new Promise(done => server.close(done))));
    await rm(dir, { recursive: true, force: true });
  });
  const options = { origin: await portal.listen(), ...parser(browser) };
  const store = await openStore(dir);
  const synced = [];
  api = makeApi(store, new Set([pwa]), {
    signIn: credentials => signInToPortal(credentials, options),
    onRefresh: account => syncAll(store, options, [account], () => clock).then(() => synced.push(account.id)),
    now: () => clock,
  });
  const apiUrl = await address(api);
  const call = (path, init = {}) => fetch(`${apiUrl}/cabinet/v1/${path}`, { ...init, headers: { Origin: pwa, ...init.headers } });
  const { key } = await (await call('login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'alice', password: 'fictional-alice' }) })).json();
  const auth = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const label = 'c4'.repeat(32);

  // метка и канал: чужой хост и кривая метка не принимаются
  assert.equal((await call('notify', { method: 'POST', headers: auth, body: JSON.stringify({ label, relay: 'https://evil.example/sodp55u-0123456789abcdef' }) })).status, 400);
  assert.equal((await call('notify', { method: 'POST', headers: auth, body: JSON.stringify({ label: 'xyz', relay: `${relayUrl}/sodp55u-0123456789abcdef` }) })).status, 400);
  assert.equal((await call('notify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label }) })).status, 401);
  assert.equal((await call('notify', { method: 'POST', headers: auth, body: JSON.stringify({ label, relay: `${relayUrl}/sodp55u-0123456789abcdef` }) })).status, 200);

  // первое обновление — только запоминаем, ничего не шлём
  assert.equal((await call('refresh', { method: 'POST', headers: auth })).status, 202);
  await waitFor(() => synced.length === 1);
  assert.equal(posted.length, 0, 'первое обновление без уведомлений');

  // новая оценка — одно сообщение в канал бота
  marks.А = 'Хорошо';
  clock += manualRefreshInterval;
  assert.equal((await call('refresh', { method: 'POST', headers: auth })).status, 202);
  await waitFor(() => synced.length === 2);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].path, '/sodp55u-0123456789abcdef');
  const msg = posted[0].body;
  assert.equal(msg.q, 'cab');
  assert.match(msg.u, /^[0-9a-f]{16}$/);
  assert(!JSON.stringify(msg).includes('Хорошо'), 'оценка в канале только зашифрованной');

  // без изменений — тишина; отключили уведомления — тоже тишина
  clock += manualRefreshInterval;
  await call('refresh', { method: 'POST', headers: auth }); await waitFor(() => synced.length === 3);
  assert.equal(posted.length, 1);
  assert.equal((await call('notify', { method: 'POST', headers: auth, body: JSON.stringify({ label: '' }) })).status, 200);
  marks.А = 'Отлично';
  clock += manualRefreshInterval;
  await call('refresh', { method: 'POST', headers: auth }); await waitFor(() => synced.length === 4);
  assert.equal(posted.length, 1);
});

test('зачётка: перенос на другой курс не дублирует уведомления, новая оценка различима', () => {
  const block = (course, year, result = 'Зачтено') => ({
    title: course === 2 ? '3 семестр' : '1 семестр', ...(course ? {course, term: 1} : {}),
    columns: ['Дисциплина', 'Форма контроля', 'Дата', 'Результат'],
    rows: [['Схемотехника', 'Зачёт', `20.12.${year}`, result]],
  });
  const compare = (before, after) => cabinetEvents({grades: before}, {grades: after});
  const current = [block(2, 2026), block(1, 2025)];
  assert.deepEqual(compare([block(0, 2025), block(0, 2026)], current), []);
  assert.deepEqual(compare([block(0, 2025)], current).map(g => g.m), ['2 курс · 1 семестр']);
  assert.deepEqual(compare([block(1, 2025)], current).map(g => g.m), ['2 курс · 1 семестр']);
  assert.deepEqual(compare(current, [block(1, 2025, 'Отлично'), block(2, 2026)]).map(g => g.m), ['1 курс · 1 семестр']);
});

test('уведомления: что считается изменением', () => {
  const B = ['Дисциплина', 'Форма контроля', 'Дата', 'Результат'];
  const S = ['Дата', 'Время', 'Дисциплина', 'Вид', 'Аудитория', 'Преподаватель'];
  const g = rows => [{ title: '1 семестр', columns: B, rows }];
  const e = rows => [{ columns: S, rows }];
  assert.deepEqual(cabinetEvents(null, { grades: g([['Физика', 'Экзамен', '', 'Отлично']]) }), [], 'первое обновление');
  assert.deepEqual(cabinetEvents({ grades: g([['Физика', 'Экзамен', '', '']]) }, { grades: g([['Физика', 'Экзамен', '', '']]) }), [], 'оценки ещё нет');
  assert.equal(cabinetEvents({ grades: g([['Физика', 'Экзамен', '', '']]) }, { grades: g([['Физика', 'Экзамен', '10.01.2027', 'Хорошо']]) })[0].r, 'Хорошо');
  assert.equal(cabinetEvents({ grades: g([['Физика', 'Экзамен', '', 'Неудовлетворительно']]) }, { grades: g([['Физика', 'Экзамен', '', 'Удовлетворительно']]) })[0].r, 'Удовлетворительно', 'пересдача');
  const exam = ['10.01.2027', '08:30–12:00', 'Физика', 'Экзамен', 'ауд. 1206', ''];
  assert.deepEqual(cabinetEvents({ session: e([exam]) }, { session: e([exam]) }), []);
  assert.equal(cabinetEvents({ session: e([]) }, { session: e([exam]) })[0].o, undefined, 'новый экзамен');
  assert.equal(cabinetEvents({ session: e([exam]) }, { session: e([[...exam.slice(0, 4), 'ауд. 2303', '']]) })[0].o, '10.01.2027 · 08:30–12:00 · ауд. 1206', 'перенос');
  assert.equal(checkRelay('https://ntfy.sh/sodp55u-0123456789abcdef', ['ntfy.sh']), 'https://ntfy.sh/sodp55u-0123456789abcdef');
  for (const bad of ['http://ntfy.sh/sodp55u-0123456789abcdef', 'https://ntfy.sh/a', 'https://ntfy.sh/sodp55u-0123456789abcdef?x=1', 'https://example.com/sodp55u-0123456789abcdef', 'https://user@ntfy.sh/sodp55u-0123456789abcdef']) {
    assert.equal(checkRelay(bad, ['ntfy.sh']), null, bad);
  }
});

test('вход по паролю, повторный вход и синхронизация двух кабинетов', { timeout: process.env.CABINET_WEBKIT ? 180000 : 80000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sodp55u-cabinet-'));
  let browser, app, api, activeCycle, stop;
  const marks = { А: 'Отлично', Б: 'Хорошо' };
  const portal = createMockPortal({ students: students(), marks });
  t.after(async () => {
    stop?.();
    await activeCycle?.catch(() => {});
    await browser?.close();
    await portal.close();
    await Promise.all([app, api].filter(Boolean).map(server => new Promise(done => server.close(done))));
    await rm(dir, { recursive: true, force: true });
  });
  browser = await launchBrowser();
  const options = { origin: await portal.listen(), ...parser(browser) };
  const store = await openStore(dir);
  app = staticApp(resolve(indexFile));
  const appUrl = await address(app);
  const connected = [];
  api = makeApi(store, new Set([appUrl]), {
    signIn: credentials => signInToPortal(credentials, options), onConnected: id => connected.push(id),
  });
  const apiUrl = await address(api);
  const apiPath = `${apiUrl}/cabinet/v1/snapshot`;
  const read = key => fetch(apiPath, { headers: { Authorization: `Bearer ${key}`, Origin: appUrl } });
  const interval = refreshInterval;
  // Время расписания — ноябрь: обычный режим раз в 3 дня, независимо от того, когда запущен тест
  let scheduleTime = Date.parse('2026-11-02T09:00:00Z'), checkedAt;
  stop = scheduleSync(async () => {
    const now = scheduleTime;
    activeCycle = dueAccounts(store, undefined, now).then(due => syncAll(store, options, due, () => now));
    await activeCycle;
    checkedAt = now;
  }, 150);

  const ready = async key => {
    const value = await (await read(key)).json();
    return value.status === 'ready' ? value : false;
  };
  async function openPwa() {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (![appUrl, apiUrl].includes(url.origin)) return route.abort();
      if (url.origin === appUrl && url.pathname === '/cabinet-config.json') return route.fulfill({ json: { server: apiUrl } });
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(`${appUrl}/?now=2026-11-19T09:00`);
    await page.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
    return page;
  }
  async function successfulLogin(page, login) {
    const reply = await enterCredentials(page, login, `fictional-${login}`);
    if (!reply.ok()) {
      const code = (await reply.json().catch(() => ({}))).error;
      assert.fail(`Вход ответил ${reply.status()} (${code})`);
    }
  }

  const first = await openPwa();
  await enterCredentials(first, 'alice', 'неверный');
  await first.getByText('Проверьте логин и пароль ПривГУПС.', { exact: true }).waitFor();
  assert.equal(await first.getByLabel('Пароль', { exact: true }).inputValue(), '');
  assert.equal((await store.accounts()).length, 0);
  await enterCredentials(first, 'verification', 'fictional-verification');
  await first.getByText(/Вуз запросил дополнительную проверку/).waitFor();
  assert.equal((await store.accounts()).length, 0);
  await successfulLogin(first, 'alice');
  const aliceKey = await savedKey(first);
  const alice = { key: aliceKey, id: (await store.findByKey(aliceKey)).id };
  const second = await openPwa();
  await successfulLogin(second, 'bob');
  const bobKey = await savedKey(second);
  const bob = { key: bobKey, id: (await store.findByKey(bobKey)).id };
  assert.deepEqual(connected, [alice.id, bob.id]);
  assert.equal((await first.evaluate(() => localStorage.getItem('student-cabinet-connection'))).includes('fictional-alice'), false);
  const savedSession = await store.session(await store.findByKey(aliceKey));
  assert.equal(JSON.stringify(savedSession).includes('fictional-alice'), false);
  const a = await waitFor(() => ready(alice.key));
  const b = await waitFor(() => ready(bob.key));
  assert.deepEqual(Object.keys(a.sections), ['grades', 'session', 'orders', 'plan', 'trajectory', 'profile', 'group']);
  assert.deepEqual(a.sections.grades.map(entry => entry.title), ['1 семестр', '2 семестр', '3 семестр', '4 семестр']);
  assert.equal(a.sections.grades[0].rows[0][5], 'Отлично');
  assert.equal(b.sections.grades[0].rows[0][5], 'Хорошо');
  assert.deepEqual(b.sections.orders, []);
  // все приказы: и без «Содержания» (ячейки нет), и с обрезанным текстом — целиком
  assert.deepEqual(a.sections.orders[0].rows, [
    ['01.11.2026', 'ТЕСТ-А', 'Приказ', 'Содержание'],
    ['21.10.2024', '1360/4', 'Сборный приказ', 'в связи с призывом в ряды Вооруженных Сил Российской Федерации'],
    ['09.08.2024', '928/4', 'Приказ о зачислении', ''],
  ]);
  assert.equal(a.sections.trajectory.length, 3);
  assert.equal(a.sections.trajectory[1].rows[0][0], 'Предмет А 1');
  // дата рождения текстом или значком с подсказкой — берём оба
  assert.deepEqual(a.sections.group[0].rows.map(row => row[0]), ['Участник А', 'Сосед А', 'Староста А']);
  assert(a.sections.group[0].columns.includes('Телефон'));
  assert.equal((await read(alice.key.replace(alice.id, bob.id))).status, 401);
  assert.equal((await fetch(apiPath, { headers: { Origin: 'https://other.invalid' } })).status, 403);
  assert.equal((await read(alice.key)).headers.get('cache-control'), 'private, no-store');
  assert.equal((await fetch(`${apiPath}?student=${bob.id}`, { headers: { Authorization: `Bearer ${alice.key}` } })).status, 404);
  assert(!JSON.stringify(a).includes('Участник Б'));
  assert(!JSON.stringify(b).includes('Участник А'));

  // Главный экран кабинета: карточка студента, «Успеваемость», список разделов
  const openSection = async (page, id) => { await page.locator(`.cabinet .item[data-page="${id}"]`).click(); };
  const back = async page => { await page.getByRole('button', { name: 'Назад' }).click(); await page.locator('.cab-card').waitFor(); };
  await first.locator('.cab-card').getByText('Студент А', { exact: true }).waitFor();
  assert.deepEqual((await first.locator('.tabs .tab .tl:not([aria-hidden="true"])').allTextContents()).map(label => label.trim()), ['Расписание', 'Преподаватели', 'Личный кабинет', 'Настройки']);
  assert.deepEqual(await first.locator('.cabinet .item[data-page] .nm').allTextContents(), ['Сессия', 'Зачётка', 'Траектория', 'Учебный план', 'Моя группа', 'Приказы']);
  // Зачётка открывается на последнем семестре; другой — переключателем
  await openSection(first, 'grades');
  await first.getByText('Дисциплина А 3', { exact: true }).waitFor();
  const courses = first.locator('[data-cab="gradecourse"]');
  const terms = first.locator('[data-cab="gradesem"]');
  assert.deepEqual(await courses.allTextContents(), ['2 курс', '1 курс']);
  assert.deepEqual(await terms.allTextContents(), ['1 семестр', '2 семестр']);
  assert.equal(await courses.first().getAttribute('aria-pressed'), 'true');
  assert.equal(await terms.first().getAttribute('aria-pressed'), 'true');
  assert.equal(await first.locator('.cabinet .cab-tap', { hasText: 'Схемотехника' }).count(), 1);
  assert(!/2025/.test(await first.locator('.cabinet .list').first().textContent()));
  await terms.last().click();
  await first.getByText('Дисциплина А 4', { exact: true }).waitFor();
  await courses.last().click();
  await terms.first().click();
  await first.getByText('Дисциплина А 1', { exact: true }).waitFor();
  assert.equal(await first.getByText('Дисциплина А 3', { exact: true }).count(), 0);
  await terms.last().click();
  await first.getByText('Дисциплина А 2', { exact: true }).waitFor();
  await back(first);
  await second.locator('.cab-card').waitFor();
  await openSection(second, 'grades');
  await second.getByText('Дисциплина Б 3', { exact: true }).waitFor();
  assert.equal(await first.getByText('Дисциплина Б 3', { exact: true }).count(), 0);
  for (const [section, expected] of [
    ['orders', 'Содержание'], ['plan', 'План А'], ['trajectory', 'Предмет А 1'], ['group', 'Участник А'], ['session', 'Предмет А'],
  ]) {
    await openSection(first, section);
    // траектория: открыт текущий семестр, прошлый раскрываем нажатием (плавно, как карточка пары)
    if (section === 'trajectory') {
      await first.locator('[data-cab="step"][data-arg="1"]').click();
      await first.waitForFunction(() => !document.getAnimations().length);
    }
    await first.getByText(expected, { exact: section === 'trajectory' }).first().waitFor();
    assert(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `ширина экрана: ${section}`);
    await back(first);
  }
  await first.locator('.cab-card').click();
  await first.getByText('Тестовая программа А', { exact: true }).waitFor();
  await back(first);
  // Карточка одногруппника: всё, что показывает сайт (здесь — день рождения)
  await openSection(first, 'group');
  await first.locator('.cab-person').first().click();
  await first.getByText('День рождения', { exact: true }).waitFor();
  assert.match(await first.locator('.cab-field .nm').first().textContent(), /^01\.01/);
  await first.getByRole('button', { name: 'Назад' }).click();
  await back(first);
  await first.getByRole('button', { name: 'Расписание', exact: true }).click();
  await first.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
  await first.locator('.cab-card').getByText('Студент А', { exact: true }).waitFor();

  // Через 3 дня: сессии сайта давно истекли, сервер входит по «Запомнить меня»
  marks.А = 'Удовлетворительно';
  portal.expireSessions();
  scheduleTime += interval - 1;
  await waitFor(() => checkedAt === scheduleTime);
  assert.equal((await ready(alice.key)).sections.grades[0].rows[0][5], 'Отлично');
  scheduleTime++;
  await waitFor(async () => {
    const value = await ready(alice.key);
    return checkedAt === scheduleTime && value?.sections?.grades?.[0].rows[0][5] === 'Удовлетворительно';
  });
  await first.evaluate(() => window.studentCabinet.reload());
  await openSection(first, 'grades');
  await first.getByText('Удовлетворительно', { exact: true }).first().waitFor();
  await back(first);
  assert.equal((await ready(bob.key)).sections.grades[0].rows[0][5], 'Хорошо');

  // Студент нажал «Выход» на сайте вуза — следующее обновление просит войти снова
  portal.signOutEverywhere('alice');
  scheduleTime += interval;
  const expired = await waitFor(async () => {
    const value = await (await read(alice.key)).json();
    return value.status === 'expired' ? value : false;
  });
  assert.equal(expired.sections.grades[0].rows[0][5], 'Удовлетворительно');
  assert.equal((await ready(bob.key)).sections.grades[0].rows[0][5], 'Хорошо', 'выход Алисы не затрагивает Боба');
  await first.evaluate(() => window.studentCabinet.reload());
  await first.getByText(/Вход в кабинет вуза истёк/).waitFor();
  await first.locator('[data-cab="relogin"]').click();
  await enterCredentials(first, 'bob', 'fictional-bob');
  await first.getByText(/Введите данные того же аккаунта ПривГУПС/).waitFor();
  await successfulLogin(first, 'alice');
  await first.getByRole('heading', { name: 'Повторный вход' }).waitFor({ state: 'hidden' });
  assert.equal(await savedKey(first), alice.key);
  assert.equal((await waitFor(() => ready(alice.key))).sections.grades[0].rows[0][5], 'Удовлетворительно');
  assert(portal.logins.filter(entry => entry.login === 'alice').every(entry => entry.remember === 'on'));
  await store.disable(alice.id);
  assert.equal((await read(alice.key)).status, 401);
  assert.equal((await read(bob.key)).status, 200);
  if (process.env.CABINET_MOCKUP_DIR) await saveMockup(browser, appUrl, process.env.CABINET_MOCKUP_DIR);
});

test('однофамильцы-тёзки в группе и староста в общем списке', () => {
  const base = [{ title: '', columns: ['ФИО'], rows: [['Иванов Иван Иванович'], ['Иванов Иван Иванович'], ['Петрова Анна']] }];
  const mate = (pn, extra = {}) => ({ full_name: 'Иванов Иван Иванович', personal_number: pn, mobile_phone: '-', status: 'активный', ...extra });
  const [group] = mergeGroup(base, [mate('1', { mobile_phone: '+7 1' }), mate('2', { mobile_phone: '+7 2', captain: true }),
    { full_name: 'Петрова  Анна', personal_number: '3', mobile_phone: '+7 3' }], undefined, undefined);
  const phone = group.columns.indexOf('Телефон'), captain = group.columns.indexOf('Староста');
  // Полные тёзки: по ФИО не понять, где чьи сведения, — не подставляем никому, чем перепутать
  assert.deepEqual(group.rows.map(row => row[phone]), ['', '', '+7 3'], 'тёзкам — без чужих сведений; лишние пробелы в ФИО не мешают');
  assert.equal(group.rows.length, 3, 'никого не задвоили');
});

test('повторы после ошибки кончаются — дальше обычный срок; ручное обновление без ограничения по времени', () => {
  const time = Date.parse('2026-11-05T10:00:00Z');
  assert.equal(retryDelay(retryDelays.length, time), retryDelays.at(-1));
  assert.equal(retryDelay(retryDelays.length + 1, time), refreshInterval, 'раздел сломан надолго — не долбим сайт каждые 4 часа');
  assert.equal(manualRefreshInterval, 0);
});

test('уведомления о сессии: прошедшее не присылаем, две консультации одного предмета не путаем', () => {
  const e = rows => [{ columns: ['Дата', 'Время', 'Дисциплина', 'Вид', 'Аудитория', 'Преподаватель'], rows }];
  const now = Date.parse('2026-12-20T10:00:00Z');
  const c1 = ['10.01.2027', '10:00', 'Физика', 'Консультация', 'ауд. 1', ''], c2 = ['14.01.2027', '10:00', 'Физика', 'Консультация', 'ауд. 1', ''];
  assert.deepEqual(cabinetEvents({ session: e([c1, c2]) }, { session: e([c2, c1]) }, now), [], 'порядок строк не важен');
  assert.deepEqual(cabinetEvents({ session: e([]) }, { session: e([['01.12.2026', '10:00', 'Химия', 'Экзамен', '', '']]) }, now), [], 'прошедший экзамен — не новость');
  const added = cabinetEvents({ session: e([c1]) }, { session: e([c1, c2]) }, now);
  assert.equal(added.length, 1);
  assert.equal(added[0].d, '14.01.2027');
  assert.equal(added[0].o, undefined, 'добавилась вторая — это новое событие, не перенос первой');
  const moved = cabinetEvents({ session: e([c1]) }, { session: e([['11.01.2027', '10:00', 'Физика', 'Консультация', 'ауд. 1', '']]) }, now);
  assert.equal(moved[0].o, '10.01.2027 · 10:00 · ауд. 1', 'перенос');
});

test('сессии на диске зашифрованы ключом вне каталога данных', async t => {
  const root = await mkdtemp(join(tmpdir(), 'sodp55u-cabinet-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'state'), keyFile = join(root, 'keys', 'state.key');
  const store = await openStore(dir, { keyFile });
  const secret = 'секрет-cookie-remember';
  const browserState = { cookies: [{ name: 'remember_web_x', value: secret }], origins: [] };
  const { id, key } = await store.create('identity-1', browserState);
  const account = await store.findByKey(key);
  await store.saveSession(account, { browserState, snapshot: { version: 1, status: 'ready', syncedAt: null, sections: { group: [{ columns: ['ФИО', 'Телефон'], rows: [['Тест Тестович', '+7 900 000-00-00']] }] } } });
  const file = join(dir, id, `${account.generation}.json`);
  const raw = await readFile(file, 'utf8');
  assert(!raw.includes(secret) && !raw.includes('Тест Тестович') && !raw.includes('+7 900'), 'на диске нет cookie и данных группы');
  assert.equal(JSON.parse(raw).enc, 'aes-256-gcm');
  assert.equal(((await stat(keyFile)).mode & 0o777), 0o600);
  // перезапуск с тем же ключом читает всё
  const again = await openStore(dir, { keyFile });
  assert.equal((await again.session(account)).browserState.cookies[0].value, secret);
  // чужой ключ — сервер не стартует; ключ потерян — новый молча не создаётся
  const otherKey = join(root, 'other.key');
  await writeFile(otherKey, randomBytes(32).toString('base64url'));
  await assert.rejects(openStore(dir, { keyFile: otherKey }), /не подходит/);
  await assert.rejects(openStore(dir, { keyFile: join(root, 'missing.key') }), /Не найден ключ/);
  await assert.rejects(openStore(dir, { keyFile: join(dir, 'state.key') }), /вне каталога/);
  // файл одного подключения, подложенный другому, не открывается
  const second = await store.create('identity-2', browserState);
  const other = await store.findByKey(second.key);
  await writeFile(join(dir, other.id, `${other.generation}.json`), raw);
  assert.equal((await store.session(other)).snapshot.status, 'expired');
  // сессия прежней версии (открытым текстом) шифруется при запуске
  await writeFile(join(dir, other.id, `${other.generation}.json`), JSON.stringify({ browserState, snapshot: { version: 1, status: 'ready', syncedAt: null, sections: {} } }));
  const migrated = await openStore(dir, { keyFile });
  assert(!(await readFile(join(dir, other.id, `${other.generation}.json`), 'utf8')).includes(secret));
  assert.equal((await migrated.session(other)).browserState.cookies[0].value, secret);
});

test('снимок с ETag: без изменений — 304 без тела', async t => {
  const root = await mkdtemp(join(tmpdir(), 'sodp55u-cabinet-'));
  const origin = 'https://app.example';
  const store = await openStore(join(root, 'state'), { keyFile: join(root, 'state.key') });
  const api = makeApi(store, new Set([origin]), {});
  t.after(async () => { await new Promise(done => api.close(done)); await rm(root, { recursive: true, force: true }); });
  const url = `${await address(api)}/cabinet/v1/snapshot`;
  const { key } = await store.create('identity', { cookies: [], origins: [] });
  const account = await store.findByKey(key);
  const snapshot = { version: 1, status: 'ready', syncedAt: '2026-11-19T05:00:00Z', sections: { grades: [] } };
  await store.saveSession(account, { browserState: { cookies: [], origins: [] }, snapshot });
  const get = (headers = {}) => fetch(url, { headers: { Authorization: `Bearer ${key}`, Origin: origin, ...headers } });
  const first = await get();
  const etag = first.headers.get('etag');
  assert.equal(first.status, 200);
  assert.match(etag, /^"[\w-]{27}"$/);
  assert.equal(first.headers.get('access-control-expose-headers'), 'ETag');
  assert.deepEqual(await first.json(), snapshot);
  const same = await get({ 'If-None-Match': etag });
  assert.equal(same.status, 304);
  assert.equal(await same.text(), '');
  assert.equal((await get({ 'If-None-Match': `"other", W/${etag}` })).status, 304);
  await store.saveSession(account, { browserState: { cookies: [], origins: [] }, snapshot: { ...snapshot, syncedAt: '2026-11-20T05:00:00Z' } });
  const changed = await get({ 'If-None-Match': etag });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get('etag'), etag);
  assert.equal((await fetch(url, { headers: { 'If-None-Match': etag, Origin: origin } })).status, 401, 'без ключа метка ничего не открывает');
  const preflight = await fetch(url, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Headers': 'authorization, if-none-match' } });
  assert.match(preflight.headers.get('access-control-allow-headers'), /If-None-Match/);
});

// Свежая копия может открыться без запроса. Для теста обновления
// явно просим сверить данные; если mount уже начал запрос, reload его не дублирует.
async function openWithSnapshot(page, target) {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/cabinet/v1/snapshot'),
    (async () => {
      await target.click();
      await page.locator('#app .cabinet').first().waitFor({state:'attached'});
      await page.evaluate(() => window.studentCabinet.reload());
    })(),
  ]);
  if (response.status() !== 304) await response.finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test('PWA: кабинет без сети, постоянные адреса, оценка у экзамена, дни по Самаре', { timeout: 60000 }, async t => {
  const app = staticApp(resolve(indexFile));
  const appUrl = await address(app);
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await new Promise(done => app.close(done)); });
  const grades = { title: '3 семестр', columns: ['Дисциплина', 'Форма контроля', 'Дата', 'Результат'], rows: [
    ['Рельсовые цепи', 'Зачёт', '18.06.2026', 'Зачтено'],             // прошлый семестр — к новому экзамену не относится
    ['Электрические машины', 'Экзамен', '16.11.2026', 'Хорошо'],
  ] };
  const session = { columns: ['Дата', 'Время', 'Дисциплина', 'Вид', 'Аудитория', 'Преподаватель'], rows: [
    ['16.11.2026', '09:00', 'Электрические машины', 'Экзамен', 'ауд. 1', ''],
    ['21.11.2026', '09:00', 'Рельсовые цепи', 'Экзамен', 'ауд. 2', ''],
  ] };
  const group = names => [{ columns: ['ФИО'], rows: names.map(name => [name]) }];
  let snapshot = {
    version: 1, status: 'ready', syncedAt: '2026-11-19T05:42:00Z',
    sections: { grades: [grades], session: [session], profile: [{ columns: ['Поле', 'Значение'], rows: [['Имя', 'Иван Соколов'], ['Группа', 'СОДП-00у']] }],
      group: group(['Белов Максим Олегович', 'Данилова Софья Павловна']), orders: [], plan: [], trajectory: [] },
  };
  const etagOf = () => `"${snapshot.syncedAt}"`;
  let offline = false, conditional = 0;
  // телефон в Лос-Анджелесе; в Самаре уже 20 ноября, 02:00 — там 19-е
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', timezoneId: 'America/Los_Angeles' });
  t.after(() => context.close());
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== appUrl) return route.abort();
    if (url.pathname === '/cabinet-config.json') return route.fulfill({ json: { server: appUrl } });
    if (url.pathname.startsWith('/cabinet/v1/') && offline) return route.abort('internetdisconnected');
    if (url.pathname === '/cabinet/v1/login') return route.fulfill({ json: { key: `sc_00000000-0000-0000-0000-000000000000.${'a'.repeat(43)}`, snapshot } });
    if (url.pathname === '/cabinet/v1/notify') return route.fulfill({ json: { notify: true } });
    if (url.pathname === '/cabinet/v1/snapshot') {
      if (route.request().headers()['if-none-match'] === etagOf()) { conditional++; return route.fulfill({ status: 304, headers: { ETag: etagOf() } }); }
      return route.fulfill({ json: snapshot, headers: { ETag: etagOf() } });
    }
    return route.continue();
  });
  const page = await context.newPage();
  const openCabinet = async () => {
    await page.goto(`${appUrl}/?now=2026-11-20T02:00`);
    await page.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
  };
  await openCabinet();
  await enterCredentials(page, 'demo', 'fictional-password');
  await page.locator('.cab-card').getByText('Иван Соколов', { exact: true }).waitFor();

  // Сессия: «завтра» по Самаре; у нового экзамена — вид контроля, а не зачёт прошлого семестра
  await page.locator('.cabinet .item[data-page="session"]').click();
  await page.locator('.cab-sec', { hasText: '21 ноября' }).getByText('завтра', { exact: true }).waitFor();
  // В общем расписании могут быть одноимённые экзамены на другие даты.
  const exam = (name, room) => page.locator('.cab-exam', { hasText: name }).filter({ has: page.locator('.sub', { hasText: room }) });
  const railExam = exam('Рельсовые цепи', /ауд\.\s*2\s*$/);
  assert.equal(await railExam.locator('.cab-mark').textContent(), 'Экзамен');
  assert.equal(await exam('Электрические машины', /ауд\.\s*1\s*$/).locator('.cab-mark').textContent(), 'Хорошо');
  // адрес дисциплины — постоянный, не номер в списке
  assert.match(await railExam.getAttribute('data-arg'), /^s[0-9a-z]+$/);
  await page.getByRole('button', { name: 'Назад' }).click();

  // Карточка одногруппника остаётся той же, когда в списке группы кто-то появился выше
  await page.locator('.cabinet .item[data-page="group"]').click();
  await openWithSnapshot(page, page.locator('.cab-person', { hasText: 'Данилова' }));
  await page.locator('.tcard').getByText('Данилова Софья Павловна', { exact: true }).waitFor();
  snapshot = { ...snapshot, syncedAt: '2026-11-19T06:00:00Z', sections: { ...snapshot.sections, group: group(['Алексеева Анна Игоревна', 'Белов Максим Олегович', 'Данилова Софья Павловна']) } };
  await page.evaluate(() => window.studentCabinet.reload());
  await page.waitForFunction(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.startsWith('cabinet-snapshot:')))).snapshot.syncedAt === '2026-11-19T06:00:00Z');
  assert.equal(await page.locator('.tcard .nm').first().textContent(), 'Данилова Софья Павловна');

  // Повторный запрос с той же копией — 304, данные на месте
  const previous = conditional;
  await page.evaluate(() => window.studentCabinet.reload());
  assert.equal(conditional, previous + 1);

  // Без сети: кабинет открывается сразу из копии на устройстве, с подписью о связи
  offline = true;
  await openCabinet();
  await page.locator('.cab-card').getByText('Иван Соколов', { exact: true }).waitFor();
  await page.locator('[data-cabinet-status]').getByText(/Не удалось связаться с сервером/).waitFor();
  assert.equal(await page.locator('.cabinet .item[data-page="grades"]').count(), 1);
  assert.equal(await page.getByText('Не удалось загрузить кабинет').count(), 0);

  // «Отключить» удаляет копию с устройства
  await page.locator('[data-cab="disconnect"]').click();
  await page.getByRole('heading', { name: 'Вход в личный кабинет', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('cabinet-snapshot')).length), 0);
});

test('PWA: анимации кабинета, плашка сессии, формы контроля из своей траектории', { timeout: 90000 }, async t => {
  const app = staticApp(resolve(indexFile));
  const appUrl = await address(app);
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await new Promise(done => app.close(done)); });
  const gcols = ['Дисциплина', 'Форма контроля', 'Дата', 'Результат'];
  const lesson = (n, start, subject) => ({ number: String(n), time: `${start}–??`, start, end: '11:25', subject, type: 'Лекция', room: '1101', extra: 'Иванов И. И.' });
  const day = idx => ({ idx, name: ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'][idx], date: '', lessons: [
    lesson(1, '08:00', 'Надёжность тестовая'), lesson(2, '09:50', 'Теория передачи сигналов')] });
  const week = monday => ({ monday, url: 'x', days: [0, 1, 2, 3, 4, 5].map(day) });
  const data = {
    '/data/index.json': { group: 'СОДП-55у', bot: 'sodp55u_bot', relay: '', pub: '', vapid: '', teachers: [] },
    '/data/g.json': { type: 'group', name: 'СОДП-55у', weeks: [week('2026-11-16'), week('2026-11-23'), week('2026-11-30')] },
    '/data/changes.json': { items: [] }, '/data/meta.json': { updated: '2026-11-19T07:00:00+04:00' },
  };
  const grades = rows => [{ title: '3 семестр', columns: gcols, rows }, { title: '2 семестр', columns: gcols, rows: [['Электротехника', 'Экзамен', '25.06.2026', 'Хорошо']] }];
  let snapshot = {
    version: 1, status: 'ready', syncedAt: '2026-11-19T05:42:00Z',
    sections: {
      grades: grades([['Рельсовые цепи', 'Экзамен', '18.11.2026', 'Удовлетворительно']]),
      session: [{ columns: ['Дата', 'Время', 'Дисциплина', 'Вид', 'Аудитория', 'Преподаватель'], rows: [['30.11.2026', '09:00', 'Рельсовые цепи', 'Экзамен', 'ауд. 2', '']] }],
      orders: [{ columns: ['Дата', 'Номер приказа', 'Название', 'Содержание'], rows: [
        ['03.09.2026', '104-У', 'О переводе на следующий курс', 'Перевод на второй курс с 1 сентября. '.repeat(6)]] }],
      // своя траектория: в текущем семестре «Надёжность тестовая» — зачёт с оценкой; «Теории передачи сигналов» нет
      trajectory: [{ title: '2026/2027 (зимний)', columns: ['Дисциплина', 'Контроль, нагрузка и статус'], rows: [
        ['Надёжность тестовая', 'Зачёт с оценкой · 72 ч. / 2 з.е'], ['Статус семестра', 'Обучение продолжается']] }],
      plan: [], group: [], profile: [{ columns: ['Поле', 'Значение'], rows: [['Имя', 'Иван Соколов']] }],
    },
  };
  const open = async (reducedMotion = 'no-preference') => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', reducedMotion });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== appUrl) return route.abort();
      if (data[url.pathname]) return route.fulfill({ json: data[url.pathname] });
      if (url.pathname === '/cabinet-config.json') return route.fulfill({ json: { server: appUrl } });
      if (url.pathname === '/cabinet/v1/login') return route.fulfill({ json: { key: `sc_00000000-0000-0000-0000-000000000000.${'a'.repeat(43)}`, snapshot } });
      if (url.pathname === '/cabinet/v1/notify') return route.fulfill({ json: { notify: true } });
      if (url.pathname === '/cabinet/v1/snapshot') return route.fulfill({ json: snapshot });
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(`${appUrl}/?now=2026-11-20T10:00`);
    await page.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
    await enterCredentials(page, 'demo', 'fictional-password');
    await page.locator('.cab-card').getByText('Иван Соколов', { exact: true }).waitFor();
    return { page, context };
  };
  const running = (page, selector) => page.evaluate(s => [...document.querySelectorAll(s)].reduce((n, el) => n + el.getAnimations().length, 0), selector);
  const settle = page => page.waitForFunction(() => !document.getAnimations().some(a => a.playState === 'running'));
  const { page, context } = await open();
  t.after(() => context.close());

  // Формы контроля: из своей траектории — «Зачёт с оц.» у своей дисциплины; у предмета из общего списка,
  // которого в своей траектории нет, пометки нет (свой кабинет главнее)
  const controls = await page.evaluate(() => { const c = window.studentCabinet.controls(); return c && { until: c.until, map: [...c.map] }; });
  assert.deepEqual(controls, { until: '2027-01-31', map: [['надежность тестовая', ['zo']]] });
  await page.getByRole('button', { name: 'Расписание', exact: true }).click();
  // Проверяем обе карточки текущего дня, не привязываясь к тегу строки расписания.
  const today = page.locator('.page.cur');
  const currentCard = async name => {
    const slot = today.locator('.lesson-slot').filter({
      has: page.getByRole('heading', { name, exact: true })
    });
    await slot.waitFor({ state: 'visible' });
    const folded = slot.locator('button.cc:not([aria-hidden="true"])');
    if (await folded.count()) await folded.click();
    const card = slot.locator('.card:not([aria-hidden="true"])');
    await card.waitFor({ state: 'visible' });
    return card;
  };
  const personal = await currentCard('Надёжность тестовая');
  assert.equal(await personal.locator('.ctlchip').textContent(), 'Зачёт с оц.', 'пометка из своей траектории');
  const common = await currentCard('Теория передачи сигналов');
  assert.equal(await common.locator('.ctlchip').count(), 0, 'пометки из общего списка у этого студента нет');
  await openWithSnapshot(page, page.getByRole('button', { name: 'Личный кабинет', exact: true }));
  await page.locator('.cab-card').waitFor();

  // При смене одной даты синхронизации не теряем шапку, меню и свет.
  const kept = await page.evaluateHandle(()=>['.cabinet > .top', '.cab-hero', '.cabinet .item[data-page="grades"]'].map(s=>document.querySelector(s)));
  snapshot = {...snapshot, syncedAt:'2026-11-18T05:42:00Z'};
  const previousStatus = await page.locator('[data-cabinet-status]').textContent();
  await page.evaluate(()=>window.studentCabinet.reload());
  await page.waitForFunction(text=>document.querySelector('[data-cabinet-status]').textContent!==text, previousStatus, {timeout:5500});
  assert(await kept.evaluate(nodes=>nodes.every(el=>el?.isConnected)));
  await kept.dispose();

  // Кольцо и цифра «Успеваемости» доезжают до нового значения
  assert.equal(await page.locator('.cab-hero .rv b').textContent(), '3,5');
  // Считываем значение после замены карточки, до первого requestAnimationFrame.
  // Проверка только в середине анимации пропускает вспышку итогового балла.
  await page.evaluate(() => {
    const root = document.querySelector('.cabinet');
    const initial = root.querySelector('.cab-hero');
    const observer = new MutationObserver(() => {
      const current = root.querySelector('.cab-hero');
      if (!current || current === initial) return;
      window.firstGrade = current.querySelector('.rv b').textContent;
      observer.disconnect();
    });
    observer.observe(root, {childList:true});
  });
  snapshot = { ...snapshot, syncedAt: '2026-11-19T06:00:00Z', sections: { ...snapshot.sections, grades: grades([['Рельсовые цепи', 'Экзамен', '18.11.2026', 'Отлично']]) } };
  await page.evaluate(() => window.studentCabinet.reload());
  await page.waitForFunction(() => document.querySelector('.cab-hero .arc')?.getAnimations().length > 0);
  assert.equal(await page.evaluate(() => window.firstGrade), '3,5', 'до первого кадра остаётся прежний балл');
  const mid = await page.locator('.cab-hero .rv b').textContent();
  assert.notEqual(mid, '4,5', 'цифра пересчитывается, а не перескакивает');
  await page.waitForFunction(() => document.querySelector('.cab-hero .rv b').textContent === '4,5');

  // Возврат из зачётки: внутренние блики обрезаны независимо от внешней тени.
  const light=page.locator('#app .cab-hero > .hlights');
  await light.waitFor();
  assert.equal(await light.locator('.hglow,.hstreak').count(),2);
  assert.match(await light.evaluate(el=>getComputedStyle(el).clipPath),/inset/);
  assert.match(await light.evaluate(el=>getComputedStyle(el).contain),/paint/);
  await page.waitForFunction(()=>[...document.querySelectorAll('#app .cab-hero .hglow,#app .cab-hero .hstreak')].every(e=>e.getAnimations().some(a=>a.playState==='running')));
  await page.evaluate(()=>{
    const animate=Element.prototype.animate;
    window.__handoffPhases=[];
    window.__returnPreps=[];
    const prepare=window.studentCabinet.prepareReturn;
    window.studentCabinet.prepareReturn=function(target){
      window.__returnPreps.push({target,swiping:document.documentElement.classList.contains('swiping')});
      return prepare.call(this,target);
    };
    Element.prototype.animate=function(frames, opts){
      if(this.classList.contains('under')&&opts?.duration===125){
        const phases=this.firstElementChild?.__auroraPhases;
        const actual=[...document.querySelectorAll('#app .cab-hero .hglow,#app .cab-hero .hstreak')].map(e=>{
          const key=(e.closest('.hero').dataset.k||'')+'/'+e.className;
          return {expected:phases?.get(key), current:e.getAnimations()[0]?.currentTime, state:e.getAnimations()[0]?.playState};
        });
        window.__handoffPhases.push(actual);
        window.__handoffPromotion=document.querySelector('#app').style.willChange;
      }
      return animate.call(this,frames,opts);
    };
  });
  // Сдвиг при переключении семестра
  await page.locator('.cabinet .item[data-page="grades"]').click();
  await page.locator('[data-cab="gradesem"]', { hasText: '2 семестр' }).click();
  assert(await running(page, '.cab-chips ~ *') > 0, 'список въезжает со стороны семестра');
  await page.getByText('Электротехника', { exact: true }).waitFor();
  await settle(page);
  // Подготовка готового экрана перенесена в паузу после перехода, а не в жест назад.
  await page.waitForFunction(()=>window.__returnPreps.some(x=>x.target==='cab'&&!x.swiping));
  await page.getByRole('button', { name: 'Назад' }).click();
  await page.waitForFunction(()=>window.__handoffPhases.length>0);
  assert.equal(await page.evaluate(()=>window.__handoffPromotion),'transform');

  const phase=await page.evaluate(()=>window.__handoffPhases[0]);
  assert.equal(phase.length,2);
  for(const light of phase) {
    assert(Number.isFinite(light.expected)&&Number.isFinite(light.current), JSON.stringify(phase));
    assert(Math.abs(light.expected-light.current)<5, JSON.stringify(phase));
  }
  await page.locator('.under').waitFor({state:'detached'});
  await page.waitForFunction(()=>document.querySelector('#app').style.willChange==='');
  await page.waitForFunction(()=>[...document.querySelectorAll('#app .cab-hero .hglow,#app .cab-hero .hstreak')].every(e=>e.getAnimations().some(a=>a.playState==='running')));

  // Плашка сессии обновляется, когда меняются данные (раньше оставалась прежней)
  await openWithSnapshot(page, page.locator('.cabinet .item[data-page="session"]'));
  await page.locator('.cab-session-hero .rv b').getByText('10', { exact: true }).waitFor();
  snapshot = { ...snapshot, syncedAt: '2026-11-19T07:00:00Z', sections: { ...snapshot.sections, session: [{ ...snapshot.sections.session[0], rows: [['25.11.2026', '09:00', 'Рельсовые цепи', 'Экзамен', 'ауд. 2', '']] }] } };
  await page.evaluate(() => window.studentCabinet.reload());
  await page.waitForFunction(() => document.querySelector('.cab-session-hero .rv b').textContent === '5');
  await page.getByRole('button', { name: 'Назад' }).click();

  // Приказ открывается в отдельном окне, не раздвигая список.
  await page.locator('.cabinet .item[data-page="orders"]').click();
  const row = page.locator('.cab-order').first();
  const head = row.locator('.cab-ohead');
  await settle(page);
  const position = () => row.evaluate(el => {
    const scrollers = [];
    for (let parent = el.parentElement; parent; parent = parent.parentElement) scrollers.push(parent.scrollTop);
    return { top: el.getBoundingClientRect().top, height: el.getBoundingClientRect().height, scrollers };
  });
  const before = await position();
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: appUrl });
  await head.click();
  const dialog = page.locator('dialog.order-reader[open]');
  await dialog.getByRole('heading', { name: 'О переводе на следующий курс' }).waitFor();
  assert.match(await dialog.locator('.ord-scroll').textContent(), /Перевод на второй курс с 1 сентября/);
  assert(await running(page, '.order-reader, .order-reader article') > 0, 'открытие окна анимировано');
  assert.deepEqual(await position(), before, 'открытие не смещает список');
  await dialog.getByRole('button', { name: 'Скопировать' }).click();
  await dialog.getByText('Скопировано', { exact: true }).waitFor();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /104-У/);
  await dialog.getByRole('button', { name: 'Закрыть' }).click();
  await page.locator('dialog.order-reader').waitFor({ state: 'detached' });
  assert.deepEqual(await position(), before, 'закрытие не смещает список');
  assert.equal(await head.evaluate(el => el === document.activeElement), false, 'после касания строка не остаётся в фокусе');
  await head.focus();
  await page.keyboard.press('Enter');
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog.order-reader').waitFor({ state: 'detached' });
  assert.equal(await head.evaluate(el => el === document.activeElement), true, 'при управлении клавиатурой фокус возвращается');
  // при нажатии строка приказа не сжимается (общий эффект .item:active шёл вместе с раскрытием — строка дёргалась)
  const cdp = await context.newCDPSession(page);
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.cab-order' });
  await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['active'] });
  await page.waitForTimeout(350);
  assert.equal(await row.evaluate(el => getComputedStyle(el).transform), 'none');
  await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });

  // «Уменьшить движение»: всё сразу, без анимаций
  const calm = await open('reduce');
  t.after(() => calm.context.close());
  await calm.page.locator('.cabinet .item[data-page="orders"]').click();
  await calm.page.locator('.cab-order .cab-ohead').first().click();
  await calm.page.locator('.order-reader[open]').getByRole('button', { name: 'Скопировать' }).waitFor({ timeout: 1000 });
  assert.equal(await running(calm.page, '.order-reader, .order-reader article'), 0);
});

test('PWA: сессия в расписании, вход в кабинет, нижняя панель, две колонки', { timeout: 90000 }, async t => {
  const app = staticApp(resolve(indexFile));
  const appUrl = await address(app);
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await new Promise(done => app.close(done)); });
  const lesson = (start, subject) => ({ number: '1', time: `${start}–09:35`, start, end: '09:35', subject, type: 'Лекция', room: '1101', extra: '' });
  const week = monday => ({ monday, url: 'x', days: [0, 1, 2, 3, 4, 5].map(idx => ({ idx, name: '', date: '', lessons: idx === 2 ? [] : [lesson('08:00', 'Рельсовые цепи')] })) });
  const data = {
    '/data/index.json': { group: 'СОДП-55у', bot: 'sodp55u_bot', relay: '', pub: '', vapid: '', teachers: [] },
    '/data/g.json': { type: 'group', name: 'СОДП-55у', weeks: [week('2026-11-16'), week('2026-11-23')] },
    '/data/changes.json': { items: [] }, '/data/meta.json': { updated: '2026-11-19T07:00:00+04:00' },
  };
  const key = `sc_00000000-0000-0000-0000-000000000000.${'a'.repeat(43)}`;
  const snapshot = { version: 1, status: 'ready', syncedAt: '2026-11-19T05:00:00Z', sections: {
    session: [{ columns: ['Дата', 'Время', 'Дисциплина', 'Вид', 'Аудитория', 'Преподаватель'], rows: [
      ['18.11.2026', '10:00', 'Рельсовые цепи', 'Экзамен', 'ауд. 2305', 'Иванов Иван Иванович']] }],
    grades: [], profile: [{ columns: ['Поле', 'Значение'], rows: [['Имя', 'Иван Соколов']] }], trajectory: [], plan: [], group: [], orders: [] } };
  const route = context => context.route('**/*', r => {
    const url = new URL(r.request().url());
    if (url.origin !== appUrl) return r.abort();
    if (data[url.pathname]) return r.fulfill({ json: data[url.pathname] });
    if (url.pathname === '/cabinet-config.json') return r.fulfill({ json: { server: appUrl } });
    if (url.pathname === '/cabinet/v1/snapshot') return r.fulfill({ json: snapshot });
    if (url.pathname === '/cabinet/v1/notify') return r.fulfill({ json: { notify: true } });
    return r.continue();
  });
  const connect = context => context.addInitScript(([key, address]) => {
    localStorage.setItem('student-cabinet-connection', JSON.stringify({ address, key }));
  }, [key, appUrl]);

  // Экран входа: пояснение, польза и про пароль — официально, на «вы»
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  t.after(() => guest.close());
  await route(guest);
  const login = await guest.newPage();
  await login.goto(`${appUrl}/?now=2026-11-18T08:30`);
  // нижняя панель: шрифт не меньше 11,5 px, подписи не обрезаются (у «Личного кабинета» — в две строки)
  const labels = ['Расписание', 'Преподаватели', 'Личный кабинет', 'Настройки'];
  const nav = login.locator('.tabs');
  assert.equal(await nav.locator('.tab').count(), labels.length);
  assert.deepEqual(
    (await nav.locator('.tab .tl:not([aria-hidden="true"])').allTextContents()).map(text => text.trim()),
    labels
  );
  for (const name of labels) {
    assert.equal(await nav.getByRole('button', { name, exact: true }).count(), 1, name);
  }
  // Для проверки размеров учитываем оба начертания, даже если одно скрыто от скринридера.
  const captions = await login.evaluate(() => [...document.querySelectorAll('.tabs .tab .tl')].map(el => ({
    text: el.textContent.trim(), size: parseFloat(getComputedStyle(el).fontSize), fits: el.scrollWidth <= el.clientWidth + 1 })));
  assert(captions.every(x => x.size >= 11.5 && x.fits), JSON.stringify(captions));
  await login.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
  await login.getByRole('heading', { name: 'Вход в личный кабинет', exact: true }).waitFor();
  const intro = await login.locator('.cabinet').innerText();
  assert.match(intro, /Подключите личный кабинет ПривГУПС/);
  assert.match(intro, /Пароль не сохраняется ни в приложении, ни на сервере/);
  for (const height of [844, 667]) {   // обычный телефон и невысокий (iPhone SE): вход без прокрутки
    await login.setViewportSize({ width: 390, height }); await login.waitForTimeout(300);
    assert(await login.evaluate(() => document.scrollingElement.scrollHeight <= innerHeight + 1), `прокрутки нет при высоте ${height}`);
  }
  await login.setViewportSize({ width: 390, height: 844 }); await login.waitForTimeout(300);
  const form = await login.locator('.cabinet-form').boundingBox(), vh = 844;
  assert(Math.abs(form.y + form.height / 2 - vh / 2) < 90, 'форма входа — по центру экрана');
  assert.doesNotMatch(intro, /\bты\b|\bтвой\b|\bнажимай\b/i, 'обращение на «вы»');

  // Подключённый кабинет: экзамен — карточкой в своём дне (день без пар — без «Пар нет»), отметка в полосе дней
  const student = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  t.after(() => student.close());
  await route(student);
  await connect(student);
  const page = await student.newPage();
  await page.goto(`${appUrl}/?now=2026-11-17T08:30`);
  await page.locator('.cabinet').waitFor({ state: 'detached' }).catch(() => {});
  await page.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
  await page.locator('.cab-card').waitFor();
  await page.getByRole('button', { name: 'Расписание', exact: true }).click();
  const wed = page.locator('.days .day[data-d="2"]');
  await wed.locator('.dots i.k-exam').waitFor();
  assert.match(await wed.getAttribute('aria-label'), /сессия/);
  await wed.click();
  const card = page.locator('.page.cur .excard');
  await card.waitFor();
  assert.match(await card.innerText(), /10:00[\s\S]*Экзамен[\s\S]*Рельсовые цепи[\s\S]*ауд\. 2305 · Иванов И\. И\./i);
  assert.equal(await page.locator('.page.cur .empty').count(), 0, 'в день экзамена без пар нет надписи «Пар нет»');
  await card.click();
  await page.locator('.cabinet .cab-session-hero, .cabinet .cab-exam').first().waitFor();

  // Компьютер: расписание в две колонки — день и «Сейчас» слева, сессия и пары справа
  const desk = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'block' });
  t.after(() => desk.close());
  await route(desk);
  await connect(desk);
  const wide = await desk.newPage();
  await wide.goto(`${appUrl}/?now=2026-11-18T08:30`);
  await wide.locator('.page.cur .excard').waitFor();
  const box = async s => wide.locator(`.page.cur ${s}`).first().boundingBox();
  const side = await box('.dayhead'), main = await box('.excard');
  assert(main.x > side.x + side.width, 'сессия и пары — справа от заголовка дня');
  assert(Math.abs(main.y - side.y) < 60, 'колонки начинаются вровень');
});

test('PWA: старая копия зачётки и лента переходят на курсы без повторных событий', { timeout: 45000 }, async t => {
  const app = staticApp(resolve(indexFile));
  const appUrl = await address(app);
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await new Promise(done => app.close(done)); });
  const page = await browser.newPage({ viewport: {width: 350, height: 720}, serviceWorkers: 'block' });
  const columns = ['Дисциплина', 'Форма контроля', 'Дата', 'Результат'];
  const first = {title: '1 семестр', columns, rows: [['Схемотехника', 'Зачёт', '20.12.2025', 'Зачтено']]};
  const second = {title: '1 семестр', columns, rows: [['Схемотехника', 'Зачёт', '20.12.2026', 'Зачтено']]};
  let snapshot = {version: 1, status: 'ready', syncedAt: '2026-12-20T08:00:00Z', sections: {grades: [first, second]}};
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== appUrl) return route.abort();
    if (url.pathname === '/cabinet/v1/snapshot') return route.fulfill({ json: snapshot });
    return route.continue();
  });
  await page.addInitScript(({address, snapshot}) => {
    const id = 'sc_00000000-0000-0000-0000-000000000000';
    const suffix = ':' + address + '/cabinet/v1/snapshot|' + id;
    if (localStorage['cabinet-snapshot' + suffix]) return;
    const known = '1 семестр|Схемотехника|Зачёт|Зачтено';
    localStorage['student-cabinet-connection'] = JSON.stringify({address, key: id + '.' + 'a'.repeat(43)});
    localStorage['cabinet-snapshot' + suffix] = JSON.stringify({snapshot});
    localStorage['cabinet-grades-known' + suffix] = JSON.stringify([known, known]);
    localStorage['cabinet-grade-events' + suffix] = JSON.stringify([{id: known, ts: new Date().toISOString(),
      subject: 'Схемотехника', form: 'Зачёт', result: 'Зачтено', semester: '1 семестр', date: '20 дек 2026'}]);
  }, {address: appUrl, snapshot});
  await page.goto(`${appUrl}/?now=2026-12-20T12:00`);
  await page.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
  await page.locator('.cabinet .item[data-page="grades"]').click();
  await page.getByText(/нет данных о курсах/).waitFor();
  const next = [{...second, course: 2, term: 1, title: '3 семестр'}, {...first, course: 1, term: 1}];
  snapshot = {...snapshot, syncedAt: '2026-12-20T09:00:00Z', sections: {grades: next}};
  await page.evaluate(() => window.studentCabinet.reload());
  await page.locator('[data-cab="gradecourse"].on').waitFor();
  const feed = () => page.evaluate(() => window.studentCabinet.feedItems().map(e => [e.semester, e.result]));
  assert.deepEqual(await feed(), [['2 курс · 1 семестр', 'Зачтено']]);
  const dots = page.locator('.cabinet .cab-dot');
  const course = page.locator('[data-cab="gradecourse"]');
  const term = page.locator('[data-cab="gradesem"]');
  const readCount = n => page.waitForFunction(count =>
    JSON.parse(localStorage[Object.keys(localStorage).find(k => k.startsWith('cabinet-grade-events:'))])
      .filter(e => e.seen).length === count, n);
  await readCount(1);
  assert.equal(await dots.count(), 0);
  await course.last().click();
  assert.equal(await page.locator('.cab-fresh').count(), 0);
  next[0].rows = [['Схемотехника', 'Зачёт', '20.12.2026', 'Хорошо']];
  next.push({...next[0], title: '4 семестр', term: 2, rows: [['Практикум', 'Экзамен', '01.06.2027', 'Отлично']]});
  snapshot.syncedAt = '2026-12-20T10:00:00Z';
  await page.evaluate(() => window.studentCabinet.reload());
  await course.first().locator('.cab-dot').waitFor();
  assert.equal(await dots.count(), 1);
  await course.first().click();
  await readCount(2);
  assert.equal(await term.last().getAttribute('aria-pressed'), 'true');
  assert.equal(await term.first().locator('.cab-dot').count(), 1);
  assert.equal(await course.first().locator('.cab-dot').count(), 1);
  await term.first().click();
  await readCount(3);
  assert.equal(await dots.count(), 0);
  await page.reload();
  await page.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
  await page.locator('.cabinet .item[data-page="grades"]').click();
  await course.first().waitFor();
  assert.equal(await dots.count(), 0);
  assert.equal(await page.locator('.cab-fresh').count(), 0);
  next[1].rows = [['Схемотехника', 'Зачёт', '20.12.2025', 'Хорошо']];
  snapshot.syncedAt = '2026-12-20T11:00:00Z';
  await page.evaluate(() => window.studentCabinet.reload());
  await course.last().locator('.cab-dot').waitFor();
  await course.last().click();
  await readCount(4);
  assert.equal(await dots.count(), 0);
  assert.deepEqual(await feed(), [['2 курс · 1 семестр', 'Зачтено'], ['2 курс · 1 семестр', 'Хорошо'],
    ['2 курс · 2 семестр', 'Отлично'], ['1 курс · 1 семестр', 'Хорошо']]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
});

test('PWA: ближайший зачёт пропускает сданные и закончившиеся пары по Самаре', { timeout: 45000 }, async t => {
  const app = staticApp(resolve(indexFile));
  const appUrl = await address(app);
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await new Promise(done => app.close(done)); });
  const page = await browser.newPage({ viewport: {width: 390, height: 844}, serviceWorkers: 'block', timezoneId: 'America/Los_Angeles' });
  const session = { columns: ['Дата', 'Время', 'Дисциплина', 'Вид'], rows: [
    ['25.12.2026', '08:30–10:00', 'Схемотехника', 'Зачёт'],
    ['25.12.2026', '10:10–11:40', 'Схемотехника', 'Зачёт'],
    ['25.12.2026', '09:35 - 11:05', 'Практикум', 'Экзамен'],
    ['26.12.2026', '08:30—10:00', 'Моделирование', 'Зачёт'],
  ] };
  const grades = { title: '3 семестр', course: 2, term: 1, columns: ['Дисциплина','Форма контроля','Дата','Результат'],
    rows: [['Схемотехника', 'Зачёт', '25.12.2026', 'Зачтено']] };
  const snapshot = { version: 1, status: 'ready', syncedAt: '2026-12-25T07:05:00Z', sections: { grades: [grades], session: [session] } };
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== appUrl) return route.abort();
    if (url.pathname === '/data/g.json') return route.fulfill({ json: {type: 'group', name: 'Тест', weeks: []} });
    if (url.pathname === '/cabinet-config.json') return route.fulfill({json: {server: appUrl}});
    if (url.pathname === '/cabinet/v1/login') return route.fulfill({json: {key: `sc_00000000-0000-0000-0000-000000000000.${'a'.repeat(43)}`, snapshot}});
    if (url.pathname === '/cabinet/v1/snapshot') return route.fulfill({json: snapshot});
    return route.continue();
  });
  await page.goto(`${appUrl}/?now=2026-12-25T11:05`);
  await page.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
  await enterCredentials(page, 'demo', 'fictional-password');
  const link = page.locator('.cabinet .item[data-page="session"]');
  await link.getByText(/завтра.*Моделирование/).waitFor();
  assert.match(await page.locator('.cab-hero .hn.cab-bad').innerText(), /Моделирование/);
  await link.click();
  const hero = page.locator('.cab-session-hero');
  await hero.getByText('Моделирование', {exact: true}).waitFor();
  assert.equal(await hero.locator('.rv b').textContent(), '1');
  assert.equal(await page.locator('.cab-exam .cab-mark', {hasText: 'Зачтено'}).count(), 2);
  // Без оценки текущая пара остаётся до конца, завершённая утренняя не возвращается.
  grades.rows = [];
  await page.evaluate(() => window.studentCabinet.reload());
  await hero.getByText('Схемотехника', {exact: true}).waitFor();
  assert.match(await hero.innerText(), /10:10/);
  session.rows = [session.rows[2]];
  await page.evaluate(() => window.studentCabinet.reload());
  await hero.waitFor({state: 'detached'});
  assert.equal(await page.locator('.cab-exam').count(), 1);
});

test('PWA: обновление свайпом — сервер идёт на сайт, приложение дожидается новой копии', { timeout: 90000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sodp55u-cabinet-'));
  const marks = { А: 'Отлично' };
  const portal = createMockPortal({ students: students(), marks });
  const browser = await launchBrowser();
  const options = { origin: await portal.listen(), ...parser(browser) };
  const store = await openStore(dir, { keyFile: join(dir, '..', `${dir.split(sep).pop()}.key`) });
  const app = staticApp(resolve(indexFile));
  const appUrl = await address(app);
  const refreshes = [];
  const api = makeApi(store, new Set([appUrl]), {
    signIn: credentials => signInToPortal(credentials, options),
    onConnected: id => { store.find(id).then(a => syncAll(store, options, [a])); },
    onRefresh: account => { refreshes.push(Date.now()); return syncAll(store, options, [account]); },
  });
  const apiUrl = await address(api);
  t.after(async () => {
    await browser.close(); await portal.close();
    await Promise.all([app, api].map(server => new Promise(done => server.close(done))));
    await rm(dir, { recursive: true, force: true });
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (![appUrl, apiUrl].includes(url.origin)) return route.abort();
    if (url.origin === appUrl && url.pathname === '/cabinet-config.json') return route.fulfill({ json: { server: apiUrl } });
    return route.continue();
  });
  const page = await context.newPage();
  const toasts = [];
  await page.exposeFunction('__toast', text => toasts.push(text));
  await page.goto(`${appUrl}/?now=2026-11-19T09:00`);
  await page.evaluate(() => { const s = window.sodp; const old = s.toast; s.toast = text => { window.__toast(text); return old(text); }; });
  await page.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
  await enterCredentials(page, 'alice', 'fictional-alice');
  await page.locator('.cab-card').getByText('Студент А', { exact: true }).waitFor({ timeout: 20000 });
  await page.locator('.cabinet .item[data-page="grades"]').click();
  await page.getByText('Отлично', { exact: true }).first().waitFor({ timeout: 20000 });

  // на сайте появилась новая оценка — свайп вниз (то же, что зовёт жест приложения)
  marks.А = 'Хорошо';
  assert.equal(await page.evaluate(() => window.studentCabinet.refresh()), true, 'сервер принял обновление');
  await page.getByText('Хорошо', { exact: true }).first().waitFor({ timeout: 30000 });
  await waitFor(() => toasts.some(x => /Кабинет обновлён|Новая оценка/.test(x)), 20000);
  assert.equal(refreshes.length, 1);
  assert(!toasts.some(x => /отвечает долго|не ответил|Нет связи/.test(x)), toasts.join(' | '));
});

test('сбой входа: причина в журнале сервера (без пароля), в приложении — понятное сообщение', { timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'sodp55u-cabinet-'));
  const store = await openStore(join(root, 'state'), { keyFile: join(root, 'state.key') });
  const app = staticApp(resolve(indexFile));
  const appUrl = await address(app);
  const logged = [];
  const original = console.error;
  console.error = (...args) => { logged.push(args.join(' ')); };
  const api = makeApi(store, new Set([appUrl]), {
    signIn: async ({ password }) => { throw new Error(`страница входа без формы (пароль ${password} не должен попасть в журнал)`); },
  });
  const apiUrl = await address(api);
  const browser = await launchBrowser();
  t.after(async () => {
    console.error = original;
    await browser.close();
    await Promise.all([app, api].map(server => new Promise(done => server.close(done))));
    await rm(root, { recursive: true, force: true });
  });
  let proxyDown = false;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (![appUrl, apiUrl].includes(url.origin)) return route.abort();
    if (url.origin === appUrl && url.pathname === '/cabinet-config.json') return route.fulfill({ json: { server: apiUrl } });
    if (proxyDown && url.origin === apiUrl) return route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>502 Bad Gateway</h1>' });
    return route.continue();
  });
  const page = await context.newPage();
  await page.goto(`${appUrl}/?now=2026-11-19T09:00`);
  await page.getByRole('button', { name: 'Личный кабинет', exact: true }).click();
  await enterCredentials(page, 'alice', 'secret-pass-123');
  await page.getByText(/Сайт университета сейчас не отвечает или вернул ошибку/).waitFor();
  const line = logged.find(x => x.includes('Вход не удался'));
  assert(line, logged.join('\n'));
  assert.match(line, /portal_unavailable.*страница входа без формы/);
  assert(!line.includes('secret-pass-123') && !line.includes('alice'), line);
  // сервер кабинета не запущен — прокси отвечает 502
  proxyDown = true;
  await enterCredentials(page, 'alice', 'secret-pass-123');
  await page.getByText('Сервер кабинета не отвечает. Попробуйте позже.', { exact: true }).waitFor();
});


test('все экраны: эффект нажатия не совпадает с раскрытием или ростом строки', { timeout: 600000 }, async t => {
  // Как в «Приказах»: строка сжималась от нажатия и одновременно раскрывалась — «дёргалась». Обходим все экраны,
  // нажимаем каждый вид элемента с удержанием (как пальцем) и по кадрам сверяем: сжатие (transform) у нажатого
  // или его предков и смену размера раскладки той же строки (offsetHeight — без учёта transform).
const L = (n, s, e, subject, type, room, extra) => ({ number: String(n), time: `${s}–${e}`, start: s, end: e, subject, type, room, extra });
  const lessons = [L(1,'08:00','09:35','Рельсовые цепи','Лекция','ауд. 2305','Иванов Иван Иванович'), L(2,'09:50','11:25','Теория передачи сигналов','Практика','ауд. 1101','Петров Пётр Петрович'), L(3,'11:55','13:30','Математическое моделирование систем и процессов','Лабораторная работа','ауд. 3105','Сидорова Анна Сергеевна'), L(4,'13:45','15:20','Основы теории надежности','Лекция','ауд. 2210','Иванов Иван Иванович')];
  const week = m => ({ monday: m, url: 'x', days: [0,1,2,3,4,5].map(idx => ({ idx, name: '', date: '', lessons })) });
  const teachers = ['Иванов Иван Иванович', 'Петров Пётр Петрович', 'Сидорова Анна Сергеевна'];
  const data = { '/data/index.json': { group: 'СОДП-55у', bot: 'b', relay: '', pub: '', vapid: '', teachers: teachers.map((name, i) => ({ id: 't' + i, name })) },
    '/data/g.json': { type: 'group', name: 'СОДП-55у', weeks: [week('2026-11-16'), week('2026-11-23')] },
    '/data/changes.json': { items: [{ kind: 'room', date: '2026-11-20', start: '09:50', subject: 'Теория передачи сигналов', type: 'практика', room: '1101', teacher: '', old: '1204', new: '1101', ts: '2026-11-20T07:00:00' }, { kind: 'cancel', date: '2026-11-21', start: '08:00', subject: 'Рельсовые цепи', type: 'лекция', room: '', teacher: '', old: '', new: '', ts: '2026-11-19T18:00:00' }] },
    '/data/meta.json': { updated: '2026-11-20T09:00:00+04:00' } };
  for (let i = 0; i < teachers.length; i++) data[`/data/t${i}.json`] = { type: 'teacher', name: teachers[i], weeks: [week('2026-11-16'), week('2026-11-23')] };
  
  const app = createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (data[p]) return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data[p]));
    const f = resolve(indexFile, p === '/' ? 'index.html' : '.' + p);
    let b; try { b = await readFile(f); } catch { return res.writeHead(404).end(); }
    res.writeHead(200, { 'Content-Type': { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }[extname(f)] || 'application/octet-stream' }).end(b);
  });
  const url = `${await address(app)}/?now=2026-11-20T10:05`;
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await new Promise(done => app.close(done)); });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.route('https://cab.example/**', route => route.abort());
  await ctx.addInitScript(() => {
    const key = `sc_00000000-0000-0000-0000-000000000000.${'a'.repeat(43)}`, address = 'https://cab.example';
    localStorage.setItem('student-cabinet-connection', JSON.stringify({ address, key }));
    const g = ['Дисциплина', 'Форма контроля', 'Дата', 'Результат', 'Преподаватель'];
    const long = 'Перевести студентов, успешно выполнивших учебный план, на следующий курс обучения в соответствии с решением учёного совета. ';
    const snapshot = { version: 1, status: 'ready', syncedAt: '2026-11-20T05:00:00Z', sections: {
      grades: [{ title: '3 семестр', columns: g, rows: [['Рельсовые цепи', 'Экзамен', '18.11.2026', 'Отлично', 'Иванов И. И.'], ['Теория передачи сигналов', 'Зачёт', '14.11.2026', 'Зачтено', 'Петров П. П.']] }, { title: '2 семестр', columns: g, rows: [['Электротехника', 'Экзамен', '25.06.2026', 'Хорошо', 'Сидорова А. С.']] }],
      session: [{ columns: ['Дата','Время','Дисциплина','Вид','Аудитория','Преподаватель'], rows: [['20.11.2026','15:30','Рельсовые цепи','Консультация','ауд. 2','Иванов И. И.'], ['25.11.2026','09:00','Рельсовые цепи','Экзамен','ауд. 2','Иванов И. И.']] }],
      orders: [{ columns: ['Дата','Номер приказа','Название','Содержание'], rows: [['03.09.2026','104-У','О переводе на следующий курс', long.repeat(2)], ['09.08.2024','928/4','Приказ о зачислении', long]] }],
      plan: [{ columns: ['Индекс','Дисциплина','Часы','Период','Вид контроля'], rows: [['Б1.О.12','Рельсовые цепи','108','3 семестр','Экзамен'], ['Б1.О.15','Метрология','72','4 семестр','Зачёт']] }],
      trajectory: [{ title: '2026/2027 (зимний)', columns: ['Дисциплина','Контроль'], rows: [['Рельсовые цепи','Экзамен · 108 ч. / 3 з.е'], ['Статус семестра','Обучение продолжается']] }, { title: '2025/2026 (летний)', columns: ['Дисциплина','Контроль'], rows: [['Электротехника','Экзамен · 108 ч. / 3 з.е']] }],
      profile: [{ columns: ['Поле','Значение'], rows: [['Имя','Иван Соколов'], ['Группа','СОДП-55у'], ['Курс','2']] }],
      group: [{ columns: ['ФИО','Телефон','День рождения'], rows: [['Алексеева Анна Игоревна','+7 900 000-00-01','01.02.2005'], ['Соколов Иван Сергеевич','','']] }] } };
    localStorage.setItem(`cabinet-snapshot:${address}/cabinet/v1/snapshot|${key.split('.')[0]}`, JSON.stringify({ etag: '', snapshot }));
  });
  const page = await ctx.newPage();
  page.on('dialog', d => d.dismiss());
  await page.goto(url); await page.waitForTimeout(1500);
  // Нажимаемые элементы на экране: уникальный путь для повторного поиска
  const candidates = () => page.evaluate(() => {
    const sel = '#app [data-act], #app [data-cab], #app button, #app [role="button"], #app [role="switch"]';
    const seen = new Set(), out = [];
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight - 90) continue;
      if (el.closest('[inert], [aria-hidden="true"]')) continue;
      const act = el.dataset.act || el.dataset.cab || el.getAttribute('role') || el.tagName.toLowerCase();
      if (/^(back|disconnect|retry|relogin|copy|week|install|site|reload|ndel|nclear)$/.test(act)) continue;   // уводят или ломают сценарий
      const sig = `${act}|${el.className}`.slice(0, 80);
      if (seen.has(sig)) continue; seen.add(sig);
      el.setAttribute('data-audit', sig);
      out.push({ i: sig, act, cls: String(el.className).slice(0, 40), text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 28) });
    }
    return out;
  });
  // Нажать с удержанием 150 мс и записать по кадрам: масштаб нажатого и его предков, размер «строки»
  async function press(i) {
    const loc = page.locator(`[data-audit=${JSON.stringify(i)}]`).first();
    if (!(await loc.count())) return null;
    const box = await loc.boundingBox({ timeout: 2000 }).catch(() => null); if (!box) return null;
    await page.evaluate((i) => {
      const el = document.querySelector(`[data-audit=${JSON.stringify(i)}]`);
      const row = el.closest('.item, li, .card, .srow, .cab-step, .cab-order, .excard, .hero, .nc, .ncw, .tcard, section, .list') || el;
      window.__a = { el, row, f: [] }; const t0 = performance.now();
      const chain = []; for (let x = el; x && x !== document.body; x = x.parentElement) chain.push(x);
      const tick = (t) => {
        const a = window.__a; if (!a) return;
        const scaled = chain.filter(x => x.isConnected).map(x => getComputedStyle(x).transform).filter(t => /^matrix\((?!1, 0, 0, 1,)/.test(t));
        // размер раскладки (без transform): сжатие от нажатия его не меняет, а раскрытие/рост — меняет
        const ok = row.isConnected && el.isConnected;
        a.f.push({ t: t - t0, scaled: scaled.length, h: ok ? row.offsetHeight : null, w: ok ? row.offsetWidth : null, gone: !el.isConnected });
        if (t - t0 < 700) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, i);
    await page.mouse.move(box.x + Math.min(30, box.width / 2), box.y + box.height / 2);
    await page.mouse.down(); await page.waitForTimeout(150); await page.mouse.up();
    await page.waitForTimeout(650);
    return page.evaluate(() => { const a = window.__a; window.__a = null; return a.f; });
  }
  const results = [];
  async function auditScreen(name, open) {
    await open(); await page.waitForTimeout(700);
    const list = await candidates();
    for (const c of list) {
      // каждый элемент — с того же экрана
      await open(); await page.waitForTimeout(500);
      await candidates();
      const f = await press(c.i);
      // После замера закрываем модальное окно, чтобы оно не перекрывало навигацию.
      const reader = page.locator('dialog.order-reader[open]');
      if (await reader.count()) {
        await reader.getByRole('button', { name: 'Закрыть' }).click();
        await page.locator('dialog.order-reader').waitFor({ state: 'detached' });
      }
      if (!f) continue;
      const base = f.find(x => x.h != null);
      const both = f.filter(x => x.scaled && x.h != null && base && Math.abs(x.h - base.h) > 2);
      const pressed = f.some(x => x.scaled);
      const resized = f.some(x => x.h != null && base && Math.abs(x.h - base.h) > 2 && !x.gone);
      results.push({ screen: name, ...c, pressed, resized, conflict: both.length });
    }
  }
  const tab = (t) => async () => { await page.locator(`.tabs .tab[data-tab="${t}"]`).click(); await page.waitForTimeout(300); await page.evaluate(() => scrollTo(0, 0)); };
  const cab = (p) => async () => { await tab('cabinet')(); if (p) await page.evaluate((p) => window.sodp.go('cabinet', 'cab:' + p, false), p); };
  await auditScreen('Расписание', async () => { await page.goto(url); await page.waitForTimeout(1200); });
  await auditScreen('Преподаватели', tab('teachers'));
  await auditScreen('Преподаватель', async () => { await tab('teachers')(); await page.locator('#app .item').first().click(); await page.waitForTimeout(800); });
  await auditScreen('Кабинет', cab(''));
  for (const p of ['grades', 'session', 'trajectory', 'plan', 'group', 'orders', 'profile']) await auditScreen(`Кабинет: ${p}`, cab(p));
  await auditScreen('Настройки', tab('settings'));
  await auditScreen('Уведомления', async () => { await page.goto(url); await page.waitForTimeout(1200); await page.locator('[data-act="notif"]').first().click(); await page.waitForTimeout(800); });
  assert(results.length >= 25, `проверено мало элементов: ${results.length}`);
  const bad = results.filter(r => r.conflict).map(r => `${r.screen}: [${r.act}] .${r.cls} «${r.text}»`);
  assert.deepEqual(bad, [], 'сжатие при нажатии совпало с раскрытием строки');
});

test('PWA: настройки уведомлений раскрываются без пересчёта положения соседей', { timeout: 35000 }, async t => {
  const app = staticApp(resolve(indexFile));
  const appUrl = await address(app);
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await new Promise(done => app.close(done)); });
  const pageFor = async reducedMotion => {
    const context = await browser.newContext({
      viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true,
      hasTouch: true, serviceWorkers: 'block', reducedMotion
    });
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === appUrl ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(`${appUrl}/?now=2026-12-18T08:30`);
    await page.locator(".tabs .tab[data-tab=settings]").click();
    await page.locator('#ncard .nhead').waitFor();
    return page;
  };
  const page = await pageFor('no-preference');
  const done = () => page.waitForFunction(() => !document.querySelector('#ncard[data-folding]'));
  const check = await page.locator('#ncard').evaluate(card => {
    const slot = card.parentElement;
    const following = slot.nextElementSibling;
    const head = card.querySelector('.nhead'), body = card.querySelector('.nfold');
    const before = following.getBoundingClientRect().top;
    const shadow = getComputedStyle(card).boxShadow;
    head.click();
    const clock = card.getAnimations().find(animation => animation.effect.getKeyframes().some(frame => 'clipPath' in frame));
    const duration = clock.effect.getTiming().duration;
    const edge = slot.querySelector('.nmotion-edge');
    const fill = slot.querySelector('.nmotion-fill');
    const corner = getComputedStyle(card).borderBottomLeftRadius;
    const effects = [clock, ...following.getAnimations(), ...edge.getAnimations(), ...fill.getAnimations()];
    for (const effect of effects) effect.pause();
    const samples = [];
    for (let i=0; i<=12; i++) {
      for (const effect of effects) effect.currentTime = duration*i/12;
      samples.push({ layout:following.offsetTop, y:following.getBoundingClientRect().top,
        edge:edge.getBoundingClientRect().bottom, scroll:scrollY, shadow:getComputedStyle(card).boxShadow,
        bodyLayout:body.offsetHeight, cardLayout:card.offsetHeight,
        seam:edge.getBoundingClientRect().top-fill.getBoundingClientRect().bottom,
        corner:getComputedStyle(edge).borderBottomLeftRadius, edgeHeight:edge.getBoundingClientRect().height,
        edgeOpacity:getComputedStyle(edge).opacity });
    }
    const originalBody = body;
    for (const effect of effects) effect.currentTime = duration*.4;
    const mid = following.getBoundingClientRect().top;
    head.click();
    const reversed = clock.playbackRate < 0 && Math.abs(mid-following.getBoundingClientRect().top)<1;
    head.click();
    const resumed = clock.playbackRate > 0;
    for (const effect of effects) effect.finish();
    return { before, samples, reversed, resumed, shadow, corner, same:originalBody === card.querySelector('.nfold') };
  });
  assert(check.reversed && check.resumed && check.same, 'быстрый повтор не пересоздаёт карточку');
  assert(Math.abs(check.before-check.samples[0].y)<1, 'первый кадр не двигает соседей резко');
  assert(check.samples.at(-1).y-check.samples[0].y>35, 'соседи визуально следуют за карточкой');
  assert(check.samples.every(p => p.layout===check.samples[0].layout && p.scroll===check.samples[0].scroll
    && p.bodyLayout===check.samples[0].bodyLayout && p.cardLayout===check.samples[0].cardLayout),
    'размер карточки, раскладка соседей и прокрутка не меняются на кадрах');
  assert(check.samples.every(p => Math.abs((p.y-p.edge)-(check.samples[0].y-check.samples[0].edge))<1),
    'расстояние от нижней границы карточки до следующего блока постоянно');
  assert(check.samples.every(p => p.shadow === check.shadow), 'сохраняется настоящая тень карточки');
  assert(check.samples.every(p => p.corner === check.corner && p.edgeHeight === check.samples[0].edgeHeight
    && p.edgeOpacity === '1' && Math.abs(p.seam) < 1), 'скругление не сжимается, не исчезает и не отрывается от карточки');
  await done();
  const head = page.locator('#ncard .nhead'), body = page.locator('#nfold');
  assert.equal(await head.getAttribute('aria-expanded'), 'true');
  await head.evaluate(el => el.click());
  await done();
  assert.equal(await body.isHidden(), true);
  assert.equal(await body.getAttribute('inert'), '');
  assert.equal(await page.locator('[data-nmotion], .nmotion-skin').count(), 0);
  const reduced = await pageFor('reduce');
  await reduced.locator('#ncard .nhead').evaluate(el => el.click());
  assert.equal(await reduced.locator('#nfold').isVisible(), true);
  assert.equal(await reduced.locator('[data-nmotion]').count(), 0);
});

test('PWA: прокрученная форма уведомлений закрывается без скачка в последнем кадре', { timeout: 35000 }, async t => {
  const app = staticApp(resolve(indexFile));
  const url = await address(app);
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await new Promise(done => app.close(done)); });
  for (const [width, height] of [[402,874], [375,667], [320,568]]) {
    const page = await browser.newPage({ viewport:{width,height}, deviceScaleFactor:3, isMobile:true,
      hasTouch:true, serviceWorkers:'block', reducedMotion:'no-preference' });
    page.setDefaultTimeout(5000);
    await page.route('**/*', r => new URL(r.request().url()).origin === url ? r.continue() : r.abort());
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', {value:true});
      localStorage.setItem('nkey', JSON.stringify({k:'1'.repeat(32)}));
      localStorage.setItem('nOpen','1');
    });
    await page.goto(url + '/?n=15.1.1.1&now=2026-12-18T08:30');
    await page.locator('.tabs .tab[data-tab=settings]').click();
    const card = page.locator('#ncard');
    await card.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => scrollTo(0, 200)));
    const sample = await card.evaluate(el => {
      const slot = el.parentElement;
      const pos = () => [slot,slot.previousElementSibling,slot.nextElementSibling].map(e=>e.getBoundingClientRect().top);
      const y = scrollY, start = pos();
      el.querySelector('.nhead').click();
      const first = pos();
      const clock = el.getAnimations().find(a => a.effect.getKeyframes().some(f => 'clipPath' in f));
      const duration = clock.effect.getTiming().duration;
      const effects = document.getElementById('app').getAnimations({subtree:true})
        .filter(a => a.effect.getTiming().fill === 'both' && a.effect.getTiming().duration === duration);
      for (const a of effects) { a.pause(); a.currentTime = duration - 0.1; }
      const last = pos();
      for (const a of effects) a.finish();
      return {y, start, first, last};
    });
    await page.waitForFunction(() => document.querySelector('#nfold').hidden);
    const end = await card.evaluate(el => {
      const slot=el.parentElement;
      return [slot,slot.previousElementSibling,slot.nextElementSibling].map(e=>e.getBoundingClientRect().top);
    });
    assert(sample.y > 0 && end[0] > sample.start[0]+10, 'браузер должен ограничить прокрутку');
    assert(sample.first.every((y,i)=>Math.abs(y-sample.start[i])<1), 'скачок в начале, ширина '+width);
    assert(sample.last.every((y,i)=>Math.abs(y-end[i])<1.1), 'скачок в конце, ширина '+width);
    assert.equal(await page.locator('[data-nmotion], .nmotion-skin').count(),0);
    await page.close();
  }
});

test('PWA: при медленном ответе сохраняется последний выбор напоминания', { timeout: 25000 }, async t => {
  const app = staticApp(resolve(indexFile));
  const url = await address(app);
  const browser = await launchBrowser();
  const first = Promise.withResolvers(), last = Promise.withResolvers();
  t.after(async () => {
    first.resolve(); last.resolve();
    await browser.close(); await new Promise(done => app.close(done));
  });
  const page = await browser.newPage({ serviceWorkers:'block', reducedMotion:'reduce' });
  page.setDefaultTimeout(5000);
  const codes = [];
  await page.route('**/*', async r => {
    const req = r.request();
    if (new URL(req.url()).origin === url) return r.continue();
    if (req.method() !== 'POST') return r.abort();
    const code = JSON.parse(req.postData() || '{}').s;
    if (!code) return r.abort();
    codes.push(code);
    await (codes.length === 1 ? first : last).promise;
    return r.fulfill({ status:200, headers:{'Access-Control-Allow-Origin':'*'}, body:'{}' });
  });
  await page.addInitScript(() => {
    localStorage.setItem('nkey', JSON.stringify({k:'1'.repeat(32)}));
    localStorage.setItem('nOpen','1');
  });
  await page.goto(url+'/?n=15.1.1.1&now=2026-12-18T08:30');
  await page.locator('.tabs .tab[data-tab=settings]').click();
  const select = page.locator('#nmin');
  await select.selectOption('5');
  await waitFor(() => codes.length === 1, 4000);
  await select.selectOption('10');
  await select.selectOption('30');
  await delay(900);
  assert.deepEqual(codes,['5.1.1.1']);
  first.resolve();
  await waitFor(() => codes.length === 2, 4000);
  assert.equal(await page.locator('#nstatus').textContent(),'Сохраняю…');
  assert.equal(await page.evaluate(() => localStorage.getItem('nlocal')),null);
  last.resolve();
  await page.waitForFunction(() => document.querySelector('#nstatus').classList.contains('ok'));
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nlocal')));
  assert.deepEqual(codes,['5.1.1.1','30.1.1.1']);
  assert.equal(saved.code,codes[1]);
  assert.equal(saved.min,30);
});

async function openRefreshTest(t, reducedMotion = "reduce") {
  const app = staticApp(resolve(indexFile));
  const url = await address(app);
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await new Promise(done => app.close(done)); });
  const page = await browser.newPage({ viewport:{width:402,height:874}, deviceScaleFactor:3, isMobile:true,
    hasTouch:true, serviceWorkers:'block', reducedMotion });
  page.setDefaultTimeout(5000);
  const lesson = (start,end,subject) => ({ number:'1', time:start+'–'+end, start,end,subject,type:'Лекция',room:'101',extra:'' });
  const state = {reads:0, saves:[], fail:true, data:{
    '/data/index.json':{group:'Тест',teachers:[],relay:'https://relay.example/test'},
    '/data/meta.json':{updated:'2026-12-18T07:00:00+04:00'},
    '/data/changes.json':{items:[]},
    '/data/g.json':{type:'group', name:'Тест',weeks:[{monday:'2026-12-14',url:'x',
      days:[0,1,2,3,4,5].map(idx=>({idx,name:'',date:'',lessons:[
        lesson('08:00','09:35','Первый предмет'),lesson('09:50','11:25','Второй предмет')]}))}]}
  }};
  await page.addInitScript(() => {
    localStorage.nkey=JSON.stringify({k:'1'.repeat(32)});
    localStorage.nOpen='1';
    Object.defineProperty(navigator,'standalone',{value:true});
  });
  await page.route('**/*',r=>{
    const req=r.request(), u=new URL(req.url());
    if (u.origin===url) {
      if (u.pathname==='/data/g.json') state.reads++;
      if (state.data[u.pathname]) return r.fulfill({json:state.data[u.pathname]});
      return r.continue();
    }
    if (u.hostname==='relay.example' && req.method()==='POST') {
      const code=JSON.parse(req.postData() || '{}').s;
      if (code) {
        state.saves.push(code);
        return r.fulfill({status:state.fail ? 503 : 200, headers:{'Access-Control-Allow-Origin':'*'},body:'{}'});
      }
    }
    return r.abort();
  });
  await page.goto(url+'/?n=15.1.1.1&now=2026-12-18T08:30');
  await page.locator('[data-pager]').waitFor();
  return {page,state};
}

test('PWA: текст пары при раскрытии и закрытии сохраняет свой перенос и положение', {timeout:25000}, async t=>{
  const {page,state}=await openRefreshTest(t,"no-preference");
  for (const day of state.data['/data/g.json'].weeks[0].days)
    for (const lesson of day.lessons) lesson.subject='Эксплуатационные основы систем и устройств железнодорожной автоматики';
  assert(await page.evaluate(()=>window.sodp.refreshGroupSchedule()));
  const card=page.locator('[data-cur] .cc').first();
  await card.waitFor();
  const rowKey=await card.evaluate(e=>e.closest(".row").dataset.row);
  const row=page.locator('[data-cur] .row[data-row="'+rowKey+'"]');
  const normal=()=>row.evaluate(e=>{
    const f=e.querySelector('.cc .lesson-face'), h=f.querySelector('h3'), r=h.getBoundingClientRect(), c=f.getBoundingClientRect();
    return {text:h.textContent,width:r.width,height:r.height,x:r.left-c.left,y:r.top-c.top};
  });
  const initial=await normal();
  async function sample() {
    await row.locator('[data-fx=bubble]').waitFor();
    const seen=await row.evaluate(async e=>{
      let samples=[];
      for(let i=0;i<8;i++){
        await new Promise(requestAnimationFrame);
        const stage=e.querySelector('[data-fx=bubble]');
        if(!stage)break;
        const faces=[...stage.querySelectorAll('.lesson-face')];
        samples.push(faces.map(f=>({transform:getComputedStyle(f).transform,title:getComputedStyle(f.querySelector('h3')).transform,opacity:+getComputedStyle(f).opacity})));
      }
      return samples;
    });
    assert(seen.length>=3, JSON.stringify(seen));
    for (const faces of seen) {
      assert.equal(faces.length,2);
      for (const f of faces) {assert.equal(f.transform,'none');assert.equal(f.title,'none');}
      assert(Math.abs(faces[0].opacity+faces[1].opacity-1)<.02,JSON.stringify(faces));
    }
  }
  await row.locator(".cc").evaluate(e=>e.click());
  await sample();
  await row.locator('[data-fx=bubble]').waitFor({state:'detached'});
  await row.locator('.opened').evaluate(e=>e.click());
  await sample();
  await row.locator('[data-fx=bubble]').waitFor({state:'detached'});
  assert.deepEqual(await normal(),initial);
  // Резкий обратный тап тоже не запускает морфинг надписи.
  await row.locator(".cc").evaluate(e=>e.click());
  await row.locator('[data-fx=bubble]').waitFor();
  await page.waitForTimeout(70);
  await row.locator('.opened').evaluate(e=>e.click());
  await sample();
  await row.locator('[data-fx=bubble]').waitFor({state:'detached'});
  assert.deepEqual(await normal(),initial);
});

test('PWA: пустой файл преподавателя — резервная лента и повтор получения', {timeout:30000}, async t=>{
  const {page,state}=await openRefreshTest(t);
  const name='Смирнова Лариса Борисовна';
  const l={number:'1',time:'12:10–13:40',start:'12:10',end:'13:40',subject:'Эксплуатационные основы',type:'Экзамен',room:'1204',extra:name};
  const w={monday:'2026-12-21',url:'x',days:[{idx:0,name:'',date:'',lessons:[l]}]};
  state.data['/data/index.json'].teachers=[{id:'t10',name,subjects:[l.subject]}];
  state.data['/data/g.json'].weeks.push(w);
  state.data['/data/t10.json']={type:'teacher',name,weeks:[]};
  assert(await page.evaluate(()=>window.sodp.refreshGroupSchedule()));
  await page.locator('.tabs .tab[data-tab=teachers]').tap();
  await page.locator('[data-act=teacher][data-t=t10]').tap();
  await page.locator('.tcard').getByText('Только занятия группы',{exact:false}).waitFor();
  await page.locator('[data-cur]').getByText(l.subject,{exact:true}).first().waitFor();
  // Первый вход сразу на ближайшее известное занятие, смена недель работает.
  await page.locator('[data-act=week][data-dir="-1"]').tap();
  await page.waitForFunction(()=>+document.querySelector('[data-cur]')?.dataset.i<7);
  await page.locator('[data-act=week][data-dir="1"]').tap();
  await page.waitForFunction(()=>+document.querySelector('[data-cur]')?.dataset.i>=7);
  await page.locator('.day[data-d="0"]').tap();
  await page.locator('[data-cur]').getByText(l.subject,{exact:true}).first().waitFor();
  await page.locator('.top [data-act="back"]').tap();
  await page.locator('[data-act=teacher][data-t=t10]').waitFor();
  state.data['/data/t10.json']={type:'teacher',name,weeks:[{...w,days:[{...w.days[0],lessons:[{...l,subject:'Другой предмет',extra:'Другая группа'}]}]}]};
  // Через десять минут следующий вход должен повторить запрос, а не навсегда
  // хранить частичную ленту даже если групповой JSON остался прежним.
  await page.evaluate(()=>{const now=Date.now.bind(Date);Date.now=()=>now()+601000;});
  await page.locator('[data-act=teacher][data-t=t10]').tap();
  await page.locator('[data-cur]').getByText('Другой предмет',{exact:true}).first().waitFor();
  assert.equal(await page.locator('.tcard').getByText('Только занятия группы',{exact:false}).count(),0);
  state.data['/data/t10.json'].weeks[0].days[0].lessons[0].subject='Обновлённый предмет';
  assert(await page.evaluate(()=>window.sodp.refreshGroupSchedule()));
  await page.locator('[data-cur]').getByText('Обновлённый предмет',{exact:true}).first().waitFor();
});
test('PWA: обновление расписания без изменений и потеря сети сохраняют раскрытую пару', {timeout:25000}, async t=>{
  const {page,state}=await openRefreshTest(t);
  await page.locator('[data-cur] .cc').first().evaluate(el=>el.click());
  const opened=await page.locator('[data-cur] .opened').first().elementHandle();
  const refresh=()=>page.evaluate(()=>window.sodp.refreshGroupSchedule());
  const results=await page.evaluate(()=>Promise.all([window.sodp.refreshGroupSchedule(),window.sodp.refreshGroupSchedule()]));
  assert.deepEqual(results,[true,true]);
  assert.equal(state.reads,2);
  assert(await opened.evaluate(el=>el.isConnected));
  await page.context().setOffline(true);
  await page.locator('button.offline').waitFor();
  assert.equal(await refresh(),false);
  assert.equal(state.reads,2);
  await page.context().setOffline(false);
  await page.locator('button.offline').waitFor({state:'detached'});
  assert(await opened.evaluate(el=>el.isConnected));
  state.data['/data/g.json'].weeks[0].days[4].lessons[1].subject='Новый предмет';
  assert(await refresh());
  await page.locator('[data-cur]').getByText('Новый предмет',{exact:true}).first().waitFor();
});

test('PWA: ошибка сохранения видна после возврата и доступна повторная отправка', {timeout:20000}, async t=>{
  const {page,state}=await openRefreshTest(t);
  const settings=page.locator('.tabs .tab[data-tab=settings]');
  await settings.tap();
  await page.locator('#nmin').selectOption('30');
  await page.locator('.tabs .tab[data-tab=schedule]').tap();
  await waitFor(()=>state.saves.length===1,4000);
  await settings.tap();
  await page.locator('#nstatus.err').waitFor();
  assert.equal(await page.evaluate(()=>localStorage.getItem('nlocal')),null);
  state.fail=false;
  await page.locator('[data-act=nretry]').tap();
  await page.locator('#nstatus.ok').waitFor();
  assert.deepEqual(state.saves,['30.1.1.1','30.1.1.1']);
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.nlocal).min),30);
});

test('PWA: оценки в UTC и сообщения расписания сравниваются по времени Самары', {timeout:20000}, async t=>{
  const {page}=await openRefreshTest(t);
  await page.evaluate(()=>{
    localStorage.seenChanges='2026-12-18T08:00:00+04:00';
    window.studentCabinet.feedItems=()=>[
      {subject:'Первая',result:'Отлично',ts:'2026-12-18T04:20:00.000Z'},
      {subject:'Вторая',result:'Хорошо',ts:'2026-12-17T21:15:00.000Z'}
    ];
  });
  await page.locator('[data-act=notif]').first().tap();
  const first=page.locator('.nlist').first();
  await first.locator('[data-act=cabgrade]').first().waitFor();
  assert.deepEqual(await first.locator('[data-act=cabgrade] .nc-ts').allTextContents(),['08:20','01:15']);
  assert.equal(await first.locator('.nc').first().getAttribute('data-act'),'cabgrade');
  assert.equal(await first.locator('[data-act=cabgrade].unread').count(),1);
  assert.equal(await page.evaluate(()=>localStorage.seenChanges),'2026-12-18T04:20:00.000Z');
});

test('PWA: после дальнего сдвига ленты день и оба соседа готовы, настройки используют актуальную тему', {timeout:25000}, async t=>{
  const {page}=await openRefreshTest(t);
  const pager=page.locator('[data-pager]');
  await pager.evaluate(el=>{ el.scrollLeft=el.clientWidth; });
  await page.waitForFunction(()=>document.querySelector('[data-cur]')?.dataset.i==='1');
  assert.deepEqual(await pager.evaluate(el=>[0,1,2].map(i=> {
    const day=el.children[i];
    return [day.hasAttribute('data-lazy'),!!day.querySelector('.row'),day.inert];
  })),[[false,true,true],[false,true,false],[false,true,true]]);
  await page.locator('.day[data-d="4"]').tap();
  await page.waitForFunction(()=>document.querySelector('[data-cur]')?.dataset.i==='4');
  assert.equal(await page.locator('.day.on').getAttribute('data-d'),'4');
  await page.waitForTimeout(1100);
  await page.evaluate(()=>localStorage.setItem('theme','dark'));
  await page.locator('.tabs .tab[data-tab=settings]').tap();
  assert.equal(await page.locator('[data-act=theme][aria-pressed=true]').getAttribute('data-v'),'dark');
  assert.equal(await page.locator('#nmin').inputValue(),'15');
  assert.equal(await page.locator('#ncard').count(),1);
});

test('PWA: контроль касаний и движения, отчёт и отзыв доступа', {timeout: 90000}, async t => {
  const app = staticApp(indexFile);
  const url = await address(app) + '/';
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await new Promise(done=>app.close(done)); });
  const ctx=await browser.newContext({viewport:{width:402,height:874},deviceScaleFactor:3,hasTouch:true,serviceWorkers:'block'});
  const marker='};\nwindow.__boot();';
  const html=await readFile(join(indexFile,'index.html'),'utf8');
  assert(html.includes(marker));
  // Только в маршруте локального теста: не включаем owner-доступ в выпущенном приложении.
  const source=html.replace(marker,'\nwindow.__controlFixture={ grant(){ adminStats={today:1,daily:[]};go("stats"); }, revoke(){adminStats=null;controlTest.revoke();phoneTest.revoke();go("settings");}, active:controlTest.active };\n'+marker);
  await ctx.route('**/*', route=>{
    const loc=route.request().url();
    if(loc===url) return route.fulfill({status:200,contentType:'text/html',body:source});
    if(loc.startsWith(url))return route.continue();
    return route.abort();
  });
  const page=await ctx.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(url,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!window.__controlFixture);
  await page.waitForTimeout(1800);
  if(await page.locator('.onb-skip').count()){await page.locator('.onb-skip').click();await page.waitForTimeout(550);}
  assert.equal(await page.locator('[data-control-test]').count(),0);
  await page.evaluate(()=>window.__controlFixture.grant());
  await page.locator('[data-control-test]').waitFor();
  await page.locator('[data-control-test]').click();
  for(const mode of ['blank','static','gesture','live']){
    await page.locator('[data-ct=mode]').selectOption(mode);
    if(mode==='gesture'){
      await page.locator('[data-ct=events]').selectOption('pointer');
      await page.locator('[data-ct=scope]').selectOption('global');
      await page.locator('[data-ct=nav]').selectOption('transform');
    }
    await page.locator('[data-ct=start]').click();
    await page.waitForFunction(()=>document.getElementById('control-stop')?.textContent.includes('5 с покоя'));
    await page.waitForFunction(()=>/касайся \d+\/15/.test(document.getElementById('control-stop')?.textContent ?? ''));
    if(mode==='gesture'){
      await page.frameLocator('#control-frame').locator('[data-dir="1"]').tap();
      await page.waitForTimeout(350);
      await page.frameLocator('#control-frame').locator('[data-dir="-1"]').tap();
    } else await page.touchscreen.tap(200,350);
    await page.waitForTimeout(250);
    await page.locator('#control-stop').click();
    await page.locator('#control-test').waitFor();
    assert.match(await page.locator('#control-test textarea').inputValue(),/После 5 с · .*n=\d+/);
    assert.equal(await page.locator('#control-frame').count(),0);
    assert.equal(await page.evaluate(()=>window.__controlFixture.active()),false);
  }
  // Отдельный макет движения: визуальные полосы, реальные и программные касания.
  for(const kind of ['real','synthetic']){
    await page.locator('[data-ct=mode]').selectOption('motion');
    await page.locator('[data-ct=motion-input]').selectOption(kind);
    await page.locator('[data-ct=start]').click();
    await page.waitForFunction(()=>/касайся \d+\/15/.test(document.getElementById('control-stop')?.textContent ?? ''));
    const frame=page.frameLocator('#control-frame');
    assert.equal(await frame.locator('.motion-dot').count(),3);
    const positions=await frame.locator('.motion-dot').evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).transform));
    await page.waitForTimeout(120);
    assert.notDeepEqual(await frame.locator('.motion-dot').evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).transform)),positions);
    if(kind==='real') await frame.locator('.motion-target').tap();
    await page.waitForTimeout(250);
    assert.match(await page.locator('#control-stop').innerText(),/✓1 ◎1/);
    if(kind==='real') await page.locator('#control-stop').click();
    await page.locator('#control-test').waitFor({timeout:25000});
    const report=(await page.locator('#control-test textarea').inputValue()).split('\n\n').at(-1);
    assert.match(report,new RegExp('программный ввод '+(kind==='synthetic'?'включён':'выключен')));
    assert.match(report,kind==='synthetic'?/Отпускание → обработчик · n=15\b/:/Отпускание → обработчик · n=1\b/);
    assert.match(report,/Порог 1.5× медианы покоя/);
    assert.equal(await page.locator('#control-frame').count(),0);
    assert.equal(await page.evaluate(()=>window.__controlFixture.active()),false);
  }
  await page.locator('[data-ct=mode]').selectOption('blank');
  await page.locator('[data-ct=start]').click();
  await page.locator('#control-stop').click();
  await page.locator('#control-test').waitFor();
  assert.equal(await page.locator('#control-frame').count(),0);
  await page.locator('[data-ct=start]').click();
  await page.evaluate(()=>window.__controlFixture.revoke());
  await page.locator('[data-control-test]').waitFor({state:'hidden'});
  assert.equal(await page.locator('#control-frame').count(),0);
  assert.equal(await page.locator('#control-test').count(),0);
  assert.equal(await page.evaluate(()=>window.__controlFixture.active()),false);
  assert.deepEqual(errors,[]);
});
