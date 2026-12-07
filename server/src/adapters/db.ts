// D1 storage. Tables: users, shifts, days, routes, stop_stats, state, invites (see server/migrations).
import type { Account, BackOption, GoOption, Settings, Shift, StateStore } from "../domain/types.ts";
import type { PairStats, Stats } from "../domain/learn.ts";

const enc = new TextEncoder();
export const hash = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
export const newToken = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]!);

const KEEP_PAST_DAYS = 35; // older schedule days are dropped on save

interface UserRow {
  id: string; name: string; bark_key: string | null; push_token: string | null; cal_key: string; bus_key: string; off_key: string; created: number;
  wake: number; alarm_before: number; recheck: number; margin: number;
  home_lat: number | null; home_lng: number | null; work_lat: number | null; work_lng: number | null; friends: string;
}
interface RouteRow { user_id: string; dir: "go" | "back"; pos: number; stop: string; lines: string; walk: number; ride: number | null; walk_after: number | null; dest: string | null; name: string }

const USER_COLS = "id, name, bark_key, push_token, cal_key, bus_key, off_key, created, wake, alarm_before, recheck, margin, home_lat, home_lng, work_lat, work_lng, friends";

// load full accounts for the given user rows: 3 queries however many users
async function assemble(db: D1Database, rows: UserRow[]): Promise<Account[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id), qs = ids.map(() => "?").join(",");
  const [shifts, days, routes, team] = await db.batch([
    db.prepare(`SELECT user_id, code, start, "end" FROM shifts WHERE user_id IN (${qs})`).bind(...ids),
    db.prepare(`SELECT user_id, date, code FROM days WHERE user_id IN (${qs}) ORDER BY date`).bind(...ids),
    db.prepare(`SELECT * FROM routes WHERE user_id IN (${qs}) ORDER BY dir, pos`).bind(...ids),
    db.prepare(`SELECT user_id, date, person, code FROM team_days WHERE user_id IN (${qs}) ORDER BY date, person`).bind(...ids),
  ]);
  return rows.map((u) => {
    const mine = <T extends { user_id: string }>(r: D1Result) => (r.results as unknown as T[]).filter((x) => x.user_id === u.id);
    const rs = mine<RouteRow>(routes);
    const go: GoOption[] = rs.filter((r) => r.dir === "go").map((r) => ({
      stop: r.stop, routes: r.lines ? r.lines.split("/") : [], walk: r.walk, ride: r.ride ?? 0, walkAfter: r.walk_after ?? 0, name: r.name, ...(r.dest && { dest: r.dest }),
    }));
    const back: BackOption[] = rs.filter((r) => r.dir === "back").map((r) => ({ stop: r.stop, routes: r.lines ? r.lines.split("/") : [], walk: r.walk, name: r.name }));
    const settings: Settings = {
      shifts: Object.fromEntries(mine<{ user_id: string; code: string; start: string | null; end: string | null }>(shifts)
        .map((s) => [s.code, s.start ? { start: s.start, end: s.end ?? undefined } : {}])),
      days: Object.fromEntries(mine<{ user_id: string; date: string; code: string }>(days).map((d) => [d.date, d.code])),
      team: mine<{ user_id: string; date: string; person: string; code: string }>(team)
        .reduce<Settings["team"]>((t, r) => ((t[r.date] ??= {})[r.person] = r.code, t), {}),
      wake: u.wake !== 0, before: u.alarm_before, recheck: u.recheck,
      commute: go.length || back.length ? { margin: u.margin, go, back } : null,
      home: u.home_lat != null && u.home_lng != null ? { lat: u.home_lat, lng: u.home_lng } : null,
      work: u.work_lat != null && u.work_lng != null ? { lat: u.work_lat, lng: u.work_lng } : null,
      friends: JSON.parse(u.friends),
    };
    return { id: u.id, name: u.name, calKey: u.cal_key, busKey: u.bus_key, offKey: u.off_key, barkKey: u.bark_key, pushToken: u.push_token, created: u.created, settings };
  });
}
const one = async (db: D1Database, where: string, ...args: unknown[]) =>
  (await assemble(db, (await db.prepare(`SELECT ${USER_COLS} FROM users WHERE ${where}`).bind(...args).all<UserRow>()).results))[0] ?? null;

