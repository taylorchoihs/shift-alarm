import { DAY, addDays, at, hhmm, ymd } from "../time.ts";
import type { Settings, Shift } from "./types.ts";
import { crew, crewLine, friendsLine, friendsOn } from "./team.ts";

export const RING_MIN = 30; // stop ringing after this many minutes without dismissal

type Sched = Pick<Settings, "shifts" | "days" | "before" | "recheck" | "wake"> & Partial<Pick<Settings, "team" | "friends">>;
export interface Dismissal { round: 1 | 2; at?: number }
export interface Due { date: string; code: string; shift: Shift & { start: string }; alarm: string; mins: number; round: 1 | 2 }

// the wake-up alarm that should be ringing at `now`, or null.
// offs[date]: {round: 1, at} after the first dismissal, {round: 2} when fully done.
// Round 2 is the "didn't fall back asleep?" check that starts `recheck` minutes after the first dismissal.
export function due(cfg: Sched, now: number, offs: Record<string, Dismissal | number | null> = {}): Due | null {
  if (cfg.wake === false) return null; // only the leave-home alerts (departure.ts)
  for (const n of [-1, 0, 1]) { // an alarm can fall on the day before its shift, or ring past midnight
    const date = addDays(ymd(now), n);
    const code = cfg.days[date];
    const shift = code ? cfg.shifts[code] : undefined;
    if (!code || !shift?.start) continue;
    const alarmAt = at(date, shift.start) - cfg.before * 60e3;
    const off = offs[date];
    const recheck = cfg.recheck ?? 10;
    let round: 1 | 2 = 1, from = alarmAt;
    if (typeof off === "object" && off?.round === 1 && off.at && recheck > 0) (round = 2), (from = off.at + recheck * 60e3);
    else if (off) continue; // done, or a dismissal saved by the first version (a bare number)
    const mins = Math.floor((now - from) / 60e3);
    if (mins >= 0 && mins < RING_MIN) return { date, code, shift: shift as Due["shift"], alarm: hhmm(alarmAt), mins, round };
  }
  return null;
}

// a dismissal tap: round 1 ends on the first tap; round 2 ends on a tap once the check alarm has started
export function dismiss(prev: Dismissal | null, recheck: number, now: number): { next: Dismissal; done: boolean } {
  const done = recheck === 0 || prev?.round === 2 || (prev?.round === 1 && now >= (prev.at ?? 0) + recheck * 60e3);
  return { next: done ? { round: 2 } : prev ?? { round: 1, at: now }, done };
}

// shifts that matter around `now`: [{date, code, startMs, endMs}]; night shifts end the next day
export function shiftsAround(cfg: Pick<Settings, "shifts" | "days">, now: number, from = -1, to = 1) {
  const out: { date: string; code: string; startMs: number; endMs: number }[] = [];
  for (let n = from; n <= to; n++) {
    const date = addDays(ymd(now), n), code = cfg.days[date], s = code ? cfg.shifts[code] : undefined;
    if (!code || !s?.start || !s.end) continue;
    const startMs = at(date, s.start);
    let endMs = at(date, s.end);
    if (endMs <= startMs) endMs += DAY;
    out.push({ date, code, startMs, endMs });
  }
  return out;
}

// Apple Calendar subscription feed
const text = (s: string) => s.replace(/[\\;,]/g, (c) => "\\" + c).replace(/\r/g, "").replace(/\n/g, "\\n"); // iCalendar TEXT escaping
// RFC 5545 3.1: content lines over 75 octets are folded (CRLF + space), never inside a character; some apps cut or drop long lines
const enc = new TextEncoder();
const fold = (line: string) => {
  let out = "", n = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (n + b > 75) (out += "\r\n "), (n = 1);
    out += ch; n += b;
  }
  return out;
};
export function ics(cfg: Sched, now: number) {
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const out = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//commute-alarm//KO", "CALSCALE:GREGORIAN", "X-WR-CALNAME:근무 스케줄", "X-WR-TIMEZONE:Asia/Seoul",
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"]; // ask subscribers to re-fetch hourly so a new roster shows up soon
  for (const [date, code] of Object.entries(cfg.days).sort()) {
    const shift = cfg.shifts[code] ?? {};
    // the note: alarm, then the followed coworkers, then everyone on duty, as blocks separated by a blank line
    const fs = friendsOn({ team: {}, ...cfg }, date), friends = fs.length ? "같이 볼 동료\n" + friendsLine(fs, "\n", code) : "";
    out.push("BEGIN:VEVENT", `UID:${date}@commute-alarm`, `DTSTAMP:${stamp(now)}`);
    if (shift.start && shift.end) {
      const s = at(date, shift.start);
      let e = at(date, shift.end);
      if (e <= s) e += DAY;
      const desc = [cfg.wake === false ? "" : `알람 ${hhmm(s - cfg.before * 60e3)}`, friends, crewLine(crew({ team: {}, ...cfg }, date), "\n")].filter(Boolean).join("\n\n");
      out.push(`DTSTART:${stamp(s)}`, `DTEND:${stamp(e)}`, `SUMMARY:${text(code)} 근무`, ...(desc ? [`DESCRIPTION:${text(desc)}`] : []));
    } else {
      out.push(`DTSTART;VALUE=DATE:${date.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${addDays(date, 1).replace(/-/g, "")}`,
        `SUMMARY:${text(code)}`, "TRANSP:TRANSPARENT", ...(friends ? [`DESCRIPTION:${text(friends)}`] : []));
    }
    out.push("END:VEVENT");
  }
  out.push("END:VCALENDAR");
  return out.map(fold).join("\r\n") + "\r\n";
}

// Limits on what one account may store: the cron loads every account's rows each minute, so one oversized roster
// would slow everyone's alarm. `days`/`team` are what is being saved, `had` the team roster already stored.
export function checkRoster(today: string, days: Record<string, unknown>, team: Record<string, Record<string, unknown>> = {}, had: Record<string, Record<string, unknown>> = {}) {
  const from = addDays(today, -35), to = addDays(today, 366);
  const real = (d: string) => { const t = Date.parse(d); return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === d; };
  const bad = [...Object.keys(days), ...Object.keys(team)].find((d) => !real(d) || d < from || d > to);
  if (bad) throw new Error(`${bad}: 날짜는 35일 전부터 1년 뒤까지만 넣을 수 있어요`);
  const crowded = Object.keys(team).find((d) => Object.keys({ ...had[d], ...team[d] }).length > 200);
  if (crowded) throw new Error(`${crowded}: 팀 근무표는 하루에 200명까지 넣을 수 있어요`);
}

// every code a day uses must exist; throws a user-readable message
export function checkDays(shifts: Record<string, Shift>, days: Record<string, string>) {
  for (const [date, code] of Object.entries(days)) if (!shifts[code]) throw new Error(`${date}의 코드 ${code}가 근무 코드 목록에 없어요`);
}
