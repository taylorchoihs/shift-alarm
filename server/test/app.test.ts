// End to end through the worker: web pages, the app API and the cron, with fake D1/KV, Bark, Claude and Jeju bus API.
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { createUser, loadStats } from "../src/adapters/db.ts";
import { fakeD1, fakeKV } from "./d1fake.ts";

const at = (s: string) => Date.parse(s + "+09:00");
const DB = fakeD1(), KV = fakeKV();
const queued: any[] = []; // jobs sent to the photo-reading queue, run by drain()
// Images binding: records each cut (trim) and paste (draw); every output is the same tiny "JPEG"
const cuts: any[] = [];
const chain = (): any => ({ transform: (t: any) => (t.trim && cuts.push(t.trim), chain()), draw: (_: unknown, at: any) => (cuts.push({ at }), chain()),
  output: async () => ({ image: () => new Response("Q1JPUA==").body }) });
const IMAGES = { info: async () => ({ width: 1000, height: 500 }), input: () => chain() };
let layout: unknown = { photo: 0, header: { top: 0, bottom: 0.1 }, row: { top: 0.5, bottom: 0.55 }, names: { left: 0.05, right: 0.15 }, dates: { left: 0.2, right: 1 } };
const env = { DB, KV, IMAGES, EXTRACT: { send: async (m: unknown) => void queued.push(m) }, TOKEN: "admin", ANTHROPIC_API_KEY: "sk-test", BASE_URL: "https://x.dev", KAKAO_JS_KEY: "", ADMIN_BARK_KEY: "AdminKey1234567890xyz" } as unknown as Env;
const KA = "BarkKeyA1234567890xyz", KB = "BarkKeyB1234567890xyz";

