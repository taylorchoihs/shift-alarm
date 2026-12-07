// 0002 moves the settings JSON into tables. Run it on data shaped exactly like production's and check nothing is lost.
import assert from "node:assert/strict";
import { fakeD1 } from "./d1fake.ts";
import { allUsers, loadStats } from "../src/adapters/db.ts";

const db = fakeD1(1); // schema as production has it today
const cfg = {
  shifts: { H50: { start: "08:30", end: "18:30" }, I22: { start: "09:00", end: "20:30" }, H18: {}, 휴: {} },
  days: { "2026-11-19": "H50", "2026-11-20": "휴", "2026-11-22": "I22" },
  before: 90, recheck: 10, wake: false, who: "지은", origin: "https://x.dev",
  commute: {
    margin: 10,
    go: [
      { stop: "405002036", routes: ["315", "316", "370", "453"], name: "제주시청", walk: 3, ride: 31, walkAfter: 1, dest: "405000153" },
      { stop: "405002035", routes: ["315", "316", "370", "453"], name: "시청건너편", walk: 4, ride: 32, walkAfter: 1, dest: "405000153" },
    ],
    back: [{ stop: "405000154", routes: ["3008", "370", "316", "315"], name: "버스터미널", walk: 1 }],
  },
  home: "33.4996,126.5312", work: "33.5,126.514",
};
db.sql.prepare("INSERT INTO users (id, token_hash, name, cfg, bark_key, cal_key, off_key, created) VALUES ('u1', 'h', '지은', ?, 'BarkKeyA1234567890xyz', 'cal-1', 'off-1', 1)").run(JSON.stringify(cfg));
db.sql.prepare("INSERT INTO users (id, token_hash, name, cfg, cal_key, off_key, created) VALUES ('u2', 'h2', '신규', NULL, 'cal-2', 'off-2', 2)").run(); // joined, never saved
const learned = { "405002036": { ride: [42, 31, 38], early: [-3.5, 0.5] }, "405002035": { ride: [44], early: [] } };
db.sql.prepare("INSERT INTO state VALUES ('u1', 'learn', ?, 9e15), ('u1', 'track', '{}', 9e15), ('u1', 'off:2026-11-19', '{\"round\":2}', 9e15)").run(JSON.stringify(learned));

db.migrate(1);
db.migrate(2); // 0003: coworker roster table
db.migrate(4); // 0005: followed coworkers (a column the loader reads, so it goes in before the first load)
db.migrate(5); // 0006: the live bus page gets its own key (same)

const [a, fresh] = await allUsers(db);
const s = a.settings;
assert.deepEqual(s.shifts, { H50: { start: "08:30", end: "18:30" }, I22: { start: "09:00", end: "20:30" }, H18: {}, 휴: {} });
assert.deepEqual(s.days, cfg.days);
assert.equal(s.wake, false);
assert.equal(s.before, 90);
assert.equal(s.recheck, 10);
assert.deepEqual(s.home, { lat: 33.4996, lng: 126.5312 });
assert.deepEqual(s.work, { lat: 33.5, lng: 126.514 });
assert.deepEqual(s.commute, { margin: 10, go: cfg.commute.go, back: cfg.commute.back });
assert.equal(a.barkKey, "BarkKeyA1234567890xyz");
assert.equal(a.calKey, "cal-1"); // existing calendar subscriptions and links keep working
assert.equal(a.offKey, "off-1");
assert.match(a.busKey, /^[0-9a-f]{32}$/); // 0006: everyone gets a random bus key, different from the shared calendar key
assert.notEqual(a.busKey, fresh.busKey);

// measurements become shared per stop pair; the per-user copies go
assert.deepEqual(await loadStats(db), {
  "405002036>405000153": { ride: [42, 31, 38], early: [-3.5, 0.5] },
  "405002035>405000153": { ride: [44], early: [] },
});
assert.deepEqual(db.sql.prepare("SELECT key FROM state ORDER BY key").all().map((r) => r.key), ["off:2026-11-19"]);

// someone who never saved settings gets the defaults
assert.deepEqual(fresh.settings, { shifts: {}, days: {}, team: {}, wake: true, before: 90, recheck: 10, commute: null, home: null, work: null, friends: [] });
assert.deepEqual(s.team, {}); // 0003 adds the (empty) coworker roster
assert.deepEqual(s.friends, []); // 0005: nobody followed yet

// 0004 drops the old JSON column; everything still loads the same
db.migrate(3);
assert.ok(!db.sql.prepare("PRAGMA table_info(users)").all().some((c) => c.name === "cfg"));
assert.deepEqual((await allUsers(db))[0].settings, s);
