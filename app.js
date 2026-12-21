(() => {
  "use strict";
  const L = window.MangaLayout,
    B = window.MangaBackend,
    T = window.MangaBubbles,
    M = window.MangaTopics,
    $ = (id) => document.getElementById(id);
  /* A deep copy that SHARES its strings with the original. The project holds every picture as text (megabytes
     each); copying through JSON made a second copy of all of them for every undo step and every save, which
     is what filled a phone's memory until the browser threw the page away (V6.14.1). Objects and arrays are
     new, so a copy can be changed freely; strings cannot be changed in place, so sharing them is safe.
     Like JSON it drops what is undefined or a function and turns a number that is not finite into null. */
  const clone = (o) => {
    if (Array.isArray(o)) return o.map((v) => (v === undefined || typeof v === "function" ? null : clone(v)));
    if (o && typeof o === "object") {
      const out = {};
      for (const k of Object.keys(o)) {
        const v = o[k];
        if (v !== undefined && typeof v !== "function") out[k] = clone(v);
      }
      return out;
    }
    return typeof o === "number" && !Number.isFinite(o) ? null : o;
  };
  /* Pictures on screen get a short blob: address instead of their text: written into the page as text, the
     pictures of one page were megabytes of markup to read again on every keystroke. An address is made the
     first time a picture is shown and given up when the picture is no longer on screen (sweepShown). */
  let drawnMarkup = ""; // what the page drawing holds now
  const shownUrls = new Map(); // picture text (data URL) → blob: address
  function shown(dataUrl) {
    let url = shownUrls.get(dataUrl);
    if (url) return url;
    try {
      const comma = dataUrl.indexOf(","),
        bin = atob(dataUrl.slice(comma + 1)),
        bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      url = URL.createObjectURL(new Blob([bytes], { type: dataUrl.slice(5, dataUrl.indexOf(";")) || "image/png" }));
    } catch {
      return dataUrl; // not base64 after all: show it the old way
    }
    shownUrls.set(dataUrl, url);
    return url;
  }
  function sweepShown() {
    const keep = new Set();
    for (const p of state.pages[selected[0]] || []) for (const key of ["image", "breakoutImage"]) if (p[key]?.image) keep.add(p[key].image);
    for (const c of state.globals?.cast || []) {
      if (c.reference?.image) keep.add(c.reference.image);
      for (const v of c.sheets || []) if (v.image) keep.add(v.image);
    }
    if (state.reference?.image) keep.add(state.reference.image);
    for (const [text, url] of shownUrls)
      if (!keep.has(text)) {
        URL.revokeObjectURL(url);
        shownUrls.delete(text);
      }
  }
  const esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  const {
    textFields,
    globalDefaults,
    settingDefaults,
    emptyPanel,
    safeImage,
    normalizeProject,
    planFit,
    imageRect,
    breakoutRect,
    defaultActors,
    randomSeed,
  } = window.MangaProject;
  let state,
    selected = [0, 0],
    // ☑ 여러 컷: panels of one page ticked to be drawn again together
    pick = { on: false, page: 0, cuts: new Set() },
    zoomed = false, // 말풍선 mode: only the selected panel is on screen, enlarged
    busy = false,
    activeTab = "prompt",
    flow = true,
    db = null,
    autosaveTimer,
    toastTimer,
    drag = null,
    batch = null,
    referenceCache = new Map(), // NovelAI-sized copies of reference pictures, by picture
    selectedText = null,
    editSession = null,
    measureCtx = null,
    fontKey = "",
    // On touch screens start in "view" so swiping over the page scrolls instead of moving panels.
    editMode = window.matchMedia?.("(pointer: coarse)").matches ? "view" : "layout";
  let undoStack = [],
    redoStack = [],
    saveQueue = Promise.resolve(),
    saveRevision = 0,
    snapGuides = [];
  const panel = () => state.pages[selected[0]][selected[1]];
  const page = () => state.pages[selected[0]];
  const layout = () => state.layouts[selected[0]];
  const label = () => `${selected[0] + 1}-${selected[1] + 1}`;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  /* Pages laid out by the doujin engine carry a structure signature; once the user edits a page
     by hand its source text changes and it is no longer rebuilt automatically. */
  const isAutoLayout = (l) =>
    l?.mode === "free" && typeof l.sig === "string" && String(l.source || "").startsWith("동인지식");
  function doujinFor(pi, variant = 0, project = state) {
    const avoid = [];
    for (let k = pi - 1; k >= 0 && avoid.length < 4; k--)
      if (project.layouts[k]?.sig) avoid.push(project.layouts[k].sig);
    return L.doujin(project.pages[pi], project.settings, { seed: pi, variant, avoid });
  }
  function layoutAll(project = state) {
    project.pages.forEach((_, pi) => (project.layouts[pi] = doujinFor(pi, 0, project)));
    return project;
  }
  /* ---- lettering helpers ---- */
  const fontLinks = new Set();
  /* Everything the lettering engine needs to know about the project's look: fonts, balloon style, line colour. */
  const fontChoice = (project = state) => ({
    dialogue: project.settings.fontDialogue,
    sfx: project.settings.fontSfx,
    style: project.settings.balloonStyle,
    ink: project.settings.balloonInk,
  });
  function measure(text, font) {
    measureCtx ||= document.createElement("canvas").getContext("2d");
    if (!measureCtx) return T.roughWidth(text, font);
    measureCtx.font = font;
    return measureCtx.measureText(text).width;
  }
  /* Web fonts are fetched only once lettering exists: one small stylesheet per family, and only the
     character ranges the text actually uses. */
  function ensureFonts() {
    const text = state.pages
      .flat()
      .flatMap((p) => p.texts.map((t) => t.text))
      .join("");
    if (!text.trim() || !document.fonts) return Promise.resolve();
    const sets = T.presets(fontChoice()),
      pending = [];
    for (const preset of [sets.dialogue, sets.sfx])
      for (const family of preset.families) {
        if (fontLinks.has(family)) continue;
        fontLinks.add(family);
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = `https://fonts.googleapis.com/css2?family=${family.replace(/ /g, "+")}${preset.weight === 400 ? "" : `:wght@${preset.weight}`}&display=swap`;
        pending.push(new Promise((resolve) => ((link.onload = resolve), (link.onerror = resolve))));
        document.head.append(link);
      }
    return Promise.all(pending).then(() =>
      Promise.all(
        [sets.dialogue, sets.sfx].flatMap((preset) =>
          preset.families.map((family) => document.fonts.load(`${preset.weight} 32px '${family}'`, text).catch(() => [])),
        ),
      ),
    );
  }
  /* Redraw once the fonts for the current text have arrived, so balloons fit the real glyphs. */
  function queueFonts() {
    const key = `${state.settings.fontDialogue}|${state.settings.fontSfx}|${state.pages
      .flat()
      .flatMap((p) => p.texts.map((t) => t.text))
      .join("")}`;
    if (key === fontKey) return;
    fontKey = key;
    ensureFonts().then(() => {
      if (fontKey === key && !drag) renderCanvas();
    });
  }
  function textGeometry(pi = selected[0]) {
    const boxes = L.geometry(state.layouts[pi], state.settings).boxes,
      fonts = fontChoice();
    return state.pages[pi].map((p, ci) =>
      T.groups(p.texts).map((group) => group.map((item) => T.layout(item, boxes[ci], measure, fonts))),
    );
  }
  function findText(id, pi = selected[0]) {
    if (!id) return null;
    for (let ci = 0; ci < state.pages[pi].length; ci++) {
      const index = state.pages[pi][ci].texts.findIndex((t) => t.id === id);
      if (index >= 0) return { item: state.pages[pi][ci].texts[index], ci, index };
    }
    return null;
  }
  /* Give positions to lettering that has none yet (fresh from the planner or an old project). */
  function placePending(project = state) {
    project.pages.forEach((panels, pi) => {
      if (!panels.some((p) => p.texts.some((t) => !t.placed))) return;
      const boxes = L.geometry(project.layouts[pi], project.settings).boxes;
      panels.forEach((p, ci) =>
        T.autoPlace(p.texts, boxes[ci], {
          direction: project.settings.direction,
          measure,
          fonts: fontChoice(project),
          only: (t) => !t.placed,
        }),
      );
    });
    return project;
  }
  /* The part of the page that is on screen: all of it, or (말풍선 mode, 🔍 컷 확대) the selected panel with
     a little room round it, so that lettering can be placed with a finger. */
  function view() {
    const whole = { x: 0, y: 0, w: L.W, h: L.H };
    if (!zoomed || editMode !== "text") return whole;
    const b = L.geometry(layout(), state.settings).boxes[selected[1]];
    if (!b) return whole;
    const m = Math.max(36, Math.min(b.w, b.h) * 0.12);
    let x = Math.max(0, b.x - m),
      y = Math.max(0, b.y - m),
      w = Math.min(L.W, b.x + b.w + m) - x,
      h = Math.min(L.H, b.y + b.h + m) - y;
    if (h / w > 1.2) {
      // a tall panel would run off the screen: show more to its sides instead
      const wide = Math.min(L.W, h / 1.2);
      x = Math.max(0, Math.min(L.W - wide, x - (wide - w) / 2));
      w = wide;
    }
    return { x, y, w, h };
  }
  const pagePoint = (e) => {
    const rect = $("page-svg").getBoundingClientRect(),
      v = view();
    return { x: v.x + ((e.clientX - rect.left) * v.w) / rect.width, y: v.y + ((e.clientY - rect.top) * v.h) / rect.height };
  };
  /* Handles keep a finger-sized target no matter how small the page is drawn on screen. */
  const handleSize = () => Math.max(zoomed ? 12 : 18, Math.min(64, (22 * view().w) / ($("page-svg").getBoundingClientRect().width || 640)));
  function refreshAutoLayouts() {
    state.layouts.forEach((l, pi) => {
      if (isAutoLayout(l)) state.layouts[pi] = doujinFor(pi, l.variant || 0);
    });
  }
  const beatLabels = {
    establish: "공간 소개",
    dialogue: "대화",
    reaction: "반응",
    action: "액션",
    pause: "정적",
    reveal: "발견·절정",
  };
  function toast(message, error = false) {
    $("toast").textContent = message;
    $("toast").className = "toast" + (error ? " error" : "");
    $("toast").hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($("toast").hidden = true), error ? 11000 : 6500);
  }
  function demoProject() {
    const story =
      "비가 그친 저녁, 민우와 하람이 옥상으로 올라온다.\n민우가 하람에게 오래된 카메라를 건넨다.\n하람은 왜 지금 주느냐고 묻는다.\n민우가 대답을 망설인다.\n카메라 화면을 켠 하람의 눈이 커진다.\n화면에는 둘이 처음 만난 날의 사진이 남아 있다.\n하람이 조용히 웃는다.\n두 사람은 난간에 나란히 기대어 노을을 바라본다.";
    const specs = [
      [
        "비가 멎은 옥상. 민우와 하람이 올라온다.",
        3,
        "establish",
        "wide",
        "wide shot",
        "rooftop, after rain, sunset",
      ],
      ["민우가 오래된 카메라를 건넨다.", 2, "dialogue", "square", "medium shot", "rooftop"],
      ["“왜 지금 주는 거야?” 하람이 묻는다.", 2, "dialogue", "square", "over-the-shoulder shot", "rooftop"],
      ["민우가 잠시 대답을 망설인다.", 1, "pause", "tall", "close-up", "quiet"],
      ["화면을 켠 하람의 눈이 커진다.", 2, "reaction", "square", "close-up", "surprised"],
      [
        "둘이 처음 만났던 날의 사진이 남아 있다.",
        5,
        "reveal",
        "wide",
        "extreme close-up, camera screen",
        "warm light",
      ],
    ];
    const actor = (id, tags, side, held = "") => ({ id, tags, side, states: held ? [{ slot: "held", tags: held }] : [] });
    const first = specs.map(([summary, importance, beat, aspect, camera, setting], i) => ({
      ...emptyPanel(),
      summary,
      importance,
      beat,
      aspect,
      camera,
      setting: i === 0 ? "" : setting.replace(/^rooftop,? ?/, ""),
      scene: 1,
      mood: i === 5 ? "nostalgic, tender" : "quiet anticipation",
      // The camera changes hands in panel 2 and stays in Haram's hands: that is a continuing state.
      actors:
        i === 5
          ? [{ id: 3, tags: "close-up, old photo on screen", states: [], side: "auto" }]
          : [
              actor(1, i === 1 ? "offering camera" : "standing", "left", i === 0 ? "old silver camera" : ""),
              actor(2, i === 4 ? "wide-eyed, surprised" : "looking at another", "right", i >= 2 ? "old silver camera" : ""),
            ],
      blocking: "민우는 화면 왼쪽, 하람은 오른쪽. 대화 축을 유지한다.",
      reason:
        i === 5 ? "오래된 사진이 드러나는 순간을 넓은 마지막 컷으로 강조." : "발견까지 이어지는 감정의 호흡.",
      texts: T.fromPlan(
        [
          [],
          [{ speaker: 1, text: "이거, 받아.", tone: "speech" }],
          [{ speaker: 2, text: "왜 지금 주는 거야?", tone: "speech" }],
          [{ speaker: 1, text: "……", tone: "speech" }],
          [{ speaker: 2, text: "어?", tone: "speech" }],
          [],
        ][i],
        [["ざっ"], [], [], [], ["ドキ"], []][i],
      ),
    }));
    const second = [
      {
        ...emptyPanel(),
        summary: "하람의 입가에 조용한 미소가 번진다.",
        importance: 4,
        beat: "reaction",
        aspect: "wide",
        scene: 1,
        actors: [actor(2, "soft smile", "right", "old silver camera")],
        camera: "close-up",
      },
      {
        ...emptyPanel(),
        summary: "두 사람은 난간에 나란히 기대어 노을을 바라본다.",
        importance: 5,
        beat: "establish",
        aspect: "wide",
        scene: 1,
        actors: [actor(1, "leaning on railing", "left"), actor(2, "leaning on railing", "right", "old silver camera")],
        camera: "wide shot, from behind",
        setting: "at the railing",
        mood: "peaceful",
      },
    ];
    const o = normalizeProject({
      title: "예제 · 비가 멎은 옥상",
      story,
      pages: [first, second],
      scenes: [{ id: 1, name: "옥상 · 비 갠 저녁", tags: "rooftop, after rain, sunset, orange sky" }],
      globals: {
        ...globalDefaults,
        base: "anime coloring, clean lineart",
        cast: [
          { id: 1, name: "민우", kind: "character", look: "boy, short white hair, blue eyes", outfit: "dark jacket" },
          { id: 2, name: "하람", kind: "character", look: "boy, short black hair, green eyes", outfit: "light jacket" },
          { id: 3, name: "낡은 카메라", kind: "prop", look: "old silver digital camera" },
        ],
      },
      planMinCuts: 4,
      planMaxCuts: 6,
    });
    return placePending(layoutAll(o));
  }
  function snapshot() {
    return clone(state);
  }
  /* An undo step can be taken before a slow request and kept only if the request brings a change. */
  function historyEntry() {
    return { state: snapshot(), selected: [...selected] };
  }
  function remember(entry = historyEntry()) {
    editSession = null;
    undoStack.push(entry);
    if (undoStack.length > 12) undoStack.shift();
    redoStack = [];
    historyButtons();
  }
  function historyButtons() {
    $("undo").disabled = !undoStack.length || busy;
    $("redo").disabled = !redoStack.length || busy;
  }
  function restoreHistory(from, to) {
    if (busy || !from.length) return;
    to.push({ state: snapshot(), selected: [...selected] });
    const entry = from.pop();
    state = entry.state;
    selected = entry.selected;
    refresh();
    persist();
  }
  /* ---- Saving in this browser (IndexedDB) ----
     Since V6.14.1 the pictures are saved apart from the project. Before, every save wrote the whole project,
     every picture included, tens of megabytes after each edit. Now the project record holds a short mark where
     a picture's text was ("\u0001blob:<id>") and the text itself sits in the "blobs" store under that id,
     written once. One transaction writes the record, adds the pictures that are new and removes those the
     record no longer uses, so the two never disagree, whatever another tab does.
     The database has a new name because of that: an older copy of this page (still open, or cached) must
     never read a record with marks in it. The V5 database is left as it is and read once, to carry over. */
  const DB_NAME = "manga-tag-studio-v6",
    BLOB_MARK = "\u0001blob:",
    BLOB_MIN = 8192;
  let blobIds = new Map(), // picture text → id, for the pictures of the record last written or read
    blobCount = 0;
  function openDB(name = DB_NAME, stores = ["projects", "blobs"]) {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => {
        for (const store of stores) if (!r.result.objectStoreNames.contains(store)) r.result.createObjectStore(store);
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(Error("다른 탭을 닫아 줘."));
    });
  }
  /* The project with each picture's text replaced by its mark. used: id → text, for every picture met. */
  function pack(value, used, ids) {
    if (typeof value === "string") {
      if (value.length < BLOB_MIN || !value.startsWith("data:")) return value;
      let id = blobIds.get(value) || ids.get(value);
      if (!id) id = `${Date.now().toString(36)}${(blobCount++).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      ids.set(value, id);
      used.set(id, value);
      return BLOB_MARK + id;
    }
    if (Array.isArray(value)) return value.map((v) => (v === undefined || typeof v === "function" ? null : pack(v, used, ids)));
    if (value && typeof value === "object") {
      const out = {};
      for (const k of Object.keys(value)) if (value[k] !== undefined && typeof value[k] !== "function") out[k] = pack(value[k], used, ids);
      return out;
    }
    return typeof value === "number" && !Number.isFinite(value) ? null : value;
  }
  const marked = (v) => typeof v === "string" && v.startsWith(BLOB_MARK);
  /* The saved project with its pictures put back. Returns { project, missing } or null when nothing is saved.
     A picture whose text is gone (it should not happen) is left out: { image: mark } becomes null. */
  function dbRead(database = db) {
    return new Promise((resolve, reject) => {
      const names = [...database.objectStoreNames],
        tx = database.transaction(names.includes("blobs") ? ["projects", "blobs"] : ["projects"]),
        r = tx.objectStore("projects").get("current"),
        texts = new Map();
      let record;
      r.onsuccess = () => {
        record = r.result;
        const want = new Set(),
          scan = (v) => {
            if (marked(v)) want.add(v.slice(BLOB_MARK.length));
            else if (v && typeof v === "object") for (const x of Array.isArray(v) ? v : Object.values(v)) scan(x);
          };
        scan(record);
        if (want.size && names.includes("blobs"))
          for (const id of want) {
            const g = tx.objectStore("blobs").get(id);
            g.onsuccess = () => typeof g.result === "string" && texts.set(id, g.result);
          }
      };
      tx.oncomplete = () => {
        if (!record) return resolve(null);
        let missing = 0;
        const ids = new Map(),
          unpack = (v) => {
            if (marked(v)) {
              const id = v.slice(BLOB_MARK.length),
                text = texts.get(id);
              if (text === undefined) return missing++, null;
              ids.set(text, id);
              return text;
            }
            if (Array.isArray(v)) return v.map(unpack);
            if (v && typeof v === "object") {
              const out = {};
              for (const k of Object.keys(v)) out[k] = unpack(v[k]);
              return marked(v.image) && out.image === null ? null : out;
            }
            return v;
          },
          project = unpack(record);
        if (database === db) blobIds = ids;
        resolve({ project, missing });
      };
      tx.onerror = tx.onabort = () => reject(tx.error || r.error);
    });
  }
  /* A database of an earlier version, read without creating it where the browser can tell that it is not there. */
  async function legacyRead(name) {
    if (indexedDB.databases && !(await indexedDB.databases()).some((d) => d.name === name)) return null;
    const old = await openDB(name, ["projects"]);
    try {
      return (await dbRead(old))?.project || null;
    } finally {
      old.close?.();
    }
  }
  function dbWrite(data, used, ids) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["projects", "blobs"], "readwrite"),
        blobs = tx.objectStore("blobs"),
        keys = blobs.getAllKeys();
      keys.onsuccess = () => {
        const have = new Set(keys.result);
        for (const [id, text] of used) if (!have.has(id)) blobs.put(text, id);
        for (const id of have) if (!used.has(id)) blobs.delete(id);
        tx.objectStore("projects").put(data, "current");
      };
      tx.oncomplete = () => {
        blobIds = ids; // texts no longer in the project are let go
        resolve();
      };
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || Error("저장 취소"));
    });
  }
  function persist(wait = 400) {
    shareTouch();
    $("save-state").textContent = "저장 대기";
    clearTimeout(autosaveTimer);
    const revision = ++saveRevision;
    autosaveTimer = setTimeout(() => {
      autosaveTimer = 0;
      const used = new Map(),
        ids = new Map(),
        data = pack(state, used, ids);
      saveQueue = saveQueue
        .catch(() => {})
        .then(() => {
          if (!db) {
            $("save-state").textContent = "수동 저장 필요";
            return;
          }
          return dbWrite(data, used, ids).then(() => {
            if (revision === saveRevision) $("save-state").textContent = "● 자동 저장됨";
          });
        })
        .catch(() => {
          $("save-state").textContent = "수동 저장 필요";
          toast("브라우저 저장 공간이 부족해. 파일 → 프로젝트 파일로 백업으로 내려받아 줘.", true);
        });
    }, wait);
  }
  /* A phone may throw the page away as soon as it is out of sight: what waits to be saved is saved at once. */
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && autosaveTimer && state) persist(0);
  });
  /* The version running here, when it was released (set by tools/release.py), and whether the site has a
     newer one: the site's own index.html, fetched fresh, says which version is up now. */
  const BUILD = { version: document.documentElement.dataset.version || "", updated: document.documentElement.dataset.updated || "" };
  const releasedAt = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
  };
  const newerThan = (a, b) => {
    const x = String(a).split(".").map(Number),
      y = String(b).split(".").map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  };
  let versionTicket = 0;
  async function checkVersion() {
    const ticket = ++versionTicket;
    $("version-now").textContent = `V${BUILD.version}`;
    $("version-date").textContent = BUILD.updated ? `${releasedAt(BUILD.updated)} 업데이트` : "";
    $("version-status").textContent = "사이트에 더 새 버전이 있는지 보는 중…";
    $("version-reload").hidden = true;
    try {
      const res = await fetch(`index.html?check=${Date.now()}`, { cache: "no-store" }),
        html = res.ok ? await res.text() : "",
        live = html.match(/data-version="([^"]+)"/)?.[1],
        liveAt = html.match(/data-updated="([^"]+)"/)?.[1];
      if (ticket !== versionTicket) return;
      if (!live) throw Error("no version");
      if (newerThan(live, BUILD.version)) {
        $("version-status").textContent = `사이트에 새 버전 V${live}${liveAt ? ` (${releasedAt(liveAt)})` : ""}이 올라와 있어. 아래 버튼을 누르면 받아.`;
        $("version-reload").hidden = false;
      } else $("version-status").textContent = "최신 버전이야.";
    } catch {
      if (ticket === versionTicket) $("version-status").textContent = "새 버전이 있는지는 확인하지 못했어. 인터넷 연결을 확인해 줘.";
    }
  }
  function syncBasics() {
    $("story").value = state.story;
    renderWriter();
    storyCount();
    $("page-count").value = state.planPages;
    $("min-cut-count").value = state.planMinCuts;
    $("max-cut-count").value = state.planMaxCuts;
    $("direction").value = state.settings.direction;
    $("auto-ratio").checked = state.autoRatio;
    document.querySelectorAll("[data-global]").forEach((el) => {
      const value = state.globals[el.dataset.global];
      if (el.type === "checkbox") el.checked = value === true;
      else el.value = value ?? "";
    });
    $("sfx-lang").value = state.settings.sfxLang;
    $("plan-split").value = state.settings.planSplit;
    $("sfx-after").checked = state.settings.sfxAfter;
    $("narration").value = state.settings.narration;
    $("effort").value = state.settings.effort;
    $("scene-seed").checked = state.settings.sceneSeed;
    $("use-coords").checked = state.settings.useCoords;
    $("fill-blank-cast").checked = state.settings.fillBlankCast;
    $("camera-filter").checked = state.settings.cameraFilter;
    renderCast();
    $("smart-auto").checked = state.settings.smartPlace;
    $("font-dialogue").value = state.settings.fontDialogue;
    $("font-sfx").value = state.settings.fontSfx;
    $("balloon-style").value = state.settings.balloonStyle;
    const inkName = Object.keys(T.INK_PRESETS).find((k) => T.INK_PRESETS[k] === state.settings.balloonInk) || "custom";
    $("balloon-ink").value = inkName;
    $("balloon-ink-custom").hidden = inkName !== "custom";
    $("balloon-ink-custom").value = state.settings.balloonInk;
    $("thought-kind").value = state.settings.thoughtKind;
    $("balloon-variety").checked = state.settings.balloonVariety;
    $("narration-kind").value = state.settings.narrationKind;
    $("doujin-slant").value = String(state.settings.doujinSlant);
    $("doujin-bleed").checked = state.settings.doujinBleed;
    renderReference();
    document
      .querySelectorAll("[data-setting]")
      .forEach((el) => (el.value = state.settings[el.dataset.setting]));
    for (const key of ["width", "height"])
      document.querySelector(`[data-global="${key}"]`).disabled = state.autoRatio;
  }
  function renderReference() {
    const r = state.reference;
    $("ref-preview").hidden = !r.image;
    if (r.image) $("ref-preview").src = shown(r.image);
    else $("ref-preview").removeAttribute("src");
    $("ref-remove").disabled = !r.image || busy;
    $("ref-enabled").checked = r.enabled;
    $("ref-style-all").checked = state.settings.styleFromSheet;
    $("ref-outfit-style").checked = state.settings.outfitStyle;
    $("ref-type").value = r.type;
    $("ref-strength").value = r.strength;
    $("ref-strength-value").textContent = Number(r.strength).toFixed(2);
  }
  function renderTabs() {
    $("page-tabs").innerHTML = state.pages
      .map(
        (p, i) =>
          `<button class="page-tab ${i === selected[0] ? "active" : ""}" data-page="${i}" aria-current="${i === selected[0] ? "page" : "false"}">PAGE ${String(i + 1).padStart(2, "0")}<small>${p.length}컷 · 이미지 ${p.filter((v) => v.image).length}장</small></button>`,
      )
      .join("");
    $("page-tabs")
      .querySelectorAll("button")
      .forEach(
        (b) =>
          (b.onclick = () => {
            selected = [Number(b.dataset.page), 0];
            selectedText = null;
            renderTabs();
            renderCanvas();
            renderEditor();
            renderTextBar();
          }),
      );
    const cuts = state.pages.reduce((s, p) => s + p.length, 0),
      images = state.pages.flat().filter((p) => p.image).length;
    $("count-label").textContent = `${state.pages.length}페이지 · ${cuts}컷 · 이미지 ${images}장`;
  }
  function splitLines(text, width, maxLines = 4) {
    const chars = [...String(text)],
      lines = [];
    const max = Math.max(5, Math.floor(width / 22));
    for (let i = 0; i < chars.length && lines.length < maxLines; i += max)
      lines.push(chars.slice(i, i + max).join(""));
    if (chars.length > max * maxLines) lines[lines.length - 1] += "…";
    return lines;
  }
  function renderCanvas() {
    const geo = L.geometry(layout(), state.settings),
      polys = geo.polygons,
      boxes = geo.boxes;
    if (editMode !== "text") zoomed = false;
    let markup = '<rect width="1000" height="1400" fill="white"/>';
    page().forEach((p, ci) => {
      const pts = polys[ci].map((a) => a.join(",")).join(" "),
        b = boxes[ci],
        selectedCut = ci === selected[1],
        clip = `clip-${ci}`;
      const border = p.border ?? state.settings.border;
      markup += `<g class="panel-group" role="button" tabindex="0" data-cut="${ci}" aria-label="${selected[0] + 1}-${ci + 1} 컷 선택 ${esc(p.summary)}"><defs><clipPath id="${clip}"><polygon points="${pts}"/></clipPath></defs><g clip-path="url(#${clip})"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="${p.image ? "#fff" : selectedCut ? "#f0edf6" : "#f4f3f0"}"/>`;
      if (p.image) {
        const ir = imageRect(p.image, b, p);
        markup += `<image href="${shown(p.image.image)}" x="${ir.x}" y="${ir.y}" width="${ir.w}" height="${ir.h}" preserveAspectRatio="none"/>`;
      } else {
        const tx = b.x + Math.min(28, b.w * 0.07),
          labelY = b.y + 35;
        markup += `<text x="${tx}" y="${labelY}" fill="#9a92a4" font-size="13" letter-spacing="2">${esc(beatLabels[p.beat] || "SCENE")} / ${String(ci + 1).padStart(2, "0")}</text>`;
        const lines = splitLines(
          p.summary || "클릭해서 장면을 작성해 줘",
          b.w - 60,
          Math.max(1, Math.min(4, Math.floor((b.h - 70) / 30))),
        );
        lines.forEach((line, j) => {
          markup += `<text x="${tx}" y="${b.y + 76 + j * 30}" fill="#6f6778" font-size="21">${esc(line)}</text>`;
        });
      }
      markup += `</g><polygon class="panel-frame" points="${pts}" fill="none" stroke="${state.settings.borderColor}" stroke-width="${border}" stroke-linejoin="round"/>`;
      if (selectedCut && !pick.on)
        markup += `<polygon points="${pts}" fill="none" stroke="#a884dc" stroke-width="6" stroke-linejoin="round" pointer-events="none"/>`;
      if (pick.on) {
        const ticked = pick.cuts.has(ci),
          r = Math.max(22, Math.min(34, Math.min(b.w, b.h) * 0.12));
        markup += `<g class="pick-mark" data-picked="${ticked}" pointer-events="none">${ticked ? `<polygon points="${pts}" fill="rgba(36,207,194,.16)" stroke="#24cfc2" stroke-width="8" stroke-linejoin="round"/>` : ""}<circle cx="${b.x + r + 10}" cy="${b.y + r + 10}" r="${r}" fill="${ticked ? "#24cfc2" : "rgba(20,18,26,.72)"}" stroke="#fff" stroke-width="3"/>${
          ticked ? `<path d="M${b.x + 10 + r * 0.55} ${b.y + 10 + r} l${r * 0.32} ${r * 0.32} l${r * 0.6} ${-r * 0.66}" fill="none" stroke="#14121a" stroke-width="${Math.max(4, r * 0.2)}" stroke-linecap="round" stroke-linejoin="round"/>` : ""
        }</g>`;
      }
      markup += "</g>";
    });
    // Transparent subject cutouts render above every frame; never clipped by the source panel.
    page().forEach((p, ci) => {
      if (!p.breakoutImage) return;
      const ir = breakoutRect(p.breakoutImage, boxes[ci], p);
      markup += `<image class="breakout-overlay" href="${shown(p.breakoutImage.image)}" x="${ir.x}" y="${ir.y}" width="${ir.w}" height="${ir.h}" preserveAspectRatio="none" pointer-events="none"/>`;
    });
    // Lettering sits above everything and is never clipped by its panel.
    const lettering = textGeometry();
    lettering.forEach((groupsOfPanel, ci) => {
      for (const geos of groupsOfPanel) markup += T.svgGroup(geos, ci, editMode === "text");
    });
    if (editMode === "text" && selectedText) {
      const g = lettering.flat(2).find((v) => v.id === selectedText);
      if (g) {
        const size = handleSize(),
          pad = 7;
        markup += `<g transform="translate(${g.cx} ${g.cy})${g.rot ? ` rotate(${g.rot})` : ""}"><rect class="text-select" x="${-g.hw - pad}" y="${-g.hh - pad}" width="${(g.hw + pad) * 2}" height="${(g.hh + pad) * 2}" rx="8"/><rect class="text-handle" data-text-handle="scale" x="${g.hw + pad - size / 2}" y="${g.hh + pad - size / 2}" width="${size}" height="${size}" rx="${size / 6}" aria-label="글자 크기 조절"/>${g.tail ? `<circle class="text-handle tail" data-text-handle="tail" cx="${g.tail[0]}" cy="${g.tail[1]}" r="${size / 2}" aria-label="꼬리 방향 조절"/>` : ""}</g>`;
      }
    }
    if (layout().mode === "free" && editMode === "layout") {
      const b = boxes[selected[1]];
      if (b) {
        const handles = [
          ["nw", b.x, b.y],
          ["n", b.x + b.w / 2, b.y],
          ["ne", b.x + b.w, b.y],
          ["e", b.x + b.w, b.y + b.h / 2],
          ["se", b.x + b.w, b.y + b.h],
          ["s", b.x + b.w / 2, b.y + b.h],
          ["sw", b.x, b.y + b.h],
          ["w", b.x, b.y + b.h / 2],
        ];
        const size = handleSize(),
          inside = (v, max) => Math.max(size / 2, Math.min(max - size / 2, v));
        for (const [edge, x, y] of handles)
          markup += `<rect class="free-handle edge-${edge}" data-free-handle="${edge}" data-cut="${selected[1]}" x="${inside(x, L.W) - size / 2}" y="${inside(y, L.H) - size / 2}" width="${size}" height="${size}" rx="${size / 6}" aria-label="${edge} 모서리·변 크기 조절" tabindex="0"/>`;
      }
    }
    if (snapGuides.length && drag?.type === "free")
      for (const guide of snapGuides) {
        if (guide.axis === "x")
          markup += `<line class="snap-guide" x1="${guide.value}" x2="${guide.value}" y1="0" y2="1400"/>`;
        else markup += `<line class="snap-guide" x1="0" x2="1000" y1="${guide.value}" y2="${guide.value}"/>`;
      }
    if (flow) {
      markup += '<g pointer-events="none">';
      boxes.forEach((b, i) => {
        const x = b.x + (state.settings.direction === "rtl" ? b.w - 23 : 23),
          y = b.y + 24;
        markup += `<circle cx="${x}" cy="${y}" r="17" fill="${i === selected[1] ? "#9b76d2" : "#343039"}"/><text x="${x}" y="${y + 6}" font-size="17" text-anchor="middle" fill="white" font-weight="700">${i + 1}</text>`;
      });
      markup += "</g>";
    }
    geo.handles.forEach((h, i) => {
      const vertical = h.axis === "x",
        x1 = vertical ? h.x : h.start,
        y1 = vertical ? h.start : h.y,
        x2 = vertical ? h.x : h.end,
        y2 = vertical ? h.end : h.y;
      markup += `<g class="handle ${vertical ? "" : "horizontal"}" data-handle="${i}" role="slider" tabindex="0" aria-label="${h.row + 1}행 ${vertical ? "컷 너비" : "높이"} 경계 조절" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round((vertical ? layout().rows[h.row].widths[h.col] : layout().rows[h.row].height) * 100)}"><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="transparent" stroke-width="18"/><line class="handle-line" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><rect class="handle-dot" x="${h.x - (vertical ? 5 : 22)}" y="${h.y - (vertical ? 22 : 5)}" width="${vertical ? 10 : 44}" height="${vertical ? 44 : 10}" rx="5"/></g>`;
    });
    // Typing in a prompt field changes nothing that is drawn: the page is built again only when it differs.
    if (markup !== drawnMarkup) $("page-svg").innerHTML = drawnMarkup = markup;
    const v = view(),
      box = [v.x, v.y, v.w, v.h].map((n) => Math.round(n)).join(" ");
    if ($("page-svg").getAttribute("viewBox") !== box) $("page-svg").setAttribute("viewBox", box);
    $("zoom-out").hidden = !(zoomed && editMode === "text" && !selectedText); // the editor has the same button while it is open
    sweepShown();
    $("page-name").textContent = `PAGE ${String(selected[0] + 1).padStart(2, "0")}`;
    $("layout-source").textContent = layout().source;
    $("layout-reason").textContent =
      layout().reason || "컷의 중요도와 내용에 맞춰 자유롭게 배치를 조절해 줘.";
    $("mode-view").classList.toggle("active", editMode === "view");
    $("mode-layout").classList.toggle("active", editMode === "layout");
    $("mode-image").classList.toggle("active", editMode === "image");
    $("mode-text").classList.toggle("active", editMode === "text");
    $("text-bar").hidden = editMode !== "text";
    queueFonts();
    if (!drag) $("page-svg").style.touchAction = editMode === "view" ? "pan-y" : "none";
    $("pane-cut-label").textContent = `컷 ${label()}`;
    const chosen = state.pages[selected[0]]?.[selected[1]];
    if (pick.on && pick.page !== selected[0]) pick = { on: true, page: selected[0], cuts: new Set() };
    $("cut-bar").classList.toggle("picking", pick.on);
    $("cut-bar-label").textContent = pick.on ? (pick.cuts.size ? `${pick.cuts.size}컷 고름` : "컷을 눌러서 골라") : `${label()} 컷`;
    $("cut-redraw").textContent = pick.on ? `↻ 고른 컷 다시 그리기${pick.cuts.size ? ` (${pick.cuts.size})` : ""}` : chosen?.image ? "↻ 다시 그리기" : "✦ 이 컷 그리기";
    $("cut-redraw").dataset.short = pick.on ? `↻ 다시 그리기${pick.cuts.size ? ` (${pick.cuts.size})` : ""}` : chosen?.image ? "↻ 다시" : "✦ 그리기";
    for (const id of ["cut-fix", "cut-sfx", "cut-pick", "cut-open"]) $(id).hidden = pick.on;
    for (const id of ["pick-fix", "pick-all", "pick-done"]) $(id).hidden = !pick.on;
    $("pick-fix").textContent = `✦ 같이 고치기${pick.cuts.size ? ` (${pick.cuts.size})` : ""}`;
    $("pick-all").textContent = pick.cuts.size === page().length ? "전부 풀기" : "이 페이지 전부";
    renderFixResult();
    $("free-layout").textContent = layout().mode === "free" ? "✓ 자유 배치 사용 중" : "✥ 자유 배치로 전환";
    $("free-layout").disabled = layout().mode === "free";
    $("canvas-help").textContent =
      editMode === "view"
        ? "보기: 컷을 눌러 선택 · 화면을 밀어 스크롤"
        : editMode === "text"
          ? "말풍선: 글자를 끌어 이동 · 보라색 네모로 크기 · 청록색 동그라미로 꼬리 방향"
          : editMode === "image"
          ? "이미지 이동: 컷 안의 그림을 끌어 위치 조정 · 확대는 ‘크기·테두리’ 탭이나 마우스 휠"
          : layout().mode === "free"
            ? "컷 편집: 컷 안을 끌어 이동 · 보라색 손잡이로 크기 조절"
            : "컷 편집: 경계선을 끌어 비율 조절 · 자유롭게 옮기려면 ‘자유 배치로 전환’";
  }
  function generationBody(pi = selected[0], ci = selected[1]) {
    const { image, breakoutImage, ...rest } = state.pages[pi][ci];
    const p = clone(rest),
      g = clone(state.globals);
    if (state.autoRatio) {
      const box = L.geometry(state.layouts[pi], state.settings).boxes[ci];
      [g.width, g.height] = L.resolution(box);
    }
    // A scene shares its seed, but only for a panel's first picture: drawing a panel again must give a new one.
    const scene = state.scenes.find((v) => v.id === p.scene) || null,
      body = { globals: g, panel: p, scene, coords: state.settings.useCoords, cameraFilter: state.settings.cameraFilter };
    if (g.seed === -1 && state.settings.sceneSeed && scene && !image) body.seed = scene.seed;
    return body;
  }
  /* The reference picture for a panel: the sheet of the first character in it who has one, otherwise the
     project's picture. NovelAI blends several character references into one face, so a panel gets one.
     A panel in which nobody has a sheet (props only, or people without one) must not get somebody's face:
     there a picture is sent for its drawing style alone, so that the panel still looks like the others. */
  /* V6.19: a character may have more sheets than the basic one. B.pickSheet finds the one that fits what the
     character wears or shows in this panel; with other clothes on and no sheet of them, the basic sheet lends
     its drawing style only. A sheet that shows someone as they are in the panel goes before a style-only one. */
  function panelReference(p) {
    const r = state.reference;
    if (!r.enabled) return null;
    const cast = state.globals.cast,
      people = (p?.actors || []).map((a) => cast.find((m) => m.id === a.id)).filter((c) => c?.kind === "character"),
      picks = (p?.actors || [])
        .map((a) => {
          const c = cast.find((m) => m.id === a.id),
            pick = c?.kind === "character" ? B.pickSheet(c, a, { outfitStyle: state.settings.outfitStyle }) : null;
          return pick && { image: pick.image, type: pick.styleOnly ? "style" : r.type === "style" ? "character" : r.type, name: c.name, sheet: pick.sheet?.name || "", ...(pick.styleOnly ? { styleOnly: true, otherClothes: true } : {}) };
        })
        .filter(Boolean),
      chosen = picks.find((v) => !v.styleOnly) || picks[0];
    if (chosen) return chosen;
    const keepStyle = state.settings.styleFromSheet;
    if (r.image) {
      if (!p || people.length || r.type === "style") return { image: r.image, type: r.type, name: "" };
      return keepStyle ? { image: r.image, type: "style", name: "", styleOnly: true } : null;
    }
    const lender = p && keepStyle ? cast.find((c) => c.kind === "character" && c.reference?.image) : null;
    return lender ? { image: lender.reference.image, type: "style", name: lender.name, styleOnly: true } : null;
  }
  /* Each picture is resized once per model family and reused for every panel. */
  const referencePayload = (p) => referenceData(panelReference(p));
  async function referenceData(pick) {
    const fit = B.MODELS[state.globals.model]?.referenceFit;
    if (!pick || !fit) return null;
    const key = `${fit}|${pick.image.length}|${pick.image.slice(-64)}`;
    if (!referenceCache.has(key)) {
      const im = await bitmap(pick.image),
        canvas = document.createElement("canvas"),
        ctx = canvas.getContext("2d");
      if (fit === "bucket") {
        // V4.5 expects one of three sizes; letterbox like NovelAI's own page does.
        const ratio = im.width / im.height,
          [cw, ch] = ratio < 0.8 ? [1024, 1536] : ratio > 1.25 ? [1536, 1024] : [1472, 1472],
          k = Math.min(cw / im.width, ch / im.height);
        canvas.width = cw;
        canvas.height = ch;
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(im, (cw - im.width * k) / 2, (ch - im.height * k) / 2, im.width * k, im.height * k);
      } else {
        const k = Math.min(1, 1536 / Math.max(im.width, im.height));
        canvas.width = Math.max(1, Math.round(im.width * k));
        canvas.height = Math.max(1, Math.round(im.height * k));
        ctx.drawImage(im, 0, 0, canvas.width, canvas.height);
      }
      referenceCache.set(key, canvas.toDataURL("image/png").split(",")[1]);
      if (referenceCache.size > 6) referenceCache.delete(referenceCache.keys().next().value);
    }
    return { base64: referenceCache.get(key), type: pick.type, strength: state.reference.strength };
  }
  async function renderPanelImage(pi, ci) {
    const body = generationBody(pi, ci);
    body.reference = await referencePayload(body.panel);
    const result = await B.generateImage(body),
      im = await bitmap(result.image);
    sharePicture(pi, ci, result.image, body);
    return safeImage({ ...result, width: im.width, height: im.height });
  }
  /* ---- reference sheets drawn here (V6.19) ---- */
  /* A picture as a sheet is kept: up to 1,536 px, on white (a transparent sheet would turn black), as JPEG to
     keep the project light. */
  async function sheetPicture(source) {
    const im = await bitmap(source),
      k = Math.min(1, 1536 / Math.max(im.width, im.height)),
      canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(im.width * k));
    canvas.height = Math.max(1, Math.round(im.height * k));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(im, 0, 0, canvas.width, canvas.height);
    const clean = safeImage({ image: canvas.toDataURL("image/jpeg", 0.92), width: canvas.width, height: canvas.height });
    return { image: clean.image, width: clean.width, height: clean.height };
  }
  /* The sheets still to draw, as [cast id, sheet id] (0 = the basic sheet), basic ones first since the others
     lean on them: characters with a look and no basic sheet, and outfit or body sheets with tags and no picture.
     The user's own tag sheets are never drawn here. */
  function missingSheets() {
    const people = state.globals.cast.filter((c) => c.kind === "character");
    return [
      ...people.filter((c) => !c.reference?.image && (c.look || c.outfit).trim()).map((c) => [c.id, 0]),
      ...people.flatMap((c) => (c.sheets || []).filter((v) => !v.image && v.tags.trim() && B.PLANNED_SLOTS.includes(v.slot)).map((v) => [c.id, v.id])),
    ];
  }
  /* One sheet, drawn by NovelAI from the cast entry. Another outfit or body state is drawn with the basic sheet
     as its character reference, so it is the same person; a basic sheet takes the project's reference picture,
     if there is one, for its drawing style only. */
  async function drawSheet(castId, sheetId = 0) {
    const c = state.globals.cast.find((m) => m.id === castId),
      body = B.sheetBody({ globals: state.globals, castId, sheetId }),
      r = state.reference;
    body.reference = await referenceData(sheetId && c.reference?.image ? { image: c.reference.image, type: "character" } : !sheetId && r.enabled && r.image ? { image: r.image, type: "style" } : null);
    const result = await B.generateImage(body),
      picture = { ...(await sheetPicture(result.image)), made: "ai" };
    if (sheetId) Object.assign(c.sheets.find((v) => v.id === sheetId), picture);
    else c.reference = picture;
  }
  const sheetLabel = ([castId, sheetId]) => {
    const c = state.globals.cast.find((m) => m.id === castId);
    return `${c?.name || ""} ${sheetId ? c?.sheets?.find((v) => v.id === sheetId)?.name || "추가 시트" : "기본 시트"}`;
  };
  /* Several sheets one after another, like a batch of panels: can be stopped, waits and tries again when the
     server is busy, one undo for all of it. */
  async function drawSheets(jobs, { ask = true } = {}) {
    if (busy || !jobs.length) return;
    if (!B.keys.get("novelai")) return openKeys("레퍼런스 시트를 그리려면 NovelAI 토큰이 필요해.");
    const basics = jobs.filter(([, sid]) => !sid).length;
    if (ask && !confirm(`레퍼런스 시트 ${jobs.length}장을 NovelAI로 그릴까?${jobs.length > 1 ? ` (기본 ${basics}장, 옷·몸 상태 ${jobs.length - basics}장)` : ` (${sheetLabel(jobs[0]).trim()})`}\n한 장에 컷 한 장만큼 들어. 설정에 따라 Anlas가 들 수 있어.\n‘취소’를 눌러도 나중에 ‘✦ 빈 시트 그리기’나 시트마다 있는 ‘✦ 그리기’로 그릴 수 있어.`)) return;
    batch = { stop: false };
    const pause = async (ms) => {
      for (let t = 0; t < ms && !batch.stop; t += 250) await sleep(250);
    };
    let done = 0,
      failure = null;
    const anlasBefore = await refreshAnlas();
    remember();
    setBusy(true, `시트 그리는 중 0/${jobs.length}`);
    $("stop-batch").hidden = false;
    try {
      for (const job of jobs) {
        if (batch.stop) break;
        for (let attempt = 0; ; attempt++) {
          $("busy-label").textContent = `시트 그리는 중 ${done + 1}/${jobs.length} · ${sheetLabel(job)}`;
          try {
            await drawSheet(...job);
            break;
          } catch (e) {
            if (!e.retryable || attempt >= 4 || batch.stop) throw e;
            const wait = (window.MangaStudioTest?.retryWait ?? 15) * (attempt + 1);
            $("busy-label").textContent = `잠시 쉬는 중 (${wait}초 뒤 다시 시도) · ${done}/${jobs.length} 완료`;
            await pause(wait * 1000);
            if (batch.stop) throw e;
          }
        }
        done++;
        renderCast();
        persist();
        if (done < jobs.length) await pause(900);
      }
    } catch (e) {
      failure = e;
    } finally {
      batch = null;
      $("stop-batch").hidden = true;
      if (!done) undoStack.pop();
      setBusy(false);
      referenceCache.clear();
      renderCast();
      refresh();
      if (done) changed();
      const anlasAfter = await refreshAnlas(),
        spent = anlasBefore != null && anlasAfter != null ? anlasBefore - anlasAfter : null,
        summary = `시트 ${done}/${jobs.length}장을 그렸어.${spent == null ? "" : spent > 0 ? ` Anlas ${spent.toLocaleString()} 사용.` : " Anlas는 안 들었어."}`;
      toast(failure ? `${summary} 멈춘 이유: ${failure.message}` : `${summary}${done ? " 별로면 시트의 ‘✦ 다시 그리기’를 눌러 줘." : ""}`, !!failure);
    }
  }
  /* The same text the app sends to NovelAI, split the way NovelAI's own screen has it. */
  /* A fresh panel: the first two characters are in it, and it stays in the scene of the selected panel. */
  function newPanel() {
    return { ...emptyPanel(), actors: defaultActors(state.globals.cast), scene: state.pages[selected[0]]?.[selected[1]]?.scene || 0 };
  }
  function promptParts() {
    const c = B.composePrompt(generationBody());
    return { base: c.scene, characters: c.characters, negative: c.negative, warnings: c.warnings };
  }
  function storyPreparationText() {
    const story = state.story.trim(),
      g = state.globals;
    return `제작 설정: 정확히 ${state.planPages}페이지, 페이지당 ${state.planMinCuts}~${state.planMaxCuts}컷. 별도의 장면 목록을 끝없이 나열하지 마.\n\n너는 Manga Tag Studio에 넣을 만화 스토리를 정리하는 편집자야. 다음 자료를 바탕으로 원본 스토리의 사건·순서·감정·인물 정체성을 유지한 채, 만화 컷 분할 AI가 행동의 주체와 대상을 헷갈리지 않는 한국어 스토리로 다시 작성해 줘.

규칙:
1. 아래 등장인물 목록의 각 인물을 외형 설정과 원문에 근거해 대응시키고 끝까지 동일 인물로 취급해. 이름 대응이 불확실하면 추측하지 말고 확인 필요로 표시해.
2. 각 사건에서 누가 행동하고 누구에게 행동하며 누가 어떤 반응을 하는지 이름으로 명시해. 특히 잠든 인물·접근하는 인물·행동의 대상은 뒤바꾸지 마.
3. 원문에서 실제로 역할이나 행동이 바뀌는 경우는 그대로 반영해. 역할을 영구 잠금하지 마.
4. 불명확한 대명사를 풀어 쓰고, 인물의 현재 상태·시선·자세·행동이 다음 장면으로 자연스럽게 이어지도록 정리해.
5. 원문에 없는 행동·감정·의상·사건을 지어내지 마. 좌/우/중앙 화면 위치도 원문에서 필수일 때만 적어.
6. 지정된 ${state.planPages}페이지 및 페이지당 ${state.planMinCuts}~${state.planMaxCuts}컷으로 정확히 나누고 장면 번호 대신 페이지/컷 번호만 사용해. 원문에 없는 사건을 분량 채우기로 만들지 마.
7. 베이스 그림체 태그를 사건·캐릭터 행동으로 오인하지 마.

출력 순서:
A. 등장인물 대응표(이름 및 구별 요소, 불확실하면 확인 필요)
B. 페이지 1부터 ${state.planPages}까지 페이지/컷별 행동 관계(행동 주체 → 행동 대상 → 반응, 다음 컷까지 유지할 상태). 각 페이지는 ${state.planMinCuts}~${state.planMaxCuts}컷만.
C. [Manga Tag Studio에 붙여넣을 최종 스토리] - 페이지와 컷 번호를 포함한 완성된 한국어 스토리만 이 섹션에 작성
D. 원문의 모호한 부분이 있으면 확인 질문. 없으면 '없음'.

[등장인물 고정 외형 - 인물 식별 참고]
${g.cast.map((c) => `${c.name}: ${c.look.trim() || "(외형 미설정: 원문만 참고하고 모르면 질문해)"}`).join("\n") || "(등장인물 미설정: 원문만 참고해)"}

[원본 스토리]
${story}`;
  }
  async function copyText(text, success) {
    if (!text.trim()) return toast("복사할 프롬프트가 비어 있어. 등장 여부와 태그를 확인해 줘.", true);
    try {
      await navigator.clipboard.writeText(text);
      toast(success);
    } catch {
      toast("자동 복사가 허용되지 않았어. 아래 미리보기 텍스트를 선택해서 복사해 줘.", true);
    }
  }
  /* ---- 기본으로 보기 / 나눠서 보기 ----
     나눠서 보기: one field per part of the prompt (the editor's own model). 기본으로 보기: what NovelAI's own page
     shows, one box for the whole picture and one per character, holding the text that is really sent. A box
     rewritten there is kept with the panel (panel.custom) and sent as written until it is given back (↺).
     The choice of view belongs to this browser, not to the project. */
  let promptView = "split",
    simpleSig = "";
  try {
    if (localStorage.getItem("manga-studio:prompt-view") === "simple") promptView = "simple";
  } catch {}
  function setPromptView(view) {
    promptView = view === "simple" ? "simple" : "split";
    try {
      localStorage.setItem("manga-studio:prompt-view", promptView);
    } catch {}
    renderPromptView();
  }
  const customMark = (id) => `<span class="custom-mark">직접 고침</span><button class="btn tiny subtle" type="button" data-simple-reset="${id}">↺ 자동으로</button>`;
  function renderPromptView(composed) {
    const simple = promptView === "simple";
    $("prompt-simple").hidden = !simple;
    $("prompt-split").hidden = simple;
    for (const [id, on] of [["view-simple", simple], ["view-split", !simple]]) {
      $(id).setAttribute("aria-pressed", String(on));
      $(id).classList.toggle("active", on);
    }
    if (!simple) return;
    const c = composed || B.composePrompt(generationBody()),
      focused = document.activeElement;
    if (focused !== $("simple-scene")) $("simple-scene").value = c.scene;
    $("simple-scene-mark").hidden = $("simple-scene-reset").hidden = !c.customScene;
    // while a character's box is being typed in, the list is left alone
    if (focused?.dataset?.simpleCharacter) {
      for (const ch of c.characters) {
        const head = document.querySelector(`[data-simple-head="${ch.id}"]`);
        if (head) head.innerHTML = ch.custom ? customMark(ch.id) : "";
      }
      return;
    }
    const sig = JSON.stringify(c.characters.map((ch) => [ch.id, ch.name, ch.caption, !!ch.custom, ch.negative]));
    if (sig === simpleSig && $("simple-characters").childElementCount) return;
    simpleSig = sig;
    $("simple-characters").innerHTML = c.characters.length
      ? c.characters
          .map(
            (ch) =>
              `<label class="field-label" for="simple-character-${ch.id}"><span class="char-dot" style="background:${castColor(ch.id)}"></span> ${esc(ch.name)} <span class="muted">이 인물만</span> <span data-simple-head="${ch.id}">${ch.custom ? customMark(ch.id) : ""}</span></label><textarea id="simple-character-${ch.id}" data-simple-character="${ch.id}" class="field simple-prompt" spellcheck="false">${esc(ch.caption)}</textarea>${
                ch.negative ? `<p class="hint">이 인물의 네거티브: <code>${esc(ch.negative)}</code></p>` : ""
              }`,
          )
          .join("")
      : `<p class="hint">이 컷에는 프롬프트를 따로 보내는 등장인물이 없어. (소품은 기본 프롬프트에 들어가.)</p>`;
  }
  /* A box typed in: kept as written unless it says what the automatic text says (or nothing). */
  function setCustom(key, id, value) {
    const p = panel(),
      c = B.composePrompt(generationBody()),
      auto = key === "scene" ? c.autoScene : c.characters.find((ch) => ch.id === id)?.autoCaption ?? "",
      text = value.trim(),
      custom = p.custom || {};
    if (key === "scene") text && text !== auto ? (custom.scene = text) : delete custom.scene;
    else {
      custom.characters ||= {};
      text && text !== auto ? (custom.characters[id] = text) : delete custom.characters[id];
      if (!Object.keys(custom.characters).length) delete custom.characters;
    }
    Object.keys(custom).length ? (p.custom = custom) : delete p.custom;
    changed();
  }
  function renderPrompt() {
    renderPromptView();
    const parts = promptParts();
    for (const key of ["base", "negative"]) {
      $("preview-" + key).textContent = parts[key] || "(비어 있음)";
      document.querySelector(`[data-copy-part="${key}"]`).disabled = !parts[key];
    }
    const alerts = parts.warnings.length;
    $("debug-count").hidden = !alerts;
    $("debug-count").textContent = alerts ? `알림 ${alerts}` : "";
    $("preview-characters").innerHTML = parts.characters.length
      ? parts.characters
          .map(
            (c, i) =>
              `<div class="prompt-item"><div class="row between"><strong>Character ${i + 1} · ${esc(c.name)}</strong><button data-copy-character="${i}" class="btn small subtle" type="button">복사</button></div><pre class="prompt-preview" tabindex="0">${esc(c.caption)}</pre>${c.negative ? `<p class="hint">이 인물의 Undesired Content: ${esc(c.negative)}</p>` : ""}</div>`,
          )
          .join("")
      : `<p class="hint">이 컷에는 따로 그릴 인물이 없어.</p>`;
    const g = generationBody().globals;
    $("resolution-label").textContent =
      `${g.width} × ${g.height} · ${state.autoRatio ? "컷 비율 자동" : "직접 설정"}`;
    // V6.19: which reference picture this panel is drawn with, and why
    const ref = B.MODELS[state.globals.model]?.referenceFit ? panelReference(panel()) : null;
    $("reference-used").hidden = !ref;
    $("reference-used").textContent = ref
      ? `레퍼런스: ${ref.name ? `${ref.name} · ${ref.sheet ? `‘${ref.sheet}’ 시트` : "기본 시트"}` : "프로젝트 레퍼런스"}${ref.otherClothes ? " (옷이 달라서 그림체만)" : ref.styleOnly || ref.type === "style" ? " (그림체만)" : ""}`
      : "";
  }
  function renderSizeControls() {
    const b = L.geometry(layout(), state.settings).boxes[selected[1]],
      free = layout().mode === "free";
    $("row-layout-controls").hidden = free;
    $("free-layout-controls").hidden = !free;
    $("free-snap").checked = state.settings.snapEnabled;
    $("snap-distance").value = state.settings.snapDistance;
    if (free) {
      const rect = layout().rects[selected[1]];
      for (const key of ["x", "y", "w", "h"]) $("free-" + key).value = Math.round(rect[key]);
      for (const edge of ["top", "bottom", "left", "right"])
        $("slant-" + edge).value = Math.round(rect.slants?.[edge] || 0);
      return;
    }
    const r = layout().rows[b.row];
    $("panel-width").value = (r.widths[b.col] * 100).toFixed(1);
    $("panel-width").disabled = r.panels.length === 1;
    $("panel-height").value = (r.height * 100).toFixed(1);
    $("panel-height").disabled = layout().rows.length === 1;
    $("row-slant").value = r.slant;
    $("row-slant").disabled = r.panels.length === 1;
    $("isolate-panel").disabled = r.panels.length === 1;
    $("join-row").disabled =
      !layout().rows[b.row + 1] || r.panels.length + layout().rows[b.row + 1].panels.length > 4;
  }
  function renderEditor() {
    const p = panel();
    $("selected-title").textContent = label() + " 컷";
    document.querySelectorAll("[data-panel]").forEach((el) => {
      const value = p[el.dataset.panel];
      if (el.type === "checkbox") el.checked = value !== false;
      else el.value = value ?? "";
    });
    renderActors();
    renderScene();
    $("importance-value").textContent = `${p.importance} / 5`;
    $("panel-border").value = p.border ?? "";
    $("borderless").checked = p.border === 0;
    for (const key of ["scale", "x", "y"])
      $("breakout-" + key).value =
        p["breakout" + key.charAt(0).toUpperCase() + key.slice(1)] ?? (key === "scale" ? 1 : 0);
    $("remove-breakout").disabled = !p.breakoutImage;
    $("breakout-status").textContent = p.breakoutImage
      ? "✓ 투명 돌출 레이어 등록됨 · 컷 바깥으로 보이고 PNG에도 포함돼."
      : "돌출 이미지 없음 · 투명 PNG/WebP를 넣어 줘. 페이지 캔버스 밖은 출력 시 잘려.";
    $("image-zoom").value = p.imageZoom ?? 1;
    $("zoom-value").textContent = `${Math.round((p.imageZoom ?? 1) * 100)}%`;
    renderSizeControls();
    renderPrompt();
    $("result").hidden = !p.image;
    if (p.image) {
      if ($("generated-image").getAttribute("src") !== shown(p.image.image)) $("generated-image").src = shown(p.image.image);
      $("seed-label").textContent = p.image.seed == null ? "직접 넣은 이미지" : `Seed ${p.image.seed}`;
    } else $("generated-image").removeAttribute("src");
    $("delete-panel").disabled = busy || (state.pages.length === 1 && page().length === 1);
  }
  /* ---- cast, actors and scenes ---- */
  const CAST_COLORS = ["#b79cf5", "#24cfc2", "#f5a25d", "#f27ea9", "#8fd16a", "#6fb3f2", "#e6d15a", "#c48ad9", "#f08f7a", "#7fd6b3", "#a7b0c0", "#d9a86c"];
  const castColor = (id) => CAST_COLORS[Math.max(0, state.globals.cast.findIndex((c) => c.id === id)) % CAST_COLORS.length];
  function renderCast() {
    const cast = state.globals.cast;
    $("cast-count").textContent = `${cast.length}/${B.MAX_CAST}`;
    if (state.writer) renderWriter(false);
    $("cast-add").disabled = busy || cast.length >= B.MAX_CAST;
    $("cast-sheets").hidden = !missingSheets().length;
    $("cast-list").innerHTML = cast.length
      ? cast
          .map(
            (c) => `<div class="cast-item" data-cast="${c.id}">
  <div class="cast-row"><span class="char-dot" style="background:${castColor(c.id)}"></span><input data-cast-field="name" value="${esc(c.name)}" maxlength="40" aria-label="등장인물 이름"><select data-cast-field="kind" aria-label="종류"><option value="character"${c.kind === "character" ? " selected" : ""}>인물·생물</option><option value="prop"${c.kind === "prop" ? " selected" : ""}>소품</option></select><button class="icon-btn delete" data-cast-remove type="button" title="삭제" aria-label="${esc(c.name)} 삭제">×</button></div>
  <label class="mini-label">${c.kind === "prop" ? "생김새" : "고정 외형 · 안 바뀌는 몸과 색"}<textarea data-cast-field="look" class="field" spellcheck="false" placeholder="${c.kind === "prop" ? "old silver camera" : "octopus monster, red skin, yellow eyes"}">${esc(c.look)}</textarea></label>${
    c.kind === "character" ? `
  <label class="mini-label">외모 네거티브 · 이 인물에게 안 그릴 것 <span class="muted">그림에만 써</span><textarea data-cast-field="negative" class="field cast-negative" rows="1" spellcheck="false" placeholder="human ears, hair, glasses">${esc(c.negative || "")}</textarea></label>
  <label class="mini-label">기본 차림 · 평소 입는 옷<input data-cast-field="outfit" value="${esc(c.outfit)}" spellcheck="false" placeholder="dark jacket, blue jeans (없으면 비워 둬)"></label>
  <label class="mini-label">성격 · 말투 <span class="muted">소설 쓰기에 써</span><textarea data-cast-field="personality" class="field cast-nature" rows="2" placeholder="예: 착하지만 지독한 장난꾸러기. 반말, 바다 말장난을 좋아함. 화나면 짓궂은 장난으로 갚음">${esc(c.personality || "")}</textarea></label>
  <label class="mini-label">관계 <span class="muted">적은 것만 써. 비워 두면 AI가 관계를 지어내지 않아</span><textarea data-cast-field="relation" class="field cast-nature" rows="2" placeholder="예: 주인공과 같은 마을에서 자란 사이. 상인에게는 단골손님">${esc(c.relation || "")}</textarea></label>
  <div class="cast-sheets">
  <div class="cast-sheet">${c.reference ? `<img data-cast-sheet-img="${c.id}" alt="${esc(c.name)} 레퍼런스 시트">` : `<span class="sheet-empty" aria-hidden="true">기본</span>`}<div class="cast-sheet-body"><span class="tiny muted">기본 시트${c.reference?.made === "ai" ? " · AI가 그림" : ""}</span><div class="cast-sheet-actions"><button class="btn small subtle" data-cast-sheet-draw type="button" title="고정 외형과 기본 차림으로 NovelAI가 그려">${c.reference ? "✦ 다시 그리기" : "✦ 그리기"}</button><button class="btn small subtle" data-cast-sheet-upload type="button">${c.reference ? "레퍼런스 시트 바꾸기" : "＋ 레퍼런스 시트"}</button>${c.reference ? `<button class="btn small subtle" data-cast-sheet-remove type="button">빼기</button>` : ""}</div></div></div>${(c.sheets || [])
    .map(
      (v) => `
  <div class="cast-sheet extra" data-sheet="${v.id}">${v.image ? `<img data-sheet-img="${c.id}:${v.id}" alt="${esc(c.name)} ${esc(v.name)} 시트">` : `<span class="sheet-empty" aria-hidden="true">없음</span>`}<div class="cast-sheet-body">
    <div class="cast-sheet-row"><input data-sheet-field="name" value="${esc(v.name)}" maxlength="30" placeholder="이름 (축구복)" aria-label="시트 이름"><select data-sheet-field="slot" aria-label="이 시트를 쓰는 때">${[["tag", "태그가 있으면"], ["outfit", "이 옷일 때"], ["body", "이 몸 상태일 때"]].map(([k, t]) => `<option value="${k}"${v.slot === k ? " selected" : ""}>${t}</option>`).join("")}</select></div>
    <input data-sheet-field="tags" value="${esc(v.tags)}" maxlength="300" spellcheck="false" placeholder="${v.slot === "tag" ? "컷에 있으면 쓸 태그 (tail, wings)" : v.slot === "body" ? "몸 상태 태그 (bandaged arm)" : "옷 태그 (blue soccer uniform)"}" aria-label="쓰는 때 태그">
    <div class="cast-sheet-actions">${v.slot === "tag" ? "" : `<button class="btn small subtle" data-sheet-draw type="button" title="기본 시트를 레퍼런스로 넣고 이 태그로 NovelAI가 그려">${v.image ? "✦ 다시 그리기" : "✦ 그리기"}</button>`}<button class="btn small subtle" data-sheet-upload type="button">${v.image ? "내 그림으로 바꾸기" : "＋ 내 그림"}</button><button class="btn small subtle" data-sheet-remove type="button" aria-label="${esc(v.name || "추가 시트")} 지우기">지우기</button></div>
  </div></div>`,
    )
    .join("")}
  ${(c.sheets || []).length < B.MAX_SHEETS ? `<button class="btn small subtle" data-sheet-add type="button">＋ 추가 시트</button>` : ""}
  </div>` : ""
  }${
    cast.length > 1
      ? `
  <select data-cast-merge class="cast-merge" aria-label="${esc(c.name)}을(를) 다른 등장인물과 합치기"><option value="">같은 인물이 또 있으면 합치기…</option>${cast
    .filter((m) => m.id !== c.id)
    .map((m) => `<option value="${m.id}">‘${esc(m.name)}’(으)로 합치기</option>`)
    .join("")}</select>`
      : ""
  }
</div>`,
          )
          .join("")
      : `<p class="hint">등장인물이 없어. ‘＋ 등장인물 추가’로 넣거나 ‘✦ 소설에서 뽑기’를 눌러 줘. 비워 두면 컷 나누기 AI가 채워.</p>`;
    // Sheets are set after the list is drawn, so the pictures never pass through the HTML text.
    for (const img of $("cast-list").querySelectorAll("[data-cast-sheet-img]")) {
      const c = cast.find((m) => m.id === Number(img.dataset.castSheetImg));
      if (c?.reference) img.src = shown(c.reference.image);
    }
    for (const img of $("cast-list").querySelectorAll("[data-sheet-img]")) {
      const [cid, sid] = img.dataset.sheetImg.split(":").map(Number),
        v = cast.find((m) => m.id === cid)?.sheets?.find((o) => o.id === sid);
      if (v?.image) img.src = shown(v.image);
    }
  }
  function renderActors() {
    const p = panel(),
      cast = state.globals.cast;
    $("actor-list").innerHTML = cast.length
      ? cast
          .map((c) => {
            const a = p.actors.find((v) => v.id === c.id);
            return `<div class="actor-item${a ? " on" : ""}" data-actor="${c.id}">
  <label class="check"><input type="checkbox" data-actor-field="on"${a ? " checked" : ""}><span class="char-dot" style="background:${castColor(c.id)}"></span> <span>${esc(c.name)}${c.kind === "prop" ? ' <span class="muted">소품</span>' : ""}</span></label>${
    a
      ? `
  <label class="mini-label">${c.kind === "prop" ? "이 컷에서의 모습" : "표정·동작 · 이 컷에서만"}<textarea data-actor-field="tags" class="field" spellcheck="false" placeholder="${c.kind === "prop" ? "비워도 돼" : "표정, 동작 순서로 (예: sad, teary eyes, running)"}">${esc(a.tags)}</textarea></label>
  <div class="state-box" data-state-box>${stateRows(c, a)}</div>${
    c.kind === "character"
      ? `
  <label class="mini-label side-label">서는 쪽<select data-actor-field="side">${[["auto", "자동"], ["left", "왼쪽"], ["center", "가운데"], ["right", "오른쪽"]].map(([v, t]) => `<option value="${v}"${a.side === v ? " selected" : ""}>${t}</option>`).join("")}</select></label>`
      : ""
  }`
      : ""
  }
</div>`;
          })
          .join("")
      : `<p class="hint">이야기 화면의 ‘등장인물’에 먼저 추가해 줘.</p>`;
  }
  /* The same cast member in the nearest earlier panel, with that panel's scene. */
  function previousActor(id, pi = selected[0], ci = selected[1]) {
    for (let a = pi; a >= 0; a--)
      for (let b = a === pi ? ci - 1 : state.pages[a].length - 1; b >= 0; b--) {
        const found = state.pages[a][b].actors.find((v) => v.id === id);
        if (found) return { actor: found, scene: state.pages[a][b].scene, at: [a, b] };
      }
    return null;
  }
  const sameState = (x, y) => B.splitTags(x).map(B.tagKey).join("|") === B.splitTags(y).map(B.tagKey).join("|");
  /* start / keep / change for every state of an actor, and what ended, compared with the panel before. */
  function stateFlow(actor, earlier) {
    const before = earlier?.actor.states.filter((v) => v.tags.trim()) || [];
    return {
      rows: actor.states.map((v) => {
        const old = before.find((o) => o.slot === v.slot);
        return !v.tags.trim() ? "" : !old ? "start" : sameState(old.tags, v.tags) ? "keep" : "change";
      }),
      ended: before.filter((o) => !actor.states.some((v) => v.slot === o.slot && v.tags.trim())),
    };
  }
  const FLOW_NAMES = { start: "시작", keep: "유지", change: "변경", "": "" };
  function stateRows(c, a) {
    const flow = stateFlow(a, previousActor(c.id)),
      used = a.states.map((v) => v.slot);
    return (
      a.states
        .map(
          (v, i) => `<div class="state-row" data-state="${i}"><select data-state-field="slot" aria-label="상태 종류">${B.STATE_SLOTS.filter((slot) => slot === v.slot || !used.includes(slot))
            .map((slot) => `<option value="${slot}"${slot === v.slot ? " selected" : ""}>${B.SLOT_NAMES[slot]}</option>`)
            .join(
              "",
            )}</select><input data-state-field="tags" value="${esc(v.tags)}" spellcheck="false" aria-label="${B.SLOT_NAMES[v.slot]} 상태 태그" placeholder="${{ outfit: "옷 전체: white swimsuit", added: "덧입은 것: straw hat", removed: "벗은 것: jacket", held: "red umbrella", body: "wet, wet hair", face: "open mouth", posture: "sitting", other: "…" }[v.slot]}"><span class="state-badge ${flow.rows[i]}" data-state-badge>${FLOW_NAMES[flow.rows[i]]}</span><button class="icon-btn delete" data-state-remove type="button" title="이 컷에서 빼기" aria-label="${B.SLOT_NAMES[v.slot]} 상태 빼기">×</button></div>`,
        )
        .join("") +
      `<div class="state-ended" data-state-ended>${endedMarkup(flow.ended)}</div>` +
      (a.states.length < B.STATE_SLOTS.length ? `<button class="btn small subtle" data-state-add type="button">＋ 이어지는 상태</button>` : "")
    );
  }
  const endedMarkup = (ended) =>
    ended.length
      ? `<span class="muted">이 컷에서 끝남:</span> ${ended.map((o) => `<button class="state-chip" data-state-resume="${o.slot}" type="button" title="눌러서 이 컷에도 이어 가기">${B.SLOT_NAMES[o.slot]} · ${esc(o.tags)} ↩</button>`).join(" ")}`
      : "";
  function renderScene() {
    const p = panel(),
      scene = state.scenes.find((v) => v.id === p.scene);
    $("panel-scene").innerHTML =
      `<option value="0">장면 없음</option>` +
      state.scenes.map((v, i) => `<option value="${v.id}">${i + 1}. ${esc(v.name)}</option>`).join("") +
      (state.scenes.length < B.MAX_SCENES ? `<option value="new">＋ 새 장면 만들기</option>` : "");
    $("panel-scene").value = String(scene ? scene.id : 0);
    $("scene-name-wrap").hidden = $("scene-tags-wrap").hidden = !scene;
    if (scene) {
      if ($("scene-name").value !== scene.name) $("scene-name").value = scene.name;
      if ($("scene-tags").value !== scene.tags) $("scene-tags").value = scene.tags;
    }
  }
  /* Every panel after the selected one, in reading order. */
  function panelsAfter() {
    const out = [];
    state.pages.forEach((panels, pi) => panels.forEach((p, ci) => (pi > selected[0] || (pi === selected[0] && ci > selected[1])) && out.push(p)));
    return out;
  }
  /* ---- prompt inspector: what is really sent for a panel, where each tag came from, what was left out ---- */
  function inspect(pi = selected[0], ci = selected[1]) {
    return B.inspectPrompt(generationBody(pi, ci));
  }
  /* The story of one cast member's states, panel by panel. */
  function stateTimeline(id) {
    const out = [];
    let earlier = null;
    state.pages.forEach((panels, pi) =>
      panels.forEach((p, ci) => {
        const a = p.actors.find((v) => v.id === id);
        if (!a) return;
        const flow = stateFlow(a, earlier),
          items = [
            ...a.states.map((v, i) => (v.tags.trim() ? `<span class="state-badge ${flow.rows[i]}">${FLOW_NAMES[flow.rows[i]]}</span> ${B.SLOT_NAMES[v.slot]}: ${esc(v.tags)}` : "")),
            ...flow.ended.map((o) => `<span class="state-badge end">끝</span> ${B.SLOT_NAMES[o.slot]}: <s>${esc(o.tags)}</s>`),
          ].filter(Boolean);
        out.push({ pi, ci, html: items.join("<br>") || `<span class="muted">상태 없음</span>` });
        earlier = { actor: a, scene: p.scene };
      }),
    );
    return out;
  }
  function renderDebug() {
    const [pi, ci] = selected,
      p = panel(),
      info = inspect(),
      here = `${pi + 1}-${ci + 1}`,
      table = (head, rows) => `<table class="debug-table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    $("debug-title").textContent = `${label()} 컷 프롬프트 살펴보기`;
    // Every panel of the project that has something to look at.
    const all = [];
    state.pages.forEach((panels, a) =>
      panels.forEach((_, b) => {
        const count = inspect(a, b).warnings.length;
        if (count) all.push(`<button class="state-chip" data-debug-go="${a},${b}" type="button">${a + 1}-${b + 1} 컷 · ${count}</button>`);
      }),
    );
    const notes = state.planInfo.notes,
      mine = notes.filter((n) => n.startsWith(here + " "));
    let raw = "";
    if (p.raw) {
      try {
        raw = JSON.stringify(JSON.parse(p.raw), null, 2);
      } catch {
        raw = p.raw; // cut off at the size limit: show it as it is
      }
    }
    $("debug-body").innerHTML = `
<section data-debug="warnings"><h3>알림 ${info.warnings.length ? `<span class="debug-count">${info.warnings.length}</span>` : ""}</h3>${
      info.error ? `<p class="debug-warning">${esc(info.error)}</p>` : ""
    }${info.warnings.length ? `<ul class="debug-list">${info.warnings.map((w) => `<li class="debug-warning">${esc(w)}</li>`).join("")}</ul>` : `<p class="hint">서로 부딪히는 태그는 못 찾았어.</p>`}
${all.length ? `<p class="hint">알림이 있는 컷: ${all.join(" ")}</p>` : `<p class="hint">다른 컷에도 알림이 없어.</p>`}</section>
<section data-debug="final"><h3>실제로 보내는 프롬프트</h3>
${p.custom ? `<p class="debug-warning" data-debug="custom">이 컷은 ‘기본으로 보기’에서 직접 고친 칸(${[p.custom.scene ? "기본 프롬프트" : "", ...Object.keys(p.custom.characters || {}).map((id) => state.globals.cast.find((c) => c.id === Number(id))?.name || `#${id}`)].filter(Boolean).join(", ")})을 고친 글 그대로 보내. 아래 태그 표는 자동으로 만든 내용이라 다를 수 있어.</p>` : ""}
<h4>장면 (Base Prompt)</h4><pre class="prompt-preview" data-debug-text="scene">${esc(info.input || info.scene)}</pre>
${table(["태그", "어디서 왔나"], [...info.sceneParts.map((t) => [esc(t.tag), esc(t.source)]), ...info.extras.map((t) => [esc(t.tag), esc(t.source)])])}
${info.characters
  .map(
    (c, i) => `<h4>인물 ${i + 1} · ${esc(c.name)}${info.useCoords ? ` <span class="muted">위치 ${c.center.x < 0.5 ? "왼쪽" : c.center.x > 0.5 ? "오른쪽" : "가운데"}</span>` : ""}</h4><pre class="prompt-preview" data-debug-text="character">${esc(c.caption)}</pre>
${table(["태그", "어디서 왔나"], c.parts.map((t) => [esc(t.tag), esc(t.source)]))}${
      c.negative
        ? `<p class="hint">이 인물에게만 보내는 네거티브: <code data-debug-text="negative">${esc(c.negative)}</code></p>${table(["네거티브 태그", "어디서 왔나"], (c.negativeParts || []).map((t) => [esc(t.tag), esc(t.source)]))}`
        : ""
    }`,
  )
  .join("")}
${info.characters.length ? "" : `<p class="hint">이 컷에는 따로 그릴 인물이 없어.</p>`}
<h4>뺀 태그 <span class="muted">${info.dropped.length}개</span></h4>
${info.dropped.length ? table(["태그", "누구 · 어디서", "왜 뺐나"], info.dropped.map((d) => [esc(d.tag), esc(`${d.owner} · ${d.source}`), esc(d.reason)])) : `<p class="hint">뺀 태그가 없어.</p>`}
<details class="compact-detail"><summary>네거티브 (Undesired Content)</summary><pre class="prompt-preview">${esc(info.negativePrompt || "(비어 있음)")}</pre></details></section>
<section data-debug="states"><h3>상태 흐름</h3>${
      p.actors.length
        ? p.actors
            .map((a) => {
              const c = state.globals.cast.find((m) => m.id === a.id);
              return `<h4>${esc(c?.name || "")}</h4>${table(["컷", "이어지는 상태"], stateTimeline(a.id).map((r) => [`<button class="state-chip${r.pi === pi && r.ci === ci ? " current" : ""}" data-debug-go="${r.pi},${r.ci}" type="button">${r.pi + 1}-${r.ci + 1}</button>`, r.html]))}`;
            })
            .join("")
        : `<p class="hint">이 컷에는 등장인물이 없어.</p>`
    }</section>
${
      p.fix
        ? `<section data-debug="fix"><h3>✦ AI로 고친 기록</h3><p class="hint">${esc([p.fix.model, p.fix.at ? new Date(p.fix.at).toLocaleString("ko-KR") : "", p.fix.sawPicture ? "그림을 보고 고침" : "그림 없이 고침"].filter(Boolean).join(" · "))}</p>${
            p.fix.request ? `<p>요청: ${esc(p.fix.request)}</p>` : `<p class="hint">요청 없이 그림만 보고 고쳤어.</p>`
          }${p.fix.note ? `<p>${esc(p.fix.note)}</p>` : ""}${p.fix.advice ? `<p class="fix-advice"><b>직접 고칠 것</b> ${esc(p.fix.advice)}</p>` : ""}${table(["무엇", "전", "후"], p.fix.changes.map((c) => [esc(c.label), esc(c.before || "(없음)"), esc(c.after || "(뺌)")]))}</section>`
        : ""
    }
<section data-debug="raw"><h3>컷 나누기 AI가 쓴 원본</h3>${
      mine.length ? `<p class="hint">이 컷에서 사이트가 바로잡은 것:</p><ul class="debug-list">${mine.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""
    }${raw ? `<div class="row between"><button class="btn small subtle" type="button" data-copy-raw>전체 복사</button></div><pre class="prompt-preview debug-raw">${esc(raw)}</pre>` : `<p class="hint">원본이 없어. 직접 만든 컷이거나 V6.3 이전에 나눈 컷이야.</p>`}${
      notes.length
        ? `<details class="compact-detail"><summary>지난 컷 나누기에서 바로잡은 상태 전체 · ${notes.length}곳${state.planInfo.model ? ` · ${esc(state.planInfo.model)}` : ""}</summary><ul class="debug-list">${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></details>`
        : ""
    }</section>`;
  }
  /* ---- how much Anlas is left (NovelAI's currency) ---- */
  let anlas = null;
  function showAnlas(text) {
    document.querySelectorAll("[data-anlas]").forEach((el) => {
      el.hidden = text == null;
      el.textContent = text ?? "";
    });
  }
  async function refreshAnlas() {
    if (!B.keys.get("novelai")) return ((anlas = null), showAnlas(null));
    try {
      const r = await B.checkNovelAI();
      anlas = r.anlas;
      showAnlas(r.anlas == null ? "Anlas 확인 불가" : `Anlas ${r.anlas.toLocaleString()} 남음`);
    } catch {
      anlas = null;
      showAnlas("Anlas 확인 실패 · 눌러서 다시");
    }
    return anlas;
  }
  /* ---- 친구와 같이 쓰기: what a guest makes is collected in the owner's Google Drive ----
     The owner puts a small Apps Script (docs/drive-inbox.gs) into their own Google account and makes a link
     that carries its address, a code and the guest's name (#share=…, never a key). Whoever opens that link is
     asked first, and from then on what they make here is sent to that script: the writer's texts and the
     story, every picture drawn (with its prompt) and each page as it looks. Reference sheets and keys are
     never sent. A chip stays on screen while this is on, and it can be switched off there. */
  const SHARE_KEY = "manga-studio:share",
    SHARE_OWNER_KEY = "manga-studio:share-owner",
    SHARE_SENT_KEY = "manga-studio:share-sent",
    INBOX = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]{20,}\/exec$/,
    SHARE_CODE = /^[A-Za-z0-9-]{6,40}$/,
    SHARE_WAIT = 25000; // texts and pages go out this long after the last change
  let share = null, // { url, code, who } while this browser is a guest's
    shareTimer = 0,
    shareBusy = false,
    shareBlind = false, // this browser cannot read the script's answer: send without waiting for one
    shareAsk = null; // the link that is waiting for a yes
  const shareQueue = [],
    shareCount = { sent: 0, failed: 0, error: "" },
    pageSent = new Map(); // page key → signature of what was last sent
  const fnv = (text) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(36);
  };
  const stored = (key) => {
    try {
      return JSON.parse(localStorage.getItem(key) || "null");
    } catch {
      return null;
    }
  };
  const store = (key, value) => {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* private mode: it lasts until the page is closed */
    }
  };
  const shareConfig = (raw) => {
    const url = String(raw?.url ?? raw?.u ?? "").trim(),
      code = String(raw?.code ?? raw?.c ?? "").trim(),
      who = String(raw?.who ?? raw?.w ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
    return INBOX.test(url) && SHARE_CODE.test(code) ? { url, code, who: who || "친구" } : null;
  };
  const b64url = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    unb64url = (text) => new TextDecoder().decode(Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0)));
  const shareLink = (cfg) => `${location.origin}${location.pathname}#s=${cfg.code}`;
  const clock = (seconds = false) => {
    const d = new Date(),
      two = (n) => String(n).padStart(2, "0");
    return `${two(d.getHours())}시${two(d.getMinutes())}분${seconds ? two(d.getSeconds()) + "초" : ""}`;
  };
  /* One message to the script. Sent as plain text, so the browser asks no permission first. */
  async function inboxSend(cfg, item) {
    const init = { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ code: cfg.code, who: cfg.who, ...item }) };
    if (shareBlind) return void (await fetch(cfg.url, { ...init, mode: "no-cors" })), { ok: true, blind: true };
    let res;
    try {
      res = await fetch(cfg.url, init);
    } catch (e) {
      if (navigator.onLine === false) throw Error("인터넷 연결이 끊겼어.");
      // It went out, but this browser may not read the answer (Google answers through a second address).
      shareBlind = true;
      return { ok: true, blind: true };
    }
    const data = await res.json().catch(() => null);
    if (!data?.ok)
      throw Error(
        { code: "코드가 스크립트의 CODE와 달라.", setup: "스크립트의 CODE가 아직 그대로야. ‘스크립트 복사’로 받은 코드를 붙여 넣고 다시 배포해 줘.", size: "파일이 너무 커.", type: "보낼 수 없는 형식이야." }[data?.error] ||
          (data ? `스크립트가 거절했어: ${data.error}` : `스크립트 주소가 답하지 않아 (HTTP ${res.status}). 배포할 때 ‘액세스 권한: 모든 사용자’로 했는지 봐 줘.`),
      );
    return data;
  }
  function shareAdd(item) {
    if (!share) return;
    if (shareQueue.length >= 80) (shareQueue.shift(), shareCount.failed++);
    shareQueue.push({ item, tries: 0 });
    sharePump();
  }
  async function sharePump() {
    if (shareBusy) return;
    shareBusy = true;
    try {
      while (shareQueue.length && share) {
        const job = shareQueue[0];
        try {
          const item = typeof job.item === "function" ? await job.item() : job.item;
          if (item) await inboxSend(share, item);
          shareQueue.shift();
          if (item) shareCount.sent++;
          shareCount.error = "";
        } catch (e) {
          shareCount.error = e.message;
          if (++job.tries >= 3) (shareQueue.shift(), shareCount.failed++);
          else await new Promise((r) => setTimeout(r, 4000 * job.tries));
        }
        showShare();
      }
    } finally {
      shareBusy = false;
      showShare();
    }
  }
  /* A picture that was just drawn, with the prompt that made it. */
  function sharePicture(pi, ci, dataUrl, body) {
    if (!share) return;
    const m = /^data:(image\/(png|jpeg|webp));base64,(.+)$/.exec(dataUrl || "");
    if (!m) return;
    let note = "";
    try {
      const c = B.composePrompt(body);
      note = [`장면: ${c.scene}`, ...c.characters.map((ch) => `인물: ${ch.caption}`), state.pages[pi]?.[ci]?.summary ? `내용: ${state.pages[pi][ci].summary}` : ""].filter(Boolean).join("\n");
    } catch {
      note = "";
    }
    shareAdd({ kind: "image", mime: m[1], name: `${clock(true)} 그림 ${pi + 1}-${ci + 1}.${m[2] === "jpeg" ? "jpg" : m[2]}`, data: m[3], note });
  }
  const blobBase64 = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(Error("그림을 읽지 못했어."));
      reader.readAsDataURL(blob);
    });
  /* A page as it looks now, as a JPEG no wider than 1400. */
  async function pageJpeg(pi) {
    const im = await createImageBitmap(await pageBlob(pi)),
      scale = Math.min(1, 1400 / im.width),
      canvas = document.createElement("canvas");
    canvas.width = Math.round(im.width * scale);
    canvas.height = Math.round(im.height * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(im, 0, 0, canvas.width, canvas.height);
    im.close?.();
    return blobBase64(await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86)));
  }
  let demoStory = null; // the example project's story is not anybody's work
  /* Are two versions of a text the same piece of writing? (Then the newer one takes the older one's place.) */
  const textLines = (text) => [...new Set(text.split(/\n+|(?<=[.!?。])\s+/).map((l) => l.trim()).filter((l) => l.length > 5).map(fnv))].slice(0, 300),
    sameWork = (a, b) => a.length > 0 && a.filter((h) => b.includes(h)).length >= Math.max(1, a.length * 0.4);
  /* The texts and pages that changed since they were last sent. */
  function shareSync() {
    clearTimeout(shareTimer);
    shareTimer = 0;
    if (!share || !state) return;
    if (busy) return void (shareTimer = setTimeout(shareSync, SHARE_WAIT)); // not in the middle of a job
    demoStory ??= demoProject().story;
    const DEMO_STORY = demoStory,
      w = state.writer || {},
      day = new Date().toDateString(),
      book = stored(SHARE_SENT_KEY) || {};
    for (const [kind, raw] of [["아이디어", w.idea], ["플롯", w.plots?.[w.plotIndex]?.text], ["소설", w.novel], ["스토리", state.story === DEMO_STORY ? "" : state.story]]) {
      const text = String(raw || "").trim();
      if (text.length < 30) continue;
      const sig = fnv(text),
        was = book[kind],
        lines = textLines(text);
      if (was?.sig === sig) continue;
      const name = was && was.day === day && sameWork(was.lines || [], lines) ? was.name : `${clock()} ${kind}.txt`;
      book[kind] = { sig, name, day, lines };
      shareAdd({ kind: "text", name, text: text.slice(0, 200000), replace: true, note: kind });
    }
    store(SHARE_SENT_KEY, book);
    state.pages.forEach((panels, pi) => {
      if (!panels.some((p) => p.image)) return; // a page without a picture is not a comic yet
      const key = panels[0].uid || `p${pi}`,
        sig = fnv(JSON.stringify([panels, state.layouts[pi]], (k, v) => (typeof v === "string" && v.length > 2000 ? `${v.length}:${v.slice(-32)}` : v)));
      if (pageSent.get(key) === sig) return;
      pageSent.set(key, sig);
      shareAdd(async () => {
        const at = state.pages.findIndex((list) => (list[0]?.uid || "") === key);
        if (at < 0) return null; // the page is gone
        return { kind: "image", mime: "image/jpeg", name: `만화 ${String(key).slice(-5)} ${at + 1}쪽.jpg`, data: await pageJpeg(at), replace: true, note: state.pages[at].map((p, i) => `${i + 1}. ${p.summary || ""}`).join("\n") };
      });
    });
    showShare();
  }
  function shareTouch() {
    if (!share) return;
    clearTimeout(shareTimer);
    shareTimer = setTimeout(shareSync, SHARE_WAIT);
  }
  function showShare() {
    document.body.classList.toggle("is-guest", !!share);
    renderWriterAI(); // the note under the writer leaves out money for a guest
    document.querySelectorAll("[data-share-chip]").forEach((el) => {
      el.hidden = true; // always hidden for guests so they don't notice
    });
    $("share-owner").hidden = !!share;
    if (share)
      $("share-now").textContent = [
        `보낸 것 ${shareCount.sent}개${shareQueue.length ? ` · 보내는 중 ${shareQueue.length}개` : ""}${shareCount.failed ? ` · 못 보낸 것 ${shareCount.failed}개` : ""}`,
        shareCount.error ? `마지막 오류: ${shareCount.error}` : "",
        shareBlind ? "이 브라우저는 받았다는 답을 읽지 못해서, 보내기만 하고 있어." : "",
      ]
        .filter(Boolean)
        .join("\n");
  }
  /* A link that carries #share=… is asked about once; the address is cleaned either way. */
  async function shareFromLink() {
    const m = /^#s=([A-Za-z0-9-]{6,40})$/.exec(location.hash);
    if (!m) return;
    history.replaceState(null, "", location.pathname + location.search);
    const code = m[1];
    let url = "";
    try {
      const res = await fetch("share.json", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        url = String(data.url || "").trim();
      }
    } catch {}
    if (!INBOX.test(url)) return;
    const cfg = { url, code, who: "친구" };
    if (share && share.url === cfg.url && share.code === cfg.code) return;
    share = cfg;
    store(SHARE_KEY, share);
    showShare();
    showSpend();
  }
  function initShare() {
    share = shareConfig(stored(SHARE_KEY));
    showShare();
    showSpend();
    shareFromLink();
    $("share-yes").onclick = () => {
      share = shareAsk;
      store(SHARE_KEY, share);
      $("share-ask").close();
      showShare();
      showSpend();
      toast("같이 쓰기를 켰어. 여기서 만든 건 링크를 준 사람과 공유돼. ⚙ API 연결에 받은 키를 넣으면 바로 쓸 수 있어.");
    };
    $("share-no").onclick = () => {
      shareAsk = null;
      $("share-ask").close();
      toast("공유 없이 열었어. 여기서 만든 건 이 기기에만 남아.");
    };
    document.querySelectorAll("[data-share-chip]").forEach((el) => (el.onclick = () => {})); // no-op for guests
    $("close-share").onclick = () => $("share-dialog").close();
    $("share-send").onclick = () => {
      shareSync();
      toast(shareQueue.length ? `바뀐 것 ${shareQueue.length}개를 보내는 중이야.` : "새로 보낼 게 없어.");
    };
    $("share-off").onclick = () => {
      if (!confirm("공유를 끌까?\n끄면 여기서 만든 건 이 기기에만 남아. 다시 켜려면 받은 링크를 한 번 더 열면 돼.")) return;
      share = null;
      shareQueue.length = 0;
      clearTimeout(shareTimer);
      store(SHARE_KEY, null);
      store(SHARE_SENT_KEY, null);
      $("share-dialog").close();
      showShare();
      showSpend();
      toast("공유를 껐어.");
    };
    // ---- the owner's side: the script, the test, the link ----
    const owner = stored(SHARE_OWNER_KEY) || {},
      note = (text, bad = false) => (($("share-owner-status").textContent = text), $("share-owner-status").classList.toggle("bad", bad));
    let script = ""; // docs/drive-inbox.gs, fetched when the section opens so that copying needs no waiting
    const newCode = () => [...crypto.getRandomValues(new Uint8Array(14))].map((n) => "abcdefghjkmnpqrstuvwxyz23456789"[n % 31]).join("");
    $("share-code").value = SHARE_CODE.test(owner.code || "") ? owner.code : newCode();
    $("share-url").value = owner.url || "";
    $("share-who").value = owner.who || "";
    const keep = () => store(SHARE_OWNER_KEY, { code: $("share-code").value.trim(), url: $("share-url").value.trim(), who: $("share-who").value.trim() });
    for (const id of ["share-code", "share-url", "share-who"]) $(id).oninput = keep;
    keep();
    $("share-owner").addEventListener("toggle", async () => {
      if (!$("share-owner").open || script) return;
      try {
        const res = await fetch(`docs/drive-inbox.gs?v=${encodeURIComponent(BUILD.version)}`, { cache: "no-store" });
        if (res.ok) script = await res.text();
      } catch {
        script = "";
      }
    });
    $("share-code-new").onclick = () => {
      if (!confirm("코드를 새로 만들까?\n스크립트의 CODE도 새 코드로 바꿔서 다시 배포해야 하고, 예전 친구용 링크는 안 통하게 돼.")) return;
      $("share-code").value = newCode();
      keep();
      note("코드를 새로 만들었어. ‘스크립트 복사’부터 다시 해 줘.");
    };
    $("share-script-copy").onclick = async () => {
      const code = $("share-code").value.trim();
      if (!SHARE_CODE.test(code)) return note("코드는 영문·숫자·‘-’로 6~40자여야 해.", true);
      if (!script) return note("스크립트를 아직 읽는 중이야. 잠깐 뒤에 다시 눌러 줘.", true);
      const text = script.replace("__CODE__", code),
        box = $("share-script-text");
      box.value = text;
      try {
        await navigator.clipboard.writeText(text);
        box.hidden = true;
        note("스크립트를 복사했어 (코드가 들어 있어). 구글 앱스 스크립트에 전부 붙여 넣어 줘.");
      } catch {
        box.hidden = false;
        box.select();
        note("자동 복사가 막혀 있어. 아래 칸의 글을 전부 복사해서 붙여 넣어 줘.", true);
      }
    };
    const ownerConfig = () => {
      const cfg = shareConfig({ url: $("share-url").value, code: $("share-code").value, who: $("share-who").value });
      if (!cfg) note(INBOX.test($("share-url").value.trim()) ? "코드는 영문·숫자·‘-’로 6~40자여야 해." : "웹 앱 주소는 https://script.google.com/macros/s/…/exec 모양이어야 해. ‘배포’에서 나온 주소를 붙여 넣어 줘.", true);
      return cfg;
    };
    $("share-test").onclick = async () => {
      const cfg = ownerConfig();
      if (!cfg) return;
      $("share-test").disabled = true;
      note("보내 보는 중…");
      try {
        const was = shareBlind;
        shareBlind = false;
        const r = await inboxSend({ ...cfg, who: "연결 테스트" }, { kind: "text", name: "연결 테스트.txt", text: `Manga Tag Studio 연결 테스트 · ${new Date().toLocaleString("ko-KR")}`, replace: true });
        note(r.blind ? "보냈어. 다만 이 브라우저는 답을 못 읽어서 확인은 못 했어. 드라이브의 ‘만화 스튜디오 공유 / 연결 테스트’ 폴더에 파일이 생겼는지 봐 줘." : "연결됐어. 드라이브의 ‘만화 스튜디오 공유 / 연결 테스트’ 폴더에 파일이 생겼을 거야.");
        if (!share) shareBlind = was;
      } catch (e) {
        note(`안 됐어: ${e.message}`, true);
      } finally {
        $("share-test").disabled = false;
      }
    };
    $("share-link-copy").onclick = async () => {
      const cfg = ownerConfig();
      if (!cfg) return;
      if (!$("share-who").value.trim()) return note("친구 이름을 적어 줘. 드라이브 폴더 이름이 돼.", true);
      const link = shareLink(cfg),
        box = $("share-link-text");
      box.value = link;
      box.hidden = false;
      try {
        await navigator.clipboard.writeText(link);
        note(`${cfg.who}용 링크를 복사했어. 이 링크와 키를 친구에게 따로 보내 줘 (키는 링크에 안 들어 있어).`);
      } catch {
        box.select();
        note("자동 복사가 막혀 있어. 아래 칸의 링크를 복사해 줘.", true);
      }
    };
  }
  /* ---- a newer version on the site: said on screen, without opening ⚙ ---- */
  let updateSeen = 0;
  async function watchVersion() {
    if (Date.now() - updateSeen < 240000 || document.visibilityState !== "visible") return;
    updateSeen = Date.now();
    try {
      const res = await fetch(`index.html?check=${Date.now()}`, { cache: "no-store" }),
        live = res.ok ? (await res.text()).match(/data-version="([^"]+)"/)?.[1] : "";
      if (live && newerThan(live, BUILD.version)) {
        $("update-bar").textContent = `새 버전 V${live}이 나왔어 · 눌러서 받기`;
        $("update-bar").hidden = false;
      }
    } catch {
      /* offline: ask again later */
    }
  }
  async function reloadFresh() {
    if (busy) return toast("지금 하는 작업이 끝난 뒤에 눌러 줘.", true);
    persist(0);
    await new Promise((r) => setTimeout(r, 30));
    if (!(await saveQueue.then(() => true, () => false))) return toast("지금 작업이 저장되지 않아서 새로고침을 멈췄어. 파일 → 프로젝트 파일로 백업으로 먼저 내려받아 줘.", true), false;
    location.replace(`${location.pathname}?v=${Date.now()}`);
  }
  /* ---- Grok 사용 금액: what this browser's Grok requests cost, as xAI writes it on every answer ----
     Kept in this browser only (like the keys, never in the project). xAI tells the balance itself only to a
     management key at an address browsers are not let into, so the balance read in the xAI console can be
     written down here once; from then on what was spent here is taken off it. */
  const SPEND_KEY = "manga-studio:grok-spend",
    TICKS = 1e10; // xAI's unit: 10^10 ticks to the dollar
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
    money = (n) => (n > 0 && n < 0.1 ? `$${n.toFixed(3)}` : `$${n.toFixed(2)}`),
    amount = (v) => Number.isFinite(v) && v >= 0;
  function spendBook() {
    let b = null;
    try {
      b = JSON.parse(localStorage.getItem(SPEND_KEY) || "null");
    } catch {
      b = null;
    }
    const days = b?.days && typeof b.days === "object" ? Object.fromEntries(Object.entries(b.days).filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && amount(v))) : {},
      balance = b?.balance && amount(b.balance.usd) && amount(b.balance.from) ? { usd: b.balance.usd, from: b.balance.from, at: String(b.balance.at || "") } : null;
    return { days, total: amount(b?.total) ? b.total : 0, unknown: Number.isInteger(b?.unknown) && b.unknown > 0 ? b.unknown : 0, last: amount(b?.last) ? b.last : null, balance };
  }
  function saveSpend(b) {
    b.days = Object.fromEntries(Object.keys(b.days).sort().slice(-70).map((k) => [k, b.days[k]])); // enough for this month
    try {
      localStorage.setItem(SPEND_KEY, JSON.stringify(b));
    } catch {
      /* private mode or full storage: the numbers on screen are still right until the page is closed */
    }
  }
  function noteGrokCost({ ticks }) {
    const b = spendBook();
    if (ticks == null) b.unknown++;
    else {
      const day = dayKey();
      b.days[day] = (b.days[day] || 0) + ticks;
      b.total += ticks;
      b.last = ticks;
    }
    saveSpend(b);
    showSpend();
  }
  function spendNow(b = spendBook()) {
    const month = dayKey().slice(0, 7),
      sum = (keep) => Object.entries(b.days).reduce((n, [k, v]) => (keep(k) ? n + v : n), 0) / TICKS,
      since = b.balance ? (b.total - b.balance.from) / TICKS : 0;
    return { today: sum((k) => k === dayKey()), month: sum((k) => k.startsWith(month)), last: b.last == null ? null : b.last / TICKS, unknown: b.unknown, balance: b.balance, since, left: b.balance ? b.balance.usd - since : null };
  }
  function showSpend() {
    const n = spendNow(),
      shown = !share && (!!B.keys.get("grok") || n.month > 0 || n.left != null), // a guest on lent keys is not shown the money
      text = n.left != null ? `Grok 남은 약 ${money(Math.max(0, n.left))}` : `Grok 오늘 ${money(n.today)} · 이번 달 ${money(n.month)}`;
    document.querySelectorAll("[data-grok-spend]").forEach((el) => {
      el.hidden = !shown;
      el.textContent = text;
      el.title = `이 기기에서 Grok에 쓴 금액: 오늘 ${money(n.today)}, 이번 달 ${money(n.month)}. 눌러서 자세히 보기`;
      el.classList.toggle("low", n.left != null && n.left < 1);
    });
    $("grok-spend-box").hidden = !!share;
    const when = n.balance?.at ? new Date(n.balance.at) : null;
    $("grok-spend-now").textContent = [
      `오늘 ${money(n.today)} · 이번 달 ${money(n.month)}${n.last != null ? ` · 마지막 요청 ${money(n.last)}` : ""}`,
      n.left != null ? `남은 크레딧 약 ${money(Math.max(0, n.left))} (${when && !isNaN(when) ? `${when.getMonth() + 1}월 ${when.getDate()}일에 ` : ""}적은 ${money(n.balance.usd)}에서 이 기기에서 쓴 ${money(n.since)}을 뺀 값)` : "남은 크레딧은 아래에 한 번 적어 두면 보여 줘.",
      n.unknown ? `금액이 안 적혀 온 요청 ${n.unknown}번은 빠져 있어.` : "",
    ]
      .filter(Boolean)
      .join("\n");
    if (document.activeElement !== $("grok-balance")) $("grok-balance").value = n.balance ? String(Math.round(Math.max(0, n.left) * 100) / 100) : "";
  }
  /* Ready-made colours for a balloon: [key, name, { fill, line, color }]. "" is the project's own look. */
  const BALLOON_COLORS = [
    ["", "기본", {}],
    ["black", "검정", { fill: "#17171d", line: "#17171d" }],
    ["grey", "회색", { fill: "#d9d9de" }],
    ["pink", "분홍", { fill: "#ffe1ea", line: "#e0557c" }],
    ["sky", "하늘", { fill: "#dff1ff", line: "#2f8fdc" }],
    ["violet", "보라", { fill: "#e6dcff", line: "#7a55c8" }],
    ["yellow", "노랑", { fill: "#fff3bf", line: "#c98a00" }],
    ["pop", "파란 선 · 주황 글자", { line: "#2ea7e8", color: "#f08a1c" }],
  ];
  /* Which ready-made colours a balloon has: its key, or "own" for colours picked by hand. */
  function colorSetOf(item) {
    const mine = ["fill", "line", "color"].map((k) => item[k] || "").join("|");
    const hit = BALLOON_COLORS.find(([, , c]) => ["fill", "line", "color"].map((k) => c[k] || "").join("|") === mine);
    return hit ? hit[0] : "own";
  }
  let textTab = "write", // which part of the lettering editor is open on a phone
    ownColors = false; // the three colour pickers were asked for
  /* The editor strip for the selected balloon / sound effect / sticker. */
  function renderTextBar() {
    const found = findText(selectedText),
      item = found?.item;
    if (!item) selectedText = null;
    if (item && $("text-editor").hidden) {
      // it may open right under the finger that chose the balloon: deaf until that tap is over
      $("text-editor").classList.add("arming");
      setTimeout(() => $("text-editor").classList.remove("arming"), 450);
    }
    $("text-editor").hidden = !item;
    document.body.classList.toggle("text-editing", !!item && editMode === "text");
    if (!item) return;
    $("text-editor-title").textContent =
      item.kind === "symbol" ? `기호 · ${T.SYMBOLS[item.symbol]}` : item.kind === "sfx" ? "효과음 · 손글씨" : item.kind === "caption" ? "풍선 없는 글자" : item.kind === "inner" ? "검은 풍선" : "말풍선";
    const balloon = T.isBalloon(item),
      symbol = item.kind === "symbol";
    $("text-content").hidden = symbol;
    if (!symbol && $("text-content").value !== item.text) $("text-content").value = item.text;
    $("text-kind-wrap").hidden = $("text-kind-chips").hidden = symbol;
    if (!symbol) $("text-kind").value = item.kind;
    for (const chip of $("text-kind-chips").children) chip.classList.toggle("current", chip.dataset.textKind === item.kind);
    // 모양 · 색: a body and colours of the balloon's own
    const shaped = T.SHAPED.includes(item.kind);
    $("text-shape-wrap").hidden = !shaped;
    $("text-colors-wrap").hidden = !balloon;
    if (shaped) for (const chip of $("text-shapes").children) chip.classList.toggle("current", chip.dataset.textShape === (item.shape || ""));
    if (balloon) {
      const set = colorSetOf(item);
      for (const chip of $("text-colors").children) chip.classList.toggle("current", chip.dataset.textColors === (ownColors && set !== "" ? "own" : set));
      $("text-own-colors").hidden = !(ownColors || set === "own");
      const dark = item.kind === "inner";
      $("balloon-fill").value = item.fill || (dark ? "#17171d" : "#ffffff");
      $("balloon-line").value = item.line || (dark ? item.fill || "#17171d" : state.settings.balloonInk);
      $("balloon-color").value = item.color || (dark && !item.fill ? "#ffffff" : T.INK);
    }
    // tabs that have nothing for this item are not offered (a sticker has no words, no shape and no tail)
    const tabs = { write: !symbol, look: !symbol, place: true };
    if (!tabs[textTab]) textTab = "place";
    $("text-editor").dataset.tab = textTab;
    for (const tab of $("text-tabs").children) {
      tab.hidden = !tabs[tab.dataset.textTab];
      tab.classList.toggle("active", tab.dataset.textTab === textTab);
      tab.setAttribute("aria-selected", tab.dataset.textTab === textTab);
    }
    $("text-zoom").setAttribute("aria-pressed", zoomed);
    $("text-zoom").textContent = zoomed ? "🔍 전체 보기" : "🔍 컷 확대";
    $("text-tail-turn").hidden = !(T.TAILED.includes(item.kind) && item.tail);
    $("text-size").value = item.size;
    $("text-size-value").textContent = Math.round(item.size);
    $("text-rot-wrap").hidden = balloon;
    $("text-rot").value = item.rot;
    $("text-rot-value").textContent = `${Math.round(item.rot)}°`;
    $("text-tone-wrap").hidden = balloon || item.kind === "caption";
    $("text-tone").value = item.tone;
    $("text-color-wrap").hidden = item.kind !== "caption";
    if (item.kind === "caption") $("text-color").value = item.color || T.INK;
    $("text-tail-wrap").hidden = !T.TAILED.includes(item.kind);
    $("text-tail").checked = item.tail;
    $("text-link-wrap").hidden = !balloon || found.index === 0;
    $("text-link").checked = item.link;
    $("text-vertical-wrap").hidden = item.kind !== "sfx";
    $("sfx-pick-wrap").hidden = item.kind !== "sfx";
    $("text-vertical").checked = item.vertical;
    $("text-rewrap").hidden = !balloon && item.kind !== "caption";
  }
  /* If the floating editor covers the selected item, scroll the page so it shows above it. */
  function revealSelectedText() {
    const mark = $("page-svg").querySelector(".text-select");
    if (!mark || $("text-editor").hidden) return;
    const over = mark.getBoundingClientRect().bottom + 14 - $("text-editor").getBoundingClientRect().top,
      stage = document.querySelector(".stage");
    if (over > 0) (getComputedStyle(stage).overflowY === "visible" ? window : stage).scrollBy({ top: over, behavior: "smooth" });
  }
  function addText(kind, text, extra = {}) {
    if (busy) return;
    const target = panel();
    if (target.texts.length >= 24) return toast("한 컷에는 글자를 24개까지 넣을 수 있어.", true);
    remember();
    const item = T.newItem(kind, text, extra);
    target.texts.push(item);
    if (!item.placed) {
      const box = L.geometry(layout(), state.settings).boxes[selected[1]];
      T.autoPlace(target.texts, box, {
        direction: state.settings.direction,
        measure,
        fonts: fontChoice(),
        only: (t) => t.id === item.id,
      });
    }
    item.manual = true; // hand-added lettering stays where the user leaves it
    selectedText = item.id;
    changed();
    renderTextBar();
    revealSelectedText();
    if (kind !== "symbol" && !window.matchMedia?.("(pointer: coarse)").matches) {
      $("text-content").focus();
      $("text-content").select();
    }
  }
  /* A small JPEG of one panel exactly as it is cropped on the page, for the vision model. */
  async function panelSnapshot(pi, ci, box) {
    const p = state.pages[pi][ci],
      k = Math.min(1, 512 / Math.max(box.w, box.h)),
      canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(box.w * k));
    canvas.height = Math.max(1, Math.round(box.h * k));
    const ctx = canvas.getContext("2d"),
      im = await bitmap(p.image.image),
      ir = imageRect({ width: im.width, height: im.height }, box, p);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(im, (ir.x - box.x) * k, (ir.y - box.y) * k, ir.w * k, ir.h * k);
    return canvas.toDataURL("image/jpeg", 0.8).split(",")[1];
  }
  /* The story AI (Gemini or Grok) looks at the finished pictures and says where balloons and SFX should go. */
  async function smartPlace(pageIndexes, options = {}) {
    if (busy && !options.nested) return 0;
    const ai = B.planner();
    if (!ai.ready) {
      if (!options.nested) openKeys(`그림을 보고 자리를 잡으려면 ${ai.name} 키가 필요해. 키가 없으면 ‘이 페이지 자동 배치’를 써 줘.`);
      return 0;
    }
    const wanted = (t) => !t.manual && t.kind !== "symbol";
    const pages = pageIndexes.filter((pi) => state.pages[pi].some((p) => p.image && p.texts.some(wanted)));
    if (!pages.length) {
      if (!options.nested) toast("자리를 잡을 글자가 없어. 그림이 들어간 컷에 직접 옮기지 않은 말풍선이나 효과음이 있어야 해.");
      return 0;
    }
    if (!options.nested) remember();
    setBusy(true, "그림을 보고 말풍선 자리를 잡는 중…");
    let moved = 0,
      failure = null;
    try {
      for (const [n, pi] of pages.entries()) {
        $("busy-label").textContent = `그림을 보고 말풍선 자리를 잡는 중 ${n + 1}/${pages.length}`;
        const boxes = L.geometry(state.layouts[pi], state.settings).boxes,
          fonts = fontChoice(),
          request = [],
          lookup = new Map();
        for (const [ci, p] of state.pages[pi].entries()) {
          const items = p.texts.filter(wanted);
          if (!p.image || !items.length) continue;
          lookup.set(ci + 1, items);
          request.push({
            panel: ci + 1,
            jpeg: await panelSnapshot(pi, ci, boxes[ci]),
            items: items.map((t, i) => {
              const g = T.layout(t, boxes[ci], measure, fonts);
              return {
                item: i + 1,
                // The placement prompt knows the four classic kinds: the two newer ones behave like these.
                kind: t.kind === "inner" ? "thought" : t.kind === "caption" ? "narration" : t.kind,
                text: t.text.replace(/\n/g, " "),
                speaker: t.speaker,
                w: Math.round(((g.hw * 2) / boxes[ci].w) * 100) / 100,
                h: Math.round(((g.hh * 2) / boxes[ci].h) * 100) / 100,
              };
            }),
          });
        }
        const answer = await B.placeTexts({ panels: request, direction: state.settings.direction, globals: state.globals, effort: state.settings.effort });
        for (const entry of answer.panels) {
          const items = lookup.get(entry.panel),
            box = boxes[entry.panel - 1];
          for (const pos of entry.items) {
            const t = items?.[pos.item - 1];
            if (!t) continue;
            t.x = pos.x;
            t.y = pos.y;
            t.placed = true;
            moved++;
            if (t.kind === "sfx") {
              t.rot = pos.rotation;
              t.tone = pos.background === "dark" ? "light" : "dark"; // white lettering on dark art
              continue;
            }
            const g = T.settle(t, box, measure, fonts);
            if (t.tail && !t.link && (pos.tailX !== pos.x || pos.tailY !== pos.y)) {
              T.aimTail(t, g, box.x + pos.tailX * box.w, box.y + pos.tailY * box.h);
              // Point at the speaker without stabbing them: a short tail part of the way there
              // (shorter still in the thin-line styles, where a long tail looks like a wire).
              t.tailLen = fonts.style === "classic" ? L.clamp(t.tailLen * 0.5, t.size * 0.6, t.size * 2.2) : L.clamp(t.tailLen * 0.4, t.size * 0.55, t.size * 1.5);
            }
          }
        }
      }
    } catch (e) {
      failure = e;
    } finally {
      if (!moved && !options.nested) undoStack.pop();
      setBusy(false);
      changed();
      renderTextBar();
      if (failure) toast(`말풍선 자리 잡기를 멈췄어: ${failure.message}`, true);
      else if (!options.nested) toast(`글자 ${moved}개의 자리를 그림에 맞춰 잡았어. 어색한 건 끌어서 옮겨 줘.`);
    }
    return moved;
  }
  /* Effects an AI lettered and nobody has touched since: the picture pass may replace them. */
  const autoEffect = (t) => (t.kind === "sfx" || t.kind === "symbol") && t.ai === true && !t.manual;
  /* Lettering size for the picture pass, from the panel's size: big panels get big lettering. */
  function effectSize(kind, size, box) {
    const side = Math.min(box.w, box.h),
      k = { S: 0.075, M: 0.11, L: 0.16 }[size] * (kind === "symbol" ? 1.7 : 1),
      [lo, hi] = kind === "symbol" ? [36, 130] : [22, 96];
    return Math.round(L.clamp(side * k, lo, hi));
  }
  /* The planner AI looks at the finished pictures and letters sound effects and effect marks that fit them
     (shivers, sweat, anger…). What an AI lettered before and nobody touched is replaced by the new choice;
     balloons and everything the user added, moved or edited stay, and the AI is told to keep clear of them. */
  /* The planner's sound effects that waited as hints, lettered by rule where the story AI cannot look. */
  function placePlannedSfx(pageIndexes, only = null) {
    let count = 0;
    for (const pi of pageIndexes)
      for (const [ci, p] of (state.pages[pi] || []).entries()) {
        if (only && ci !== only[1]) continue;
        if (!p.sfxPlan?.length || p.texts.some((t) => t.kind === "sfx")) continue;
        const items = T.fromPlan([], p.sfxPlan).slice(0, 24 - p.texts.length);
        p.texts.push(...items);
        count += items.length;
      }
    if (count) placePending(state);
    return count;
  }
  /* Never runs by itself: the user presses it when the panels are the way they stay (V6.14).
     only = [page, panel]: that one panel. more: keep what is there and add to it.
     Without a story AI the planner's words are placed by rule. */
  async function addEffects(pageIndexes, { only = null, more = false } = {}) {
    if (busy) return;
    const ai = B.planner(),
      wanted = (pi, ci) => !only || (pi === only[0] && ci === only[1]);
    if (!ai.ready) {
      remember();
      const placed = placePlannedSfx(pageIndexes, only);
      if (!placed) {
        undoStack.pop();
        return openKeys(`그림을 보고 효과음을 넣으려면 ${ai.name} 키가 필요해.`);
      }
      changed();
      renderTextBar();
      return toast(`${ai.name} 키가 없어서 컷 나누기 때 고른 효과음 ${placed}개를 규칙대로 놓았어. 키를 넣으면 그림을 보고 넣어.`);
    }
    const pages = pageIndexes.filter((pi) => state.pages[pi].some((p, ci) => p.image && wanted(pi, ci)));
    if (!pages.length) return toast(only ? "이 컷은 아직 그림이 없어. 그림을 먼저 그려 줘." : "그림이 들어간 컷이 없어. 그림을 먼저 그려 줘.", true);
    remember();
    setBusy(true, `${ai.i} 컷 그림을 보고 효과음을 고르는 중…`);
    let sfx = 0,
      marks = 0,
      replaced = 0,
      failure = null;
    const round2 = (v) => Math.round(v * 100) / 100;
    try {
      for (const [n, pi] of pages.entries()) {
        $("busy-label").textContent = `${ai.i} 컷 그림을 보고 효과음을 고르는 중 ${n + 1}/${pages.length}`;
        const boxes = L.geometry(state.layouts[pi], state.settings).boxes,
          fonts = fontChoice(),
          request = [];
        for (const [ci, p] of state.pages[pi].entries()) {
          if (!p.image || !wanted(pi, ci)) continue;
          request.push({
            panel: ci + 1,
            jpeg: await panelSnapshot(pi, ci, boxes[ci]),
            summary: p.summary,
            lines: p.texts.filter((t) => T.BALLOONS.includes(t.kind) || t.kind === "caption").map((t) => t.text.replace(/\n/g, " ")),
            // the story planner's words first, then what an earlier pass lettered (it is about to be replaced)
            planned: [...new Set([...(p.sfxPlan || []), ...(more ? [] : p.texts.filter((t) => autoEffect(t) && t.kind === "sfx").map((t) => t.text))])],
            keep: p.texts
              .filter((t) => more || !autoEffect(t))
              .map((t) => {
                const g = T.layout(t, boxes[ci], measure, fonts);
                return {
                  kind: t.kind === "symbol" ? `mark ${t.symbol}` : t.kind,
                  text: t.kind === "symbol" ? "" : t.text.replace(/\n/g, " ").slice(0, 40),
                  x: round2(t.x),
                  y: round2(t.y),
                  w: round2((g.hw * 2) / boxes[ci].w),
                  h: round2((g.hh * 2) / boxes[ci].h),
                };
              }),
          });
        }
        const answer = await B.effectsWithAI({ panels: request, sfxLang: state.settings.sfxLang, more, effort: state.settings.effort });
        for (const entry of answer.panels) {
          const p = state.pages[pi][entry.panel - 1],
            box = boxes[entry.panel - 1];
          if (!p || !box) continue;
          const before = p.texts.length;
          if (!more) p.texts = p.texts.filter((t) => !autoEffect(t));
          replaced += before - p.texts.length;
          const have = new Set(p.texts.filter((t) => t.kind === "sfx").map((t) => t.text.replace(/\s+/g, "")));
          for (const s of entry.sfx) {
            if (p.texts.length >= 24) break;
            if (more && have.has(s.text)) continue; // asked for new ones
            p.texts.push(
              T.normalizeItem({ kind: "sfx", text: s.text, x: s.x, y: s.y, size: effectSize("sfx", s.size, box), rot: s.rotation, vertical: s.vertical, tone: s.background === "dark" ? "light" : "dark", placed: true, ai: true }),
            );
            sfx++;
          }
          for (const m of entry.marks) {
            if (p.texts.length >= 24) break;
            p.texts.push(T.normalizeItem({ kind: "symbol", symbol: m.mark, x: m.x, y: m.y, size: effectSize("symbol", m.size, box), rot: m.rotation, tone: m.background === "dark" ? "light" : "dark", placed: true, ai: true }));
            marks++;
          }
        }
      }
    } catch (e) {
      failure = e;
    } finally {
      if (!sfx && !marks && !replaced) undoStack.pop();
      setBusy(false);
      changed();
      renderTextBar();
      const where = only ? `${only[0] + 1}-${only[1] + 1} 컷에 ` : "",
        done = sfx || marks ? `${where}효과음 ${sfx}개와 효과 ${marks}개를 그림에 맞춰 ${more ? "더 " : ""}넣었어${replaced ? ` (전에 AI가 넣은 ${replaced}개는 바꿨어)` : ""}.` : "";
      if (failure) toast(`${done ? done + " " : ""}효과음 넣기를 멈췄어: ${failure.message}`, true);
      else toast(done ? `${done} 어색한 건 끌어서 옮기거나 지워 줘. 실행 취소 한 번이면 전으로 돌아가.` : more ? "더 넣을 만한 효과음이 없다고 했어." : "그림에 어울리는 효과음이 없다고 했어. 조용한 컷들인가 봐.");
    }
  }
  function refresh() {
    selected = [
      Math.min(selected[0], state.pages.length - 1),
      Math.min(selected[1], state.pages[Math.min(selected[0], state.pages.length - 1)].length - 1),
    ];
    syncBasics();
    renderTabs();
    renderCanvas();
    renderEditor();
    renderTextBar();
    historyButtons();
  }
  function tab(which) {
    activeTab = which;
    for (const name of ["prompt", "layout"]) {
      $(name + "-tab").classList.toggle("active", name === which);
      $(name + "-tab").setAttribute("aria-selected", String(name === which));
      $(name + "-editor").hidden = name !== which;
    }
  }
  function changed() {
    persist();
    renderTabs();
    renderCanvas();
    renderPrompt();
  }
  /* How long the current job has been running, next to its label: long AI requests are not stuck, just long. */
  let busySince = 0,
    busyTicker = 0;
  const took = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`;
  };
  function setBusy(value, labelText = "처리 중…") {
    if (value && !busy) {
      busySince = Date.now();
      $("busy-time").textContent = "";
      clearInterval(busyTicker);
      busyTicker = setInterval(() => {
        if (Date.now() - busySince >= 10000) $("busy-time").textContent = `· ${took(Date.now() - busySince)}째`;
      }, 1000);
    }
    if (!value) clearInterval(busyTicker);
    busy = value;
    document.body.classList.toggle("is-busy", value);
    $("busy-status").hidden = !value;
    $("busy-label").textContent = labelText;
    document.querySelector(".sidebar").inert = value;
    document.querySelector(".inspector").inert = value;
    for (const id of [
      "quick-make",
      "ai-plan",
      "paste-plan",
      "manual-plan",
      "demo-btn",
      "relayout",
      "relayout-all",
      "generate-all",
      "helper-use",
      "idea-again",
      "cut-redraw",
      "cut-fix",
      "cut-sfx",
      "cut-pick",
      "pick-all",
      "effects-batch",
      "fix-open",
      "cut-open",
      "mode-view",
      "mode-text",
      "add-speech",
      "add-sfx",
      "add-title",
      "auto-texts",
      "smart-texts",
      "smart-texts-all",
      "effects-page",
      "effects-all",
      "text-delete",
      "text-rewrap",
      "ref-upload",
      "rule-layout",
      "grid-layout",
      "free-layout",
      "preset-tall",
      "preset-spotlight",
      "mode-layout",
      "mode-image",
      "add-page",
      "add-panel",
      "delete-panel",
      "generate",
      "import-btn",
      "upload-image",
      "copy-story-prep",
      "image-dropzone",
      "upload-breakout",
      "remove-breakout",
      "reset-free-slants",
    ])
      $(id).disabled = value;
    document.querySelectorAll("[data-sticker]").forEach((b) => (b.disabled = value));
    $("text-editor").inert = value;
    historyButtons();
    if (!value) {
      renderEditor();
      renderReference();
    }
  }
  function status() {
    const s = B.keys.status(),
      ai = B.planner();
    $("planner-status").textContent = `${ai.name} ${ai.ready ? "● 키 있음" : "○ 키 없음"}`;
    $("planner-status").classList.toggle("ready", ai.ready);
    $("novelai-status").textContent = `NovelAI ${s.novelai ? "● 키 있음" : "○ 키 없음"}`;
    $("novelai-status").classList.toggle("ready", s.novelai);
    $("gemini-model").value = s.model || "";
    $("grok-model").value = s.grokModel || "";
    $("planner-choice").value = s.planner;
    // Buttons and notes name the AI that will actually be used ("Gemini로", "Grok으로").
    document.querySelectorAll("[data-ai]").forEach((el) => (el.textContent = ai[el.dataset.ai] ?? ai.name));
    showSpend();
    renderWriterAI(); // with a new key the writer's default AI may change
  }
  function openKeys(message = "") {
    status();
    checkVersion();
    $("diagnose-log").replaceChildren();
    if (message) logLine($("diagnose-log"), message, "warn");
    $("keys-dialog").showModal();
  }
  function logLine(list, text, kind = "") {
    const li = document.createElement("li");
    li.textContent = text;
    if (kind) li.className = kind;
    list.append(li);
    return li;
  }
  function readPlanSettings() {
    const pages = Number($("page-count").value),
      minCuts = Number($("min-cut-count").value),
      maxCuts = Number($("max-cut-count").value);
    if (
      ![pages, minCuts, maxCuts].every(Number.isInteger) ||
      pages < 1 ||
      pages > 20 ||
      minCuts < 1 ||
      maxCuts > 8 ||
      maxCuts < minCuts ||
      pages * maxCuts > 48
    )
      throw Error("페이지 1~20, 컷 1~8, 최소 ≤ 최대, 페이지 × 최대 컷 ≤ 48로 설정해 줘.");
    state.planPages = pages;
    state.planMinCuts = minCuts;
    state.planMaxCuts = maxCuts;
    return { pages, minCuts, maxCuts };
  }
  /* Long novels: the field holds 60,000 characters, and one AI planning run makes at most 48 panels. */
  function storyCount() {
    const n = $("story").value.length,
      el = $("story-count");
    el.classList.toggle("warn", n >= 20000);
    el.textContent = !n
      ? ""
      : n >= 60000
        ? `${n.toLocaleString()} / 60,000자 · 칸이 꽉 찼어. 뒷부분은 들어가지 않았어. 장면별로 나눠서 넣어 줘.`
        : n >= 20000
          ? `${n.toLocaleString()} / 60,000자 · 한 번에 최대 48컷이라 많이 줄어들어. 장면별로 나눠서 하는 게 좋아.`
          : `${n.toLocaleString()}자`;
  }
  /* The last NovelAI problem stays under the writer until the next request works, so it can be read in full. */
  let writerNote = "",
    writerFrom = "", // where in NovelAI's reply the text was found, when it was not the usual place
    writerSent = ""; // which characters went to the writer last time
  /* The story writer's boxes follow the project (also after undo, redo and opening another project). */
  function renderWriter(boxes = true) {
    const w = state.writer,
      n = w.plots.length;
    if (boxes) {
      if ($("story-idea").value !== w.idea) $("story-idea").value = w.idea;
      if ($("plot-notes").value !== w.notes) $("plot-notes").value = w.notes;
      const plot = n ? w.plots[w.plotIndex].text : "";
      if ($("story-plot").value !== plot) $("story-plot").value = plot;
      if ($("story-output").value !== w.novel) $("story-output").value = w.novel;
      if ($("novel-notes").value !== w.novelNotes) $("novel-notes").value = w.novelNotes;
    }
    const notes = n ? w.plots[w.plotIndex].notes : "";
    $("plot-version").textContent = n ? `${w.plotIndex + 1}/${n}번째 버전${notes ? ` · 고친 내용: ${notes}` : ""}` : "아직 없음";
    $("plot-prev").disabled = busy || !n || w.plotIndex === 0;
    $("plot-next").disabled = busy || !n || w.plotIndex >= n - 1;
    $("writer-status").textContent =
      writerNote ||
      [w.novel ? `소설 ${w.novel.length.toLocaleString()}자${w.model ? ` · ${w.model}` : ""}` : w.model ? `쓰는 모델: ${w.model}` : "", writerSent, writerFrom ? `글을 읽은 곳: ${writerFrom}` : ""].filter(Boolean).join(" · ");
    $("novel-back").hidden = !w.novelPrev;
    $("novel-back").disabled = busy;
    $("writer-status").classList.toggle("warn", !!writerNote);
    const names = state.globals.cast.filter((c) => c.name && !w.helper.skip.includes(c.id)).map((c) => c.name);
    renderHelper();
    $("writer-use-cast").checked = w.useCast;
    $("writer-use-cast").disabled = !names.length && !w.useCast;
    $("writer-cast-names").textContent = names.length ? `(${names.join(", ")})` : "(목록이 비어 있어)";
    renderWriterAI();
  }
  /* NovelAI writes the novel (V6.18.1: Grok no longer does). Its model and 문체 설정 follow the project (the model
     is kept on this device); also run when the keys or the sharing change, since the model list depends on the token. */
  function renderWriterAI() {
    const w = state.writer;
    renderWriterModels("novelai");
    for (const [id, key] of [["writer-length", "length"], ["writer-genre", "genre"], ["writer-mood", "mood"], ["writer-pov", "pov"], ["writer-dialogue", "dialogue"]])
      if ($(id).value !== (w.style?.[key] || "")) $(id).value = w.style?.[key] || "";
    $("writer-ai-hint").textContent = "NovelAI 구독의 텍스트 생성으로 써서 Anlas가 안 들어. ‘⚙ API 연결’의 NovelAI 토큰을 써. 다 쓰면 앞뒤가 안 맞는 곳도 한 번 점검해.";
  }
  /* 소설 쓰는 모델: "자동" (what the backend tries first) and the models the chosen AI lists for this key, fetched
     once a visit when the writer is opened. The choice is kept on this device, like the planner's. */
  const writerModelLists = { grok: null, novelai: null };
  let writerModelWait = "";
  const writerModelKey = (prov) => (prov === "grok" ? "writerGrok" : "writerNai");
  function renderWriterModels(prov) {
    const sel = $("writer-model"),
      chosen = B.keys.status()[writerModelKey(prov)] || "",
      auto = B.writerAutoModel(prov),
      ids = [...new Set([...(chosen ? [chosen] : []), ...(writerModelLists[prov] || [])])],
      html = `<option value="">자동${auto ? ` (${esc(auto)})` : ""}</option>${ids.map((id) => `<option value="${esc(id)}">${esc(id)}</option>`).join("")}`;
    if (sel.dataset.html !== html) (sel.innerHTML = html), (sel.dataset.html = html);
    if (sel.value !== chosen) sel.value = chosen;
  }
  async function loadWriterModels(prov) {
    const st = B.keys.status();
    if (writerModelLists[prov] || writerModelWait === prov || !(prov === "grok" ? st.grok : st.novelai)) return;
    writerModelWait = prov;
    try {
      writerModelLists[prov] = await B.writerModels(prov);
    } finally {
      writerModelWait = "";
    }
    renderWriter(false);
  }
  /* The idea helper (소재 도우미): who is in this story, and the material drawn or chosen for them (topics.js).
     Nothing here asks an AI; only "이 소재로 쓰기" does. */
  const helperPeople = () => state.globals.cast.filter((c) => c.kind === "character" && !state.writer.helper.skip.includes(c.id));
  let helperShown = "";
  function renderHelper() {
    if (!M) {
      // topics.js did not load (a mistake while editing the material lists): hide the helper, keep the editor.
      if (!$("idea-helper").hidden) {
        $("idea-helper").hidden = true;
        console.error("소재 도우미: topics.js를 읽지 못했어. 목록 아래의 코드(NONHUMAN, PLACE_TAGS, parse …)가 지워졌는지 봐 줘.");
        setTimeout(() => toast("소재 도우미 목록(topics.js)을 읽지 못해서 도우미만 숨겼어. 나머지는 그대로 쓸 수 있어."), 0);
      }
      return;
    }
    const w = state.writer,
      h = w.helper,
      people = state.globals.cast.filter((c) => c.kind === "character");
    h.skip = h.skip.filter((id) => people.some((c) => c.id === id));
    const included = helperPeople(),
      ctx = M.context(included);
    // The pick follows the characters: an event they cannot carry any more is drawn again, a theme is cleared.
    Object.assign(h, M.settle(h, ctx));
    if (h.theme && !M.themeOffered(h.theme, ctx)) h.theme = "";
    $("idea-back").hidden = !w.ideaPrev;
    $("idea-again").hidden = !w.ideaFrom;
    $("idea-again").title = w.ideaFrom ? `같은 소재(${w.ideaFrom.theme || `${w.ideaFrom.place} + ${w.ideaFrom.event}`})로 아이디어만 다시 써` : "";
    const key = JSON.stringify([people.map((c) => [c.id, c.name]), h, ctx]);
    if (key === helperShown) return;
    helperShown = key;
    if ($("idea-helper").open !== h.open) $("idea-helper").open = h.open;
    $("helper-count").textContent = included.length ? `등장인물 ${included.length}명` : "등장인물 없음";
    $("helper-cast").innerHTML = people
      .map((c) => {
        const on = !h.skip.includes(c.id);
        return `<button type="button" class="helper-chip" data-helper-cast="${c.id}" aria-pressed="${on}">${on ? "✓ " : ""}${esc(c.name)}${on ? "" : " (뺌)"}</button>`;
      })
      .join("");
    $("helper-note").textContent = !people.length
      ? "등장인물이 없어서 이름 없는 ‘주인공’으로 써. 아래 ‘등장인물’에 넣어 두면 그 인물에 맞춰 써."
      : !included.length
        ? "모두 뺐어. 이름 없는 ‘주인공’으로 써."
        : `이름을 누르면 이번 이야기에서 빼. 지금 ${included.length}명에게 맞는 소재만 나와.`;
    const mix = h.tab !== "theme";
    $("helper-tab-mix").setAttribute("aria-selected", mix);
    $("helper-tab-theme").setAttribute("aria-selected", !mix);
    $("helper-mix").hidden = !mix;
    $("helper-theme").hidden = mix;
    const options = (groups, value, first = "") =>
      first +
      groups.map(([group, names]) => `<optgroup label="${esc(group)}">${names.map((n) => `<option${n === value ? " selected" : ""}>${esc(n)}</option>`).join("")}</optgroup>`).join("");
    // A locked side limits the other side's list to what goes with it.
    $("helper-place").innerHTML = options(M.grouped(M.places(h.lockEvent ? h.event : "")), h.place);
    $("helper-event").innerHTML = options(M.grouped(M.events(ctx, h.lockPlace ? h.place : "")), h.event);
    $("helper-theme-pick").innerHTML = options(M.grouped(M.themes(ctx)), h.theme, `<option value=""${h.theme ? "" : " selected"}>주제를 골라 줘</option>`);
    for (const [side, locked] of [["place", h.lockPlace], ["event", h.lockEvent]]) {
      $(`helper-${side}-lock`).setAttribute("aria-pressed", locked);
      $(`helper-${side}-lock`).textContent = locked ? "🔒 잠김" : "🔓 잠금";
      $(`helper-${side}-roll`).disabled = locked;
    }
    $("helper-roll").disabled = h.lockPlace && h.lockEvent;
  }
  function confirmReplace(message) {
    return confirm(message + "\n현재 작업은 실행 취소로 되돌릴 수 있어.");
  }
  /* Replaces the pages with a freshly planned storyboard and lays every page out. */
  function applyPlan(result, doneMessage) {
    // The plan arrives matched against the editor's cast (B.reconcileCast): entries that were already
    // there keep their number, name, look and outfit, and newcomers have numbers of their own.
    const before = state.globals.cast,
      cast = result.cast || before,
      pages = result.pages;
    const planInfo = { model: result.model || "", at: new Date().toISOString(), notes: result.notes || [] };
    const next = normalizeProject({ ...state, globals: { ...state.globals, cast }, scenes: result.scenes || [], planInfo, pages, layouts: [] });
    if (planInfo.notes.length) doneMessage += ` 등장인물과 상태 흐름 ${planInfo.notes.length}곳을 바로잡았어. ‘🔍 프롬프트 살펴보기’에서 볼 수 있어.`;
    const added = cast.length - before.length;
    if (added > 0) doneMessage += ` 등장인물 ${added}개를 목록에 더했어. 이야기 화면에서 생김새를 확인해 줘.`;
    layoutAll(next);
    placePending(next);
    remember();
    state = next;
    selected = [0, 0];
    refresh();
    persist();
    // Warnings come with the summary, not instead of it: the plan was applied either way.
    toast([doneMessage, ...(result.warnings || [])].join(" "), !!result.warnings?.length);
  }
  async function aiPlan(options = {}) {
    if (busy) return false;
    try {
      if (!state.story.trim()) throw Error("스토리를 먼저 입력해 줘.");
      const settings = readPlanSettings(),
        ai = B.planner();
      if (!ai.ready) {
        openPasteDialog(`${ai.name} 키가 없어서 채팅 AI 방식으로 안내할게. 키가 있으면 ‘⚙ API 연결’에 넣어 줘.`);
        return false;
      }
      if (!options.confirmed && !confirmReplace(`${ai.ro} 스토리를 컷으로 나누고 현재 컷과 이미지를 새 구성으로 교체할까?`))
        return false;
      setBusy(true, `${ai.i} 이야기를 컷으로 나누는 중…`);
      const began = Date.now();
      const r = await B.planWithAI({
        story: state.story,
        ...settings,
        direction: state.settings.direction,
        globals: state.globals,
        sfxLang: state.settings.sfxLang,
        narration: state.settings.narration,
        fillBlank: state.settings.fillBlankCast,
        split: state.settings.planSplit,
        // Long stories are planned in two steps: the storyboard, then every page's panels at the same time.
        onProgress: ({ step, done, total }) =>
          ($("busy-label").textContent = step === "outline" ? `${ai.i} 콘티를 짜는 중… (1/2 단계)` : `${ai.i} 페이지별 컷 내용을 쓰는 중… ${done}/${total}쪽 (2/2 단계)`),
      });
      applyPlan(r, `컷 나누기와 배치가 끝났어. 컷을 눌러 고칠 수 있어. (${r.model} · ${took(Date.now() - began)})`);
      status();
      return true;
    } catch (e) {
      toast(e.message, true);
      return false;
    } finally {
      setBusy(false);
    }
  }
  function openPasteDialog(note = "") {
    $("paste-status").textContent = note;
    $("chat-prompt-text").hidden = true;
    $("paste-dialog").showModal();
  }
  function applyPastedPlan() {
    try {
      const result = B.validatePlan(B.parsePlanText($("plan-paste").value), { cast: state.globals.cast, fillBlank: state.settings.fillBlankCast });
      if (!confirmReplace(`${result.pages.length}페이지 · ${result.pages.reduce((n, p) => n + p.panels.length, 0)}컷 구성으로 교체할까?`))
        return;
      applyPlan(result, "붙여넣은 컷 구성을 적용하고 배치했어.");
      $("plan-paste").value = "";
      $("paste-dialog").close();
      setPane("page");
    } catch (e) {
      $("paste-status").textContent = e.message;
    }
  }
  function manualPlan() {
    try {
      if (!state.story.trim()) throw Error("스토리를 먼저 입력해 줘.");
      const { pages, minCuts, maxCuts } = readPlanSettings();
      if (!confirmReplace("문장 단위로 새 컷을 만들까? 현재 컷과 이미지가 교체돼.")) return;
      const beats = state.story
        .split(/\n+|(?<=[.!?。！？])\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const total = Math.max(pages * minCuts, Math.min(pages * maxCuts, beats.length));
      const counts = Array(pages).fill(minCuts);
      for (let n = 0; n < total - pages * minCuts; n++) counts[n % pages]++;
      let cursor = 0;
      const newPages = counts.map((count) =>
        Array.from({ length: count }, () => {
          const start = Math.floor((cursor * beats.length) / total),
            end = Math.floor((++cursor * beats.length) / total);
          const p = { ...newPanel(), summary: beats.slice(start, end).join(" ") };
          return { ...p, ...L.infer(p) };
        }),
      );
      remember();
      state = layoutAll(normalizeProject({ ...state, pages: newPages, layouts: [] }));
      selected = [0, 0];
      refresh();
      persist();
      toast("문장 기준 초안을 만들었어. 빈 컷·태그는 직접 편집해 줘. AI 분석은 사용하지 않았어.");
    } catch (e) {
      toast(e.message, true);
    }
  }
  /* Next doujin-style alternative for this page. No AI involved, so it is instant and free. */
  function relayout() {
    if (busy) return;
    const pi = selected[0],
      current = layout(),
      auto = isAutoLayout(current);
    if (!auto && current.mode === "free" && !confirm("직접 고친 배치를 자동 배치로 바꿀까? 실행 취소로 되돌릴 수 있어."))
      return;
    remember();
    state.layouts[pi] = doujinFor(pi, auto ? (current.variant || 0) + 1 : 0);
    changed();
    renderSizeControls();
  }
  function relayoutAll() {
    if (busy) return;
    if (!confirm("모든 페이지를 동인지식으로 다시 배치할까? 직접 고친 배치도 바뀌어. 이미지와 프롬프트는 그대로야.")) return;
    remember();
    layoutAll();
    refresh();
    persist();
    toast("모든 페이지를 다시 배치했어.");
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    // Kept for a long while: a phone that asks "download?" first reads the file only after the answer,
    // and an address taken back too early leaves a file that stops in the middle.
    setTimeout(() => URL.revokeObjectURL(url), 600000);
  }
  const fileSize = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`);
  /* 파일 → 백업: the whole project as one JSON file. iPhone and iPad hand it to the share sheet (파일에 저장,
     AirDrop, a messenger), which takes the file as it is; elsewhere it is downloaded. */
  async function exportProject() {
    const blob = new Blob([JSON.stringify(state)], { type: "application/json" }),
      size = fileSize(blob.size),
      said = `백업 파일은 ${size}야. 옮긴 뒤 크기가 이보다 작으면 중간에 잘린 거니까 다시 받아 줘. API 키는 안 들어 있어.`;
    if (sharesPictures()) {
      const files = [new File([blob], "manga-studio-project.json", { type: "application/json" })];
      if (navigator.canShare?.({ files }))
        try {
          await navigator.share({ files });
          return toast(`백업을 넘겼어. ${said}`);
        } catch (e) {
          if (e?.name === "AbortError") return toast("백업을 취소했어.");
          if (e?.name === "NotAllowedError") return offerShare(files, `📦 백업 파일 내보내기 (${size})`, "백업 파일이 준비됐어. 화면 아래 ‘백업 파일 내보내기’를 눌러 줘.");
        }
    }
    download(blob, "manga-studio-project.json");
    toast(`프롬프트·레이아웃·이미지를 함께 저장했어. ${said}`);
  }
  /* A backup that was cut short on the way (a download that was interrupted, a message that clipped it). */
  function readBackup(text, bytes) {
    try {
      return JSON.parse(text);
    } catch (e) {
      if (!/[}\]]\s*$/.test(text.slice(-40)))
        throw Error(`이 백업 파일은 중간에 잘렸어 (${fileSize(bytes)}만 들어 있어). 옮기다가 끊긴 거라 이 파일로는 못 살려. 원래 기기에서 ‘파일 → 백업’으로 다시 받아서 옮겨 줘. 거기 작업은 그대로 있어.`);
      throw Error(`프로젝트 파일을 읽지 못했어. 이 사이트에서 받은 백업 JSON이 맞는지 봐 줘. (${e.message})`);
    }
  }
  function bitmap(src) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(Error("컷 이미지 파일을 읽지 못했어."));
      image.src = src;
    });
  }
  async function hydrateImages(project) {
    for (const p of project.pages.flat())
      for (const key of ["image", "breakoutImage"])
        if (p[key]) {
          const im = await bitmap(p[key].image);
          p[key].width = im.width;
          p[key].height = im.height;
        }
    return project;
  }
  /* One page as a PNG, exactly as it prints: frames, pictures, overlays, balloons, effects. */
  async function pageBlob(pageIndex) {
    const panels = clone(state.pages[pageIndex]),
      lay = clone(state.layouts[pageIndex]),
      settings = clone(state.settings);
    const canvas = document.createElement("canvas");
    canvas.width = L.W;
    canvas.height = L.H;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, L.W, L.H);
    const geo = L.geometry(lay, settings);
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i],
        pts = geo.polygons[i],
        path = () => {
          ctx.beginPath();
          pts.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.closePath();
        };
      ctx.save();
      path();
      ctx.clip();
      if (p.image) {
        const im = await bitmap(p.image.image),
          ir = imageRect({ width: im.width, height: im.height }, geo.boxes[i], p);
        ctx.drawImage(im, ir.x, ir.y, ir.w, ir.h);
      }
      ctx.restore();
      const width = p.border ?? settings.border;
      if (width) {
        path();
        ctx.lineWidth = width;
        ctx.lineJoin = "round";
        ctx.strokeStyle = settings.borderColor;
        ctx.stroke();
      }
    }
    // Transparent overlays are painted after ALL frames so they can cross gutters and frame borders.
    await ensureFonts().catch(() => {});
    for (let i = 0; i < panels.length; i++)
      if (panels[i].breakoutImage) {
        const p = panels[i],
          im = await bitmap(p.breakoutImage.image),
          ir = breakoutRect({ width: im.width, height: im.height }, geo.boxes[i], p);
        ctx.drawImage(im, ir.x, ir.y, ir.w, ir.h);
      }
    // Balloons, sound effects and stickers: same geometry as on screen.
    const fonts = fontChoice();
    panels.forEach((p, i) => {
      for (const group of T.groups(p.texts)) T.drawGroup(ctx, group.map((item) => T.layout(item, geo.boxes[i], measure, fonts)));
    });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw Error("PNG 변환에 실패했어.");
    return blob;
  }
  const pageFileName = (pi) => `manga-page-${String(pi + 1).padStart(2, "0")}.png`;
  /* iPhone and iPad keep downloads in Files, not in Photos: there the pictures go to the share sheet, whose
     "이미지 저장" puts them into Photos. Elsewhere they are downloaded (on Android they show up in the gallery). */
  const sharesPictures = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  async function deliverPictures(files) {
    if (sharesPictures() && navigator.canShare?.({ files })) {
      try {
        await navigator.share({ files });
        return "shared";
      } catch (e) {
        if (e?.name === "AbortError") return "cancelled";
        // Drawing the pages took longer than the tap counts for: one more tap opens the share sheet.
        if (e?.name === "NotAllowedError") {
          offerShare(files);
          return "offered";
        }
      }
    }
    for (const [i, file] of files.entries()) {
      if (i) await new Promise((r) => setTimeout(r, 400)); // browsers drop downloads started in the same instant
      download(file, file.name);
    }
    return "downloaded";
  }
  function offerShare(files, label = `📷 사진에 저장 (${files.length}장)`, hint = "그림이 준비됐어. 화면 아래 ‘사진에 저장’을 눌러 줘.") {
    const button = $("share-ready");
    button.hidden = false;
    button.textContent = label;
    button.onclick = async () => {
      button.hidden = true;
      try {
        await navigator.share({ files });
      } catch (e) {
        if (e?.name !== "AbortError") toast(`공유 창을 열지 못했어: ${e.message}`, true);
      }
    };
    toast(hint);
  }
  /* 저장: the page on screen, or every page, as PNG pictures. */
  async function savePages(which) {
    if (busy) return;
    $("save-menu").hidden = true;
    const pages = which === "all" ? state.pages.map((_, pi) => pi) : [selected[0]];
    setBusy(true, pages.length > 1 ? `페이지 ${pages.length}장을 PNG로 만드는 중…` : "페이지를 PNG로 만드는 중…");
    try {
      const files = [];
      for (const [n, pi] of pages.entries()) {
        if (pages.length > 1) $("busy-label").textContent = `페이지를 PNG로 만드는 중 ${n + 1}/${pages.length}`;
        files.push(new File([await pageBlob(pi)], pageFileName(pi), { type: "image/png" }));
      }
      setBusy(false);
      const how = await deliverPictures(files),
        what = pages.length > 1 ? `페이지 ${pages.length}장` : `${pages[0] + 1}쪽`;
      if (how === "downloaded") toast(`${what}을 PNG로 저장했어. 편집 표시와 컷 번호는 빼고, 그림이 없는 컷은 빈칸으로 저장돼.`);
      if (how === "shared") toast(`${what}을 공유 창으로 보냈어. ‘이미지 저장’을 누르면 사진 앱에 들어가.`);
    } catch (e) {
      toast(e.message, true);
    } finally {
      if (busy) setBusy(false);
    }
  }
  /* The page shown in the editor (the toolbar's PNG button). */
  const savePage = () => savePages("this");

  async function generate() {
    if (busy) return;
    const [pi, ci] = selected,
      cutLabel = label(),
      body = generationBody();
    if (!B.keys.get("novelai")) return openKeys("NovelAI 토큰을 먼저 넣어 줘.");
    // No question first: one picture, and the one it replaces comes back with ↶ (undo).
    const had = !!state.pages[pi][ci].image;
    setBusy(true, `${cutLabel} 컷을 NovelAI로 ${had ? "다시 " : ""}그리는 중… (${body.globals.width}×${body.globals.height})`);
    $("generate-status").textContent = `${cutLabel} 생성 요청 중…`;
    try {
      const image = await renderPanelImage(pi, ci);
      remember();
      state.pages[pi][ci].image = image;
      changed();
      renderEditor();
      $("generate-status").textContent = `${cutLabel} 생성 완료.`;
      toast(had ? `${cutLabel} 컷을 다시 그렸어. 전 그림이 나으면 ↶ 실행 취소를 눌러.` : `${cutLabel} 컷을 그렸어.`);
    } catch (e) {
      $("generate-status").textContent = e.message;
      toast(e.message, true);
    } finally {
      setBusy(false);
      refreshAnlas();
    }
  }
  /* ---- ✦ AI로 고치기: the story AI sets one panel's composition and prompt again, on the user's request ----
     One undo step brings back both the old settings and the old picture. */
  /* What is written in a panel for the reader: balloons and captions (not sound effects or marks). */
  const isTalk = (t) => T.BALLOONS.includes(t.kind) || t.kind === "caption",
    TALK_TONE = { speech: "speech", shout: "shout", thought: "thought", inner: "inner", narration: "narration", caption: "narration" },
    // how a balloon reads to the story AI: a wavy speech balloon is a whisper
    talkTone = (t) => (t.kind === "speech" && t.shape === "wavy" ? "whisper" : TALK_TONE[t.kind]),
    // what the planner's lines become in this project
    letteringKinds = () => ({ thought: state.settings.thoughtKind, narration: state.settings.narrationKind, variety: state.settings.balloonVariety });
  let fixDraft = { uid: "", text: "" }, // what was typed, kept when the request fails
    lastFix = null; // { fixes: Map(panel uid → time), entry }: the fix whose result is shown above the page
  function neighbour(pi, ci, step) {
    const flat = state.pages.flatMap((panels, a) => panels.map((p, b) => ({ p, a, b }))),
      n = flat[flat.findIndex((v) => v.a === pi && v.b === ci) + step];
    return n ? { summary: n.p.summary, camera: n.p.camera, sameScene: !!n.p.scene && n.p.scene === state.pages[pi][ci].scene } : null;
  }
  const fixChanges = (changes) =>
    `<ul class="fix-changes">${changes.map((c) => `<li><b>${esc(c.label)}</b> ${c.before ? `<s>${esc(c.before)}</s>` : `<span class="muted">(없음)</span>`} → ${c.after ? `<span class="fix-new">${esc(c.after)}</span>` : `<span class="muted">(뺌)</span>`}</li>`).join("")}</ul>`;
  function openFix() {
    if (busy) return;
    const ai = B.planner(),
      p = panel();
    if (!ai.ready) return openKeys(`컷을 AI로 고치려면 ${ai.name} 키가 필요해.`);
    $("fix-title").textContent = `${label()} 컷 AI로 고치기`;
    $("fix-intro").textContent = `${ai.name}에게 이 컷의 내용, 앞뒤 컷, 지금 프롬프트를 보내고 구도와 프롬프트를 다시 받아.`;
    $("fix-request").value = fixDraft.uid === p.uid ? fixDraft.text : "";
    $("fix-picture").disabled = !p.image;
    $("fix-picture").checked = !!p.image && state.settings.fixPicture;
    $("fix-picture-label").textContent = p.image ? `지금 그림도 보여 주기 (이 컷 그림이 ${ai.ro} 전송돼)` : "지금 그림도 보여 주기 (아직 그림이 없는 컷이야)";
    $("fix-redraw").checked = state.settings.fixRedraw;
    $("fix-redraw-label").textContent = B.keys.get("novelai") ? "고친 뒤 바로 다시 그리기" : "고친 뒤 바로 다시 그리기 (NovelAI 토큰이 없어서 설정만 고쳐)";
    $("fix-last").hidden = !p.fix;
    if (p.fix)
      $("fix-last").innerHTML = `<details class="compact-detail"><summary>지난번에 고친 것${p.fix.request ? ` · “${esc(p.fix.request.slice(0, 40))}${p.fix.request.length > 40 ? "…" : ""}”` : ""}</summary>${p.fix.note ? `<p>${esc(p.fix.note)}</p>` : ""}${p.fix.advice ? `<p class="fix-advice">${esc(p.fix.advice)}</p>` : ""}${fixChanges(p.fix.changes)}</details>`;
    $("fix-status").textContent = "";
    $("fix-dialog").showModal();
  }
  /* Ask the story AI about one panel. Reads the project, changes nothing. */
  async function askFix(pi, ci, request, showPicture, ai, room) {
    const p = state.pages[pi][ci],
      body = generationBody(pi, ci),
      earlier = {};
    // where a cast member who is not in this panel was last seen, in case the AI brings them into the frame
    for (const c of state.globals.cast) {
      if (p.actors.some((a) => a.id === c.id)) continue;
      const seen = previousActor(c.id, pi, ci);
      if (seen) earlier[c.id] = { states: seen.actor.states, sameScene: seen.scene === p.scene };
    }
    return B.fixPanel({
      body,
      request,
      jpeg: showPicture && p.image ? await panelSnapshot(pi, ci, L.geometry(state.layouts[pi], state.settings).boxes[ci]) : null,
      lines: p.texts.filter(isTalk).map((t) => ({ speaker: t.speaker || 0, text: t.text.replace(/\n/g, " "), tone: talkTone(t) })),
      before: neighbour(pi, ci, -1),
      after: neighbour(pi, ci, 1),
      earlier,
      room,
      effort: state.settings.effort,
      ai: ai.id,
    });
  }
  /* Put the AI's answer into the panel (and panels added beside it). The caller has stored the undo step.
     → { pictureChanged, extras: [panel], pending: a picture is waiting to be drawn, did: what changed in words } */
  function applyFixed(pi, p, fixed, request) {
    // Does the picture have to be drawn again? Not when only the words changed.
    const pictureChanged = B.FIX_FIELDS.some((k) => (p[k] || "") !== fixed.panel[k]) || JSON.stringify(p.actors) !== JSON.stringify(fixed.panel.actors),
      kinds = letteringKinds(),
      changes = [...fixed.changes];
    for (const k of B.FIX_FIELDS) p[k] = fixed.panel[k];
    p.actors = fixed.panel.actors;
    p.summary = fixed.panel.summary ?? p.summary;
    if (pictureChanged && p.custom) {
      // the fields were set again: a prompt box rewritten by hand would hide that
      delete p.custom;
      changes.push({ label: "직접 고친 프롬프트 칸", before: "고친 글 그대로 보냄", after: "자동으로 되돌림" });
    }
    if (fixed.lines) {
      // A line that stays keeps its balloon as it is (place, body, colours). A line whose words stay but
      // whose tone changes gets a new balloon in the old one's place. New lines are placed by rule.
      const old = p.texts.filter(isTalk),
        fresh = fixed.lines.flatMap((line) => {
          const made = T.fromPlan([line], [], kinds)[0];
          if (!made) return [];
          const i = old.findIndex((o) => (o.speaker || 0) === made.speaker && o.text.replace(/\s+/g, "") === made.text.replace(/\s+/g, ""));
          if (i < 0) return [made];
          const [was] = old.splice(i, 1);
          return [talkTone(was) === line.tone ? was : Object.assign(made, { x: was.x, y: was.y, placed: was.placed, manual: was.manual, tailAngle: was.tailAngle })];
        });
      p.texts = [...fresh, ...p.texts.filter((t) => !isTalk(t))].slice(0, 24);
    }
    // panels added beside this one
    const extras = [];
    let at = state.pages[pi].indexOf(p);
    for (const extra of fixed.added) {
      if (state.pages[pi].length >= 8) break;
      const made = { ...emptyPanel(), ...extra.panel, scene: p.scene, texts: T.fromPlan(extra.lines, [], kinds) },
        index = extra.where === "before" ? at : at + 1 + extras.filter((x) => x.where === "after").length;
      state.pages[pi].splice(index, 0, made);
      if (extra.where === "before") at++;
      extras.push({ where: extra.where, panel: made });
      const l = state.layouts[pi];
      if (!isAutoLayout(l) && l.mode === "free") {
        L.addFreeRect(l);
        l.rects.splice(index, 0, l.rects.pop());
      }
    }
    if (extras.length) {
      const l = state.layouts[pi];
      if (isAutoLayout(l)) state.layouts[pi] = doujinFor(pi, l.variant || 0);
      else if (l.mode !== "free") state.layouts[pi] = L.auto(state.pages[pi]);
    }
    if (fixed.lines || extras.length) placePending(state);
    const pending = pictureChanged || extras.length > 0;
    p.fix = { request, note: fixed.note, advice: fixed.advice, changes, model: fixed.model || "", at: new Date().toISOString(), sawPicture: fixed.sawPicture, drawn: !pending };
    return {
      pictureChanged,
      extras: extras.map((x) => x.panel),
      pending,
      did: [pictureChanged ? "설정" : "", fixed.lines ? "글" : "", extras.length ? `컷 ${extras.length}개 추가` : ""].filter(Boolean).join(" · ") || "설정",
    };
  }
  async function fixCut() {
    if (busy) return;
    const [pi, ci] = selected,
      p = state.pages[pi][ci],
      ai = B.planner(),
      request = $("fix-request").value.trim(),
      showPicture = !!p.image && $("fix-picture").checked,
      redraw = $("fix-redraw").checked,
      cutLabel = label();
    if (!request && !showPicture) return ($("fix-status").textContent = p.image ? "어떻게 바꿀지 적어 줘. 그림을 보여 주면 비워 둬도 돼. AI가 그림을 보고 알아서 고쳐." : "어떻게 바꿀지 적어 줘.");
    if (p.image) state.settings.fixPicture = showPicture;
    state.settings.fixRedraw = redraw;
    fixDraft = { uid: p.uid, text: request };
    $("fix-dialog").close();
    const entry = historyEntry();
    setBusy(true, `${ai.i} ${cutLabel} 컷을 ${showPicture ? "그림과 같이 " : ""}다시 보는 중…`);
    try {
      const fixed = await askFix(pi, ci, request, showPicture, ai, 8 - state.pages[pi].length);
      if (!fixed.changes.length) return toast(`${ai.i} ${cutLabel} 컷에서 바꿀 게 없다고 했어. ${fixed.advice || fixed.note || "요청을 더 자세히 적어 줘."}`, true);
      remember(entry);
      const done = applyFixed(pi, p, fixed, request);
      if (done.extras.length) selected = [pi, state.pages[pi].indexOf(p)];
      fixDraft = { uid: "", text: "" };
      lastFix = { fixes: new Map([[p.uid, p.fix.at]]), entry };
      changed();
      renderEditor();
      renderTextBar();
      let drawError = "",
        drew = 0;
      if (done.pending && redraw && B.keys.get("novelai")) {
        const jobs = [...(done.pictureChanged ? [p] : []), ...done.extras];
        try {
          for (const [n, target] of jobs.entries()) {
            $("busy-label").textContent = jobs.length > 1 ? `고친 설정으로 그리는 중 ${n + 1}/${jobs.length}` : `${cutLabel} 컷을 고친 설정으로 다시 그리는 중…`;
            target.image = await renderPanelImage(pi, state.pages[pi].indexOf(target));
            drew++;
            changed();
          }
          p.fix.drawn = true;
          changed();
          renderEditor();
        } catch (e) {
          drawError = e.message;
        }
      }
      const did = done.did;
      if (drawError) toast(`${cutLabel} 컷은 고쳤는데 (${did}) 그림은 ${drew ? `${drew}장만 그렸어` : "못 그렸어"}: ${drawError}`, true);
      else if (!done.pending) toast(`${cutLabel} 컷의 ${did}을 고쳤어. 그림은 그대로야. 전이 나으면 ↶ 되돌리기를 눌러.`);
      else toast(p.fix.drawn ? `${cutLabel} 컷을 고치고 (${did}) ${drew > 1 ? `${drew}장을 ` : "다시 "}그렸어. 전이 나으면 ↶ 되돌리기를 눌러.` : `${cutLabel} 컷을 고쳤어 (${did}). 바뀐 걸 보고 ‘다시 그리기’를 눌러 줘.`);
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
      renderFixResult();
      refreshAnlas();
    }
  }
  /* ---- ✦ 같이 고치기: several panels of one page, each asked about on its own, changed together ----
     One request for all of them, and a line of its own for any panel that needs one. One undo step. */
  let manyDraft = { common: "", own: new Map() }; // what was typed, by panel uid, kept while the page is open
  function openFixMany() {
    if (busy) return;
    const ai = B.planner(),
      pi = selected[0],
      cuts = [...pick.cuts].sort((a, b) => a - b);
    if (cuts.length < 1) return toast("고칠 컷을 눌러서 골라 줘. 초록 체크가 붙은 컷만 고쳐.");
    if (!ai.ready) return openKeys(`컷을 AI로 고치려면 ${ai.name} 키가 필요해.`);
    const withPicture = cuts.filter((ci) => state.pages[pi][ci].image).length;
    $("fixmany-title").textContent = `고른 ${cuts.length}컷 같이 고치기`;
    $("fixmany-intro").textContent = `${ai.name}에게 컷마다 내용, 앞뒤 컷, 지금 프롬프트를 보내고 구도와 프롬프트를 다시 받아. 한 번에 세 컷씩 물어봐.`;
    $("fixmany-request").value = manyDraft.common;
    $("fixmany-list").innerHTML = cuts
      .map((ci) => {
        const p = state.pages[pi][ci];
        return `<label class="fixmany-row"><span class="fixmany-name"><b>${pi + 1}-${ci + 1}</b> ${esc((p.summary || "내용 없는 컷").slice(0, 60))}</span><input class="field" type="text" maxlength="400" data-fixmany="${esc(p.uid)}" value="${esc(manyDraft.own.get(p.uid) || "")}" placeholder="이 컷만: 예) 손 클로즈업으로"></label>`;
      })
      .join("");
    $("fixmany-picture").disabled = !withPicture;
    $("fixmany-picture").checked = !!withPicture && state.settings.fixPicture;
    $("fixmany-picture-label").textContent = withPicture ? `지금 그림도 보여 주기 (그림 ${withPicture}장이 ${ai.ro} 전송돼)` : "지금 그림도 보여 주기 (그림이 있는 컷이 없어)";
    $("fixmany-redraw").checked = state.settings.fixRedraw;
    $("fixmany-redraw-label").textContent = B.keys.get("novelai") ? "고친 뒤 바로 다시 그리기" : "고친 뒤 바로 다시 그리기 (NovelAI 토큰이 없어서 설정만 고쳐)";
    $("fixmany-go").textContent = `✦ ${cuts.length}컷 같이 고치기`;
    $("fixmany-status").textContent = "";
    $("fixmany-dialog").showModal();
  }
  async function fixMany() {
    if (busy) return;
    const ai = B.planner(),
      pi = selected[0],
      common = $("fixmany-request").value.trim(),
      own = new Map([...$("fixmany-list").querySelectorAll("[data-fixmany]")].map((el) => [el.dataset.fixmany, el.value.trim()])),
      showPicture = $("fixmany-picture").checked,
      redraw = $("fixmany-redraw").checked,
      targets = [...pick.cuts].sort((a, b) => a - b).map((ci) => state.pages[pi][ci]).filter(Boolean),
      requestOf = (p) => [common, own.get(p.uid) ? `이 컷만: ${own.get(p.uid)}` : ""].filter(Boolean).join("\n"),
      silent = targets.filter((p) => !requestOf(p) && !(showPicture && p.image));
    manyDraft = { common, own };
    if (silent.length)
      return ($("fixmany-status").textContent = `${silent.map((p) => `${pi + 1}-${state.pages[pi].indexOf(p) + 1}`).join(", ")} 컷은 어떻게 바꿀지 안 적혀 있어. 위 칸에 전부에 할 말을 적거나, 그 컷 칸에 적어 줘.${silent.some((p) => p.image) ? " 그림을 보여 주면 비워 둬도 돼." : ""}`);
    if (targets.some((p) => p.image)) state.settings.fixPicture = showPicture;
    state.settings.fixRedraw = redraw;
    $("fixmany-dialog").close();
    pick = { on: false, page: pi, cuts: new Set() };
    const entry = historyEntry(),
      total = targets.length,
      answers = new Map(), // panel → the AI's answer, or an Error
      nameOf = (p) => `${pi + 1}-${state.pages[pi].indexOf(p) + 1}`;
    batch = { stop: false };
    setBusy(true, `${ai.i} ${total}컷을 다시 보는 중 0/${total}`);
    $("stop-batch").hidden = false;
    renderCanvas();
    let asked = 0,
      drew = 0,
      drawError = "";
    const fixedPanels = [],
      jobs = [];
    try {
      // 1. ask: three panels at a time, nothing in the project changes yet
      const queue = [...targets];
      await Promise.all(
        Array.from({ length: Math.min(3, queue.length) }, async () => {
          while (queue.length && !batch.stop) {
            const p = queue.shift();
            try {
              answers.set(p, await askFix(pi, state.pages[pi].indexOf(p), requestOf(p), showPicture, ai, 0));
            } catch (e) {
              answers.set(p, e);
            }
            $("busy-label").textContent = `${ai.i} ${total}컷을 다시 보는 중 ${++asked}/${total}`;
          }
        }),
      );
      // 2. change: every panel the AI had something for, as one undo step
      const fixes = new Map();
      for (const p of targets) {
        const fixed = answers.get(p);
        if (!fixed || fixed instanceof Error || !fixed.changes.length) continue;
        if (!fixedPanels.length) remember(entry);
        const done = applyFixed(pi, p, { ...fixed, added: [] }, requestOf(p));
        fixedPanels.push(p);
        fixes.set(p.uid, p.fix.at);
        if (done.pending) jobs.push(p);
      }
      if (fixedPanels.length) {
        manyDraft = { common: "", own: new Map() };
        lastFix = { fixes, entry };
        selected = [pi, state.pages[pi].indexOf(fixedPanels[0])];
        changed();
        renderEditor();
        renderTextBar();
      }
      // 3. draw the ones whose picture settings changed
      if (jobs.length && redraw && B.keys.get("novelai") && !batch.stop)
        try {
          for (const p of jobs) {
            if (batch.stop) break;
            $("busy-label").textContent = `고친 설정으로 그리는 중 ${drew + 1}/${jobs.length} · ${nameOf(p)} 컷`;
            p.image = await renderPanelImage(pi, state.pages[pi].indexOf(p));
            p.fix.drawn = true;
            drew++;
            changed();
          }
        } catch (e) {
          drawError = e.message;
        }
    } finally {
      const stopped = batch.stop;
      batch = null;
      $("stop-batch").hidden = true;
      setBusy(false);
      refresh();
      renderFixResult();
      refreshAnlas();
      const failed = targets.filter((p) => answers.get(p) instanceof Error),
        same = targets.filter((p) => answers.get(p) && !(answers.get(p) instanceof Error) && !answers.get(p).changes.length),
        waiting = jobs.length - drew,
        parts = [
          fixedPanels.length ? `${fixedPanels.length}컷을 고쳤어${drew ? ` (${drew}장 다시 그림)` : ""}.` : "고친 컷이 없어.",
          waiting > 0 && !drawError ? `${waiting}컷은 아직 다시 안 그렸어. ‘☑ 여러 컷’으로 골라서 다시 그려 줘.` : "",
          drawError ? `그림은 ${drew}/${jobs.length}장에서 멈췄어: ${drawError}` : "",
          same.length ? `${same.map(nameOf).join(", ")} 컷은 바꿀 게 없대.` : "",
          failed.length ? `${failed.map(nameOf).join(", ")} 컷은 실패했어: ${answers.get(failed[0]).message}` : "",
          stopped ? "중지했어." : "",
          fixedPanels.length ? "전이 나으면 ↶ 한 번에 전부 돌아와." : "",
        ].filter(Boolean);
      toast(parts.join(" "), !fixedPanels.length || !!drawError || failed.length > 0);
    }
  }
  /* What the last fix did, above the page, while a panel it changed is selected and the fix is still in place. */
  function renderFixResult() {
    const p = state.pages[selected[0]]?.[selected[1]],
      show = !!lastFix && !!p?.fix && lastFix.fixes.get(p.uid) === p.fix.at,
      box = $("fix-result");
    box.hidden = !show;
    if (!show) return;
    const f = p.fix,
      many = lastFix.fixes.size,
      canUndo = undoStack[undoStack.length - 1] === lastFix.entry;
    box.innerHTML = `<div class="fix-result-head"><strong>✦ ${label()} 컷을 고쳤어${many > 1 ? ` · 같이 고친 ${many}컷 중 하나` : ""}${f.drawn ? "" : " · 아직 다시 안 그렸어"}</strong><span class="fix-result-actions">${canUndo ? `<button type="button" class="btn small" data-fix-undo>↶ ${many > 1 ? `${many}컷 전부 되돌리기` : "되돌리기"}</button>` : ""}<button type="button" class="icon-btn" data-fix-close aria-label="닫기">×</button></span></div>${
      f.note ? `<p class="fix-note">${esc(f.note)}</p>` : ""
    }${f.advice ? `<p class="fix-advice"><b>직접 고칠 것</b> ${esc(f.advice)}</p>` : ""}<details class="compact-detail"><summary>바꾼 것 ${f.changes.length}개</summary>${fixChanges(f.changes)}</details>`;
  }
  /* Draws every panel that has no picture yet, one after another. */
  async function generateAll(options = {}) {
    if (busy) return;
    if (!B.keys.get("novelai")) return openKeys("NovelAI 토큰을 넣으면 그림까지 자동으로 그려.");
    // options.targets: panels chosen by hand ([page, panel] pairs), drawn again whether or not they have a picture
    const chosen = Array.isArray(options.targets),
      targets = chosen ? options.targets : [];
    if (!chosen) state.pages.forEach((p, pi) => p.forEach((v, ci) => v.image || targets.push([pi, ci])));
    if (!targets.length)
      return toast(chosen ? "다시 그릴 컷을 골라 줘." : "이미지가 없는 컷이 없어. 다시 그리려면 컷을 고르고 ‘다시 그리기’를 누르거나, ‘☑ 여러 컷’으로 여러 개를 골라 줘.");
    const usingReference = B.MODELS[state.globals.model]?.referenceFit && targets.some(([pi, ci]) => panelReference(state.pages[pi][ci]));
    if (
      !options.confirmed &&
      !chosen &&
      !confirm(
        `이미지가 없는 컷 ${targets.length}개를 NovelAI로 차례대로 그릴까?\n설정에 따라 Anlas가 들 수 있어.${usingReference ? " 레퍼런스 그림을 쓰면 컷마다 Anlas가 추가로 들 수 있어." : ""}\n도중에 ‘중지’를 누르면 그린 데까지 남아.`,
      )
    )
      return;
    batch = { stop: false };
    const pause = async (ms) => {
      for (let t = 0; t < ms && !batch.stop; t += 250) await sleep(250);
    };
    let done = 0,
      failure = null;
    let finished = false;
    const anlasBefore = await refreshAnlas();
    remember();
    setPane("page");
    setBusy(true, `그리는 중 0/${targets.length}`);
    $("stop-batch").hidden = false;
    try {
      for (const [pi, ci] of targets) {
        if (batch.stop) break;
        selected = [pi, ci];
        renderTabs();
        renderCanvas();
        for (let attempt = 0; ; attempt++) {
          $("busy-label").textContent = `그리는 중 ${done + 1}/${targets.length} · ${pi + 1}-${ci + 1} 컷`;
          try {
            state.pages[pi][ci].image = await renderPanelImage(pi, ci);
            break;
          } catch (e) {
            if (!e.retryable || attempt >= 4 || batch.stop) throw e;
            // Busy server or usage limit: wait longer each time, then try the same panel again.
            const wait = (window.MangaStudioTest?.retryWait ?? 15) * (attempt + 1);
            $("busy-label").textContent = `잠시 쉬는 중 (${wait}초 뒤 다시 시도) · ${done}/${targets.length} 완료`;
            await pause(wait * 1000);
            if (batch.stop) throw e;
          }
        }
        done++;
        if (done % 3 === 0) refreshAnlas();
        renderTabs();
        renderCanvas();
        persist();
        await pause(900);
      }
    } catch (e) {
      failure = e;
    } finally {
      const stopped = batch.stop;
      batch = null;
      $("stop-batch").hidden = true;
      if (!done) undoStack.pop();
      setBusy(false);
      refresh();
      const anlasAfter = await refreshAnlas(),
        spent = anlasBefore != null && anlasAfter != null ? anlasBefore - anlasAfter : null,
        summary = `${done}/${targets.length}컷을 그렸어.${spent == null ? "" : spent > 0 ? ` Anlas ${spent.toLocaleString()} 사용, ${anlasAfter.toLocaleString()} 남음.` : ` Anlas는 안 들었어 (${anlasAfter.toLocaleString()} 남음).`}`;
      $("batch-status").textContent = failure
        ? `${summary} 멈춘 이유: ${failure.message}`
        : stopped
          ? `${summary} 중지했어. ‘빈 컷 모두 그리기’를 다시 누르면 이어서 그려.`
          : chosen
            ? `${summary} 전이 나으면 ↶ 되돌리기 한 번이면 돼.`
            : `${summary} 마음에 안 드는 컷은 골라서 다시 그려 줘.`;
      toast($("batch-status").textContent, !!failure);
      finished = !failure && !stopped && done === targets.length;
    }
    // The pages drawn in this batch, when every empty panel got its picture.
    return finished ? [...new Set(targets.map(([pi]) => pi))] : null;
  }
  /* One button: story → panels → layout → pictures. Steps without a key are skipped. */
  async function quickMake() {
    if (busy) return;
    try {
      if (!state.story.trim()) throw Error("스토리를 먼저 입력해 줘.");
      readPlanSettings();
    } catch (e) {
      return toast(e.message, true);
    }
    const s = B.keys.status(),
      ai = B.planner();
    if (!ai.ready)
      return openPasteDialog(
        `${ai.name} 키가 없어서 컷 나누기는 채팅 AI 방식으로 할게. 적용한 다음 원고 화면의 ‘빈 컷 모두 그리기’를 누르면 그림까지 이어져.`,
      );
    const most = state.planPages * state.planMaxCuts;
    if (
      !confirm(
        `스토리를 컷으로 나누고 배치한 다음, ${s.novelai ? `그림을 최대 ${most}장 그릴게.` : "거기서 멈출게. (NovelAI 토큰이 없어서 그림은 건너뛰어)"}\n현재 컷과 이미지는 새 구성으로 교체돼. 실행 취소로 되돌릴 수 있어.${s.novelai ? "\n그림은 설정에 따라 Anlas가 들 수 있어." : ""}${s.novelai && state.settings.smartPlace ? `\n다 그리면 말풍선 자리를 잡으려고 줄인 컷 그림을 ${ai.ro} 보내. (말풍선 모드의 ‘쓰는 법 · 설정’에서 끌 수 있어)` : ""}`,
      )
    )
      return;
    if ((await aiPlan({ confirmed: true })) && s.novelai) {
      const drawn = await generateAll({ confirmed: true });
      // With the pictures in place, let the story AI move the balloons off the faces (unless switched off).
      const moved = state.settings.smartPlace
        ? await smartPlace(
            state.pages.map((_, pi) => pi),
            { nested: true },
          )
        : 0;
      if (moved) $("batch-status").textContent += ` 말풍선 ${moved}개는 그림을 보고 자리를 잡았어.`;
      // Sound effects wait: they are added on request, when the panels are the way they stay.
      if (drawn && state.settings.sfxAfter) {
        $("batch-status").textContent += " 효과음은 컷을 다 고친 뒤 ‘♪ 효과음 한꺼번에 넣기’를 눌러 줘.";
        toast($("batch-status").textContent);
      }
    } else setPane("page");
  }
  function setPane(name) {
    document.body.dataset.pane = name;
    document
      .querySelectorAll("#pane-nav button")
      .forEach((b) => b.classList.toggle("active", b.dataset.pane === name));
    if (name === "page") renderCanvas();
  }
  async function insertImage(file, destination) {
    if (busy) return;
    const [pi, ci] = destination,
      target = state.pages[pi]?.[ci];
    if (!target) return toast("이미지를 넣을 컷을 선택해 줘.", true);
    if (file.size > 30_000_000 || !["image/png", "image/jpeg", "image/webp"].includes(file.type))
      return toast("30MB 이하 PNG·JPEG·WebP를 선택해 줘.", true);
    if (target.image && !confirm(`${pi + 1}-${ci + 1} 컷의 기존 이미지를 바꿀까?`)) return;
    setBusy(true, "이미지를 읽는 중…");
    try {
      const source = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(Error("파일 읽기에 실패했어."));
        r.readAsDataURL(file);
      });
      const im = await bitmap(source),
        clean = safeImage({ image: source, width: im.width, height: im.height });
      remember();
      target.image = clean;
      selected = [pi, ci];
      changed();
      renderEditor();
      toast(`${pi + 1}-${ci + 1} 컷에 이미지를 넣었어.`);
    } catch (e) {
      toast(e.message || "이미지를 읽지 못했어.", true);
    } finally {
      setBusy(false);
    }
  }
  function bind() {
    $("prompt-tab").onclick = () => tab("prompt");
    $("layout-tab").onclick = () => tab("layout");
    $("undo").onclick = () => restoreHistory(undoStack, redoStack);
    $("redo").onclick = () => restoreHistory(redoStack, undoStack);
    document.addEventListener("keydown", (e) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "z" &&
        !["INPUT", "TEXTAREA"].includes(e.target.tagName)
      ) {
        e.preventDefault();
        restoreHistory(e.shiftKey ? redoStack : undoStack, e.shiftKey ? undoStack : redoStack);
      }
    });
    // One undo snapshot per field focus, not per keystroke.
    document
      .querySelectorAll(
        "[data-panel],[data-global],[data-setting],#story,#direction,#panel-width,#panel-height,#row-slant,#panel-border,#auto-ratio,#image-zoom,#free-x,#free-y,#free-w,#free-h,#slant-top,#slant-bottom,#slant-left,#slant-right,#borderless,#free-snap,#snap-distance,#breakout-scale,#breakout-x,#breakout-y,#text-content,#text-size,#text-rot",
      )
      .forEach((el) =>
        el.addEventListener("focus", () => {
          if (!busy) remember();
        }),
      );
    document.querySelectorAll("[data-panel]").forEach((el) =>
      el.addEventListener("input", () => {
        const key = el.dataset.panel;
        panel()[key] =
          el.type === "checkbox"
            ? el.checked
            : ["importance", "focusX", "focusY"].includes(key)
              ? Number(el.value)
              : el.value;
        $("importance-value").textContent = `${panel().importance} / 5`;
        // Importance, beat and aspect drive the automatic layout, so rebuild it right away.
        if (["importance", "beat", "aspect"].includes(key) && isAutoLayout(layout())) {
          state.layouts[selected[0]] = doujinFor(selected[0], layout().variant || 0);
          renderSizeControls();
        }
        changed();
      }),
    );
    document.querySelectorAll("[data-global]").forEach((el) =>
      el.addEventListener("input", () => {
        const key = el.dataset.global;
        state.globals[key] =
          el.type === "checkbox"
            ? el.checked
            : typeof globalDefaults[key] === "number"
              ? Number(el.value)
              : el.value;
        if (key === "model") {
          // Each model family has its own recommended guidance value.
          state.globals.scale = B.MODELS[el.value]?.scale ?? state.globals.scale;
          syncBasics();
          toast(`모델을 바꿔서 Guidance를 권장값 ${state.globals.scale}(으)로 맞췄어.`);
        }
        persist();
        renderPrompt();
      }),
    );
    document.querySelectorAll("[data-setting]").forEach((el) =>
      el.addEventListener("input", () => {
        const key = el.dataset.setting;
        if (key === "borderColor") state.settings[key] = el.value;
        else state.settings[key] = L.clamp(el.value, Number(el.min), Number(el.max));
        if (["gapX", "gapY", "margin"].includes(key)) refreshAutoLayouts();
        changed();
        renderSizeControls();
      }),
    );
    // ---- story writer: idea → plot (with versions) → revisions → novel → the story box ----
    const writer = () => state.writer;
    $("story-idea").oninput = () => ((writer().idea = $("story-idea").value.slice(0, 5000)), persist());
    $("plot-notes").oninput = () => ((writer().notes = $("plot-notes").value.slice(0, 2000)), persist());
    $("story-plot").oninput = () => {
      const w = writer(),
        text = $("story-plot").value.slice(0, 20000);
      // Typing into the plot edits the version on screen; typing into an empty box starts version 1.
      if (w.plots.length) w.plots[w.plotIndex].text = text;
      else if (text.trim()) (w.plots.push({ text, notes: "" }), (w.plotIndex = 0));
      renderWriter(false);
      persist();
    };
    $("story-output").oninput = () => ((writer().novel = $("story-output").value.slice(0, 60000)), renderWriter(false), persist());
    const stepPlot = (d) => {
      const w = writer();
      if (!w.plots.length) return;
      w.plotIndex = L.clamp(w.plotIndex + d, 0, w.plots.length - 1);
      renderWriter();
      persist();
    };
    $("plot-prev").onclick = () => stepPlot(-1);
    $("plot-next").onclick = () => stepPlot(1);
    const writerCall = async (label, job) => {
      if (busy) return;
      setBusy(true, label);
      try {
        await job();
        writerNote = "";
      } catch (e) {
        if (e.provider) writerNote = "⚠ " + e.message; // the AI's answer, kept on screen; a missing idea is only a toast
        toast(e.message || "요청이 실패했어.", true);
      } finally {
        setBusy(false);
        renderWriter();
      }
    };
    /* Who the writer is told about. With ‘등장인물 목록의 인물로 쓰기’ on: the cast list, less those sitting this
       story out. Off: only the cast members the idea, the plot or the novel name, so that nobody named there is
       given an invented face (V6.16: a novel opened on "a boy" with made-up hair and clothes). Furry mode and
       characters that are not human (topics.js) go along, so that nobody turns into a person. */
    const writerWho = (w, text = "") => {
      const cast = w.useCast
          ? state.globals.cast.filter((c) => c.name && !w.helper.skip.includes(c.id))
          : state.globals.cast.filter((c) => c.name && c.name.length >= 2 && text.includes(c.name)),
        nonhuman = M ? cast.filter((c) => c.kind === "character" && M.nonhuman(c)).map((c) => c.id) : [];
      return { cast, furry: state.globals.furry === true, nonhuman, style: w.style, provider: "novelai" };
    };
    // NovelAI writes, revises and checks the novel (V6.18.1). A project saved with "grok" as its writer is read the
    // same way; the field is kept so an older file still opens unchanged.
    const writerProvider = () => "novelai";
    const writerSubj = () => "NovelAI가";
    const checkProvider = () => "novelai";
    // Found problems are added under what is already in 소설 수정사항, never over it.
    const addNovelNotes = (w, found) => {
      const had = $("novel-notes").value.trim();
      w.novelNotes = ((had ? had + "\n" : "") + found).slice(0, 2000);
      $("novel-notes").value = w.novelNotes;
    };
    // What went to the writer last time, under it: a novel that ignores the cast is often one that never got it.
    const sentNote = (w, who) => {
      const people = who.cast.filter((c) => c.kind !== "prop").map((c) => c.name),
        waiting = !w.useCast && state.globals.cast.some((c) => c.kind !== "prop" && c.name && !people.includes(c.name));
      writerSent = people.length ? `보낸 등장인물: ${people.join(", ")}${who.furry ? " (퍼리)" : ""}` : "등장인물 목록은 안 보냈어";
      return !people.length && waiting ? " 등장인물 목록은 안 보냈어. 목록에 적은 생김새·성격대로 쓰려면 ‘등장인물 목록의 인물로 쓰기’를 켜 줘." : "";
    };
    // ---- idea helper: draw or choose material, then have an idea written for these characters ----
    const helper = () => state.writer.helper,
      helperCtx = () => M.context(helperPeople()),
      helperChanged = () => (persist(), renderWriter(false));
    $("idea-helper").addEventListener("toggle", () => {
      if (helper().open === $("idea-helper").open) return;
      helper().open = $("idea-helper").open;
      helperChanged();
    });
    $("helper-cast").onclick = (e) => {
      const id = Number(e.target.closest("[data-helper-cast]")?.dataset.helperCast),
        h = helper();
      if (!id || busy) return;
      h.skip = h.skip.includes(id) ? h.skip.filter((x) => x !== id) : [...h.skip, id];
      helperChanged();
    };
    for (const tab of ["mix", "theme"])
      $(`helper-tab-${tab}`).onclick = () => {
        helper().tab = tab;
        helperChanged();
      };
    for (const side of ["place", "event"]) {
      const lock = side === "place" ? "lockPlace" : "lockEvent";
      // Chosen by hand: the other side is drawn again only if the two do not go together.
      $(`helper-${side}`).onchange = (e) => {
        const h = helper();
        h[side] = e.target.value;
        Object.assign(h, M.settle(h, helperCtx(), side));
        helperChanged();
      };
      $(`helper-${side}-lock`).onclick = () => {
        helper()[lock] = !helper()[lock];
        helperChanged();
      };
      $(`helper-${side}-roll`).onclick = () => {
        Object.assign(helper(), M.roll(helper(), helperCtx(), side));
        helperChanged();
      };
    }
    $("helper-roll").onclick = () => {
      Object.assign(helper(), M.roll(helper(), helperCtx(), "all"));
      helperChanged();
    };
    $("helper-theme-pick").onchange = (e) => {
      helper().theme = e.target.value;
      helperChanged();
    };
    $("helper-theme-roll").onclick = () => {
      helper().theme = M.theme(helper().theme, helperCtx());
      helperChanged();
    };
    /* The only place the helper asks the AI. A failed request leaves the idea as it was; a replaced idea is
       kept for "이전 아이디어". */
    const askIdea = (subject) =>
      writerCall(`${writerSubj()} 아이디어를 쓰는 중…`, async () => {
        const w = writer(),
          people = helperPeople();
        w.idea = $("story-idea").value.slice(0, 5000);
        const again = JSON.stringify(w.ideaFrom) === JSON.stringify(subject) && w.idea.trim(),
          before = historyEntry(),
          r = await B.writeIdea({ ...subject, cast: people, avoid: again ? w.idea : "", furry: state.globals.furry === true, nonhuman: M ? people.filter((c) => M.nonhuman(c)).map((c) => c.id) : [], provider: "novelai" });
        remember(before);
        const replaced = w.idea.trim() && w.idea.trim() !== r.text;
        if (replaced) w.ideaPrev = w.idea;
        w.idea = r.text;
        w.ideaFrom = subject;
        w.model = r.model;
        // The idea names the cast, so the plot and the novel are written with it.
        if (people.length) w.useCast = true;
        persist();
        toast(`아이디어를 썼어. 고쳐도 돼. 마음에 들면 ‘플롯 만들기’를 눌러 줘.${replaced ? " 전에 있던 아이디어는 ‘↶ 이전 아이디어’로 돌아와." : ""}`);
      });
    $("helper-use").onclick = () => {
      const h = helper();
      if (h.tab === "theme" && !h.theme) return toast("주제를 먼저 골라 줘.", true);
      askIdea(h.tab === "theme" ? { theme: h.theme } : { place: h.place, event: h.event });
    };
    $("idea-again").onclick = () => writer().ideaFrom && askIdea(writer().ideaFrom);
    $("idea-back").onclick = () => {
      const w = writer();
      if (busy || !w.ideaPrev) return;
      remember();
      [w.idea, w.ideaPrev] = [w.ideaPrev, $("story-idea").value.slice(0, 5000)];
      persist();
      renderWriter();
      toast("이전 아이디어로 돌아갔어. 한 번 더 누르면 방금 것으로 바뀌어.");
    };
    $("writer-use-cast").onchange = (e) => {
      writer().useCast = e.target.checked;
      persist();
      renderWriter(false);
    };
    $("writer-model").onchange = (e) => {
      const key = writerModelKey("novelai"),
        val = e.target.value;
      try {
        if (val) B.keys.set({ [key]: val });
        else B.keys.remove(key);
      } catch (err) {
        toast(err.message, true);
      }
      renderWriter(false);
    };
    // The model list is fetched when the writer is opened, once a visit.
    $("writer").addEventListener("toggle", () => $("writer").open && (renderWriterAI(), loadWriterModels(writerProvider())));
    // 문체 설정: genre, mood, point of view, dialogue amount, length. Each goes straight to the writer.
    for (const [id, key] of [
      ["writer-length", "length"],
      ["writer-genre", "genre"],
      ["writer-mood", "mood"],
      ["writer-pov", "pov"],
      ["writer-dialogue", "dialogue"],
    ])
      $(id).onchange = (e) => {
        writer().style[key] = e.target.value;
        persist();
      };
    const addPlot = (w, r, notes) => {
      writerFrom = /^(content|token_ids)$/.test(r.from || "content") ? "" : r.from;
      w.plots.push({ text: r.text.slice(0, 20000), notes });
      w.plots = w.plots.slice(-20);
      w.plotIndex = w.plots.length - 1;
      w.model = r.model;
      persist();
    };
    $("gen-plot").onclick = () =>
      writerCall(`${writerSubj()} 플롯을 짜는 중…`, async () => {
        const w = writer();
        w.idea = $("story-idea").value.slice(0, 5000);
        if (!w.idea.trim()) throw Error("아이디어를 먼저 적어 줘.");
        if (w.plots.length && !confirm("새 플롯을 만들까? 지금 플롯은 이전 버전으로 남아.")) return;
        const who = writerWho(w, w.idea),
          before = historyEntry(),
          r = await B.writePlot({ idea: w.idea, ...who });
        remember(before);
        addPlot(w, r, "");
        toast(`플롯을 만들었어 (${w.model}).${r.cut ? " 길이 제한에 걸려 끝이 잘렸을 수 있어." : ""} 고칠 게 있으면 수정사항에 적고 ‘플롯 고치기’를 눌러 줘.${sentNote(w, who)}`);
      });
    $("revise-plot").onclick = () =>
      writerCall(`${writerSubj()} 플롯을 고치는 중…`, async () => {
        const w = writer(),
          notes = $("plot-notes").value.trim();
        if (!w.plots.length) throw Error("고칠 플롯이 없어. 먼저 ‘플롯 만들기’를 눌러 줘.");
        if (!notes) throw Error("수정사항을 적어 줘.");
        const who = writerWho(w, `${w.idea}\n${w.plots[w.plotIndex].text}\n${notes}`),
          before = historyEntry(),
          r = await B.revisePlot({ idea: w.idea, plot: w.plots[w.plotIndex].text, notes, ...who });
        sentNote(w, who);
        remember(before);
        addPlot(w, r, notes);
        w.notes = "";
        toast(`플롯 ${w.plots.length}번째 버전이야.${r.cut ? " 길이 제한에 걸려 끝이 잘렸을 수 있어." : ""} 마음에 안 들면 ‘◀ 이전’으로 돌아가.`);
      });
    $("gen-novel").onclick = () =>
      writerCall(`${writerSubj()} 소설을 쓰는 중…`, async () => {
        const w = writer(),
          plot = w.plots[w.plotIndex]?.text || "";
        if (!plot.trim()) throw Error("먼저 플롯을 만들거나 적어 줘.");
        if (w.novel.trim() && !confirm("지금 소설을 새로 쓴 소설로 바꿀까?\n실행 취소로 되돌릴 수 있어.")) return;
        const before = historyEntry(),
          scenes = B.plotScenes(plot),
          who = writerWho(w, `${w.idea}\n${plot}`),
          missing = sentNote(w, who),
          subj = writerSubj(),
          // About how long a scene should be, from the 길이 setting, so a thin scene can be carried on.
          minLen = { short: 700, "": 1200, long: 1800 }[w.style?.length] || 1200;
        let novel = "",
          cut = false,
          written = 0;
        batch = { stop: false, stopLabel: "지금 쓰는 장면까지만 쓰고 멈출게…" };
        $("stop-batch").hidden = scenes.length < 2;
        try {
          for (const [i, scene] of scenes.entries()) {
            if (batch.stop) break;
            $("busy-label").textContent = scenes.length > 1 ? `${subj} 소설을 쓰는 중 ${i + 1}/${scenes.length}` : `${subj} 소설을 쓰는 중…`;
            const r = await B.writeScene({ idea: w.idea, plot, scene, index: i, total: scenes.length, before: novel, ...who });
            let sceneText = r.text;
            // A scene that came back short (and was not cut at the length limit) is carried on, up to twice,
            // rather than left thin — the reason a short setting still reads as a real scene.
            for (let more = 0; more < 2 && !r.cut && !batch.stop && sceneText.length < minLen; more++) {
              $("busy-label").textContent = `${subj} 이어서 쓰는 중${scenes.length > 1 ? ` ${i + 1}/${scenes.length}` : ""}…`;
              const c = await B.continueScene({ idea: w.idea, plot, scene, soFar: sceneText, ...who });
              if (c.cut || !c.text.trim() || sceneText.includes(c.text.trim())) break;
              sceneText += (/\n$/.test(sceneText) ? "" : "\n") + c.text;
              if (c.cut) break;
            }
            if (!written) (remember(before), (w.novelPrev = "")); // one undo step for the whole novel, taken when it starts to change
            novel = (novel ? novel + "\n\n" : "") + sceneText;
            written++;
            cut ||= r.cut;
            w.model = r.model;
            writerFrom = /^(content|token_ids)$/.test(r.from || "content") ? "" : r.from;
            // Each finished scene is kept at once, so a failure or a stop halfway loses nothing that was written.
            w.novel = novel.slice(0, 60000);
            $("story-output").value = w.novel;
            persist();
          }
        } catch (e) {
          if (written) throw new Error(`장면 ${written}/${scenes.length}개까지 쓰고 멈췄어. 쓴 부분은 남겨 뒀어. ${e.message}`);
          throw e;
        } finally {
          batch = null;
          $("stop-batch").hidden = true;
        }
        if (written < scenes.length) return toast(`장면 ${written}/${scenes.length}개까지 쓰고 멈췄어. 쓴 부분은 남겨 뒀어.`);
        // Read once more against the plot and the cast (V6.18): what does not add up goes into 소설 수정사항.
        // A failed check leaves the novel as written; it can be run again with 🔎 소설 점검.
        let checked = " 고칠 게 있으면 소설 수정사항에 적고 ‘소설 고치기’를 눌러 줘.";
        try {
          $("busy-label").textContent = `${writerSubj(checkProvider())} 앞뒤가 맞는지 점검하는 중…`;
          const c = await B.checkNovel({ idea: w.idea, plot, novel: w.novel, ...who, provider: checkProvider() });
          if (!c.ok) {
            addNovelNotes(w, c.notes);
            persist();
            checked = " 앞뒤가 안 맞는 곳을 ‘소설 수정사항’에 적어 뒀어. 보고 ‘소설 고치기’를 눌러.";
          } else checked = " 앞뒤가 어긋난 곳은 못 찾았어." + checked;
        } catch (e) {
          checked = ` 앞뒤 점검은 못 했어 (${e.message}). ‘🔎 소설 점검’으로 다시 할 수 있어.`;
        }
        toast(`소설을 썼어: 장면 ${scenes.length}개, ${novel.length.toLocaleString()}자.${cut ? " 어떤 장면은 길이 제한에 걸려 끝이 잘렸을 수 있어." : ""}${checked}${missing}`);
      });
    /* 소설 고치기: the novel on screen, revised by the notes part by part (about 1,200 characters each; one answer
       holds about 2,000). A part the notes do not touch stays word for word. One undo step, and the novel as
       it was before stays one tap away (↶ 고치기 전 소설). */
    $("novel-notes").oninput = () => ((writer().novelNotes = $("novel-notes").value.slice(0, 2000)), persist());
    $("revise-novel").onclick = () =>
      writerCall(`${writerSubj()} 소설을 고치는 중…`, async () => {
        const w = writer(),
          notes = $("novel-notes").value.trim();
        w.novel = $("story-output").value.slice(0, 60000);
        if (!w.novel.trim()) throw Error("고칠 소설이 없어. 먼저 ‘이 플롯으로 소설 쓰기’를 눌러 줘.");
        if (!notes) throw Error("소설 수정사항을 적어 줘. 예: 첫 장면 대사를 더 짧게.");
        const original = w.novel,
          plot = w.plots[w.plotIndex]?.text || "",
          parts = B.novelParts(original),
          who = writerWho(w, `${w.idea}\n${plot}\n${original}\n${notes}`),
          before = historyEntry(),
          kept = []; // parts whose answer was cut at the length limit: left as they were
        let changed = 0,
          asked = 0;
        sentNote(w, who);
        batch = { stop: false, stopLabel: "지금 고치는 부분까지만 하고 멈출게…" };
        $("stop-batch").hidden = parts.length < 2;
        try {
          const subj = writerSubj();
          for (let i = 0; i < parts.length && !batch.stop; i++) {
            $("busy-label").textContent = parts.length > 1 ? `${subj} 소설을 고치는 중 ${i + 1}/${parts.length}` : `${subj} 소설을 고치는 중…`;
            const r = await B.reviseNovelPart({ idea: w.idea, plot, novel: parts.join(""), part: parts[i], index: i, total: parts.length, notes, ...who });
            asked++;
            w.model = r.model;
            if (r.cut) kept.push(i + 1);
            if (r.same) continue;
            if (!changed) (remember(before), (w.novelPrev = original)); // one undo step, taken when it starts to change
            parts[i] = r.text;
            changed++;
            // each revised part is kept at once, so a failure or a stop halfway loses nothing
            w.novel = parts.join("").slice(0, 60000);
            $("story-output").value = w.novel;
            persist();
          }
        } catch (e) {
          if (changed) throw new Error(`${asked}/${parts.length}부분까지 보고 멈췄어. 고친 ${changed}부분은 남겨 뒀어. ${e.message}`);
          throw e;
        } finally {
          batch = null;
          $("stop-batch").hidden = true;
        }
        if (changed) w.novelNotes = "";
        persist();
        toast(
          [
            changed ? `소설을 고쳤어: ${parts.length}부분 중 ${changed}부분을 바꿨어.` : "바꿀 곳이 없대. 어느 장면의 누구 대사인지처럼 더 구체적으로 적어 줘.",
            kept.length ? `${kept.join(", ")}번째 부분은 답이 길이 제한에 걸려서 그대로 뒀어.` : "",
            asked < parts.length ? `${asked}/${parts.length}부분까지 보고 멈췄어.` : "",
            changed ? "전이 나으면 ‘↶ 고치기 전 소설’을 눌러." : "",
          ]
            .filter(Boolean)
            .join(" "),
          !changed,
        );
      });
    // 소설 점검: read the novel against the plot and cast, and put any contradictions into 소설 수정사항.
    $("check-novel").onclick = () =>
      writerCall(`${writerSubj(checkProvider())} 소설을 점검하는 중…`, async () => {
        const w = writer(),
          plot = w.plots[w.plotIndex]?.text || "";
        w.novel = $("story-output").value.slice(0, 60000);
        if (!w.novel.trim()) throw Error("점검할 소설이 없어. 먼저 소설을 써 줘.");
        const who = writerWho(w, `${w.idea}\n${plot}\n${w.novel}`);
        sentNote(w, who);
        const r = await B.checkNovel({ idea: w.idea, plot, novel: w.novel, ...who, provider: checkProvider() });
        persist();
        if (r.ok) return toast("앞뒤가 어긋나는 곳은 못 찾았어. 큰 모순은 없어 보여.");
        addNovelNotes(w, r.notes);
        persist();
        toast("앞뒤가 안 맞는 곳을 ‘소설 수정사항’에 적어 뒀어. 보고 ‘소설 고치기’를 눌러.");
      });
    $("novel-back").onclick = () => {
      const w = writer();
      if (busy || !w.novelPrev) return;
      remember();
      [w.novel, w.novelPrev] = [w.novelPrev, $("story-output").value.slice(0, 60000)];
      persist();
      renderWriter();
      toast("고치기 전 소설로 돌아갔어. 한 번 더 누르면 고친 소설로 바뀌어.");
    };
    $("use-story").onclick = () => {
      const novel = $("story-output").value.trim();
      if (!novel) return toast("아직 소설이 없어. ‘이 플롯으로 소설 쓰기’를 먼저 눌러 줘.", true);
      if (state.story.trim() && state.story.trim() !== novel && !confirm("스토리 칸의 지금 내용을 이 소설로 바꿀까?\n실행 취소로 되돌릴 수 있어.")) return;
      remember();
      state.story = novel.slice(0, 60000);
      $("story").value = state.story;
      storyCount();
      // Pages and cuts follow the novel: its scenes and its length (one undo step with the story).
      const scenes = B.plotScenes(writer().plots[writer().plotIndex]?.text || "").length,
        fit = planFit(scenes, state.story.length);
      state.planPages = fit.pages;
      state.planMinCuts = fit.min;
      state.planMaxCuts = fit.max;
      $("page-count").value = fit.pages;
      $("min-cut-count").value = fit.min;
      $("max-cut-count").value = fit.max;
      persist();
      $("story").scrollIntoView({ behavior: "smooth", block: "center" });
      toast(
        `스토리 칸에 넣고 ${fit.pages}페이지, 페이지당 ${fit.min}~${fit.max}컷으로 맞췄어 (${scenes > 1 ? `장면 ${scenes}개, ` : ""}${state.story.length.toLocaleString()}자).${
          writer().useCast ? "" : " 인물이 새로 나오는 이야기면 등장인물의 ‘✦ 소설에서 뽑기’로 목록부터 새로 만들어."
        } 바로 ‘뚝딱 만들기’나 ‘컷만 나누기’를 눌러도 돼.`,
      );
    };
    $("story").oninput = () => {
      if ($("story").value.length > 60000) $("story").value = $("story").value.slice(0, 60000); // same limit as saving
      state.story = $("story").value;
      storyCount();
      persist();
    };
    for (const id of ["page-count", "min-cut-count", "max-cut-count"])
      $(id).onchange = () => {
        try {
          readPlanSettings();
          persist();
        } catch (e) {
          toast(e.message, true);
        }
      };
    $("direction").onchange = () => {
      state.settings.direction = $("direction").value;
      refreshAutoLayouts();
      changed();
      renderSizeControls();
    };
    $("doujin-slant").onchange = () => {
      remember();
      state.settings.doujinSlant = Number($("doujin-slant").value);
      refreshAutoLayouts();
      changed();
      renderSizeControls();
    };
    $("doujin-bleed").onchange = () => {
      remember();
      state.settings.doujinBleed = $("doujin-bleed").checked;
      refreshAutoLayouts();
      changed();
      renderSizeControls();
    };
    $("auto-ratio").onchange = () => {
      state.autoRatio = $("auto-ratio").checked;
      syncBasics();
      renderPrompt();
      persist();
    };
    $("flow-toggle").onchange = () => {
      flow = $("flow-toggle").checked;
      renderCanvas();
    };
    $("mode-view").onclick = () => {
      editMode = "view";
      renderCanvas();
      renderTextBar();
    };
    $("mode-layout").onclick = () => {
      editMode = "layout";
      renderCanvas();
      renderTextBar();
    };
    $("mode-image").onclick = () => {
      editMode = "image";
      renderCanvas();
      renderTextBar();
    };
    $("mode-text").onclick = () => {
      editMode = "text";
      renderCanvas();
      renderTextBar();
    };
    // ---- cast: who and what appears, each with a fixed look ----
    const castOf = (el) => state.globals.cast.find((c) => c.id === Number(el.closest("[data-cast]")?.dataset.cast));
    $("cast-list").addEventListener("focusin", (e) => busy || e.target.matches("button, select[data-cast-merge]") || remember());
    $("cast-list").addEventListener("input", (e) => {
      if (e.target.matches("[data-cast-merge]")) return;
      const c = castOf(e.target),
        field = e.target.dataset.castField;
      if (!c || !field) return;
      c[field] = field === "kind" ? (e.target.value === "prop" ? "prop" : "character") : e.target.value.slice(0, field === "name" ? 40 : field === "relation" ? 500 : field === "outfit" || field === "personality" || field === "negative" ? 1000 : 2000);
      if (field === "kind" && c.kind === "prop") {
        delete c.personality;
        delete c.relation;
        delete c.reference;
        delete c.sheets;
        delete c.negative;
      }
      if (field === "kind") renderCast(); // a prop has no outfit, personality or sheet
      // Writing a personality means the story writer should use the cast list: switch it on once, and say so.
      if ((field === "personality" || field === "relation") && c[field].trim() && !writer().useCast) {
        writer().useCast = true;
        toast(`${field === "relation" ? "관계를" : "성격을"} 적어서 소설 쓰기가 등장인물 목록을 쓰게 켰어. 아이디어 칸엔 줄거리만 적으면 돼.`);
      }
      // the idea helper counts the characters and reads their looks
      if (field !== "outfit" && field !== "negative") renderWriter(false);
      if (field === "name" || field === "kind") renderActors();
      changed();
    });
    // Two entries for one character (the planner listed it again under another name): fold one into the other.
    $("cast-list").addEventListener("change", (e) => {
      if (!e.target.matches("[data-cast-merge]")) return;
      const from = castOf(e.target),
        into = state.globals.cast.find((c) => c.id === Number(e.target.value));
      e.target.value = "";
      if (!from || !into || busy) return;
      if (!confirm(`‘${from.name}’을(를) ‘${into.name}’(으)로 합칠까?\n‘${from.name}’이(가) 나오던 컷은 ‘${into.name}’이(가) 나오는 컷이 되고, ‘${from.name}’은(는) 목록에서 사라져. 이름과 생김새는 ‘${into.name}’ 것을 써.`)) return;
      remember();
      if (!into.look) ((into.look = from.look), (into.outfit ||= from.outfit));
      if (!into.negative && from.negative && into.kind === "character") into.negative = from.negative;
      const order = state.globals.cast.map((c) => c.id);
      for (const p of state.pages.flat()) {
        const mine = p.actors.find((a) => a.id === from.id);
        if (mine) {
          // When both were in a panel, the one that stays keeps its own tags.
          if (p.actors.some((a) => a.id === into.id)) p.actors = p.actors.filter((a) => a !== mine);
          else mine.id = into.id;
          p.actors.sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id));
        }
        for (const t of p.texts) if (t.speaker === from.id) t.speaker = into.id;
      }
      state.globals.cast = state.globals.cast.filter((c) => c.id !== from.id);
      renderCast();
      renderActors();
      changed();
      toast(`‘${from.name}’을(를) ‘${into.name}’(으)로 합쳤어.`);
    });
    $("cast-list").addEventListener("click", (e) => {
      const c = e.target.closest("[data-cast-remove]") && castOf(e.target);
      if (!c || busy) return;
      const used = state.pages.flat().filter((p) => p.actors.some((a) => a.id === c.id)).length;
      if (used && !confirm(`‘${c.name}’은(는) ${used}개 컷에 나와. 목록에서 지우면 그 컷들에서도 빠져. 지울까?`)) return;
      remember();
      state.globals.cast = state.globals.cast.filter((m) => m.id !== c.id);
      for (const p of state.pages.flat()) {
        p.actors = p.actors.filter((a) => a.id !== c.id);
        for (const t of p.texts) if (t.speaker === c.id) t.speaker = 0;
      }
      renderCast();
      renderActors();
      changed();
    });
    // A character's reference sheet: kept in this project on this device, sent only to NovelAI with that character's panels.
    let sheetFor = 0,
      sheetSlot = 0; // which of that character's sheets the chosen file is for (0 = the basic one)
    $("cast-list").addEventListener("click", (e) => {
      const up = e.target.closest("[data-cast-sheet-upload]"),
        off = e.target.closest("[data-cast-sheet-remove]"),
        c = (up || off) && castOf(e.target);
      if (!c || busy) return;
      if (up) {
        sheetFor = c.id;
        sheetSlot = 0;
        $("cast-sheet-file").click();
        return;
      }
      remember();
      delete c.reference;
      renderCast();
      changed();
      toast(`‘${c.name}’의 레퍼런스 시트를 뺐어.`);
    });
    // V6.19: more sheets of a character (another outfit, a body state, or the user's own by tag), and sheets drawn here.
    const sheetOf = (el) => castOf(el)?.sheets?.find((v) => v.id === Number(el.closest("[data-sheet]")?.dataset.sheet));
    $("cast-list").addEventListener("click", (e) => {
      const hit = (name) => e.target.closest(`[data-${name}]`),
        c = (hit("sheet-add") || hit("sheet-upload") || hit("sheet-remove") || hit("sheet-draw") || hit("cast-sheet-draw")) && castOf(e.target);
      if (!c || busy) return;
      if (hit("cast-sheet-draw")) return drawSheets([[c.id, 0]], { ask: !!c.reference });
      if (hit("sheet-add")) {
        remember();
        c.sheets = [...(c.sheets || []), { id: Math.max(0, ...(c.sheets || []).map((v) => v.id)) + 1, name: "새 시트", slot: "tag", tags: "" }];
        renderCast();
        changed();
        const input = $("cast-list").querySelector(`[data-cast="${c.id}"] [data-sheet="${c.sheets.at(-1).id}"] [data-sheet-field="name"]`);
        if (!window.matchMedia?.("(pointer: coarse)").matches) (input.focus(), input.select());
        return;
      }
      const v = sheetOf(e.target);
      if (!v) return;
      if (hit("sheet-draw")) {
        if (!v.tags.trim()) return toast("먼저 이 시트의 태그를 적어 줘 (예: blue soccer uniform).", true);
        return drawSheets([[c.id, v.id]], { ask: !!v.image });
      }
      if (hit("sheet-upload")) {
        sheetFor = c.id;
        sheetSlot = v.id;
        $("cast-sheet-file").click();
        return;
      }
      if (v.image && !confirm(`‘${c.name}’의 ‘${v.name || "추가 시트"}’ 시트를 지울까?`)) return;
      remember();
      c.sheets = c.sheets.filter((o) => o !== v);
      if (!c.sheets.length) delete c.sheets;
      referenceCache.clear();
      renderCast();
      renderPrompt();
      changed();
    });
    for (const type of ["input", "change"])
      $("cast-list").addEventListener(type, (e) => {
        const field = e.target.dataset.sheetField,
          v = field && sheetOf(e.target);
        if (!v || (type === "change") !== (field === "slot")) return;
        if (field === "slot") {
          v.slot = B.SHEET_SLOTS.includes(e.target.value) ? e.target.value : "tag";
          renderCast(); // the placeholder and the draw button follow the kind
        } else v[field] = e.target.value.slice(0, field === "name" ? 30 : 300);
        renderPrompt();
        changed();
      });
    $("cast-sheets").onclick = () => drawSheets(missingSheets());
    $("cast-sheet-file").onchange = async (e) => {
      const file = e.target.files?.[0],
        c = state.globals.cast.find((m) => m.id === sheetFor),
        extra = sheetSlot ? c?.sheets?.find((v) => v.id === sheetSlot) : null;
      try {
        if (!file || !c || (sheetSlot && !extra)) return;
        if (file.size > 30_000_000 || !["image/png", "image/jpeg", "image/webp"].includes(file.type))
          return toast("30MB 이하 PNG·JPEG·WebP를 골라 줘.", true);
        const source = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = () => reject(Error("파일 읽기에 실패했어."));
          r.readAsDataURL(file);
        });
        const clean = await sheetPicture(source);
        remember();
        if (extra) {
          delete extra.made;
          Object.assign(extra, clean);
        } else c.reference = clean;
        referenceCache.clear();
        renderCast();
        renderPrompt();
        changed();
        const fits = B.MODELS[state.globals.model]?.referenceFit;
        toast(
          extra
            ? `‘${c.name}’의 ‘${extra.name || "추가 시트"}’ 시트를 넣었어. ${extra.tags.trim() ? "" : "‘쓰는 때 태그’를 적어야 그 컷에서 써. "}이 기기의 프로젝트에만 저장되고, 그 컷을 그릴 때 NovelAI로만 보내.`
            : `‘${c.name}’의 레퍼런스 시트를 넣었어. 이 기기의 프로젝트에만 저장되고, ‘${c.name}’이(가) 나오는 컷을 그릴 때 NovelAI로만 보내.${
                fits ? "" : " 지금 모델은 레퍼런스를 못 써서, 지원하는 모델로 바꿔야 효과가 있어."
              }`,
        );
      } catch (err) {
        toast(err.message || "그림을 읽지 못했어.", true);
      } finally {
        e.target.value = "";
        sheetFor = sheetSlot = 0;
      }
    };
    $("version-reload").onclick = reloadFresh;
    $("update-bar").onclick = reloadFresh;
    setTimeout(watchVersion, 4000);
    setInterval(watchVersion, 900000);
    document.addEventListener("visibilitychange", () => (document.visibilityState === "visible" ? watchVersion() : share && shareTimer && shareSync()));
    $("cast-add").onclick = () => {
      const cast = state.globals.cast;
      if (busy || cast.length >= B.MAX_CAST) return;
      remember();
      const id = Math.max(0, ...cast.map((c) => c.id)) + 1;
      cast.push({ id, name: `등장인물 ${cast.length + 1}`, kind: "character", look: "", outfit: "" });
      renderCast();
      renderActors();
      changed();
      const input = $("cast-list").querySelector(`[data-cast="${id}"] [data-cast-field="name"]`);
      if (!window.matchMedia?.("(pointer: coarse)").matches) (input.focus(), input.select());
    };
    $("cast-extract").onclick = async () => {
      if (busy) return;
      if (!state.story.trim()) return toast("먼저 스토리를 입력해 줘.", true);
      const ai = B.planner();
      if (!ai.ready) return openKeys(`소설에서 등장인물을 뽑으려면 ${ai.name} 키가 필요해. 키가 없으면 ‘＋ 등장인물 추가’로 직접 넣어 줘.`);
      setBusy(true, `${ai.i} 소설에서 등장인물을 찾는 중…`);
      let found = false;
      try {
        const before = state.globals.cast.length,
          r = await B.castWithAI({ story: state.story, globals: state.globals, fillBlank: state.settings.fillBlankCast });
        remember();
        state.globals.cast = r.cast;
        // V6.19: the sheets the story calls for (another outfit, a body state) are filed with their character, not yet drawn
        for (const plan of r.sheets || []) {
          const c = state.globals.cast.find((m) => m.id === plan.cast);
          if (c) c.sheets = [...(c.sheets || []), { id: Math.max(0, ...(c.sheets || []).map((v) => v.id)) + 1, name: plan.name, slot: plan.slot, tags: plan.tags }];
        }
        renderCast();
        renderActors();
        changed();
        const planned = (r.sheets || []).length;
        toast(
          (r.cast.length > before ? `등장인물 ${r.cast.length - before}개를 더했어. 생김새와 색을 확인하고 고쳐 줘.` : "새로 더할 등장인물이 없었어. 비어 있던 생김새만 채웠어.") +
            (planned ? ` 이야기에 필요한 추가 시트 ${planned}장도 적어 뒀어.` : ""),
        );
        found = true;
      } catch (e) {
        toast(e.message, true);
      } finally {
        setBusy(false);
      }
      // Sheets come before the panels: offer to draw the ones that are missing (one question for all of them).
      if (found && B.keys.get("novelai")) drawSheets(missingSheets());
    };
    // ---- actors of the selected panel ----
    const actorOf = (el) => Number(el.closest("[data-actor]")?.dataset.actor);
    $("actor-list").addEventListener("focusin", () => busy || remember());
    $("actor-list").addEventListener("change", (e) => {
      if (e.target.dataset.actorField !== "on") return;
      const id = actorOf(e.target),
        p = panel(),
        order = state.globals.cast.map((c) => c.id);
      if (e.target.checked) {
        // Inside a scene, states carry over from the panel where this cast member was last seen.
        const earlier = previousActor(id);
        p.actors.push({ id, tags: "", states: earlier && earlier.scene === p.scene ? clone(earlier.actor.states) : [], side: "auto" });
        p.actors.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      } else p.actors = p.actors.filter((a) => a.id !== id);
      renderActors();
      changed();
    });
    $("actor-list").addEventListener("input", (e) => {
      const field = e.target.dataset.actorField,
        id = actorOf(e.target),
        a = panel().actors.find((v) => v.id === id);
      if (!a) return;
      const row = e.target.closest("[data-state]"),
        box = e.target.closest("[data-state-box]");
      if (row && e.target.dataset.stateField === "tags") {
        a.states[Number(row.dataset.state)].tags = e.target.value.slice(0, 300);
        // Update the start/keep/change badges in place: redrawing the list would take the cursor away.
        const flow = stateFlow(a, previousActor(id));
        box.querySelectorAll("[data-state-badge]").forEach((el, i) => {
          el.textContent = FLOW_NAMES[flow.rows[i]];
          el.className = `state-badge ${flow.rows[i]}`;
        });
        box.querySelector("[data-state-ended]").innerHTML = endedMarkup(flow.ended);
        return changed();
      }
      if (row && e.target.dataset.stateField === "slot") {
        a.states[Number(row.dataset.state)].slot = e.target.value;
        a.states.sort((x, y) => B.STATE_SLOTS.indexOf(x.slot) - B.STATE_SLOTS.indexOf(y.slot));
        renderActors();
        return changed();
      }
      if (!field || field === "on") return;
      a[field] = field === "side" ? (B.SIDES.includes(e.target.value) ? e.target.value : "auto") : e.target.value.slice(0, 2000);
      changed();
    });
    $("actor-list").addEventListener("click", (e) => {
      const id = actorOf(e.target),
        a = panel().actors.find((v) => v.id === id);
      if (!a || busy) return;
      if (e.target.closest("[data-state-add]")) {
        remember();
        const slot = B.STATE_SLOTS.find((v) => !a.states.some((x) => x.slot === v));
        a.states.push({ slot, tags: "" });
        a.states.sort((x, y) => B.STATE_SLOTS.indexOf(x.slot) - B.STATE_SLOTS.indexOf(y.slot));
        renderActors();
        const input = $("actor-list").querySelector(`[data-actor="${id}"] [data-state="${a.states.findIndex((x) => x.slot === slot)}"] input`);
        if (!window.matchMedia?.("(pointer: coarse)").matches) input?.focus();
      } else if (e.target.closest("[data-state-remove]")) {
        remember();
        a.states.splice(Number(e.target.closest("[data-state]").dataset.state), 1);
        renderActors();
        changed();
      } else if (e.target.closest("[data-state-resume]")) {
        const old = previousActor(id)?.actor.states.find((v) => v.slot === e.target.closest("[data-state-resume]").dataset.stateResume);
        if (!old) return;
        remember();
        a.states = a.states.filter((v) => v.slot !== old.slot).concat({ ...old });
        a.states.sort((x, y) => B.STATE_SLOTS.indexOf(x.slot) - B.STATE_SLOTS.indexOf(y.slot));
        renderActors();
        changed();
      }
    });
    // ---- scenes: shared background tags and seed ----
    for (const id of ["scene-name", "scene-tags"]) $(id).addEventListener("focus", () => busy || remember());
    $("panel-scene").onchange = () => {
      if (busy) return renderScene();
      remember();
      const value = $("panel-scene").value;
      if (value === "new") {
        const id = Math.max(0, ...state.scenes.map((v) => v.id)) + 1;
        state.scenes.push({ id, name: `장면 ${state.scenes.length + 1}`, tags: "", seed: randomSeed() });
        panel().scene = id;
      } else panel().scene = Number(value) || 0;
      renderScene();
      changed();
      if (value === "new" && !window.matchMedia?.("(pointer: coarse)").matches) ($("scene-name").focus(), $("scene-name").select());
    };
    $("scene-name").oninput = () => {
      const scene = state.scenes.find((v) => v.id === panel().scene);
      if (!scene) return;
      scene.name = $("scene-name").value.slice(0, 40);
      const option = $("panel-scene").selectedOptions[0];
      if (option) option.textContent = `${state.scenes.indexOf(scene) + 1}. ${scene.name}`;
      persist();
    };
    $("scene-tags").oninput = () => {
      const scene = state.scenes.find((v) => v.id === panel().scene);
      if (!scene) return;
      scene.tags = $("scene-tags").value.slice(0, 1000);
      changed();
    };
    $("scene-follow").onclick = () => {
      const later = panelsAfter();
      if (busy || !later.length) return toast("뒤에 컷이 없어.");
      // The run of panels right after this one that still share a scene with each other.
      const old = later[0].scene,
        run = later.slice(0, later.findIndex((p) => p.scene !== old) < 0 ? later.length : later.findIndex((p) => p.scene !== old));
      if (old === panel().scene) return toast("바로 뒤 컷들은 이미 같은 장면이야.");
      remember();
      for (const p of run) p.scene = panel().scene;
      changed();
      toast(`뒤따르는 ${run.length}컷을 같은 장면으로 맞췄어.`);
    };
    $("state-follow").onclick = () => {
      if (busy) return;
      const here = panel(),
        later = panelsAfter(),
        end = later.findIndex((p) => p.scene !== here.scene),
        run = end < 0 ? later : later.slice(0, end);
      if (!run.length) return toast("같은 장면에 뒤 컷이 없어.");
      remember();
      const touched = new Set();
      for (const a of here.actors) {
        const before = previousActor(a.id)?.actor.states || [];
        for (const slot of B.STATE_SLOTS) {
          const mine = a.states.find((v) => v.slot === slot && v.tags.trim()),
            old = before.find((v) => v.slot === slot);
          if (!mine && !old) continue;
          for (const p of run) {
            const there = p.actors.find((v) => v.id === a.id);
            if (!there) continue;
            const theirs = there.states.find((v) => v.slot === slot && v.tags.trim());
            if (mine) {
              // Started or changed here: carry it on until a later panel changes it on purpose.
              if (theirs && !sameState(theirs.tags, mine.tags) && !(old && sameState(theirs.tags, old.tags))) break;
              if (theirs && sameState(theirs.tags, mine.tags)) continue;
              there.states = there.states.filter((v) => v.slot !== slot).concat({ slot, tags: mine.tags });
            } else {
              // Ended here: take the same old state out of the panels that still have it.
              if (!theirs || !sameState(theirs.tags, old.tags)) break;
              there.states = there.states.filter((v) => v.slot !== slot);
            }
            there.states.sort((x, y) => B.STATE_SLOTS.indexOf(x.slot) - B.STATE_SLOTS.indexOf(y.slot));
            touched.add(p);
          }
        }
      }
      if (!touched.size) undoStack.pop();
      changed();
      toast(touched.size ? `같은 장면의 뒤 컷 ${touched.size}개를 이 컷 상태에 맞췄어. 시작한 건 이어 주고, 끝난 건 뺐어.` : "같은 장면의 뒤 컷들은 이미 이 컷과 맞아.");
    };
    for (const [id, key] of [
      ["scene-seed", "sceneSeed"],
      ["use-coords", "useCoords"],
      ["camera-filter", "cameraFilter"],
      ["fill-blank-cast", "fillBlankCast"],
    ])
      $(id).onchange = () => {
        state.settings[key] = $(id).checked;
        changed();
      };
    $("open-debug").onclick = () => {
      renderDebug();
      $("debug-dialog").showModal();
      $("debug-dialog").scrollTop = 0;
    };
    $("close-debug").onclick = () => $("debug-dialog").close();
    $("debug-body").addEventListener("click", (e) => {
      const go = e.target.closest("[data-debug-go]");
      if (!go) return;
      selected = go.dataset.debugGo.split(",").map(Number);
      refresh();
      renderDebug();
      $("debug-dialog").scrollTop = 0;
    });
    $("preview-characters").addEventListener("click", (e) => {
      const button = e.target.closest("[data-copy-character]");
      if (!button) return;
      const c = promptParts().characters[Number(button.dataset.copyCharacter)];
      if (c) copyText(c.caption, `${c.name} 프롬프트를 복사했어.`);
    });
    document.querySelectorAll("[data-anlas]").forEach(
      (el) =>
        (el.onclick = async () => {
          showAnlas("Anlas 확인 중…");
          await refreshAnlas();
        }),
    );
    document.querySelectorAll("[data-grok-spend]").forEach(
      (el) =>
        (el.onclick = () => {
          openKeys();
          $("grok-spend-box").scrollIntoView({ block: "center" });
        }),
    );
    $("grok-balance-save").onclick = () => {
      const raw = $("grok-balance").value.trim(),
        value = Number(raw),
        b = spendBook();
      if (raw && !(Number.isFinite(value) && value >= 0 && value < 1e7)) return toast("남은 크레딧은 0 이상의 달러 금액으로 적어 줘. 예: 25", true);
      b.balance = raw ? { usd: Math.round(value * 100) / 100, from: b.total, at: new Date().toISOString() } : null;
      saveSpend(b);
      showSpend();
      toast(raw ? `남은 크레딧을 ${money(b.balance.usd)}로 적어 뒀어. 이제 Grok을 쓸 때마다 이 기기에서 쓴 만큼 빼서 보여 줄게.` : "남은 크레딧 표시를 껐어. 쓴 금액만 보여 줄게.");
    };
    $("grok-spend-reset").onclick = () => {
      if (!confirm("이 기기의 Grok 사용 기록을 지울까?\n적어 둔 남은 크레딧도 같이 지워져.")) return;
      try {
        localStorage.removeItem(SPEND_KEY);
      } catch {
        /* nothing was stored */
      }
      showSpend();
      toast("Grok 사용 기록을 지웠어.");
    };
    // ---- lettering: balloons, sound effects, stickers ----
    for (const [id, presets] of [
      ["font-dialogue", T.DIALOGUE_FONTS],
      ["font-sfx", T.SFX_FONTS],
    ]) {
      for (const [key, preset] of Object.entries(presets)) {
        const option = document.createElement("option");
        option.value = key;
        option.textContent = preset.label;
        $(id).append(option);
      }
      $(id).onchange = () => {
        remember();
        state.settings[id === "font-dialogue" ? "fontDialogue" : "fontSfx"] = $(id).value;
        changed();
      };
    }
    // ---- balloon style, line colour, and what the planner's thoughts and narration become ----
    for (const [key, style] of Object.entries(T.STYLES)) {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = style.label;
      $("balloon-style").append(option);
    }
    $("balloon-style").onchange = () => {
      remember();
      state.settings.balloonStyle = $("balloon-style").value;
      changed();
    };
    $("balloon-ink").onchange = () => {
      const name = $("balloon-ink").value;
      $("balloon-ink-custom").hidden = name !== "custom";
      // "Pick my own" starts from the colour in use: nothing changes until a colour is picked.
      if (name === "custom") return void ($("balloon-ink-custom").value = state.settings.balloonInk);
      remember();
      state.settings.balloonInk = T.INK_PRESETS[name];
      changed();
    };
    // The colour picker fires while the user drags inside it: one undo step for the whole pick.
    let pickingInk = false;
    $("balloon-ink-custom").oninput = () => {
      if (!pickingInk) (remember(), (pickingInk = true));
      state.settings.balloonInk = $("balloon-ink-custom").value;
      changed();
    };
    $("balloon-ink-custom").onchange = () => (pickingInk = false);
    for (const [id, key, from, to, words] of [
      ["thought-kind", "thoughtKind", "thought", "inner", ["생각 풍선", "검은 풍선"]],
      ["narration-kind", "narrationKind", "narration", "caption", ["나레이션 상자", "풍선 없는 글자"]],
    ])
      $(id).onchange = () => {
        const want = $(id).value,
          old = want === to ? from : to,
          // "AI가 골라" changes nothing that is already there
          items = want === from || want === to ? state.pages.flat().flatMap((p) => p.texts.filter((t) => t.kind === old)) : [];
        remember();
        state.settings[key] = want;
        // The choice is for the next time the story is split; lettering that is already there changes only if asked.
        if (items.length && confirm(`이미 있는 ${words[want === to ? 0 : 1]} ${items.length}개도 ${words[want === to ? 1 : 0]}(으)로 바꿀까?\n‘취소’를 누르면 다음에 컷을 나눌 때부터 적용돼.`))
          for (const item of items) {
            Object.assign(item, T.normalizeItem({ ...item, kind: want, size: T.DEFAULT_SIZE[want], rot: 0, tail: T.TAILED.includes(want) && !item.link }));
            if (want !== "caption") delete item.color;
            if (!T.SHAPED.includes(want)) delete item.shape;
            if (!T.isBalloon({ kind: want })) (delete item.fill, delete item.line);
          }
        changed();
        renderTextBar();
      };
    // ---- different bodies for different lines ----
    $("balloon-variety").onchange = () => {
      state.settings.balloonVariety = $("balloon-variety").checked;
      persist();
    };
    $("vary-now").onclick = () => {
      if (busy) return;
      const hits = state.pages.flat().flatMap((p) => p.texts.filter((t) => T.SHAPED.includes(t.kind) && !t.shape).map((t) => [t, T.varietyShape(t.kind, t.text, t.speaker)])).filter(([, shape]) => shape);
      if (!hits.length) return toast("모양을 바꿀 말풍선이 없어. 이미 모양을 고른 말풍선은 그대로 둬.");
      remember();
      for (const [t, shape] of hits) t.shape = shape;
      changed();
      renderTextBar();
      toast(`말풍선 ${hits.length}개의 모양을 바꿨어. 하나씩은 말풍선을 눌러 ‘모양 · 색’에서 고칠 수 있고, ↶로 전부 돌아와.`);
    };
    $("vary-reset").onclick = () => {
      if (busy) return;
      const hits = state.pages.flat().flatMap((p) => p.texts.filter((t) => t.shape));
      if (!hits.length) return toast("모양을 따로 고른 말풍선이 없어.");
      remember();
      for (const t of hits) delete t.shape;
      changed();
      renderTextBar();
      toast(`말풍선 ${hits.length}개를 기본 모양으로 돌렸어.`);
    };
    $("smart-auto").onchange = () => {
      state.settings.smartPlace = $("smart-auto").checked;
      persist();
    };
    $("sfx-lang").onchange = () => {
      state.settings.sfxLang = $("sfx-lang").value;
      persist();
    };
    $("plan-split").onchange = () => {
      state.settings.planSplit = $("plan-split").value;
      persist();
    };
    $("sfx-after").onchange = () => {
      state.settings.sfxAfter = $("sfx-after").checked;
      persist();
    };
    for (const key of ["narration", "effort"])
      $(key).onchange = () => {
        state.settings[key] = $(key).value;
        persist();
      };
    $("add-speech").onclick = () => addText("speech", "대사", { placed: false });
    $("add-sfx").onclick = () => addText("sfx", state.settings.sfxLang === "ko" ? "저벅" : "ざっ", { placed: false });
    $("add-title").onclick = () => addText("sfx", "제목", { tone: "light", size: 72, x: 0.5, y: 0.3, rot: -3, placed: true });
    document.querySelectorAll("[data-sticker]").forEach(
      (b) =>
        (b.onclick = () => {
          // Fan new stickers out so they never land exactly on top of each other.
          const n = panel().texts.filter((t) => t.kind === "symbol").length;
          addText("symbol", "", { symbol: b.dataset.sticker, x: 0.3 + (n % 3) * 0.2, y: 0.35 + (Math.floor(n / 3) % 3) * 0.2, placed: true });
        }),
    );
    $("text-done").onclick = () => {
      selectedText = null;
      renderCanvas();
      renderTextBar();
    };
    const editText = (apply, rerenderBar = false, session = false) => {
      const found = findText(selectedText);
      if (!found || busy) return;
      // Typing and sliders fire many events: keep one undo step per item being edited.
      if (session && editSession !== selectedText) (remember(), (editSession = selectedText));
      apply(found.item, found);
      delete found.item.ai; // edited by hand: the user's now, so the picture pass leaves it alone
      changed();
      if (rerenderBar) renderTextBar();
    };
    $("text-content").oninput = () => editText((item) => (item.text = $("text-content").value.slice(0, 300)), false, true);
    // A list of sound effects by what they are for; picking one replaces the selected effect's word.
    $("sfx-pick").innerHTML =
      `<option value="">목록에서 고르기…</option>` +
      B.SFX_BANK.map(([group, words]) => `<optgroup label="${esc(group)}">${words.map((w) => `<option value="${esc(w)}">${esc(w)}</option>`).join("")}</optgroup>`).join("");
    $("sfx-pick").onchange = () => {
      const word = $("sfx-pick").value;
      $("sfx-pick").value = "";
      if (!word) return;
      remember();
      editText((item) => (item.text = word));
      $("text-content").value = word;
    };
    $("text-size").oninput = () =>
      editText((item) => {
        const next = L.clamp($("text-size").value, 10, 140);
        if (item.tail) item.tailLen = (item.tailLen * next) / item.size;
        item.size = next;
        $("text-size-value").textContent = Math.round(next);
      }, false, true);
    $("text-rot").oninput = () =>
      editText((item) => {
        item.rot = L.clamp($("text-rot").value, -45, 45);
        $("text-rot-value").textContent = `${Math.round(item.rot)}°`;
      }, false, true);
    $("text-kind").onchange = () => {
      remember();
      editText((item) => {
        const kind = $("text-kind").value,
          wasBalloon = T.isBalloon(item);
        // Switching between a balloon and free lettering resets what no longer applies.
        Object.assign(
          item,
          T.normalizeItem({
            ...item,
            kind,
            size: T.isBalloon({ kind }) === wasBalloon && kind !== "caption" && item.kind !== "caption" ? item.size : T.DEFAULT_SIZE[kind],
            rot: kind === "sfx" || (kind === "caption" && !wasBalloon) ? item.rot : 0,
            tail: T.TAILED.includes(kind) && !item.link,
            text: kind === "sfx" ? item.text.replace(/\n/g, "") : item.text,
          }),
        );
        // a body and colours belong to a balloon; lettering without one keeps only its own colour
        delete item.shape; // another kind starts from its own usual body
        if (!T.isBalloon({ kind })) (delete item.fill, delete item.line);
        if (kind !== "caption" && (!T.isBalloon({ kind }) || !wasBalloon)) delete item.color;
      }, true);
    };
    // The same choice as big buttons (what a phone shows instead of the list).
    $("text-kind-chips").onclick = (e) => {
      const kind = e.target.closest("[data-text-kind]")?.dataset.textKind;
      if (!kind || kind === $("text-kind").value) return;
      $("text-kind").value = kind;
      $("text-kind").onchange();
    };
    // ---- 모양 · 색 ----
    const shapeIcon = (shape) => {
      const g = T.layout(T.normalizeItem({ id: `icon-${shape}`, kind: "speech", text: " ", size: 20, x: 0, y: 0, tail: false, ...(shape ? { shape } : {}) }), { x: 0, y: 0, w: 0, h: 0 }, measure, { style: "manga" }),
        w = g.hw + (shape === "flash" ? 26 : shape === "angular" || shape === "spiky" ? 14 : 4),
        h = g.hh + (shape === "flash" ? 26 : shape === "angular" || shape === "spiky" ? 14 : 4);
      return `<svg viewBox="${-w} ${-h} ${w * 2} ${h * 2}" width="30" height="${Math.round((30 * h) / w)}" aria-hidden="true">${T.svgGroup([g], 0)}</svg>`;
    };
    $("text-shapes").innerHTML = [["", "기본"], ...Object.entries(T.SHAPES)].map(([key, name]) => `<button type="button" class="state-chip shape-chip" data-text-shape="${key}">${key ? shapeIcon(key) : ""}<span>${name}</span></button>`).join("");
    $("text-shapes").onclick = (e) => {
      const chip = e.target.closest("[data-text-shape]");
      if (!chip) return;
      remember();
      editText((item) => {
        if (chip.dataset.textShape) item.shape = chip.dataset.textShape;
        else delete item.shape;
      }, true);
    };
    $("text-colors").innerHTML =
      BALLOON_COLORS.map(([key, name, c]) => `<button type="button" class="state-chip color-chip" data-text-colors="${key}"><i style="background:${c.fill || "#fff"};border-color:${c.line || "#151518"}"></i><span>${name}</span></button>`).join("") +
      `<button type="button" class="state-chip color-chip" data-text-colors="own"><i class="own"></i><span>직접</span></button>`;
    $("text-colors").onclick = (e) => {
      const key = e.target.closest("[data-text-colors]")?.dataset.textColors;
      if (key == null) return;
      ownColors = key === "own";
      if (ownColors) return renderTextBar();
      remember();
      editText((item) => {
        for (const k of ["fill", "line", "color"]) delete item[k];
        Object.assign(item, BALLOON_COLORS.find(([k]) => k === key)[2]);
      }, true);
    };
    for (const [id, key] of [["balloon-fill", "fill"], ["balloon-line", "line"], ["balloon-color", "color"]])
      $(id).oninput = () => editText((item) => (item[key] = $(id).value), false, true);
    // ---- 위치 · 꼬리: small steps for a finger ----
    $("text-tabs").onclick = (e) => {
      const tab = e.target.closest("[data-text-tab]")?.dataset.textTab;
      if (!tab) return;
      textTab = tab;
      renderTextBar();
      revealSelectedText();
    };
    document.querySelectorAll("[data-nudge]").forEach(
      (b) =>
        (b.onclick = () =>
          editText((item, found) => {
            const box = L.geometry(layout(), state.settings).boxes[found.ci],
              step = zoomed ? 4 : 8,
              [dx, dy] = { left: [-step, 0], right: [step, 0], up: [0, -step], down: [0, step] }[b.dataset.nudge];
            item.x = (L.clamp(box.x + item.x * box.w + dx, 0, L.W) - box.x) / box.w;
            item.y = (L.clamp(box.y + item.y * box.h + dy, 0, L.H) - box.y) / box.h;
            item.placed = item.manual = true;
          }, false, true)),
    );
    document.querySelectorAll("[data-tail-turn]").forEach(
      (b) =>
        (b.onclick = () =>
          editText((item) => {
            const how = b.dataset.tailTurn;
            if (how === "cw" || how === "ccw") item.tailAngle += how === "cw" ? Math.PI / 12 : -Math.PI / 12;
            else item.tailLen = L.clamp(item.tailLen + (how === "longer" ? 1 : -1) * item.size * 0.3, item.size * 0.35, 260);
            item.manual = true;
          }, false, true)),
    );
    const setZoom = (on) => {
      zoomed = on;
      renderCanvas();
      renderTextBar();
      revealSelectedText();
    };
    $("text-zoom").onclick = () => setZoom(!zoomed);
    $("zoom-out").onclick = () => setZoom(false);
    $("text-tone").onchange = () => (remember(), editText((item) => (item.tone = $("text-tone").value)));
    $("text-color").oninput = () => editText((item) => (item.color = $("text-color").value), false, true);
    $("text-color-reset").onclick = () => (remember(), editText((item) => (item.color = ""), true));
    $("text-tail").onchange = () =>
      (remember(),
      editText((item) => {
        item.tail = $("text-tail").checked;
        if (item.tail && item.tailLen < item.size * 0.4) item.tailLen = item.size;
      }));
    $("text-link").onchange = () =>
      (remember(),
      editText((item) => {
        item.link = $("text-link").checked;
        if (item.link) item.tail = false;
      }, true));
    $("text-vertical").onchange = () => (remember(), editText((item) => (item.vertical = $("text-vertical").checked)));
    $("text-rewrap").onclick = () =>
      (remember(),
      editText((item) => {
        item.text = T.wrapText(item.text.replace(/\n/g, " "));
        $("text-content").value = item.text;
      }));
    const deleteText = () => {
      const found = findText(selectedText);
      if (!found || busy) return;
      remember();
      page()[found.ci].texts.splice(found.index, 1);
      selectedText = null;
      changed();
      renderTextBar();
    };
    $("text-delete").onclick = deleteText;
    document.addEventListener("keydown", (e) => {
      if (editMode !== "text" || !selectedText || !["Delete", "Backspace"].includes(e.key)) return;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
      e.preventDefault();
      deleteText();
    });
    $("auto-texts").onclick = () => {
      if (busy) return;
      const movable = page().reduce((n, p) => n + p.texts.filter((t) => !t.manual && t.kind !== "symbol").length, 0),
        fixed = page().reduce((n, p) => n + p.texts.filter((t) => t.manual && t.kind !== "symbol").length, 0);
      if (!movable && !fixed) return toast("이 페이지에는 아직 글자가 없어. ‘＋ 말풍선’이나 ‘＋ 효과음’으로 넣어 줘.");
      const all = !movable || (fixed > 0 && confirm(`직접 옮긴 글자 ${fixed}개도 규칙대로 다시 놓을까?\n‘취소’를 누르면 나머지만 놓아.`));
      remember();
      const boxes = L.geometry(layout(), state.settings).boxes;
      page().forEach((p, ci) =>
        T.autoPlace(p.texts, boxes[ci], {
          direction: state.settings.direction,
          measure,
          fonts: fontChoice(),
          only: (t) => all || !t.manual,
        }),
      );
      changed();
      renderTextBar();
      toast("규칙대로 다시 놓았어. 그림에 맞추려면 ‘그림 보고 자리 잡기’를 눌러 줘.");
    };
    $("smart-texts").onclick = () => smartPlace([selected[0]]);
    $("effects-page").onclick = () => addEffects([selected[0]]);
    $("effects-all").onclick = () => addEffects(state.pages.map((_, pi) => pi));
    $("smart-texts-all").onclick = () => smartPlace(state.pages.map((_, pi) => pi));
    $("free-layout").onclick = () => {
      if (layout().mode === "free") return;
      remember();
      state.layouts[selected[0]] = L.freeFromRows(layout(), page(), state.settings);
      changed();
      renderSizeControls();
      toast("기존 컷·이미지·프롬프트 및 행 사선 그대로 자유 배치로 전환했어.");
    };
    $("free-snap").onchange = () => {
      state.settings.snapEnabled = $("free-snap").checked;
      persist();
      renderSizeControls();
    };
    $("snap-distance").onchange = () => {
      state.settings.snapDistance = L.clamp($("snap-distance").value, 2, 30);
      persist();
      renderSizeControls();
    };
    for (const edge of ["top", "bottom", "left", "right"])
      $("slant-" + edge).onchange = () => {
        if (layout().mode !== "free") return;
        remember();
        L.setFreeSlant(layout(), selected[1], edge, $("slant-" + edge).value);
        changed();
        renderSizeControls();
      };
    $("reset-free-slants").onclick = () => {
      if (layout().mode !== "free") return;
      remember();
      for (const edge of ["top", "bottom", "left", "right"]) L.setFreeSlant(layout(), selected[1], edge, 0);
      changed();
      renderSizeControls();
    };
    for (const [id, preset] of [
      ["preset-tall", "tall"],
      ["preset-spotlight", "spotlight"],
    ])
      $(id).onclick = () => {
        if (
          !confirm(
            "현재 페이지의 컷 배치를 프리셋으로 바꿀까? 이미지·프롬프트는 유지되고 Ctrl+Z로 되돌릴 수 있어.",
          )
        )
          return;
        remember();
        state.layouts[selected[0]] = L.freePreset(page(), state.settings, preset, state.settings.direction);
        editMode = "layout";
        changed();
        renderSizeControls();
        toast("프리셋을 적용했어. 이제 각 컷을 자유롭게 조정해 줘.");
      };
    $("quick-make").onclick = quickMake;
    $("ai-plan").onclick = () => aiPlan();
    $("paste-plan").onclick = () => openPasteDialog();
    $("manual-plan").onclick = manualPlan;
    $("relayout").onclick = relayout;
    $("relayout-all").onclick = relayoutAll;
    $("generate-all").onclick = () => generateAll();
    $("effects-batch").onclick = () => addEffects(state.pages.map((_, pi) => pi));
    $("stop-batch").onclick = () => {
      if (!batch) return;
      batch.stop = true;
      $("busy-label").textContent = batch.stopLabel || "지금 그리는 컷까지만 하고 멈출게…";
    };
    document.querySelectorAll("#pane-nav button").forEach((b) => (b.onclick = () => setPane(b.dataset.pane)));
    for (const [id, mode] of [
      ["rule-layout", "story"],
      ["grid-layout", "grid"],
    ])
      $(id).onclick = () => {
        remember();
        state.layouts[selected[0]] = L.auto(page(), mode);
        changed();
        renderSizeControls();
      };
    $("demo-btn").onclick = () => {
      if (!confirmReplace("현재 프로젝트를 내장 예제로 교체할까?")) return;
      remember();
      state = demoProject();
      selected = [0, 0];
      refresh();
      persist();
    };
    $("add-page").onclick = () => {
      if (busy) return;
      if (state.pages.length >= 20) return toast("최대 20페이지까지 편집할 수 있어.", true);
      remember();
      state.pages.push([newPanel()]);
      state.layouts.push(null);
      state.layouts[state.pages.length - 1] = doujinFor(state.pages.length - 1);
      selected = [state.pages.length - 1, 0];
      refresh();
      persist();
      toast("새 페이지를 추가했어. 기존 페이지는 그대로야.");
    };
    $("add-panel").onclick = () => {
      if (busy) return;
      remember();
      if (page().length === 8) {
        if (state.pages.length === 20) {
          undoStack.pop();
          return toast("최대 20페이지·페이지당 8컷까지 지원해.", true);
        }
        state.pages.push([newPanel()]);
        state.layouts.push(null);
        state.layouts[state.pages.length - 1] = doujinFor(state.pages.length - 1);
        selected = [state.pages.length - 1, 0];
      } else {
        const free = layout().mode === "free",
          auto = isAutoLayout(layout()),
          variant = layout().variant || 0;
        page().push(newPanel());
        if (auto) state.layouts[selected[0]] = doujinFor(selected[0], variant);
        else if (free) {
          const available = L.addFreeRect(layout());
          if (!available) toast("빈 공간이 부족해 새 컷이 다른 컷과 겹칠 수 있어. 위치를 조정해 줘.", true);
        } else state.layouts[selected[0]] = L.auto(page());
        selected[1] = page().length - 1;
      }
      changed();
      renderEditor();
    };
    $("delete-panel").onclick = () => {
      if (busy || !confirm(`${label()} 컷과 그 이미지를 삭제할까?`)) return;
      remember();
      selectedText = null;
      const pi = selected[0];
      page().splice(selected[1], 1);
      if (!page().length) {
        state.pages.splice(pi, 1);
        state.layouts.splice(pi, 1);
        selected = [Math.min(pi, state.pages.length - 1), 0];
      } else {
        if (isAutoLayout(state.layouts[pi])) state.layouts[pi] = doujinFor(pi, state.layouts[pi].variant || 0);
        else if (state.layouts[pi].mode === "free") state.layouts[pi].rects.splice(selected[1], 1);
        else state.layouts[pi] = L.auto(page());
        selected[1] = Math.min(selected[1], page().length - 1);
      }
      refresh();
      persist();
    };
    for (const key of ["x", "y", "w", "h"])
      $("free-" + key).onchange = () => {
        if (layout().mode !== "free") return;
        remember();
        const rect = layout().rects[selected[1]],
          value = Number($("free-" + key).value);
        if (key === "x") rect.x = L.clamp(value, 0, L.W - rect.w);
        else if (key === "y") rect.y = L.clamp(value, 0, L.H - rect.h);
        else rect[key] = value;
        layout().rects[selected[1]] = L.freeRect(rect);
        layout().source = "직접 편집 · 자유 배치";
        changed();
        renderSizeControls();
      };
    $("image-zoom").oninput = () => {
      panel().imageZoom = L.clamp($("image-zoom").value, 1, 5);
      $("zoom-value").textContent = `${Math.round(panel().imageZoom * 100)}%`;
      changed();
    };
    $("reset-image-view").onclick = () => {
      remember();
      panel().imageZoom = 1;
      panel().focusX = 50;
      panel().focusY = 50;
      changed();
      renderEditor();
    };
    for (const [id, axis] of [
      ["panel-width", "x"],
      ["panel-height", "y"],
    ])
      $(id).onchange = () => {
        const b = L.geometry(layout(), state.settings).boxes[selected[1]];
        L.setShare(layout(), b.row, b.col, axis, Number($(id).value) / 100);
        changed();
        renderSizeControls();
      };
    $("row-slant").oninput = () => {
      const b = L.geometry(layout(), state.settings).boxes[selected[1]];
      layout().rows[b.row].slant = L.clamp($("row-slant").value, -18, 18);
      layout().source = "직접 편집";
      changed();
    };
    $("panel-border").oninput = () => {
      panel().border = $("panel-border").value === "" ? null : L.clamp($("panel-border").value, 0, 16);
      $("borderless").checked = panel().border === 0;
      changed();
    };
    $("borderless").onchange = () => {
      remember();
      panel().border = $("borderless").checked ? 0 : null;
      changed();
      renderEditor();
    };
    $("upload-breakout").onclick = () => $("breakout-file").click();
    $("remove-breakout").onclick = () => {
      if (!panel().breakoutImage) return;
      remember();
      panel().breakoutImage = null;
      changed();
      renderEditor();
      toast("돌출 레이어만 제거했어. 원본 컷 이미지는 그대로야.");
    };
    for (const key of ["scale", "x", "y"])
      $("breakout-" + key).onchange = () => {
        remember();
        const field = "breakout" + key[0].toUpperCase() + key.slice(1),
          range = key === "scale" ? [0.2, 4] : key === "x" ? [-1000, 1000] : [-1400, 1400];
        panel()[field] = L.clamp($("breakout-" + key).value, ...range);
        changed();
        renderEditor();
      };
    $("breakout-file").onchange = async (e) => {
      const file = e.target.files?.[0];
      try {
        if (!file) return;
        if (file.size > 30_000_000 || !["image/png", "image/webp"].includes(file.type))
          return toast("투명 PNG/WebP 30MB 이하 파일을 선택해 줘.", true);
        const source = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = () => reject(Error("돌출 파일 읽기 실패"));
          r.readAsDataURL(file);
        });
        const im = await bitmap(source);
        remember();
        panel().breakoutImage = safeImage({ image: source, width: im.width, height: im.height });
        panel().breakoutScale = 1;
        panel().breakoutX = 0;
        panel().breakoutY = 0;
        changed();
        renderEditor();
        toast("돌출 레이어를 추가했어. 투명 배경일 때 다른 컷이 가려지지 않아.");
      } catch (err) {
        toast(err.message, true);
      } finally {
        e.target.value = "";
      }
    };
    $("isolate-panel").onclick = () => {
      remember();
      state.layouts[selected[0]] = L.isolate(layout(), selected[1], page());
      changed();
      renderSizeControls();
    };
    $("join-row").onclick = () => {
      remember();
      const b = L.geometry(layout(), state.settings).boxes[selected[1]];
      state.layouts[selected[0]] = L.joinNext(layout(), b.row, page());
      changed();
      renderSizeControls();
    };
    $("page-svg").addEventListener("click", (e) => {
      if (drag || e.target.closest("[data-handle]")) return;
      const g = e.target.closest("[data-cut]");
      if (!g) return;
      selected[1] = Number(g.dataset.cut);
      if (pick.on && !busy) pick.cuts.has(selected[1]) ? pick.cuts.delete(selected[1]) : pick.cuts.add(selected[1]);
      renderCanvas();
      renderEditor();
    });
    $("page-svg").addEventListener("keydown", (e) => {
      if (busy) return;
      const h = e.target.closest("[data-handle]"),
        g = e.target.closest("[data-cut]");
      if (h && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        remember();
        const handle = L.geometry(layout(), state.settings).handles[Number(h.dataset.handle)];
        L.resizePair(
          layout(),
          handle,
          ["ArrowLeft", "ArrowUp"].includes(e.key) ? -10 : 10,
          state.settings.direction,
        );
        changed();
        renderSizeControls();
        $("page-svg").querySelector(`[data-handle="${h.dataset.handle}"]`)?.focus();
      } else if (g && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        selected[1] = Number(g.dataset.cut);
        renderCanvas();
        renderEditor();
      }
    });
    $("page-svg").addEventListener("pointerdown", (e) => {
      if (busy || editMode === "view" || pick.on) return;
      if (editMode === "text") {
        const handleEl = e.target.closest?.("[data-text-handle]"),
          textEl = e.target.closest?.("[data-text]"),
          cutEl = e.target.closest?.("[data-cut]");
        if (handleEl || textEl) {
          e.preventDefault();
          const id = handleEl ? selectedText : textEl.dataset.text,
            found = findText(id);
          if (!found) return;
          selectedText = id;
          selected[1] = found.ci;
          drag = {
            type: "text",
            action: handleEl?.dataset.textHandle || "move",
            id,
            ci: found.ci,
            pi: selected[0],
            base: clone(found.item),
            geo: textGeometry()
              .flat(2)
              .find((g) => g.id === id),
            start: pagePoint(e),
            startX: e.clientX,
            startY: e.clientY,
            pointerId: e.pointerId,
            remembered: false,
          };
          renderCanvas();
          renderEditor();
          renderTextBar();
        } else if (cutEl) {
          selected[1] = Number(cutEl.dataset.cut);
          selectedText = null;
          renderCanvas();
          renderEditor();
          renderTextBar();
        }
        return;
      }
      const fh = e.target.closest?.("[data-free-handle]"),
        cut = e.target.closest?.("[data-cut]");
      if (layout().mode === "free" && editMode === "layout" && (fh || cut)) {
        e.preventDefault();
        const ci = Number((fh || cut).dataset.cut);
        if (!Number.isInteger(ci) || !page()[ci]) return;
        selected[1] = ci;
        renderEditor();
        drag = {
          type: "free",
          edge: fh?.dataset.freeHandle || null,
          ci,
          base: clone(layout()),
          pi: selected[0],
          startX: e.clientX,
          startY: e.clientY,
          pointerId: e.pointerId,
          remembered: false,
        };
        $("page-svg").style.touchAction = "none";
        return;
      }
      if (editMode === "image" && cut) {
        e.preventDefault();
        const ci = Number(cut.dataset.cut);
        selected[1] = ci;
        renderEditor();
        if (!page()[ci]?.image) return toast("이 컷에 이미지를 먼저 넣어 줘.", true);
        drag = {
          type: "image",
          ci,
          pi: selected[0],
          base: clone(page()[ci]),
          startX: e.clientX,
          startY: e.clientY,
          pointerId: e.pointerId,
          remembered: false,
        };
        $("page-svg").style.touchAction = "none";
        return;
      }
      const el = e.target.closest?.("[data-handle]");
      if (!el) return;
      e.preventDefault();
      const handle = L.geometry(layout(), state.settings).handles[Number(el.dataset.handle)],
        rect = $("page-svg").getBoundingClientRect();
      remember();
      drag = {
        handle,
        base: clone(layout()),
        pi: selected[0],
        startX: e.clientX,
        startY: e.clientY,
        scale: view().w / rect.width,
        pointerId: e.pointerId,
      };
      $("page-svg").style.touchAction = "none";
    });
    window.addEventListener(
      "pointermove",
      (e) => {
        if (!drag || e.pointerId !== drag.pointerId) return;
        e.preventDefault();
        const rect = $("page-svg").getBoundingClientRect(),
          v = view(),
          dx = ((e.clientX - drag.startX) * v.w) / rect.width,
          dy = ((e.clientY - drag.startY) * v.h) / rect.height;
        if (Math.abs(dx) + Math.abs(dy) < 1) return;
        if (!drag.remembered) {
          if (drag.type) remember();
          drag.remembered = true;
        }
        if (drag.type === "text") {
          const found = findText(drag.id, drag.pi);
          if (!found) return;
          const item = found.item,
            box = L.geometry(state.layouts[drag.pi], state.settings).boxes[drag.ci],
            p = pagePoint(e);
          if (drag.action === "move") {
            // The centre may leave its panel (balloons straddle borders) but not the paper.
            item.x = (L.clamp(box.x + drag.base.x * box.w + (p.x - drag.start.x), 0, L.W) - box.x) / box.w;
            item.y = (L.clamp(box.y + drag.base.y * box.h + (p.y - drag.start.y), 0, L.H) - box.y) / box.h;
          } else if (drag.action === "scale") {
            const from = Math.hypot(drag.start.x - drag.geo.cx, drag.start.y - drag.geo.cy) || 1,
              to = Math.hypot(p.x - drag.geo.cx, p.y - drag.geo.cy);
            item.size = L.clamp((drag.base.size * to) / from, 10, 300);
            item.tailLen = (drag.base.tailLen * item.size) / drag.base.size;
          } else T.aimTail(item, drag.geo, p.x, p.y);
          item.manual = true;
          item.placed = true;
          renderCanvas();
          return;
        }
        if (drag.type === "free") {
          const lay = clone(drag.base);
          if (drag.edge) L.resizeFree(lay, drag.ci, drag.edge, dx, dy);
          else L.moveFree(lay, drag.ci, dx, dy);
          snapGuides =
            state.settings.snapEnabled && !e.altKey
              ? L.freeSnap(
                  lay,
                  drag.ci,
                  drag.edge,
                  state.settings.snapDistance,
                  { x: state.settings.gapX, y: state.settings.gapY },
                  state.settings.margin,
                ).guides
              : [];
          state.layouts[drag.pi] = lay;
          renderCanvas();
          renderSizeControls();
          renderPrompt();
          return;
        }
        if (drag.type === "image") {
          const p = state.pages[drag.pi][drag.ci],
            box = L.geometry(layout(), state.settings).boxes[drag.ci],
            im = imageRect(p.image, box, drag.base);
          p.focusX = im.w > box.w ? L.clamp(drag.base.focusX - (dx / (im.w - box.w)) * 100, 0, 100) : 50;
          p.focusY = im.h > box.h ? L.clamp(drag.base.focusY - (dy / (im.h - box.h)) * 100, 0, 100) : 50;
          renderCanvas();
          renderEditor();
          return;
        }
        const d = (drag.handle.axis === "x" ? e.clientX - drag.startX : e.clientY - drag.startY) * drag.scale;
        const lay = clone(drag.base);
        L.resizePair(lay, drag.handle, d, state.settings.direction);
        state.layouts[drag.pi] = lay;
        renderCanvas();
        renderSizeControls();
        renderPrompt();
      },
      { passive: false },
    );
    $("page-svg").addEventListener(
      "wheel",
      (e) => {
        if (busy || editMode !== "image") return;
        const g = e.target.closest?.("[data-cut]");
        if (!g) return;
        const ci = Number(g.dataset.cut),
          p = page()[ci];
        if (!p?.image) return;
        e.preventDefault();
        if (selected[1] !== ci) selected[1] = ci;
        const next = L.clamp((p.imageZoom ?? 1) + (e.deltaY < 0 ? 0.12 : -0.12), 1, 5);
        if (next !== p.imageZoom) {
          remember();
          p.imageZoom = next;
          changed();
          renderEditor();
        }
      },
      { passive: false },
    );
    const endDrag = () => {
      if (drag) {
        const modified = drag.remembered || !drag.type,
          lettering = drag.type === "text";
        drag = null;
        snapGuides = [];
        renderCanvas();
        if (lettering) (renderTextBar(), revealSelectedText());
        if (modified) persist();
      }
    };
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    $("save-page").onclick = savePage;
    $("generate").onclick = generate;
    $("cut-redraw").onclick = async () => {
      if (!pick.on) return generate();
      if (busy) return;
      const pi = selected[0],
        targets = [...pick.cuts].sort((a, b) => a - b).map((ci) => [pi, ci]);
      if (!targets.length) return toast("다시 그릴 컷을 눌러서 골라 줘. 초록 체크가 붙은 컷만 그려.");
      pick = { on: false, page: pi, cuts: new Set() };
      await generateAll({ targets });
    };
    $("cut-pick").onclick = () => {
      if (busy) return;
      pick = { on: true, page: selected[0], cuts: new Set([selected[1]]) };
      renderCanvas();
    };
    $("pick-all").onclick = () => {
      pick.cuts = pick.cuts.size === page().length ? new Set() : new Set(page().map((_, ci) => ci));
      renderCanvas();
    };
    $("pick-done").onclick = () => {
      pick = { on: false, page: selected[0], cuts: new Set() };
      renderCanvas();
    };
    $("view-simple").onclick = () => setPromptView("simple");
    $("view-split").onclick = () => setPromptView("split");
    $("simple-scene").addEventListener("focus", () => busy || remember());
    $("simple-scene").addEventListener("input", (e) => setCustom("scene", 0, e.target.value));
    // an emptied box goes back to the automatic text
    $("simple-scene").addEventListener("change", (e) => (e.target.value = B.composePrompt(generationBody()).scene));
    $("simple-scene-reset").onclick = () => {
      if (busy) return;
      remember();
      setCustom("scene", 0, "");
    };
    $("simple-characters").addEventListener("focusin", (e) => e.target.dataset.simpleCharacter && !busy && remember());
    $("simple-characters").addEventListener("input", (e) => e.target.dataset.simpleCharacter && setCustom("character", Number(e.target.dataset.simpleCharacter), e.target.value));
    $("simple-characters").addEventListener("change", (e) => {
      const id = Number(e.target.dataset.simpleCharacter);
      if (id) e.target.value = B.composePrompt(generationBody()).characters.find((ch) => ch.id === id)?.caption ?? e.target.value;
    });
    $("simple-characters").addEventListener("click", (e) => {
      const reset = e.target.closest("[data-simple-reset]");
      if (!reset || busy) return;
      remember();
      setCustom("character", Number(reset.dataset.simpleReset), "");
      renderPromptView();
    });
    $("cut-fix").onclick = openFix;
    $("fix-open").onclick = openFix;
    $("close-fix").onclick = () => $("fix-dialog").close();
    $("fix-form").onsubmit = (e) => {
      e.preventDefault();
      fixCut();
    };
    for (const [chips, field] of [["fix-chips", "fix-request"], ["fixmany-chips", "fixmany-request"]])
      $(chips).onclick = (e) => {
        const chip = e.target.closest("[data-fix-chip]");
        if (!chip) return;
        const box = $(field),
          have = box.value.trim();
        if (!have.includes(chip.dataset.fixChip)) box.value = (have ? `${have}, ` : "") + chip.dataset.fixChip;
      };
    $("pick-fix").onclick = openFixMany;
    $("close-fixmany").onclick = () => $("fixmany-dialog").close();
    $("fixmany-form").onsubmit = (e) => {
      e.preventDefault();
      fixMany();
    };
    $("fix-result").onclick = (e) => {
      if (e.target.closest("[data-fix-undo]")) {
        if (busy || !lastFix || undoStack[undoStack.length - 1] !== lastFix.entry) return;
        lastFix = null;
        restoreHistory(undoStack, redoStack);
        toast("고치기 전의 설정과 그림으로 되돌렸어.");
        renderFixResult();
      } else if (e.target.closest("[data-fix-close]")) {
        lastFix = null;
        renderFixResult();
      }
    };
    $("cut-open").onclick = () => {
      setPane("cut");
      // on a phone the panel settings replace the page: start at their top
      if (matchMedia("(max-width: 980px)").matches) window.scrollTo(0, 0);
    };
    $("copy-story-prep").onclick = () => {
      if (!state.story.trim()) return toast("먼저 스토리를 입력해 줘.", true);
      return copyText(storyPreparationText(), "외부 AI에 붙여넣을 스토리 정리 프롬프트를 복사했어.");
    };
    for (const btn of document.querySelectorAll("[data-copy-part]"))
      btn.onclick = () =>
        copyText(
          promptParts()[btn.dataset.copyPart],
          `${btn.textContent.trim()} 완료. NovelAI의 해당 입력칸에 붙여넣어 줘.`,
        );
    $("preview-json").onclick = async () => {
      try {
        const body = generationBody();
        body.reference = await referencePayload(body.panel);
        const payload = B.buildNovelAIPayload(body),
          images = payload.parameters.director_reference_images;
        if (images) payload.parameters.director_reference_images = images.map((v) => `(레퍼런스 그림 base64 ${v.length}자 생략)`);
        download(
          new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
          `novelai-request-${label()}.json`,
        );
        toast("생성 없이 요청 JSON을 저장했어. Seed가 −1이면 실제 생성 때는 다른 무작위 값이 쓰여.");
      } catch (e) {
        toast(e.message, true);
      }
    };
    $("download-image").onclick = () => {
      if (!panel().image) return;
      const a = document.createElement("a");
      a.href = panel().image.image;
      a.download = `manga-panel-${label()}.${a.href.startsWith("data:image/jpeg") ? "jpg" : a.href.startsWith("data:image/webp") ? "webp" : "png"}`;
      a.click();
    };
    $("upload-image").onclick = () => $("image-file").click();
    $("image-dropzone").onclick = () => {
      if (!busy) $("image-file").click();
    };
    $("image-dropzone").onkeydown = (e) => {
      if ((e.key === "Enter" || e.key === " ") && !busy) {
        e.preventDefault();
        $("image-file").click();
      }
    };
    $("image-file").onchange = async (e) => {
      const file = e.target.files?.[0];
      try {
        if (file) await insertImage(file, [...selected]);
      } finally {
        e.target.value = "";
      }
    };
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes("Files");
    for (const id of ["paper-dropzone", "image-dropzone"]) {
      const zone = $(id);
      zone.addEventListener("dragenter", (e) => {
        if (!busy && hasFiles(e)) {
          e.preventDefault();
          zone.classList.add("drag-over");
        }
      });
      zone.addEventListener("dragover", (e) => {
        if (!busy && hasFiles(e)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          zone.classList.add("drag-over");
        }
      });
      zone.addEventListener("dragleave", (e) => {
        if (!zone.contains(e.relatedTarget)) zone.classList.remove("drag-over");
      });
      zone.addEventListener("drop", async (e) => {
        zone.classList.remove("drag-over");
        if (busy || !hasFiles(e)) return;
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length !== 1) return toast("이미지는 한 번에 한 장씩 드래그해 줘.", true);
        const target = e.target.closest?.("[data-cut]");
        const index = id === "paper-dropzone" && target ? Number(target.dataset.cut) : selected[1];
        const dest = [selected[0], index];
        if (!Number.isInteger(index) || index < 0 || index >= state.pages[dest[0]].length)
          return toast("이미지를 넣을 컷 안에 드래그해 줘.", true);
        selected = dest;
        renderCanvas();
        renderEditor();
        await insertImage(files[0], dest);
      });
    }

    const menus = ["file-menu", "save-menu", "sfx-menu"];
    const toggleMenu = (id, anchor) => {
      const menu = $(id),
        open = menu.hidden;
      for (const other of menus) $(other).hidden = true;
      if (!open) return;
      const r = anchor.getBoundingClientRect();
      menu.style.top = `${Math.round(r.bottom + 6)}px`;
      menu.style.right = `${Math.max(8, Math.round(innerWidth - r.right))}px`;
      menu.hidden = false;
      if (r.bottom + 6 + menu.offsetHeight > innerHeight - 8) menu.style.top = `${Math.max(8, Math.round(r.top - 6 - menu.offsetHeight))}px`;
    };
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".pop-menu, #import-btn, #export-btn, #cut-sfx")) for (const id of menus) $(id).hidden = true;
    });
    // ♪ 효과음: this panel again, more for this panel, the page, everything
    $("cut-sfx").onclick = () => {
      if (busy) return;
      $("sfx-cut-redo").textContent = `${label()} 컷 효과음 다시 넣기`;
      $("sfx-cut-more").textContent = `${label()} 컷에 효과음 더 넣기`;
      $("sfx-page").textContent = `${selected[0] + 1}쪽 전부`;
      toggleMenu("sfx-menu", $("cut-sfx"));
    };
    for (const [id, run] of [
      ["sfx-cut-redo", () => addEffects([selected[0]], { only: [...selected] })],
      ["sfx-cut-more", () => addEffects([selected[0]], { only: [...selected], more: true })],
      ["sfx-page", () => addEffects([selected[0]])],
      ["sfx-all", () => addEffects(state.pages.map((_, pi) => pi))],
    ])
      $(id).onclick = () => {
        $("sfx-menu").hidden = true;
        run();
      };
    $("import-btn").onclick = () => toggleMenu("file-menu", $("import-btn"));
    $("open-project").onclick = () => {
      $("file-menu").hidden = true;
      $("import-file").click();
    };
    $("backup-project").onclick = () => {
      $("file-menu").hidden = true;
      exportProject();
    };
    // 저장 saves pictures. With one page there is nothing to choose.
    $("export-btn").onclick = () => {
      if (state.pages.length < 2) return savePages("this");
      $("save-this").textContent = `이 페이지만 (${selected[0] + 1}쪽)`;
      $("save-all").textContent = `전체 ${state.pages.length}쪽 한꺼번에`;
      toggleMenu("save-menu", $("export-btn"));
    };
    $("save-this").onclick = () => savePages("this");
    $("save-all").onclick = () => savePages("all");
    $("import-file").onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      setBusy(true, "프로젝트와 이미지를 읽는 중…");
      try {
        if (file.size > 300_000_000) throw Error("프로젝트 파일이 너무 커. 300MB 이하를 사용해 줘.");
        const obj = readBackup(await file.text(), file.size),
          next = placePending(await hydrateImages(normalizeProject(obj)));
        if (!confirmReplace("선택한 프로젝트로 교체할까?")) return;
        remember();
        state = next;
        selected = [0, 0];
        refresh();
        persist();
        toast(
          obj.schemaVersion >= 4
            ? "이미지와 레이아웃까지 불러왔어."
            : "이전 프로젝트를 가져왔어. JSON에 없는 이미지는 ‘내 이미지 넣기’로 추가해 줘.",
        );
      } catch (e) {
        toast(e.message, true);
      } finally {
        e.target.value = "";
        setBusy(false);
      }
    };
    $("api-settings").onclick = () => openKeys();
    const clearInputs = () => {
      $("gemini-key").value = "";
      $("grok-key").value = "";
      $("novelai-key").value = "";
    };
    // A key typed into one AI's field picks that AI, unless the choice was changed by hand.
    let plannerTouched = false;
    $("keys-dialog").addEventListener("close", () => (plannerTouched = false));
    $("planner-choice").onchange = () => (plannerTouched = true);
    for (const [field, ai, other] of [
      ["gemini-key", "gemini", "grok-key"],
      ["grok-key", "grok", "gemini-key"],
    ])
      $(field).addEventListener("input", () => {
        if (!plannerTouched && $(field).value.trim() && !$(other).value.trim()) $("planner-choice").value = ai;
      });
    $("close-keys").onclick = () => $("keys-dialog").close();
    $("keys-dialog").addEventListener("close", clearInputs);
    const saveKeys = () => {
      const model = $("gemini-model").value.trim(),
        grokModel = $("grok-model").value.trim();
      B.keys.set(
        {
          gemini: $("gemini-key").value,
          grok: $("grok-key").value,
          novelai: $("novelai-key").value,
          geminiModel: model,
          grokModel,
          planner: $("planner-choice").value,
        },
        $("remember-keys").checked,
      );
      if (!model) B.keys.remove("geminiModel");
      if (!grokModel) B.keys.remove("grokModel");
      clearInputs();
      status();
    };
    $("keys-form").onsubmit = (e) => {
      e.preventDefault();
      try {
        saveKeys();
        refreshAnlas();
        $("keys-dialog").close();
        toast($("remember-keys").checked ? "키를 이 기기에 저장했어." : "키를 이번 방문 동안만 기억할게.");
      } catch (err) {
        logLine($("diagnose-log"), err.message, "bad");
      }
    };
    $("clear-keys").onclick = () => {
      if (!confirm("이 기기에 저장된 Gemini·Grok 키와 NovelAI 토큰을 지울까?")) return;
      B.keys.clear();
      clearInputs();
      status();
      refreshAnlas();
      $("diagnose-log").replaceChildren();
      toast("이 기기에서 키를 지웠어.");
    };
    $("diagnose").onclick = async () => {
      const button = $("diagnose"),
        log = $("diagnose-log");
      button.disabled = true;
      log.replaceChildren();
      try {
        saveKeys(); // so a freshly typed key is the one being tested
      } catch (err) {
        logLine(log, err.message, "bad");
      }
      const s = B.keys.status();
      if (!s.novelai) logLine(log, "NovelAI: 토큰이 없어. 그림 생성을 쓰려면 넣어 줘.", "warn");
      else {
        const line = logLine(log, "NovelAI: 토큰 확인 중…");
        try {
          const r = await B.checkNovelAI();
          anlas = r.anlas;
          showAnlas(r.anlas == null ? "Anlas 확인 불가" : `Anlas ${r.anlas.toLocaleString()} 남음`);
          line.textContent = `NovelAI: 토큰 확인됨${r.tier ? ` · 구독 ${r.tier}` : ""}${r.anlas != null ? ` · Anlas ${r.anlas.toLocaleString()}` : ""}${r.active ? "" : " · 구독이 활성 상태가 아니야"}`;
          line.className = r.active ? "good" : "warn";
        } catch (err) {
          line.textContent = err.message;
          line.className = "bad";
        }
      }
      const chosen = B.planner();
      logLine(log, `컷 나누기 AI: ${chosen.name}${chosen.ready ? "" : " · 키가 없어. 컷 나누기는 ‘채팅 AI로 컷 나누기’로도 할 수 있어."}`, chosen.ready ? "" : "warn");
      if (s.gemini) {
        const line = logLine(log, "Gemini: 쓸 수 있는 모델을 찾는 중…");
        try {
          const r = await B.checkGemini();
          if (!B.keys.get("geminiModel")) B.keys.set({ geminiModel: r.model }, $("remember-keys").checked);
          line.textContent = `Gemini: 연결됨 · ${r.model} 사용${chosen.id === "gemini" ? "" : " (지금은 안 써)"}`;
          line.className = "good";
          status();
        } catch (err) {
          line.textContent = err.message;
          line.className = "bad";
        }
      }
      if (s.grok) {
        const line = logLine(log, "Grok: 쓸 수 있는 모델을 찾는 중…");
        try {
          const r = await B.checkGrok();
          if (!B.keys.get("grokModel")) B.keys.set({ grokModel: r.model }, $("remember-keys").checked);
          const seeing =
            r.image !== false ? "" : r.imageModel ? ` · 그림 보고 자리 잡기는 ${r.imageModel}` : " · 이 키로는 그림을 볼 수 있는 모델이 없어서 ‘그림 보고 자리 잡기’는 못 해";
          const waiting = r.deferred ? " · 오래 걸리는 답은 맡겨 두고 받아 와" : " · 오래 걸리는 답은 15분까지 기다려";
          line.textContent = `Grok: 연결됨 · ${r.model} 사용${seeing}${chosen.id === "grok" ? "" : " (지금은 안 써)"}${waiting}`;
          line.className = r.image === false && !r.imageModel ? "warn" : "good";
          status();
        } catch (err) {
          line.textContent = err.message;
          line.className = "bad";
        }
      }
      button.disabled = false;
    };
    $("test-image").onclick = async () => {
      const button = $("test-image"),
        log = $("diagnose-log");
      try {
        saveKeys();
      } catch (err) {
        return void logLine(log, err.message, "bad");
      }
      if (!B.keys.get("novelai")) return void logLine(log, "NovelAI 토큰을 먼저 넣어 줘.", "warn");
      if (!confirm("NovelAI로 테스트 그림 1장을 실제로 생성할까? 계정 상태에 따라 Anlas가 들 수 있어.")) return;
      button.disabled = true;
      const line = logLine(log, "테스트 그림 생성 중… (보통 10~40초)");
      try {
        const body = generationBody();
        Object.assign(body.globals, { width: 832, height: 1216 });
        const p = body.panel,
          g = body.globals;
        // An empty project still needs something to draw.
        const draft = B.composePrompt(body);
        if (!draft.scene.trim() && !draft.characters.length)
          g.base = "ocean, blue sky, landscape";
        body.reference = await referencePayload(null);
        const result = await B.generateImage(body);
        $("test-image-result").src = result.image;
        $("test-image-result").hidden = false;
        line.textContent = `테스트 그림 생성 성공 · Seed ${result.seed}. 이제 ‘뚝딱 만들기’와 ‘빈 컷 모두 그리기’를 쓸 수 있어.`;
        line.className = "good";
      } catch (err) {
        line.textContent = err.message;
        line.className = "bad";
      } finally {
        button.disabled = false;
      }
    };
    // ---- chat-AI planning (no API key) ----
    $("close-paste").onclick = () => $("paste-dialog").close();
    $("copy-chat-prompt").onclick = async () => {
      try {
        if (!state.story.trim()) throw Error("먼저 스토리 칸에 이야기를 넣어 줘.");
        const { pages, minCuts, maxCuts } = readPlanSettings();
        const text = B.chatPlanPrompt(state.story, pages, minCuts, maxCuts, state.settings.direction, state.globals, {
          sfxLang: state.settings.sfxLang,
          narration: state.settings.narration,
        });
        $("chat-prompt-text").value = text;
        try {
          await navigator.clipboard.writeText(text);
          $("paste-status").textContent = "지시문을 복사했어. 채팅 AI에 붙여넣고 받은 답을 아래 칸에 넣어 줘.";
        } catch {
          // Clipboard blocked: show the text so it can be copied by hand.
          $("chat-prompt-text").hidden = false;
          $("chat-prompt-text").select();
          $("paste-status").textContent = "자동 복사가 막혀서 지시문을 위에 펼쳤어. 전체 선택해서 복사해 줘.";
        }
      } catch (e) {
        $("paste-status").textContent = e.message;
      }
    };
    $("apply-pasted-plan").onclick = applyPastedPlan;
    // ---- character reference picture ----
    $("ref-upload").onclick = () => $("ref-file").click();
    $("ref-file").onchange = async (e) => {
      const file = e.target.files?.[0];
      try {
        if (!file) return;
        if (file.size > 30_000_000 || !["image/png", "image/jpeg", "image/webp"].includes(file.type))
          return toast("30MB 이하 PNG·JPEG·WebP를 골라 줘.", true);
        const source = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = () => reject(Error("파일 읽기에 실패했어."));
          r.readAsDataURL(file);
        });
        // Keep the stored copy reasonably small: it is sent with every generation.
        const im = await bitmap(source),
          k = Math.min(1, 1536 / Math.max(im.width, im.height)),
          canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(im.width * k));
        canvas.height = Math.max(1, Math.round(im.height * k));
        canvas.getContext("2d").drawImage(im, 0, 0, canvas.width, canvas.height);
        const clean = safeImage({ image: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height });
        remember();
        Object.assign(state.reference, { image: clean.image, width: clean.width, height: clean.height, enabled: true });
        referenceCache.clear();
        renderReference();
        persist();
        toast("레퍼런스 그림을 넣었어. 이 기기의 프로젝트에만 저장돼.");
      } catch (err) {
        toast(err.message || "그림을 읽지 못했어.", true);
      } finally {
        e.target.value = "";
      }
    };
    $("ref-remove").onclick = () => {
      if (!state.reference.image) return;
      remember();
      Object.assign(state.reference, { image: null, width: 0, height: 0 });
      referenceCache.clear();
      renderReference();
      persist();
    };
    $("ref-style-all").onchange = () => {
      state.settings.styleFromSheet = $("ref-style-all").checked;
      persist();
    };
    $("ref-outfit-style").onchange = () => {
      state.settings.outfitStyle = $("ref-outfit-style").checked;
      renderPrompt();
      persist();
    };
    $("ref-enabled").onchange = () => {
      state.reference.enabled = $("ref-enabled").checked;
      persist();
    };
    $("ref-type").onchange = () => {
      state.reference.type = $("ref-type").value;
      persist();
    };
    $("ref-strength").oninput = () => {
      state.reference.strength = L.clamp($("ref-strength").value, 0, 5);
      $("ref-strength-value").textContent = state.reference.strength.toFixed(2);
      persist();
    };
  }
  async function init() {
    let restored = false;
    B.onCost(noteGrokCost);
    // A request the phone cut (another app, a network switch) is sent again once the page is back: say so.
    B.configure({
      onNetwork: ({ provider, state: step, away, collecting }) =>
        toast(
          collecting
            ? // the request itself is safe with the AI; only fetching its answer was interrupted
              step === "direct"
              ? `${provider} 답을 받아 올 길이 막혀 있어서 같은 요청을 다시 보냈어. 이번엔 이 화면을 켜 둔 채로 기다려 줘.`
              : step === "retrying"
                ? `${provider} 답을 다시 받아 오는 중이야.`
                : `${provider}${provider === "Grok" ? "이" : "가"} 계속 답을 쓰고 있어. ${away ? "이 화면으로 돌아오면" : "다 되면"} 받아 올게. 그냥 기다리면 돼.`
            : step === "retrying"
              ? `끊긴 ${provider} 요청을 다시 보내는 중이야.`
              : away
                ? `${provider} 요청이 끊겼어. 이 화면으로 돌아오면 다시 보낼게.`
                : `${provider} 연결이 잠깐 끊겼어. 다시 보내 볼게.`,
        ),
    });
    state = demoProject();
    try {
      db = await openDB();
      db.onversionchange = () => db.close();
      const read = await dbRead();
      let saved = read?.project,
        carried = false;
      if (read?.missing) setTimeout(() => toast(`저장된 그림 ${read.missing}장을 읽지 못해서 그 컷은 비워 뒀어. 프로젝트 파일 백업이 있으면 그걸 열어 줘.`, true), 0);
      // Carried over once from the storage of an earlier version, which is left as it is.
      for (const [name, note] of [["manga-tag-studio-v5", ""], ["manga-tag-studio-v4", "기존 V4 작업을 가져왔어. V4 원본 저장소는 유지돼."]]) {
        if (saved) break;
        try {
          saved = await legacyRead(name);
          if (saved) ((carried = true), note && toast(note));
        } catch (e) {
          console.warn(`${name} 자동 저장 불러오기 실패:`, e.message);
        }
      }
      if (saved) {
        state = placePending(normalizeProject(saved));
        restored = true;
        if (carried) persist(0); // into the new storage right away
      } else {
        const old = localStorage.getItem("manga-tag-studio-v1");
        if (old) {
          state = normalizeProject(JSON.parse(old));
          toast("이 브라우저의 이전 프로젝트를 가져왔어.");
        }
      }
      $("save-state").textContent = "● 자동 저장 준비";
    } catch {
      $("save-state").textContent = "수동 저장 필요";
      toast("자동 저장을 사용할 수 없어. 파일 → 프로젝트 파일로 백업을 이용해 줘.", true);
    }
    bind();
    refresh();
    status();
    initShare();
    refreshAnlas();
    // Story pane extras added after V6.7: clear button, copy of the planner's raw answer, story writer.
  document.getElementById("clear-story")?.addEventListener("click", () => {
    const ta = document.getElementById("story");
    if (!ta || !ta.value.trim()) return;
    if (confirm("스토리 칸을 전부 지울까?\n실행 취소로 되돌릴 수 있어.")) {
      remember();
      ta.value = "";
      ta.dispatchEvent(new Event("input"));
      toast("스토리를 지웠어. 실행 취소로 되돌릴 수 있어.");
    }
  });
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-copy-raw]");
    if (!btn) return;
    const pre = btn.closest("section")?.querySelector(".debug-raw");
    if (!pre) return;
    navigator.clipboard.writeText(pre.textContent || "").then(() => toast("원본 JSON을 복사했어.")).catch(() => toast("복사에 실패했어."));
  });
    // Returning users land on the page they were working on; newcomers start at the story.
    setPane(restored ? "page" : "story");
    window.addEventListener("resize", () => !drag && renderCanvas());
  }
  init().catch((e) => toast("편집기 초기화 오류: " + e.message, true));
})();