// outside world
const sent: any[] = [], claudeCalls: any[] = [];
let claudeStop = "end_turn";
let busApi: Record<string, any[]> = {}, busCalls = 0, barkDown = false;
globalThis.fetch = (async (input: RequestInfo, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("api.day.app")) {
    if (barkDown && !String(init!.body).includes("AdminKey")) return new Response("down", { status: 503 });
    return sent.push(JSON.parse(String(init!.body))), new Response("ok");
  }
  if (url.includes("bus.jeju.go.kr")) {
    busCalls++;
    const stop = url.match(/station_id=(\d+)/)?.[1] ?? "";
    return stop in busApi ? Response.json(busApi[stop]) : new Response("down", { status: 500 }); // outage must not block alarms
  }
  const body = JSON.parse(String(init?.body ?? (await (input as Request).text())));
  claudeCalls.push(body);
  const zoomed = /잘라 크게 키운/.test(body.messages[0].content.at(-1).text); // the second reading, of the cut-out row
  const out = zoomed ? { days: [{ date: "2026-12-01", code: "D" }, { date: "2026-12-02", code: "M13" }] } : { layout, shifts: [{ code: "D", start: "07:00", end: "15:00" }, { code: "OFF", start: "", end: "" }],
    days: [{ date: "2026-12-01", code: "D" }, { date: "2026-12-02", code: "OFF" }], notes: "12월 3일 칸이 흐림",
    team: [{ name: "지은", start: "2026-12-01", codes: "D OFF" }, { name: "민지", start: "2026-12-01", codes: "OFF d" }] };
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`; // the extract call streams (SSE)
  return new Response([
    ev("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } }),
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: JSON.stringify(out) } }),
    ev("content_block_stop", { index: 0 }),
    ev("message_delta", { delta: { stop_reason: claudeStop, stop_sequence: null }, usage: { output_tokens: 1 } }),
    ev("message_stop", {}),
  ].join(""), { headers: { "content-type": "text/event-stream" } });
}) as typeof fetch;
const quiet = console.error, log = console.log, logged: unknown[] = [];
console.error = (...a: unknown[]) => void logged.push(a); // expected failures below are logged, not printed
console.log = () => {};
const realNow = Date.now;
const setNow = (s: string) => (Date.now = () => at(s));
setNow("2026-11-16T05:32:00");
const get = (path: string, init?: RequestInit) => worker.fetch(new Request("https://x.dev" + path, init) as any, env);
const cron = () => worker.scheduled({} as any, env);
const drain = () => worker.queue({ messages: queued.splice(0).map((body) => ({ body })) } as any, env);
const rows = (q: string, ...a: any[]) => DB.sql.prepare(q).all(...a);

// ---------- the first person ----------
const { id: idA } = await createUser(DB, "지은", "tokA");
assert.equal((await get("/?t=bad")).status, 403);
assert.match(await (await get("/?t=tokA")).text(), /<script type="module" src="\/settings.js">/); // browser code is a static file now
assert.doesNotMatch(await (await get("/?t=tokA")).text(), /dapi\.kakao\.com/); // no key → no map script

// photo → extraction for the upload page to review (nothing saved yet)
const readA = (body: unknown, t = "tokA") => get("/api/extract", { method: "POST", headers: { authorization: `Bearer ${t}` }, body: JSON.stringify(body) });
const job = (t = "tokA") => get("/api/extract", { headers: { authorization: `Bearer ${t}` } }).then((r) => r.json() as any);
assert.deepEqual(await job(), { status: "none" });
const ex = await readA({ who: "지은", images: ["AAAA", "BBBB"] });
assert.equal(ex.status, 202); // answered at once: reading runs in the queue, so leaving the page can't cut it off
assert.equal((await job()).status, "reading");
assert.equal(KV.store.size, 2); // the photos wait in KV for the consumer
await drain();
assert.equal(KV.store.size, 0);
const done = await job(), exOut = done.result;
assert.equal(done.status, "done", JSON.stringify(done));
assert.deepEqual(exOut.days, [{ date: "2026-12-01", code: "D" }, { date: "2026-12-02", code: "M13" }]); // the zoomed reading wins for her own days
assert.equal(exOut.notes, "12월 3일 칸이 흐림");
assert.deepEqual(exOut.doubts, [{ date: "2026-12-02", code: "OFF" }]); // what the whole photo said there, to check
assert.equal(exOut.layout, undefined); // the row position stays on the server
const zoomedCall = claudeCalls.find((c) => /잘라 크게 키운/.test(c.messages[0].content.at(-1).text));
assert.deepEqual(zoomedCall.messages[0].content.filter((c: any) => c.type === "image").map((c: any) => c.source.data), ["Q1JPUA==", "Q1JPUA=="]); // two halves
// left half: canvas, name+date header, then name column and dates 200-600 from one row above (y 225) to one below (y 300)
assert.deepEqual(cuts.slice(0, 8), [{ left: 0, top: 0, width: 500, height: 125 }, { left: 50, top: 0, width: 100, height: 50 }, { at: { left: 0, top: 0 } },
  { left: 200, top: 0, width: 400, height: 50 }, { at: { left: 100, top: 0 } }, { left: 50, top: 225, width: 100, height: 75 }, { at: { left: 0, top: 50 } },
  { left: 200, top: 225, width: 400, height: 75 }]);
layout = null; // the row wasn't found: the whole-photo reading stands, and the note says it wasn't double-checked
await readA({ images: ["AAAA"] }); await drain();
const plain = (await job()).result;
assert.deepEqual([plain.days.map((d: any) => d.code), plain.doubts], [["D", "OFF"], []]);
assert.match(plain.notes, /확대해서 다시 읽지 못해/);
layout = { photo: 0, header: { top: 0.6, bottom: 0.7 }, row: { top: 0.5, bottom: 0.55 }, names: { left: 0, right: 0.1 }, dates: { left: 0.2, right: 1 } }; // header below the row: nonsense
await readA({ images: ["AAAA"] }); await drain();
assert.match((await job()).result.notes, /확대해서 다시 읽지 못해/);
assert.equal((await job()).status, "done"); // still there when the page is opened again later
await readA({ images: ["AAAA"] }); await readA({ images: ["AAAA"] }); // a second upload replaces the first: only one is read
const calls = claudeCalls.length;
claudeStop = "refusal";
await drain();
assert.equal(claudeCalls.length, calls + 1); // one job; it failed at the whole-photo reading, so no zoomed reading
const failed = await job();
assert.equal(failed.status, "failed");
assert.match(failed.error, /사진 읽기 실패: .*거절/);
assert.match(String(rows("SELECT value FROM state WHERE key = 'extract-error'")[0].value), /거절/); // kept for looking up later
assert.equal((await get("/api/extract", { method: "DELETE", headers: { authorization: "Bearer tokA" } })).status, 204);
assert.deepEqual(await job(), { status: "none" });
claudeStop = "end_turn";
assert.match(claudeCalls[0].messages[0].content.at(-1).text, /사번은 빼고/);
assert.equal(claudeCalls[0].model, "claude-opus-5-5");
assert.match(claudeCalls[0].messages[0].content.at(-1).text, /"지은"의 행/);
assert.equal(rows("SELECT * FROM days").length, 0);
assert.equal((await readA({ images: ["<script>"] })).status, 400);

// save, then a second save merges days instead of replacing them
const save = (o: Record<string, string>, t = "tokA") => get(`/?t=${t}`, { method: "POST", body: new URLSearchParams(o) });
const form = { shifts: "D 07:00-15:00\nOFF", before: "90", recheck: "10", go_options: "405000153 201 5 20 5 # 터미널", home: "33.5,126.5", bark_key: KA };
const saved = await save({ ...form, days: "2026-11-16 D\n2026-11-17 OFF", work: "nope" });
const savedHtml = await saved.text();
assert.equal(saved.status, 200, savedHtml);
assert.match(savedHtml, /<th>11\/16 \(월\)<\/th><td><b>D<\/b> 07:00~15:00<span class="sub">알람 05:30/);
assert.equal((await save({ ...form, days: "2026-12-01 D" })).status, 200);
assert.deepEqual(rows("SELECT date FROM days ORDER BY date").map((r) => r.date), ["2026-11-16", "2026-11-17", "2026-12-01"]);
assert.equal((await save({ ...form, days: "2026-11-16 Q" })).status, 400); // bad code rejected
assert.equal(rows("SELECT code FROM days WHERE date = '2026-11-16'")[0].code, "D"); // ...and nothing changed
assert.equal((await save({ ...form, days: "", bark_key: "not a key!" })).status, 400);
assert.equal((await save({ ...form, days: "", go_options: "123 201 5 20 5" })).status, 400);
assert.deepEqual(rows("SELECT stop, lines, walk, ride, walk_after FROM routes").map((r) => ({ ...r })), [{ stop: "405000153", lines: "201", walk: 5, ride: 20, walk_after: 5 }]);
assert.deepEqual({ ...rows("SELECT home_lat, home_lng, work_lat FROM users")[0] }, { home_lat: 33.5, home_lng: 126.5, work_lat: null }); // junk coordinates dropped
assert.match(savedHtml, /405000153 201 5 20 5 # 터미널/); // options round-trip into the form
assert.match(savedHtml, new RegExp(`name="bark_key" value="${KA}"`));
const { cal_key: calA, bus_key: busA, off_key: offA } = rows("SELECT cal_key, bus_key, off_key FROM users")[0] as any;

// coworker roster: saved with the form, own row skipped, unknown codes rejected, shown in the calendar and the 2-week list
const teamForm = { ...form, days: "", team: "유하늘 2026-11-16 D OFF\n지은 2026-11-16 D D\n최가람 2026-11-16 OFF D" };
assert.equal((await save({ ...teamForm, team: "유하늘 2026-11-16 Q" })).status, 400);
const teamHtml = await (await save(teamForm)).text();
assert.deepEqual(rows("SELECT date, person, code FROM team_days ORDER BY date, person").map((r) => `${r.date} ${r.person} ${r.code}`),
  ["2026-11-16 유하늘 D", "2026-11-16 최가람 OFF", "2026-11-17 유하늘 OFF", "2026-11-17 최가람 D"]);
assert.match(teamHtml, /11\/16 \(월\)<\/th><td><b>D<\/b> 07:00~15:00<span class="sub">알람 05:30 · 같은 시간: 유하늘/);
assert.match(teamHtml, /유하늘 2026-11-16 D OFF\n최가람 2026-11-16 OFF D/); // round-trips into the textarea
assert.match((await (await get(`/cal/${calA}.ics`)).text()).replace(/\r\n /g, ""), /DESCRIPTION:알람 05:30\\n\\n같이 근무 1명\\nD 07:00~15:00 \(나랑 같음\): 유하늘/);
// followed coworkers: picked with checkboxes, shown under each day and in the calendar; a form without the picker keeps the list
const pick = (names: string[]) => get("/?t=tokA", { method: "POST", body: new URLSearchParams([...Object.entries({ ...teamForm, friends_form: "1" }), ...names.map((n) => ["friends", n])]) });
const pickedHtml = await (await pick(["최가람", "유하늘2", "유하늘"])).text();
assert.equal(rows("SELECT friends FROM users")[0].friends, '["최가람","유하늘"]');
assert.match(pickedHtml, /11\/16 \(월\)<\/th>.*?<span class="sub friends"><span>최가람 쉬는 날<\/span> · <span class="same">유하늘 07:00~15:00<\/span><\/span>/);
assert.match(pickedHtml, /value="유하늘" checked/);
// a timeless code that isn't 휴/OFF would silently skip the alarm: the 2-week table says so
const timeless = await (await save({ ...form, shifts: form.shifts + "\nI17", days: "2026-11-18 I17" })).text();
assert.match(timeless, /11\/17 \(화\)<\/th><td><b>OFF<\/b> 쉬는 날/);
assert.match(timeless, /11\/18 \(수\)<\/th><td><b>I17<\/b> <strong class="bad">시각 없음 · 알람 안 울림<\/strong>/);
assert.equal((await save({ ...form, days: "" })).status, 200); // drop I17 again (its days go with it)
await save(teamForm);
assert.equal(rows("SELECT friends FROM users")[0].friends, '["최가람","유하늘"]');
assert.match((await (await get(`/cal/${calA}.ics`)).text()).replace(/\r\n /g, ""), /DESCRIPTION:알람 05:30\\n\\n같이 볼 동료\\n최가람 쉬는 날\\n유하늘 07:00~15:00 \(나랑 같음\)\\n\\n같이 근무 1명/);
assert.equal((await pick(Array.from({ length: 11 }, (_, i) => "사람" + "가나다라마바사아자차카"[i]))).status, 400);
await pick([]);
assert.equal(rows("SELECT friends FROM users")[0].friends, "[]");

// route-finder proxy is behind the token
assert.equal((await get("/jeju/route-stops/405000153?t=bad")).status, 403);
assert.equal((await get("/jeju/bogus/405000153?t=tokA")).status, 404);
assert.equal((await get("/jeju/route-stops/405000153?t=tokA")).status, 502); // bus API down here

// live bus page and calendar by their own key
assert.equal((await get("/bus/nope")).status, 403);
assert.equal((await get(`/bus/${calA}`)).status, 403); // the calendar link gets passed around; it must not open the bus page
const live = await (await get(`/bus/${busA}`)).text();
assert.match(live, /버스 정보를 못 받았어요/);
assert.match(live, /터미널: 내릴 정류장이 없어서 측정 안 해요/);
assert.equal((await get("/cal.ics?k=nope")).status, 403);
assert.equal((await get("/cal/nope.ics")).status, 403);
assert.match(savedHtml, new RegExp(`<code>https://x.dev/cal/${calA}</code>`)); // the settings page offers the subscribe page, not the raw feed
// subscribe page: safe to send over KakaoTalk (reopens in the default browser), one tap to subscribe
const calPageHtml = await (await get(`/cal/${calA}`)).text();
assert.match(calPageHtml, new RegExp(`href="webcal://x.dev/cal/${calA}.ics"`));
assert.match(calPageHtml, /kakaotalk:\/\/web\/openExternal\?url=/);
assert.equal((await get("/cal/nope")).status, 403);
assert.equal((await get(`/cal.ics?k=${calA}`)).status, 200); // old link form still works
const calRes = await get(`/cal/${calA}.ics`);
assert.match(calRes.headers.get("content-type")!, /text\/calendar/);
assert.match(await calRes.text(), /SUMMARY:D 근무/);

// ---------- wake-up alarm rings, escalates, stops after dismissal ----------
await cron();
assert.equal(sent.length, 1);
assert.equal(sent[0].device_key, KA);
assert.equal(sent[0].volume, 6);
assert.equal(sent[0].level, "critical");
assert.equal(sent[0].url, `https://x.dev/off?k=${offA}&d=2026-11-16`);
assert.equal((await get(`/off?k=${calA}&d=2026-11-16`)).status, 403); // calendar key can't dismiss
const tap = async (url = sent[0].url) => (await worker.fetch(new Request(url) as any, env)).text();
assert.match(await tap(), /10분 뒤/); // first dismissal at 05:32
await cron();
assert.equal(sent.length, 1); // quiet...
setNow("2026-11-16T05:38:00");
assert.match(await tap(), /10분 뒤/); // tapping again during the quiet period doesn't end the day
await cron();
assert.equal(sent.length, 1);
setNow("2026-11-16T05:43:00");
await cron();
assert.equal(sent.length, 2); // ...until 10 min after the first tap
assert.match(sent[1].title, /다시 잠들지/);
assert.equal(sent[1].volume, 6); // check round: 4 + 2*1
assert.match(await tap(), /오늘 알람은 끝났어요/);
setNow("2026-11-16T05:44:00");
await cron();
assert.equal(sent.length, 2); // done for the day

// test alarm: rings right away, louder each minute, stops when tapped
assert.match(await (await save({ test_alarm: "1" })).text(), /테스트 알람을 보냈어요/);
assert.equal(sent.length, 3);
assert.equal(sent[2].volume, 2);
setNow("2026-11-16T05:45:10");
await cron();
assert.equal(sent.length, 4);
assert.equal(sent[3].volume, 4);
assert.match(await tap(sent[3].url), /테스트 알람 꺼짐/);
setNow("2026-11-16T05:46:10");
await cron();
assert.equal(sent.length, 4); // stopped
sent.length = 0;

// ---------- coworkers ----------
const admin = (o: Record<string, string>, t = "admin") => get("/admin", { method: "POST", body: new URLSearchParams({ t, ...o }) });
assert.equal((await admin({}, "tokA")).status, 403);
assert.doesNotMatch(await (await get("/admin?t=admin")).text(), /초대 코드/); // the token in the URL opens nothing, only the login form
assert.doesNotMatch(await (await admin({ action: "invite", code: "abc1", uses: "2" })).text(), /저장됨/); // short codes are guessable
assert.match(await (await admin({ action: "invite", code: "jeju2026", uses: "2" })).text(), /JEJU2026 저장됨/);
const join = (o: Record<string, string>) => get("/join", { method: "POST", body: new URLSearchParams(o) });
assert.equal((await join({ invite: "nope", name: "민수" })).status, 400);
const tokB = (await (await join({ invite: "jeju2026", name: "민수" })).text()).match(/\?t=([\w-]+)/)![1];
assert.equal(rows("SELECT * FROM users").length, 2);
assert.doesNotMatch(await (await get(`/?t=${tokB}`)).text(), /405000153|value="지은"|BarkKeyA/); // B sees none of A's data
assert.equal((await save({ ...form, days: "2026-11-16 D", bark_key: KB }, tokB)).status, 200);
assert.equal(rows("SELECT bark_key FROM users WHERE id = ?", idA)[0].bark_key, KA); // A untouched
const B = rows("SELECT * FROM users WHERE name = '민수'")[0] as any;
assert.equal((await get(`/off?k=${B.off_key}&d=2026-11-16`)).status, 200); // B's dismissal...
assert.equal(rows("SELECT * FROM state WHERE user_id = ? AND key = 'off:2026-11-16'", B.id).length, 1); // ...is B's own

// two people ring separately; the stop they share is fetched once a minute
setNow("2026-11-17T05:30:00");
DB.sql.prepare("INSERT OR REPLACE INTO days SELECT id, '2026-11-17', 'D' FROM users").run();
busCalls = 0;
await cron();
assert.deepEqual(sent.map((s) => s.device_key).sort(), [KA, KB]);
assert.equal(busCalls, 1);

// a push that fails reaches the admin, once an hour
barkDown = true;
sent.length = 0;
setNow("2026-11-17T05:31:00");
await cron();
await cron();
barkDown = false;
assert.equal(sent.length, 1);
assert.equal(sent[0].device_key, "AdminKey1234567890xyz");
assert.match(sent[0].title, /서버: notify failed/);
assert.match(await (await admin({})).text(), /마지막 실행 2026-11-17 05:31 · 실패 2명/);

// daily cap on photo reads
DB.sql.prepare("INSERT OR REPLACE INTO state VALUES (?, 'extract:2026-11-17', '20', ?)").run(B.id, at("2026-11-19T00:00:00"));
assert.equal((await readA({ images: ["AAAA"] }, tokB)).status, 429);
// a finished reading pings the person's Bark (they may have left the page); the link carries no login token
DB.sql.prepare("DELETE FROM state WHERE user_id = ? AND key LIKE 'extract:%'").run(B.id);
sent.length = 0;
await readA({ images: ["AAAA"] }, tokB); await drain();
assert.deepEqual([sent.length, sent[0].device_key, sent[0].title, sent[0].url], [1, KB, "📋 근무표 다 읽었어요", "https://x.dev/upload"]);

// lost link: admin issues a new one and the old one stops working
const tokB2 = (await (await admin({ action: "reset", id: B.id })).text()).match(/\?t=([\w-]+)/)![1];
assert.equal((await get(`/?t=${tokB}`)).status, 403);
assert.equal((await get(`/?t=${tokB2}`)).status, 200);

// ---------- measuring: one bus followed between two stops, watched once for both people ----------
DB.sql.prepare("UPDATE routes SET stop = '405002036', lines = '315', ride = 31, dest = '405000153'").run();
DB.sql.prepare("INSERT OR REPLACE INTO days SELECT id, '2026-11-22', 'D' FROM users").run(); // shift 07:00 → watch from 05:00
const bus = (mins: number) => [{ ROUTE_NUM: "315", PREDICT_TRAV_TM: mins, REMAIN_STATION: 3, VH_ID: 77 }];
const minute = async (t: string, origin: any[], dest: any[]) => { setNow(t); busApi = { 405002036: origin, 405000153: dest }; await cron(); };
await minute("2026-11-22T05:10:00", bus(10), []);
await minute("2026-11-22T05:19:00", bus(0), bus(35));
await minute("2026-11-22T05:20:00", [], bus(34)); // left her stop ~05:19:30
await minute("2026-11-22T05:52:00", [], bus(1));
await minute("2026-11-22T05:53:00", [], []); // reached the airport ~05:52:30 → 33 min
assert.deepEqual(await loadStats(DB), { "405002036>405000153": { ride: [33], early: [0.5] } });

// ---------- app API ----------
setNow("2026-11-17T06:00:00");
const api = (path: string, method: string, body?: unknown, token?: string) =>
  get(path, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(body !== undefined && { body: JSON.stringify(body) }) });
