// Pure logic: schedule parsing, wake-up alarm timing, calendar feed, bus planning, leave-home alerts, measuring, route finder.
import assert from "node:assert/strict";
import { due, dismiss, ics, shiftsAround } from "../src/domain/schedule.ts";
import { plan } from "../src/domain/commute.ts";
import { departureTick, commuteView, upcoming } from "../src/domain/departure.ts";
import { apply, observe, pairsToWatch, record, summary, type Track } from "../src/domain/learn.ts";
import { parse, parseCommute, optionLines, coords, parseTeam, teamText } from "../src/web/forms.ts";
import { crew, crewLine, friendsLine, friendsOn } from "../src/domain/team.ts";
import { livePage } from "../src/web/pages.ts";
import { barkPayload } from "../src/adapters/bark.ts";
import { lookup, parseArrivals } from "../src/adapters/jeju.ts";
import type { Arrival, GoOption, Notice, Settings, StateStore } from "../src/domain/types.ts";
import { fakeKV } from "./d1fake.ts";
// @ts-expect-error plain browser module, no types
import { findOptions } from "../../public/finder.js";
// @ts-expect-error plain browser module, no types
import { review } from "../../public/roster.js";

const at = (s: string) => Date.parse(s + "+09:00");

// ---------- schedule ----------
const sched = { ...parse({ shifts: "D 07:00-15:00\nn 22:00~07:00\nE1 00:30-08:30\nOFF", before: "90", days: "2026-11-16 (월) D\n2026-11-17 OFF\n2026-11-18 N\n2026-11-20 e1" }), home: null, work: null };
assert.deepEqual(sched.shifts.N, { start: "22:00", end: "07:00" });
assert.deepEqual(sched.shifts.OFF, {});
assert.equal(sched.days["2026-11-20"], "E1");
assert.equal(sched.wake, true); // forms without the field keep the wake alarm on
assert.throws(() => parse({ shifts: "D 25:00-15:00", before: "90", days: "" }), /형식/);
assert.throws(() => parse({ shifts: "D 07:00-15:00", before: "-1", days: "" }), /600/);
assert.throws(() => parse({ shifts: "D 07:00-15:00", before: "90", days: "2026-11-16 X" }), /목록에 없어요/);
assert.throws(() => parse({ shifts: "D 07:00-15:00", before: "90", days: "16일 D" }), /형식/);

// wake-up alarm: 90 min before shift start, gives up after 30 min
assert.equal(due(sched, at("2026-11-16T05:29:59")), null);
assert.equal(due(sched, at("2026-11-16T05:30:00"))!.mins, 0);
assert.equal(due(sched, at("2026-11-16T05:33:10"))!.mins, 3);
assert.equal(due(sched, at("2026-11-16T06:00:00")), null);
assert.equal(due(sched, at("2026-11-17T05:30:00")), null); // OFF
assert.equal(due(sched, at("2026-11-18T20:30:00"))!.code, "N");
assert.equal(due(sched, at("2026-11-19T23:00:00"))!.date, "2026-11-20"); // 00:30 shift → alarm the evening before
assert.equal(due(sched, at("2026-11-19T23:00:00"))!.alarm, "23:00");
assert.equal(due(sched, at("2026-11-21T05:30:00")), null); // unscheduled day
// second "didn't fall back asleep?" round
const first = { round: 1 as const, at: at("2026-11-16T05:31:00") };
assert.equal(due(sched, at("2026-11-16T05:40:00"), { "2026-11-16": first }), null);
assert.equal(due(sched, at("2026-11-16T05:41:00"), { "2026-11-16": first })!.round, 2);
assert.equal(due({ ...sched, recheck: 0 }, at("2026-11-16T05:45:00"), { "2026-11-16": first }), null);
assert.equal(due(sched, at("2026-11-16T06:11:00"), { "2026-11-16": first }), null); // check round gives up after 30 min
assert.equal(due(sched, at("2026-11-16T05:35:00"), { "2026-11-16": 1 }), null); // dismissal saved by the first version
assert.deepEqual(dismiss(null, 10, 100), { next: { round: 1, at: 100 }, done: false });
assert.deepEqual(dismiss({ round: 1, at: 100 }, 10, 200), { next: { round: 1, at: 100 }, done: false }); // tapping again during the quiet period
assert.equal(dismiss({ round: 1, at: 0 }, 10, 10 * 60e3).done, true);
assert.equal(dismiss(null, 0, 0).done, true);
// wake alarm off: leave-home alerts only
const noWake = parse({ shifts: "D 07:00-15:00", before: "90", days: "2026-11-16 D", wake: "off" });
assert.equal(due(noWake, at("2026-11-16T05:30:00")), null);
assert.doesNotMatch(ics(noWake, 0), /DESCRIPTION:알람/);

