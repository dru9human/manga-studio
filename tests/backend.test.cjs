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
  eq(B.keys.status(), { gemini: false, novelai: false, model: "" }, "empty at first");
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
  ok(B.chatPlanPrompt("s", 1, 2, 3).includes('{"pages":[{"panels":[{"summary"'), "chat prompt shows the answer format");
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
  eq([v.pages[0].panels[0].importance, v.pages[0].panels[0].beat, v.pages[0].panels[0].aspect, v.pages[0].panels[0].present1, v.pages[0].panels[0].present2, v.pages[0].panels[0].character1],
     [5, "dialogue", "tall", true, false, "run"], "values are clamped and cleaned");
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
  eq(p.parameters.v4_prompt.caption.char_captions.map((c) => c.char_caption), ["male, solo male, sitting, smug"], "absent character is dropped");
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
  script = [new TypeError("Failed to fetch")];
  ok(/연결하지 못했어/.test((await B.generateImage({ globals, panel }).catch((x) => x)).message), "network failure is explained");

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

  // ---- picture-based lettering placement
  calls.length = 0;
  script = [answer({ panels: [{ panel: 2, items: [{ item: 1, x: 0.8, y: 0.2, tailX: 0.5, tailY: 0.45, rotation: 0, background: "light" }, { item: 2, x: 1.7, y: -3, tailX: 0.3, tailY: 0.9, rotation: 80, background: "dark" }, { item: 9, x: 0.5, y: 0.5 }, { item: 1, x: 0.1, y: 0.1 }] }, { panel: 5, items: [{ item: 1, x: 0.5, y: 0.5 }] }] })];
  const placed = await B.placeTexts({ direction: "rtl", globals: { character1: "boy", character2: "" }, panels: [
    { panel: 2, jpeg: "QUJD", items: [{ item: 1, kind: "speech", text: "안녕", speaker: 1, w: 0.2, h: 0.3 }, { item: 2, kind: "sfx", text: "ざっ", speaker: 0, w: 0.1, h: 0.1 }] },
    { panel: 3, jpeg: null, items: [{ item: 1, kind: "speech", text: "x", speaker: 1 }] }] });
  eq(placed.panels, [{ panel: 2, items: [{ item: 1, x: 0.8, y: 0.2, tailX: 0.5, tailY: 0.45, rotation: 0, background: "light" }, { item: 2, x: 1, y: 0, tailX: 0.3, tailY: 0.9, rotation: 25, background: "dark" }] }], "placements are clamped; unknown panels, unknown items and duplicates are dropped");
  const sent = JSON.parse(calls[0].options.body).contents[0].parts;
  ok(sent.length === 3 && sent[2].inline_data.mime_type === "image/jpeg" && sent[2].inline_data.data === "QUJD" && sent[0].text.includes("right to left") && sent[0].text.includes('"text":"안녕"') && !sent[0].text.includes("Panel 3"), "pictures go as inline JPEGs with the item list; panels without a picture are skipped");
  eq(await B.placeTexts({ panels: [{ panel: 1, jpeg: null, items: [] }] }), { panels: [] }, "nothing to place means no request");
  script = [response(200, { candidates: [{ finishReason: "IMAGE_SAFETY" }] })];
  e = await B.placeTexts({ panels: [{ panel: 1, jpeg: "QUJD", items: [{ item: 1, kind: "speech", text: "x", speaker: 1 }] }] }).catch((x) => x);
  ok(/컷 그림 내용 때문에/.test(e.message), "a refused picture says it was the picture");
  console.log(`PASS: ${checks} backend assertions (prompts, parsing, NovelAI request, ZIP, keys, errors).`);
})().catch((e) => { console.error(e); process.exit(1); });
