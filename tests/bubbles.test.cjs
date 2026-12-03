/* Unit tests for bubbles.js (balloons, sound effects, stickers) and their place in the project model. */
const assert = require("node:assert/strict");
const T = require("../bubbles.js"), P = require("../project.js"), L = require("../layout.js");
let checks = 0;
const ok = (v, m) => (checks++, assert.ok(v, m));
const eq = (a, b, m) => (checks++, assert.deepEqual(a, b, m));
const box = { x: 100, y: 200, w: 500, h: 600 };

// ---- line breaking gives short centred lines (tall ovals), like translated manga
eq(T.wrapText("이제 막 온 거잖아!"), "이제 막 온\n거잖아!", "two balanced lines");
eq(T.wrapText("저기, 이제 돌아가자~"), "저기, 이제\n돌아가자~", "breaks at a space");
eq(T.wrapText("저번에는 앞에서 바로 돌아갔으니까").split("\n").length, 3, "longer speech becomes three lines");
eq(T.wrapText("어?"), "어?", "short text stays on one line");
eq(T.wrapText("  띄어   쓰기   정리  ").replace(/\n/g, " "), "띄어 쓰기 정리", "whitespace is tidied");
ok(T.wrapText("あいうえおかきくけこさしすせそ").split("\n").every((l) => [...l].length <= 8), "text without spaces is cut by characters");
for (const text of ["가", "가나다라마바사", "오늘은 정말로 날씨가 좋아서 산책을 나가고 싶은 기분이야", "a b c d e f g h i j k l m n o p"]) {
  const out = T.wrapText(text);
  eq(out.replace(/\s/g, ""), text.replace(/\s/g, ""), "wrapping never changes the characters");
  ok(out.split("\n").every((l) => [...l].length <= 14), `no overlong line in "${out}"`);
}

// ---- items
const speech = T.newItem("speech", "이제 막 온 거잖아!");
eq([speech.kind, speech.tail, speech.placed, speech.manual, speech.size, speech.text.includes("\n")], ["speech", true, false, false, 24, true], "new balloon defaults");
ok(T.newItem("sfx", "ざっ").text === "ざっ" && !T.newItem("sfx", "ざっ").tail && T.newItem("narration", "그날 밤").tail === false, "sfx and narration have no tail");
const dirty = T.normalizeItems([{ kind: "nope", text: 5, x: 99, size: -3, rot: 999, tone: "pink", tailAngle: "x", link: true, vertical: true, speaker: -9, id: "<bad id>" }, { id: "same" }, { id: "same" }, null]);
eq([dirty[0].kind, dirty[0].text, dirty[0].x, dirty[0].size, dirty[0].rot, dirty[0].tone, dirty[0].vertical, dirty[0].speaker], ["speech", "5", 2, 8, 180, "dark", false, 0], "bad values are repaired");
eq([T.normalizeItem({ speaker: 7 }).speaker, T.normalizeItem({ speaker: "x" }).speaker, T.fromPlan([{ speaker: 12, text: "셋째" }], [])[0].speaker], [7, 0, 12], "speaker is a cast id of any size");
ok(/^[\w-]+$/.test(dirty[0].id) && new Set(dirty.map((i) => i.id)).size === 4, "ids are safe and unique");
ok(T.normalizeItems(Array.from({ length: 40 }, () => ({}))).length === 24 && T.normalizeItems("x").length === 0, "at most 24 items per panel");
eq(T.normalizeItem({ kind: "symbol", symbol: "boom" }).symbol, "shake", "unknown sticker falls back");
const planned = T.fromPlan([{ speaker: 1, text: "가자", tone: "speech" }, { speaker: 0, text: "그날 밤", tone: "narration" }, { speaker: 2, text: "뭐?!", tone: "shout" }, { speaker: 1, text: "" }], ["ざっ", "", "움찔"]);
eq(planned.map((i) => [i.kind, i.speaker, i.placed]), [["speech", 1, false], ["narration", 0, false], ["shout", 2, false], ["sfx", 0, false], ["sfx", 0, false]], "planner lines and sfx become unplaced items");

