import { createHash, createHmac, randomBytes } from 'node:crypto';

// Уведомления о кабинете идут через бота — тем же путём, что изменения расписания.
// Приложение передаёт серверу метку label = HMAC(личный ключ уведомлений, "cabinet") и адрес канала бота (ntfy).
// Сервер после обновления кабинета кладёт в канал сообщение {q:"cab", u, n, t, c, h}:
//   u — sha256(label)[:16] (по нему бот находит чат), c — события, зашифрованные потоком из sha256(label|n),
//   h — HMAC(label, "cab|t|n|" + c). Сам личный ключ сервер не знает; бот вычисляет label из него сам.

const clip = (value, n = 120) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const b64u = buffer => buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function keystreamXor(secret, data) {
  const key = createHash('sha256').update(Buffer.concat([secret, Buffer.from('enc')])).digest();
  const out = Buffer.alloc(data.length);
  for (let i = 0; i * 32 < data.length; i++) {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(i);
    const block = createHash('sha256').update(Buffer.concat([key, counter])).digest();
    for (let j = 0; j < 32 && i * 32 + j < data.length; j++) out[i * 32 + j] = data[i * 32 + j] ^ block[j];
  }
  return out;
}

export function buildBotMessage(labelHex, items, now = Date.now()) {
  const label = Buffer.from(labelHex, 'hex');
  const nonce = randomBytes(8).toString('hex');
  const plain = Buffer.from(JSON.stringify({ items }));
  const cipher = keystreamXor(createHash('sha256').update(Buffer.concat([label, Buffer.from(nonce)])).digest(), plain);
  const h = createHmac('sha256', label).update(Buffer.concat([Buffer.from(`cab|${now}|${nonce}|`), cipher])).digest('hex');
  const u = createHash('sha256').update(label).digest('hex').slice(0, 16);
  return { q: 'cab', u, n: nonce, t: now, c: b64u(cipher), h };
}

// Канал бота — только https на разрешённом хосте (по умолчанию ntfy.sh) и имя канала, без пути и параметров
export function checkRelay(value, hosts = (process.env.CABINET_RELAY_HOSTS || 'ntfy.sh').split(',').map(h => h.trim().toLowerCase()).filter(Boolean)) {
  try {
    const url = new URL(value);
    const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
    if (!hosts.includes(url.host.toLowerCase()) || url.username || url.password || url.search || url.hash) return null;
    if (!/^\/[A-Za-z0-9_-]{16,64}$/.test(url.pathname)) return null;
    return url.href;
  } catch { return null; }
}

// Что изменилось в кабинете с прошлого обновления: новые оценки и новые или перенесённые события сессии.
// Первое обновление (прошлых данных нет) ничего не присылает.
export function cabinetEvents(before, after, now = Date.now()) {
  const events = [];
  const col = (section, name) => section.columns.indexOf(name);
  const grades = sections => sections.flatMap(section => section.rows.map(row => {
    const get = name => row[col(section, name)] ?? '';
    const { course, term, title } = section;
    return { s: get('Дисциплина'), r: get('Результат'), f: get('Форма контроля'), d: get('Дата'),
      m: course && term ? `${course} курс · ${term} семестр` : title, title, term, course };
  })).filter(g => g.r);
  if (Array.isArray(before?.grades) && Array.isArray(after?.grades)) {
    const old = grades(before.grades);
    let pending = grades(after.grades);
    // Расходуем каждую старую строку только один раз. В старой копии могли
    // совпасть и семестр, и дисциплина, и результат у разных курсов.
    const consume = matches => {
      pending = pending.filter(g => {
        const i = old.findIndex(p => p.s === g.s && p.f === g.f && p.r === g.r && matches(p, g));
        if (i < 0) return true;
        old.splice(i, 1);
        return false;
      });
    };
    consume((p, g) => p.m === g.m);
    consume((p, g) => !p.course && g.course && p.d === g.d &&
      (p.title === g.title || p.title === `${g.term} семестр`));
    for (const grade of pending) {
      events.push({ k: 'grade', s: clip(grade.s), r: clip(grade.r, 40), f: clip(grade.f, 40), m: clip(grade.m, 40), d: clip(grade.d, 20) });
    }
  }
  const session = sections => {
    const grouped = new Map();
    for (const section of sections) for (const [d, t, s, v, a] of section.rows) {
      const key = JSON.stringify([s, v]);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push({ s, v, d, t, a });
    }
    return grouped;
  };
  // Прошедшие события не присылаем: после смены формата (фильтр «Экзамены» сайта, новые виды) в сессии могут
  // впервые появиться уже прошедшие события — это не новость.
  const dayKey = value => { const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(String(value || '').trim()); return m ? `${m[3]}${m[2].padStart(2, '0')}${m[1].padStart(2, '0')}` : ''; };
  const today = dayKey(new Date(now + 4 * 3600e3).toISOString().slice(0, 10).split('-').reverse().join('.'));
  if (Array.isArray(before?.session) && Array.isArray(after?.session)) {
    const old = session(before.session);
    for (const [key, items] of session(after.session)) {
      const previous = old.get(key) ?? [];
      const changed = items.filter(item => {
        const exact = previous.findIndex(was => was.d === item.d && was.t === item.t && was.a === item.a);
        if (exact < 0) return true;
        previous.splice(exact, 1);
        return false;
      });
      // Если осталось несколько вариантов, прежнее время нельзя надёжно определить.
      const moved = changed.length === 1 && previous.length === 1 ? [previous[0].d, previous[0].t, previous[0].a].filter(Boolean).join(' · ') : '';
      for (const item of changed) {
        if (dayKey(item.d) && dayKey(item.d) < today) continue;
        events.push({ k: 'exam', s: clip(item.s), v: clip(item.v, 40), d: clip(item.d, 20), t: clip(item.t, 20), a: clip(item.a, 80), ...(moved ? { o: clip(moved, 120) } : {}) });
      }
    }
  }
  return events.slice(0, 20);
}

export async function sendToBot(notify, items, { fetch: send = globalThis.fetch, now = Date.now() } = {}) {
  const relay = checkRelay(notify?.relay);
  if (!relay || !/^[0-9a-f]{64}$/.test(notify?.label || '') || !items.length) return false;
  const response = await send(relay, { method: 'POST', redirect: 'error', body: JSON.stringify(buildBotMessage(notify.label, items, now)), signal: AbortSignal.timeout(15000) });
  return response.ok;
}
