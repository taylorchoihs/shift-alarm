// Leave-home alerts (the main alarm) and the data behind the live bus page / app home screen.
import { DAY, addDays, at, hhmm, ymd } from "../time.ts";
import { shiftsAround } from "./schedule.ts";
import { busesFor, busLine, catchableBack, clockLeave, label, plan, type Planned, type Tagged } from "./commute.ts";
import type { BackOption, GetArrivals, Push, Settings, StateStore } from "./types.ts";

const GO_WINDOW_MIN = 120; // start watching buses this long before the shift
const ADVISE_WINDOW_MIN = 180; // live page / app: show leave-time advice from this long before the shift
const TTL = 2 * 86400;

// called every minute
export async function departureTick(cfg: Settings, st: StateStore, now: number, push: Push, liveUrl: string, get: GetArrivals) {
  const c = cfg.commute;
  if (!c) return;
  for (const s of shiftsAround(cfg, now)) {
    if (c.go.length && now >= s.startMs - GO_WINDOW_MIN * 60e3 && now < s.startMs) {
      const key = "bus:" + s.date, sent = (await st.get(key, "json")) ?? {};
      if (sent.left) continue;
      // leaving is the main alarm, so it must go out even when the bus API is down or shows no bus that fits
      let best: Planned | null = null;
      try { ({ best } = plan(c.margin, s.startMs, now, await busesFor(c.go, get))); } catch (e) { console.error("bus", e); }
      if (!best) {
        const { opt, leaveAt } = clockLeave(c.margin, s.startMs, c.go);
        if (now < leaveAt - 60e3) continue;
        await push({ kind: "urgent", group: "bus", url: liveUrl, title: "🏃 지금 나가세요", body: `버스 실시간 정보 없이 시간 기준 · ${opt.name || opt.stop}까지 ${opt.walk}분 · 출근 ${hhmm(s.startMs)}` });
        await st.put(key, JSON.stringify({ warned: true, left: true }), { expirationTtl: TTL });
        continue;
      }
      const leaveIn = Math.round((best.leaveAt - now) / 60e3);
      if (leaveIn <= 1) {
        await push({ kind: "urgent", group: "bus", url: liveUrl, title: "🏃 지금 나가세요", body: `${busLine(best)} · 정류장까지 ${best.opt.walk}분` });
        await st.put(key, JSON.stringify({ warned: true, left: true }), { expirationTtl: TTL });
      } else if (leaveIn <= 10 && !sent.warned) {
        await push({ kind: "info", group: "bus", url: liveUrl, title: `🚌 ${leaveIn}분 뒤(${hhmm(best.leaveAt)}) 나가세요`, body: `${busLine(best)} · 출근 ${hhmm(s.startMs)}` });
        await st.put(key, JSON.stringify({ warned: true }), { expirationTtl: TTL });
      }
    }
    if (c.back.length && now >= s.endMs && now < s.endMs + 10 * 60e3) {
      const key = "back:" + s.date;
      if (await st.get(key)) continue;
      const next = catchableBack(await busesFor(c.back, get)).slice(0, 3);
      await push({ kind: "info", group: "bus", url: liveUrl, title: "🎉 퇴근!",
        body: next.length ? next.map((b) => `${label(b)} ${b.mins}분 뒤`).join(" · ") : "지금 탈 수 있는 버스 정보가 없어요" });
      await st.put(key, "1", { expirationTtl: TTL });
    }
  }
}

export interface CommuteView {
  now: number;
  shift: { date: string; code: string; startMs: number; endMs: number } | null;
  go: { error: string } | { buses: Planned[]; best: Planned | null; planned: boolean } | null; // planned: leave-time advice (within 3h before the shift)
  back: { error: string } | { buses: (Tagged<BackOption> & { leaveAt: number | null })[] } | null;
}

// the next shift's commute with live buses: one source for the web page and the app
export async function commuteView(cfg: Settings, now: number, get: GetArrivals): Promise<CommuteView> {
  const c = cfg.commute;
  const shift = shiftsAround(cfg, now, -1, 7).find((x) => x.endMs > now) ?? null;
  const load = async <O extends { stop: string; routes: string[] }>(opts: O[]) => {
    try { return await busesFor(opts, get); } catch (e) { return { error: (e as Error).message }; }
  };
  const [goBuses, backBuses] = await Promise.all([c?.go.length ? load(c.go) : null, c?.back.length ? load(c.back) : null]);
  let go: CommuteView["go"] = null;
  if (c && goBuses) {
    if ("error" in goBuses) go = goBuses;
    // leave-time advice only near the shift; the evening before, any bus would look "on time" for tomorrow
    else if (shift && now < shift.startMs && now >= shift.startMs - ADVISE_WINDOW_MIN * 60e3) go = { ...plan(c.margin, shift.startMs, now, goBuses), planned: true };
    else go = { buses: goBuses.map((b) => ({ ...b, busAt: now + b.mins * 60e3, leaveAt: now, onTime: true, catchable: true })), best: null, planned: false };
  }
  const back: CommuteView["back"] = backBuses && ("error" in backBuses ? backBuses
    : { buses: backBuses.map((b) => ({ ...b, leaveAt: b.mins >= b.opt.walk ? now + (b.mins - b.opt.walk) * 60e3 : null })) });
  return { now, shift, go, back };
}

export interface PlanDay {
  date: string; code: string; start: number | null; end: number | null;
  wakeAt: number | null; // wake-up alarm, if on
  leaveAt: number | null; // leave by the clock (fastest option, measured ride): the app's offline alarm; live pushes may move it later
  leaveFrom: { stop: string; name: string; walk: number } | null;
}
// the next `n` days as the app schedules them locally, so alarms ring even when the server or the network is down
export function upcoming(cfg: Settings, now: number, n = 14): PlanDay[] {
  const out: PlanDay[] = [];
  for (let i = 0; i < n; i++) {
    const date = addDays(ymd(now), i), code = cfg.days[date], s = code ? cfg.shifts[code] : undefined;
    if (!code) continue;
    if (!s?.start || !s.end) { out.push({ date, code, start: null, end: null, wakeAt: null, leaveAt: null, leaveFrom: null }); continue; }
    const start = at(date, s.start), end = at(date, s.end) + (at(date, s.end) <= start ? DAY : 0);
    const leave = cfg.commute?.go.length ? clockLeave(cfg.commute.margin, start, cfg.commute.go) : null;
    out.push({
      date, code, start, end, wakeAt: cfg.wake ? start - cfg.before * 60e3 : null, leaveAt: leave?.leaveAt ?? null,
      leaveFrom: leave && { stop: leave.opt.stop, name: leave.opt.name, walk: leave.opt.walk },
    });
  }
  return out;
}
