"""Draws a sample page with balloons, SFX and stickers in real Chrome (SVG and canvas side by side)
so the lettering can be judged by eye.   python3 tools/preview_bubbles.py out.png"""
import sys, json, pathlib, shutil, functools, http.server, socketserver, threading
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent
out = sys.argv[1] if len(sys.argv) > 1 else "/tmp/bubbles.png"
fonts = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {"dialogue": "jua", "sfx": "hand"}
PAGE = """<!doctype html><meta charset=utf-8><link rel=stylesheet href="https://fonts.googleapis.com/css2?family=Jua&family=Poor+Story&family=Gaegu:wght@700&family=Gowun+Dodum&family=Black+Han+Sans&family=East+Sea+Dokdo&family=Nanum+Pen+Script&family=Yusei+Magic&family=Dela+Gothic+One&family=Yuji+Boku&family=Yomogi&display=swap">
<body style="margin:0;background:#666;display:flex;gap:16px;padding:16px"><svg id=s viewBox="0 0 1000 1400" width=600 height=840 style="background:#fff"></svg><canvas id=c width=1000 height=1400 style="width:600px;height:840px;background:#fff"></canvas>
<script src="/bubbles.js"></script><script>
const B = MangaBubbles, FONTS = __FONTS__;
const boxes = [{x:32,y:32,w:936,h:330},{x:32,y:382,w:936,h:560},{x:32,y:962,w:560,h:406},{x:612,y:962,w:356,h:406}];
const shade = ["#2a2a2e","#55555c","#8a8a92","#3c3c44"];
const I = (kind, text, x, y, extra={}) => ({...B.newItem(kind, text), x, y, placed:true, ...extra});
const panels = [
  [I("sfx","담력시험\\n에서…",0.2,0.28,{tone:"light",size:74,rot:-4}), I("sfx","ざっ",0.9,0.62,{size:34,rot:-12}), I("sfx","ざっ",0.72,0.86,{size:34,rot:10}), I("symbol","",0.78,0.22,{symbol:"note",size:44,tone:"light"})],
  [I("speech","이제 막 온 거잖아!",0.1,0.34,{tailAngle:0.35,tailLen:30,size:27}), I("speech","저기, 이제 돌아가자~",0.9,0.36,{tailAngle:2.6,tailLen:26,size:25}),
   I("sfx","ビクッ",0.52,0.44,{size:38,rot:-14}), I("sfx","ぎゅっ",0.66,0.62,{size:34,rot:8}), I("symbol","",0.84,0.7,{symbol:"shake",size:70,rot:12,tone:"light"}), I("symbol","",0.62,0.3,{symbol:"sweat",size:52})],
  [I("speech","조금만 더 가보-",0.86,0.22,{tailAngle:-0.2,tailLen:24}), I("speech","저번에는 앞에서 바로 돌아갔으니까",1.02,0.5,{link:true,tail:false}), I("sfx","すん",0.22,0.55,{size:44,rot:-18,tone:"light"}),
   I("thought","왜 갑자기 멈추는-",0.3,0.85,{tailAngle:-0.6,tailLen:34}), I("narration","그날 밤, 숲에서",0.24,0.1)],
  [I("speech","?",0.2,0.2,{size:40,tailAngle:1.2,tailLen:20}), I("shout","뭐야!!",0.7,0.24,{tailAngle:1.9,tailLen:40}), I("sfx","움찔",0.3,0.62,{size:38,rot:-10}), I("sfx","저벅",0.72,0.8,{size:34,rot:7,vertical:true}),
   I("symbol","",0.52,0.5,{symbol:"surprise",size:60,tone:"light"})]];
async function go(){
  const mctx = document.createElement("canvas").getContext("2d");
  const measure = (t, f) => (mctx.font = f, mctx.measureText(t).width);
  const texts = panels.flat().map(i => i.text).join("");
  for (const set of [B.DIALOGUE_FONTS[FONTS.dialogue], B.SFX_FONTS[FONTS.sfx]]) for (const fam of set.families) await document.fonts.load(`${set.weight} 30px '${fam}'`, texts).catch(()=>{});
  let svg = "";
  const ctx = document.getElementById("c").getContext("2d");
  boxes.forEach((b,i) => { svg += `<rect x=${b.x} y=${b.y} width=${b.w} height=${b.h} fill="${shade[i]}" stroke="#111" stroke-width=4 />`; ctx.fillStyle = shade[i]; ctx.fillRect(b.x,b.y,b.w,b.h); ctx.lineWidth=4; ctx.strokeStyle="#111"; ctx.strokeRect(b.x,b.y,b.w,b.h); });
  panels.forEach((items, ci) => { for (const group of B.groups(items)) { const geos = group.map(it => B.layout(it, boxes[ci], measure, FONTS)); svg += B.svgGroup(geos, ci); B.drawGroup(ctx, geos); } });
  document.getElementById("s").innerHTML = svg; document.title = "done";
}
go();
</script>"""
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path == "/preview":
            body = PAGE.replace("__FONTS__", json.dumps(fonts)).encode()
            self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
        else: super().do_GET()
server = socketserver.TCPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(ROOT)))
threading.Thread(target=server.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=shutil.which("google-chrome"), args=["--no-sandbox"])
    pg = b.new_page(viewport={"width": 1250, "height": 880}, device_scale_factor=2)
    pg.on("pageerror", lambda e: print("pageerror:", e))
    pg.goto(f"http://127.0.0.1:{server.server_address[1]}/preview")
    pg.wait_for_function("document.title === 'done'", timeout=60000)
    pg.wait_for_timeout(800)
    pg.screenshot(path=out, clip={"x": 16, "y": 16, "width": 600, "height": 840})
    b.close()
print("wrote", out)