// calendar feed
const feed = ics(sched, at("2026-11-16T00:00:00"));
assert.match(feed, /^BEGIN:VCALENDAR\r\n/);
assert.match(feed, /DTSTART:20261115T220000Z\r\nDTEND:20261116T060000Z\r\nSUMMARY:D 근무/); // KST → UTC
assert.match(feed, /UID:2026-11-18@commute-alarm[\s\S]*?DTSTART:20261118T130000Z\r\nDTEND:20261118T220000Z/); // night shift ends next day
assert.match(feed, /DTSTART;VALUE=DATE:20261117\r\nDTEND;VALUE=DATE:20261118\r\nSUMMARY:OFF/);
assert.equal(feed.match(/BEGIN:VEVENT/g)!.length, 4);
assert.match(feed, /REFRESH-INTERVAL;VALUE=DURATION:PT1H\r\nX-PUBLISHED-TTL:PT1H/); // a new roster reaches subscribed calendars within the hour

assert.deepEqual(coords("33.5, 126.5"), { lat: 33.5, lng: 126.5 });
assert.equal(coords("nope"), null);

// ---------- coworkers ----------
const codes = parse({ shifts: "H16 08:00-17:00\nH18 08:00-18:00\nK19 11:00-21:00\nM13 13:00-21:00\n휴", before: "90", days: "" }).shifts;
const team = parseTeam("이바다 2026-12-01 휴 I13\n이바다 2026-12-01 휴 H16\n유하늘 2026-12-01 H18 M13 H18\n김보리 2026-12-01 H18 휴\n윤새봄 2026-12-02 H16 K19 h18", { ...codes, I13: {} }, "김보리");
assert.deepEqual(team["2026-12-01"], { 이바다: "휴", 유하늘: "H18" }); // her own row is skipped
assert.deepEqual(team["2026-12-02"], { 이바다: "H16", 유하늘: "M13", 윤새봄: "H16" }); // later lines win
assert.equal(team["2026-12-04"].윤새봄, "H18"); // codes are upper-cased
assert.throws(() => parseTeam("이바다 2026-12-01 휴 X9", codes), /이바다의 2026-12-02 코드 X9/);
assert.throws(() => parseTeam("이바다 휴 I13", codes), /팀 근무표 형식/);
assert.equal(teamText({ "2026-12-01": { a: "H18" }, "2026-12-02": { a: "휴" }, "2026-12-04": { a: "K19" }, "2026-11-30": { a: "M13" } }, "2026-12-01"),
  "a 2026-12-01 H18 휴\na 2026-12-04 K19"); // runs of consecutive days, past days left out
const day = { shifts: codes, days: { "2026-12-03": "H18" }, team: { "2026-12-03": { 유하늘: "H18", 오한별: "H18", 윤새봄: "K19", 이바다: "휴", 서도윤: "H16", 임소담: "Q1" } } };
const groups = crew(day, "2026-12-03");
assert.deepEqual(groups.map((g) => [g.code, g.names, g.same]), [["H16", ["서도윤"], false], ["H18", ["오한별", "유하늘"], true], ["K19", ["윤새봄"], false]]); // days off and unknown codes left out
assert.equal(crewLine(groups), "같이 근무 4명 · H16 08:00~17:00: 서도윤 · H18 08:00~18:00 (나랑 같음): 오한별, 유하늘 · K19 11:00~21:00: 윤새봄");
const unfold = (feed: string) => feed.replace(/\r\n /g, ""); // RFC 5545 folding: a line starting with a space continues the previous one
assert.match(unfold(ics({ ...day, before: 90, recheck: 10, wake: false }, 0)), /DESCRIPTION:같이 근무 4명\\nH16 08:00~17:00: 서도윤\\nH18 08:00~18:00 \(나랑 같음\): 오한별\\, 유하늘/); // ICS-escaped newlines and commas
// followed coworkers: "박나래" finds the roster's numbered 박나래2, the picked order stays, people not on that day's roster are left out
const fday = { ...day, team: { "2026-12-03": { ...day.team["2026-12-03"], 박나래2: "K19" }, "2026-12-04": { 박나래2: "H16" } }, friends: ["박나래", "이바다", "없는사람"] };
assert.deepEqual(friendsOn(fday, "2026-12-03"), [{ name: "박나래", code: "K19", start: "11:00", end: "21:00" }, { name: "이바다", code: "휴" }]);
assert.equal(friendsLine(friendsOn(fday, "2026-12-03")), "박나래 11:00~21:00 · 이바다 쉬는 날");
assert.deepEqual(friendsOn(fday, "2026-12-05"), []);
assert.deepEqual(friendsOn(day, "2026-12-03"), []); // nobody picked
const fFeed = ics({ ...fday, days: { "2026-12-03": "H18", "2026-12-04": "휴" }, before: 90, recheck: 10, wake: false }, 0);
assert.match(unfold(fFeed), /DESCRIPTION:같이 볼 동료\\n박나래 11:00~21:00\\n이바다 쉬는 날\\n\\n같이 근무 5명/); // own block, blank line before everyone else
assert.match(unfold(fFeed), /SUMMARY:휴\r\nTRANSP:TRANSPARENT\r\nDESCRIPTION:같이 볼 동료\\n박나래 08:00~17:00\r\n/); // on her day off too
assert.match(unfold(ics({ ...fday, friends: ["유하늘"], before: 90, recheck: 10, wake: false }, 0)), /유하늘 08:00~18:00 \(나랑 같음\)/);
for (const line of fFeed.split("\r\n")) assert.ok(new TextEncoder().encode(line).length <= 75, line); // long notes are folded
assert.ok(fFeed.split("\r\n").some((l) => l.startsWith(" ")));

