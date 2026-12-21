"""End-to-end checks in a real Chrome (desktop and phone-sized), with Gemini, Grok (xAI) and NovelAI mocked.

No real API is called and no real key is used: the providers are replaced by local handlers
that also inspect what the page sends them.

    python3 tests/browser_test.py            # needs playwright + a Chrome/Chromium binary
"""
import base64, io, json, os, re, sys, threading, zipfile, functools, http.server, socketserver, pathlib, shutil
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHOTS = pathlib.Path(os.environ.get("SHOTS", "/tmp/mts_shots"))
SHOTS.mkdir(parents=True, exist_ok=True)
CHROME = os.environ.get("CHROME") or shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")
GEMINI_KEY, NOVELAI_TOKEN, GROK_KEY = "test-gemini-key-0000", "pst-test-token-0000", "xai-test-key-0000"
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
    """What a well-behaved planner returns: the given cast kept, one new member (id 7), one scene per page."""
    out = []
    for p in range(pages):
        panels = []
        for c in range(cuts):
            # The mouth opens in panel 3, is reworded in panel 4 and silently dropped in panel 5 (both get repaired);
            # in panel 5 the character has changed clothes. Nothing is re-listed on the next page, a new scene.
            states = [[], [], [{"slot": "face", "tags": "open mouth", "status": "start"}], [{"slot": "face", "tags": "mouth agape", "status": "keep"}],
                      [{"slot": "outfit", "tags": "white swimsuit", "status": "start"}]][min(c, 4)]
            if p and c == 0:
                states = [{"slot": "outfit", "tags": "", "status": "end"}]  # back in the usual clothes on the next page
            actors = [{"id": 1, "tags": "standing, smile", "states": states, "side": "left"}]
            if c % 2:
                actors.append({"id": 7, "tags": "looming", "states": [], "side": "right"})
            panels.append({
                "summary": f"{p + 1}페이지 {c + 1}번째 장면", "scene": p + 1, "actors": actors,
                "lines": [{"speaker": 1, "text": "이제 막 온 거잖아!", "tone": "speech"}, {"speaker": 7, "text": "저기, 이제 돌아가자~", "tone": "speech"}] if c % 2 else [],
                "sfx": ["ざっ"] if c % 2 else (["움찔"] if c == 2 else []),
                "interaction": "", "camera": "close-up" if c % 2 else "wide shot", "composition": "", "mood": "calm",
                "setting": "at the shore" if c == 0 else "", "common": "", "importance": 5 if c == cuts - 1 else 1 + (c % 3),
                "beat": BEATS[(p + c) % 6], "aspect": ["wide", "square", "tall"][c % 3], "reason": "흐름", "blocking": "",
            })
        out.append({"panels": panels})
    return {
        # The planner rewrites the look and outfit of an existing member (must be ignored) and adds one.
        "cast": [{"id": 1, "name": "민우", "kind": "character", "look": "should be ignored", "outfit": "ignored too"}, {"id": 7, "name": "문어 괴물", "kind": "character", "look": "octopus monster, red skin", "outfit": ""}],
        "scenes": [{"id": n + 1, "name": f"장면 {n + 1}", "tags": "beach, ocean"} for n in range(pages)],
        "pages": out,
    }


def legacy_plan(pages=2, cuts=5):
    """The answer shape from before the cast existed: two fixed characters."""
    return {"pages": [{"panels": [{
        "summary": f"{p + 1}페이지 {c + 1}번째 장면", "dialogue": "안녕" if c % 2 else "", "character1": "standing, smile", "character2": "", "present1": True, "present2": False,
        "camera": "wide shot", "setting": "beach, ocean", "importance": 2, "beat": "dialogue", "aspect": "square"} for c in range(cuts)]} for p in range(pages)]}


def outline_of(plan):
    """Step 1 of a two-step plan: the storyboard part of a full plan, each panel showing one story block."""
    n = 0
    pages = []
    for page in plan["pages"]:
        panels = []
        for q in page["panels"]:
            n += 1
            panels.append({"summary": q["summary"], "scene": q["scene"], "actors": [{"id": a["id"], "states": a["states"], "side": a["side"]} for a in q["actors"]], "from": n, "to": n})
        pages.append({"panels": panels})
    return {"cast": plan["cast"], "scenes": plan["scenes"], "pages": pages}


def page_of(plan, number):
    """Step 2: what a page writer adds to the storyboard's panels."""
    keep = ["lines", "sfx", "interaction", "camera", "composition", "mood", "setting", "common", "importance", "beat", "aspect", "reason", "blocking"]
    return {"panels": [{"actors": [{"id": a["id"], "tags": a["tags"]} for a in q["actors"]], **{k: q[k] for k in keep}} for q in plan["pages"][number - 1]["panels"]]}


