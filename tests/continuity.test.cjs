/* Continuity between panels, tested with ordinary cases: a jacket taken off, getting wet in the rain,
   an umbrella handed over and put away, changing into pajamas, a mouth that opens and closes.
   The planner's answer is simulated, including the mistakes a language model typically makes. */
const assert = require("node:assert/strict");
const B = require("../backend.js"), P = require("../project.js");
let checks = 0;
const ok = (v, m) => (checks++, assert.ok(v, m));
const eq = (a, b, m) => (checks++, assert.deepEqual(a, b, m));

const cast = [
  { id: 1, name: "지호", kind: "character", look: "boy, short brown hair, green eyes", outfit: "black jacket, white shirt, blue jeans, white sneakers" },
  { id: 2, name: "미나", kind: "character", look: "girl, long black hair, brown eyes", outfit: "yellow raincoat, red boots" },
  { id: 3, name: "우산", kind: "prop", look: "red umbrella", outfit: "" },
];
const row = (slot, tags, status) => ({ slot, tags, status });
const jiho = (tags, states, side = "auto") => ({ id: 1, tags, states, side });
const answer = {
  cast,
  scenes: [{ id: 1, name: "비 오는 거리", tags: "street, rain, evening" }, { id: 2, name: "집 안", tags: "living room, warm light" }, { id: 3, name: "다음 날 아침", tags: "street, morning, clear sky" }],
  pages: [{ panels: [
    { summary: "지호가 걷는다", scene: 1, camera: "wide shot, full body", actors: [jiho("walking", [])] },
    { summary: "비에 젖는다", scene: 1, camera: "medium shot", actors: [jiho("shivering", [row("body", "wet, wet hair", "start")])] },
    { summary: "미나가 우산을 건넨다", scene: 1, camera: "close-up", actors: [jiho("surprised", [row("body", "drenched", "keep"), row("held", "red umbrella", "start")], "left"), { id: 2, tags: "handing over", states: [], side: "right" }] },
    { summary: "둘이 걷는다", scene: 1, camera: "medium shot", actors: [jiho("walking", [row("held", "red umbrella", "keep")], "left"), { id: 2, tags: "walking", states: [], side: "right" }] },
  ] }, { panels: [
    { summary: "집에서 옷을 갈아입었다", scene: 2, camera: "full body", actors: [jiho("standing", [row("outfit", "grey pajamas, white towel around neck", "start"), row("held", "", "end"), row("body", "wet hair", "keep")])] },
    { summary: "웃는다", scene: 2, camera: "close-up", actors: [jiho("smiling, open mouth", [row("outfit", "pajamas", "keep"), row("body", "", "end"), row("face", "open mouth", "start")])] },
    { summary: "창밖을 본다", scene: 2, camera: "medium shot, from behind", actors: [jiho("looking out the window", [row("outfit", "", "keep"), row("face", "", "end"), row("posture", "sitting", "keep"), row("held", "", "end")])] },
    { summary: "다음 날 등교", scene: 3, camera: "wide shot", actors: [jiho("walking", [row("outfit", "", "end")])] },
  ] }],
};
const plan = B.validatePlan(JSON.parse(JSON.stringify(answer)));
const states = plan.pages.flatMap((pg) => pg.panels.map((p) => p.actors[0].states.map((v) => `${v.slot}=${v.tags}`)));
eq(states, [
  [],
  ["body=wet, wet hair"],
  ["held=red umbrella", "body=wet, wet hair"],
  ["held=red umbrella", "body=wet, wet hair"],
  ["outfit=grey pajamas, white towel around neck", "body=wet hair"],
  ["outfit=grey pajamas, white towel around neck", "face=open mouth"],
  ["outfit=grey pajamas, white towel around neck", "posture=sitting"],
  [],
], "start, keep, change and end give the states that are active in each panel");
const note = (re) => plan.notes.some((n) => re.test(n));
ok(note(/^1-3 지호: ‘몸 상태’ 유지인데 표현만 달라져서 처음 태그로 맞췄어: drenched → wet, wet hair/), "a reworded keep goes back to the tags the state started with");
ok(note(/^2-2 지호: ‘차림’ 유지인데 표현만 달라져서 처음 태그로 맞췄어: pajamas → grey pajamas, white towel around neck/), "so does a keep that was cut short");
ok(note(/^1-4 지호: ‘몸 상태’ 상태\(wet, wet hair\)가 목록에서 빠졌는데 끝났다는 표시가 없어서 이어 갔어/), "a state that silently disappears inside a scene is carried on, and reported");
ok(note(/^2-1 지호: ‘몸 상태’ 유지라고 했지만 내용이 달라져서 변경으로 봤어: wet, wet hair → wet hair/), "a keep that only repeats part of the state is taken as a change");
ok(!states[4].some((v) => v.startsWith("held")), "an explicit end removes the umbrella in the new scene");
ok(note(/^2-3 지호: ‘자세’ 유지라고 했지만 앞 컷에 없어서/) && note(/^2-3 지호: 끝낸다고 한 ‘손에 든 것’ 상태가 앞 컷에 없었어/), "keeps and ends without a start are reported");
ok(note(/^2-4 지호: 장면이 바뀌었고 다시 적지 않아서 ‘자세’ 상태\(sitting\)는 끝난 걸로 봤어/) && !note(/^2-4 지호:.*차림/), "the next day the planner ends the pajamas; the sitting posture ends with its scene");
ok(plan.pages[0].panels[2].raw.includes('"drenched"') && plan.pages[0].panels[2].raw.includes('"status":"keep"'), "what the planner really wrote is kept next to the result");