assert.equal((await api("/api/me", "GET")).status, 401);
assert.equal((await api("/api/signup", "POST", { invite: "JEJU2026", name: "" })).status, 400);
const { token: tokC } = await (await api("/api/signup", "POST", { invite: "jeju2026", name: "수진" })).json() as any;
assert.equal((await api("/api/signup", "POST", { invite: "jeju2026", name: "또" })).status, 403); // 2 uses, both taken
assert.equal(((await (await api("/api/me", "GET", undefined, tokC)).json()) as any).name, "수진");
const settings = {
  shifts: [{ code: "D", start: "07:00", end: "15:00" }, { code: "휴", start: null, end: null }], wake: false, alarmBefore: 60, recheck: 10, margin: 10,
  home: { lat: 33.48, lng: 126.43 }, work: null, barkKey: null,
  go: [{ stop: "405002036", routes: ["315"], walk: 3, ride: 31, walkAfter: 1, dest: "405000153", name: "시청" }], back: [],
};
const putC = await api("/api/me/settings", "PUT", settings, tokC);
const meC = await putC.json() as any;
assert.equal(putC.status, 200, JSON.stringify(meC));
assert.deepEqual(meC.go, settings.go);
assert.equal(meC.wake, false);
assert.match(meC.calendarUrl, /^https:\/\/x\.dev\/cal\/[\w-]+\.ics$/);
assert.equal((await api("/api/me/settings", "PUT", { ...settings, shifts: [{ code: "D", start: "99:00", end: "15:00" }] }, tokC)).status, 400);
assert.equal((await api("/api/me/settings", "PUT", { ...settings, go: [{ ...settings.go[0], stop: "123" }] }, tokC)).status, 400);
assert.equal((await api("/api/me/days", "PUT", { days: { "2026-11-20": "X" } }, tokC)).status, 400); // unknown code
const daysC = await (await api("/api/me/days", "PUT", { days: { "2026-11-20": "D", "2026-11-21": "휴" } }, tokC)).json() as any;
assert.deepEqual(daysC.days, { "2026-11-20": "D", "2026-11-21": "휴" });
assert.deepEqual(((await (await api("/api/me/days", "PUT", { days: { "2026-11-21": null } }, tokC)).json()) as any).days, { "2026-11-20": "D" });
assert.equal((await api("/api/me/team", "PUT", { team: { "2026-11-20": { 민수: "X" } } }, tokC)).status, 400);
const teamC = await (await api("/api/me/team", "PUT", { team: { "2026-11-20": { 민수: "D", 영희: "휴" }, "2026-11-21": { 민수: "D" } } }, tokC)).json() as any;
assert.deepEqual(teamC.team, { "2026-11-20": { 민수: "D", 영희: "휴" }, "2026-11-21": { 민수: "D" } });
assert.deepEqual(((await (await api("/api/me/team", "PUT", { team: { "2026-11-21": { 민수: null } } }, tokC)).json()) as any).team, { "2026-11-20": { 민수: "D", 영희: "휴" } });
assert.equal((await api("/api/me/friends", "PUT", { friends: Array(11).fill("민수") }, tokC)).status, 400);
assert.deepEqual(((await (await api("/api/me/friends", "PUT", { friends: ["민수2", "영희", "민수"] }, tokC)).json()) as any).friends, ["민수", "영희"]); // roster numbers dropped, duplicates merged
await api("/api/extract", "POST", { images: ["AAAA"] }, tokC); await drain();
const exC = (await job(tokC)).result;
assert.equal(exC.days.length, 2);
assert.match(claudeCalls.at(-1).messages[0].content.at(-1).text, /"수진"의 행/); // defaults to the account name
setNow("2026-11-20T05:00:00"); // 2h before her 07:00 shift: leave-time advice is on
busApi = { 405002036: bus(12) };
const commute = await (await api("/api/commute", "GET", undefined, tokC)).json() as any;
assert.equal(commute.shift.code, "D");
assert.equal(commute.go.planned, true);
assert.deepEqual(commute.go.buses.map((b: any) => [b.route, b.mins, b.stopName, b.best]), [["315", 12, "시청", true]]);
assert.equal(commute.go.buses[0].leaveAt, at("2026-11-20T05:09:00")); // bus 05:12 − 3 min walk
assert.deepEqual(commute.crew, [{ code: "D", start: "07:00", end: "15:00", names: ["민수"], same: true }]); // 영희 is off
const planC = await (await api("/api/plan", "GET", undefined, tokC)).json() as any;
assert.deepEqual(planC.days.map((d: any) => d.date), ["2026-11-20"]);
assert.deepEqual(planC.days[0], { date: "2026-11-20", code: "D", start: at("2026-11-20T07:00:00"), end: at("2026-11-20T15:00:00"), wakeAt: null,
  leaveAt: at("2026-11-20T06:15:00"), leaveFrom: { stop: "405002036", name: "시청", walk: 3 }, crew: ["민수"],
  friends: [{ name: "민수", code: "D", start: "07:00", end: "15:00" }, { name: "영희", code: "휴" }] }); // 10 + 3 + 31 + 1 (no measured ride on this pair yet)
