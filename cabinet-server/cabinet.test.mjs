import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { createMockPortal } from './mock-portal.mjs';
import { cabinetEvents, checkRelay, sendToBot } from './notify.mjs';
import { collectCabinet, mergeGroup, openPortal, SessionExpired, signInToPortal, SignInFailed } from './portal.mjs';
import { dueAccounts, makeApi, manualRefreshInterval, refreshInterval, refreshIntervalAt, retryDelay, retryDelays, scheduleSync, signInLimiter, syncAll } from './server.mjs';
import { openStore } from './state.mjs';

const indexFile = fileURLToPath(new URL('../', import.meta.url));
const launchBrowser = () => chromium.launch({ executablePath: process.env.CABINET_CHROMIUM_PATH || undefined });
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
  assert.deepEqual(sections.grades.map(section => section.title), ['1 семестр', '2 семестр', '3 семестр']);
  assert.deepEqual(sections.grades[0].columns, ['Дисциплина', 'Форма контроля', 'Часы', 'Зач. ед.', 'Дата', 'Результат', 'Преподаватель']);
  assert.equal(sections.grades[2].rows[0][0], 'Дисциплина А 3', 'скрытый курс тоже прочитан');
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

  // Вход в вуз истёк — обновлять нечего, приложение попросит войти снова
  portal.signOutEverywhere('alice');
  clock += manualRefreshInterval;
  assert.equal((await call('refresh', { method: 'POST', headers: auth })).status, 202);
  await waitFor(() => synced.length === 4);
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

