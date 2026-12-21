/* Project migration and image fitting, shared with dependency-free regression tests. */
(function (root, factory) {
  if (typeof module === "object" && module.exports)
    module.exports = factory(require("./layout.js"), require("node:crypto").webcrypto, require("./bubbles.js"), require("./backend.js"));
  else root.MangaProject = factory(root.MangaLayout, root.crypto, root.MangaBubbles, root.MangaBackend);
})(typeof globalThis !== "undefined" ? globalThis : this, function (L, crypto, T, B) {
  "use strict";
  const uid = () =>
    crypto.randomUUID ? crypto.randomUUID() : `p-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const textFields = [
    "summary",
    "common",
    "interaction",
    "camera",
    "composition",
    "mood",
    "setting",
    "blocking",
    "reason",
  ];
  const globalDefaults = {
    base: "",
    negative: "",
    model: "nai-diffusion-5-full",
    width: 832,
    height: 1216,
    steps: 23,
    scale: 7,
    seed: -1,
    // Same switches as NovelAI's own screen: Furry mode, quality tags, Undesired Content preset.
    furry: false,
    quality: true,
    ucPreset: "heavy",
    // Black-and-white manga look: adds monochrome/screentone tags and stops the preset from banning them.
    mono: false,
  };
  const referenceDefaults = { image: null, type: "character", strength: 0.6, enabled: true };
  const settingDefaults = {
    direction: "rtl",
    gapX: 16,
    gapY: 20,
    border: 4,
    margin: 32,
    borderColor: "#202024",
    snapEnabled: true,
    snapDistance: 12,
    // Doujinshi-style automatic layout: 0 = straight gutters, 1 = normal, 2 = strong slants.
    doujinSlant: 1,
    doujinBleed: true,
    // Lettering: font presets from bubbles.js, and the language the planner writes sound effects in.
    fontDialogue: "jua",
    fontSfx: "hand",
    // How balloons are drawn (bubbles.js STYLES), their line colour, and which kind the planner's
    // thoughts and narration become.
    balloonStyle: "manga",
    balloonInk: T.INK,
    thoughtKind: "auto", // "auto": each thought is a cloud or a black balloon as the story AI says; "thought" / "inner": all of them one kind
    letteringV: 2,
    balloonVariety: true, // balloons made from a plan get different bodies by rule (bubbles.js varietyShape)
    narrationKind: "narration",
    sfxLang: "mix",
    smartPlace: true,
    // Sound effects: the planner's words wait as hints (panel.sfxPlan) until every empty panel is drawn; then
    // the story AI looks at the pictures and letters them. false = placed with the plan, as before V6.11.
    sfxAfter: true,
    // Consistency between panels: one seed per scene for the first drawing, and fixed sides
    // (NovelAI character positions) when two or more characters share a panel.
    sceneSeed: true,
    useCoords: true,
    // Leave out look and outfit tags the camera cannot show (shoes in a close-up, eyes from behind).
    cameraFilter: true,
    // May the planner fill in a cast entry whose look is still empty? What the user wrote is never changed either way.
    fillBlankCast: true,
    // How the AI splits a story into panels: "auto" = long stories in two steps (storyboard, then all pages at
    // the same time); "once" = always one request, as before V6.10.
    planSplit: "auto",
    // ✦ AI로 고치기: show the story AI the panel's current picture, and draw the panel again right after the fix.
    fixPicture: true,
    styleFromSheet: true, // a panel in which nobody has a reference sheet still gets one, for its drawing style only
    outfitStyle: true, // V6.19: other clothes than the normal outfit and no sheet of them: the basic sheet lends its style only
    fixRedraw: true,
    // How much narration and inner thought the planner writes: "less" | "normal" | "more".
    narration: "normal",
    // How long the story AI thinks over light jobs (fixing a panel, effects, placing balloons): "low" | "medium" | "high".
    effort: "low",
  };
  /* The record of the last ✦ AI로 고치기 on a panel: what was asked, what the AI said and what it changed. */
  function panelFix(f) {
    if (!f || typeof f !== "object" || Array.isArray(f)) return null;
    const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : ""),
      changes = (Array.isArray(f.changes) ? f.changes : [])
        .filter((c) => c && typeof c === "object" && typeof c.label === "string")
        .slice(0, 30)
        .map((c) => ({ label: c.label.slice(0, 80), before: text(c.before, 600), after: text(c.after, 600) }));
    if (!changes.length && !text(f.note, 1)) return null;
    return { request: text(f.request, 600), note: text(f.note, 400), advice: text(f.advice, 500), changes, model: text(f.model, 80), at: text(f.at, 40), sawPicture: f.sawPicture === true, drawn: f.drawn === true };
  }
  /* Prompt boxes rewritten by hand in the simple prompt view: { scene?, characters?: { [cast id]: text } }. */
  function panelCustom(c) {
    if (!c || typeof c !== "object" || Array.isArray(c)) return null;
    const out = {},
      scene = typeof c.scene === "string" ? c.scene.trim().slice(0, 6000) : "",
      characters = {};
    if (scene) out.scene = scene;
    if (c.characters && typeof c.characters === "object" && !Array.isArray(c.characters))
      for (const [id, text] of Object.entries(c.characters).slice(0, 24)) if (/^[1-9]\d{0,5}$/.test(id) && typeof text === "string" && text.trim()) characters[id] = text.trim().slice(0, 4000);
    if (Object.keys(characters).length) out.characters = characters;
    return Object.keys(out).length ? out : null;
  }
  const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];
  /* Who is in a brand-new panel: the first two characters of the cast, like the two-character editor did. */
  const defaultActors = (cast) =>
    (cast || [])
      .filter((c) => c.kind === "character")
      .slice(0, 2)
      .map((c) => ({ id: c.id, tags: "", states: [], side: "auto" }));
  const emptyPanel = () => ({
    uid: uid(),
    ...Object.fromEntries(textFields.map((k) => [k, ""])),
    importance: 2,
    beat: "dialogue",
    aspect: "square",
    scene: 0,
    actors: [],
    // What the planner wrote for this panel, untouched (JSON text), for the prompt inspector.
    raw: "",
    imageFit: "cover",
    imageZoom: 1,
    focusX: 50,
    focusY: 50,
    border: null,
    image: null,
    texts: [],
    breakoutImage: null,
    breakoutScale: 1,
    breakoutX: 0,
    breakoutY: 0,
  });
  function safeImage(value) {
    if (!value) return null;
    if (typeof value === "string") value = { image: value };
    if (
      typeof value.image !== "string" ||
      value.image.length > 42000000 ||
      !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(value.image)
    )
      throw Error("지원되지 않는 이미지 데이터야. PNG·JPEG·WebP를 사용해 줘.");
    return {
      image: value.image,
      seed: Number.isFinite(value.seed) ? value.seed : null,
      width: Number(value.width) || 0,
      height: Number(value.height) || 0,
    };
  }
  /* How thoughts are drawn. Until V6.15 every thought was one kind and "cloud" was what nobody had chosen:
     a project saved before then moves to "auto" once (the AI picks per line); black stays black. */
  const thoughtKindOf = (st) => (st?.thoughtKind === "inner" ? "inner" : st?.thoughtKind === "auto" || !(Number(st?.letteringV) >= 2) ? "auto" : "thought");
  function normalizeProject(obj) {
    if (!obj || !Array.isArray(obj.pages) || !obj.pages.length || obj.pages.length > 20)
      throw Error("프로젝트의 페이지 수는 1~20여야 해.");
    const seen = new Set();
    // The cast. Projects from before it existed had two fixed characters: they become entries 1 and 2.
    const legacyCast = !Array.isArray(obj.globals?.cast);
    const usesSecond =
      legacyCast &&
      (String(obj.globals?.character2 || "").trim() ||
        obj.pages.some((source) => (Array.isArray(source) ? source : source?.panels || []).some((p) => String(p?.character2 || "").trim())));
    const cast = legacyCast
      ? B.normalizeCast([
          { id: 1, name: "캐릭터 1", look: obj.globals?.character1 },
          ...(usesSecond ? [{ id: 2, name: "캐릭터 2", look: obj.globals?.character2 }] : []),
        ])
      : B.normalizeCast(obj.globals.cast);
    const scenes = B.normalizeScenes(obj.scenes).map((s) => ({ ...s, seed: s.seed ?? randomSeed() }));
    const letteringKinds = { thought: thoughtKindOf(obj.settings), narration: obj.settings?.narrationKind, variety: obj.settings?.balloonVariety !== false },
      sfxLater = obj.settings?.sfxAfter !== false,
      words = (list) =>
        (Array.isArray(list) ? list : [])
          .map((w) => String(w ?? "").trim().slice(0, 16))
          .filter(Boolean)
          .slice(0, 3);
    const pages = obj.pages.map((source, pi) => {
      const panels = Array.isArray(source) ? source : source?.panels;
      if (!Array.isArray(panels) || !panels.length || panels.length > 8)
        throw Error("각 페이지에는 1~8컷이 필요해.");
      return panels.map((p, ci) => {
        if (!p || typeof p !== "object" || Array.isArray(p)) throw Error("컷 데이터 형식이 잘못됐어.");
        const v = emptyPanel();
        for (const key of textFields) {
          if (p[key] != null && typeof p[key] !== "string") throw Error("태그와 설명은 문자열이어야 해.");
          v[key] = (p[key] || "").slice(0, 20000);
        }
        const inferred = L.infer(v);
        for (const key of ["beat", "aspect", "reason"]) v[key] = p[key] || inferred[key];
        v.importance = L.clamp(p.importance ?? inferred.importance, 1, 5);
        v.uid = typeof p.uid === "string" && /^[\w-]{1,90}$/.test(p.uid) && !seen.has(p.uid) ? p.uid : uid();
        seen.add(v.uid);
        v.actors = (
          Array.isArray(p.actors)
            ? B.normalizeActors(p.actors)
            : [1, 2]
                .filter((i) => p[`present${i}`] !== false)
                .map((i) => ({ id: i, tags: String(p[`character${i}`] || "").slice(0, 2000), states: [], side: "auto" }))
        ).filter((a) => cast.some((c) => c.id === a.id));
        v.scene = scenes.some((s) => s.id === Number(p.scene)) ? Number(p.scene) : 0;
        v.raw = typeof p.raw === "string" ? p.raw.slice(0, 6000) : "";
        const fix = panelFix(p.fix);
        if (fix) v.fix = fix;
        const custom = panelCustom(p.custom);
        if (custom) v.custom = custom;
        v.imageFit = p.imageFit === "contain" ? "contain" : "cover";
        v.imageZoom = L.clamp(p.imageZoom ?? 1, 1, 5);
        v.focusX = L.clamp(p.focusX ?? 50, 0, 100);
        v.focusY = L.clamp(p.focusY ?? 50, 0, 100);
        v.border = p.border == null || p.border === "" ? null : L.clamp(p.border, 0, 16);
        v.image = safeImage(p.image || obj.images?.[`${pi + 1}-${ci + 1}`]);
        // Balloons and SFX. Planner output (lines/sfx) and the older single "dialogue" memo are
        // converted once; they start unplaced and get positions when the page geometry is known.
        // The planner's sound effects wait as hints when they are to be lettered after the pictures.
        v.sfxPlan = words(p.sfxPlan);
        if (Array.isArray(p.texts)) v.texts = T.normalizeItems(p.texts);
        else if (Array.isArray(p.lines) || Array.isArray(p.sfx)) {
          v.texts = T.fromPlan(p.lines, sfxLater ? [] : p.sfx, letteringKinds);
          if (sfxLater) v.sfxPlan = words(p.sfx);
        }
        else {
          const memo = typeof p.dialogue === "string" ? p.dialogue.trim().slice(0, 300) : "";
          v.texts = memo ? T.fromPlan([{ speaker: 1, text: memo, tone: "speech" }], []) : [];
        }
        v.breakoutImage = safeImage(p.breakoutImage);
        v.breakoutScale = L.clamp(p.breakoutScale ?? 1, 0.2, 4);
        v.breakoutX = L.clamp(p.breakoutX ?? 0, -1000, 1000);
        v.breakoutY = L.clamp(p.breakoutY ?? 0, -1400, 1400);
        return v;
      });
    });
    const globals = { ...globalDefaults };
    for (const key of Object.keys(globals))
      if (obj.globals?.[key] != null)
        globals[key] =
          typeof globalDefaults[key] === "number"
            ? Number(obj.globals[key])
            : typeof globalDefaults[key] === "boolean"
              ? obj.globals[key] === true || obj.globals[key] === "true"
              : String(obj.globals[key]).slice(0, 20000);
    globals.cast = cast;
    if (!["heavy", "light", "furry", "none"].includes(globals.ucPreset)) globals.ucPreset = "heavy";
    // Optional character reference picture (NovelAI Precise Reference). It stays in this project only.
    const reference = { ...referenceDefaults };
    if (obj.reference && typeof obj.reference === "object") {
      const picture = safeImage(obj.reference.image ? { image: obj.reference.image, width: obj.reference.width, height: obj.reference.height } : null);
      if (picture) Object.assign(reference, { image: picture.image, width: picture.width, height: picture.height });
      if (["character", "character&style", "style"].includes(obj.reference.type)) reference.type = obj.reference.type;
      reference.strength = L.clamp(obj.reference.strength ?? referenceDefaults.strength, 0, 5);
      reference.enabled = obj.reference.enabled !== false;
    }
    const settings = { ...settingDefaults };
    for (const [key, lo, hi] of [
      ["gapX", 0, 50],
      ["gapY", 0, 60],
      ["border", 0, 16],
      ["margin", 12, 100],
    ])
      settings[key] = L.clamp(obj.settings?.[key] ?? settings[key], lo, hi);
    settings.direction = obj.settings?.direction === "ltr" ? "ltr" : "rtl";
    settings.snapEnabled = obj.settings?.snapEnabled !== false;
    settings.snapDistance = L.clamp(obj.settings?.snapDistance ?? 12, 2, 30);
    settings.doujinSlant = Math.round(L.clamp(obj.settings?.doujinSlant ?? 1, 0, 2));
    settings.doujinBleed = obj.settings?.doujinBleed !== false;
    settings.fontDialogue = T.DIALOGUE_FONTS[obj.settings?.fontDialogue] ? obj.settings.fontDialogue : "jua";
    settings.fontSfx = T.SFX_FONTS[obj.settings?.fontSfx] ? obj.settings.fontSfx : "hand";
    // Projects from before V6.7 have no style: they get the new default look (the old one is "classic").
    settings.balloonStyle = T.STYLES[obj.settings?.balloonStyle] ? obj.settings.balloonStyle : "manga";
    settings.balloonInk = /^#[0-9a-f]{6}$/i.test(obj.settings?.balloonInk) ? obj.settings.balloonInk.toLowerCase() : T.INK;
    settings.thoughtKind = thoughtKindOf(obj.settings);
    settings.letteringV = 2;
    settings.balloonVariety = obj.settings?.balloonVariety !== false;
    settings.narrationKind = obj.settings?.narrationKind === "caption" ? "caption" : "narration";
    settings.sfxLang = ["ko", "ja", "mix"].includes(obj.settings?.sfxLang) ? obj.settings.sfxLang : "mix";
    settings.smartPlace = obj.settings?.smartPlace !== false;
    settings.sfxAfter = obj.settings?.sfxAfter !== false;
    settings.sceneSeed = obj.settings?.sceneSeed !== false;
    settings.useCoords = obj.settings?.useCoords !== false;
    settings.cameraFilter = obj.settings?.cameraFilter !== false;
    settings.fillBlankCast = obj.settings?.fillBlankCast !== false;
    settings.planSplit = obj.settings?.planSplit === "once" ? "once" : "auto";
    settings.fixPicture = obj.settings?.fixPicture !== false;
    settings.styleFromSheet = obj.settings?.styleFromSheet !== false;
    settings.outfitStyle = obj.settings?.outfitStyle !== false;
    settings.fixRedraw = obj.settings?.fixRedraw !== false;
    settings.narration = ["less", "normal", "more"].includes(obj.settings?.narration) ? obj.settings.narration : "normal";
    settings.effort = ["low", "medium", "high"].includes(obj.settings?.effort) ? obj.settings.effort : "low";
    // Notes from the last planning run: which states were corrected and why.
    const info = obj.planInfo && typeof obj.planInfo === "object" ? obj.planInfo : {};
    const planInfo = {
      model: String(info.model || "").slice(0, 80),
      at: String(info.at || "").slice(0, 40),
      notes: (Array.isArray(info.notes) ? info.notes : []).filter((n) => typeof n === "string").slice(0, 200).map((n) => n.slice(0, 400)),
    };
    settings.borderColor = /^#[0-9a-f]{6}$/i.test(obj.settings?.borderColor)
      ? obj.settings.borderColor
      : settingDefaults.borderColor;
    const layouts = pages.map((p, i) =>
      L.normalize(obj.layouts?.[i] || (!Array.isArray(obj.pages[i]) && obj.pages[i].layout), p),
    );
    // The story writer: the idea, every version of the plot (with the notes that made it), and the novel.
    const w = obj.writer && typeof obj.writer === "object" ? obj.writer : {};
    const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
    const h = w.helper && typeof w.helper === "object" ? w.helper : {},
      from = w.ideaFrom && typeof w.ideaFrom === "object" ? w.ideaFrom : null;
    const plots = (Array.isArray(w.plots) ? w.plots : [])
      .filter((v) => v && typeof v === "object" && typeof v.text === "string" && v.text.trim())
      .slice(-20)
      .map((v) => ({ text: text(v.text, 20000), notes: text(v.notes, 2000) }));
    const writer = {
      idea: text(w.idea, 5000),
      plots,
      plotIndex: plots.length ? L.clamp(Math.round(Number(w.plotIndex ?? plots.length - 1)), 0, plots.length - 1) : 0,
      notes: text(w.notes, 2000),
      novel: text(w.novel, 60000),
      novelNotes: text(w.novelNotes, 2000), // 소설 수정사항
      novelPrev: text(w.novelPrev, 60000), // the novel before the last 소설 고치기 (↶ 고치기 전 소설)
      model: text(w.model, 80),
      // The AI that writes (빈 값 = 키에 따라 자동), and the 문체 설정 (장르·분위기·시점·대사량·길이).
      provider: w.provider === "grok" || w.provider === "novelai" ? w.provider : "",
      style: {
        genre: text(w.style?.genre, 40),
        mood: text(w.style?.mood, 40),
        pov: text(w.style?.pov, 40),
        dialogue: text(w.style?.dialogue, 40),
        length: ["short", "long"].includes(w.style?.length) ? w.style.length : "",
      },
      useCast: w.useCast === true, // write with the project's cast list (off: the idea decides who is in it)
      // The idea helper: what is drawn or chosen (names from topics.js), which characters sit this story out,
      // the idea that was replaced last (to get it back), and the subject the current idea was written from.
      helper: {
        open: h.open === true,
        tab: h.tab === "theme" ? "theme" : "mix",
        place: text(h.place, 60),
        event: text(h.event, 60),
        lockPlace: h.lockPlace === true,
        lockEvent: h.lockEvent === true,
        theme: text(h.theme, 60),
        skip: [...new Set((Array.isArray(h.skip) ? h.skip : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 64),
      },
      ideaPrev: text(w.ideaPrev, 5000),
      ideaFrom: from && text(from.theme, 60) ? { theme: text(from.theme, 60) } : from && text(from.place, 60) && text(from.event, 60) ? { place: text(from.place, 60), event: text(from.event, 60) } : null,
    };
    return {
      schemaVersion: 5,
      title: String(obj.title || "Manga Tag Studio 프로젝트"),
      story: String(obj.story || "").slice(0, 60000),
      planPages: L.clamp(obj.planPages ?? pages.length, 1, 20),
      planMinCuts: L.clamp(obj.planMinCuts ?? 4, 1, 8),
      planMaxCuts: L.clamp(obj.planMaxCuts ?? 6, 1, 8),
      autoRatio: obj.autoRatio !== false,
      globals,
      reference,
      settings,
      planInfo,
      writer,
      scenes,
      pages,
      layouts,
    };
  }
  function imageRect(im, box, p) {
    const w = im.width || box.w,
      h = im.height || box.h,
      scale =
        (p.imageFit === "contain" ? Math.min(box.w / w, box.h / h) : Math.max(box.w / w, box.h / h)) *
        L.clamp(p.imageZoom ?? 1, 1, 5);
    return {
      x: box.x + (box.w - w * scale) * (p.focusX / 100),
      y: box.y + (box.h - h * scale) * (p.focusY / 100),
      w: w * scale,
      h: h * scale,
    };
  }
  function breakoutRect(im, box, p) {
    const width = box.w * L.clamp(p.breakoutScale ?? 1, 0.2, 4),
      height = (width * (im.height || 1)) / (im.width || 1);
    return {
      x: box.x + box.w / 2 - width / 2 + L.clamp(p.breakoutX ?? 0, -1000, 1000),
      y: box.y + box.h / 2 - height / 2 + L.clamp(p.breakoutY ?? 0, -1400, 1400),
      w: width,
      h: height,
    };
  }
  /* Pages and cuts for a novel handed over from the story writer: at least one page a scene, about 800
     characters of prose a page, more cuts on dense pages and fewer on light ones. One planning run makes
     at most 48 panels, so pages × most cuts stays within it. */
  function planFit(scenes, chars) {
    const n = Math.max(0, Math.round(Number(scenes) || 0)),
      len = Math.max(0, Number(chars) || 0);
    let pages = L.clamp(Math.max(n, Math.round(len / 800)), 1, 12);
    const perPage = len / pages;
    let min = perPage > 1000 ? 5 : perPage < 400 ? 3 : 4,
      max = min + 2;
    while (pages * max > 48 && max > 4) max--;
    min = Math.min(min, max);
    while (pages * max > 48) pages--;
    return { pages, min, max };
  }

  return {
    planFit,
    textFields,
    globalDefaults,
    referenceDefaults,
    settingDefaults,
    emptyPanel,
    safeImage,
    normalizeProject,
    imageRect,
    breakoutRect,
    defaultActors,
    randomSeed,
  };
});