// ---- geometry
for (const kind of T.BALLOONS) {
  const item = { ...T.newItem(kind, "저번에는 앞에서 바로 돌아갔으니까"), x: 0.5, y: 0.5, tailAngle: 0.7, tailLen: 30 };
  const g = T.layout(item, box);
  ok(g.cx === 350 && g.cy === 500 && g.rot === 0, `${kind}: centred on its relative position`);
  const widest = Math.max(...item.text.split("\n").map((l) => T.roughWidth(l, g.font)));
  ok(g.hw > widest / 2 && g.hh > (g.lines.length * item.size * 1.3) / 2, `${kind}: outline is bigger than the text block`);
  ok(g.outline.length >= 1 && g.outline.every((d) => /^M[-\d. ]+[A-Za-z]/.test(d) && !/NaN|undefined|Infinity/.test(d)), `${kind}: clean path data`);
  ok(g.lines.length === 3 && g.lines[0].y < g.lines[1].y && g.lines[1].y < g.lines[2].y, `${kind}: lines run downwards`);
  if (kind === "narration") ok(g.tail === null, "narration box has no tail");
  else {
    ok(kind === "speech" ? g.hh > g.hw : true, "speech balloons are taller than wide for multi-line text");
    const [tx, ty] = g.tail;
    ok((tx / g.hw) ** 2 + (ty / g.hh) ** 2 > 1.05 && tx > 0 && ty > 0, `${kind}: tail tip lies outside the balloon, in the tail direction`);
  }
}
ok(T.layout({ ...speech, tail: false }, box).tail === null && !T.layout({ ...speech, tail: false }, box).outline[0].includes("L"), "tail can be switched off");
const q = T.layout({ ...T.newItem("speech", "?"), size: 40 }, box);
ok(q.hw / q.hh > 0.7 && q.hw / q.hh < 1.5, "a one-character balloon is roundish");
const sfx = T.layout({ ...T.newItem("sfx", "ざっ"), rot: -12, x: 0, y: 0 }, box);
ok(sfx.outline.length === 0 && sfx.rot === -12 && sfx.text.fill === T.INK && sfx.text.halo === T.PAPER && sfx.text.haloW >= 4, "sfx: dark lettering with a white outline, rotated");
const light = T.layout({ ...T.newItem("sfx", "제목"), tone: "light" }, box);
ok(light.text.fill === T.PAPER && light.text.halo === T.INK, "light tone flips the colours");
eq(T.layout({ ...T.newItem("sfx", "저벅"), vertical: true }, box).lines.map((l) => l.text), ["저", "벅"], "vertical sfx stacks one character per line");
for (const symbol of Object.keys(T.SYMBOLS)) {
  const g = T.layout({ ...T.newItem("symbol", "", { symbol }), rot: 20 }, box);
  ok(g.shapes.length >= 1 && g.lines.length === 0 && g.rot === 20 && g.shapes.every((s) => s.d && s.halo && !/NaN/.test(s.d)), `sticker ${symbol} draws with a halo`);
}
ok(T.layout({ ...speech, size: 48 }, box).hw > T.layout({ ...speech, size: 24 }, box).hw * 1.7, "size scales the balloon");

// ---- linked balloons form one group
const a = T.newItem("speech", "하나"), b = T.newItem("speech", "둘", { link: true }), c = T.newItem("sfx", "쾅"), d = T.newItem("speech", "셋", { link: true });
eq(T.groups([a, b, c, d]).map((g) => g.length), [2, 1, 1], "a link joins the previous balloon; it cannot join a sound effect");

// ---- tail aiming
const aim = { ...T.newItem("speech", "저기"), x: 0.5, y: 0.5 }, ag = T.layout(aim, box);
T.aimTail(aim, ag, ag.cx + 300, ag.cy);
ok(Math.abs(aim.tailAngle) < 0.01 && aim.tailLen > 100, "aiming right gives angle 0 and a long tail");
T.aimTail(aim, ag, ag.cx, ag.cy + 2000);
ok(Math.abs(aim.tailAngle - Math.PI / 2) < 0.01 && aim.tailLen === 260, "aiming far below caps the length");
T.aimTail(aim, ag, ag.cx - 1, ag.cy - ag.hh + 2);
ok(aim.tailLen >= aim.size * 0.35, "a target inside the balloon still leaves a short tail");

// ---- rule-based placement
for (const direction of ["rtl", "ltr"]) {
  for (const b2 of [box, { x: 32, y: 32, w: 936, h: 300 }, { x: 700, y: 900, w: 268, h: 468 }, { x: 0, y: 0, w: 1000, h: 500 }]) {
    const items = T.fromPlan([{ speaker: 1, text: "이제 막 온 거잖아!", tone: "speech" }, { speaker: 2, text: "저기, 이제 돌아가자~", tone: "speech" }, { speaker: 1, text: "조금만 더 가보자", tone: "speech" }], ["ざっ", "움찔"]);
    T.autoPlace(items, b2, { direction });
    ok(items.every((i) => i.placed && !i.manual), "everything gets a position");
    for (const i of items.filter(T.isBalloon)) {
      const g = T.layout(i, b2);
      ok(g.cx - g.hw >= 7 && g.cx + g.hw <= T.W - 7 && g.cy - g.hh >= 7 && g.cy + g.hh <= T.H - 7, `balloon stays on the paper (${direction}, ${b2.w}x${b2.h})`);
      ok(g.cx > b2.x - 1 && g.cx < b2.x + b2.w + 1 && g.cy > b2.y - 1 && g.cy < b2.y + b2.h + 1, "its centre stays in its own panel");
      ok(g.hw * 2 <= b2.w * 0.62 + 1 || i.size === 15, "balloons shrink to fit small panels");
    }
    ok(direction === "rtl" ? items[0].x > items[1].x : items[0].x < items[1].x, `first speaker is on the ${direction === "rtl" ? "right" : "left"}`);
    ok(items[0].y < items[2].y, "later lines sit lower");
    ok(items.filter((i) => i.kind === "sfx").every((i) => i.rot !== 0 && i.size >= 22 && i.size <= 46), "sfx get a tilt and a readable size");
  }
}
const mixed = [T.newItem("speech", "고정", { x: 0.11, y: 0.12, manual: true, placed: true }), T.newItem("speech", "자동")];
T.autoPlace(mixed, box, { direction: "rtl" });
eq([mixed[0].x, mixed[0].y, mixed[0].manual], [0.11, 0.12, true], "hand-placed items are left alone");
ok(mixed[1].placed && mixed[1].x < 0.5, "and the next one takes the second slot, not the first");
const linked = [T.newItem("speech", "조금만 더 가보-"), T.newItem("speech", "저번에는 앞에서 바로 돌아갔으니까", { link: true })];
T.autoPlace(linked, box, { direction: "rtl" });
ok(linked[1].y > linked[0].y && linked[1].x < linked[0].x && linked[1].tail === false, "a linked balloon hangs below, towards the next reading position, without its own tail");
const far = { ...T.newItem("speech", "밖으로"), x: 3, y: -2 };
const settled = T.settle(far, box);
ok(settled.cx + settled.hw <= box.x + box.w + settled.hw * 0.23 && settled.cy - settled.hh >= box.y - settled.hh * 0.19, "settle pulls a stray balloon back to its panel edge");

