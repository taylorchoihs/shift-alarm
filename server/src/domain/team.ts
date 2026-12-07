// Who else works on a given day, from the coworker roster the person uploaded (Settings.team).
import type { Settings } from "./types.ts";

export interface CrewGroup { code: string; start?: string; end?: string; names: string[]; same: boolean }

// coworkers on duty that day, grouped by shift code, earliest start first; same = the person's own code
export function crew(s: Pick<Settings, "shifts" | "days" | "team">, date: string): CrewGroup[] {
  const mine = s.days[date], byCode = new Map<string, string[]>();
  for (const [name, code] of Object.entries(s.team[date] ?? {})) {
    if (!s.shifts[code]?.start) continue; // day off, or a code we don't know the hours of
    byCode.set(code, [...(byCode.get(code) ?? []), name]);
  }
  return [...byCode].map(([code, names]) => ({ code, ...s.shifts[code], names: names.sort(), same: code === mine }))
    .sort((a, b) => (a.start! + a.end!).localeCompare(b.start! + b.end!) || a.code.localeCompare(b.code));
}

// "같이 근무 13명 · H18 08:00~18:00 (나랑 같음): 오한별5, 백이슬 · H16 08:00~17:00: 이바다"
export function crewLine(groups: CrewGroup[], sep = " · ") {
  if (!groups.length) return "";
  const total = groups.reduce((n, g) => n + g.names.length, 0);
  return [`같이 근무 ${total}명`, ...groups.map((g) => `${g.code} ${g.start}~${g.end}${g.same ? " (나랑 같음)" : ""}: ${g.names.join(", ")}`)].join(sep);
}

// Coworkers the person picked to follow ("같이 볼 동료"): their hours each day, from the same private roster.
export interface FriendDay { name: string; code: string; start?: string; end?: string }
// rosters number people who share a name (박나래2); a picked "박나래" matches that row
export const baseName = (n: string) => n.trim().replace(/\d+$/, "");
export function friendsOn(s: Pick<Settings, "shifts" | "team" | "friends">, date: string): FriendDay[] {
  const day = s.team[date] ?? {};
  return (s.friends ?? []).flatMap((f) => {
    const person = f in day ? f : Object.keys(day).find((p) => baseName(p) === baseName(f)); // shortcut: two "박나래n" rows → first wins; pick the exact roster name then
    return person ? [{ name: baseName(f), code: day[person], ...s.shifts[day[person]] }] : []; // not on that day's roster → left out
  });
}
// "장미르 08:00~18:00 (나랑 같음) · 정다솜 쉬는 날"; mine = the person's own code that day
export const friendsLine = (fs: FriendDay[], sep = " · ", mine?: string) =>
  fs.map((f) => `${f.name} ${f.start ? `${f.start}~${f.end}${f.code === mine ? " (나랑 같음)" : ""}` : "쉬는 날"}`).join(sep);