class Mocks:
    def plan_for(self, text):
        """The planner: one full answer, or (long stories) the storyboard first and then each page."""
        page = re.search(r"Page (\d+) of (\d+) has (\d+) panel", text)
        if page:
            self.step_pages.append(int(page.group(1)))
            if self.step_fail and self.step_fail[0] == int(page.group(1)):
                self.step_fail.pop(0)
                return None
            return page_of(self.step_plan, int(page.group(1)))
        if "This is step 1 of 2" in text:
            asked = re.search(r"Make exactly (\d+) page\(s\), each with (\d+) to (\d+) panels", text)
            self.step_plan = self.plan_answers.pop(0) if self.plan_answers else fake_plan(int(asked.group(1)), int(asked.group(2)))
            self.step_outlines.append(text)
            return outline_of(self.step_plan)
        return self.plan_answers.pop(0) if self.plan_answers else fake_plan()

    def __init__(self):
        self.step_plan, self.step_pages, self.step_outlines, self.step_fail = None, [], [], []
        self.grok_deferred, self.grok_jobs, self.grok_polls = False, {}, []
        self.novelai, self.gemini, self.fail_next, self.fonts, self.placements, self.plan_answers = [], [], [], [], [], []
        self.anlas, self.cast_requests, self.grok = 10234, [], []
        self.writer, self.writer_script = [], []  # NovelAI text API: requests seen, and per-request answers to force (None = normal)
        self.writer_lists = []  # NovelAI text API: model list requests (the 소설 쓰는 모델 picker)
        self.grok_extra_models = []  # more models for xAI's list (V6.18: grok-4.5 for the writer)
        self.check_reply = "없음"  # what 소설 점검 answers
        self.short_scenes = 0  # how many of the next scenes come back short (V6.18: they are carried on)
        self.cast_sheets = None  # V6.19: the extra reference sheets the cast answer plans
        self.effect_requests = []  # the picture pass for sound effects and marks
        self.fix_requests, self.fix_answers = [], []  # ✦ AI로 고치기: what was asked, and answers to force
        self.detail = False  # True: pictures as heavy as real ones (about half a megabyte), for the memory checks
        self.grok_cost = 25000000  # what each Grok answer says it cost, in xAI's ticks (10^10 to the dollar): $0.0025
        self.novel_fixes = []  # 소설 고치기: the parts asked about

    def attach(self, context):
        context.route("https://generativelanguage.googleapis.com/**", self.on_gemini)
        context.route("https://api.x.ai/**", self.on_grok)
        context.route("https://image.novelai.net/**", self.on_novelai)
        context.route("https://text.novelai.net/**", self.on_writer)
        # Web fonts are not part of what is tested: answer with an empty stylesheet, note what was asked for.
        context.route("https://fonts.googleapis.com/**", self.on_fonts)
        context.route("https://fonts.gstatic.com/**", lambda route: route.abort())

    def on_fonts(self, route):
        self.fonts.append(route.request.url)
        route.fulfill(status=200, content_type="text/css", headers={"Access-Control-Allow-Origin": "*"}, body="/* test */")

    def effects(self, parts):
        """Stand-in for the vision model asked for sound effects and marks: a loud word and a shiver per panel,
        plus a phrase and an unknown mark that the site has to drop."""
        listed = [int(line[6:line.index(":")]) for line in parts[0]["text"].splitlines() if line.startswith("Panel ") and ": what happens:" in line]
        self.effect_requests.append({"prompt": parts[0]["text"], "pictures": [p["inline_data"] for p in parts if "inline_data" in p], "panels": listed})
        return {"panels": [{"panel": n,
                            "sfx": [{"text": "쾅", "x": 0.7, "y": 0.75, "size": "L", "rotation": -12, "vertical": False, "background": "dark"},
                                    {"text": "이건 문장이라서 빠져", "x": 0.5, "y": 0.5, "size": "M", "rotation": 0, "vertical": False, "background": "light"}],
                            "marks": [{"mark": "shake", "x": 0.2, "y": 0.4, "size": "M", "rotation": 4, "background": "light"},
                                      {"mark": "dance", "x": 0.5, "y": 0.5, "size": "M", "rotation": 0, "background": "light"}]} for n in listed]}

    FIXED = {"note": "가리키는 동작이 장면 칸에 있어서 둘 다 하고 있었어. 민우 쪽으로 옮기고 상반신으로 당겼어.", "camera": "upper body", "composition": "centered", "interaction": "",
             "mood": "calm", "setting": "", "common": "pointing, sign",
             "actors": [{"id": 1, "expression": "smile", "action": "pointing", "tags": "looking at viewer", "states": [{"slot": "posture", "tags": "standing"}, {"slot": "outfit", "tags": "must be ignored"}], "side": "auto"}],
             "advice": ""}

    def fix(self, text, pictures):
        """Stand-in for the story AI asked to set one panel again."""
        self.fix_requests.append({"prompt": text, "pictures": pictures})
        return self.fix_answers.pop(0) if self.fix_answers else self.FIXED

    def placement(self, request):
        """Stand-in for the vision model: balloons along the top, sound effects bottom-left on 'dark' art."""
        parts = request["contents"][0]["parts"]
        if "sound-effect artist" in parts[0]["text"]:
            return self.effects(parts)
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
        if "fixing ONE manga panel" in (req.post_data or ""):
            parts = json.loads(req.post_data)["contents"][0]["parts"]
            text = json.dumps(self.fix(parts[0]["text"], [part["inline_data"] for part in parts if "inline_data" in part]))
        elif "inline_data" in (req.post_data or ""):
            text = json.dumps(self.placement(json.loads(req.post_data)))
        elif "list its cast" in (req.post_data or ""):
            self.cast_requests.append(req.post_data)
            text = json.dumps({"cast": [{"id": 1, "name": "x", "kind": "character", "look": "ignored"}, {"id": 9, "name": "여우", "kind": "character", "look": "red fox, white belly"}, {"id": 10, "name": "낚싯대", "kind": "prop", "look": "wooden fishing rod"}]})
        else:
            if "Reply with the JSON" in (req.post_data or ""):
                text = json.dumps({"ok": True})
            else:
                planned = self.plan_for(json.loads(req.post_data)["contents"][0]["parts"][0]["text"])
                if planned is None:
                    return route.fulfill(status=503, content_type="application/json", body=json.dumps({"error": {"message": "overloaded"}}))
                text = json.dumps(planned)
        body = {"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": text}]}}]}
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    def on_grok(self, route):
        """xAI's OpenAI-style API, with the CORS answers the real one gives (checked 2026-11-30)."""
        req = route.request
        cors = {"access-control-allow-origin": "*"}
        if req.method == "OPTIONS":
            return route.fulfill(status=200, headers={**cors, "access-control-allow-headers": "*", "access-control-allow-methods": "*"})
        body = json.loads(req.post_data) if req.post_data else None
        content = body["messages"][0]["content"] if body else ""
        text = content if isinstance(content, str) else "\n".join(part.get("text", "") for part in content)
        if "/chat/deferred-completion/" in req.url:
            # A handed-over request: "not ready" once, then the answer, which is given out a single time.
            job = req.url.rsplit("/", 1)[1]
            self.grok_polls.append({"job": job, "auth": req.headers.get("authorization")})
            waiting = self.grok_jobs.get(job)
            if waiting is None or req.headers.get("authorization") != "Bearer " + GROK_KEY:
                return route.fulfill(status=404, headers=cors, content_type="application/json", body=json.dumps({"code": "not-found", "error": "no such request"}))
            if waiting["polls"] > 0:
                waiting["polls"] -= 1
                return route.fulfill(status=202, headers=cors, body="")
            del self.grok_jobs[job]
            return route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(waiting["reply"]))
        self.grok.append({"url": req.url, "method": req.method, "auth": req.headers.get("authorization"), "body": body, "text": text})
        if req.headers.get("authorization") != "Bearer " + GROK_KEY:
            return route.fulfill(status=400, headers=cors, content_type="application/json",
                                 body=json.dumps({"code": "invalid-argument", "error": "Incorrect API key provided. You can obtain an API key from https://console.x.ai."}))
        if req.method == "GET":
            models = [*self.grok_extra_models, {"id": "grok-4.7", "aliases": ["grok-4.7-latest"], "input_modalities": ["text", "image"], "output_modalities": ["text"]},
                      {"id": "grok-420-reasoning", "aliases": [], "input_modalities": ["text"], "output_modalities": ["text"]},
                      {"id": "grok-code-fast-1", "aliases": [], "input_modalities": ["text"], "output_modalities": ["text"]},
                      {"id": "grok-imagine-image", "aliases": [], "input_modalities": ["text"], "output_modalities": ["image"]}]
            return route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps({"models": models}))
        if isinstance(body.get("response_format"), dict) and body["response_format"].get("type") == "text":
            # the story writer on Grok: plain prose, not a JSON plan
            prose = self.writer_reply_text(body["messages"][-1]["content"])
            reply = {"id": "g", "object": "chat.completion", "model": body["model"],
                     "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": prose, "refusal": None}}],
                     "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2, **({} if self.grok_cost is None else {"cost_in_usd_ticks": self.grok_cost})}}
            return route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(reply, ensure_ascii=False))
        if "fixing ONE manga panel" in text:
            answer = self.fix(text, [part["image_url"]["url"] for part in content if part.get("type") == "image_url"] if isinstance(content, list) else [])
        elif isinstance(content, list) and any(part.get("type") == "image_url" for part in content):
            # Same stand-in vision model as for Gemini: turn the parts into Gemini's shape and reuse it.
            parts = [{"inline_data": {"mime_type": "image/jpeg", "data": part["image_url"]["url"].split(",", 1)[1]}} if part.get("type") == "image_url"
                     else {"text": part["text"]} for part in content]
            answer = self.placement({"contents": [{"parts": parts}]})
        elif "list its cast" in text:
            self.cast_requests.append(text)
            answer = {"cast": [{"id": 1, "name": "x", "kind": "character", "look": "ignored"}, {"id": 9, "name": "여우", "kind": "character", "look": "red fox, white belly"}, {"id": 11, "name": "등대", "kind": "prop", "look": "white lighthouse"}]}
            if self.cast_sheets is not None:
                answer["sheets"] = self.cast_sheets
        elif "Reply with the JSON" in text:
            answer = {"ok": True}
        else:
            answer = self.plan_for(text)
            if answer is None:
                return route.fulfill(status=503, headers=cors, content_type="application/json", body=json.dumps({"error": "Service unavailable"}))
        reply = {"id": "test", "object": "chat.completion", "model": body["model"],
                 "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": json.dumps(answer, ensure_ascii=False), "refusal": None}}],
                 "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2, **({} if self.grok_cost is None else {"cost_in_usd_ticks": self.grok_cost})}}
        if self.grok_deferred and body.get("deferred"):
            job = f"job-{len(self.grok_polls)}-{len(self.grok_jobs)}-{len(self.grok)}"
            self.grok_jobs[job] = {"polls": 1, "reply": reply}
            return route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps({"request_id": job}))
        route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(reply))

    PLOT = ("1. 출항 — 부두, 아침\n등장: 누리\n내용: 누리가 낚싯대를 메고 배에 오른다.\n대사: \"오늘은 큰 거 잡는다!\"\n\n"
            "2. 입질 — 바다 위, 낮\n등장: 누리, 문어\n내용: 문어가 미끼를 문다.\n대사: \"으악!\"\n\n"
            "3. 친구 — 해변, 저녁\n등장: 누리, 문어\n내용: 둘이 나란히 앉아 웃는다.\n대사: \"내일 또 와.\"")

    def on_writer(self, route):
        """NovelAI's OpenAI-style text API (/oa/v1), answering CORS the way the real one does."""
        req = route.request
        cors = {"Access-Control-Allow-Origin": "*"}
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers={**cors, "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST"})
        body = json.loads(req.post_data) if req.post_data else None
        # the model list (소설 쓰는 모델, fetched when the writer opens) is kept apart from the writing requests
        (self.writer_lists if req.method == "GET" else self.writer).append({"url": req.url, "method": req.method, "auth": req.headers.get("authorization"), "body": body})
        if req.headers.get("authorization") != "Bearer " + NOVELAI_TOKEN:
            return route.fulfill(status=401, headers=cors, content_type="application/json", body='{"statusCode":401,"message":"Unauthorized"}')
        if req.method == "GET":
            return route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps({"object": "list", "data": [{"id": "glm-4-6"}, {"id": "glm-4-5"}, {"id": "xialong-v1"}]}))
        forced = self.writer_script.pop(0) if self.writer_script else None
        if isinstance(forced, int):
            return route.fulfill(status=forced, headers=cors, content_type="application/json", body=json.dumps({"statusCode": forced, "message": "simulated"}))
        if isinstance(forced, dict) and "choice" in forced:  # NovelAI's real shape: token numbers, empty text
            reply = {"id": "cmpl-test", "object": "chat.completion.chunk", "created": 1, "model": body["model"], "choices": [forced["choice"]],
                     "usage": {"prompt_tokens": 120, "completion_tokens": len(forced["choice"].get("token_ids", [])), "total_tokens": 0, "prompt_tokens_details": None}}
            return route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(reply))
        if isinstance(forced, dict):  # a reply of a given shape, e.g. thinking that used up the length
            message = {k: v for k, v in forced.items() if k != "finish"}
            reply = {"id": "w", "object": "chat.completion", "model": body["model"], "choices": [{"index": 0, "finish_reason": forced.get("finish", "stop"), "message": {"role": "assistant", **message}}]}
            return route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(reply, ensure_ascii=False))
        text = self.writer_reply_text(body["messages"][-1]["content"])
        reply = {"id": "w", "object": "chat.completion", "model": body["model"],
                 "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": text}}],
                 "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}
        route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps(reply, ensure_ascii=False))

    def writer_reply_text(self, prompt):
        """The prose the story writer gets back, used by both NovelAI (on_writer) and Grok (on_grok).
        A scene is padded past the ~1200자 continuation threshold so 이어쓰기 does not fire in the plain tests."""
        part = re.search(r"이번에 쓸 부분 \((\d+)/(\d+)\)", prompt)
        fixing = re.search(r"고칠 부분 \((\d+)/(\d+)\):\n(.*?)\n\n수정사항:", prompt, re.S)
        if "앞뒤가 안 맞는 곳만" in prompt:  # 소설 점검
            return self.check_reply
        if "이어서 더 써" in prompt:  # continuation of a short scene
            return "이어 쓴 부분. 누리가 한참 더 바라보았다."
        if fixing:
            # 소설 고치기: a part with a quoted line gets it louder; the others stay ("그대로")
            self.novel_fixes.append({"part": int(fixing.group(1)), "of": int(fixing.group(2)), "text": fixing.group(3), "prompt": prompt})
            said = fixing.group(3)
            return said.replace("말했다", "외쳤다") if "말했다" in said else "그대로"
        if part and self.short_scenes > 0:
            self.short_scenes -= 1
            return f"장면 {part.group(1)} 짧은 본문. 누리가 말했다. \"가자.\""
        if part:
            filler = "파도가 잔잔하게 일렁였다. " * 95  # ~1,235자, over the continuation threshold and under the 1,500자 tail window
            return f"<think></think>장면 {part.group(1)} 본문. 부두의 아침, 노란 비옷을 입은 누리가 말했다. \"오늘은 큰 거 잡는다!\" {filler}"
        if "이야기 아이디어를 한두 문장으로" in prompt:
            # the idea helper: an idea naming the characters and the subject it was given
            self.ideas = getattr(self, "ideas", 0) + 1
            listed = prompt.split("이 등장인물로 써", 1)[1].split("규칙:", 1)[0] if "이 등장인물로 써" in prompt else ""
            who = "와 ".join(re.findall(r"^- ([^:\n]+)", listed, re.M)) or "주인공"
            theme, place, event = (re.search(rf"^{k}: (.+)$", prompt, re.M) for k in ("주제", "장소", "사건"))
            what = f"‘{theme.group(1)}’ 이야기를" if theme else f"{place.group(1)}에서 {event.group(1)}을(를)"
            return f'<think></think>아이디어: "{who}가 {what} 겪는다.\n({self.ideas}번째)"'
        if "수정사항:" in prompt:
            return self.PLOT.replace("문어가 미끼를 문다.", "문어가 먼저 미끼로 장난친다.")
        return self.PLOT

    def on_novelai(self, route):
        req = route.request
        cors = {"Access-Control-Allow-Origin": "*"}
        if req.method == "OPTIONS":
            return route.fulfill(status=200, headers={**cors, "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST"})
        if req.headers.get("authorization") != "Bearer " + NOVELAI_TOKEN:
            return route.fulfill(status=401, headers=cors, content_type="application/json", body='{"statusCode":401,"message":"Unauthorized"}')
        if req.url.endswith("/user/subscription"):
            return route.fulfill(status=200, headers=cors, content_type="application/json",
                                 body=json.dumps({"tier": 3, "active": True, "trainingStepsLeft": {"fixedTrainingStepsLeft": self.anlas - 234, "purchasedTrainingSteps": 234}}))
        body = json.loads(req.post_data)
        self.novelai.append(body)
        if self.fail_next:
            status = self.fail_next.pop(0)
            return route.fulfill(status=status, headers=cors, content_type="application/json", body=json.dumps({"statusCode": status, "message": "simulated"}))
        params = body["parameters"]
        w, h = params["width"], params["height"]
        n = len(self.novelai)
        self.anlas -= 4  # every picture costs a little in this pretend account
        image = Image.new("RGB", (w, h), ((n * 53) % 200 + 30, (n * 97) % 200 + 30, (n * 31) % 200 + 30))
        for x in range(0, w, 64):
            for y in range(0, h, 64):
                if (x // 64 + y // 64) % 2:
                    image.paste(((x // 4) % 255, (y // 5) % 255, 160), (x, y, x + 64, y + 64))
        if self.detail:  # texture that does not compress, like a real drawing
            image = Image.blend(image, Image.frombytes("RGB", (w, h), os.urandom(w * h * 3)), 0.35)
        fmt = "WEBP" if params.get("image_format") == "webp" else "PNG"
        raw = io.BytesIO()
        image.save(raw, fmt)
        packed = io.BytesIO()
        with zipfile.ZipFile(packed, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("image_0." + fmt.lower(), raw.getvalue())
        route.fulfill(status=200, headers=cors, content_type="binary/octet-stream", body=packed.getvalue())


def B_use_coords(page):
    """What the app would send for the selected panel, read from its request preview."""
    with page.expect_download() as info:
        page.click("#preview-json")
    return json.loads(pathlib.Path(info.value.path()).read_text(encoding="utf-8"))["parameters"]["use_coords"]


def state_now(page):
    settle(page)
    return state(page)


def backup(page):
    """The project file is saved from the 파일 menu (저장 saves pictures since V6.11)."""
    page.click("#import-btn")
    page.click("#backup-project")


READ_SAVED = """() => new Promise((resolve, reject) => {
        // V6.14.1: the record holds a mark where a picture was; the picture's text is in the "blobs" store.
        const r = indexedDB.open('manga-tag-studio-v6', 1);
        r.onsuccess = () => { const tx = r.result.transaction(['projects', 'blobs']), g = tx.objectStore('projects').get('current'), a = tx.objectStore('blobs').getAll(), k = tx.objectStore('blobs').getAllKeys();
            tx.oncomplete = () => { const blobs = new Map(k.result.map((id, i) => [id, a.result[i]])), MARK = '\u0001blob:';
                const un = (v) => typeof v === 'string' && v.startsWith(MARK) ? (blobs.has(v.slice(MARK.length)) ? blobs.get(v.slice(MARK.length)) : 'MISSING ' + v.slice(MARK.length))
                    : Array.isArray(v) ? v.map(un) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([key, x]) => [key, un(x)])) : v;
                r.result.close(); resolve(RAW ? { record: g.result, keys: k.result, sizes: a.result.map((x) => x.length) } : un(g.result)); };
            tx.onerror = () => reject(tx.error); };
        r.onerror = () => reject(r.error); })"""


def state(page):
    """The project as it is saved in the browser, pictures put back in."""
    return page.evaluate(READ_SAVED.replace("RAW", "false"))


def saved_raw(page):
    """The saved record as it is (marks instead of pictures), the ids of the saved pictures and their sizes."""
    return page.evaluate(READ_SAVED.replace("RAW", "true"))


def wait_idle(page, quiet=1200, timeout=90000):
    """Until nothing has been running for `quiet` ms: one job can follow another (drawing, then sound effects)."""
    page.evaluate("window.__idleSince = 0")  # a quiet spell seen by an earlier wait does not count
    page.wait_for_function("""(quiet) => { const now = Date.now(), busy = !document.querySelector('#busy-status').hidden;
        if (busy || !window.__idleSince) window.__idleSince = busy ? 0 : now; return !busy && now - window.__idleSince >= quiet; }""", arg=quiet, timeout=timeout, polling=100)


def settle(page, ms=700):
    page.wait_for_timeout(ms)  # autosave is debounced by 400 ms


def check_lettering_after_quick_make(page, s, mocks):
    texts = [[panel["texts"] for panel in p] for p in s["pages"]]
    # V6.14: the planner's lines become balloons; its sound effects wait as hints. Nothing letters them until the
    # user asks: then one picture-reading pass per page letters a sound effect and a mark into each panel.
    note = page.inner_text("#batch-status")
    ok([len(t) for t in texts[0]] == [0, 2, 0, 2, 0] and not mocks.effect_requests and "말풍선 8개" in note and "효과음은 컷을 다 고친 뒤" in note and "♪ 효과음 한꺼번에 넣기" in note,
       f"quick make stops before the sound effects and says how to add them: {note}")
    page.click("#effects-batch")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('그림에 맞춰 넣었어')", timeout=30000)
    wait_idle(page)
    ok("효과음 10개와 효과 10개를 그림에 맞춰 넣었어" in page.inner_text("#toast"), page.inner_text("#toast"))
    settle(page)
    s = state(page)
    texts = [[panel["texts"] for panel in p] for p in s["pages"]]
    ok([len(t) for t in texts[0]] == [2, 4, 2, 4, 2], f"planner lines became balloons, and each drawn panel got its effects: {[len(t) for t in texts[0]]}")
    cut = texts[0][1]
    ok([t["kind"] for t in cut] == ["speech", "speech", "sfx", "symbol"] and cut[0]["text"] == "이제 막 온\n거잖아!" and cut[2]["text"] == "쾅" and cut[3]["symbol"] == "shake",
       f"balloon text is wrapped; the sound effect and the mark come from looking at the picture: {[(t['kind'], t.get('text')) for t in cut]}")
    ok([p["sfxPlan"] for p in s["pages"][0]] == [[], ["ざっ"], ["움찔"], ["ざっ"], []] and not any(t["kind"] == "sfx" and t["text"] in ("ざっ", "움찔") for p in texts for c in p for t in c),
       "the planner's words stayed hints and were not lettered at once")
    ok(all(t["placed"] and not t["manual"] for p in texts for c in p for t in c), "everything has a position and is still automatic")
    ok(len(mocks.placements) == 2, f"one picture-reading request per page for the balloons ({len(mocks.placements)})")
    seen = mocks.placements[0]
    ok(sorted(seen["panels"]) == [2, 4] and len(seen["pictures"]) == 2, f"only panels that have balloons are sent, each with its picture: {sorted(seen['panels'])}")
    for picture in seen["pictures"]:
        jpeg = Image.open(io.BytesIO(base64.b64decode(picture["data"])))
        ok(picture["mime_type"] == "image/jpeg" and jpeg.format == "JPEG" and max(jpeg.size) <= 512 and len(jpeg.resize((16, 16)).getcolors(300)) > 8,
           f"panel picture is a small JPEG of the real art ({jpeg.size})")
    item = seen["panels"][2][0]
    ok(item["kind"] == "speech" and item["text"] == "이제 막 온 거잖아!" and item["speaker"] == 1 and 0 < item["w"] < 1 and 0 < item["h"] < 1, f"items carry text, speaker and size: {item}")
    ok("right to left" in seen["prompt"] and "boy, short white hair" in seen["prompt"], "placement prompt knows the reading direction and who the speakers are")
    effects = mocks.effect_requests[-2:]
    ok(len(mocks.effect_requests) == 2 and all(len(e["pictures"]) == 5 and e["panels"] == [1, 2, 3, 4, 5] for e in effects),
       f"after the balloons, one sound-effect request per page with every panel's picture ({len(mocks.effect_requests)})")
    ok("ざっ" in effects[0]["prompt"] and "움찔" in effects[0]["prompt"], "the planner's words go along as hints")
    ok(abs(cut[2]["x"] - 0.7) < 1e-6 and abs(cut[2]["y"] - 0.75) < 1e-6 and cut[2]["rot"] == -12 and cut[2]["tone"] == "light", f"the sound effect took the suggested spot, tilt and colour: {cut[2]}")
    ok(cut[0]["x"] > cut[1]["x"] and abs(cut[0]["y"] - cut[1]["y"]) < 0.2 and cut[0]["y"] < 0.4, "balloons moved to the suggested top row")
    ok(0.5 < cut[0]["tailAngle"] < 2.7, f"tail points down towards the speaker ({cut[0]['tailAngle']:.2f})")
    ok(page.locator("#page-svg [data-text]").count() == 14, f"page 1 draws its 14 lettering items ({page.locator('#page-svg [data-text]').count()})")
    plan = [g for g in mocks.gemini if g["body"] and "<story>" in g["body"]][-1]["body"]
    ok("lines" in plan and "sfx" in plan and "Japanese kana for physical sounds" in plan, "planning prompt asks for dialogue lines and mixed-language sound effects")
    ok(any("Jua" in u for u in mocks.fonts) and any("Gaegu" in u and "700" in u for u in mocks.fonts) and any("Yusei+Magic" in u for u in mocks.fonts),
       f"lettering fonts are requested once text exists: {mocks.fonts}")


def check_consistency_after_quick_make(page, s, mocks):
    cast = [(c["id"], c["name"], c["kind"], c["look"], c["outfit"]) for c in s["globals"]["cast"]]
    ok(cast == [(1, "민우", "character", "boy, short white hair, blue eyes", "dark jacket"), (2, "하람", "character", "boy, short black hair, green eyes", "light jacket"),
                (3, "낡은 카메라", "prop", "old silver digital camera", ""), (7, "문어 괴물", "character", "octopus monster, red skin", "")],
       f"the planner's new cast member is added; existing names and looks are untouched: {cast}")
    seeds = [sc["seed"] for sc in s["scenes"]]
    ok([sc["name"] for sc in s["scenes"]] == ["장면 1", "장면 2"] and all(isinstance(v, int) for v in seeds) and seeds[0] != seeds[1], f"each scene has its own seed: {s['scenes']}")
    panel = s["pages"][0][3]
    ok(panel["actors"] == [{"id": 1, "tags": "standing, smile", "states": [{"slot": "face", "tags": "open mouth"}], "side": "left"}, {"id": 7, "tags": "looming", "states": [], "side": "right"}] and panel["scene"] == 1,
       f"panels know their scene and who is in them; a reworded 'keep' is back to its first wording: {panel['actors']}")
    flow = [[(v["slot"], v["tags"]) for v in p["actors"][0]["states"]] for pg in s["pages"] for p in pg]
    ok(flow[:5] == [[], [], [("face", "open mouth")], [("face", "open mouth")], [("outfit", "white swimsuit"), ("face", "open mouth")]] and flow[5:7] == [[], []],
       f"states follow start, keep and end; a silently dropped state is carried inside the scene and nothing leaks into the next scene: {flow}")
    notes = s["planInfo"]["notes"]
    ok(len(notes) == 5 and any("1-4 민우: ‘얼굴’ 유지인데 표현만 달라져서 처음 태그로 맞췄어: mouth agape → open mouth" in n for n in notes)
       and any(n.startswith("1-5 민우: ‘얼굴’ 상태(open mouth)가 목록에서 빠졌는데") for n in notes) and any(n.startswith("2-1 민우: 장면이 바뀌었고") for n in notes), f"every repair is written down: {notes}")
    ok('"mouth agape"' in s["pages"][0][3]["raw"] and '"status":"keep"' in s["pages"][0][3]["raw"], "the planner's own words are kept with the panel")
    ok(s["pages"][0][1]["texts"][1]["speaker"] == 7, "balloons remember which cast member speaks")
    sent = [b for b in mocks.novelai]
    ok({b["parameters"]["seed"] for b in sent[:6]} == {seeds[0]} and {b["parameters"]["seed"] for b in sent[6:]} == {seeds[1]}, "every first drawing of a scene uses that scene's seed")
    ok(all("beach, ocean" in b["input"] for b in sent) and "beach, ocean, at the shore" in sent[0]["input"], f"scene tags are in every panel of the scene: {sent[0]['input']}")
    duo = next(b for b in sent if len(b["parameters"]["v4_prompt"]["caption"]["char_captions"]) == 2 and "open mouth" in json.dumps(b))["parameters"]
    captions = [c["char_caption"] for c in duo["v4_prompt"]["caption"]["char_captions"]]
    ok(captions == ["boy, short white hair, blue eyes, dark jacket, {{open mouth}}, {{standing}}, {{smile}}", "octopus monster, red skin, {{looming}}"], f"look + outfit + emphasised state + emphasised action and expression for each character: {captions}")
    changed = next(b for b in sent if "white swimsuit" in json.dumps(b))["parameters"]["v4_prompt"]["caption"]["char_captions"][0]["char_caption"]
    ok(changed == "boy, short white hair, blue eyes, {{white swimsuit}}, {{open mouth}}, {{standing}}, {{smile}}", f"a change of clothes replaces the default outfit in the request: {changed}")
    ok(duo["use_coords"] is True and [c["centers"][0]["x"] for c in duo["v4_prompt"]["caption"]["char_captions"]] == [0.3, 0.7], "two characters keep their sides through NovelAI positions")
    solo = sent[0]["parameters"]
    lone = solo["v4_prompt"]["caption"]["char_captions"][0]["char_caption"]
    ok(solo["use_coords"] is False and lone == "boy, short white hair, blue eyes, dark jacket, {{standing}}, {{smile}}", f"a lone character without a state: only this panel's action and expression are weighted ({lone})")
    status = page.inner_text("#batch-status")
    ok("Anlas 40 사용" in status and f"{mocks.anlas:,} 남음" in status, f"the batch reports what it cost: {status}")
    page.wait_for_function(f"[...document.querySelectorAll('[data-anlas]')].every(e => e.textContent === 'Anlas {mocks.anlas:,} 남음')", timeout=10000)
    ok(page.locator(".stage [data-anlas]").is_visible(), "remaining Anlas is shown next to the draw button")
    plan = [g for g in mocks.gemini if g["body"] and "<story>" in g["body"]][-1]["body"]
    ok('Existing cast: [{\\"id\\":1,\\"name\\":\\"민우\\"' in plan and "responseSchema" in plan, "the planning request carries the cast and the answer schema")


def run_desktop(browser, url, mocks):
    context = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    dialogs = []
    page.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    ok(page.locator("#page-svg polygon.panel-frame").count() == 6, "demo page shows its six panels")
    ok(page.inner_text("#layout-source").startswith("동인지식"), "demo uses the doujin layout engine")
    ok(page.inner_text("#planner-status").startswith("Gemini") and "키 없음" in page.inner_text("#planner-status") and "키 없음" in page.inner_text("#novelai-status"), "no keys on first visit; Gemini is the default story AI")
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
        const q = indexedDB.open('manga-tag-studio-v6', 1); q.onsuccess = () => { const g = q.result.transaction('projects').objectStore('projects').get('current');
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
    ok("Gemini ● 키 있음" in page.inner_text("#planner-status") and "키 있음" in page.inner_text("#novelai-status"), "key status pills update")
    stored = page.evaluate("localStorage.getItem('manga-studio-keys-v1')")
    ok(GEMINI_KEY in stored and NOVELAI_TOKEN in stored, "keys are remembered on this device when asked")

    # --- long stories: the field shows its length and stops at 60,000 characters instead of losing the end later
    page.fill("#story", "가" * 25000)
    ok("25,000 / 60,000자" in page.inner_text("#story-count") and "나눠서" in page.inner_text("#story-count"), f"long stories get a gentle warning: {page.inner_text('#story-count')}")
    page.fill("#story", "나" * 70000)
    ok(len(page.input_value("#story")) == 60000 and "꽉 찼어" in page.inner_text("#story-count"), "the field stops at 60,000 characters and says so")

    # --- Gemini answers with no panels (a quiet refusal): retried once, then explained; nothing is replaced
    page.fill("#story", "바닷가에 사는 무언가가 낚시를 하다가 여우를 만난다. 둘은 친구가 된다.")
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
    mocks.plan_answers[:] = [{"pages": [{"panels": []}, {"panels": legacy_plan(1, 4)["pages"][0]["panels"]}]}]
    page.click("#ai-plan")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('비어 있어서 뺐어')", timeout=20000)
    settle(page)
    ok(len(state(page)["pages"]) == 1 and len(state(page)["pages"][0]) == 4, "a plan whose first page is empty keeps the other pages")
    page.click("#undo")

    # --- the planner's cast against the editor's cast: nobody is lost, renumbered or overwritten
    def answer(cast, actors, lines=None):
        return {"cast": cast, "scenes": [{"id": 1, "name": "부두", "tags": "pier"}], "pages": [{"panels": [
            {"summary": f"컷 {i + 1}", "scene": 1, "actors": actors, "lines": lines or [], "sfx": [], "camera": "medium shot", "importance": 2, "beat": "dialogue", "aspect": "square"} for i in range(4)]}]}

    def plan_with(reply):
        mocks.plan_answers[:] = [reply]
        page.evaluate("document.querySelector('#toast').textContent = ''")
        page.click("#ai-plan")
        page.wait_for_function("document.querySelector('#toast').textContent.includes('컷 나누기와 배치가 끝났어')", timeout=20000)
        return state_now(page), page.inner_text("#toast")
    both = [{"id": 1, "tags": "grinning", "states": [], "side": "left"}, {"id": 2, "tags": "smiling", "states": [], "side": "right"}]
    names = lambda st: [(c["id"], c["name"]) for c in st["globals"]["cast"]]
    who = lambda st: [(a["id"], a["tags"]) for a in st["pages"][0][0]["actors"]]
    st, _ = plan_with(answer([], both))
    ok(names(st) == [(1, "민우"), (2, "하람"), (3, "낡은 카메라")] and who(st) == [(1, "grinning"), (2, "smiling")], f"an answer with an empty cast list keeps the cast and the actors: {who(st)}")
    page.click("#undo")
    st, _ = plan_with(answer([{"id": 4, "name": "여우", "kind": "character", "look": "red fox", "outfit": ""}], both + [{"id": 4, "tags": "biting", "states": [], "side": "auto"}]))
    ok(names(st)[-1] == (4, "여우") and who(st) == [(1, "grinning"), (2, "smiling"), (4, "biting")], f"an answer that lists only the newcomer does not drop the others: {who(st)}")
    page.click("#undo")
    renumbered = [{"id": 1, "name": "민우", "kind": "character", "look": "rewritten by the planner", "outfit": "rewritten too"},
                  {"id": 2, "name": "여우", "kind": "character", "look": "red fox", "outfit": ""}, {"id": 3, "name": "하람", "kind": "character", "look": "", "outfit": ""}]
    st, told = plan_with(answer(renumbered, [{"id": 2, "tags": "biting", "states": [], "side": "left"}, {"id": 3, "tags": "smiling", "states": [], "side": "right"}], [{"speaker": 3, "text": "안녕", "tone": "speech"}]))
    ok(names(st) == [(1, "민우"), (2, "하람"), (3, "낡은 카메라"), (4, "여우")] and who(st) == [(2, "smiling"), (4, "biting")],
       f"a renumbering answer: 하람 keeps 'smiling', the fox gets its own number, the prop is left alone: {names(st)} {who(st)}")
    ok(st["pages"][0][0]["texts"][0]["speaker"] == 2, "the balloon still belongs to 하람")
    ok([(c["look"], c["outfit"]) for c in st["globals"]["cast"][:2]] == [("boy, short white hair, blue eyes", "dark jacket"), ("boy, short black hair, green eyes", "light jacket")], "the looks and outfits the user wrote are not overwritten")
    ok("등장인물 1개를 목록에 더했어" in told and "바로잡았어" in told and any("‘하람’: 답이 번호를 3번으로 바꿔 적었지만" in n for n in st["planInfo"]["notes"])
       and any("‘여우’: 답이 2번을 썼지만 그 번호는 ‘하람’ 거라서 새 번호(4번)" in n for n in st["planInfo"]["notes"]), f"the corrections are reported: {told}")
    # the same character listed twice can be folded into one
    ok(page.locator("#cast-list [data-cast-merge]").count() == 4, "every cast member can be merged into another")
    page.locator("#cast-list .cast-item").nth(3).locator("[data-cast-merge]").select_option("2")
    st = state_now(page)
    ok(names(st) == [(1, "민우"), (2, "하람"), (3, "낡은 카메라")] and who(st) == [(2, "smiling")] and "‘여우’을(를) ‘하람’(으)로 합쳤어" in page.inner_text("#toast"), f"merging moves the panels over and removes the extra entry: {who(st)}")
    page.click("#undo"); page.click("#undo")
    # blank looks may be filled in, unless the switch is off
    haram = page.locator("#cast-list .cast-item").nth(1)
    haram.locator("[data-cast-field='look']").fill("")
    blank = [{"id": 2, "name": "하람", "kind": "character", "look": "tall boy, red hair", "outfit": "blue coat"}]
    page.uncheck("#fill-blank-cast")
    st, _ = plan_with(answer(blank, both))
    ok((st["globals"]["cast"][1]["look"], st["globals"]["cast"][1]["outfit"]) == ("", "light jacket"), "with the switch off an empty look stays empty")
    page.click("#undo")
    page.check("#fill-blank-cast")
    st, _ = plan_with(answer(blank, both))
    ok((st["globals"]["cast"][1]["look"], st["globals"]["cast"][1]["outfit"]) == ("tall boy, red hair", "light jacket") and any("‘하람’: 비어 있던 생김새를 컷 나누기 AI가 채웠어" in n for n in st["planInfo"]["notes"]),
       "with it on the empty look is filled in and reported; the outfit the user wrote stays")
    page.click("#undo"); page.click("#undo")
    ok(state_now(page)["globals"]["cast"][1]["look"] == "boy, short black hair, green eyes", "undo brings the cast back")

    # --- one-click: story → panels → layout → pictures (with one simulated busy answer)
    page.evaluate("window.MangaStudioTest = { retryWait: 0.2 }")
    mocks.novelai.clear()
    mocks.fail_next.append(429)
    page.fill("#story", "바닷가에 사는 무언가가 낚시를 하다가 여우를 만난다. 둘은 친구가 된다.")
    page.fill("#page-count", "2")
    page.click("#quick-make")
    page.wait_for_function("document.querySelector('#batch-status').textContent.includes('효과음은 컷을 다 고친 뒤')", timeout=90000)
    page.wait_for_selector("#busy-status", state="hidden")
    settle(page)
    s = state(page)
    ok(len(s["pages"]) == 2 and all(len(p) == 5 for p in s["pages"]), "plan applied: 2 pages x 5 panels")
    ok(all(panel["image"] and panel["image"]["image"].startswith("data:image/webp") for p in s["pages"] for panel in p), "every panel received a WebP picture")
    ok(all(l["mode"] == "free" and l.get("sig") for l in s["layouts"]), "every page got a doujin layout")
    ok(s["layouts"][0]["sig"] != s["layouts"][1]["sig"], "neighbouring pages are laid out differently")
    check_lettering_after_quick_make(page, s, mocks)
    check_consistency_after_quick_make(page, s, mocks)
    ok(len(mocks.novelai) == 11, f"10 pictures + 1 retry after the simulated 429 ({len(mocks.novelai)})")
    body = mocks.novelai[-1]
    params = body["parameters"]
    ok(body["model"] == "nai-diffusion-5-full" and body["action"] == "generate", "V5 model requested")
    # V6.11: every request is drawn at its own panel's shape, within the pixels Opus draws for free
    sizes = [(b["parameters"]["width"], b["parameters"]["height"]) for b in mocks.novelai]
    ok(all(w % 64 == 0 and h % 64 == 0 and 512 <= w <= 1536 and 512 <= h <= 1536 and 0.85 * 1048576 <= w * h <= 1048576 for w, h in sizes) and len(set(sizes)) > 3,
       f"each panel is drawn at its own shape, never above 1024x1024 pixels: {sorted(set(sizes))}")
    ok(params["steps"] <= 28 and params["n_samples"] == 1 and params["noise_schedule"] == "karras", "generation settings")
    ok(body["input"].endswith("very aesthetic, masterpiece, no text") and "beach, ocean" in body["input"], f"prompt = scene tags + quality tags: {body['input']}")
    caption = params["v4_prompt"]["caption"]["char_captions"][0]["char_caption"]
    ok(caption.startswith("boy, short white hair") and caption.endswith("{{standing}}, {{smile}}"), f"fixed appearance + panel action (weighted) go to the character caption: {caption}")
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

    # --- cast: add, edit, use in a panel with a continuing state and a side, extract from the story, remove
    page.click("#page-tabs [data-page='0']")
    page.click("#page-svg .panel-group[data-cut='0']")
    ok(page.locator("#cast-list .cast-item").count() == 4 and page.inner_text("#cast-count") == "4/12", "the cast list shows every member")
    page.click("#cast-add")
    fresh = page.locator("#cast-list .cast-item").last
    fresh.locator("[data-cast-field='name']").fill("여우")
    fresh.locator("[data-cast-field='look']").fill("red fox, white belly")
    ok(page.locator("#actor-list .actor-item").count() == 5 and "여우" in page.inner_text("#actor-list"), "a new cast member can be put into panels at once")
    page.locator("#actor-list .actor-item").last.locator("[data-actor-field='on']").check()
    fox = page.locator("#actor-list .actor-item").last
    fox.locator("[data-actor-field='tags']").fill("jumping")
    fox.locator("[data-state-add]").click()
    fox = page.locator("#actor-list .actor-item").last
    ok(fox.locator("[data-state-field='slot']").input_value() == "outfit" and fox.locator("[data-state-badge]").inner_text() == "", "a new state row starts in the first free slot, without a badge until it has tags")
    fox.locator("[data-state-field='slot']").select_option("face")
    fox = page.locator("#actor-list .actor-item").last
    fox.locator("[data-state-field='tags']").fill("open mouth")
    ok(fox.locator("[data-state-badge]").inner_text() == "시작", "a state that was not there before is marked as a start")
    fox.locator("[data-actor-field='side']").select_option("right")
    settle(page)
    st = state(page)
    fox_id = st["globals"]["cast"][-1]["id"]
    ok(fox_id == 8 and st["pages"][0][0]["actors"] == [{"id": 1, "tags": "standing, smile", "states": [], "side": "left"}, {"id": 8, "tags": "jumping", "states": [{"slot": "face", "tags": "open mouth"}], "side": "right"}],
       f"the panel stores who is in it, in cast order: {st['pages'][0][0]['actors']}")
    ok("red fox, white belly, {{open mouth}}, {{jumping}}" in page.locator("#preview-characters").text_content() and "여우" in page.locator("#preview-characters").text_content(), "the copy-paste prompts list every character of the panel")
    scene_seed = st["scenes"][0]["seed"]
    mocks.novelai.clear()
    page.click("#generate")
    page.wait_for_function("document.querySelector('#generate-status').textContent.includes('완료')", timeout=30000)
    sent = mocks.novelai[-1]["parameters"]
    ok([c["char_caption"] for c in sent["v4_prompt"]["caption"]["char_captions"]][-1] == "red fox, white belly, {{open mouth}}, {{jumping}}" and sent["use_coords"] is True
       and [c["centers"][0]["x"] for c in sent["v4_prompt"]["caption"]["char_captions"]] == [0.3, 0.7], "the edited cast, state and side reach NovelAI")
    ok(sent["seed"] != scene_seed, "drawing a panel again uses a new seed, so it gives a different picture")
    page.wait_for_function(f"document.querySelector('.inspector [data-anlas]').textContent === 'Anlas {mocks.anlas:,} 남음'", timeout=10000)
    page.click("#page-svg .panel-group[data-cut='1']")
    page.locator("#actor-list .actor-item").last.locator("[data-actor-field='on']").check()
    joined = page.locator("#actor-list .actor-item").last
    ok(joined.locator("[data-state-field='tags']").input_value() == "open mouth" and joined.locator("[data-state-badge]").inner_text() == "유지", "a cast member joining a later panel of the scene brings its states, marked as kept")
    joined.locator("[data-state-field='tags']").fill("closed mouth")
    ok(joined.locator("[data-state-badge]").inner_text() == "변경", "new tags in the same slot are a change")
    joined.locator("[data-state-remove]").click()
    joined = page.locator("#actor-list .actor-item").last
    ok("얼굴 · open mouth" in joined.locator("[data-state-ended]").inner_text(), "taking the state out shows it as ended in this panel")
    joined.locator("[data-state-resume]").click()
    ok(page.locator("#actor-list .actor-item").last.locator("[data-state-field='tags']").input_value() == "open mouth", "and one tap continues it again")
    page.locator("#actor-list .actor-item").last.locator("[data-actor-field='on']").uncheck()
    ok(page.locator("#actor-list .actor-item").last.locator("[data-actor-field='tags']").count() == 0, "unchecking takes the cast member out of the panel")

    # --- scenes: shared background tags, a new scene, and carrying scene and state forward
    page.click("#page-svg .panel-group[data-cut='0']")
    ok(page.input_value("#panel-scene") == "1" and page.input_value("#scene-name") == "장면 1" and page.input_value("#scene-tags") == "beach, ocean", "the panel shows its scene")
    page.select_option("#panel-scene", "new")
    page.fill("#scene-name", "부두")
    page.fill("#scene-tags", "pier, fog")
    ok("pier, fog, at the shore" in page.locator("#preview-base").text_content() and "beach, ocean" not in page.locator("#preview-base").text_content(), "a new scene replaces the old scene's tags in the prompt")
    page.click("#scene-follow")
    first = page.locator("#actor-list .actor-item").first
    first.locator("[data-state-add]").click()
    page.locator("#actor-list .actor-item").first.locator("[data-state-field='slot']").select_option("held")
    page.locator("#actor-list .actor-item").first.locator("[data-state-field='tags']").fill("fishing rod")
    page.click("#state-follow")
    settle(page)
    st = state(page)
    ok([p["scene"] for p in st["pages"][0]] == [3] * 5 and [p["scene"] for p in st["pages"][1]] == [2] * 5 and st["scenes"][2]["name"] == "부두", "the following panels of the old scene move to the new one; the next scene is left alone")
    held = lambda: [[(v["slot"], v["tags"]) for v in next(a["states"] for a in p["actors"] if a["id"] == 1)] for p in state_now(page)["pages"][0]]
    states = held()
    ok(states == [[("held", "fishing rod")], [("held", "fishing rod")], [("held", "fishing rod"), ("face", "open mouth")], [("held", "fishing rod"), ("face", "open mouth")],
                  [("outfit", "white swimsuit"), ("held", "fishing rod"), ("face", "open mouth")]] and all(a["states"] == [] for a in st["pages"][1][0]["actors"]),
       f"a state started here is carried to the later panels of the scene, next to their own states: {states}")
    # the rod is put down in panel 4: end it there, and the follow button takes it out of panel 5 as well
    page.click("#page-svg .panel-group[data-cut='3']")
    page.locator("#actor-list .actor-item").first.locator("[data-state='0'] [data-state-remove]").click()
    page.click("#state-follow")
    states = held()
    ok(states[2:] == [[("held", "fishing rod"), ("face", "open mouth")], [("face", "open mouth")], [("outfit", "white swimsuit"), ("face", "open mouth")]], f"a state ended here is removed from the later panels too: {states}")
    page.click("#page-svg .panel-group[data-cut='0']")
    page.click("#add-panel")
    settle(page)
    added = state(page)["pages"][0][-1]
    ok([a["id"] for a in added["actors"]] == [1, 2] and added["scene"] == 3, "a new panel starts with the first two characters and stays in the current scene")
    page.click("#undo")

    if not page.locator("#use-coords").is_visible():
        page.locator("details:has(#model) > summary").click()
    page.uncheck("#use-coords")
    page.click("#page-svg .panel-group[data-cut='0']")
    ok(B_use_coords(page) is False, "fixed sides can be switched off")
    page.check("#use-coords")
    ok(B_use_coords(page) is True, "and on again")

    # --- default outfit and what the camera can see
    minwoo = page.locator("#cast-list .cast-item").first
    ok(minwoo.locator("[data-cast-field='outfit']").input_value() == "dark jacket" and page.locator("#cast-list .cast-item").nth(2).locator("[data-cast-field='outfit']").count() == 0, "characters have a default outfit, props do not")
    minwoo.locator("[data-cast-field='outfit']").fill("dark jacket, white sneakers")
    page.click("#page-svg .panel-group[data-cut='3']")
    shown = lambda: page.locator("#preview-characters").text_content()
    ok(page.input_value("[data-panel='camera']") == "close-up" and "dark jacket, {{open mouth}}" in shown() and "white sneakers" not in shown(), f"shoes are not described in a close-up: {shown()}")
    page.uncheck("#camera-filter")
    ok("dark jacket, white sneakers, {{open mouth}}" in shown(), "unless the camera filter is switched off")
    page.check("#camera-filter")
    page.click("#page-svg .panel-group[data-cut='4']")
    ok("{{white swimsuit}}" in shown() and "dark jacket" not in shown() and "white sneakers" not in shown(), f"in the panel with a change of clothes the default outfit is not sent: {shown()}")

    # --- taking one piece off keeps the rest; a look that contradicts a state is pointed out
    page.click("#page-svg .panel-group[data-cut='2']")  # a wide shot, so the shoes are in the picture
    me = lambda: page.locator("#actor-list .actor-item").first

    def state_row(slot):
        index = me().evaluate("(el, slot) => [...el.querySelectorAll('[data-state-field=slot]')].findIndex(v => v.value === slot)", slot)
        return me().locator(f"[data-state='{index}']")
    ok("dark jacket, white sneakers" in shown(), f"the whole default outfit is in a wide shot: {shown()}")
    me().locator("[data-state-add]").click()
    state_row("outfit").locator("[data-state-field='slot']").select_option("removed")
    state_row("removed").locator("[data-state-field='tags']").fill("sneakers")
    ok("dark jacket" in shown() and "white sneakers" not in shown() and "이 인물의 Undesired Content: sneakers" in shown(), f"a removed piece leaves the rest of the outfit and goes to the character's negative: {shown()}")
    mocks.novelai.clear()
    page.click("#generate")
    page.wait_for_function("document.querySelector('#generate-status').textContent.includes('완료')", timeout=30000)
    sent = mocks.novelai[-1]["parameters"]
    ok(sent["v4_negative_prompt"]["caption"]["char_captions"][0]["char_caption"] == "sneakers" and "dark jacket" in sent["v4_prompt"]["caption"]["char_captions"][0]["char_caption"], "the request carries it")
    state_row("removed").locator("[data-state-field='slot']").select_option("added")
    state_row("added").locator("[data-state-field='tags']").fill("straw hat")
    ok("dark jacket, white sneakers, {{straw hat}}" in shown(), f"something put on is added to the outfit: {shown()}")
    state_row("added").locator("[data-state-field='slot']").select_option("body")
    state_row("body").locator("[data-state-field='tags']").fill("red eyes")
    ok(page.inner_text("#debug-count") == "알림 1" and "{{red eyes}}" in shown() and "blue eyes" not in shown(), f"a state that contradicts the fixed look wins in that panel: {shown()}")
    page.click("#open-debug")
    alert = page.locator("[data-debug='warnings']").inner_text()
    ok("민우: 고정 외형 ‘blue eyes’와(과) 이 컷의 ‘red eyes’ (이어지는 상태 · 몸 상태)가 서로 달라 (eye의 색)" in alert, f"and the inspector warns about it: {alert[:160]}")
    page.click("#close-debug")
    state_row("body").locator("[data-state-remove]").click()
    ok(not page.locator("#debug-count").is_visible() and "blue eyes" in shown(), "taking the state out clears the warning")
    page.click("#page-svg .panel-group[data-cut='4']")

    # --- prompt inspector: final prompt, where each tag came from, what was left out, the planner's own words
    ok(not page.locator("#debug-count").is_visible(), "no alert badge on a clean panel")
    page.click("#open-debug")
    page.wait_for_selector("#debug-dialog[open]")
    final = page.locator("[data-debug='final']").inner_text()
    ok(page.inner_text("#debug-title") == "1-5 컷 프롬프트 살펴보기" and page.locator("[data-debug-text='character']").first.inner_text() == "boy, short white hair, blue eyes, {{white swimsuit}}, {{open mouth}}, {{standing}}, {{smile}}",
       "the inspector shows the character prompt exactly as it is sent")
    ok(page.locator("[data-debug-text='scene']").inner_text() == "anime coloring, clean lineart, wide shot, calm, pier, fog, very aesthetic, masterpiece, no text", f"and the scene prompt with what the switches add: {page.locator('[data-debug-text=scene]').inner_text()}")
    for origin in ["기본 그림체", "카메라", "무드", "장면 공통 배경 · 부두", "품질 태그 자동 추가", "고정 외형", "이어지는 상태 · 차림", "이어지는 상태 · 얼굴", "이 컷 동작"]:
        ok(origin in final, f"every tag is listed with its origin: {origin}")
    ok("차림이 바뀌어서 기본 차림을 뺐어 (지금: white swimsuit)" in final and "민우 · 기본 차림" in final, "left-out tags are listed with the reason")
    flow = page.locator("[data-debug='states']").inner_text()
    ok("시작" in flow and "유지" in flow and "끝" in flow and "차림: white swimsuit" in flow and "손에 든 것: fishing rod" in flow, f"the state flow of the cast member is shown panel by panel: {flow[:200]}")
    raw = page.locator("[data-debug='raw']").inner_text()
    ok('"tags": "white swimsuit"' in raw and '"status": "start"' in raw and "1-5 민우: ‘얼굴’ 상태(open mouth)가 목록에서 빠졌는데" in raw and "지난 컷 나누기에서 바로잡은 상태 전체 · 5곳" in raw, "the planner's own answer and the repairs are shown")
    ok("서로 부딪히는 태그는 못 찾았어" in page.locator("[data-debug='warnings']").inner_text(), "no warnings for this panel")
    page.click("#close-debug")
    page.locator("#actor-list .actor-item").first.locator("[data-actor-field='tags']").fill("closed mouth, standing")
    ok(page.inner_text("#debug-count") == "알림 1", "a contradiction shows up on the button at once")
    page.click("#page-svg .panel-group[data-cut='0']")
    page.click("#open-debug")
    ok("1-5 컷 · 1" in page.locator("[data-debug='warnings']").inner_text(), "the inspector lists the panels that have alerts")
    page.click("[data-debug='warnings'] [data-debug-go='0,4']")
    ok(page.inner_text("#debug-title") == "1-5 컷 프롬프트 살펴보기" and "민우: 입 태그가 서로 달라 — {{open mouth}} (이어지는 상태 · 얼굴) ↔ {{closed mouth}} (이 컷 동작)" in page.locator("[data-debug='warnings']").inner_text(),
       "and jumps to them: the conflict names both tags and where they come from")
    page.click("#close-debug")
    page.locator("#actor-list .actor-item").first.locator("[data-actor-field='tags']").fill("standing, smile")
    page.locator("#cast-list .cast-item").first.locator("[data-cast-field='outfit']").fill("dark jacket")
    page.click("#page-svg .panel-group[data-cut='0']")

    page.click("#cast-extract")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('등장인물 1개를 더했어')", timeout=20000)
    names = [c["name"] for c in state_now(page)["globals"]["cast"]]
    ok(names == ["민우", "하람", "낡은 카메라", "문어 괴물", "여우", "낚싯대"] and "Existing cast" in mocks.cast_requests[-1] and "여우" in mocks.cast_requests[-1],
       f"cast from the story: new members are added, a repeated name is not doubled: {names}")
    page.locator("#cast-list .cast-item", has=page.locator("[data-cast-field='name'][value='낡은 카메라']")).locator("[data-cast-remove]").click()
    page.locator("#cast-list .cast-item").nth(3).locator("[data-cast-remove]").click()  # 여우: used in a panel, asks first (auto-accepted)
    settle(page)
    st = state(page)
    ok([c["name"] for c in st["globals"]["cast"]] == ["민우", "하람", "문어 괴물", "낚싯대"] and all(a["id"] != fox_id for p in st["pages"] for c in p for a in c["actors"])
       and page.locator("#actor-list .actor-item").count() == 4, "removing a cast member also takes it out of every panel")

    # --- lettering mode: add, type, drag, resize, aim the tail, stickers, delete
    page.click("#page-tabs [data-page='0']")
    ok(not page.locator("#text-bar").is_visible(), "lettering tools stay hidden outside lettering mode")
    page.click("#mode-text")
    ok(page.locator("#text-bar").is_visible() and page.locator("#add-speech").is_visible() and not page.locator("#text-editor").is_visible(), "lettering mode shows its tools")
    paper_top = lambda: page.evaluate("document.querySelector('#page-svg').getBoundingClientRect().top + document.querySelector('.stage').scrollTop")
    # V6.11: one-click making lettered a sound effect and a mark into every panel; clear the first panel like a user would
    for extra in [t for t in state_now(page)["pages"][0][0]["texts"] if t.get("ai")]:
        page.locator(f"#page-svg [data-text='{extra['id']}']").first.click(force=True)
        page.click("#text-delete")
    settle(page)
    ok(not state(page)["pages"][0][0]["texts"], "the effects the AI put in are deleted one by one")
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
    ok(page.locator(f"#page-svg [data-text='{tid}'] path").first.get_attribute("d").count("Q") >= 9, "changing the kind redraws it as a shout burst")
    page.select_option("#text-kind", "speech")

    # --- V6.7: balloon style and line colour for the whole project; black balloons; lettering without a balloon
    shape = lambda: page.locator(f"#page-svg [data-text='{tid}'] path").first
    line = lambda: page.locator("#page-svg .text-group > path[stroke]")
    ok(state_now(page)["settings"]["balloonStyle"] == "manga" and line().first.get_attribute("stroke-width") == "3.6" and "C" in shape().get_attribute("d"), "balloons are drawn in the new thin-line style by default")
    thin = shape().bounding_box()
    page.click("#text-more > summary")
    ok(page.locator("#balloon-style option").all_inner_texts() == ["일본 만화", "손그림 펜", "선 없는 풍선", "예전 모양"], "the four styles are offered")
    page.select_option("#balloon-style", "classic")
    old_box = shape().bounding_box()
    ok(line().first.get_attribute("stroke-width") == "6" and "A" in shape().get_attribute("d") and old_box["width"] * old_box["height"] > thin["width"] * thin["height"] * 1.3, "the old look is one choice away (thick line, big oval)")
    page.select_option("#balloon-style", "plain")
    ok(line().count() == 0 and shape().get_attribute("fill") == "#ffffff", "plain style has no line at all")
    page.select_option("#balloon-style", "pen")
    ok(line().first.get_attribute("stroke-width") == "4.4" and shape().get_attribute("d") != line().first.get_attribute("d"), "pen style: an uneven line (the inside is a different shape from the outline)")
    page.select_option("#balloon-ink", "grey")
    ok(line().first.get_attribute("stroke") == "#56565e" and not page.locator("#balloon-ink-custom").is_visible(), "line colour: dark grey")
    page.select_option("#balloon-ink", "custom")
    page.fill("#balloon-ink-custom", "#1a2b6c")
    ok(line().first.get_attribute("stroke") == "#1a2b6c" and page.locator(f"#page-svg [data-text='{tid}'] text").first.get_attribute("fill") == "#151518", "a colour of one's own goes to the line; the words stay black")
    saved = state_now(page)["settings"]
    ok((saved["balloonStyle"], saved["balloonInk"]) == ("pen", "#1a2b6c"), f"style and colour are saved with the project: {saved['balloonStyle']}, {saved['balloonInk']}")
    page.click("#undo")
    ok(state_now(page)["settings"]["balloonInk"] == "#56565e" and line().first.get_attribute("stroke") == "#56565e", "picking a colour is one undo step")
    page.click("#redo")
    page.select_option("#text-kind", "inner")
    ok(shape().get_attribute("fill") == "#17171d" and page.locator(f"#page-svg [data-text='{tid}'] text").first.get_attribute("fill") == "#ffffff" and page.locator("#text-tail-wrap").is_visible()
       and page.inner_text("#text-editor-title") == "검은 풍선" and page.locator(f"#page-svg [data-text='{tid}'] path").count() == 3, "black balloon: dark shape, white words, dots for a tail")
    page.select_option("#text-kind", "caption")
    ok(page.locator("#text-color-wrap").is_visible() and not page.locator("#text-tone-wrap").is_visible() and not page.locator("#text-tail-wrap").is_visible() and page.locator("#text-rot-wrap").is_visible()
       and page.locator(f"#page-svg [data-text='{tid}'] path").count() == 0 and page.inner_text("#text-editor-title") == "풍선 없는 글자", "lettering without a balloon: colour and tilt controls, no shape, no tail")
    page.fill("#text-color", "#c81e1e")
    settle(page)
    words = page.locator(f"#page-svg [data-text='{tid}'] text")
    ok(words.count() == 2 and words.nth(0).get_attribute("stroke") == "#ffffff" and words.nth(1).get_attribute("fill") == "#c81e1e" and item()["color"] == "#c81e1e" and item()["kind"] == "caption", "its words take the chosen colour, with a white edge")
    page.click("#text-color-reset")
    settle(page)
    ok(item()["color"] == "" and words.nth(1).get_attribute("fill") == "#151518" and page.input_value("#text-color") == "#151518", "and go back to black")
    page.select_option("#text-kind", "speech")
    settle(page)
    ok("color" not in item() and item()["tail"] and shape().get_attribute("fill") == "#ffffff", "turning it back into a balloon restores the tail and drops the colour")
    # thoughts and narration: which shape the planner's lines take from now on, and (if agreed) the ones already there
    page.select_option("#text-kind", "thought")
    dialogs.clear()
    page.select_option("#thought-kind", "inner")
    settle(page)
    ok(any("생각 풍선 1개도 검은 풍선" in d for d in dialogs) and item()["kind"] == "inner" and state_now(page)["settings"]["thoughtKind"] == "inner", f"choosing black balloons for thoughts offers to change the existing ones: {dialogs[-1:]}")
    page.select_option("#narration-kind", "caption")
    ok(state_now(page)["settings"]["narrationKind"] == "caption", "narration as lettering without a box is saved too")
    page.select_option("#thought-kind", "thought"); page.select_option("#narration-kind", "narration")
    page.select_option("#text-kind", "speech")
    page.select_option("#balloon-ink", "black"); page.select_option("#balloon-style", "manga")
    page.click("#text-more > summary")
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
    asked = [i["text"] for i in mocks.placements[0]["panels"][2]] if mocks.placements else []
    ok(len(mocks.placements) == 1 and asked[:2] == ["저기, 이제 돌아가자~", "쾅"], f"and only asks about the rest: {asked}")
    page.mouse.click(*centre_of(f"#page-svg [data-text='{after[1]['id']}'] tspan"))
    ok(page.locator("#text-editor").is_visible() and "말풍선" in page.inner_text("#text-editor-title"), "clicking a balloon opens its editor")
    page.wait_for_timeout(700)  # the page scrolls (smoothly) when the editor would cover the balloon
    edit = page.locator("#text-editor").bounding_box()
    mark = page.locator("#page-svg .text-select").bounding_box()
    ok(mark["y"] + mark["height"] <= edit["y"] + 1 or mark["y"] >= edit["y"] + edit["height"], "the selected item is not hidden behind the editor")
    page.click("#text-done")
    ok(not page.locator("#text-editor").is_visible() and page.locator("#page-svg .text-select").count() == 0, "the close button deselects")
    page.mouse.click(*centre_of(f"#page-svg [data-text='{after[1]['id']}'] tspan"))
    page.click("#mode-view")
    ok(not page.locator("#text-editor").is_visible() and not page.evaluate("document.body.classList.contains('text-editing')"), "leaving lettering mode closes the editor")

    # --- V6.9: sound effects and marks chosen by looking at the pictures; what an AI lettered is replaced, the rest stays
    page.click("#mode-text")
    fx_auto = lambda t: t["kind"] in ("sfx", "symbol") and t.get("ai") is True and not t["manual"]
    before_fx = state(page)["pages"][0]
    auto_ids = [t["id"] for p in before_fx for t in p["texts"] if fx_auto(t)]
    kept_ids = [t["id"] for p in before_fx for t in p["texts"] if not fx_auto(t)]
    pictured = [ci for ci, p in enumerate(before_fx) if p.get("image")]
    ok(auto_ids and any(t["kind"] == "sfx" and t.get("ai") for p in before_fx for t in p["texts"]), "the planner's sound effects are marked as lettered by an AI")
    mocks.effect_requests.clear()
    page.evaluate("document.querySelector('#toast').textContent = ''")
    page.click("#effects-page")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('그림에 맞춰 넣었어')", timeout=20000)
    settle(page)
    seen = mocks.effect_requests[-1] if mocks.effect_requests else {"pictures": [], "prompt": "", "panels": []}
    ok(len(mocks.effect_requests) == 1 and len(seen["pictures"]) == len(pictured) and seen["panels"] == [ci + 1 for ci in pictured], "one picture-reading request for the page, with every drawn panel")
    ok("general-audience manga" in seen["prompt"] and "Japanese kana for physical sounds" in seen["prompt"] and '"저기, 이제 돌아가자~"' in seen["prompt"] and 'planned: ["ざっ","쾅"]' in seen["prompt"],
       "the prompt carries the sound-effect language, the dialogue to avoid, and the planner's words as suggestions")
    after_fx = state(page)["pages"][0]
    texts_after = [t for p in after_fx for t in p["texts"]]
    new_sfx = [t for t in texts_after if t["kind"] == "sfx" and t.get("ai") and t["text"] == "쾅"]
    new_marks = [t for t in texts_after if t["kind"] == "symbol" and t.get("ai") and t["symbol"] == "shake"]
    ok(not any(t["id"] in auto_ids for t in texts_after) and all(any(t["id"] == k for t in texts_after) for k in kept_ids), "AI-lettered effects are replaced; balloons and the user's lettering stay")
    ok(len(new_sfx) == len(pictured) == len(new_marks) and all(t["rot"] == -12 and t["tone"] == "light" and 22 <= t["size"] <= 96 and t["placed"] for t in new_sfx)
       and all(36 <= t["size"] <= 130 and t["rot"] == 4 for t in new_marks) and not any("문장" in t["text"] for t in texts_after) and not any(t.get("symbol") == "dance" for t in texts_after),
       "each drawn panel gets the word and the mark as answered, sized for the panel; a phrase and an unknown mark are dropped")
    ok(f"효과음 {len(pictured)}개와 효과 {len(pictured)}개를 그림에 맞춰 넣었어 (전에 AI가 넣은 {len(auto_ids)}개는 바꿨어)" in page.inner_text("#toast"), f"the toast says what changed: {page.inner_text('#toast')}")
    page.click("#undo")
    ok([t["id"] for p in state_now(page)["pages"][0] for t in p["texts"]] == [t["id"] for p in before_fx for t in p["texts"]], "one undo puts every panel's lettering back")
    page.click("#redo")
    mine = new_sfx[0]
    if page.locator("#text-editor").is_visible():
        page.click("#text-done")  # the editor of an earlier selection would sit over the panel
    # the page sits lower since V6.11 (the selected panel's bar is above it): keep the word clear of the toast
    page.locator(f"#page-svg [data-text='{mine['id']}']").first.evaluate("el => el.scrollIntoView({ block: 'center' })")
    page.mouse.click(*centre_of(f"#page-svg [data-text='{mine['id']}'] tspan"))
    ok(page.inner_text("#text-editor-title") == "효과음 · 손글씨", f"clicking an AI sound effect opens its editor ({page.inner_text('#text-editor-title')})")
    ok(page.locator("#sfx-pick-wrap").is_visible() and page.locator("#sfx-pick optgroup").count() >= 13 and page.locator("#sfx-pick option[value='두근두근']").count() == 1,
       "a selected sound effect offers the list of sound words, by what they are for")
    page.select_option("#sfx-pick", "두근두근")
    picked = [t for p in state_now(page)["pages"][0] for t in p["texts"] if t["id"] == mine["id"]][0]
    ok(picked["text"] == "두근두근" and "ai" not in picked and page.input_value("#text-content") == "두근두근" and page.input_value("#sfx-pick") == "", "picking a word puts it in, as a hand edit")
    page.click("#undo")
    ok([t for p in state_now(page)["pages"][0] for t in p["texts"] if t["id"] == mine["id"]][0]["text"] == "쾅", "and undo takes it back")
    page.mouse.click(*centre_of(f"#page-svg [data-text='{mine['id']}'] tspan"))
    page.fill("#text-content", "쿵")
    page.click("#text-done")
    settle(page)
    page.click("#effects-page")
    page.wait_for_function("document.querySelectorAll('#busy-status[hidden]').length === 1", timeout=20000)
    settle(page)
    again = [t for p in state(page)["pages"][0] for t in p["texts"]]
    ok(any(t["id"] == mine["id"] and t["text"] == "쿵" and "ai" not in t for t in again) and '"text": "쿵"' not in seen["prompt"] and '"text":"쿵"' in mocks.effect_requests[-1]["prompt"],
       "an effect the user edited is theirs: it stays, and the next pass is told it is already there")
    # back to the lettering the later checks expect, one undo step at a time
    target = [(t["id"], t["text"]) for p in before_fx for t in p["texts"]]
    for _ in range(8):
        if [(t["id"], t["text"]) for p in state_now(page)["pages"][0] for t in p["texts"]] == target:
            break
        page.click("#undo")
    ok([(t["id"], t["text"]) for p in state_now(page)["pages"][0] for t in p["texts"]] == target, "undo brings the page back to before the picture passes")
    if page.locator("#text-editor").is_visible():
        page.click("#text-done")
    page.click("#mode-view")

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
        backup(page)
    project_text = pathlib.Path(info.value.path()).read_text(encoding="utf-8")
    ok(GEMINI_KEY not in project_text and NOVELAI_TOKEN not in project_text and GROK_KEY not in project_text, "project file contains no API key")
    project = json.loads(project_text)
    ok(project["schemaVersion"] == 5 and len(project["pages"]) == 2, "project export structure")
    ok(len(project["pages"][0][0]["texts"]) == 5 and project["pages"][0][1]["texts"][0]["manual"] and "dialogue" not in project["pages"][0][1], "project file carries the lettering")
    export_path = SHOTS / "project.json"
    export_path.write_text(project_text, encoding="utf-8")

    # --- one-click with the picture-reading step switched off: rule placement only, no picture leaves for Gemini
    sent_before = len(mocks.placements)
    ok(not page.is_checked("#smart-auto"), "the switch is still off")
    page.evaluate("document.querySelector('#batch-status').textContent = ''")  # the note of the run before
    page.click("#quick-make")
    page.wait_for_function("document.querySelector('#batch-status').textContent.includes('10/10')", timeout=90000)
    wait_idle(page)
    settle(page)
    s = state(page)
    ok(len(mocks.placements) == sent_before, f"no panel picture is sent when the switch is off ({len(mocks.placements) - sent_before} requests)")
    unplaced = [(t["kind"], t.get("text")) for p in s["pages"] for c in p for t in c["texts"] if not t["placed"]]
    ok(not unplaced and "자리를 잡았어" not in page.inner_text("#batch-status"), f"lettering is still placed by rule: {unplaced[:4]} / {page.inner_text('#batch-status')}")
    page.click("#mode-text"); page.check("#smart-auto"); page.click("#mode-view")

    # --- chat-AI route: paste a plan, no API involved
    gemini_calls = len(mocks.gemini)
    page.click("#paste-plan")
    page.click("#copy-chat-prompt")
    prompt = page.input_value("#chat-prompt-text")
    ok("바닷가에 사는" in prompt and '"pages"' in prompt and "exactly 2 page" in prompt, "chat prompt carries the story, counts and the answer format")
    page.fill("#plan-paste", "물론이죠!\n```json\n" + json.dumps(legacy_plan(3, 4), ensure_ascii=False) + "\n```\n도움이 되었길 바라요.")
    page.click("#apply-pasted-plan")
    settle(page)
    s = state(page)
    ok(len(s["pages"]) == 3 and all(len(p) == 4 for p in s["pages"]), "pasted plan applied")
    ok(len(mocks.gemini) == gemini_calls, "pasting a plan calls no API")
    page.click("#paste-plan")
    page.fill("#plan-paste", '{"pages":[{"panels":[]}]}')
    page.click("#apply-pasted-plan")
    ok("컷이 하나도 없어" in page.inner_text("#paste-status"), f"an empty pasted plan is explained: {page.inner_text('#paste-status')}")
    page.fill("#plan-paste", json.dumps({"페이지": [{"컷": ["여우가 나타난다", "둘이 웃는다"]}]}, ensure_ascii=False))
    page.click("#apply-pasted-plan")
    settle(page)
    ok([p["summary"] for p in state(page)["pages"][0]] == ["여우가 나타난다", "둘이 웃는다"], "a pasted plan with Korean keys and plain sentences is applied")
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

    # --- Grok as the story AI: splitting the story, finding the cast and placing the lettering go to xAI
    page.click("#api-settings")
    ok(page.input_value("#planner-choice") == "gemini" and page.locator("#planner-choice option").all_inner_texts() == ["Gemini (Google)", "Grok (xAI)"], "Gemini stays the story AI while only its key is saved")
    page.fill("#grok-key", GROK_KEY)
    ok(page.input_value("#planner-choice") == "grok", "typing a Grok key picks Grok")
    page.click("#diagnose")
    page.wait_for_function("document.querySelector('#diagnose-log').textContent.includes('Grok: 연결됨')", timeout=15000)
    log = page.inner_text("#diagnose-log")
    ok("컷 나누기 AI: Grok" in log and "Grok: 연결됨 · grok-4.7 사용" in log and "Gemini: 연결됨" in log and "(지금은 안 써)" in log, f"diagnosis checks both AIs and says which one is used: {log}")
    ok([g["url"] for g in mocks.grok[:2]] == ["https://api.x.ai/v1/language-models", "https://api.x.ai/v1/chat/completions"], "the check lists the models, then sends one tiny request")
    page.click("#keys-form button[type=submit]")
    ok("Grok ● 키 있음" in page.inner_text("#planner-status") and page.inner_text("#ai-plan") == "컷만 나누기 · Grok", "the pill and the button name Grok")
    ok("Grok이 컷 그림을 보고" in page.text_content("#text-hint") and "Grok으로 보내" in page.text_content("label:has(#smart-auto)"), "notes about the picture step name Grok with the right particle")
    stored = page.evaluate("localStorage.getItem('manga-studio-keys-v1')")
    ok(GROK_KEY in stored and '"planner":"grok"' in stored and '"grokModel":"grok-4.7"' in stored, "the Grok key, its model and the choice stay on this device")
    gemini_before = len(mocks.gemini)
    mocks.grok.clear()
    page.click("#cast-extract")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('등장인물')", timeout=20000)
    settle(page)
    names = [c["name"] for c in state(page)["globals"]["cast"]]
    ok("여우" in names and "등대" in names and len(mocks.grok) == 1 and "list its cast" in mocks.grok[0]["text"] and mocks.grok[0]["body"]["response_format"]["type"] == "json_object", f"Grok finds the cast: {names}")
    dialogs.clear()
    sent_before = len(mocks.placements)
    page.click("#quick-make")
    page.wait_for_function("document.querySelector('#batch-status').textContent.includes('10/10')", timeout=90000)
    wait_idle(page)  # V6.11: after drawing, the sound effects are put in by looking at the pictures
    page.wait_for_function("document.querySelector('#batch-status').textContent.includes('자리를 잡았어')", timeout=20000)
    settle(page)
    ok(any("Grok으로 보내" in d for d in dialogs), f"the one-click confirmation says the pictures go to Grok: {dialogs[-1:]}")
    plan_req = [g for g in mocks.grok if "<story>" in g["text"] and "list its cast" not in g["text"]][-1]
    ok(plan_req["auth"] == "Bearer " + GROK_KEY and GROK_KEY not in plan_req["url"] and plan_req["url"] == "https://api.x.ai/v1/chat/completions", "the Grok key travels in the Authorization header only")
    schema = plan_req["body"]["response_format"]
    ok(plan_req["body"]["model"] == "grok-4.7" and schema["type"] == "json_schema" and schema["json_schema"]["strict"] and "propertyOrdering" not in json.dumps(schema), "the plan is asked for as strict JSON Schema")
    ok(plan_req["text"].startswith("You are a storyboard planner for a ") and "Existing cast:" in plan_req["text"] and "여우" in plan_req["text"], "the same planner prompt, with the cast Grok found")
    seen = [g for g in mocks.grok if isinstance(g["body"]["messages"][0]["content"], list)]
    ok(seen and all(part["image_url"]["url"].startswith("data:image/jpeg;base64,") for g in seen for part in g["body"]["messages"][0]["content"] if part["type"] == "image_url"), "panel pictures go to Grok as JPEG image parts")
    ok(len(mocks.placements) > sent_before and len(mocks.gemini) == gemini_before, "the picture step ran on Grok; nothing went to Gemini")
    s = state(page)
    ok(len(s["pages"]) == 2 and all(p["image"] for pg in s["pages"] for p in pg) and s["planInfo"]["model"] == "grok-4.7", "Grok's plan was drawn in full and the project remembers which model split it")
    with page.expect_download() as info:
        backup(page)
    ok(GROK_KEY not in pathlib.Path(info.value.path()).read_text(encoding="utf-8"), "the project file never holds the Grok key either")
    page.click("#api-settings")
    page.select_option("#planner-choice", "gemini")
    page.click("#keys-form button[type=submit]")
    ok("Gemini ● 키 있음" in page.inner_text("#planner-status") and page.inner_text("#ai-plan") == "컷만 나누기 · Gemini", "switching back to Gemini is one choice away")
    page.click("#api-settings")
    page.select_option("#planner-choice", "grok")
    page.click("#keys-form button[type=submit]")

    # --- a project saved by V6.3 (free-text state, no outfit) opens and draws the same prompt
    v63 = {"schemaVersion": 5, "title": "v63", "story": "s", "scenes": [{"id": 1, "name": "부두", "tags": "pier", "seed": 5}],
           "pages": [[{"summary": "a", "scene": 1, "camera": "medium shot", "actors": [{"id": 1, "tags": "run", "state": "open mouth, holding rod", "side": "left"}, {"id": 2, "tags": "wave", "state": "", "side": "right"}]}]],
           "globals": {"base": "anime", "cast": [{"id": 1, "name": "누리", "kind": "character", "look": "green lizardfolk"}, {"id": 2, "name": "문어", "kind": "character", "look": "red octopus"}]}}
    page.set_input_files("#import-file", {"name": "v63.json", "mimeType": "application/json", "buffer": json.dumps(v63).encode()})
    page.wait_for_function("document.querySelector('#count-label').textContent.includes('1페이지') && document.querySelectorAll('#cast-list .cast-item').length === 2")
    old_actor = page.locator("#actor-list .actor-item").first
    ok(old_actor.locator("[data-state-field='slot']").input_value() == "other" and old_actor.locator("[data-state-field='tags']").input_value() == "open mouth, holding rod", "the V6.3 state text becomes one state row")
    ok("green lizardfolk, {{open mouth}}, {{holding rod}}, {{run}}" in page.locator("#preview-characters").text_content() and page.locator("#preview-base").text_content() == "anime, medium shot, pier",
       "and the prompt is what V6.3 sent, with the panel's action weighted (V6.11)")

    # --- the story writer: idea → plot → revision → versions → novel scene by scene → the story box
    others = (len(mocks.gemini), len(mocks.grok), len(mocks.novelai))
    page.click("#writer summary")
    ok(page.locator("#writer-ai").count() == 0 and "NovelAI" in page.inner_text("#writer-ai-hint"), "NovelAI writes the novel even with a Grok key in (V6.18.1: no AI picker)")
    ok(page.inner_text("#plot-version") == "아직 없음" and page.is_disabled("#plot-prev") and page.is_disabled("#plot-next"), "the writer starts empty")
    page.evaluate("document.querySelector('#toast').textContent = ''")
    page.click("#gen-plot")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('아이디어를 먼저')")
    ok(not mocks.writer, "no idea, no request")
    page.fill("#story-idea", "누리가 거대한 문어를 낚다가 친구가 되는 이야기. 코믹하게.")
    page.click("#gen-plot")
    page.wait_for_function("document.querySelector('#story-plot').value.includes('1. 출항')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    req = mocks.writer[-1]
    ok(req["url"] == "https://text.novelai.net/oa/v1/chat/completions" and req["auth"] == "Bearer " + NOVELAI_TOKEN and NOVELAI_TOKEN not in req["url"], "the plot is asked of NovelAI's text API, the token in the header only")
    ok(req["body"]["model"] == "glm-4-6" and req["body"]["enable_thinking"] is False and req["body"]["stream"] is False and req["body"]["max_tokens"] == 2048
       and req["body"]["messages"][-1]["content"].endswith("\n/nothink"), "GLM-4.6 without thinking (flag and /nothink), not streamed, with the longest answer NovelAI allows")
    ok("일반 독자용" in req["body"]["messages"][0]["content"] and req["body"]["messages"][1]["content"].endswith("아이디어:\n누리가 거대한 문어를 낚다가 친구가 되는 이야기. 코믹하게.\n/nothink")
       and "- 누리: 사람이 아님 · green lizardfolk\n- 문어: 사람이 아님 · red octopus\n" in req["body"]["messages"][1]["content"],
       "general-audience rules; the idea goes last; with the switch off, the cast members the idea names still go along (V6.16), marked when they are not human")
    ok(not page.is_checked("#writer-use-cast") and page.inner_text("#writer-cast-names") == "(누리, 문어)", "using the cast list is off at first; its names are shown next to the switch")
    ok(page.inner_text("#plot-version") == "1/1번째 버전" and page.inner_text("#writer-status") == "쓰는 모델: glm-4-6 · 보낸 등장인물: 누리, 문어", f"version 1 of the plot: {page.inner_text('#plot-version')} / {page.inner_text('#writer-status')}")
    page.check("#writer-use-cast")
    note = "2번에서 문어가 먼저 장난치게, 그리고 3번은 노을 지는 해변에서 둘이 나란히 앉아 웃으면서 내일 또 오자고 약속하게 해 줘"  # longer than one line: the version line must show all of it
    page.fill("#plot-notes", note)
    page.click("#revise-plot")
    page.wait_for_function("document.querySelector('#story-plot').value.includes('먼저 미끼로 장난친다')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    asked = mocks.writer[-1]["body"]["messages"][1]["content"]
    ok("지금 플롯:\n1. 출항" in asked and "문어가 미끼를 문다." in asked and asked.endswith("수정사항:\n" + note + "\n/nothink"), "a revision sends the plot on screen, the notes last")
    ok("이 등장인물로 써 (이름 그대로, 생김새는 적힌 태그만 우리말로 풀어서, 적히지 않은 머리색·옷·종족·나이는 지어내지 말고, 성격과 말투는 그대로 살려서):\n‘사람이 아님’이라고 적힌 인물은 생김새에 적힌 종족의 몸으로 묘사하고, 사람으로 바꾸지 마.\n- 누리: 사람이 아님 · green lizardfolk\n- 문어: 사람이 아님 · red octopus" in asked and state_now(page)["writer"]["useCast"] is True, "switched on, the cast list goes with the request: names and looks")
    ok(page.inner_text("#plot-version") == "2/2번째 버전 · 고친 내용: " + note and page.input_value("#plot-notes") == "", "it becomes version 2, labelled with all of its notes; the notes box empties")
    ok(page.evaluate("(() => { const e = document.querySelector('#plot-version'); return e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().height > 20; })()"), "a long note wraps onto more lines instead of being cut")
    page.click("#plot-prev")
    ok("문어가 미끼를 문다." in page.input_value("#story-plot") and page.inner_text("#plot-version") == "1/2번째 버전" and page.is_disabled("#plot-prev"), "◀ shows the first version again")
    page.click("#plot-next")
    ok("먼저 미끼로 장난친다" in page.input_value("#story-plot") and page.is_disabled("#plot-next"), "▶ comes back to the newest")
    page.fill("#story-plot", page.input_value("#story-plot").replace("내일 또 와.", "내일 또 놀자!"))
    settle(page)
    w = state(page)["writer"]
    ok(len(w["plots"]) == 2 and "내일 또 놀자!" in w["plots"][1]["text"] and "내일 또 와." in w["plots"][0]["text"], "typing into the plot edits the version on screen only")
    # ■ stop while the novel is written: the scene being written is finished, the rest is not asked for
    page.evaluate("""() => { const real = window.fetch; window.fetch = async (...a) => { const r = await real(...a);
        if (String(a[0]).endsWith('/chat/completions')) { window.fetch = real; document.getElementById('stop-batch').click(); } return r; }; }""")
    start = len(mocks.writer)
    page.evaluate("document.querySelector('#toast').textContent = ''")
    page.click("#gen-novel")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('장면 1/3개까지 쓰고 멈췄어')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    ok(len(mocks.writer) == start + 1 and page.input_value("#story-output").startswith("장면 1 본문.") and "<think>" not in page.input_value("#story-output"), "■ 중지 keeps the scene written and asks for no more")
    dialogs.clear()
    start = len(mocks.writer)
    page.evaluate("document.querySelector('#toast').textContent = ''")
    page.click("#gen-novel")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('소설을 썼어')", timeout=30000)
    page.wait_for_selector("#busy-status", state="hidden")
    ok(any("지금 소설을 새로 쓴 소설로 바꿀까" in d for d in dialogs), "writing again asks before replacing the novel")
    sent = [r["body"]["messages"][1]["content"] for r in mocks.writer[start:]]
    scenes = sent[:-1]  # V6.18: the last request is the 앞뒤 점검 of the finished novel
    ok(len(scenes) == 3 and all("이 장면만 소설 문장으로" in t for t in scenes) and [t.count("이번에 쓸 부분 (") for t in scenes] == [1, 1, 1], "the novel is written one scene at a time")
    ok("앞뒤가 안 맞는 곳만" in sent[-1] and "소설:\n장면 1 본문." in sent[-1], "then the whole novel is checked once against the plot")
    ok(all("- 누리: 사람이 아님 · green lizardfolk" in t and "성격과 말투를 목록대로 지켜" in t and t.index("이 등장인물로 써") > t.index("전체 플롯:") for t in scenes), "with the cast list on, each scene knows how the characters look")
    ok("바로 앞에 쓴 글의 끝부분:\n장면 1 본문." in scenes[1] and "바로 앞에 쓴 글" not in scenes[0] and "내일 또 놀자!" in scenes[0], "each scene sees the end of the one before, and the plot as edited by hand")
    novel = page.input_value("#story-output")
    ok([novel.count(f"장면 {i} 본문.") for i in (1, 2, 3)] == [1, 1, 1] and novel.count("\n\n") == 2, "the three scenes are joined in order")
    ok(page.inner_text("#writer-status") == f"소설 {len(novel):,}자 · glm-4-6 · 보낸 등장인물: 누리, 문어", f"the status line counts the novel and names who went to the writer: {page.inner_text('#writer-status')}")
    page.click("#undo")
    ok(page.input_value("#story-output").count("본문.") == 1, "one undo takes the whole new novel back")
    page.click("#redo")
    ok(page.input_value("#story-output") == novel, "redo brings it again")
    # a failure halfway keeps what was written; a failure before anything changed leaves no empty undo step
    mocks.writer_script = [None, 429]
    page.evaluate("document.querySelector('#toast').textContent = ''")
    page.click("#gen-novel")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('장면 1/3개까지 쓰고 멈췄어')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    ok("429" in page.inner_text("#toast") and page.input_value("#story-output").count("본문.") == 1, f"a failure halfway says where it stopped and keeps the scene: {page.inner_text('#toast')}")
    page.click("#undo")
    ok(page.input_value("#story-output") == novel, "undo brings back the full novel")
    mocks.writer_script = [429]
    page.evaluate("document.querySelector('#toast').textContent = ''")
    page.click("#gen-plot")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('NovelAI HTTP 429')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    ok(len(state_now(page)["writer"]["plots"]) == 2 and page.input_value("#story-output") == novel, "a failed plot request changes nothing")
    page.click("#undo")
    ok(page.input_value("#story-output").count("본문.") == 1, "and adds no empty undo step")
    page.click("#redo")
    ok(page.input_value("#story-output") == novel, "redo after it still works")
    # a reply that is all thinking: explained under the writer, and it stays there; nothing changes
    mocks.writer_script = [{"content": "", "reasoning_content": "Let me think about the scenes first. The boy...", "finish": "length"}]
    page.evaluate("document.querySelector('#toast').textContent = ''")
    page.click("#gen-plot")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('빈 글')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    status_line = page.inner_text("#writer-status")
    ok(status_line.startswith("⚠ NovelAI가 빈 글을 보냈어. 모델이 생각하는 데") and "확인용: json · application/json · 끝난 이유 length" in status_line
       and "warn" in page.get_attribute("#writer-status", "class") and len(state_now(page)["writer"]["plots"]) == 2, f"an all-thinking reply is explained under the writer: {status_line}")
    # ‘이 소설로 만화 만들기’: the story box gets the novel, after asking; undo puts the old story back
    dialogs.clear()
    plan_before = [page.input_value(s) for s in ("#page-count", "#min-cut-count", "#max-cut-count")]
    page.click("#use-story")
    ok(any("스토리 칸의 지금 내용을 이 소설로 바꿀까" in d for d in dialogs) and page.input_value("#story") == novel, "the novel replaces the story after a question")
    # the novel is ~1,500자 a scene now (V6.18), so the fit is more pages and denser cuts than the old tiny mock gave
    pg = max(3, round(len(novel) / 800)); per = len(novel) / pg; mn = 5 if per > 1000 else 3 if per < 400 else 4; mx = mn + 2
    ok([page.input_value(s) for s in ("#page-count", "#min-cut-count", "#max-cut-count")] == [str(pg), str(mn), str(mx)] and [state_now(page)[k] for k in ("planPages", "planMinCuts", "planMaxCuts")] == [pg, mn, mx]
       and f"{pg}페이지, 페이지당 {mn}~{mx}컷으로 맞췄어 (장면 3개, {len(novel):,}자)" in page.inner_text("#toast"), f"pages and cuts are fitted to the novel and said: {page.inner_text('#toast')}")
    page.click("#undo")
    ok(page.input_value("#story") == "s" and [page.input_value(s) for s in ("#page-count", "#min-cut-count", "#max-cut-count")] == plan_before, "undo puts the old story and the old page and cut counts back")
    page.click("#redo")
    settle(page)
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.click("#writer summary")
    ok(page.input_value("#story-idea").startswith("누리가 거대한 문어") and "내일 또 놀자!" in page.input_value("#story-plot") and page.inner_text("#plot-version").startswith("2/2번째 버전")
       and page.input_value("#story-output") == novel and page.input_value("#story") == novel and page.is_checked("#writer-use-cast"), "idea, plot versions, novel, story and the cast switch come back after a reload")
    with page.expect_download() as info:
        backup(page)
    saved_text = pathlib.Path(info.value.path()).read_text(encoding="utf-8")
    saved = json.loads(saved_text)["writer"]
    ok([v["notes"] for v in saved["plots"]] == ["", note] and saved["novel"] == novel and saved["model"] == "glm-4-6", "the project file keeps the writer's work")
    ok(NOVELAI_TOKEN not in saved_text and GROK_KEY not in saved_text and GEMINI_KEY not in saved_text, "and holds no key")
    ok((len(mocks.gemini), len(mocks.grok), len(mocks.novelai)) == others, "the writer used only NovelAI's text API, the 앞뒤 점검 included: nothing went to Gemini, Grok or the image API")
    page.screenshot(path=str(SHOTS / "desktop_writer.png"), full_page=False)
    # NovelAI's second real reply had its text under another name: it is found, and where is shown
    mocks.writer_script = [{"content": "", "reasoning_text": Mocks.PLOT.replace("내일 또 와.", "다른 칸에서 온 플롯")}]
    page.click("#gen-plot")
    page.wait_for_function("document.querySelector('#story-plot').value.includes('다른 칸에서 온 플롯')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    ok(page.inner_text("#plot-version") == "3/3번째 버전" and page.inner_text("#writer-status").endswith("· 글을 읽은 곳: choices[0].message.reasoning_text")
       and "warn" not in (page.get_attribute("#writer-status", "class") or ""), f"text under another name in NovelAI's reply is read, and where it was is shown: {page.inner_text('#writer-status')}")
    # what NovelAI really sends: GLM token numbers and an empty text (numbers made with the real GLM-4.6 tokenizer)
    ids = [151350, 151351, 198, 16, 13, 142630, 147226, 1959, 84698, 142457, 11, 48104, 47670, 101, 198, 150877, 40626, 25, 144728, 226, 27907, 198, 94420, 26613, 25, 68682,
           91413, 17358, 38315, 101, 133166, 234, 14930, 107, 271, 17, 13, 89960, 250, 87528, 1959, 60291, 27904, 222, 11, 140035, 73588, 223, 198, 150877, 40626, 25, 144728,
           226, 27907, 11, 53079, 30953, 198, 94420, 26613, 25, 5140, 239, 62177, 84708, 225, 16544, 13138, 13, 151336]
    mocks.writer_script = [{"choice": {"index": 0, "text": "", "token_ids": ids, "logprobs": None, "finish_reason": "stop", "matched_stop": None}}]
    page.click("#gen-plot")
    page.wait_for_function("document.querySelector('#story-plot').value.includes('숫자로 온 플롯')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    ok(page.input_value("#story-plot") == "1. 출항 — 부두, 아침\n등장: 누리\n내용: 숫자로 온 플롯\n\n2. 친구 — 해변, 저녁\n등장: 누리, 문어\n내용: 둘이 웃는다."
       and page.inner_text("#plot-version") == "4/4번째 버전" and page.inner_text("#writer-status") == "소설 " + f"{len(novel):,}자 · glm-4-6 · 보낸 등장인물: 누리, 문어", f"NovelAI's token numbers are turned into the plot: {page.input_value('#story-plot')!r} / {page.inner_text('#writer-status')}")
    ok(page.evaluate("performance.getEntriesByType('resource').filter(e => e.name.includes('vendor/glm4-tokens.txt')).length") == 1, "the token table is loaded once, when NovelAI first sends numbers")

    # --- V6.9: a character's personality and reference sheet, from the cast list, for the writer and for NovelAI
    page.uncheck("#writer-use-cast")
    nuri = page.locator("#cast-list .cast-item").first
    page.evaluate("document.querySelector('#toast').textContent = ''")
    nuri.locator("[data-cast-field='personality']").fill("착하지만 지독한 장난꾸러기.\n반말, 바다 말장난")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('등장인물 목록을 쓰게 켰어')")
    ok(page.is_checked("#writer-use-cast") and state_now(page)["globals"]["cast"][0]["personality"] == "착하지만 지독한 장난꾸러기.\n반말, 바다 말장난" and page.locator("#cast-list .cast-item").nth(1).locator("[data-cast-field='personality']").count() == 1,
       "a character's personality is written in the cast list, and doing so switches the writer to the cast list")
    page.click("#gen-plot")
    page.wait_for_function("document.querySelector('#plot-version').textContent.startsWith('5/5')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    asked = mocks.writer[-1]["body"]["messages"][1]["content"]
    ok("- 누리: 사람이 아님 · green lizardfolk\n  성격·말투: 착하지만 지독한 장난꾸러기. 반말, 바다 말장난\n- 문어: 사람이 아님 · red octopus\n" in asked and asked.endswith("아이디어:\n누리가 거대한 문어를 낚다가 친구가 되는 이야기. 코믹하게.\n/nothink"),
       "the writer is told each character's personality; the idea box holds only the idea")
    sheet = io.BytesIO()
    Image.new("RGBA", (900, 1200), (255, 120, 40, 0)).save(sheet, "PNG")  # see-through: must turn white, not black
    with page.expect_file_chooser() as chooser:
        nuri.locator("[data-cast-sheet-upload]").click()
    chooser.value.set_files({"name": "nuri-sheet.png", "mimeType": "image/png", "buffer": sheet.getvalue()})
    page.wait_for_selector("#cast-list img[data-cast-sheet-img='1']")
    stored = state_now(page)["globals"]["cast"][0]["reference"]
    corner = Image.open(io.BytesIO(__import__("base64").b64decode(stored["image"].split(",", 1)[1]))).convert("RGB").getpixel((5, 5))
    ok(stored["image"].startswith("data:image/jpeg;base64,") and (stored["width"], stored["height"]) == (900, 1200) and min(corner) > 240
       and "레퍼런스 시트를 넣었어" in page.inner_text("#toast") and page.locator("#cast-list img[data-cast-sheet-img='1']").evaluate("i => i.naturalWidth") == 900,
       f"a reference sheet is kept with the character, on white, and shown: {corner}")
    page.click("#undo")
    ok("reference" not in state_now(page)["globals"]["cast"][0] and page.locator("#cast-list img[data-cast-sheet-img='1']").count() == 0, "undo takes the sheet out again")
    page.click("#redo")
    ok(state_now(page)["globals"]["cast"][0].get("reference", {}).get("image", "") == stored["image"] and page.locator("#cast-list img[data-cast-sheet-img='1']").count() == 1, "and redo puts it back")
    body64 = stored["image"].split(",", 1)[1]
    head = body64[len(body64) // 2 : len(body64) // 2 + 160]  # from the middle: every JPEG starts alike
    page.click("#page-svg .panel-group[data-cut='0']")
    mocks.novelai.clear()
    page.click("#generate")
    page.wait_for_function("document.querySelector('#generate-status').textContent.includes('완료')", timeout=30000)
    params = mocks.novelai[-1]["parameters"]
    ok(len(params.get("director_reference_images", [])) == 1 and params["director_reference_descriptions"][0]["caption"]["base_caption"] == "character",
       "a panel with that character is drawn with the character's sheet as NovelAI's reference")
    page.locator("#actor-list .actor-item").first.locator("[data-actor-field='on']").uncheck()
    mocks.novelai.clear()
    page.click("#generate")
    page.wait_for_function("document.querySelector('#generate-status').textContent.includes('완료')", timeout=30000)
    lent = mocks.novelai[-1]["parameters"]
    ok(len(lent.get("director_reference_images", [])) == 1 and lent["director_reference_descriptions"][0]["caption"]["base_caption"] == "style",
       "a panel without that character gets the sheet for its drawing style only, never as a character (V6.15)")
    page.locator("#actor-list .actor-item").first.locator("[data-actor-field='on']").check()
    ok(not any(head in json.dumps(r, ensure_ascii=False) for r in mocks.gemini + mocks.grok + mocks.writer), "the sheet never goes to Gemini, Grok or the writer")
    settle(page)
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    ok(page.locator("#cast-list img[data-cast-sheet-img='1']").count() == 1 and page.input_value("#cast-list .cast-item >> nth=0 >> [data-cast-field='personality']") == "착하지만 지독한 장난꾸러기.\n반말, 바다 말장난",
       "the sheet and the personality are kept with the project")

    # --- V6.18: 소설 점검 by hand reads the novel for contradictions (nothing wrong here → a calm toast); on NovelAI
    page.click("#writer summary")  # the reload above collapsed the writer; open it before touching its controls
    gstart, wstart = len(mocks.grok), len(mocks.writer)
    page.evaluate("document.querySelector('#toast').textContent = ''")
    page.click("#check-novel")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('모순')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    ok(len(mocks.writer) == wstart + 1 and "앞뒤가 안 맞는 곳만" in mocks.writer[-1]["body"]["messages"][1]["content"] and len(mocks.grok) == gstart,
       "소설 점검 runs on NovelAI (V6.18.1) and reads the novel against the plot")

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
    # the version and its release time sit at the top of the settings; the local site is the same version
    page.wait_for_function("document.querySelector('#version-status').textContent === '최신 버전이야.'", timeout=10000)
    built = page.evaluate("document.documentElement.dataset.version")
    keys = page.evaluate("[...document.querySelectorAll('script[src*=\"?v=\"], link[href*=\"?v=\"]')].map(e => e.getAttribute('src') || e.getAttribute('href'))")
    ok(len(keys) == 8 and all(k.endswith(f"?v={built}") for k in keys) and page.text_content(".brand .version") == f"V{built}",
       f"every cache key and the header label carry V{built}: {keys}")
    box = page.locator(".version-box").bounding_box()
    ok(page.inner_text("#version-now") == f"V{built}" and re.fullmatch(r"\d{4}년 \d{1,2}월 \d{1,2}일 오[전후] \d{1,2}:\d{2} 업데이트", page.inner_text("#version-date"))
       and 0 <= box["y"] and box["y"] + box["height"] <= 844 and not visible("#version-reload"),
       f"settings show the version and when it came out, on screen: {page.inner_text('.version-box')}")
    page.screenshot(path=str(SHOTS / "phone_5_keys.png"))
    page.tap("#close-keys")
    ok(not errors, f"no console or page errors on the phone: {errors[:3]}")
    context.close()


def run_update(browser, url, mocks):
    """The settings dialog asks the site which version is up: no answer offers nothing; a newer one is offered,
    and loading it keeps the edit made just before."""
    context = browser.new_context(viewport={"width": 1280, "height": 860}, timezone_id="Asia/Seoul", locale="ko-KR")
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    points = lambda: page.eval_on_selector_all("#page-svg polygon.panel-frame", "els => els.map(e => e.getAttribute('points')).join('|')")
    check = "**/index.html?check=*"
    page.route(check, lambda route: route.abort())
    page.click("#api-settings")
    page.wait_for_function("document.querySelector('#version-status').textContent.includes('확인하지 못했어')", timeout=10000)
    ok(not page.locator("#version-reload").is_visible(), "a site that does not answer offers no update")
    page.click("#close-keys")
    page.unroute(check)
    page.route(check, lambda route: route.fulfill(status=200, content_type="text/html",
                                                  body='<!DOCTYPE html><html lang="ko" data-version="99.1" data-updated="2026-12-24T10:00:00+09:00"><head></head><body></body></html>'))
    page.click("#relayout")
    edited = points()
    page.click("#api-settings")
    page.wait_for_selector("#version-reload", state="visible", timeout=10000)
    status = page.inner_text("#version-status")
    ok("V99.1" in status and "2026년 12월 24일 오전 10:00" in status, f"a newer version on the site is announced with its release time: {status}")
    page.screenshot(path=str(SHOTS / "desktop_9_new_version.png"))
    with page.expect_navigation():
        page.click("#version-reload")
    page.wait_for_selector("#page-svg polygon.panel-frame")
    ok("?v=" in page.url and points() == edited, f"the button loads the site again and keeps the edit made just before ({page.url})")
    ok(not errors, f"no page errors around the update: {errors[:3]}")
    context.close()


def run_cut(browser, url, mocks):
    """A phone cuts a request when the page leaves the screen (another app) and resumes it later: the site waits
    until the page is back, sends the request once more, and the job finishes."""
    context = browser.new_context(viewport={"width": 1280, "height": 860})
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.click("#api-settings")
    page.fill("#grok-key", GROK_KEY)
    page.click("#keys-form button[type=submit]")
    seen = []
    def hold(route):
        seen.append(route)
        if len(seen) > 1:
            route.fallback()  # the second try reaches the mocked Grok
    page.route("https://api.x.ai/v1/chat/completions", hold)
    page.evaluate("""() => { window.__toasts = []; new MutationObserver(() => __toasts.push(document.querySelector('#toast').textContent))
        .observe(document.querySelector('#toast'), { childList: true, characterData: true, subtree: true }); }""")
    show = lambda state: page.evaluate("""(state) => { Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
        document.dispatchEvent(new Event('visibilitychange')); }""", state)
    page.click("#cast-extract")
    for _ in range(200):
        if seen:
            break
        page.wait_for_timeout(50)
    show("hidden")  # off to the music app; the phone drops the connection
    seen[0].abort()
    page.wait_for_function("document.querySelector('#toast').textContent.includes('돌아오면 다시 보낼게')", timeout=10000)
    page.wait_for_timeout(400)
    ok(len(seen) == 1, "while the page is away the request is not sent again")
    show("visible")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('등장인물')", timeout=20000)
    settle(page)
    names = [c["name"] for c in state(page)["globals"]["cast"]]
    toasts = page.evaluate("__toasts")
    ok(len(seen) == 2 and "여우" in names, f"back on the page, the cut request is sent once more and the cast arrives: {names}")
    ok(any("끊긴 Grok 요청을 다시 보내는 중" in t for t in toasts), f"the screen says it is sending again: {toasts}")
    ok(not errors, f"no page errors around the cut: {errors[:3]}")
    context.close()


def run_steps(browser, url, mocks):
    """A long story is planned in two steps (storyboard, then all pages at once), with Grok working on each request
    on its own side while the page collects the answers; 'once' brings back the single request."""
    context = browser.new_context(viewport={"width": 1280, "height": 860})
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.evaluate("MangaBackend.configure({ pollPause: 60 })")
    mocks.grok_deferred = True
    page.click("#api-settings")
    page.fill("#grok-key", GROK_KEY)
    page.click("#diagnose")
    page.wait_for_function("document.querySelector('#diagnose-log').textContent.includes('Grok: 연결됨')", timeout=15000)
    ok("오래 걸리는 답은 맡겨 두고 받아 와" in page.inner_text("#diagnose-log"), f"the connection check says long answers are collected later: {page.inner_text('#diagnose-log')}")
    page.click("#keys-form button[type=submit]")
    page.evaluate("""() => { window.__labels = []; new MutationObserver(() => __labels.push(document.querySelector('#busy-label').textContent))
        .observe(document.querySelector('#busy-label'), { childList: true, characterData: true, subtree: true }); }""")
    page.fill("#story", "\n\n".join(f"{n}번째 장면. 민우가 바닷가를 걷다가 무언가를 발견한다." for n in range(1, 13)))
    page.fill("#page-count", "4")
    page.fill("#min-cut-count", "2")
    page.fill("#max-cut-count", "3")
    mocks.grok.clear(); mocks.grok_polls.clear(); mocks.step_pages.clear(); mocks.step_outlines.clear()
    mocks.step_fail.append(2)  # page 2 fails once on the way
    page.click("#ai-plan")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('컷 나누기와 배치가 끝났어')", timeout=60000)
    page.wait_for_selector("#busy-status", state="hidden")
    settle(page)
    st = state(page)
    labels = page.evaluate("__labels")
    posts = [g for g in mocks.grok if g["method"] == "POST"]
    ok(len(mocks.step_outlines) == 1 and sorted(mocks.step_pages) == [1, 2, 2, 3, 4], f"one storyboard request, one per page, and the page that failed once more: {mocks.step_pages}")
    ok("[1] 1번째 장면." in mocks.step_outlines[0] and "[12] 12번째 장면." in mocks.step_outlines[0], "the storyboard request carries the story in numbered blocks")
    ok(len(st["pages"]) == 4 and all(len(p) == 2 for p in st["pages"]) and [c["summary"] for c in st["pages"][2]] == ["3페이지 1번째 장면", "3페이지 2번째 장면"], "the plan is applied: 4 pages of 2 panels, in order")
    second = st["pages"][3][1]
    ok([a["tags"] for a in second["actors"]] == ["standing, smile", "looming"] and second["camera"] == "close-up",
       f"panels carry the page writers' tags: {second['actors']}")
    ok(all(p["body"].get("deferred") is True for p in posts) and len(posts) == 6 and len(mocks.grok_polls) >= 10 and not mocks.grok_jobs,
       f"every request is handed over to Grok and its answer collected ({len(posts)} requests, {len(mocks.grok_polls)} checks)")
    ok(any("콘티를 짜는 중" in t and "(1/2 단계)" in t for t in labels) and any("4/4쪽 (2/2 단계)" in t for t in labels), f"the two steps and the pages done are shown while waiting: {labels[-3:]}")
    ok(re.search(r"\(grok-4\.7 · \d+초\)", page.inner_text("#toast")), f"the note at the end says how long it took: {page.inner_text('#toast')}")
    page.screenshot(path=str(SHOTS / "desktop_10_plan_setting.png"))
    # 'once': the single request, as before
    page.select_option("#plan-split", "once")
    mocks.step_outlines.clear(); mocks.grok.clear()
    page.click("#ai-plan")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('컷 나누기와 배치가 끝났어')", timeout=60000)
    page.wait_for_selector("#busy-status", state="hidden")
    settle(page)
    st = state(page)
    posts = [g for g in mocks.grok if g["method"] == "POST"]
    ok(len(posts) == 1 and not mocks.step_outlines and "This is step" not in posts[0]["text"] and st["settings"]["planSplit"] == "once", "'한 번에' sends one request and is remembered in the project")
    ok(not errors, f"no page errors while planning in steps: {errors[:3]}")
    mocks.grok_deferred = False
    context.close()


def run_phone_tools(browser, url, mocks):
    """V6.11 on an iPhone: redraw the selected panel from the page view in one tap (no question, undo brings the
    old picture back), 저장 asks this page or all pages and hands PNG pictures to the share sheet, 파일 holds
    the project file."""
    context = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                                  user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")
    # Web Share as on iOS: records what would go to the share sheet
    context.add_init_script("""window.__shared = []; navigator.canShare = (d) => !!(d && d.files && d.files.length);
        navigator.share = async (d) => { window.__shared.push(await Promise.all(d.files.map(async (f) => ({ name: f.name, type: f.type, size: f.size,
            head: [...new Uint8Array(await f.slice(0, 8).arrayBuffer())] })))); };""")
    mocks.attach(context)
    page = context.new_page()
    errors, dialogs = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    page.goto(url)
    page.wait_for_selector("#quick-make")
    page.tap("#api-settings")
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#keys-form button[type=submit]")
    page.tap("#pane-nav [data-pane='page']")
    page.wait_for_selector("#page-svg polygon.panel-frame")
    visible = lambda sel: page.locator(sel).is_visible()
    box = page.locator("#page-svg .panel-group[data-cut='1'] polygon.panel-frame").bounding_box()
    page.touchscreen.tap(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    bar, nav = page.locator("#cut-bar").bounding_box(), page.locator("#pane-nav").bounding_box()
    ok(visible("#cut-bar") and page.inner_text("#cut-bar-label") == "1-2 컷" and page.inner_text("#cut-redraw") == "✦ 이 컷 그리기" and bar["y"] + bar["height"] <= nav["y"] + 1 and bar["height"] >= 44,
       f"the selected panel's bar sits just above the navigation on the page view ({page.inner_text('#cut-bar-label')}, {bar})")
    small = page.evaluate("""() => [...document.querySelectorAll('#cut-bar button')].filter(e => !e.hidden && e.getBoundingClientRect().height < 38).map(e => e.id)""")
    ok(not small, f"its buttons are finger sized: {small}")
    page.screenshot(path=str(SHOTS / "phone_7_cut_bar.png"))
    before = len(mocks.novelai)
    page.tap("#cut-redraw")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('1-2 컷을 그렸어')", timeout=30000)
    page.wait_for_selector("#busy-status", state="hidden")
    settle(page)
    first = state(page)["pages"][0][1]["image"]
    ok(first and len(mocks.novelai) == before + 1 and not dialogs, "one tap draws the panel, with no question first")
    w, h = mocks.novelai[-1]["parameters"]["width"], mocks.novelai[-1]["parameters"]["height"]
    pbox = page.locator("#page-svg .panel-group[data-cut='1'] polygon.panel-frame").bounding_box()
    ok(abs((w / h) / (pbox["width"] / pbox["height"]) - 1) < 0.25 or not (1 / 2.4 < pbox["width"] / pbox["height"] < 2.4), f"drawn at the panel's own shape ({w}x{h} for a {pbox['width']:.0f}x{pbox['height']:.0f} panel)")
    ok(page.inner_text("#cut-redraw") == "↻ 다시 그리기", "with a picture in it the button offers to draw again")
    page.tap("#cut-redraw")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('다시 그렸어')", timeout=30000)
    page.wait_for_selector("#busy-status", state="hidden")
    settle(page)
    second = state(page)["pages"][0][1]["image"]
    ok(second and second["image"] != first["image"] and not dialogs and "↶" in page.inner_text("#toast"), "drawing again replaces the picture without asking, and says how to get the old one back")
    page.tap("#undo")
    settle(page)
    ok(state(page)["pages"][0][1]["image"]["image"] == first["image"], "undo brings the previous picture back")
    page.tap("#cut-open")
    ok(visible(".inspector") and page.inner_text("#selected-title") == "1-2 컷", "✎ opens the selected panel's settings")
    page.tap("#pane-nav [data-pane='page']")
    # 저장: pictures, this page or every page
    page.tap("#export-btn")
    ok(visible("#save-menu") and page.inner_text("#save-this") == "이 페이지만 (1쪽)" and page.inner_text("#save-all") == "전체 2쪽 한꺼번에", "with two pages 저장 asks which")
    menu = page.locator("#save-menu").bounding_box()
    ok(menu["x"] >= 0 and menu["x"] + menu["width"] <= 390, f"the menu fits the screen ({menu})")
    page.screenshot(path=str(SHOTS / "phone_8_save_menu.png"))
    page.tap("#save-all")
    page.wait_for_function("window.__shared.length === 1", timeout=30000)
    shared = page.evaluate("window.__shared")[0]
    ok([f["name"] for f in shared] == ["manga-page-01.png", "manga-page-02.png"] and all(f["type"] == "image/png" and f["size"] > 20000 and f["head"][:4] == [137, 80, 78, 71] for f in shared),
       f"every page goes to the share sheet as a PNG picture: {[(f['name'], f['size']) for f in shared]}")
    ok(not visible("#save-menu") and "이미지 저장" in page.inner_text("#toast"), "and the note says how to put them into Photos")
    page.tap("#export-btn")
    page.tap("#save-this")
    page.wait_for_function("window.__shared.length === 2", timeout=30000)
    ok([f["name"] for f in page.evaluate("window.__shared")[1]] == ["manga-page-01.png"], "or just the page on screen")
    # 파일: the project file
    page.tap("#import-btn")
    ok(visible("#file-menu") and not visible("#save-menu") and "프로젝트 열기" in page.inner_text("#open-project") and "백업" in page.inner_text("#backup-project"), "파일 holds opening and backing up the project")
    page.tap("#backup-project")
    page.wait_for_function("window.__shared.length === 3", timeout=30000)
    handed = page.evaluate("window.__shared")[2]
    ok([(f["name"], f["type"]) for f in handed] == [("manga-studio-project.json", "application/json")] and handed[0]["size"] > 20000 and handed[0]["head"][0] == 123 and "백업을 넘겼어" in page.inner_text("#toast"),
       "the backup is the project file; on an iPhone it goes to the share sheet whole (V6.15: a download could be cut short there)")
    page.tap("#import-btn")
    page.touchscreen.tap(200, 400)
    ok(not visible("#file-menu"), "a tap elsewhere closes the menu")
    ok(not errors and not dialogs, f"no page errors and no questions: {errors[:3]} {dialogs[:3]}")
    context.close()


def run_save_desktop(browser, url, mocks):
    """On a computer 저장 downloads the pictures; with the sound-effect switch off the planner letters at once."""
    context = browser.new_context(viewport={"width": 1280, "height": 860}, accept_downloads=True)
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    downloads = []
    page.on("download", lambda d: downloads.append(d))
    page.click("#export-btn")
    page.click("#save-all")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('PNG로 저장했어')", timeout=30000)
    for _ in range(40):
        if len(downloads) == 2:
            break
        page.wait_for_timeout(100)
    ok(sorted(d.suggested_filename for d in downloads) == ["manga-page-01.png", "manga-page-02.png"], f"every page is downloaded as a picture: {[d.suggested_filename for d in downloads]}")
    sizes = [Image.open(d.path()).size for d in downloads]
    ok(all(size == (1000, 1400) for size in sizes), f"at the page size ({sizes})")
    # the switch: off = the planner's sound effects are lettered with the plan, as before V6.11
    ok(page.is_checked("#sfx-after"), "sound effects wait for the pictures by default")
    page.uncheck("#sfx-after")
    page.fill("#story", "바닷가에서 낚시를 한다.")
    page.click("#paste-plan")
    page.fill("#plan-paste", json.dumps(fake_plan(1, 3), ensure_ascii=False))
    page.click("#apply-pasted-plan")
    page.wait_for_selector("#busy-status", state="hidden")
    settle(page)
    s = state(page)
    ok(not s["settings"]["sfxAfter"] and any(t["kind"] == "sfx" and t.get("ai") for p in s["pages"][0] for t in p["texts"]) and all(not p.get("sfxPlan") for p in s["pages"][0]),
       "switched off, the planner's sound effects are lettered at once")
    ok(not errors, f"no page errors: {errors[:3]}")
    context.close()


def run_helper(browser, url, mocks):
    """V6.12 the idea helper: material is drawn and chosen without any request; '이 소재로 쓰기' has NovelAI write
    an idea for the registered characters into the idea box, which then feeds the plot as before."""
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(context)
    page = context.new_page()
    errors, dialogs = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    mocks.writer.clear(); mocks.writer_script.clear()
    page.click("#writer > summary")
    ok(not page.locator("#helper-roll").is_visible() and page.inner_text("#helper-count") == "등장인물 2명", "the helper is one folded line in step 1, and has counted the characters")
    page.click("#idea-helper > summary")
    val = lambda sel: page.input_value(sel)
    opts = lambda sel: page.eval_on_selector_all(f"{sel} option", "els => els.map(e => e.value).filter(Boolean)")
    groups = lambda sel: page.eval_on_selector_all(f"{sel} optgroup", "els => els.map(e => e.label)")
    fits = lambda: page.evaluate("([p, e]) => MangaTopics.fits(p, e)", [val("#helper-place"), val("#helper-event")])
    pressed = lambda sel: page.get_attribute(sel, "aria-pressed") == "true"
    ok(page.locator("#helper-cast .helper-chip").all_inner_texts() == ["✓ 민우", "✓ 하람"] and val("#helper-place") and val("#helper-event") and fits(), f"both characters are in, and a place and an event are drawn: {val('#helper-place')} + {val('#helper-event')}")
    ok("신체 교환" in opts("#helper-event") and "종족 본능 발현" not in opts("#helper-event") and len(groups("#helper-place")) >= 3, "two human characters: partner events are offered, species events are not")
    # drawing: nothing repeats, pairs always go together, and no request is made
    seen = []
    for _ in range(8):
        before = (val("#helper-place"), val("#helper-event"))
        page.click("#helper-roll")
        now = (val("#helper-place"), val("#helper-event"))
        seen.append(now[0] != before[0] and now[1] != before[1] and fits())
    ok(all(seen), "‘전체 다시 뽑기’ changes both, to a pair that goes together, every time")
    page.select_option("#helper-place", "폐쇄된 연구소")
    page.click("#helper-place-lock")
    events = set()
    for _ in range(6):
        page.click("#helper-roll")
        events.add(val("#helper-event"))
    ok(pressed("#helper-place-lock") and val("#helper-place") == "폐쇄된 연구소" and len(events) >= 5 and page.is_disabled("#helper-place-roll") and "무인도 표류" not in opts("#helper-event"),
       f"with the place locked only the event is drawn, and the event list holds only what can happen there ({len(events)} different)")
    page.click("#helper-place-lock")
    page.select_option("#helper-event", "갑작스러운 정전")
    page.click("#helper-event-lock")
    places = set()
    for _ in range(6):
        page.click("#helper-roll")
        places.add(val("#helper-place"))
    ok(val("#helper-event") == "갑작스러운 정전" and len(places) >= 5 and "사막" not in opts("#helper-place") and fits(), "with the event locked only the place is drawn, among places it can happen in")
    page.click("#helper-place-lock")
    ok(page.is_disabled("#helper-roll"), "both locked: there is nothing to draw")
    page.click("#helper-place-lock"); page.click("#helper-event-lock")
    page.click("#helper-event-roll")
    place_kept = val("#helper-place")
    page.click("#helper-event-roll")
    ok(val("#helper-place") == place_kept, "‘사건 다시’ leaves the place alone")
    # chosen by hand; a pair that cannot be is repaired on the other side
    page.select_option("#helper-place", "침실")
    page.select_option("#helper-event", "무인도 표류")
    ok(val("#helper-event") == "무인도 표류" and val("#helper-place") != "침실" and fits(), f"choosing castaways moves the place off the bedroom: {val('#helper-place')}")
    page.select_option("#helper-place", "폐쇄된 연구소")
    page.select_option("#helper-event", "신체 교환")
    # the cast decides what is offered
    page.click("#helper-cast .helper-chip >> nth=1")
    ok(page.inner_text("#helper-count") == "등장인물 1명" and page.locator("#helper-cast .helper-chip").all_inner_texts() == ["✓ 민우", "하람 (뺌)"] and val("#helper-event") != "신체 교환" and "신체 교환" not in opts("#helper-event") and val("#helper-place") == "폐쇄된 연구소",
       f"taking a character out leaves one: the partner event is drawn again and no longer offered ({val('#helper-event')})")
    page.click("#helper-tab-theme")
    ok(groups("#helper-theme-pick") == ["혼자일 때", "누구나"] and page.locator("#helper-mix").is_hidden() and "민우" in page.inner_text("#writer-cast-names") and "하람" not in page.inner_text("#writer-cast-names"),
       f"themes for one character are shown, and the plot writer's cast leaves her out too: {groups('#helper-theme-pick')} {page.inner_text('#writer-cast-names')} {page.locator('#helper-mix').is_hidden()}")
    page.click("#helper-cast .helper-chip >> nth=1")
    ok(groups("#helper-theme-pick") == ["둘 이상", "누구나"], "back in: themes for two")
    page.fill("[data-cast='2'] [data-cast-field='look']", "fox furry, grey skin, white belly")
    ok("종족 간 차이 발견" in opts("#helper-theme-pick"), "a character who is not human brings the species themes")
    page.click("#helper-tab-mix")
    ok("종족 본능 발현" in opts("#helper-event"), "and the species events")
    page.fill("[data-cast='1'] [data-cast-field='relation']", "하람과 같은 반")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('관계를 적어서')")
    ok(not mocks.writer, f"none of this asked an AI ({len(mocks.writer)} requests)")
    # 이 소재로 쓰기
    page.select_option("#helper-place", "폐쇄된 연구소")
    page.select_option("#helper-event", "정체불명의 물약")
    page.fill("#story-idea", "내가 직접 쓴 아이디어")
    page.click("#helper-use")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('NovelAI 토큰')")
    ok(val("#story-idea") == "내가 직접 쓴 아이디어" and not mocks.writer, "without a token nothing is sent and the idea stays")
    page.click("#api-settings")
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#keys-form button[type=submit]")
    page.evaluate("window.__busy = []; new MutationObserver(() => __busy.push(document.querySelector('#busy-label').textContent)).observe(document.querySelector('#busy-label'), { childList: true, characterData: true, subtree: true })")
    page.click("#helper-use")
    page.wait_for_function("document.querySelector('#story-idea').value.includes('1번째')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    first = val("#story-idea")
    ask = mocks.writer[-1]["body"]["messages"][-1]["content"]
    ok(first == "민우와 하람가 폐쇄된 연구소에서 정체불명의 물약을(를) 겪는다. (1번째)", f"the idea is written into the idea box as one clean paragraph: {first}")
    ok("장소: 폐쇄된 연구소" in ask and "사건: 정체불명의 물약" in ask and "- 민우: " in ask and "관계: 하람과 같은 반" in ask and "- 하람: 사람이 아님 · fox furry, grey skin, white belly" in ask and "위 등장인물 2명을 모두" in ask and "다른 방향으로" not in ask,
       "the request carries the place, the event and both characters with their looks and ties")
    ok(len(mocks.writer) == 1 and any("아이디어를 쓰는 중" in t for t in page.evaluate("__busy")) and page.is_checked("#writer-use-cast") and page.locator("#idea-back").is_visible() and page.locator("#idea-again").is_visible(),
       "one request, shown as working; the cast is switched on for the plot, and the old idea can be brought back")
    page.click("#idea-back")
    ok(val("#story-idea") == "내가 직접 쓴 아이디어", "‘이전 아이디어’ brings back what was typed")
    page.click("#idea-back")
    ok(val("#story-idea") == first, "and once more returns to the written one")
    page.click("#helper-roll")  # other material on the cards does not matter to ‘아이디어만 다시’
    page.click("#idea-again")
    page.wait_for_function("document.querySelector('#story-idea').value.includes('2번째')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    ask = mocks.writer[-1]["body"]["messages"][-1]["content"]
    ok("장소: 폐쇄된 연구소" in ask and "사건: 정체불명의 물약" in ask and ask.rstrip().removesuffix("/nothink").rstrip().endswith("- 아래 아이디어와는 다른 방향으로 써:\n" + first),
       "‘아이디어만 다시’ keeps the same place and event and asks for a different idea")
    second = val("#story-idea")
    mocks.writer_script.append(500)
    page.click("#idea-again")
    page.wait_for_function("document.querySelector('#writer-status').textContent.startsWith('⚠')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    ok(val("#story-idea") == second and len(mocks.writer) == 3, "a failed request leaves the idea as it was")
    # a theme works the same way
    page.click("#helper-tab-theme")
    page.click("#helper-use")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('주제를 먼저')")
    picked = set()
    for _ in range(5):
        page.click("#helper-theme-roll")
        picked.add(val("#helper-theme-pick"))
    ok(len(mocks.writer) == 3 and len(picked) >= 3 and picked <= set(opts("#helper-theme-pick")), "a theme has to be chosen first; ‘아무거나’ picks a different one each time, without a request")
    page.select_option("#helper-theme-pick", "거짓말을 못 하는 마법")
    page.click("#helper-use")
    page.wait_for_function("document.querySelector('#story-idea').value.includes('거짓말을 못 하는 마법')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    ask = mocks.writer[-1]["body"]["messages"][-1]["content"]
    ok("주제: 거짓말을 못 하는 마법" in ask and "장소:" not in ask and "다른 방향으로" not in ask and "민우와 하람" in val("#story-idea"), "a chosen theme is sent in place of place and event")
    # ... and the plot is made from the idea as before
    idea = val("#story-idea")
    page.click("#gen-plot")
    page.wait_for_function("document.querySelector('#story-plot').value.includes('1. 출항')", timeout=20000)
    page.wait_for_selector("#busy-status", state="hidden")
    ask = mocks.writer[-1]["body"]["messages"][-1]["content"]
    ok(ask.rstrip().removesuffix("/nothink").rstrip().endswith("아이디어:\n" + idea) and "관계: 하람과 같은 반" in ask and "관계는 적힌 그대로" in ask, "‘플롯 만들기’ uses that idea and the cast with its ties")
    settle(page)
    saved = state(page)
    ok(saved["writer"]["idea"] == idea and saved["writer"]["ideaFrom"] == {"theme": "거짓말을 못 하는 마법"} and saved["writer"]["ideaPrev"] == second and saved["globals"]["cast"][0]["relation"] == "하람과 같은 반"
       and saved["writer"]["helper"]["tab"] == "theme" and saved["writer"]["helper"]["open"] is True, "the helper's state, the previous idea and the ties are saved with the project")
    page.click("#undo")
    page.click("#undo")
    ok(val("#story-idea") == second, "undo steps back through the plot and the written idea")
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.click("#writer > summary")
    ok(page.evaluate("document.querySelector('#idea-helper').open") and val("#helper-theme-pick") == "거짓말을 못 하는 마법" and page.locator("#helper-theme").is_visible(), "after a reload the helper is as it was left")
    ok(not errors and not dialogs, f"no page errors and no questions asked: {errors[:3]} {dialogs[:3]}")
    context.close()
    # a phone: everything within the screen and finger sized
    phone = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    mocks.attach(phone)
    page = phone.new_page()
    page.goto(url)
    page.wait_for_selector("#quick-make")
    page.tap("#writer > summary")
    page.tap("#idea-helper > summary")
    page.tap("#helper-roll")
    small = page.evaluate("""() => [...document.querySelectorAll('#idea-helper button, #idea-helper select')].filter(e => e.offsetParent && e.getBoundingClientRect().height < 36).map(e => e.id || e.textContent)""")
    wide = page.evaluate("""() => [...document.querySelectorAll('#idea-helper *')].filter(e => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 1).map(e => e.id || e.className)""")
    ok(not small and not wide and not page.evaluate("document.documentElement.scrollWidth > innerWidth"), f"on a phone every control is finger sized and inside the screen: small {small}, too wide {wide}")
    page.locator("#idea-helper").scroll_into_view_if_needed()
    page.screenshot(path=str(SHOTS / "phone_9_idea_helper.png"))
    page.tap("#helper-tab-theme")
    page.tap("#helper-theme-roll")
    ok(page.input_value("#helper-theme-pick") and page.locator("#helper-mix").is_hidden(), "the theme tab works by touch")
    phone.close()


def run_look_negative(browser, url, mocks):
    """V6.12.1: a look negative (외모 네거티브) per character, sent only as that character's own negative caption;
    the example texts name nobody; and a broken material file (topics.js) no longer stops the editor."""
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    items = page.locator("#cast-list .cast-item")
    ok(items.nth(0).locator("[data-cast-field='negative']").count() == 1 and items.nth(1).locator("[data-cast-field='negative']").count() == 1
       and items.nth(2).locator("[data-cast-field='negative']").count() == 0, "characters have a look negative field, props do not")
    shown = page.content()
    ok(not any(w in shown for w in ["무샤", "피즈", "Fizz", "yordle", "요들"]), "no example on the page names the user's own characters")
    ok("주인공과 같은 마을" in items.nth(0).locator("[data-cast-field='relation']").get_attribute("placeholder"), "the relation example names nobody")
    minwoo = items.nth(0).locator("[data-cast-field='negative']")
    minwoo.fill("human ears, {glasses}")
    ok(state_now(page)["globals"]["cast"][0].get("negative") == "human ears, {glasses}" and "negative" not in state_now(page)["globals"]["cast"][1], "what is written is kept with that character only")
    page.click("#page-svg .panel-group[data-cut='0']")
    page.click("#open-debug")
    page.wait_for_selector("#debug-dialog[open]")
    final = page.locator("[data-debug='final']").inner_text()
    ok(page.locator("[data-debug-text='negative']").first.inner_text() == "human ears, {glasses}" and "외모 네거티브" in final
       and "human ears" not in page.locator("[data-debug-text='character']").first.inner_text(), f"the inspector shows it as the character's own negative, with where it came from")
    page.click("#close-debug")
    page.click("#api-settings")
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#keys-form button[type=submit]")
    mocks.novelai.clear()
    page.click("#generate")
    page.wait_for_function("document.querySelector('#generate-status').textContent.includes('완료')", timeout=30000)
    params = mocks.novelai[-1]["parameters"]
    names = [c["char_caption"] for c in params["v4_prompt"]["caption"]["char_captions"]]
    first = next(i for i, c in enumerate(names) if "short white hair" in c)
    negs = params["v4_negative_prompt"]["caption"]["char_captions"]
    ok(negs[first]["char_caption"] == "human ears, {glasses}" and params["characterPrompts"][first]["uc"] == "human ears, {glasses}"
       and negs[first]["centers"] == params["v4_prompt"]["caption"]["char_captions"][first]["centers"]
       and all(n["char_caption"] == "" for i, n in enumerate(negs) if i != first) and "human ears" not in params["v4_negative_prompt"]["caption"]["base_caption"],
       f"NovelAI gets it as that character's negative caption, at the same spot, and nobody else does: {[n['char_caption'] for n in negs]}")
    items.nth(1).locator("[data-cast-field='kind']").select_option("prop")
    ok(page.locator("#cast-list .cast-item").nth(1).locator("[data-cast-field='negative']").count() == 0, "turning a character into a prop hides the field")
    items.nth(1).locator("[data-cast-field='kind']").select_option("character")
    settle(page)
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    ok(page.input_value("#cast-list .cast-item >> nth=0 >> [data-cast-field='negative']") == "human ears, {glasses}", "it is kept with the project")
    ok(not errors, f"no page errors: {errors}")
    context.close()

    # a mistake in the material file: the helper hides, the editor keeps working
    broken = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(broken)
    broken.route("**/topics.js*", lambda route: route.fulfill(status=200, content_type="text/javascript",
                 body="(function () { 'use strict'; const lists = []; return lists.map(() => PLACE_TAGS); })(); window.MangaTopics = (function () { return PLACE_TAGS; })();"))
    page = broken.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('소재 도우미')", timeout=10000)
    toast = page.inner_text("#toast")
    ok("초기화 오류" not in toast and page.locator("#idea-helper").is_hidden() and page.locator("#quick-make").is_visible(), f"the editor starts; only the helper is hidden: {toast}")
    page.click("#writer > summary")
    ok(page.locator("#story-idea").is_visible() and page.locator("#idea-helper").is_hidden(), "the writer still works without the helper")
    ok(errors and all("PLACE_TAGS" in e for e in errors), f"the only page error is the material file's own: {errors}")
    broken.close()


def run_fix(browser, url, mocks):
    """V6.13: ✦ AI로 고치기. The story AI is told what the user wants for ONE panel, sees its prompt (and its picture,
    if allowed), and sets the panel's composition and prompt again; the panel is drawn again; one undo brings back
    both the old settings and the old picture."""
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    cut = lambda s, i: s["pages"][i[0]][i[1]]
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("#cut-fix")
    ok(page.locator("#keys-dialog[open]").count() == 1 and not page.locator("#fix-dialog[open]").count(), "without a story AI key the button asks for the key first")
    page.fill("#gemini-key", GEMINI_KEY)
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#keys-form button[type=submit]")
    page.wait_for_selector("#keys-dialog", state="hidden")

    # ---- no picture yet: a request is needed; settings only when "draw again" is off ----
    page.locator("#cast-list .cast-item").nth(2).locator("[data-cast-field='look']").fill("old silver digital camera")  # any edit: the project is saved
    before = cut(state_now(page), (0, 1))
    page.click("#cut-fix")
    page.wait_for_selector("#fix-dialog[open]")
    ok(page.inner_text("#fix-title") == "1-2 컷 AI로 고치기" and page.is_disabled("#fix-picture") and not page.is_checked("#fix-picture") and page.is_checked("#fix-redraw"),
       "the dialog names the panel; a panel without a picture has nothing to show; drawing again is on")
    page.click("#fix-go")
    ok("적어 줘" in page.inner_text("#fix-status") and page.locator("#fix-dialog[open]").count() == 1 and not mocks.fix_requests, "with neither a request nor a picture nothing is sent")
    page.fill("#fix-request", "가리키는 쪽만 상반신으로")
    page.click("[data-fix-chip='더 가까이서 크게']")
    page.click("[data-fix-chip='더 가까이서 크게']")
    ok(page.input_value("#fix-request") == "가리키는 쪽만 상반신으로, 더 가까이서 크게", "a quick request is added to what was typed, once")
    page.uncheck("#fix-redraw")
    drawn = len(mocks.novelai)
    page.click("#fix-go")
    wait_idle(page)
    sent = mocks.fix_requests[-1]
    ok(len(mocks.fix_requests) == 1 and not sent["pictures"] and '"""가리키는 쪽만 상반신으로, 더 가까이서 크게"""' in sent["prompt"] and "No picture is attached" in sent["prompt"]
       and "민우가 오래된 카메라를 건넨다." in sent["prompt"] and "boy, short white hair, blue eyes" in sent["prompt"] and "이거, 받아." in sent["prompt"]
       and "the panel before (same scene): 비가 멎은 옥상" in sent["prompt"] and "rooftop, after rain, sunset, orange sky" in sent["prompt"] and "민우 only:" in sent["prompt"],
       "the AI gets the request, the panel, its dialogue, its neighbours, the scene, the cast and what is sent now; no picture")
    s = state_now(page)
    after = cut(s, (0, 1))
    ok([after["camera"], after["composition"], after["common"], after["mood"]] == ["upper body", "centered", "sign", "calm"],
       f"the scene fields are the answer's; a gesture the actor carries is not also said for the whole picture: {after['common']}")
    ok([(a["id"], a["tags"], a["side"], a["states"]) for a in after["actors"]] == [(1, "smile, pointing, looking at viewer", "auto", [{"slot": "posture", "tags": "standing"}])],
       f"who is in the frame, what they do and where they stand is the answer's; only a state of the moment can be set: {after['actors']}")
    ok(after["summary"] == before["summary"] and after["texts"] == before["texts"] and after["aspect"] == before["aspect"] and after["scene"] == before["scene"] and after["uid"] == before["uid"]
       and s["layouts"] == state(page)["layouts"], "the story, the lettering, the shape and the scene stay as they were")
    labels = [c["label"] for c in after["fix"]["changes"]]
    ok(after["fix"]["request"].startswith("가리키는 쪽만") and not after["fix"]["drawn"] and not after["fix"]["sawPicture"] and "카메라" in labels and "민우 · 표정·동작" in labels
       and "민우 · 자세 (이 컷의 상태)" in labels and "하람 · 이 컷 그림에서 뺌" in labels and "민우 · 서는 쪽" in labels, f"what was asked and what changed is kept with the panel: {labels}")
    ok(len(mocks.novelai) == drawn and not after.get("image") and not s["settings"]["fixRedraw"], "with drawing again off nothing is drawn, and the choice is remembered")
    strip = page.inner_text("#fix-result")
    ok(page.locator("#fix-result").is_visible() and "1-2 컷을 고쳤어" in strip and "아직 다시 안 그렸어" in strip and "민우 쪽으로 옮기고" in strip and "바꾼 것 8개" in strip and page.locator("[data-fix-undo]").count() == 1,
       f"the result is shown above the page with the AI's note and a way back: {strip}")
    page.click("#fix-result summary")
    ok("medium shot" in page.inner_text("#fix-result .fix-changes") and "upper body" in page.inner_text("#fix-result .fix-changes"), "the list shows before and after")
    page.click("#open-debug")
    page.wait_for_selector("#debug-dialog[open]")
    record = page.inner_text("[data-debug='fix']")
    ok("요청: 가리키는 쪽만 상반신으로" in record and "그림 없이 고침" in record and "upper body" in record and "{{standing}}" in page.locator("[data-debug-text='character']").first.inner_text(),
       "the inspector keeps the record, and the prompt it shows is the fixed one")
    page.click("#close-debug")
    page.click("#page-svg .panel-group[data-cut='0']")
    ok(page.locator("#fix-result").is_hidden(), "the result belongs to its panel: another panel does not show it")
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("[data-fix-undo]")
    s = state_now(page)
    ok(cut(s, (0, 1)) == before and page.locator("#fix-result").is_hidden() and "되돌렸어" in page.inner_text("#toast"), "the way back restores the panel exactly, and the result goes away")

    # ---- with a picture: the picture is shown, the panel is drawn again, one undo brings back settings and picture ----
    page.click("#cut-redraw")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('컷을 그렸어')", timeout=30000)
    wait_idle(page)
    s = state_now(page)
    before = cut(s, (0, 1))
    page.click("#fix-open")
    page.wait_for_selector("#fix-dialog[open]")
    ok(not page.is_disabled("#fix-picture") and page.is_checked("#fix-picture") and "Gemini로 전송돼" in page.inner_text("#fix-picture-label") and not page.is_checked("#fix-redraw") and page.input_value("#fix-request") == "",
       "a drawn panel offers to show its picture, saying where it goes; the request box starts empty after a finished fix")
    page.check("#fix-redraw")
    drawn = len(mocks.novelai)
    page.click("#fix-go")
    wait_idle(page)
    sent = mocks.fix_requests[-1]
    ok(len(sent["pictures"]) == 1 and sent["pictures"][0]["mime_type"] == "image/jpeg" and len(sent["pictures"][0]["data"]) > 500 and "The user gave no instruction" in sent["prompt"]
       and "The panel's current picture is attached" in sent["prompt"], "with the picture shown an empty request is fine: the AI is told to look")
    s = state_now(page)
    after = cut(s, (0, 1))
    request = mocks.novelai[-1]
    ok(len(mocks.novelai) == drawn + 1 and after["image"]["image"] != before["image"]["image"] and after["fix"]["drawn"] and after["fix"]["sawPicture"]
       and "upper body" in request["input"] and "{{standing}}" in request["parameters"]["v4_prompt"]["caption"]["char_captions"][0]["char_caption"] and len(request["parameters"]["v4_prompt"]["caption"]["char_captions"]) == 1,
       "the panel is drawn again once, from the fixed settings")
    ok("고치고 (설정) 다시 그렸어" in page.inner_text("#toast") and "아직 다시 안 그렸어" not in page.inner_text("#fix-result"), f"the screen says it was fixed and drawn: {page.inner_text('#toast')}")
    page.click("#undo")
    s = state_now(page)
    ok(cut(s, (0, 1)) == before, "one undo brings back the old settings and the old picture together")
    page.click("#redo")
    ok(cut(state_now(page), (0, 1))["camera"] == "upper body", "and redo applies the fix again")
    page.click("#undo")

    # ---- what the answer may and may not do ----
    page.click("#page-svg .panel-group[data-cut='5']")  # the last panel of page 1 shows only the camera (a prop)
    mocks.fix_answers.append({"note": "하람이 화면을 보는 걸로 바꿨어.", "camera": "close-up", "composition": "", "interaction": "", "mood": "", "setting": "", "common": "",
                              "actors": [{"id": 2, "expression": "surprised", "action": "", "tags": "looking down", "states": [], "side": "right"}, {"id": 2, "expression": "x", "action": "", "tags": "", "states": [], "side": "auto"},
                                         {"id": 99, "expression": "smile", "action": "", "tags": "", "states": [], "side": "auto"}, {"id": 3, "expression": "", "action": "", "tags": "close-up", "states": [], "side": "auto"}],
                              "advice": "두 인물의 고정 외형이 비슷해. 하람 쪽에 다른 점을 하나 넣어 줘."})
    page.click("#cut-fix")
    page.fill("#fix-request", "하람도 나오게")
    page.uncheck("#fix-redraw")
    page.click("#fix-go")
    wait_idle(page)
    after = cut(state_now(page), (0, 5))
    ok([(a["id"], a["tags"], a["side"], a["states"]) for a in after["actors"]] == [(2, "surprised, looking down", "right", []), (3, "close-up", "auto", [])],
       f"an unknown id and a repeated one are dropped; someone brought into the frame has no state of the moment the answer did not give: {after['actors']}")
    ok("직접 고칠 것" in page.inner_text("#fix-result") and "다른 점을 하나" in page.inner_text("#fix-result .fix-advice"), "what the user has to change by hand is shown")
    page.click("[data-fix-undo]")
    mocks.fix_answers.append({"note": "", "camera": "", "composition": "", "interaction": "", "mood": "", "setting": "", "common": "", "actors": [], "advice": ""})
    before = cut(state_now(page), (0, 5))
    page.click("#cut-fix")
    page.fill("#fix-request", "뭔가 이상해")
    page.click("#fix-go")
    wait_idle(page)
    ok("빈 답" in page.inner_text("#toast") and cut(state_now(page), (0, 5)) == before and page.locator("#fix-result").is_hidden(), "an empty answer changes nothing and says so")
    page.click("#cut-fix")
    ok(page.input_value("#fix-request") == "뭔가 이상해", "what was typed is still there to try again")
    page.click("#close-fix")
    same = {k: before[k] for k in ["camera", "composition", "interaction", "mood", "setting", "common"]}
    mocks.fix_answers.append({"note": "지금 설정이 맞아.", **same, "actors": [{"id": 3, "expression": "", "action": "", "tags": before["actors"][0]["tags"], "states": [], "side": "auto"}], "advice": ""})
    undo_off = page.is_disabled("#undo")
    page.click("#cut-fix")
    page.click("#fix-go")
    wait_idle(page)
    ok("바꿀 게 없다고" in page.inner_text("#toast") and "지금 설정이 맞아." in page.inner_text("#toast") and cut(state_now(page), (0, 5)) == before and page.is_disabled("#undo") == undo_off,
       "an answer that changes nothing leaves no undo step")
    # ---- V6.14: on request the fix also changes what is written, and adds a panel beside the panel ----
    def unchanged(panel):
        """The answer of an AI that leaves the picture settings as they are."""
        return {"note": "", "summary": panel["summary"], **{k: panel[k] for k in ["camera", "composition", "interaction", "mood", "setting", "common"]},
                "actors": [{"id": a["id"], "expression": "", "action": "", "tags": a["tags"], "states": [x for x in a["states"] if x["slot"] in ("held", "face", "posture")], "side": a["side"]} for a in panel["actors"]],
                "lines": [], "add": [], "advice": ""}
    page.click("#page-svg .panel-group[data-cut='1']")
    before = cut(state_now(page), (0, 1))
    said = next(x for x in before["texts"] if x["kind"] == "speech")
    mocks.fix_answers.append({**unchanged(before), "note": "언제 어디인지 나레이션을 넣고 하람의 속마음을 붙였어.",
                              "lines": [{"speaker": 0, "text": "그날 저녁, 옥상", "tone": "narration"}, {"speaker": 1, "text": "이거, 받아.", "tone": "speech"}, {"speaker": 2, "text": "갑자기 왜…?", "tone": "thought"}]})
    drawn = len(mocks.novelai)
    page.click("#cut-fix")
    page.click("[data-fix-chip='상황을 알려 주는 나레이션 넣기']")
    page.check("#fix-redraw")
    page.click("#fix-go")
    wait_idle(page)
    sent = mocks.fix_requests[-1]["prompt"]
    after = cut(state_now(page), (0, 1))
    talk = [(x["kind"], x["speaker"], x["text"].replace("\n", " ")) for x in after["texts"] if x["kind"] not in ("sfx", "symbol")]
    ok('"""상황을 알려 주는 나레이션 넣기"""' in sent and 'lines now (dialogue, thoughts and narration; lettered by the editor afterwards, never drawn): [{"speaker":1,"text":"이거, 받아.","tone":"speech"}]' in sent,
       "the AI is shown the lines as they are, with who says them and how")
    ok(talk == [("narration", 0, "그날 저녁, 옥상"), ("speech", 1, "이거, 받아."), ("thought", 2, "갑자기 왜…?")] and all(x["placed"] for x in after["texts"]), f"the panel is lettered with the new lines, each placed: {talk}")
    kept = next(x for x in after["texts"] if x["kind"] == "speech")
    ok(kept["id"] == said["id"] and [x for x in after["texts"] if x["kind"] in ("sfx", "symbol")] == [x for x in before["texts"] if x["kind"] in ("sfx", "symbol")], "a line that stays keeps its balloon; sound effects are not touched")
    ok(len(mocks.novelai) == drawn and after["image"] == before["image"] and after["fix"]["drawn"] and "글을 고쳤어. 그림은 그대로야" in page.inner_text("#toast")
       and [c["label"] for c in after["fix"]["changes"]] == ["대사·나레이션"] and "아직 다시 안 그렸어" not in page.inner_text("#fix-result"),
       f"only the words changed, so nothing is drawn again: {page.inner_text('#toast')}")
    ok("[나레이션] 그날 저녁, 옥상" in page.inner_text("#fix-result .fix-changes") or page.locator("#fix-result summary").count() == 1, "the result lists the lines before and after")
    page.click("[data-fix-undo]")
    ok(cut(state_now(page), (0, 1)) == before, "and it can be taken back")
    mocks.fix_answers.append({**unchanged(before), "note": "카메라를 건네는 손을 클로즈업으로 한 컷 더 넣었어.", "lines": [{"speaker": 1, "text": "이거, 받아.", "tone": "speech"}],
                              "add": [{"where": "after", "summary": "카메라를 쥔 손 클로즈업", "camera": "close-up", "composition": "centered", "interaction": "", "mood": "", "setting": "", "common": "",
                                       "actors": [{"id": 3, "expression": "", "action": "", "tags": "in hands", "states": [], "side": "auto"}], "lines": [{"speaker": 0, "text": "낡은 카메라였다.", "tone": "narration"}]}]})
    pages_before = state_now(page)
    drawn = len(mocks.novelai)
    page.click("#cut-fix")
    page.click("[data-fix-chip='이 컷 뒤에 클로즈업 컷 추가']")
    page.click("#fix-go")
    wait_idle(page)
    s = state_now(page)
    new = s["pages"][0][2]
    ok(len(s["pages"][0]) == 7 and new["summary"] == "카메라를 쥔 손 클로즈업" and new["camera"] == "close-up" and new["scene"] == before["scene"] and [a["id"] for a in new["actors"]] == [3]
       and [(x["kind"], x["text"].replace("\n", " "), x["placed"]) for x in new["texts"]] == [("narration", "낡은 카메라였다.", True)] and s["pages"][0][1]["uid"] == before["uid"] and s["pages"][0][3]["uid"] == pages_before["pages"][0][2]["uid"],
       f"the new panel sits right after the fixed one, in its scene, with its own line: {new['summary']} / {new['camera']} / {new['scene']} / {new['actors']} / {[(x['kind'], x['text'], x['placed']) for x in new['texts']]} / {len(s['pages'][0])}")
    ok(page.locator("#page-svg .panel-group").count() == 7 and len(s["layouts"][0]["rects"]) == 7 and page.inner_text("#selected-title") == "1-2 컷", "the page is laid out again for seven panels and the fixed panel stays selected")
    request = mocks.novelai[-1]
    ok(len(mocks.novelai) == drawn + 1 and new["image"] and "close-up" in request["input"] and s["pages"][0][1]["image"] == before["image"] and "컷 1개 추가" in page.inner_text("#toast"),
       f"only the new panel is drawn; the fixed panel keeps its picture: {page.inner_text('#toast')}")
    ok("컷 추가 · 이 컷 뒤" in [c["label"] for c in s["pages"][0][1]["fix"]["changes"]], "the added panel is in the list of changes")
    page.click("[data-fix-undo]")
    s = state_now(page)
    ok(len(s["pages"][0]) == 6 and s["layouts"] == pages_before["layouts"] and cut(s, (0, 1)) == before, "one step back removes the panel and restores the layout")

    # ---- the record stays with the project ----
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("#cut-fix")
    page.fill("#fix-request", "민우만 크게")
    page.uncheck("#fix-redraw")
    page.click("#fix-go")
    wait_idle(page)
    settle(page)
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.click("#page-svg .panel-group[data-cut='1']")
    kept = cut(state_now(page), (0, 1))
    ok(kept["camera"] == "upper body" and kept["fix"]["request"] == "민우만 크게" and len(kept["fix"]["changes"]) == 8 and page.locator("#fix-result").is_hidden(), "after a reload the fixed panel and its record are still there; the result box is not")
    page.click("#cut-fix")
    page.wait_for_selector("#fix-dialog[open]")
    ok("지난번에 고친 것" in page.inner_text("#fix-last") and "민우만 크게" in page.inner_text("#fix-last") and not page.is_checked("#fix-redraw"), "the dialog shows what was done last time, and remembers the switches")
    page.click("#close-fix")
    ok(not errors, f"no page errors: {errors}")
    context.close()

    # ---- on a phone, with Grok ----
    phone = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    mocks.attach(phone)
    page = phone.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.wait_for_selector("#quick-make")
    page.tap("#api-settings")
    page.fill("#grok-key", GROK_KEY)
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#keys-form button[type=submit]")
    page.tap("#pane-nav [data-pane='page']")
    page.wait_for_selector("#page-svg polygon.panel-frame")
    box = page.locator("#page-svg .panel-group[data-cut='1'] polygon.panel-frame").bounding_box()
    page.touchscreen.tap(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    bar = page.locator("#cut-bar").bounding_box()
    buttons = page.evaluate("""() => [...document.querySelectorAll('#cut-bar button')].filter(e => !e.hidden).map(e => { const r = e.getBoundingClientRect(); return [e.id, Math.round(r.left), Math.round(r.right), Math.round(r.height), e.scrollWidth > e.clientWidth + 1]; })""")
    ok([b[0] for b in buttons] == ["cut-redraw", "cut-fix", "cut-sfx", "cut-pick", "cut-open"] and all(b[1] >= bar["x"] and b[2] <= bar["x"] + bar["width"] + 1 and b[3] >= 38 and not b[4] for b in buttons)
       and page.locator("#cut-bar-label").bounding_box()["width"] > 30, f"the bar holds draw, fix, effects, pick and settings, finger sized, inside the screen: {buttons}")
    page.tap("#cut-redraw")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('컷을 그렸어')", timeout=30000)
    wait_idle(page)
    page.tap("#cut-fix")
    page.wait_for_selector("#fix-dialog[open]")
    dialog = page.locator("#fix-dialog").bounding_box()
    ok(dialog["x"] >= 0 and dialog["x"] + dialog["width"] <= 390 and page.evaluate("document.querySelector('#fix-dialog').scrollWidth <= document.querySelector('#fix-dialog').clientWidth + 1")
       and "Grok으로 전송돼" in page.inner_text("#fix-picture-label"), f"the dialog fits a phone: {dialog}")
    page.screenshot(path=str(SHOTS / "phone_fix_dialog.png"))
    page.fill("#fix-request", "더 가까이")
    asked = len(mocks.fix_requests)
    page.tap("#fix-go")
    wait_idle(page)
    sent = mocks.fix_requests[-1]
    ok(len(mocks.fix_requests) == asked + 1 and len(sent["pictures"]) == 1 and sent["pictures"][0].startswith("data:image/jpeg;base64,") and '"""더 가까이"""' in sent["prompt"], "Grok gets the request and the picture")
    after = state_now(page)["pages"][0][1]
    ok(after["camera"] == "upper body" and after["fix"]["drawn"] and page.locator("#fix-result").is_visible()
       and page.evaluate("document.documentElement.scrollWidth <= innerWidth") and page.locator("[data-fix-undo]").bounding_box()["height"] >= 38, "the panel is fixed and drawn; the result fits the phone")
    page.screenshot(path=str(SHOTS / "phone_fix_result.png"))
    page.tap("[data-fix-undo]")
    ok(state_now(page)["pages"][0][1]["camera"] == "medium shot", "and the way back works with a finger")
    ok(not errors, f"no page errors on the phone: {errors}")
    phone.close()


def run_v614(browser, url, mocks):
    """V6.14: sound effects only on request (all at once, one panel again, more for one panel); several panels
    picked and drawn again together; the prompt shown NovelAI's way, with boxes that can be rewritten; narration
    and thoughts from the planner; light jobs ask Grok to think less."""
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    cut = lambda s, i: s["pages"][i[0]][i[1]]
    effects = lambda p: [(x["kind"], x.get("text") or x.get("symbol")) for x in p["texts"] if x["kind"] in ("sfx", "symbol")]
    shown = lambda sel: page.locator(sel).is_visible()

    # ---- effects need a story AI (or planner words to place by rule) ----
    page.click("#effects-batch")
    ok(page.locator("#keys-dialog[open]").count() == 1, "without a story AI key and without planned words the effects button asks for the key")
    page.fill("#gemini-key", GEMINI_KEY)
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#keys-form button[type=submit]")
    page.wait_for_selector("#keys-dialog", state="hidden")

    # ---- ☑ 여러 컷: tick panels of the page, draw them again together ----
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("#cut-pick")
    ok(page.inner_text("#cut-bar-label") == "1컷 고름" and not shown("#cut-fix") and not shown("#cut-sfx") and shown("#pick-all") and shown("#pick-done") and page.locator(".pick-mark[data-picked='true']").count() == 1
       and page.locator(".pick-mark").count() == 6, "picking starts with the selected panel ticked; the bar shows only what picking needs")
    page.click("#page-svg .panel-group[data-cut='3']")
    page.click("#page-svg .panel-group[data-cut='4']")
    page.click("#page-svg .panel-group[data-cut='4']")
    ok(page.inner_text("#cut-bar-label") == "2컷 고름" and page.inner_text("#cut-redraw") == "↻ 고른 컷 다시 그리기 (2)" and page.locator(".pick-mark[data-picked='true']").count() == 2, "a click ticks a panel, another click unticks it")
    page.click("#pick-all")
    ok(page.inner_text("#cut-bar-label") == "6컷 고름" and page.inner_text("#pick-all") == "전부 풀기", "the whole page can be ticked at once")
    page.click("#pick-all")
    drawn = len(mocks.novelai)
    page.click("#cut-redraw")
    ok(page.inner_text("#cut-bar-label") == "컷을 눌러서 골라" and "골라 줘" in page.inner_text("#toast") and len(mocks.novelai) == drawn, "with nothing ticked nothing is drawn")
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("#page-svg .panel-group[data-cut='3']")
    page.screenshot(path=str(SHOTS / "v614_pick.png"))
    page.click("#cut-redraw")
    page.wait_for_function("document.querySelector('#batch-status').textContent.includes('2/2컷을 그렸어')", timeout=60000)
    wait_idle(page)
    s = state_now(page)
    ok(len(mocks.novelai) == drawn + 2 and [bool(p.get("image")) for p in s["pages"][0]] == [False, True, False, True, False, False] and shown("#cut-fix") and not shown("#pick-done") and not page.locator(".pick-mark").count(),
       "the ticked panels are drawn one after another, the others are left alone, and picking ends")
    first = cut(s, (0, 1))["image"]["image"]
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("#cut-pick")
    page.click("#page-svg .panel-group[data-cut='3']")
    page.click("#cut-redraw")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('2/2컷을 그렸어')", timeout=60000)
    wait_idle(page)
    s2 = state_now(page)
    ok(len(mocks.novelai) == drawn + 4 and cut(s2, (0, 1))["image"]["image"] != first and "↶ 되돌리기 한 번" in page.inner_text("#batch-status"), "panels that have a picture are drawn again without a question")
    page.click("#undo")
    ok(cut(state_now(page), (0, 1))["image"]["image"] == first and cut(state_now(page), (0, 3))["image"]["image"] == cut(s, (0, 3))["image"]["image"], "one undo brings back all the pictures of the batch")
    page.click("#cut-pick")
    page.click("#pick-done")
    ok(shown("#cut-fix") and not page.locator(".pick-mark").count(), "picking can be left without drawing")

    # ---- ♪ 효과음: one panel again, more for one panel, the page ----
    mocks.effect_requests.clear()
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("#cut-sfx")
    ok(shown("#sfx-menu") and page.inner_text("#sfx-cut-redo") == "1-2 컷 효과음 다시 넣기" and page.inner_text("#sfx-cut-more") == "1-2 컷에 효과음 더 넣기" and page.inner_text("#sfx-page") == "1쪽 전부", "the effects menu names the panel and the page")
    other = cut(state_now(page), (0, 3))["texts"]
    page.click("#sfx-cut-redo")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('그림에 맞춰 넣었어')", timeout=30000)
    wait_idle(page)
    s = state_now(page)
    seen = mocks.effect_requests[-1]
    ok(len(mocks.effect_requests) == 1 and seen["panels"] == [2] and len(seen["pictures"]) == 1 and "ADD MORE" not in seen["prompt"] and effects(cut(s, (0, 1))) == [("sfx", "쾅"), ("symbol", "shake")]
       and cut(s, (0, 3))["texts"] == other and "1-2 컷에 효과음 1개와 효과 1개를 그림에 맞춰 넣었어" in page.inner_text("#toast") and not shown("#sfx-menu"),
       f"one panel's picture goes out and only that panel gets effects: {page.inner_text('#toast')}")
    page.click("#cut-sfx")
    page.click("#sfx-cut-more")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('더 넣었어')", timeout=30000)
    wait_idle(page)
    s = state_now(page)
    seen = mocks.effect_requests[-1]
    ok("ADD MORE" in seen["prompt"] and '"text":"쾅"' in seen["prompt"] and '"kind":"mark shake"' in seen["prompt"] and effects(cut(s, (0, 1))) == [("sfx", "쾅"), ("symbol", "shake"), ("symbol", "shake")]
       and "효과음 0개와 효과 1개를 그림에 맞춰 더 넣었어" in page.inner_text("#toast"), f"more: what is there stays and is shown to the AI; a word that is already there is not lettered twice: {effects(cut(s, (0, 1)))}")
    page.click("#page-svg .panel-group[data-cut='0']")
    page.click("#cut-sfx")
    page.click("#sfx-cut-redo")
    ok("아직 그림이 없어" in page.inner_text("#toast") and len(mocks.effect_requests) == 2, "a panel without a picture has nothing to look at")
    page.click("#cut-sfx")
    page.click("#sfx-page")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('효과음 2개와 효과 2개')", timeout=30000)
    wait_idle(page)
    ok(mocks.effect_requests[-1]["panels"] == [2, 4] and effects(cut(state_now(page), (0, 1))) == [("sfx", "쾅"), ("symbol", "shake")], "the page: every drawn panel, and what an AI lettered before is replaced")
    drawn = len(mocks.novelai)
    page.click("#generate-all")
    page.wait_for_function("document.querySelector('#batch-status').textContent.includes('6/6컷을 그렸어')", timeout=90000)
    wait_idle(page)
    ok(len(mocks.effect_requests) == 3 and "효과음" not in page.inner_text("#batch-status"), "drawing the empty panels does not add effects by itself any more")
    page.click("#effects-batch")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('효과음 8개와 효과 8개')", timeout=30000)
    wait_idle(page)
    ok(len(mocks.effect_requests) == 5 and mocks.effect_requests[-2]["panels"] == [1, 2, 3, 4, 5, 6] and mocks.effect_requests[-1]["panels"] == [1, 2], "the big button letters every page at once, on request")

    # ---- 기본으로 보기: the prompt NovelAI's way, with boxes that can be rewritten ----
    page.click("#page-tabs [data-page='0']")
    page.click("#page-svg .panel-group[data-cut='1']")
    ok(shown("#prompt-split") and not shown("#prompt-simple") and page.get_attribute("#view-split", "aria-pressed") == "true", "the editor starts in the split view")
    page.click("#view-simple")
    boxes = page.locator("[data-simple-character]")
    auto_scene, auto_first = page.input_value("#simple-scene"), boxes.nth(0).input_value()
    ok(not shown("#prompt-split") and shown("#prompt-simple") and "medium shot" in auto_scene and "rooftop" in auto_scene and boxes.count() == 2 and "short white hair" in auto_first and "{{offering camera}}" in auto_first
       and "short black hair" in boxes.nth(1).input_value() and not page.locator("#prompt-simple .custom-mark:visible").count(), f"one box for the whole picture and one per character, holding what is sent: {auto_first}")
    boxes.nth(0).fill("boy, white hair, giving a camera")
    page.fill("#simple-scene", "my base, 2boys, rooftop")
    page.click("#selected-title")
    s = state_now(page)
    ok(cut(s, (0, 1))["custom"] == {"scene": "my base, 2boys, rooftop", "characters": {"1": "boy, white hair, giving a camera"}} and page.locator("#prompt-simple .custom-mark:visible").count() == 2
       and shown("#simple-scene-reset") and page.locator("[data-simple-reset]").count() == 1 and cut(s, (0, 1))["camera"] == "medium shot", "rewritten boxes are kept with the panel and marked; the fields stay as they were")
    page.click("#open-debug")
    page.wait_for_selector("#debug-dialog[open]")
    ok(page.locator("[data-debug-text='scene']").inner_text().startswith("my base, 2boys, rooftop") and page.locator("[data-debug-text='character']").first.inner_text() == "boy, white hair, giving a camera"
       and "short black hair" in page.locator("[data-debug-text='character']").nth(1).inner_text() and "직접 고친 칸(기본 프롬프트, 민우)" in page.inner_text("[data-debug='custom']"), "the inspector shows the rewritten text and says so")
    page.click("#close-debug")
    page.click("#cut-redraw")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('컷을 다시 그렸어')", timeout=30000)
    wait_idle(page)
    sent = mocks.novelai[-1]
    captions = [c["char_caption"] for c in sent["parameters"]["v4_prompt"]["caption"]["char_captions"]]
    ok(sent["input"].startswith("my base, 2boys, rooftop, ") and "medium shot" not in sent["input"] and captions[0] == "boy, white hair, giving a camera" and "short black hair" in captions[1], f"NovelAI gets the rewritten boxes as written: {sent['input'][:60]}")
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.click("#page-svg .panel-group[data-cut='1']")
    ok(shown("#prompt-simple") and page.input_value("#simple-scene") == "my base, 2boys, rooftop" and page.locator("[data-simple-character]").nth(0).input_value() == "boy, white hair, giving a camera", "the view and the rewritten boxes are still there after a reload")
    page.click("#page-svg .panel-group[data-cut='2']")
    ok("my base" not in page.input_value("#simple-scene") and not page.locator("#prompt-simple .custom-mark:visible").count(), "another panel shows its own automatic prompt")
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("#simple-scene-reset")
    ok(page.input_value("#simple-scene") == auto_scene and not shown("#simple-scene-reset") and cut(state_now(page), (0, 1))["custom"] == {"characters": {"1": "boy, white hair, giving a camera"}}, "↺ gives a box back to the automatic text")
    page.locator("[data-simple-character]").nth(0).fill("")
    page.click("#selected-title")
    ok("custom" not in cut(state_now(page), (0, 1)) and page.locator("[data-simple-character]").nth(0).input_value() == auto_first and not page.locator("#prompt-simple .custom-mark:visible").count(), "an emptied box goes back to automatic too")
    page.click("#view-split")
    ok(shown("#prompt-split") and page.evaluate("localStorage.getItem('manga-studio:prompt-view')") == "split", "and back to the split view")

    # ---- the planner is told how much narration and thought to write ----
    ok(page.input_value("#narration") == "normal" and page.input_value("#effort") == "low", "narration is normal and light jobs are quick at first")
    page.select_option("#narration", "more")
    page.fill("#story", "민우가 하람에게 카메라를 건넨다.")
    page.fill("#page-count", "1")
    page.click("#ai-plan")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('컷 나누기와 배치가 끝났어')", timeout=30000)
    plan = [g for g in mocks.gemini if g["body"] and "<story>" in g["body"]][-1]["body"]
    ok("in about every second panel" in plan and "The first panel of every scene gets one that says where and when" in plan and state_now(page)["settings"]["narration"] == "more", "the amount chosen reaches the planning prompt and is kept")

    # ---- light jobs on Grok think less ----
    page.click("#api-settings")
    page.fill("#grok-key", GROK_KEY)
    page.select_option("#planner-choice", "grok")
    page.click("#keys-form button[type=submit]")
    page.wait_for_selector("#keys-dialog", state="hidden")
    page.click("#page-svg .panel-group[data-cut='0']")
    page.click("#cut-redraw")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('컷을 그렸어')", timeout=30000)
    wait_idle(page)
    mocks.grok.clear()
    page.click("#cut-sfx")
    page.click("#sfx-cut-redo")
    wait_idle(page)
    asked = [g for g in mocks.grok if g["body"] and "sound-effect artist" in g["text"]]
    ok(len(asked) == 1 and asked[0]["body"].get("reasoning_effort") == "low" and "deferred" not in asked[0]["body"], f"effects: Grok is asked to think little, on an open connection: {[(g['url'][-30:], (g['body'] or {}).get('reasoning_effort')) for g in mocks.grok]}")
    page.click("#cut-fix")
    page.fill("#fix-request", "더 가까이")
    page.uncheck("#fix-picture")
    page.uncheck("#fix-redraw")
    page.click("#fix-go")
    wait_idle(page)
    asked = [g for g in mocks.grok if g["body"] and "fixing ONE manga panel" in g["text"]]
    ok(len(asked) == 1 and asked[0]["body"].get("reasoning_effort") == "low" and "deferred" not in asked[0]["body"], "fixing a panel: the same")
    page.select_option("#effort", "high")
    page.click("#cut-fix")
    page.fill("#fix-request", "더 멀리")
    page.click("#fix-go")
    wait_idle(page)
    asked = [g for g in mocks.grok if g["body"] and "fixing ONE manga panel" in g["text"]]
    ok(asked[-1]["body"].get("reasoning_effort") == "high" and asked[-1]["body"].get("deferred") is True and state_now(page)["settings"]["effort"] == "high", "‘꼼꼼하게’ thinks long and is handed over, like planning")
    ok(not errors, f"no page errors: {errors}")
    context.close()

    # ---- on a phone ----
    phone = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    mocks.attach(phone)
    page = phone.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.wait_for_selector("#quick-make")
    ok(page.locator("#narration").bounding_box()["height"] >= 38 and page.locator("#effort").bounding_box()["height"] >= 38, "the two new settings are finger sized")
    page.tap("#pane-nav [data-pane='page']")
    page.wait_for_selector("#page-svg polygon.panel-frame")
    tap_cut = lambda n: (lambda b: page.touchscreen.tap(b["x"] + b["width"] / 2, b["y"] + b["height"] / 2))(page.locator(f"#page-svg .panel-group[data-cut='{n}'] polygon.panel-frame").bounding_box())
    tap_cut(1)
    page.tap("#cut-sfx")
    menu, bar = page.locator("#sfx-menu").bounding_box(), page.locator("#cut-bar").bounding_box()
    ok(menu["y"] >= 0 and menu["y"] + menu["height"] <= bar["y"] + 12 and menu["x"] >= 0 and menu["x"] + menu["width"] <= 390
       and all(b["height"] >= 38 for b in [page.locator(f"#{i}").bounding_box() for i in ["sfx-cut-redo", "sfx-cut-more", "sfx-page", "sfx-all"]]), f"the effects menu opens above the bar, inside the screen: {menu}")
    page.screenshot(path=str(SHOTS / "phone_v614_sfx_menu.png"))
    page.tap("#cut-bar-label")
    ok(not page.locator("#sfx-menu").is_visible(), "a tap elsewhere closes the menu")
    page.tap("#cut-pick")
    tap_cut(2)
    buttons = page.evaluate("""() => [...document.querySelectorAll('#cut-bar button')].filter(e => !e.hidden).map(e => { const r = e.getBoundingClientRect(); return [e.id, Math.round(r.left), Math.round(r.right), Math.round(r.height)]; })""")
    ok(page.inner_text("#cut-bar-label") == "2컷 고름" and [b[0] for b in buttons] == ["cut-redraw", "pick-fix", "pick-all", "pick-done"] and all(b[1] >= 0 and b[2] <= 390 and b[3] >= 38 for b in buttons)
       and page.locator(".pick-mark[data-picked='true']").count() == 2 and page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"picking with a finger: the bar fits the screen: {buttons}")
    page.screenshot(path=str(SHOTS / "phone_v614_pick.png"))
    page.tap("#pick-done")
    page.tap("#cut-open")
    page.wait_for_selector("#view-simple")
    page.tap("#view-simple")
    box = page.locator("#simple-scene").bounding_box()
    ok(page.locator("#prompt-simple").is_visible() and box["x"] >= 0 and box["x"] + box["width"] <= 390 and page.locator("#view-simple").bounding_box()["height"] >= 36
       and page.evaluate("parseFloat(getComputedStyle(document.querySelector('#simple-scene')).fontSize)") >= 16 and page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "the simple prompt view fits a phone")
    page.screenshot(path=str(SHOTS / "phone_v614_simple.png"))
    ok(not errors, f"no page errors on the phone: {errors}")
    phone.close()


def run_storage(browser, url, mocks):
    """V6.14.1: editing a project full of pictures must not copy the pictures. Before, every undo step and every
    save made another copy of all of them (a phone ran out of memory and reloaded the page), and every redraw of
    the page wrote all of them into the markup. Pictures are now shared between copies, shown by short
    addresses, and saved once, apart from the project record."""
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    cdp = context.new_cdp_session(page)
    cdp.send("Performance.enable")

    def heap():
        cdp.send("HeapProfiler.collectGarbage")
        cdp.send("HeapProfiler.collectGarbage")
        return {m["name"]: m["value"] for m in cdp.send("Performance.getMetrics")["metrics"]}["JSHeapUsedSize"] / 1048576

    page.click("#api-settings")
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#keys-form button[type=submit]")
    page.wait_for_selector("#keys-dialog", state="hidden")
    mocks.detail = True  # pictures as heavy as real ones (about half a megabyte each)
    try:
        page.click("#generate-all")
        page.wait_for_function("document.querySelector('#batch-status').textContent.includes('8/8컷을 그렸어')", timeout=120000)
        wait_idle(page)
    finally:
        mocks.detail = False
    settle(page)
    raw = saved_raw(page)
    marks = [p["image"]["image"] for pg in raw["record"]["pages"] for p in pg]
    megabytes = sum(raw["sizes"]) / 1048576
    ok(len(raw["keys"]) == 8 and megabytes > 3 and all(m.startswith("\u0001blob:") and m[6:] in raw["keys"] for m in marks) and len(set(marks)) == 8 and len(json.dumps(raw["record"])) < 200000,
       f"each picture is saved once, apart from the project; the record holds only a short mark for it: {len(raw['keys'])} pictures, {megabytes:.0f} MB, record {len(json.dumps(raw['record'])) // 1024} KB")
    s = state(page)
    ok(all(p["image"]["image"].startswith("data:image/webp;base64,") and len(p["image"]["image"]) > 300000 for pg in s["pages"] for p in pg), "read back, every picture is whole")

    # ---- on screen: short addresses, not megabytes of markup ----
    page.click("#page-tabs [data-page='0']")
    hrefs = page.evaluate("[...document.querySelectorAll('#page-svg image')].map(e => e.getAttribute('href'))")
    markup = page.evaluate("document.querySelector('#page-svg').innerHTML.length")
    page.click("#page-svg .panel-group[data-cut='1']")
    loaded = page.evaluate("""async () => { const im = document.querySelector('#generated-image'); await im.decode(); return [im.getAttribute('src').slice(0, 5), im.naturalWidth > 0]; }""")
    ok(len(hrefs) == 6 and all(h.startswith("blob:") for h in hrefs) and markup < 200000 and loaded == ["blob:", True], f"the page shows pictures by short addresses ({markup // 1024} KB of markup) and they load: {loaded}")

    # ---- editing does not copy pictures: memory stays where it was ----
    before = heap()
    for i, field in enumerate(["camera", "composition", "mood", "setting", "common", "interaction"] * 2):   # 12 edits = a full undo history
        page.focus(f"[data-panel='{field}']")
        page.keyboard.type(f" t{i}")
    settle(page)
    grown = heap() - before
    ok(grown < megabytes * 2, f"twelve undo steps and their saves do not hold copies of the pictures: memory grew {grown:.1f} MB with {megabytes:.0f} MB of pictures (it used to grow by about twelve times the pictures)")
    again = saved_raw(page)
    ok(again["keys"] == raw["keys"] and [p["image"]["image"] for pg in again["record"]["pages"] for p in pg] == marks and again["record"]["pages"][0][1]["camera"].endswith(" t6"), "a text edit saves the small record only: the saved pictures are the same ones")
    for _ in range(12):
        page.click("#undo")
    ok(page.is_disabled("#undo") and state_now(page)["pages"][0][1]["camera"] == s["pages"][0][1]["camera"] and len(saved_raw(page)["keys"]) == 8, "undo still goes all the way back, pictures in place")

    # ---- a picture that is replaced leaves the storage; undo brings it back ----
    old = s["pages"][0][1]["image"]["image"]
    page.click("#cut-redraw")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('컷을 다시 그렸어')", timeout=30000)
    wait_idle(page)
    settle(page)
    now = saved_raw(page)
    ok(len(now["keys"]) == 8 and len(set(now["keys"]) - set(raw["keys"])) == 1 and state(page)["pages"][0][1]["image"]["image"] != old, "a redrawn panel: its new picture is saved and the old one is removed from the storage")
    page.click("#undo")
    ok(state_now(page)["pages"][0][1]["image"]["image"] == old and len(saved_raw(page)["keys"]) == 8, "undo saves the old picture again")
    shown = page.evaluate("[...document.querySelectorAll('#page-svg image')].map(e => e.getAttribute('href'))")
    page.click("#page-tabs [data-page='1']")
    other = page.evaluate("[...document.querySelectorAll('#page-svg image')].map(e => e.getAttribute('href'))")
    gone = page.evaluate("(urls) => Promise.all(urls.map((u) => fetch(u).then(() => true, () => false)))", shown)
    ok(len(other) == 2 and not set(other) & set(shown) and not any(gone), "leaving a page gives its picture addresses back")
    page.click("#page-tabs [data-page='0']")

    # ---- what waits to be saved is saved when the page goes out of sight ----
    page.click("#page-svg .panel-group[data-cut='1']")
    page.fill("[data-panel='mood']", "quiet evening")
    page.evaluate("() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }")
    page.wait_for_timeout(150)
    ok(state(page)["pages"][0][1]["mood"] == "quiet evening", "an edit is saved at once when the page is hidden (a phone may not give it 0.4 seconds)")
    page.evaluate("() => { delete document.visibilityState; }")

    # ---- the project file still holds everything, and comes back whole ----
    with page.expect_download() as info:
        backup(page)
    file = json.loads(pathlib.Path(info.value.path()).read_text(encoding="utf-8"))
    ok(file["pages"][0][1]["image"]["image"] == old and "\u0001blob" not in json.dumps(file), "the project file has the pictures themselves, no marks")
    page.reload()
    page.wait_for_selector("#page-svg image")
    back = state(page)
    ok(len(page.evaluate("[...document.querySelectorAll('#page-svg image')].map(e => e.getAttribute('href'))")) == 6 and back["pages"][0][1]["image"]["image"] == old and back["pages"][0][1]["mood"] == "quiet evening"
       and "읽지 못해서" not in page.inner_text("#toast"), "after a reload the project and its pictures are there")
    loaded_keys = saved_raw(page)["keys"]
    page.click("#page-svg .panel-group[data-cut='0']")
    page.fill("[data-panel='mood']", "x")
    settle(page)
    ok(state(page)["pages"][0][0]["mood"] == "x" and saved_raw(page)["keys"] == loaded_keys, "pictures read from the storage keep their ids: an edit after a reload does not write them again")

    # ---- a picture whose text is gone: that panel is empty, the rest is fine ----
    victim = saved_raw(page)["record"]["pages"][0][2]["image"]["image"][6:]
    page.evaluate("""(id) => new Promise((res) => { const r = indexedDB.open('manga-tag-studio-v6', 1); r.onsuccess = () => { const tx = r.result.transaction('blobs', 'readwrite'); tx.objectStore('blobs').delete(id); tx.oncomplete = () => { r.result.close(); res(); }; }; })""", victim)
    page.reload()
    page.wait_for_selector("#page-svg image")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('읽지 못해서')", timeout=10000)
    ok("그림 1장을 읽지 못해서" in page.inner_text("#toast") and page.locator("#page-svg image").count() == 5, f"a lost picture is said and its panel left empty; the others show: {page.inner_text('#toast')}")
    ok(not errors, f"no page errors: {errors}")
    context.close()

    # ---- carried over from the storage of V6.14 and earlier (everything in one record) ----
    old_browser = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(old_browser)
    page = old_browser.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    file["title"] = "옛 저장소에서 온 프로젝트"
    page.evaluate("""(project) => new Promise((res, rej) => {
        const del = indexedDB.deleteDatabase('manga-tag-studio-v6');   // as if this version had never run here
        del.onsuccess = del.onblocked = () => { const r = indexedDB.open('manga-tag-studio-v5', 1); r.onupgradeneeded = () => r.result.createObjectStore('projects');
            r.onsuccess = () => { const tx = r.result.transaction('projects', 'readwrite'); tx.objectStore('projects').put(project, 'current'); tx.oncomplete = () => { r.result.close(); res(); }; tx.onerror = () => rej(tx.error); }; }; })""", file)
    page.reload()
    page.wait_for_selector("#page-svg image", timeout=30000)
    settle(page, 1500)
    carried, raw = state(page), saved_raw(page)
    v5 = page.evaluate("""() => new Promise((res) => { const r = indexedDB.open('manga-tag-studio-v5', 1); r.onsuccess = () => { const g = r.result.transaction('projects').objectStore('projects').get('current'); g.onsuccess = () => { r.result.close(); res(g.result.pages[0][1].image.image.length); }; }; })""")
    ok(carried["pages"][0][1]["image"]["image"] == old and len(raw["keys"]) == 8 and page.locator("#page-svg image").count() == 6 and v5 == len(old),
       "a project saved by the earlier version is carried over whole, its pictures split off; the old storage is left as it was")
    ok(not errors, f"no page errors: {errors}")
    old_browser.close()


def run_v615(browser, url, mocks):
    """V6.15: several panels fixed together by the story AI; balloon bodies and colours; the lettering editor on a
    phone (big buttons, small steps, one panel enlarged); a backup that is not cut short; a panel with nobody in it
    gets a reference sheet for its drawing style only."""
    context = browser.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=True)
    mocks.attach(context)
    page = context.new_page()
    errors, dialogs = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    cut = lambda s, i: s["pages"][i[0]][i[1]]
    shown = lambda sel: page.locator(sel).is_visible()
    page.click("#api-settings")
    page.fill("#gemini-key", GEMINI_KEY)
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#keys-form button[type=submit]")
    page.wait_for_selector("#keys-dialog", state="hidden")

    # ---- ✦ 같이 고치기: three ticked panels, one request for all and one of its own ----
    page.locator("#cast-list .cast-item").nth(2).locator("[data-cast-field='look']").fill("old silver digital camera")  # any edit: the project is saved
    before = state_now(page)
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("#cut-pick")
    ok(shown("#pick-fix") and page.inner_text("#pick-fix") == "✦ 같이 고치기 (1)", "while picking, the bar offers to fix the ticked panels together")
    page.click("#page-svg .panel-group[data-cut='2']")
    page.click("#page-svg .panel-group[data-cut='4']")
    page.click("#pick-fix")
    page.wait_for_selector("#fixmany-dialog[open]")
    rows = page.locator("#fixmany-list .fixmany-row")
    ok(page.inner_text("#fixmany-title") == "고른 3컷 같이 고치기" and rows.count() == 3 and [r.inner_text().split()[0] for r in rows.all()] == ["1-2", "1-3", "1-5"] and page.is_disabled("#fixmany-picture")
       and page.inner_text("#fixmany-go") == "✦ 3컷 같이 고치기", "the dialog lists the ticked panels, each with a box of its own")
    page.uncheck("#fixmany-redraw")
    asked = len(mocks.fix_requests)
    page.click("#fixmany-go")
    ok("1-2, 1-3, 1-5 컷은 어떻게 바꿀지 안 적혀 있어" in page.inner_text("#fixmany-status") and len(mocks.fix_requests) == asked and page.locator("#fixmany-dialog[open]").count() == 1, "with nothing asked nothing is sent")
    page.fill("#fixmany-request", "전부 상반신으로")
    page.click("#fixmany-chips [data-fix-chip='표정이 잘 보이게']")
    rows.nth(1).locator("input").fill("손만 크게")
    page.check("#fixmany-redraw")
    drawn = len(mocks.novelai)
    page.click("#fixmany-go")
    wait_idle(page)
    sent = [r["prompt"] for r in mocks.fix_requests[asked:]]
    ok(len(sent) == 3 and all('전부 상반신으로, 표정이 잘 보이게' in t for t in sent) and sum("이 컷만: 손만 크게" in t for t in sent) == 1 and all("No panel can be added" in t or "add" in t for t in sent),
       "each panel is asked about on its own: the request for all, and its own line where one was written")
    s = state_now(page)
    ok([cut(s, (0, i))["camera"] for i in (1, 2, 4)] == ["upper body"] * 3 and [cut(s, (0, i))["camera"] for i in (0, 3, 5)] == [cut(before, (0, i))["camera"] for i in (0, 3, 5)]
       and len(s["pages"][0]) == len(before["pages"][0]), "the three panels are set again, the others are not touched, no panel is added")
    ok(len(mocks.novelai) == drawn + 3 and all(cut(s, (0, i)).get("image") for i in (1, 2, 4)) and all(cut(s, (0, i))["fix"]["drawn"] for i in (1, 2, 4)) and cut(s, (0, 2))["fix"]["request"] == "전부 상반신으로, 표정이 잘 보이게\n이 컷만: 손만 크게",
       "and drawn again, each with its request kept")
    ok("3컷을 고쳤어 (3장 다시 그림)" in page.inner_text("#toast") and not shown("#pick-fix") and shown("#cut-fix") and "같이 고친 3컷 중 하나" in page.inner_text("#fix-result") and "3컷 전부 되돌리기" in page.inner_text("#fix-result"),
       "picking is over; the result above the page says it was one of three and offers to take all three back")
    page.screenshot(path=str(SHOTS / "v615_fix_many.png"))
    page.click("#fix-result [data-fix-undo]")
    s = state_now(page)
    ok([cut(s, (0, i))["camera"] for i in range(6)] == [cut(before, (0, i))["camera"] for i in range(6)] and not any(cut(s, (0, i)).get("image") for i in (1, 2, 4)) and not any("fix" in cut(s, (0, i)) and cut(s, (0, i))["fix"] for i in (1, 2, 4)),
       "one undo brings all three back: settings and pictures")
    # one of them has nothing to change, one fails: the rest is still fixed
    page.click("#page-svg .panel-group[data-cut='0']")
    page.click("#cut-pick")
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("#page-svg .panel-group[data-cut='3']")
    page.click("#pick-fix")
    page.fill("#fixmany-request", "더 가까이")
    page.uncheck("#fixmany-redraw")
    mocks.fix_answers.append({})  # one of the three answers changes nothing
    page.click("#fixmany-go")
    wait_idle(page)
    s = state_now(page)
    ok("2컷을 고쳤어" in page.inner_text("#toast") and "컷은 바꿀 게 없대" in page.inner_text("#toast") and "아직 다시 안 그렸어" in page.inner_text("#toast") and sum(cut(s, (0, i))["camera"] == "upper body" for i in (0, 1, 3)) == 2,
       f"a panel the AI has nothing for is named; the others are fixed: {page.inner_text('#toast')}")
    page.click("#undo")

    # ---- balloon bodies and colours ----
    page.click("#mode-text")
    item = lambda: cut(state_now(page), (0, 1))["texts"][0]
    first_text = cut(before, (0, 1))["texts"][0]
    page.locator(f"#page-svg [data-text='{first_text['id']}']").click()
    page.wait_for_selector("#text-editor:not([hidden])")
    ok(page.locator("#text-shapes [data-text-shape]").count() == 9 and page.locator("#text-shapes svg").count() == 8 and page.locator("#text-colors [data-text-colors]").count() == 9 and shown("#text-kind") and not shown("#text-kind-chips") and not shown("#text-tabs")
       and page.locator("#text-shapes .current").get_attribute("data-text-shape") == "" and page.locator("#text-colors .current").get_attribute("data-text-colors") == "",
       "the editor offers bodies (each with a small picture) and colours; on a desk everything is in sight, with the list for the kind")
    outline = lambda: page.locator(f"#page-svg [data-text='{first_text['id']}'] path").first.get_attribute("d")
    plain = outline()
    page.click("#text-shapes [data-text-shape='soft']")
    soft = outline()
    page.click("#text-shapes [data-text-shape='flash']")
    ok(item()["shape"] == "flash" and len({plain, soft, outline()}) == 3 and page.locator("#text-shapes .current").get_attribute("data-text-shape") == "flash", "a body is chosen with one click and drawn at once")
    page.click("#text-colors [data-text-colors='pink']")
    it = item()
    ok([it.get("fill"), it.get("line"), it.get("color")] == ["#ffe1ea", "#e0557c", None] and page.locator(f"#page-svg [data-text='{first_text['id']}'] path").first.get_attribute("fill") == "#ffe1ea", "ready-made colours set the inside and the line")
    page.click("#text-colors [data-text-colors='own']")
    ok(shown("#text-own-colors") and page.input_value("#balloon-fill") == "#ffe1ea", "‘직접’ opens three colour pickers that start from the colours in use")
    page.fill("#balloon-color", "#112233")
    page.fill("#balloon-fill", "#17171d")
    it = item()
    ok([it["fill"], it["line"], it["color"]] == ["#17171d", "#e0557c", "#112233"] and page.locator("#text-colors .current").get_attribute("data-text-colors") == "own", "inside, line and words can each be picked")
    page.click("#text-colors [data-text-colors='black']")
    it = item()
    ok([it.get("fill"), it.get("line"), it.get("color")] == ["#17171d", "#17171d", None] and page.locator(f"#page-svg [data-text='{first_text['id']}'] text").last.get_attribute("fill") == "#ffffff", "black: white words by themselves")
    page.select_option("#text-kind", "shout")
    it = item()
    ok(it["kind"] == "shout" and "shape" not in it and it.get("fill") == "#17171d", "another kind starts from its own usual body; the colours stay")
    page.select_option("#text-kind", "sfx")
    it = item()
    ok(it["kind"] == "sfx" and not any(k in it for k in ("shape", "fill", "line", "color")) and not shown("#text-shape-wrap") and not shown("#text-colors-wrap"), "an effect has neither body nor balloon colours")
    page.click("#undo"); page.click("#undo"); page.click("#undo")
    page.screenshot(path=str(SHOTS / "v615_balloon_editor.png"))
    # small steps and the tail
    page.locator(f"#page-svg [data-text='{first_text['id']}']").click()
    was = item()
    page.click("[data-nudge='right']"); page.click("[data-nudge='right']"); page.click("[data-nudge='down']")
    page.click("[data-tail-turn='cw']"); page.click("[data-tail-turn='longer']")
    now = item()
    ok(now["x"] > was["x"] and now["y"] > was["y"] and abs(now["tailAngle"] - was["tailAngle"] - 0.2618) < 0.001 and now["tailLen"] > was["tailLen"] and now["manual"], "arrows move the balloon in small steps; the tail turns and grows")
    page.click("#undo")
    ok(abs(item()["x"] - was["x"]) < 1e-9 and abs(item()["tailLen"] - was["tailLen"]) < 1e-9, "all those steps are one undo")
    # one panel enlarged
    page.locator(f"#page-svg [data-text='{first_text['id']}']").click()
    ok(page.get_attribute("#page-svg", "viewBox") == "0 0 1000 1400" and page.inner_text("#text-zoom") == "🔍 컷 확대", "the whole page is shown at first")
    page.click("#text-zoom")
    vb = [float(v) for v in page.get_attribute("#page-svg", "viewBox").split()]
    ok(vb[2] < 700 and vb[3] < 900 and page.inner_text("#text-zoom") == "🔍 전체 보기" and page.get_attribute("#text-zoom", "aria-pressed") == "true", f"🔍 컷 확대 shows the selected panel alone: {vb}")
    was = item()
    box = page.locator(f"#page-svg [data-text='{first_text['id']}']").bounding_box()
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] / 2 + 60, box["y"] + box["height"] / 2, steps=6)
    page.mouse.up()
    moved = page.locator(f"#page-svg [data-text='{first_text['id']}']").bounding_box()
    ok(abs(moved["x"] - box["x"] - 60) < 3 and item()["x"] > was["x"], f"dragging in the enlarged view follows the pointer: {moved['x'] - box['x']:.1f}px for 60")
    page.click("#text-done")
    ok(shown("#zoom-out"), "with the editor closed a button on the page leads back")
    page.click("#zoom-out")
    ok(page.get_attribute("#page-svg", "viewBox") == "0 0 1000 1400" and not shown("#zoom-out"), "…to the whole page")
    page.locator(f"#page-svg [data-text='{first_text['id']}']").click()
    page.click("#text-zoom")
    page.click("#mode-layout")
    ok(page.get_attribute("#page-svg", "viewBox") == "0 0 1000 1400", "leaving 말풍선 mode ends the enlarged view")
    page.click("#undo")
    # variety by rule, and what thoughts become
    page.click("#mode-text")
    page.evaluate("document.querySelector('#text-more').open = true")
    ok(page.input_value("#thought-kind") == "auto" and page.is_checked("#balloon-variety") and [o.get_attribute("value") for o in page.locator("#thought-kind option").all()] == ["auto", "thought", "inner"], "new projects let the AI pick cloud or black per thought, and vary the bodies")
    page.click("#vary-now")
    s = state_now(page)
    shapes = [t.get("shape") for p in s["pages"][0] for t in p["texts"] if t["kind"] in ("speech", "shout")]
    ok("soft" in shapes and "말풍선" in page.inner_text("#toast") and "모양을 바꿨어" in page.inner_text("#toast"), f"existing balloons can be varied by the same rule: {shapes}")
    page.click("#vary-reset")
    ok(not any("shape" in t for p in state_now(page)["pages"][0] for t in p["texts"]), "and all set back to the usual body")
    page.uncheck("#balloon-variety")
    ok(state_now(page)["settings"]["balloonVariety"] is False, "the choice is kept with the project")
    page.check("#balloon-variety")

    # ---- the planner's tones become balloons: black for a heavy thought, wavy for a whisper ----
    plan = fake_plan(1, 3)
    plan["pages"][0]["panels"][0]["lines"] = [{"speaker": 1, "text": "들키면 끝이야", "tone": "inner"}, {"speaker": 2, "text": "저기…", "tone": "whisper"}, {"speaker": 2, "text": "뭐라고?!", "tone": "shout"}, {"speaker": 1, "text": "별일 없겠지", "tone": "thought"}]
    mocks.plan_answers.append(plan)
    page.click("#pane-nav [data-pane='story']") if shown("#pane-nav") else None
    page.fill("#story", "하람이 비밀을 숨긴 채 민우와 이야기한다.")
    page.click("#ai-plan")
    wait_idle(page)
    made = [(t["kind"], t.get("shape")) for t in cut(state_now(page), (0, 0))["texts"] if t["kind"] != "sfx"]
    ok(made == [("inner", None), ("speech", "wavy"), ("shout", "flash"), ("thought", None)], f"a heavy thought is black, a light one a cloud, a whisper wavers, a surprised shout flashes: {made}")

    # ---- a panel with nobody in it: the sheet goes out for its style only, and people are forbidden ----
    sheet = io.BytesIO()
    Image.new("RGB", (600, 800), (40, 120, 255)).save(sheet, "PNG")
    with page.expect_file_chooser() as chooser:
        page.locator("#cast-list .cast-item").first.locator("[data-cast-sheet-upload]").click()
    chooser.value.set_files({"name": "sheet.png", "mimeType": "image/png", "buffer": sheet.getvalue()})
    page.wait_for_selector("#cast-list img[data-cast-sheet-img]")
    s = state_now(page)
    who = s["globals"]["cast"][0]["id"]
    page.click("#page-svg .panel-group[data-cut='0']")
    drawn = len(mocks.novelai)
    page.click("#cut-redraw")
    wait_idle(page)
    with_person = mocks.novelai[-1]["parameters"]
    ok(len(mocks.novelai) == drawn + 1 and with_person["director_reference_descriptions"][0]["caption"]["base_caption"] == "character" and "1girl, 1boy" not in with_person["negative_prompt"], "a panel with the character in it gets the sheet as a character reference")
    # take everyone out of the second panel
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("#cut-open") if shown("#cut-open") else None
    page.evaluate("(() => { for (let el; (el = document.querySelector('#actor-list input[type=checkbox]:checked')); ) el.click(); })()")  # the list is drawn again after every click
    settle(page)
    nobody = cut(state_now(page), (0, 1))
    ok(not nobody["actors"], "everyone is taken out of a panel")
    page.click("#cut-redraw")
    wait_idle(page)
    empty = mocks.novelai[-1]
    ok(empty["parameters"]["director_reference_descriptions"][0]["caption"]["base_caption"] == "style" and len(empty["parameters"]["director_reference_images"]) == 1 and "no humans" in empty["input"]
       and "1girl, 1boy, solo, person, people, character" in empty["parameters"]["negative_prompt"] and not empty["parameters"]["v4_prompt"]["caption"]["char_captions"],
       "that panel gets the same sheet for the drawing style only, says ‘no humans’ and forbids people")
    page.evaluate("document.querySelector('#ref-style-all').closest('details').open = true")
    ok(page.is_checked("#ref-style-all"), "the switch for this is on")
    page.uncheck("#ref-style-all")
    page.click("#cut-redraw")
    wait_idle(page)
    ok("director_reference_images" not in mocks.novelai[-1]["parameters"] and "no humans" in mocks.novelai[-1]["input"] and state_now(page)["settings"]["styleFromSheet"] is False, "switched off, a panel without a sheet gets no reference at all (never somebody's face)")
    page.check("#ref-style-all")

    # ---- backup: the size is said, a file cut short is recognised ----
    with page.expect_download() as got:
        backup(page)
    path = got.value.path()
    size = pathlib.Path(path).stat().st_size
    said = page.inner_text("#toast")
    ok(got.value.suggested_filename == "manga-studio-project.json" and ("MB" in said or "KB" in said) and "잘린 거" in said and json.loads(pathlib.Path(path).read_text("utf-8"))["pages"], f"a backup says how big the file is ({size} bytes): {said}")
    whole = pathlib.Path(path).read_bytes()
    page.set_input_files("#import-file", {"name": "cut.json", "mimeType": "application/json", "buffer": whole[:len(whole) // 2]})  # stops in the middle of a string, like the file that came from a phone
    page.wait_for_function("document.querySelector('#toast').textContent.includes('중간에 잘렸어')")
    ok(f"{max(1, round(len(whole) // 2 / 1024))}KB만 들어 있어" in page.inner_text("#toast") and "다시 받아서" in page.inner_text("#toast") and len(state_now(page)["pages"]) == len(json.loads(whole)["pages"]), f"a file cut short is named as such, and the project is left alone: {page.inner_text('#toast')}")
    page.set_input_files("#import-file", {"name": "other.json", "mimeType": "application/json", "buffer": b'{"pages": oops}'})
    page.wait_for_function("document.querySelector('#toast').textContent.includes('읽지 못했어')")
    ok("중간에 잘렸어" not in page.inner_text("#toast"), "a file that is whole but wrong gets the other message")
    ok(not errors, f"no page errors: {errors[:3]}")
    context.close()

    # ---- a phone: big buttons for the kind, one part of the editor at a time, the opening tap presses nothing ----
    context = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                                  user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")
    context.add_init_script("""window.__shared = []; navigator.canShare = (d) => !!d?.files?.length;
        navigator.share = async (d) => { window.__shared.push(d.files.map((f) => [f.name, f.type, f.size])); };""")
    mocks.attach(context)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.goto(url)
    page.wait_for_selector("#quick-make")
    page.tap("#pane-nav [data-pane='page']")
    page.tap("#mode-text")
    settle(page)
    target = {"id": page.locator("#page-svg .text-item[data-cut='1']").first.get_attribute("data-text")}  # the demo's first balloon (nothing is saved yet)
    sel = f"#page-svg [data-text='{target['id']}']"
    page.locator(sel).evaluate("el => el.scrollIntoView({ block: 'end' })")  # low on the screen: the editor opens right under the finger
    page.wait_for_timeout(300)
    page.locator(sel + " tspan").first.tap()
    page.wait_for_timeout(700)
    ok(page.locator("#text-editor").is_visible() and page.locator(".text-select").count() == 1, "a tap on a balloon opens the editor, even where the editor then lies under the finger")
    toast_box = page.evaluate("(() => { const t = document.querySelector('#toast'); t.hidden = false; t.textContent = '알림'; const r = t.getBoundingClientRect(); return [r.top, r.height]; })()")
    ok(toast_box[1] < 120 and toast_box[0] < 200, f"a notice while editing is a small strip at the top, not a sheet over the page: {toast_box}")
    page.evaluate("document.querySelector('#toast').hidden = true")
    vis = lambda sel: page.locator(sel).is_visible()
    ok(vis("#text-tabs") and vis("#text-kind-chips") and not vis("#text-kind") and vis("#text-content") and not vis("#text-shapes") and not vis("[data-nudge='left']")
       and page.locator("#text-editor").bounding_box()["height"] < 844 * 0.45, "on a phone the editor shows one part at a time: first the words and the kind as big buttons")
    page.tap("#text-kind-chips [data-text-kind='inner']")
    target = next(t for t in state_now(page)["pages"][0][1]["texts"] if t["id"] == target["id"])
    ok(target["kind"] == "inner" and "current" in page.get_attribute("#text-kind-chips [data-text-kind='inner']", "class"), "a button changes the kind")
    page.tap("#text-tabs [data-text-tab='look']")
    ok(vis("#text-shapes") and vis("#text-colors") and not vis("#text-content"), "모양 · 색 has the bodies and colours")
    page.tap("#text-shapes [data-text-shape='cloud']")
    page.tap("#text-tabs [data-text-tab='place']")
    ok(vis("[data-nudge='left']") and vis("#text-size") and vis("[data-tail-turn='cw']") and all(b["width"] >= 44 and b["height"] >= 44 for b in [e.bounding_box() for e in page.locator(".nudge-pad .btn").all()]), "크기 · 위치 has the size, the arrows and the tail, each big enough for a finger")
    page.tap("[data-nudge='up']")
    page.tap("#text-zoom")
    page.wait_for_timeout(300)
    now = next(t for t in state_now(page)["pages"][0][1]["texts"] if t["id"] == target["id"])
    ok(now["shape"] == "cloud" and now["y"] < target["y"] and page.get_attribute("#page-svg", "viewBox") != "0 0 1000 1400", "a black cloud, moved up a step, with its panel enlarged")
    page.screenshot(path=str(SHOTS / "v615_phone_editor.png"))
    ok(page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "nothing sticks out sideways")
    page.tap("#text-done")
    # backup on an iPhone goes to the share sheet as one whole file
    page.tap("#import-btn")
    page.tap("#backup-project")
    page.wait_for_function("window.__shared.length === 1")
    shared = page.evaluate("window.__shared[0]")
    ok(shared[0][0] == "manga-studio-project.json" and shared[0][1] == "application/json" and shared[0][2] > 2000 and "백업을 넘겼어" in page.inner_text("#toast") and ("KB" in page.inner_text("#toast") or "MB" in page.inner_text("#toast")),
       f"on an iPhone the backup is handed to the share sheet, with its size said: {shared}")
    ok(not errors, f"no page errors on the phone: {errors[:3]}")
    context.close()


def run_v616(browser, url, mocks):
    """V6.16: the novel keeps to the cast (characters the idea names go along, furry mode, non-human marks, the cast
    list right before the scene); 소설 고치기 part by part, one undo, ↶ 고치기 전 소설; what Grok cost, and the balance
    written down by hand."""
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(context)
    page = context.new_page()
    errors, dialogs = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    chip = page.locator(".api-pills [data-grok-spend]")
    ok(not chip.is_visible() and page.locator(".stage-actions [data-grok-spend]").count() == 1, "without a Grok key and with nothing spent, no Grok chip")
    page.click("#api-settings")
    page.fill("#grok-key", GROK_KEY)
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#keys-form button[type=submit]")
    page.wait_for_selector("#keys-dialog", state="hidden")
    ok(chip.is_visible() and chip.inner_text() == "Grok 오늘 $0.00 · 이번 달 $0.00", f"with a Grok key the chip shows what was spent: {chip.inner_text()}")
    busy_done = lambda: page.wait_for_selector("#busy-status", state="hidden", timeout=30000)
    toast_has = lambda text: page.wait_for_function(f"document.querySelector('#toast').textContent.includes({json.dumps(text)})", timeout=30000)
    clear_toast = lambda: page.evaluate("document.querySelector('#toast').textContent = ''")

    # ---- who goes to the writer ----
    page.click("#writer summary")
    ok(not page.is_checked("#writer-use-cast"), "the cast switch is off at first")
    page.fill("#story-idea", "어느 날 주인공이 동굴을 탐험한다.")
    clear_toast()
    page.click("#gen-plot")
    toast_has("플롯을 만들었어")
    busy_done()
    asked = mocks.writer[-1]["body"]["messages"][1]["content"]
    ok("이 등장인물로 써" not in asked and "등장인물 목록은 안 보냈어. 목록에 적은 생김새·성격대로 쓰려면 ‘등장인물 목록의 인물로 쓰기’를 켜 줘." in page.inner_text("#toast")
       and page.inner_text("#writer-status").endswith("등장인물 목록은 안 보냈어"), "an idea naming nobody sends no list, and the note says how to send it")
    page.fill("#story-idea", "민우가 동굴을 탐험한다.")
    clear_toast()
    page.click("#gen-plot")
    toast_has("플롯을 만들었어")
    busy_done()
    asked = mocks.writer[-1]["body"]["messages"][1]["content"]
    ok("- 민우: boy, short white hair, blue eyes, dark jacket" in asked and "- 하람" not in asked and "낡은 카메라" not in asked and "등장인물 목록은 안 보냈어" not in page.inner_text("#toast")
       and page.inner_text("#writer-status").endswith("보낸 등장인물: 민우"), "with the switch off, the character the idea names goes along with its look; the others do not")
    # furry mode: everyone is an animal person, in the plot, the scenes and the revision
    page.evaluate("(() => { const el = document.querySelector('[data-global=furry]'); el.checked = true; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()")
    ok(state_now(page)["globals"]["furry"] is True, "furry mode on")
    page.check("#writer-use-cast")
    start = len(mocks.writer)
    clear_toast()
    page.click("#gen-novel")
    toast_has("소설을 썼어")
    busy_done()
    scenes = [r["body"]["messages"][1]["content"] for r in mocks.writer[start:] if "이번에 쓸 부분 (" in r["body"]["messages"][1]["content"]]
    ok(len(scenes) >= 1 and all("이 만화의 인물은 모두 사람이 아니라 동물 수인(퍼리)이야." in t and "- 민우: boy, short white hair" in t and "- 하람: boy" in t and t.index("이 등장인물로 써") > t.index("전체 플롯:") and t.index("이 등장인물로 써") < t.index("이번에 쓸 부분") for t in scenes)
       and "‘소설 고치기’를 눌러 줘" in page.inner_text("#toast") and page.inner_text("#writer-status").endswith("보낸 등장인물: 민우, 하람 (퍼리)"),
       "each scene gets the whole cast (switch on) right before the scene, told they are animal people; the toast points to 소설 고치기")

    # ---- 소설 고치기 ----
    a = "동굴 입구는 조용했다. 바람이 차가웠다. " * 33
    b = "민우가 말했다. \"조심해, 바닥이 미끄러워.\" 하람이 고개를 끄덕였다. " * 17
    c = "둘은 횃불을 들고 안쪽으로 걸어 들어갔다. " * 29
    novel_text = f"{a.strip()}\n\n{b.strip()}\n\n{c.strip()}"
    page.fill("#story-output", novel_text)
    settle(page)
    clear_toast()
    page.click("#revise-novel")
    toast_has("소설 수정사항을 적어 줘")
    ok(len(mocks.novel_fixes) == 0, "no notes, no request")
    page.fill("#novel-notes", "대사를 더 크게")
    settle(page)
    ok(state_now(page)["writer"]["novelNotes"] == "대사를 더 크게", "the notes are kept with the project as they are typed")
    before = page.input_value("#story-output")
    clear_toast()
    page.click("#revise-novel")
    toast_has("소설을 고쳤어")
    busy_done()
    fixes = mocks.novel_fixes
    revised = page.input_value("#story-output")
    ok(len(fixes) == 2 and [f["part"] for f in fixes] == [1, 2] and all(f["of"] == 2 for f in fixes) and fixes[0]["text"] == a.strip() and "말했다" in fixes[1]["text"],
       f"the novel is revised in parts that end where a paragraph ends: {[(f['part'], len(f['text'])) for f in fixes]}")
    ok("앞의 1부분은 이미 고쳤어" in fixes[1]["prompt"] and "동물 수인(퍼리)" in fixes[0]["prompt"] and "- 민우: boy" in fixes[0]["prompt"] and "대사를 더 크게" in fixes[0]["prompt"], "each part knows the cast, furry mode, the notes, and that the parts before it are done")
    ok(revised.startswith(a.strip() + "\n\n") and "외쳤다" in revised and "말했다" not in revised and revised.endswith(c.strip()), "the part the notes do not touch stays word for word; the other is changed; the blank lines stay")
    ok("2부분 중 1부분을 바꿨어" in page.inner_text("#toast") and page.input_value("#novel-notes") == "" and page.locator("#novel-back").is_visible(), f"the toast says how much changed; the notes box empties; ↶ appears: {page.inner_text('#toast')}")
    page.click("#undo")
    ok(page.input_value("#story-output") == before and page.input_value("#novel-notes") == "대사를 더 크게", "one undo takes the whole revision back, notes included")
    page.click("#redo")
    ok(page.input_value("#story-output") == revised, "redo brings it again")
    page.click("#novel-back")
    ok(page.input_value("#story-output") == before and "고치기 전 소설로 돌아갔어" in page.inner_text("#toast"), "↶ 고치기 전 소설 shows the novel as it was")
    page.click("#novel-back")
    ok(page.input_value("#story-output") == revised, "and once more, the revised one")
    settle(page)
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.click("#pane-nav [data-pane='story']") if page.locator("#pane-nav").is_visible() else None
    page.evaluate("document.querySelector('#writer').open = true")
    ok(page.input_value("#story-output") == revised and page.locator("#novel-back").is_visible(), "the revision and the way back survive a reload")
    # nothing to change
    page.fill("#novel-notes", "주인공 이름을 바꿔")
    start = len(mocks.novel_fixes)
    clear_toast()
    page.click("#revise-novel")
    toast_has("바꿀 곳이 없대")
    busy_done()
    ok(page.input_value("#story-output") == revised and len(mocks.novel_fixes) == start + 2 and page.input_value("#novel-notes") == "주인공 이름을 바꿔", "when no part has anything to change the novel and the notes stay, and the toast asks for clearer notes")
    # a new novel forgets the way back
    clear_toast()
    page.click("#gen-novel")
    toast_has("소설을 썼어")
    busy_done()
    ok(not page.locator("#novel-back").is_visible(), "writing a new novel forgets the old way back (undo still has it)")
    page.screenshot(path=str(SHOTS / "v616_writer.png"))

    # ---- what Grok cost ----
    mocks.grok_cost = 123000000  # $0.0123
    page.click("#api-settings")
    page.click("#diagnose")
    page.wait_for_function("document.querySelector('#diagnose-log').textContent.includes('Grok')", timeout=30000)
    page.wait_for_timeout(500)
    page.click("#close-keys")
    ok(re.fullmatch(r"Grok 오늘 \$0\.012 · 이번 달 \$0\.012", chip.inner_text() or "") is not None, f"a Grok answer's cost is added up: {chip.inner_text()}")
    chip.click()
    page.wait_for_selector("#keys-dialog[open]")
    now = page.inner_text("#grok-spend-now")
    ok("오늘 $0.012 · 이번 달 $0.012 · 마지막 요청 $0.012" in now and "남은 크레딧은 아래에 한 번 적어 두면 보여 줘." in now and page.locator("#grok-spend-box a[href='https://console.x.ai/team/default/billing']").count() == 1,
       f"the chip opens the details, with the way to the real balance in the xAI console: {now}")
    page.fill("#grok-balance", "-3")
    page.click("#grok-balance-save")
    toast_has("0 이상의 달러 금액")
    page.fill("#grok-balance", "25")
    page.click("#grok-balance-save")
    toast_has("25.00로 적어 뒀어")
    ok(chip.inner_text() == "Grok 남은 약 $25.00" and "남은 크레딧 약 $25.00" in page.inner_text("#grok-spend-now"), "a balance written down is shown on the chip")
    page.click("#diagnose")
    page.wait_for_function("document.querySelector('#grok-spend-now').textContent.includes('$24.99')", timeout=30000)
    ok(chip.inner_text() == "Grok 남은 약 $24.99" and "적은 $25.00에서 이 기기에서 쓴 $0.012을 뺀 값" in page.inner_text("#grok-spend-now"), f"what is spent afterwards is taken off it: {page.inner_text('#grok-spend-now')}")
    mocks.grok_cost = None
    page.click("#diagnose")
    page.wait_for_function("document.querySelector('#grok-spend-now').textContent.includes('금액이 안 적혀 온 요청 1번')", timeout=30000)
    ok(chip.inner_text() == "Grok 남은 약 $24.99", "an answer without a cost is counted apart and changes nothing")
    saved = json.dumps(state_now(page), ensure_ascii=False)
    ok("cost" not in saved and "24.9" not in saved and "grok-spend" not in saved and page.evaluate("JSON.parse(localStorage.getItem('manga-studio:grok-spend')).balance.usd") == 25,
       "the spending is kept in this browser only, never in the project")
    page.click("#grok-spend-reset")
    ok(any("Grok 사용 기록을 지울까" in d for d in dialogs) and chip.inner_text() == "Grok 오늘 $0.00 · 이번 달 $0.00" and page.input_value("#grok-balance") == "", "기록 지우기 asks, then starts from nothing")
    page.click("#close-keys")
    mocks.grok_cost = 25000000
    ok(not errors, f"no page errors: {errors[:3]}")
    context.close()


def run_v617(browser, url, mocks):
    """V6.17: 친구와 같이 쓰기. The owner makes a link; a guest who opens it is asked first; what the guest makes
    (texts, pictures with prompts, pages) goes to the owner's Drive script; the guest is not shown what Grok cost;
    a newer version on the site is said on screen."""
    INBOX = "https://script.google.com/macros/s/" + "A" * 40 + "/exec"
    got, answer = [], {"body": {"ok": True}, "abort": False}

    def inbox(route):
        if answer["abort"]:
            return route.abort()
        got.append(json.loads(route.request.post_data))
        route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"}, body=json.dumps(answer["body"]))

    # ---- the owner: script, test, link ----
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(context)
    context.route("https://script.google.com/**", inbox)
    page = context.new_page()
    errors, dialogs = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    ok(page.locator("[data-share-chip]").count() == 2 and not page.locator(".api-pills [data-share-chip]").is_visible() and not page.locator("#update-bar").is_visible(), "an ordinary visit: no sharing chip, no update notice")
    page.click("#api-settings")
    page.click("#share-owner summary")
    code = page.input_value("#share-code")
    ok(re.fullmatch(r"[a-z2-9]{14}", code) is not None, f"a code is made ready: {code}")
    page.wait_for_timeout(600)
    page.click("#share-script-copy")
    page.wait_for_function("document.querySelector('#share-owner-status').textContent.length > 0")
    script = page.input_value("#share-script-text")
    ok(f'const CODE = "{code}";' in script and "__CODE__" not in script.split("\n")[14] and "function doPost(e)" in script and "만화 스튜디오 공유" in script, "‘스크립트 복사’ gives the Drive script with the code already in it")
    page.click("#share-test")
    ok("웹 앱 주소는 https://script.google.com/macros/s/…/exec 모양이어야 해" in page.inner_text("#share-owner-status") and not got, "without the script's address nothing is sent")
    page.fill("#share-url", "https://evil.example/macros/s/" + "A" * 40 + "/exec")
    page.click("#share-test")
    ok("모양이어야 해" in page.inner_text("#share-owner-status") and not got, "only a Google Apps Script address is taken")
    page.fill("#share-url", INBOX)
    answer["body"] = {"ok": False, "error": "code"}
    page.click("#share-test")
    page.wait_for_function("document.querySelector('#share-owner-status').textContent.includes('안 됐어')")
    ok("코드가 스크립트의 CODE와 달라" in page.inner_text("#share-owner-status") and got[-1]["code"] == code, "a script that turns the code away is reported in words")
    answer["body"] = {"ok": True}
    page.click("#share-test")
    page.wait_for_function("document.querySelector('#share-owner-status').textContent.includes('연결됐어')")
    ok(got[-1]["kind"] == "text" and got[-1]["name"] == "연결 테스트.txt" and got[-1]["who"] == "연결 테스트" and got[-1]["replace"] is True, "the test puts one small file into a folder of its own")
    answer["abort"] = True
    page.click("#share-test")
    page.wait_for_function("document.querySelector('#share-owner-status').textContent.includes('답을 못 읽어서')")
    ok("드라이브의 ‘만화 스튜디오 공유 / 연결 테스트’ 폴더에 파일이 생겼는지 봐 줘" in page.inner_text("#share-owner-status"), "a browser that cannot read the answer says so instead of calling it a failure")
    answer["abort"] = False
    page.click("#share-link-copy")
    ok("친구 이름을 적어 줘" in page.inner_text("#share-owner-status"), "the link needs the friend's name")
    page.fill("#share-who", "민수")
    page.click("#share-link-copy")
    page.wait_for_function("document.querySelector('#share-link-text').value.includes('#share=')")
    link = page.input_value("#share-link-text")
    ok(link.startswith(url.split("?")[0].rstrip("/")) and GEMINI_KEY not in link and re.search(r"#share=[\w-]+$", link) is not None, "the friend's link carries the address, the code and the name, never a key")
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    ok(page.input_value("#share-code") == code and page.input_value("#share-url") == INBOX and page.input_value("#share-who") == "민수", "the owner's settings stay in this browser")
    ok(not errors, f"no page errors (owner): {errors[:3]}")
    context.close()

    # ---- the guest ----
    got.clear()
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(context)
    context.route("https://script.google.com/**", inbox)
    context.route("**/index.html?check=*", lambda route: route.fulfill(status=200, content_type="text/html", body='<html lang="ko" data-version="99.1.0" data-updated="2027-01-01T00:00:00+09:00">'))
    page = context.new_page()
    errors, dialogs = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    page.goto(link)
    page.wait_for_selector("#share-ask[open]")
    asked = page.inner_text("#share-ask")
    ok("링크를 준 사람과 공유돼" in asked and "그린 그림과 그 그림의 프롬프트" in asked and "언제든 끌 수 있어" in asked and "#share" not in page.url, "the link asks first, in plain words, and the address is cleaned")
    page.click("#share-no")
    ok(not page.locator(".api-pills [data-share-chip]").is_visible() and page.evaluate("localStorage.getItem('manga-studio:share')") is None and "공유 없이 열었어" in page.inner_text("#toast"), "‘공유 없이 쓸래’: nothing is switched on")
    page.goto("about:blank")
    page.goto(link)
    page.wait_for_selector("#share-ask[open]")
    page.click("#share-yes")
    chip = page.locator(".api-pills [data-share-chip]")
    ok(chip.is_visible() and chip.inner_text() == "📤 공유 중" and "공유돼" in page.inner_text("#toast"), "‘알겠어’: the chip stays on screen")
    page.wait_for_selector("#update-bar:not([hidden])", timeout=15000)
    ok(page.inner_text("#update-bar") == "새 버전 V99.1.0이 나왔어 · 눌러서 받기", "a newer version on the site is said on screen without opening ⚙")
    page.click("#api-settings")
    page.fill("#grok-key", GROK_KEY)
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#keys-form button[type=submit]")
    page.wait_for_selector("#keys-dialog", state="hidden")
    page.click("#api-settings")
    page.click("#diagnose")
    page.wait_for_function("document.querySelector('#diagnose-log').textContent.includes('Grok')", timeout=30000)
    page.wait_for_timeout(400)
    ok(page.evaluate("JSON.parse(localStorage.getItem('manga-studio:grok-spend')).total") > 0 and not page.locator("#grok-spend-box").is_visible() and not page.locator("#share-owner").is_visible(), "a guest is shown neither what Grok cost nor the owner's settings")
    page.click("#close-keys")
    ok(not page.locator(".api-pills [data-grok-spend]").is_visible() and not page.locator(".stage-actions [data-grok-spend]").is_visible(), "…and no Grok chip")
    # texts
    page.click("#writer summary")
    page.fill("#story-idea", "민우가 오래된 등대에서 길 잃은 갈매기를 돌보다가 친구가 되는 이야기.")
    page.click("#gen-plot")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('플롯을 만들었어')", timeout=30000)
    page.wait_for_selector("#busy-status", state="hidden")
    ok(not got, "nothing is sent the moment it is typed")
    chip.click()
    page.wait_for_selector("#share-dialog[open]")
    page.click("#share-send")
    page.wait_for_function("document.querySelector('#share-now').textContent.includes('보낸 것 2개')", timeout=15000)
    texts = {g["note"]: g for g in got}
    ok(set(texts) == {"아이디어", "플롯"} and all(g["kind"] == "text" and g["who"] == "민수" and g["code"] == code and g["replace"] is True for g in got) and re.fullmatch(r"\d\d시\d\d분 아이디어\.txt", texts["아이디어"]["name"]) is not None
       and "등대" in texts["아이디어"]["text"], f"‘지금 보내기’ sends the idea and the plot, each as a text file; the example story is not sent: {[g['name'] for g in got]}")
    page.click("#share-send")
    page.wait_for_timeout(500)
    ok(len(got) == 2 and "새로 보낼 게 없어" in page.inner_text("#toast"), "what was sent is not sent again")
    page.click("#close-share")
    page.fill("#story-idea", "민우가 오래된 등대에서 길 잃은 갈매기를 돌보다가 친구가 되는 이야기. 마지막엔 함께 바다를 본다.")
    settle(page)
    chip.click()
    page.click("#share-send")
    page.wait_for_function("document.querySelector('#share-now').textContent.includes('보낸 것 3개')", timeout=15000)
    ok(got[-1]["name"] == texts["아이디어"]["name"] and "함께 바다를 본다" in got[-1]["text"], "an edited text takes its older version's place (same file name)")
    page.click("#close-share")
    # a picture, then the page
    page.click("#page-svg .panel-group[data-cut='0']")
    page.click("#cut-redraw")
    wait_idle(page)
    page.wait_for_function("document.querySelector('.api-pills [data-share-chip]').textContent === '📤 공유 중'", timeout=15000)
    pic = got[-1]
    ok(pic["kind"] == "image" and pic["mime"] in ("image/webp", "image/png", "image/jpeg") and re.fullmatch(r"\d\d시\d\d분\d\d초 그림 1-1\.(webp|png|jpg)", pic["name"]) is not None and pic["note"].startswith("장면: ") and "인물: " in pic["note"] and len(pic["data"]) > 100 and "replace" not in pic,
       f"a picture goes out as soon as it is drawn, with its prompt: {pic['name']}")
    chip.click()
    page.click("#share-send")
    page.wait_for_function("document.querySelector('#share-now').textContent.includes('보낸 것 5개')", timeout=20000)
    sheet = got[-1]
    jpeg = base64.b64decode(sheet["data"])
    ok(sheet["kind"] == "image" and sheet["mime"] == "image/jpeg" and re.fullmatch(r"만화 \S+ 1쪽\.jpg", sheet["name"]) is not None and sheet["replace"] is True and jpeg[:3] == b"\xff\xd8\xff" and Image.open(io.BytesIO(jpeg)).size[0] <= 1400,
       f"the page with a picture goes out as a JPEG that replaces its older self: {sheet['name']} {Image.open(io.BytesIO(jpeg)).size}")
    sent = json.dumps(got, ensure_ascii=False)
    ok(GROK_KEY not in sent and NOVELAI_TOKEN not in sent, "no key is ever in what is sent")
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    ok(page.locator(".api-pills [data-share-chip]").is_visible() and not page.locator("#share-ask[open]").count(), "sharing stays on after a reload, without asking again")
    # off
    page.locator(".api-pills [data-share-chip]").click()
    page.click("#share-off")
    ok(any("공유를 끌까" in d for d in dialogs) and not page.locator(".api-pills [data-share-chip]").is_visible() and page.evaluate("localStorage.getItem('manga-studio:share')") is None and page.locator(".api-pills [data-grok-spend]").is_visible(), "‘공유 끄기’ asks, then it is off")
    count = len(got)
    page.click("#page-svg .panel-group[data-cut='1']")
    page.click("#cut-redraw")
    wait_idle(page)
    page.wait_for_timeout(500)
    ok(len(got) == count, "after that nothing more is sent")
    # a link that is broken
    page.goto("about:blank")
    page.goto(url.split("?")[0] + "#share=bm90LWpzb24")
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('링크가 잘못됐어')")
    ok(not page.locator("#share-ask[open]").count(), "a broken link is said to be broken and switches nothing on")
    ok(not errors, f"no page errors (guest): {errors[:3]}")
    context.close()


def run_v618(browser, url, mocks):
    """V6.18 (V6.18.1: NovelAI only): the model picker lists what the token can use (Xialong too); 문체 설정 and
    장면 길이 reach the writer; a short scene is carried on; after the novel, 앞뒤 점검 puts what does not add up
    into 소설 수정사항; NovelAI is asked for no more than it gives; Grok is not asked even with its key in."""
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(context)
    page = context.new_page()
    errors, dialogs = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.click("#api-settings")
    page.fill("#grok-key", GROK_KEY)
    page.fill("#novelai-key", NOVELAI_TOKEN)
    page.click("#keys-form button[type=submit]")
    page.wait_for_selector("#keys-dialog", state="hidden")
    busy_done = lambda: page.wait_for_selector("#busy-status", state="hidden", timeout=30000)
    toast_has = lambda text: page.wait_for_function(f"document.querySelector('#toast').textContent.includes({json.dumps(text)})", timeout=30000)
    clear_toast = lambda: page.evaluate("document.querySelector('#toast').textContent = ''")
    options = lambda: page.evaluate("[...document.querySelectorAll('#writer-model option')].map(o => [o.value, o.textContent])")
    page.evaluate("window.__labels = []; new MutationObserver(() => __labels.push(document.querySelector('#busy-label').textContent)).observe(document.querySelector('#busy-label'), { childList: true, characterData: true, subtree: true })")
    grok_start = len(mocks.grok)

    # ---- NovelAI and its model ----
    page.click("#writer summary")
    hint = page.inner_text("#writer-ai-hint")
    ok(page.locator("#writer-ai").count() == 0 and "NovelAI" in hint and "Anlas가 안 들어" in hint and "원" not in hint, f"no AI picker: NovelAI writes, at no Anlas cost: {hint}")
    page.wait_for_function("[...document.querySelectorAll('#writer-model option')].some(o => o.value === 'xialong-v1')", timeout=15000)
    ok(options()[0] == ["", "자동 (glm-4-6)"] and [v for v, _ in options()[1:]] == ["glm-4-6", "glm-4-5", "xialong-v1"] and page.input_value("#writer-model") == "",
       f"the model picker: 자동 is GLM-4.6, then what the token's list has, Xialong too: {options()}")
    ok(len(mocks.writer_lists) >= 1 and all(r["method"] == "GET" for r in mocks.writer_lists), "the list is fetched once the writer is open")
    # 문체 설정 and 장면 길이
    page.select_option("#writer-length", "short")
    page.locator(".writer-style > summary").click()
    page.select_option("#writer-genre", "판타지")
    page.select_option("#writer-pov", "1인칭 ‘나’")
    page.select_option("#writer-dialogue", "많게")
    settle(page)
    ok(state_now(page)["writer"]["style"] == {"genre": "판타지", "mood": "", "pov": "1인칭 ‘나’", "dialogue": "많게", "length": "short"}, "the style settings are kept with the project")
    page.fill("#story-idea", "비 오는 밤, 비를 피할 곳을 찾던 두 여행자가 낡은 헛간에서 만난다.")
    start = len(mocks.writer)
    clear_toast()
    page.click("#gen-plot")
    toast_has("플롯을 만들었어")
    busy_done()
    plot_req = mocks.writer[start]["body"]
    asked = plot_req["messages"][1]["content"]
    ok(len(mocks.writer) == start + 1 and plot_req["model"] == "glm-4-6" and plot_req["max_tokens"] == 2048, f"the plot is written by GLM-4.6, asked for no more than NovelAI's 2,048 tokens: {plot_req['model']} {plot_req['max_tokens']}")
    ok("문체 설정 (지켜 줘): 장르는 판타지, 시점은 1인칭 ‘나’, 대사는 많게." in asked and "맨 앞에 ‘말투:’ 칸을 두고" in asked and "시작 → 사건 → 방해 → 선택 → 반전 → 마무리" in asked,
       "the style line, the voices and the arc are asked for")
    ok("NovelAI가 플롯을 짜는 중…" in page.evaluate("window.__labels"), "‘NovelAI가’ on the busy line")
    # a model chosen by hand is used, and kept on this device; 자동 forgets it
    page.select_option("#writer-model", "xialong-v1")
    ok(page.evaluate("JSON.parse(localStorage.getItem('manga-studio-keys-v1')).writerNai") == "xialong-v1", "the chosen model is kept on this device")
    page.fill("#plot-notes", "2번 장면을 더 무섭게")
    clear_toast()
    page.click("#revise-plot")
    toast_has("번째 버전이야")
    busy_done()
    ok(mocks.writer[-1]["body"]["model"] == "xialong-v1" and page.inner_text("#writer-status").startswith("쓰는 모델: xialong-v1"), f"the next request uses it, and the status names it: {page.inner_text('#writer-status')}")
    page.select_option("#writer-model", "")
    ok("writerNai" not in page.evaluate("JSON.parse(localStorage.getItem('manga-studio-keys-v1'))"), "자동 forgets it")

    # ---- the novel: a short scene is carried on; then 앞뒤 점검 ----
    mocks.short_scenes = 1
    mocks.check_reply = "2번째 장면: 아픈 동생에게 약을 가져가겠다던 약속이 끝까지 안 나옴 — 마지막 장면에서 약을 들고 돌아가게 해."
    start = len(mocks.writer)
    clear_toast()
    page.click("#gen-novel")
    toast_has("소설을 썼어")
    busy_done()
    sent = [r["body"] for r in mocks.writer[start:]]
    scenes = [b for b in sent if "이번에 쓸 부분 (" in b["messages"][1]["content"]]
    more = [b for b in sent if "이어서 더 써" in b["messages"][1]["content"]]
    checks_sent = [b for b in sent if "앞뒤가 안 맞는 곳만" in b["messages"][1]["content"]]
    novel = page.input_value("#story-output")
    ok(len(scenes) == 3 and all("900~1300자" in b["messages"][1]["content"] and b["max_tokens"] == 2048 and b["model"] == "glm-4-6" for b in scenes),
       "three scenes on GLM-4.6, each asked for the short length")
    ok(len(more) == 2 and novel.startswith("장면 1 짧은 본문.") and novel.count("이어 쓴 부분.") == 1 and "지금까지 쓴 이 장면:\n장면 1 짧은 본문." in more[0]["messages"][1]["content"],
       "the short first scene is carried on (a continuation that only repeats is not added twice)")
    ok("바로 앞에 쓴 글의 끝부분:\n장면 1 짧은 본문." in scenes[1]["messages"][1]["content"], "the next scene reads what was written, continuation included")
    ok(len(checks_sent) == 1 and "소설:\n장면 1 짧은 본문." in checks_sent[0]["messages"][1]["content"] and "플롯:\n" in checks_sent[0]["messages"][1]["content"] and sent[-1] is checks_sent[0],
       "after the last scene the whole novel is read once against the plot, by NovelAI")
    ok(page.input_value("#novel-notes") == mocks.check_reply and "앞뒤가 안 맞는 곳을 ‘소설 수정사항’에 적어 뒀어" in page.inner_text("#toast") and state_now(page)["writer"]["novelNotes"] == mocks.check_reply,
       f"what does not add up is put into 소설 수정사항, ready for 소설 고치기: {page.inner_text('#toast')}")
    ok(any("NovelAI가 앞뒤가 맞는지 점검하는 중" in l for l in page.evaluate("window.__labels")), "the busy line says the novel is being checked")
    # 🔎 소설 점검 by hand: what the reader typed stays, the findings go under it
    page.fill("#novel-notes", "첫 장면을 더 길게")
    settle(page)
    mocks.check_reply = "없음"
    clear_toast()
    page.click("#check-novel")
    toast_has("큰 모순은 없어 보여")
    busy_done()
    ok(page.input_value("#novel-notes") == "첫 장면을 더 길게", "nothing found: the notes stay as typed")
    mocks.check_reply = "3번째 장면: 헛간 주인을 처음 보는데 이름을 앎."
    clear_toast()
    page.click("#check-novel")
    toast_has("‘소설 수정사항’에 적어 뒀어")
    busy_done()
    ok(page.input_value("#novel-notes") == "첫 장면을 더 길게\n3번째 장면: 헛간 주인을 처음 보는데 이름을 앎.", "findings are added under what was typed, never over it")
    ok([g for g in mocks.grok[grok_start:] if g["method"] == "POST"] == [], "Grok was not asked to write or check anything, though its key is in")

    # ---- a project saved by V6.18 with Grok as its writer is written by NovelAI ----
    page.evaluate("() => { const s = JSON.parse(localStorage.getItem('manga-studio-keys-v1')); s.writer = 'grok'; localStorage.setItem('manga-studio-keys-v1', JSON.stringify(s)); }")
    settle(page)
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.click("#writer summary")
    ok(page.input_value("#writer-length") == "short" and page.input_value("#writer-genre") == "판타지", "the style comes back after a reload")
    start, grok_start = len(mocks.writer), len(mocks.grok)
    clear_toast()
    page.click("#gen-plot")
    toast_has("플롯을 만들었어")
    busy_done()
    ok(len(mocks.writer) == start + 1 and [g for g in mocks.grok[grok_start:] if g["method"] == "POST"] == [], "a writer choice of Grok saved by V6.18 is passed over: NovelAI writes")
    page.screenshot(path=str(SHOTS / "v618_writer.png"))
    mocks.check_reply, mocks.short_scenes = "없음", 0
    ok(not errors, f"no page errors: {errors[:3]}")
    context.close()

    # ---- on a phone: the pickers fit ----
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    mocks.attach(context)
    page = context.new_page()
    page.goto(url)
    page.wait_for_selector("#quick-make")
    page.tap("#pane-nav [data-pane='story']")
    page.evaluate("document.querySelector('#writer').open = true")
    page.locator("#writer-model").scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    boxes = [page.locator(sel).bounding_box() for sel in ("#writer-model", "#writer-length")]
    ok(all(b and b["width"] >= 120 and b["height"] >= 36 and b["x"] + b["width"] <= 390 for b in boxes), f"on a phone the writer's pickers are big enough and stay on screen: {boxes}")
    page.screenshot(path=str(SHOTS / "v618_writer_phone.png"))
    context.close()

def run_v619(browser, url, mocks):
    """V6.19: reference sheets. ‘소설에서 뽑기’ plans the extra sheets a story needs and offers to draw the missing
    ones before any panel is planned; a character has a basic sheet and more (another outfit, a body state, or the
    user's own by tag); each panel gets the sheet that fits what the character wears or shows."""
    context = browser.new_context(viewport={"width": 1280, "height": 900})
    mocks.attach(context)
    mocks.cast_sheets = [{"cast": 1, "slot": "outfit", "name": "축구복", "tags": "blue soccer uniform, white shorts"}, {"cast": 9, "slot": "body", "name": "변신", "tags": "nine tails, glowing eyes"},
                         {"cast": 1, "slot": "outfit", "name": "평소 옷", "tags": "grey hoodie, jeans"}, {"cast": 11, "slot": "outfit", "name": "등대 옷", "tags": "x"}]
    page = context.new_page()
    errors, dialogs = [], []
    answer = {"sheets": True}  # what to say when asked whether to draw sheets
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.message), d.accept() if answer["sheets"] or "레퍼런스 시트" not in d.message else d.dismiss()))
    page.goto(url)
    page.wait_for_selector("#page-svg polygon.panel-frame")
    page.evaluate(f"localStorage.setItem('manga-studio-keys-v1', JSON.stringify({{ grok: {json.dumps(GROK_KEY)}, novelai: {json.dumps(NOVELAI_TOKEN)}, planner: 'grok', grokModel: 'grok-4.7' }}))")
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    actor = lambda tags, states=(): [{"id": 1, "tags": tags, "states": [{"slot": k, "tags": v} for k, v in states], "side": "auto"}]
    project = {"schemaVersion": 5, "title": "sheets", "story": "하람이 축구복으로 갈아입고 여우와 공을 찬다. " * 4,
               "pages": [[{"summary": "평소", "actors": actor("walking")}, {"summary": "축구", "actors": actor("kicking ball", [("outfit", "soccer uniform")])},
                          {"summary": "잠옷", "actors": actor("yawning", [("outfit", "blue pajamas")])}, {"summary": "꼬리", "actors": actor("wagging fluffy tail")}]],
               "globals": {"base": "anime", "cast": [{"id": 1, "name": "하람", "kind": "character", "look": "boy, short black hair", "outfit": "grey hoodie, jeans"}]}}
    page.set_input_files("#import-file", {"name": "sheets.json", "mimeType": "application/json", "buffer": json.dumps(project).encode()})
    page.wait_for_function("document.querySelectorAll('#cast-list .cast-item').length === 1 && document.querySelectorAll('#page-svg .panel-group').length === 4")
    cast = lambda: state_now(page)["globals"]["cast"]
    toast_has = lambda text: page.wait_for_function(f"document.querySelector('#toast').textContent.includes({json.dumps(text)})", timeout=30000)
    used = lambda cut: (page.click(f"#page-svg .panel-group[data-cut='{cut}']"), page.inner_text("#reference-used") if page.locator("#reference-used").is_visible() else "")[1]
    ok(page.locator("#cast-sheets").is_visible() and used(0) == "", "a character without a sheet: the draw-all button is offered, and a panel has no reference yet")

    # ---- 소설에서 뽑기: the cast, the sheets the story calls for, then one question and the drawing ----
    answer["sheets"] = False
    drawn = len(mocks.novelai)
    page.click("#cast-extract")
    toast_has("추가 시트 2장도 적어 뒀어")
    wait_idle(page)
    people = cast()
    ok([c["name"] for c in people] == ["하람", "여우", "등대"] and [(v["name"], v["slot"], v["tags"], "image" in v) for v in people[0]["sheets"]] == [("축구복", "outfit", "blue soccer uniform, white shorts", False)]
       and [(v["name"], v["slot"]) for v in people[1]["sheets"]] == [("변신", "body")] and "sheets" not in people[2],
       f"the planned sheets are filed with their characters, not drawn yet; the normal outfit and a prop get none: {[c.get('sheets') for c in people]}")
    ok(any(d.startswith("레퍼런스 시트 4장을 NovelAI로 그릴까? (기본 2장, 옷·몸 상태 2장)") for d in dialogs) and len(mocks.novelai) == drawn, f"one question for all four; ‘취소’ draws nothing: {dialogs[-1:]}")
    ok("sheets: reference sheets to draw before the panels" in mocks.cast_requests[-1] and mocks.grok[-1]["body"]["response_format"]["type"] == "json_object", "the cast request asks for the sheets")
    answer["sheets"] = True
    dialogs.clear()
    page.click("#cast-sheets")
    toast_has("시트 4/4장을 그렸어")
    wait_idle(page)
    reqs = mocks.novelai[drawn:]
    ok(len(reqs) == 4 and all((r["parameters"]["width"], r["parameters"]["height"]) == (1216, 832) and r["input"].startswith("anime, character sheet, reference sheet, solo, multiple views") for r in reqs), "four sheets, landscape, each a character alone in several views")
    caps = [r["parameters"]["v4_prompt"]["caption"]["char_captions"][0]["char_caption"] for r in reqs]
    ok(caps == ["boy, short black hair, grey hoodie, jeans", "red fox, white belly", "boy, short black hair, {{blue soccer uniform}}, {{white shorts}}", "red fox, white belly, {{nine tails}}, {{glowing eyes}}"],
       f"basic sheets first (look and normal outfit), then the others with their tags in place of the normal outfit: {caps}")
    ok(["director_reference_images" in r["parameters"] for r in reqs] == [False, False, True, True] and reqs[2]["parameters"]["director_reference_descriptions"][0]["caption"]["base_caption"] == "character",
       "an outfit or body sheet is drawn with the basic sheet as its character reference, so it is the same person")
    people = cast()
    ok(people[0]["reference"].get("made") == "ai" and people[0]["reference"]["image"].startswith("data:image/jpeg") and people[0]["sheets"][0].get("made") == "ai" and people[1]["sheets"][0]["image"].startswith("data:image/jpeg")
       and page.locator("#cast-list img[data-cast-sheet-img='1']").count() == 1 and page.locator("#cast-list img[data-sheet-img='1:1']").evaluate("i => i.naturalWidth") == 1216 and not page.locator("#cast-sheets").is_visible(),
       "the sheets are kept as JPEG with their characters and shown; nothing is left to draw")
    page.click("#undo")
    ok("reference" not in cast()[0] and "image" not in cast()[0]["sheets"][0], "one undo takes the whole batch of sheets back")
    page.click("#redo")
    ok(cast()[0]["reference"].get("made") == "ai", "and redo brings them again")

    # ---- which sheet a panel gets ----
    ok(used(0) == "레퍼런스: 하람 · 기본 시트" and used(1) == "레퍼런스: 하람 · ‘축구복’ 시트" and used(2) == "레퍼런스: 하람 · 기본 시트 (옷이 달라서 그림체만)" and used(3) == "레퍼런스: 하람 · 기본 시트",
       f"normal clothes: the basic sheet; the soccer uniform: its sheet; pajamas without a sheet: the basic one for its style only: {[used(i) for i in range(4)]}")
    kinds = []
    for cut in range(3):
        page.click(f"#page-svg .panel-group[data-cut='{cut}']")
        page.click("#generate")
        page.wait_for_function("document.querySelector('#generate-status').textContent.includes('완료')", timeout=30000)
        wait_idle(page)
        kinds.append((mocks.novelai[-1]["parameters"]["director_reference_descriptions"][0]["caption"]["base_caption"], mocks.novelai[-1]["parameters"]["director_reference_images"][0]))
    ok([k for k, _ in kinds] == ["character", "character", "style"] and kinds[0][1] != kinds[1][1] and kinds[0][1] == kinds[2][1],
       "the requests carry it out: the soccer panel sends another picture than the first, the pajama panel the basic one as style")
    page.locator("details:has(#ref-outfit-style) > summary").click() if not page.locator("#ref-outfit-style").is_visible() else None
    page.uncheck("#ref-outfit-style")
    ok(used(2) == "레퍼런스: 하람 · 기본 시트" and state_now(page)["settings"]["outfitStyle"] is False, "switched off, other clothes keep the basic sheet as a character reference")
    page.check("#ref-outfit-style")

    # ---- the user's own sheet, chosen by a tag ----
    haram = page.locator("#cast-list .cast-item").first
    haram.locator("[data-sheet-add]").click()
    row = haram.locator("[data-sheet='2']")
    ok(row.locator("[data-sheet-field='slot']").input_value() == "tag" and row.locator("[data-sheet-draw]").count() == 0 and row.locator("[data-sheet-upload]").inner_text() == "＋ 내 그림",
       "a sheet added by hand is chosen by tag and is put in, not drawn here")
    row.locator("[data-sheet-field='name']").fill("꼬리")
    row.locator("[data-sheet-field='tags']").fill("fluffy tail, glowing mark")
    ok(used(3) == "레퍼런스: 하람 · 기본 시트", "without a picture it is not used yet")
    own = io.BytesIO()
    Image.new("RGB", (640, 480), (200, 60, 160)).save(own, "PNG")
    with page.expect_file_chooser() as chooser:
        haram.locator("[data-sheet='2'] [data-sheet-upload]").click()
    chooser.value.set_files({"name": "tail.png", "mimeType": "image/png", "buffer": own.getvalue()})
    page.wait_for_selector("#cast-list img[data-sheet-img='1:2']")
    mine = cast()[0]["sheets"][1]
    ok((mine["name"], mine["slot"], mine["tags"], mine["width"], "made" in mine) == ("꼬리", "tag", "fluffy tail, glowing mark", 640, False) and "‘꼬리’ 시트를 넣었어" in page.inner_text("#toast"), "the picture is kept with its name and tags, as the user's own")
    ok(used(3) == "레퍼런스: 하람 · ‘꼬리’ 시트" and used(0) == "레퍼런스: 하람 · 기본 시트", "a panel with one of its tags gets it; the others do not")
    # the planner is told about the outfit sheet, never about the user's own
    plan_start = len(mocks.grok)
    page.click("#ai-plan")
    wait_idle(page)
    asked = " ".join(g["text"] for g in mocks.grok[plan_start:])
    ok('"sheets":[{"slot":"outfit","tags":"blue soccer uniform, white shorts"}]' in asked.replace('\\"', '"') and "fluffy tail" not in asked and "glowing mark" not in asked,
       "the planner sees the outfit sheet's tags; the user's tag sheet stays on this device")
    # a sheet is taken away again; the pictures survive a reload
    settle(page)
    page.reload()
    page.wait_for_selector("#page-svg polygon.panel-frame")
    ok(len(cast()[0].get("sheets", [])) == 2 and page.locator("#cast-list img[data-sheet-img='1:2']").count() == 1, "the sheets come back after a reload")
    page.locator("#cast-list .cast-item").first.locator("[data-sheet='2'] [data-sheet-remove]").click()
    ok(len(cast()[0]["sheets"]) == 1 and any("‘꼬리’ 시트를 지울까" in d for d in dialogs), "a sheet with a picture is removed after asking")
    # one sheet drawn again by its own button
    drawn = len(mocks.novelai)
    page.locator("#cast-list .cast-item").first.locator("[data-sheet='1'] [data-sheet-draw]").click()
    toast_has("시트 1/1장을 그렸어")
    wait_idle(page)
    ok(len(mocks.novelai) == drawn + 1 and "{{blue soccer uniform}}" in mocks.novelai[-1]["parameters"]["v4_prompt"]["caption"]["char_captions"][0]["char_caption"], "✦ 다시 그리기 draws that one sheet again")
    page.screenshot(path=str(SHOTS / "v619_sheets.png"), full_page=False)
    mocks.cast_sheets = None
    ok(not errors, f"no page errors: {errors[:3]}")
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
        run_update(browser, url, mocks)
        run_cut(browser, url, mocks)
        run_steps(browser, url, mocks)
        run_phone_tools(browser, url, mocks)
        run_save_desktop(browser, url, mocks)
        run_helper(browser, url, mocks)
        run_look_negative(browser, url, mocks)
        run_fix(browser, url, mocks)
        run_v614(browser, url, mocks)
        run_storage(browser, url, mocks)
        run_v615(browser, url, mocks)
        run_v616(browser, url, mocks)
        run_v617(browser, url, mocks)
        run_v618(browser, url, mocks)
        run_v619(browser, url, mocks)
        browser.close()
    server.shutdown()
    print(f"PASS: {checks} browser checks (desktop + phone, Gemini/Grok/NovelAI mocked). Screenshots in {SHOTS}")


if __name__ == "__main__":
    main()