// ---- the prompts that reach NovelAI, panel by panel
const globals = { base: "anime", cast, model: "nai-diffusion-5-full", width: 832, height: 1216, steps: 23, scale: 7, seed: 1, quality: false, ucPreset: "none" };
const panels = plan.pages.flatMap((pg) => pg.panels);
const compose = (i, extra = {}) => B.composePrompt({ globals, panel: panels[i], scene: plan.scenes.find((s) => s.id === panels[i].scene), ...extra });
const caption = (i, extra) => compose(i, extra).characters[0].caption;
eq(caption(0), "boy, short brown hair, green eyes, black jacket, white shirt, blue jeans, white sneakers, {{walking}}", "1 look, 2 default outfit, 4 this panel: nothing else");
eq(caption(1), "boy, short brown hair, green eyes, black jacket, white shirt, blue jeans, {{wet}}, {{wet hair}}, {{shivering}}", "3 a state is emphasised and sits between the outfit and the action; shoes are out of a medium shot");
eq(caption(2), "boy, short brown hair, green eyes, black jacket, white shirt, {{red umbrella}}, {{wet}}, {{wet hair}}, {{surprised}}", "close-up: trousers and shoes are not described, the states still are");
eq(caption(2, { cameraFilter: false }), "boy, short brown hair, green eyes, black jacket, white shirt, blue jeans, white sneakers, {{red umbrella}}, {{wet}}, {{wet hair}}, {{surprised}}", "the camera filter can be switched off");
eq(caption(4), "boy, short brown hair, green eyes, {{grey pajamas}}, {{white towel around neck}}, {{wet hair}}, {{standing}}", "a change of clothes replaces the default outfit completely; the umbrella is gone");
eq(caption(5), "boy, short brown hair, green eyes, {{grey pajamas}}, {{white towel around neck}}, {{open mouth}}, {{smiling}}", "the dry body state has ended; a tag given twice is sent once");
eq(caption(6), "boy, short brown hair, {{grey pajamas}}, {{white towel around neck}}, {{sitting}}, {{looking out the window}}", "from behind: no eye colour; the open mouth has ended");
eq(caption(7), "boy, short brown hair, green eyes, black jacket, white shirt, blue jeans, white sneakers, {{walking}}", "next scene: back to the default outfit, no leftovers");
eq(compose(3).scene, "anime, medium shot, street, rain, evening", "scene tags come from the scene, once");
ok(!/umbrella|wet|pajamas|open mouth/.test(JSON.stringify(compose(7).characters)), "nothing from earlier scenes is left in the last panel");
const drops = (i) => compose(i).dropped.map((d) => `${d.tag} ← ${d.source}: ${d.reason}`);
ok(drops(2).some((d) => /^blue jeans ← 기본 차림: 카메라\(close-up\)에 다리이\(가\) 안 보여서 뺐어/.test(d)) && drops(2).some((d) => /^white sneakers ← 기본 차림: 카메라\(close-up\)에 발이\(가\)/.test(d)), "what the camera hides is listed with its reason");
ok(drops(4).length === 4 && drops(4).every((d) => /← 기본 차림: 차림이 바뀌어서 기본 차림을 뺐어 \(지금: grey pajamas, white towel around neck\)/.test(d)), "the replaced default outfit is listed too");
ok(drops(5).some((d) => /^open mouth ← 이 컷 동작: 같은 태그가 이미 있어 \(이어지는 상태 · 얼굴\)/.test(d)), "duplicates are listed with where the first one came from");
ok(drops(6).some((d) => /^green eyes ← 고정 외형: 카메라\(medium shot, from behind\)에 얼굴이\(가\) 안 보여서 뺐어/.test(d)), "hidden face features are listed");
eq(compose(2).characters[0].parts.map((t) => t.source), ["고정 외형", "고정 외형", "고정 외형", "기본 차림", "기본 차림", "이어지는 상태 · 손에 든 것", "이어지는 상태 · 몸 상태", "이어지는 상태 · 몸 상태", "이 컷 동작"], "every tag knows which setting it came from");
eq(compose(3).sceneParts.map((t) => `${t.tag} ← ${t.source}`), ["anime ← 기본 그림체", "medium shot ← 카메라", "street ← 장면 공통 배경 · 비 오는 거리", "rain ← 장면 공통 배경 · 비 오는 거리", "evening ← 장면 공통 배경 · 비 오는 거리"], "so does every scene tag");
eq(compose(0).warnings, [], "a clean panel has no warnings");
// The request itself carries exactly these strings.
const payload = B.buildNovelAIPayload({ globals, panel: panels[4], scene: plan.scenes[1] });
eq([payload.input, payload.parameters.v4_prompt.caption.char_captions[0].char_caption], ["anime, full body, living room, warm light", caption(4)], "the request is built from the same composition");