// ---- drawing: SVG markup is safe, canvas gets the same shapes
const evil = { ...T.newItem("speech", '<b>&"\''), x: 0.5, y: 0.5 };
const markup = T.svgGroup([T.layout(evil, box)], 3, true);
ok(markup.includes("&lt;b&gt;&amp;&quot;&#39;") && !markup.includes("<b>") && markup.includes(`data-text="${evil.id}"`) && markup.includes('data-cut="3"'), "text is escaped and items are addressable");
ok(T.svgGroup([T.layout(evil, box)], 0, false).startsWith('<g class="text-group" pointer-events="none">'), "outside the lettering mode it does not catch clicks");
const pair = linked.map((i) => T.layout(i, box)), joined = T.svgGroup(pair, 0, true);
ok(joined.indexOf('fill="#ffffff"') > joined.lastIndexOf('stroke-width="6"'), "all outlines are drawn before any white inside, so linked balloons fuse");
const calls = [];
const ctx = new Proxy({}, { get: (_, k) => (k === "calls" ? calls : (...args) => calls.push([k, ...args])), set: (_, k, v) => (calls.push(["set " + k, v]), true) });
class FakePath { constructor(d) { this.d = d; } }
T.drawGroup(ctx, pair, FakePath);
T.drawGroup(ctx, [sfx, T.layout(T.newItem("symbol", "", { symbol: "sweat" }), box)], FakePath);
const names = calls.map((v) => v[0]);
ok(names.indexOf("fill") > names.indexOf("stroke") && names.filter((n) => n === "fillText").length === pair[0].lines.length + pair[1].lines.length + sfx.lines.length * 2, "canvas: outlines first, then insides, then every line of text (twice for outlined sfx)");
ok(names.filter((n) => n === "save").length === names.filter((n) => n === "restore").length && calls.some((v) => v[0] === "rotate"), "canvas state is balanced and rotation is applied");

// ---- project model
const project = P.normalizeProject({ pages: [[{ summary: "a", lines: [{ speaker: 1, text: "새 형식", tone: "speech" }], sfx: ["ざっ"] }, { summary: "b", dialogue: "옛 메모" }, { summary: "c", texts: [{ kind: "sfx", text: "쾅", x: 0.3, y: 0.4, rot: 10, tone: "light", manual: true }] }, { summary: "d" }]],
  settings: { fontDialogue: "nope", fontSfx: "brush", sfxLang: "ja" }, globals: { mono: true } });
eq(project.pages[0].map((p) => p.texts.map((t) => `${t.kind}:${t.text}:${t.placed}`)), [["speech:새 형식:false"], ["speech:옛 메모:false"], ["sfx:쾅:true"], []], "planner output, old memos and saved lettering all load");
eq([project.settings.sfxAfter, project.pages[0].map((p) => p.sfxPlan)], [true, [["ざっ"], [], [], []]], "the planner's sound effects wait as hints until the pictures are drawn (V6.11)");
const placedAtOnce = P.normalizeProject({ pages: [[{ summary: "a", lines: [], sfx: ["ざっ", " ", "쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅"] }]], settings: { sfxAfter: false } });
eq([placedAtOnce.settings.sfxAfter, placedAtOnce.pages[0][0].texts.map((t) => `${t.kind}:${t.text}:${t.ai}`), placedAtOnce.pages[0][0].sfxPlan], [false, ["sfx:ざっ:true", "sfx:쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅쾅:true"], []], "switched off, they are lettered with the plan as before");
eq([project.settings.fontDialogue, project.settings.fontSfx, project.settings.sfxLang, project.globals.mono], ["jua", "brush", "ja", true], "lettering settings load with safe defaults");
const again = P.normalizeProject(JSON.parse(JSON.stringify(project)));
eq(again.pages[0].map((p) => p.texts), project.pages[0].map((p) => p.texts), "saving and loading keeps lettering exactly");
eq(P.emptyPanel().texts, [], "new panels start without lettering");
const page = [P.emptyPanel(), P.emptyPanel()];
page[0].texts = T.fromPlan([{ speaker: 1, text: "따라와", tone: "speech" }], []);
const lay1 = L.doujin(page, {}, { seed: 1 }), lay2 = L.doujin(page, {}, { seed: 1, variant: 1 });
T.autoPlace(page[0].texts, L.geometry(lay1, {}).boxes[0], {});
const g1 = T.layout(page[0].texts[0], L.geometry(lay1, {}).boxes[0]), g2 = T.layout(page[0].texts[0], L.geometry(lay2, {}).boxes[0]), b2 = L.geometry(lay2, {}).boxes[0];
ok((g1.cx !== g2.cx || g1.cy !== g2.cy) && g2.cx > b2.x && g2.cx < b2.x + b2.w && g2.cy > b2.y && g2.cy < b2.y + b2.h, "lettering follows its panel when the page is laid out again");

