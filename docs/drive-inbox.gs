/* Manga Tag Studio · 친구 작업 모으기 (Google Apps Script)
 *
 * 친구용 링크로 들어온 사람이 만든 소설·플롯·만화 페이지·그림을 내 구글 드라이브의
 * "만화 스튜디오 공유 / 친구 이름 / 날짜" 폴더에 넣어 주는 작은 우편함이야.
 *
 * 1. script.google.com → 새 프로젝트 → 이 코드를 전부 붙여 넣기
 * 2. 위쪽 함수 목록에서 setup 을 고르고 ▶ 실행 → 권한 허용 (내 드라이브에 폴더를 만들어)
 * 3. 배포 → 새 배포 → 유형: 웹 앱 → 실행: 나 / 액세스 권한: 모든 사용자 → 배포
 * 4. 나온 웹 앱 URL(…/exec)을 사이트 ⚙ → ‘친구와 같이 쓰기’에 붙여 넣기
 *
 * 코드를 고친 뒤에는: 배포 → 배포 관리 → ✏ → 버전: 새 버전 → 배포 (주소는 그대로야)
 */
const CODE = "__CODE__"; // 친구용 링크에 들어가는 코드. 이 코드를 아는 사람만 넣을 수 있어.
const ROOT = "만화 스튜디오 공유";
const MAX_BYTES = 12 * 1024 * 1024; // 파일 하나의 크기 한도
const IMAGES = /^image\/(png|jpeg|webp)$/;

function setup() {
  return root().getUrl();
}
function doGet() {
  return out({ ok: true, inbox: "manga-studio" });
}
function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (!CODE || CODE.indexOf("__") === 0) return out({ ok: false, error: "setup" });
    if (String(d.code) !== CODE) return out({ ok: false, error: "code" });
    if (d.kind === "ping") return out({ ok: true });
    const who = clean(d.who, 40) || "친구",
      name = clean(d.name, 120);
    if (!name) return out({ ok: false, error: "name" });
    let blob;
    if (d.kind === "text") blob = Utilities.newBlob(String(d.text || "").slice(0, 400000), "text/plain", name);
    else if (d.kind === "image") {
      if (!IMAGES.test(String(d.mime))) return out({ ok: false, error: "type" });
      const bytes = Utilities.base64Decode(String(d.data || ""));
      if (!bytes.length || bytes.length > MAX_BYTES) return out({ ok: false, error: "size" });
      blob = Utilities.newBlob(bytes, d.mime, name);
    } else return out({ ok: false, error: "kind" });
    const lock = LockService.getScriptLock();
    lock.waitLock(25000); // two uploads at once must not make the same folder twice
    try {
      const day = Utilities.formatDate(new Date(), "Asia/Seoul", "yyyy-MM-dd"),
        folder = sub(sub(root(), who), day);
      if (d.replace === true) {
        const old = folder.getFilesByName(name);
        while (old.hasNext()) old.next().setTrashed(true);
      }
      const file = folder.createFile(blob);
      if (d.note) file.setDescription(String(d.note).slice(0, 4000));
    } finally {
      lock.releaseLock();
    }
    return out({ ok: true });
  } catch (err) {
    return out({ ok: false, error: String((err && err.message) || err).slice(0, 200) });
  }
}
function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function clean(s, n) {
  return String(s == null ? "" : s)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
}
function root() {
  const it = DriveApp.getFoldersByName(ROOT);
  return it.hasNext() ? it.next() : DriveApp.createFolder(ROOT);
}
function sub(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
