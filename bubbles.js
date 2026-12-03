/* Speech balloons, sound-effect lettering and symbol stickers.
 * One geometry function feeds both the SVG editor and the PNG exporter, so what you see is what
 * gets saved. Items belong to a panel and are positioned relative to that panel's box, which lets
 * them follow the panel when the page is laid out again. They are drawn above every panel and are
 * never clipped, so a balloon may sit across a panel border like in a hand-drawn page.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MangaBubbles = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const W = 1000,
    H = 1400;
  /* inner: a black balloon with white words (a voice in the head). caption: words with a halo laid
     straight on the picture, no balloon at all. */
  const BALLOONS = ["speech", "shout", "thought", "narration", "inner"];
  const KINDS = [...BALLOONS, "caption", "sfx", "symbol"];
  const TAILED = ["speech", "shout", "thought", "inner"];
  /* Bodies a balloon can be given, by hand or by rule, instead of the usual one of its kind:
     round = the speech oval, soft = a rounded box, tall = a narrow standing oval, wavy = a shaky edge
     (a weak or trembling voice), cloud = the thought cloud, spiky = the shout burst, angular = a few long
     straight-edged points, flash = a burst of thin rays without an outline. */
  const SHAPES = { round: "둥근", soft: "네모 둥근", tall: "세로 길쭉", wavy: "물결", cloud: "구름", spiky: "뾰족", angular: "각진 폭발", flash: "번쩍" };
  /* Balloons that may have a body, and colours, of their own (a caption box only colours). */
  const SHAPED = ["speech", "shout", "thought", "inner"];
  const SYMBOLS = {
    shake: "떨림",
    sweat: "땀",
    surprise: "놀람",
    note: "음표",
    anger: "화남",
    sparkle: "반짝",
    heart: "하트",
    gloom: "침울",
    motion: "속도선",
    impact: "충격",
  };
  const DEFAULT_SIZE = { speech: 24, shout: 28, thought: 23, narration: 21, inner: 22, caption: 25, sfx: 36, symbol: 64 };
  const INK = "#151518",
    PAPER = "#ffffff";
  /* How balloons are drawn. sw: visible line width on the 1000-wide page (the panel border is 4).
     power: 2 is an oval, more makes it boxier and roomier for the same text. wobble: hand-drawn
     unevenness. base, bend, tail: half-width of the tail where it leaves the balloon, how much it
     curves, and its usual length, all in units of the lettering size.
     "classic" is the look of V6.1–V6.6 and is what the library uses when no style is given. */
  const STYLES = {
    manga: { label: "일본 만화", sw: 1.8, power: 2.35, wobble: 0, base: 0.2, bend: 0.2, tail: 0.75 },
    pen: { label: "손그림 펜", sw: 2.2, power: 2.1, wobble: 1, base: 0.2, bend: 0.2, tail: 0.75 },
    plain: { label: "선 없는 풍선", sw: 0, power: 2.2, wobble: 0.4, base: 0.1, bend: 0.3, tail: 0.85 },
    classic: { label: "예전 모양", sw: 3, tail: 0.95 },
  };
  const INK_PRESETS = { black: INK, grey: "#56565e" };
  const DARK = "#17171d";
  const isHex = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
  const styleOf = (look) => (STYLES[look?.style] ? look.style : "classic");
  const inkOf = (look) => (isHex(look?.ink) ? look.ink : INK);
  /* 0 = black, 1 = white: decides whether a halo should be light or dark. */
  function luminance(hex) {
    const n = parseInt(hex.slice(1), 16);
    return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  }
  /* Google Fonts families; the second family covers Japanese kana for untranslated-style SFX. */
  const DIALOGUE_FONTS = {
    jua: { label: "둥근 만화체 (Jua)", families: ["Jua", "Yusei Magic"], weight: 400 },
    poor: { label: "반듯한 손글씨 (Poor Story)", families: ["Poor Story", "Yomogi"], weight: 400 },
    gaegu: { label: "자유로운 손글씨 (Gaegu)", families: ["Gaegu", "Yomogi"], weight: 700 },
    dodum: { label: "깔끔한 돋움 (Gowun Dodum)", families: ["Gowun Dodum"], weight: 400 },
  };
  const SFX_FONTS = {
    hand: { label: "손글씨 (Gaegu · Yusei Magic)", families: ["Gaegu", "Yusei Magic"], weight: 700 },
    pen: { label: "가는 펜 (Nanum Pen · Yomogi)", families: ["Nanum Pen Script", "Yomogi"], weight: 400 },
    brush: { label: "붓 (East Sea Dokdo · Yuji Boku)", families: ["East Sea Dokdo", "Yuji Boku"], weight: 400 },
    heavy: { label: "굵게 (Black Han Sans · Dela Gothic)", families: ["Black Han Sans", "Dela Gothic One"], weight: 400 },
  };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : lo));
  const round = (v) => Math.round(v * 100) / 100;
  let counter = 0;
  const uid = () => `t${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  function hash(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  const isBalloon = (item) => BALLOONS.includes(item.kind);

  /* Break a line of dialogue into short centred lines so the balloon becomes a tall oval. */
  function wrapText(text) {
    const clean = String(text ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const chars = [...clean],
      len = chars.length;
    if (len <= 6) return clean;
    const target = Math.max(4, Math.min(9, Math.ceil(Math.sqrt(len) * 1.55))),
      count = Math.max(2, Math.round(len / target)),
      ideal = len / count;
    if (!clean.includes(" ")) {
      const out = [];
      for (let i = 0; i < len; i += Math.ceil(ideal)) out.push(chars.slice(i, i + Math.ceil(ideal)).join(""));
      return out.join("\n");
    }
    const lines = [];
    let line = "";
    for (const word of clean.split(" ")) {
      const next = line ? `${line} ${word}` : word;
      if (line && [...next].length > ideal * 1.2) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    if (line) lines.push(line);
    // A lonely last word reads badly: pull it up when the result stays compact.
    if (lines.length > 1 && [...lines.at(-1)].length <= 2 && [...lines.at(-2)].length + [...lines.at(-1)].length + 1 <= target + 2)
      lines.splice(-2, 2, `${lines.at(-2)} ${lines.at(-1)}`);
    return lines.join("\n");
  }
  function newItem(kind, text = "", extra = {}) {
    const k = KINDS.includes(kind) ? kind : "speech";
    return normalizeItem({
      id: uid(),
      kind: k,
      text: isBalloon({ kind: k }) || k === "caption" ? wrapText(text) : String(text),
      size: DEFAULT_SIZE[k],
      x: 0.5,
      y: 0.5,
      rot: 0,
      tone: "dark",
      tail: TAILED.includes(k),
      tailAngle: Math.PI / 2,
      tailLen: DEFAULT_SIZE[k],
      placed: false,
      manual: false,
      ...extra,
    });
  }
  function normalizeItem(raw) {
    const kind = KINDS.includes(raw?.kind) ? raw.kind : "speech";
    const item = {
      id: typeof raw?.id === "string" && /^[\w-]{1,60}$/.test(raw.id) ? raw.id : uid(),
      kind,
      text: String(raw?.text ?? "").slice(0, 300),
      x: clamp(raw?.x ?? 0.5, -1, 2),
      y: clamp(raw?.y ?? 0.5, -1, 2),
      size: clamp(raw?.size ?? DEFAULT_SIZE[kind], 8, 320),
      rot: clamp(raw?.rot ?? 0, -180, 180),
      tone: raw?.tone === "light" ? "light" : "dark",
      tail: raw?.tail !== false && TAILED.includes(kind),
      tailAngle: Number.isFinite(Number(raw?.tailAngle)) ? Number(raw.tailAngle) : Math.PI / 2,
      tailLen: clamp(raw?.tailLen ?? DEFAULT_SIZE[kind], 0, 320),
      link: raw?.link === true && BALLOONS.includes(kind),
      vertical: raw?.vertical === true && kind === "sfx",
      speaker: Number.isInteger(Number(raw?.speaker)) && Number(raw.speaker) > 0 && Number(raw.speaker) < 100000 ? Number(raw.speaker) : 0, // cast id, 0 = nobody
      placed: raw?.placed !== false,
      manual: raw?.manual === true,
    };
    if (kind === "symbol") item.symbol = SYMBOLS[raw?.symbol] ? raw.symbol : "shake";
    // Effects lettered by an AI (the planner, or the picture pass) until the user edits or moves them.
    if ((kind === "sfx" || kind === "symbol") && raw?.ai === true) item.ai = true;
    // Lettering without a balloon may have a colour of its own (red words with a white edge, say).
    if (kind === "caption") item.color = isHex(raw?.color) ? raw.color.toLowerCase() : "";
    if (BALLOONS.includes(kind)) {
      // A balloon's own body, and its own colours: inside, line and words. Left out = the project's.
      if (SHAPED.includes(kind) && SHAPES[raw?.shape]) item.shape = raw.shape;
      for (const key of ["fill", "line", "color"]) if (isHex(raw?.[key])) item[key] = raw[key].toLowerCase();
    }
    return item;
  }
  function normalizeItems(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    return list.slice(0, 24).map((raw) => {
      const item = normalizeItem(raw);
      if (seen.has(item.id)) item.id = uid();
      seen.add(item.id);
      return item;
    });
  }
  /* The body a balloon gets by rule when the project asks for variety: a surprised shout becomes a
     flash, a short or every third shout a few long points, a whisper a shaky edge, and every second
     speaker a rounded box, so that two people talking can be told apart at a glance. "" = the usual. */
  function varietyShape(kind, text, speaker = 0, tone = "") {
    const core = String(text ?? "").replace(/[\s.…·~!?！？,]/g, "");
    if (kind === "shout") {
      if (/[?？]/.test(text) && /[!！]/.test(text)) return "flash";
      return [...core].length <= 3 || hash(core) % 3 === 0 ? "angular" : "";
    }
    if (kind !== "speech") return "";
    if (tone === "whisper") return "wavy";
    return core && speaker > 0 && speaker % 2 === 0 ? "soft" : "";
  }
  /* Planner output → items. Positions are filled in later by autoPlace (they start "unplaced").
     kinds = { thought: "thought" | "inner" | "auto" (as each line says), narration: "narration" | "caption",
     variety: true to vary the bodies by rule }. */
  function fromPlan(lines, sfx, kinds = null) {
    const items = [];
    for (const line of Array.isArray(lines) ? lines.slice(0, 4) : []) {
      const text = String(line?.text ?? "").trim();
      if (!text) continue;
      const speaker = Number.isInteger(Number(line.speaker)) && Number(line.speaker) > 0 ? Number(line.speaker) : 0,
        tone = ["shout", "thought", "inner", "whisper", "narration"].includes(line.tone) ? line.tone : speaker === 0 && line.tone !== "speech" ? "narration" : "speech",
        // The project may draw thoughts as black balloons and narration as lettering without a box.
        kind =
          tone === "thought" || tone === "inner"
            ? kinds?.thought === "inner" || (kinds?.thought === "auto" && tone === "inner")
              ? "inner"
              : "thought"
            : tone === "narration"
              ? kinds?.narration === "caption"
                ? "caption"
                : "narration"
              : tone === "whisper"
                ? "speech"
                : tone,
        shape = kinds?.variety === true ? varietyShape(kind, text, speaker, tone) : "";
      items.push(newItem(kind, text, { speaker, ...(shape ? { shape } : {}) }));
    }
    for (const word of Array.isArray(sfx) ? sfx.slice(0, 3) : []) {
      const text = String(word ?? "").trim();
      if (text) items.push(newItem("sfx", text.slice(0, 16), { ai: true }));
    }
    return items;
  }

  /* ---------------- measuring ---------------- */
  const cssFont = (preset, size) => `${preset.weight} ${round(size)}px ${preset.families.map((f) => `'${f}'`).join(", ")}, sans-serif`;
  const familyCss = (preset) => `${preset.families.map((f) => `'${f}'`).join(", ")}, sans-serif`;
  /* Rough widths for tests and for the moment before web fonts arrive. */
  function roughWidth(text, font) {
    const size = Number((font.match(/([\d.]+)px/) || [])[1]) || 24;
    let w = 0;
    for (const ch of text) w += ch === " " ? 0.3 : ch.charCodeAt(0) > 0x2e7f ? 0.96 : /[A-Z0-9?!~]/.test(ch) ? 0.6 : 0.5;
    return w * size;
  }
  function presets(fonts) {
    return {
      dialogue: DIALOGUE_FONTS[fonts?.dialogue] || DIALOGUE_FONTS.jua,
      sfx: SFX_FONTS[fonts?.sfx] || SFX_FONTS.hand,
    };
  }

  /* ---------------- shapes (local coordinates, centre at 0,0) ---------------- */
  const circle = (x, y, r) => `M${round(x - r)} ${round(y)}a${round(r)} ${round(r)} 0 1 0 ${round(r * 2)} 0a${round(r)} ${round(r)} 0 1 0 ${round(-r * 2)} 0Z`;
  const edge = (rx, ry, t) => [rx * Math.cos(t), ry * Math.sin(t)];
  function tailTip(rx, ry, t, length) {
    const [ex, ey] = edge(rx, ry, t),
      n = Math.hypot(ex, ey) || 1;
    return [ex + (ex / n) * length, ey + (ey / n) * length];
  }
  function speechPath(rx, ry, item, size) {
    if (!item.tail || item.tailLen < 2) return `M${round(-rx)} 0a${round(rx)} ${round(ry)} 0 1 0 ${round(rx * 2)} 0a${round(rx)} ${round(ry)} 0 1 0 ${round(-rx * 2)} 0Z`;
    const t = item.tailAngle,
      speed = Math.hypot(rx * Math.sin(t), ry * Math.cos(t)) || 1,
      half = clamp((size * 0.42) / speed, 0.06, 0.6),
      [ax, ay] = edge(rx, ry, t - half),
      [bx, by] = edge(rx, ry, t + half),
      [tx, ty] = tailTip(rx, ry, t, item.tailLen);
    // From one side of the tail the long way round the oval to the other side, then out to the tip.
    return `M${round(ax)} ${round(ay)}A${round(rx)} ${round(ry)} 0 1 0 ${round(bx)} ${round(by)}L${round(tx)} ${round(ty)}Z`;
  }
  function shoutPath(rx, ry, item, size) {
    const perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry))),
      spikes = Math.max(10, Math.round(perimeter / (size * 1.15))),
      seed = hash(item.id),
      points = [];
    for (let i = 0; i < spikes * 2; i++) {
      const t = (i / (spikes * 2)) * Math.PI * 2,
        jitter = ((seed >> (i % 24)) & 7) / 7,
        k = i % 2 ? 0.98 : 1.2 + jitter * 0.16;
      let px = rx * k * Math.cos(t),
        py = ry * k * Math.sin(t);
      if (item.tail && i % 2 === 0) {
        // The spike nearest the tail direction becomes the long pointer.
        const d = Math.atan2(Math.sin(t - item.tailAngle), Math.cos(t - item.tailAngle));
        if (Math.abs(d) < Math.PI / (spikes * 2) + 1e-6) [px, py] = tailTip(rx * 1.15, ry * 1.15, item.tailAngle, item.tailLen);
      }
      points.push(`${round(px)} ${round(py)}`);
    }
    return `M${points.join("L")}Z`;
  }
  function thoughtPaths(rx, ry, item, size) {
    const perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry))),
      bumps = Math.max(8, Math.round(perimeter / (size * 1.5)));
    let d = "";
    for (let i = 0; i <= bumps; i++) {
      const [x, y] = edge(rx, ry, (i / bumps) * Math.PI * 2);
      if (!i) d = `M${round(x)} ${round(y)}`;
      else {
        const [px, py] = edge(rx, ry, ((i - 1) / bumps) * Math.PI * 2),
          r = Math.hypot(x - px, y - py) * 0.62;
        d += `A${round(r)} ${round(r)} 0 0 1 ${round(x)} ${round(y)}`;
      }
    }
    const out = [d + "Z"];
    if (item.tail && item.tailLen > 6) {
      // A trail of shrinking circles instead of a pointed tail.
      for (const [k, r] of [
        [0.38, 0.3],
        [0.78, 0.2],
        [1.08, 0.12],
      ]) {
        const [x, y] = tailTip(rx * 1.06, ry * 1.06, item.tailAngle, item.tailLen * k);
        out.push(circle(x, y, size * r));
      }
    }
    return out;
  }
  /* ---- the newer styles: a rounded body sampled as points, so it can be boxier than an oval and a
     little uneven, with a short curved tail that grows out of it ---- */
  function wobbleOf(id, strength) {
    if (!strength) return [];
    const h = hash(id + "~");
    return [[2, 0.022], [3, 0.016], [5, 0.009]].map(([k, a], i) => [k, a * strength, (((h >>> (i * 8)) & 255) / 255) * Math.PI * 2]);
  }
  /* The point of the body's edge at angle t. shape = { rx, ry, n, wob }. */
  function rim(shape, t) {
    const c = Math.cos(t),
      s = Math.sin(t),
      e = 2 / shape.n;
    let m = 1;
    for (const [k, a, p] of shape.wob) m += a * Math.sin(k * t + p);
    return [shape.rx * m * Math.sign(c) * Math.abs(c) ** e, shape.ry * m * Math.sign(s) * Math.abs(s) ** e];
  }
  /* Grow the body until the block of text (half-width hw, half-height hh) sits inside it. */
  function fitShape(shape, hw, hh, room = 0.86) {
    const f = (hw / shape.rx) ** shape.n + (hh / shape.ry) ** shape.n;
    if (f > room) {
      const k = (f / room) ** (1 / shape.n);
      shape.rx *= k;
      shape.ry *= k;
    }
    return shape;
  }
  function tipOf(shape, angle, length) {
    const [ex, ey] = rim(shape, angle),
      n = Math.hypot(ex, ey) || 1;
    return [ex + (ex / n) * length, ey + (ey / n) * length];
  }
  /* A smooth curve through points (Catmull-Rom written as cubic Béziers), continuing from the current
     point, which must be points[0]. before/after are the neighbours beyond the two ends. */
  function through(points, before, after) {
    const p = [before, ...points, after];
    let d = "";
    for (let i = 1; i < p.length - 2; i++) {
      const [a, b, c, e] = [p[i - 1], p[i], p[i + 1], p[i + 2]];
      d += `C${round(b[0] + (c[0] - a[0]) / 6)} ${round(b[1] + (c[1] - a[1]) / 6)} ${round(c[0] - (e[0] - b[0]) / 6)} ${round(c[1] - (e[1] - b[1]) / 6)} ${round(c[0])} ${round(c[1])}`;
    }
    return d;
  }
  /* The body with its tail as one closed path. inset(t) pulls the edge inwards by that many units:
     the white inside of a pen-style balloon is drawn with it, which makes the line swell and thin. */
  function blobPath(shape, item, size, st, inset = null) {
    const at = inset
      ? (t) => {
          const [x, y] = rim(shape, t),
            k = 1 - inset(t) / (Math.hypot(x, y) || 1);
          return [x * k, y * k];
        }
      : (t) => rim(shape, t);
    const N = shape.detail || 44,
      start = (q) => `M${round(q[0])} ${round(q[1])}`;
    if (!item.tail || item.tailLen < 2) {
      const step = (Math.PI * 2) / N,
        pts = Array.from({ length: N + 1 }, (_, i) => at(i * step));
      return `${start(pts[0])}${through(pts, at(-step), at(step))}Z`;
    }
    const t0 = item.tailAngle,
      e = 0.02,
      [x1, y1] = rim(shape, t0 - e),
      [x2, y2] = rim(shape, t0 + e),
      speed = Math.hypot(x2 - x1, y2 - y1) / (2 * e) || 1,
      halfBase = size * st.base,
      half = clamp(halfBase / speed, 0.03, 0.5),
      step = (Math.PI * 2 - half * 2) / N,
      // Round the body the long way, from one side of the tail to the other.
      pts = Array.from({ length: N + 1 }, (_, i) => at(t0 + half + i * step)),
      from = pts[0],
      to = pts[N],
      [ex, ey] = rim(shape, t0),
      n = Math.hypot(ex, ey) || 1,
      tip = [ex + (ex / n) * item.tailLen, ey + (ey / n) * item.tailLen],
      // Both edges lean the same way, one more than the other: a tail like a comma. The lean is
      // limited so that the two edges never cross on a long tail.
      lean = Math.min(item.tailLen * st.bend, halfBase * 1.7) * (hash(item.id) & 1 ? 1 : -1),
      px = (-ey / n) * lean,
      py = (ex / n) * lean,
      c1 = [(to[0] + tip[0]) / 2 + px, (to[1] + tip[1]) / 2 + py],
      c2 = [(from[0] + tip[0]) / 2 + px * 0.45, (from[1] + tip[1]) / 2 + py * 0.45];
    return `${start(from)}${through(pts, at(t0 + half - step), at(t0 - half + step))}Q${round(c1[0])} ${round(c1[1])} ${round(tip[0])} ${round(tip[1])}Q${round(c2[0])} ${round(c2[1])} ${round(from[0])} ${round(from[1])}Z`;
  }
  /* A shout: sharp points joined by shallow inward curves, like a burst cut out of paper.
     The points stand the same height all round (not further out on the long sides). */
  function burstPath(shape, item, size) {
    const perimeter = Math.PI * (3 * (shape.rx + shape.ry) - Math.sqrt((3 * shape.rx + shape.ry) * (shape.rx + 3 * shape.ry))),
      spikes = Math.max(9, Math.round(perimeter / (size * 1.45))),
      seed = hash(item.id),
      step = (Math.PI * 2) / spikes,
      // Start so that one point looks straight along the tail.
      first = item.tail ? item.tailAngle : -Math.PI / 2,
      out = (q, h) => {
        const r = Math.hypot(q[0], q[1]) || 1;
        return [q[0] * (1 + h / r), q[1] * (1 + h / r)];
      },
      peaks = [],
      dips = [];
    for (let i = 0; i < spikes; i++) {
      const j1 = ((seed >>> (i % 16)) & 7) / 7,
        j2 = ((seed >>> ((i + 5) % 16)) & 7) / 7,
        t = first + (i + (i ? (j1 - 0.5) * 0.34 : 0)) * step;
      peaks.push(i === 0 && item.tail && item.tailLen >= 2 ? tipOf(shape, item.tailAngle, Math.max(item.tailLen, size * 0.6)) : out(rim(shape, t), size * (0.34 + j2 * 0.3)));
      dips.push(out(rim(shape, first + (i + 0.5) * step), -size * 0.06));
    }
    let d = `M${round(peaks[0][0])} ${round(peaks[0][1])}`;
    for (let i = 0; i < spikes; i++) {
      const next = peaks[(i + 1) % spikes];
      d += `Q${round(dips[i][0])} ${round(dips[i][1])} ${round(next[0])} ${round(next[1])}`;
    }
    return d + "Z";
  }
  const ovalRound = (shape) => Math.PI * (3 * (shape.rx + shape.ry) - Math.sqrt((3 * shape.rx + shape.ry) * (shape.rx + 3 * shape.ry)));
  /* The same "random" number for the same balloon and place every time it is drawn. */
  const noise = (seed, i) => {
    const v = Math.sin((seed % 9973) + i * 12.9898) * 43758.5453;
    return v - Math.floor(v);
  };
  const pushOut = (q, h) => {
    const r = Math.hypot(q[0], q[1]) || 1;
    return [q[0] * (1 + h / r), q[1] * (1 + h / r)];
  };
  /* A few long points with straight edges, uneven like a shout drawn in a hurry. */
  function angularPath(shape, item, size) {
    const spikes = Math.max(7, Math.round(ovalRound(shape) / (size * 2.3))),
      seed = hash(item.id + "a"),
      step = (Math.PI * 2) / spikes,
      first = item.tail ? item.tailAngle : -Math.PI / 2 + step * 0.3,
      points = [];
    for (let i = 0; i < spikes; i++) {
      const t = first + (i + (i ? (noise(seed, i) - 0.5) * 0.36 : 0)) * step;
      points.push(i === 0 && item.tail && item.tailLen >= 2 ? tipOf(shape, item.tailAngle, Math.max(item.tailLen, size * 0.7)) : pushOut(rim(shape, t), size * (0.42 + noise(seed, i + 40) * 0.62)));
      points.push(pushOut(rim(shape, first + (i + 0.5 + (noise(seed, i + 80) - 0.5) * 0.24) * step), size * (0.02 + noise(seed, i + 120) * 0.1)));
    }
    return `M${points.map((q) => `${round(q[0])} ${round(q[1])}`).join("L")}Z`;
  }
  /* A burst of thin rays of uneven length, without a line round it: the white of a flash. */
  function flashPath(shape, item, size) {
    const rays = Math.max(30, Math.round(ovalRound(shape) / (size * 0.4))),
      seed = hash(item.id + "f"),
      step = (Math.PI * 2) / rays,
      points = [];
    for (let i = 0; i < rays; i++) {
      points.push(pushOut(rim(shape, (i + 0.5 + (noise(seed, i) - 0.5) * 0.3) * step), size * (0.45 + noise(seed, i + 200) ** 2 * 1.35)));
      points.push(pushOut(rim(shape, (i + 1) * step), -size * 0.02));
    }
    return `M${points.map((q) => `${round(q[0])} ${round(q[1])}`).join("L")}Z`;
  }
  /* The balloon's own colours on top of what its kind and the project give it. */
  function paint(out, item) {
    if (item.kind === "inner" && item.shape) {
      // a black balloon with a body of its own: still black, with white words, unless told otherwise
      out.ink = out.paper = DARK;
      out.sw = Math.max(out.sw, 1);
      out.text.fill = PAPER;
    }
    if (item.fill) {
      out.paper = item.fill;
      if (item.kind === "inner") out.ink = item.fill;
      out.text.fill = luminance(item.fill) < 0.5 ? PAPER : INK;
    }
    if (item.line) {
      out.ink = item.line;
      if (!out.sw && item.shape !== "flash") out.sw = STYLES.manga.sw; // a coloured line shows even in the style without lines
    }
    if (item.color) out.text.fill = item.color;
    return out;
  }
  function symbolShapes(item) {
    const s = item.size,
      r = (v) => round(v * s),
      light = item.tone === "light",
      ink = light ? PAPER : INK,
      halo = light ? INK : PAPER,
      sw = Math.max(2.5, s * 0.07),
      line = { fill: "none", stroke: ink, sw, halo, haloW: sw * 2.6 };
    if (item.symbol === "sweat") {
      const drop = (x, y, k) =>
        `M${r(x)} ${r(y - 0.34 * k)}C${r(x + 0.2 * k)} ${r(y - 0.04 * k)} ${r(x + 0.17 * k)} ${r(y + 0.2 * k)} ${r(x)} ${r(y + 0.2 * k)}C${r(x - 0.17 * k)} ${r(y + 0.2 * k)} ${r(x - 0.2 * k)} ${r(y - 0.04 * k)} ${r(x)} ${r(y - 0.34 * k)}Z`;
      return [drop(-0.14, -0.08, 1), drop(0.2, 0.2, 0.68)].map((d) => ({ d, fill: halo, stroke: ink, sw: sw * 0.8, halo, haloW: sw * 2.2 }));
    }
    if (item.symbol === "surprise")
      return [-38, 0, 38].map((deg) => {
        const a = ((deg - 90) * Math.PI) / 180;
        return { ...line, d: `M${r(0.2 * Math.cos(a))} ${r(0.2 * Math.sin(a) + 0.3)}L${r(0.62 * Math.cos(a))} ${r(0.62 * Math.sin(a) + 0.3)}` };
      });
    if (item.symbol === "note")
      return [
        {
          d: `M${r(0.1)} ${r(0.3)}L${r(0.1)} ${r(-0.46)}C${r(0.2)} ${r(-0.3)} ${r(0.42)} ${r(-0.28)} ${r(0.36)} ${r(-0.02)}C${r(0.34)} ${r(-0.18)} ${r(0.24)} ${r(-0.24)} ${r(0.17)} ${r(-0.26)}L${r(0.17)} ${r(0.3)}A${r(0.19)} ${r(0.14)} -20 1 1 ${r(0.1)} ${r(0.3)}Z`,
          fill: ink,
          stroke: ink,
          sw: sw * 0.3,
          halo,
          haloW: sw * 2,
        },
      ];
    if (item.symbol === "anger")
      // the cross of four bent strokes drawn by an angry head
      return [
        [1, 1],
        [1, -1],
        [-1, 1],
        [-1, -1],
      ].map(([sx, sy]) => ({ ...line, sw: sw * 1.25, d: `M${r(sx * 0.12)} ${r(sy * 0.52)}Q${r(sx * 0.13)} ${r(sy * 0.13)} ${r(sx * 0.52)} ${r(sy * 0.12)}` }));
    if (item.symbol === "sparkle") {
      const star = (x, y, k) =>
        `M${r(x)} ${r(y - 0.55 * k)}Q${r(x + 0.07 * k)} ${r(y - 0.07 * k)} ${r(x + 0.55 * k)} ${r(y)}Q${r(x + 0.07 * k)} ${r(y + 0.07 * k)} ${r(x)} ${r(y + 0.55 * k)}Q${r(x - 0.07 * k)} ${r(y + 0.07 * k)} ${r(x - 0.55 * k)} ${r(y)}Q${r(x - 0.07 * k)} ${r(y - 0.07 * k)} ${r(x)} ${r(y - 0.55 * k)}Z`;
      return [star(-0.08, 0.06, 0.9), star(0.42, -0.4, 0.36)].map((d) => ({ d, fill: halo, stroke: ink, sw: sw * 0.8, halo, haloW: sw * 2.2 }));
    }
    if (item.symbol === "heart")
      return [
        {
          d: `M0 ${r(0.46)}C${r(-0.62)} ${r(0.06)} ${r(-0.48)} ${r(-0.52)} 0 ${r(-0.2)}C${r(0.48)} ${r(-0.52)} ${r(0.62)} ${r(0.06)} 0 ${r(0.46)}Z`,
          fill: halo,
          stroke: ink,
          sw: sw * 0.9,
          halo,
          haloW: sw * 2.2,
        },
      ];
    if (item.symbol === "gloom")
      // lines hanging over a gloomy head
      return [-0.42, -0.21, 0, 0.21, 0.42].map((x, i) => ({ ...line, sw: sw * 0.75, d: `M${r(x)} ${r(-0.55)}L${r(x)} ${r([0.1, 0.38, 0.5, 0.3, 0.05][i])}` }));
    if (item.symbol === "motion")
      // speed lines; the item's rotation turns them along the movement
      return [-0.3, -0.1, 0.1, 0.3].map((y, i) => ({ ...line, sw: sw * 0.8, d: `M${r([-0.6, -0.35, -0.55, -0.2][i])} ${r(y)}L${r([0.55, 0.62, 0.4, 0.6][i])} ${r(y)}` }));
    if (item.symbol === "impact")
      // a burst of short lines where something hits
      return Array.from({ length: 8 }, (_, i) => {
        const a = (i * Math.PI) / 4 + Math.PI / 8,
          from = 0.2,
          to = i % 2 ? 0.46 : 0.62;
        return { ...line, d: `M${r(from * Math.cos(a))} ${r(from * Math.sin(a))}L${r(to * Math.cos(a))} ${r(to * Math.sin(a))}` };
      });
    // shake: three wobbly strokes, like a shiver drawn beside a character
    return [-0.3, 0, 0.3].map((x, i) => {
      const top = -0.46 + (i === 1 ? -0.06 : 0.04),
        step = 0.23,
        a = 0.09;
      return { ...line, d: `M${r(x)} ${r(top)}q${r(a)} ${r(step / 2)} 0 ${r(step)}t0 ${r(step)}t0 ${r(step)}t0 ${r(step)}` };
    });
  }

  /* ---------------- layout of one item ---------------- */
  /* `fonts` is the project's lettering choice: { dialogue, sfx } font presets, and optionally
     { style, ink } for the balloon style and line colour. */
  function layout(item, box, measure = roughWidth, fonts = null) {
    const out = body(item, box, measure, fonts);
    return isBalloon(item) ? paint(out, item) : out;
  }
  function body(item, box, measure, fonts) {
    const preset = presets(fonts)[item.kind === "sfx" ? "sfx" : "dialogue"],
      size = item.size,
      font = cssFont(preset, size),
      cx = box.x + item.x * box.w,
      cy = box.y + item.y * box.h,
      style = styleOf(fonts),
      st = STYLES[style],
      out = { id: item.id, kind: item.kind, cx, cy, rot: 0, size, font, family: familyCss(preset), weight: preset.weight, lines: [], outline: [], shapes: [], tail: null, sw: st.sw, ink: inkOf(fonts), paper: PAPER };
    if (item.kind === "symbol") {
      out.rot = item.rot;
      out.shapes = symbolShapes(item);
      out.hw = out.hh = size * 0.62;
      return out;
    }
    const raw = String(item.text || " ").split("\n"),
      texts = item.vertical ? [...raw.join("")].filter((c) => c.trim()) : raw.map((v) => v.trim() || " "),
      lineHeight = size * (item.kind === "sfx" ? (item.vertical ? 1.02 : 1.08) : 1.3),
      widths = texts.map((t) => measure(t, font)),
      halfW = Math.max(size * 0.5, ...widths) / 2,
      halfH = (texts.length * lineHeight) / 2;
    // Alphabetic baselines keep SVG and canvas identical; 0.34 centres typical CJK glyphs.
    out.lines = texts.map((text, i) => ({ text, x: 0, y: round(-halfH + lineHeight * (i + 0.5) + size * 0.34) }));
    if (item.kind === "sfx") {
      const light = item.tone === "light";
      out.rot = item.rot;
      out.text = { fill: light ? PAPER : INK, halo: light ? INK : PAPER, haloW: round(Math.max(4, size * (light ? 0.17 : 0.15))), inner: round(size * (light ? 0.03 : 0.05)) };
      out.hw = halfW + size * 0.15;
      out.hh = halfH + size * 0.1;
      return out;
    }
    if (item.kind === "caption") {
      // Words on the picture itself: their own colour, edged with whichever of white and black shows it best.
      const fill = item.color || INK,
        light = luminance(fill) > 0.62;
      out.rot = item.rot;
      out.sw = 0;
      out.text = { fill, halo: light ? INK : PAPER, haloW: round(Math.max(5, size * 0.24)), inner: 0 };
      out.hw = halfW + size * 0.2;
      out.hh = halfH + size * 0.12;
      return out;
    }
    out.text = { fill: INK, halo: null, haloW: 0, inner: 0 };
    const short = [...texts.join("")].length <= 2; // "?" or "!!" balloons are small and round
    // The text block as the body has to hold it: line height is taller than the letters themselves.
    const inkH = Math.max(size * 0.5, halfH - (lineHeight - size) * 0.5);
    if (item.kind === "inner" && !item.shape) {
      // A dark, slightly uneven blob in every style; small dots lead to the one who thinks it.
      let rx = halfW * 1.14 + size * 0.6,
        ry = halfH * 1.16 + size * 0.58;
      const mean = (rx + ry) / 2;
      rx += (mean - rx) * 0.35;
      ry += (mean - ry) * 0.35;
      const shape = fitShape({ rx, ry, n: 2.15, wob: wobbleOf(item.id, 0.8) }, halfW, inkH);
      out.outline = [blobPath(shape, { ...item, tail: false }, size, STYLES.pen)];
      out.ink = out.paper = DARK;
      out.sw = 1;
      out.text.fill = PAPER;
      out.rx = out.hw = shape.rx;
      out.ry = out.hh = shape.ry;
      out.rimAt = (t) => rim(shape, t);
      if (item.tail && item.tailLen >= 2) {
        for (const [k, r] of [[0.4, 0.17], [0.92, 0.1]]) out.outline.push(circle(...tipOf(shape, item.tailAngle, item.tailLen * k), size * r));
        out.tail = tipOf(shape, item.tailAngle, item.tailLen).map(round);
      }
      return out;
    }
    if (item.kind === "narration") {
      const w = halfW + size * (style === "classic" ? 0.7 : 0.58),
        h = halfH + size * (style === "classic" ? 0.5 : 0.4);
      out.outline = [`M${round(-w)} ${round(-h)}H${round(w)}V${round(h)}H${round(-w)}Z`];
      out.hw = w;
      out.hh = h;
      return out;
    }
    if (style !== "classic" || item.shape) {
      // Snug around the text instead of a forced tall oval; a lone "?" stays roundish.
      // (A body chosen for this balloon is drawn this way in the old style too, with the old line width.)
      const pen = style === "classic" ? { ...STYLES.manga, sw: st.sw } : st,
        form = item.shape || (item.kind === "shout" ? "spiky" : item.kind === "thought" ? "cloud" : "round"),
        dotted = item.kind === "thought" || item.kind === "inner", // a trail of dots instead of a pointed tail
        bodyItem = dotted ? { ...item, tail: false } : item;
      let rx = halfW * 1.12 + size * (short ? 0.62 : 0.5),
        ry = halfH * 1.12 + size * (short ? 0.5 : 0.46);
      if (short) rx = Math.max(rx, ry * 0.92);
      if (form === "tall") ry = Math.max(ry, Math.min(rx * 1.55, ry * 2.4));
      const shape = fitShape({ rx, ry, n: form === "soft" ? 4.6 : form === "tall" ? 2.05 : pen.power, wob: wobbleOf(item.id, form === "soft" ? pen.wobble * 0.5 : pen.wobble) }, halfW, inkH);
      if (form === "spiky") {
        shape.n = Math.max(shape.n, 2.5);
        shape.wob = [];
        out.outline = [burstPath(shape, bodyItem, size)];
      } else if (form === "angular") {
        shape.n = Math.max(shape.n, 2.6);
        shape.wob = [];
        out.outline = [angularPath(shape, bodyItem, size)];
      } else if (form === "flash") {
        shape.wob = [];
        out.outline = [flashPath(shape, item, size)];
        out.sw = 0;
      } else if (form === "cloud") {
        out.outline = thoughtPaths(shape.rx * 1.03, shape.ry * 1.05, item, size);
        shape.rx *= 1.03;
        shape.ry *= 1.05;
        shape.n = 2;
        shape.wob = [];
      } else if (form === "wavy") {
        // a shaky edge: small waves all the way round, a little more room for the words
        const waves = clamp(Math.round(ovalRound(shape) / (size * 1.05)), 9, 26);
        shape.rx *= 1.05;
        shape.ry *= 1.05;
        shape.wob = [[waves, 0.032, ((hash(item.id + "w") & 255) / 255) * Math.PI * 2]];
        shape.detail = waves * 10;
        out.outline = [blobPath(shape, bodyItem, size, pen)];
      } else {
        out.outline = [blobPath(shape, bodyItem, size, pen)];
        if (pen.wobble >= 1 && pen.sw) {
          // Hand-drawn line: the white inside is a slightly different shape, so the line swells and thins.
          const phase = ((hash(item.id + "i") & 255) / 255) * Math.PI * 2;
          out.inside = [blobPath(shape, bodyItem, size, pen, (t) => pen.sw * (0.12 + 0.42 * Math.sin(3 * t + phase)))];
        }
      }
      out.rx = out.hw = shape.rx;
      out.ry = out.hh = shape.ry;
      out.rimAt = (t) => rim(shape, t);
      if (item.tail && item.tailLen >= 2 && form !== "flash") {
        if (dotted && form !== "cloud") for (const [k, r] of [[0.4, 0.17], [0.92, 0.1]]) out.outline.push(circle(...tipOf(shape, item.tailAngle, item.tailLen * k), size * r));
        const reach = form === "cloud" ? item.tailLen * 1.08 : form === "spiky" || form === "angular" ? Math.max(item.tailLen, size * 0.5) : item.tailLen;
        out.tail = tipOf(shape, item.tailAngle, reach).map(round);
      }
      return out;
    }
    let rx = halfW * 1.3 + size * (short ? 0.75 : 0.62),
      ry = halfH * 1.36 + size * (short ? 0.6 : 0.62);
    if (texts.length >= 2) ry = Math.max(ry, rx * 1.12); // the tall oval of translated manga
    if (item.kind === "thought") {
      rx *= 1.04;
      ry *= 1.04;
      out.outline = thoughtPaths(rx, ry, item, size);
    } else if (item.kind === "shout") out.outline = [shoutPath(rx * 0.98, ry * 0.98, item, size)];
    else out.outline = [speechPath(rx, ry, item, size)];
    out.rx = rx;
    out.ry = ry;
    out.hw = rx;
    out.hh = ry;
    if (item.tail && item.tailLen >= 2) {
      const k = item.kind === "shout" ? 1.15 : item.kind === "thought" ? 1.06 : 1,
        reach = item.kind === "thought" ? item.tailLen * 1.08 : item.tailLen;
      out.tail = tailTip(rx * k, ry * k, item.tailAngle, reach).map(round);
    }
    return out;
  }
  /* Consecutive balloons flagged "link" are merged into one outline (drawn as a union). */
  function groups(items) {
    const out = [];
    for (const item of items) {
      if (item.link && isBalloon(item) && out.length && isBalloon(out.at(-1)[0])) out.at(-1).push(item);
      else out.push([item]);
    }
    return out;
  }
  /* Point the tail from the balloon towards a target given in page coordinates. */
  function aimTail(item, geometry, tx, ty) {
    const dx = tx - geometry.cx,
      dy = ty - geometry.cy,
      rx = geometry.rx || geometry.hw,
      ry = geometry.ry || geometry.hh;
    if (Math.hypot(dx, dy) < 1) return;
    if (geometry.rimAt) {
      // The tail leaves the body along the line from its centre: find the edge point that lies in the
      // direction of the target (start from the oval's answer, then correct for the real outline).
      const want = Math.atan2(dy, dx),
        off = (t) => {
          const [x, y] = geometry.rimAt(t),
            d = want - Math.atan2(y, x);
          return Math.atan2(Math.sin(d), Math.cos(d));
        };
      let t = Math.atan2(dy / ry, dx / rx);
      for (let i = 0; i < 6; i++) {
        const miss = off(t),
          slope = (off(t - 0.01) - off(t + 0.01)) / 0.02; // how fast the edge direction turns with t
        if (Math.abs(miss) < 1e-4 || !(slope > 0.05)) break;
        t += clamp(miss / slope, -0.5, 0.5);
      }
      item.tailAngle = t;
      const [ex, ey] = geometry.rimAt(t);
      item.tailLen = clamp(Math.hypot(dx, dy) - Math.hypot(ex, ey), item.size * 0.35, 260);
      return;
    }
    item.tailAngle = Math.atan2(dy / ry, dx / rx);
    const [ex, ey] = edge(rx, ry, item.tailAngle);
    item.tailLen = clamp(Math.hypot(dx, dy) - Math.hypot(ex, ey), item.size * 0.35, 260);
  }

  /* A balloon may hang over its panel border a little, but never off the paper. */
  function settle(item, box, measure = roughWidth, fonts = null) {
    const geo = layout(item, box, measure, fonts),
      overX = geo.hw * 0.22,
      overY = geo.hh * 0.18,
      minX = Math.max(geo.hw + 8, box.x + geo.hw - overX),
      maxX = Math.min(W - geo.hw - 8, box.x + box.w - geo.hw + overX),
      minY = Math.max(geo.hh + 8, box.y + geo.hh - overY),
      maxY = Math.min(H - geo.hh - 8, box.y + box.h - geo.hh + overY);
    const px = minX <= maxX ? clamp(geo.cx, minX, maxX) : box.x + box.w / 2,
      py = minY <= maxY ? clamp(geo.cy, minY, maxY) : box.y + box.h / 2;
    item.x = (px - box.x) / box.w;
    item.y = (py - box.y) / box.h;
    return layout(item, box, measure, fonts);
  }

  /* ---------------- rule-based placement ---------------- */
  function autoPlace(items, box, options = {}) {
    const rtl = options.direction !== "ltr",
      measure = options.measure || roughWidth,
      fonts = options.fonts || null,
      only = options.only || ((item) => !item.manual),
      wide = box.w / box.h > 1.55,
      flip = (x) => (rtl ? x : 1 - x);
    // First speaker top-right in right-to-left reading, then diagonally across.
    const balloonSlots = wide
      ? [[0.86, 0.3], [0.14, 0.36], [0.66, 0.74], [0.34, 0.78]]
      : [[0.76, 0.2], [0.24, 0.34], [0.74, 0.74], [0.26, 0.82]];
    const sfxSlots = wide ? [[0.34, 0.66, -9], [0.72, 0.7, 8], [0.5, 0.2, -5]] : [[0.3, 0.6, -10], [0.72, 0.5, 9], [0.5, 0.88, -6]];
    let b = 0,
      s = 0,
      previous = null;
    const tailLength = STYLES[styleOf(fonts)].tail;
    for (const item of items) {
      if (item.kind === "symbol") continue;
      // Lettering without a balloon is still a line of the script: it takes a place like narration does.
      const balloon = isBalloon(item) || item.kind === "caption";
      if (!only(item)) {
        if (balloon) (b++, (previous = item));
        else s++;
        continue;
      }
      if (balloon) {
        // Keep lettering readable in small panels.
        item.size = DEFAULT_SIZE[item.kind];
        let geo = layout(item, box, measure, fonts);
        const limit = box.w * (wide ? 0.34 : 0.56);
        if (geo.hw * 2 > limit) {
          item.size = clamp((item.size * limit) / (geo.hw * 2), 15, item.size);
          geo = layout(item, box, measure, fonts);
        }
        let [x, y] = balloonSlots[b % balloonSlots.length];
        x = flip(x);
        if (item.kind === "narration" || item.kind === "caption") [x, y] = [flip(b % 2 ? 0.22 : 0.78), b < 2 ? 0.1 : 0.9];
        if (item.kind === "caption") item.rot = 0;
        if (item.link && previous) {
          // Hang the second lobe below and towards the next reading position.
          const pg = layout(previous, box, measure, fonts);
          x = previous.x + ((rtl ? -1 : 1) * (pg.hw * 0.55 + geo.hw * 0.55)) / box.w;
          y = previous.y + (pg.hh * 0.5 + geo.hh * 0.55) / box.h;
          item.tail = false;
        }
        item.x = x;
        item.y = y;
        settle(item, box, measure, fonts);
        if (item.tail) {
          // Without seeing the picture, the best guess for the speaker is the middle of the panel.
          item.tailLen = item.size * tailLength;
          aimTail(item, layout(item, box, measure, fonts), box.x + box.w * 0.5, box.y + box.h * 0.56);
          item.tailLen = item.size * tailLength;
        }
        b++;
        previous = item;
      } else {
        const [x, y, rot] = sfxSlots[s % sfxSlots.length];
        item.size = clamp(Math.min(box.w, box.h) * 0.11, 22, 46);
        item.x = flip(x);
        item.y = y;
        item.rot = rtl ? rot : -rot;
        s++;
      }
      item.placed = true;
      item.manual = false;
    }
    return items;
  }

  /* ---------------- drawing: the same geometry as SVG markup and as canvas calls ---------------- */
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const transformOf = (g) => `translate(${round(g.cx)} ${round(g.cy)})${g.rot ? ` rotate(${round(g.rot)})` : ""}`;
  function svgGroup(geos, cut, interactive = false) {
    let out = `<g class="text-group"${interactive ? "" : ' pointer-events="none"'}>`;
    // Pass 1: every outline of the group, twice as thick as wanted. Pass 2 paints the white insides
    // over the inner half, so overlapping balloons fuse into one shape.
    for (const g of geos)
      if (g.sw)
        for (const d of g.outline)
          out += `<path transform="${transformOf(g)}" d="${d}" fill="none" stroke="${g.ink}" stroke-width="${round(g.sw * 2)}" stroke-linejoin="round" pointer-events="none"/>`;
    for (const g of geos) {
      out += `<g class="text-item" data-text="${esc(g.id)}" data-cut="${cut}" transform="${transformOf(g)}">`;
      for (const d of g.inside || g.outline) out += `<path d="${d}" fill="${g.paper}"/>`;
      if (!g.outline.length)
        out += `<rect x="${round(-g.hw)}" y="${round(-g.hh)}" width="${round(g.hw * 2)}" height="${round(g.hh * 2)}" fill="transparent"/>`;
      for (const shape of g.shapes) {
        if (shape.halo)
          out += `<path d="${shape.d}" fill="${shape.fill === "none" ? "none" : shape.halo}" stroke="${shape.halo}" stroke-width="${round(shape.haloW)}" stroke-linecap="round" stroke-linejoin="round"/>`;
        out += `<path d="${shape.d}" fill="${shape.fill}" stroke="${shape.stroke}" stroke-width="${round(shape.sw)}" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
      if (g.lines.length) {
        const spans = g.lines.map((l) => `<tspan x="${l.x}" y="${l.y}">${esc(l.text)}</tspan>`).join(""),
          base = `text-anchor="middle" font-family="${g.family}" font-size="${round(g.size)}" font-weight="${g.weight}" style="white-space:pre"`;
        if (g.text.halo)
          out += `<text ${base} fill="${g.text.halo}" stroke="${g.text.halo}" stroke-width="${g.text.haloW}" stroke-linejoin="round">${spans}</text>`;
        out += `<text ${base} fill="${g.text.fill}"${g.text.inner ? ` stroke="${g.text.fill}" stroke-width="${g.text.inner}" stroke-linejoin="round"` : ""}>${spans}</text>`;
      }
      out += "</g>";
    }
    return out + "</g>";
  }
  function drawGroup(ctx, geos, Path2DImpl = globalThis.Path2D) {
    const enter = (g) => {
      ctx.save();
      ctx.translate(g.cx, g.cy);
      if (g.rot) ctx.rotate((g.rot * Math.PI) / 180);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
    };
    for (const g of geos) {
      if (!g.sw) continue;
      enter(g);
      ctx.strokeStyle = g.ink;
      ctx.lineWidth = g.sw * 2;
      for (const d of g.outline) ctx.stroke(new Path2DImpl(d));
      ctx.restore();
    }
    for (const g of geos) {
      enter(g);
      ctx.fillStyle = g.paper;
      for (const d of g.inside || g.outline) ctx.fill(new Path2DImpl(d));
      for (const shape of g.shapes) {
        const path = new Path2DImpl(shape.d);
        if (shape.halo) {
          ctx.strokeStyle = shape.halo;
          ctx.lineWidth = shape.haloW;
          ctx.stroke(path);
          if (shape.fill !== "none") {
            ctx.fillStyle = shape.halo;
            ctx.fill(path);
          }
        }
        if (shape.fill !== "none") {
          ctx.fillStyle = shape.fill;
          ctx.fill(path);
        }
        ctx.strokeStyle = shape.stroke;
        ctx.lineWidth = shape.sw;
        ctx.stroke(path);
      }
      if (g.lines.length) {
        ctx.font = g.font;
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        if (g.text.halo) {
          ctx.strokeStyle = ctx.fillStyle = g.text.halo;
          ctx.lineWidth = g.text.haloW;
          for (const l of g.lines) (ctx.strokeText(l.text, l.x, l.y), ctx.fillText(l.text, l.x, l.y));
        }
        ctx.fillStyle = ctx.strokeStyle = g.text.fill;
        ctx.lineWidth = g.text.inner;
        for (const l of g.lines) {
          if (g.text.inner) ctx.strokeText(l.text, l.x, l.y);
          ctx.fillText(l.text, l.x, l.y);
        }
      }
      ctx.restore();
    }
  }

  return {
    svgGroup,
    drawGroup,
    W,
    H,
    KINDS,
    BALLOONS,
    TAILED,
    STYLES,
    INK_PRESETS,
    styleOf,
    SYMBOLS,
    DEFAULT_SIZE,
    SHAPES,
    SHAPED,
    varietyShape,
    DIALOGUE_FONTS,
    SFX_FONTS,
    INK,
    PAPER,
    isBalloon,
    wrapText,
    newItem,
    normalizeItem,
    normalizeItems,
    fromPlan,
    cssFont,
    presets,
    roughWidth,
    layout,
    groups,
    aimTail,
    settle,
    autoPlace,
  };
});