// ---- V6.7: balloon styles, line colour, black balloons, lettering without a balloon
eq(Object.keys(T.STYLES), ["manga", "pen", "plain", "classic"], "four styles; the old look stays available");
eq([T.styleOf(null), T.styleOf({ style: "nope" }), T.styleOf({ style: "pen" })], ["classic", "classic", "pen"], "without a style the library draws the old look (older callers see no change)");
const talk = T.newItem("speech", "저기, 이제 돌아가자~", { id: "talk", x: 0.5, y: 0.5, tailAngle: 1.9, placed: true });
const oldGeo = T.layout(talk, box), mangaGeo = T.layout(talk, box, undefined, { style: "manga" }), penGeo = T.layout(talk, box, undefined, { style: "pen" }), plainGeo = T.layout(talk, box, undefined, { style: "plain" });
eq(JSON.stringify(T.layout(talk, box, undefined, { style: "classic" })), JSON.stringify(oldGeo), "classic style is exactly the old drawing");
ok(mangaGeo.hw * mangaGeo.hh < oldGeo.hw * oldGeo.hh * 0.62 && mangaGeo.hh < mangaGeo.hw, `new styles hug the text instead of forcing a tall oval (${Math.round(oldGeo.hw)}×${Math.round(oldGeo.hh)} → ${Math.round(mangaGeo.hw)}×${Math.round(mangaGeo.hh)})`);
ok(mangaGeo.sw < oldGeo.sw * 0.7 && penGeo.sw < oldGeo.sw && plainGeo.sw === 0, "thinner lines; none at all in the plain style");
// every corner of the text block stays inside the body, for short and long text, in every new style
const numbers = (d) => d.match(/-?\d+(\.\d+)?/g).map(Number);
const pointsOf = (d) => { const n = numbers(d.split("Q")[0]), out = [[n[0], n[1]]]; for (let i = 2; i + 5 < n.length; i += 6) out.push([n[i + 4], n[i + 5]]); return out; };
const inside = (pts, x, y) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) if (pts[i][1] > y !== pts[j][1] > y && x < ((pts[j][0] - pts[i][0]) * (y - pts[i][1])) / (pts[j][1] - pts[i][1]) + pts[i][0]) c = !c; return c; };
for (const style of ["manga", "pen", "plain"])
  for (const text of ["어?", "저기, 이제 돌아가자~", "무, 물론이지 하지만 노크하고 나면 상대방 대답을 듣고 열어 줄래?", "한 줄로 길게 쓴 대사입니다"]) {
    const it = T.newItem("speech", text, { id: "fit" + style + text.length, tailAngle: 2.2, placed: true });
    if (text.startsWith("한 줄")) it.text = text; // one long line: the wide case
    const g = T.layout(it, box, undefined, { style }), pts = pointsOf(g.outline[0]), font = T.cssFont(T.presets().dialogue, it.size);
    const halfW = Math.max(...it.text.split("\n").map((l) => T.roughWidth(l, font))) / 2, top = Math.min(...g.lines.map((l) => l.y)) - it.size * 0.8, bottom = Math.max(...g.lines.map((l) => l.y)) + it.size * 0.12;
    ok([[-halfW, top], [halfW, top], [-halfW, bottom], [halfW, bottom]].every(([x, y]) => inside(pts, x, y)), `${style}: "${text.slice(0, 8)}…" fits inside its balloon`);
    ok(/Q[^Q]+Q[^Q]+Z$/.test(g.outline[0]) && g.tail && Math.hypot(...g.tail) > Math.hypot(...g.rimAt(it.tailAngle)), `${style}: the tail is two curves meeting at a tip outside the body`);
  }
// the tail: narrow where it leaves the body, and its edges never cross however long it gets
for (const style of ["manga", "pen", "plain"])
  for (const k of [0.5, 1, 2.5, 6]) {
    const it = T.newItem("speech", "저기, 이제 돌아가자~", { id: "tail" + style, tailAngle: 0.9, placed: true });
    it.tailLen = it.size * k;
    const g = T.layout(it, box, undefined, { style }), n = numbers(g.outline[0].split("Q").slice(1).join(" ")), pts = pointsOf(g.outline[0]);
    const to = pts.at(-1), from = pts[0], tip = [n[2], n[3]], c1 = [n[0], n[1]], c2 = [n[4], n[5]];
    const baseWidth = Math.hypot(to[0] - from[0], to[1] - from[1]), q = (a, c, b, t) => [(1 - t) ** 2 * a[0] + 2 * t * (1 - t) * c[0] + t * t * b[0], (1 - t) ** 2 * a[1] + 2 * t * (1 - t) * c[1] + t * t * b[1]];
    ok(baseWidth < it.size * 0.62 && baseWidth > 2, `${style} ×${k}: tail base is ${baseWidth.toFixed(1)} wide (the old wedge was ${(it.size * 0.84).toFixed(0)})`);
    // side of each edge relative to the tail's centre line stays the same from base to tip
    const axis = [tip[0] - (to[0] + from[0]) / 2, tip[1] - (to[1] + from[1]) / 2], side = (pt) => Math.sign(axis[0] * (pt[1] - tip[1]) - axis[1] * (pt[0] - tip[0]));
    const gaps = [0.2, 0.4, 0.6, 0.8].map((t) => { const a = q(to, c1, tip, t), b = q(tip, c2, from, 1 - t); return (a[0] - b[0]) * -axis[1] + (a[1] - b[1]) * axis[0]; });
    ok(gaps.every((v) => Math.sign(v) === Math.sign(gaps[0]) && Math.abs(v) > 0.01), `${style} ×${k}: the two edges of the tail do not cross`);
  }
