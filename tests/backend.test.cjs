/* Unit tests for backend.js: prompts, plan parsing, NovelAI request shape, ZIP decoding, key storage.
   Network calls are replaced by a fake fetch; no real key or service is used. */
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const B = require("../backend.js");
let checks = 0;
const ok = (v, m) => (checks++, assert.ok(v, m));
const eq = (a, b, m) => (checks++, assert.deepEqual(a, b, m));
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), size: () => m.size }; };
const response = (status, body, type = "application/json") => ({ ok: status >= 200 && status < 300, status, headers: { get: () => type },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)), json: async () => (typeof body === "string" ? JSON.parse(body) : body),
  arrayBuffer: async () => (body instanceof Uint8Array ? body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) : new TextEncoder().encode(JSON.stringify(body)).buffer) });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
function zipOf(name, data) { // minimal single-file ZIP (deflate), enough for the decoder
  const crc = zlib.crc32(data), packed = zlib.deflateRawSync(data), n = Buffer.from(name);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10); central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + packed.length, 16);
  return new Uint8Array(Buffer.concat([local, n, packed, central, n, end]));
}
(async () => {
  // ---- keys: stay on the device, can be session-only, can be wiped
  let store = memoryStorage();
  B.configure({ storage: store, reset: true });
  eq(B.keys.status(), { gemini: false, novelai: false, model: "", grok: false, grokModel: "", planner: "gemini", writer: "novelai", writerGrok: "", writerNai: "" }, "empty at first");
  B.keys.set({ gemini: " g-key ", novelai: "Bearer n-token", geminiModel: "" });
  eq([B.keys.get("gemini"), B.keys.get("novelai")], ["g-key", "n-token"], "trimmed, Bearer prefix removed");
  ok(store.getItem("manga-studio-keys-v1").includes("n-token"), "remembered when asked");
  B.keys.set({ gemini: "" });
  eq(B.keys.get("gemini"), "g-key", "an empty field keeps the existing key");
  B.keys.set({ novelai: "session-only" }, false);
  ok(!store.getItem("manga-studio-keys-v1").includes("session-only") && !store.getItem("manga-studio-keys-v1").includes("n-token"), "session-only keys are not written to storage");
  eq(B.keys.get("novelai"), "session-only", "but work for this visit");
  assert.throws(() => B.keys.set({ geminiModel: "bad model!" }), /모델 이름/); checks++;
  B.keys.clear();
  eq([B.keys.get("gemini"), store.size()], ["", 0], "clear wipes memory and storage");
  B.configure({ storage: null, reset: true });
  B.keys.set({ gemini: "mem" });
  eq(B.keys.get("gemini"), "mem", "works without any storage (private mode)");

  // ---- prompts
  const prompt = B.storyboardPrompt("이야기 본문", 3, 4, 6, "rtl", { character1: "boy", character2: "" });
  ok(prompt.includes("exactly 3 page") && prompt.includes("4 to 6 panels") && prompt.includes("<story>\n이야기 본문\n</story>"), "story and counts are in the prompt");
  ok(prompt.includes("KEEP TAGS SHORT") && prompt.includes("at most ONE panel") && !/layout\.rows/.test(prompt), "short tags, one hero per page, no AI layout");
  ok(B.chatPlanPrompt("s", 1, 2, 3).includes('{"cast":[{"id":1,"name":"","kind":"character","look":"","outfit":""}],"scenes":[{"id":1') && B.chatPlanPrompt("s", 1, 2, 3).includes('"actors":[{"id":1,"expression":"","action":"","tags":"","states":[{"slot":"held","tags":"","status":"start"}],"side":"auto"}]'), "chat prompt shows the answer format");
  // Expression and action have their own fields, so the planner cannot leave them out, and lead the panel's tags.
  const feelingPrompt = B.storyboardPrompt("s", 1, 2, 3, "rtl", {}, {});
  ok(feelingPrompt.includes("each {id, expression, action, tags, states, side}") && feelingPrompt.includes("  - expression: the face in THIS panel") && feelingPrompt.includes("  - action: what the body does in THIS panel")
    && feelingPrompt.includes("  - tags: anything else true for THIS panel only"), "the planner is asked for each actor's expression and action");
  ok(feelingPrompt.indexOf("  - expression:") < feelingPrompt.indexOf("  - tags: anything else") && feelingPrompt.indexOf("  - tags: anything else") < feelingPrompt.indexOf("  - states:"), "before the other tags and the states");
  const felt = B.validatePlan({ cast: [{ id: 1, name: "누리", kind: "character", look: "green", outfit: "" }], scenes: [{ id: 1, name: "a", tags: "" }], pages: [{ panels: [
    { summary: "a", scene: 1, actors: [{ id: 1, expression: "sad, teary eyes", action: "running", tags: "Sad, looking back", states: [], side: "auto" }] },
    { summary: "b", scene: 1, actors: [{ id: 1, expression: "", action: "", tags: "smile", states: [], side: "auto" }] },
    { summary: "c", scene: 1, actors: [{ id: 1, tags: "waving", states: [], side: "auto" }] }] }] }).pages[0].panels.map((q) => q.actors[0].tags);
  eq(felt, ["sad, teary eyes, running, looking back", "smile", "waving"], "expression and action lead the panel's tags, without repeats; answers without them read as before");
  const castGlobals = { cast: [{ id: 1, name: "누리", look: "green lizardfolk" }, { id: 4, name: "문어", look: "" }] };
  const castPromptText = B.storyboardPrompt("s", 1, 2, 3, "rtl", castGlobals);
  ok(castPromptText.includes('Existing cast: [{"id":1,"name":"누리","kind":"character","look":"green lizardfolk","outfit":""},{"id":4,"name":"문어","kind":"character","look":"","outfit":""}]') && castPromptText.includes("Keep every existing entry exactly as given"), "the planner is given the cast and told to keep it");
  ok(/remembers NOTHING/.test(castPromptText) && /states: the actor's CONTINUING conditions/.test(castPromptText) && /keep each actor on the same side/.test(castPromptText) && /change the shot size one step at a time/.test(castPromptText) && /added to every panel of that scene/.test(castPromptText), "continuity rules: states, sides, shot sizes, scene tags");
  ok(/1\. permanent body \(cast look\)[\s\S]*2\. normal clothes \(cast outfit\)[\s\S]*3\. continuing states[\s\S]*4\. this panel only/.test(castPromptText), "the four kinds of information are named and kept apart");
  ok(/look: the PERMANENT body only/.test(castPromptText) && /No clothing, no pose, no expression/.test(castPromptText) && /NEVER put into look or outfit anything that is true only in part of the story/.test(castPromptText), "the fixed look may not hold clothes or passing features");
  ok(/status: start = begins in this panel\. keep = began earlier[\s\S]*change = the same slot gets new tags[\s\S]*end = it stops being true in THIS panel/.test(castPromptText) && /decide for each: keep, change or end/.test(castPromptText), "states have a start, a keep, a change and an end");
  ok(/slot: outfit = a COMPLETE change of clothes: the full outfit worn now; it replaces the cast outfit/.test(castPromptText), "a change of clothes replaces the default outfit");
  ok(/added = something put on in addition to the current clothes[^.]*: the rest of the clothes stay as they are\. removed = pieces of the current clothes that were taken off/.test(castPromptText) && /When only part of something changes, change only that part/.test(castPromptText), "putting on or taking off one piece keeps the rest");
  ok(/what someone wears \(outfit, added, removed\) and the condition of their body go with them and continue until you end them/.test(castPromptText) && /Things held, facial conditions and postures belong to the moment/.test(castPromptText), "a change of scene does not reset clothes and body conditions");
  ok(/KEEP TAGS SHORT, BUT COMPLETE/.test(castPromptText) && /Short never means leaving out something the story shows/.test(castPromptText) && !/at most 2 tags per field/.test(castPromptText) && !/one action and one expression/.test(castPromptText), "the tag limit that made V6 drop clothes and objects is gone");
  ok(/The camera decides what can be seen/.test(castPromptText), "the planner is told about visibility");
  ok(JSON.stringify(B.PLAN_SCHEMA.propertyOrdering) === '["cast","scenes","pages"]' && JSON.stringify(B.PLAN_SCHEMA).includes('"actors"') && !JSON.stringify(B.PLAN_SCHEMA).includes("character1"), "schema: cast and scenes come before pages; actors replace the two fixed characters");
  ok(JSON.stringify(B.PLAN_SCHEMA).includes('"lines"') && JSON.stringify(B.PLAN_SCHEMA).includes('"sfx"') && !JSON.stringify(B.PLAN_SCHEMA).includes("layout"), "schema has lines and sfx, no layout");
  ok(B.storyboardPrompt("s", 1, 2, 3, "rtl", {}, { sfxLang: "ko" }).includes("Korean hangul, e.g.") && B.storyboardPrompt("s", 1, 2, 3, "rtl", {}, { sfxLang: "ja" }).includes("Japanese kana as in untranslated manga"), "sound-effect language follows the setting");
  ok(B.storyboardPrompt("s", 1, 2, 3).includes("Japanese kana for physical sounds"), "mixed sound effects by default");

  // ---- pasted answers
  const good = { pages: [{ panels: [{ summary: "첫 컷", importance: 9, beat: "weird", aspect: "tall", present2: false, character1: " run ",
    lines: [{ speaker: 2, text: " 안녕 ", tone: "shout" }, { speaker: 7, text: "그날 밤", tone: "odd" }, { text: "" }, "junk"], sfx: [" ざっ ", "", 5, "a".repeat(40)] }] }] };
  eq(B.parsePlanText("설명입니다\n```json\n" + JSON.stringify(good) + "\n```\n끝"), good, "code fence is unwrapped");
  eq(B.parsePlanText("앞말 " + JSON.stringify(good) + " 뒷말"), good, "bare JSON inside text is found");
  assert.throws(() => B.parsePlanText(""), /비어/); assert.throws(() => B.parsePlanText("no json here"), /JSON/); assert.throws(() => B.parsePlanText('{"pages": [ {'), /JSON/); checks += 3;
  const v = B.validatePlan(good, { pages: 2 });
  eq([v.pages[0].panels[0].importance, v.pages[0].panels[0].beat, v.pages[0].panels[0].aspect, v.pages[0].panels[0].actors, v.cast, v.scenes],
     [5, "dialogue", "tall", [{ id: 1, tags: "run", states: [], side: "auto" }], null, []], "values are clamped and cleaned; an old two-character answer becomes actors 1 and 2");
  // ---- the cast-and-scenes answer shape
  const modern = B.validatePlan({
    cast: [{ id: 1, name: " 누리 ", kind: "character", look: " green lizardfolk " }, { id: 3, name: "문어", kind: "weird", look: "octopus, red skin" }, { id: 3, name: "중복" }, { name: "낚싯대", kind: "prop", look: "fishing rod" }, "junk"],
    scenes: [{ id: 2, name: "부두", tags: "harbor, sunset", seed: 77 }, { id: 2 }, { tags: "x" }],
    pages: [{ panels: [{ summary: "컷", scene: 2, actors: [{ id: 3, tags: "looming", state: " open mouth ", side: "right" }, { id: 1, tags: "run", side: "sideways" }, { id: 3, tags: "dup" }, { id: 42, tags: "ghost" }, 5],
      lines: [{ speaker: 3, text: "크르르" }, { speaker: 42, text: "누구" }] }, { summary: "빈 컷", scene: 9, actors: [] }] }],
  });
  eq(modern.cast.map(({ outfit, ...c }) => c), [{ id: 1, name: "누리", kind: "character", look: "green lizardfolk" }, { id: 3, name: "문어", kind: "character", look: "octopus, red skin" }, { id: 4, name: "중복", kind: "character", look: "" }, { id: 5, name: "낚싯대", kind: "prop", look: "fishing rod" }], "cast ids are unique positive numbers, kinds are checked");
  eq(modern.scenes, [{ id: 2, name: "부두", tags: "harbor, sunset" }, { id: 3, name: "장면 3", tags: "" }, { id: 4, name: "장면 4", tags: "x" }, { id: 9, name: "장면 9", tags: "" }], "scenes are cleaned; the planner cannot set seeds; a scene a panel names but the list forgot is added");
  eq([modern.pages[0].panels[0].actors, modern.pages[0].panels[0].scene, modern.pages[0].panels[0].lines.map((l) => l.speaker), modern.pages[0].panels[1].actors, modern.pages[0].panels[1].scene],
     [[{ id: 1, tags: "run", states: [], side: "auto" }, { id: 3, tags: "looming", states: [{ slot: "other", tags: "open mouth" }], side: "right" }, { id: 5, tags: "", states: [], side: "auto" }], 2, [3, 0], [], 9], "actors and speakers must be cast members; actors come out in cast order");
  eq(B.mergeCast([{ id: 1, name: "누리", look: "" }, { id: 2, name: "하람", look: "mine" }], [{ id: 1, name: "Nuri", look: "green" }, { id: 2, name: "x", look: "theirs" }, { id: 7, name: "문어", look: "red" }, { id: 8, name: "하람", look: "again" }]),
     [{ id: 1, name: "누리", kind: "character", look: "green", outfit: "" }, { id: 2, name: "하람", kind: "character", look: "mine", outfit: "" }, { id: 3, name: "x", kind: "character", look: "theirs", outfit: "" }, { id: 7, name: "문어", kind: "character", look: "red", outfit: "" }],
     "merging keeps the user's names and looks, fills empty looks, finds a renumbered member by name, and gives a newcomer that reused a number a number of its own");
  // ---- matching the planner's cast with the editor's: by name first, and the user's entries are never lost or rewritten
  const mine = [{ id: 1, name: "민우", look: "boy, white hair, blue eyes", outfit: "dark jacket" }, { id: 2, name: "하람", look: "boy, black hair, green eyes", outfit: "" }, { id: 3, name: "카메라", kind: "prop", look: "old camera" }];
  let rc = B.reconcileCast(mine, []);
  eq([rc.cast.map((c) => c.id), [...rc.map]], [[1, 2, 3], [[1, 1], [2, 2], [3, 3]]], "an answer without a cast leaves the editor's cast as it is, and its numbers keep their meaning");
  rc = B.reconcileCast(mine, [{ id: 4, name: "여우", look: "red fox" }]);
  eq([rc.cast.map((c) => c.name), rc.map.get(1), rc.map.get(2), rc.map.get(4)], [["민우", "하람", "카메라", "여우"], 1, 2, 4], "an answer that lists only the newcomer does not remove anyone");
  rc = B.reconcileCast(mine, [{ id: 1, name: "민우" }, { id: 2, name: "여우", kind: "character", look: "red fox" }, { id: 3, name: "하람" }]);
  eq([rc.cast.map((c) => `${c.id}:${c.name}:${c.kind}`), rc.map.get(2), rc.map.get(3)], [["1:민우:character", "2:하람:character", "3:카메라:prop", "4:여우:character"], 4, 2],
     "a renumbering answer: the old member is found by name, the newcomer gets a free number, and nobody turns into a prop");
  ok(rc.notes.some((n) => /‘하람’: 답이 번호를 3번으로 바꿔 적었지만 이름으로 찾아서 원래 번호\(2번\)에 맞췄어/.test(n)) && rc.notes.some((n) => /‘여우’: 답이 2번을 썼지만 그 번호는 ‘하람’ 거라서 새 번호\(4번\)로 등록했어/.test(n)), "and both corrections are written down");
  rc = B.reconcileCast(mine, [{ id: 1, name: "Minwoo", kind: "character", look: "boy, white hair, blue eyes, scar", outfit: "red coat" }, { id: 9, name: "Haram", kind: "character", look: "boy, black hair, green eyes" }, { id: 8, name: " 민 우 ", look: "x" }]);
  eq(rc.cast.map((c) => [c.id, c.name, c.look, c.outfit]), [[1, "민우", "boy, white hair, blue eyes", "dark jacket"], [2, "하람", "boy, black hair, green eyes", ""], [3, "카메라", "old camera", ""], [4, "Minwoo", "boy, white hair, blue eyes, scar", "red coat"]],
     "names, looks and outfits the user wrote are never overwritten (민우 listed twice: the second listing becomes its own entry to merge by hand)");
  eq([rc.map.get(8), rc.map.get(9)], [1, 2], "the same name with other spacing, or the same look under another name and number, is the same member");
  rc = B.reconcileCast([{ id: 1, name: "캐릭터 1", look: "" }, { id: 2, name: "누리", look: "" }], [{ id: 1, name: "문어", look: "red octopus", outfit: "" }, { id: 2, name: "Nuri", look: "green lizardfolk", outfit: "brown shorts" }]);
  eq(rc.cast.map((c) => [c.name, c.look, c.outfit]), [["문어", "red octopus", ""], ["누리", "green lizardfolk", "brown shorts"]], "a blank entry may be filled in; a placeholder name takes the real name, a name the user chose stays");
  ok(rc.notes.filter((n) => /비어 있던 생김새를 컷 나누기 AI가 채웠어/.test(n)).length === 2, "filling in is reported");
  rc = B.reconcileCast([{ id: 1, name: "누리", look: "" }], [{ id: 1, name: "누리", look: "green lizardfolk", outfit: "shorts" }], { fillBlank: false });
  eq([rc.cast[0].look, rc.cast[0].outfit], ["", ""], "and filling in can be switched off");
  rc = B.reconcileCast(Array.from({ length: 12 }, (_, i) => ({ id: i + 1, name: "n" + i, look: "l" + i })), [{ id: 20, name: "넘침", look: "z" }]);
  ok(rc.cast.length === 12 && !rc.map.get(20) && rc.notes.some((n) => /꽉 차서 더하지 못했어/.test(n)), "a full cast does not grow, and says so");
  // the whole way through validatePlan: actors and speakers follow the matched numbers
  const renumbered = B.validatePlan({ cast: [{ id: 1, name: "민우" }, { id: 2, name: "여우", kind: "character", look: "red fox" }, { id: 3, name: "하람" }], scenes: [],
    pages: [{ panels: [{ summary: "a", actors: [{ id: 2, tags: "biting", states: [] }, { id: 3, tags: "smiling", states: [] }, { id: 3, tags: "dup" }, { id: 77, tags: "ghost" }], lines: [{ speaker: 3, text: "안녕" }, { speaker: 2, text: "크앙" }, { speaker: 77, text: "?" }] }] }] }, { cast: mine });
  eq([renumbered.pages[0].panels[0].actors.map((a) => `${a.id}:${a.tags}`), renumbered.pages[0].panels[0].lines.map((l) => l.speaker), renumbered.cast.map((c) => c.name)], [["2:smiling", "4:biting"], [2, 4, 0], ["민우", "하람", "카메라", "여우"]],
     "in the plan, 'smiling' stays with 하람 and 'biting' goes to the fox");
  ok(renumbered.warnings.some((w) => /목록에 없는 번호의 등장인물이 1번 나와서/.test(w)) && renumbered.notes.some((n) => n.startsWith("등장인물 ‘여우’")), "unknown numbers are dropped with a warning; the cast notes come with the plan");
  const twice = B.validatePlan({ cast: [{ id: 5, name: "Nuri", kind: "character", look: "blue fish boy" }], scenes: [], pages: [{ panels: [{ summary: "a", actors: [{ id: 5, tags: "grinning", states: [] }] }] }] },
    { cast: [{ id: 1, name: "누리", look: "small lizardfolk, green skin" }, { id: 2, name: "카메라", kind: "prop", look: "old camera" }] });
  ok(twice.cast.length === 3 && twice.warnings.some((w) => /^‘누리’와\(과\) ‘Nuri’: 앞의 등장인물은 어느 컷에도 안 나오고 뒤의 등장인물이 새로 등록됐어/.test(w)), `a possible double under another name is pointed out, not guessed: ${twice.warnings}`);
  ok(!B.validatePlan({ cast: [{ id: 5, name: "여우", look: "red fox" }], scenes: [], pages: [{ panels: [{ summary: "a", actors: [{ id: 1, tags: "x", states: [] }, { id: 5, tags: "y", states: [] }] }] }] }, { cast: [{ id: 1, name: "누리", look: "small lizardfolk" }] }).warnings.length, "a newcomer next to the existing cast is no reason for a warning");
  ok(!B.validatePlan({ cast: [{ id: 5, name: "여우", look: "red fox" }], scenes: [], pages: [{ panels: [{ summary: "a", actors: [{ id: 5, tags: "y", states: [] }] }] }] }, { cast: [{ id: 1, name: "누리", look: "small lizardfolk" }] }).warnings.length, "nor is a newcomer with a clearly different name, even when the old cast sits this story out");
  const untouched = B.validatePlan({ cast: [], scenes: [], pages: [{ panels: [{ summary: "a", actors: [{ id: 1, tags: "run", states: [] }, { id: 2, tags: "wave", states: [] }] }] }] }, { cast: mine });
  eq([untouched.pages[0].panels[0].actors.map((a) => a.id), untouched.cast.length], [[1, 2], 3], "an empty cast in the answer does not empty the panels");
  eq(B.mergeCast([{ id: 1, name: "누리", look: "male, solo male" }, { id: 2, name: "빈칸" }], [{ id: 1, look: "x", outfit: "blue scarf" }, { id: 2, look: "fox", outfit: "sailor hat" }]).map((c) => [c.look, c.outfit]),
     [["male, solo male", ""], ["fox", "sailor hat"]], "an outfit is only suggested for a blank entry; a look the user wrote keeps its empty outfit");
  eq(B.normalizeCast(Array.from({ length: 30 }, (_, i) => ({ id: i + 1 }))).length, 12, "the cast is capped");
  eq(v.pages[0].panels[0].lines, [{ speaker: 2, text: "안녕", tone: "shout" }, { speaker: 0, text: "그날 밤", tone: "speech" }], "spoken lines are cleaned");
  eq(v.pages[0].panels[0].sfx, ["ざっ", "a".repeat(16)], "sound effects are cleaned and capped");
  eq(B.validatePlan({ pages: [{ panels: [{ summary: "x", dialogue: "옛 형식" }] }] }).pages[0].panels[0].lines, [{ speaker: 1, text: "옛 형식", tone: "speech" }], "old single-dialogue answers still work");
  ok(v.warnings.length === 1, "page-count mismatch is a warning, not a failure");
  ok(B.validatePlan({ pages: [{ panels: Array.from({ length: 11 }, () => ({ summary: "x" })) }] }).pages[0].panels.length === 8, "pages are capped at 8 panels");
  for (const bad of [{}, { pages: [] }, { pages: [{ panels: [] }] }, { pages: [{ panels: [{ nope: 1 }] }] }, { pages: Array.from({ length: 21 }, () => ({ panels: [{ summary: "x" }] })) }])
    { assert.throws(() => B.validatePlan(bad)); checks++; }

  // ---- answers that bend the format a little are still read
  const s3 = (o) => B.validatePlan(o).pages.map((p) => p.panels.map((c) => c.summary));
  eq(s3({ pages: [{ cuts: [{ summary: "a" }, { description: "b" }] }] }), [["a", "b"]], "'cuts' and 'description' are understood");
  eq(s3({ 페이지: [{ 컷: [{ 장면: "가" }, { 내용: "나" }] }] }), [["가", "나"]], "Korean key names are understood");
  eq(s3({ panels: [{ summary: "one page" }] }), [["one page"]], "a bare panel list is one page");
  eq(s3([{ summary: "x", lines: [{ speaker: 1, text: "hi" }], sfx: ["쾅"], tags: ["t"] }, { summary: "y" }]), [["x", "y"]], "a top-level list of panels is one page (lines/sfx are not mistaken for panels)");
  eq(s3([[{ summary: "p1" }], [{ summary: "p2" }]]), [["p1"], ["p2"]], "a list of panel lists is a list of pages");
  eq(s3({ pages: [{ page: 1, panels: ["문장 하나", "문장 둘"] }] }), [["문장 하나", "문장 둘"]], "panels given as plain sentences become summaries");
  eq(s3({ pages: [{ scenes_here: [{ summary: "q" }] }] }), [["q"]], "an unknown list name holding panels is used");
  const gap = B.validatePlan({ pages: [{ panels: [] }, { panels: [{ summary: "b" }] }, { panels: [{ nope: 1 }] }, { panels: [{ summary: "d" }] }] }, { pages: 4 });
  eq([gap.pages.map((p) => p.panels[0].summary), gap.warnings.some((w) => w.startsWith("1, 3페이지는 컷이 비어 있어서 뺐어"))], [["b", "d"], true], "empty pages are dropped with a warning instead of failing everything");
  const none = (() => { try { B.validatePlan({ pages: [{ panels: [] }, { panels: [] }] }); } catch (e) { return e; } })();
  ok(none.kind === "empty" && /컷이 하나도 없어/.test(none.message), "no panels at all is a clear error");

  // ---- Gemini model choice
  const ranked = ["gemini-4.0-flash-preview", "gemini-3.6-flash-lite", "gemini-3.6-flash", "gemini-2.5-pro", "gemini-3.6-flash-001", "text-embedding-004", "gemini-3.6-flash-image", "gemini-3.6-pro"].sort((a, b) => B.rankGeminiModel(b) - B.rankGeminiModel(a));
  eq(ranked.slice(0, 3), ["gemini-3.6-flash", "gemini-3.6-flash-001", "gemini-3.6-flash-lite"], "stable flash first");
  eq(ranked.slice(-3), ["gemini-4.0-flash-preview", "text-embedding-004", "gemini-3.6-flash-image"].sort((a, b) => B.rankGeminiModel(b) - B.rankGeminiModel(a)), "previews and non-text models last");

  // ---- NovelAI request
  const globals = { base: "beach, ocean", character1: "male, solo male", character2: "girl", negative: "text", model: "nai-diffusion-5-full", width: 832, height: 1216, steps: 23, scale: 7, seed: 42, furry: true, quality: true, ucPreset: "heavy" };
  const panel = { character1: "sitting, smug", character2: "waving", present2: false, setting: "sunset", camera: "from side" };
  let p = B.buildNovelAIPayload({ globals, panel });
  eq([p.model, p.action, p.input], ["nai-diffusion-5-full", "generate", "fur dataset, beach, ocean, from side, sunset, very aesthetic, masterpiece, no text"], "furry prefix + scene + quality tags");
  eq(p.parameters.v4_prompt.caption.char_captions.map((c) => c.char_caption), ["male, solo male, {{sitting}}, {{smug}}"], "absent character is dropped");
  eq([p.parameters.seed, p.parameters.params_version, p.parameters.image_format, p.parameters.noise_schedule, p.parameters.sampler, p.parameters.n_samples], [42, 4, "webp", "karras", "k_euler_ancestral", 1], "modern parameter set");
  ok(p.parameters.negative_prompt.startsWith("lowres, artistic error") && p.parameters.negative_prompt.endsWith(", text"), "preset first, own negatives after");
  ok(p.parameters.v4_negative_prompt.caption.char_captions.length === 1 && !("director_reference_images" in p.parameters), "negative captions match; no reference by default");
  p = B.buildNovelAIPayload({ globals: { ...globals, furry: false, quality: false, ucPreset: "none", negative: "", seed: -1 }, panel, variant: "compat" });
  eq([p.input, p.parameters.negative_prompt, p.parameters.params_version, "image_format" in p.parameters], ["beach, ocean, from side, sunset", "", 3, false], "switches off; compat variant is the older shape");
  ok(Number.isInteger(p.parameters.seed) && p.parameters.seed >= 0, "seed -1 becomes a random seed");
  p = B.buildNovelAIPayload({ globals, panel, reference: { base64: "QUJD", type: "character&style", strength: 9 } });
  eq([p.parameters.director_reference_images, p.parameters.director_reference_descriptions[0].caption.base_caption, p.parameters.director_reference_strength_values, p.parameters.director_reference_secondary_strength_values], [["QUJD"], "character&style", [5], [0]], "Precise Reference parameters, strength capped");
  ok(!("director_reference_images" in B.buildNovelAIPayload({ globals: { ...globals, model: "nai-diffusion-4-full" }, panel, reference: { base64: "QUJD" } }).parameters), "V4 Full has no Precise Reference");
  eq(B.buildNovelAIPayload({ globals: { ...globals, model: "who-knows" }, panel }).model, "nai-diffusion-5-full", "unknown model falls back to the default");
  p = B.buildNovelAIPayload({ globals: { ...globals, mono: true }, panel });
  ok(p.input.includes("sunset, monochrome, greyscale, screentone, very aesthetic") && !/halftone|screentone|dithering/.test(p.parameters.negative_prompt) && p.parameters.negative_prompt.includes("lowres"), "black-and-white switch adds the tags and stops banning screentone");
  // ---- cast, continuing states, scenes and fixed sides in the request
  const world = { ...globals, furry: false, quality: false, ucPreset: "none", negative: "", base: "anime",
    cast: [{ id: 1, name: "누리", look: "green lizardfolk, scales" }, { id: 3, name: "문어", look: "octopus monster, red skin" }, { id: 4, name: "낚싯대", kind: "prop", look: "wooden fishing rod" }, { id: 5, name: "빈칸", look: "" }] };
  const shot = { camera: "medium shot", setting: "at the pier", actors: [{ id: 1, tags: "grinning", state: "open mouth, {holding fish}, 1.3::wet::", side: "left" }, { id: 3, tags: "looming", side: "right" }, { id: 4, tags: "bent" }, { id: 5 }, { id: 99, tags: "nobody" }] };
  p = B.buildNovelAIPayload({ globals: world, panel: shot, scene: { tags: "harbor, sunset" } });
  eq(p.input, "anime, medium shot, harbor, sunset, at the pier, wooden fishing rod, bent", "scene tags go before the panel's own spot; props are drawn from the scene prompt");
  eq(p.parameters.v4_prompt.caption.char_captions, [{ char_caption: "green lizardfolk, scales, {{open mouth}}, {holding fish}, 1.3::wet::, {{grinning}}", centers: [{ x: 0.3, y: 0.5 }] }, { char_caption: "octopus monster, red skin, {{looming}}", centers: [{ x: 0.7, y: 0.5 }] }],
     "each character: fixed look, emphasised continuing state (own weights kept), then this panel's action; cast members with nothing to say are skipped");
  eq([p.parameters.use_coords, p.parameters.v4_prompt.use_coords, p.parameters.characterPrompts.map((c) => c.center.x), p.parameters.v4_negative_prompt.caption.char_captions.map((c) => c.centers[0].x)], [true, true, [0.3, 0.7], [0.3, 0.7]], "sides become NovelAI character positions");
  eq(B.buildNovelAIPayload({ globals: world, panel: shot, coords: false }).parameters.use_coords, false, "positions can be switched off");
  eq(B.buildNovelAIPayload({ globals: world, panel: { actors: [{ id: 1, side: "left" }] } }).parameters.use_coords, false, "a lone character is never pinned");
  eq(B.buildNovelAIPayload({ globals: world, panel: { actors: [{ id: 1 }, { id: 3 }] } }).parameters.use_coords, false, "nor are characters without a chosen side");
  eq(B.composePrompt({ globals: world, panel: { actors: [{ id: 1, side: "left" }, { id: 3, side: "left" }, { id: 5, tags: "x" }] } }).characters.map((c) => c.center.x), [0.3, 0.1, 0.5], "two on the same side stand next to each other; 'auto' takes the middle");
  const crowd = { ...world, cast: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: "n" + i, look: "look" + i })) };
  p = B.buildNovelAIPayload({ globals: crowd, panel: { actors: crowd.cast.map((c) => ({ id: c.id })) } });
  eq([p.parameters.v4_prompt.caption.char_captions.length, p.input], [6, "anime, look6, look7"], "NovelAI takes six character prompts; the rest join the scene prompt");
  eq(B.buildNovelAIPayload({ globals: { ...world, seed: -1 }, panel: shot, seed: 777 }).parameters.seed, 777, "a scene seed is used as given");
  eq(B.composePrompt({ globals: { ...world, cast: [] }, panel: shot }).characters, [], "without a cast nobody is drawn");
  for (const bad of [{ width: 800 }, { width: 2048 }, { steps: 0 }, { scale: 11 }, { seed: 1.5 }]) { assert.throws(() => B.buildNovelAIPayload({ globals: { ...globals, ...bad }, panel })); checks++; }
  assert.throws(() => B.buildNovelAIPayload({ globals: { model: "nai-diffusion-5-full" }, panel: {} }), /비어/); checks++;

  // ---- image decoding
  const fromZip = B.decodeImageResponse(zipOf("image_0.png", PNG));
  ok(fromZip.image === "data:image/png;base64," + PNG.toString("base64"), "PNG is taken out of the ZIP untouched");
  ok(B.decodeImageResponse(new Uint8Array(PNG)).image.startsWith("data:image/png"), "bare image accepted");
  ok(B.decodeImageResponse(new TextEncoder().encode(JSON.stringify({ images: [{ image: PNG.toString("base64"), seed: 7 }] })), "application/json").seed === 7, "JSON envelope accepted");
  assert.throws(() => B.decodeImageResponse(zipOf("readme.txt", Buffer.from("hi"))), /이미지가 없어/); assert.throws(() => B.decodeImageResponse(new TextEncoder().encode("<html>blocked</html>")), /PNG/); checks += 2;

  // ---- generateImage: auth header, fallback on 400, readable errors, secrets hidden
  B.configure({ storage: null, reset: true });
  await assert.rejects(B.generateImage({ globals, panel }), /토큰을/); checks++;
  B.keys.set({ novelai: "pst-secret-123", gemini: "g-secret-456" });
  const calls = [];
  let script = [];
  B.configure({ fetch: async (url, options) => { calls.push({ url, options }); const next = script.shift(); if (next instanceof Error) throw next; return next; } });
  script = [response(200, zipOf("image_0.png", PNG), "binary/octet-stream")];
  let r = await B.generateImage({ globals, panel });
  eq([r.seed, r.width, r.height, calls[0].url, calls[0].options.headers.Authorization], [42, 832, 1216, "https://image.novelai.net/ai/generate-image", "Bearer pst-secret-123"], "request goes to NovelAI with the token");
  eq(Object.keys(calls[0].options.headers).sort(), ["Authorization", "Content-Type"], "only headers NovelAI's CORS policy allows");
  script = [response(400, { statusCode: 400, message: "params_version unsupported" }), response(200, zipOf("i.png", PNG), "binary/octet-stream"), response(200, zipOf("i.png", PNG), "binary/octet-stream")];
  calls.length = 0;
  await B.generateImage({ globals, panel });
  eq(calls.map((c) => JSON.parse(c.options.body).parameters.params_version), [4, 3], "a 400 triggers one retry with the older request shape");
  await B.generateImage({ globals, panel });
  eq(JSON.parse(calls[2].options.body).parameters.params_version, 3, "the shape that worked is remembered");
  for (const [status, words, retryable] of [[401, /토큰이 인식되지/, false], [402, /Anlas/, false], [429, /잠시 뒤/, true], [500, /서버 오류/, true]]) {
    script = [response(status, { statusCode: status, message: "token pst-secret-123 rejected" })];
    const e = await B.generateImage({ globals, panel }).catch((x) => x);
    ok(words.test(e.message) && e.status === status && e.retryable === retryable, `HTTP ${status} is explained`);
    ok(!e.message.includes("pst-secret-123") && e.message.includes("[키 숨김]"), "tokens never appear in error messages");
  }
  // A network failure is tried once more; a second one is explained.
  const netEvents = [];
  B.configure({ retryPause: 0, onNetwork: (e) => netEvents.push(e) });
  script = [new TypeError("Failed to fetch"), new TypeError("Failed to fetch")];
  calls.length = 0;
  ok(/연결하지 못했어/.test((await B.generateImage({ globals, panel }).catch((x) => x)).message) && calls.length === 2, "network failure is tried again once, then explained");
  script = [new TypeError("Failed to fetch"), response(200, zipOf("image_0.png", PNG), "binary/octet-stream")];
  calls.length = 0; netEvents.length = 0;
  r = await B.generateImage({ globals, panel });
  ok(r.seed === 42 && calls.length === 2 && calls[1].options.body === calls[0].options.body, "a brief drop is retried with the same request");
  eq(netEvents.map((e) => [e.provider, e.state, e.away]), [["NovelAI", "waiting", false], ["NovelAI", "retrying", false]], "and the screen is told");
  // A phone that leaves the page cuts the request: it waits until the page is back on screen, then sends it again.
  const page = (() => {
    const listeners = new Set();
    return { visibilityState: "visible", addEventListener: (type, fn) => type === "visibilitychange" && listeners.add(fn),
      removeEventListener: (type, fn) => listeners.delete(fn), show(v) { this.visibilityState = v; for (const fn of [...listeners]) fn(); }, size: () => listeners.size };
  })();
  globalThis.document = page;
  let cut;
  B.configure({ fetch: async (url, options) => { calls.push({ url, options }); if (calls.length === 1) return new Promise((_, reject) => (cut = reject)); const next = script.shift(); if (next instanceof Error) throw next; return next; } });
  script = [response(200, zipOf("image_0.png", PNG), "binary/octet-stream")];
  calls.length = 0; netEvents.length = 0;
  const pending = B.generateImage({ globals, panel });
  await new Promise((done) => setTimeout(done, 5));
  page.show("hidden"); // to the music app
  cut(new TypeError("Load failed"));
  await new Promise((done) => setTimeout(done, 20));
  ok(calls.length === 1 && netEvents.length === 1 && netEvents[0].away === true, "while the page is away nothing is sent again");
  page.show("visible");
  r = await pending;
  ok(r.seed === 42 && calls.length === 2 && netEvents.map((e) => e.state).join() === "waiting,retrying", "back on screen, the cut request is sent again and its picture arrives");
  ok(page.size() === 0, "no listeners are left behind");
  calls.length = 0; netEvents.length = 0;
  B.configure({ fetch: async (url, options) => { calls.push({ url, options }); return new Promise((_, reject) => (cut = reject)); } });
  const cutTwice = B.generateImage({ globals, panel }).catch((x) => x);
  for (let i = 0; i < 2; i++) {
    for (let wait = 0; calls.length < i + 1 && wait < 200; wait++) await new Promise((done) => setTimeout(done, 5));
    page.show("hidden"); cut(new TypeError("Load failed")); await new Promise((done) => setTimeout(done, 5)); page.show("visible");
  }
  const e2 = await cutTwice;
  ok(/요청이 끊겼어/.test(e2.message) && e2.cut === true && calls.length === 2, `cut twice, it asks to press again with the screen on: ${e2.message}`);
  delete globalThis.document;
  B.configure({ fetch: async (url, options) => { calls.push({ url, options }); const next = script.shift(); if (next instanceof Error) throw next; return next; }, onNetwork: null });

  // ---- account check + Gemini planning with automatic model choice
  script = [response(200, { tier: 3, active: true, trainingStepsLeft: { fixedTrainingStepsLeft: 9000, purchasedTrainingSteps: 50 } })];
  eq(await B.checkNovelAI(), { ok: true, tier: "Opus", active: true, anlas: 9050 }, "subscription summary");
  const plan = { pages: [{ panels: [{ summary: "컷" }] }] };
  const answer = (obj) => response(200, { candidates: [{ finishReason: "STOP", content: { parts: [{ thought: true, text: "hmm" }, { text: "```json\n" + JSON.stringify(obj) + "\n```" }] } }] });
  B.keys.set({ geminiModel: "gemini-9-gone" });
  calls.length = 0;
  script = [response(404, { error: { message: "not found" } }), response(200, { models: [{ name: "models/gemini-3.6-flash", supportedGenerationMethods: ["generateContent"] }, { name: "models/gemini-4.0-flash-preview", supportedGenerationMethods: ["generateContent"] }] }), answer(plan)];
  r = await B.planWithGemini({ story: "s", pages: 1, minCuts: 1, maxCuts: 2, direction: "rtl", globals: {} });
  eq([r.model, r.pages[0].panels[0].summary, B.keys.get("geminiModel")], ["gemini-3.6-flash", "컷", "gemini-3.6-flash"], "a missing model is replaced by the best available one and remembered");
  ok(calls[2].url.endsWith("/gemini-3.6-flash:generateContent") && calls[2].options.headers["x-goog-api-key"] === "g-secret-456" && !calls[2].url.includes("g-secret"), "key travels in a header, never in the URL");
  script = [response(429, { error: { message: "quota for g-secret-456 exceeded" } })];
  const quota = await B.planWithGemini({ story: "s", pages: 1, minCuts: 1, maxCuts: 2 }).catch((x) => x);
  ok(/한도/.test(quota.message) && /채팅 AI/.test(quota.message) && !quota.message.includes("g-secret-456"), "quota error points to the chat-AI route");
  script = [response(200, { candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "{" }] } }] })];
  ok(/끊겼어/.test((await B.planWithGemini({ story: "s", pages: 1, minCuts: 1, maxCuts: 2 }).catch((x) => x)).message), "cut-off answers are reported");
  const planOnce = () => B.planWithGemini({ story: "s", pages: 2, minCuts: 1, maxCuts: 2 }).catch((x) => x);
  calls.length = 0;
  script = [answer({ pages: [{ panels: [] }, { panels: [] }] }), answer({ pages: [{ panels: [{ summary: "다시 해서 됨" }] }] })];
  r = await planOnce();
  eq([calls.length, r.pages[0].panels[0].summary], [2, "다시 해서 됨"], "an answer without panels is retried once");
  calls.length = 0;
  script = [answer({ pages: [{ panels: [] }] }), answer({ pages: [] })];
  let e = await planOnce();
  ok(calls.length === 2 && e.kind === "empty" && /두 번 다/.test(e.message) && /성적인 장면/.test(e.message) && /기존 작업은 그대로/.test(e.message), `two empty answers are explained: ${e.message}`);
  for (const [body, words, kind] of [
    [{ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }, /스토리 내용 때문에 답을 거절했어 \(PROHIBITED_CONTENT\)/, "blocked"],
    [{ promptFeedback: { blockReason: "OTHER" } }, /거절했어 \(BLOCKED\)/, "blocked"],
    [{ candidates: [{ finishReason: "SAFETY", content: { parts: [] } }] }, /거절했어 \(SAFETY\)/, "blocked"],
    [{ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: '{"pa' }] } }] }, /너무 길어서/, "truncated"],
    [{ candidates: [{ finishReason: "RECITATION" }] }, /RECITATION/, "recitation"],
    [{ candidates: [] }, /멈췄어 \(NO_ANSWER\)/, "stopped"],
    [{ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "sorry, I can't" }] } }] }, /JSON 형식이 아니라서/, "broken"],
  ]) {
    calls.length = 0;
    const tries = ["broken", "stopped", "recitation"].includes(kind) ? 2 : 1; // passing glitches get one more try
    script = Array.from({ length: tries }, () => response(200, body));
    e = await planOnce();
    ok(words.test(e.message) && e.kind === kind && calls.length === tries, `Gemini answer ${JSON.stringify(body).slice(0, 60)} → ${e.message} (${calls.length} calls)`);
  }
  calls.length = 0;
  script = [response(200, { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "not json" }] } }] }), answer({ pages: [{ panels: [{ summary: "두 번째에 됨" }] }] })];
  r = await planOnce();
  eq([calls.length, r.pages[0].panels[0].summary], [2, "두 번째에 됨"], "a broken answer is retried once");

  // ---- if Gemini refuses the answer schema, the plan is asked for again without one
  B.configure({ storage: null, reset: true });
  B.keys.set({ gemini: "g-secret-456", geminiModel: "gemini-3.6-flash" });
  calls.length = 0;
  script = [response(400, { error: { message: "The specified schema produces a constraint that has too many states for serving." } }), answer({ cast: [{ id: 1, name: "누리", kind: "character", look: "green" }], scenes: [], pages: [{ panels: [{ summary: "스키마 없이", actors: [{ id: 1, tags: "run", state: "", side: "auto" }] }] }] }), answer(plan)];
  r = await B.planWithGemini({ story: "s", pages: 1, minCuts: 1, maxCuts: 2, globals: {} });
  const bodies = calls.map((c) => JSON.parse(c.options.body));
  eq([calls.length, "responseSchema" in bodies[0].generationConfig, "responseSchema" in bodies[1].generationConfig, bodies[1].contents[0].parts[0].text.includes("Output format: reply with ONE JSON code block"), r.pages[0].panels[0].summary, r.cast[0].name],
     [2, true, false, true, "스키마 없이", "누리"], "a refused schema falls back to a plain JSON request");
  await B.planWithGemini({ story: "s", pages: 1, minCuts: 1, maxCuts: 2, globals: {} });
  ok(!("responseSchema" in JSON.parse(calls[2].options.body).generationConfig), "and the fallback is remembered for this visit");
  script = [response(400, { error: { message: "API key not valid. Please pass a valid API key." } })];
  B.configure({ storage: null, reset: true });
  B.keys.set({ gemini: "g-secret-456", geminiModel: "gemini-3.6-flash" });
  calls.length = 0;
  e = await B.planWithGemini({ story: "s", pages: 1, minCuts: 1, maxCuts: 2, globals: {} }).catch((x) => x);
  ok(calls.length === 1 && /API 키가 올바르지 않아/.test(e.message), "a bad key is not mistaken for a schema problem");

  // ---- cast from the story
  calls.length = 0;
  script = [answer({ cast: [{ id: 1, name: "Nuri", kind: "character", look: "small blue amphibian" }, { id: 2, name: "문어 괴물", kind: "character", look: "giant octopus, red skin, yellow eyes" }, { id: 3, name: "낚싯대", kind: "prop", look: "wooden fishing rod" }] })];
  r = await B.castWithGemini({ story: "누리가 문어를 낚는다", globals: { cast: [{ id: 1, name: "누리", look: "male, solo male" }] } });
  eq(r.cast.map(({ outfit, ...c }) => c), [{ id: 1, name: "누리", kind: "character", look: "male, solo male" }, { id: 2, name: "문어 괴물", kind: "character", look: "giant octopus, red skin, yellow eyes" }, { id: 3, name: "낚싯대", kind: "prop", look: "wooden fishing rod" }], "the story's cast is added; what the user wrote stays");
  const asked = JSON.parse(calls[0].options.body);
  ok(asked.contents[0].parts[0].text.includes('Existing cast: [{"id":1,"name":"누리"') && asked.contents[0].parts[0].text.includes("<story>\n누리가 문어를 낚는다") && /COLOURS/.test(asked.contents[0].parts[0].text) && !("responseSchema" in asked.generationConfig), "cast request carries the story and the existing cast");
  script = [answer({ cast: [] })];
  ok(/등장인물을 하나도/.test((await B.castWithGemini({ story: "s", globals: {} }).catch((x) => x)).message), "an empty cast answer is explained");

  // ---- picture-based lettering placement
  calls.length = 0;
  script = [answer({ panels: [{ panel: 2, items: [{ item: 1, x: 0.8, y: 0.2, tailX: 0.5, tailY: 0.45, rotation: 0, background: "light" }, { item: 2, x: 1.7, y: -3, tailX: 0.3, tailY: 0.9, rotation: 80, background: "dark" }, { item: 9, x: 0.5, y: 0.5 }, { item: 1, x: 0.1, y: 0.1 }] }, { panel: 5, items: [{ item: 1, x: 0.5, y: 0.5 }] }] })];
  const placed = await B.placeTexts({ direction: "rtl", globals: { cast: [{ id: 1, name: "민우", look: "boy, white hair" }, { id: 5, name: "문어", look: "" }] }, panels: [
    { panel: 2, jpeg: "QUJD", items: [{ item: 1, kind: "speech", text: "안녕", speaker: 1, w: 0.2, h: 0.3 }, { item: 2, kind: "sfx", text: "ざっ", speaker: 0, w: 0.1, h: 0.1 }] },
    { panel: 3, jpeg: null, items: [{ item: 1, kind: "speech", text: "x", speaker: 1 }] }] });
  eq(placed.panels, [{ panel: 2, items: [{ item: 1, x: 0.8, y: 0.2, tailX: 0.5, tailY: 0.45, rotation: 0, background: "light" }, { item: 2, x: 1, y: 0, tailX: 0.3, tailY: 0.9, rotation: 25, background: "dark" }] }], "placements are clamped; unknown panels, unknown items and duplicates are dropped");
  const sent = JSON.parse(calls[0].options.body).contents[0].parts;
  ok(sent.length === 3 && sent[2].inline_data.mime_type === "image/jpeg" && sent[2].inline_data.data === "QUJD" && sent[0].text.includes("right to left") && sent[0].text.includes('"text":"안녕"') && !sent[0].text.includes("Panel 3"), "pictures go as inline JPEGs with the item list; panels without a picture are skipped");
  ok(sent[0].text.includes("Speakers by number: 1 = 민우 (boy, white hair); 5 = 문어."), "the placement prompt names the speakers from the cast");
  eq(await B.placeTexts({ panels: [{ panel: 1, jpeg: null, items: [] }] }), { panels: [] }, "nothing to place means no request");
  script = [response(200, { candidates: [{ finishReason: "IMAGE_SAFETY" }] })];
  e = await B.placeTexts({ panels: [{ panel: 1, jpeg: "QUJD", items: [{ item: 1, kind: "speech", text: "x", speaker: 1 }] }] }).catch((x) => x);
  ok(/컷 그림 내용 때문에/.test(e.message), "a refused picture says it was the picture");

  // ---- V6.9: sound effects and effect marks chosen by looking at the finished pictures
  calls.length = 0;
  script = [answer({ panels: [
    { panel: 2, sfx: [{ text: "휘감", x: 0.5, y: 0.5, size: "M", rotation: 0, vertical: false, background: "light" }, { text: "쾅", x: 0.7, y: 1.4, size: "L", rotation: -40, vertical: false, background: "dark" }, { text: "이건 문장이야", x: 0.5, y: 0.5, size: "M", rotation: 0, vertical: false, background: "light" },
      { text: "안녕", x: 0.3, y: 0.3, size: "S", rotation: 0, vertical: false, background: "light" }, { text: "두근 두근", x: 0.2, y: 0.8, size: "X", rotation: 5, vertical: true, background: "light" }, { text: "!!!", x: 0.4, y: 0.4, size: "M", rotation: 0, vertical: false, background: "light" }, { text: "휙", x: null, y: 0.2 }],
      marks: [{ mark: "shake", x: 0.2, y: 0.4, size: "M", rotation: 50, background: "light" }, { mark: "dance", x: 0.5, y: 0.5, size: "M", rotation: 0, background: "light" }, { mark: "anger", x: 0.8, y: 0.1, size: "S", rotation: 0, background: "dark" }] },
    { panel: 2, sfx: [{ text: "또", x: 0.5, y: 0.5 }], marks: [] }, { panel: 9, sfx: [{ text: "유령", x: 0.5, y: 0.5 }], marks: [] }] })];
  const fx = await B.effectsWithAI({ sfxLang: "ko", panels: [
    { panel: 2, jpeg: "QUJD", summary: "누리가 문을 걷어찬다", lines: ["안녕"], planned: ["쾅쾅"], keep: [{ kind: "speech", text: "안녕", x: 0.8, y: 0.2, w: 0.3, h: 0.2 }] },
    { panel: 3, jpeg: null, summary: "그림 없음", lines: [], planned: [], keep: [] }] });
  eq(fx.panels, [{ panel: 2,
    sfx: [{ text: "쾅", x: 0.7, y: 0.96, size: "L", rotation: -25, vertical: false, background: "dark" }, { text: "두근두근", x: 0.2, y: 0.8, size: "M", rotation: 5, vertical: true, background: "light" }],
    marks: [{ mark: "shake", x: 0.2, y: 0.4, size: "M", rotation: 30, background: "light" }, { mark: "anger", x: 0.8, y: 0.1, size: "S", rotation: 0, background: "dark" }] }],
    "words are short sounds (no phrases, no dialogue, no lone punctuation), marks are known kinds; positions and tilts are clamped; repeated and unknown panels are dropped");
  const fxParts = JSON.parse(calls[0].options.body).contents[0].parts;
  ok(fxParts.length === 3 && fxParts[2].inline_data.data === "QUJD" && fxParts[0].text.includes("general-audience manga") && fxParts[0].text.includes("Korean hangul")
    && fxParts[0].text.includes('Panel 2: what happens: 누리가 문을 걷어찬다; dialogue: ["안녕"]; planned: ["쾅쾅"]; already there: [{"kind":"speech","text":"안녕","x":0.8,"y":0.2,"w":0.3,"h":0.2}]') && !fxParts[0].text.includes("Panel 3"),
    "the request: one picture per drawn panel, what happens, the dialogue to keep clear of, the planner's words as suggestions, what is already there");
  ok(JSON.parse(calls[0].options.body).generationConfig.responseSchema.properties.panels.items.properties.marks.items.properties.mark.enum.length === 10, "the answer's marks are limited to the ten kinds the editor draws");
  eq(await B.effectsWithAI({ panels: [{ panel: 1, jpeg: null }] }), { panels: [] }, "no pictures, no request");
  // ---- V6.13: one panel set again on the user's request (✦ AI로 고치기)
  const fixCast = [{ id: 1, name: "누리", kind: "character", look: "small lizardfolk, green skin", outfit: "red scarf" }, { id: 2, name: "세라", kind: "character", look: "girl, long black hair", outfit: "" }, { id: 3, name: "팻말", kind: "prop", look: "wooden sign" }];
  const fixPanelNow = { uid: "p1", summary: "세라가 쉬잇 하고 팻말을 가리킨다.", scene: 7, camera: "medium shot, slight high angle", composition: "finger at lips, sign in background", interaction: "shush while pointing at the sign", mood: "absurd", setting: "beside the sign", common: "wall sign",
    aspect: "square", texts: ["kept"], actors: [
      { id: 1, tags: "surprised, gasping", side: "center", states: [{ slot: "outfit", tags: "brown coat" }, { slot: "body", tags: "dry skin, not wet" }, { slot: "posture", tags: "lying on back" }] },
      { id: 2, tags: "blank, pointing, finger at lips", side: "left", states: [{ slot: "held", tags: "book" }, { slot: "posture", tags: "gesturing at sign" }] }] };
  const fixBody = { globals: { cast: fixCast, width: 1216, height: 832 }, panel: fixPanelNow, scene: { id: 7, name: "도서관", tags: "library, bookshelf" } };
  const fixText = B.fixPrompt({ globals: fixBody.globals, panel: fixPanelNow, scene: fixBody.scene, width: 1216, height: 832, request: "쉬잇 하는 쪽만 상반신으로", lines: [{ speaker: 2, text: "쉬이…", tone: "speech" }], before: { summary: "앞 컷", camera: "wide shot", sameScene: true }, after: null, composed: B.composePrompt(fixBody), picture: true });
  ok(fixText.includes('"""쉬잇 하는 쪽만 상반신으로"""') && fixText.includes("The panel's current picture is attached") && fixText.includes("- what happens (Korean): 세라가 쉬잇 하고 팻말을 가리킨다.") && fixText.includes('lettered by the editor afterwards, never drawn): [{"speaker":2,"text":"쉬이…","tone":"speech"}]')
    && fixText.includes("- picture size: 1216x832 (wide)") && fixText.includes("도서관: library, bookshelf") && fixText.includes("- the panel before (same scene): 앞 컷; camera: wide shot") && fixText.includes("- the panel after: none"),
    "the fix prompt: the request first, then the panel, its dialogue, the picture's shape, the scene and the neighbours");
  ok(fixText.includes('"states":[{"slot":"posture","tags":"lying on back"}],"fixed_states":["outfit: brown coat","body: dry skin, not wet"]') && fixText.includes("세라 only: girl, long black hair") && fixText.includes("whole picture: wall sign, shush while pointing at the sign")
    && fixText.includes("problems the editor already sees"), "it shows which states may be rewritten and which may not, what is sent now, and the problems the editor found");
  ok(/Never write what is NOT there/.test(fixText) && /What ONE actor does belongs to that actor alone/.test(fixText) && /Writing cannot be drawn/.test(fixText) && /You may NOT change the cast's look and outfit, the fixed_states/.test(fixText)
    && /Add no event, person, object or content that neither the panel nor the request calls for/.test(fixText), "its rules: tags not sentences, no negations, an action belongs to its actor, no drawn writing, the story and the fixed parts stay");
  const bare = B.fixPrompt({ globals: fixBody.globals, panel: fixPanelNow, request: "  " });
  ok(bare.includes("The user gave no instruction") && bare.includes("No picture is attached") && bare.includes("- picture size: unknown") && !bare.includes("what is sent to the image model now"), "without a request, a picture or a size it still reads");
  const fixedAnswer = { note: " 쉬잇 동작이 장면 칸에 있어서 섞였어. ", camera: "upper body", composition: "sign in background, Finger to Mouth", interaction: "", mood: "absurd", setting: "", common: "sign, {pointing}",
    actors: [{ id: 2, expression: "expressionless", action: "shushing", tags: "finger to mouth, pointing, shushing", states: [{ slot: "posture", tags: "standing" }, { slot: "outfit", tags: "swimsuit" }, { slot: "body", tags: "wet" }], side: "auto" },
      { id: 2, expression: "smile", action: "", tags: "", states: [], side: "left" }, { id: 44, expression: "", action: "", tags: "x", states: [], side: "auto" }, { id: 3, expression: "", action: "", tags: "", states: [{ slot: "held", tags: "nail" }], side: "sideways" }],
    advice: "세라와 누리 외형이 비슷하면 섞여." };
  const fixedPanel = B.applyFix(fixPanelNow, fixedAnswer, { cast: fixCast, earlier: { 3: { states: [{ slot: "held", tags: "rope" }, { slot: "body", tags: "cracked" }], sameScene: false } } });
  eq([fixedPanel.panel.camera, fixedPanel.panel.composition, fixedPanel.panel.interaction, fixedPanel.panel.mood, fixedPanel.panel.setting, fixedPanel.panel.common], ["upper body", "sign in background", "", "absurd", "", "sign"],
    "the scene fields are the answer's; a tag one of the panel's characters carries is taken out of the whole-picture fields");
  eq(fixedPanel.panel.actors, [{ id: 2, tags: "expressionless, shushing, finger to mouth, pointing", states: [{ slot: "posture", tags: "standing" }], side: "auto" }, { id: 3, tags: "", states: [{ slot: "held", tags: "nail" }, { slot: "body", tags: "cracked" }], side: "auto" }],
    "actors: cast ids once each, expression and action leading the tags; states of the moment are the answer's (a dropped one is gone), clothes and body states are never the answer's; someone brought in from another scene keeps only what goes with them");
  eq([fixedPanel.panel.summary, fixedPanel.panel.scene, fixedPanel.panel.aspect, fixedPanel.panel.texts, fixedPanel.panel.uid, fixPanelNow.camera, fixPanelNow.actors.length], ["세라가 쉬잇 하고 팻말을 가리킨다.", 7, "square", ["kept"], "p1", "medium shot, slight high angle", 2],
    "everything else of the panel stays, and the panel handed in is not changed");
  eq(fixedPanel.changes.map((c) => c.label), ["카메라", "컴포지션", "상호작용", "이 컷만의 배경", "공통 추가 태그", "세라 · 표정·동작", "세라 · 손에 든 것 (이 컷의 상태)", "세라 · 자세 (이 컷의 상태)", "세라 · 서는 쪽", "팻말 · 이 컷에 넣음", "누리 · 이 컷 그림에서 뺌"],
    "every change is listed by name");
  eq([fixedPanel.changes[0], fixedPanel.changes[6], fixedPanel.changes[8], fixedPanel.note, fixedPanel.advice],
    [{ label: "카메라", before: "medium shot, slight high angle", after: "upper body" }, { label: "세라 · 손에 든 것 (이 컷의 상태)", before: "book", after: "" }, { label: "세라 · 서는 쪽", before: "왼쪽", after: "자동" }, "쉬잇 동작이 장면 칸에 있어서 섞였어.", "세라와 누리 외형이 비슷하면 섞여."],
    "with before and after, and the AI's note and advice");
  const fixKept = B.applyFix(fixPanelNow, { camera: "close-up" }, { cast: fixCast });
  eq([fixKept.changes, fixKept.panel.actors, fixKept.panel.mood], [[{ label: "카메라", before: "medium shot, slight high angle", after: "close-up" }, { label: "컴포지션", before: "finger at lips, sign in background", after: "sign in background" }], fixPanelNow.actors, "absurd"],
    "a field the answer leaves out stays as it was, the actors too; a gesture that an actor already carries still leaves the whole-picture fields");
  const sameSceneIn = B.applyFix({ ...fixPanelNow, actors: [] }, { camera: "wide shot", actors: [{ id: 1, expression: "", action: "walking", tags: "", side: "left" }] }, { cast: fixCast, earlier: { 1: { states: [{ slot: "held", tags: "rod" }, { slot: "outfit", tags: "coat" }], sameScene: true } } });
  eq(sameSceneIn.panel.actors, [{ id: 1, tags: "walking", states: [{ slot: "outfit", tags: "coat" }, { slot: "held", tags: "rod" }], side: "left" }], "someone brought in inside the same scene arrives with every state they had, when the answer says nothing about states");
  ok(/빈 답/.test((() => { try { B.applyFix(fixPanelNow, { note: "", camera: "", composition: "", interaction: "", mood: "", setting: "", common: "", actors: [], advice: "" }, { cast: fixCast }); } catch (x) { return x.message; } })())
    && /컷 설정이 아닌 답/.test((() => { try { B.applyFix(fixPanelNow, ["x"], { cast: fixCast }); } catch (x) { return x.message; } })()), "an answer with nothing in it, or one that is no object, is refused and the panel is left alone");
  const fixTidy = { ...fixPanelNow, composition: "sign in background" };
  eq(B.applyFix(fixTidy, { ...Object.fromEntries(B.FIX_FIELDS.map((k) => [k, fixTidy[k]])), actors: fixPanelNow.actors.map((a) => ({ id: a.id, expression: "", action: "", tags: a.tags, states: a.states.filter((s) => B.MOMENT_SLOTS.includes(s.slot)), side: a.side })) }, { cast: fixCast }).changes, [],
    "the same settings back means no change");
  const fixCrowd = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: `사람${i + 1}`, kind: "character", look: "boy" }));
  eq(B.applyFix({ actors: [] }, { camera: "wide shot", actors: fixCrowd.map((c) => ({ id: c.id, expression: "", action: "standing", tags: "", states: [], side: "auto" })) }, { cast: fixCrowd }).panel.actors.length, B.MAX_ACTORS, "no more characters than one picture can take");
  calls.length = 0;
  script = [answer(fixedAnswer)];
  const fixRun = await B.fixPanel({ body: fixBody, request: "쉬잇 하는 쪽만", jpeg: "QUJD", lines: ["쉬이…"], before: null, after: null, earlier: {} });
  const fixSent = JSON.parse(calls[0].options.body);
  ok(calls.length === 1 && fixSent.contents[0].parts.length === 3 && fixSent.contents[0].parts[2].inline_data.data === "QUJD" && fixSent.contents[0].parts[0].text.includes('"""쉬잇 하는 쪽만"""') && fixSent.contents[0].parts[0].text.includes("picture size: 1216x832")
    && fixRun.sawPicture && fixRun.panel.camera === "upper body" && fixRun.changes.length >= 6, "one request with the prompt and the picture; the answer comes back applied");
  eq([fixSent.generationConfig.responseSchema.properties.actors.items.properties.states.items.properties.slot.enum, Object.keys(fixSent.generationConfig.responseSchema.properties)], [["held", "face", "posture"], ["note", "summary", "camera", "composition", "interaction", "mood", "setting", "common", "actors", "lines", "add", "advice"]],
    "the answer's shape: the note first, the panel's own fields with only states of the moment, then the lines and the panels to add");
  script = [answer(fixedAnswer)];
  calls.length = 0;
  await B.fixPanel({ body: fixBody, request: "x" });
  ok(JSON.parse(calls[0].options.body).contents[0].parts.length === 1 && JSON.parse(calls[0].options.body).contents[0].parts[0].text.includes("No picture is attached"), "without a picture only the text goes out");
  // ---- V6.14: the fix also rewrites what is written, what happens, and adds panels beside the panel
  const linesNow = [{ speaker: 2, text: "쉬이…", tone: "speech" }, { speaker: 1, text: "조용히 하란 거야?", tone: "thought" }];
  const wordy = B.applyFix(fixPanelNow, { ...fixedAnswer, summary: "세라가 조용히 하라고 손짓한다.", lines: [{ speaker: 0, text: "그날 밤, 도서관", tone: "narration" }, { speaker: 2, text: "쉿.", tone: "speech" }, { speaker: 77, text: "누구지?", tone: "sing" }, { speaker: 1, text: " ", tone: "speech" }, "한 줄", { speaker: 1, text: "넷", tone: "shout" }, { speaker: 1, text: "다섯", tone: "speech" }] },
    { cast: fixCast, lines: linesNow });
  eq(wordy.lines, [{ speaker: 0, text: "그날 밤, 도서관", tone: "narration" }, { speaker: 2, text: "쉿.", tone: "speech" }, { speaker: 0, text: "누구지?", tone: "narration" }, { speaker: 0, text: "한 줄", tone: "speech" }],
    "new lines: at most four, empty ones dropped, an unknown speaker is nobody, an unknown tone is speech for a speaker and narration for nobody");
  eq([wordy.panel.summary, wordy.changes.find((c) => c.label === "이 컷의 이야기"), wordy.changes.find((c) => c.label === "대사·나레이션")],
    ["세라가 조용히 하라고 손짓한다.", { label: "이 컷의 이야기", before: "세라가 쉬잇 하고 팻말을 가리킨다.", after: "세라가 조용히 하라고 손짓한다." },
      { label: "대사·나레이션", before: "세라: 쉬이… / (속마음) 누리: 조용히 하란 거야?", after: "[나레이션] 그날 밤, 도서관 / 세라: 쉿. / [나레이션] 누구지? / 한 줄" }],
    "what happens and what is written change when the answer changes them, and both are listed with before and after");
  eq([B.applyFix(fixPanelNow, { ...fixedAnswer, lines: linesNow }, { cast: fixCast, lines: linesNow }).lines, B.applyFix(fixPanelNow, { ...fixedAnswer, lines: [] }, { cast: fixCast, lines: linesNow, keepLines: true }).lines,
    B.applyFix(fixPanelNow, fixedAnswer, { cast: fixCast, lines: linesNow }).lines, B.applyFix(fixPanelNow, { ...fixedAnswer, lines: [] }, { cast: fixCast, lines: linesNow }).lines, B.applyFix(fixPanelNow, { ...fixedAnswer, summary: " " }, { cast: fixCast }).panel.summary],
    [null, null, null, [], "세라가 쉬잇 하고 팻말을 가리킨다."], "the same lines back, no request, or no lines in the answer leave the lettering alone; an emptied list removes it; an empty summary keeps the old one");
  const grown = B.applyFix(fixPanelNow, { ...fixedAnswer, add: [
    { where: "after", summary: "세라의 손가락 클로즈업", camera: "close-up", composition: "finger to mouth, centered", interaction: "", mood: "", setting: "", common: "", actors: [{ id: 2, expression: "expressionless", action: "", tags: "finger to mouth", states: [{ slot: "posture", tags: "standing" }], side: "auto" }], lines: [{ speaker: 2, text: "쉿.", tone: "speech" }] },
    { where: "sideways", summary: "", camera: "", actors: [], lines: [] }, "junk",
    { where: "before", summary: "누리가 올려다본다", camera: "from below", actors: [{ id: 1, expression: "surprised", action: "", tags: "looking up", side: "center" }], lines: [] },
    { where: "after", summary: "셋째", camera: "wide shot", actors: [], lines: [] }] }, { cast: fixCast, lines: linesNow });
  eq(grown.added.map((x) => [x.where, x.panel.summary, x.panel.camera, x.panel.composition, x.panel.scene, x.panel.actors, x.lines]), [
    ["after", "세라의 손가락 클로즈업", "close-up", "centered", 7, [{ id: 2, tags: "expressionless, finger to mouth", states: [{ slot: "posture", tags: "standing" }], side: "auto" }], [{ speaker: 2, text: "쉿.", tone: "speech" }]],
    ["before", "누리가 올려다본다", "from below", "", 7, [{ id: 1, tags: "surprised, looking up", states: [{ slot: "outfit", tags: "brown coat" }, { slot: "body", tags: "dry skin, not wet" }, { slot: "posture", tags: "lying on back" }], side: "center" }], []]],
    "added panels: at most two, empty ones skipped, in the panel's scene; their actors keep the clothes and body states they have here, and a gesture an actor carries leaves the whole-picture fields");
  eq(grown.changes.slice(-2), [{ label: "컷 추가 · 이 컷 뒤", before: "", after: "세라의 손가락 클로즈업 · close-up · 글: 세라: 쉿." }, { label: "컷 추가 · 이 컷 앞", before: "", after: "누리가 올려다본다 · from below" }], "each added panel is listed");
  eq([B.applyFix(fixPanelNow, { ...fixedAnswer, add: grown.added.map((x) => ({ where: x.where, ...x.panel, lines: [] })) }, { cast: fixCast, room: 1 }).added.length, B.applyFix(fixPanelNow, { ...fixedAnswer, add: [{ where: "after", summary: "x", actors: [], lines: [] }] }, { cast: fixCast, room: 0 }).added.length,
    B.applyFix(fixPanelNow, { note: "", camera: "", composition: "", interaction: "", mood: "", setting: "", common: "", actors: [], lines: [], add: [{ where: "after", summary: "새 컷", camera: "close-up", actors: [], lines: [] }], advice: "" }, { cast: fixCast }).added.length],
    [1, 0, 1], "no more panels than the page has room for; an answer that only adds a panel is an answer");
  const fixText2 = B.fixPrompt({ globals: fixBody.globals, panel: fixPanelNow, request: "대사를 바꿔 줘", lines: linesNow });
  ok(fixText2.includes('- lines now (dialogue, thoughts and narration; lettered by the editor afterwards, never drawn): [{"speaker":2,"text":"쉬이…","tone":"speech"},{"speaker":1,"text":"조용히 하란 거야?","tone":"thought"}]')
    && /COPY the lines now exactly, unless the user asks to change what is said/.test(fixText2) && /add: \[\] unless the user asks for another panel/.test(fixText2) && /at most 2 new panels/.test(fixText2) && /summary: Korean, one sentence/.test(fixText2),
    "the fix prompt shows the lines as they are and says when they, the summary and extra panels may change");
  // the planner writes narration and thoughts, in three amounts
  const told = (narration) => B.storyboardPrompt("s", 1, 2, 3, "rtl", {}, { narration });
  ok(/The first panel of every scene gets one that says where and when/.test(told()) && /about one panel in three/.test(told("normal")) && told() === told("normal") && told() === told("x") && /at most 3\. Each is \{speaker, text, tone\}/.test(told()),
    "by default the planner is told to open every scene with a where-and-when caption and to write thoughts now and then");
  ok(/Only at the first panel of a scene, and only when the picture does not already show/.test(told("less")) && /at most 4\. Each is/.test(told("more")) && /in about every second panel/.test(told("more")) && told("less") !== told() && told("more") !== told(),
    "less and more narration are different instructions; more allows a fourth line");
  ok([B.chatPlanPrompt("s", 1, 2, 3, "rtl", {}, { narration: "more" }), B.pagePrompt([{ text: "s" }], { page: 1, panels: [] }, "rtl", [], [], { narration: "more" })].every((x) => /in about every second panel/.test(String(x))), "the chat prompt and the page step say the same");
  // more effects for a panel that has some
  ok(/ADD MORE: the effects a panel has now are listed as already there, and they stay/.test(B.effectsPrompt([{ panel: 1, summary: "s", keep: [] }], "ko", true)) && !/ADD MORE/.test(B.effectsPrompt([{ panel: 1, summary: "s", keep: [] }], "ko")), "asking for more effects keeps what is there");
  // a prompt box rewritten by hand is sent as written
  const handCast = [{ id: 1, name: "A", kind: "character", look: "boy" }, { id: 2, name: "B", kind: "character", look: "girl", negative: "hat" }];
  const hand = B.composePrompt({ globals: { cast: handCast, base: "anime" }, panel: { camera: "close-up", actors: [{ id: 1, tags: "smile", states: [], side: "left" }, { id: 2, tags: "wave", states: [], side: "right" }], custom: { scene: "  my scene, 2boys ", characters: { 2: "girl, my text", 9: "x", 1: " " } } } });
  eq([hand.scene, hand.autoScene, hand.customScene, hand.characters.map((c) => [c.caption, c.autoCaption, !!c.custom, c.negative])], ["my scene, 2boys", "anime, close-up", true, [["boy, {{smile}}", "boy, {{smile}}", false, ""], ["girl, my text", "girl, {{wave}}", true, "hat"]]],
    "a rewritten box replaces the automatic text of that box only; the automatic text stays at hand; the character's negative still goes along");
  const handSent = B.buildNovelAIPayload({ globals: { cast: handCast, base: "anime", width: 1024, height: 1024 }, panel: { camera: "close-up", actors: [{ id: 2, tags: "wave", states: [], side: "auto" }], custom: { scene: "my scene", characters: { 2: "girl, my text" } } } });
  ok(handSent.input.startsWith("my scene, ") && !handSent.input.includes("anime") && handSent.parameters.v4_prompt.caption.char_captions[0].char_caption === "girl, my text", "NovelAI gets the rewritten text (quality tags are still added)");
  eq([B.normalizeCustom({ scene: " ", characters: { 0: "x", abc: "y" } }), B.normalizeCustom(null), B.normalizeCustom({ characters: { 3: " a " } })], [null, null, { characters: { 3: "a" } }], "empty boxes are no boxes");
  const P = require("../project.js");
  const savedPanel = P.normalizeProject({ settings: { narration: "more", effort: "medium" }, pages: [[{ summary: "a", custom: { scene: " s ", characters: { 1: "c", x: "bad", 2: "" } }, fix: { request: "r", note: "n", changes: [{ label: "카메라", before: "a", after: "b" }], drawn: true } }, { summary: "b", custom: { scene: "" } }]] });
  eq([savedPanel.pages[0][0].custom, "custom" in savedPanel.pages[0][1], savedPanel.pages[0][0].fix.changes.length, savedPanel.settings.narration, savedPanel.settings.effort, P.normalizeProject({ pages: [[{ summary: "a" }]] }).settings.narration, P.normalizeProject({ settings: { effort: "x" }, pages: [[{ summary: "a" }]] }).settings.effort],
    [{ scene: "s", characters: { 1: "c" } }, false, 1, "more", "medium", "normal", "low"], "the project keeps rewritten boxes, the fix record and the two new settings");
  // V6.9.1: Korean sound words come from a general-audience bank; pieces of verbs (휘감) are dropped
  eq(["휘감", "두근두근", "스으윽", "쏴아아", "쾅!", "두근…", "쪽쪽쪽", "꽈악", "아이", "놀람", "", "ドキッ", "저벅저벅"].map(B.sfxKnown),
    [false, true, true, true, true, true, true, true, false, false, false, true, true], "bank words, doubled, stretched or with a mark pass; made-up Korean words do not; other scripts are not judged");
  const GENERAL_GROUPS = ["숨·놀람", "울음·웃음", "심장·긴장", "떨림·몸", "표정·감정", "물", "닿기·잡기", "부딪힘", "먹기·입", "옷·천·가구", "움직임", "동물·퍼리", "빛·소리·날씨"];
  ok(GENERAL_GROUPS.every((g) => B.SFX_BANK.some(([name, words]) => name === g && words.length)), "the bank keeps its 13 everyday groups");
  const banked = B.validatePlan({ pages: [{ panels: [{ summary: "a", sfx: ["휘감", "쾅", "ざっ"] }] }] });
  eq(banked.pages[0].panels[0].sfx, ["쾅", "ざっ"], "the planner's made-up Korean word is dropped, real ones stay");
  ok(B.storyboardPrompt("s", 1, 4, 6, "rtl", {}, { sfxLang: "ko" }).includes("Korean sound words come ONLY from this list") && B.storyboardPrompt("s", 1, 4, 6, "rtl", {}, { sfxLang: "ko" }).includes("부딪힘: 쾅, 쿵") && !B.storyboardPrompt("s", 1, 4, 6, "rtl", {}, { sfxLang: "ja" }).includes("Korean sound words come ONLY"),
    "the planner gets the bank for Korean sound words, not for Japanese ones");
  ok(B.effectsPrompt([{ panel: 1, jpeg: "x" }], "mix").includes("Korean sound words come ONLY from this list"), "so does the picture pass");
  const sfxRule = B.storyboardPrompt("s", 1, 4, 6, "rtl", {}, { sfxLang: "ko" }).split("Korean sound words come ONLY from this list")[0];
  ok(sfxRule.includes("Never verbs, nouns or words from the dialogue") && !/삽입|벌려|푸욱/.test(sfxRule),
    "the planner's sound-effect rule asks for real sounds; its own examples (before the bank list) are everyday ones");

  // ---- Grok (xAI): same three jobs, chosen in API 연결
  const grokAnswer = (obj, extra = {}) => response(200, { choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "```json\n" + JSON.stringify(obj) + "\n```", refusal: null, ...extra } }] });
  const grokList = (models) => response(200, { models });
  B.configure({ storage: memoryStorage(), reset: true });
  B.keys.set({ grok: "Bearer xai-secret-789" });
  eq([B.keys.get("grok"), B.keys.status().grok, B.keys.status().planner, B.planner().name, B.planner().ready], ["xai-secret-789", true, "grok", "Grok", true], "a Grok key alone makes Grok the story AI; the Bearer prefix is dropped");
  B.keys.set({ gemini: "g-secret-456" });
  eq(B.keys.status().planner, "gemini", "with both keys and no choice, Gemini stays the default as before");
  B.keys.set({ planner: "grok" });
  eq([B.keys.status().planner, B.planner().i, B.AI_NAMES.gemini.i, B.AI_NAMES.grok.ro], ["grok", "Grok이", "Gemini가", "Grok으로"], "the saved choice wins; Korean particles fit each name");
  assert.throws(() => B.keys.set({ planner: "claude" }), /Gemini나 Grok/); checks++;
  assert.throws(() => B.keys.set({ grokModel: "grok 4!" }), /Grok 모델 이름/); checks++;
  const grokRanked = ["grok-4-1-fast-non-reasoning", "grok-code-fast-1", "grok-3-mini", "grok-420-reasoning", "grok-imagine-image", "grok-4.3-latest", "grok-5-beta", "grok-4-0709", "grok-4.7", "grok-2-vision-1212", "grok-4-1-fast-reasoning"].sort((a, b) => B.rankGrokModel(b) - B.rankGrokModel(a));
  eq(grokRanked.slice(0, 8), ["grok-4.7", "grok-4.3-latest", "grok-420-reasoning", "grok-4-1-fast-reasoning", "grok-4-1-fast-non-reasoning", "grok-4-0709", "grok-3-mini", "grok-5-beta"], "newest general model first; 420 reads as 4.20; dated, fast, mini and beta later");
  ok(["grok-code-fast-1", "grok-imagine-image", "grok-2-vision-1212", "latest"].every((m) => B.rankGrokModel(m) < -5000), "coding, picture-making and old vision models are never picked");
  const xaiModels = [
    { id: "latest", aliases: ["grok-4.3-latest"], input_modalities: ["text", "image"], output_modalities: ["text"] },
    { id: "grok-420-reasoning", aliases: [], input_modalities: ["text"], output_modalities: ["text"] },
    { id: "grok-imagine-image", aliases: [], input_modalities: ["text"], output_modalities: ["image"] },
  ];
  calls.length = 0;
  script = [grokList(xaiModels)];
  eq(await B.listGrokModels(), [{ id: "grok-4.3-latest", names: ["latest", "grok-4.3-latest"], image: true }, { id: "grok-420-reasoning", names: ["grok-420-reasoning"], image: false }], "the model list: best name per model, whether it can see pictures");
  eq([calls[0].url, calls[0].options.headers.Authorization], ["https://api.x.ai/v1/language-models", "Bearer xai-secret-789"], "listed with the key in the Authorization header");
  calls.length = 0;
  script = [response(404, { error: "not found" }), response(200, { object: "list", data: [{ id: "grok-4.7" }, { id: "grok-imagine-image" }] })];
  eq(await B.listGrokModels(), [{ id: "grok-4.7", names: ["grok-4.7"], image: null }], "falls back to /v1/models when the detailed list is missing");
  eq(calls[1].url, "https://api.x.ai/v1/models", "fallback address");

  // planning: auto model choice, the same planner prompt, the schema in standard JSON Schema
  B.configure({ reset: true });
  B.keys.set({ grok: "xai-secret-789", planner: "grok" });
  calls.length = 0;
  script = [grokList(xaiModels), grokAnswer({ cast: [{ id: 1, name: "누리", kind: "character", look: "green lizardfolk", outfit: "" }], scenes: [{ id: 1, name: "부두", tags: "pier" }], pages: [{ panels: [{ summary: "Grok 컷", scene: 1, actors: [{ id: 1, tags: "fishing", states: [], side: "auto" }] }] }] })];
  r = await B.planWithAI({ story: "누리가 낚시한다", pages: 1, minCuts: 1, maxCuts: 2, direction: "rtl", globals: {} });
  eq([r.planner, r.model, r.pages[0].panels[0].summary, r.cast[0].name, B.keys.get("grokModel")], ["grok", "grok-4.3-latest", "Grok 컷", "누리", "grok-4.3-latest"], "Grok splits the story; the best model is picked and remembered");
  const grokBody = JSON.parse(calls[1].options.body), grokSchema = JSON.stringify(grokBody.response_format);
  ok(calls[1].url === "https://api.x.ai/v1/chat/completions" && calls[1].options.headers.Authorization === "Bearer xai-secret-789" && !calls[1].url.includes("xai-secret"), "the request goes to xAI with the key in a header, never in the URL");
  ok(grokBody.model === "grok-4.3-latest" && grokBody.messages.length === 1 && grokBody.messages[0].role === "user" && grokBody.messages[0].content === B.storyboardPrompt("누리가 낚시한다", 1, 1, 2, "rtl", {}, {}), "exactly the same planner prompt as Gemini gets");
  ok(/^You are a storyboard planner for a /.test(grokBody.messages[0].content), "the planner prompt opens with the planner's role (its wording is the project owner's choice)");
  ok(grokBody.response_format.type === "json_schema" && grokBody.response_format.json_schema.strict === true && grokBody.response_format.json_schema.name === "answer", "structured answer (json_schema, strict)");
  ok(!/propertyOrdering|"OBJECT"|"STRING"|"INTEGER"|"ARRAY"/.test(grokSchema) && grokBody.response_format.json_schema.schema.type === "object" && grokBody.response_format.json_schema.schema.additionalProperties === false, "Gemini-only schema words are translated to JSON Schema");
  eq(Object.keys(grokBody.response_format.json_schema.schema.properties), ["cast", "scenes", "pages"], "cast and scenes still come before pages");
  const panelSchema = grokBody.response_format.json_schema.schema.properties.pages.items.properties.panels.items;
  ok(panelSchema.additionalProperties === false && panelSchema.properties.actors.items.properties.states.items.properties.status.enum.join() === "start,keep,change,end" && panelSchema.required.includes("actors"), "nested objects are closed and keep their enums and required lists");
  ok(grokBody.max_completion_tokens === 32768 && !("max_tokens" in grokBody) && grokBody.temperature === 0.4 && !("stop" in grokBody) && !("presence_penalty" in grokBody), "only parameters thinking models accept");
  eq(B.toJsonSchema({ type: "OBJECT", properties: { a: { type: "ARRAY", items: { type: "STRING", enum: ["x"] } } }, required: ["a"], propertyOrdering: ["a"] }), { type: "object", properties: { a: { type: "array", items: { type: "string", enum: ["x"] } } }, required: ["a"], additionalProperties: false }, "schema translation");
  ok(B.planWithGemini === B.planWithAI && B.castWithGemini === B.castWithAI, "the older function names still work");
  // V6.14: light jobs ask Grok to think less and wait on an open connection; planning is left as it was
  const bodyOf = (i) => JSON.parse(calls[i].options.body);
  calls.length = 0;
  script = [grokAnswer(fixedAnswer), grokAnswer(fixedAnswer), grokAnswer(fixedAnswer)];
  await B.fixPanel({ body: fixBody, request: "x", effort: "low", ai: "grok" });
  await B.fixPanel({ body: fixBody, request: "x", effort: "high", ai: "grok" });
  await B.fixPanel({ body: fixBody, request: "x", ai: "grok" });
  eq([calls.length, bodyOf(0).reasoning_effort, "deferred" in bodyOf(0), bodyOf(1).reasoning_effort, bodyOf(1).deferred, "reasoning_effort" in bodyOf(2), bodyOf(2).deferred], [3, "low", false, "high", true, false, true],
    "low effort is asked for and sent the ordinary way; high is handed over like planning; without a setting nothing is sent");
  calls.length = 0;
  script = [response(400, { error: "Argument not supported on this model: reasoning_effort" }), grokAnswer(fixedAnswer), grokAnswer(fixedAnswer)];
  const lightRun = await B.fixPanel({ body: fixBody, request: "x", effort: "low", ai: "grok" });
  await B.effectsWithAI({ panels: [{ panel: 1, jpeg: "QUJD", summary: "s" }], effort: "low", ai: "grok" }).catch(() => null);
  eq([calls.length, lightRun.panel.camera, "reasoning_effort" in bodyOf(1), "reasoning_effort" in bodyOf(2)], [3, "upper body", false, false], "a model that refuses the setting gets the request again without it, and is not asked again");

  // Grok errors, in words, with the key hidden
  for (const [status, body, words, kind, retryable] of [
    [400, { code: "invalid-argument", error: "Incorrect API key provided: xai-secret-789. You can obtain an API key from https://console.x.ai." }, /API 키가 올바르지 않아/, "auth", false],
    [401, { code: "unauthenticated:no-credentials", error: "No credentials presented." }, /API 키가 올바르지 않아/, "auth", false],
    [403, { code: "permission-denied", error: "Your team does not have any credits." }, /크레딧/, "auth", false],
    [429, { error: "Rate limit reached" }, /한도/, undefined, true],
    [503, { error: "Service unavailable" }, /서버 오류/, undefined, true],
    [524, "<html>timeout</html>", /너무 오래/, undefined, true],
  ]) {
    calls.length = 0;
    script = [response(status, body)];
    e = await B.planWithAI({ story: "s", pages: 1, minCuts: 1, maxCuts: 2, globals: {} }).catch((x) => x);
    ok(words.test(e.message) && e.status === status && e.kind === kind && e.retryable === retryable && e.provider === "Grok" && calls.length === 1, `Grok HTTP ${status} → ${e.message}`);
    ok(!e.message.includes("xai-secret-789"), "the Grok key never appears in an error message");
  }
  const grokOnce = () => B.planWithAI({ story: "s", pages: 2, minCuts: 1, maxCuts: 2, globals: {} }).catch((x) => x);
  for (const [body, words, kind, tries] of [
    [{ choices: [{ finish_reason: "length", message: { content: '{"pa' } }] }, /Grok 답이 너무 길어서/, "truncated", 1],
    [{ choices: [{ finish_reason: "stop", message: { content: null, refusal: "I can't help with that story." } }] }, /Grok이 스토리 내용 때문에 답을 거절했어 \(BLOCKED: I can't help with that story\.\)/, "blocked", 1],
    [{ choices: [{ finish_reason: "content_filter", message: { content: "" } }] }, /거절했어 \(CONTENT_FILTER\)/, "blocked", 1],
    [{ choices: [] }, /Grok이 답을 끝까지 쓰지 못하고 멈췄어 \(NO_ANSWER\)/, "stopped", 2],
    [{ choices: [{ finish_reason: "stop", message: { content: "  " } }] }, /멈췄어 \(EMPTY\)/, "stopped", 2],
    [{ choices: [{ finish_reason: "stop", message: { content: "sorry, no" } }] }, /Grok 답이 JSON 형식이 아니라서/, "broken", 2],
  ]) {
    calls.length = 0;
    script = Array.from({ length: tries }, () => response(200, body));
    e = await grokOnce();
    ok(words.test(e.message) && e.kind === kind && calls.length === tries, `Grok answer ${JSON.stringify(body).slice(0, 70)} → ${e.message} (${calls.length} calls)`);
  }
  calls.length = 0;
  script = [grokAnswer({ cast: [], scenes: [], pages: [{ panels: [] }] }), grokAnswer({ cast: [], scenes: [], pages: [] })];
  e = await grokOnce();
  ok(calls.length === 2 && e.kind === "empty" && /^Grok이 두 번 다/.test(e.message) && /Grok이 다루지 않는/.test(e.message) && /기존 작업은 그대로/.test(e.message), `two empty Grok answers are explained: ${e.message}`);

  // a refused schema falls back to a plain JSON request, for Grok only
  calls.length = 0;
  script = [response(400, { code: "invalid-argument", error: "Invalid request content: response_format schema is too complex." }), grokAnswer({ cast: [], scenes: [], pages: [{ panels: [{ summary: "스키마 없이 Grok" }] }] }), grokAnswer(plan)];
  r = await B.planWithAI({ story: "s", pages: 1, minCuts: 1, maxCuts: 2, globals: {} });
  const grokBodies = calls.map((c) => JSON.parse(c.options.body));
  eq([calls.length, grokBodies[0].response_format.type, grokBodies[1].response_format.type, grokBodies[1].messages[0].content.includes("Output format: reply with ONE JSON code block"), r.pages[0].panels[0].summary], [2, "json_schema", "json_object", true, "스키마 없이 Grok"], "a schema Grok refuses is replaced by the written answer shape");
  await B.planWithAI({ story: "s", pages: 1, minCuts: 1, maxCuts: 2, globals: {} });
  ok(JSON.parse(calls[2].options.body).response_format.type === "json_object", "and remembered for this visit");
  calls.length = 0;
  script = [answer(plan)];
  B.keys.set({ gemini: "g-secret-456", geminiModel: "gemini-3.6-flash" });
  await B.planWithAI({ story: "s", pages: 1, minCuts: 1, maxCuts: 2, globals: {}, ai: "gemini" });
  ok(calls[0].url.includes("generativelanguage.googleapis.com") && "responseSchema" in JSON.parse(calls[0].options.body).generationConfig, "Gemini keeps its own schema setting, and can still be named directly");

  // a saved model that is gone is replaced
  B.configure({ reset: true });
  B.keys.set({ grok: "xai-secret-789", planner: "grok", grokModel: "grok-9-gone" });
  calls.length = 0;
  script = [response(404, { code: "not-found", error: "The model grok-9-gone does not exist or your team does not have access to it." }), grokList(xaiModels), grokAnswer(plan)];
  r = await B.planWithAI({ story: "s", pages: 1, minCuts: 1, maxCuts: 2, globals: {} });
  eq([calls.length, r.model, B.keys.get("grokModel"), JSON.parse(calls[2].options.body).model], [3, "grok-4.3-latest", "grok-4.3-latest", "grok-4.3-latest"], "a missing Grok model is replaced by the best available one and remembered");

  // cast from the story with Grok
  calls.length = 0;
  script = [grokAnswer({ cast: [{ id: 1, name: "Nuri", kind: "character", look: "small green lizardfolk" }, { id: 2, name: "문어 괴물", kind: "character", look: "giant octopus, red skin" }] })];
  r = await B.castWithAI({ story: "누리가 문어를 낚는다", globals: { cast: [{ id: 1, name: "누리", look: "male, solo male" }] } });
  const castBody = JSON.parse(calls[0].options.body);
  eq([r.planner, r.cast.map((c) => [c.id, c.name, c.look])], ["grok", [[1, "누리", "male, solo male"], [2, "문어 괴물", "giant octopus, red skin"]]], "Grok's cast is merged the same way; the user's entry stays");
  ok(castBody.response_format.type === "json_object" && castBody.messages[0].content === B.castPrompt("누리가 문어를 낚는다", { cast: [{ id: 1, name: "누리", look: "male, solo male" }] }), "the same cast prompt, as a JSON object answer");
  script = [grokAnswer({ cast: [] })];
  ok(/^Grok이 등장인물을 하나도/.test((await B.castWithAI({ story: "s", globals: {} }).catch((x) => x)).message), "an empty Grok cast answer is explained");

  // placement by picture: a text-only saved model is passed over for a model that can see
  B.configure({ reset: true });
  B.keys.set({ grok: "xai-secret-789", planner: "grok", grokModel: "grok-420-reasoning" });
  calls.length = 0;
  script = [grokList(xaiModels), grokAnswer({ panels: [{ panel: 2, items: [{ item: 1, x: 0.2, y: 0.15, tailX: 0.5, tailY: 0.5, rotation: 0, background: "light" }] }] })];
  const grokPlaced = await B.placeTexts({ direction: "rtl", globals: {}, panels: [{ panel: 2, jpeg: "QUJD", items: [{ item: 1, kind: "speech", text: "안녕", speaker: 1, w: 0.2, h: 0.2 }] }] });
  const placeBody = JSON.parse(calls[1].options.body), parts = placeBody.messages[0].content;
  eq(grokPlaced.panels[0].items[0].x, 0.2, "Grok's placements are read the same way");
  ok(placeBody.model === "grok-4.3-latest" && B.keys.get("grokModel") === "grok-420-reasoning", "a model that can see is used for the pictures; the saved planner model stays");
  ok(parts.length === 3 && parts[0].type === "text" && parts[0].text === B.placementPrompt([{ panel: 2, jpeg: "QUJD", items: [{ item: 1, kind: "speech", text: "안녕", speaker: 1, w: 0.2, h: 0.2 }] }], "rtl", {}) && parts[1].text === "Panel 2 picture:" && parts[2].type === "image_url" && parts[2].image_url.url === "data:image/jpeg;base64,QUJD", "pictures go as image parts with the same prompt");
  ok(placeBody.response_format.type === "json_schema" && placeBody.response_format.json_schema.schema.properties.panels.items.properties.items.items.properties.background.enum.join() === "dark,light", "placement answer shape");
  calls.length = 0;
  script = [grokAnswer({ panels: [] })];
  await B.placeTexts({ direction: "rtl", globals: {}, panels: [{ panel: 1, jpeg: "QUJD", items: [{ item: 1, kind: "speech", text: "x", speaker: 1 }] }] });
  ok(calls.length === 1 && JSON.parse(calls[0].options.body).model === "grok-4.3-latest", "the model that could see is reused without listing again");
  // the picture pass for sound effects goes to the same model that can see, with a strict answer shape
  calls.length = 0;
  script = [grokAnswer({ panels: [{ panel: 1, sfx: [{ text: "철썩", x: 0.3, y: 0.7, size: "M", rotation: 8, vertical: false, background: "light" }], marks: [{ mark: "sparkle", x: 0.7, y: 0.2, size: "S", rotation: 0, background: "light" }] }] })];
  const grokFx = await B.effectsWithAI({ sfxLang: "ja", panels: [{ panel: 1, jpeg: "QUJD", summary: "파도", lines: [], planned: [], keep: [] }] });
  const fxBody = JSON.parse(calls[0].options.body), fxShape = fxBody.response_format.json_schema.schema.properties.panels.items.properties;
  ok(grokFx.panels[0].sfx[0].text === "철썩" && grokFx.panels[0].marks[0].mark === "sparkle" && fxBody.model === "grok-4.3-latest" && fxBody.messages[0].content[2].type === "image_url",
    "Grok letters sound effects from the pictures the same way");
  ok(fxBody.response_format.type === "json_schema" && fxShape.sfx.items.properties.vertical.type === "boolean" && fxShape.marks.items.properties.mark.enum.includes("anger") && fxShape.sfx.items.additionalProperties === false && fxBody.messages[0].content[0].text.includes("Japanese kana as in untranslated manga"),
    "with a strict answer shape and the sound-effect language");
  B.configure({ reset: true });
  B.keys.set({ grok: "xai-secret-789", planner: "grok", grokModel: "grok-420-reasoning" });
  script = [grokList([xaiModels[1]])];
  e = await B.placeTexts({ panels: [{ panel: 1, jpeg: "QUJD", items: [{ item: 1, kind: "speech", text: "x", speaker: 1 }] }] }).catch((x) => x);
  ok(/그림을 볼 수 있는 모델이 없어/.test(e.message) && /자동 배치/.test(e.message), "no model that can see is said plainly");

  // connection check
  B.configure({ reset: true });
  B.keys.set({ grok: "xai-secret-789", planner: "grok", grokModel: "grok-420-reasoning" });
  calls.length = 0;
  script = [grokList(xaiModels), grokAnswer({ ok: true })];
  r = await B.checkGrok();
  eq([r.ok, r.model, r.image, r.imageModel, r.models], [true, "grok-420-reasoning", false, "grok-4.3-latest", ["grok-4.3-latest", "grok-420-reasoning"]], "diagnosis names the model and the one used for pictures");
  ok(JSON.parse(calls[1].options.body).response_format.type === "json_object", "the check is one tiny JSON request");
  B.keys.clear();
  eq([B.keys.get("grok"), B.keys.status().planner], ["", "gemini"], "clearing the keys wipes the Grok key and the choice");

  // ---- story writer (NovelAI text): idea → plot → revisions → novel, with the NovelAI token
  const chat = (text, extra = {}) => response(200, { id: "c", object: "chat.completion", model: "glm-4-6", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: text }, ...extra }] });
  B.configure({ storage: memoryStorage(), reset: true });
  await assert.rejects(B.writePlot({ idea: "문어 이야기" }), /NovelAI 토큰을/); checks++;
  B.keys.set({ novelai: "pst-writer-777" });
  await assert.rejects(B.writePlot({ idea: "   " }), /아이디어를 먼저/); checks++;
  const plotText = "1. 출항 — 부두, 아침\n등장: 꼬마\n내용: 꼬마가 낚싯대를 메고 배에 오른다.\n대사: \"오늘은 큰 거 잡는다!\"\n\n2. 입질 — 바다 위, 낮\n등장: 꼬마, 문어\n내용: 거대한 문어가 미끼를 문다.\n대사: \"으악!\"\n\n3. 친구 — 해변, 저녁\n등장: 꼬마, 문어\n내용: 둘이 나란히 앉아 웃는다.\n대사: \"내일 또 와.\"";
  calls.length = 0;
  script = [chat("<think>장면을 셋으로 나누자</think>\n" + plotText)];
  r = await B.writePlot({ idea: "바닷가 꼬마가 거대한 문어를 낚다가 친구가 되는 이야기", cast: [{ id: 1, name: "꼬마", look: "boy" }, { id: 2, name: "낚싯대", kind: "prop", look: "rod" }] });
  const plotCall = JSON.parse(calls[0].options.body);
  eq([r.text, r.model, r.cut], [plotText, "glm-4-6", false], "the plot comes back without the model's thinking");
  ok(calls[0].url === "https://text.novelai.net/oa/v1/chat/completions" && calls[0].options.headers.Authorization === "Bearer pst-writer-777" && !calls[0].url.includes("pst-writer"), "NovelAI's chat endpoint with the token in a header, never in the URL");
  ok(plotCall.model === "glm-4-6" && plotCall.max_tokens === 2048 && plotCall.enable_thinking === false && plotCall.messages.length === 2 && plotCall.messages[0].role === "system", "an instruction-following model, the longest answer NovelAI allows, no thinking to eat it, rules as the system message");
  ok(/이야기의 플롯\(줄거리 설계\)을 짜는 작가/.test(plotCall.messages[0].content) && /소설 문장으로 길게 풀어 쓰지 마/.test(plotCall.messages[0].content), "the plotter rules: general audience, fill the shape, not prose");
  ok(plotCall.messages[1].content.includes("이 등장인물로 써 (이름 그대로, 생김새는 적힌 태그만 우리말로 풀어서, 적히지 않은 머리색·옷·종족·나이는 지어내지 말고, 성격과 말투는 그대로 살려서):\n- 꼬마: boy\n- 낚싯대 (소품): rod\n") && plotCall.messages[1].content.includes("1. 장면 제목 — 장소, 시간"), "asked to, the request carries the cast: names and looks, and the plot format");
  ok(plotCall.messages[1].content.endsWith("아이디어:\n바닷가 꼬마가 거대한 문어를 낚다가 친구가 되는 이야기\n/nothink") && plotCall.messages[1].content.includes("아이디어에 나온 인물(이름, 성격, 말투, 관계), 장소, 시대, 사건은 바꾸지 말고 그대로 살려."),
    "the idea comes last, with the rule that its people, places and events are kept");
  // without the cast list (the writer's default), the idea alone decides who is in the story
  calls.length = 0;
  script = [chat(plotText)];
  await B.writePlot({ idea: "지수는 겁 많은 고양이 수인 사진가. 교회 종탑에서 유령을 찍는다.", cast: [] });
  const ideaOnly = JSON.parse(calls[0].options.body).messages[1].content;
  ok(!ideaOnly.includes("이 등장인물로 써") && !ideaOnly.includes("꼬마") && ideaOnly.endsWith("아이디어:\n지수는 겁 많은 고양이 수인 사진가. 교회 종탑에서 유령을 찍는다.\n/nothink"), "without the cast list, no names are pushed into the idea");
  eq(B.plotScenes(plotText).map((t) => t.split("\n")[0]), ["1. 출항 — 부두, 아침", "2. 입질 — 바다 위, 낮", "3. 친구 — 해변, 저녁"], "a plot splits into its scenes");
  eq([B.plotScenes("자유롭게 쓴 줄거리 한 덩어리").length, B.plotScenes("").length, B.plotScenes("1) 하나\n2) 둘").length], [1, 0, 2], "a plot in another shape is one block; numbering with ) works too");
  eq(B.plotScenes("제목: 문어 친구\n\n**1. 출항 — 부두**\n내용: 배에 오른다.\n12:30 출발\n\n### 2. 입질\n내용: 3.5배 큰 문어\n\n장면 3: 친구\n내용: 웃는다."),
     ["제목: 문어 친구\n**1. 출항 — 부두**\n내용: 배에 오른다.\n12:30 출발", "### 2. 입질\n내용: 3.5배 큰 문어", "장면 3: 친구\n내용: 웃는다."], "markdown heads and '장면 3:' split too; a title goes with scene 1; times and numbers inside a scene do not split it");
  eq(B.writerText("```\n본문만\n```"), "본문만", "a code fence around the answer is removed");
  // revisions: the current plot and the notes go out; unchanged scenes are to stay word for word
  calls.length = 0;
  script = [chat(plotText.replace("거대한 문어가 미끼를 문다.", "문어가 먼저 미끼로 장난친다."))];
  await assert.rejects(B.revisePlot({ idea: "x", plot: plotText, notes: " " }), /수정사항을 적어/); checks++;
  await assert.rejects(B.revisePlot({ idea: "x", plot: "", notes: "바꿔 줘" }), /고칠 플롯이 없어/); checks++;
  r = await B.revisePlot({ idea: "바닷가 꼬마 이야기", plot: plotText, notes: "2번에서 문어가 먼저 장난치게" });
  const reviseCall = JSON.parse(calls[0].options.body).messages[1].content;
  ok(r.text.includes("문어가 먼저 미끼로 장난친다.") && reviseCall.includes("지금 플롯:\n1. 출항") && reviseCall.endsWith("수정사항:\n2번에서 문어가 먼저 장난치게\n/nothink") && reviseCall.includes("상관없는 장면은 글자 그대로") && reviseCall.includes("아이디어에 나온 인물(이름, 성격"),
    "a revision sends the plot on screen and, last, the notes; it keeps the rest and the idea's people as they are");
  // the novel, one scene at a time, each knowing the end of the one before
  calls.length = 0;
  script = [chat("부두의 아침. 꼬마가 말했다. \"오늘은 큰 거 잡는다!\""), chat("바다 위.", { finish_reason: "length" })];
  const s1 = await B.writeScene({ idea: "i", plot: plotText, scene: B.plotScenes(plotText)[0], index: 0, total: 3 });
  const s2 = await B.writeScene({ idea: "i", plot: plotText, scene: B.plotScenes(plotText)[1], index: 1, total: 3, before: s1.text });
  const sceneCalls = calls.map((c) => JSON.parse(c.options.body).messages[1].content);
  ok(sceneCalls[0].includes("이번에 쓸 부분 (1/3):\n1. 출항") && !sceneCalls[0].includes("바로 앞에 쓴 글") && sceneCalls[1].includes("바로 앞에 쓴 글의 끝부분:\n부두의 아침.") && sceneCalls[1].includes("이 장면만 소설 문장으로") && sceneCalls[1].includes("전체 플롯:\n1. 출항"), "each scene is written with the whole plot and the end of the previous scene");
  ok(s2.cut === true && s1.cut === false, "an answer cut at the length limit is reported");
  ok(sceneCalls.every((c) => c.includes("아이디어에 나온 인물의 성격과 말투를 지켜.") && !c.includes("이 등장인물로 써")), "each scene keeps the idea's characters; no cast list unless asked");
  calls.length = 0;
  script = [chat("장면")];
  await B.writeScene({ idea: "i", plot: plotText, scene: "1. 출항", index: 0, total: 3, cast: [{ id: 1, name: "누리", look: "green lizardfolk", outfit: "raincoat" }] });
  ok(JSON.parse(calls[0].options.body).messages[1].content.includes("이 등장인물로 써 (이름 그대로, 생김새는 적힌 태그만 우리말로 풀어서, 적히지 않은 머리색·옷·종족·나이는 지어내지 말고, 성격과 말투는 그대로 살려서):\n- 누리: green lizardfolk, raincoat\n\n이번에 쓸 부분 (1/3):\n1. 출항") && JSON.parse(calls[0].options.body).messages[1].content.includes("위 등장인물 목록에 적힌 생김새대로만 짧게 묘사해. ‘한 소년’, ‘누군가’처럼 이름 없이 부르지 말고"), "asked to, a scene gets the cast's looks right before the scene (V6.16), with the rule to describe them as written and by name");
  // V6.9: a character's personality from the cast list goes to the writer with the name and look
  calls.length = 0;
  script = [chat(plotText)];
  await B.writePlot({ idea: "누리가 등대 유령을 골탕 먹인다", cast: [{ id: 1, name: "누리", look: "green lizardfolk", personality: "장난꾸러기,\n반말에 바다 말장난" }, { id: 2, name: "등대", kind: "prop", look: "old lighthouse", personality: "x" }] });
  const withNature = JSON.parse(calls[0].options.body).messages[1].content;
  ok(withNature.includes("- 누리: green lizardfolk\n  성격·말투: 장난꾸러기, 반말에 바다 말장난\n- 등대 (소품): old lighthouse\n") && withNature.endsWith("아이디어:\n누리가 등대 유령을 골탕 먹인다\n/nothink"),
    "each character's personality goes with its name and look (props have none); the idea stays last and alone");
  const sheet = "data:image/png;base64," + "iVBORw0KGgo".repeat(10);
  eq(B.normalizeCast([{ id: 1, name: "누리", personality: "  장난꾸러기 ", reference: { image: sheet, width: 512, height: 768 } }, { id: 2, name: "등대", kind: "prop", personality: "x", reference: { image: sheet } }, { id: 3, name: "가짜", reference: { image: "javascript:alert(1)" } }, { id: 4, name: "빈칸", personality: "", reference: null }]),
    [{ id: 1, name: "누리", kind: "character", look: "", outfit: "", personality: "장난꾸러기", reference: { image: sheet, width: 512, height: 768 } }, { id: 2, name: "등대", kind: "prop", look: "", outfit: "" }, { id: 3, name: "가짜", kind: "character", look: "", outfit: "" }, { id: 4, name: "빈칸", kind: "character", look: "", outfit: "" }],
    "characters keep a personality and a picture sheet; props have neither; anything that is not a picture is dropped");
  // V6.12: ties between characters, as the user wrote them, and the idea helper's request
  eq(B.normalizeCast([{ id: 1, name: "누리", relation: "  세라와 같은 마을 " }, { id: 2, name: "등대", kind: "prop", relation: "x" }, { id: 3, name: "세라", relation: "" }]).map((c) => c.relation),
    ["세라와 같은 마을", undefined, undefined], "a character keeps the ties written for it; props and empty ones have none");
  eq(B.reconcileCast([{ id: 1, name: "누리", kind: "character", look: "green", outfit: "", relation: "세라와 같은 마을" }], [{ id: 1, name: "누리", look: "x" }, { id: 2, name: "새 인물", look: "red", relation: "누리의 원수", personality: "못됨" }]).cast.map((c) => [c.name, c.relation, c.personality]),
    [["누리", "세라와 같은 마을", undefined], ["새 인물", undefined, undefined]], "the planner cannot give a newcomer ties or a personality; the user's stay");
  // V6.12.1: the look negative (외모 네거티브) is kept for characters, never comes from the planner, and only goes with pictures
  eq(B.normalizeCast([{ id: 1, name: "누리", negative: "  human ears, hair " }, { id: 2, name: "등대", kind: "prop", negative: "x" }, { id: 3, name: "세라", negative: "" }, { id: 4, name: "길게", negative: "a".repeat(1200) }]).map((c) => c.negative && c.negative.length > 40 ? c.negative.length : c.negative),
    ["human ears, hair", undefined, undefined, 1000], "a character keeps its look negative, trimmed and at most 1000 letters; props and empty ones have none");
  eq(B.reconcileCast([{ id: 1, name: "누리", kind: "character", look: "green", outfit: "", negative: "human ears" }], [{ id: 1, name: "누리", look: "x", negative: "tail" }, { id: 2, name: "새 인물", look: "red", negative: "wings" }]).cast.map((c) => [c.name, c.negative]),
    [["누리", "human ears"], ["새 인물", undefined]], "the planner cannot write a look negative; the user's stays");
  const shyGlobals = { cast: [{ id: 1, name: "누리", kind: "character", look: "green lizardfolk", negative: "human ears, hair" }] };
  ok([B.storyboardPrompt("s", 1, 2, 3, "rtl", shyGlobals), B.chatPlanPrompt("s", 1, 2, 3, "rtl", shyGlobals), B.castPrompt("s", shyGlobals), B.outlinePrompt([{ text: "s" }], 1, 2, 3, "rtl", shyGlobals)].every((x) => String(x).includes("green lizardfolk") && !String(x).includes("human ears")),
    "the planning prompts show the look but never the look negative");
  ok(!B.ideaPrompt({ cast: shyGlobals.cast, place: "숲", event: "저주" }).includes("human ears"), "nor does the idea writer");
  calls.length = 0;
  script = [chat(plotText)];
  await B.writePlot({ idea: "둘이 낚시를 간다", cast: [{ id: 1, name: "누리", look: "green lizardfolk", relation: "세라와\n같은 마을에서 자람" }, { id: 2, name: "세라", look: "fox furry" }] });
  ok(JSON.parse(calls[0].options.body).messages[1].content.includes("성격과 말투는 그대로 살려서, 관계는 적힌 그대로):\n- 누리: green lizardfolk\n  관계: 세라와 같은 마을에서 자람\n- 세라: fox furry\n"), "written ties go to the plot writer with the character");
  const ideaCast = [{ id: 1, name: "누리", look: "green lizardfolk, scales", outfit: "red scarf", personality: "장난꾸러기. 반말", relation: "세라와 같은 마을" }, { id: 2, name: "세라", look: "fox furry" }, { id: 3, name: "낚싯대", kind: "prop", look: "rod" }];
  calls.length = 0;
  script = [chat('<think></think>아이디어: "해저 왕국 축제를 돕던 누리와 세라 앞에서\n산호가 마법을 터뜨린다."')];
  r = await B.writeIdea({ cast: ideaCast, place: "해저 왕국", event: "감정에 반응하는 마법" });
  eq([r.text, r.model], ["해저 왕국 축제를 돕던 누리와 세라 앞에서 산호가 마법을 터뜨린다.", "glm-4-6"], "the idea comes back as one plain paragraph: no label, no quotes, no line breaks");
  const ideaBody = JSON.parse(calls[0].options.body), ideaAsk = ideaBody.messages[1].content;
  ok(calls[0].url === "https://text.novelai.net/oa/v1/chat/completions" && ideaBody.max_tokens === 600 && ideaBody.messages[0].content.startsWith("너는 일반 독자용 만화의 이야기 아이디어를 내는 작가야."), "it is one short NovelAI text request, for a general-audience manga");
  ok(ideaAsk.includes("장소: 해저 왕국\n사건: 감정에 반응하는 마법\n") && ideaAsk.includes("- 누리: green lizardfolk, scales, red scarf\n  성격·말투: 장난꾸러기. 반말\n  관계: 세라와 같은 마을\n- 세라: fox furry") && !ideaAsk.includes("낚싯대"),
    "it carries the place, the event and every character with look, personality and ties (props are left out)");
  ok(["소재를 등장인물에 맞춰. 소재에 맞추려고 등장인물의 성격, 말투, 종족, 몸의 특징을 바꾸지 마.", "위 등장인물 2명을 모두, 적힌 이름 그대로 등장시켜. 빠뜨리지 말고, 주요 인물을 새로 만들지도 마.", "관계가 적혀 있지 않은 인물끼리는 관계를 정하지 마", "자연스러운 이유와 사건이 일어나는 계기", "결말은 쓰지 마.", "한두 문장"].every((s) => ideaAsk.includes(s)) && !ideaAsk.includes("다른 방향으로"),
    "with the rules: fit the material to the characters, everyone named and nobody added, no invented ties, a reason and a trigger, no ending, one or two sentences");
  const themeAsk = B.ideaPrompt({ cast: ideaCast.slice(1, 2), theme: "마법의 거울", avoid: "세라가 거울을 줍는다." });
  ok(themeAsk.includes("주제: 마법의 거울\n") && !themeAsk.includes("장소:") && themeAsk.includes("위 등장인물 1명을") && !themeAsk.includes("관계가 적혀 있지 않은") && themeAsk.endsWith("- 아래 아이디어와는 다른 방향으로 써:\n세라가 거울을 줍는다."),
    "a theme goes in place of place and event; one character needs no rule about ties; writing again asks for a different direction");
  const nobody = B.ideaPrompt({ cast: [], place: "숲", event: "저주" });
  ok(nobody.includes("이름을 지어내지 말고 ‘주인공’이라고만 써.") && !nobody.includes("위 등장인물") && !nobody.includes("이 등장인물로 써"), "with no characters the lead stays unnamed");
  eq([B.ideaText("1. 누리가 간다."), B.ideaText("- “누리가 간다.”"), B.ideaText("이야기 아이디어: 누리가 간다."), B.ideaText("가".repeat(700)).length], ["누리가 간다.", "누리가 간다.", "누리가 간다.", 600], "list marks, quotes and labels are taken off; an overlong answer is cut");
  calls.length = 0;
  let noSubject = await B.writeIdea({ cast: ideaCast, place: "숲" }).catch((x) => x);
  ok(/소재를 먼저 골라/.test(noSubject.message) && !calls.length, "without a subject nothing is sent");
  script = [chat('""')];
  noSubject = await B.writeIdea({ cast: ideaCast, theme: "마법의 거울" }).catch((x) => x);
  ok(/빈 아이디어/.test(noSubject.message), `an answer with nothing in it is an error, so the old idea stays: ${noSubject.message}`);
  ok(!JSON.stringify(B.castPrompt("누리", { cast: [{ id: 1, name: "누리", personality: "장난꾸러기", reference: { image: sheet } }] })).includes("iVBOR") && !B.castPrompt("누리", { cast: [{ id: 1, name: "누리", personality: "장난꾸러기", reference: { image: sheet } }] }).includes("장난꾸러기"),
    "the sheet and the personality never go to Gemini or Grok with the cast");
  const kept = B.reconcileCast([{ id: 1, name: "누리", look: "blue", personality: "장난꾸러기", reference: { image: sheet } }], [{ id: 1, name: "누리", look: "blue" }, { id: 2, name: "문어", look: "red", personality: "evil", reference: { image: sheet } }]);
  ok(kept.cast[0].personality === "장난꾸러기" && kept.cast[0].reference?.image === sheet && !("personality" in kept.cast[1]) && !("reference" in kept.cast[1]),
    "cast found in the story keeps the user's personality and sheet; a newcomer from the AI brings neither");
  calls.length = 0;
  script = [chat("통째로 쓴 소설")];
  await B.writeScene({ idea: "i", plot: "자유 줄거리", scene: "자유 줄거리", index: 0, total: 1 });
  ok(JSON.parse(calls[0].options.body).messages[1].content.includes("이 플롯 전체를 소설 문장으로 써 줘. 2500~3500자"), "a plot without scenes is written in one go, longer");
  // a model that is gone: the list of models decides, once
  calls.length = 0;
  script = [response(404, { statusCode: 404, message: "Model not found" }), response(200, { object: "list", data: [{ id: "glm-4-5" }, { id: "llama-3-erato-v1" }] }), chat("새 모델로 쓴 플롯")];
  r = await B.writePlot({ idea: "x" });
  eq([r.model, calls[1].url, JSON.parse(calls[2].options.body).model], ["glm-4-5", "https://text.novelai.net/oa/v1/models", "glm-4-5"], "a retired model is replaced by one the token can use");
  calls.length = 0;
  script = [chat("다음 요청")];
  await B.writePlot({ idea: "x" });
  eq([calls.length, JSON.parse(calls[0].options.body).model], [1, "glm-4-5"], "and remembered for this visit");
  for (const [status, words] of [[401, /토큰이 인식되지/], [429, /잠시 뒤/], [500, /서버 오류/]]) {
    script = [response(status, { statusCode: status, message: "pst-writer-777 rejected" })];
    const e = await B.writePlot({ idea: "x" }).catch((x) => x);
    ok(words.test(e.message) && !e.message.includes("pst-writer-777") && e.provider === "NovelAI", `writer HTTP ${status} is explained without the token`);
  }
  // 403 = the model is not part of this subscription tier: another model is tried, then it is explained
  B.configure({ storage: memoryStorage(), reset: true });
  B.keys.set({ novelai: "pst-writer-777" });
  calls.length = 0;
  script = [response(403, { statusCode: 403, message: "Model not allowed" }), response(200, { object: "list", data: [{ id: "glm-4-6" }] })];
  e = await B.writePlot({ idea: "x" }).catch((x) => x);
  ok(/구독 등급에서 쓸 수 없는/.test(e.message) && calls.length === 2, "a model outside the tier, with nothing else to try, is explained as a tier question");
  script = [response(402, { statusCode: 402, message: "no subscription" })];
  ok(/Anlas가 아니라 NovelAI 구독/.test((await B.writePlot({ idea: "x" }).catch((x) => x)).message), "402 explains that writing needs the subscription, not Anlas");
  // ---- reading NovelAI's reply (after the first real run came back as "빈 글"): every shape GLM servers use
  B.configure({ storage: memoryStorage(), reset: true });
  B.keys.set({ novelai: "pst-writer-777" });
  calls.length = 0;
  script = [chat("1. 출항")];
  await B.writePlot({ idea: "x" });
  const quietBody = JSON.parse(calls[0].options.body);
  ok(quietBody.stream === false && quietBody.enable_thinking === false && quietBody.messages[1].content.endsWith("\n/nothink") && !quietBody.messages[0].content.includes("/nothink"),
    "no streaming, no thinking: the flag, plus GLM's own /nothink switch at the end of the request (not in the rules)");
  const reply = (message, finish = "stop") => response(200, { id: "c", object: "chat.completion", model: "glm-4-6", choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", ...message } }] });
  script = [reply({ content: "", reasoning_content: "1. 출항 — 부두\n2. 입질 — 바다" })];
  eq((await B.writePlot({ idea: "x" })).text, "1. 출항 — 부두\n2. 입질 — 바다", "an answer filed under the separate thinking field (no thinking happened) is used");
  script = [reply({ content: null, reasoning_content: "Let me plan the scenes. First, the boy..." }, "length")];
  e = await B.writePlot({ idea: "x" }).catch((x) => x);
  ok(/빈 글/.test(e.message) && /생각하는 데 한 번에 쓸 수 있는 길이를 다 써서/.test(e.message) && e.message.includes("확인용: json · application/json · 끝난 이유 length · 본문 칸 0자 · 생각 41자") && e.message.includes("glm-4-6 · 구조: id(1) object(15) model(7) choices[0].index choices[0].finish_reason(6) choices[0].message.role(9) choices[0].message.content(null) choices[0].message.reasoning_content(41)"),
    `thinking that used up the length is named, with what came back: ${e.message}`);
  script = [reply({ content: "<think>먼저 장면을 나누면, 첫째" }, "length")];
  ok(/생각하는 데 한 번에 쓸 수 있는 길이를 다 써서/.test((await B.writePlot({ idea: "x" }).catch((x) => x)).message), "so is thinking written into the text that never closed");
  script = [reply({ content: "장면부터 나누자</think>\n\n1. 출항" })];
  eq((await B.writePlot({ idea: "x" })).text, "1. 출항", "a closing tag alone (opened by the template) ends the thinking");
  script = [reply({ content: [{ type: "text", text: "1. 출항" }, { type: "text", text: "\n2. 입질" }] })];
  eq((await B.writePlot({ idea: "x" })).text, "1. 출항\n2. 입질", "text sent as a list of parts is joined");
  script = [response(200, { output: "1. 출항" })];
  eq((await B.writePlot({ idea: "x" })).text, "1. 출항", "NovelAI's own {output} shape is read too");
  const sse = ["data: " + JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", content: "1. 출" } }] }), "", "data: " + JSON.stringify({ choices: [{ index: 0, delta: { content: "항" }, finish_reason: "stop" }] }), "", "data: [DONE]", ""].join("\n");
  script = [response(200, sse, "text/event-stream")];
  eq((await B.writePlot({ idea: "x" })).text, "1. 출항", "an event stream is put together");
  script = [response(200, "upstream hiccup", "text/plain")];
  e = await B.writePlot({ idea: "x" }).catch((x) => x);
  ok(/답을 글로 읽지 못했어/.test(e.message) && e.message.includes("확인용: text · text/plain · 끝난 이유 없음 · 본문 칸 0자 · 생각 0자 · 전체 15자 · glm-4-6") && !e.message.includes("구조:"), `a reply that is not chat JSON is described: ${e.message}`);
  // ---- the second real run: a JSON reply of 3,231 characters, finish "stop", and nothing in content or the
  // usual thinking fields. The text was under another name: it is found wherever it is, but never our request.
  script = [reply({ content: "", reasoning_text: "1. 출항 — 부두, 아침\n등장: 누리\n\n2. 입질 — 바다" })];
  r = await B.writePlot({ idea: "바닷가 꼬마 이야기" });
  eq([r.text, r.from], ["1. 출항 — 부두, 아침\n등장: 누리\n\n2. 입질 — 바다", "choices[0].message.reasoning_text"], "text under an unexpected name is found, and where it was is reported");
  script = [reply({ content: { type: "text", text: "1. 출항" } })];
  eq((await B.writePlot({ idea: "x" })).text, "1. 출항", "text sent as one part object is read");
  script = [response(200, { id: "c", object: "chat.completion", model: "glm-4-6", prompt: "[gMASK]<sop><|system|>\n너는 한국어로 이야기의 플롯(줄거리 설계)을 짜는 작가야. 일반 독자용으로 써.\n요청한 형식만 채우고<|user|>\n아이디어:\n바닷가 꼬마 이야기", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "" } }], usage: { prompt_tokens: 120, completion_tokens: 1 } })];
  e = await B.writePlot({ idea: "바닷가 꼬마 이야기" }).catch((x) => x);
  ok(/답은 왔는데 본문 칸이 비어 있었어/.test(e.message) && e.message.includes("구조: id(1) object(15) model(7) prompt(") && e.message.includes("choices[0].message.content(0)") && e.message.includes("usage.prompt_tokens"),
    `our own request coming back is not taken for the answer; the reply's layout is shown: ${e.message}`);
  script = [reply({ content: "", thinking: "Okay, the user wants a plot. Let me count the scenes..." }, "length")];
  e = await B.writePlot({ idea: "x" }).catch((x) => x);
  ok(/생각하는 데 한 번에 쓸 수 있는 길이를 다 써서/.test(e.message) && e.message.includes("생각 55자"), `thinking under another name that used up the length is counted as thinking: ${e.message}`);
  script = [reply({ content: "", output_text: "1. 출항 — 부두\n2. 입질 — 바다 위에서 문어가" }, "length")];
  r = await B.writePlot({ idea: "x" });
  eq([r.text, r.cut, r.from], ["1. 출항 — 부두\n2. 입질 — 바다 위에서 문어가", true, "choices[0].message.output_text"], "an answer under another name that ran out of length is still shown, marked as cut");
  // ---- the third real run showed the cause: NovelAI answers with GLM's token numbers (choices[0].token_ids,
  // 568 of them) and an empty text. They are turned back into text with GLM-4.6's own token table.
  const glmTable = require("fs").readFileSync(require("path").join(__dirname, "../vendor/glm4-tokens.txt"), "utf8").split("\n");
  ok(glmTable.length === 151365 && glmTable[151350] === "<think>" && glmTable[151336] === "<|user|>" && glmTable[220] === "Ġ", "the token table has every GLM-4.6 token in order");
  // token numbers made with the real GLM-4.6 tokenizer (tokenizers library, zai-org/GLM-4.6 tokenizer.json)
  const PLOT_IDS = [151350, 151351, 198, 16, 13, 142630, 147226, 1959, 84698, 142457, 11, 48104, 47670, 101, 198, 150877, 40626, 25, 144728, 226, 27907, 198, 66358, 54685, 25, 330, 56881, 15115, 246, 33542, 45045, 108, 136014, 16221, 94, 16544, 13138, 8955, 11157, 236, 96];
  const PLOT_TEXT = '1. 출항 — 부두, 아침\n등장: 누리\n대사: "오늘은 큰 거 잡는다!" 🎣';
  eq(B.glmDecode([...PLOT_IDS, 151336], glmTable), "<think></think>\n" + PLOT_TEXT, "token numbers become the same text the tokenizer made them from; turn tokens are dropped, <think> tags kept");
  const naiReply = (ids, finish = "stop", answerTokens = ids.length) => response(200, { id: "cmpl-0123456789abcdef01234", object: "chat.completion.chunk", created: 1, model: "glm-4-6",
    choices: [{ index: 0, text: "", token_ids: ids, logprobs: null, finish_reason: finish, matched_stop: null }], usage: { prompt_tokens: 120, completion_tokens: answerTokens, total_tokens: 120 + answerTokens, prompt_tokens_details: null, reasoning_tokens: 0 } });
  calls.length = 0;
  script = [naiReply([...PLOT_IDS, 151336]), response(404, "not found", "text/plain")];
  e = await B.writePlot({ idea: "x" }).catch((x) => x);
  ok(/글자표를 불러오지 못했어/.test(e.message) && calls[1].url === "vendor/glm4-tokens.txt?v=1", `the table is fetched from the site only when NovelAI sends numbers; a failed fetch is explained: ${e.message}`);
  B.configure({ glmTokens: glmTable });
  script = [naiReply([...PLOT_IDS, 151336])];
  r = await B.writePlot({ idea: "x" });
  eq([r.text, r.from, r.cut], [PLOT_TEXT, "token_ids", false], "NovelAI's answer in token numbers is read as text");
  const PROMPT_IDS = [151331, 151333, 151336, 198, 52609, 12796, 88495, 30953, 151337];
  script = [naiReply([...PROMPT_IDS, ...PLOT_IDS], "stop", PLOT_IDS.length)];
  eq((await B.writePlot({ idea: "x" })).text, PLOT_TEXT, "if the request's tokens come back in front, only the answer's own tokens are read");
  script = [naiReply([151350, 16729, 100, 57406, 144071, 151351, 198, 16, 13, 142630, 147226])];
  eq((await B.writePlot({ idea: "x" })).text, "1. 출항", "thinking in token numbers is left out of the answer");
  script = [naiReply([151350, 146595, 120, 142320, 137380, 32146, 17851, 72947, 148741, 226, 32146, 11, 48061, 104, 82976], "length")];
  e = await B.writePlot({ idea: "x" }).catch((x) => x);
  ok(/생각하는 데 한 번에 쓸 수 있는 길이를 다 써서/.test(e.message) && e.message.includes("토큰 15개") && e.message.includes("생각 14자"), `thinking in token numbers that used up the length is explained: ${e.message}`);
  script = [chat("<think>…</think>   ")];
  ok(/빈 글/.test((await B.writePlot({ idea: "x" }).catch((x) => x)).message), "an empty answer is explained");
  // ---- V6.15: a panel with nobody in it (props, scenery) must not get a person; the planner's new tones ----
  {
    const cast15 = [{ id: 1, name: "하람", kind: "character", look: "fox ears, orange fur" }, { id: 2, name: "편지", kind: "prop", look: "sealed envelope, red wax seal" }],
      g15 = { base: "kemono, soft shading", cast: cast15, furry: true, quality: false, ucPreset: "none", negative: "bad hands", width: 832, height: 1216, seed: 5 },
      empty = { summary: "책상 위의 편지", setting: "wooden desk, window light", camera: "close-up", actors: [{ id: 2, tags: "lying on desk" }] },
      composed = B.composePrompt({ globals: g15, panel: empty }),
      sent = B.buildNovelAIPayload({ globals: g15, panel: empty });
    ok(composed.nobody && composed.sceneParts.some((t) => t.tag === "no humans" && t.source.includes("인물 없는 컷")) && composed.scene.endsWith("no humans"), "props only: the scene says nobody is there (a style word in the base tags does not count as somebody)");
    ok(!sent.input.startsWith("fur dataset") && sent.input.includes("sealed envelope") && /1girl, 1boy, solo, person, people, character, anthro, furry$/.test(sent.parameters.negative_prompt) && sent.parameters.negative_prompt.startsWith("bad hands"), "…furry mode does not ask for a furry character there, and people go into the negative prompt after the user's own");
    const withHand = B.composePrompt({ globals: g15, panel: { ...empty, setting: "wooden desk, a hand reaching in" } }), crowd = B.composePrompt({ globals: g15, panel: { ...empty, common: "crowd in the distance" } }), told = B.composePrompt({ globals: g15, panel: { ...empty, common: "no humans, still life" } });
    ok(!withHand.nobody && !crowd.nobody && !withHand.scene.includes("no humans") && B.buildNovelAIPayload({ globals: g15, panel: { ...empty, setting: "a hand reaching in" } }).input.startsWith("fur dataset"), "a hand or a crowd in the tags: somebody is there after all, nothing is added");
    ok(told.nobody && told.scene.split("no humans").length === 2, "‘no humans’ written by hand is not doubled and does not count as somebody");
    const peopled = B.composePrompt({ globals: g15, panel: { ...empty, actors: [{ id: 1, tags: "reading" }, { id: 2, tags: "held in hand" }] } });
    ok(!peopled.nobody && !peopled.scene.includes("no humans") && !/1girl/.test(B.buildNovelAIPayload({ globals: g15, panel: { ...empty, actors: [{ id: 1, tags: "reading" }] } }).parameters.negative_prompt), "a panel with a character is left alone");
    ok(B.composePrompt({ globals: g15, panel: { ...empty, custom: { scene: "desk, letter, 1girl in doorway" } } }).nobody === false && B.composePrompt({ globals: g15, panel: { ...empty, custom: { scene: "desk, letter" } } }).nobody === true, "a scene box rewritten by hand is read for people too");
    ok(B.inspectPrompt({ globals: g15, panel: empty }).extras.every((x) => x.tag !== "fur dataset") && B.inspectPrompt({ globals: g15, panel: { ...empty, actors: [{ id: 1, tags: "reading" }] } }).extras.some((x) => x.tag === "fur dataset"), "the prompt inspector shows the same");
    const styleOnly = B.buildNovelAIPayload({ globals: g15, panel: empty, reference: { base64: "QUJD", type: "style", strength: 0.6 } }).parameters;
    eq([styleOnly.director_reference_descriptions[0].caption.base_caption, styleOnly.director_reference_images.length], ["style", 1], "a sheet lent to a panel with nobody in it goes out as a style reference");
    // tones
    ok(["whisper", "inner"].every((t) => B.FIX_SCHEMA.properties.lines.items.properties.tone.enum.includes(t)) && B.storyboardPrompt("이야기", 1, 2, 3, "rtl", { cast: cast15 }).includes("tone: speech | shout | whisper | thought | inner | narration") && B.chatPlanPrompt("s", 1, 2, 3).includes("drawn as a black balloon") && B.fixPrompt({ globals: g15, panel: empty, request: "x" }).includes("inner (unspoken, heavy or hidden: a black balloon)"), "the planner and the fix are told about whisper and inner");
    const toned = B.applyFix(fixPanelNow, { ...fixedAnswer, lines: [{ speaker: 1, text: "들키면 끝이야", tone: "inner" }, { speaker: 2, text: "저기…", tone: "whisper" }] }, { cast: fixCast, lines: [] });
    eq(toned.lines.map((l) => l.tone), ["inner", "whisper"], "inner and whisper lines are kept as they are");
  }
  // ---- V6.16: the writer keeps to the cast (nobody becomes "a boy" with made-up hair), 소설 고치기, Grok's cost ----
  {
    const cast16 = [{ id: 1, name: "하람", look: "fox, orange fur", personality: "느긋함" }, { id: 2, name: "도윤", look: "" }, { id: 3, name: "랜턴", kind: "prop", look: "old lantern" }, { id: 4, name: "민서" }];
    const plain16 = B.castLine(cast16), furry16 = B.castLine(cast16, { furry: true }), beast16 = B.castLine(cast16, { nonhuman: [1] });
    ok(plain16.includes("- 하람: fox, orange fur\n  성격·말투: 느긋함\n- 도윤: 생김새는 안 적혀 있어 (머리색, 옷, 몸을 지어내지 마)\n- 랜턴 (소품): old lantern\n- 민서: 생김새는 안 적혀 있어") && plain16.includes("적히지 않은 머리색·옷·종족·나이는 지어내지 말고") && !plain16.includes("동물 수인") && !plain16.includes("사람이 아님"),
      "a character without a look is not given one; the list says to invent nothing that is not written");
    ok(furry16.includes("이 만화의 인물은 모두 사람이 아니라 동물 수인(퍼리)이야.") && furry16.includes("‘한 소년’처럼 사람으로 보이게 쓰거나 사람 머리카락·사람 피부로 묘사하지 마.") && !furry16.includes("사람이 아님 ·"), "furry mode: every character is an animal person");
    ok(beast16.includes("- 하람: 사람이 아님 · fox, orange fur") && beast16.includes("‘사람이 아님’이라고 적힌 인물은 생김새에 적힌 종족의 몸으로 묘사하고") && !beast16.includes("- 도윤: 사람이 아님"), "otherwise a character that is not human is marked one by one");
    eq([B.castLine([{ id: 3, name: "랜턴", kind: "prop", look: "lantern" }], { furry: true }).includes("동물 수인"), B.castLine([], { furry: true })], [false, ""], "props alone are no reason to talk about animal people; no cast, no list");
    B.configure({ storage: memoryStorage(), reset: true });
    B.keys.set({ novelai: "pst-writer-777" });
    const plot16 = "1. 동굴 — 동굴 어귀, 아침\n등장: 하람\n내용: 하람이 동굴에 들어간다.";
    calls.length = 0;
    script = [chat("장면"), chat("장면")];
    await B.writeScene({ idea: "하람이 동굴을 탐험한다", plot: plot16, scene: plot16, index: 0, total: 1, cast: cast16.slice(0, 1), furry: true });
    await B.writeScene({ idea: "주인공이 동굴을 탐험한다", plot: plot16, scene: plot16, index: 0, total: 1, cast: [], furry: true });
    const [withCast, noCast] = calls.map((c) => JSON.parse(c.options.body).messages[1].content);
    ok(withCast.indexOf("이 등장인물로 써") > withCast.indexOf("전체 플롯:") && withCast.indexOf("이 등장인물로 써") < withCast.indexOf("이번에 쓸 부분 (1/1)") && withCast.includes("동물 수인(퍼리)") && withCast.includes("이름 없이 부르지 말고"),
      "the cast list comes right before the scene, with furry mode and the rule to name people as listed");
    ok(noCast.includes("이 만화의 인물은 모두 사람이 아니라 동물 수인(퍼리)이야. 사람으로 쓰지 마.\n이번에 쓸 부분") && noCast.includes("아이디어에 나온 인물의 성격과 말투를 지켜."), "furry mode without a list still says the people are animal people");
    calls.length = 0;
    script = [chat(plotText)];
    await B.writePlot({ idea: "하람이 동굴을 탐험한다", cast: cast16.slice(0, 2), furry: true });
    ok(JSON.parse(calls[0].options.body).messages[1].content.includes("동물 수인(퍼리)이야. 생김새에 적힌 종족의 몸"), "and so does the plot writer");
    ok(B.ideaPrompt({ cast: cast16.slice(0, 1), place: "동굴", event: "길을 잃음", furry: true }).includes("동물 수인(퍼리)") && B.ideaPrompt({ cast: [], place: "동굴", event: "길을 잃음", furry: true }).includes("동물 수인(퍼리)이야. 사람으로 쓰지 마.\n등장인물은 아직 정해지지 않았어"), "and the idea helper");
    // the novel cut into parts that join back into it
    const para16 = (n) => Array.from({ length: n }, (_, k) => `${k + 1}번째 문단. ` + "하람이 걸었다. ".repeat(10 + (k % 4) * 8)).join("\n\n");
    for (const text of [para16(3), para16(14), para16(40) + "\n", "긴 문장입니다. ".repeat(500), "가".repeat(5000), "\n\n" + para16(6)]) {
      const parts = B.novelParts(text);
      ok(parts.join("") === text && parts.every((p) => p.length <= 1600) && (text.length < 1560 || parts.length > 1), `a novel of ${text.length} letters is cut into ${parts.length} parts that join back into it`);
    }
    eq([B.novelParts("").length, B.novelParts(" \n ").length, B.novelParts("짧다.").length], [0, 0, 1], "nothing to cut, or one short part");
    const cuts16 = B.novelParts(para16(14));
    ok(cuts16.slice(0, -1).every((p) => /\n$/.test(p)), "parts end where a paragraph ends");
    // revising one part
    const novel16 = cuts16.join(""), second = cuts16[1];
    calls.length = 0;
    script = [chat("그대로"), chat("“그대로.”"), chat(second.trim()), chat("고친 부분 (2/3):\n하람이 뛰었다. \"서둘러!\""), chat("하람이 뛰었다.", { finish_reason: "length" })];
    const ask16 = (extra = {}) => B.reviseNovelPart({ idea: "동굴 탐험", plot: plot16, novel: novel16, part: second, index: 1, total: cuts16.length, notes: "대사를 더 급하게", cast: cast16.slice(0, 1), furry: true, ...extra });
    const sameA = await ask16(), sameB = await ask16(), sameC = await ask16(), changed16 = await ask16(), cut16 = await ask16();
    ok(sameA.same && sameB.same && sameC.same && [sameA, sameB, sameC].every((r) => r.text === second), "‘그대로’ (with or without quotes) or the same words: the part stays exactly as it was");
    eq([changed16.same, changed16.text.trim(), changed16.text.endsWith("\n\n")], [false, "하람이 뛰었다. \"서둘러!\"", second.endsWith("\n\n")], "a revised part comes back without the label, with the part's own blank lines");
    ok(cut16.same && cut16.cut && cut16.text === second, "an answer cut at the length limit is not used: the part stays");
    const asked16 = JSON.parse(calls[0].options.body).messages[1].content;
    ok(asked16.includes(`고칠 부분 (2/${cuts16.length}):\n${second.trim()}\n\n수정사항:\n대사를 더 급하게`) && asked16.includes("소설 전체 (참고용):\n" + novel16.slice(0, 40)) && asked16.includes("다른 말 없이 ‘그대로’라고만 답해") && asked16.includes("앞의 1부분은 이미 고쳤어") && asked16.includes("이 등장인물로 써") && asked16.includes("동물 수인(퍼리)") && asked16.includes("전체 플롯:\n1. 동굴"),
      "the request: the plot, the whole novel, the cast, the part, the notes, and the rules (answer ‘그대로’ if nothing applies; do not repeat what earlier parts already did)");
    ok(JSON.parse(calls[0].options.body).max_tokens === 2048 && JSON.parse(calls[0].options.body).temperature === 0.6, "NovelAI's longest answer (2,048 tokens, its limit), and as steady (low temperature) as a plot revision");
    calls.length = 0;
    await assert.rejects(ask16({ notes: "  " }), /소설 수정사항을 적어/); checks++;
    eq([(await ask16({ part: "  \n" })).same, calls.length], [true, 0], "an empty part is not sent");
    const long16 = "가".repeat(30000) + second + "나".repeat(30000);
    script = [chat("그대로")];
    await B.reviseNovelPart({ novel: long16, part: second, index: 5, total: 9, notes: "x" });
    const around = JSON.parse(calls[0].options.body).messages[1].content;
    ok(around.length < 20000 && around.includes(second.trim().slice(0, 30)) && !around.includes("전체 플롯:"), "a very long novel is shown around the part only; no plot, no plot heading");
    // Grok: the cost xAI writes on each answer reaches the page, also when the answer is no good
    const costs = [];
    B.onCost((c) => costs.push(c));
    B.configure({ storage: memoryStorage(), reset: true });
    B.keys.set({ grok: "xai-test-0000", planner: "grok", grokModel: "grok-4.7" });
    const priced = (obj, usage, finish = "stop") => response(200, { model: "grok-4.7", choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content: JSON.stringify(obj) } }], usage });
    script = [grokList(xaiModels), priced({ ok: true }, { prompt_tokens: 120, completion_tokens: 8, total_tokens: 400, cost_in_usd_ticks: 37756000 })];
    await B.checkGrok();
    eq(costs.map((c) => [c.provider, c.ticks, c.model]), [["grok", 37756000, "grok-4.7"]], "a Grok answer's cost_in_usd_ticks is passed on to the page");
    script = [grokList(xaiModels), priced({ ok: true }, { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 })];
    await B.checkGrok();
    script = [grokList(xaiModels), priced({}, { total_tokens: 900, cost_in_usd_ticks: 52000000 }, "length")];
    await B.checkGrok().catch(() => {});
    eq(costs.map((c) => c.ticks), [37756000, null, 52000000], "an answer without a cost says so (null); an answer that is no good was still paid for");
    B.onCost((c) => {
      throw Error("broken page");
    });
    script = [grokList(xaiModels), priced({ ok: true }, { cost_in_usd_ticks: 1 })];
    ok((await B.checkGrok()).ok, "the page's bookkeeping never stops an answer");
    B.onCost(null);
    // ---- V6.18: Grok as the prose writer, the style settings, continuation, and 소설 점검 ----
    B.configure({ storage: memoryStorage(), reset: true });
    B.keys.set({ grok: "xai-test-0000", grokModel: "grok-4.7" });
    eq(B.keys.status().writer, "novelai", "NovelAI writes the novel even with a Grok key in (V6.18.1); Grok is reached only when a call names it");
    const gtext = (text, finish = "stop", model = "grok-4.5") => response(200, { model, choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content: text } }], usage: { total_tokens: 100 } });
    calls.length = 0;
    script = [gtext("말투:\n- 하람: 반말 / 예) \"가자!\"\n\n1. 출항 — 부두, 아침\n등장: 하람\n\n2. 입질 — 바다")];
    r = await B.writePlot({ idea: "바닷가 아이", style: { genre: "코미디", length: "long" }, provider: "grok" });
    const gbody = JSON.parse(calls[0].options.body);
    ok(calls[0].url === "https://api.x.ai/v1/chat/completions" && calls[0].options.headers.Authorization === "Bearer xai-test-0000" && !calls[0].url.includes("xai-test"), "a call that names Grok goes to Grok, key in a header");
    ok(gbody.response_format.type === "text" && !gbody.response_format.json_schema && gbody.reasoning_effort === "low" && gbody.max_completion_tokens === 4096 && gbody.model === "grok-4.5" && gbody.deferred === true,
      "Grok writes plain prose with thinking kept low, room for a whole plot, on grok-4.5 first, handed over so a phone can leave the page");
    ok(/플롯\(줄거리 설계\)/.test(gbody.messages[0].content) && gbody.messages[1].content.includes("문체 설정 (지켜 줘): 장르는 코미디") && gbody.messages[1].content.endsWith("아이디어:\n바닷가 아이"), "the style line and idea reach Grok; no /nothink is appended for Grok");
    ok(["맨 앞에 ‘말투:’ 칸을 두고", "시작 → 사건 → 방해 → 선택 → 반전 → 마무리", "원하는 것:", "방해:", "끝:", "약속은 마무리에서 반드시 매듭지어", "뻔한 전개는 인물의 성격에 맞게 한 번 비틀어"].every((t) => gbody.messages[1].content.includes(t)),
      "the plot asks for the voices first, the arc, and a want, an obstacle and a change in every scene");
    eq([r.model, r.cut], ["grok-4.5", false], "the plot comes back with the Grok model that wrote it");
    eq(B.plotScenes(r.text), ["1. 출항 — 부두, 아침\n등장: 하람", "2. 입질 — 바다"], "the 말투 block is not a scene of its own, nor glued onto scene 1");
    eq(B.plotScenes("제목: 바다\n\n1. 출항\n\n2. 입질"), ["제목: 바다\n1. 출항", "2. 입질"], "a title before scene 1 still goes with scene 1");
    calls.length = 0;
    script = [gtext("부두의 아침. \"가자!\"")];
    await B.writeScene({ idea: "i", plot: "1. 출항", scene: "1. 출항", index: 0, total: 3, before: "옛".repeat(500) + "새".repeat(12000), style: { length: "short", pov: "3인칭" }, provider: "grok" });
    const gscene = JSON.parse(calls[0].options.body);
    ok(gscene.max_completion_tokens === 6144 && gscene.messages[1].content.includes("이 장면만 소설 문장으로 써 줘. 900~1300자") && gscene.messages[1].content.includes("시점은 3인칭") && !gscene.messages[1].content.includes("장소와 시간을 밝혀"),
      "a Grok scene: a bigger budget, the short length, the chosen point of view, and no manga place-and-time rule");
    ok(gscene.messages[1].content.includes("바로 앞에 쓴 글의 끝부분:\n" + "새".repeat(12000) + "\n\n") && !gscene.messages[1].content.includes("옛"), "Grok reads the last 12,000 characters already written, so promises and things carried are not forgotten");
    ok(["속마음을 다 털어놓는 대사는 빼", "플롯의 ‘말투’대로", "인물이 원하는 걸 쉽게 얻게 하지 마", "다음 장면 일은 미리 쓰지 마"].every((t) => gscene.messages[1].content.includes(t)) && /끝에 교훈이나 요약을 붙이지 말고/.test(gscene.messages[0].content) && /행동이나 대사로 시작해/.test(gscene.messages[0].content),
      "the scene rules: voices from the plot, no confessing dialogue, nothing won easily, no running ahead; the novelist starts on action and ends without a moral");
    calls.length = 0;
    script = [gtext("끊긴 데서 이어지는 부분이야.")];
    const cont = await B.continueScene({ idea: "i", plot: "p", scene: "1. 출항", soFar: "짧게 끝난 장면이었다.", provider: "grok" });
    ok(cont.text === "끊긴 데서 이어지는 부분이야." && JSON.parse(calls[0].options.body).messages[1].content.includes("이어서 더 써") && JSON.parse(calls[0].options.body).messages[1].content.includes("지금까지 쓴 이 장면:\n짧게 끝난 장면이었다."), "a short scene is carried on from where it stopped");
    calls.length = 0;
    script = [gtext("2번째 장면: 아픈 동생을 두고 주인공이 그냥 잠들어 버림 — 앞의 약속과 어긋남.")];
    const bad = await B.checkNovel({ idea: "i", plot: "p", novel: "한참 긴 소설 본문. ".repeat(6), provider: "grok" });
    const checkBody = JSON.parse(calls[0].options.body);
    ok(!bad.ok && /어긋남/.test(bad.notes) && checkBody.reasoning_effort === "medium" && checkBody.max_completion_tokens === 3072 && checkBody.messages[1].content.includes("앞뒤가 안 맞는 곳만"), "소설 점검 reads harder (medium) and hands back the contradictions it finds as notes");
    calls.length = 0;
    script = [gtext("없음")];
    const good = await B.checkNovel({ idea: "i", plot: "p", novel: "짧은 소설", provider: "grok" });
    ok(good.ok && good.notes === "", "when nothing is wrong it answers ‘없음’ and leaves the notes empty");
    // grok-4.5 is not there for this key: the planner's model writes, and 4.5 is not asked again this visit
    B.configure({ reset: true });
    calls.length = 0;
    script = [response(404, { code: "Some requested entity was not found", error: "The model grok-4.5 does not exist or your team does not have access to it." }), gtext("1. 다시", "stop", "grok-4.7"), gtext("2. 또", "stop", "grok-4.7")];
    r = await B.writePlot({ idea: "x", provider: "grok" });
    eq([r.model, calls.length, JSON.parse(calls[1].options.body).model], ["grok-4.7", 2, "grok-4.7"], "a missing grok-4.5 falls back to the planner's model");
    await B.writePlot({ idea: "y", provider: "grok" });
    eq([calls.length, JSON.parse(calls[2].options.body).model, B.writerAutoModel("grok")], [3, "grok-4.7", "grok-4.7"], "and it is not tried again this visit");
    // a model chosen for writing goes first
    B.configure({ reset: true });
    B.keys.set({ writerGrok: "grok-4.6" });
    calls.length = 0;
    script = [gtext("1. 고른 모델", "stop", "grok-4.6")];
    r = await B.writePlot({ idea: "x", provider: "grok" });
    eq([r.model, JSON.parse(calls[0].options.body).model, B.keys.status().writerGrok], ["grok-4.6", "grok-4.6", "grok-4.6"], "a model chosen for writing (소설 쓰는 모델) is used");
    assert.throws(() => B.keys.set({ writerGrok: "grok 4!" }), /소설 쓰는 모델 이름/); checks++;
    B.keys.remove("writerGrok");
    // the list for the 모델 picker: a key without grok-4.5 shows what it has, and "자동" then means the planner's model
    B.configure({ reset: true });
    calls.length = 0;
    script = [grokList([{ id: "grok-4.7", aliases: [], input_modalities: ["text", "image"], output_modalities: ["text"] }, { id: "grok-imagine-image", aliases: [], input_modalities: ["text"], output_modalities: ["image"] }])];
    eq([await B.writerModels("grok"), B.writerAutoModel("grok")], [["grok-4.7"], "grok-4.7"], "the picker lists the key's text models; without 4.5 on the list, 자동 means the planner's model");
    B.configure({ reset: true });
    script = [grokList([{ id: "grok-4.7", aliases: [] }, { id: "grok-4.5", aliases: [] }])];
    eq([await B.writerModels("grok"), B.writerAutoModel("grok")], [["grok-4.7", "grok-4.5"], "grok-4.5"], "with 4.5 on the list, 자동 means 4.5");
    script = [response(500, { error: "x" })];
    B.configure({ reset: true });
    eq(await B.writerModels("grok"), [], "no list, no names (the picker keeps 자동 only)");
    // a saved "grok" writer choice (V6.18) no longer moves the default: NovelAI writes, and needs its own token
    B.keys.set({ writer: "grok" });
    eq(B.keys.status().writer, "novelai", "a writer choice saved by V6.18 is passed over");
    await assert.rejects(B.writePlot({ idea: "x" }), /NovelAI 토큰을/); checks++;
    // on NovelAI: at most 2,048 tokens of answer, and the last 3,000 characters of what was written
    B.keys.set({ novelai: "pst-not-a-real-token-0000" });
    calls.length = 0;
    script = [chat("부두의 아침.")];
    await B.writeScene({ idea: "i", plot: "1. 출항", scene: "1. 출항", index: 1, total: 3, before: "옛".repeat(500) + "새".repeat(3000) });
    const nscene = JSON.parse(calls[0].options.body);
    ok(calls[0].url === "https://text.novelai.net/oa/v1/chat/completions" && nscene.max_tokens === 2048 && nscene.messages[1].content.includes("바로 앞에 쓴 글의 끝부분:\n" + "새".repeat(3000) + "\n\n") && !nscene.messages[1].content.includes("옛"),
      "a NovelAI scene asks for no more than NovelAI gives (2,048 tokens) and reads the last 3,000 characters");
    eq(B.writerAutoModel("novelai"), "glm-4-6", "자동 on NovelAI is GLM-4.6");
    // a NovelAI model chosen for writing (e.g. one the list shows) goes first; one the token cannot use falls back to GLM-4.6
    B.keys.set({ writerNai: "xialong-test" });
    calls.length = 0;
    script = [response(404, { statusCode: 404, message: "Model not found" }), chat("1. GLM으로")];
    r = await B.writePlot({ idea: "x" });
    eq([JSON.parse(calls[0].options.body).model, JSON.parse(calls[1].options.body).model, r.model], ["xialong-test", "glm-4-6", "glm-4-6"], "a chosen NovelAI model is tried first and falls back to GLM-4.6");
    calls.length = 0;
    script = [chat("1. 바로 GLM")];
    await B.writePlot({ idea: "x" });
    eq([calls.length, JSON.parse(calls[0].options.body).model], [1, "glm-4-6"], "and is not tried again this visit");
    B.keys.remove("writerNai");
    calls.length = 0;
    script = [response(200, { object: "list", data: [{ id: "glm-4-6" }, { id: "xialong-test" }] })];
    eq(await B.writerModels("novelai"), ["glm-4-6", "xialong-test"], "the NovelAI picker lists what the token's model list says");
    // calling with provider:"grok" ignores the saved NovelAI choice (the Grok key is in)
    calls.length = 0;
    script = [gtext("1. 다시 Grok")];
    await B.writePlot({ idea: "x", provider: "grok" });
    ok(calls[0].url === "https://api.x.ai/v1/chat/completions", "an explicit provider on the call wins over the saved choice");
  }
  {
    // ---- V6.19: more sheets of a character, the sheet a panel gets, sheets planned with the cast and drawn here ----
    const pic = (n) => "data:image/jpeg;base64," + "AAAA".repeat(n);
    const [haram, rod] = B.normalizeCast([
      { id: 1, name: "하람", kind: "character", look: "boy, short black hair", outfit: "grey hoodie, jeans", reference: { image: pic(1), width: 10, height: 10, made: "ai", extra: 1 },
        sheets: [{ id: 1, name: "축구복", slot: "outfit", tags: "blue soccer uniform, white shorts", image: pic(2), made: "ai" }, { id: 1, name: "꼬리", slot: "tag", tags: "fluffy tail, glowing mark", image: pic(3) },
                 { name: "붕대", slot: "body", tags: "bandaged arm" }, { slot: "nonsense", name: "x" }, {}, { image: "javascript:alert(1)" }, null] },
      { id: 2, name: "낚싯대", kind: "prop", look: "wooden rod", sheets: [{ name: "x", tags: "y" }], reference: { image: pic(1) } },
    ]);
    eq(haram.sheets.map((v) => [v.id, v.name, v.slot, v.tags, !!v.image, v.made || ""]),
      [[1, "축구복", "outfit", "blue soccer uniform, white shorts", true, "ai"], [2, "꼬리", "tag", "fluffy tail, glowing mark", true, ""], [3, "붕대", "body", "bandaged arm", false, ""], [4, "x", "outfit", "", false, ""]],
      "extra sheets are cleaned: ids made unique, an unknown kind becomes outfit, empty or non-picture entries dropped");
    eq([haram.reference.made, "extra" in haram.reference, "sheets" in rod, "reference" in rod], ["ai", false, false, false], "a sheet drawn here is marked; a prop has no sheets");
    eq(B.normalizeCast([{ id: 1, name: "a", sheets: Array.from({ length: 12 }, (_, i) => ({ name: "s" + i })) }])[0].sheets.length, B.MAX_SHEETS, "at most MAX_SHEETS extra sheets a character");
    const got = (actor, options) => { const r = B.pickSheet(haram, actor, options); return r ? [r.sheet?.name || "기본", r.styleOnly] : null; };
    eq(got({ states: [], tags: "running" }), ["기본", false], "nothing special in the panel: the basic sheet, as the character");
    eq(got({ states: [{ slot: "outfit", tags: "soccer uniform" }] }), ["축구복", false], "the outfit worn has a sheet: that sheet");
    eq(got({ states: [{ slot: "outfit", tags: "blue pajamas" }] }), ["기본", true], "other clothes and no sheet of them: the basic sheet for its style only");
    eq(got({ states: [{ slot: "outfit", tags: "blue pajamas" }] }, { outfitStyle: false }), ["기본", false], "that can be switched off");
    eq(got({ states: [{ slot: "outfit", tags: "grey hoodie, jeans" }] }), ["기본", false], "the normal outfit written again is not a change of clothes");
    eq(got({ states: [{ slot: "outfit", tags: "soccer uniform" }], tags: "{{wagging fluffy tail}}, smile" }), ["꼬리", false], "the user's own tag sheet goes first when one of its tags is in the panel, emphasis marks or not");
    eq(got({ states: [{ slot: "removed", tags: "fluffy tail" }, { slot: "body", tags: "bandaged arm" }] }), ["기본", false], "what was taken off is not in the panel; a sheet without a picture cannot be used");
    eq(B.pickSheet({ ...haram, outfit: "" }, { states: [{ slot: "outfit", tags: "blue pajamas" }] }).styleOnly, false, "no normal outfit on the cast entry: nothing to compare with, the basic sheet stays a character reference");
    eq([B.pickSheet({ ...haram, reference: undefined }, { states: [] }), B.pickSheet(rod, { states: [] }), B.pickSheet(null, {})], [null, null, null], "no basic sheet and nothing that fits, a prop, nobody: no picture");
    eq([B.sheetOverlap("blue soccer uniform, white shorts", "soccer uniform"), B.sheetOverlap("soccer uniform", "school uniform"), B.sheetOverlap("white swimsuit", "black swimsuit"), B.sheetOverlap("", "x")], [1, 0.5, 1, 0],
      "tag lists are compared by their words, colours aside");
    // the request for a sheet
    const sg = { base: "anime", width: 832, height: 1216, seed: 5, cast: [haram, rod] };
    const basic = B.composePrompt(B.sheetBody({ globals: sg, castId: 1 })), outfit = B.sheetBody({ globals: sg, castId: 1, sheetId: 1 });
    ok(basic.scene === "anime, character sheet, reference sheet, solo, multiple views, front view, from side, from behind, full body, standing, simple background, white background" && basic.characters[0].caption === "boy, short black hair, grey hoodie, jeans",
      "the basic sheet: the character alone in three views on white, with the look and the normal outfit");
    ok(B.composePrompt(outfit).characters[0].caption === "boy, short black hair, {{blue soccer uniform}}, {{white shorts}}" && [outfit.globals.width, outfit.globals.height, outfit.globals.seed] + "" === "1216,832,-1" && sg.width === 832,
      "an outfit sheet leaves the normal outfit out, as a panel would; landscape, a seed of its own, the project's own size untouched");
    assert.throws(() => B.sheetBody({ globals: sg, castId: 1, sheetId: 2 }), /‘태그’로 고르는 시트는 여기서 그리지 않아/); checks++;
    assert.throws(() => B.sheetBody({ globals: sg, castId: 1, sheetId: 4 }), /태그로 먼저 적어 줘/); checks++;
    assert.throws(() => B.sheetBody({ globals: sg, castId: 2 }), /인물을 찾지 못했어/); checks++;
    assert.throws(() => B.sheetBody({ globals: { cast: [{ id: 1, name: "빈" }] }, castId: 1 }), /고정 외형이 비어 있어/); checks++;
    // what the planning AIs are told
    const sheetPrompt = B.storyboardPrompt("s", 1, 2, 3, "rtl", { cast: [haram, rod] });
    ok(sheetPrompt.includes('"sheets":[{"slot":"outfit","tags":"blue soccer uniform, white shorts"},{"slot":"body","tags":"bandaged arm"}]') && !sheetPrompt.includes("fluffy tail") && !sheetPrompt.includes(pic(2)),
      "the planner sees the outfit and body sheets as slot and tags; the user's tag sheets and every picture stay here");
    ok(/A cast entry may list "sheets"[\s\S]*write that state with the sheet's slot and its tags exactly as listed/.test(sheetPrompt), "and is told to write such a state in the sheet's own words");
    ok(/WHAT IS IN VIEW IS NEVER LEFT OUT\./.test(sheetPrompt) && sheetPrompt.includes("a tail, wings, horns, animal ears, fins, claws, a scar, a wound, a bandage, a tattoo, bare feet") && /its tag MUST be in this panel/.test(sheetPrompt) && /Do not drop it to keep the tags short/.test(sheetPrompt),
      "a visible body feature may not be dropped from a panel's tags");
    ok(!B.storyboardPrompt("s", 1, 2, 3, "rtl", castGlobals).includes('"sheets":['), "a cast without extra sheets is listed as before");
    // 소설에서 뽑기 plans the sheets along with the cast
    B.configure({ storage: memoryStorage(), reset: true });
    B.keys.set({ grok: "xai-test-0000", grokModel: "grok-4.7", planner: "grok" });
    calls.length = 0;
    script = [grokAnswer({
      cast: [{ id: 1, name: "하람", kind: "character", look: "ignored" }, { id: 5, name: "여우", kind: "character", look: "red fox", outfit: "" }, { id: 6, name: "공", kind: "prop", look: "soccer ball" }],
      sheets: [{ cast: 1, slot: "outfit", name: "잠옷", tags: "blue pajamas" }, { cast: 1, slot: "outfit", name: "또 축구복", tags: "soccer uniform" }, { cast: 1, slot: "outfit", name: "평소", tags: "grey hoodie, jeans" },
               { cast: 5, slot: "body", name: "변신", tags: "nine tails, glowing eyes" }, { cast: 5, slot: "tag", name: "", tags: "red scarf" }, { cast: 5, slot: "body", name: "셋째", tags: "giant size" },
               { cast: 6, slot: "outfit", name: "공", tags: "x" }, { cast: 99, tags: "y" }, { cast: 5 }, "junk"],
    })];
    const found = await B.castWithAI({ story: "하람이 축구를 한다.", globals: { cast: [haram] } });
    const fox = found.cast.find((c) => c.name === "여우").id;
    eq(found.sheets, [{ cast: 1, slot: "outfit", name: "잠옷", tags: "blue pajamas" }, { cast: fox, slot: "body", name: "변신", tags: "nine tails, glowing eyes" }, { cast: fox, slot: "outfit", name: "red scarf", tags: "red scarf" }],
      "planned sheets come back under the editor's ids: not the ones already there or equal to the normal outfit, not for props or unknown ids, two a character at most, never a tag sheet");
    const castAsk = JSON.stringify(JSON.parse(calls[0].options.body));
    ok(castAsk.includes("sheets: reference sheets to draw before the panels") && castAsk.includes("COMPLETE change of clothes") && castAsk.includes('\\"sheets\\":[{\\"cast\\":1,\\"slot\\":\\"outfit\\"') && !castAsk.includes("fluffy tail"),
      "the cast request asks which extra sheets the story calls for, without the user's own tag sheets");
    eq(B.plannedSheets("nope", found.cast, new Map()), [], "an answer without a sheet list plans none");
  }
  console.log(`PASS: ${checks} backend assertions (prompts, parsing, NovelAI request, ZIP, keys, errors, Grok, story writer).`);
})().catch((e) => { console.error(e); process.exit(1); });
