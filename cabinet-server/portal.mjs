import { createHash } from 'node:crypto';

// Личный кабинет ПривГУПС — Laravel + Livewire 2. Работаем обычными HTTP-запросами, без браузера:
// форма входа (_token, login, password, remember), страницы разделов — HTML, траектория — запросы
// /livewire/message/… так же, как их отправляет livewire.js на странице.
export const portalOrigin = 'https://newlk.samgups.ru';
const userAgent = 'Mozilla/5.0 (compatible; sodp55u-cabinet/2.0)';
const redirectCodes = new Set([301, 302, 303, 307, 308]);

export class SessionExpired extends Error {}
export class SignInFailed extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// ---------- разбор HTML ----------
// Каждая функция чтения получает document и возвращает обычные данные. Функции самодостаточны
// (не используют ничего снаружи), поэтому в тестах их можно для сверки выполнить и в Chromium.
let linkedom;
// Библиотека разбора HTML. Неудачную загрузку не запоминаем: после исправления прав или установки
// следующий разбор подхватит её без перезапуска (раньше отказ «залипал» до рестарта службы).
export function loadParser() {
  linkedom ??= import('linkedom').catch(error => { linkedom = null; throw error; });
  return linkedom;
}
async function linkedomExtract(html, read, args) {
  const { parseHTML } = await loadParser();
  return read(parseHTML(html).document, args);
}

function readLoginForm(document, { origin }) {
  const inputs = [...document.querySelectorAll('input, iframe')];
  const challenge = inputs.some(node => {
    const name = (node.getAttribute('name') || '').toLowerCase();
    const src = (node.getAttribute('src') || '').toLowerCase();
    return name.includes('captcha') || name === 'otp' || (node.tagName.toUpperCase() === 'IFRAME' && src.includes('captcha'));
  });
  const forms = [...document.querySelectorAll('form')]
    .filter(form => form.querySelector('input[name="login"]') && form.querySelector('input[name="password"]'));
  if (forms.length !== 1) return { ok: false, challenge, fields: {} };
  const form = forms[0];
  const action = new URL(form.getAttribute('action') || '/login', `${origin}/login`);
  const method = (form.getAttribute('method') || 'get').toLowerCase();
  const fields = {};
  for (const input of form.querySelectorAll('input')) {
    const name = input.getAttribute('name');
    if (!name || name === 'login' || name === 'password') continue;
    const type = (input.getAttribute('type') || 'text').toLowerCase();
    if (type === 'hidden') fields[name] = input.getAttribute('value') || '';
    else if (type === 'checkbox' && /remember/i.test(name)) fields[name] = input.getAttribute('value') || 'on';
  }
  const meta = document.querySelector('meta[name="csrf-token"]');
  if (!fields._token && meta) fields._token = meta.getAttribute('content') || '';
  return {
    ok: action.origin === origin && action.pathname === '/login' && method === 'post' && !!fields._token,
    challenge,
    fields,
  };
}

function readBookNumber(document) {
  const clean = node => (node.textContent || '').replace(/\s+/g, ' ').trim();
  const pattern = /^·?\s*Зач[её]тная книжка\s*№\s*\S+/i;
  const nodes = [...document.querySelectorAll('body *')].filter(node => pattern.test(clean(node)));
  const deepest = nodes.find(node => !nodes.some(other => other !== node && node.contains(other)));
  const match = deepest && /№\s*([^·\r\n]+)/.exec(deepest.textContent || '');
  return match ? match[1].trim() : '';
}

