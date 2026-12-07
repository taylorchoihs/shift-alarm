import { hhmm } from "../time.ts";
import type { Arrival, BackOption, GetArrivals, GoOption } from "./types.ts";

export type Tagged<O> = Arrival & { opt: O };

// buses arriving for every option, each tagged with its option. Fails only when every stop failed.
export async function busesFor<O extends { stop: string; routes: string[] }>(options: O[], get: GetArrivals): Promise<Tagged<O>[]> {
  const stops = [...new Set(options.map((o) => o.stop))];
  const got = await Promise.allSettled(stops.map((s) => get(s)));
  if (got.every((g) => g.status === "rejected")) throw (got[0] as PromiseRejectedResult).reason;
  const byStop = Object.fromEntries(stops.map((s, i) => [s, got[i].status === "fulfilled" ? got[i].value : []]));
  return options.flatMap((opt) => byStop[opt.stop].filter((b) => !opt.routes.length || opt.routes.includes(b.route)).map((b) => ({ ...b, opt })))
    .sort((a, b) => a.mins - b.mins);
}

export interface Planned extends Tagged<GoOption> { busAt: number; leaveAt: number; onTime: boolean; catchable: boolean }

// when to leave for each bus and whether it gets her to work on time; best = on-time bus she can leave latest for
export function plan(margin: number, startMs: number, now: number, buses: Tagged<GoOption>[]) {
  const out: Planned[] = buses.map((b) => {
    const busAt = now + b.mins * 60e3;
    const leaveAt = busAt - (b.opt.walk + (b.opt.early ?? 0)) * 60e3; // early: measured habit of buses beating their prediction
    const latestBoard = startMs - (margin + b.opt.ride + b.opt.walkAfter) * 60e3;
    return { ...b, busAt, leaveAt, onTime: busAt <= latestBoard, catchable: leaveAt >= now - 30e3 };
  });
  const best = out.filter((b) => b.onTime && b.catchable).sort((a, b) => a.leaveAt - b.leaveAt).at(-1) ?? null;
  return { buses: out, best };
}

// when to leave by the clock alone (no live data): the fastest option, with no slack for a late bus
export function clockLeave(margin: number, startMs: number, go: GoOption[]) {
  const o = go.reduce((a, b) => (b.walk + b.ride + b.walkAfter < a.walk + a.ride + a.walkAfter ? b : a));
  return { opt: o, leaveAt: startMs - (margin + o.walk + o.ride + o.walkAfter) * 60e3 };
}

export const label = (b: { route: string; opt: { name: string } }) => `${b.route}번${b.opt.name ? `(${b.opt.name})` : ""}`;
export const busLine = (b: Planned) => `${label(b)} ${hhmm(b.busAt)} 도착`;
export const catchableBack = (buses: Tagged<BackOption>[]) => buses.filter((b) => b.mins >= b.opt.walk);
