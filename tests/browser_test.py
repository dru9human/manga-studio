"""End-to-end checks in a real Chrome (desktop and phone-sized), with Gemini and NovelAI mocked.

No real API is called and no real key is used: the two providers are replaced by local handlers
that also inspect what the page sends them.

    python3 tests/browser_test.py            # needs playwright + a Chrome/Chromium binary
"""
import io, json, os, sys, threading, zipfile, functools, http.server, socketserver, pathlib, shutil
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
                "summary": f"{p + 1}페이지 {c + 1}번째 장면", "dialogue": "안녕" if c % 2 else "",
                "character1": "standing, smile", "character2": "", "present1": True, "present2": False,
                "interaction": "", "camera": "close-up" if c % 2 else "wide shot", "composition": "", "mood": "calm",
                "setting": "beach, ocean", "common": "", "importance": 5 if c == cuts - 1 else 1 + (c % 3),
                "beat": BEATS[(p + c) % 6], "aspect": ["wide", "square", "tall"][c % 3], "reason": "흐름", "blocking": "",
            })
        out.append({"panels": panels})
    return {"pages": out}


class Mocks:
    def __init__(self):
        self.novelai, self.gemini, self.fail_next = [], [], []

    def attach(self, context):
        context.route("https://generativelanguage.googleapis.com/**", self.on_gemini)
        context.route("https://image.novelai.net/**", self.on_novelai)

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
        text = json.dumps({"ok": True}) if "Reply with the JSON" in (req.post_data or "") else json.dumps(fake_plan())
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
    page.click("#page-svg [data-cut='1']")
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

    # --- one-click: story → panels → layout → pictures (with one simulated busy answer)
    page.evaluate("window.MangaStudioTest = { retryWait: 0.2 }")
    mocks.novelai.clear()
    mocks.fail_next.append(429)
    page.fill("#story", "바닷가에 사는 무언가가 낚시를 하다가 상어를 만난다. 둘은 친구가 된다.")
    page.fill("#page-count", "2")
    page.click("#quick-make")
    page.wait_for_function("document.querySelector('#batch-status').textContent.includes('10/10')", timeout=90000)
    settle(page)
    s = state(page)
    ok(len(s["pages"]) == 2 and all(len(p) == 5 for p in s["pages"]), "plan applied: 2 pages x 5 panels")
    ok(all(panel["image"] and panel["image"]["image"].startswith("data:image/webp") for p in s["pages"] for panel in p), "every panel received a WebP picture")
    ok(all(l["mode"] == "free" and l.get("sig") for l in s["layouts"]), "every page got a doujin layout")
    ok(s["layouts"][0]["sig"] != s["layouts"][1]["sig"], "neighbouring pages are laid out differently")
    ok(s["pages"][0][1]["dialogue"] == "안녕", "dialogue text is kept for later speech bubbles")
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

    # --- reference picture → Precise Reference parameters
    ref = io.BytesIO()
    Image.new("RGB", (2000, 3000), (40, 120, 200)).save(ref, "PNG")
    page.locator("details:has(#model) > summary").click()
    page.set_input_files("#ref-file", {"name": "ref.png", "mimeType": "image/png", "buffer": ref.getvalue()})
    page.wait_for_selector("#ref-preview:not([hidden])")
    page.click("#page-svg [data-cut='0']")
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

    # --- drag a panel with the mouse in layout mode
    page.click("#page-tabs [data-page='0']")
    page.click("#mode-layout")
    settle(page)
    rect_before = state(page)["layouts"][0]["rects"][0]
    box = page.locator("#page-svg [data-cut='0'] polygon.panel-frame").bounding_box()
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

    # --- project export never contains keys
    with page.expect_download() as info:
        page.click("#export-btn")
    project_text = pathlib.Path(info.value.path()).read_text(encoding="utf-8")
    ok(GEMINI_KEY not in project_text and NOVELAI_TOKEN not in project_text, "project file contains no API key")
    project = json.loads(project_text)
    ok(project["schemaVersion"] == 5 and len(project["pages"]) == 2, "project export structure")
    export_path = SHOTS / "project.json"
    export_path.write_text(project_text, encoding="utf-8")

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
    page.click("#page-svg [data-cut='3']")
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
    box = page.locator("#page-svg [data-cut='2'] polygon.panel-frame").bounding_box()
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
    page.locator("#page-svg [data-cut='0']").scroll_into_view_if_needed()
    settle(page)
    before = state(page)["layouts"][0]["rects"][0]
    box = page.locator("#page-svg [data-cut='0'] polygon.panel-frame").bounding_box()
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
    ok(page.locator("#page-svg image").count() >= 4, "imported project shows its pictures")
    page.tap("#mode-view")
    page.screenshot(path=str(SHOTS / "phone_4_imported.png"))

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