// ---------- commute text format ----------
assert.equal(parseCommute({}), null);
const c = parseCommute({ go_options: "405000153 201/43-1 5 20 5 # 터미널\n405000154 * 2 30 1", back_options: "406000191 202 3 # 회사 앞", go_margin: "10" })!;
assert.deepEqual(c.go[0], { stop: "405000153", routes: ["201", "43-1"], name: "터미널", walk: 5, ride: 20, walkAfter: 5 });
assert.deepEqual(c.go[1].routes, []); // * = any route
assert.deepEqual(c.back, [{ stop: "406000191", routes: ["202"], name: "회사 앞", walk: 3 }]);
assert.deepEqual(optionLines(c), { go: "405000153 201/43-1 5 20 5 # 터미널\n405000154 * 2 30 1", back: "406000191 202 3 # 회사 앞" });
assert.throws(() => parseCommute({ go_options: "12345 201 5 20 5" }), /출근 경로 형식/);
assert.throws(() => parseCommute({ go_options: "405000153 201 5 20" }), /출근 경로 형식/);
assert.throws(() => parseCommute({ back_options: "405000153 201;x 3" }), /퇴근 경로 형식/);
assert.throws(() => parseCommute({ go_options: "405000153 201 5 20 5", go_margin: "-1" }), /여유/);
const withDest = parseCommute({ go_options: "405002036 315/316 3 31 1 405000153 # 시청" })!;
assert.equal(withDest.go[0].dest, "405000153");
assert.equal(optionLines(withDest).go, "405002036 315/316 3 31 1 405000153 # 시청");

// ---------- bus plan: shift 07:00, margin 10 ----------
const A = c.go[0]; // walk 5, ride 20, after 5 → board by 06:25
const B: GoOption = { stop: "405000154", routes: [], walk: 2, ride: 30, walkAfter: 1, name: "B" }; // board by 06:19
const now = at("2026-11-16T06:00:00");
const p = plan(10, at("2026-11-16T07:00:00"), now, [
  { route: "201", mins: 3, opt: A }, // leave 05:58: gone
  { route: "201", mins: 22, opt: A }, // 06:22 ≤ 06:25, leave 06:17
  { route: "9", mins: 18, opt: B }, // 06:18 ≤ 06:19, leave 06:16
  { route: "201", mins: 30, opt: A }, // late
]);
assert.equal(p.best!.mins, 22); // A at 06:22 lets her leave latest (06:17)
assert.deepEqual(p.buses.map((b) => [b.catchable, b.onTime]), [[false, true], [true, true], [true, true], [true, false]]);
assert.equal(plan(10, at("2026-11-16T07:00:00"), now, [{ route: "201", mins: 40, opt: A }]).best, null);

// night shift ends next morning
const cfg: Settings = { shifts: { D: { start: "07:00", end: "15:00" }, N: { start: "22:00", end: "07:00" } }, days: { "2026-11-16": "D", "2026-11-17": "N" },
  commute: c, wake: true, before: 90, recheck: 10, home: null, work: null, team: {} };
