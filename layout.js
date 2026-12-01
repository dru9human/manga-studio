/* Layout coordinates are shared by the SVG editor and PNG exporter. No dependencies. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MangaLayout = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const W = 1000,
    H = 1400;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : lo));
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  function shares(values, floor = 0) {
    const a = values.map((v) => Math.max(0.001, Number(v) || 1));
    const rest = 1 - floor * a.length,
      total = sum(a);
    return a.map((v) => floor + (rest * v) / total);
  }
  function cleanShares(values, n) {
    const a = Array.from({ length: n }, (_, i) => Math.max(0.001, Number(values?.[i]) || 1));
    const total = sum(a),
      normalized = a.map((v) => v / total);
    return normalized.some((v) => v < 0.06) ? shares(a, 0.06) : normalized;
  }
  function allocate(total, values, floor) {
    const result = Array(values.length).fill(0),
      pending = new Set(values.map((_, i) => i));
    let remaining = total;
    while (pending.size) {
      const weight = sum([...pending].map((i) => values[i])) || pending.size;
      const low = [...pending].filter((i) => (remaining * values[i]) / weight < floor);
      if (!low.length) {
        for (const i of pending) result[i] = (remaining * values[i]) / weight;
        break;
      }
      for (const i of low) {
        result[i] = floor;
        remaining -= floor;
        pending.delete(i);
      }
    }
    return result;
  }
  function infer(panel) {
    const s = `${panel.summary || ""} ${panel.common || ""}`.toLowerCase();
    const reveal = /발견|깨달|반전|드러|고백|절정|reveal|climax|realiz/.test(s);
    const action = /달려|뛰어|폭발|부딪|싸움|검을|attack|running|impact/.test(s);
    const quiet = /침묵|기다|망설|정적|silence|pause|hesitat/.test(s);
    const establish = /전경|풍경|도시|하늘|establish|scenery|wide shot/.test(s);
    return {
      importance: reveal ? 5 : action ? 4 : establish ? 3 : 2,
      beat: reveal ? "reveal" : action ? "action" : quiet ? "pause" : establish ? "establish" : "dialogue",
      aspect: reveal || establish ? "wide" : quiet ? "tall" : "square",
      reason: reveal
        ? "이야기의 전환점을 큰 컷으로 강조"
        : action
          ? "움직임과 충돌에 넓은 공간 배정"
          : quiet
            ? "정적인 순간을 분리해 호흡 확보"
            : establish
              ? "공간을 먼저 보여주는 와이드 컷"
              : "대화와 반응을 일정한 흐름으로 연결",
    };
  }
  function auto(panels, mode = "story") {
    const meta = panels.map((p) => ({
      ...infer(p),
      ...p,
      importance: clamp(p.importance ?? infer(p).importance, 1, 5),
    }));
    const rows = [];
    for (let i = 0; i < panels.length; ) {
      const m = meta[i];
      let count = 1;
      if (mode === "grid") count = Math.min(2, panels.length - i);
      else if (m.importance < 4 && m.aspect !== "wide") {
        while (count < 3 && i + count < panels.length) {
          const next = meta[i + count];
          if (next.importance >= 4 || next.aspect === "wide") break;
          if (count >= 2 && !(m.beat === "action" || m.beat === "pause")) break;
          count++;
        }
      }
      const indexes = Array.from({ length: count }, (_, j) => i + j);
      const importance = Math.max(...indexes.map((k) => meta[k].importance));
      const height = mode === "grid" ? 1 : count === 1 ? (importance >= 4 ? 2.6 : 1.45) : 0.95;
      rows.push({
        panels: indexes,
        widths: cleanShares(
          indexes.map((k) => (mode === "grid" ? 1 : meta[k].importance)),
          count,
        ),
        height,
        slant: mode !== "grid" && indexes.some((k) => meta[k].beat === "action") && count > 1 ? 8 : 0,
      });
      i += count;
    }
    const hs = cleanShares(
      rows.map((r) => r.height),
      rows.length,
    );
    rows.forEach((r, i) => (r.height = hs[i]));
    return {
      source: mode === "grid" ? "균등 배치" : "로컬 규칙 배치",
      reason:
        mode === "grid"
          ? "같은 크기의 행으로 정돈한 구성."
          : "컷의 중요도와 장면 단서를 기준으로 만든 초안. Gemini 분석과 구분되는 로컬 배치야.",
      rows,
    };
  }
  const FREE_MIN = 60,
    EDGE_NAMES = ["top", "bottom", "left", "right"];
  function normalizedSlants(value = {}) {
    const o = {};
    for (const edge of EDGE_NAMES) o[edge] = clamp(value?.[edge] ?? 0, -300, 300);
    return o;
  }
  function freeRect(input) {
    const x = clamp(input?.x ?? 32, 0, W - FREE_MIN),
      y = clamp(input?.y ?? 32, 0, H - FREE_MIN);
    return {
      x,
      y,
      w: clamp(input?.w ?? 200, FREE_MIN, W - x),
      h: clamp(input?.h ?? 220, FREE_MIN, H - y),
      slants: normalizedSlants(input?.slants),
    };
  }
  function freePolygon(box) {
    const s = normalizedSlants(box.slants);
    // All four vertices remain inside the rectangle; each edge can tilt independently.
    const top = clamp(s.top, -box.h * 0.45, box.h * 0.45),
      bottom = clamp(s.bottom, -box.h * 0.45, box.h * 0.45);
    const left = clamp(s.left, -box.w * 0.45, box.w * 0.45),
      right = clamp(s.right, -box.w * 0.45, box.w * 0.45);
    return [
      [box.x + Math.max(0, left), box.y + Math.max(0, top)],
      [box.x + box.w - Math.max(0, -right), box.y + Math.max(0, -top)],
      [box.x + box.w - Math.max(0, right), box.y + box.h - Math.max(0, bottom)],
      [box.x + Math.max(0, -left), box.y + box.h - Math.max(0, -bottom)],
    ];
  }
  function setFreeSlant(layout, index, edge, value) {
    const rect = layout.rects[index];
    if (!rect || !EDGE_NAMES.includes(edge)) return;
    rect.slants = normalizedSlants(rect.slants);
    rect.slants[edge] = clamp(value, -300, 300);
    layout.source = "직접 편집 · 자유 배치";
  }
  function freeSnap(layout, index, edge = null, distance = 10, gap = 16, margin = 32) {
    const r = layout.rects[index];
    if (!r) return { guides: [] };
    const threshold = clamp(distance, 1, 30),
      guides = [],
      gapX = typeof gap === "object" ? clamp(gap.x ?? 16, 0, 50) : gap,
      gapY = typeof gap === "object" ? clamp(gap.y ?? 20, 0, 60) : gap;
    const candidates = { x: [0, margin, W / 2, W - margin, W], y: [0, margin, H / 2, H - margin, H] };
    for (let i = 0; i < layout.rects.length; i++)
      if (i !== index) {
        const q = layout.rects[i];
        candidates.x.push(q.x, q.x + q.w / 2, q.x + q.w, q.x - gapX, q.x + q.w + gapX);
        candidates.y.push(q.y, q.y + q.h / 2, q.y + q.h, q.y - gapY, q.y + q.h + gapY);
      }
    for (const axis of ["x", "y"]) {
      const start = axis === "x" ? "x" : "y",
        length = axis === "x" ? "w" : "h",
        limit = axis === "x" ? W : H;
      const low = edge ? (axis === "x" ? edge.includes("w") : edge.includes("n")) : true;
      const high = edge ? (axis === "x" ? edge.includes("e") : edge.includes("s")) : true;
      if (edge && !low && !high) continue;
      const anchors = [];
      if (low) anchors.push({ value: r[start], kind: "low" });
      if (high) anchors.push({ value: r[start] + r[length], kind: "high" });
      if (!edge) anchors.push({ value: r[start] + r[length] / 2, kind: "center" });
      let best = null;
      for (const anchor of anchors)
        for (const line of candidates[axis]) {
          const delta = line - anchor.value;
          if (Math.abs(delta) > threshold) continue;
          if (!best || Math.abs(delta) < Math.abs(best.delta)) best = { delta, line, kind: anchor.kind };
        }
      if (!best) continue;
      if (edge) {
        if (best.kind === "low") {
          const oldEnd = r[start] + r[length],
            next = clamp(r[start] + best.delta, 0, oldEnd - FREE_MIN);
          r[start] = next;
          r[length] = oldEnd - next;
        } else r[length] = clamp(r[length] + best.delta, FREE_MIN, limit - r[start]);
      } else r[start] = clamp(r[start] + best.delta, 0, limit - r[length]);
      guides.push({ axis, value: best.line });
    }
    layout.source = "직접 편집 · 자유 배치";
    return { guides };
  }
  function freeFromRows(layout, panels, settings = {}) {
    if (layout?.mode === "free") return normalize(layout, panels);
    const geo = geometry(normalize(layout, panels), settings);
    return {
      mode: "free",
      source: "자유 배치 · 기존 위치 유지",
      reason: layout?.reason || "각 컷을 드래그해 이동하고 손잡이로 크기를 조절해 줘.",
      rects: geo.boxes.map((b, i) => {
        // Row geometry mirrors vertex order in RTL. Reorder into visual TL/TR/BR/BL.
        const raw = geo.polygons[i],
          pts = settings.direction === "rtl" ? [raw[1], raw[0], raw[3], raw[2]] : raw;
        // Preserve legacy row slants instead of silently replacing them with rectangles.
        return freeRect({
          ...b,
          slants: { top: 0, bottom: 0, left: pts[0][0] - pts[3][0], right: pts[1][0] - pts[2][0] },
        });
      }),
    };
  }
  function freePreset(panels, settings = {}, kind = "tall", direction = "rtl") {
    const n = panels.length,
      m = clamp(settings.margin ?? 32, 12, 100),
      gap = clamp(settings.gapY ?? 20, 0, 60),
      gx = clamp(settings.gapX ?? 16, 0, 50);
    const w = W - 2 * m,
      h = H - 2 * m,
      rects = [];
    if (n === 1) rects.push({ x: m, y: m, w, h });
    else if (n === 2) {
      const hh = (h - gap) / 2;
      rects.push({ x: m, y: m, w, h: hh }, { x: m, y: m + hh + gap, w, h: hh });
    } else if (kind === "spotlight") {
      const top = h * 0.16,
        hero = h * 0.43,
        bottom = h - top - hero - gap * 2;
      rects.push({ x: m, y: m, w, h: top }, { x: m, y: m + top + gap, w, h: hero });
      const remaining = n - 2,
        cols = remaining === 1 ? 1 : 2,
        rows = Math.ceil(remaining / cols),
        ch = (bottom - gap * (rows - 1)) / rows,
        cw = (w - gx * (cols - 1)) / cols;
      for (let i = 0; i < remaining; i++) {
        const row = Math.floor(i / cols),
          col = i % cols,
          physical = direction === "rtl" ? cols - 1 - col : col;
        rects.push({
          x: m + physical * (cw + gx),
          y: m + top + gap + hero + gap + row * (ch + gap),
          w: cw,
          h: ch,
        });
      }
    } else {
      const top = h * 0.19,
        bottom = n === 3 ? 0 : h * 0.24,
        middle = h - top - bottom - (n === 3 ? gap : gap * 2);
      rects.push({ x: m, y: m, w, h: top });
      const tallW = w * 0.42,
        otherW = w - tallW - gx,
        tallX = direction === "rtl" ? m + otherW + gx : m,
        otherX = direction === "rtl" ? m : m + tallW + gx;
      rects.push({ x: tallX, y: m + top + gap, w: tallW, h: middle });
      const stack = n === 3 ? 1 : n - 3,
        ch = (middle - gap * (stack - 1)) / stack;
      for (let i = 0; i < stack; i++)
        rects.push({ x: otherX, y: m + top + gap + i * (ch + gap), w: otherW, h: ch });
      if (n > 3) rects.push({ x: m, y: m + top + gap + middle + gap, w, h: bottom });
    }
    return {
      mode: "free",
      source: kind === "spotlight" ? "프리셋 · 강조 컷" : "프리셋 · 세로 강조",
      reason:
        "컷과 프롬프트 및 이미지는 그대로 두고 화면의 배치만 변경했어. 크기와 위치는 자유롭게 조정 가능해.",
      rects: rects.map(freeRect),
    };
  }
  function addFreeRect(layout) {
    const rects = layout.rects,
      gap = 14,
      w = 210,
      h = 220;
    for (let y = 32; y <= H - 32 - h; y += 28)
      for (let x = 32; x <= W - 32 - w; x += 28) {
        const candidate = { x, y, w, h };
        if (
          rects.every(
            (r) => x + w + gap <= r.x || r.x + r.w + gap <= x || y + h + gap <= r.y || r.y + r.h + gap <= y,
          )
        ) {
          rects.push(candidate);
          layout.source = "직접 편집 · 자유 배치";
          return true;
        }
      }
    rects.push({ x: W - 32 - w, y: H - 32 - h, w, h });
    layout.source = "직접 편집 · 자유 배치";
    return false;
  }
  function moveFree(layout, index, dx, dy) {
    const r = layout.rects[index];
    if (!r) return;
    r.x = clamp(r.x + dx, 0, W - r.w);
    r.y = clamp(r.y + dy, 0, H - r.h);
    layout.source = "직접 편집 · 자유 배치";
  }
  function resizeFree(layout, index, edge, dx, dy) {
    const r = layout.rects[index];
    if (!r) return;
    let left = r.x,
      top = r.y,
      right = r.x + r.w,
      bottom = r.y + r.h;
    if (edge.includes("w")) left = clamp(left + dx, 0, right - FREE_MIN);
    if (edge.includes("e")) right = clamp(right + dx, left + FREE_MIN, W);
    if (edge.includes("n")) top = clamp(top + dy, 0, bottom - FREE_MIN);
    if (edge.includes("s")) bottom = clamp(bottom + dy, top + FREE_MIN, H);
    Object.assign(r, { x: left, y: top, w: right - left, h: bottom - top });
    layout.source = "직접 편집 · 자유 배치";
  }
  function normalize(layout, panels) {
    if (
      layout?.mode === "free" &&
      Array.isArray(layout.rects) &&
      layout.rects.length === panels.length &&
      layout.rects.every((r) => r && typeof r === "object")
    )
      return {
        mode: "free",
        source: String(layout.source || "자유 배치"),
        reason: String(layout.reason || ""),
        ...(typeof layout.sig === "string" && /^[1-4/]{1,24}$/.test(layout.sig) ? { sig: layout.sig } : {}),
        ...(Number.isInteger(layout.variant) && layout.variant >= 0 ? { variant: layout.variant } : {}),
        rects: layout.rects.map(freeRect),
      };
    if (!layout || !Array.isArray(layout.rows) || !layout.rows.length) return auto(panels);
    const flat = layout.rows.flatMap((r) => (Array.isArray(r.panels) ? r.panels : []));
    if (
      flat.length !== panels.length ||
      flat.some((v, i) => v !== i) ||
      layout.rows.some((r) => !r.panels.length || r.panels.length > 4)
    )
      return auto(panels);
    const heights = cleanShares(
      layout.rows.map((r) => r.height),
      layout.rows.length,
    );
    return {
      source: String(layout.source || "직접 편집"),
      reason: String(layout.reason || ""),
      rows: layout.rows.map((r, i) => ({
        panels: [...r.panels],
        height: heights[i],
        widths: cleanShares(r.widths, r.panels.length),
        slant: clamp(r.slant ?? 0, -18, 18),
      })),
    };
  }
  function geometry(layout, settings = {}) {
    if (layout.mode === "free") {
      const boxes = layout.rects.map((r, i) => ({ ...freeRect(r), row: i, col: 0 }));
      return {
        polygons: boxes.map(freePolygon),
        boxes,
        handles: [],
        rows: [],
        border: clamp(settings.border ?? 4, 0, 16),
      };
    }
    const margin = clamp(settings.margin ?? 32, 12, 100),
      gx = clamp(settings.gapX ?? 16, 0, 50),
      gy = clamp(settings.gapY ?? 20, 0, 60);
    const border = clamp(settings.border ?? 4, 0, 16),
      rtl = settings.direction === "rtl";
    const usableH = H - margin * 2 - gy * (layout.rows.length - 1),
      usableW = W - margin * 2;
    const polygons = [],
      boxes = [],
      handles = [],
      rows = [];
    let y = margin;
    layout.rows.forEach((row, ri) => {
      const height = usableH * row.height,
        n = row.panels.length,
        contentW = usableW - gx * (n - 1);
      let acc = 0;
      const minW = Math.min(...row.widths) * contentW;
      const shear = (clamp(row.slant ?? 0, -18, 18) / 100) * minW;
      const boundaries = [];
      row.panels.forEach((pi, ci) => {
        const x = margin + acc + gx * ci,
          width = contentW * row.widths[ci];
        const leftTop = ci === 0 ? x : x + shear,
          leftBottom = ci === 0 ? x : x - shear;
        const rightTop = ci === n - 1 ? x + width : x + width + shear,
          rightBottom = ci === n - 1 ? x + width : x + width - shear;
        let pts = [
          [leftTop, y],
          [rightTop, y],
          [rightBottom, y + height],
          [leftBottom, y + height],
        ];
        if (rtl) pts = pts.map(([px, py]) => [W - px, py]);
        polygons[pi] = pts;
        const xs = pts.map((p) => p[0]),
          ys = pts.map((p) => p[1]);
        boxes[pi] = {
          x: Math.min(...xs),
          y: Math.min(...ys),
          w: Math.max(...xs) - Math.min(...xs),
          h: height,
          row: ri,
          col: ci,
        };
        if (ci < n - 1) {
          const hx = x + width + gx / 2;
          handles.push({
            axis: "x",
            row: ri,
            col: ci,
            x: rtl ? W - hx : hx,
            y: y + height / 2,
            start: y,
            end: y + height,
            span: contentW,
          });
          boundaries.push(hx);
        }
        acc += width;
      });
      rows.push({ y, height, contentW });
      if (ri < layout.rows.length - 1)
        handles.push({
          axis: "y",
          row: ri,
          col: 0,
          x: W / 2,
          y: y + height + gy / 2,
          start: margin,
          end: W - margin,
          span: usableH,
        });
      y += height + gy;
    });
    return { polygons, boxes, handles, rows, border, margin, gx, gy };
  }
  function resizePair(layout, handle, delta, direction = "ltr") {
    const a = handle.axis === "y" ? layout.rows.map((r) => r.height) : layout.rows[handle.row].widths;
    const i = handle.axis === "y" ? handle.row : handle.col,
      total = a[i] + a[i + 1];
    const d = (delta / handle.span) * (handle.axis === "x" && direction === "rtl" ? -1 : 1);
    const minimum = handle.axis === "y" ? 0.065 : 0.1;
    a[i] = clamp(a[i] + d, Math.min(minimum, total / 3), total - Math.min(minimum, total / 3));
    a[i + 1] = total - a[i];
    if (handle.axis === "y") a.forEach((v, k) => (layout.rows[k].height = v));
    layout.source = "직접 편집";
  }
  function setShare(layout, row, col, axis, share) {
    const a = axis === "y" ? layout.rows.map((r) => r.height) : layout.rows[row].widths;
    if (a.length === 1) return;
    const i = axis === "y" ? row : col,
      target = clamp(share, 0.08, 1 - 0.08 * (a.length - 1));
    const others = allocate(
      1 - target,
      a.filter((_, k) => k !== i),
      0.06,
    );
    let cursor = 0;
    a.forEach((v, k) => (a[k] = k === i ? target : others[cursor++]));
    if (axis === "y") a.forEach((v, k) => (layout.rows[k].height = v));
    layout.source = "직접 편집";
  }
  function isolate(layout, index, panels) {
    const r = layout.rows.findIndex((r) => r.panels.includes(index)),
      row = layout.rows[r];
    if (row.panels.length === 1) return layout;
    const c = row.panels.indexOf(index),
      parts = [row.panels.slice(0, c), [index], row.panels.slice(c + 1)].filter((a) => a.length);
    layout.rows.splice(
      r,
      1,
      ...parts.map((a) => ({
        panels: a,
        widths: a.map(() => 1 / a.length),
        height: row.height / parts.length,
        slant: 0,
      })),
    );
    layout.source = "직접 편집";
    return normalize(layout, panels);
  }
  function joinNext(layout, row, panels) {
    if (!layout.rows[row + 1] || layout.rows[row].panels.length + layout.rows[row + 1].panels.length > 4)
      return layout;
    const a = layout.rows[row],
      b = layout.rows[row + 1],
      ids = [...a.panels, ...b.panels];
    layout.rows.splice(row, 2, {
      panels: ids,
      widths: ids.map(() => 1 / ids.length),
      height: a.height + b.height,
      slant: 0,
    });
    layout.source = "직접 편집";
    return normalize(layout, panels);
  }
  /* The picture size for a panel: the panel's own shape, as near as multiples of 64 allow, at 85-100% of
     1024×1024 pixels. NovelAI prices a picture by its pixels, not by its orientation: up to 1024×1024 pixels
     (and 28 steps, one at a time) costs Opus nothing. Shapes longer than 2.4:1 are drawn at 2.4:1 and
     cropped, because the image model composes badly beyond that. */
  const MAX_PIXELS = 1024 * 1024;
  function resolution(box) {
    const want = clamp((box?.w || 1) / (box?.h || 1), 1 / 2.4, 2.4);
    let best = null;
    for (let w = 512; w <= 1536; w += 64)
      for (let h = 512; h <= 1536; h += 64) {
        const area = w * h;
        if (area > MAX_PIXELS || area < MAX_PIXELS * 0.85) continue;
        const miss = Math.abs(Math.log(w / h / want));
        if (!best || miss < best.miss - 1e-9 || (Math.abs(miss - best.miss) <= 1e-9 && area > best.area)) best = { w, h, miss, area };
      }
    return [best.w, best.h];
  }

  /* ------------------------------------------------------------------
   * Doujinshi-style page layouts.
   * The old AI layout could only express "rows of equal-height panels", which is why every page
   * came out as a grid. Here a page is a split tree instead:
   *   page  = tiers stacked top to bottom
   *   tier  = one full-width panel, or 2-3 cells side by side (in reading direction)
   *   cell  = one panel, or 2-4 panels stacked (which makes its neighbour a tall panel)
   * Depth-first order of the tree IS the reading order, so panel numbers always match the flow.
   * Sizes come from panel importance/beat/aspect; candidates are enumerated and scored locally,
   * so no AI call (and no API key) is needed for layout.
   * ------------------------------------------------------------------ */
  const IMPORTANCE_WEIGHT = [0.72, 0.72, 1, 1.45, 2.1, 3];
  function mulberry(seed) {
    let a = (seed >>> 0) || 1;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hashText(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  function panelMeta(p) {
    const inf = infer(p),
      importance = Math.round(clamp(p.importance ?? inf.importance, 1, 5)),
      beat = p.beat || inf.beat,
      aspect = ["wide", "square", "tall"].includes(p.aspect) ? p.aspect : inf.aspect;
    let w = IMPORTANCE_WEIGHT[importance];
    if (beat === "reveal") w *= 1.15;
    else if (beat === "establish") w *= 1.1;
    else if (beat === "reaction") w *= 0.88;
    else if (beat === "pause") w *= 0.92;
    return { importance, beat, aspect, w };
  }
  const TIER_OPTIONS = [
    [1],
    [1, 1],
    [1, 2],
    [2, 1],
    [1, 3],
    [3, 1],
    [1, 4],
    [4, 1],
    [1, 1, 1],
    [2, 1, 1],
    [1, 2, 1],
    [1, 1, 2],
  ];
  const structureCache = new Map();
  function structures(n) {
    if (structureCache.has(n)) return structureCache.get(n);
    const out = [];
    (function walk(left, tiers) {
      if (!left) {
        // Three full-height strips side by side are never a good page.
        if (!(tiers.length === 1 && tiers[0].length === 3 && tiers[0].every((c) => c === 1)))
          out.push(tiers.map((t) => [...t]));
        return;
      }
      if (tiers.length === 4) return;
      for (const option of TIER_OPTIONS) {
        const size = sum(option);
        if (size <= left) walk(left - size, [...tiers, option]);
      }
    })(n, []);
    structureCache.set(n, out);
    return out;
  }
  const signature = (tiers) => tiers.map((t) => t.join("")).join("/");
  const ASPECT = {
    // [single full-width tier height, cell height in a row, stacked height, width in a row]
    wide: [0.9, 0.8, 0.72, 1.35],
    square: [1.1, 1, 0.86, 1],
    tall: [1.3, 1.35, 1.12, 0.72],
  };
  /* Straight (un-slanted) geometry of one structure. Returns rectangles in reading space
     (x grows in reading direction); mirroring for RTL happens once at the end. */
  function measure(tiers, meta, box, gx, gy, wobble = () => 1) {
    let cursor = 0;
    const plan = tiers.map((cells) =>
      cells.map((count) => Array.from({ length: count }, () => cursor++)),
    );
    const demands = plan.map((cells, ti) => {
      // "wobble" keeps equal-weight panels from producing equal boxes on every page.
      const breathe = 1 + (wobble(`h${ti}`) - 1) * 0.6;
      if (cells.length === 1) {
        const m = meta[cells[0][0]];
        return Math.pow(m.w, 0.8) * ASPECT[m.aspect][0] * breathe;
      }
      return breathe * Math.max(
        ...cells.map((ids) =>
          ids.length === 1
            ? Math.pow(meta[ids[0]].w, 0.8) * ASPECT[meta[ids[0]].aspect][1]
            : sum(ids.map((i) => Math.pow(meta[i].w, 0.8) * ASPECT[meta[i].aspect][2])),
        ),
      );
    });
    const usableH = box.h - gy * (plan.length - 1);
    const heights = allocate(usableH, demands, Math.min(190, usableH / plan.length));
    const rects = [],
      tierBoxes = [];
    let y = box.y;
    plan.forEach((cells, ti) => {
      const h = heights[ti],
        usableW = box.w - gx * (cells.length - 1);
      const widthDemand = cells.map(
        (ids, ci) =>
          Math.max(...ids.map((i) => Math.pow(meta[i].w, 0.6) * ASPECT[meta[i].aspect][3])) *
          wobble(`w${ti}.${ci}`),
      );
      const widths =
        cells.length === 1
          ? [usableW]
          : allocate(
              usableW,
              widthDemand,
              // Tall tiers need wider cells, or the panels turn into slivers.
              Math.max(usableW * (cells.length === 2 ? 0.3 : 0.24), Math.min(h * 0.31, (usableW / cells.length) * 0.92)),
            );
      let x = box.x;
      const cellBoxes = [];
      cells.forEach((ids, ci) => {
        const w = widths[ci];
        if (ids.length === 1) rects[ids[0]] = { x, y, w, h, tier: ti, cell: ci, slot: 0 };
        else {
          const inner = h - gy * (ids.length - 1);
          const hs = allocate(
            inner,
            ids.map((i) => Math.pow(meta[i].w, 0.8) * ASPECT[meta[i].aspect][1]),
            inner * (ids.length === 2 ? 0.3 : ids.length === 3 ? 0.22 : 0.17),
          );
          let yy = y;
          ids.forEach((i, k) => {
            rects[i] = { x, y: yy, w, h: hs[k], tier: ti, cell: ci, slot: k };
            yy += hs[k] + gy;
          });
        }
        cellBoxes.push({ x, w, ids });
        x += w + gx;
      });
      tierBoxes.push({ y, h, cells: cellBoxes });
      y += h + gy;
    });
    return { plan, rects, tierBoxes };
  }
  const ASPECT_RANGE = { wide: [1.4, 3.3], square: [0.62, 1.85], tall: [0.36, 0.85] };
  function scoreStructure(tiers, meta, measured, context) {
    const { rects, plan } = measured,
      n = meta.length,
      totalArea = sum(rects.map((r) => r.w * r.h)),
      totalWeight = sum(meta.map((m) => m.w));
    let cost = 0;
    rects.forEach((r, i) => {
      const m = meta[i],
        a = r.w / r.h,
        [lo, hi] = ASPECT_RANGE[m.aspect];
      // 1. Shape should suit what the panel shows.
      const off = a < lo ? Math.log(lo / a) : a > hi ? Math.log(a / hi) : 0;
      cost += off * off * 1.9 * (0.7 + m.importance * 0.15);
      // Generated images are roughly 2:3 … 3:2, so extreme shapes crop most of the picture away.
      if (a < 0.4) cost += (0.4 - a) * 9;
      if (a > 3.4) cost += (a - 3.4) * 1.4;
      // 2. Area should follow importance.
      const share = (r.w * r.h) / totalArea / (m.w / totalWeight);
      cost += Math.pow(Math.log(share), 2) * 0.55;
      // 3. Nothing unreadably small.
      if (r.w < 190) cost += (190 - r.w) / 28;
      if (r.h < 170) cost += (170 - r.h) / 28;
    });
    // The key panel of the page must actually be the biggest one.
    const top = Math.max(...meta.map((m) => m.w)),
      heroes = meta.map((m, i) => (m.w === top && m.importance >= 4 ? i : -1)).filter((i) => i >= 0);
    if (heroes.length === 1) {
      const hero = heroes[0],
        area = (i) => rects[i].w * rects[i].h,
        biggest = Math.max(...rects.map((_, i) => area(i)));
      if (area(hero) < biggest * 0.999) cost += 1.6;
      if (plan[rects[hero].tier].length === 1) cost -= 0.35;
      else if (plan[rects[hero].tier][rects[hero].cell].length === 1 && tiers[rects[hero].tier].some((c) => c > 1))
        cost -= 0.5;
    }
    // 4. Grids are exactly what this engine exists to avoid.
    const shapes = tiers.map((t) => t.join("")),
      stacked = tiers.some((t) => t.some((c) => c > 1)),
      allRows = tiers.every((t) => t.length > 1 && t.every((c) => c === 1));
    if (n >= 4 && allRows && new Set(shapes).size === 1) cost += 3.2;
    else if (n >= 4 && !stacked && new Set(tiers.map((t) => t.length)).size === 1) cost += 1.4;
    if (n >= 4 && tiers.every((t) => t.length === 1)) cost += 2.4; // a pile of strips
    if (n >= 3 && tiers.length === 1) cost += 0.5;
    if (tiers.length === 4 && n <= 5) cost += 0.6;
    if (stacked) cost -= 0.45; // a tall panel beside stacked ones is the classic non-grid move
    // Neighbouring tiers cut the same way read as a grid, and gutters that line up form a cross.
    for (let t = 0; t + 1 < tiers.length; t++) {
      if (tiers[t].length > 1 && shapes[t] === shapes[t + 1]) cost += 0.9;
      const edges = (ti) => measured.tierBoxes[ti].cells.slice(0, -1).map((c) => c.x + c.w);
      for (const a of edges(t)) for (const b of edges(t + 1)) if (Math.abs(a - b) < 46) cost += 0.75;
    }
    // Very tall stacks only work when the page has room for them.
    tiers.forEach((t) => {
      if (t.some((c) => c === 4) && tiers.length > 2) cost += 1.5;
      if (t.some((c) => c === 3) && tiers.length > 3) cost += 0.8;
    });
    // 5. Rhythm: quick exchanges sit side by side, openings and payoffs get room.
    for (let i = 0; i + 1 < n; i++) {
      const a = meta[i],
        b = meta[i + 1],
        talk = (m) => m.beat === "dialogue" || m.beat === "reaction";
      if (talk(a) && talk(b) && rects[i].tier === rects[i + 1].tier) cost -= 0.18;
    }
    if (meta[0].beat === "establish" && plan[0].length === 1) cost -= 0.45;
    const last = meta[n - 1];
    if ((last.beat === "reveal" || last.importance >= 4) && plan[plan.length - 1].length === 1) cost -= 0.3;
    // 6. Do not repeat the neighbouring pages.
    const sig = signature(tiers),
      seen = context.avoid.indexOf(sig);
    if (seen >= 0) cost += [2.8, 1.8, 1.1, 0.7][Math.min(seen, 3)];
    const family = `${tiers.length}${stacked ? "s" : "r"}`;
    if (context.avoidFamily === family) cost += 0.8;
    cost += (context.random() - 0.5) * 0.5;
    return cost;
  }
  /* y = a + b·x (roughly horizontal) meets x = c + d·y (roughly vertical). */
  function cross(hLine, vLine) {
    const y = (hLine.a + hLine.b * vLine.c) / (1 - hLine.b * vLine.d);
    return [vLine.c + vLine.d * y, y];
  }
  function quadToRect(q) {
    const [tl, tr, br, bl] = q.map(([x, y]) => [clamp(x, 0, W), clamp(y, 0, H)]);
    const x = Math.min(tl[0], bl[0]),
      right = Math.max(tr[0], br[0]),
      y = Math.min(tl[1], tr[1]),
      bottom = Math.max(bl[1], br[1]);
    return freeRect({
      x,
      y,
      w: right - x,
      h: bottom - y,
      slants: { left: tl[0] - bl[0], right: tr[0] - br[0], top: tl[1] - tr[1], bottom: bl[1] - br[1] },
    });
  }
  function doujin(panels, settings = {}, options = {}) {
    const n = panels.length,
      meta = panels.map(panelMeta),
      margin = clamp(settings.margin ?? 32, 12, 100),
      gx = clamp(settings.gapX ?? 16, 0, 50),
      gy = clamp(settings.gapY ?? 20, 0, 60),
      rtl = settings.direction !== "ltr",
      slantLevel = clamp(options.slant ?? settings.doujinSlant ?? 1, 0, 2),
      allowBleed = (options.bleed ?? settings.doujinBleed) !== false,
      seed = (Number(options.seed) || 0) + 1,
      avoid = (options.avoid || []).filter(Boolean),
      variant = Math.max(0, Math.floor(Number(options.variant) || 0));
    const box = { x: margin, y: margin, w: W - margin * 2, h: H - margin * 2 };
    const fingerprint = meta.map((m) => `${m.importance}${m.beat[0]}${m.aspect[0]}`).join("");
    const random = mulberry(hashText(`${seed}|${fingerprint}`));
    const lastTiers = avoid[0] ? avoid[0].split("/") : null;
    const context = {
      avoid,
      avoidFamily: lastTiers ? `${lastTiers.length}${/[2-4]/.test(avoid[0]) ? "s" : "r"}` : null,
      random,
    };
    const wobble = (key) => 0.84 + (hashText(`${seed}|${fingerprint}|${key}`) % 1000) / 1000 * 0.34;
    const ranked = structures(n)
      .map((tiers) => {
        const measured = measure(tiers, meta, box, gx, gy, wobble);
        return { tiers, measured, cost: scoreStructure(tiers, meta, measured, context) };
      })
      .sort((a, b) => a.cost - b.cost);
    // Variants cycle through clearly different structures, best first.
    const pool = ranked.slice(0, Math.min(ranked.length, 7));
    const chosen = pool[variant % pool.length];
    const { tiers, measured } = chosen,
      { plan, tierBoxes } = measured;
    const rng = mulberry(hashText(`${seed}|${signature(tiers)}|slant`));
    const sign = () => (rng() < 0.5 ? -1 : 1);
    const beatOf = (ids) => ids.map((i) => meta[i].beat);
    const pageAction = meta.some((m) => m.beat === "action"),
      pageReveal = meta.some((m) => m.beat === "reveal");
    // Tilted gutters between tiers (px difference between the two page edges).
    const tilts = [];
    for (let t = 0; t + 1 < plan.length; t++) {
      const beats = [...beatOf(plan[t].flat()), ...beatOf(plan[t + 1].flat())];
      let tilt = 0;
      if (slantLevel > 0) {
        if (beats.includes("action")) tilt = sign() * (22 + rng() * 26) * slantLevel;
        else if (pageAction && rng() < 0.5) tilt = sign() * (14 + rng() * 14) * slantLevel;
        else if (pageReveal && rng() < 0.3) tilt = sign() * (12 + rng() * 10) * slantLevel;
      }
      const room = Math.min(tierBoxes[t].h, tierBoxes[t + 1].h);
      tilts.push(clamp(tilt, -room * 0.16, room * 0.16));
    }
    // Bleed: let the key panel run to the paper edge on its outer sides.
    let bleedIndex = -1;
    if (allowBleed) {
      let best = 0;
      meta.forEach((m, i) => {
        const r = measured.rects[i],
          cells = plan[r.tier],
          outer =
            (r.tier === 0 && r.slot === 0 ? 1 : 0) +
            (r.tier === plan.length - 1 && r.slot === cells[r.cell].length - 1 ? 1 : 0) +
            (r.cell === 0 ? 1 : 0) +
            (r.cell === cells.length - 1 ? 1 : 0);
        const peak = Math.max(...meta.map((v) => v.importance)),
          eligible =
            n === 1 ||
            m.importance === 5 ||
            (m.importance === 4 && peak === 4 && meta.filter((v) => v.importance === 4).length === 1) ||
            (m.beat === "establish" && m.importance >= 3 && i === 0);
        if (eligible && outer >= 2 && m.w * (1 + outer * 0.1) > best) {
          best = m.w * (1 + outer * 0.1);
          bleedIndex = i;
        }
      });
    }
    const quads = [];
    plan.forEach((cells, ti) => {
      const tb = tierBoxes[ti],
        midY = tb.y + tb.h / 2;
      const hLine = (boundary, half) => {
        // boundary index b sits between tier b and b+1.
        const center = tierBoxes[boundary].y + tierBoxes[boundary].h + gy / 2,
          b = tilts[boundary] / box.w;
        return { a: center - b * (W / 2) + half, b };
      };
      const topLine = (bleed) => (ti === 0 ? { a: bleed ? 0 : box.y, b: 0 } : hLine(ti - 1, gy / 2));
      const bottomLine = (bleed) =>
        ti === plan.length - 1 ? { a: bleed ? H : box.y + box.h, b: 0 } : hLine(ti, -gy / 2);
      // Leaning dividers between cells of this tier (px difference between tier top and bottom).
      const leans = [];
      for (let c = 0; c + 1 < cells.length; c++) {
        const beats = [...beatOf(cells[c]), ...beatOf(cells[c + 1])];
        let lean = 0;
        if (slantLevel > 0) {
          if (beats.includes("action")) lean = sign() * tb.h * (0.09 + rng() * 0.07) * slantLevel;
          else if ((pageAction || pageReveal) && rng() < 0.4) lean = sign() * tb.h * (0.05 + rng() * 0.04) * slantLevel;
          else if (rng() < 0.16) lean = sign() * tb.h * 0.05 * slantLevel;
        }
        const room = Math.min(tb.cells[c].w, tb.cells[c + 1].w);
        leans.push(clamp(lean, -Math.min(90, room * 0.22), Math.min(90, room * 0.22)));
      }
      cells.forEach((cellIds, ci) => {
        const cb = tb.cells[ci];
        const vLine = (divider, half) => {
          // divider index d sits between cell d and d+1.
          const center = tb.cells[divider].x + tb.cells[divider].w + gx / 2,
            d = -leans[divider] / tb.h;
          return { c: center - d * midY + half, d };
        };
        const leftLine = (bleed) => (ci === 0 ? { c: bleed ? 0 : box.x, d: 0 } : vLine(ci - 1, gx / 2));
        const rightLine = (bleed) =>
          ci === cells.length - 1 ? { c: bleed ? W : box.x + box.w, d: 0 } : vLine(ci, -gx / 2);
        // Dividers inside a stack tilt a little when the stack holds action.
        const stackTilts = [];
        for (let k = 0; k + 1 < cellIds.length; k++) {
          const beats = [meta[cellIds[k]].beat, meta[cellIds[k + 1]].beat];
          let tilt = 0;
          if (slantLevel > 0 && beats.includes("action")) tilt = sign() * (12 + rng() * 14) * slantLevel;
          const room = Math.min(measured.rects[cellIds[k]].h, measured.rects[cellIds[k + 1]].h);
          stackTilts.push(clamp(tilt, -room * 0.14, room * 0.14));
        }
        cellIds.forEach((id, k) => {
          const bleed = id === bleedIndex,
            centerX = cb.x + cb.w / 2;
          const stackLine = (j, half) => {
            const q = measured.rects[cellIds[j]],
              center = q.y + q.h + gy / 2,
              b = stackTilts[j] / cb.w;
            return { a: center - b * centerX + half, b };
          };
          const top = k === 0 ? topLine(bleed) : stackLine(k - 1, gy / 2),
            bottom = k === cellIds.length - 1 ? bottomLine(bleed) : stackLine(k, -gy / 2),
            left = leftLine(bleed),
            right = rightLine(bleed);
          let quad = [cross(top, left), cross(top, right), cross(bottom, right), cross(bottom, left)];
          if (rtl) {
            const flip = ([x, y]) => [W - x, y];
            quad = [flip(quad[1]), flip(quad[0]), flip(quad[3]), flip(quad[2])];
          }
          quads[id] = quad;
        });
      });
    });
    // Human-readable explanation of what the engine decided.
    const notes = [`${plan.length}단 구성`];
    plan.forEach((cells) => {
      const stackCell = cells.findIndex((c) => c.length > 1);
      if (stackCell >= 0 && cells.length > 1) {
        const tall = cells.filter((c) => c.length === 1).map((c) => c[0] + 1),
          stack = cells[stackCell].map((i) => i + 1);
        notes.push(`${tall.join("·")}번을 세로로 길게 세우고 옆에 ${stack.join("·")}번을 쌓았어`);
      }
    });
    const heroIndex = meta.reduce((best, m, i) => (m.w > meta[best].w ? i : best), 0);
    if (n > 1 && meta[heroIndex].importance >= 4) notes.push(`${heroIndex + 1}번 컷에 가장 넓은 자리를 줬어`);
    if (bleedIndex >= 0 && n > 1) notes.push(`${bleedIndex + 1}번 컷은 종이 끝까지 키웠어`);
    if (tilts.some(Boolean) || quads.some((q) => Math.abs(q[0][0] - q[3][0]) > 1 || Math.abs(q[1][0] - q[2][0]) > 1))
      notes.push(pageAction ? "액션 장면이라 칸 경계를 기울였어" : "칸 경계에 약한 사선을 넣었어");
    return {
      mode: "free",
      source: `동인지식 자동 배치${variant ? ` · 다른 안 ${(variant % pool.length) + 1}/${pool.length}` : ""}`,
      reason: notes.join(" · ") + ".",
      sig: signature(tiers),
      variant: variant % pool.length,
      rects: quads.map(quadToRect),
    };
  }
  return {
    W,
    H,
    clamp,
    infer,
    auto,
    normalize,
    geometry,
    resizePair,
    setShare,
    isolate,
    joinNext,
    resolution,
    freeFromRows,
    freePreset,
    addFreeRect,
    moveFree,
    resizeFree,
    freeRect,
    freePolygon,
    setFreeSlant,
    freeSnap,
    normalizedSlants,
    doujin,
    structures,
    panelMeta,
  };
});