// ---- conflicts and mistakes in the settings are pointed out
const messy = { ...globals, cast: [{ id: 1, name: "지호", look: "boy, brown hair, black jacket, holding sword, smiling", outfit: "blue jeans" }, { id: 2, name: "미나", look: "girl, solo", outfit: "red hat" }] };
let c = B.composePrompt({ globals: messy, panel: { camera: "medium shot", setting: "indoors, night", common: "outdoors", actors: [
  { id: 1, tags: "closed mouth, standing", states: [{ slot: "outfit", tags: "white swimsuit" }, { slot: "face", tags: "open mouth" }, { slot: "posture", tags: "sitting" }] },
  { id: 2, tags: "no hat, barefoot", states: [{ slot: "body", tags: "wet" }, { slot: "other", tags: "dry" }] }] } });
eq(c.characters[0].caption, "boy, brown hair, holding sword, smiling, {{white swimsuit}}, {{open mouth}}, {{sitting}}, {{closed mouth}}, {{standing}}", "clothes that were written into the look are left out when the outfit changes");
ok(c.dropped.some((d) => d.tag === "black jacket" && /고정 외형에 섞여 있던 옷 태그/.test(d.reason)), "and that is explained");
const warned = (re) => c.warnings.some((w) => re.test(w));
ok(warned(/‘지호’의 고정 외형에 한때만 맞는 태그가 있어: holding sword, smiling/), "passing features in the fixed look are pointed out");
ok(warned(/^지호: 입 태그가 서로 달라 — \{\{open mouth\}\} \(이어지는 상태 · 얼굴\) ↔ \{\{closed mouth\}\} \(이 컷 동작\)/), "open against closed mouth");
ok(warned(/^지호: 자세 태그가 서로 달라 — \{\{standing\}\} \(이 컷 동작\) ↔ \{\{sitting\}\} \(이어지는 상태 · 자세\)/), "standing against sitting");
ok(warned(/^미나: 몸 상태 태그가 서로 달라/) && warned(/^미나: ‘\{\{no hat\}\}’ \(이 컷 동작\)와 ‘red hat’ \(기본 차림\)가 서로 달라/), "wet against dry, 'no hat' against a hat");
ok(warned(/^장면: 장소 태그가 서로 달라 — indoors \(이 컷만의 배경\) ↔ outdoors \(공통 추가 태그\)/), "indoors against outdoors in the scene prompt");
ok(warned(/인물이 2명인 컷인데 ‘solo’ \(고정 외형\) 태그가 있어/), "'solo' with two characters");
eq(B.framingOf({ camera: "from behind, looking back" }).hidden, [], "looking back over the shoulder shows the face");
eq([B.framingOf({ camera: "cowboy shot" }).hidden, B.framingOf({ camera: "extreme close-up" }).hidden, B.framingOf({ camera: "wide shot, close-up of hands" }).hidden, B.framingOf({ camera: "" }).hidden], [["feet"], ["legs", "feet"], [], []], "the camera tags decide what is hidden; when in doubt nothing is");
eq(B.splitTags("a, 1.3::b, c::, {d}, "), ["a", "1.3::b, c::", "{d}"], "a weighted group stays in one piece");
eq([B.tagKey("{{Open  Mouth}}"), B.tagKey("1.3::wet::"), B.tagKey("[[ dry ]]")], ["open mouth", "wet", "dry"], "tags are compared without their emphasis marks");