assert.equal(shiftsAround(cfg, at("2026-11-18T06:00:00")).find((s) => s.code === "N")!.endMs, at("2026-11-18T07:00:00"));

// ---------- leave-home alerts ----------
const kvStore = new Map<string, string>(), pushes: Notice[] = [];
const st: StateStore = { get: async (k, t) => (kvStore.has(k) ? (t === "json" ? JSON.parse(kvStore.get(k)!) : kvStore.get(k)) : null), put: async (k, v) => void kvStore.set(k, v) };
let api: Record<string, Arrival[] | "fail"> = {};
const get = async (stop: string) => { const r = api[stop]; if (r === "fail") throw new Error("버스 정보 500"); return r ?? []; };
const row = (route: string, mins: number): Arrival => ({ route, mins, remain: 4 });
const tick = (t: string) => departureTick(cfg, st, at(t), async (x) => void pushes.push(x), "https://x/bus/k", get);
const quiet = console.error; console.error = () => {}; // expected "bus" logs below

api = { 405000153: [row("201", 20), row("999", 1)], 405000154: [row("9", 40)] }; // A 06:20 → leave 06:15 (15 min away); B late; 999 not wanted
await tick("2026-11-16T06:00:00");
assert.equal(pushes.length, 0);
api = { 405000153: [row("201", 15)], 405000154: "fail" }; // one stop failing doesn't block the other
await tick("2026-11-16T06:05:00");
assert.equal(pushes.length, 1);
assert.match(pushes[0].title, /10분 뒤\(06:15\) 나가세요/);
assert.match(pushes[0].body, /201번\(터미널\) 06:20 도착 · 출근 07:00/);
assert.equal(pushes[0].kind, "info");
api = { 405000153: [row("201", 14)] };
await tick("2026-11-16T06:06:00");
assert.equal(pushes.length, 1); // warned once
api = { 405000153: [row("201", 6)] };
await tick("2026-11-16T06:14:00");
assert.equal(pushes.length, 2);
assert.match(pushes[1].title, /지금 나가세요/);
assert.equal(pushes[1].kind, "urgent"); // leaving rings through silent mode
await tick("2026-11-16T06:15:00");
assert.equal(pushes.length, 2); // done for the morning
// going home at 15:00, 3 min walk to the stop
api = { 406000191: [row("202", 2), row("202", 8), row("202", 20), row("7", 5)] };
await tick("2026-11-16T15:02:00");
assert.equal(pushes.length, 3);
assert.equal(pushes[2].body, "202번(회사 앞) 8분 뒤 · 202번(회사 앞) 20분 뒤");
await tick("2026-11-16T15:03:00");
assert.equal(pushes.length, 3); // once per shift
// bus API down: "leave now" still goes out on the clock, at the latest leave time of the fastest option
// N shift 22:00, margin 10, fastest option A 5+20+5 → leave by 21:20
api = { 405000153: "fail", 405000154: "fail" };
await tick("2026-11-17T21:00:00");
assert.equal(pushes.length, 3);
await tick("2026-11-17T21:19:00");
assert.equal(pushes.length, 4);
assert.match(pushes[3].body, /시간 기준 · 터미널까지 5분 · 출근 22:00/);
assert.equal(pushes[3].kind, "urgent");
await tick("2026-11-17T21:20:00");
assert.equal(pushes.length, 4); // once
console.error = quiet;

// the app's offline alarm plan: wake-up and clock leave time for each working day
const days14 = upcoming({ ...cfg, days: { ...cfg.days, "2026-11-18": "OFF", "2026-12-30": "D" }, shifts: { ...cfg.shifts, OFF: {} } }, at("2026-11-16T03:00:00"));
assert.deepEqual(days14.map((d) => d.date), ["2026-11-16", "2026-11-17", "2026-11-18"]); // 14 days ahead only
assert.deepEqual(days14[0], { date: "2026-11-16", code: "D", start: at("2026-11-16T07:00:00"), end: at("2026-11-16T15:00:00"),
  wakeAt: at("2026-11-16T05:30:00"), leaveAt: at("2026-11-16T06:20:00"), leaveFrom: { stop: "405000153", name: "터미널", walk: 5 } }); // fastest option: 10 + 5 + 20 + 5