export const userByToken = async (db: D1Database, token: string | null | undefined) => (token ? one(db, "token_hash = ?", await hash(token)) : null);
export const userByKey = (db: D1Database, kind: "cal" | "bus" | "off", key: string | null) =>
  key ? one(db, `${kind}_key = ?`, key) : Promise.resolve(null);
export const userById = (db: D1Database, id: string) => one(db, "id = ?", id);
export const allUsers = async (db: D1Database) => assemble(db, (await db.prepare(`SELECT ${USER_COLS} FROM users ORDER BY created`).all<UserRow>()).results);

export async function createUser(db: D1Database, name: string, token = newToken()) {
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO users (id, token_hash, name, cal_key, bus_key, off_key, created) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, await hash(token), name, crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), Date.now()).run();
  return { id, token };
}
export async function resetToken(db: D1Database, id: string) {
  const token = newToken();
  await db.prepare("UPDATE users SET token_hash = ? WHERE id = ?").bind(await hash(token), id).run();
  return token;
}
// a shared link leaked: new calendar, bus and dismiss keys (old subscriptions and links stop working)
export const rotateKeys = (db: D1Database, id: string) => db.prepare("UPDATE users SET cal_key = ?, bus_key = ?, off_key = ? WHERE id = ?")
  .bind(crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), id).run();
export const setFriends = (db: D1Database, id: string, names: string[]) => db.prepare("UPDATE users SET friends = ? WHERE id = ?").bind(JSON.stringify(names), id).run();
export const setBarkKey = (db: D1Database, id: string, key: string | null) => db.prepare("UPDATE users SET bark_key = ? WHERE id = ?").bind(key, id).run();
export const deleteUser = (db: D1Database, id: string) => db.batch(["state", "shifts", "days", "routes", "team_days"].map((t) => db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(id))
  .concat(db.prepare("DELETE FROM users WHERE id = ?").bind(id)));

export type TeamPatch = Record<string, Record<string, string | null>>; // date → person → code (null removes)

