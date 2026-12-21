/* Unit tests for planning in two steps (storyboard, then every page's panels at the same time) and for
   Grok requests that are handed over and collected later. A fake fetch plays the AI; no real key is used. */
const assert = require("node:assert/strict");
const B = require("../backend.js");
let checks = 0;
const ok = (v, m) => (checks++, assert.ok(v, m));
const eq = (a, b, m) => (checks++, assert.deepEqual(a, b, m));
const response = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => "application/json" },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)), json: async () => (typeof body === "string" ? JSON.parse(body) : body) });
const gemini = (obj) => response(200, { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(obj) }] } }] });
const grok = (obj) => ({ choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: typeof obj === "string" ? obj : JSON.stringify(obj), refusal: null } }] });
const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));

const STORY = Array.from({ length: 12 }, (_, i) => `${i + 1}번째 문단이야. 누리가 무언가를 한다.`).join("\n\n");
const CAST = [{ id: 1, name: "누리", kind: "character", look: "green lizardfolk", outfit: "red scarf" }];
const held = (status, tags = "fishing rod") => [{ slot: "held", tags, status }];
const OUTLINE = {
  cast: [{ id: 1, name: "누리", kind: "character", look: "rewritten by the AI", outfit: "x" }, { id: 2, name: "문어", kind: "character", look: "red octopus", outfit: "" }],
  scenes: [{ id: 1, name: "부두", tags: "pier, morning" }, { id: 2, name: "바다", tags: "open sea, noon" }],
  pages: [
    { panels: [{ summary: "누리가 낚싯대를 든다", scene: 1, actors: [{ id: 1, states: held("start"), side: "left" }], from: 1, to: 2 },
               { summary: "누리가 배에 오른다", scene: 1, actors: [{ id: 1, states: held("keep"), side: "left" }], from: 3, to: 4 }] },
    { panels: [{ summary: "문어가 나타난다", scene: 1, actors: [{ id: 1, states: [], side: "left" }, { id: 2, states: [], side: "right" }], from: 5, to: 6 },
               { summary: "누리가 낚싯대를 내려놓는다", scene: 1, actors: [{ id: 1, states: held("end", ""), side: "left" }], from: 8, to: 7 }] },
    { panels: [{ summary: "둘이 바다로 나간다", scene: 2, actors: [{ id: 1, states: [], side: "auto" }, { id: 2, states: [], side: "auto" }], from: 0, to: 0 },
               { summary: "", scene: 2, actors: [], from: 9, to: 9 }, // no summary: not a panel
               { summary: "노을", scene: 2, actors: [], from: 99, to: 99 }] },
  ],
};
const pageAnswer = (n, count) => ({ panels: Array.from({ length: count }, (_, i) => ({
  actors: [{ id: 1, expression: i ? "" : "happy", action: i ? "" : "running", tags: `p${n}c${i + 1} pose` }, { id: 2, tags: "tentacles waving" }, { id: 9, tags: "nobody" }],
  lines: i ? [] : [{ speaker: 1, text: `${n}쪽 대사`, tone: "speech" }, { speaker: 2, text: "꾸르륵", tone: "speech" }],
  sfx: ["두근", "없는말"], interaction: "", camera: i ? "close-up" : "wide shot", composition: "", mood: "calm", setting: "", common: "", importance: i ? 2 : 4, beat: "action", aspect: "wide", reason: "흐름", blocking: "",
  summary: "the page writer may not rename the panel", scene: 7,
})) });