assert.equal(days14[1].end, at("2026-11-18T07:00:00")); // night shift ends next day
assert.deepEqual(days14[2], { date: "2026-11-18", code: "OFF", start: null, end: null, wakeAt: null, leaveAt: null, leaveFrom: null });
assert.equal(upcoming({ ...cfg, wake: false, commute: null }, at("2026-11-16T03:00:00"))[0].leaveAt, null);

// notices → Bark
assert.deepEqual(barkPayload({ kind: "urgent", group: "bus", title: "t", body: "b" }), { title: "t", body: "b", group: "bus", level: "critical", volume: 8, call: "1" });
assert.equal(barkPayload({ kind: "alarm", group: "alarm", title: "t", body: "b", loudness: 14 }).volume, 10);
assert.equal(barkPayload({ kind: "info", group: "bus", title: "t", body: "b", url: "u" }).level, "timeSensitive");

// ---------- live view ----------
api = { 405000153: [row("201", 15), row("201", 40)], 406000191: [row("202", 2)] };
const page = await (livePage(await commuteView(cfg, at("2026-11-16T06:05:00"), get), ["측정 중"])).text();
assert.match(page, /201번\(터미널\) 15분 뒤 \(06:20, 4정거장 전\) → 06:15에 나가기 ⭐ 추천/);
assert.match(page, /201번\(터미널\) 40분 뒤 .* · 지각/);
assert.match(page, /202번\(회사 앞\) 2분 뒤 .* 이미 못 타요/);
assert.match(page, /<h2>실측<\/h2><ul><li>측정 중/);
api = { 405000153: "fail", 405000154: "fail", 406000191: "fail" };
assert.match(await livePage(await commuteView(cfg, at("2026-11-16T06:05:00"), get), []).text(), /버스 정보를 못 받았어요/);
assert.match(await livePage(await commuteView({ ...cfg, commute: null }, 0, get), []).text(), /경로를 먼저/);
api = { 405000153: [row("201", 15)] };
const evening = await commuteView(cfg, at("2026-11-15T17:00:00"), get); // the evening before a 07:00 shift
assert.equal(evening.go && "planned" in evening.go && evening.go.planned, false); // no "leave at 17:10" for tomorrow
assert.doesNotMatch(await livePage(evening, []).text(), /나가기|추천/);

// ---------- Jeju API ----------
assert.deepEqual(parseArrivals([{ ROUTE_NUM: 315, PREDICT_TRAV_TM: 6, REMAIN_STATION: 2, VH_ID: 7983126 }, { ROUTE_NUM: 1 }]), [{ route: "315", mins: 6, remain: 2, vh: 7983126 }]);
assert.throws(() => parseArrivals({ error: "x" }), /형식/);
// route-finder proxy: validates, slims, caches
let hits = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string) => (hits++, assert.match(String(url), /searchBusRouteStationList\.do\?route_id=405320114$/),
  Response.json([{ STATION_ID: 1, STATION_ORD: 1, ROUTE_DIST: 0, STATION_NM: "x" }]))) as typeof fetch;
const kv = fakeKV();
assert.equal(await lookup("route-stops", "405320114", kv), "[[1,1,0]]");
assert.equal(await lookup("route-stops", "405320114", kv), "[[1,1,0]]");
assert.equal(hits, 1); // second call from cache
assert.equal(await lookup("route-stops", "../etc", kv), null);
assert.equal(await lookup("anything", "405320114", kv), null);
globalThis.fetch = realFetch;