// ---- answers and projects from V6.3 keep working
const old = B.validatePlan({ cast: [{ id: 1, name: "누리", kind: "character", look: "green" }], pages: [{ panels: [
  { summary: "a", actors: [{ id: 1, tags: "x", state: "open mouth, holding rod" }] }, { summary: "b", actors: [{ id: 1, tags: "y", state: "holding rod" }] }, { summary: "c", actors: [{ id: 1, tags: "z", state: "" }] }] }] });
eq(old.pages[0].panels.map((p) => p.actors[0].states), [[{ slot: "other", tags: "open mouth, holding rod" }], [{ slot: "other", tags: "holding rod" }], []], "a V6.3 answer restates its state every panel, and is read that way");
eq(old.notes, [], "without any correction");
const project = P.normalizeProject({ pages: [[{ summary: "a", actors: [{ id: 1, tags: "run", state: "open mouth", side: "left" }] }, { summary: "b", actors: [{ id: 1, tags: "sit", states: [{ slot: "held", tags: "rod" }, { slot: "nope", tags: "x" }, { slot: "held", tags: "fish" }] }] }]],
  globals: { cast: [{ id: 1, name: "누리", look: "green lizardfolk" }] } });
eq([project.pages[0][0].actors, project.pages[0][1].actors[0].states, project.globals.cast[0].outfit, project.settings.cameraFilter],
   [[{ id: 1, tags: "run", states: [{ slot: "other", tags: "open mouth" }], side: "left" }], [{ slot: "held", tags: "rod, fish" }, { slot: "other", tags: "x" }], "", true], "a V6.3 project opens: its free-text state becomes one state, the cast gets an empty outfit");