// replace everything but the days and team; those are merged in (null removes one) and pruned; one transaction
export async function saveSettings(db: D1Database, id: string, s: Omit<Settings, "days" | "team" | "friends">, days: Record<string, string | null>, today: string, team: TeamPatch = {}) {
  const cutoff = new Date(Date.parse(today) - KEEP_PAST_DAYS * 864e5).toISOString().slice(0, 10);
  const c = s.commute;
  const route = (dir: "go" | "back", pos: number, o: GoOption | BackOption) => db.prepare(
    "INSERT INTO routes (user_id, dir, pos, stop, lines, walk, ride, walk_after, dest, name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, dir, pos, o.stop, o.routes.join("/"), o.walk, "ride" in o ? o.ride : null, "walkAfter" in o ? o.walkAfter : null, ("dest" in o && o.dest) || null, o.name);
  const codes = Object.keys(s.shifts);
  await db.batch([
    db.prepare("UPDATE users SET wake = ?, alarm_before = ?, recheck = ?, margin = ?, home_lat = ?, home_lng = ?, work_lat = ?, work_lng = ? WHERE id = ?")
      .bind(s.wake ? 1 : 0, s.before, s.recheck, c?.margin ?? 10, s.home?.lat ?? null, s.home?.lng ?? null, s.work?.lat ?? null, s.work?.lng ?? null, id),
    db.prepare("DELETE FROM shifts WHERE user_id = ?").bind(id),
    ...Object.entries(s.shifts).map(([code, sh]: [string, Shift]) => db.prepare('INSERT INTO shifts (user_id, code, start, "end") VALUES (?, ?, ?, ?)').bind(id, code, sh.start ?? null, sh.end ?? null)),
    ...Object.entries(days).map(([date, code]) => code
      ? db.prepare("INSERT OR REPLACE INTO days (user_id, date, code) VALUES (?, ?, ?)").bind(id, date, code)
      : db.prepare("DELETE FROM days WHERE user_id = ? AND date = ?").bind(id, date)),
    db.prepare("DELETE FROM days WHERE user_id = ? AND date < ?").bind(id, cutoff),
    ...Object.entries(team).flatMap(([date, people]) => Object.entries(people).map(([person, code]) => code
      ? db.prepare("INSERT OR REPLACE INTO team_days (user_id, date, person, code) VALUES (?, ?, ?, ?)").bind(id, date, person, code)
      : db.prepare("DELETE FROM team_days WHERE user_id = ? AND date = ? AND person = ?").bind(id, date, person))),
    db.prepare("DELETE FROM team_days WHERE user_id = ? AND date < ?").bind(id, cutoff),
    // a code removed from the list takes its days with it
    db.prepare(`DELETE FROM days WHERE user_id = ? AND code NOT IN (${codes.map(() => "?").join(",") || "''"})`).bind(id, ...codes),
    db.prepare("DELETE FROM routes WHERE user_id = ?").bind(id),
    ...(c?.go ?? []).map((o, i) => route("go", i, o)),
    ...(c?.back ?? []).map((o, i) => route("back", i, o)),
  ]);
}

export const INVITE_TRIES = 10; // wrong invite codes per address per hour, so codes can't be guessed in bulk

// one use of an invite: "bad" when the code is unknown or used up, "blocked" after too many wrong tries from this address
export async function useInvite(db: D1Database, code: unknown, ip: string): Promise<"ok" | "bad" | "blocked"> {
  const key = "join-fail:" + ip;
  if (Number(await stateOf(db, "").get(key)) >= INVITE_TRIES) return "blocked";
  const r = await db.prepare("UPDATE invites SET uses_left = uses_left - 1 WHERE code = ? AND uses_left > 0").bind(String(code ?? "").trim().toUpperCase()).run();
  if (r.meta.changes === 1) return "ok";
  await bump(db, "", key, 3600);
  return "bad";
}
export const addInvite = (db: D1Database, code: string, uses: number) => db.prepare("INSERT OR REPLACE INTO invites (code, uses_left) VALUES (?, ?)").bind(code, uses).run();
export const invites = async (db: D1Database) => (await db.prepare("SELECT * FROM invites").all<{ code: string; uses_left: number }>()).results;

// short-lived per-user state; user "" holds state shared by everyone (bus tracking, health)
export const stateOf = (db: D1Database, userId: string): StateStore => ({
  async get(key, type) {
    const r = await db.prepare("SELECT value FROM state WHERE user_id = ? AND key = ? AND expires > ?").bind(userId, key, Date.now()).first<{ value: string }>();
    return r ? (type === "json" ? JSON.parse(r.value) : r.value) : null;
  },
  put: (key, value, opts) => db.prepare("INSERT OR REPLACE INTO state (user_id, key, value, expires) VALUES (?, ?, ?, ?)")
    .bind(userId, key, value, Date.now() + (opts?.expirationTtl ?? 86400) * 1000).run(),
});
// add one to a counter in one statement (parallel requests can't both read the old value); returns the new count
export async function bump(db: D1Database, userId: string, key: string, ttlSec: number) {
  const now = Date.now();
  const r = await db.prepare(`INSERT INTO state (user_id, key, value, expires) VALUES (?, ?, '1', ?)
    ON CONFLICT (user_id, key) DO UPDATE SET value = CASE WHEN expires > ? THEN CAST(value AS INTEGER) + 1 ELSE 1 END,
      expires = CASE WHEN expires > ? THEN expires ELSE excluded.expires END RETURNING value`).bind(userId, key, now + ttlSec * 1000, now, now).first<{ value: string }>();
  return Number(r!.value);
}
export const pruneState = (db: D1Database) => db.prepare("DELETE FROM state WHERE expires < ?").bind(Date.now()).run();

// measured bus stats, shared per stop pair
export async function loadStats(db: D1Database): Promise<Stats> {
  const rows = (await db.prepare("SELECT origin, dest, ride, early FROM stop_stats").all<{ origin: string; dest: string; ride: string; early: string }>()).results;
  return Object.fromEntries(rows.map((r) => [`${r.origin}>${r.dest}`, { ride: JSON.parse(r.ride), early: JSON.parse(r.early) }]));
}
export const saveStats = (db: D1Database, changed: Record<string, PairStats>) => {
  const stmts = Object.entries(changed).map(([k, st]) => {
    const [origin, dest] = k.split(">");
    return db.prepare("INSERT OR REPLACE INTO stop_stats (origin, dest, ride, early) VALUES (?, ?, ?, ?)").bind(origin, dest, JSON.stringify(st.ride), JSON.stringify(st.early));
  });
  return stmts.length ? db.batch(stmts) : Promise.resolve([]);
};
