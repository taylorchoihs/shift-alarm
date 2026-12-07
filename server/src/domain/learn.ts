// Learn from real buses: how long the ride between two stops really takes, and how much earlier buses reach the
// boarding stop than the "N분 뒤" they announced ~10 minutes before. Every bus on the watched routes counts, and the
// results are shared by everyone using the same pair of stops. Polled once a minute, so readings are good to about ±1 minute.
import type { Arrival, GoOption } from "./types.ts";

const KEEP = 30; // samples kept per pair
const STALE = 3 * 3600e3; // forget a tracked bus after this long
export const MIN_SAMPLES = { ride: 3, early: 5 };

export interface Pair { stop: string; dest: string; routes: string[]; ride: number } // ride: the guess, for sanity checks
export interface PairStats { ride: number[]; early: number[] }
export type Stats = Record<string, PairStats>; // key: pairKey()
export const pairKey = (stop: string, dest: string) => `${stop}>${dest}`;
interface Tracked { o: string; d: string; seenO?: number; predAt?: number; leftO?: number; seenD?: number }
export type Track = Record<string, Tracked>; // "origin>dest:vehicle"
export interface Sample { key: string; kind: "ride" | "early"; mins: number }

// one minute's observation; lists[stop] is null when that fetch failed (a failed fetch must not look like "the bus left")
export function observe(track: Track, now: number, pairs: Pair[], lists: Record<string, Arrival[] | null>): Sample[] {
  const samples: Sample[] = [];
  for (const p of pairs) {
    const atStop = lists[p.stop], atDest = lists[p.dest];
    if (!atStop || !atDest) continue;
    const key = pairKey(p.stop, p.dest);
    const wanted = (b: Arrival) => b.vh != null && (!p.routes.length || p.routes.includes(b.route));
    const atO = new Map(atStop.filter(wanted).map((b) => [String(b.vh), b]));
    const atD = new Set(atDest.filter(wanted).map((b) => String(b.vh)));
    for (const [vh, b] of atO) {
      const t = (track[`${key}:${vh}`] ??= { o: p.stop, d: p.dest });
      if (t.leftO) continue;
      t.seenO = now;
      if (!t.predAt && b.mins >= 8 && b.mins <= 12) t.predAt = now + b.mins * 60e3;
    }
    for (const [tk, t] of Object.entries(track)) {
      if (!tk.startsWith(key + ":")) continue;
      const vh = tk.slice(key.length + 1);
      if (!t.leftO && t.seenO && !atO.has(vh)) {
        t.leftO = now - 30e3; // gone from the boarding stop's list: it arrived sometime in the last minute
        if (t.predAt) samples.push({ key, kind: "early", mins: (t.predAt - t.leftO) / 60e3 });
      }
      if (t.leftO && atD.has(vh)) t.seenD = now;
      else if (t.leftO && t.seenD) {
        samples.push({ key, kind: "ride", mins: (now - 30e3 - t.leftO) / 60e3 });
        delete track[tk];
      }
    }
  }
  for (const [tk, t] of Object.entries(track)) if (now - Math.max(t.seenO ?? 0, t.seenD ?? 0, t.leftO ?? 0) > STALE) delete track[tk];
  return samples;
}

// add samples, dropping readings that can't be real (API hiccups); returns only the pairs that changed
export function record(stats: Stats, samples: Sample[], pairs: Pair[]): Stats {
  const changed: Stats = {};
  for (const s of samples) {
    const guess = Math.min(...pairs.filter((p) => pairKey(p.stop, p.dest) === s.key).map((p) => p.ride));
    const ok = s.kind === "ride" ? s.mins >= guess * 0.4 && s.mins <= guess * 3 : s.mins >= -15 && s.mins <= 15;
    if (!ok) continue;
    const st = (changed[s.key] ??= stats[s.key] ?? { ride: [], early: [] });
    st[s.kind] = [...st[s.kind], Math.round(s.mins * 10) / 10].slice(-KEEP);
  }
  return changed;
}

const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
const median = (xs: number[]) => sorted(xs)[Math.floor(xs.length / 2)];
const pct = (xs: number[], p: number) => sorted(xs)[Math.min(xs.length - 1, Math.floor(xs.length * p))];

// options with measured values in place of the guesses, once there is enough data
export function apply(options: GoOption[], stats: Stats): GoOption[] {
  return options.map((o) => {
    const st = o.dest ? stats[pairKey(o.stop, o.dest)] : undefined;
    if (!st) return o;
    const out = { ...o };
    if (st.ride.length >= MIN_SAMPLES.ride) (out.guessRide = o.ride), (out.ride = Math.round(median(st.ride)));
    // leave early by how much buses beat their prediction 4 times out of 5 (never later than predicted, at most 5 min)
    if (st.early.length >= MIN_SAMPLES.early) out.early = Math.min(5, Math.max(0, Math.round(pct(st.early, 0.8))));
    return out;
  });
}

// one line per go option, for people to see what was measured
export const summary = (go: GoOption[], stats: Stats) => go.map((o) => {
  if (!o.dest) return `${o.name || o.stop}: 내릴 정류장이 없어서 측정 안 해요 (설정에서 경로를 다시 추가하면 돼요)`;
  const st = stats[pairKey(o.stop, o.dest)] ?? { ride: [], early: [] }, [l] = apply([o], stats);
  const ride = st.ride.length >= MIN_SAMPLES.ride ? `탑승 ${l.ride}분 (실측 ${st.ride.length}회, 처음 설정 ${o.ride}분)` : `탑승 시간 측정 중 ${st.ride.length}/${MIN_SAMPLES.ride}회 (지금은 설정값 ${o.ride}분)`;
  const early = st.early.length >= MIN_SAMPLES.early ? (l.early ? `버스가 예측보다 일찍 오는 편이라 ${l.early}분 일찍 알려줘요` : "버스가 예측대로 와요")
    : `도착 예측 오차 측정 중 ${st.early.length}/${MIN_SAMPLES.early}회`;
  return `${o.name || o.stop}: ${ride} · ${early}`;
});

// the pairs worth watching right now, merged across users (same stops → one watch, routes combined)
export function pairsToWatch(options: GoOption[]): Pair[] {
  const byKey = new Map<string, Pair>();
  for (const o of options) {
    if (!o.dest) continue;
    const k = pairKey(o.stop, o.dest), p = byKey.get(k);
    if (!p) byKey.set(k, { stop: o.stop, dest: o.dest, routes: [...o.routes], ride: o.ride });
    else if (!p.routes.length || !o.routes.length) p.routes = []; // someone takes any route
    else p.routes = [...new Set([...p.routes, ...o.routes])], (p.ride = Math.min(p.ride, o.ride));
  }
  return [...byKey.values()];
}