ok(penGeo.inside && penGeo.inside[0] !== penGeo.outline[0] && !mangaGeo.inside, "pen style paints a slightly different inside, so the line swells and thins");
eq(JSON.stringify(T.layout(talk, box, undefined, { style: "pen" })), JSON.stringify(penGeo), "the unevenness is the same every time a balloon is drawn (it follows the item, not chance)");
ok(T.layout({ ...talk, id: "other" }, box, undefined, { style: "pen" }).outline[0] !== penGeo.outline[0], "and differs from balloon to balloon");
// line colour
eq([mangaGeo.ink, T.layout(talk, box, undefined, { style: "manga", ink: "#1a2b6c" }).ink, T.layout(talk, box, undefined, { style: "manga", ink: "red;" }).ink, T.INK_PRESETS.black, T.INK_PRESETS.grey], [T.INK, "#1a2b6c", T.INK, T.INK, "#56565e"], "line colour: black by default, any six-digit colour, nothing else");
const navy = T.svgGroup([T.layout(talk, box, undefined, { style: "manga", ink: "#1a2b6c" })], 0);
ok(navy.includes('stroke="#1a2b6c" stroke-width="3.6"') && navy.includes(`fill="${T.PAPER}"`) && navy.includes(`fill="${T.INK}"`), "the colour goes to the outline; the words stay black on white");
ok(!T.svgGroup([plainGeo], 0).includes("stroke-width") && T.svgGroup([plainGeo], 0).includes(`<path d="${plainGeo.outline[0]}" fill="${T.PAPER}"/>`), "plain style: a white shape and no line");
// shout and thought in the new styles
const yell = T.newItem("shout", "아프잖아!!", { id: "yell", tailAngle: 2.6, placed: true });
const yellGeo = T.layout(yell, box, undefined, { style: "manga" }), spikes = (yellGeo.outline[0].match(/Q/g) || []).length;
ok(spikes >= 9 && spikes < (T.layout(yell, box).outline[0].match(/L/g) || []).length / 2 && yellGeo.tail, `shout: ${spikes} points joined by curves, fewer and calmer than the old zigzag`);
const cloud = T.layout(T.newItem("thought", "뭔가 이상한 기분...", { id: "cloud", placed: true }), box, undefined, { style: "manga" });
ok(cloud.outline.length === 4 && cloud.hw < T.layout(T.newItem("thought", "뭔가 이상한 기분...", { id: "cloud", placed: true }), box).hw, "thought: still a cloud with its trail of circles, only smaller");
// the black balloon
const mind = T.newItem("inner", "잘못하면 앞으로 쓰러지겠어", { id: "mind", speaker: 2 });
ok(T.isBalloon(mind) && mind.tail && mind.text.includes("\n") && mind.size === T.DEFAULT_SIZE.inner && T.TAILED.includes("inner"), "black balloon: a balloon with wrapped text and a tail");
for (const look of [null, { style: "manga" }, { style: "plain", ink: "#1a2b6c" }]) {
  const g = T.layout({ ...mind, placed: true }, box, undefined, look), svg = T.svgGroup([g], 0);
  ok(g.paper === g.ink && g.paper !== T.PAPER && g.text.fill === T.PAPER && g.outline.length === 3 && svg.includes(`fill="${g.paper}"`) && svg.includes(`fill="${T.PAPER}"`), `black balloon in ${look?.style || "the old"} style: dark shape, white words, two dots for a tail`);
}
ok(T.layout({ ...mind, tail: false, placed: true }, box, undefined, { style: "manga" }).outline.length === 1, "without a tail the dots are gone");
// lettering without a balloon
const cap = T.newItem("caption", "어제 이상한 기분이 들었는데...", { id: "cap", color: "#C81E1E" });
ok(!T.isBalloon(cap) && !cap.tail && cap.text.includes("\n") && cap.color === "#c81e1e" && T.KINDS.includes("caption"), "caption: wrapped like dialogue, no balloon, no tail, its own colour");
const capGeo = T.layout({ ...cap, placed: true }, box, undefined, { style: "manga" }), capSvg = T.svgGroup([capGeo], 0);
eq([capGeo.outline.length, capGeo.text.fill, capGeo.text.halo, capGeo.sw], [0, "#c81e1e", T.PAPER, 0], "caption: coloured words with a white edge and no shape");
ok(capSvg.includes('fill="transparent"') && capSvg.includes(`stroke="${T.PAPER}"`) && capSvg.includes('fill="#c81e1e"'), "caption markup: a hit area, the halo, then the words");
eq([T.layout({ ...cap, color: "#ffe680", placed: true }, box).text.halo, T.layout(T.normalizeItem({ ...cap, color: "" }), box).text.fill, T.normalizeItem({ ...cap, color: "javascript:1" }).color, "color" in T.normalizeItem({ kind: "sfx", color: "#ff0000" }), "color" in T.normalizeItem({ kind: "speech" })], [T.INK, T.INK, "", false, false], "light words get a dark edge; no colour means black; bad colours are dropped; effects have no colour, a balloon only when given one");
// placement by rule
const script = [T.newItem("speech", "이거, 받아."), T.newItem("caption", "그날 저녁이었다."), T.newItem("inner", "왜 지금 주는 거지?"), T.newItem("sfx", "쾅")];
T.autoPlace(script, box, { fonts: { style: "manga" } });
ok(script.every((i) => i.placed) && script[1].y < 0.2 && script[1].rot === 0 && script[1].size === T.DEFAULT_SIZE.caption && script[3].rot !== 0, "rule placement: a caption sits where narration sits and is not treated as a sound effect");
eq([script[0].tailLen, script[2].tailLen], [script[0].size * 0.75, script[2].size * 0.75], "new styles start with a shorter tail");
const oldScript = [T.newItem("speech", "이거, 받아.")];
T.autoPlace(oldScript, box, {});
eq(oldScript[0].tailLen, oldScript[0].size * 0.95, "the old style keeps its tail length");
// aiming the tail at a point
for (const style of ["classic", "manga", "pen"]) {
  const it = T.newItem("speech", "저기, 이제 돌아가자~", { id: "aim" + style, placed: true });
  for (const [tx, ty] of [[470, 650], [200, 430], [350, 720], [500, 380]]) {
    const before = T.layout(it, box, undefined, { style });
    T.aimTail(it, before, tx, ty);
    const g = T.layout(it, box, undefined, { style }), miss = Math.hypot(g.cx + g.tail[0] - tx, g.cy + g.tail[1] - ty);
    ok(miss < 2.5, `${style}: an aimed tail ends on its target (${miss.toFixed(2)} off)`);
  }
}
// planner lines → kinds, by the project's choice
eq(T.fromPlan([{ speaker: 1, text: "음", tone: "thought" }, { speaker: 0, text: "다음 날", tone: "narration" }, { speaker: 1, text: "가자", tone: "speech" }], []).map((i) => i.kind), ["thought", "narration", "speech"], "planner lines keep their usual shapes by default");
eq(T.fromPlan([{ speaker: 1, text: "음", tone: "thought" }, { speaker: 0, text: "다음 날", tone: "narration" }, { speaker: 1, text: "가자", tone: "shout" }], [], { thought: "inner", narration: "caption" }).map((i) => i.kind), ["inner", "caption", "shout"], "or become black balloons and captions when the project says so");
// project model
const styled = P.normalizeProject({ pages: [[{ summary: "a", lines: [{ speaker: 1, text: "흠", tone: "thought" }, { speaker: 0, text: "그날 밤", tone: "narration" }] }]], settings: { balloonStyle: "pen", balloonInk: "#1A2B6C", thoughtKind: "inner", narrationKind: "caption" } });
eq([styled.settings.balloonStyle, styled.settings.balloonInk, styled.pages[0][0].texts.map((t) => t.kind)], ["pen", "#1a2b6c", ["inner", "caption"]], "the project keeps its style, colour and kinds, and uses them for a fresh plan");
const before67 = P.normalizeProject({ pages: [[{ summary: "a", texts: [{ id: "keep1", kind: "speech", text: "그대로", x: 0.31, y: 0.42, size: 26, tailAngle: 2.2, tailLen: 40, manual: true }, { id: "keep2", kind: "sfx", text: "쾅", x: 0.6, y: 0.7, rot: 12 }] }]], settings: { balloonStyle: "bogus", balloonInk: "url(x)" } });
eq([before67.settings.balloonStyle, before67.settings.balloonInk, before67.settings.thoughtKind, before67.settings.narrationKind], ["manga", T.INK, "auto", "narration"], "projects from before V6.7 open in the new default style with safe values");
eq(before67.pages[0][0].texts.map((t) => [t.id, t.kind, t.text, t.x, t.y, t.size, t.tailAngle, t.tailLen, t.manual, "color" in t]), [["keep1", "speech", "그대로", 0.31, 0.42, 26, 2.2, 40, true, false], ["keep2", "sfx", "쾅", 0.6, 0.7, 36, Math.PI / 2, 36, false, false]], "and their lettering is untouched: same places, sizes and tails");
const capProject = P.normalizeProject({ pages: [[{ summary: "a", texts: [{ kind: "caption", text: "빨간 글자", color: "#c81e1e", rot: -6 }, { kind: "inner", text: "속마음", tailLen: 30 }] }]] });
eq(P.normalizeProject(JSON.parse(JSON.stringify(capProject))).pages[0][0].texts, capProject.pages[0][0].texts, "captions and black balloons survive saving and loading");
// canvas drawing uses the same colours as the SVG
const paint = [];
const ctx2 = new Proxy({}, { get: (t, k) => (k in t ? t[k] : (...a) => paint.push([k, t.strokeStyle, t.fillStyle, t.lineWidth])), set: (t, k, v) => ((t[k] = v), true) });
T.drawGroup(ctx2, [T.layout(talk, box, undefined, { style: "pen", ink: "#1a2b6c" }), T.layout({ ...mind, placed: true }, box, undefined, { style: "pen" }), plainGeo, capGeo], FakePath);
const strokes = paint.filter((v) => v[0] === "stroke"), fills = paint.filter((v) => v[0] === "fill");
ok(strokes.some((v) => v[1] === "#1a2b6c" && v[3] === 4.4) && strokes.length === 1 + 3 && fills.some((v) => v[2] === T.PAPER) && fills.filter((v) => v[2] !== T.PAPER).length === 3, "canvas: the same line colour and width, no line for the plain balloon, dark fill for the black one");
ok(paint.filter((v) => v[0] === "strokeText").length === capGeo.lines.length && paint.some((v) => v[0] === "fillText" && v[2] === "#c81e1e") && paint.some((v) => v[0] === "fillText" && v[2] === T.PAPER), "canvas: caption halo and colour, white words in the black balloon");
// ---- V6.9 effect marks and effects lettered by an AI
eq(Object.keys(T.SYMBOLS), ["shake", "sweat", "surprise", "note", "anger", "sparkle", "heart", "gloom", "motion", "impact"], "ten effect marks, the four old ones first");
for (const symbol of Object.keys(T.SYMBOLS))
  for (const tone of ["dark", "light"]) {
    const geo = T.layout(T.normalizeItem({ kind: "symbol", symbol, size: 80, tone, x: 0.5, y: 0.5 }), box);
    ok(geo.shapes.length >= 1 && geo.shapes.every((s) => /^M[-\d.]+ [-\d.]+/.test(s.d) && !/NaN|undefined/.test(s.d) && s.stroke && s.halo && s.haloW > 0) && geo.hw > 0, `mark ${symbol} (${tone}) draws real paths with an edge`);
  }
