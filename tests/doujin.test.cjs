/* Regression tests for the doujinshi-style layout engine (layout.js → doujin). */
const assert = require("node:assert/strict");
const L = require("../layout.js");
let checks = 0;
const ok = (value, message) => (checks++, assert.ok(value, message));
function rng(seed) {
  let a = seed >>> 0;
  return () => ((a = (Math.imul(a, 1664525) + 1013904223) >>> 0), a / 4294967296);
}
const area = (q) => {
  let s = 0;
  for (let i = 0; i < q.length; i++) {
    const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % q.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
};
const convex = (q) => {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i], [bx, by] = q[(i + 1) % 4], [cx, cy] = q[(i + 2) % 4];
    const z = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(z) < 1e-6) continue;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return true;
};
/* Separating-axis test for convex polygons; `slack` px of touching is allowed. */
function overlap(a, b, slack = 1.5) {
  for (const poly of [a, b])
    for (let i = 0; i < poly.length; i++) {
      const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
      const nx = y2 - y1, ny = x1 - x2, len = Math.hypot(nx, ny) || 1;
      const proj = (p) => p.map(([x, y]) => (x * nx + y * ny) / len);
      const pa = proj(a), pb = proj(b);
      if (Math.max(...pa) - slack <= Math.min(...pb) || Math.max(...pb) - slack <= Math.min(...pa)) return false;
    }
  return true;
}
const beats = ["establish", "dialogue", "reaction", "action", "pause", "reveal"], aspects = ["wide", "square", "tall"];
const random = rng(20261130);
const pick = (a) => a[Math.floor(random() * a.length)];
let slanted = 0, bled = 0, nonGrid = 0, pages = 0;
for (let n = 1; n <= 8; n++)
  for (let trial = 0; trial < 260; trial++) {
    const panels = Array.from({ length: n }, () => ({ importance: 1 + Math.floor(random() * 5), beat: pick(beats), aspect: pick(aspects) }));
    const settings = { direction: pick(["rtl", "ltr"]), margin: pick([24, 32, 48]), gapX: pick([8, 16, 24]), gapY: pick([12, 20, 30]), doujinSlant: pick([0, 1, 2]) };
    const options = { seed: trial, variant: trial % 5 };
    const layout = L.doujin(panels, settings, options);
    ok(layout.mode === "free" && layout.rects.length === n, "one rect per panel");
    ok(JSON.stringify(layout) === JSON.stringify(L.doujin(panels, settings, options)), "deterministic");
    ok(layout.sig.replace(/\//g, "").split("").reduce((s, c) => s + Number(c), 0) === n, "signature covers every panel once");
    const normalized = L.normalize(layout, panels);
    ok(normalized.sig === layout.sig && normalized.variant === layout.variant, "normalize keeps sig and variant");
    const geo = L.geometry(normalized, settings);
    geo.polygons.forEach((q, i) => {
      ok(q.every(([x, y]) => x >= -0.01 && x <= L.W + 0.01 && y >= -0.01 && y <= L.H + 0.01), "inside the page");
      ok(convex(q), `convex panel ${i} in ${layout.sig}`);
      ok(Math.abs(area(q)) > 150 * 120, `panel ${i} is not tiny in ${layout.sig} (${Math.abs(area(q)) | 0})`);
      const b = geo.boxes[i];
      ok(b.w / b.h > 0.24 && b.w / b.h < 6.2, `panel ${i} shape is usable in ${layout.sig} (${(b.w / b.h).toFixed(2)})`);
    });
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) ok(!overlap(geo.polygons[i], geo.polygons[j]), `no overlap ${i}/${j} in ${layout.sig}`);
    if (settings.doujinSlant === 0) ok(layout.rects.every((r) => Object.values(r.slants).every((v) => Math.abs(v) < 0.01)), "slant 0 keeps every edge straight");
    pages++;
    if (layout.rects.some((r) => Object.values(r.slants).some((v) => Math.abs(v) > 1))) slanted++;
    if (layout.rects.some((r) => r.x < 1 || r.y < 1 || r.x + r.w > L.W - 1 || r.y + r.h > L.H - 1)) bled++;
    const tiers = layout.sig.split("/");
    if (n >= 4 && !(new Set(tiers).size === 1 && /^1+$/.test(tiers[0]) && tiers[0].length > 1)) nonGrid++;
  }
// Reading order: in RTL the first panel of a side-by-side tier is on the right; in LTR on the left.
for (const direction of ["rtl", "ltr"]) {
  const panels = [1, 2, 3, 4].map(() => ({ importance: 2, beat: "dialogue", aspect: "square" }));
  for (let seed = 0; seed < 40; seed++) {
    const layout = L.doujin(panels, { direction, doujinSlant: 0 }, { seed });
    const r = layout.rects;
    let index = 0;
    for (const tier of layout.sig.split("/")) {
      const cells = tier.split("").map(Number), firsts = [];
      for (const count of cells) { firsts.push(index); for (let k = 1; k < count; k++) ok(r[index + k].y > r[index + k - 1].y, "stack runs top to bottom"); index += count; }
      for (let c = 1; c < firsts.length; c++) ok(direction === "rtl" ? r[firsts[c]].x < r[firsts[c - 1]].x : r[firsts[c]].x > r[firsts[c - 1]].x, `cells follow ${direction}`);
    }
    for (let i = 1; i < 4; i++) ok(r[i].y + r[i].h > r[i - 1].y - 1, "never jumps back above an earlier tier");
  }
}
// Consecutive pages with identical content must still differ, and variants must offer real alternatives.
const same = [1, 2, 3, 4, 5].map(() => ({ importance: 2, beat: "dialogue", aspect: "square" }));
const avoid = [], seen = [];
for (let page = 0; page < 12; page++) {
  const layout = L.doujin(same, {}, { seed: page, avoid: avoid.slice(0, 4) });
  ok(layout.sig !== avoid[0], "differs from the previous page");
  avoid.unshift(layout.sig); seen.push(layout.sig);
}
ok(new Set(seen).size >= 5, `at least 5 different structures in 12 identical pages (${new Set(seen).size})`);
const variants = new Set(Array.from({ length: 7 }, (_, v) => L.doujin(same, {}, { seed: 3, variant: v }).sig));
ok(variants.size >= 5, "variants cycle through different structures");
// The key panel gets the most room.
for (let seed = 0; seed < 60; seed++) {
  const panels = [2, 2, 5, 2, 2].map((importance, i) => ({ importance, beat: i === 2 ? "reveal" : "dialogue", aspect: "square" }));
  const r = L.doujin(panels, {}, { seed }).rects, a = r.map((v) => v.w * v.h);
  ok(a[2] === Math.max(...a), "hero panel is the largest");
}
ok(nonGrid / (260 * 5) > 0.97, `uniform grids are rare (${nonGrid}/${260 * 5})`);
ok(slanted > 200 && bled > 200, `slants (${slanted}) and bleeds (${bled}) actually occur`);
console.log(`PASS: ${checks} doujin layout assertions over ${pages} random pages (slanted ${slanted}, bleeding ${bled}).`);