eq(P.normalizeProject(JSON.parse(JSON.stringify(project))), project, "and saving and opening again changes nothing");
eq(B.composePrompt({ globals: project.globals, panel: project.pages[0][0] }).characters[0].caption, "green lizardfolk, {{open mouth}}, {{run}}", "it draws the same prompt as before");
// ================= V6.5: the cases found by the audit =================
const nuri = { id: 1, name: "누리", kind: "character", look: "small lizardfolk, green skin, short hair, pointed ears, clawed hands", outfit: "brown shorts, black jacket" };
const one = (states, extra = {}, member = nuri) => B.composePrompt({ globals: { ...globals, cast: [member] }, panel: { camera: "full body", actors: [{ id: 1, tags: "standing", states }], ...extra } });
const text = (c) => c.characters[0].caption;

// ---- putting on or taking off one piece keeps the rest of the clothes
c = one([{ slot: "added", tags: "straw hat" }]);
eq(text(c), "small lizardfolk, green skin, short hair, pointed ears, clawed hands, brown shorts, black jacket, {{straw hat}}, {{standing}}", "something put on is added to the default outfit");
c = one([{ slot: "outfit", tags: "straw hat, red scarf" }]);
eq(text(c), "small lizardfolk, green skin, short hair, pointed ears, clawed hands, brown shorts, black jacket, {{straw hat}}, {{red scarf}}, {{standing}}", "an outfit state that only lists accessories does not strip the clothes");
c = one([{ slot: "removed", tags: "jacket" }]);
eq([text(c), c.characters[0].negative], ["small lizardfolk, green skin, short hair, pointed ears, clawed hands, brown shorts, {{standing}}", "jacket"], "something taken off leaves the rest, and goes to the character's own negative prompt");
ok(c.dropped.some((d) => d.tag === "black jacket" && d.reason === "이 컷에서 벗은 옷이라 뺐어"), "with the reason listed");
c = one([{ slot: "outfit", tags: "jacket removed" }]);
eq([text(c), c.characters[0].negative], ["small lizardfolk, green skin, short hair, pointed ears, clawed hands, brown shorts, {{standing}}", "jacket"], "'jacket removed' written as an outfit means the same");
c = one([{ slot: "outfit", tags: "black wetsuit, no shoes" }, { slot: "added", tags: "goggles" }]);
eq([text(c), c.characters[0].negative], ["small lizardfolk, green skin, short hair, pointed ears, clawed hands, {{black wetsuit}}, {{goggles}}, {{standing}}", "shoes"], "a full change of clothes still replaces everything, with extras on top");
const sent = B.buildNovelAIPayload({ globals: { ...globals, cast: [nuri] }, panel: { actors: [{ id: 1, tags: "standing", states: [{ slot: "removed", tags: "jacket" }] }] } }).parameters;
eq([sent.v4_negative_prompt.caption.char_captions[0].char_caption, sent.characterPrompts[0].uc], ["jacket", "jacket"], "the request carries the per-character negative");
eq(B.buildNovelAIPayload({ globals: { ...globals, cast: [nuri] }, panel: { actors: [{ id: 1, tags: "standing", states: [] }] } }).parameters.v4_negative_prompt.caption.char_captions[0].char_caption, "", "and it is empty when nothing was taken off");
// V6.12.1: the look negative written in the cast list (외모 네거티브)
const shy = { ...nuri, negative: " human ears, hair, {glasses} " };
c = one([{ slot: "removed", tags: "jacket" }], {}, shy);
eq([c.characters[0].negative, c.characters[0].negativeParts.map((t) => t.source)], ["human ears, hair, {glasses}, jacket", ["외모 네거티브", "외모 네거티브", "외모 네거티브", "이 컷에서 벗은 것"]],
  "the look negative leads the character's own negative prompt, what was taken off in the panel follows, and each says where it came from");
