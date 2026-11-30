"""End-to-end checks in a real Chrome (desktop and phone-sized), with Gemini and NovelAI mocked.

No real API is called and no real key is used: the two providers are replaced by local handlers
that also inspect what the page sends them.

    python3 tests/browser_test.py            # needs playwright + a Chrome/Chromium binary
"""
import base64, io, json, os, sys, threading, zipfile, functools, http.server, socketserver, pathlib, shutil
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHOTS = pathlib.Path(os.environ.get("SHOTS", "/tmp/mts_shots"))
SHOTS.mkdir(parents=True, exist_ok=True)
CHROME = os.environ.get("CHROME") or shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")
GEMINI_KEY, NOVELAI_TOKEN = "test-gemini-key-0000", "pst-test-token-0000"
checks = 0


def ok(value, message):
    global checks
    checks += 1
    if not value:
        raise AssertionError(message)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def serve():
    handler = functools.partial(Quiet, directory=str(ROOT))
    server = socketserver.TCPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}/"


BEATS = ["establish", "dialogue", "reaction", "action", "pause", "reveal"]


def fake_plan(pages=2, cuts=5):
    out = []
    for p in range(pages):
        panels = []
        for c in range(cuts):
            panels.append({
                "summary": f"{p + 1}페이지 {c + 1}번째 장면",
                "lines": [{"speaker": 1, "text": "이제 막 온 거잖아!", "tone": "speech"}, {"speaker": 2, "text": "저기, 이제 돌아가자~", "tone": "speech"}] if c % 2 else [],
                "sfx": ["ざっ"] if c % 2 else (["움찔"] if c == 2 else []),
                "character1": "standing, smile", "character2": "", "present1": True, "present2": False,
                "interaction": "", "camera": "close-up" if c % 2 else "wide shot", "composition": "", "mood": "calm",
                "setting": "beach, ocean", "common": "", "importance": 5 if c == cuts - 1 else 1 + (c % 3),
                "beat": BEATS[(p + c) % 6], "aspect": ["wide", "square", "tall"][c % 3], "reason": "흐름", "blocking": "",
            })
        out.append({"panels": panels})
    return {"pages": out}


