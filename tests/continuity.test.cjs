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
    { summary: "미나가 우산을 건넨다", scene: 1, camera: "close-up", actors: [jiho("surprised", [row("body", "soaking wet", "keep"), row("held", "red umbrella", "start")], "left"), { id: 2, tags: "handing over", states: [], side: "right" }] },
    { summary: "둘이 걷는다", scene: 1, camera: "medium shot", actors: [jiho("walking", [row("held", "red umbrella", "keep")], "left"), { id: 2, tags: "walking", states: [], side: "right" }] },
  ] }, { panels: [
    { summary: "집에서 옷을 갈아입었다", scene: 2, camera: "full body", actors: [jiho("standing", [row("outfit", "grey pajamas, white towel around neck", "start"), row("held", "", "end"), row("body", "wet hair", "keep")])] },
    { summary: "웃는다", scene: 2, camera: "close-up", actors: [jiho("smiling, open mouth", [row("outfit", "pajamas", "keep"), row("body", "", "end"), row("face", "open mouth", "start")])] },
    { summary: "창밖을 본다", scene: 2, camera: "medium shot, from behind", actors: [jiho("looking out the window", [row("outfit", "", "keep"), row("face", "", "end"), row("posture", "sitting", "keep"), row("held", "", "end")])] },
    { summary: "다음 날 등교", scene: 3, camera: "wide shot", actors: [jiho("walking", [])] },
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
ok(note(/^1-3 지호: ‘몸 상태’ 유지인데 태그가 달라져서 처음 태그로 맞췄어: soaking wet → wet, wet hair/), "a reworded keep goes back to the tags the state started with");
ok(note(/^1-4 지호: ‘몸 상태’ 상태\(wet, wet hair\)가 목록에서 빠졌는데 끝났다는 표시가 없어서 이어 갔어/), "a state that silently disappears inside a scene is carried on, and reported");
ok(note(/^2-1 지호: ‘몸 상태’ 유지라고 했지만 태그가 일부만 남아서 변경으로 봤어: wet, wet hair → wet hair/), "a keep that only repeats part of the state is taken as a change");
ok(!states[4].some((v) => v.startsWith("held")), "an explicit end removes the umbrella in the new scene");
ok(note(/^2-3 지호: ‘자세’ 유지라고 했지만 앞 컷에 없어서/) && note(/^2-3 지호: 끝낸다고 한 ‘손에 든 것’ 상태가 앞 컷에 없었어/), "keeps and ends without a start are reported");
ok(note(/^2-4 지호: 장면이 바뀌었고 다시 적지 않아서 ‘차림’ 상태\(grey pajamas, white towel around neck\)는 끝난 걸로 봤어/), "a costume does not leak into the next scene");
ok(plan.pages[0].panels[2].raw.includes('"soaking wet"') && plan.pages[0].panels[2].raw.includes('"status":"keep"'), "what the planner really wrote is kept next to the result");

// ---- the prompts that reach NovelAI, panel by panel
const globals = { base: "anime", cast, model: "nai-diffusion-5-full", width: 832, height: 1216, steps: 23, scale: 7, seed: 1, quality: false, ucPreset: "none" };
const panels = plan.pages.flatMap((pg) => pg.panels);
const compose = (i, extra = {}) => B.composePrompt({ globals, panel: panels[i], scene: plan.scenes.find((s) => s.id === panels[i].scene), ...extra });
const caption = (i, extra) => compose(i, extra).characters[0].caption;
eq(caption(0), "boy, short brown hair, green eyes, black jacket, white shirt, blue jeans, white sneakers, walking", "1 look, 2 default outfit, 4 this panel: nothing else");
eq(caption(1), "boy, short brown hair, green eyes, black jacket, white shirt, blue jeans, {{wet}}, {{wet hair}}, shivering", "3 a state is emphasised and sits between the outfit and the action; shoes are out of a medium shot");
eq(caption(2), "boy, short brown hair, green eyes, black jacket, white shirt, {{red umbrella}}, {{wet}}, {{wet hair}}, surprised", "close-up: trousers and shoes are not described, the states still are");
eq(caption(2, { cameraFilter: false }), "boy, short brown hair, green eyes, black jacket, white shirt, blue jeans, white sneakers, {{red umbrella}}, {{wet}}, {{wet hair}}, surprised", "the camera filter can be switched off");
eq(caption(4), "boy, short brown hair, green eyes, {{grey pajamas}}, {{white towel around neck}}, {{wet hair}}, standing", "a change of clothes replaces the default outfit completely; the umbrella is gone");
eq(caption(5), "boy, short brown hair, green eyes, {{grey pajamas}}, {{white towel around neck}}, {{open mouth}}, smiling", "the dry body state has ended; a tag given twice is sent once");
eq(caption(6), "boy, short brown hair, {{grey pajamas}}, {{white towel around neck}}, {{sitting}}, looking out the window", "from behind: no eye colour; the open mouth has ended");
eq(caption(7), "boy, short brown hair, green eyes, black jacket, white shirt, blue jeans, white sneakers, walking", "next scene: back to the default outfit, no leftovers");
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
eq(c.characters[0].caption, "boy, brown hair, holding sword, smiling, {{white swimsuit}}, {{open mouth}}, {{sitting}}, closed mouth, standing", "clothes that were written into the look are left out when the outfit changes");
ok(c.dropped.some((d) => d.tag === "black jacket" && /고정 외형에 섞여 있던 옷 태그/.test(d.reason)), "and that is explained");
const warned = (re) => c.warnings.some((w) => re.test(w));
ok(warned(/‘지호’의 고정 외형에 한때만 맞는 태그가 있어: holding sword, smiling/), "passing features in the fixed look are pointed out");
ok(warned(/^지호: 입 태그가 서로 달라 — \{\{open mouth\}\} \(이어지는 상태 · 얼굴\) ↔ closed mouth \(이 컷 동작\)/), "open against closed mouth");
ok(warned(/^지호: 자세 태그가 서로 달라 — standing \(이 컷 동작\) ↔ \{\{sitting\}\} \(이어지는 상태 · 자세\)/), "standing against sitting");
ok(warned(/^미나: 몸 상태 태그가 서로 달라/) && warned(/^미나: ‘no hat’ \(이 컷 동작\)와 ‘red hat’ \(기본 차림\)가 서로 달라/), "wet against dry, 'no hat' against a hat");
ok(warned(/^장면: 장소 태그가 서로 달라 — indoors \(이 컷만의 배경\) ↔ outdoors \(공통 추가 태그\)/), "indoors against outdoors in the scene prompt");
ok(warned(/인물이 2명인 컷인데 ‘solo’ \(고정 외형\) 태그가 있어/), "'solo' with two characters");
eq(B.framingOf({ camera: "from behind, looking back" }).hidden, [], "looking back over the shoulder shows the face");
eq([B.framingOf({ camera: "cowboy shot" }).hidden, B.framingOf({ camera: "extreme close-up" }).hidden, B.framingOf({ camera: "wide shot, close-up of hands" }).hidden, B.framingOf({ camera: "" }).hidden], [["feet"], ["legs", "feet"], [], []], "the camera tags decide what is hidden; when in doubt nothing is");
eq(B.splitTags("a, 1.3::b, c::, {d}, "), ["a", "1.3::b, c::", "{d}"], "a weighted group stays in one piece");
eq([B.tagKey("{{Open  Mouth}}"), B.tagKey("1.3::wet::"), B.tagKey("[[ dry ]]")], ["open mouth", "wet", "dry"], "tags are compared without their emphasis marks");

// ---- answers and projects from V6.3 keep working
const old = B.validatePlan({ cast: [{ id: 1, name: "피즈", kind: "character", look: "blue" }], pages: [{ panels: [
  { summary: "a", actors: [{ id: 1, tags: "x", state: "open mouth, holding rod" }] }, { summary: "b", actors: [{ id: 1, tags: "y", state: "holding rod" }] }, { summary: "c", actors: [{ id: 1, tags: "z", state: "" }] }] }] });
eq(old.pages[0].panels.map((p) => p.actors[0].states), [[{ slot: "other", tags: "open mouth, holding rod" }], [{ slot: "other", tags: "holding rod" }], []], "a V6.3 answer restates its state every panel, and is read that way");
eq(old.notes, [], "without any correction");
const project = P.normalizeProject({ pages: [[{ summary: "a", actors: [{ id: 1, tags: "run", state: "open mouth", side: "left" }] }, { summary: "b", actors: [{ id: 1, tags: "sit", states: [{ slot: "held", tags: "rod" }, { slot: "nope", tags: "x" }, { slot: "held", tags: "fish" }] }] }]],
  globals: { cast: [{ id: 1, name: "피즈", look: "blue yordle" }] } });
eq([project.pages[0][0].actors, project.pages[0][1].actors[0].states, project.globals.cast[0].outfit, project.settings.cameraFilter],
   [[{ id: 1, tags: "run", states: [{ slot: "other", tags: "open mouth" }], side: "left" }], [{ slot: "held", tags: "rod, fish" }, { slot: "other", tags: "x" }], "", true], "a V6.3 project opens: its free-text state becomes one state, the cast gets an empty outfit");
eq(P.normalizeProject(JSON.parse(JSON.stringify(project))), project, "and saving and opening again changes nothing");
eq(B.composePrompt({ globals: project.globals, panel: project.pages[0][0] }).characters[0].caption, "blue yordle, {{open mouth}}, run", "it draws the same prompt as before");
console.log(`PASS: ${checks} continuity assertions (state ledger, four prompt layers, camera visibility, conflicts, V6.3 compatibility).`);
