// Import a month's roster through the API (the same validation as the app and web page).
// run: T=<settings-link token> node scripts/import-roster.mjs roster.json [base-url]
// roster.json: { "self": "이름", "start": "YYYY-MM-DD", "newShifts": { "K19": ["11:00", "21:00"] }, "rows": { "이름": "코드 코드 …" } }
// The person's own row ("self") becomes their days; everyone else goes into their private coworker roster.
// Keep roster files out of git: they hold coworkers' names.
import { readFileSync } from "node:fs";

const [file, base = "https://commute-alarm.example.workers.dev"] = process.argv.slice(2);
const raw = (process.env.T ?? "").trim();
const token = raw.includes("t=") ? new URL(raw).searchParams.get("t") : raw; // accepts the whole settings link too
if (!file || !raw) throw new Error("usage: T=<token or settings link> node scripts/import-roster.mjs roster.json [base-url]");
if (!/^[A-Za-z0-9_-]{16,}$/.test(token ?? "")) {
  console.error("T에 설정 링크가 아닌 게 들어 있어요 (클립보드가 다른 내용으로 바뀌었을 수 있어요). 설정 페이지 주소(…/?t=…)를 다시 복사한 뒤 실행해 주세요.");
  process.exit(1);
}
const r = JSON.parse(readFileSync(file, "utf8"));
const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);

async function call(method, path, body) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const out = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${out?.error}`);
  return out;
}

const me = await call("GET", "/api/me");
const { name, days: _d, team: _t, calendarUrl: _c, busUrl: _b, ...settings } = me;
const known = new Map(settings.shifts.map((s) => [s.code, s]));
for (const [code, [start, end]] of Object.entries(r.newShifts ?? {})) known.set(code, { code, start, end });
await call("PUT", "/api/me/settings", { ...settings, shifts: [...known.values()] });

const days = {}, team = {};
for (const [person, codes] of Object.entries(r.rows))
  codes.trim().split(/\s+/).forEach((code, i) => {
    const date = addDays(r.start, i);
    if (person === r.self) days[date] = code;
    else (team[date] ??= {})[person] = code;
  });
if (!r.rows[r.self]) throw new Error(`no row for ${r.self}`);
await call("PUT", "/api/me/days", { days });
const after = await call("PUT", "/api/me/team", { team });
console.log(`${name}: shift codes ${known.size}, days ${Object.keys(days).length}, coworkers ${Object.keys(r.rows).length - 1} × ${Object.keys(team).length} days`);
console.log("calendar: send the subscribe page (calendarUrl without .ics), not the .ics itself — it only subscribes in Safari");