ok(!text(c).includes("human ears") && !text(c).includes("glasses"), "none of it goes into the picture prompt");
c = B.composePrompt({ globals: { ...globals, cast: [shy] }, panel: { camera: "full body", actors: [{ id: 1, tags: "{glasses}, reading", states: [{ slot: "removed", tags: "human ears" }] }] } });
eq([c.characters[0].negative, c.dropped.filter((d) => d.source === "외모 네거티브").map((d) => d.tag)], ["human ears, hair", ["{glasses}"]],
  "a tag the panel itself asks for is not also forbidden (it is listed with the reason); the same tag twice is sent once");
ok(c.dropped.some((d) => d.tag === "{glasses}" && /그리라고 해서/.test(d.reason)), "the reason says the panel asks for it");
const shySent = B.buildNovelAIPayload({ globals: { ...globals, cast: [shy, { id: 2, name: "하람", kind: "character", look: "girl, long hair" }] }, panel: { actors: [{ id: 1, tags: "standing", states: [], side: "left" }, { id: 2, tags: "waving", states: [], side: "right" }] } }).parameters;
eq([shySent.v4_negative_prompt.caption.char_captions.map((x) => [x.char_caption, x.centers[0].x]), shySent.characterPrompts.map((x) => x.uc), shySent.v4_negative_prompt.caption.base_caption.includes("human ears")],
  [[["human ears, hair, {glasses}", shySent.v4_prompt.caption.char_captions[0].centers[0].x], ["", shySent.v4_prompt.caption.char_captions[1].centers[0].x]], ["human ears, hair, {glasses}", ""], false],
  "it is sent as that character's own negative caption, at the same spot as its picture prompt, and never to the others or the whole picture");
const shyCrowd = B.composePrompt({ globals: { ...globals, cast: [...Array.from({ length: 6 }, (_, i) => ({ id: i + 2, name: `사람${i + 2}`, kind: "character", look: "boy" })), { ...shy, id: 9 }] },
  panel: { actors: [...Array.from({ length: 6 }, (_, i) => ({ id: i + 2, tags: "standing", states: [] })), { id: 9, tags: "standing", states: [] }] } });
ok(shyCrowd.characters.length === 6 && shyCrowd.dropped.some((d) => d.owner === "누리" && d.source === "외모 네거티브"), "a seventh character goes into the scene prompt, and its look negative is listed as not sent");

// ---- the fixed look against a passing change of the same body part: the panel wins, and it is pointed out
c = one([{ slot: "body", tags: "red skin" }]);
eq(text(c), "small lizardfolk, short hair, pointed ears, clawed hands, brown shorts, black jacket, {{red skin}}, {{standing}}", "a changed skin colour replaces the fixed one in that panel");
ok(c.warnings.some((w) => /^누리: 고정 외형 ‘green skin’와\(과\) 이 컷의 ‘red skin’ \(이어지는 상태 · 몸 상태\)가 서로 달라 \(skin의 색\)\. 이 컷에는 ‘red skin’만 보냈어/.test(w)), `the conflict is shown as a warning: ${c.warnings}`);
ok(c.dropped.some((d) => d.tag === "green skin" && /^이 컷의 ‘red skin’ \(이어지는 상태 · 몸 상태\)와 부딪혀서 뺐어/.test(d.reason)), "and in the left-out list");
c = one([{ slot: "body", tags: "long hair" }]);
ok(text(c).includes("{{long hair}}") && !text(c).includes("short hair") && c.warnings.some((w) => /hair의 길이/.test(w)), "hair length works the same way");
c = one([], { actors: [{ id: 1, tags: "giant lizardfolk, standing", states: [] }] });
ok(!text(c).includes("small lizardfolk") && c.warnings.some((w) => /lizardfolk의 크기/.test(w)), "a change written in the panel's own tags counts too");
c = one([{ slot: "face", tags: "glowing eyes" }, { slot: "body", tags: "green skin, wet skin" }], {}, { ...nuri, look: "small lizardfolk, green skin, yellow eyes" });
eq([text(c).includes("yellow eyes"), c.warnings], [true, []], "different kinds of description do not fight: glowing eyes keep their colour, the same colour is no conflict");