// ---------- measuring real buses ----------
const O = withDest.go[0], track: Track = {}, got: ReturnType<typeof observe> = [], T0 = at("2026-11-22T07:00:00");
const pairs = pairsToWatch([O]);
const v = (mins: number, vh = 7, route = "315"): Arrival => ({ route, mins, vh });
const step = (k: number, o: Arrival[], d: Arrival[] | null) => got.push(...observe(track, T0 + k * 60e3, pairs, { [O.stop]: o, [O.dest!]: d }));
step(0, [v(10), v(3, 9, "999")], []); // announced "10분 뒤" at 07:00; route 999 isn't watched
step(5, [v(4)], []);
step(8, [v(0)], [v(30)]);
step(9, [], [v(29)]); // gone from the boarding stop: arrived ~07:08:30, 1.5 min before the 07:10 it announced
assert.deepEqual(got, [{ key: "405002036>405000153", kind: "early", mins: 1.5 }]);
step(20, [], null); // alighting stop fetch failed: nothing is concluded
step(35, [], [v(1)]);
step(36, [], []); // reached it ~07:35:30 → 27 min ride
assert.deepEqual(got[1], { key: "405002036>405000153", kind: "ride", mins: 27 });
assert.deepEqual(track, {});
// samples → stats (implausible readings dropped) → measured values replace the guesses once there are enough
const K = "405002036>405000153";
const stats = record({}, [27, 30, 28, 200].map((mins) => ({ key: K, kind: "ride" as const, mins })), pairs);
assert.deepEqual(stats[K].ride, [27, 30, 28]);
Object.assign(stats, record(stats, [1.5, 2, 0, 1, 3].map((mins) => ({ key: K, kind: "early" as const, mins })), pairs));
const [L] = apply([O], stats);
assert.equal(L.ride, 28);
assert.equal(L.guessRide, 31);
assert.equal(L.early, 3);
assert.equal(apply([O], { [K]: { ride: [27], early: [] } })[0].ride, 31); // too few: keep the setting
assert.equal(plan(10, at("2026-11-22T09:00:00"), T0, [{ route: "315", mins: 20, opt: L }]).buses[0].leaveAt, T0 + 14 * 60e3); // walk 3 + early 3
assert.match(summary([O], stats)[0], /탑승 28분 \(실측 3회, 처음 설정 31분\).*3분 일찍/);
// coworkers on the same stops share one watch; routes are combined
const watched = pairsToWatch([O, { ...O, routes: ["370"], ride: 25 }, { ...O, stop: "405002035" }]);
assert.equal(watched.length, 2);
assert.deepEqual(watched[0], { stop: "405002036", dest: "405000153", routes: ["315", "316", "370"], ride: 25 });

// ---------- route finder on a toy map: home near H1/H2, work near W1 ----------
const stations = [
  ["000000001", "H1", 126.5000, 33.5000, "남"], ["000000002", "H2", 126.5050, 33.5000, ""],
  ["000000003", "W1", 126.6000, 33.5000, ""], ["000000004", "Far", 126.9000, 33.3000, ""],
];
const stopRoutes: Record<string, [number, string][]> = { "000000001": [[11, "201"], [12, "loop"]], "000000002": [[13, "300"]], "000000003": [[11, "201"], [12, "loop"], [13, "300"]] };
const routeStops: Record<number, [string, number, number][]> = {
  11: [["000000001", 1, 0], ["000000003", 5, 9000]], // H1 → W1, 9 km → 30 min
  12: [["000000001", 1, 0], ["000000004", 2, 50000], ["000000003", 3, 100000]], // loop: 333 min, dropped as a detour
  13: [["000000003", 1, 0], ["000000002", 2, 9000]], // wrong direction: W1 before H2
};
const r = await findOptions({ x: 126.5001, y: 33.5001 }, { x: 126.6001, y: 33.5001 }, stations,
  async (id: string) => stopRoutes[id] ?? [], async (id: number) => routeStops[id]);
assert.equal(r.options.length, 1);
assert.equal(r.options[0].from.name, "H1[남]");
assert.deepEqual(r.options[0].routes, ["201"]);
assert.equal(r.options[0].ride, 30);
assert.equal((await findOptions({ x: 127.5, y: 34 }, { x: 126.6, y: 33.5 }, stations, async () => [], async () => [])).options.length, 0);

// ---------- upload page: photo extraction → what to save ----------
{
  const me = { name: "김보리", shifts: [{ code: "H18", start: "08:00", end: "18:00" }, { code: "휴", start: null, end: null }], days: { "2027-01-01": "휴" } };
  const ex = {
    shifts: [{ code: "H18", start: "09:00", end: "19:00" }, { code: "K19", start: "11:00", end: "21:00" }],
    days: [{ date: "2027-01-01", code: "H18" }, { date: "2027-01-02", code: "휴" }],
    team: [{ name: "유하늘", start: "2027-01-01", codes: "h18 Z9" }, { name: "김보리", start: "2027-01-01", codes: "H18 휴" }],
    notes: "",
  };
  const r = review(me, ex);
  assert.deepEqual(r.days, { "2027-01-01": "H18", "2027-01-02": "휴" });
  assert.deepEqual(r.team, { "2027-01-01": { 유하늘: "H18" }, "2027-01-02": { 유하늘: "Z9" } }); // own row skipped
  // known codes keep their times; unknown ones (from the code table or only seen in a row) come back to confirm
  assert.deepEqual(r.newShifts, [{ code: "K19", start: "11:00", end: "21:00" }, { code: "Z9", start: null, end: null }]);
  assert.equal(r.changed, 2);
  assert.equal(r.people, 1);
}