test('вход по паролю, повторный вход и синхронизация двух кабинетов', { timeout: 80000 }, async t => {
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
  assert.deepEqual(a.sections.grades.map(entry => entry.title), ['1 семестр', '2 семестр', '3 семестр']);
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
  await first.locator('[data-cab="gradesem"]', { hasText: '2 семестр' }).click();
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

// mount() загружает снимок сам. Пока он в работе, reload() пропускает повторный запрос.
// Перед изменением тестовых данных дожидаемся ответа и его обработки в браузере.
async function openWithSnapshot(page, target) {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/cabinet/v1/snapshot'),
    target.click(),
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

  // Кольцо и цифра «Успеваемости» доезжают до нового значения
  assert.equal(await page.locator('.cab-hero .rv b').textContent(), '3,5');
  snapshot = { ...snapshot, syncedAt: '2026-11-19T06:00:00Z', sections: { ...snapshot.sections, grades: grades([['Рельсовые цепи', 'Экзамен', '18.11.2026', 'Отлично']]) } };
  await page.evaluate(() => window.studentCabinet.reload());
  await page.waitForFunction(() => document.querySelector('.cab-hero .arc')?.getAnimations().length > 0);
  const mid = await page.locator('.cab-hero .rv b').textContent();
  assert.notEqual(mid, '4,5', 'цифра пересчитывается, а не перескакивает');
  await page.waitForFunction(() => document.querySelector('.cab-hero .rv b').textContent === '4,5');

  // Сдвиг при переключении семестра
  await page.locator('.cabinet .item[data-page="grades"]').click();
  await page.locator('[data-cab="gradesem"]', { hasText: '2 семестр' }).click();
  assert(await running(page, '.cab-chips ~ *') > 0, 'список въезжает со стороны семестра');
  await page.getByText('Электротехника', { exact: true }).waitFor();
  await settle(page);
  await page.getByRole('button', { name: 'Назад' }).click();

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

test('PWA: карточка пары без паузы и наложения заголовков, с реверсом', { timeout: 30000 }, async t => {
  const app = staticApp(resolve(indexFile));
  const appUrl = await address(app);
  const browser = await launchBrowser();
  t.after(async () => { await browser.close(); await new Promise(done => app.close(done)); });
  const title = 'Техническое диагностирование и обслуживание устройств железнодорожной автоматики и телемеханики';
  const date = '2026-11-20';
  const lessons = [
    { number: '1', start: '14:00', end: '15:35', subject: title, type: 'Лекция', room: '1304', extra: 'Иванов И. И.' },
    { number: '2', start: '15:50', end: '17:25', subject: 'Рельсовые цепи', type: 'Лекция', room: '2305' },
  ];
  const data = {
    '/data/index.json': { group: 'СОДП-55у', teachers: [] },
    '/data/g.json': { type: 'group', name: 'СОДП-55у', weeks: [{
      monday: '2026-11-16', url: 'x', days: [{ idx: 4, name: 'Пятница', date, lessons }]
    }] },
    '/data/changes.json': { items: [] },
    '/data/meta.json': { updated: '2026-11-20T07:00:00+04:00' },
  };
  const pageFor = async reducedMotion => {
    const context = await browser.newContext({
      viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
      serviceWorkers: 'block', reducedMotion,
    });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== appUrl) return route.abort();
      if (data[url.pathname]) return route.fulfill({ json: data[url.pathname] });
      if (url.pathname === '/cabinet-config.json') return route.fulfill({ json: {} });
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(`${appUrl}/?now=${date}T13:00`);
    return page;
  };
  const page = await pageFor('no-preference');
  const selector = '.page.cur .lesson-slot .row';
  const row = page.locator(selector).first();
  const compact = row.locator('.cc:not([aria-hidden="true"])');
  const opened = row.locator('.card.opened:not([aria-hidden="true"])');
  await compact.waitFor();
  await page.evaluate(() => document.documentElement.classList.add('glass'));

  const firstFrame = await row.evaluate(el => {
    el.querySelector('.cc').click();
    const card = el.querySelector('.card.opened');
    const clock = el.querySelector('[data-fx="win"]')?.getAnimations()[0];
    return { running: clock?.playState, title: card?.querySelector('h3')?.textContent };
  });
  assert.deepEqual(firstFrame, { running: 'running', title });
  const end = await row.evaluate(async el => {
    const card = el.querySelector('.card.opened');
    const shadow = getComputedStyle(card).boxShadow;
    const nextPack = el.closest('.page').querySelectorAll('.lesson-slot .row')[1];
    const box = item => {
      const r = item.getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom];
    };
    const closeEnough = (a,b) => a.every((x,i) => Math.abs(x-b[i]) <= .25);
    const win = el.querySelector('[data-fx="win"]');
    const clock = win.getAnimations()[0];
    const duration = clock.effect.getTiming().duration;
    const animations = document.getAnimations().filter(a => a.effect?.getTiming().duration === duration);
    const samples = [];
    let appearance = true, clippedFirst = false;
    const heading = card.querySelector('h3');
    const old = el.querySelector('.cc[aria-hidden="true"] h3');
    const opacity = e => Number(getComputedStyle(e).opacity);
    for (const a of animations) a.pause();
    for (let frame=0; frame<=20; frame++) {
      for (const a of animations) a.currentTime = Math.min(duration-1,duration*frame/20);
      const style = getComputedStyle(heading);
      if (frame === 0) clippedFirst = parseFloat(style.clipPath.split(' ')[2]) > 1 || /[1-9][0-9.]*px/.test(style.clipPath);
      appearance &&= getComputedStyle(old).visibility === 'hidden'
        && opacity(heading) === 1 && opacity(heading.parentElement) === 1;
      samples.push([box(win)[3], box(nextPack)[1]]);
    }
    const last = box(card);
    const text = box(card.querySelector('h3'));
    const settled = ['edge-end','glow-end'].every(kind => {
      const fx = el.querySelector('[data-fx="' + kind + '"]');
      return fx && Number(getComputedStyle(fx).opacity) > .99 && closeEnough(last, box(fx));
    });
    for (const a of animations) a.finish();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      settled, sameCard: card === el.querySelector('.card.opened'),
      stable: closeEnough(last, box(card)) && closeEnough(text, box(card.querySelector('h3'))),
      shadowRestored: getComputedStyle(card).boxShadow !== shadow && getComputedStyle(card).boxShadow !== 'none',
      clean: !el.querySelector('[data-fx="win"], [data-fx="edge-end"], [data-fx="glow-end"], .cc[aria-hidden="true"]'),
      appearance, clippedFirst, moves: samples.at(-1)[0]-samples[0][0] > 20,
      synced: samples.every(([edge, next]) => Math.abs((next-edge)-(samples[0][1]-samples[0][0])) <= .25),
    };
  });
  assert.deepEqual(end, { settled:true, sameCard:true, stable:true, shadowRestored:true,
    clean:true, appearance:true, clippedFirst:true, moves:true, synced:true });

  const close = await row.evaluate(el => {
    const target = el.querySelector('.card.opened');
    const before = target.querySelector('h3').offsetHeight;
    target.click();
    const old = el.querySelector('.card[aria-hidden="true"]');
    const next = el.querySelector('.cc:not([aria-hidden="true"])');
    const read = face => Number(getComputedStyle(face).opacity);
    const oldFace = old.querySelector('.lesson-face'), nextFace = next.querySelector('.lesson-face');
    const a = oldFace.getAnimations()[0], b = nextFace.getAnimations()[0];
    const duration = a.effect.getTiming().duration;
    const window = el.querySelector('[data-fx="win"]');
    const clock = window.getAnimations()[0];
    const after = next.querySelector('h3').offsetHeight;
    for (const effect of [a, b, clock]) effect.pause();
    const samples = [];
    for (let frame = 0; frame <= 20; frame++) {
      for (const effect of [a, b, clock]) effect.currentTime = duration * frame / 20;
      samples.push([read(oldFace), read(nextFace), window.getBoundingClientRect().bottom]);
    }
    for (const effect of [a, b, clock]) { effect.currentTime = duration * .38; effect.play(); }
    const beforeFlip = clock.currentTime;
    next.click();
    return { before, after, samples, unchanged: Math.abs(clock.currentTime - beforeFlip) < 1, reverse: clock.playbackRate };
  });
  assert(close.before > close.after, 'образец должен менять перенос строк');
  assert(close.samples.every(([outgoing, incoming]) => outgoing < .01 || incoming < .01), 'два заголовка перекрываются');
  assert(close.samples.every(([, , bottom], i) => !i || bottom <= close.samples[i-1][2] + .1), 'низ карточки движется без перелёта');
  const bottoms = close.samples.map(sample => sample[2]);
  const travel = bottoms[0] - bottoms.at(-1);
  assert(travel > 20, 'карточка должна заметно менять высоту');
  const firstStep = (bottoms[0] - bottoms[1]) / travel;
  const lastStep = (bottoms.at(-2) - bottoms.at(-1)) / travel;
  assert(firstStep < .025 && lastStep < .025, `резкий край движения: ${firstStep}, ${lastStep}`);
  assert.equal(close.unchanged, true);
  assert.equal(close.reverse, -1);
  await page.waitForFunction(sel => !document.querySelector(sel)?.__motion, selector);
  await opened.waitFor();
  assert.equal(await row.locator('[data-fx="win"], [aria-hidden="true"].cc').count(), 0);

  await opened.evaluate(el => el.click());
  await page.waitForFunction(sel => !document.querySelector(sel)?.__motion, selector);
  await compact.waitFor();

  const short = page.locator(selector).nth(1);
  const titleMotion = await short.evaluate(el => {
    const collapsed = el.querySelector('.cc');
    const before = collapsed.querySelector('h3').getBoundingClientRect();
    collapsed.click();
    const card = el.querySelector('.card.opened');
    const old = el.querySelector('.cc[aria-hidden="true"] h3');
    const heading = card.querySelector('h3');
    const duration = el.querySelector('[data-fx="win"]').getAnimations()[0].effect.getTiming().duration;
    const animations = document.getAnimations().filter(a => a.effect?.getTiming().duration === duration);
    const samples = [];
    for (const a of animations) a.pause();
    for (const progress of [0,.15,.25,.45,.7,.95]) {
      for (const a of animations) a.currentTime = duration*progress;
      const r=heading.getBoundingClientRect();
      samples.push([r.top, Number(getComputedStyle(heading).opacity),
        Number(getComputedStyle(heading.parentElement).opacity), getComputedStyle(old).visibility]);
    }
    for (const a of animations) a.finish();
    return {start: Math.abs(before.top-samples[0][0]) < 1,
      visible:samples.every(([,a,b,old]) => a === 1 && b === 1 && old === 'hidden'),
      moving:samples.at(-1)[0] > before.top + 10};
  });
  assert.deepEqual(titleMotion, {start:true, visible:true, moving:true});

  const reduced = await pageFor('reduce');
  const reducedRow = reduced.locator(selector).first();
  await reducedRow.locator('.cc').evaluate(el => el.click());
  assert.equal(await reducedRow.locator('.card.opened').count(), 1);
  assert.equal(await reducedRow.locator('[data-fx="win"]').count(), 0);
});
