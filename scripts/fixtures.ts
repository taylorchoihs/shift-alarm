// Real API responses for the iPhone app's tests: runs the worker on a fake database and saves what it answers.
// run: npm run fixtures   (CI fails when they are stale, so server and app can't drift apart)
import { mkdirSync, writeFileSync } from "node:fs";
import worker from "../server/src/index.ts";
import { createUser } from "../server/src/adapters/db.ts";
import { fakeD1, fakeKV } from "../server/test/d1fake.ts";

const out = new URL("../ios/CommuteKit/Tests/CommuteKitTests/Fixtures/", import.meta.url);
const at = (s: string) => Date.parse(s + "+09:00");
Date.now = () => at("2026-12-01T06:30:00");
globalThis.fetch = (async () => Response.json([ // Jeju bus API: the same two buses at every stop
  { ROUTE_NUM: "315", PREDICT_TRAV_TM: 9, REMAIN_STATION: 4, VH_ID: 1 },
  { ROUTE_NUM: "316", PREDICT_TRAV_TM: 24, REMAIN_STATION: 11, VH_ID: 2 },
])) as typeof fetch;

const DB = fakeD1();
const env = { DB, KV: fakeKV(), TOKEN: "admin", BASE_URL: "https://commute-alarm.example.workers.dev", KAKAO_JS_KEY: "", ANTHROPIC_API_KEY: "" } as unknown as Env;
await createUser(DB, "지은", "fixture-token");
DB.sql.prepare("UPDATE users SET cal_key = 'cal-fixture', bus_key = 'bus-fixture', off_key = 'off-fixture'").run();
DB.sql.prepare("INSERT INTO stop_stats VALUES ('405002036', '405000153', '[42,40,44]', '[]')").run();

const call = async (method: string, path: string, body?: unknown) => {
  const r = await worker.fetch(new Request(env.BASE_URL + path, {
    method, headers: { authorization: "Bearer fixture-token" }, ...(body !== undefined && { body: JSON.stringify(body) }),
  }) as any, env);
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${await r.text()}`);
  return r.json();
};
await call("PUT", "/api/me/settings", {
  shifts: [{ code: "H18", start: "08:00", end: "18:00" }, { code: "K19", start: "11:00", end: "21:00" }, { code: "휴", start: null, end: null }],
  wake: false, alarmBefore: 90, recheck: 10, margin: 10, home: { lat: 33.4996, lng: 126.5312 }, work: { lat: 33.5, lng: 126.514 }, barkKey: null,
  go: [{ stop: "405002036", routes: ["315", "316"], walk: 3, ride: 31, walkAfter: 1, dest: "405000153", name: "제주시청" }],
  back: [{ stop: "405000154", routes: ["316", "315"], walk: 1, name: "버스터미널" }],
});
await call("PUT", "/api/me/days", { days: { "2026-12-01": "H18", "2026-12-02": "휴", "2026-12-03": "K19" } });
await call("PUT", "/api/me/team", { team: { "2026-12-01": { 유하늘: "H18", 문가은: "K19", 이바다: "휴" }, "2026-12-03": { 정다솜: "K19" } } });
await call("PUT", "/api/me/friends", { friends: ["정다솜", "이바다"] });

mkdirSync(out, { recursive: true });
for (const [name, path] of [["me", "/api/me"], ["plan", "/api/plan"], ["commute", "/api/commute"]] as const)
  writeFileSync(new URL(`${name}.json`, out), JSON.stringify(await call("GET", path), null, 2) + "\n");
console.log("fixtures written");
