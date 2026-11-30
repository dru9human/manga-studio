/* Renders contact sheets of doujin layouts so they can be judged by eye.
   usage: node tools/preview_layouts.cjs out.svg [set] */
const L = require("../layout.js");
const fs = require("fs");
const P = (importance, beat, aspect) => ({ importance, beat, aspect });
const SETS = {
  story: [
    // a calm → tense → payoff chapter, 12 pages
    [P(3, "establish", "wide"), P(2, "dialogue", "square"), P(2, "dialogue", "square"), P(1, "pause", "tall"), P(2, "reaction", "square"), P(5, "reveal", "wide")],
    [P(2, "dialogue", "square"), P(2, "reaction", "square"), P(3, "dialogue", "tall"), P(2, "dialogue", "square"), P(2, "pause", "wide")],
    [P(4, "reaction", "tall"), P(2, "dialogue", "square"), P(2, "dialogue", "square"), P(2, "reaction", "square"), P(3, "establish", "wide")],
    [P(3, "action", "wide"), P(2, "action", "square"), P(2, "reaction", "square"), P(4, "action", "tall"), P(2, "action", "square"), P(2, "reaction", "square"), P(3, "action", "wide")],
    [P(5, "action", "wide"), P(2, "reaction", "square"), P(2, "action", "square"), P(2, "reaction", "tall")],
    [P(2, "dialogue", "square"), P(2, "dialogue", "square"), P(2, "dialogue", "square"), P(2, "reaction", "square"), P(2, "dialogue", "square"), P(2, "reaction", "square")],
    [P(1, "pause", "wide"), P(3, "dialogue", "tall"), P(2, "reaction", "square"), P(2, "dialogue", "square"), P(4, "reveal", "square")],
    [P(5, "reveal", "tall"), P(2, "reaction", "square"), P(2, "dialogue", "square")],
    [P(3, "establish", "wide"), P(2, "dialogue", "square"), P(2, "dialogue", "square"), P(2, "reaction", "square"), P(2, "pause", "tall"), P(2, "dialogue", "square"), P(3, "reaction", "square"), P(4, "reveal", "wide")],
    [P(2, "dialogue", "square"), P(4, "reaction", "tall"), P(2, "pause", "square"), P(2, "dialogue", "wide")],
    [P(5, "establish", "wide")],
    [P(4, "reaction", "wide"), P(5, "establish", "wide")],
  ],
  same: Array.from({ length: 12 }, () => [P(2, "dialogue", "square"), P(2, "dialogue", "square"), P(2, "reaction", "square"), P(2, "dialogue", "square"), P(2, "dialogue", "square")]),
};
const [out, setName = "story", mode = "pages"] = process.argv.slice(2);
const settings = { direction: "rtl", margin: 32, gapX: 16, gapY: 20 };
let pages;
if (mode === "variants") {
  const base = SETS[setName][Number(process.argv[5] || 0)];
  pages = Array.from({ length: 8 }, (_, v) => ({ panels: base, layout: L.doujin(base, settings, { seed: 0, variant: v }) }));
} else {
  const avoid = [];
  pages = SETS[setName].map((panels, i) => {
    const layout = L.doujin(panels, settings, { seed: i, avoid: avoid.slice(0, 4) });
    avoid.unshift(layout.sig);
    return { panels, layout };
  });
}
const cols = 4, scale = 0.36, pw = 1000 * scale, ph = 1400 * scale, pad = 18, label = 34;
const rows = Math.ceil(pages.length / cols);
const colors = { establish: "#cfe3f5", dialogue: "#f1efe9", reaction: "#f6e3ea", action: "#f9d9c2", pause: "#e3e0f3", reveal: "#fdeea8" };
let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cols * (pw + pad) + pad}" height="${rows * (ph + pad + label) + pad}" font-family="sans-serif"><rect width="100%" height="100%" fill="#777"/>`;
pages.forEach(({ panels, layout }, i) => {
  const ox = pad + (i % cols) * (pw + pad), oy = pad + Math.floor(i / cols) * (ph + pad + label);
  const geo = L.geometry(layout, settings);
  svg += `<g transform="translate(${ox},${oy})"><text y="14" font-size="13" fill="#fff">${i + 1}. ${layout.sig} (${panels.length}컷)</text><g transform="translate(0,${label - 12}) scale(${scale})"><rect width="1000" height="1400" fill="#fff"/>`;
  geo.polygons.forEach((pts, k) => {
    const p = panels[k], b = geo.boxes[k];
    svg += `<polygon points="${pts.map((a) => a.map((v) => v.toFixed(1)).join(",")).join(" ")}" fill="${colors[p.beat]}" stroke="#222" stroke-width="5" stroke-linejoin="round"/>`;
    svg += `<text x="${b.x + b.w / 2}" y="${b.y + b.h / 2 + 22}" font-size="64" text-anchor="middle" fill="#333" font-weight="700">${k + 1}</text>`;
    svg += `<text x="${b.x + b.w / 2}" y="${b.y + b.h / 2 + 60}" font-size="26" text-anchor="middle" fill="#555">${p.beat} ${"★".repeat(p.importance)}</text>`;
  });
  svg += `</g></g>`;
});
svg += "</svg>";
fs.writeFileSync(out, svg);
console.log(pages.map((p) => p.layout.sig).join("  |  "));