/* The AI: answers by what the prompt asks for. `page` may return a response, an object (the answer) or throw. */
function fakeAI({ outline = () => OUTLINE, page = (n, count) => pageAnswer(n, count), wait = 0 } = {}) {
  const log = { prompts: [], schemas: [], pageOrder: [], active: 0, most: 0 };
  const fetch = async (url, options) => {
    const body = JSON.parse(options.body),
      isGrok = url.includes("api.x.ai"),
      prompt = isGrok ? body.messages[0].content : body.contents[0].parts[0].text,
      wrap = (v) => (v && typeof v === "object" && "status" in v && "ok" in v ? v : isGrok ? response(200, grok(v)) : gemini(v));
    log.prompts.push(prompt);
    log.schemas.push(isGrok ? body.response_format?.json_schema?.schema || null : body.generationConfig.responseSchema || null);
    if (prompt.includes("This is step 1 of 2")) return wrap(outline(prompt, log));
    const m = prompt.match(/Page (\d+) of (\d+) has (\d+) panel/);
    if (!m) return wrap({ pages: [{ panels: [{ summary: "한 번에" }] }] });
    log.pageOrder.push(Number(m[1]));
    log.most = Math.max(log.most, ++log.active);
    await tick(wait);
    log.active--;
    return wrap(page(Number(m[1]), Number(m[3]), prompt, log));
  };
  return { fetch, log };
}
const ask = (extra = {}) => B.planWithAI({ story: STORY, pages: 3, minCuts: 2, maxCuts: 3, direction: "rtl", globals: { cast: CAST }, sfxLang: "ko", ...extra });