// ---- what the camera shows
const seen = (camera, look, tags = "standing") => B.composePrompt({ globals: { ...globals, cast: [{ ...nuri, look, outfit: "red sneakers" }] }, panel: { camera, actors: [{ id: 1, tags, states: [] }] } }).characters[0].caption;
ok(seen("close-up of feet", "small lizardfolk, clawed feet").includes("clawed feet") && seen("close-up on shoes", "small lizardfolk").includes("red sneakers") && seen("foot focus", "small lizardfolk, clawed feet").includes("red sneakers"), "a close-up of the feet keeps feet and shoes");
ok(!seen("close-up", "small lizardfolk, clawed feet").includes("clawed feet") && !seen("close-up of face", "small lizardfolk").includes("red sneakers"), "a face close-up still leaves them out");
ok(seen("from behind, looking at viewer", "small lizardfolk, yellow eyes").includes("yellow eyes") && seen("from behind", "small lizardfolk, yellow eyes", "looking back").includes("yellow eyes"), "looking back over the shoulder shows the eyes, whether the camera or the action says so");
ok(!seen("from behind", "small lizardfolk, yellow eyes").includes("yellow eyes"), "a plain view from behind does not");

// ---- body features that are named like clothes survive a change of clothes
for (const feature of ["white socks (marking)", "gloves (marking)", "cobra hood", "mushroom cap", "armor plates", "barefoot", "scarf-like fur"]) {
  c = one([{ slot: "outfit", tags: "black wetsuit" }], {}, { ...nuri, look: `small lizardfolk, green skin, ${feature}` });
  ok(text(c).includes(feature), `'${feature}' stays in the look when the outfit changes`);
}
c = one([{ slot: "outfit", tags: "black wetsuit" }], {}, { ...nuri, look: "small lizardfolk, green skin, red scarf, white shirt" });
ok(!/red scarf|white shirt/.test(text(c)), "real clothes written into the look are still left out");

// ---- other words for the same things
const lone = (states, scene = 1) => ({ summary: "x", scene, actors: [{ id: 1, tags: "standing", states }] });
const ledger = (...panelsIn) => B.validatePlan({ cast: [nuri], scenes: [{ id: 1, name: "a", tags: "" }, { id: 2, name: "b", tags: "" }], pages: [{ panels: panelsIn }] }, { cast: [nuri] });
const slots = (plan2) => plan2.pages[0].panels.map((p) => p.actors[0].states.map((v) => `${v.slot}=${v.tags}`).join(";") || "-");
for (const word of ["ended", "stop", "removed", "off", "done", "종료", "끝", "해제", "END"])
  eq(slots(ledger(lone([row("held", "rod", "start")]), lone([row("held", "", word)]), lone([]))), ["held=rod", "-", "-"], `status '${word}' ends a state`);
for (const [word, slot] of [["clothes", "outfit"], ["costume", "outfit"], ["의상", "outfit"], ["옷", "outfit"], ["accessory", "added"], ["추가", "added"], ["taken off", "removed"], ["벗은 것", "removed"], ["holding", "held"], ["손에 든 것", "held"], ["몸 상태", "body"], ["표정", "face"], ["자세", "posture"], ["whatever", "other"]])
  eq(slots(ledger(lone([{ slot: word, tags: "x", status: "시작" }]))), [`${slot}=x`], `slot '${word}' is read as ${slot}`);