class Mocks:
    def __init__(self):
        self.novelai, self.gemini, self.fail_next, self.fonts, self.placements, self.plan_answers = [], [], [], [], [], []

    def attach(self, context):
        context.route("https://generativelanguage.googleapis.com/**", self.on_gemini)
        context.route("https://image.novelai.net/**", self.on_novelai)
        # Web fonts are not part of what is tested: answer with an empty stylesheet, note what was asked for.
        context.route("https://fonts.googleapis.com/**", self.on_fonts)
        context.route("https://fonts.gstatic.com/**", lambda route: route.abort())

    def on_fonts(self, route):
        self.fonts.append(route.request.url)
        route.fulfill(status=200, content_type="text/css", headers={"Access-Control-Allow-Origin": "*"}, body="/* test */")

    def placement(self, request):
        """Stand-in for the vision model: balloons along the top, sound effects bottom-left on 'dark' art."""
        parts = request["contents"][0]["parts"]
        pictures = [part["inline_data"] for part in parts if "inline_data" in part]
        listed = {}
        for line in parts[0]["text"].splitlines():
            if line.startswith("Panel ") and ": [" in line:
                head, items = line.split(": ", 1)
                listed[int(head[6:])] = json.loads(items)
        self.placements.append({"prompt": parts[0]["text"], "pictures": pictures, "panels": listed})
        out = []
        for panel, items in listed.items():
            answer = []
            for it in items:
                if it["kind"] == "sfx":
                    answer.append({"item": it["item"], "x": 0.25, "y": 0.8, "tailX": 0.25, "tailY": 0.8, "rotation": 12, "background": "dark"})
                else:
                    answer.append({"item": it["item"], "x": 0.8 - 0.5 * (it["item"] - 1), "y": 0.22, "tailX": 0.5, "tailY": 0.9, "rotation": 0, "background": "light"})
            out.append({"panel": panel, "items": answer})
        return {"panels": out + [{"panel": 99, "items": [{"item": 1, "x": 0.5, "y": 0.5}]}]}

    def on_gemini(self, route):
        req = route.request
        self.gemini.append({"url": req.url, "key": req.headers.get("x-goog-api-key"), "body": req.post_data})
        if req.headers.get("x-goog-api-key") != GEMINI_KEY:
            return route.fulfill(status=400, content_type="application/json", body=json.dumps({"error": {"message": "API key not valid"}}))
        if req.method == "GET":
            models = [{"name": f"models/{n}", "supportedGenerationMethods": ["generateContent"]} for n in
                      ["gemini-2.5-pro", "gemini-3.6-flash", "gemini-3.6-flash-lite", "gemini-4.0-flash-preview", "text-embedding-004", "gemini-3.6-flash-image"]]
            return route.fulfill(status=200, content_type="application/json", body=json.dumps({"models": models}))
        if "gemini-9-gone" in req.url:
            return route.fulfill(status=404, content_type="application/json", body=json.dumps({"error": {"message": "model not found"}}))
        if "inline_data" in (req.post_data or ""):
            text = json.dumps(self.placement(json.loads(req.post_data)))
        else:
            text = json.dumps({"ok": True}) if "Reply with the JSON" in (req.post_data or "") else json.dumps(self.plan_answers.pop(0) if self.plan_answers else fake_plan())
        body = {"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": text}]}}]}
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    def on_novelai(self, route):
        req = route.request
        cors = {"Access-Control-Allow-Origin": "*"}
        if req.method == "OPTIONS":
            return route.fulfill(status=200, headers={**cors, "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST"})
        if req.headers.get("authorization") != "Bearer " + NOVELAI_TOKEN:
            return route.fulfill(status=401, headers=cors, content_type="application/json", body='{"statusCode":401,"message":"Unauthorized"}')
        if req.url.endswith("/user/subscription"):
            return route.fulfill(status=200, headers=cors, content_type="application/json",
                                 body=json.dumps({"tier": 3, "active": True, "trainingStepsLeft": {"fixedTrainingStepsLeft": 10000, "purchasedTrainingSteps": 234}}))
        body = json.loads(req.post_data)
        self.novelai.append(body)
        if self.fail_next:
            status = self.fail_next.pop(0)
            return route.fulfill(status=status, headers=cors, content_type="application/json", body=json.dumps({"statusCode": status, "message": "simulated"}))
        params = body["parameters"]
        w, h = params["width"], params["height"]
        n = len(self.novelai)
        image = Image.new("RGB", (w, h), ((n * 53) % 200 + 30, (n * 97) % 200 + 30, (n * 31) % 200 + 30))
        for x in range(0, w, 64):
            for y in range(0, h, 64):
                if (x // 64 + y // 64) % 2:
                    image.paste(((x // 4) % 255, (y // 5) % 255, 160), (x, y, x + 64, y + 64))
        fmt = "WEBP" if params.get("image_format") == "webp" else "PNG"
        raw = io.BytesIO()
        image.save(raw, fmt)
        packed = io.BytesIO()
        with zipfile.ZipFile(packed, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("image_0." + fmt.lower(), raw.getvalue())
        route.fulfill(status=200, headers=cors, content_type="binary/octet-stream", body=packed.getvalue())


def state(page):
    return page.evaluate("""() => new Promise((resolve, reject) => {
        const r = indexedDB.open('manga-tag-studio-v5', 1);
        r.onsuccess = () => { const g = r.result.transaction('projects').objectStore('projects').get('current');
            g.onsuccess = () => resolve(g.result); g.onerror = () => reject(g.error); };
        r.onerror = () => reject(r.error); })""")


def settle(page, ms=700):
    page.wait_for_timeout(ms)  # autosave is debounced by 400 ms


def check_lettering_after_quick_make(page, s, mocks):
    texts = [[panel["texts"] for panel in p] for p in s["pages"]]
    ok([len(t) for t in texts[0]] == [0, 3, 1, 3, 0], f"planner lines and sound effects became lettering: {[len(t) for t in texts[0]]}")
    cut = texts[0][1]
    ok([t["kind"] for t in cut] == ["speech", "speech", "sfx"] and cut[0]["text"] == "이제 막 온\n거잖아!" and cut[2]["text"] == "ざっ", "balloon text is wrapped, sfx kept as written")
    ok(all(t["placed"] and not t["manual"] for p in texts for c in p for t in c), "everything has a position and is still automatic")
    ok(len(mocks.placements) == 2, f"one picture-reading request per page ({len(mocks.placements)})")
    seen = mocks.placements[0]
    ok(sorted(seen["panels"]) == [2, 3, 4] and len(seen["pictures"]) == 3, "only panels that have lettering are sent, each with its picture")
    for picture in seen["pictures"]:
        jpeg = Image.open(io.BytesIO(base64.b64decode(picture["data"])))
        ok(picture["mime_type"] == "image/jpeg" and jpeg.format == "JPEG" and max(jpeg.size) <= 512 and len(jpeg.resize((16, 16)).getcolors(300)) > 8,
           f"panel picture is a small JPEG of the real art ({jpeg.size})")
    item = seen["panels"][2][0]
    ok(item["kind"] == "speech" and item["text"] == "이제 막 온 거잖아!" and item["speaker"] == 1 and 0 < item["w"] < 1 and 0 < item["h"] < 1, f"items carry text, speaker and size: {item}")
    ok("right to left" in seen["prompt"] and "boy, short white hair" in seen["prompt"], "placement prompt knows the reading direction and who the speakers are")
    ok(abs(cut[2]["x"] - 0.25) < 1e-6 and abs(cut[2]["y"] - 0.8) < 1e-6 and cut[2]["rot"] == 12 and cut[2]["tone"] == "light", f"sfx took the suggested spot, tilt and colour: {cut[2]}")
    ok(cut[0]["x"] > cut[1]["x"] and abs(cut[0]["y"] - cut[1]["y"]) < 0.2 and cut[0]["y"] < 0.4, "balloons moved to the suggested top row")
    ok(0.5 < cut[0]["tailAngle"] < 2.7, f"tail points down towards the speaker ({cut[0]['tailAngle']:.2f})")
    ok(page.locator("#page-svg [data-text]").count() == 7, f"page 1 draws its 7 lettering items ({page.locator('#page-svg [data-text]').count()})")
    ok("말풍선과 효과음 14개" in page.inner_text("#batch-status"), page.inner_text("#batch-status"))
    plan = [g for g in mocks.gemini if g["body"] and "<story>" in g["body"]][-1]["body"]
    ok("lines" in plan and "sfx" in plan and "Japanese kana for physical sounds" in plan, "planning prompt asks for dialogue lines and mixed-language sound effects")
    ok(any("Jua" in u for u in mocks.fonts) and any("Gaegu" in u and "700" in u for u in mocks.fonts) and any("Yusei+Magic" in u for u in mocks.fonts),
       f"lettering fonts are requested once text exists: {mocks.fonts}")


def run_desktop(browser, url, mocks):
    context = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("dialog", lambda d: d.accept())
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    ok(page.locator("#page-svg polygon.panel-frame").count() == 6, "demo page shows its six panels")
    ok(page.inner_text("#layout-source").startswith("동인지식"), "demo uses the doujin layout engine")
    ok("키 없음" in page.inner_text("#gemini-status") and "키 없음" in page.inner_text("#novelai-status"), "no keys on first visit")
    page.screenshot(path=str(SHOTS / "desktop_1_demo.png"))

    # --- relayout cycles through alternatives and can be undone
    def points():
        return page.eval_on_selector_all("#page-svg polygon.panel-frame", "els => els.map(e => e.getAttribute('points')).join('|')")
    first = points()
    page.click("#relayout")
    second = points()
    ok(first != second, "relayout gives a different page")
    ok("다른 안" in page.inner_text("#layout-source"), "variant number is shown")
    page.click("#undo")
    ok(points() == first, "undo restores the previous layout")
    page.click("#redo")
    ok(points() == second, "redo works")

    # --- importance drives the layout immediately
    page.click("#page-svg .panel-group[data-cut='1']")
    before = points()
    page.locator("[data-panel='importance']").fill("5")
    page.locator("[data-panel='importance']").dispatch_event("input")
    ok(points() != before, "raising importance rebuilds the automatic layout")

    # --- slant setting
    page.select_option("#doujin-slant", "0")
    straight = page.evaluate("""() => new Promise(r => setTimeout(() => {
        const q = indexedDB.open('manga-tag-studio-v5', 1); q.onsuccess = () => { const g = q.result.transaction('projects').objectStore('projects').get('current');
        g.onsuccess = () => r(g.result.layouts.every(l => l.rects.every(v => Object.values(v.slants).every(s => Math.abs(s) < 0.01)))); }; }, 700))""")
    ok(straight, "slant 'none' straightens every automatic page")
    page.select_option("#doujin-slant", "1")

    # --- keys dialog + diagnosis (mocked providers)
    page.click("#api-settings")
    page.fill("#gemini-key", GEMINI_KEY)
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#diagnose")
    page.wait_for_selector("#diagnose-log li.good >> nth=1", timeout=15000)
    log = page.inner_text("#diagnose-log")
    ok("Opus" in log and "10,234" in log, f"NovelAI diagnosis shows tier and Anlas: {log}")
    ok("gemini-3.6-flash 사용" in log, f"Gemini diagnosis picks the best stable flash model: {log}")
    page.click("#test-image")
    page.wait_for_selector("#test-image-result:not([hidden])", timeout=20000)
    page.screenshot(path=str(SHOTS / "desktop_2_keys.png"))
    page.click("#keys-form button[type=submit]")
    ok("키 있음" in page.inner_text("#gemini-status") and "키 있음" in page.inner_text("#novelai-status"), "key status pills update")
    stored = page.evaluate("localStorage.getItem('manga-studio-keys-v1')")
    ok(GEMINI_KEY in stored and NOVELAI_TOKEN in stored, "keys are remembered on this device when asked")

    # --- long stories: the field shows its length and stops at 60,000 characters instead of losing the end later
    page.fill("#story", "가" * 25000)
    ok("25,000 / 60,000자" in page.inner_text("#story-count") and "나눠서" in page.inner_text("#story-count"), f"long stories get a gentle warning: {page.inner_text('#story-count')}")
    page.fill("#story", "나" * 70000)
    ok(len(page.input_value("#story")) == 60000 and "꽉 찼어" in page.inner_text("#story-count"), "the field stops at 60,000 characters and says so")

    # --- Gemini answers with no panels (a quiet refusal): retried once, then explained; nothing is replaced
    page.fill("#story", "바닷가에 사는 무언가가 낚시를 하다가 상어를 만난다. 둘은 친구가 된다.")
    page.fill("#page-count", "2")
    before_pages = json.dumps(state(page)["pages"])
    plan_calls = len([g for g in mocks.gemini if g["body"] and "<story>" in g["body"]])
    mocks.plan_answers[:] = [{"pages": [{"panels": []}, {"panels": []}]}, {"pages": [{"panels": []}]}]
    page.click("#ai-plan")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('두 번 다')", timeout=20000)
    ok("성적인 장면" in page.inner_text("#toast") and "기존 작업은 그대로" in page.inner_text("#toast"), f"empty answers are explained: {page.inner_text('#toast')}")
    ok(len([g for g in mocks.gemini if g["body"] and "<story>" in g["body"]]) - plan_calls == 2, "the empty answer was retried once")
    settle(page)
    ok(json.dumps(state(page)["pages"]) == before_pages, "the current pages are kept")
    mocks.plan_answers[:] = [{"pages": [{"panels": []}, {"panels": fake_plan(1, 4)["pages"][0]["panels"]}]}]
    page.click("#ai-plan")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('비어 있어서 뺐어')", timeout=20000)
    settle(page)
    ok(len(state(page)["pages"]) == 1 and len(state(page)["pages"][0]) == 4, "a plan whose first page is empty keeps the other pages")
    page.click("#undo")

    # --- one-click: story → panels → layout → pictures (with one simulated busy answer)
    page.evaluate("window.MangaStudioTest = { retryWait: 0.2 }")
    mocks.novelai.clear()
    mocks.fail_next.append(429)
    page.fill("#story", "바닷가에 사는 무언가가 낚시를 하다가 상어를 만난다. 둘은 친구가 된다.")
    page.fill("#page-count", "2")
    page.click("#quick-make")
    page.wait_for_function("document.querySelector('#batch-status').textContent.includes('자리를 잡았어')", timeout=90000)
    page.wait_for_selector("#busy-status", state="hidden")
    settle(page)
    s = state(page)
    ok(len(s["pages"]) == 2 and all(len(p) == 5 for p in s["pages"]), "plan applied: 2 pages x 5 panels")
    ok(all(panel["image"] and panel["image"]["image"].startswith("data:image/webp") for p in s["pages"] for panel in p), "every panel received a WebP picture")
    ok(all(l["mode"] == "free" and l.get("sig") for l in s["layouts"]), "every page got a doujin layout")
    ok(s["layouts"][0]["sig"] != s["layouts"][1]["sig"], "neighbouring pages are laid out differently")
    check_lettering_after_quick_make(page, s, mocks)
    ok(len(mocks.novelai) == 11, f"10 pictures + 1 retry after the simulated 429 ({len(mocks.novelai)})")
    body = mocks.novelai[-1]
    params = body["parameters"]
    ok(body["model"] == "nai-diffusion-5-full" and body["action"] == "generate", "V5 model requested")
    ok((params["width"], params["height"]) in [(832, 1216), (1024, 1024), (1216, 832)], "size follows the panel shape and stays in the free-generation sizes")
    ok(params["steps"] <= 28 and params["n_samples"] == 1 and params["noise_schedule"] == "karras", "generation settings")
    ok(body["input"].endswith("very aesthetic, masterpiece, no text") and "beach, ocean" in body["input"], f"prompt = scene tags + quality tags: {body['input']}")
    caption = params["v4_prompt"]["caption"]["char_captions"][0]["char_caption"]
    ok(caption.startswith("boy, short white hair") and caption.endswith("standing, smile"), f"fixed appearance + panel action go to the character caption: {caption}")
    ok(len(params["v4_prompt"]["caption"]["char_captions"]) == 1, "absent characters are left out")
    ok(len(params["v4_negative_prompt"]["caption"]["char_captions"]) == 1 and "lowres" in params["negative_prompt"], "negative preset applied")
    ok("director_reference_images" not in params, "no reference parameters without a reference picture")
    plan_request = [g for g in mocks.gemini if g["body"] and "<story>" in g["body"]][-1]
    ok("gemini-3.6-flash:generateContent" in plan_request["url"] and "KEEP TAGS SHORT" in plan_request["body"], "planning request uses the chosen model and the short-tag rule")
    page.screenshot(path=str(SHOTS / "desktop_3_generated.png"))

    # --- black-and-white screentone switch and sound-effect language
    page.locator("details:has([data-global='mono']) > summary").click() if not page.locator("[data-global='mono']").is_visible() else None
    page.check("[data-global='mono']")
    page.click("#page-svg .panel-group[data-cut='0']")
    mocks.novelai.clear()
    page.click("#generate")
    page.wait_for_function("document.querySelector('#generate-status').textContent.includes('완료')", timeout=30000)
    sent = mocks.novelai[-1]
    ok("monochrome, greyscale, screentone" in sent["input"] and "screentone" not in sent["parameters"]["negative_prompt"] and "lowres" in sent["parameters"]["negative_prompt"],
       f"screentone switch adds the tags and stops banning them: {sent['input']}")
    page.uncheck("[data-global='mono']")
    page.select_option("#sfx-lang", "ko")
    page.click("#paste-plan"); page.click("#copy-chat-prompt")
    ok("Korean hangul" in page.input_value("#chat-prompt-text") and "Japanese kana" not in page.input_value("#chat-prompt-text"), "sound-effect language reaches the planning prompt")
    page.click("#close-paste")
    page.select_option("#sfx-lang", "mix")

    # --- reference picture → Precise Reference parameters
    ref = io.BytesIO()
    Image.new("RGB", (2000, 3000), (40, 120, 200)).save(ref, "PNG")
    page.locator("details:has(#model) > summary").click()
    page.set_input_files("#ref-file", {"name": "ref.png", "mimeType": "image/png", "buffer": ref.getvalue()})
    page.wait_for_selector("#ref-preview:not([hidden])")
    page.click("#page-svg .panel-group[data-cut='0']")
    mocks.novelai.clear()
    page.click("#generate")
    page.wait_for_function("document.querySelector('#generate-status').textContent.includes('완료')", timeout=30000)
    params = mocks.novelai[-1]["parameters"]
    ok(len(params["director_reference_images"]) == 1 and len(params["director_reference_images"][0]) > 1000, "reference picture is sent")
    ok(params["director_reference_descriptions"][0]["caption"]["base_caption"] == "character", "reference type")
    ok(params["director_reference_strength_values"] == [0.6] and params["director_reference_information_extracted"] == [1], "reference strength")
    sent = Image.open(io.BytesIO(__import__("base64").b64decode(params["director_reference_images"][0])))
    ok(max(sent.size) == 1536 and sent.size == (1024, 1536), f"reference is scaled down before sending: {sent.size}")
    page.click("#ref-remove")

    # --- lettering mode: add, type, drag, resize, aim the tail, stickers, delete
    page.click("#page-tabs [data-page='0']")
    ok(not page.locator("#text-bar").is_visible(), "lettering tools stay hidden outside lettering mode")
    page.click("#mode-text")
    ok(page.locator("#text-bar").is_visible() and page.locator("#add-speech").is_visible() and not page.locator("#text-editor").is_visible(), "lettering mode shows its tools")
    paper_top = lambda: page.evaluate("document.querySelector('#page-svg').getBoundingClientRect().top + document.querySelector('.stage').scrollTop")
    frame = page.locator("#page-svg .panel-group[data-cut='0'] polygon.panel-frame").bounding_box()
    page.mouse.click(frame["x"] + frame["width"] * 0.5, frame["y"] + frame["height"] * 0.85)
    top_before = paper_top()
    page.click("#add-speech")
    ok(page.locator("#text-editor").is_visible() and page.input_value("#text-content") == "대사", "a new balloon is selected and ready to type")
    ok(abs(paper_top() - top_before) < 1 and page.evaluate("getComputedStyle(document.querySelector('#text-editor')).position") == "fixed", "the editor floats: opening it does not push the page")
    page.fill("#text-content", "새로 넣은 대사야")
    settle(page)
    mine = [t for t in state(page)["pages"][0][0]["texts"]]
    ok(len(mine) == 1 and mine[0]["text"] == "새로 넣은 대사야" and mine[0]["manual"] and mine[0]["placed"], f"typed text is saved on the selected panel: {mine}")
    tid = mine[0]["id"]
    ok(page.locator(f"#page-svg [data-text='{tid}'] tspan").count() == 1 and page.locator("#page-svg .text-select").count() == 1, "the balloon is drawn and outlined as selected")

    def centre_of(sel):
        b = page.locator(sel).first.bounding_box()
        return b["x"] + b["width"] / 2, b["y"] + b["height"] / 2

    def item():
        return next(t for t in state(page)["pages"][0][0]["texts"] if t["id"] == tid)
    x, y = centre_of(f"#page-svg [data-text='{tid}'] tspan")
    page.mouse.move(x, y); page.mouse.down(); page.mouse.move(x - 60, y + 25, steps=6); page.mouse.up()
    settle(page)
    moved = item()
    ok(moved["x"] < mine[0]["x"] - 0.05 and moved["y"] > mine[0]["y"] + 0.02, f"dragging moves the balloon ({mine[0]['x']:.2f},{mine[0]['y']:.2f} → {moved['x']:.2f},{moved['y']:.2f})")
    x, y = centre_of("#page-svg [data-text-handle='scale']")
    page.mouse.move(x, y); page.mouse.down(); page.mouse.move(x + 30, y + 30, steps=6); page.mouse.up()
    settle(page)
    ok(item()["size"] > moved["size"] * 1.15 and page.inner_text("#text-size-value") == str(round(item()["size"])), f"the corner handle resizes it ({moved['size']} → {item()['size']:.1f})")
    x, y = centre_of("#page-svg [data-text-handle='tail']")
    bx, by = centre_of(f"#page-svg [data-text='{tid}'] tspan")
    page.mouse.move(x, y); page.mouse.down(); page.mouse.move(bx - 160, by - 5, steps=6); page.mouse.up()
    settle(page)
    ok(abs(abs(item()["tailAngle"]) - 3.14) < 0.35 and item()["tailLen"] > moved["tailLen"], f"the round handle aims the tail (angle {item()['tailAngle']:.2f})")
    page.select_option("#text-kind", "shout")
    ok(page.locator(f"#page-svg [data-text='{tid}'] path").first.get_attribute("d").count("L") > 12, "changing the kind redraws it as a spiky shout balloon")
    page.select_option("#text-kind", "speech")
    page.click("#undo"); page.click("#redo")
    ok(page.locator(f"#page-svg [data-text='{tid}']").count() == 1, "undo and redo keep lettering")

    page.click("#add-sfx")
    ok(page.input_value("#text-content") == "ざっ" and page.locator("#text-rot-wrap").is_visible() and not page.locator("#text-tail-wrap").is_visible(), "sound effects get tilt and colour controls instead of a tail")
    page.fill("#text-rot", "-15"); page.locator("#text-rot").dispatch_event("input")
    page.select_option("#text-tone", "light")
    page.check("#text-vertical")
    page.click("#add-title")
    for sticker in ["shake", "sweat", "surprise", "note"]:
        page.click(f"[data-sticker='{sticker}']")
    ok(not page.locator("#text-content").is_visible() and page.locator("#text-rot-wrap").is_visible(), "stickers have no text box but can be tilted")
    settle(page)
    kinds = [(t["kind"], t.get("symbol") if t["kind"] == "symbol" else t["text"]) for t in state(page)["pages"][0][0]["texts"]]
    spots = {(round(t["x"], 2), round(t["y"], 2)) for t in state(page)["pages"][0][0]["texts"] if t["kind"] == "symbol"}
    title = state(page)["pages"][0][0]["texts"][2]
    ok(len(spots) == 4 and title["size"] == 72 and title["tone"] == "light" and title["rot"] == -3, f"stickers fan out and the title keeps its big white style: {spots}")
    ok(kinds == [("speech", "새로 넣은 대사야"), ("sfx", "ざっ"), ("sfx", "제목"), ("symbol", "shake"), ("symbol", "sweat"), ("symbol", "surprise"), ("symbol", "note")], f"balloon, sfx, title and four stickers are on the panel: {kinds}")
    sfx = state(page)["pages"][0][0]["texts"][1]
    ok(sfx["rot"] == -15 and sfx["tone"] == "light" and sfx["vertical"], "sfx tilt, colour and vertical stacking are saved")
    page.screenshot(path=str(SHOTS / "desktop_4_lettering.png"))
    page.click("#text-delete")
    page.mouse.click(*centre_of(f"#page-svg [data-text='{tid}'] tspan"))
    page.keyboard.press("Delete")
    settle(page)
    left = state(page)["pages"][0][0]["texts"]
    ok(len(left) == 5 and all(t["id"] != tid for t in left), "the delete button and the Delete key remove the selected item")

    # automatic re-placement leaves hand-placed items alone unless asked; the vision pass does the same
    hand = state(page)["pages"][0][1]["texts"]
    x, y = centre_of(f"#page-svg [data-text='{hand[0]['id']}'] tspan")
    page.mouse.move(x, y); page.mouse.down(); page.mouse.move(x - 30, y + 40, steps=5); page.mouse.up()
    settle(page)
    fixed = state(page)["pages"][0][1]["texts"][0]
    ok(fixed["manual"], "a dragged planner balloon counts as hand-placed")
    mocks.placements.clear()
    page.click("#smart-texts")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('자리를 그림에 맞춰')", timeout=20000)
    settle(page)
    after = state(page)["pages"][0][1]["texts"]
    ok((after[0]["x"], after[0]["y"]) == (fixed["x"], fixed["y"]), "picture-based placement does not move hand-placed lettering")
    ok(len(mocks.placements) == 1 and [i["text"] for i in mocks.placements[0]["panels"][2]] == ["저기, 이제 돌아가자~", "ざっ"], "and only asks about the rest")
    page.mouse.click(*centre_of(f"#page-svg [data-text='{after[1]['id']}'] tspan"))
    ok(page.locator("#text-editor").is_visible() and "말풍선" in page.inner_text("#text-editor-title"), "clicking a balloon opens its editor")
    edit = page.locator("#text-editor").bounding_box()
    mark = page.locator("#page-svg .text-select").bounding_box()
    ok(mark["y"] + mark["height"] <= edit["y"] + 1 or mark["y"] >= edit["y"] + edit["height"], "the selected item is not hidden behind the editor")
    page.click("#text-done")
    ok(not page.locator("#text-editor").is_visible() and page.locator("#page-svg .text-select").count() == 0, "the close button deselects")
    page.mouse.click(*centre_of(f"#page-svg [data-text='{after[1]['id']}'] tspan"))
    page.click("#mode-view")
    ok(not page.locator("#text-editor").is_visible() and not page.evaluate("document.body.classList.contains('text-editing')"), "leaving lettering mode closes the editor")

    # --- the automatic picture-reading step can be switched off (nothing is sent to Gemini then)
    page.click("#mode-text")
    page.click("#text-more > summary")
    ok(page.locator("#text-hint").is_visible() and page.is_checked("#smart-auto"), "picture-based placement after one-click is on by default")
    page.uncheck("#smart-auto")
    settle(page)
    ok(state(page)["settings"]["smartPlace"] is False, "the switch is saved with the project")
    page.click("#mode-view")

    # --- drag a panel with the mouse in layout mode
    page.click("#page-tabs [data-page='0']")
    page.click("#mode-layout")
    settle(page)
    rect_before = state(page)["layouts"][0]["rects"][0]
    box = page.locator("#page-svg .panel-group[data-cut='0'] polygon.panel-frame").bounding_box()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(cx, cy); page.mouse.down(); page.mouse.move(cx + 23, cy + 31, steps=6); page.mouse.up()
    settle(page)
    s = state(page)
    rect_after = s["layouts"][0]["rects"][0]
    ok(abs(rect_after["y"] - rect_before["y"]) > 5 or abs(rect_after["x"] - rect_before["x"]) > 5, "dragging moves the panel")
    ok(s["layouts"][0]["source"].startswith("직접 편집"), "a hand-edited page is marked as such")
    page.click("#undo")

    # --- PNG export is a real 1000x1400 raster with pictures in it
    with page.expect_download() as info:
        page.click("#save-page")
    png = Image.open(info.value.path()).convert("RGB")
    ok(png.size == (1000, 1400), "exported page size")
    ok(len(png.resize((50, 70)).getcolors(4000)) > 40, "exported page is not blank")
    png.save(SHOTS / "export_page.png")
    balloon = next(t for t in state(page)["pages"][0][1]["texts"] if t["kind"] == "speech" and not t["manual"])
    geo = page.evaluate("""(id) => { const g = document.querySelector(`#page-svg [data-text='${id}']`).transform.baseVal.consolidate().matrix; return [g.e, g.f]; }""", balloon["id"])
    region = png.crop((int(geo[0]) - 40, int(geo[1]) - 30, int(geo[0]) + 40, int(geo[1]) + 30)).getcolors(5000)
    white = sum(n for n, c in region if min(c) > 245) / (80 * 60)
    dark = sum(n for n, c in region if max(c) < 70) / (80 * 60)
    ok(white > 0.6 and 0.03 < dark < 0.4, f"the saved PNG has the balloon with its text (white {white:.2f}, ink {dark:.2f})")

    # --- project export never contains keys
    with page.expect_download() as info:
        page.click("#export-btn")
    project_text = pathlib.Path(info.value.path()).read_text(encoding="utf-8")
    ok(GEMINI_KEY not in project_text and NOVELAI_TOKEN not in project_text, "project file contains no API key")
    project = json.loads(project_text)
    ok(project["schemaVersion"] == 5 and len(project["pages"]) == 2, "project export structure")
    ok(len(project["pages"][0][0]["texts"]) == 5 and project["pages"][0][1]["texts"][0]["manual"] and "dialogue" not in project["pages"][0][1], "project file carries the lettering")
    export_path = SHOTS / "project.json"
    export_path.write_text(project_text, encoding="utf-8")

    # --- one-click with the picture-reading step switched off: rule placement only, no picture leaves for Gemini
    sent_before = len(mocks.placements)
    ok(not page.is_checked("#smart-auto"), "the switch is still off")
    page.click("#quick-make")
    page.wait_for_function("document.querySelector('#batch-status').textContent.includes('10/10')", timeout=90000)
    page.wait_for_selector("#busy-status", state="hidden")
    settle(page)
    s = state(page)
    ok(len(mocks.placements) == sent_before, f"no panel picture is sent when the switch is off ({len(mocks.placements) - sent_before} requests)")
    ok(all(t["placed"] for p in s["pages"] for c in p for t in c["texts"]) and "자리를 잡았어" not in page.inner_text("#batch-status"), "lettering is still placed by rule")
    page.click("#mode-text"); page.check("#smart-auto"); page.click("#mode-view")

    # --- chat-AI route: paste a plan, no API involved
    gemini_calls = len(mocks.gemini)
    page.click("#paste-plan")
    page.click("#copy-chat-prompt")
    prompt = page.input_value("#chat-prompt-text")
    ok("바닷가에 사는" in prompt and '"pages"' in prompt and "exactly 2 page" in prompt, "chat prompt carries the story, counts and the answer format")
    page.fill("#plan-paste", "물론이죠!\n```json\n" + json.dumps(fake_plan(3, 4), ensure_ascii=False) + "\n```\n도움이 되었길 바라요.")
    page.click("#apply-pasted-plan")
    settle(page)
    s = state(page)
    ok(len(s["pages"]) == 3 and all(len(p) == 4 for p in s["pages"]), "pasted plan applied")
    ok(len(mocks.gemini) == gemini_calls, "pasting a plan calls no API")
    page.click("#paste-plan")
    page.fill("#plan-paste", '{"pages":[{"panels":[]}]}')
    page.click("#apply-pasted-plan")
    ok("컷이 하나도 없어" in page.inner_text("#paste-status"), f"an empty pasted plan is explained: {page.inner_text('#paste-status')}")
    page.fill("#plan-paste", json.dumps({"페이지": [{"컷": ["상어가 나타난다", "둘이 웃는다"]}]}, ensure_ascii=False))
    page.click("#apply-pasted-plan")
    settle(page)
    ok([p["summary"] for p in state(page)["pages"][0]] == ["상어가 나타난다", "둘이 웃는다"], "a pasted plan with Korean keys and plain sentences is applied")
    page.click("#undo")
    page.click("#paste-plan")
    page.fill("#plan-paste", "{ this is not json")
    page.click("#apply-pasted-plan")
    ok("JSON" in page.inner_text("#paste-status"), "broken paste is explained instead of applied")
    page.click("#close-paste")

    # --- stop button during a batch
    mocks.novelai.clear()
    page.click("#generate-all")
    page.wait_for_selector("#stop-batch:not([hidden])")
    page.wait_for_function("document.querySelector('#busy-label').textContent.includes('2/12') || document.querySelector('#busy-label').textContent.includes('3/12')", timeout=30000)
    page.click("#stop-batch")
    page.wait_for_function("document.querySelector('#batch-status').textContent.includes('중지')", timeout=30000)
    settle(page)
    drawn = sum(1 for p in state(page)["pages"] for panel in p if panel["image"])
    ok(0 < drawn < 12, f"stop keeps finished pictures and skips the rest ({drawn}/12)")

    # --- errors from NovelAI are shown in plain words, nothing is lost
    mocks.fail_next.append(402)
    page.click("#page-svg .panel-group[data-cut='3']")
    page.click("#generate")
    page.wait_for_function("document.querySelector('#generate-status').textContent.includes('402')", timeout=20000)
    ok("Anlas" in page.inner_text("#generate-status"), "payment error is explained")

    # --- reload: project and keys come back
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    ok("3페이지" in page.inner_text("#count-label"), "project restored after reload")
    ok("키 있음" in page.inner_text("#novelai-status"), "keys restored after reload")
    ok(page.locator("#page-svg image").count() >= 1, "pictures restored after reload")

    # --- old V5.1 projects (row layouts) still open
    legacy = {"schemaVersion": 5, "title": "old", "story": "옛 프로젝트", "pages": [[{"summary": "a"}, {"summary": "b"}, {"summary": "c"}]],
              "layouts": [{"rows": [{"panels": [0], "widths": [1], "height": 0.4, "slant": 0}, {"panels": [1, 2], "widths": [0.5, 0.5], "height": 0.6, "slant": 8}]}],
              "globals": {"model": "nai-diffusion-4-5-full", "scale": 5, "steps": 28, "base": "old style"}}
    page.set_input_files("#import-file", {"name": "old.json", "mimeType": "application/json", "buffer": json.dumps(legacy).encode()})
    page.wait_for_function("document.querySelector('#count-label').textContent.includes('1페이지')")
    ok(page.locator("#page-svg polygon.panel-frame").count() == 3 and page.locator("#page-svg g.handle").count() == 2, "legacy row layout renders with its handles")
    ok(page.input_value("#model") == "nai-diffusion-4-5-full", "legacy model choice kept")
    page.click("#relayout")
    ok(page.inner_text("#layout-source").startswith("동인지식"), "legacy page can be converted to the doujin layout")

    # --- clearing keys
    page.click("#api-settings")
    page.click("#clear-keys")
    ok(page.evaluate("localStorage.getItem('manga-studio-keys-v1')") is None, "keys can be wiped from the device")
    page.click("#close-keys")
    # The simulated 429/402 answers are logged by Chrome itself; anything else is a real problem.
    errors = [e for e in errors if not ("Failed to load resource" in e and ("429" in e or "402" in e))]
    ok(not errors, f"no console or page errors on desktop: {errors[:3]}")
    context.close()
    return export_path


def run_phone(browser, url, mocks, project_file):
    context = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True,
                                  user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("dialog", lambda d: d.accept())
    page.goto(url)
    page.wait_for_selector("#quick-make")
    visible = lambda sel: page.locator(sel).is_visible()
    ok(visible(".sidebar") and not visible(".stage") and not visible(".inspector"), "phone starts on the story pane only")
    ok(visible("#pane-nav"), "bottom navigation is shown on phones")
    # On phones Chrome widens the layout viewport when something overflows, so compare with the device width.
    overflow = lambda: page.evaluate("Math.max(document.documentElement.scrollWidth, window.innerWidth) - 390")
    ok(overflow() <= 1, f"story pane does not scroll sideways ({overflow()}px)")
    small = page.evaluate("""() => [...document.querySelectorAll('.sidebar button, .sidebar input:not([type=checkbox]):not([type=range]), .sidebar select, .sidebar textarea')]
        .filter(e => e.offsetParent && (e.getBoundingClientRect().height < 38)).map(e => e.id || e.dataset.global || e.textContent.trim().slice(0, 12))""")
    ok(not small, f"touch targets on the story pane are at least 38px tall: {small}")
    fonts = page.evaluate("""() => [...document.querySelectorAll('input:not([type=checkbox]):not([type=range]):not([type=color]):not([type=file]), textarea, select')]
        .filter(e => parseFloat(getComputedStyle(e).fontSize) < 16).length""")
    ok(fonts == 0, "form fields use 16px text so iOS does not zoom on focus")
    page.screenshot(path=str(SHOTS / "phone_1_story.png"))

    page.tap("#pane-nav [data-pane='page']")
    page.wait_for_selector("#page-svg polygon.panel-frame")
    ok(visible(".stage") and not visible(".sidebar"), "page pane shows the manuscript only")
    width = page.locator("#page-svg").bounding_box()["width"]
    ok(300 < width <= 390, f"manuscript fits the phone width ({width})")
    ok(overflow() <= 1, f"page pane does not scroll sideways ({overflow()}px)")
    ok(page.evaluate("document.querySelector('#mode-view').classList.contains('active')"), "touch devices start in view mode")
    ok(page.evaluate("document.querySelector('#page-svg').style.touchAction") == "pan-y", "view mode lets the page scroll")
    page.screenshot(path=str(SHOTS / "phone_2_page.png"))

    # tap selects, and the cut pane edits that panel
    box = page.locator("#page-svg .panel-group[data-cut='2'] polygon.panel-frame").bounding_box()
    page.touchscreen.tap(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    ok(page.inner_text("#pane-cut-label") == "컷 1-3", "tapping a panel selects it")
    page.tap("#pane-nav [data-pane='cut']")
    ok(visible(".inspector") and page.inner_text("#selected-title") == "1-3 컷", "cut pane shows the selected panel")
    ok(overflow() <= 1, f"cut pane does not scroll sideways ({overflow()}px)")
    page.screenshot(path=str(SHOTS / "phone_3_cut.png"))

    # touch-drag a panel in layout mode (real touch events through the DevTools protocol)
    page.tap("#pane-nav [data-pane='page']")
    page.tap("#mode-layout")
    ok(page.evaluate("document.querySelector('#page-svg').style.touchAction") == "none", "edit modes capture touches")
    handle = page.locator("#page-svg rect.free-handle").first.bounding_box()
    ok(handle["width"] >= 20, f"resize handles are finger sized on a phone ({handle['width']:.1f}px)")
    page.tap("#relayout")  # also makes the fresh phone session save its first state
    page.locator("#page-svg .panel-group[data-cut='0']").scroll_into_view_if_needed()
    settle(page)
    before = state(page)["layouts"][0]["rects"][0]
    box = page.locator("#page-svg .panel-group[data-cut='0'] polygon.panel-frame").bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    cdp = context.new_cdp_session(page)
    cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
    for step in range(1, 7):
        cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x - step * 2, "y": y + step * 6}]})
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    settle(page)
    after = state(page)["layouts"][0]["rects"][0]
    ok(abs(after["y"] - before["y"]) > 20, f"touch drag moves the panel ({before['y']:.0f} → {after['y']:.0f})")
    page.tap("#undo")

    # a project made on the PC opens on the phone
    page.set_input_files("#import-file", str(project_file))
    page.wait_for_function("document.querySelector('#count-label').textContent.includes('2페이지')", timeout=20000)
    page.wait_for_function("document.querySelectorAll('#page-svg image').length >= 4", timeout=20000)  # the demo also has 2 pages
    ok(page.locator("#page-svg image").count() >= 4, "imported project shows its pictures")
    page.tap("#mode-view")
    page.screenshot(path=str(SHOTS / "phone_4_imported.png"))

    # lettering with a finger: drag a balloon that came with the PC project
    page.tap("#mode-text")
    ok(visible("#text-bar") and overflow() <= 1, f"lettering tools fit the phone ({overflow()}px)")
    tiny = page.evaluate("""() => [...document.querySelectorAll('#text-bar button, #text-bar select')].filter(e => e.offsetParent && e.getBoundingClientRect().height < 38).map(e => e.id || e.textContent.trim())""")
    ok(not tiny, f"lettering buttons are finger sized: {tiny}")
    settle(page)
    target = [t for t in state(page)["pages"][0][1]["texts"] if t["kind"] == "speech"][-1]  # the one drawn on top
    page.locator(f"#page-svg [data-text='{target['id']}']").evaluate("el => el.scrollIntoView({ block: 'center' })")  # clear of the bottom navigation
    box = page.locator(f"#page-svg [data-text='{target['id']}'] tspan").first.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
    for step in range(1, 7):
        cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x - step * 3, "y": y + step * 5}]})
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    settle(page)
    dragged = next(t for t in state(page)["pages"][0][1]["texts"] if t["id"] == target["id"])
    ok(dragged["y"] > target["y"] + 0.03 and dragged["manual"], f"touch drag moves a balloon ({target['y']:.2f} → {dragged['y']:.2f})")
    ok(visible("#text-editor") and page.input_value("#text-content") == target["text"], "and selects it for editing")
    handle = page.locator("#page-svg [data-text-handle='scale']").bounding_box()
    ok(handle["width"] >= 20, f"lettering handles are finger sized ({handle['width']:.1f}px)")
    page.screenshot(path=str(SHOTS / "phone_6_lettering.png"))

    # dialogs fit the screen
    page.tap("#api-settings")
    dialog = page.locator("#keys-dialog").bounding_box()
    ok(dialog["width"] <= 390 and dialog["height"] <= 844, "key dialog fits the phone screen")
    page.screenshot(path=str(SHOTS / "phone_5_keys.png"))
    page.tap("#close-keys")
    ok(not errors, f"no console or page errors on the phone: {errors[:3]}")
    context.close()


def main():
    if not CHROME:
        print("SKIP: no Chrome/Chromium found")
        return
    server, url = serve()
    mocks = Mocks()
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        project = run_desktop(browser, url, mocks)
        run_phone(browser, url, mocks, project)
        browser.close()
    server.shutdown()
    print(f"PASS: {checks} browser checks (desktop + phone, providers mocked). Screenshots in {SHOTS}")


if __name__ == "__main__":
    main()