const shiver = T.layout(T.normalizeItem({ kind: "symbol", symbol: "anger", size: 80 }), box), shiverLight = T.layout(T.normalizeItem({ kind: "symbol", symbol: "anger", size: 80, tone: "light" }), box);
ok(shiver.shapes[0].stroke === T.INK && shiverLight.shapes[0].stroke === T.PAPER, "marks follow the lettering colour like the old ones");
eq([T.normalizeItem({ kind: "sfx", text: "쾅", ai: true }).ai, T.normalizeItem({ kind: "symbol", symbol: "heart", ai: true }).ai, "ai" in T.normalizeItem({ kind: "speech", text: "x", ai: true }), "ai" in T.normalizeItem({ kind: "sfx", text: "쾅", ai: "yes" }), T.normalizeItem({ kind: "symbol", symbol: "dance" }).symbol],
  [true, true, false, false, "shake"], "only sound effects and marks carry the AI mark, and only when it is true; unknown marks become a shiver");
const fromPlanner = T.fromPlan([{ speaker: 1, text: "가자", tone: "speech" }], ["쾅"]);
ok(!("ai" in fromPlanner[0]) && fromPlanner[1].kind === "sfx" && fromPlanner[1].ai === true, "the planner's sound effects are marked as lettered by an AI; its dialogue is not");