eq(slots(ledger(lone([row("held", "rod", "시작")]), lone([row("held", "rod", "유지")]), lone([row("held", "net", "변경")]), lone([row("held", "", "끝")]))), ["held=rod", "held=rod", "held=net", "-"], "Korean status words work");
eq(slots(ledger(lone({ held: "fishing rod", body: "wet" }))), ["held=fishing rod;body=wet"], "states written as an object are read");
eq(slots(ledger(lone({ held: { tags: "rod", status: "start" }, 의상: ["wetsuit", "goggles"] }))), ["outfit=wetsuit, goggles;held=rod"], "also with nested rows or lists");
eq(slots(ledger(lone(["wet", "holding rod"]))), ["other=wet, holding rod"], "states written as plain strings are kept as one state");
eq(B.normalizeStates([{ type: "held", value: "rod" }, { kind: "얼굴", text: "tears" }]), [{ slot: "held", tags: "rod" }, { slot: "face", tags: "tears" }], "other field names for slot and tags are understood");

// ---- the ledger: real changes, endings, and what a change of scene does
let l = ledger(lone([row("held", "fishing rod", "start")]), lone([row("held", "broken fishing rod", "keep")]), lone([row("held", "rod", "keep")]), lone([row("held", "fishing pole thing", "keep")]));
eq(slots(l), ["held=fishing rod", "held=broken fishing rod", "held=broken fishing rod", "held=broken fishing rod"], "a kept state with words added is a change; cut short or reworded it keeps its wording");
ok(l.notes.some((n) => /^1-2 누리: ‘손에 든 것’ 유지라고 했지만 내용이 달라져서 변경으로 봤어: fishing rod → broken fishing rod/.test(n)), "the change is written down");
eq(slots(ledger(lone([row("held", "fishing rod", "start")]), lone([row("held", "fishing rod, bucket", "keep")]), lone([row("held", "bucket", "keep")]))), ["held=fishing rod", "held=fishing rod, bucket", "held=bucket"], "picking up a second thing keeps the first; putting one down keeps the other");
eq(slots(ledger(lone([row("held", "rod", "start")]), lone([row("held", "", "change")]))), ["held=rod", "-"], "a change to nothing is an end");
l = ledger(lone([row("outfit", "black wetsuit", "start"), row("body", "bandaged arm", "start"), row("held", "rod", "start"), row("face", "tears", "start"), row("posture", "sitting", "start"), row("added", "goggles", "start")]), lone([], 2));
eq(slots(l), ["outfit=black wetsuit;added=goggles;held=rod;body=bandaged arm;face=tears;posture=sitting", "outfit=black wetsuit;added=goggles;body=bandaged arm"], "a new scene does not reset clothes or body conditions; things held, faces and postures end with the scene");
ok(l.notes.some((n) => /^1-2 누리: 장면이 바뀌었지만 ‘몸 상태’ 상태\(bandaged arm\)는 끝났다는 표시가 없어서 이어 갔어/.test(n)) && l.notes.some((n) => /^1-2 누리: 장면이 바뀌었고 다시 적지 않아서 ‘손에 든 것’ 상태\(rod\)는 끝난 걸로 봤어/.test(n)), "both are written down");
eq(slots(ledger(lone([row("outfit", "black wetsuit", "start"), row("body", "bandaged arm", "start")]), lone([row("outfit", "", "end"), row("body", "", "end")], 2))), ["outfit=black wetsuit;body=bandaged arm", "-"], "an explicit end still ends them");
eq(slots(ledger(lone([row("removed", "jacket", "start"), row("added", "hat", "start")]), lone([row("outfit", "pajamas", "start")]), lone([row("outfit", "", "end")]))), ["added=hat;removed=jacket", "outfit=pajamas", "-"], "things put on or taken off end with the outfit they belonged to");
const unlisted = B.validatePlan({ cast: [nuri], scenes: [], pages: [{ panels: [lone([row("held", "rod", "start")], 4), lone([], 7)] }] }, { cast: [nuri] });
eq([unlisted.scenes.map((v) => v.id), slots(unlisted)], [[4, 7], ["held=rod", "-"]], "scenes the answer names but does not list still mark where a scene ends");
console.log(`PASS: ${checks} continuity assertions (state ledger, four prompt layers, camera visibility, conflicts, V6.3 compatibility, V6.5 audit cases).`);
