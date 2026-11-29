import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

const accountPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = value => createHash('sha256').update(value).digest('hex');
const pending = () => ({ version: 1, status: 'pending', syncedAt: null, sections: null });

async function readJson(file, fallback = null) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function writeJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

// ---------- шифрование сессий ----------
// В файле сессии — cookie «Запомнить меня» (это вход в кабинет студента) и все данные кабинета, включая
// телефоны и дни рождения одногруппников. Файл шифруется AES-256-GCM ключом, который лежит ВНЕ каталога
// данных: копия или утечка каталога без ключа ничего не даёт. Номер подключения и поколение входят в
// проверяемые данные (AAD) — файл одного студента нельзя подложить другому.
// Ключ: CABINET_STATE_KEY (32 байта в base64url или hex) или файл CABINET_KEY_FILE
// (по умолчанию ~/.config/sodp55u-cabinet/state.key, создаётся сам с правами 0600).
const cipherName = 'aes-256-gcm';
export const defaultKeyFile = () => process.env.CABINET_KEY_FILE || join(homedir(), '.config', 'sodp55u-cabinet', 'state.key');
function parseKey(text) {
  const value = String(text).trim();
  const key = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64url');
  if (key.length !== 32) throw new Error('Ключ шифрования кабинета должен быть 32 байта (base64url или hex)');
  return key;
}
const isEncrypted = value => value?.enc === cipherName;
function seal(key, value, aad) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(cipherName, key, iv);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return { enc: cipherName, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), data: data.toString('base64url') };
}
function open(key, box, aad) {
  const decipher = createDecipheriv(cipherName, key, Buffer.from(box.iv, 'base64url'));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(box.tag, 'base64url'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(box.data, 'base64url')), decipher.final()]).toString('utf8'));
}
// файлы сессий всех подключений: [номер, имя файла]
async function sessionFiles(dir) {
  const out = [];
  for (const id of await readdir(dir).catch(() => [])) {
    if (!accountPattern.test(id)) continue;
    for (const name of await readdir(join(dir, id)).catch(() => [])) {
      if (/^[a-f0-9-]{36}\.json$/.test(name)) out.push([id, name]);
    }
  }
  return out;
}
async function loadKey(dir, keyFile) {
  if (process.env.CABINET_STATE_KEY) return parseKey(process.env.CABINET_STATE_KEY);
  const file = resolve(keyFile);
  const inside = relative(dir, file);
  if (!inside.startsWith('..') && !inside.startsWith('/')) throw new Error('Ключ шифрования должен лежать вне каталога данных кабинета (CABINET_KEY_FILE)');
  try { return parseKey(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  // Ключа нет. Если в каталоге уже есть зашифрованные сессии, новый ключ их не откроет — не создаём его молча.
  for (const [id, name] of await sessionFiles(dir)) {
    if (isEncrypted(await readJson(join(dir, id, name)).catch(() => null))) {
      throw new Error(`Не найден ключ шифрования ${file}, а сессии в ${dir} зашифрованы. Верните ключ или задайте CABINET_KEY_FILE`);
    }
  }
  await mkdir(dirname(file), { mode: 0o700, recursive: true });
  const key = randomBytes(32);
  try { await writeFile(file, `${key.toString('base64url')}\n`, { mode: 0o600, flag: 'wx' }); }
  catch (error) { if (error.code === 'EEXIST') return parseKey(await readFile(file, 'utf8')); throw error; }
  return key;
}

export async function openStore(location = process.env.CABINET_STATE_DIR || join(homedir(), '.local', 'state', 'sodp55u-cabinet'), { keyFile = defaultKeyFile() } = {}) {
  const dir = resolve(location);
  await mkdir(dir, { mode: 0o700, recursive: true });
  await chmod(dir, 0o700);
  const key = await loadKey(dir, keyFile);
  const accountFile = id => join(dir, id, 'account.json');
  const sessionFile = account => join(dir, account.id, `${account.generation}.json`);
  const aad = (id, generation) => `sodp55u-cabinet/${id}/${generation}`;
  const writeSession = (account, value) => writeJson(sessionFile(account), seal(key, value, aad(account.id, account.generation)));
  async function readSession(account, fallback) {
    const raw = await readJson(sessionFile(account));
    if (raw == null) return fallback;
    if (!isEncrypted(raw)) return raw;   // файл прежней версии, без шифрования — зашифруется при следующей записи
    try { return open(key, raw, aad(account.id, account.generation)); }
    catch {
      // Файл повреждён или подложен от другого подключения: данных нет, нужен новый вход
      console.error('Не удалось расшифровать сессию одного из подключений — потребуется новый вход.');
      return { browserState: null, snapshot: { ...pending(), status: 'expired' } };
    }
  }
  // Ключ не подходит к уже зашифрованным сессиям — останавливаемся сразу, а не «теряем» всех студентов по одному
  // (один повреждённый файл не мешает: достаточно, чтобы открылась хоть одна сессия)
  let sealed = 0, opened = 0;
  for (const [id, name] of await sessionFiles(dir)) {
    const raw = await readJson(join(dir, id, name)).catch(() => null);
    if (!isEncrypted(raw)) continue;
    sealed++;
    try { open(key, raw, aad(id, name.slice(0, -5))); opened++; break; } catch { /* следующий */ }
  }
  if (sealed && !opened) throw new Error('Ключ шифрования не подходит к сохранённым сессиям кабинета');
  // Сессии прежней версии (открытым текстом) шифруем сразу при запуске
  for (const [id, name] of await sessionFiles(dir)) {
    const file = join(dir, id, name);
    const raw = await readJson(file).catch(() => null);
    if (raw && !isEncrypted(raw)) await writeJson(file, seal(key, raw, aad(id, name.slice(0, -5))));
  }
  const disabledFile = id => join(dir, id, 'disabled.json');
  const find = async id => {
    if (!accountPattern.test(id)) return null;
    const account = await readJson(accountFile(id));
    if (account && !account.disabled && await readJson(disabledFile(id))) account.disabled = true;
    return account;
  };
  const ensureDisabled = async id => {
    const account = await readJson(accountFile(id));
    if (!account.disabled) await writeJson(accountFile(id), { ...account, disabled: true });
    return account;
  };
  const writeAccount = async account => {
    const marker = disabledFile(account.id);
    if (!(await readJson(marker))) {
      await writeJson(accountFile(account.id), account);
      if (!(await readJson(marker))) return true;
    }
    // При откате прежняя версия проверяет только поле disabled в account.json.
    await ensureDisabled(account.id);
    return false;
  };
  const mutations = new Map();
  const mutate = async (id, change) => {
    const previous = mutations.get(id);
    const next = (previous ?? Promise.resolve()).catch(() => {}).then(change);
    mutations.set(id, next);
    try { return await next; }
    finally { if (mutations.get(id) === next) mutations.delete(id); }
  };

  return {
    async accounts() {
      const accounts = await Promise.all((await readdir(dir)).map(find));
      return accounts.filter(account => account && !account.disabled);
    },
    find,
    async findByKey(key) {
      const id = /^sc_([a-f0-9-]{36})\.[\w-]{43}$/.exec(key)?.[1];
      const account = id && await find(id);
      if (!account || account.disabled || !/^[a-f0-9]{64}$/.test(account.keyHash)) return null;
      return timingSafeEqual(Buffer.from(account.keyHash, 'hex'), Buffer.from(digest(key), 'hex')) ? account : null;
    },
    async create(identity, browserState) {
      const id = randomUUID();
      const key = `sc_${id}.${randomBytes(32).toString('base64url')}`;
      const account = { id, identity, keyHash: digest(key), generation: randomUUID() };
      await mkdir(join(dir, id), { mode: 0o700 });
      await writeSession(account, { browserState, snapshot: pending() });
      await writeJson(accountFile(id), account);
      return { id, key };
    },
    async reconnect(id, identity, browserState) {
      return mutate(id, async () => {
        const account = await find(id);
        if (!account || account.disabled || account.identity !== identity) throw new Error('Подключение отсутствует или выбрана другая учётная запись');
        const old = await this.session(account);
        const next = { ...account, generation: randomUUID() };
        await writeSession(next, { browserState, snapshot: { ...old.snapshot, status: 'pending' } });
        let active;
        try { active = await writeAccount(next); }
        catch (error) { await rm(sessionFile(next), { force: true }); throw error; }
        await rm(sessionFile(account), { force: true });
        if (!active) {
          await rm(sessionFile(next), { force: true });
          throw new Error('Подключение отключено');
        }
      });
    },
    // Куда слать уведомления о кабинете: метка из личного ключа уведомлений и канал бота (или null — не слать)
    async setNotify(id, notify) {
      return mutate(id, async () => {
        const account = await find(id);
        if (!account || account.disabled) return false;
        const next = { ...account };
        if (notify) next.notify = { label: notify.label, relay: notify.relay };
        else delete next.notify;
        return writeAccount(next);
      });
    },
    async disable(id) {
      const account = await find(id);
      if (!account || account.disabled) throw new Error('Подключение не найдено');
      // CLI отключает доступ независимо от конкурентной записи account.json сервисом.
      await writeJson(disabledFile(id), true);
      const current = await ensureDisabled(id);
      await rm(sessionFile(current), { force: true });
    },
    async session(account) {
      return readSession(account, { browserState: null, snapshot: pending() });
    },
    async saveSession(account, value) {
      const current = await find(account.id);
      if (!current || current.disabled || current.generation !== account.generation) return false;
      const file = sessionFile(account);
      await writeSession(account, value);
      const latest = await find(account.id);
      if (!latest || latest.disabled || latest.generation !== account.generation) {
        await rm(file, { force: true });
        return false;
      }
      return true;
    },
  };
}