// ---- V6.15: bodies and colours of a balloon's own, and what the planner's tones become ----
{
  const box15 = { x: 0, y: 0, w: 500, h: 500 };
  eq(Object.keys(T.SHAPES), ["round", "soft", "tall", "wavy", "cloud", "spiky", "angular", "flash"], "the bodies a balloon can be given");
  for (const shape of Object.keys(T.SHAPES))
    for (const kind of T.SHAPED)
      for (const style of ["manga", "pen", "plain", "classic"]) {
        const g = T.layout(T.newItem(kind, "안녕하세요 반가워요", { shape, placed: true }), box15, undefined, { style });
        ok(g.outline.length >= 1 && g.outline.every((d) => /^M[-\d.]/.test(d) && !/NaN|undefined|Infinity/.test(d)) && g.hw > 0 && g.hh > 0, `${shape} ${kind} in ${style}: a drawable body`);
      }
  const plain15 = T.newItem("speech", "난 좀 늙은 게 좋은데", { id: "v15", placed: true }),
    geo = (extra, fonts = { style: "manga" }) => T.layout(T.normalizeItem({ ...plain15, ...extra }), box15, undefined, fonts);
  ok(!("shape" in plain15) && !("fill" in plain15) && !("line" in plain15) && !("color" in plain15), "a new balloon has no body or colour of its own");
  eq([T.normalizeItem({ ...plain15, shape: "star" }).shape, T.normalizeItem({ ...plain15, kind: "narration", shape: "soft" }).shape, T.normalizeItem({ ...plain15, kind: "sfx", shape: "soft", fill: "#ff0000" }).fill, T.normalizeItem({ ...plain15, fill: "RED" }).fill, T.normalizeItem({ ...plain15, fill: "#FFE1EA" }).fill], [undefined, undefined, undefined, undefined, "#ffe1ea"], "unknown bodies and bad colours are dropped; a caption box has no body; effects have neither");
  ok(geo({ shape: "tall" }).hh > geo({}).hh * 1.2 && geo({ shape: "tall" }).hh > geo({ shape: "tall" }).hw * 1.3, "tall: a standing oval");
  ok(geo({ shape: "flash" }).sw === 0 && geo({ shape: "flash" }).tail === null && geo({ shape: "flash" }).outline[0].split("L").length > 50, "flash: many rays, no line, no tail");
  ok(geo({ shape: "angular" }).outline[0].split("L").length >= 14 && !geo({ shape: "angular" }).outline[0].includes("Q"), "angular: straight edges");
  ok(geo({ shape: "wavy" }).outline[0].length > geo({}).outline[0].length * 1.5, "wavy: a finer edge than the plain oval");
  ok(geo({ shape: "soft" }, { style: "classic" }).sw === T.STYLES.classic.sw && geo({ shape: "soft" }, { style: "classic" }).rimAt, "a chosen body is drawn in the old style too, with its line width");
  eq(geo({}, { style: "classic" }).outline, T.layout(plain15, box15, undefined, { style: "classic" }).outline, "no body chosen: the old style is drawn as before");
  // colours
  const pink = geo({ fill: "#ffe1ea", line: "#e0557c" }), black = geo({ fill: "#17171d", line: "#17171d" }), pop = geo({ line: "#2ea7e8", color: "#f08a1c" });
  eq([pink.paper, pink.ink, pink.text.fill], ["#ffe1ea", "#e0557c", T.INK], "a light balloon keeps dark words");
  eq([black.paper, black.text.fill], ["#17171d", T.PAPER], "a dark balloon gets white words");
  eq([pop.paper, pop.ink, pop.text.fill], [T.PAPER, "#2ea7e8", "#f08a1c"], "line and words can be coloured on a white balloon");
  ok(geo({ line: "#2ea7e8" }, { style: "plain" }).sw > 0 && geo({}, { style: "plain" }).sw === 0, "a coloured line shows even in the style without lines");
  const svg15 = T.svgGroup([pink], 0);
  ok(svg15.includes('stroke="#e0557c"') && svg15.includes('fill="#ffe1ea"'), "the colours reach the markup");
  const darkCloud = T.layout(T.newItem("inner", "들키면 끝이야", { shape: "cloud", placed: true }), box15, undefined, { style: "manga" }), darkSoft = T.layout(T.newItem("inner", "들키면 끝이야", { shape: "soft", placed: true }), box15, undefined, { style: "manga" });
  eq([darkCloud.paper, darkCloud.text.fill, darkSoft.paper, darkSoft.text.fill], ["#17171d", T.PAPER, "#17171d", T.PAPER], "a black balloon stays black with any body");
  ok(darkSoft.outline.length === 3 && T.layout(T.newItem("thought", "흠", { shape: "soft", placed: true }), box15, undefined, { style: "manga" }).outline.length === 3, "thoughts keep their trail of dots with any body");
  // the planner's tones
  const said = [{ speaker: 1, text: "뭐라고?!", tone: "shout" }, { speaker: 2, text: "저기...", tone: "whisper" }, { speaker: 1, text: "들키면 끝이야", tone: "inner" }, { speaker: 2, text: "괜찮아 보이는데", tone: "thought" }];
  const kindsOf = (kinds) => T.fromPlan(said, [], kinds).map((i) => `${i.kind}${i.shape ? ":" + i.shape : ""}`);
  eq(kindsOf(null), ["shout", "speech", "thought", "thought"], "no choice given: thoughts are clouds, a whisper is speech, bodies as usual");
  eq(kindsOf({ thought: "auto", variety: true }), ["shout:flash", "speech:wavy", "inner", "thought"], "auto: the heavy thought is black; variety: a surprised shout flashes, a whisper wavers");
  eq(kindsOf({ thought: "inner" }), ["shout", "speech", "inner", "inner"], "all thoughts black when the project says so");
  eq(kindsOf({ thought: "thought", variety: false }), ["shout", "speech", "thought", "thought"], "all thoughts clouds when the project says so");
  eq([T.varietyShape("shout", "안 돼!"), T.varietyShape("speech", "그래", 2), T.varietyShape("speech", "그래", 1), T.varietyShape("speech", "...", 2), T.varietyShape("thought", "흠", 2), T.varietyShape("speech", "그래", 0)], ["angular", "soft", "", "", "", ""], "variety: a short shout is angular, every second speaker gets a rounded box, nothing else changes");
  // old projects
  eq([P.normalizeProject({ pages: [[{ summary: "a" }]], settings: { thoughtKind: "thought" } }).settings.thoughtKind, P.normalizeProject({ pages: [[{ summary: "a" }]], settings: { thoughtKind: "thought", letteringV: 2 } }).settings.thoughtKind, P.normalizeProject({ pages: [[{ summary: "a" }]], settings: { thoughtKind: "inner" } }).settings.thoughtKind, P.normalizeProject({ pages: [[{ summary: "a" }]], settings: { balloonVariety: false } }).settings.balloonVariety, P.normalizeProject({ pages: [[{ summary: "a" }]] }).settings.balloonVariety], ["auto", "thought", "inner", false, true], "an older project moves from the untouched cloud to auto once; black and a later choice stay");
  const kept = P.normalizeProject({ pages: [[{ summary: "a", texts: [{ id: "k1", kind: "speech", text: "안녕", shape: "soft", fill: "#ffe1ea", line: "#e0557c", color: "#112233" }] }]] }).pages[0][0].texts[0];
  eq([kept.shape, kept.fill, kept.line, kept.color], ["soft", "#ffe1ea", "#e0557c", "#112233"], "a balloon's body and colours are saved with the project");
}
console.log(`PASS: ${checks} lettering assertions (wrapping, shapes, placement, drawing, project model, styles, effect marks).`);