export function readTables(document, { expected, columns, semester }) {
  const text = node => (node?.textContent || '').replace(/\s+/g, ' ').trim();
  const cells = row => [...row.children].filter(cell => /^(TD|TH)$/i.test(cell.tagName));
  // Длинный текст сайт обрезает («в связи с призывом в ряды Вооруж...»), а целиком кладёт в подсказку или
  // кнопку «копировать». Ищем в атрибутах ячейки строку длиннее, которая начинается так же.
  const full = cell => {
    const shown = text(cell);
    if (!cell) return shown;
    const nodes = [cell, ...cell.querySelectorAll('*')];
    // пустая ячейка со значком: значение — в подсказке (data-tandem-popper-title, title, aria-label…)
    if (!shown) {
      for (const node of nodes) for (const name of ['data-tandem-popper-title', 'data-tooltip', 'data-tippy-content', 'data-original-title', 'title']) {
        const value = (node.getAttribute?.(name) || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        if (value) return value;
      }
      const input = nodes.find(node => /^(INPUT|TEXTAREA)$/i.test(node.tagName || ''));
      if (input?.getAttribute('value')) return input.getAttribute('value').trim();
      return shown;
    }
    // видимый обрезанный кусок: сама ячейка или её элемент, текст которого кончается многоточием
    const cut = [shown, ...nodes.filter(node => !node.children.length).map(text)].map(value => /^(.*?)\s*(?:\.\.\.|…)$/s.exec(value)).find(m => m && m[1].length >= 3);
    if (!cut) return shown;
    const prefix = cut[1].toLowerCase();
    const found = [
      ...nodes.map(text),                                                        // скрытый текст подсказки
      ...nodes.flatMap(node => [...(node.attributes || [])].map(attr => attr.value))  // title, data-*, x-data
        .flatMap(value => [value, ...[...value.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)].map(q => q[2])]),
    ].map(value => value.replace(/\\(['"`\\])/g, '$1').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim())
      .filter(value => value.length > cut[1].length && value.toLowerCase().startsWith(prefix) && !/(?:\.\.\.|…)/.test(value.slice(cut[1].length, cut[1].length + 4)))
      .sort((a, b) => a.length - b.length)[0];
    return found || shown;
  };
  // На странице уже есть скрытые панели. Ключ «2-course» у самой панели
  // достаточен, даже если на кнопке нет @click или между ними вложен x-data.
  // Для произвольных ключей нужна явная связь с подписанной вкладкой.
  const panels = new Map(), tabs = new Map(), controls = new Map();
  const unclear = reason => {
    // Только структура, без текста страницы, номеров книжек и содержимого строк.
    const counts = [tabs.size, panels.size, document.querySelectorAll('[x-show]').length,
      document.querySelectorAll('table').length].join('-');
    throw new Error(`BOOK3-${reason}-${counts} Не удалось определить раздел зачётки`);
  };
  if (semester) {
    const keyNumber = key => Number(/^(?:course[-_]?([1-9]\d?)|([1-9]\d?)[-_]?course)$/i.exec(key)?.slice(1).find(Boolean));
    const labelNumber = s => Number(/^(?:курс\s*([1-9]\d?)|([1-9]\d?)\s*курс)$/i.exec(s)?.slice(1).find(Boolean));
    const bind = (map, key, course) => {
      if (map.has(key) && map.get(key) !== course) unclear('CONFLICT');
      map.set(key, course);
    };
    const nodes = [...document.querySelectorAll('body *')];
    for (const button of nodes) {
      const click = [...button.attributes].find(a => /^(?:@|x-on:)click(?:\.\w+)*$/.test(a.name))?.value;
      const target = button.getAttribute('aria-controls') || button.getAttribute('data-bs-target')?.replace(/^#/, '');
      if (!click && !target) continue;
      const course = labelNumber(text(button)) || labelNumber(button.getAttribute('aria-label') || '');
      if (!course) continue;
      if (target) bind(controls, target, course);
      const assignment = /(?:^|[;{])\s*([\w.$]+)\s*=\s*(?:(['"])([^'"]+)\2|(\d+))\s*(?:[;}]|$)/.exec(click || '');
      if (!assignment) continue;
      const variable = assignment[1], key = assignment[3] || assignment[4];
      const number = keyNumber(key);
      if (number && number !== course) unclear('CONFLICT');
      bind(tabs, variable + ':' + key, course);
    }
    for (const panel of nodes) {
      const show = panel.getAttribute('x-show') || panel.getAttribute('x-show.important');
      let course = controls.get(panel.id);
      if (show) {
        const expression = show.trim().replace(/^\((.*)\)$/s, '$1').trim();
        const direct = /^([\w.$]+)\s*===?\s*(?:(['"])([^'"]+)\2|(\d+))$/.exec(expression);
        const reverse = /^(['"])([^'"]+)\1\s*===?\s*([\w.$]+)$/.exec(expression);
        const variable = direct?.[1] || reverse?.[3];
        const key = direct?.[3] || direct?.[4] || reverse?.[2];
        if (key) {
          const linked = tabs.get(variable + ':' + key) || keyNumber(key);
          if (course && linked && course !== linked) unclear('CONFLICT');
          course ||= linked;
        }
      }
      if (!course) continue;
      // Вуз может выводить отдельную панель x-show для каждого семестра
      // одного курса. Проверяем повторы после разбора заголовков таблиц.
      panels.set(panel, course);
    }
  }
  const termLabel = node => {
    const m = /^(?:(\d+)\s*семестр|семестр\s*№?\s*(\d+))$/i.exec(text(node));
    if (!m) return null;
    const n = Number(m[1] || m[2]);
    if (n !== 1 && n !== 2) unclear('HEADING');
    return n;
  };
  const period = table => {
    let course, term;
    for (let node = table; node; node = node.parentElement) {
      if (panels.has(node)) {
        const linked = panels.get(node);
        if (course && course !== linked) unclear('NESTED');
        // Заголовок может находиться в собственной панели с той же привязкой.
        const prev = node.previousElementSibling;
        if (!course && !term && panels.get(prev) === linked) term = termLabel(prev);
        course = linked;
        continue;
      }
      if (/^\s*\(?\s*activeTab\s*==/.test(node.getAttribute('x-show') || '')) unclear('KEY');
      if (course || term) continue;
      // Не пересекаем другую таблицу и границу панели. Несколько разных
      // заголовков перед одной таблицей не позволяют выбрать семестр.
      for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling) {
        if (prev.matches('table') || prev.querySelector('table')) {
          if (!term) unclear('BOUNDARY');
          break;
        }
        const n = termLabel(prev);
        if (!n) continue;
        if (term && term !== n) unclear('HEADING');
        term = n;
      }
    }
    if (!course) unclear('COURSE');
    if (!term) unclear('TERM');
    return { course, term, title: `${2 * (course - 1) + term} семестр` };
  };
  const sections = [...document.querySelectorAll('table')].flatMap(table => {
    const own = node => node.closest('table') === table;
    const head = [...table.querySelectorAll('thead tr')].find(own);
    if (!head) return [];
    const headings = cells(head).map(text);
    if (!expected.every(label => headings.includes(label))) {
      if (semester && table.closest('[x-show]') && expected.some(label => headings.includes(label))) unclear('COLUMNS');
      return [];
    }
    const selected = columns || headings;
    const indices = selected.map(column => headings.indexOf(column));
    if (indices.some(index => index < 0)) return [];
    // Пустые ячейки в конце строки сайт может не выводить вовсе (приказ без «Содержания» — 3 ячейки из 4):
    // такие строки берём, недостающее — пусто. Строки из одной ячейки (заголовки-разделители) пропускаем.
    const rows = [...table.querySelectorAll('tbody tr')].filter(own).map(cells).filter(row => row.length >= Math.min(2, headings.length) && row.length > indices[0]);
    return [{ ...(semester ? period(table) : { title: '' }), columns: selected, rows: rows.map(row => indices.map(i => full(row[i]))).filter(row => row.some(Boolean)) }];
  });
  if (semester) {
    const periods = new Set();
    for (const { course, term } of sections) {
      const key = `${course}:${term}`;
      if (periods.has(key)) unclear('DUPLICATE');
      periods.add(key);
    }
    const covered = new Set(sections.map(s => s.course));
    for (const [panel, course] of panels) {
      if (/^Нет (данных(?: для отображения)?|результатов|записей)\.?$/i.test(text(panel))) covered.add(course);
    }
    for (const course of [...tabs.values(), ...controls.values(), ...panels.values()]) {
      if (!covered.has(course)) unclear('PANEL');
    }
    if (!sections.length && document.querySelector('table') && !covered.size) unclear('TABLE');
  }
  const empty = [...document.querySelectorAll('body *')].some(node => !node.children.length
    && /^Нет (данных(?: для отображения)?|приказов|записей|результатов)\.?$/i.test(text(node)));
  return { sections, empty };
}

function readPlan(document) {
  const clean = node => (node?.textContent || '').replace(/\s+/g, ' ').trim();
  const lessons = new Map();
  for (const row of document.querySelectorAll('[class~="xl:block"] > div.flex.items-center')) {
    const [index, subject, , hours, period, assessment] = [...row.children].map(clean);
    if (!/^[А-ЯA-Z]+\d*(?:\.[А-ЯA-Z0-9]+)*\.\d+$/u.test(index || '') || !subject) continue;
    lessons.set(index, [index, subject, hours, period, assessment]);
  }
  return [...lessons.values()];
}

function readProfile(document) {
  const clean = node => (node?.textContent || '').replace(/\s+/g, ' ').trim();
  const fields = ['ФИО', 'Фамилия', 'Отчество', 'Курс', 'Группа', 'Учебная группа', 'Направление подготовки', 'Форма обучения', 'Институт', 'Факультет', 'Подразделение', 'Квалификация'];
  const result = new Map();
  const links = [...document.querySelectorAll('a[href$="/user/profile"]')];
  const label = node => node.getAttribute('aria-label') || node.getAttribute('title') || node.querySelector('img')?.getAttribute('alt') || '';
  const name = links.map(label).find(Boolean) || links.map(clean).find(Boolean);
  if (name) result.set('Имя', name);
  // Полное имя из формы профиля (поле «Имя»/«ФИО»), если оно длиннее, чем в меню
  const input = document.querySelector('input#name, input[name="name"], input[name="fio"]');
  const full = (input?.getAttribute('value') || '').replace(/\s+/g, ' ').trim();
  if (full && full.split(' ').length >= 2 && full.length > (name || '').length) result.set('ФИО', full);
  for (const node of document.querySelectorAll('div, dt')) {
    const field = clean(node);
    if (!fields.includes(field) || node.children.length || result.has(field)) continue;
    const value = clean(node.nextElementSibling);
    if (value) result.set(field, value);
  }
  if (!result.has('Группа') && !result.has('Учебная группа')) {
    const role = [...document.querySelectorAll('a, button')].map(clean).find(value => /^Студент\s*\|\s*[^\s]+$/i.test(value));
    if (role) result.set('Группа', role.split('|').pop().trim());
  }
  return [...result];
}

function trajectoryState(document) {
  const text = node => (node?.textContent || '').replace(/\s+/g, ' ').trim();
  const nav = document.querySelector('.scroll-tandem-trajectory');
  if (!nav) return null;
  const owner = node => {
    for (let current = node; current && current.getAttribute; current = current.parentElement) {
      const id = current.getAttribute('wire:id');
      if (id) return id;
    }
    return '';
  };
  const semesters = [...nav.children].flatMap(child => {
    const label = text(child);
    if (!/^\d{4}\/\d{4}\s*\((зимний|летний)\)$/i.test(label)) return [];
    const link = [child, ...child.querySelectorAll('*')].find(node => /selectSemester/.test(node.getAttribute('wire:click') || ''));
    const key = link ? (/selectSemester\(\s*['"]([^'"]+)['"]/.exec(link.getAttribute('wire:click')) || [])[1] || '' : '';
    return [{ label, key, component: link ? owner(link) : '' }];
  });
  const panel = nav.nextElementSibling;
  // Список дисциплин: спускаемся через обёртки (прокрутка и т. п.) до блока, где элементов больше одного.
  let list = panel?.firstElementChild;
  while (list && list.children.length === 1) list = list.firstElementChild;
  const items = [...(list?.children || [])];
  // Текст части: если внутри несколько блоков (вид контроля, часы) — через « · »
  const part = node => node.children.length > 1 ? [...node.children].map(text).filter(Boolean).join(' · ') : text(node);
  // На сайте дисциплины идут плоско: название, вид контроля и часы, пустой разделитель — и так далее.
  // Если же каждая дисциплина в своём блоке — у всех элементов по несколько частей; тогда блок = дисциплина.
  const groups = [];
  if (items.length && items.every(item => item.children.length >= 2 && text(item))) {
    for (const item of items) groups.push([...item.children]);
  } else {
    let current = [];
    for (const item of items) {
      if (!text(item)) { if (current.length) groups.push(current); current = []; continue; }
      current.push(item);
    }
    if (current.length) groups.push(current);
  }
  const rows = groups.flatMap(group => {
    const subject = text(group[0]);
    if (!subject || group.length < 2) return [];
    return [[subject, group.slice(1).map(part).filter(Boolean).join(' · ')]];
  });
  const footer = panel?.children[1];
  const status = text(footer?.lastElementChild);
  if (status) rows.push(['Статус семестра', status]);
  return { semesters, footer: text(footer), rows };
}

function collectLivewire(document) {
  const components = [];
  for (const node of document.querySelectorAll('*')) {
    const id = node.getAttribute('wire:id');
    const raw = node.getAttribute('wire:initial-data');
    if (!id || !raw) continue;
    try { components.push({ id, data: JSON.parse(raw) }); } catch { /* битые данные компонента пропускаем */ }
  }
  const scripts = [...document.querySelectorAll('script')].map(node => node.textContent || '');
  const fromScript = pattern => scripts.map(source => pattern.exec(source)?.[1]).find(value => value !== undefined);
  const csrf = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content')
    || fromScript(/livewire_token\s*=\s*['"]([^'"]+)['"]/) || '';
  const appUrl = fromScript(/livewire_app_url\s*=\s*['"]([^'"]*)['"]/) || '';
  return { components, csrf, appUrl };
}

// Ответ Livewire заменяет корень компонента. Вложенные компоненты в ответе — пустые заглушки
// с wire:id: на их место возвращаем уже отрисованные (так делает morphdom в livewire.js).
function patchComponent(document, { id, html }) {
  const find = target => [...document.querySelectorAll('*')].find(node => node.getAttribute('wire:id') === target);
  const old = find(id);
  const box = document.createElement('div');
  box.innerHTML = html;
  const fresh = box.firstElementChild;
  if (old && fresh) {
    for (const stub of [...fresh.querySelectorAll('*')]) {
      const child = stub.getAttribute('wire:id');
      if (!child || child === id || stub.hasAttribute('wire:initial-data')) continue;
      const existing = find(child);
      if (existing && old.contains(existing)) stub.replaceWith(existing);
    }
    old.replaceWith(fresh);
  }
  return `<!doctype html>${document.documentElement.outerHTML}`;
}

// ---------- cookie ----------
function cookieJar(host, initial = []) {
  const jar = new Map();
  const now = () => Date.now() / 1000;
  const live = cookie => !(cookie.expires > 0 && cookie.expires <= now());
  const domainMatches = value => {
    const domain = value.replace(/^\./, '').toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  };
  for (const cookie of initial || []) {
    if (!cookie?.name || typeof cookie.value !== 'string') continue;
    if (cookie.domain && !domainMatches(cookie.domain)) continue;
    const saved = { name: cookie.name, value: cookie.value, expires: Number.isFinite(cookie.expires) ? cookie.expires : -1 };
    if (live(saved)) jar.set(saved.name, saved);
  }
  return {
    header: () => [...jar.values()].filter(live).map(cookie => `${cookie.name}=${cookie.value}`).join('; '),
    store(response) {
      for (const line of response.headers.getSetCookie?.() || []) {
        const [pair, ...attributes] = line.split(';');
        const split = pair.indexOf('=');
        if (split <= 0) continue;
        const name = pair.slice(0, split).trim();
        const value = pair.slice(split + 1).trim();
        let expires = -1, maxAge = false, allowed = true;
        for (const attribute of attributes) {
          const [rawKey, ...rest] = attribute.split('=');
          const key = rawKey.trim().toLowerCase();
          const setting = rest.join('=').trim();
          if (key === 'max-age') {
            const seconds = Number(setting);
            if (Number.isFinite(seconds)) { expires = seconds <= 0 ? 0 : now() + seconds; maxAge = true; }
          } else if (key === 'expires' && !maxAge) {
            const time = Date.parse(setting);
            if (Number.isFinite(time)) expires = time <= Date.now() ? 0 : time / 1000;
          } else if (key === 'domain' && setting) allowed = domainMatches(setting);
        }
        if (!allowed) continue;
        if (expires === 0) jar.delete(name);
        else jar.set(name, { name, value, expires });
      }
    },
    list: () => [...jar.values()].filter(live).map(cookie => ({ ...cookie, domain: host })),
  };
}

// ---------- клиент портала ----------
function checkedOrigin(value) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('Портал должен работать по HTTPS');
  return url.origin;
}

export function openPortal({ origin = portalOrigin, fetch: send = globalThis.fetch, extract = linkedomExtract, cookies = [], timeout = 15000 } = {}) {
  const base = checkedOrigin(origin);
  const jar = cookieJar(new URL(base).hostname, cookies);

  async function request(path, { method = 'GET', headers = {}, body } = {}) {
    const url = new URL(path, base);
    if (url.origin !== base) throw new Error('Запрос за пределы портала');
    const cookie = jar.header();
    const response = await send(url, {
      method, body, redirect: 'manual', signal: AbortSignal.timeout(timeout),
      headers: { 'User-Agent': userAgent, 'Accept-Language': 'ru-RU,ru;q=0.9', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    });
    jar.store(response);
    return response;
  }

  async function page(path) {
    let current = new URL(path, base);
    for (let hops = 0; hops < 6; hops++) {
      const response = await request(current.pathname + current.search, { headers: { Accept: 'text/html,application/xhtml+xml' } });
      if (redirectCodes.has(response.status)) {
        await response.arrayBuffer().catch(() => {});
        const next = new URL(response.headers.get('location') || '/', current);
        if (next.origin !== base) throw new Error('Портал перенаправил на другой сайт');
        current = next;
        continue;
      }
      return { status: response.status, ok: response.ok, path: current.pathname, html: await response.text() };
    }
    throw new Error('Слишком много перенаправлений');
  }

  return {
    origin: base,
    request,
    page,
    extract: (html, read, args) => extract(html, read, args),
    cookies: () => jar.list(),
    // Страница кабинета: перенаправили на вход — сессия (и cookie «Запомнить меня») больше не действуют
    async open(path) {
      const result = await page(path);
      if (result.path === '/login' || result.status === 401 || result.status === 419) throw new SessionExpired();
      if (result.path !== path || !result.ok) throw new Error(`Страница кабинета недоступна: ${path}`);
      return result.html;
    },
  };
}

// ---------- Livewire 2 ----------
const randomId = () => Math.random().toString(36).slice(2, 7);

async function livewireSession(portal, html, path) {
  const initial = await portal.extract(html, collectLivewire);
  if (!initial.csrf) throw new Error('Не найден CSRF-токен страницы');
  const base = new URL(initial.appUrl || portal.origin, portal.origin);
  if (base.origin !== portal.origin) throw new Error('Livewire указывает на другой сайт');
  const components = new Map();
  const remember = list => {
    for (const { id, data } of list) {
      if (components.has(id) || !data?.fingerprint?.name || !data?.serverMemo) continue;
      components.set(id, { fingerprint: data.fingerprint, serverMemo: data.serverMemo, listeners: data.effects?.listeners || [] });
    }
  };
  remember(initial.components);
  let page = html;

  async function send(component, updates) {
    const endpoint = `${base.pathname.replace(/\/$/, '')}/livewire/message/${encodeURIComponent(component.fingerprint.name)}`;
    const response = await portal.request(endpoint, {
      method: 'POST',
      body: JSON.stringify({ fingerprint: component.fingerprint, serverMemo: component.serverMemo, updates }),
      headers: {
        'Content-Type': 'application/json', Accept: 'text/html, application/xhtml+xml', 'X-Livewire': 'true',
        'X-CSRF-TOKEN': initial.csrf, Origin: portal.origin, Referer: `${portal.origin}${path}`,
      },
    });
    if (redirectCodes.has(response.status)) {
      await response.arrayBuffer().catch(() => {});
      // на вход — сессия кончилась; иначе просто ошибка этого раздела
      if (new URL(response.headers.get('location') || '/', portal.origin).pathname === '/login') throw new SessionExpired();
      throw new Error(`Livewire перенаправил (${response.status})`);
    }
    // 419/401 у Livewire — устаревшая страница/токен: ошибка раздела, а не «вход истёк» (иначе подключение
    // сбрасывалось бы целиком). Если вход и правда кончился, это покажет следующий open() по /login.
    if (response.status === 401 || response.status === 419) {
      await response.arrayBuffer().catch(() => {});
      throw new Error(`Livewire ответил ${response.status}`);
    }
    if (!response.ok) throw new Error(`Livewire ответил ${response.status}`);
    return response.json();
  }

  return {
    // Состояние компонента (его публичные свойства) по имени, например schedule-student-main
    component(name) {
      for (const [id, component] of components) if (component.fingerprint.name === name) return { id, data: component.serverMemo.data || {} };
      return null;
    },
    // Вызов метода и все события, которые он породил: каждый слушающий компонент получает
    // свои fireEvent одним запросом — как в браузере
    async dispatch(id, updates) {
      let queue = new Map([[id, updates]]);
      for (let round = 0; queue.size; round++) {
        if (round > 8) throw new Error('Слишком длинная цепочка событий Livewire');
        const current = queue;
        queue = new Map();
        for (const [target, batch] of current) {
          const component = components.get(target);
          if (!component) throw new Error('Компонент Livewire не найден');
          const result = await send(component, batch);
          for (const [key, value] of Object.entries(result?.serverMemo || {})) {
            component.serverMemo[key] = key === 'data' ? { ...component.serverMemo.data, ...value } : value;
          }
          const effects = result?.effects || {};
          if (Array.isArray(effects.listeners)) component.listeners = effects.listeners;
          if (effects.redirect) {
            if (new URL(effects.redirect, portal.origin).pathname === '/login') throw new SessionExpired();
            throw new Error('Livewire запросил переход на другую страницу');
          }
          if (typeof effects.html === 'string') {
            page = await portal.extract(page, patchComponent, { id: target, html: effects.html });
            remember((await portal.extract(page, collectLivewire)).components);
          }
          for (const emit of effects.emits || []) {
            const targets = emit.selfOnly ? [target] : [...components]
              .filter(([, other]) => (!emit.to || other.fingerprint.name === emit.to) && other.listeners.includes(emit.event))
              .map(([other]) => other);
            for (const receiver of targets) {
              if (!queue.has(receiver)) queue.set(receiver, []);
              queue.get(receiver).push({ type: 'fireEvent', payload: { id: randomId(), event: emit.event, params: emit.params || [] } });
            }
          }
        }
      }
      return page;
    },
  };
}

// ---------- вход ----------
export async function signInToPortal({ login, password }, options = {}) {
  try {
    const portal = openPortal({ ...options, cookies: [] });
    const form = await portal.page('/login');
    if (form.status === 429) throw new SignInFailed('rate_limited');
    if (!form.ok || form.path !== '/login') throw new SignInFailed('portal_unavailable');
    const found = await portal.extract(form.html, readLoginForm, { origin: portal.origin });
    if (found.challenge || !found.ok) throw new SignInFailed('interaction_required');
    // «Запомнить меня»: сессия сайта живёт 2 часа, а cookie remember_web_… позволяет обновлять кабинет без пароля
    const body = new URLSearchParams({ remember: 'on', ...found.fields, login, password });
    const reply = await portal.request('/login', {
      method: 'POST', body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html,application/xhtml+xml', Origin: portal.origin, Referer: `${portal.origin}/login` },
    });
    await reply.arrayBuffer().catch(() => {});
    if (reply.status === 429) throw new SignInFailed('rate_limited');
    if (reply.status === 401 || reply.status === 422) throw new SignInFailed('invalid_credentials');
    if (!redirectCodes.has(reply.status)) throw new SignInFailed(reply.ok ? 'interaction_required' : 'portal_unavailable');
    const target = new URL(reply.headers.get('location') || '/', `${portal.origin}/login`);
    if (target.origin !== portal.origin) throw new SignInFailed('interaction_required');
    if (target.pathname === '/login') {
      // Laravel возвращает на форму и при неверном пароле, и когда требует капчу
      const again = await portal.page('/login');
      const check = again.ok && again.path === '/login' ? await portal.extract(again.html, readLoginForm, { origin: portal.origin }) : null;
      throw new SignInFailed(check?.challenge ? 'interaction_required' : 'invalid_credentials');
    }
    if (target.pathname !== '/dashboard') throw new SignInFailed('interaction_required');
    const identity = await getBookIdentity(portal);
    const cookies = portal.cookies();
    if (!cookies.length) throw new SignInFailed('portal_unavailable');
    // хеш логина — чтобы найти себя в «Моей группе» по личному номеру (сам логин не храним)
    return { identity, browserState: { cookies, origins: [], me: hash(String(login).trim().toLowerCase()) } };
  } catch (error) {
    if (error instanceof SignInFailed) throw error;
    throw new SignInFailed('portal_unavailable');
  }
}

// ---------- разделы ----------
const hash = value => createHash('sha256').update(value).digest('hex');

async function bookIdentity(portal, html) {
  const number = await portal.extract(html, readBookNumber);
  if (!number) throw new Error('Не найден идентификатор зачётной книжки');
  return hash(number);
}

export async function getBookIdentity(portal) {
  return bookIdentity(portal, await portal.open('/student/book/list'));
}

async function tables(portal, html, options) {
  const { sections, empty } = await portal.extract(html, readTables, options);
  if (!sections.length && empty) return [];
  if (!sections.length) throw new Error(`Не найдена таблица с полем «${options.expected[0]}»`);
  return sections;
}

async function readTrajectory(portal) {
  const path = '/student/trajectory';
  const html = await portal.open(path);
  let state = await portal.extract(html, trajectoryState);
  if (!state?.semesters.length) throw new Error('Не найдены семестры образовательной траектории');
  const order = state.semesters.map(semester => semester.label);
  const results = new Map();
  // Открытый семестр уже на странице; остальные — через selectSemester, как при нажатии
  const shown = order.find(label => state.footer.includes(label));
  if (shown) results.set(shown, state.rows);
  let livewire;
  for (const label of order) {
    if (results.has(label)) continue;
    const target = state.semesters.find(semester => semester.label === label);
    if (!target?.key || !target.component) throw new Error(`Семестр «${label}» нельзя выбрать`);
    livewire ??= await livewireSession(portal, html, path);
    const page = await livewire.dispatch(target.component, [{ type: 'callMethod', payload: { id: randomId(), method: 'selectSemester', params: [target.key] } }]);
    state = await portal.extract(page, trajectoryState);
    if (!state?.footer.includes(label)) throw new Error(`Не открылся семестр «${label}»`);
    results.set(label, state.rows);
  }
  return order.map(label => ({ title: label, columns: ['Дисциплина', 'Контроль, нагрузка и статус'], rows: results.get(label) }));
}

// Сессия: экзамены, зачёты и консультации из «Расписание → Список». Компонент schedule-student-main
// держит события месяца готовым списком (serverMemo.data.events); следующие месяцы — методом addMonth.
// Фильтры сайта («Экзамены (зачеты)» и другие) не трогаем: отбираем по типу события сами.
const sessionColumns = ['Дата', 'Время', 'Дисциплина', 'Вид', 'Аудитория', 'Преподаватель'];
export const isSessionEvent = event => event.color === 'red' || /exam|test|credit|consult/i.test(event.code || '')
  || /экзам|зач[её]т|консультац|аттестац/i.test(event.groupType || '');
function sessionRow(event) {
  const teachers = Object.values(event.teachers && typeof event.teachers === 'object' ? event.teachers : {})
    .map(teacher => [teacher.last_name, teacher.first_name_one && `${teacher.first_name_one}.`, teacher.middle_name_one && `${teacher.middle_name_one}.`].filter(Boolean).join(' '))
    .filter(Boolean);
  const room = [event.classroom && `ауд. ${event.classroom}`, event.address].filter(Boolean).join(' · ');
  const time = [event.startTime, event.endTime].filter(Boolean).join('–');
  return [event.date || '', time, event.discipline || '', event.groupType || '', room || event.place || '', teachers.join(', ')];
}
// Все события расписания за несколько месяцев, как отдаёт сайт (для сессии и для проверки live-check)
export async function readScheduleEvents(portal, months = 3) {
  const path = '/schedule/students/list';
  const html = await portal.open(path);
  const livewire = await livewireSession(portal, html, path);
  const list = () => livewire.component('schedule-student-main');
  const first = list();
  if (!first || !Array.isArray(first.data.events)) throw new Error('Не найден список расписания');
  const events = [...first.data.events];
  for (let month = 1; month < months; month++) {
    await livewire.dispatch(first.id, [{ type: 'callMethod', payload: { id: randomId(), method: 'addMonth', params: [] } }]);
    const next = list()?.data.events;
    if (!Array.isArray(next)) throw new Error('Не удалось открыть следующий месяц расписания');
    events.push(...next);
  }
  return events;
}
// События из фильтра сайта «Экзамены (зачеты)». Ищем его в «Списке» и в «Сетке» расписания: компонент со свойством
// exams. Включаем фильтр, как галочку на сайте, и берём события. Нет фильтра или не сработал — null.
const eventKey = event => event.id_ext || `${event.date}|${event.startTime}|${event.discipline}`;
const isEvent = value => value && typeof value === 'object' && 'date' in value && ('discipline' in value || 'groupType' in value);
function eventsIn(data) {
  if (Array.isArray(data?.events)) return data.events;
  for (const value of Object.values(data || {})) {
    const list = Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : [];
    if (list.length && list.every(isEvent)) return list;
  }
  return null;
}
export async function readExamFilterEvents(portal, months = 3) {
  for (const [path, name] of [['/schedule/students/list', 'schedule-student-main'], ['/schedule/students', 'schedule-student-grid']]) {
    try {
      const html = await portal.open(path);
      const livewire = await livewireSession(portal, html, path);
      const component = () => livewire.component(name);
      if (typeof component()?.data.exams !== 'boolean') continue;
      const id = component().id;
      if (component().data.exams) await livewire.dispatch(id, [{ type: 'syncInput', payload: { id: randomId(), name: 'exams', value: false } }]);
      const before = eventsIn(component()?.data);
      await livewire.dispatch(id, [{ type: 'syncInput', payload: { id: randomId(), name: 'exams', value: true } }]);
      const first = eventsIn(component()?.data);
      if (!before || !first || component()?.data.exams !== true) continue;
      // что делает галочка — по тому же месяцу (неделе) до и после: оставляет только экзамены или добавляет их
      const was = new Set(before.map(eventKey)), now = new Set(first.map(eventKey));
      const mode = first.every(event => was.has(eventKey(event))) && first.length < before.length ? 'only'
        : before.every(event => now.has(eventKey(event))) && first.length > before.length ? 'add' : null;
      if (!mode) continue;   // ничего не изменила (или не понять) — фильтром не пользуемся
      const events = [...first];
      // «Список» листается по месяцам; у «Сетки» — что отдала
      if (name === 'schedule-student-main') for (let month = 1; month < months; month++) {
        await livewire.dispatch(id, [{ type: 'callMethod', payload: { id: randomId(), method: 'addMonth', params: [] } }]);
        const next = eventsIn(component()?.data);
        if (!next) break;
        events.push(...next);
      }
      return { source: name, mode, events };
    } catch (error) {
      if (error instanceof SessionExpired) throw error;
    }
  }
  return null;
}
// Какие события фильтр сайта отметил как экзамены: «только экзамены» — все его события; «добавляет» — сверх обычных
export function examsFromFilter(plain, filter) {
  if (!filter) return [];
  if (filter.mode === 'only') return filter.events;
  const known = new Set(plain.map(eventKey));
  return filter.events.filter(event => !known.has(eventKey(event)));
}
async function readSession(portal, months = 3) {
  const plain = await readScheduleEvents(portal, months);
  let filter = null;
  try { filter = await readExamFilterEvents(portal, months); }
  catch (error) { if (error instanceof SessionExpired) throw error; }
  const filtered = filter?.events || null;
  // экзамен — если так его отметил сайт (фильтр) или по виду, цвету и коду события
  const marked = new Set(examsFromFilter(plain, filter).map(eventKey));
  const seen = new Set();
  const dateKey = event => { const [d, m, y] = String(event.date || '').split('.'); return `${y}${m}${d}${event.startTime || ''}`; };
  const rows = [...plain, ...(filtered || [])]
    .filter(event => marked.has(eventKey(event)) || isSessionEvent(event))
    .filter(event => { const key = eventKey(event); if (seen.has(key)) return false; seen.add(key); return true; })
    .sort((a, b) => dateKey(a).localeCompare(dateKey(b)))
    .map(sessionRow);
  return [{ columns: sessionColumns, rows }];
}

// «Моя группа»: по нажатию на студента сайт вызывает openGroupMateModal(N) (староста — openGroupMateCaptainModal())
// у компонента dashboard.group-mates-section и кладёт сведения в selectedGroupMate. Делаем то же для каждого.
const mateFields = [
  ['Телефон', 'mobile_phone'], ['День рождения', m => (m.privacy_show_birthday === false ? '' : m.birth_date || m.birthday_date)],
  ['Статус', 'status'], ['Курс', 'course'], ['Год поступления', 'entrance_year'], ['Форма обучения', 'education_form'],
  ['Уровень образования', 'education_level'], ['Направление подготовки', 'edu_program_title'], ['Квалификация', 'qualification'],
  ['Подразделение', 'department_title'], ['Тема ВКР', 'final_qualifying_work_theme'], ['Руководитель ВКР', 'final_qualifying_work_advisor'],
  ['Личный номер', 'personal_number'],
];
const clean = value => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text === '-' || text === '—' || text === 'null' ? '' : text; };
async function readGroupMates(portal, html, path = '/dashboard', budget = 60000) {
  const calls = [...new Set([...html.matchAll(/openGroupMateModal\((\d+)\)/g)].map(m => Number(m[1])))].sort((a, b) => a - b)
    .map(n => ({ method: 'openGroupMateModal', params: [n] }));
  if (/openGroupMateCaptainModal\(/.test(html)) calls.unshift({ method: 'openGroupMateCaptainModal', params: [], captain: true });
  if (!calls.length) return [];
  const livewire = await livewireSession(portal, html, path);
  const component = () => livewire.component('dashboard.group-mates-section');
  if (!component()) return [];
  const mates = [];
  // не больше минуты на всю группу и стоп после 3 ошибок подряд: остальное — в следующий раз, раздел не ломаем
  const deadline = Date.now() + budget;
  let failures = 0;
  for (const call of calls) {
    if (Date.now() > deadline || failures >= 3) break;
    try {
      await livewire.dispatch(component().id, [{ type: 'callMethod', payload: { id: randomId(), method: call.method, params: call.params } }]);
      const mate = component()?.data.selectedGroupMate;
      failures = 0;
      if (!mate || !mate.full_name) continue;
      // староста может быть и в общем списке: одна запись, отметка «староста» сохраняется
      const same = mates.find(other => clean(other.full_name).toLowerCase() === clean(mate.full_name).toLowerCase()
        && clean(other.personal_number) === clean(mate.personal_number));
      if (same) same.captain ||= !!call.captain;
      else mates.push({ ...mate, captain: !!call.captain });
    } catch (error) {
      if (error instanceof SessionExpired) throw error;
      failures++;
    }
  }
  return mates;
}
export function mergeGroup(sections, mates, me, identity) {
  if (!mates.length) return sections;
  // «вы» — личный номер совпадает с логином (хеш) или с номером зачётки (идентификатор подключения)
  const matched = mates.filter(mate => {
    const number = clean(mate.personal_number);
    return !!number && (hash(number.toLowerCase()) === me || hash(number) === identity);
  });
  const self = matched.length === 1 ? matched[0] : null;
  const norm = value => clean(value).toLowerCase().replace(/ё/g, 'е');
  const base = sections[0] || { title: '', columns: ['ФИО'], rows: [] };
  const fio = Math.max(0, base.columns.indexOf('ФИО'));
  const names = [...new Set([...base.columns, ...mateFields.map(([name]) => name), 'Староста', 'Это вы'])];
  const byName = new Map();
  for (const mate of mates) {
    const name = norm(mate.full_name);
    // Без устойчивого ключа в таблице одинаковые ФИО нельзя безопасно объединить.
    byName.set(name, byName.has(name) ? null : mate);
  }
  const tableNames = new Set();
  for (const row of base.rows) {
    const name = norm(row[fio]);
    if (tableNames.has(name)) byName.set(name, null);
    tableNames.add(name);
  }
  const rows = base.rows.map(row => {
    const mate = byName.get(norm(row[fio]));
    if (mate) byName.delete(norm(row[fio]));
    return names.map(name => {
      const own = base.columns.indexOf(name);
      if (name === 'Староста') return mate?.captain ? 'да' : '';
      if (name === 'Это вы') return mate && mate === self ? 'да' : '';
      const field = mateFields.find(([title]) => title === name);
      const value = mate && field ? clean(typeof field[1] === 'function' ? field[1](mate) : mate[field[1]]) : '';
      return value || (own >= 0 ? row[own] : '');
    });
  });
  // кто есть в сведениях, но не в таблице (обычно староста) — добавляем
  for (const mate of byName.values()) if (mate) rows.push(names.map(name => name === 'ФИО' ? clean(mate.full_name) : name === 'Староста' ? (mate.captain ? 'да' : '')
    : name === 'Это вы' ? (mate === self ? 'да' : '')
    : (() => { const field = mateFields.find(([title]) => title === name); return field ? clean(typeof field[1] === 'function' ? field[1](mate) : mate[field[1]]) : ''; })()));
  // пустые столбцы не держим
  const keep = names.map((name, i) => (name === 'ФИО' || rows.some(row => row[i]) ? i : -1)).filter(i => i >= 0);
  return [{ ...base, columns: keep.map(i => names[i]), rows: rows.map(row => keep.map(i => row[i])) }];
}

// Сведения об одногруппниках (окно на сайте) меняются редко, а каждое окно — ~450 КБ: всю группу (~11 МБ)
// запрашиваем не чаще раза в 3 дня; в остальные обновления берём их из прошлой копии по ФИО.
export const groupDetailsInterval = 3 * 24 * 60 * 60 * 1000;
function reuseGroupDetails(sections, previous) {
  const base = sections[0];
  if (!base || !previous?.columns?.length) return null;
  const fio = base.columns.indexOf('ФИО'), oldFio = previous.columns.indexOf('ФИО');
  if (fio < 0 || oldFio < 0) return null;
  const norm = value => String(value ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  const old = new Map(previous.rows.map(row => [norm(row[oldFio]), row]));
  if (base.rows.some(row => !old.has(norm(row[fio])))) return null;   // в группе новый человек — запросим заново
  const columns = [...new Set([...base.columns, ...previous.columns])];
  const known = new Set(base.rows.map(row => norm(row[fio])));
  const rows = base.rows.map(row => columns.map(name => {
    const own = base.columns.indexOf(name), prev = previous.columns.indexOf(name);
    return (own >= 0 && row[own]) || (prev >= 0 ? old.get(norm(row[fio]))[prev] : '') || '';
  }));
  // кто был только в окнах (староста) — оставляем
  for (const row of previous.rows) if (!known.has(norm(row[oldFio]))) rows.push(columns.map(name => row[previous.columns.indexOf(name)] ?? ''));
  return [{ ...base, columns, rows, detailsAt: previous.detailsAt }];
}

export async function collectCabinet(portal, identity, { onError, me, previous, now = Date.now() } = {}) {
  const book = await portal.open('/student/book/list');
  if (await bookIdentity(portal, book) !== identity) throw new Error('Зачётная книжка принадлежит другой учётной записи');
  const views = [
    // Все курсы зачётки уже в HTML: переключает их Alpine на странице
    ['grades', () => tables(portal, book, { expected: ['Дисциплина', 'Результат'], semester: true })],
    ['session', () => readSession(portal)],
    ['orders', async () => tables(portal, await portal.open('/student/orders'), { expected: ['Номер приказа', 'Содержание'] })],
    ['plan', async () => {
      const rows = await portal.extract(await portal.open('/student/curriculum'), readPlan);
      if (!rows.length) throw new Error('Не найдены дисциплины учебного плана');
      return [{ columns: ['Индекс', 'Дисциплина', 'Часы', 'Период', 'Вид контроля'], rows }];
    }],
    ['trajectory', () => readTrajectory(portal)],
    ['profile', async () => {
      const rows = await portal.extract(await portal.open('/user/profile'), readProfile);
      if (!rows.length) throw new Error('Не найдены сведения профиля');
      return [{ columns: ['Поле', 'Значение'], rows }];
    }],
    // «Моя группа» — вкладка Alpine на рабочем столе, список уже в HTML. Берём все столбцы, которые показывает
    // сайт (ФИО, день рождения и т. п.) — для карточки одногруппника; столбец без заголовка (номер) не нужен.
    ['group', async () => {
      const html = await portal.open('/dashboard');
      const sections = (await tables(portal, html, { expected: ['ФИО'] })).map(section => {
        const keep = section.columns.map((name, i) => (name ? i : -1)).filter(i => i >= 0);
        return { ...section, columns: keep.map(i => section.columns[i]), rows: section.rows.map(row => keep.map(i => row[i])) };
      });
      // подробности по каждому — как окно на сайте, но не чаще раза в 3 дня; не вышло — остаётся таблица
      const prev = previous?.group?.[0];
      const fresh = Date.parse(prev?.detailsAt ?? '');
      if (Number.isFinite(fresh) && now - fresh < groupDetailsInterval) {
        const reused = reuseGroupDetails(sections, prev);
        if (reused) return reused;
      }
      let mates = [];
      try { mates = await readGroupMates(portal, html); } catch (error) { if (error instanceof SessionExpired) throw error; onError?.('group-details', error); }
      const merged = mergeGroup(sections, mates, me, identity);
      return mates.length ? merged.map(section => ({ ...section, detailsAt: new Date(now).toISOString() })) : merged;
    }],
  ];
  const sections = {};
  const unavailable = [];
  for (const [key, read] of views) {
    try {
      sections[key] = await read();
    } catch (error) {
      if (error instanceof SessionExpired) throw error;
      onError?.(key, error);
      unavailable.push(key);
    }
  }
  if (unavailable.length === views.length) throw new Error('Не удалось прочитать разделы кабинета');
  return { sections, unavailable };
}
