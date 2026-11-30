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
eq(project.pages[0].map((p) => p.texts.map((t) => `${t.kind}:${t.text}:${t.placed}`)), [["speech:새 형식:false", "sfx:ざっ:false"], ["speech:옛 메모:false"], ["sfx:쾅:true"], []], "planner output, old memos and saved lettering all load");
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
console.log(`PASS: ${checks} lettering assertions (wrapping, shapes, placement, drawing, project model).`);
