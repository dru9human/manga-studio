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
  const BALLOONS = ["speech", "shout", "thought", "narration"];
  const KINDS = [...BALLOONS, "sfx", "symbol"];
  const SYMBOLS = { shake: "떨림", sweat: "땀", surprise: "놀람", note: "음표" };
  const DEFAULT_SIZE = { speech: 24, shout: 28, thought: 23, narration: 21, sfx: 36, symbol: 64 };
  const INK = "#151518",
    PAPER = "#ffffff";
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
      text: isBalloon({ kind: k }) ? wrapText(text) : String(text),
      size: DEFAULT_SIZE[k],
      x: 0.5,
      y: 0.5,
      rot: 0,
      tone: "dark",
      tail: k === "speech" || k === "shout" || k === "thought",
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
      tail: raw?.tail !== false && (kind === "speech" || kind === "shout" || kind === "thought"),
      tailAngle: Number.isFinite(Number(raw?.tailAngle)) ? Number(raw.tailAngle) : Math.PI / 2,
      tailLen: clamp(raw?.tailLen ?? DEFAULT_SIZE[kind], 0, 320),
      link: raw?.link === true && BALLOONS.includes(kind),
      vertical: raw?.vertical === true && kind === "sfx",
      speaker: Number.isInteger(Number(raw?.speaker)) && Number(raw.speaker) > 0 && Number(raw.speaker) < 100000 ? Number(raw.speaker) : 0, // cast id, 0 = nobody
      placed: raw?.placed !== false,
      manual: raw?.manual === true,
    };
    if (kind === "symbol") item.symbol = SYMBOLS[raw?.symbol] ? raw.symbol : "shake";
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
  /* Planner output → items. Positions are filled in later by autoPlace (they start "unplaced"). */
  function fromPlan(lines, sfx) {
    const items = [];
    for (const line of Array.isArray(lines) ? lines.slice(0, 4) : []) {
      const text = String(line?.text ?? "").trim();
      if (!text) continue;
      const speaker = Number.isInteger(Number(line.speaker)) && Number(line.speaker) > 0 ? Number(line.speaker) : 0,
        tone = ["shout", "thought", "narration"].includes(line.tone) ? line.tone : speaker === 0 && line.tone !== "speech" ? "narration" : "speech";
      items.push(newItem(tone, text, { speaker }));
    }
    for (const word of Array.isArray(sfx) ? sfx.slice(0, 3) : []) {
      const text = String(word ?? "").trim();
      if (text) items.push(newItem("sfx", text.slice(0, 16)));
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
    // shake: three wobbly strokes, like a shiver drawn beside a character
    return [-0.3, 0, 0.3].map((x, i) => {
      const top = -0.46 + (i === 1 ? -0.06 : 0.04),
        step = 0.23,
        a = 0.09;
      return { ...line, d: `M${r(x)} ${r(top)}q${r(a)} ${r(step / 2)} 0 ${r(step)}t0 ${r(step)}t0 ${r(step)}t0 ${r(step)}` };
    });
  }

  /* ---------------- layout of one item ---------------- */
  function layout(item, box, measure = roughWidth, fonts = null) {
    const preset = presets(fonts)[item.kind === "sfx" ? "sfx" : "dialogue"],
      size = item.size,
      font = cssFont(preset, size),
      cx = box.x + item.x * box.w,
      cy = box.y + item.y * box.h,
      out = { id: item.id, kind: item.kind, cx, cy, rot: 0, size, font, family: familyCss(preset), weight: preset.weight, lines: [], outline: [], shapes: [], tail: null, sw: 3 };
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
    out.text = { fill: INK, halo: null, haloW: 0, inner: 0 };
    const short = [...texts.join("")].length <= 2; // "?" or "!!" balloons are small and round
    if (item.kind === "narration") {
      const w = halfW + size * 0.7,
        h = halfH + size * 0.5;
      out.outline = [`M${round(-w)} ${round(-h)}H${round(w)}V${round(h)}H${round(-w)}Z`];
      out.hw = w;
      out.hh = h;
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
    for (const item of items) {
      if (item.kind === "symbol") continue;
      const balloon = isBalloon(item);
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
        if (item.kind === "narration") [x, y] = [flip(b % 2 ? 0.22 : 0.78), b < 2 ? 0.1 : 0.9];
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
          item.tailLen = item.size * 0.95;
          aimTail(item, layout(item, box, measure, fonts), box.x + box.w * 0.5, box.y + box.h * 0.56);
          item.tailLen = item.size * 0.95;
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
      for (const d of g.outline)
        out += `<path transform="${transformOf(g)}" d="${d}" fill="none" stroke="${INK}" stroke-width="${g.sw * 2}" stroke-linejoin="round" pointer-events="none"/>`;
    for (const g of geos) {
      out += `<g class="text-item" data-text="${esc(g.id)}" data-cut="${cut}" transform="${transformOf(g)}">`;
      for (const d of g.outline) out += `<path d="${d}" fill="${PAPER}"/>`;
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
      enter(g);
      ctx.strokeStyle = INK;
      ctx.lineWidth = g.sw * 2;
      for (const d of g.outline) ctx.stroke(new Path2DImpl(d));
      ctx.restore();
    }
    for (const g of geos) {
      enter(g);
      ctx.fillStyle = PAPER;
      for (const d of g.outline) ctx.fill(new Path2DImpl(d));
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
    SYMBOLS,
    DEFAULT_SIZE,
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
