(() => {
  "use strict";
  // Карточки пар: неподвижный текст при смене раскрытия.
  // 120 Гц: подготовка возврата и передача слоёв согласованы с навигацией.

  // Личный кабинет собирается из тех же деталей, что и остальное приложение: шапка экрана,
  // карточка с аватаром, блок с кольцом, списки со стрелкой и переход вглубь с кнопкой «назад».
  // Общие помощники приложение отдаёт через window.sodp (index.html).
  const connectionKey = "student-cabinet-connection";
  const keyPattern = /^sc_[\da-f-]{36}\.[\w-]{43}$/;
  const svg = (d, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const pages = [
    // id, название, адрес на сайте вуза, оттенок значка, значок
    ["session", "Сессия", "schedule", 4, "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM9 15l2 2 4-4"],
    ["grades", "Зачётка", "student/book/list", 150, "M5 4h14v16H5a2 2 0 0 1 0-4h14M5 4a2 2 0 0 0-2 2v12M8 10l2 2 4-4"],
    ["trajectory", "Траектория", "student/trajectory", 32, "M4 18l6-6 4 4 6-9m-5 0h5v5"],
    ["plan", "Учебный план", "student/curriculum", 214, "M8 4h12M8 9h12M8 14h12M8 19h12M4 4h.01M4 9h.01M4 14h.01M4 19h.01"],
    ["group", "Моя группа", "dashboard", 268, "M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM3 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2m0-17a4 4 0 0 1 0 8m2 3a4 4 0 0 1 3 4v2"],
    ["orders", "Приказы", "student/orders", 338, "M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"],
    ["profile", "Профиль", "user/profile", 188, "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM5 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"],
  ];
  const listed = ["session", "grades", "trajectory", "plan", "group", "orders"];
  const icons = {
    refresh: svg("M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5", 18),
    ext: svg("M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6", 18),
    chev: svg("m9 18 6-6-6-6", 18),
    left: svg("m15 18-6-6 6-6", 20),
    out: svg("M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9", 20),
    lock: svg("M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4", 28),
    wifi: svg("M12 20h.01M2 8.82a15 15 0 0 1 20 0M5 12.86a10 10 0 0 1 14 0M8.5 16.43a5 5 0 0 1 7 0M2 2l20 20", 28),
    empty: svg("M4 7h16M4 12h10M4 17h7", 28),
    search: svg("M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-3.5-3.5", 18),
    check: svg("m5 12 5 5 9-10", 14),
    copy: svg("M8 8h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1ZM16 8V5a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3", 16),
  };
  const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  const dateFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Samara" });
  // «Сегодня» — по Самаре, как у бота и сервера, а не по часам телефона: иначе в другом часовом поясе
  // «завтра» и «сегодня» у экзамена сдвигались вечером. ?now=… (так открывают тесты) — тот же момент, что у приложения.
  const NOW_OVERRIDE = new URLSearchParams(location.search).get("now");
  const nowMs = () => { const t = NOW_OVERRIDE ? Date.parse(`${NOW_OVERRIDE}:00+04:00`) : NaN; return Number.isFinite(t) ? t : Date.now(); };
  const samaraParts = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Samara", year: "numeric", month: "numeric", day: "numeric" });
  let daySecond, dayStamp;
  function today() {
    const now = nowMs(), second = Math.floor(now / 1000);
    if (second !== daySecond) {
      const p = Object.fromEntries(samaraParts.formatToParts(now).map(({ type, value }) => [type, value]));
      dayStamp = +new Date(+p.year, +p.month - 1, +p.day);
      daySecond = second;
    }
    return new Date(dayStamp);
  }
  // Короткий постоянный номер для адреса экрана («cab:subject:s1k3f9»): по номеру в списке после обновления
  // открывался бы другой человек или предмет, если список изменился
  const shortId = (text) => { let h = 2166136261; for (const c of String(text)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

  let homeDirty = true, homeDay = "", homeCache = null;
  const sectionViews = new Map();
  function paintSection(id, markup) {
    // Полный HTML учитывает дату, оценки, выбор семестра и актуальность данных.
    const reuse = data && !loadError && !reauthenticating &&
      !["expired","pending","error"].includes(data.status) &&
      ["session","grades","plan","subject","orders","trajectory","profile"].includes(id);
    // Держим отдельные узлы соседних семестров в том же общем лимите.
    // Сверяем всю разметку, включая новые оценки и сегодняшнюю дату.
    const term = id === "grades" ? gradesSem : id === "plan" ? planSem : null;
    const key = id + ":" + pageArg + (term == null ? "" : ":" + term);
    const saved = sectionViews.get(key);
    sectionViews.delete(key);
    const same = reuse && saved?.markup === markup;
    if (same && saved.nodes.length === root.childNodes.length &&
        saved.nodes.every((n,i) => n === root.childNodes[i])) {
      // Не пересобираем массив узлов и не сбрасываем положение списка.
      if (!root.querySelector("form, input, dialog, textarea, select, [contenteditable], [data-folding]")) sectionViews.set(key,saved);
      return;
    }
    const restored = same && saved.nodes.every(n => !n.isConnected);
    const measure = app().cabinetTiming;
    const mount = () => {
      if (restored && saved.fragment && saved.nodes.every(n => n.parentNode === saved.fragment)) {
        root.replaceChildren(saved.fragment);
        saved.fragment = null;
        app().preparedSection?.();
      } else if (restored) root.replaceChildren(...saved.nodes);
      else root.innerHTML = markup;
    };
    if (measure) measure(restored ? "Кабинет · готовый раздел" : "Кабинет · вставка раздела",mount);
    else mount();
    if (reuse && markup.length < 180000 && !root.querySelector("form, input, dialog, textarea, select, [contenteditable], [data-folding]")) {
      sectionViews.set(key, restored ? saved : {markup, nodes:[...root.childNodes]});
      // Умещаем цепочку «раздел → предмет → детали» с общим лимитом разметки.
      let size = 0;
      for (const entry of sectionViews.values()) size += entry.markup.length;
      while (sectionViews.size > 3 || size > 360000) {
        const oldest = sectionViews.keys().next().value;
        size -= sectionViews.get(oldest).markup.length;
        sectionViews.delete(oldest);
      }
    }
  }
  let pollTimer = 0, lastVerified = 0;
  // Переходы между разделами не запускают новый запрос к одной и той же копии.
  // Ручное обновление, повтор после ошибки и опрос ожидающих данных остаются отдельными.
  let verifyMountTimer = 0;
  function loadOnMount() {
    clearTimeout(verifyMountTimer);
    if (lastVerified && data && !loadError && !["expired","pending","error"].includes(data.status) &&
        Date.now() - lastVerified < 15000) {
      schedulePoll();
      return;
    }
    if (connection && data && !loadError && !["expired","pending","error"].includes(data.status) &&
        app().interacting?.() && !request && !refreshRequest) {
      const account = connection, snapshot = data, verified = lastVerified;
      // Не начинать фоновый запрос прямо во время замены экрана.
      verifyMountTimer = setTimeout(() => {
        if (root?.isConnected && !document.hidden && account === connection && snapshot === data &&
            lastVerified === verified && !refreshRequest && !request) load();
      }, 500);
      return;
    }
    load();
  }
  let root, request, refreshRequest, page = "home", pageArg = "", searchText = "";
  let connection = readConnection();
  let data = null, dataTag = "";   // снимок кабинета и его ETag с сервера
  let loadError = "";
  let reauthenticating = false;

  // ---------- помощники приложения (с запасным вариантом, если кабинет открыт отдельно) ----------
  const app = () => window.sodp || {};
  const esc = (value) => String(value == null ? "" : value)
    // «ауд. 3105», «корп. 3», «№ 1259/4», «72 ч», «2 з. е.» не разрываются переносом строки
    .replace(/(ауд\.|корп\.|№|з\.) (?=\S)/g, "$1\u00a0").replace(/(\d) (ч|з\.|дн|мин)(?=[\s.,·]|$)/g, "$1\u00a0$2").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hue = (name) => (app().hue ? app().hue(name) : 214);
  const initials = (name) => (app().initials ? app().initials(name) : String(name).trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase());
  const haptic = (kind) => { try { app().haptic?.(kind); } catch (e) { /* без вибрации */ } };
  const ago = (iso) => {
    try { if (app().fmtAgo) return app().fmtAgo(iso); } catch (e) { /* ниже — запасной вариант */ }
    const t = Date.parse(iso); return Number.isFinite(t) ? dateFormat.format(t) : "";
  };
  const plural = (n, a, b, c) => { const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? a : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? b : c; };
  const shortDate = (value) => {
    const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(String(value || "").trim());
    return m ? `${+m[1]} ${MONTHS[+m[2] - 1] || ""} ${m[3]}` : String(value || "");
  };
  const dateKey = (value) => { const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(String(value || "").trim()); return m ? `${m[3]}${m[2].padStart(2, "0")}${m[1].padStart(2, "0")}` : ""; };

  // ---------- подключение к серверу кабинета ----------
  function endpoint(address, method = "snapshot") {
    const url = new URL(address);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.username || url.password || url.search || url.hash) {
      throw new Error("Укажите HTTPS-адрес сервера подключения.");
    }
    return new URL(`${url.pathname.replace(/\/$/, "")}/cabinet/v1/${method}`, url.origin).href;
  }
  async function configuredServer() {
    const config = await fetch(new URL("cabinet-config.json", document.baseURI), {
      cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(6000),
    });
    if (!config.ok) throw new Error();
    const { server } = await config.json();
    if (!server) throw new Error();
    endpoint(server, "login");
    return server;
  }
  function readConnection() {
    try {
      const saved = JSON.parse(localStorage.getItem(connectionKey));
      if (keyPattern.test(saved?.key || "") && saved?.address) return { address: saved.address, key: saved.key, url: endpoint(saved.address) };
    } catch (error) { /* вход останется доступен без сохранённого подключения */ }
    return null;
  }
  const accountScope = (value) => value ? `${value.url}|${value.key.split(".")[0]}` : "";
  const scopedKey = (key, value = connection) => `${key}:${accountScope(value)}`;
  let dataEventQueued = false, scheduleChanged = false;
  function notifySchedule(changed = true) {
    scheduleChanged ||= changed;
    if (dataEventQueued) return;
    dataEventQueued = true;
    queueMicrotask(() => {
      dataEventQueued = false;
      const detail = {scheduleChanged};
      scheduleChanged = false;
      window.dispatchEvent(new CustomEvent("cabinet:data", {detail}));
    });
  }
  function replaceConnection(value) {
    clearTimeout(verifyMountTimer);
    lastVerified = 0;
    examsCache = controlsCache = kindsCache = null;
    clearTimeout(pendingDraw);
    sectionViews.clear();
    homeCache = null;
    homeDirty = true;
    const accountChanged = accountScope(connection) !== accountScope(value);
    request?.abort();
    refreshRequest?.abort();
    request = null;
    refreshRequest = null;
    connection = value;
    schedulePoll();
    ({ snapshot: data, etag: dataTag } = cachedSnapshot(value));
    loadError = "";
    reauthenticating = false;
    if (accountChanged) {
      notifySchedule();
      gradeEvents = savedGradeEvents();
      openSteps.clear();
      closedSteps.clear();
      planSem = gradesSem = null;
      searchText = "";
    }
  }
  function setConnection(value) {
    replaceConnection(value);
    try {
      if (value) localStorage.setItem(connectionKey, JSON.stringify({ address: value.address, key: value.key }));
      else localStorage.removeItem(connectionKey);
    } catch (error) { /* хранение ключа может быть отключено в браузере */ }
  }
  // etag — метка копии, которая уже есть у приложения: сервер ответит 304 без тела, если она не изменилась.
  // Возвращает { notModified: true } или { snapshot, etag }.
  async function getSnapshot(config, signal, etag = "") {
    let response;
    try {
      response = await fetch(config.url, {
        cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
        headers: { Authorization: `Bearer ${config.key}`, ...(etag ? { "If-None-Match": etag } : {}) }, signal,
      });
    } catch (failure) { throw new Error("Не удалось связаться с сервером.", { cause: failure }); }
    if (response.status === 401) throw Object.assign(new Error("Подключение отозвано. Отключите кабинет и войдите снова."), { status: 401 });
    if (response.status === 304 && etag) return { notModified: true };
    if (!response.ok) throw new Error("Сервер пока не может предоставить данные.");
    const result = await response.json().catch(() => null);
    if (result?.version !== 1) throw new Error("Сервер вернул данные в неизвестном формате.");
    return { snapshot: result, etag: response.headers.get("ETag") || "" };
  }

  // ---------- данные для экранов ----------
  const sections = (id) => (Array.isArray(data?.sections?.[id]) ? data.sections[id] : null);
  const col = (section, name) => section.columns.indexOf(name);
  function markKind(value) {
    const s = String(value || "").trim().toLowerCase();
    if (/^(отлично|5|зачтено|зачет|зачёт)$/.test(s)) return "good";
    if (/^(хорошо|4)$/.test(s)) return "ok";
    if (/^(удовлетворительно|удовл\.?|3)$/.test(s)) return "mid";
    if (/^(неудовлетворительно|неуд\.?|2|не зачтено|незачет|незачёт|неявка|не явился)$/.test(s)) return "bad";
    return s ? "other" : "";
  }
  const SCORE = { good: 5, ok: 4, mid: 3, bad: 2 };
  const markClass = { good: "k-lec", ok: "k-oth", mid: "k-prac", bad: "cab-bad", other: "cab-neutral" };
  // Снимки заменяются целиком. Старые списки не удерживаем после выхода.
  const gradesBySnapshot = new WeakMap();
  function gradeRows() {
    const source = sections("grades");
    if (!source) return [];
    if (gradesBySnapshot.has(source)) return gradesBySnapshot.get(source);
    const rows = source.flatMap((section) => {
      const [d, f, dt, r, t, h, z] = ["Дисциплина", "Форма контроля", "Дата", "Результат", "Преподаватель", "Часы", "Зач. ед."].map((n) => col(section, n));
      return section.rows.map((row) => ({
        course: section.course, term: section.term, title: section.title,
        semester: section.course && section.term ? `${section.course} курс · ${section.term} семестр` : section.title, subject: row[d] || row[0] || "—", form: row[f] || "", date: row[dt] || "", result: row[r] || "",
        teacher: row[t] || "", hours: row[h] || "", units: row[z] || "",
      }));
    });
    gradesBySnapshot.set(source, rows);
    return rows;
  }
  function average(rows) {
    const numeric = rows.map((row) => String(row.result).trim().toLowerCase())
      .map((s) => ({ отлично: 5, хорошо: 4, удовлетворительно: 3, неудовлетворительно: 2, 5: 5, 4: 4, 3: 3, 2: 2 }[s])).filter(Boolean);
    return numeric.length ? numeric.reduce((a, b) => a + b, 0) / numeric.length : null;
  }
  const gradeSummaries = new WeakMap();
  function gradeSummary() {
    const source = gradeRows();
    if (gradeSummaries.has(source)) return gradeSummaries.get(source);
    const rows = source.filter(r => r.result);
    let last = null, latest = "";
    for (const row of rows) {
      const key = dateKey(row.date);
      if (!last || key > latest) { last = row; latest = key; }
    }
    const result = {rows, last, avg:average(rows), passed:rows.filter(r => markKind(r.result) !== "bad").length};
    gradeSummaries.set(source,result);
    return result;
  }
  const fmtAvg = (value) => value.toFixed(1).replace(".", ",");
  // «Имя Фамилия»: сайт в профиле показывает только имя — фамилию берём из ФИО в списке группы,
  // если там ровно один человек с таким именем (ФИО на сайте — «Фамилия Имя Отчество»)
  // Сайт в профиле показывает только имя. Фамилию берём из «Моей группы»: если там один человек с таким именем —
  // это вы; если несколько (три Дмитрия) — студент один раз выбирает себя в профиле, выбор хранится на устройстве.
  const meKey = "cabinet-me";
  const normName = (v) => String(v || "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
  const asShown = (fio) => { const [last, first] = fio.trim().split(/\s+/); return first ? `${first} ${last}` : last || ""; };
  function nameCandidates(fields = profileFields()) {
    if (fields.get("ФИО") || fields.get("Фамилия")) return [];
    const first = (fields.get("Имя") || "").trim();
    if (!first || /\s/.test(first) || people().some((p) => p.me)) return [];
    return people().filter((p) => normName(p.name.split(/\s+/)[1]) === normName(first));
  }
  function fullName(fields) {
    const full = (fields.get("ФИО") || [fields.get("Фамилия"), fields.get("Имя"), fields.get("Отчество")].filter(Boolean).join(" ")).trim();
    const words = full.split(/\s+/).filter(Boolean);
    if (!words.length) return "";
    if (words.length === 1) {
      const self = people().find((p) => p.me);   // сервер узнал вас в группе по личному номеру
      if (self) return asShown(self.name);
      const same = nameCandidates(fields);
      if (same.length === 1) return asShown(same[0].name);
      const chosen = same.find((p) => normName(p.name) === normName(chosenMe()));
      return chosen ? asShown(chosen.name) : words[0];
    }
    // «Фамилия Имя Отчество» (как в группе) → «Имя Фамилия»; иначе считаем, что уже «Имя Фамилия»
    const fio = fields.get("Фамилия") || people().some((p) => normName(p.name).startsWith(normName(`${words[0]} ${words[1]}`)));
    return fio ? `${words[1]} ${words[0]}` : `${words[0]} ${words[1]}`;
  }
  function chosenMe() { return readJSON(scopedKey(meKey), ""); }
  const needsMe = () => { const c = nameCandidates(); return c.length > 1 && !c.some((p) => normName(p.name) === normName(chosenMe())); };
  function profileFields() { return new Map((sections("profile") || []).flatMap(({ rows }) => rows)); }
  function profileSummary() {
    const fields = profileFields();
    const name = fullName(fields);
    const group = fields.get("Группа") || fields.get("Учебная группа");
    const course = fields.get("Курс");
    return { name, meta: [group, /^\d+$/.test(course ?? "") ? `${course}\u00a0курс` : course].filter(Boolean).join(" · ") };
  }
  // Статус семестра — по датам, а не по подписи сайта: внизу каждого семестра у сайта стоит пояснение к значку
  // («курс полностью пройден»), а не статус — из-за него все семестры выглядели пройденными.
  // «2026/2027 (зимний)» — сентябрь 2026 – январь 2027 (с сессией); «(летний)» — февраль – июль 2027.
  function semesterPhase(title, now = today()) {
    const m = /(\d{4})\s*\/\s*(\d{4}).*?(зим|осен|лет|весен)/i.exec(String(title || ""));
    if (!m) return "";
    const winter = /зим|осен/i.test(m[3]);
    const start = winter ? new Date(+m[1], 8, 1) : new Date(+m[2], 1, 1);
    const end = winter ? new Date(+m[2], 1, 1) : new Date(+m[2], 7, 1);
    return now < start ? "future" : now >= end ? "done" : "now";
  }
  const PHASE_TEXT = { done: "Пройден", now: "Идёт сейчас", future: "Впереди" };
  function trajectoryNow() {
    const list = sections("trajectory") || [];
    const current = list.find((s) => semesterPhase(s.title) === "now")
      || list.filter((s) => semesterPhase(s.title) === "done").pop() || list[list.length - 1];
    return current ? { title: current.title, status: semesterPhase(current.title) === "now" ? "идёт сейчас" : "", count: list.length } : null;
  }
  function statusText() {
    if (refreshRequest) return "Обновляем с сайта вуза…";
    if (!data) return loadError || "Загрузка кабинета…";
    if (data.status === "pending") return "Первое обновление кабинета…";
    const when = Number.isFinite(Date.parse(data.syncedAt)) ? `обновлено ${ago(data.syncedAt)}` : "обновлений пока нет";
    if (data.status === "error") return `Сайт вуза не ответил · ${when}`;
    if (data.status === "partial") return `Часть разделов не обновилась · ${when}`;
    return when[0].toUpperCase() + when.slice(1);
  }
  const cabinetStatus = () => loadError ? (data ? `${loadError} ${statusText()}` : loadError) : statusText();
  // ---------- сессия: экзамены, зачёты и консультации из раздела «Расписание» сайта ----------
  const WD = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
  const MONTHS_FULL = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const sessionTypes = new Map([
    ["э", "Экзамен"], ["экзамен", "Экзамен"],
    ["з", "Зачёт"], ["зачет", "Зачёт"],
    ["зд", "Зачёт с оценкой"], ["зачет с оценкой", "Зачёт с оценкой"], ["дифференцированный зачет", "Зачёт с оценкой"],
    ["консультация", "Консультация"], ["консультации", "Консультация"],
  ]);
  function groupSessionEvents() {
    const events = [];
    for (const week of app().groupSchedule?.()?.weeks || []) {
      for (const day of week.days) {
        for (const lesson of day.lessons) {
          const kind = sessionTypes.get(String(lesson.type || "").trim().toLowerCase().replace(/ё/g, "е"));
          if (kind) events.push({ date: day.date, time: lesson.time || "", subject: lesson.subject,
            kind, room: lesson.room, teacher: lesson.extra });
        }
      }
    }
    return events;
  }
  const sessionStart = (time) => {
    const match = /^(\d{1,2}):(\d{2})/.exec(time.trim());
    return match ? `${match[1].padStart(2, "0")}:${match[2]}` : "";
  };
  const sessionKey = (event) => [dateKey(event.date), sessionStart(event.time), subjectKey(event.subject),
    controlOf(event.kind) || subjectKey(event.kind)].join("|");
  const canViewSession = () => !!connection && !!data && data.status !== "expired";
  // Данные кабинета и расписание группы заменяются целиком при обновлении.
  // Дату «сегодня» в кэш не включаем, она проверяется при показе события.
  const sessionsBySnapshot = new WeakMap();
  function sessionEvents(includeGroup = false) {
    if (!canViewSession()) return [];
    let cache = sessionsBySnapshot.get(data);
    if (!cache) { cache = {}; sessionsBySnapshot.set(data, cache); }
    if (!includeGroup) return cache.personal ??= buildSession(false);
    const group = app().groupSchedule?.();
    if (!cache.merged || cache.group !== group) {
      cache.merged = buildSession(true);
      cache.group = group;
    }
    return cache.merged;
  }
  function buildSession(includeGroup) {
    const events = (sections("session") || []).flatMap((s) => s.rows.map((r) => {
      const get = (n) => r[col(s, n)] || "";
      return { date: get("Дата"), time: get("Время"), subject: get("Дисциплина"), kind: get("Вид"), room: get("Аудитория"), teacher: get("Преподаватель") };
    }));
    if (includeGroup) {
      const personal = new Set(events.map(sessionKey));
      const seen = new Set();
      for (const event of groupSessionEvents()) {
        const key = sessionKey(event);
        const row = [key, event.room, event.teacher].join("|");
        if (personal.has(key) || seen.has(row)) continue;
        seen.add(row);
        events.push(event);
      }
    }
    return events.flatMap((event) => {
      const date = dateKey(event.date);
      return date ? [{ ...event, day: new Date(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6)) }] : [];
    }).sort((a, b) => a.day - b.day || sessionStart(a.time).localeCompare(sessionStart(b.time)));
  }
  const daysUntil = (day) => Math.round((day - today()) / 864e5);
  const inDays = (n) => n === 0 ? "сегодня" : n === 1 ? "завтра" : n === 2 ? "послезавтра" : `через\u00a0${n}\u00a0${plural(n, "день", "дня", "дней")}`;
  const isExam = (e) => /экзам|зач/i.test(e.kind);
  // Время портала — самарское. Если конец пары не указан, не угадываем длительность.
  function examEnd(event) {
    const match = /^\s*\d{1,2}:\d{2}\s*[-–—]\s*(\d{1,2}):(\d{2})\b/.exec(event.time);
    if (!match || +match[1] > 23 || +match[2] > 59) return Infinity;
    const d = event.day;
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), +match[1] - 4, +match[2]);
  }
  function nextExam(events = sessionEvents(true)) {
    const now = nowMs(), grades = gradeRows();
    return events.find(e => isExam(e) && daysUntil(e.day) >= 0 && examEnd(e) > now &&
      !["good", "ok", "mid"].includes(markKind(gradeFor(e, grades)?.result)));
  }
  // Меняем карточку и без нового снимка, в том числе при работе без сети.
  let examTimer = 0, examDeadline = Infinity;
  function armExamTimer() {
    if (Number.isFinite(examDeadline))
      examTimer = setTimeout(drawWhenIdle, Math.max(0, examDeadline - nowMs()));
  }
  function nextDeadline() {
    if (NOW_OVERRIDE || !canViewSession()) return Infinity;
    const next = nextExam();
    if (!next) return Infinity;
    const d = today();
    const midnight = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + 1, -4);
    return Math.min(midnight, examEnd(next));
  }
  function scheduleExamChange() {
    clearTimeout(examTimer);
    examDeadline = page === "home" || page === "session" ? nextDeadline() : Infinity;
    if (Number.isFinite(examDeadline)) armExamTimer();
  }
  const kindClass = (kind) => /экзам/i.test(kind) ? "cab-bad" : /зач/i.test(kind) ? "k-prac" : "k-oth";
  // Оценка именно за это событие сессии: тот же предмет (без учёта ё, кавычек, пробелов) и тот же вид контроля,
  // поставлена в день события или позже — до двух месяцев, с пересдачей (берём последнюю). Оценка прошлого
  // семестра по тому же предмету к новому экзамену не относится.
  const controlOf = (text) => (/экзам/i.test(text) ? "exam" : /зач/i.test(text) ? "credit" : "");
  const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  function gradeFor(event, grades) {
    if (!isExam(event)) return null;
    const key = subjectKey(event.subject), kind = controlOf(event.kind);
    const from = ymd(event.day), until = ymd(new Date(event.day.getFullYear(), event.day.getMonth(), event.day.getDate() + 60));
    return grades.filter((g) => {
      const when = dateKey(g.date);
      return g.result && when && when >= from && when <= until && subjectKey(g.subject) === key && (!g.form || !kind || controlOf(g.form) === kind);
    }).sort((a, b) => dateKey(b.date).localeCompare(dateKey(a.date)))[0] || null;
  }

  // События сессии по дням для расписания: «2026-12-25» → [{ time, subject, kind, room, teacher, exam }]
  let examsCache = null;
  function examsByDay() {
    if (examsCache?.data === data) return examsCache.map;
    const map = new Map();
    for (const e of sessionEvents()) {
      const iso = ymd(e.day).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
      if (!map.has(iso)) map.set(iso, []);
      map.get(iso).push({ time: (e.time || "").split(/[–-]/)[0].trim(), subject: e.subject, kind: e.kind || "Экзамен",
        room: e.room, teacher: shortTeacher(e.teacher), exam: isExam(e) });
    }
    examsCache = { data, map };
    return map;
  }

  function pageSummary(id) {
    if (id === "session") {
      if (!canViewSession()) return data?.status === "expired" ? "Требуется повторный вход" : "Загрузка кабинета…";
      const events = sessionEvents(true), next = nextExam(events);
      if (!next) return events.length ? "Предстоящих экзаменов и зачётов нет" : "Расписания сессии пока нет";
      return `${next.kind || "Экзамен"} ${inDays(daysUntil(next.day))} · ${next.subject}`;
    }
    const list = sections(id);
    if (data?.unavailable?.includes(id) && !list) return "Пока не обновился";
    if (!list) return data ? "Нет данных" : "";
    if (id === "grades") {
      const {last} = gradeSummary();
      return last ? `Последняя: ${last.result.toLowerCase()} · ${last.subject}` : "Оценок пока нет";
    }
    if (id === "trajectory") { const now = trajectoryNow(); return now ? `Сейчас ${now.title}` : "Нет семестров"; }
    const count = list.reduce((sum, s) => sum + s.rows.length, 0);
    if (id === "plan") return `${count}\u00a0${plural(count, "дисциплина", "дисциплины", "дисциплин")}`;
    if (id === "group") return `${count}\u00a0${plural(count, "человек", "человека", "человек")}`;
    if (id === "orders") { const first = list[0]?.rows[0]; return count ? `${count} · последний: ${first?.[col(list[0], "Название")] || first?.[0] || ""}` : "Приказов нет"; }
    if (id === "profile") { const f = profileFields(); return [f.get("Направление подготовки"), f.get("Форма обучения")].filter(Boolean).join(" · ") || "Сведения о студенте"; }
    return "";
  }

  // ---------- новые оценки ----------
  // Запоминаем, какие оценки уже видели. Появилась новая — событие в «Уведомления», всплывающая
  // подсказка и (если разрешены) системное уведомление. Первую загрузку считаем «уже виденной».
  const knownKey = "cabinet-grades-known", eventsKey = "cabinet-grade-events";
  const gradeId = (r) => [r.semester, r.subject, r.form, r.result].join("|");
  const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
  const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* без хранилища */ } };
  function savedGradeEvents() {
    const events = connection ? readJSON(scopedKey(eventsKey), []) : [];
    return Array.isArray(events) ? events.filter((event) => event && typeof event === "object") : [];
  }
  let gradeEvents = savedGradeEvents();

  // ---------- копия кабинета на устройстве ----------
  // Последний снимок хранится на устройстве (отдельно для каждого подключения): кабинет открывается сразу,
  // без заглушки загрузки, и работает без сети — с подписью, когда он обновлялся. «Отключить» и отзыв
  // подключения копию удаляют.
  const snapKey = "cabinet-snapshot";
  function cachedSnapshot(value = connection) {
    const saved = value ? readJSON(scopedKey(snapKey, value), null) : null;
    return saved?.snapshot?.version === 1 && saved.snapshot.sections
      ? { snapshot: saved.snapshot, etag: typeof saved.etag === "string" ? saved.etag : "" }
      : { snapshot: null, etag: "" };
  }
  function remember(snapshot, etag = "") {
    const changed = data !== snapshot;
    // Расписание использует сессию, виды контроля и состав предметов.
    // Смена оценок и метки синхронизации отдельно обновляет колокольчик.
    const affectsSchedule = changed && (!data || !snapshot || data.status !== snapshot.status ||
      ["session","trajectory","plan","profile"].some(id =>
        JSON.stringify(data.sections?.[id]) !== JSON.stringify(snapshot.sections?.[id])));
    if (changed) { examsCache = controlsCache = kindsCache = homeCache = null; sectionViews.clear(); }
    const previousGrades = changed && data ? gradeRows() : [];
    data = snapshot;
    dataTag = etag;
    schedulePoll();
    if (changed && connection && snapshot?.sections?.grades) noteGrades(previousGrades);
    // расписание показывает сессию из кабинета — даём ему знать, что данные обновились
    if (changed) notifySchedule(affectsSchedule);
    if (!connection || snapshot?.version !== 1 || !snapshot.sections) return;
    try { localStorage.setItem(scopedKey(snapKey), JSON.stringify({ snapshot, etag })); }
    catch (e) { /* не влезла — остаётся прошлая копия со своей датой обновления */ }
  }
  function forget() {
    examsCache = controlsCache = kindsCache = null;
    lastVerified = 0;
    sectionViews.clear();
    homeCache = null;
    data = null;
    dataTag = "";
    notifySchedule();
    try { localStorage.removeItem(scopedKey(snapKey)); } catch (e) { /* без хранилища */ }
  }
  ({ snapshot: data, etag: dataTag } = cachedSnapshot());

  function noteGrades(previousGrades) {
    const {rows} = gradeSummary();
    const known = readJSON(scopedKey(knownKey), null);
    const ids = rows.map(gradeId);
    if (!Array.isArray(known)) { writeJSON(scopedKey(knownKey), ids); return; }
    if (JSON.stringify(known) === JSON.stringify(ids)) return;
    // В старом кэше один id мог повторяться на нескольких курсах. Сопоставляем
    // каждую запись один раз, с датой из прежнего снимка, если она сохранилась.
    const dated = previousGrades.filter(r => r.result);
    const old = known.map((id, i) => ({ id, date: dated[i] && gradeId(dated[i]) === id ? dated[i].date : undefined }));
    let fresh = rows;
    const consume = (matches, migrate) => {
      fresh = fresh.filter(r => {
        const i = old.findIndex(p => matches(p, r));
        if (i < 0) return true;
        const [p] = old.splice(i, 1);
        if (migrate) {
          const event = gradeEvents.find(e => e.id === p.id && (!e.date || e.date === shortDate(r.date)));
          if (event) { event.id = gradeId(r); event.semester = r.semester; }
        }
        return false;
      });
    };
    consume((p, r) => p.id === gradeId(r), false);
    consume((p, r) => r.course && (p.date === undefined || p.date === r.date) &&
      (p.id === gradeId({...r, semester: `${r.term} семестр`}) || p.id === gradeId({...r, semester: r.title})), true);
    writeJSON(scopedKey(knownKey), ids);
    if (!fresh.length) { writeJSON(scopedKey(eventsKey), gradeEvents); return; }
    const ts = new Date().toISOString();
    gradeEvents = gradeEvents.concat(fresh.map((r) => ({ id: gradeId(r), ts, subject: r.subject, result: r.result, form: r.form, semester: r.semester, date: shortDate(r.date) })))
      .filter((e) => Date.now() - Date.parse(e.ts) < 30 * 864e5);
    writeJSON(scopedKey(eventsKey), gradeEvents);
    const text = fresh.length === 1 ? `Новая оценка: ${fresh[0].subject} — ${fresh[0].result}` : `Новых оценок: ${fresh.length}`;
    try { app().toast?.(text); } catch (e) { /* без подсказки */ }
    try {
      if ("Notification" in window && Notification.permission === "granted" && navigator.serviceWorker) {
        const account = connection;
        navigator.serviceWorker.getRegistration().then((reg) => connection === account && reg && reg.showNotification(fresh.length === 1 ? "Новая оценка" : text,
          { body: fresh.length === 1 ? `${fresh[0].subject} — ${fresh[0].result}` : fresh.map((r) => `${r.subject} — ${r.result}`).join("\n"), tag: "grades", lang: "ru" })).catch(() => {});
      }
    } catch (e) { /* без системного уведомления */ }
  }

  // траектория: какие семестры раскрыты/свёрнуты вручную; план: выбранный семестр
  let openSteps = new Set(), closedSteps = new Set(), planSem = null, gradesSem = null;

  // ---------- разметка ----------
  const backButton = () => (app().inTG ? "" : `<button class="btn icon-btn" data-act="back" aria-label="Назад">${icons.left}</button>`);
  const empty = (icon, title, text) => `<div class="empty"><div class="ic">${icon}</div><div class="h">${esc(title)}</div>${text ? `<div class="p">${esc(text)}</div>` : ""}</div>`;
  const iconAv = (h, path) => `<span class="av cab-ic" style="--h:${h}" aria-hidden="true">${svg(path, 20)}</span>`;

  function headerHTML(title, sub) {
    const refresh = "";   // обновление — жестом «потянуть вниз», как во всём приложении
    if (sub) {
      return `<div class="top"><div class="cab-head">${backButton()}<div><div class="eyebrow">Личный кабинет</div><h1>${esc(title)}</h1></div></div>${refresh}</div>`;
    }
    return `<div class="top"><div><div class="eyebrow">ПривГУПС</div><h1>${esc(title)}</h1></div>${refresh}</div>`;
  }

  function heroHTML() {
    const {rows, avg, passed, last} = gradeSummary();
    if (!rows.length) return "";
    const kind = avg == null ? "k-lec" : avg >= 4.5 ? "k-lec" : avg >= 3.5 ? "k-oth" : "k-prac";
    const p = avg == null ? Math.round(passed / rows.length * 100) : Math.round((avg - 2) / 3 * 100);
    const now = trajectoryNow();
    const exam = nextExam();
    const lines = [
      exam ? `<div class="hn cab-bad"><i></i><span class="x">Сессия · <b>${esc(inDays(daysUntil(exam.day)))}</b> · ${esc(exam.subject)}</span></div>` : "",
      last ? `<div class="hn ${markClass[markKind(last.result)]}"><i></i><span class="x">Последняя · <b>${esc(last.result)}</b> · ${esc(last.subject)}</span></div>` : "",
      now ? `<div class="hn k-prac"><i></i><span class="x">Сейчас · <b>${esc(now.title)}</b></span></div>` : "",
    ].join("");
    const body = `
      <div class="ring" aria-hidden="true"><svg viewBox="0 0 80 80"><circle class="trk" cx="40" cy="40" r="34" pathLength="100"/>
        <circle class="arc" cx="40" cy="40" r="34" pathLength="100" stroke-dasharray="100" style="stroke-dashoffset:${100 - Math.max(4, Math.min(100, p))}"/></svg>
        <span class="rv"><b>${avg == null ? passed : fmtAvg(avg)}</b><small>${avg == null ? "сдано" : "балл"}</small></span></div>
      <div class="hb"><span class="hl">Успеваемость</span><h3>${passed === rows.length ? `Всё сдано — ${rows.length}\u00a0${plural(rows.length, "оценка", "оценки", "оценок")}` : `Сдано ${passed}\u00a0из\u00a0${rows.length}`}</h3>
        <div class="hr"><span>${avg == null ? "зачёты без баллов" : `средний балл за\u00a0${new Set(rows.map((r) => r.semester)).size}\u00a0${plural(new Set(rows.map((r) => r.semester)).size, "семестр", "семестра", "семестров")}`}</span></div></div>
      ${lines}`;
    return `<button class="hero hv-ring ${kind} cab-hero" data-cab="open" data-page="grades" aria-label="Зачётка" data-k="${kind}${fingerprint(body)}">${body}</button>`;
  }

  // отпечаток содержимого плашки: перерисовка с тем же отпечатком оставляет прежний блок (и его плывущий свет) на месте
  const fingerprint = (text) => { let k = 0; for (let i = 0; i < text.length; i++) k = (k * 31 + text.charCodeAt(i)) | 0; return k; };
  const retryHTML = () => `<div class="list cab-pending">${empty(icons.wifi, loadError.replace(/\.$/, "") || "Не удалось загрузить кабинет", "Проверьте подключение к интернету и повторите попытку.")}<div class="cab-oacts" style="justify-content:center;padding-bottom:20px"><button class="cab-obtn" data-cab="retry">${icons.refresh}Повторить</button></div></div>`;
  function sessionLinkHTML() {
    const [, label, , h, path] = pages[0];
    return `<div class="list cab-gap"><button class="item" data-cab="open" data-page="session">${iconAv(h, path)}
      <span class="body"><span class="nm">${label}</span><span class="sub cab-sub2">${esc(pageSummary("session"))}</span></span>
      <span class="chev">${icons.chev}</span></button></div>`;
  }
  function homeHTML() {
    const summary = profileSummary();
    const name = summary.name || (data?.status === "pending" ? "Кабинет подключён" : "");
    const meta = summary.meta;
    const expired = data?.status === "expired";
    const card = `<button class="tcard cab-card" data-cab="open" data-page="profile" aria-label="Профиль">
        <div class="av big" style="--h:${hue(summary.name || "Студент")}" aria-hidden="true">${summary.name ? esc(initials(summary.name)) : icons.check.replace(/width="14" height="14"/, 'width="24" height="24"')}</div>
        <div style="min-width:0"><div class="nm">${esc(name || "Студент")}</div>
        ${meta ? `<div class="sub">${esc(meta)}</div>` : ""}${data && needsMe() ? `<div class="sub cab-accent">Укажите, кто вы, — покажем фамилию</div>` : ""}<div class="sub" role="status" data-cabinet-status>${esc(cabinetStatus())}</div></div>
        <span class="chev cab-chev">${icons.chev}</span></button>`;
    const warn = expired
      ? `<button class="offline stale cab-warn" data-cab="relogin"><span>Вход в кабинет вуза истёк — показаны сохранённые данные</span><u>Войти снова</u></button>`
      : data?.status === "error" ? `<div class="offline stale cab-warn"><span>Сайт вуза не ответил — показаны сохранённые данные. Сервер скоро попробует снова</span></div>` : "";
    const disconnect = `<div class="list cab-actions">
          <button class="item cab-danger" data-cab="disconnect" aria-label="Отключить на этом устройстве">${iconAv(4, "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9")}
            <span class="body"><span class="nm">Отключить кабинет</span><span class="sub cab-sub2">Данные исчезнут с этого устройства</span></span></button></div>`;
    if (!data) {
      const loading = `<div class="sk" style="height:132px;margin-top:22px"></div><div class="sk" style="height:300px;margin-top:22px"></div>`;
      return headerHTML("Личный кабинет") + card + sessionLinkHTML() + (loadError ? retryHTML() : loading) + disconnect;
    }
    const rows = pages.filter(([id]) => listed.includes(id)).map(([id, label, , h, path]) => `<button class="item" data-cab="open" data-page="${id}">
        ${iconAv(h, path)}<span class="body"><span class="nm">${esc(label)}</span><span class="sub cab-sub2">${esc(pageSummary(id))}</span></span>
        <span class="chev">${icons.chev}</span></button>`).join("");
    const pending = data.status === "pending"
      ? `<div class="list cab-pending">${empty(icons.refresh, "Забираем данные с сайта вуза", "Обычно это занимает меньше минуты. Экран обновится сам.")}</div>` : "";
    return headerHTML("Личный кабинет") + card + warn
      + (data.status === "pending" ? sessionLinkHTML() + pending : heroHTML() + `<h2 class="sec cab-sec">Разделы</h2><div class="list">${rows}</div>`)
      + disconnect;
  }

  function markHTML(result) {
    const kind = markKind(result);
    return result ? `<span class="cab-mark ${markClass[kind] || "cab-neutral"}">${esc(result)}</span>` : "";
  }

  // Записываем просмотр только для показанного семестра. Лента остаётся целой.
  function acknowledgeGrades() {
    if (page !== "grades" || document.hidden || !root.querySelector(".cab-fresh")) return;
    const view = root, semester = gradesSem, snapshot = data, events = gradeEvents;
    requestAnimationFrame(() => {
      if (document.hidden || !view.isConnected || root !== view || page !== "grades" ||
          gradesSem !== semester || data !== snapshot || gradeEvents !== events) return;
      const { ids } = gradeIndex(gradeRows());
      const viewed = new Set();
      for (const e of events) {
        if (!e.seen && ids.has(e.id) && ids.get(e.id) === semester) {
          e.seen = true;
          viewed.add(JSON.stringify([e.id, e.ts]));
        }
      }
      if (!viewed.size || !connection) return;
      // Другая вкладка могла уже добавить оценку между отрисовкой и этим кадром.
      const saved = savedGradeEvents();
      for (const e of saved) if (viewed.has(JSON.stringify([e.id, e.ts]))) e.seen = true;
      writeJSON(scopedKey(eventsKey), saved);
    });
  }
  // Группы и порядок постоянны до замены снимка. Непрочитанные оценки
  // и срок подсветки проверяем при каждом открытии.
  const gradeIndexes = new WeakMap(), termBodies = new WeakMap();
  function gradeIndex(rows) {
    const cached = gradeIndexes.get(rows);
    if (cached) return cached;
    const semNo = t => parseInt(t, 10) || 0;
    const groupsByTerm = new Map(), markedTerms = new Set(), ids = new Map();
    for (const r of rows) {
      if (!groupsByTerm.has(r.semester)) groupsByTerm.set(r.semester, []);
      groupsByTerm.get(r.semester).push(r);
      ids.set(gradeId(r), r.semester);
      if (r.result) markedTerms.add(r.semester);
    }
    const first = key => groupsByTerm.get(key)[0];
    const byCourse = new Map();
    for (const key of groupsByTerm.keys()) {
      const course = first(key).course || 0;
      if (!byCourse.has(course)) byCourse.set(course, []);
      byCourse.get(course).push(key);
    }
    const courses = [...byCourse.keys()].sort((a, b) => b - a);
    for (const keys of byCourse.values()) keys.sort((a, b) => (first(a).term || semNo(a)) - (first(b).term || semNo(b)));
    const index = {groupsByTerm, byCourse, courses, markedTerms, ids, first};
    gradeIndexes.set(rows, index);
    return index;
  }
  function gradesHTML() {
    const rows = gradeRows();
    if (!rows.length) return empty(icons.empty, "Оценок пока нет", "Они появятся после первой сессии.");
    const {groupsByTerm, byCourse, courses, markedTerms, ids, first} = gradeIndex(rows);
    const now = Date.now(), recent = new Set(), freshTerms = new Set();
    for (const e of gradeEvents) {
      if (e.seen || !(now - Date.parse(e.ts) < 3 * 864e5) || !ids.has(e.id)) continue;
      recent.add(e.id);
      freshTerms.add(ids.get(e.id));
    }
    const preferred = keys => keys.filter(key => freshTerms.has(key)).pop()
      || keys.filter(key => markedTerms.has(key)).pop() || keys[keys.length - 1];
    if (!groupsByTerm.has(gradesSem)) gradesSem = preferred(byCourse.get(courses[0]));
    // При первом просмотре подсветим саму оценку, а точку оставим только у непрочитанных вкладок.
    const hasFresh = freshTerms.delete(gradesSem);
    const items = groupsByTerm.get(gradesSem);
    const course = items[0].course || 0;
    const sems = byCourse.get(course);
    const chip = (action, label, key, selected, fresh) =>
      `<button class="cab-chip${selected ? " on" : ""}" aria-pressed="${selected}" data-cab="${action}" data-arg="${esc(key)}"${fresh ? ` aria-label="${esc(label)}, есть новые оценки"` : ""}>${esc(label)}${fresh ? `<i class="cab-dot" aria-hidden="true"></i>` : ""}</button>`;
    const courseTabs = course ? `<div class="cab-chips" role="group" aria-label="Курс">${courses.map(n => {
      const keys = byCourse.get(n);
      return chip("gradecourse", `${n} курс`, preferred(keys), n === course, keys.some(key => freshTerms.has(key)));
    }).join("")}</div>` : `<div class="offline stale cab-warn"><span>В этой копии нет данных о курсах. Потяните вниз для обновления.</span></div>`;
    const tabs = courseTabs + (course || sems.length > 1 ? `<div class="cab-chips" role="group" aria-label="Семестр">${sems.map(key =>
      chip("gradesem", course ? `${first(key).term} семестр` : key || "Без семестра", key, key === gradesSem, freshTerms.has(key))
    ).join("")}</div>` : "");

    // В кэш попадает только обычная разметка, без временных отметок «новая».
    if (!hasFresh && termBodies.has(items)) return tabs + termBodies.get(items);
    const isNewGrade = r => hasFresh && recent.has(gradeId(r));
    // сводка: средний балл и раскладка оценок полоской
    const marked = items.filter((r) => r.result);
    const avg = average(marked);
    const parts = [["good5", "Отлично", (r) => /^(отлично|5)$/i.test(r.result.trim()), "k-lec"], ["ok", "Хорошо", (r) => markKind(r.result) === "ok", "k-oth"],
      ["mid", "Удовл.", (r) => markKind(r.result) === "mid", "k-prac"], ["pass", "Зачтено", (r) => /^(зачтено|зач[её]т)$/i.test(r.result.trim()), "cab-pass"],
      ["bad", "Не сдано", (r) => markKind(r.result) === "bad", "cab-bad"]].map(([id, label, test, tone]) => ({ id, label, tone, n: marked.filter(test).length })).filter((p) => p.n);
    const waiting = items.length - marked.length;
    const bad = marked.filter((r) => markKind(r.result) === "bad").length;
    const status = bad ? `Есть долги:\u00a0${bad}` : waiting ? `Сдано ${marked.length}\u00a0из\u00a0${items.length}` : `Всё сдано`;
    const summary = `<div class="cab-gsum">
        <div class="cab-gavg"><b>${avg == null ? marked.length : fmtAvg(avg)}</b><small>${avg == null ? plural(marked.length, "зачёт", "зачёта", "зачётов") : "средний балл"}</small></div>
        <div class="cab-gright"><div class="cab-gstatus${bad ? " cab-bad" : ""}">${esc(status)}</div>
          ${parts.length ? `<div class="cab-gbar" aria-hidden="true">${parts.map((p) => `<i class="${p.tone}" style="flex:${p.n}"></i>`).join("")}</div>
          <div class="cab-glegend">${parts.map((p) => `<span class="${p.tone}"><i></i>${esc(p.label)} ${p.n}</span>`).join("")}</div>` : ""}</div></div>`;

    // по видам контроля: экзамены, диф. зачёты, зачёты, курсовые; внутри — свежие сверху
    const groups = [["Экзамены", (f) => /экзам/i.test(f)], ["Дифференцированные зачёты", (f) => /диф|оценк/i.test(f)], ["Зачёты", (f) => /зач/i.test(f)],
      ["Курсовые работы и проекты", (f) => /курсов/i.test(f)], ["Другое", () => true]];
    const used = new Set();
    const blocks = groups.map(([title, test]) => {
      const list = items.filter((r) => !used.has(r) && test(r.form)).sort((a, b) => dateKey(b.date).localeCompare(dateKey(a.date)) || a.subject.localeCompare(b.subject, "ru"));
      list.forEach((r) => used.add(r));
      if (!list.length) return "";
      return `<h2 class="sec cab-sec">${esc(title)}<span class="cab-sec-note">${list.length}</span></h2>
        <div class="list">${list.map((r) => `<div class="item cab-plain cab-tap${isNewGrade(r) ? " cab-fresh" : ""}"${subjectAttrs(r.subject)}>
          <span class="body"><span class="nm cab-wrap">${isNewGrade(r) ? `<span class="cab-new">новая</span>` : ""}${esc(r.subject)}</span>
          <span class="sub cab-wrap">${[esc(shortDate(r.date)), teacherLinks(r.teacher)].filter(Boolean).join(" · ") || "Дата не назначена"}</span>
          ${r.hours || r.units ? `<span class="sub cab-faint">${esc([r.hours && `${r.hours} ч`, r.units && `${r.units} з. е.`].filter(Boolean).join(" · "))}</span>` : ""}</span>
          ${r.result ? markHTML(r.result) : `<span class="cab-mark cab-neutral">ожидается</span>`}${tapChev(r.subject)}</div>`).join("")}</div>`;
    }).join("");
    const body = summary + blocks;
    if (!hasFresh && body.length < 180000) termBodies.set(items, body);
    return tabs + body;
  }
  // ---------- карточка дисциплины: всё о предмете из зачётки, плана, траектории и сессии ----------
  const subjectKey = (name) => String(name || "").toLowerCase().replace(/ё/g, "е").replace(/[«»"']/g, "").replace(/\s+/g, " ").trim();
  function allSubjects() {
    const names = new Map();
    const add = (name) => { const k = subjectKey(name); if (k && !names.has(k)) names.set(k, String(name).trim()); };
    gradeRows().forEach((r) => add(r.subject));
    for (const items of planItems().values()) items.forEach((d) => { if (!/^дисциплины \(модули\) по выбору/i.test(d.subject)) add(d.subject); });
    (sections("trajectory") || []).forEach((s) => trajectoryItems(s.rows).forEach((d) => add(d.subject)));
    sessionEvents().forEach((e) => add(e.subject));
    return [...names].sort((a, b) => a[1].localeCompare(b[1], "ru"));
  }
  // Один индекс для всех экранов снимка. Сохраняем старые числовые ссылки.
  const subjectsBySnapshot = new WeakMap();
  const subjectId = key => `s${shortId(key)}`;
  function subjectIndex() {
    if (data && subjectsBySnapshot.has(data)) return subjectsBySnapshot.get(data);
    const list = allSubjects(), ids = new Map(), keys = new Set();
    for (const entry of list) {
      const id = subjectId(entry[0]);
      keys.add(entry[0]);
      if (!ids.has(id)) ids.set(id, entry);
    }
    const result = {list, ids, keys};
    if (data) subjectsBySnapshot.set(data, result);
    return result;
  }
  const findSubject = arg => {
    const {list, ids} = subjectIndex();
    return ids.get(arg) || (/^\d+$/.test(arg) ? list[+arg] : null);
  };
  const knownSubject = name => subjectIndex().keys.has(subjectKey(name));
  // строка, по нажатию на которую открывается карточка дисциплины
  const subjectAttrs = (name) => (knownSubject(name) ? ` role="button" tabindex="0" data-cab="open" data-page="subject" data-arg="${subjectId(subjectKey(name))}"` : "");
  const tapChev = (name) => (knownSubject(name) ? `<span class="chev cab-tchev">${icons.chev}</span>` : "");

  // Преподаватель из кабинета («Кузнецов Д. И.», «Кузнецов Д.И.» или полностью) → его страница в «Преподавателях»
  const teacherKey = (name) => { const w = String(name || "").toLowerCase().replace(/ё/g, "е").split(/[\s.]+/).filter(Boolean); return w.length ? `${w[0]}|${w.slice(1, 3).map((x) => x[0]).join("")}` : ""; };
  function findTeacher(name) {
    const list = app().teachers ? app().teachers() : [];
    const k = teacherKey(name);
    const same = k ? list.filter((t) => teacherKey(t.name) === k) : [];
    return same.length === 1 ? same[0] : null;
  }
  // имена через запятую — обычным текстом: из личного кабинета на страницу преподавателя не переходим
  const teacherLinks = (names) => String(names || "").split(/,\s*/).filter(Boolean).map((n) => esc(shortTeacher(n))).join(", ");

  function subjectHTML(arg) {
    const entry = findSubject(arg);
    if (!entry) return headerHTML("Дисциплина", true) + empty(icons.empty, "Дисциплина не найдена", "");
    const [key, name] = entry;
    const same = (n) => subjectKey(n) === key;
    const grades = gradeRows().filter((r) => same(r.subject)).sort((a, b) => (parseInt(a.title, 10) || 0) - (parseInt(b.title, 10) || 0));
    const plan = [...planItems()].flatMap(([sem, items]) => items.filter((d) => same(d.subject)).map((d) => ({ ...d, sem, kinds: sem ? kindsIn(sem, d.subject, d.kinds) : d.kinds })));
    const traj = (sections("trajectory") || []).flatMap((s, i) => trajectoryItems(s.rows).filter((d) => same(d.subject)).map((d) => ({ ...d, title: s.title, kinds: kindsIn(i + 1, d.subject, d.kinds) })));
    const events = sessionEvents().filter((e) => same(e.subject));
    const kinds = [...new Set([...plan.flatMap((d) => d.kinds), ...traj.flatMap((d) => d.kinds), ...grades.map((g) => g.form).filter(Boolean)].map(kindShort))];
    // часы в плане — на всю дисциплину (строка повторяется в каждом её семестре): считаем по индексу один раз
    const byIndex = new Map(plan.map((d) => [d.index || d.subject, parseInt(d.hours, 10) || 0]));
    const hours = [...byIndex.values()].reduce((a, b) => a + b, 0) || traj.reduce((sum, d) => sum + (parseInt(d.hours, 10) || 0), 0);
    const last = grades.filter((g) => g.result).pop();
    const head = `<div class="tcard cab-subj"><div style="min-width:0;flex:1"><div class="nm cab-wrap">${esc(name)}</div>
        <div class="sub">${esc([plan[0]?.index, hours && `${hours} ч`, plan.length ? `${new Set(plan.map((d) => d.sem)).size}\u00a0${plural(new Set(plan.map((d) => d.sem)).size, "семестр", "семестра", "семестров")}` : ""].filter(Boolean).join(" · "))}</div>
        ${kinds.length ? `<div class="cab-kinds cab-kinds-row">${kinds.map((k) => `<span class="cab-mark ${kindTone(k)}">${esc(k)}</span>`).join("")}</div>` : ""}</div>
        ${last ? markHTML(last.result) : ""}</div>`;
    const blocks = [];
    if (events.length) blocks.push(`<h2 class="sec cab-sec">Сессия</h2><div class="list">${events.map((e) => `<div class="item cab-plain cab-exam${daysUntil(e.day) < 0 ? " cab-past" : ""}"><span class="cab-time">${esc((e.time || "—").split(/[–-]/)[0])}</span>
      <span class="body"><span class="nm">${esc(`${e.day.getDate()} ${MONTHS_FULL[e.day.getMonth()]}, ${daysUntil(e.day) < 0 ? "прошло" : inDays(daysUntil(e.day))}`)}</span>
      <span class="sub cab-wrap">${[esc(e.room), teacherLinks(e.teacher)].filter(Boolean).join(" · ")}</span></span>
      <span class="cab-mark ${kindClass(e.kind)}">${esc(e.kind || "Экзамен")}</span></div>`).join("")}</div>`);
    if (grades.length) blocks.push(`<h2 class="sec cab-sec">Оценки</h2><div class="list">${grades.map((g) => `<div class="item cab-plain"><span class="body">
      <span class="nm">${esc([g.semester, g.form].filter(Boolean).join(" · "))}</span>
      <span class="sub cab-wrap">${[esc(shortDate(g.date) || "дата не назначена"), teacherLinks(g.teacher)].filter(Boolean).join(" · ")}</span></span>
      ${g.result ? markHTML(g.result) : `<span class="cab-mark cab-neutral">ожидается</span>`}</div>`).join("")}</div>`);
    if (plan.length) blocks.push(`<h2 class="sec cab-sec">Учебный план</h2><div class="list">${plan.map((d) => `<div class="item cab-plain"><span class="body">
      <span class="nm">${esc(d.sem ? `${d.sem} семестр` : "Без семестра")}</span>${plan.length === 1 && d.hours ? `<span class="sub">${esc(`${d.hours} ч`)}</span>` : ""}</span>${chipsHTML(d.kinds)}</div>`).join("")}</div>`);
    if (traj.length) blocks.push(`<h2 class="sec cab-sec">Траектория</h2><div class="list">${traj.map((d) => `<div class="item cab-plain"><span class="body">
      <span class="nm">${esc(d.title)}</span>${d.hours ? `<span class="sub">${esc(`${d.hours} ч · ${d.units} з. е.`)}</span>` : ""}</span>${chipsHTML(d.kinds)}</div>`).join("")}</div>`);
    // преподаватели предмета — просто список (без перехода): полное имя, если нашлось в «Преподавателях»
    const teachers = [...new Set([...grades.map((g) => g.teacher), ...events.map((e) => e.teacher)].flatMap((t) => String(t || "").split(/,\s*/)).map((n) => n.trim()).filter(Boolean))];
    if (teachers.length) blocks.push(`<h2 class="sec cab-sec">Преподаватели</h2><div class="list">${teachers.map((n) => {
      const label = findTeacher(n)?.name || shortTeacher(n);
      return `<div class="item cab-plain cab-person-row"><span class="av" style="--h:${hue(label)}" aria-hidden="true">${esc(initials(label))}</span><span class="body"><span class="nm">${esc(label)}</span></span></div>`;
    }).join("")}</div>`);
    return headerHTML("Дисциплина", true) + head + (blocks.join("") || empty(icons.empty, "Других сведений нет", ""));
  }

  // «Иванова Мария Сергеевна» → «Иванова М. С.»; уже сокращённое — как есть
  const shortTeacher = (name) => String(name || "").split(/,\s*/).map((n) => {
    n = n.replace(/([А-ЯЁA-Z])\.\s*(?=[А-ЯЁA-Z]\.)/g, "$1. ");   // «И.В.» → «И. В.»
    const w = n.trim().split(/\s+/);
    return w.length === 3 && w.every((x) => x.length > 2) ? `${w[0]} ${w[1][0]}. ${w[2][0]}.` : n.trim();
  }).filter(Boolean).join(", ");

  function sessionHTML() {
    const events = sessionEvents(true);
    if (!events.length) return empty(icons.empty, "Расписания сессии пока нет", "Оно появится, когда вуз опубликует экзамены и зачёты.");
    const next = nextExam(events);
    const grades = gradeRows();
    const headBody = next ? `
        <div class="ring" aria-hidden="true"><svg viewBox="0 0 80 80"><circle class="trk" cx="40" cy="40" r="34" pathLength="100"/>
          <circle class="arc" cx="40" cy="40" r="34" pathLength="100" stroke-dasharray="100" style="stroke-dashoffset:${Math.max(0, Math.min(96, daysUntil(next.day) * 3))}"/></svg>
          <span class="rv"><b>${daysUntil(next.day)}</b><small>${plural(daysUntil(next.day), "день", "дня", "дней")}</small></span></div>
        <div class="hb"><span class="hl">Ближайший ${esc((next.kind || "экзамен").toLowerCase())}</span><h3>${esc(next.subject)}</h3>
          <div class="hr"><span>${esc([`${next.day.getDate()} ${MONTHS_FULL[next.day.getMonth()]}`, next.time, next.room].filter(Boolean).join(" · "))}</span></div></div>` : "";
    // у плашки сессии раньше не было отпечатка — при обновлении данных на экране оставалась прежняя (старое число дней)
    const head = next ? `<div class="hero hv-ring cab-bad cab-hero cab-session-hero" data-k="s${fingerprint(headBody)}">${headBody}</div>` : "";
    const byDay = new Map();
    for (const e of events) { const k = ymd(e.day); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(e); }
    return head + [...byDay].map(([, list]) => {
      const d = list[0].day, n = daysUntil(d);
      return `<h2 class="sec cab-sec${n < 0 ? " cab-past" : ""}">${d.getDate()} ${MONTHS_FULL[d.getMonth()]}, ${WD[d.getDay()]}<span class="cab-sec-note">${n < 0 ? "прошло" : esc(inDays(n))}</span></h2>
        <div class="list${n < 0 ? " cab-past" : ""}">${list.map((e) => {
          const grade = gradeFor(e, grades);
          const attrs = data ? subjectAttrs(e.subject) : "";
          return `<div class="item cab-plain cab-exam${attrs ? " cab-tap" : ""}"${attrs}><span class="cab-time">${esc((e.time || "—").split(/[–-]/)[0])}</span>
            <span class="body"><span class="nm cab-wrap">${esc(e.subject)}</span>
            <span class="sub cab-wrap">${[esc(e.room), teacherLinks(e.teacher)].filter(Boolean).join(" · ")}</span></span>
            ${grade ? markHTML(grade.result) : `<span class="cab-mark ${kindClass(e.kind)}">${esc(e.kind || "Экзамен")}</span>`}</div>`;
        }).join("")}</div>`;
    }).join("");
  }

  // Вид контроля: «Экзамен», «Зачет дифференцированный», «Курсовая работа»…
  const KIND_RE = /(Экзамен|Зач[её]т\s+дифференцированный|Дифференцированный\s+зач[её]т|Зач[её]т\s+с\s+оценкой|Зач[её]т|Курсов(?:ая\s+работа|ой\s+проект)|Расч[её]тно-графическая\s+работа|Контрольная\s+работа|Реферат)/gi;
  const kindsOf = (text) => [...String(text || "").matchAll(KIND_RE)].map((m) => m[1].replace(/\s+/g, " "));
  const kindRank = (kind) => (/экзам/i.test(kind) ? 0 : /диф|оценк/i.test(kind) ? 1 : /зач/i.test(kind) ? 2 : /курсов/i.test(kind) ? 3 : 4);
  const kindShort = (kind) => kind.replace(/Зач[её]т\s+дифференцированный|Дифференцированный\s+зач[её]т|Зач[её]т\s+с\s+оценкой/i, "Диф. зачёт")
    .replace(/Расч[её]тно-графическая работа/i, "РГР").replace(/Контрольная работа/i, "Контрольная").replace(/^Зачет$/i, "Зачёт");
  const kindTone = (kind) => (/экзам/i.test(kind) ? "cab-bad" : /диф|оценк/i.test(kind) ? "k-oth" : /зач/i.test(kind) ? "k-lec" : "cab-neutral");
  const chipsHTML = (kinds) => kinds.length ? `<span class="cab-kinds">${kinds.slice().sort((a, b) => kindRank(a) - kindRank(b)).map((k) => `<span class="cab-mark ${kindTone(k)}">${esc(kindShort(k))}</span>`).join("")}</span>` : "";
  const isLoad = (t) => /\d\s*ч\.?(\s|\/|$)|з\.\s*е/i.test(t);
  const isKindOnly = (t) => t.replace(KIND_RE, "").replace(/[\s·]/g, "") === "";

  // Дисциплины семестра траектории. Строка с сервера — [название, «Зачёт · 72 ч. / 2 з.е»]. Старый сервер
  // склеивал весь семестр в одну строку («Предмет · Зачёт 72 ч. / 2 з.е · Предмет 2 · …») — разбираем и её.
  const trajectoryCache = new WeakMap(), plans = new WeakMap(), groups = new WeakMap(), orders = new WeakMap();
  function trajectoryItems(rows) {
    if (trajectoryCache.has(rows)) return trajectoryCache.get(rows);
    const parsed = parseTrajectory(rows);
    trajectoryCache.set(rows, parsed);
    return parsed;
  }
  function parseTrajectory(rows) {
    const tokens = rows.filter((r) => r[0] !== "Статус семестра").flatMap((r) => [r[0], ...String(r[1] || "").split(" · ")]).map((t) => t.trim()).filter(Boolean);
    const items = [];
    for (const t of tokens) {
      if (items.length && (isLoad(t) || isKindOnly(t))) { items[items.length - 1].details.push(t); continue; }
      items.push({ subject: t, details: [] });
    }
    return items.map(({ subject, details }) => {
      const text = details.join(" ");
      const m = /(\d+)\s*ч\.?\s*\/\s*(\d+(?:[.,]\d+)?)\s*з\.?\s*е/i.exec(text) || [];
      return { subject, kinds: kindsOf(text), hours: m[1], units: m[2] };
    });
  }
  // «11 дисциплин · 5 экзаменов · 4 зачёта» — одинаково в траектории и учебном плане
  function controlSummary(items) {
    const has = (re) => items.filter((d) => d.kinds.some((k) => re.test(k))).length;
    const exams = has(/экзам/i), credits = has(/зач/i), works = has(/курсов/i);
    return [`${items.length}\u00a0${plural(items.length, "дисциплина", "дисциплины", "дисциплин")}`,
      exams && `${exams}\u00a0${plural(exams, "экзамен", "экзамена", "экзаменов")}`,
      credits && `${credits}\u00a0${plural(credits, "зачёт", "зачёта", "зачётов")}`,
      works && `${works}\u00a0${plural(works, "курсовая", "курсовые", "курсовых")}`].filter(Boolean).join(" · ");
  }
  // Виды контроля дисциплины в семестре — из учебного плана и траектории вместе, чтобы курсовая
  // или РГР, указанная только в одном разделе, была видна в обоих. «Зачёт» + «Диф. зачёт» → «Диф. зачёт».
  function mergeKinds(...lists) {
    const out = new Map();
    for (const k of lists.flat()) if (k && !out.has(kindShort(k))) out.set(kindShort(k), k);
    if ([...out.keys()].some((k) => /диф/i.test(k))) out.delete("Зачёт");
    return [...out.values()];
  }
  let kindsCache = null;
  function semesterKinds() {
    if (kindsCache?.data === data) return kindsCache;
    const plan = new Map(), traj = new Map();
    for (const [n, items] of planItems()) for (const d of items) plan.set(`${n}|${subjKey(d.subject)}`, d.kinds);
    (sections("trajectory") || []).forEach((s, i) => { for (const d of trajectoryItems(s.rows)) traj.set(`${i + 1}|${subjKey(d.subject)}`, d.kinds); });
    return (kindsCache = { data, plan, traj });
  }
  // все виды контроля дисциплины в семестре n (номер по плану = порядковый номер в траектории)
  const kindsIn = (n, subject, own = []) => { const k = semesterKinds(), key = `${n}|${subjKey(subject)}`; return mergeKinds(own, k.plan.get(key) || [], k.traj.get(key) || []); };
  const subjKey = (t) => String(t || "").toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();
  // Семестр траектории с тем же номером, что в учебном плане: дисциплины по названию
  function trajectorySemester(n) {
    const s = (sections("trajectory") || [])[n - 1];
    return s ? new Map(trajectoryItems(s.rows).map((d) => [subjKey(d.subject), d])) : null;
  }
  function trajectoryHTML() {
    const list = sections("trajectory") || [];
    if (!list.length) return empty(icons.empty, "Траектория пуста", "");
    const now = trajectoryNow(), hasCurrent = list.some(s => semesterPhase(s.title) === "now");
    return `<div class="cab-tl">${list.map((s, index) => {
      const phase = semesterPhase(s.title);
      const status = PHASE_TEXT[phase] || "";
      const current = phase === "now";
      const done = phase === "done";
      const items = trajectoryItems(s.rows).map((d) => ({ ...d, kinds: kindsIn(index + 1, d.subject, d.kinds) })).sort((a, b) => kindRank(a.kinds[0] || "") - kindRank(b.kinds[0] || "") || a.subject.localeCompare(b.subject, "ru"));
      // по умолчанию раскрыт текущий семестр (или последний); остальные — по нажатию
      const open = openSteps.has(index) || (!closedSteps.has(index) && (current || (!hasCurrent && now && s.title === now.title)));
      const summary = controlSummary(items);
      return `<section class="cab-step ${current ? "k-prac now" : done ? "k-lec done" : "cab-neutral future"}${open ? " open" : ""}">
        <div class="cab-rail" aria-hidden="true"><span class="pt">${done ? icons.check : ""}</span></div>
        <div class="cab-stepbody">
          <button class="cab-stephead" data-cab="step" data-arg="${index}" aria-expanded="${open}">
            <span class="body"><span class="nm">${esc(s.title)}</span><span class="sub">${esc([status, summary].filter(Boolean).join(" · "))}</span></span>
            <span class="chev cab-fold">${icons.chev}</span></button>
          <div class="cab-fbody"${open ? "" : " hidden inert"}><div class="list">${items.length ? items.map((d) => `<div class="item cab-plain cab-tap"${subjectAttrs(d.subject)}><span class="body"><span class="nm cab-wrap">${esc(d.subject)}</span>
            ${d.hours ? `<span class="sub">${esc(`${d.hours} ч · ${d.units} з. е.`)}</span>` : ""}</span>${chipsHTML(d.kinds)}${tapChev(d.subject)}</div>`).join("") : `<div class="nothing">Дисциплин нет</div>`}</div></div>
        </div></section>`;
    }).join("")}</div>`;
  }

  // Формы контроля текущего семестра для пометок у пар в расписании («Экзамен», «Зачёт с оц.»): из своей
  // траектории и учебного плана — с дисциплинами по выбору этого студента и сроком до конца семестра.
  // Без кабинета приложение берёт общий список группы (SESSION в index.html). Коды — как там: exam, zo, z, kr.
  let controlsCache = null;
  function sessionControls() {
    const day = +today();
    if (controlsCache?.data === data && controlsCache.day === day) return controlsCache.value;
    let value = null;
    const list = sections("trajectory") || [];
    const i = list.findIndex((s) => semesterPhase(s.title) === "now");
    const m = i >= 0 && /(\d{4})\s*\/\s*(\d{4}).*?(зим|осен|лет|весен)/i.exec(list[i].title);
    if (m) {
      const map = new Map();
      for (const d of trajectoryItems(list[i].rows)) {
        const kinds = kindsIn(i + 1, d.subject, d.kinds);
        const codes = [kinds.some((k) => /экзам/i.test(k)) && "exam", kinds.some((k) => /диф|оценк/i.test(k)) ? "zo" : kinds.some((k) => /зач/i.test(k)) && "z",
          kinds.some((k) => /курсов/i.test(k)) && "kr"].filter(Boolean);
        if (codes.length) map.set(subjKey(d.subject), codes);
      }
      // зимний семестр — до конца января, летний — до конца июля (как в semesterPhase)
      if (map.size) value = { until: /зим|осен/i.test(m[3]) ? `${m[2]}-01-31` : `${m[2]}-07-31`, map };
    }
    controlsCache = { data, day, value };
    return value;
  }

  // Номер текущего семестра: по траектории (семестр, который идёт сейчас по датам), иначе по курсу и месяцу
  function currentSemester() {
    const list = sections("trajectory") || [];
    const i = list.findIndex((s) => semesterPhase(s.title) === "now");
    if (i >= 0) return i + 1;
    const course = parseInt(profileFields().get("Курс"), 10);
    if (!course) return 0;
    const m = today().getMonth();
    return course * 2 - (m >= 8 || m === 0 ? 1 : 0);
  }
  const semesterNumbers = (text) => {
    const out = new Set();
    for (const m of String(text || "").matchAll(/(\d+)\s*[–-]\s*(\d+)|(\d+)/g)) {
      if (m[3]) out.add(+m[3]); else for (let n = +m[1]; n <= +m[2] && n - m[1] < 12; n++) out.add(n);
    }
    return [...out];
  };
  function planItems() {
    const list = sections("plan");
    if (!list) return new Map();
    if (plans.has(list)) return plans.get(list);
    const bySem = new Map();
    for (const s of list) for (const r of s.rows) {
      const row = { index: r[col(s, "Индекс")] || "", subject: r[col(s, "Дисциплина")] || "", hours: r[col(s, "Часы")], period: r[col(s, "Период")], control: r[col(s, "Вид контроля")] || "" };
      // «Экзамен (3), Зачет (4)» → по семестрам; без скобок — во все семестры дисциплины
      const kindsBySem = new Map();
      for (const m of row.control.matchAll(/([^,;()]+?)\s*\(([\d,\s–-]+)\)/g)) for (const n of semesterNumbers(m[2])) {
        if (!kindsBySem.has(n)) kindsBySem.set(n, []);
        kindsBySem.get(n).push(...kindsOf(m[1]).length ? kindsOf(m[1]) : [m[1].trim()]);
      }
      const sems = new Set([...semesterNumbers(row.period), ...kindsBySem.keys()]);
      if (!sems.size) sems.add(0);
      for (const n of sems) {
        if (!bySem.has(n)) bySem.set(n, []);
        bySem.get(n).push({ ...row, kinds: kindsBySem.get(n) || (kindsBySem.size ? [] : kindsOf(row.control)) });
      }
    }
    const result = new Map([...bySem].sort((a, b) => (a[0] || 99) - (b[0] || 99)));
    plans.set(list, result);
    return result;
  }
  function planHTML() {
    const bySem = planItems();
    if (!bySem.size) return empty(icons.empty, "Учебный план пуст", "");
    const sems = [...bySem.keys()];
    const now = currentSemester();
    if (!bySem.has(planSem)) planSem = bySem.has(now) ? now : sems[0];
    const tsem = planSem ? trajectorySemester(planSem) : null;
    // В плане — часы за всю дисциплину; в траектории — за этот семестр и ваш вид контроля. Берём из траектории.
    const items = bySem.get(planSem).map((d) => {
      const t = tsem?.get(subjKey(d.subject));
      const kinds = planSem ? kindsIn(planSem, d.subject, d.kinds) : d.kinds;
      return t ? { ...d, kinds, semHours: t.hours, chosen: true } : { ...d, kinds };
    });
    // Дисциплины по выбору: блок «…ДВ.15» и варианты «…ДВ.15.1», «…ДВ.15.2» — вместе, вариантами
    const byParent = new Map(), nested = new Set();
    for (const item of items) {
      for (let dot = item.index.indexOf("."); dot >= 0; dot = item.index.indexOf(".", dot+1)) {
        const prefix = item.index.slice(0, dot);
        if (!byParent.has(prefix)) byParent.set(prefix, []);
        byParent.get(prefix).push(item);
      }
    }
    for (const item of items) if (/ДВ\.\d+$/.test(item.index))
      for (const option of byParent.get(item.index) || []) nested.add(option);
    const children = parent => byParent.get(parent.index) || [];
    const isChild = d => nested.has(d);
    const top = items.filter((d) => !isChild(d))
      .sort((a, b) => kindRank(a.kinds[0] || (children(a)[0]?.kinds[0]) || "") - kindRank(b.kinds[0] || (children(b)[0]?.kinds[0]) || "") || a.subject.localeCompare(b.subject, "ru"));
    const row = (d, sub) => `<div class="item cab-plain cab-tap${sub ? " cab-option" : ""}"${subjectAttrs(d.subject)}><span class="body"><span class="nm cab-wrap">${esc(d.subject)}</span>
      <span class="sub">${esc([sub && d.chosen && "Ваш выбор", hoursText(d), d.index].filter(Boolean).join(" · "))}</span></span>${chipsHTML(d.kinds)}${tapChev(d.subject)}</div>`;
    const hoursText = (d) => d.semHours ? (d.hours && +d.hours !== +d.semHours ? `${d.semHours} ч в семестре · всего ${d.hours} ч` : `${d.semHours} ч`) : d.hours && `${d.hours} ч`;
    // выбранный вариант дисциплины по выбору считаем за блок
    const counted = top.map((d) => (/ДВ\.\d+$/.test(d.index) && children(d).find((o) => o.chosen)) || d);
    const tabs = `<div class="cab-chips" role="group" aria-label="Семестр">${sems.map((n) => `<button class="cab-chip${n === planSem ? " on" : ""}${n === now ? " now" : ""}" aria-pressed="${n === planSem}"${n === now ? ` aria-label="${n} семестр, текущий"` : ""} data-cab="plansem" data-arg="${n}">${n ? `${n} семестр` : "Без семестра"}</button>`).join("")}</div>`;
    return tabs + `<h2 class="sec cab-sec">${planSem === now ? "Сейчас" : planSem ? `${planSem} семестр` : "Без семестра"}<span class="cab-sec-note">${esc(controlSummary(counted))}</span></h2>
      <div class="list">${top.map((d) => {
        const options = /ДВ\.\d+$/.test(d.index) ? children(d) : [];
        if (!options.length) return row(d);
        return `<div class="item cab-plain cab-choice"><span class="body"><span class="nm cab-wrap">По выбору — одна из</span><span class="sub">${esc([d.hours && `${d.hours} ч`, d.index].filter(Boolean).join(" · "))}</span></span>${chipsHTML(d.kinds)}<span class="chev cab-tchev" aria-hidden="true" style="visibility:hidden">${icons.chev}</span></div>`
          + options.map((o) => row(o, true)).join("");
      }).join("")}</div>`;
  }

  // служебные столбцы сервера: кто староста и кто вы — не показываем полями, а отмечаем
  const MARKS = new Set(["Староста", "Это вы"]);
  function people() {
    const source = sections("group");
    if (!source) return [];
    if (groups.has(source)) return groups.get(source);
    const counts = new Map();
    const result = source.flatMap((s) => {
      const name = Math.max(0, col(s, "ФИО"));
      const flag = (r, c) => col(s, c) >= 0 && /^да$/i.test(String(r[col(s, c)] || ""));
      return s.rows.filter((r) => r[name]).map((r) => ({
        name: r[name], id: "", captain: flag(r, "Староста"), me: flag(r, "Это вы"),
        fields: s.columns.map((c, i) => [c, r[i]]).filter(([c, v], i) => i !== name && c && v && !MARKS.has(c)),
      }));
    }).map((p) => {
      // адрес человека — «p» и номер из ФИО; у полных тёзок — ещё порядковый номер среди них
      const nth = counts.get(p.name) || 0;
      counts.set(p.name, nth + 1);
      return { ...p, id: `p${shortId(nth ? `${p.name}#${nth}` : p.name)}` };
    });
    groups.set(source, result);
    return result;
  }
  const findPerson = (arg) => { const list = people(); return list.find((p) => p.id === arg) || (/^\d+$/.test(arg) ? list[+arg] : null); };
  // Данные неизменны в пределах снимка. Поиск и его состояние остаются за пределами кэша.
  const groupMarkup = new WeakMap(), orderMarkup = new WeakMap(), peopleNodes = new WeakMap();
  function groupRowsHTML(list) {
    if (groupMarkup.has(list)) return groupMarkup.get(list);
    const html = list.map((p, i) => `<button class="item cab-person" data-cab="open" data-page="group" data-arg="${p.id}" data-name="${esc(p.name.toLowerCase().replace(/ё/g, "е"))}">
        <span class="av" style="--h:${hue(p.name)}" aria-hidden="true">${esc(initials(p.name))}</span><span class="body"><span class="nm">${esc(p.name)}</span>
        ${(() => { const get = (k) => (p.fields.find(([c]) => c === k) || [])[1];
          const sub = [p.me && "Это вы", p.captain && "Староста", get("Телефон"), get("День рождения")].filter(Boolean);
          return sub.length ? `<span class="sub">${esc(sub.join(" · "))}</span>` : ""; })()}</span>
        <span class="chev">${icons.chev}</span></button>`).join("");
    groupMarkup.set(list, html);
    return html;
  }
  function groupHTML() {
    const list = people();
    if (!list.length) return empty(icons.empty, "Список группы пуст", "");
    return `<label class="search">${icons.search}<input data-cab="search" type="search" placeholder="Поиск по фамилии" aria-label="Поиск по группе" autocomplete="off" value="${esc(searchText)}"></label>
      <h2 class="sec cab-sec">${list.length}\u00a0${plural(list.length, "человек", "человека", "человек")}</h2>
      <div class="list" data-cab-people>${groupRowsHTML(list)}</div>
      <div class="nothing" data-cab-none hidden>Никого не нашлось</div>`;
  }
  function birthday(value) {
    const m = /^(\d{1,2})\.(\d{1,2})/.exec(String(value || ""));
    if (!m) return "";
    const now = today(), y = now.getFullYear();
    let next = new Date(y, +m[2] - 1, +m[1]);
    if (next < now) next = new Date(y + 1, +m[2] - 1, +m[1]);
    const days = Math.round((next - now) / 864e5);
    return days === 0 ? "сегодня 🎉" : days === 1 ? "завтра" : `через\u00a0${days}\u00a0${plural(days, "день", "дня", "дней")}`;
  }
  function fieldValue(label, value) {
    if (/телефон/i.test(label)) return `<a class="cab-link" href="tel:${esc(String(value).replace(/[^\d+]/g, ""))}">${esc(value)}</a>`;
    if (/почт|e-?mail/i.test(label)) return `<a class="cab-link" href="mailto:${esc(value)}">${esc(value)}</a>`;
    if (/рожден/i.test(label)) { const b = birthday(value); return `${esc(value)}${b ? `<span class="cab-sec-note"> · ${esc(b)}</span>` : ""}`; }
    return esc(value);
  }
  function personHTML(arg) {
    const p = findPerson(arg);
    if (!p) return headerHTML("Моя группа", true) + empty(icons.empty, "Человек не найден", "");
    return headerHTML("Моя группа", true)
      + `<div class="tcard"><div class="av big" style="--h:${hue(p.name)}" aria-hidden="true">${esc(initials(p.name))}</div>
          <div style="min-width:0"><div class="nm">${esc(p.name)}</div><div class="sub">${esc([p.me && "Это вы", p.captain && "Староста", profileSummary().meta.split(" · ")[0] || "Одногруппник"].filter(Boolean).join(" · "))}</div></div></div>`
      + (p.fields.length
        ? `<div class="list cab-gap">${p.fields.map(([k, v]) => `<div class="item cab-plain cab-field"><span class="body"><span class="sub">${esc(k)}</span><span class="nm cab-wrap">${fieldValue(k, v)}</span></span></div>`).join("")}</div>`
        : empty(icons.empty, "Других сведений нет", ""));
  }

  function ordersRows() {
    // id — из содержания приказа: раскрытый приказ остаётся раскрытым, даже если после обновления сверху добавился новый
    const seen = new Map();
    const source = sections("orders");
    if (!source) return [];
    if (orders.has(source)) return orders.get(source);
    const result = source.flatMap((s) => s.rows.map((r) => ({ date: r[col(s, "Дата")], number: r[col(s, "Номер приказа")], title: r[col(s, "Название")], text: r[col(s, "Содержание")] })))
      .map((r) => { const base = shortId([r.date, r.number, r.title, r.text].join("|")), n = seen.get(base) || 0; seen.set(base, n + 1); return { ...r, id: n ? `${base}-${n}` : base }; });
    orders.set(source, result);
    return result;
  }
  // Приказ: нажатие раскрывает полный текст и кнопку «Скопировать»
  function ordersHTML() {
    const rows = ordersRows();
    if (!rows.length) return empty(icons.empty, "Приказов нет", "Здесь появятся приказы о переводе, стипендии и другие.");
    if (orderMarkup.has(rows)) return orderMarkup.get(rows);
    const html = `<div class="list cab-gap cab-orders">${rows.map((r) => {
      const meta = r.title && r.number && r.title.includes(r.number) ? "" : [r.number && `№ ${r.number}`, shortDate(r.date)].filter(Boolean).join(" · ");
      const more = r.text && r.text !== r.title;
      const head = `<span class="body"><span class="nm cab-wrap">${esc(r.title || r.text || "Приказ")}</span>
        ${meta ? `<span class="sub">${esc(meta)}</span>` : ""}
        ${more ? `<span class="sub cab-wrap cab-faint cab-otext">${esc(r.text)}</span>` : ""}</span>${more ? `<span class="chev cab-fold">${icons.chev}</span>` : ""}`;
      return `<div class="item cab-plain cab-order${more ? " cab-tap" : ""}"><div class="cab-oinner">
        ${more ? `<div class="cab-ohead" role="button" tabindex="0" aria-haspopup="dialog" data-cab="order" data-arg="${r.id}">${head}</div>` : `<div class="cab-ohead">${head}</div>`}
        </div></div>`;
    }).join("")}</div>`;
    orderMarkup.set(rows, html);
    return html;
  }

  function meChooserHTML() {
    const list = nameCandidates();
    if (list.length < 2) return "";
    const mine = chosenMe();
    const chosen = list.some((p) => normName(p.name) === normName(mine));
    const all = people();
    return `<h2 class="sec cab-sec">${chosen ? "Это вы" : "Кто из группы — вы?"}</h2>
      ${chosen ? "" : `<div class="cab-hint">На сайте вуза в профиле только имя, а в группе несколько человек с этим именем. Выберите себя — тогда везде будет имя с фамилией.</div>`}
      <div class="list">${list.map((p) => {
        const on = normName(p.name) === normName(mine);
        return `<button class="item cab-person-row${on ? " cab-me-on" : ""}" data-cab="me" data-arg="${all.findIndex((x) => x.name === p.name)}" aria-pressed="${on}">
          <span class="av" style="--h:${hue(p.name)}" aria-hidden="true">${esc(initials(p.name))}</span><span class="body"><span class="nm">${esc(p.name)}</span></span>
          ${on ? `<span class="cab-check">${icons.check}</span>` : ""}</button>`;
      }).join("")}</div>`;
  }
  function profileHTML() {
    const rows = [...profileFields()].filter(([k]) => k !== "Имя");
    const { name, meta } = profileSummary();
    const head = name ? `<div class="tcard"><div class="av big" style="--h:${hue(name)}" aria-hidden="true">${esc(initials(name))}</div>
      <div style="min-width:0"><div class="nm">${esc(name)}</div>${meta ? `<div class="sub">${esc(meta)}</div>` : ""}</div></div>` : "";
    const chooser = meChooserHTML();
    if (!rows.length) return head + chooser + (chooser ? "" : empty(icons.empty, "Сведений нет", ""));
    return head + (needsMe() ? chooser : "") + `<div class="list cab-gap">${rows.map(([k, v]) => `<div class="item cab-plain cab-field"><span class="body"><span class="sub">${esc(k)}</span><span class="nm cab-wrap">${esc(v)}</span></span></div>`).join("")}</div>` + (needsMe() ? "" : chooser);
  }

  function sectionHTML(id) {
    const [, label] = pages.find(([p]) => p === id);
    let body;
    if (!data) body = loadError ? retryHTML() : `<div class="sk" style="height:220px;margin-top:22px"></div>`;
    else if (id === "session") body = sessionHTML();
    else if (data.unavailable?.includes(id) && !sections(id)) body = empty(icons.wifi, "Раздел пока не обновился", "Сервер заберёт его с сайта вуза при следующем обновлении.");
    else if (!sections(id)) body = empty(icons.empty, "Данных пока нет", "");
    else body = { grades: gradesHTML, trajectory: trajectoryHTML, plan: planHTML, group: groupHTML, orders: ordersHTML, profile: profileHTML }[id]();
    const stale = data?.unavailable?.includes(id) && sections(id) ? `<div class="offline stale cab-warn"><span>Раздел не обновился — показана прошлая версия</span></div>` : "";
    return headerHTML(label, true) + stale + body;
  }

  // ---------- форма входа ----------
  // Под формой — как обращаются с паролем: студент вводит пароль от ПривГУПС в стороннем приложении,
  // и без этого пояснения экран не вызывал доверия. Экран входа помещается целиком, без прокрутки.
  const privacyHTML = () => `<div class="cab-privacy">${svg("M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6l-7-3Z", 18)}
      <p>Пароль не сохраняется ни в приложении, ни на сервере: он используется один раз для входа на сайт университета. Подключение можно отключить в любой момент.</p></div>`;
  function connectionForm(previous = null) {
    const form = document.createElement("form");
    form.className = "list cabinet-form";
    form.noValidate = true;
    form.innerHTML = `<div class="cab-form-head">${iconAv(previous ? 32 : 214, "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4")}
        <h2>${previous ? "Повторный вход" : "Вход в личный кабинет"}</h2>
        ${previous ? "" : `<p class="cab-form-lead">Подключите личный кабинет ПривГУПС, чтобы видеть сведения об учёбе в приложении.</p>`}</div>
      <label>Логин<input type="text" required maxlength="256" autocomplete="username" autocapitalize="none" spellcheck="false"></label>
      <label>Пароль<input type="password" required maxlength="1024" autocomplete="current-password"></label>
      <button class="btn wide" type="submit" disabled>Войти</button>
      <p class="cabinet-muted" role="alert"></p>
      ${previous && page !== "session" ? `<div class="cab-form-foot"><button class="flink" type="button" data-cancel>Отмена</button></div>` : ""}`;
    const [login, password] = form.querySelectorAll("input");
    const submit = form.querySelector("button[type=submit]");
    const error = form.querySelector("[role=alert]");
    form.querySelector("[data-cancel]")?.addEventListener("click", () => { reauthenticating = false; draw(); });
    let address;
    configuredServer().then((server) => {
      if (previous && endpoint(server) !== previous.url) {
        error.textContent = "Это подключение относится к другому серверу. Отключите его и войдите снова.";
        return;
      }
      address = server;
      submit.disabled = false;
    }).catch(() => { error.textContent = "Вход пока недоступен. Сервер подключения не настроен или нет сети."; });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!address || submit.disabled) return;
      // пустые поля — своей подсказкой, а не всплывашкой браузера (на английском в некоторых браузерах)
      const missing = !login.value.trim() ? login : !password.value ? password : null;
      if (missing) {
        error.textContent = missing === login ? "Введите логин ПривГУПС." : "Введите пароль.";
        haptic("light");
        missing.focus();
        return;
      }
      error.textContent = "";
      submit.disabled = true;
      submit.textContent = "Входим…";
      try {
        const body = JSON.stringify({ login: login.value.trim(), password: password.value });
        password.value = "";
        const headers = { "Content-Type": "application/json" };
        if (previous) headers.Authorization = `Bearer ${previous.key}`;
        const response = await fetch(endpoint(address, "login"), {
          method: "POST", headers, body, cache: "no-store", credentials: "omit", redirect: "error",
          referrerPolicy: "no-referrer", signal: AbortSignal.timeout(35000),
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !keyPattern.test(result?.key || "") || result?.snapshot?.version !== 1) {
          const messages = {
            invalid_credentials: "Проверьте логин и пароль ПривГУПС.",
            interaction_required: "Вуз запросил дополнительную проверку. Войдите один раз на сайте вуза и повторите.",
            rate_limited: "Слишком много попыток. Подождите несколько минут.",
            different_account: "Введите данные того же аккаунта ПривГУПС. Для другого аккаунта отключите текущее подключение.",
            invalid_key: "Текущее подключение отозвано. Отключите его и войдите снова.",
            bad_request: "Введите логин и пароль ПривГУПС.",
            // раньше эти случаи сливались в одно «Сейчас не удалось войти» — по нему не понять, где сбой
            portal_unavailable: "Сайт университета сейчас не отвечает или вернул ошибку. Попробуйте войти позже.",
            unavailable: "На сервере кабинета произошла ошибка. Попробуйте позже.",
            forbidden_origin: "Сервер кабинета не принимает запросы с этого адреса приложения.",
            portal_changed: "Сайт университета изменился, вход пока невозможен.",
          };
          if (result?.error === "rate_limited" && result.retryAfter > 0) {
            const min = Math.max(1, Math.ceil(result.retryAfter / 60));
            messages.rate_limited = `Слишком много попыток входа. Попробуйте снова через ${min}\u00a0${plural(min, "минуту", "минуты", "минут")}.`;
          }
          // ответа сервера кабинета нет (прокси вернул 502/503/504) — значит, сам сервер не запущен или упал
          error.textContent = messages[result?.error]
            || ([502, 503, 504].includes(response.status) && !result ? "Сервер кабинета не отвечает. Попробуйте позже."
              : `Сейчас не удалось войти в личный кабинет (код ${response.status}).`);
          haptic("heavy");
          return;
        }
        if (!form.isConnected || connection !== previous) return;
        setConnection({ address, key: result.key, url: endpoint(address) });
        remember(result.snapshot);
        linkNotify();
        haptic("medium");
        draw();
      } catch {
        error.textContent = "Не удалось связаться с сервером входа. Попробуйте позже.";
      } finally {
        submit.disabled = false;
        submit.textContent = "Войти";
      }
    });
    return form;
  }

  // ---------- отрисовка ----------
  let lastView = "", pendingDraw = 0, centeredChip = null;
  // Поступившие оценки сохраняем сразу. Обновление уже открытого экрана ждёт паузы в жесте.
  function drawWhenIdle() {
    homeDirty = true;
    // Несколько ответов во время прокрутки объединяем в одно обновление.
    clearTimeout(pendingDraw);
    pendingDraw = 0;
    if (!root?.isConnected || document.hidden) return;
    if (!app().interacting?.() && !root.querySelector("[data-folding]") && !app().deferSlice?.()) {
      const measure = app().backgroundWork;
      if (measure) measure("обновление кабинета", draw);
      else draw();
      return;
    }
    // Сразу ждём известный остаток паузы после прокрутки, затем снова проверяем жест.
    pendingDraw = setTimeout(drawWhenIdle, Math.max(120, app().quietDelay?.() || 0));
  }
  let chipObserver = null;
  function alignChip(chip) {
    if (!chip.isConnected || chip !== centeredChip || !root?.contains(chip)) return;
    const strip = chip.parentElement, width = strip.clientWidth;
    if (strip.scrollWidth <= width) return;
    const x = chip.offsetLeft - (strip.offsetParent === chip.offsetParent ? strip.offsetLeft : 0)
      - (width - chip.offsetWidth) / 2;
    if (Math.abs(strip.scrollLeft - x) > 1) strip.scrollLeft = x;
  }
  function positionChip(chip,afterLayout) {
    chipObserver?.disconnect();
    chipObserver = null;
    centeredChip = chip;
    if (!chip) return;
    const place = () => {
      const measure = app().cabinetTiming;
      if (measure) measure("Кабинет · положение переключателя",alignChip,chip);
      else alignChip(chip);
    };
    if (!afterLayout || !window.ResizeObserver || document.hidden) { place(); return; }
    // Новый раздел: браузер уже рассчитает ширину до первого показа.
    const observer = chipObserver = new ResizeObserver(() => {
      observer.disconnect();
      if (chipObserver !== observer) return;
      chipObserver = null;
      place();
    });
    observer.observe(chip.parentElement);
  }
  function draw(slideDir, slideAction) {
    const measure = app().cabinetTiming;
    if (measure) return measure("Кабинет · обновление раздела",drawImpl,slideDir,slideAction);
    return drawImpl(slideDir,slideAction);
  }
  function drawImpl(slideDir, slideAction) {
    clearTimeout(pendingDraw);
    if (!centeredChip?.isConnected) centeredChip = null;
    homeDirty = true;
    if (!root?.isConnected) return;
    // перерисовка того же экрана (выбор семестра, раскрытие приказа, свежие данные) не сбрасывает прокрутку и фокус
    const view = `${connection ? 1 : 0}|${page}|${pageArg}|${!data && loadError ? "err" : ""}`;
    const keepY = view === lastView ? window.scrollY : null;
    lastView = view;
    const active = document.activeElement;
    const focusKey = active && active !== document.body && root.contains(active)
      ? (active.dataset?.cab ? `[data-cab="${active.dataset.cab}"]${active.dataset.arg !== undefined ? `[data-arg="${CSS.escape(active.dataset.arg)}"]` : ""}` : active.matches?.("input") ? `input[type="${active.type}"]` : "")
      : "";
    const caret = focusKey && active.matches?.("input") ? [active.selectionStart, active.selectionEnd] : null;
    // «Успеваемость» не пересоздаём, если она не изменилась: новый блок начинал свечение заново, и при
    // возврате в кабинет и при обновлении статуса («Обновляем с сайта вуза…») карточка заметно дёргалась
    const oldHero = root.querySelector(".cab-hero");
    const measure = app().measureCabinet;
    if (measure) measure(paint); else paint();
    homeDirty = false;
    homeDay = +today();
    acknowledgeGrades();
    scheduleExamChange();
    if (page === "home" && homeCache) homeCache.until = examDeadline;
    const newHero = oldHero && root.querySelector(".cab-hero");
    if (newHero && newHero.dataset.k === oldHero.dataset.k && newHero !== oldHero) {
      newHero.replaceWith(oldHero);
      if (homeCache && page === "home") homeCache.nodes = [...root.childNodes];
    }
    else if (newHero && newHero !== oldHero && keepY !== null && newHero.classList.contains("cab-session-hero") === oldHero.classList.contains("cab-session-hero")) tweenHero(oldHero, newHero);
    // После всех замен считываем геометрию одним проходом, до записи scrollLeft.
    const chip = page === "grades" || page === "plan" ? root.querySelector(".cab-chip.on") : null;
    const resetY = keepY !== null && keepY > 0 && Math.abs(window.scrollY - keepY) > 1;
    // Если браузер уже сдвинул страницу, видимые строки определяем после восстановления Y.
    const slide = slideDir && !resetY && measureSlide(slideAction);
    if (keepY === null || chip !== centeredChip)
      positionChip(chip,keepY === null && !slideDir);
    if (resetY) {
      if (app().restoreScroll) app().restoreScroll(keepY);
      else window.scrollTo({ top: keepY, behavior: "instant" });
    }
    if (focusKey && !root.contains(document.activeElement)) {
      const again = root.querySelector(focusKey);
      if (again) { again.focus({ preventScroll: true }); if (caret) try { again.setSelectionRange(...caret); } catch (e) { /* не текстовое поле */ } }
    }
    if (slideDir) {
      const visible = resetY ? measureSlide(slideAction) : slide;
      for (const el of visible) {
        el.animate([{ opacity: 0, transform: `translateX(${slideDir * 28}px)` }, { opacity: 1, transform: "none" }],
          { duration: 280, easing: FOLD_EASE });
      }
    }
  }
  function paint() {
    const sessionPage = page === "session";
    if (!connection || (sessionPage && data?.status === "expired")) {
      homeCache = null;
      sectionViews.clear();
      root.innerHTML = headerHTML(sessionPage ? "Сессия" : "Личный кабинет", sessionPage)
        + `<div class="cab-login"><div class="cab-center"></div>${privacyHTML()}</div>`;
      root.querySelector(".cab-center").append(connectionForm(connection));
      return;
    }
    const requestedPage = page === "subject" || pages.some(([id]) => id === page) ? page : "home";
    const current = !data && loadError ? "home" : requestedPage;
    // Возврат из раздела. Узлы относятся к конкретному аккаунту и снимку.
    // Дату, конец экзамена и выбор фамилии проверяем до показа, статус обновляем отдельно.
    const cached = current === "home" && homeCache;
    if (validHome(cached)) {
      root.replaceChildren(...cached.nodes);
      syncHomeStatus(cached);
      return;
    }
    const markup = current === "home" ? homeHTML() : current === "subject" ? (data ? subjectHTML(pageArg) : headerHTML("Дисциплина", true) + `<div class="sk" style="height:220px;margin-top:22px"></div>`)
      : current === "group" && pageArg !== "" ? personHTML(pageArg) : sectionHTML(current);
    if (current === "home") {
      const saved = homeCache;
      homeCache = null;
      const ready = data && !loadError && !reauthenticating && !["expired", "pending", "error"].includes(data.status);
      // Сохраняем один готовый экран. Сравнение учитывает и дату, и изменения расписания.
      if (ready && saved?.markup === markup && saved.nodes.every(n => !n.isConnected)) {
        root.replaceChildren(...saved.nodes);
      } else if (!(ready && saved?.markup === markup && saved.nodes.length === root.childNodes.length &&
          saved.nodes.every((node, i) => node === root.childNodes[i]))) {
        const hero = ready && root.querySelector(":scope > .cab-hero:not(.cab-session-hero)");
        if (hero) {
          // При обновлении статуса или списка не вынимаем подсветку из документа.
          const fragment = document.createElement("template");
          fragment.innerHTML = markup;
          const next = fragment.content.querySelector(".cab-hero");
          if (next && next.parentNode === fragment.content && next.dataset.k === hero.dataset.k) {
            // Обновление оценок не пересоздаёт заголовок, меню и кнопки,
            // если изменился только статус. Само свечение остаётся подключённым.
            const syncSide = (side, insert) => {
              let old = hero[side], fresh = next[side], anchor = hero;
              while (old || fresh) {
                const a = old?.[side], b = fresh?.[side];
                if (!fresh) old.remove();
                else if (old?.isEqualNode(fresh)) anchor = old;
                else {
                  if (old) old.replaceWith(fresh);
                  else anchor[insert](fresh);
                  anchor = fresh;
                }
                old = a;
                fresh = b;
              }
            };
            syncSide("previousSibling", "before");
            syncSide("nextSibling", "after");
          } else root.replaceChildren(fragment.content);
        } else root.innerHTML = markup;
      }
      if (ready && !root.querySelector("form, input, dialog")) homeCache = {
        markup, nodes:[...root.childNodes], data, account:connection, day:+today(),
        group:app().groupSchedule?.(), me:chosenMe(), until:0
      };
    } else paintSection(current, markup);
    if (current === "home" && reauthenticating && data?.status === "expired") {
      const card = root.querySelector(".cab-warn") || root.querySelector(".tcard");
      card.after(connectionForm(connection));
    }
    if (current === "group" && searchText) filterPeople();
  }
  const nameParts = new WeakMap();
  let peopleFrame = 0;
  function filterPeople() {
    const words = searchText.trim().toLowerCase().replace(/ё/g, "е").split(/\s+/).filter(Boolean);
    let shown = 0;
    const list = root.querySelector("[data-cab-people]");
    if (!list) return;
    let nodes = peopleNodes.get(list);
    if (!nodes) {
      nodes = list.querySelectorAll("[data-name]");
      peopleNodes.set(list, nodes);
    }
    nodes.forEach((row) => {
      let parts = nameParts.get(row);
      if (!parts) { parts = row.dataset.name.split(/\s+/); nameParts.set(row, parts); }
      const ok = words.every((w) => parts.some((p) => p.startsWith(w)));
      if (row.hidden === ok) row.hidden = !ok;
      if (ok) shown++;
    });
    const none = root.querySelector("[data-cab-none]");
    if (none && none.hidden !== (shown > 0)) none.hidden = shown > 0;
  }

  async function load(prefetchOnly = false) {
    schedulePoll();
    if (!connection || (!root?.isConnected && !prefetchOnly) || request || refreshRequest || reauthenticating) return;
    const controller = new AbortController();
    const thisConnection = connection;
    request = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const next = await getSnapshot(thisConnection, controller.signal, data ? dataTag : "");
      if (connection !== thisConnection || request !== controller) return;
      lastVerified = Date.now();
      const hadError = loadError;
      loadError = "";
      if (!next.notModified && JSON.stringify(data) !== JSON.stringify(next.snapshot)) {
        // Во время инерции не подменяем видимый список фоновым ответом.
        // Первое подключение и истечение сессии показываем сразу.
        const defer = data && data.status !== "expired" && next.snapshot.status !== "expired" &&
          (next.snapshot.status === data.status || app().interacting?.());
        remember(next.snapshot, next.etag);
        if (defer) drawWhenIdle(); else draw();
      }
      else {
        if (!next.notModified && next.etag !== dataTag) remember(data, next.etag);
        if (hadError) statusWhenIdle();
      }
      if (!prefetchOnly || root?.isConnected) linkNotify();
    } catch (error) {
      if (connection !== thisConnection || request !== controller || (prefetchOnly && !root?.isConnected)) return;
      const redraw = (!data && !loadError) || (error.status === 401 && !!data);
      loadError = error.message;
      if (error.status === 401) { forget(); gradeEvents = []; }
      if (redraw) draw(); else statusWhenIdle();
    } finally {
      clearTimeout(timer);
      if (request === controller) { request = null; schedulePoll(); }
    }
  }

  // Уведомления о новых оценках и сессии — через бота, как изменения расписания. Сообщаем серверу кабинета
  // метку уведомлений (HMAC личного ключа) и канал бота. Повторно — только если что-то поменялось.
  async function linkNotify() {
    const config = connection;
    if (!config) return;
    let label = "", relay = "";
    try { label = (await app().notifyLabel?.()) || ""; relay = app().relay?.() || ""; } catch (e) { return; }
    if (connection !== config || !label || !relay) return;
    const sig = `${config.key.slice(-12)}|${label.slice(0, 12)}|${relay}`;
    const notifyKey = scopedKey("cabinet-notify", config);
    if (readJSON(notifyKey, "") === sig) return;
    try {
      const response = await fetch(endpoint(config.address, "notify"), {
        method: "POST", headers: { Authorization: `Bearer ${config.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ label, relay }), cache: "no-store", credentials: "omit", redirect: "error",
        referrerPolicy: "no-referrer", signal: AbortSignal.timeout(10000),
      });
      if (response.ok && connection === config) writeJSON(notifyKey, sig);
    } catch (e) { /* в следующий раз */ }
  }

  // «Потянуть вниз»: сервер сразу идёт на сайт вуза (каждый раз), приложение ждёт новую копию.
  // Возвращает true, если запрос принят: крутилка приложения убирается сразу, а данные дорисуются сами.
  let pendingStatus = 0;
  function statusWhenIdle() {
    clearTimeout(pendingStatus);
    if (!root?.isConnected || page !== "home") return;
    if (app().interacting?.() && !document.hidden) {
      pendingStatus = setTimeout(statusWhenIdle, Math.max(180, app().quietDelay?.() || 0));
      return;
    }
    setStatus();
  }
  const setStatus = () => { const el = root?.querySelector("[data-cabinet-status]"); if (el) {
    const text = cabinetStatus();
    if (el.textContent !== text) {
      el.textContent = text;
      // Статус обновляется и при возврате. Сами данные, аккаунт и срок
      // действия проверяет validHome перед подключением экрана.
      if (homeCache) homeCache.markup = null;
    }
  } };
  const say = (text) => { try { app().toast?.(text); } catch (e) { /* без подсказки */ } };
  async function refresh() {
    if (!connection || reauthenticating || (page === "session" && data?.status === "expired")) return false;
    if (refreshRequest) return true;
    if (page === "session" && canViewSession()) app().refreshGroupSchedule?.();
    const config = connection;
    const controller = new AbortController();
    refreshRequest = controller;
    request?.abort();
    request = null;
    const active = () => refreshRequest === controller && connection === config;
    const release = () => {
      if (!active()) return;
      refreshRequest = null;
      schedulePoll();
      setStatus();
    };
    const timer = setTimeout(() => controller.abort(), 10000);
    let response;
    try {
      response = await fetch(endpoint(config.address, "refresh"), {
        method: "POST", headers: { Authorization: `Bearer ${config.key}` }, cache: "no-store", credentials: "omit",
        redirect: "error", referrerPolicy: "no-referrer", signal: controller.signal,
      });
    } catch (e) {
      if (active()) { release(); say("Нет связи с сервером кабинета"); }
      return false;
    } finally { clearTimeout(timer); }
    if (!active()) return false;
    if (response.status === 429) {
      const info = await response.json().catch(() => ({}));
      if (!active()) return false;
      const min = Math.max(1, Math.ceil((info.retryAfter || 60) / 60));
      release();
      say(`Данные свежие. Снова обновить можно через ${min}\u00a0мин`);
      await load();
      return false;
    }
    if (response.status !== 202) {
      release();
      if ([401, 404, 405, 409].includes(response.status)) await load();
      else say([502, 503, 504].includes(response.status) ? "Сервер кабинета не отвечает — обновить не удалось" : `Сейчас не удалось обновить кабинет (код ${response.status})`);
      return false;
    }
    loadError = "";
    setStatus();
    const before = data;
    (async () => {
      try {
        for (let i = 0; i < 30 && active(); i++) {
          await new Promise((r) => setTimeout(r, i ? 3000 : 1500));
          if (!active()) return;
          const reply = await getSnapshot(config, AbortSignal.timeout(10000), data ? dataTag : "").catch(() => null);
          if (!active()) return;
          const next = reply?.snapshot;
          if (next && (next.syncedAt !== before?.syncedAt || next.status !== before?.status)) {
            release();
            lastVerified = Date.now();
            remember(next, reply.etag);
            if (next.status === "expired") draw(); else drawWhenIdle();
            if (next.status === "expired") say("Вход в кабинет вуза истёк — войдите снова");
            else if (next.status === "error") say("Сайт вуза не ответил — показаны прошлые данные");
            else say("Кабинет обновлён");
            return;
          }
        }
        if (active()) say("Сайт вуза отвечает долго — данные обновятся чуть позже");
      } finally { release(); }
    })();
    return true;
  }

  // Семестр траектории раскрывается как карточка пары в расписании: список открывается маской сверху вниз,
  // линия таймлайна дорастает вместе с ним, семестры ниже съезжают сдвигом. Та же кривая и длительность.
  // «Уменьшить движение» — проверяем при каждой анимации: настройку меняют, не перезапуская приложение
  const reducedQuery = window.matchMedia ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const reduced = () => !!reducedQuery?.matches;
  const FOLD_EASE = "cubic-bezier(.25, .9, .3, 1)";
  // Кольцо и цифра в плашке (средний балл, дни до экзамена) доезжают от прежнего значения до нового,
  // а не перескакивают. Плашка новая (содержимое изменилось) — прежнее значение берём у старой.
  function tweenHero(from, to) {
    if (reduced() || document.hidden) return;
    const oldArc = from.querySelector(".arc"), arc = to.querySelector(".arc");
    if (oldArc && arc && oldArc.style.strokeDashoffset !== arc.style.strokeDashoffset) {
      arc.animate([{ strokeDashoffset: oldArc.style.strokeDashoffset }, { strokeDashoffset: arc.style.strokeDashoffset }],
        { duration: 900, easing: FOLD_EASE });
    }
    const oldNum = from.querySelector(".rv b"), num = to.querySelector(".rv b");
    const parse = (el) => (el && /^\d+(,\d+)?$/.test(el.textContent.trim()) ? parseFloat(el.textContent.replace(",", ".")) : NaN);
    const a = parse(oldNum), b = parse(num);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return;
    const final = num.textContent, digits = final.includes(",") ? 1 : 0;
    const duration = 900, start = performance.now(), factor = 10 ** digits, dir = Math.sign(b-a);
    let timer = 0, closed = false;
    // Число не относится к композитным свойствам CSS: меняем текст только
    // тогда, когда изменяется округлённое значение. Кольцо продолжает WAAPI.
    // Та же кубическая кривая, длительность и начальное видимое значение.
    num.textContent = oldNum.textContent;
    const finish = (writeFinal = true) => {
      if (closed) return;
      closed = true; clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
      reducedQuery?.removeEventListener?.("change", preference);
      if (writeFinal && num.isConnected && num.textContent !== final) num.textContent = final;
    };
    const visibility = () => { if (document.hidden) finish(); };
    const preference = () => { if (reduced()) finish(); };
    // Момент пересечения следующей границы округления для ease-out cubic.
    // В больших диапазонах ограничиваем частоту текстовых обновлений ~60/с,
    // но при обычном изменении оценки будим JS только несколько раз.
    const schedule = (elapsed) => {
      const shown = Number(num.textContent.replace(",", "."));
      if (!Number.isFinite(shown) || num.textContent === final) { finish(); return; }
      const boundary = shown + dir * 0.5/factor;
      const progress = (boundary-a)/(b-a);
      const at = duration * (1-Math.cbrt(1-Math.max(0,Math.min(1,progress))));
      const wait = Math.max(1, Math.min(duration-elapsed, Math.max(16,at-elapsed+1)));
      timer = setTimeout(step, wait);
    };
    function step() {
      if (!num.isConnected) { finish(false); return; }
      if (document.hidden || reduced()) { finish(); return; }
      const elapsed = Math.max(0, performance.now()-start);
      if (elapsed >= duration) { finish(); return; }
      const t=elapsed/duration, e=1-Math.pow(1-t,3);
      const value=(a+(b-a)*e).toFixed(digits).replace(".",",");
      if (num.textContent !== value) num.textContent=value;
      schedule(elapsed);
    }
    document.addEventListener("visibilitychange", visibility);
    reducedQuery?.addEventListener?.("change", preference);
    schedule(0);
  }
  function toggleStep(head, open, event) {
    const step = head.closest(".cab-step"), body = step?.querySelector(".cab-fbody");
    if (!step || !body) { draw(); return; }
    if (app().foldPanel) {
      app().foldPanel(step, head, body, open, event, step.querySelector(".cab-rail"));
      return;
    }
    // Предыдущая оболочка может оставаться в офлайн-кэше.
    step.classList.toggle("open", open);
    head.setAttribute("aria-expanded", String(open));
    body.toggleAttribute("inert", !open);
    body.hidden = !open;
  }

  function readOrder(head, keyboard) {
    const r=ordersRows().find(x=>x.id===head.dataset.arg);
    if(!r || document.querySelector(".order-reader[open]")) return;
    const dlg=document.createElement("dialog");
    dlg.className="order-reader";
    dlg.setAttribute("aria-labelledby","ord-title");
    const meta=[r.number && "№ "+r.number,shortDate(r.date)].filter(Boolean).join(" · ");
    dlg.innerHTML=`<article><div class="ord-scroll"><div class="ord-meta">${esc(meta)}</div>
      <h2 id="ord-title">${esc(r.title||"Приказ")}</h2><p>${esc(r.text)}</p></div>
      <div class="ord-actions"><button class="cab-obtn" autofocus>Закрыть</button>
      <button class="cab-obtn">${icons.copy}Скопировать</button></div>
      <div class="ord-status" role="status"></div></article>`;
    document.body.append(dlg);
    const [close,copy]=dlg.querySelectorAll("button");
    const panel=dlg.querySelector("article");
    const timing = app().foldOptions?.(true) || {duration:405,fill:"both",easing:"cubic-bezier(.30,.22,.35,1)"};
    const duration = reduced() ? 0 : timing.duration;
    let motion=[], closing=false, closeTimer;
    const dismiss=()=>{
      if(closing || !dlg.open) return;
      closing=true;
      if(!motion.length || !motion[0].currentTime){dlg.close();return}
      // Обратный ход с текущего кадра, даже при быстром повторном касании.
      const finish=()=>{if(dlg.open)dlg.close()};
      closeTimer=setTimeout(finish,(app().foldOptions?.(false).duration || 355)+80);
      if (app().reverseFold) app().reverseFold(motion,motion[0],true,true,finish);
      else for(const a of motion) a.reverse();
      Promise.allSettled(motion.map(a=>a.finished)).then(finish);
    };
    dlg.addEventListener("pointerdown",()=>{keyboard=false});
    dlg.addEventListener("keydown",()=>{keyboard=true});
    close.onclick=dismiss;
    dlg.onclick=e=>{if(e.target===dlg)dismiss()};
    dlg.oncancel=e=>{e.preventDefault();dismiss()};
    dlg.onclose=()=>{
      clearTimeout(closeTimer);
      motion.forEach(a=>a.cancel());
      dlg.remove();
      if(keyboard && head.isConnected) head.focus({preventScroll:true});
      else if(document.activeElement===head) head.blur();
    };
    copy.onclick=async()=>{
      const msg=dlg.querySelector(".ord-status");
      try{
        await navigator.clipboard.writeText([r.title,meta,r.text].filter(Boolean).join("\n"));
        msg.textContent="Скопировано";
      }catch{
        const sel=window.getSelection(), range=document.createRange();
        range.selectNodeContents(dlg.querySelector(".ord-scroll"));
        sel.removeAllRanges();sel.addRange(range);
        msg.textContent="Текст выделен. Выберите «Скопировать» в меню устройства.";
      }
    };
    // При касании не оставляем браузеру строку для автоматического возврата фокуса.
    if(!keyboard && document.activeElement?.matches(".cab-ohead")) document.activeElement.blur();
    dlg.showModal();
    if(duration && dlg.animate){
      const opts=timing;
      motion=[
        dlg.animate([{opacity:0},{opacity:1}],opts),
        panel.animate([{transform:"translateY(6px) scale(.98)"},{transform:"none"}],opts)
      ];
    }
  }

  // Переключение семестра в зачётке и учебном плане: новый список въезжает со стороны выбранного семестра
  function chipDirection(chip) {
    const chips = [...(chip.parentElement?.children || [])], on = chips.findIndex((c) => c.classList.contains("on"));
    return chips.indexOf(chip) >= on ? 1 : -1;
  }
  function measureSlide(action) {
    const measure = app().cabinetTiming;
    return measure ? measure("Кабинет · видимые строки",slideRows,action) : slideRows(action);
  }
  function slideRows(action) {
    if (reduced() || !root.animate) return [];
    const strip = action ? root.querySelector(`[data-cab="${action}"]`)?.parentElement : root.querySelector(".cab-chips");
    // Читаем геометрию один раз до запуска анимаций. Дальние блоки за экраном не требуют слоёв.
    const visible = [];
    for (let el = strip?.nextElementSibling; el; el = el.nextElementSibling) {
      const r = el.getBoundingClientRect();
      if (r.top > innerHeight + 120) break;
      if (r.bottom >= -120) visible.push(el);
    }
    return visible;
  }

  function onClick(event) {
    const el = event.target.closest("[data-cab]");
    if (!el || !root.contains(el)) return;
    const act = el.dataset.cab;
    const measure = app().cabinetTiming;
    if (measure) {
      // Не пишем названия предметов, фамилии, аргументы или значения полей.
      const op = act === "open" ? "переход" : ["gradecourse","gradesem","plansem"].includes(act)
        ? "выбор семестра" : ["order","step"].includes(act) ? "раскрытие" : "действие";
      return measure("Кабинет · "+op,handleClick,event,el,act);
    }
    return handleClick(event,el,act);
  }
  function handleClick(event,el,act) {
    if (act === "open") {
      haptic("light");
      searchText = "";
      const target = `cab:${el.dataset.page}${el.dataset.arg !== undefined ? `:${el.dataset.arg}` : ""}`;
      if (app().go) app().go("cabinet", target, true);
      else { page = el.dataset.page; pageArg = el.dataset.arg ?? ""; draw(); }
    } else if (act === "step") {
      haptic("light");
      const i = +el.dataset.arg, open = el.getAttribute("aria-expanded") === "true";
      if (open) { openSteps.delete(i); closedSteps.add(i); } else { closedSteps.delete(i); openSteps.add(i); }
      // Узлы семестра изменены на месте и уже не соответствуют сохранённому HTML.
      sectionViews.delete("trajectory:" + pageArg);
      toggleStep(el, !open, event);
    } else if (act === "me") {
      const p = people()[+el.dataset.arg];
      if (p) { haptic("light"); writeJSON(scopedKey(meKey), p.name); draw(); say(`Готово: ${asShown(p.name)}`); }
    } else if (act === "order") {
      haptic("light");
      readOrder(el, event.detail === 0 && !event.pointerType);
    } else if (act === "retry") {
      haptic("light");
      loadError = "";
      draw();
      load();
    } else if (act === "gradesem" || act === "gradecourse") {
      if (el.getAttribute("aria-pressed") === "true") return;
      haptic("light");
      const dir = chipDirection(el);
      gradesSem = el.dataset.arg;
      draw(dir, act);
    } else if (act === "plansem") {
      if (el.getAttribute("aria-pressed") === "true") return;
      haptic("light");
      const dir = chipDirection(el);
      planSem = +el.dataset.arg;
      draw(dir);
    } else if (act === "relogin") {
      haptic("light");
      reauthenticating = true;
      draw();
      root.querySelector(".cabinet-form input")?.focus();
    } else if (act === "disconnect") {
      haptic("rigid");
      // уведомления о кабинете больше не нужны — просим сервер не слать (ответ не ждём)
      if (connection) fetch(endpoint(connection.address, "notify"), {
        method: "POST", headers: { Authorization: `Bearer ${connection.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ label: "" }), credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", keepalive: true,
      }).catch(() => {});
      for (const key of [eventsKey, knownKey, meKey, "cabinet-notify", snapKey]) {
        try { localStorage.removeItem(scopedKey(key)); } catch (e) { /* нет хранилища */ }
      }
      setConnection(null);
      draw();
    }
  }

  // Для сопоставления с расписанием нужны только названия дисциплин.
  // Семестры определяются содержимым плана, без календарных границ.
  function teachingTerms(group) {
    if (!connection || !data || data.status === "expired") return [];
    const fields = profileFields(), own = fields.get("Группа") || fields.get("Учебная группа");
    const id = s => subjKey(s).replace(/ /g,"");
    if (own && id(own) !== id(group)) return [];
    const terms = new Map();
    for (const [n, rows] of planItems()) if (n > 0) terms.set(n, rows.map(r => r.subject));
    const dateKey = title => {
      const match = /(\d{4})\s*\/\s*\d{4}.*?(зим|осен|лет|весен)/i.exec(title);
      return match ? 2 * +match[1] + Number(/лет|весен/i.test(match[2])) : 0;
    };
    const traj = [...(sections("trajectory") || [])].sort((a,b) => dateKey(a.title) - dateKey(b.title));
    const planKeys = [...terms].map(([n,rows]) => [n,new Set(rows.map(subjKey))]);
    for (const [i, block] of traj.entries()) {
      const match = /(?:^(\d+)\s*сем|семестр\s*№?\s*(\d+))/i.exec(block.title || "");
      const names = trajectoryItems(block.rows).map(r => r.subject);
      const scores = planKeys.map(([n,keys]) => [n,names.filter(x => keys.has(subjKey(x))).length]).sort((a,b) => b[1]-a[1]);
      const aligned = scores.length && scores[0][1] > (scores[1]?.[1] || 0) ? scores[0][0] : 0;
      const n = match ? +(match[1] || match[2]) : aligned || (!planKeys.length || traj.length >= Math.max(...terms.keys()) ? i+1 : 0);
      if (!n) continue;
      if (!terms.has(n)) terms.set(n, []);
      const known = terms.get(n);
      for (const name of names) if (!known.includes(name)) known.push(name);
    }
    return [...terms];
  }
  function createCabinetRoot() {
    const node = document.createElement("div");
    node.className = "cabinet";
    node.addEventListener("click", onClick);
    // строки-кнопки (div role="button") — и с клавиатуры
    node.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches?.('[role="button"][data-cab]')) { e.preventDefault(); e.target.click(); } });
    node.addEventListener("input", (event) => {
      if (event.target.dataset?.cab === "search") {
        searchText = event.target.value;
        if (peopleFrame) return;
        peopleFrame = requestAnimationFrame(() => {
          peopleFrame = 0;
          if (root?.isConnected && page === "group" && pageArg === "") filterPeople();
        });
      }
    });
    return node;
  }
  // Во время доезда готовим только отключённые от документа узлы.
  // Данные, дату и срок действия проверяем повторно в момент показа.
  function syncHomeStatus(saved) {
    const status = root.querySelector("[data-cabinet-status]");
    const text = cabinetStatus();
    if (status && status.textContent !== text) {
      status.textContent = text;
      saved.markup = null;
    }
  }
  function validHome(saved) {
    return saved && saved.data === data && saved.account === connection &&
      !loadError && !reauthenticating && saved.day === +today() && nowMs() < saved.until &&
      saved.group === app().groupSchedule?.() && saved.me === chosenMe() &&
      saved.nodes.every(node => !node.isConnected);
  }
  function prepareReturn(target, idle = false) {
    if (target !== "cab") {
      const match = /^cab:(\w+)(?::([\w-]+))?$/.exec(target);
      if (!match) return;
      const [,id,arg=""] = match;
      const term = id === "grades" ? gradesSem : id === "plan" ? planSem : null;
      const saved = sectionViews.get(id + ":" + arg + (term == null ? "" : ":" + term));
      if (!saved || saved.fragment || saved.nodes.some(n => n.isConnected)) return;
      // При вставке paintSection повторно сверяет полную разметку.
      saved.fragment = document.createDocumentFragment();
      saved.fragment.append(...saved.nodes);
      return;
    }
    // Новый снимок мог прийти, пока открыт раздел. Дорогую пересборку
    // разрешаем только в покое, никогда при отпускании пальца.
    if (idle && page !== "home" && canViewSession() && !loadError && !reauthenticating &&
        !["pending","error"].includes(data.status) && !validHome(homeCache)) {
      const day = +today(), until = nextDeadline();
      const shell = createCabinetRoot(), markup = homeHTML();
      shell.innerHTML = markup;
      if (!shell.querySelector("form,input,dialog,textarea,select,[contenteditable]"))
        homeCache = {shell,markup,nodes:[...shell.childNodes],data,account:connection,
          day,until,group:app().groupSchedule?.(),me:chosenMe()};
      return;
    }
    if (!homeCache || homeCache.shell || !validHome(homeCache)) return;
    const shell = createCabinetRoot();
    shell.append(...homeCache.nodes);
    homeCache.shell = shell;
  }
  window.studentCabinet = {
    prepareReturn,
    teachingTerms,
    refresh,
    scheduleChanged() {
      if (!canViewSession()) return;
      homeCache = null;
      if (page === "session" || page === "home") drawWhenIdle();
    },
    reload: () => load(),
    // экзамены, зачёты и консультации на день («2026-12-25») — для карточек в расписании
    examsOn: (iso) => (canViewSession() ? examsByDay().get(iso) || [] : []),
    // дни с событиями сессии — для отметки в полосе дней
    examDays: () => (canViewSession() ? new Set(examsByDay().keys()) : new Set()),
    // формы контроля текущего семестра из своего кабинета: { until: "2027-01-31", map: предмет → ["exam", "kr"] } или null
    controls: () => (connection && data ? sessionControls() : null),
    // для ленты «Уведомлений» приложения
    feedItems: () => (connection ? gradeEvents.map((e) => ({ ts: e.ts, date: e.date, subject: e.subject, result: e.result, form: e.form, semester: e.semester })) : []),
    // target — состояние навигации приложения: «cab» — главный экран кабинета, «cab:grades» — раздел
    mount(container, target = "") {
      const match = /^cab:(\w+)(?::([\w-]+))?$/.exec(String(target));
      const next = match?.[1] || "home", arg = match?.[2] ?? "";
      if (root?.parentNode === container && root.isConnected && next === page && arg === pageArg) return;
      // Повторно подключаем только готовую главную страницу. Формы и истёкшие сессии не кэшируем.
      if (next === "home" && page === next && root && !root.isConnected &&
          !homeDirty && homeDay === +today() && nowMs() < examDeadline && connection && data &&
          !loadError && !reauthenticating && data.status !== "expired" && !root.querySelector("form, input, dialog")) {
        container.replaceChildren(root);
        setStatus();
        loadOnMount();
        return;
      }
      // Сохраняем собранную главную страницу целиком. Для раздела
      // создаём отдельный корень, поэтому не нужно собирать её после свайпа.
      if (page === "home" && next !== "home" && root?.parentNode === container &&
          homeCache && !homeCache.shell && !homeDirty && homeCache.data === data &&
          homeCache.account === connection && !loadError && !reauthenticating &&
          root.childNodes.length === homeCache.nodes.length &&
          homeCache.nodes.every((n,i) => n === root.childNodes[i]) &&
          !root.querySelector("form,input,textarea,select,dialog,[data-folding]")) {
        homeCache.shell = root;
        root = createCabinetRoot();
        container.replaceChildren(root);
        lastView = "";
      }
      const prepared = next === "home" && homeCache?.shell && validHome(homeCache);
      page = next;
      pageArg = arg;
      if (prepared) {
        clearTimeout(pendingDraw);
        positionChip(null,false);
        root = homeCache.shell;
        homeCache.shell = null;
        syncHomeStatus(homeCache);
        lastView = "1|home||";
        homeDirty = false;
        homeDay = homeCache.day;
        container.replaceChildren(root);
        // validHome уже сверил данные, календарный день и срок карточки.
        // Восстанавливаем тот же таймер без обхода зачётки в кадре возврата.
        clearTimeout(examTimer);
        examDeadline = homeCache.until;
        armExamTimer();
        app().preparedCabinet?.();
        loadOnMount();
        return;
      }
      if (root?.parentNode !== container) {
        root = createCabinetRoot();
        // Позицию при новом подключении экрана восстанавливает навигация.
        lastView = "";
        container.replaceChildren(root);
      }
      draw();
      loadOnMount();
    },
  };
  addEventListener("storage", (event) => {
    if (connection && event.key === scopedKey(eventsKey)) {
      gradeEvents = savedGradeEvents();
      if (page === "grades") drawWhenIdle();
      return;
    }
    if (connection && event.key === scopedKey(meKey)) { drawWhenIdle(); return; }
    if (event.key !== null && event.key !== connectionKey) return;
    const next = readConnection();
    if (JSON.stringify(next) === JSON.stringify(connection)) return;
    replaceConnection(next);
    draw();
    load();
  });
  // Кабинет подключён, а копии на устройстве ещё нет (подключились до этой версии или очистили данные сайта):
  // забираем её сразу при запуске, не дожидаясь открытия вкладки, — расписанию нужны даты сессии.
  if (connection && !data) load(true);
  // Один таймер для активного кабинета. Скрытая вкладка не опрашивает сервер.
  function schedulePoll() {
    clearTimeout(pollTimer);
    if (document.hidden || navigator.onLine === false || !connection || !root?.isConnected || refreshRequest) return;
    pollTimer = setTimeout(() => {
      if (!document.hidden && root?.isConnected) load();
    }, data?.status === "pending" ? 4000 :
      !request && lastVerified && !loadError ? Math.max(1000, Math.min(60000, 60000 - (Date.now() - lastVerified))) : 60000);
  }
  window.addEventListener("offline", () => clearTimeout(pollTimer));
  window.addEventListener("online", () => {
    if (!document.hidden && root?.isConnected && connection) loadOnMount();
  });
  document.addEventListener("visibilitychange", () => {
    schedulePoll();
    if (!document.hidden) {
      if ((homeDirty || homeDay !== +today() || nowMs() >= examDeadline) && root?.isConnected && !root.querySelector("form, dialog[open]")) drawWhenIdle();
      else if (page === "grades" && root?.isConnected) acknowledgeGrades();
      // После краткого переключения приложений используем уже проверенные данные.
      if (root?.isConnected) loadOnMount();
    }
  });
})();

/* PWA release: isolated input control, 2026-12-26. */

/* PWA release: clipped cabinet Aurora handoff. */

/* PWA release: WebKit motion and release controls; isolate performance recorder. */