assert.equal((await api("/api/me", "DELETE", undefined, tokC)).status, 204);
assert.equal((await api("/api/me", "GET", undefined, tokC)).status, 401);

// deleting an account from the web page removes its data
assert.equal((await save({ delete_confirm: "아니" }, tokB2)).status, 400);
assert.match(await (await save({ delete_confirm: "삭제" }, tokB2)).text(), /삭제했어요/);
assert.deepEqual(rows("SELECT name FROM users").map((u) => u.name), ["지은"]);
assert.equal(rows("SELECT * FROM team_days WHERE user_id NOT IN (SELECT id FROM users)").length, 0); // deleted accounts take their roster with them
for (const t of ["state", "shifts", "days", "routes", "team_days"]) assert.equal(rows(`SELECT * FROM ${t} WHERE user_id = ?`, B.id).length, 0, t);
assert.match(await (await get("/privacy")).text(), /저장하지 않아요/);

// ---------- hardening ----------
// a dismiss link only works once that day's alarm has started: a leaked key can't switch off tomorrow's alarm in advance
DB.sql.prepare("INSERT OR REPLACE INTO days VALUES (?, '2026-11-21', 'D')").run(idA);
assert.equal((await get(`/off?k=${offA}&d=2026-11-21`)).status, 403);
assert.equal((await get(`/off?k=${offA}&d=2026-12-25`)).status, 403); // no shift that day
// roster limits: the cron loads every account's rows each minute
assert.match(await (await save({ ...form, days: "2099-01-01 D" })).text(), /1년 뒤까지만/);
assert.equal((await api("/api/me/days", "PUT", { days: { "2026-02-31": "D" } }, "tokA")).status, 400); // not a real date
const crowd = Object.fromEntries(Array.from({ length: 201 }, (_, i) => ["동료" + i, "D"]));
assert.equal((await api("/api/me/team", "PUT", { team: { "2026-11-21": crowd } }, "tokA")).status, 400);
// the daily photo cap holds when requests arrive together
const burst = await Promise.all(Array.from({ length: 25 }, () => readA({ images: ["AAAA"] })));
assert.equal(burst.filter((r) => r.status === 429).length, 5);
// wrong invite codes lock that address out for an hour, even for a right code
await admin({ action: "invite", code: "goodcode1", uses: "1" });
for (let i = 0; i < 10; i++) assert.equal((await api("/api/signup", "POST", { invite: "guess" + i, name: "x" })).status, 403);
assert.equal((await api("/api/signup", "POST", { invite: "goodcode1", name: "x" })).status, 429);
assert.match(await (await get("/join", { method: "POST", body: new URLSearchParams({ invite: "goodcode1", name: "x" }) })).text(), /너무 많이 틀렸어요/);
setNow("2026-11-20T06:01:00");
assert.equal((await api("/api/signup", "POST", { invite: "goodcode1", name: "x" })).status, 200);
// leaked shared links: the admin can replace an account's calendar, bus and dismiss keys
await admin({ action: "keys", id: idA });
assert.equal((await get(`/cal/${calA}.ics`)).status, 403);
assert.equal((await get(`/bus/${busA}`)).status, 403);

Date.now = realNow;
console.error = quiet;
console.log = log;
