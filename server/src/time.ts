// Everything runs on Korea time (Jeju). Dates are "YYYY-MM-DD" strings in KST, times "HH:MM".
export const DAY = 864e5;
const KST = 9 * 3600e3;

export const ymd = (ms: number) => new Date(ms + KST).toISOString().slice(0, 10);
export const hhmm = (ms: number) => new Date(ms + KST).toISOString().slice(11, 16);
export const at = (date: string, time: string) => Date.parse(`${date}T${time}:00+09:00`);
export const addDays = (date: string, n: number) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
export const weekday = (date: string) => "일월화수목금토"[new Date(date).getUTCDay()];
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
