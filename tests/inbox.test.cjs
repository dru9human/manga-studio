/* docs/drive-inbox.gs run against a pretend Drive: what a friend's page sends ends up in the right folder. */
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
let checks = 0;
const ok = (v, m) => (assert.ok(v, m), checks++), eq = (a, b, m) => (assert.deepEqual(a, b, m), checks++);
const source = fs.readFileSync(path.join(__dirname, "..", "docs", "drive-inbox.gs"), "utf8");
function drive() {
  const made = [];
  const folder = (name, parent) => {
    const f = { name, parent, folders: [], files: [],
      getFoldersByName: (n) => iter(f.folders.filter((x) => x.name === n)),
      createFolder: (n) => { const c = folder(n, f); f.folders.push(c); made.push(c.path()); return c; },
      getFilesByName: (n) => iter(f.files.filter((x) => x.name === n && !x.trashed)),
      createFile: (blob) => { const file = { ...blob, trashed: false, description: "", setTrashed(v) { this.trashed = v; }, setDescription(v) { this.description = v; } }; f.files.push(file); return file; },
      getUrl: () => "https://drive.example/" + name, path: () => (parent ? parent.path() + "/" : "") + name };
    return f;
  };
  const iter = (list) => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  const top = folder("", null);
  return { top, made, DriveApp: { getFoldersByName: top.getFoldersByName, createFolder: top.createFolder } };
}
function load(code, d = drive()) {
  let locks = 0;
  const box = { DriveApp: d.DriveApp,
    Utilities: { newBlob: (data, mime, name) => ({ data, mime, name }), base64Decode: (s) => { if (!/^[A-Za-z0-9+/=]*$/.test(s)) throw Error("bad base64"); return [...Buffer.from(s, "base64")]; }, formatDate: () => "2026-12-03" },
    LockService: { getScriptLock: () => ({ waitLock: () => locks++, releaseLock: () => locks-- }) },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) } };
  vm.createContext(box);
  vm.runInContext(source.replace("__CODE__", code) + "\nthis.api = { doPost, doGet, setup, clean };", box);
  const post = (body) => JSON.parse(box.api.doPost({ postData: { contents: typeof body === "string" ? body : JSON.stringify(body) } }).text);
  return { ...box.api, post, d, locks: () => locks };
}
const s = load("fox-1234");
eq(JSON.parse(s.doGet().text), { ok: true, inbox: "manga-studio" }, "opening the address in a browser answers");
eq(s.post({ code: "wrong", kind: "ping" }), { ok: false, error: "code" }, "a wrong code is turned away");
eq(s.post({ kind: "text", name: "a.txt", text: "x" }), { ok: false, error: "code" }, "and so is none");
eq(s.post("not json").ok, false, "a body that is not JSON is an error, not a crash");
eq(s.post({ code: "fox-1234", kind: "ping" }), { ok: true }, "the test message is accepted and stores nothing");
eq(s.d.made, [], "…no folder yet");
eq(s.post({ code: "fox-1234", who: "하람/..", kind: "text", name: "12시05분 소설.txt", text: "옛날 옛적에", note: "소설" }), { ok: true }, "a text is stored");
const dayFolder = s.d.top.folders[0].folders[0].folders[0];
eq([s.d.top.folders[0].name, s.d.top.folders[0].folders[0].name, dayFolder.name], ["만화 스튜디오 공유", "하람 ..", "2026-12-03"], "under 만화 스튜디오 공유 / the friend's name (made safe) / the day");
eq([dayFolder.files[0].name, dayFolder.files[0].data, dayFolder.files[0].mime, dayFolder.files[0].description], ["12시05분 소설.txt", "옛날 옛적에", "text/plain", "소설"], "with its name, words and note");
const png = Buffer.from("fake picture").toString("base64");
eq(s.post({ code: "fox-1234", who: "하람/..", kind: "image", mime: "image/webp", name: "그림 1-2.webp", data: png, note: "1girl" }), { ok: true }, "a picture is stored");
eq(Buffer.from(dayFolder.files[1].data).toString(), "fake picture", "…as the bytes that were sent");
s.post({ code: "fox-1234", who: "하람/..", kind: "image", mime: "image/jpeg", name: "만화 p1.jpg", data: png, replace: true });
s.post({ code: "fox-1234", who: "하람/..", kind: "image", mime: "image/jpeg", name: "만화 p1.jpg", data: png, replace: true });
eq([dayFolder.files.filter((f) => f.name === "만화 p1.jpg").length, dayFolder.files.filter((f) => f.name === "만화 p1.jpg" && !f.trashed).length, s.d.made.length], [2, 1, 3], "replace: the older page goes to the trash, one stays; folders are made once");
eq([s.post({ code: "fox-1234", kind: "image", mime: "text/html", name: "a.html", data: png }).error, s.post({ code: "fox-1234", kind: "image", mime: "image/png", name: "a.png", data: "" }).error, s.post({ code: "fox-1234", kind: "image", mime: "image/png", name: "a.png", data: "***" }).ok, s.post({ code: "fox-1234", kind: "run", name: "a" }).error, s.post({ code: "fox-1234", kind: "text", name: " / ", text: "x" }).error],
  ["type", "size", false, "kind", "name"], "only pictures and texts, with a name, are taken");
eq(s.post({ code: "fox-1234", kind: "text", name: "누구.txt", text: "x" }).ok && s.d.top.folders[0].folders[1].name, "친구", "no name: filed under 친구");
eq(s.locks(), 0, "every lock is given back");
eq(load("__CODE__").post({ code: "__CODE__", kind: "ping" }), { ok: false, error: "setup" }, "a script whose code was never set takes nothing");
ok(/^https:/.test(s.setup()) && s.clean('a\\b:c*?"<>|\n d', 50) === "a b c d", "setup makes the folder; names lose what a file name cannot hold");
console.log(`PASS: ${checks} inbox assertions`);