(async () => {
  // ---- the story in numbered blocks
  const long = "첫 문장이야. " + "둘째 문장은 조금 더 길어서 이어진다! ".repeat(20) + "“따옴표로 끝나는 말.” 그리고 마침표 없는 끝";
  const blocks = B.storyBlocks(`짧은 문단.\n\n\n${long}\n  \n…말줄임으로 시작. 끝.`);
  ok(blocks[0] === "짧은 문단." && blocks.at(-1) === "…말줄임으로 시작. 끝." && blocks.length >= 4, `paragraphs become blocks, long ones several: ${blocks.length}`);
  ok(blocks.every((b) => b.length <= 260 && b === b.trim() && b), "no block is longer than 260 characters or empty");
  eq(blocks.slice(1, -1).join(" ").replace(/\s+/g, ""), long.replace(/\s+/g, ""), "nothing of a long paragraph is lost or repeated");
  eq(B.storyBlocks("가".repeat(700)), ["가".repeat(700)], "a text without sentence ends stays whole");
  eq(B.storyBlocks("  \n\n "), [], "an empty story has no blocks");

  // ---- which blocks a page shows, repaired where the storyboard is wrong
  eq(B.outlineRanges([{ panels: [{ from: 1, to: 2 }, { from: 4, to: 3 }] }, { panels: [{}, { from: "x" }] }, { panels: [{ from: 7 }, { to: 99 }] }], 10),
    { panels: [[{ from: 1, to: 2 }, { from: 3, to: 4 }], [null, null], [{ from: 7, to: 7 }, null]], pages: [{ from: 1, to: 4 }, { from: 4, to: 7 }, { from: 7, to: 7 }] },
    "swapped numbers are turned round, numbers past the end are not believed, a page without numbers takes what lies between its neighbours");
  eq(B.outlineRanges([{ panels: [{}] }, { panels: [{}] }], 5).pages, [{ from: 1, to: 5 }, { from: 1, to: 5 }], "no numbers at all: every page gets the whole story");

  // ---- the two prompts
  const single = B.storyboardPrompt(STORY, 3, 2, 3, "rtl", { cast: CAST }, { sfxLang: "ko" }),
    outlineText = B.outlinePrompt(B.storyBlocks(STORY), 3, 2, 3, "rtl", { cast: CAST });
  eq(outlineText.split("\n")[0], single.split("\n")[0], "the storyboard request opens exactly like the one-request plan");
  ok(outlineText.includes("Make exactly 3 page(s), each with 2 to 3 panels") && outlineText.includes('"name":"누리"') && outlineText.includes("- states: the actor's CONTINUING conditions") && outlineText.includes("- side: left | center | right | auto"),
    "it decides pages, cast, states and sides");
  ok(!outlineText.includes("- lines:") && !outlineText.includes("- sfx:") && !outlineText.includes("- camera:") && !outlineText.includes("- importance:") && !outlineText.includes("  - tags: anything else") && !outlineText.includes("  - expression:"),
    "and leaves the panels' tags, dialogue and sound effects to the second step");
  ok(outlineText.includes("[1] 1번째 문단이야.") && outlineText.includes("[12] 12번째 문단이야.") && outlineText.includes("- from, to:"), "the story is numbered, and each panel says which blocks it shows");
  ok(outlineText.length < single.length, `the storyboard request is shorter than the full one (${outlineText.length} < ${single.length})`);
  for (const line of single.split("\n").filter((l) => /^(- When |- KEEP TAGS SHORT|- The camera decides)/.test(l)))
    ok(outlineText.includes(line), `tag-writing rule kept word for word in the storyboard request: ${line.slice(0, 40)}…`);

  // ---- two steps with Gemini: storyboard, then the three pages at the same time
  B.configure({ storage: null, reset: true, retryPause: 0, pollPause: 1 });
  B.keys.set({ gemini: "g-test-0000", geminiModel: "gemini-3.6-flash", planner: "gemini" });
  let ai = fakeAI({ wait: 15 });
  B.configure({ fetch: ai.fetch });
  const progress = [];
  let r = await ask({ onProgress: (e) => progress.push(`${e.step}${e.total ? ` ${e.done}/${e.total}` : ""}`) });
  eq([ai.log.prompts.length, r.requests, ai.log.most, [...ai.log.pageOrder].sort()], [4, 4, 3, [1, 2, 3]], "one storyboard request, then one request per page, all three in flight together");
  eq(progress, ["outline", "pages 0/3", "pages 1/3", "pages 2/3", "pages 3/3"], "progress is reported step by step");
  eq(r.pages.map((pg) => pg.panels.map((p) => p.summary)), [["누리가 낚싯대를 든다", "누리가 배에 오른다"], ["문어가 나타난다", "누리가 낚싯대를 내려놓는다"], ["둘이 바다로 나간다", "노을"]],
    "panels and their summaries are the storyboard's; a panel without a summary is dropped");
  eq(r.pages.map((pg) => pg.panels.map((p) => p.scene)), [[1, 1], [1, 1], [2, 2]], "so are the scenes");
  eq(r.pages.flatMap((pg) => pg.panels.map((p) => p.actors.map((a) => `${a.id}:${a.tags}:${a.side}`).join(" + "))),
    ["1:happy, running, p1c1 pose:left", "1:p1c2 pose:left", "1:happy, running, p2c1 pose:left + 2:tentacles waving:right", "1:p2c2 pose:left", "1:happy, running, p3c1 pose:auto + 2:tentacles waving:auto", ""],
    "who is in a panel and on which side comes from the storyboard, the tags (expression and action first) from the page; nobody is added by a page");
  eq(r.pages.flatMap((pg) => pg.panels.map((p) => p.actors.find((a) => a.id === 1)?.states.map((s) => `${s.slot}=${s.tags}`).join() ?? "-")),
    ["held=fishing rod", "held=fishing rod", "held=fishing rod", "", "", "-"], "a state runs from its start to its end across pages, also where the storyboard did not repeat it");
  eq([r.cast.map((c) => `${c.id} ${c.name} ${c.look}`), r.scenes.map((s) => s.name)], [["1 누리 green lizardfolk", "2 문어 red octopus"], ["부두", "바다"]], "the editor's cast entry is kept as the user wrote it; the new member and the scenes are added");
  eq([r.pages[1].panels[0].lines.map((l) => `${l.speaker}:${l.text}`), r.pages[1].panels[0].sfx, r.pages[1].panels[0].camera, r.pages[1].panels[0].importance, r.pages[1].panels[1].lines],
    [["1:2쪽 대사", "2:꾸르륵"], ["두근"], "wide shot", 4, []], "dialogue, sound effects (known words only), camera and weight come from the page");
  eq([r.planner, r.model, r.warnings], ["gemini", "gemini-3.6-flash", []], "the result names the AI and has nothing to warn about");
  ok(ai.log.schemas[0].properties.pages.items.properties.panels.items.propertyOrdering.join() === "summary,scene,actors,from,to" && ai.log.schemas[1].propertyOrdering.join() === "panels"
    && !("summary" in ai.log.schemas[1].properties.panels.items.properties) && !("states" in ai.log.schemas[1].properties.panels.items.properties.actors.items.properties)
    && ai.log.schemas[1].properties.panels.items.properties.actors.items.propertyOrdering.join() === "id,expression,action,tags", "each step has its own, smaller answer shape; a page writes expression and action first");
  const page2 = ai.log.prompts.find((p) => p.includes("Page 2 of 3 has 2 panel(s)")),
    page3 = ai.log.prompts.find((p) => p.includes("Page 3 of 3 has 2 panel(s)")),
    page1 = ai.log.prompts.find((p) => p.includes("Page 1 of 3 has 2 panel(s)"));
  ok(page2.includes('{"panel":1,"summary":"문어가 나타난다","scene":1,"blocks":[5,6],"actors":[{"id":1,"name":"누리","side":"left","states":{"held":"fishing rod"}},{"id":2,"name":"문어","side":"right","states":{}}]}'),
    "a page is told its panels with the states that are active there, worked out from the whole storyboard");
  ok(page2.includes('{"panel":2,"summary":"누리가 낚싯대를 내려놓는다","scene":1,"blocks":[7,8],"actors":[{"id":1,"name":"누리","side":"left","states":{}}]}'), "an ended state is gone; swapped block numbers are turned round");
  ok(page2.includes('The panel before this page: {"summary":"누리가 배에 오른다","scene":1}') && page2.includes('The panel after this page: {"summary":"둘이 바다로 나간다","scene":2}')
    && page1.includes("This is the first page of the story.") && page3.includes("This is the last page of the story."), "and what comes just before and after it");
  ok(page2.includes("Blocks 5 to 8 belong to this page") && page2.includes("\n[3] 3번째") && page2.includes("\n[10] 10번째") && !page2.includes("\n[2] ") && !page2.includes("\n[11] "), "it gets its own part of the story with two blocks of context on each side, not the whole story");
  ok(page3.includes("Blocks 8 to 12 belong to this page") && page3.includes('"summary":"둘이 바다로 나간다","scene":2,"actors"'), "a page whose block numbers are unusable gets what lies after the page before it");
  ok(page2.includes('"name":"문어","kind":"character","look":"red octopus"') && page2.includes('"name":"바다","tags":"open sea, noon"') && !page2.includes("Make exactly") && !page2.includes("Existing cast:") && !page2.includes("- states: the actor's CONTINUING"),
    "it is given the finished cast and scenes, and is not asked to decide them again");
  ok(page2.startsWith(single.split("\n")[0].replace(/ Turn the story into manga pages\.$/, "")) && ["- lines:", "- sfx:", "- camera:", "- importance:", "  - expression: the face in THIS panel", "  - action: what the body does", "  - tags: anything else true for THIS panel only", "Korean sound words come ONLY from this list"].every((s) => page2.includes(s)),
    "it opens with the same role and carries the rules for tags, dialogue, sound effects and rhythm");
  for (const line of single.split("\n").filter((l) => /^(- When |- KEEP TAGS SHORT|- The camera decides|- lines:|- camera:|- setting:|- importance:|- beat:|- aspect:|- reason:)/.test(l)))
    ok(page2.includes(line), `rule kept word for word in the page request: ${line.slice(0, 40)}…`);
  const shared = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
  ok(shared(page1, page2) > 6000 && page1.slice(0, shared(page1, page2)).includes("scenes: ["), `everything the pages have in common comes first (${shared(page1, page2)} characters), so it can be reused`);

  // ---- when two steps are used
  ai = fakeAI(); B.configure({ fetch: ai.fetch });
  r = await ask({ pages: 2 });
  ok(ai.log.prompts.length === 1 && ai.log.prompts[0] === B.storyboardPrompt(STORY, 2, 2, 3, "rtl", { cast: CAST }, { sfxLang: "ko" }) && r.pages[0].panels[0].summary === "한 번에", "a short plan (under 3 pages) is still one request, with the same prompt as before");
  ai = fakeAI(); B.configure({ fetch: ai.fetch });
  r = await ask({ split: "once" });
  ok(ai.log.prompts.length === 1 && ai.log.prompts[0] === single && r.requests === undefined, "'once' always sends one request");

  // ---- a page that fails on the way is asked for again; the others are not
  let tries = 0;
  ai = fakeAI({ page: (n, count) => (n === 2 && ++tries === 1 ? response(429, { error: { message: "quota" } }) : pageAnswer(n, count)) });
  B.configure({ fetch: ai.fetch });
  r = await ask();
  eq([ai.log.pageOrder.filter((n) => n === 2).length, ai.log.pageOrder.filter((n) => n !== 2).length, r.pages[1].panels[0].actors[0].tags], [2, 2, "happy, running, p2c1 pose"], "a busy answer (429) for one page: that page is asked for once more");
  let wrong = 0;
  ai = fakeAI({ page: (n, count) => pageAnswer(n, n === 1 && ++wrong <= 1 ? count + 1 : count) });
  B.configure({ fetch: ai.fetch });
  r = await ask();
  eq([ai.log.pageOrder.filter((n) => n === 1).length, r.warnings], [2, []], "a page with the wrong number of panels is asked for again");
  ai = fakeAI({ page: (n, count) => pageAnswer(n, n === 3 ? 1 : count) });
  B.configure({ fetch: ai.fetch });
  r = await ask();
  ok(ai.log.pageOrder.filter((n) => n === 3).length === 3 && r.pages[2].panels.length === 2 && r.pages[2].panels[1].summary === "노을" && r.pages[2].panels[1].camera === "" && /3-2 컷은 내용을 받지 못해서 요약만/.test(r.warnings.join()),
    `if it stays short, what came is used and the missing panel is named: ${r.warnings}`);
  ai = fakeAI({ page: (n, count) => (n === 2 ? { panels: [] } : pageAnswer(n, count)) });
  B.configure({ fetch: ai.fetch });
  let e = await ask().catch((x) => x);
  ok(/^2페이지 컷 내용을 받지 못했어\. Gemini가 세 번 다/.test(e.message) && e.kind === "empty" && ai.log.pageOrder.filter((n) => n === 2).length === 3, `a page that stays empty stops the plan, and the message names the page: ${e.message.slice(0, 60)}`);
  ai = fakeAI({ page: (n, count) => (n === 1 ? response(403, { error: { message: "API key not valid" } }) : pageAnswer(n, count)) });
  B.configure({ fetch: ai.fetch });
  e = await ask().catch((x) => x);
  ok(/^1페이지 컷 내용을 받지 못했어\./.test(e.message) && e.status === 403 && ai.log.pageOrder.filter((n) => n === 1).length === 1, "a refused key is not tried again");
  ai = fakeAI({ outline: () => ({ cast: [], scenes: [], pages: [{ panels: [] }] }) });
  B.configure({ fetch: ai.fetch });
  e = await ask().catch((x) => x);
  ok(/^Gemini가 두 번 다 컷이 하나도 없는 빈 답/.test(e.message) && ai.log.prompts.length === 2 && !ai.log.pageOrder.length, "an empty storyboard is asked for twice, then explained; no page is requested");

  // ---- an AI that refuses the answer schema gets the shape in words, in both steps
  let refusedOnce = false;
  ai = fakeAI({ outline: (prompt, log) => (log.schemas.at(-1) && !refusedOnce ? ((refusedOnce = true), response(400, { error: { message: "schema too complex" } })) : OUTLINE) });
  B.configure({ fetch: ai.fetch });
  r = await ask();
  ok(ai.log.prompts.length === 5 && ai.log.schemas.slice(1).every((s) => s === null) && ai.log.prompts[1].includes('Output format: reply with ONE JSON code block') && ai.log.prompts[1].includes('"from":1,"to":1')
    && ai.log.prompts[2].includes('{"panels":[{"actors":[{"id":1,"expression":"","action":"","tags":""}]') && r.pages.length === 3, "after a refused schema the shape is written into the storyboard and page requests");

  // ---- Grok: the request is handed over, the answer collected later
  B.configure({ storage: null, reset: true, retryPause: 0, pollPause: 1 });
  B.keys.set({ grok: "xai-test-0000", grokModel: "grok-4.7", planner: "grok" });
  const calls = [];
  const deferredGrok = ({ polls = 2, answerFor, onPost } = {}) => {
    const jobs = new Map();
    return async (url, options = {}) => {
      calls.push({ url, method: options.method || "GET", auth: options.headers.Authorization, body: options.body ? JSON.parse(options.body) : null });
      if (options.method === "POST") {
        const body = JSON.parse(options.body),
          early = onPost?.(body);
        if (early) return early;
        const id = `job-${jobs.size + 1}`;
        jobs.set(id, { left: polls, body });
        return response(200, { request_id: id });
      }
      const id = url.split("/").pop(),
        job = jobs.get(id);
      if (!job) return response(404, { error: "not found" });
      if (job.left-- > 0) return response(202, "");
      jobs.delete(id); // handed out once
      return response(200, answerFor ? answerFor(job.body) : grok({ pages: [{ panels: [{ summary: "맡겨 둔 답" }] }] }));
    };
  };
  B.configure({ fetch: deferredGrok() });
  r = await ask({ pages: 1 });
  eq([r.pages[0].panels[0].summary, calls.map((c) => `${c.method} ${c.url.replace("https://api.x.ai/v1", "")}`)],
    ["맡겨 둔 답", ["POST /chat/completions", "GET /chat/deferred-completion/job-1", "GET /chat/deferred-completion/job-1", "GET /chat/deferred-completion/job-1"]], "Grok is asked to work on its own; the page asks for the answer until it is there");
  ok(calls[0].body.deferred === true && calls[0].body.response_format.type === "json_schema" && calls.every((c) => c.auth === "Bearer xai-test-0000" && !c.url.includes("xai-test")), "the request says so, keeps its answer schema, and the key travels in the header only");
  calls.length = 0;
  B.configure({ fetch: deferredGrok({ polls: 1, answerFor: (body) => grok(body.messages[0].content.includes("This is step 1 of 2") ? OUTLINE : pageAnswer(Number(body.messages[0].content.match(/Page (\d+) of/)[1]), 2)) }) });
  r = await ask();
  eq([calls.filter((c) => c.method === "POST").length, r.pages.length, r.pages[1].panels[0].actors[0].tags, r.planner], [4, 3, "happy, running, p2c1 pose", "grok"], "two-step planning works the same way with Grok, every request handed over");
  calls.length = 0;
  B.configure({ fetch: async (url, options = {}) => { calls.push(options.method || "GET"); return options.method === "POST" ? response(200, { request_id: "gone" }) : response(404, { error: "no such request" }); } });
  e = await ask({ pages: 1 }).catch((x) => x);
  ok(e.kind === "lost" && /답을 놓쳤어/.test(e.message) && calls.filter((m) => m === "POST").length === 1, `an answer that was already handed out is not paid for twice without asking: ${e.message}`);
  // refused: the ordinary request is used, and remembered
  calls.length = 0;
  B.configure({ fetch: deferredGrok({ onPost: (body) => (body.deferred ? response(400, { code: "invalid-argument", error: "Unknown field: deferred" }) : response(200, grok({ pages: [{ panels: [{ summary: "바로 온 답" }] }] }))) }) });
  r = await ask({ pages: 1 });
  await ask({ pages: 1 });
  eq([r.pages[0].panels[0].summary, calls.map((c) => !!c.body?.deferred)], ["바로 온 답", [true, false, false]], "if handing over is refused the request goes the ordinary way, also next time");
  // a key problem is not mistaken for that
  B.configure({ reset: true });
  B.keys.set({ grok: "xai-test-0000", grokModel: "grok-4.7", planner: "grok" });
  calls.length = 0;
  B.configure({ fetch: deferredGrok({ onPost: () => response(400, { code: "invalid-argument", error: "Incorrect API key provided." }) }) });
  e = await ask({ pages: 1 }).catch((x) => x);
  ok(e.kind === "auth" && calls.length === 1, "a wrong key is reported as a wrong key");
  // a handed-over answer that ignores the schema: the next request goes the ordinary way
  calls.length = 0;
  let sent = 0;
  B.configure({ fetch: deferredGrok({ polls: 0, answerFor: () => grok("sorry, plain words"), onPost: (body) => (++sent > 1 && !body.deferred ? response(200, grok({ pages: [{ panels: [{ summary: "스키마대로" }] }] })) : null) }) });
  r = await ask({ pages: 1 });
  eq([r.pages[0].panels[0].summary, calls.filter((c) => c.method === "POST").map((c) => !!c.body.deferred)], ["스키마대로", [true, false]], "a handed-over answer that is not JSON although a strict schema was asked: the retry goes the ordinary way");
  // the connection check says which way works
  B.configure({ reset: true });
  B.keys.set({ grok: "xai-test-0000", grokModel: "grok-4.7", planner: "grok" });
  const models = response(200, { models: [{ id: "grok-4.7", aliases: [], input_modalities: ["text", "image"], output_modalities: ["text"] }] });
  B.configure({ fetch: ((inner) => async (url, options = {}) => (url.endsWith("/language-models") ? models : inner(url, options)))(deferredGrok({ answerFor: () => grok({ ok: true }) })) });
  ok((await B.checkGrok()).deferred === true, "the connection check reports that answers can be collected later");
  B.configure({ fetch: async (url, options = {}) => (url.endsWith("/language-models") ? models : response(200, grok({ ok: true }))) });
  ok((await B.checkGrok()).deferred === false, "or that they come at once");

  // V6.19.1: checks for a handed-over answer that fail in the browser (a "not ready" it may not read) are sat out
  B.configure({ reset: true });
  B.keys.set({ grok: "xai-test-0000", grokModel: "grok-4.7", planner: "grok" });
  const notes = [];
  let looks = 0;
  const blindGrok = (readyAfter) => async (url, options = {}) => {
    calls.push({ method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    if (options.method === "POST") return JSON.parse(options.body).deferred ? response(200, { request_id: "job-b" }) : response(200, grok({ pages: [{ panels: [{ summary: "바로 보낸 답" }] }] }));
    if (++looks <= readyAfter) throw new TypeError("Failed to fetch");
    return response(200, grok({ pages: [{ panels: [{ summary: "기다려 받은 답" }] }] }));
  };
  calls.length = 0;
  B.configure({ fetch: blindGrok(4), blindLimit: 1000, onNetwork: (n) => notes.push(`${n.state}${n.collecting ? "*" : ""}`) });
  r = await ask({ pages: 1 });
  eq([r.pages[0].panels[0].summary, calls.filter((c) => c.method === "POST").length, calls.filter((c) => c.method === "GET").length, notes], ["기다려 받은 답", 1, 5, ["waiting*", "retrying*"]],
    "failed checks are asked again without sending the request twice, with one note when they start and one when the answer is there");
  calls.length = 0; looks = 0; notes.length = 0;
  B.configure({ fetch: blindGrok(Infinity), blindLimit: 0 });
  r = await ask({ pages: 1 });
  await ask({ pages: 1 });
  eq([r.pages[0].panels[0].summary, calls.filter((c) => c.method === "POST").map((c) => !!c.body.deferred), notes], ["바로 보낸 답", [true, false, false], ["waiting*", "direct*"]],
    "checks that never get through: the request is sent the ordinary way, and so is the next one");
  B.configure({ onNetwork: null, blindLimit: 300000 });

  console.log(`PASS: ${checks} planning-in-steps assertions (story blocks, storyboard and page requests, merging, retries, Grok handed-over requests).`);
})().catch((e) => { console.error(e); process.exit(1); });
