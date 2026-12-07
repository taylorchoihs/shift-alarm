// The settings web page's text formats ↔ the domain shapes. The app API uses structured JSON instead (api.ts).
import type { BackOption, Commute, GoOption, LatLng, Settings, Shift } from "../domain/types.ts";
import { checkDays } from "../domain/schedule.ts";
import { addDays } from "../time.ts";

const TIME = "(?:[01]\\d|2[0-3]):[0-5]\\d";
const lines = (t: unknown) => String(t ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
export type Form = Record<string, string | undefined>;

// form text → settings (days are merged by the caller); throws a user-readable message on bad input
export function parse(form: Form): Omit<Settings, "home" | "work"> {
  const shifts: Record<string, Shift> = {};
  for (const line of lines(form.shifts)) {
    const m = line.match(new RegExp(`^(\\S+)(?:\\s+(${TIME})\\s*[-~]\\s*(${TIME}))?$`));
    if (!m) throw new Error(`근무 코드 형식 오류: "${line}" (예: D 07:00-15:00, 쉬는 날은 OFF처럼 코드만)`);
    shifts[m[1].toUpperCase()] = m[2] ? { start: m[2], end: m[3] } : {};
  }
  const before = Number(form.before);
  if (!Number.isInteger(before) || before < 0 || before > 600) throw new Error("알람은 출근 0~600분 전 사이로 넣어주세요");
  const recheck = Number(form.recheck ?? 10);
  if (!Number.isInteger(recheck) || recheck < 0 || recheck > 60) throw new Error("확인 알람은 해제 후 0~60분 사이로 넣어주세요 (0이면 끔)");
  const days: Record<string, string> = {};
  for (const line of lines(form.days)) {
    const m = line.match(/^(\d{4}-\d\d-\d\d)(?:\s*\(.\))?\s+(\S+)$/);
    if (!m || isNaN(Date.parse(m[1]))) throw new Error(`스케줄 형식 오류: "${line}" (예: 2026-12-01 D)`);
    days[m[1]] = m[2].toUpperCase();
  }
  checkDays(shifts, days);
  return { shifts, before, recheck, days, team: parseTeam(form.team, shifts, form.self), commute: parseCommute(form), wake: form.wake !== "off" }; // missing wake → on, for older forms
}

// coworker roster textarea, one person per line: 이름 시작날짜 코드 코드 …  (codes for consecutive days from that date)
// the person's own row (self) is skipped: their days come from the days field
export function parseTeam(text: unknown, shifts: Record<string, Shift>, self = ""): Settings["team"] {
  const team: Settings["team"] = {};
  for (const line of lines(text)) {
    const m = line.match(/^(.+?)\s+(\d{4}-\d\d-\d\d)\s+(\S.*)$/);
    if (!m || isNaN(Date.parse(m[2]))) throw new Error(`팀 근무표 형식 오류: "${line.slice(0, 40)}" (예: 이바다 2026-12-01 휴 I13 H16)`);
    const name = m[1].trim().slice(0, 30);
    if (name === self.trim()) continue;
    m[3].split(/\s+/).forEach((raw, i) => {
      const code = raw.toUpperCase();
      if (!shifts[code]) throw new Error(`팀 근무표 ${name}의 ${addDays(m[2], i)} 코드 ${code}가 근무 코드 목록에 없어요`);
      (team[addDays(m[2], i)] ??= {})[name] = code;
    });
  }
  return team;
}
// back to text: one line per person per run of consecutive dates, from `from` on
export function teamText(team: Settings["team"], from: string) {
  const byPerson = new Map<string, [string, string][]>();
  for (const date of Object.keys(team).filter((d) => d >= from).sort())
    for (const [name, code] of Object.entries(team[date])) byPerson.set(name, [...(byPerson.get(name) ?? []), [date, code]]);
  const out: string[] = [];
  for (const [name, days] of byPerson) {
    let start = days[0][0], codes: string[] = [];
    days.forEach(([date, code], i) => {
      if (i && addDays(days[i - 1][0], 1) !== date) (out.push(`${name} ${start} ${codes.join(" ")}`), (start = date), (codes = []));
      codes.push(code);
    });
    out.push(`${name} ${start} ${codes.join(" ")}`);
  }
  return out.join("\n");
}

// commute textareas, one option per line:
//   출근: 정류장ID 노선 집→정류장분 탑승분 하차후도보분 [내릴정류장ID] # 이름   (노선: 201/202, 전부면 *)
//   퇴근: 정류장ID 노선 회사→정류장분 # 이름
export function parseCommute(f: Form): Commute | null {
  const options = (text: unknown, n: number, label: string) => lines(text).map((line) => {
    const [body, name = ""] = line.split(/\s*#\s*/, 2);
    const t = body.split(/\s+/);
    const dest = n === 3 && t.length === n + 3 && /^\d{9}$/.test(t.at(-1)!) ? t.pop() : undefined;
    const nums = t.slice(2).map(Number);
    if (t.length !== n + 2 || !/^\d{9}$/.test(t[0]) || !/^(\*|[\w-]{1,10}([/,][\w-]{1,10})*)$/.test(t[1]) || nums.some((x) => !Number.isInteger(x) || x < 0 || x > 180))
      throw new Error(`${label} 경로 형식 오류: "${line}" (예: ${n === 3 ? "405000153 201/202 5 20 5 # 터미널" : "405000153 201 3 # 회사 앞"})`);
    return { stop: t[0], routes: t[1] === "*" ? [] : t[1].split(/[/,]/), name: name.slice(0, 40), nums, ...(dest && { dest }) };
  });
  const go: GoOption[] = options(f.go_options, 3, "출근").map(({ nums: [walk, ride, walkAfter], ...o }) => ({ ...o, walk, ride, walkAfter }));
  const back: BackOption[] = options(f.back_options, 1, "퇴근").map(({ nums: [walk], stop, routes, name }) => ({ stop, routes, name, walk }));
  const margin = Number(f.go_margin ?? 10);
  if (!Number.isInteger(margin) || margin < 0 || margin > 180) throw new Error("출근 여유는 0~180분 사이로 넣어주세요");
  return go.length || back.length ? { margin, go, back } : null;
}

export const optionLines = (c: Commute | null) => ({
  go: c?.go.map((o) => `${o.stop} ${o.routes.join("/") || "*"} ${o.walk} ${o.guessRide ?? o.ride} ${o.walkAfter}${o.dest ? ` ${o.dest}` : ""}${o.name ? ` # ${o.name}` : ""}`).join("\n") ?? "",
  back: c?.back.map((o) => `${o.stop} ${o.routes.join("/") || "*"} ${o.walk}${o.name ? ` # ${o.name}` : ""}`).join("\n") ?? "",
});

// "lat,lng" ↔ LatLng; junk becomes null
export const coords = (v: unknown): LatLng | null => {
  const m = String(v ?? "").match(/^\s*(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/);
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
};
export const coordsText = (p: LatLng | null) => (p ? `${p.lat},${p.lng}` : "");

export const shiftsText = (shifts: Record<string, Shift>) => Object.entries(shifts).map(([c, s]) => (s.start ? `${c} ${s.start}-${s.end}` : c)).join("\n");
