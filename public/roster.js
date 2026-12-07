// Roster photo helpers shared by the settings page and the upload page. Plain browser JS; tests import `review` directly.

// resize a photo to ≤2400px JPEG base64 (the extract API takes base64 JPEG, ≤4 photos)
export const shrink = (file) => new Promise((ok, no) => {
  const img = new Image();
  img.onload = () => {
    // small screenshots are enlarged (up to 2x): a dense roster column is only ~35px wide in a phone capture, and cells slip
    const s = Math.min(2, 2400 / Math.max(img.width, img.height)), c = document.createElement("canvas");
    c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(img.src);
    ok(c.toDataURL("image/jpeg", 0.85).split(",")[1]);
  };
  img.onerror = () => no(new Error(file.name + "을(를) 열 수 없어요 (사진 파일만 돼요)"));
  img.src = URL.createObjectURL(file);
});

const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const up = (c) => String(c ?? "").trim().toUpperCase(); // the web form saves codes upper-cased
const time = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v ?? "") ? v : null);

// What a photo extraction would change for this account (GET /api/me + POST /api/extract → the PUTs to make).
// Existing codes keep their times; codes we don't know yet come back in `newShifts` for the person to confirm.
export function review(me, ex, self = me.name) {
  const known = new Set(me.shifts.map((s) => s.code));
  const fromPhoto = new Map(ex.shifts.filter((s) => up(s.code)).map((s) => [up(s.code), s]));
  const days = {}, team = {};
  for (const { date, code } of ex.days) if (up(code)) days[date] = up(code);
  for (const p of ex.team) {
    const name = p.name.trim();
    if (!name || name === self) continue;
    p.codes.trim().split(/\s+/).forEach((code, i) => { if (up(code)) (team[addDays(p.start, i)] ??= {})[name] = up(code); });
  }
  const used = new Set([...Object.values(days), ...Object.values(team).flatMap(Object.values)]);
  const newShifts = [...new Set([...fromPhoto.keys(), ...used])].filter((c) => !known.has(c))
    .map((code) => ({ code, start: time(fromPhoto.get(code)?.start), end: time(fromPhoto.get(code)?.end) }));
  const changed = Object.keys(days).filter((d) => me.days[d] !== days[d]).length;
  return { days, team, newShifts, changed, people: new Set(Object.values(team).flatMap(Object.keys)).size };
}
