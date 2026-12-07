// The every-minute cron: measure buses, ring wake-up alarms, send leave-home alerts.
import { allUsers, loadStats, pruneState, saveStats, stateOf } from "./adapters/db.ts";
import { memoArrivals } from "./adapters/jeju.ts";
import { departureTick } from "./domain/departure.ts";
import { apply, observe, pairsToWatch, record, type Stats, type Track } from "./domain/learn.ts";
import { due, shiftsAround, type Dismissal } from "./domain/schedule.ts";
import type { Account, GetArrivals, Notice } from "./domain/types.ts";
import { addDays, ymd } from "./time.ts";
import { alertAdmin, channelOf, deliver } from "./notify.ts";

export const TEST_RINGS = 5; // test alarm: one push a minute, louder each time, like the real escalation
export const testAlarm = (base: string, a: Account, n: number): Notice => ({
  kind: "alarm", group: "alarm", loudness: 2 + 2 * n, title: "🔔 테스트 알람", body: `${n + 1}/${TEST_RINGS}번째 · 점점 커져요. 눌러서 끄기`,
  url: `${base}/off?k=${a.offKey}&d=test`,
});
const WATCH_BEFORE = 120 * 60e3, WATCH_AFTER = 30 * 60e3; // measure buses around each go-to-work trip

export async function runCron(env: Env, now: number) {
  const get = memoArrivals();
  const users = await allUsers(env.DB);
  let stats: Stats = {};
  try { stats = await learn(env, users, now, get); } catch (e) { await alertAdmin(env, "measure failed", e); }
  // one person's failure must not stop anyone else's alarm
  const results = await Promise.allSettled(users.map((a) => tick(env, a, now, get, stats)));
  for (const [i, r] of results.entries()) if (r.status === "rejected") await alertAdmin(env, `notify failed for ${users[i].name}`, r.reason);
  await stateOf(env.DB, "").put("health", JSON.stringify({ lastRun: now, users: users.length, failed: results.filter((r) => r.status === "rejected").length }), { expirationTtl: 7 * 86400 });
  if (new Date(now).getUTCMinutes() === 0) await pruneState(env.DB);
}

// watch every stop pair someone is about to ride, once, however many people share it
async function learn(env: Env, users: Account[], now: number, get: GetArrivals): Promise<Stats> {
  const stats = await loadStats(env.DB);
  const riding = users.filter((a) => shiftsAround(a.settings, now).some((s) => now >= s.startMs - WATCH_BEFORE && now < s.startMs + WATCH_AFTER));
  const pairs = pairsToWatch(riding.flatMap((a) => a.settings.commute?.go ?? []));
  if (!pairs.length) return stats;
  const stops = [...new Set(pairs.flatMap((p) => [p.stop, p.dest]))];
  const lists = Object.fromEntries(await Promise.all(stops.map(async (id) => [id, await get(id).catch(() => null)])));
  const st = stateOf(env.DB, "");
  const track: Track = (await st.get("track", "json")) ?? {};
  const changed = record(stats, observe(track, now, pairs, lists), pairs);
  await st.put("track", JSON.stringify(track), { expirationTtl: 86400 });
  await saveStats(env.DB, changed);
  return { ...stats, ...changed };
}

async function tick(env: Env, a: Account, now: number, get: GetArrivals, stats: Stats) {
  if (!channelOf(a)) return;
  const st = stateOf(env.DB, a.id), cfg = a.settings, push = (n: Notice) => deliver(a, n);

  const test = await st.get("test", "json");
  if (test?.at) {
    const n = Math.floor((now - test.at) / 60e3);
    if (n >= 1 && n < TEST_RINGS) await push(testAlarm(env.BASE_URL, a, n));
  }

  const offs: Record<string, Dismissal | null> = {};
  for (const n of [-1, 0, 1]) {
    const date = addDays(ymd(now), n);
    if (cfg.days[date]) offs[date] = await st.get("off:" + date, "json");
  }
  const w = due(cfg, now, offs);
  if (w) await push({
    kind: "alarm", group: "alarm",
    title: w.round === 1 ? `⏰ ${w.code} 근무 ${w.shift.start} 출근` : "⏰ 다시 잠들지 않았죠?",
    body: w.round === 1 ? `알람 ${w.alarm} · 눌러서 해제` : `${w.shift.start} 출근 · 일어났으면 눌러주세요`,
    loudness: (w.round === 1 ? 2 : 4) + 2 * w.mins, // louder every minute; the check round starts louder
    url: `${env.BASE_URL}/off?k=${a.offKey}&d=${w.date}`,
  });

  if (cfg.commute) {
    const measured = { ...cfg, commute: { ...cfg.commute, go: apply(cfg.commute.go, stats) } };
    await departureTick(measured, st, now, push, `${env.BASE_URL}/bus/${a.busKey}`, get);
  }
}
