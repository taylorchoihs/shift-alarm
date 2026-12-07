// JSON API for the iPhone app. The zod schemas here are the contract: scripts/openapi.ts turns them into api.json,
// which the app's client is generated from. Change a shape here, regenerate, and both sides move together.
import { z } from "zod";
import { bump, createUser, deleteUser, loadStats, saveSettings, setBarkKey, setFriends, stateOf, useInvite, userById, userByToken } from "./adapters/db.ts";
import { extract, ExtractOut, type Crop } from "./adapters/claude.ts";
import { deliver } from "./notify.ts";
import { BARK_KEY } from "./adapters/bark.ts";
import { arrivals } from "./adapters/jeju.ts";
import { checkDays, checkRoster } from "./domain/schedule.ts";
import { commuteView, upcoming } from "./domain/departure.ts";
import { apply } from "./domain/learn.ts";
import { baseName, crew, friendsOn } from "./domain/team.ts";
import type { Account, Settings } from "./domain/types.ts";
import { ymd } from "./time.ts";

export const EXTRACTS_PER_DAY = 20; // Claude calls cost money; invite-only users still get a daily cap

const Time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).describe("HH:MM");
const Date_ = z.string().regex(/^\d{4}-\d\d-\d\d$/).describe("YYYY-MM-DD, Korea time");
const StopId = z.string().regex(/^\d{9}$/).describe("Jeju bus stop id");
const Code = z.string().min(1).max(10).describe("shift code as written on the roster, e.g. D, N, 휴");
const Mins = (max: number) => z.number().int().min(0).max(max);
const LatLng = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
const Line = z.string().regex(/^[\w-]{1,10}$/).describe("bus route number, e.g. 315");

export const GoOption = z.object({
  stop: StopId, routes: z.array(Line).describe("empty = any route"), walk: Mins(180), ride: Mins(180).describe("guessed; measured rides override it"),
  walkAfter: Mins(180), dest: StopId.optional().describe("alighting stop; needed to measure the real ride"), name: z.string().max(40),
});
export const BackOption = z.object({ stop: StopId, routes: z.array(Line), walk: Mins(180), name: z.string().max(40) });
export const SettingsIn = z.object({
  shifts: z.array(z.object({ code: Code, start: Time.nullable(), end: Time.nullable() }).refine((s) => (s.start == null) === (s.end == null), "start and end go together")).max(60)
    .refine((xs) => new Set(xs.map((s) => s.code)).size === xs.length, "duplicate shift code"),
  wake: z.boolean().describe("wake-up alarm on/off; leave-home alerts are separate"),
  alarmBefore: Mins(600), recheck: Mins(60).describe("0 = no second check"),
  margin: Mins(180).describe("arrive this many minutes before the shift"),
  home: LatLng.nullable(), work: LatLng.nullable(),
  go: z.array(GoOption).max(6), back: z.array(BackOption).max(6),
  barkKey: z.string().regex(BARK_KEY).nullable(),
});
export const DaysIn = z.object({ days: z.record(Date_, Code.nullable()).describe("date → code; null removes the day") });
const Person = z.string().trim().min(1).max(30);
export const TeamIn = z.object({ team: z.record(Date_, z.record(Person, Code.nullable())).describe("date → coworker → code; null removes. Private to this account") });
export const FriendsIn = z.object({ friends: z.array(Person).max(10).describe("coworkers to follow, names as on the roster (a trailing number is ignored: 박나래 matches 박나래2). Private to this account") });
const FriendDay = z.object({ name: z.string(), code: Code, start: Time.optional(), end: Time.optional() }).describe("no start = their day off");
export const Me = SettingsIn.extend({
  friends: FriendsIn.shape.friends,
  name: z.string(), days: z.record(Date_, Code), calendarUrl: z.string(), busUrl: z.string(),
  team: z.record(Date_, z.record(z.string(), Code)).describe("coworkers' codes from today on, from the roster this account uploaded"),
});
export const SignupIn = z.object({ invite: z.string(), name: z.string().trim().min(1).max(50) });
export const ExtractIn = z.object({ who: z.string().max(50).default(""), images: z.array(z.string().max(7e6).regex(/^[A-Za-z0-9+/=]+$/)).min(1).max(4).describe("base64 JPEG") });
const Bus = z.object({ route: z.string(), mins: z.number(), remain: z.number().nullable(), stop: StopId, stopName: z.string() });
export const CommuteOut = z.object({
  now: z.number(), shift: z.object({ date: Date_, code: Code, start: z.number(), end: z.number() }).nullable(),
  go: z.union([z.object({ error: z.string() }), z.object({
    planned: z.boolean().describe("true within 3 hours before the shift: leave-time advice; otherwise plain arrivals"),
    buses: z.array(Bus.extend({ busAt: z.number(), leaveAt: z.number(), onTime: z.boolean(), catchable: z.boolean(), best: z.boolean() })),
  })]).nullable(),
  back: z.union([z.object({ error: z.string() }), z.object({ buses: z.array(Bus.extend({ leaveAt: z.number().nullable() })) })]).nullable(),
  crew: z.array(z.object({ code: Code, start: Time.optional(), end: Time.optional(), names: z.array(z.string()), same: z.boolean().describe("same code as me") }))
    .describe("coworkers on duty on the shift's day, earliest start first"),
});
export const PlanOut = z.object({
  generated: z.number(),
  days: z.array(z.object({
    date: Date_, code: Code, start: z.number().nullable().describe("ms; null on days off"), end: z.number().nullable(),
    wakeAt: z.number().nullable().describe("wake-up alarm, null when off"),
    leaveAt: z.number().nullable().describe("leave-home alarm by the clock (fastest route, measured ride). Schedule it locally; live pushes may move it later"),
    leaveFrom: z.object({ stop: StopId, name: z.string(), walk: z.number() }).nullable(),
    crew: z.array(z.string()).describe("coworkers on the same shift code"),
    friends: z.array(FriendDay).describe("followed coworkers on that day's roster, in the order picked"),
  })),
}).describe("the next 14 days, for scheduling alarms on the phone so they ring without the server");
export const ErrorOut = z.object({ error: z.string() });

export const toSettings = (s: z.infer<typeof SettingsIn>): Omit<Settings, "days" | "team"> => ({
  shifts: Object.fromEntries(s.shifts.map((x) => [x.code, x.start ? { start: x.start, end: x.end! } : {}])),
  wake: s.wake, before: s.alarmBefore, recheck: s.recheck, home: s.home, work: s.work,
  commute: s.go.length || s.back.length ? { margin: s.margin, go: s.go, back: s.back } : null,
});
export const me = (a: Account, base: string): z.infer<typeof Me> => ({
  name: a.name, days: a.settings.days, friends: a.settings.friends ?? [],
  team: Object.fromEntries(Object.entries(a.settings.team).filter(([d]) => d >= ymd(Date.now()))),
  shifts: Object.entries(a.settings.shifts).map(([code, s]) => ({ code, start: s.start ?? null, end: s.end ?? null })),
  wake: a.settings.wake, alarmBefore: a.settings.before, recheck: a.settings.recheck, margin: a.settings.commute?.margin ?? 10,
  home: a.settings.home, work: a.settings.work, go: a.settings.commute?.go ?? [], back: a.settings.commute?.back ?? [], barkKey: a.barkKey,
  calendarUrl: `${base}/cal/${a.calKey}.ics`, busUrl: `${base}/bus/${a.busKey}`,
});

// Reading a roster takes 1-3 minutes and a phone drops the request as soon as the person switches apps, so it runs in the
// queue consumer: POST stores the photos in KV and queues a job, GET polls it, runExtract saves the result and pings Bark.
export const ExtractJob = z.object({
  status: z.enum(["none", "reading", "done", "failed"]),
  id: z.string().optional(), started: z.number().optional().describe("epoch ms"), who: z.string().optional().describe("the roster name that was looked for"),
  result: ExtractOut.optional().describe("when done: only a suggestion, show it for review, then save with putSettings/putDays"),
  error: z.string().optional().describe("when failed"),
});
type Job = z.infer<typeof ExtractJob>;
export interface ExtractMsg { userId: string; id: string; who: string; n: number }
const JOB_TTL = 2 * 86400, photoKey = (id: string, i: number) => `photos:${id}:${i}`;

// Cuts the person's row out of a photo with the Images binding, for the zoomed second reading. Per half of the date
// columns: the name column and those dates, with the date header pasted right above the row and one row of margin above
// and below (the position comes from the model and can be a little off; the name column says which row is theirs),
// enlarged up to 4x. One transformation per half (5,000 a month are free; past that new ones fail and the reading falls
// back to the whole photo). shortcut: crops on Cloudflare until the Mac mini's local model can do it.
export const cropRow = (env: Env): Crop => async (image, L) => {
  const bytes = Uint8Array.from(atob(image), (c) => c.charCodeAt(0)), src = () => new Blob([bytes]).stream();
  const { width: W, height: H } = (await env.IMAGES.info(src())) as { width: number; height: number };
  const span = (a: number, b: number) => 0 <= a && a < b && b <= 1;
  if (!span(L.header.top, L.header.bottom) || !span(L.row.top, L.row.bottom) || !span(L.names.left, L.names.right) || !span(L.dates.left, L.dates.right)
    || L.row.top < L.header.bottom || L.names.right > L.dates.left) throw new Error("row position doesn't fit the photo: " + JSON.stringify(L));
  const px = (f: number, n: number) => Math.round(f * n), margin = (L.row.bottom - L.row.top) * H;
  const hy = px(L.header.top, H), hh = px(L.header.bottom, H) - hy;
  const y0 = Math.max(hy + hh, Math.round(L.row.top * H - margin)), bh = Math.min(H, Math.round(L.row.bottom * H + margin)) - y0;
  const nx = px(L.names.left, W), nw = px(L.names.right, W) - nx, dl = px(L.dates.left, W), dr = px(L.dates.right, W), mid = Math.round((dl + dr) / 2);
  const piece = (left: number, top: number, width: number, height: number) => env.IMAGES.input(src()).transform({ trim: { left, top, width, height } });
  return Promise.all([[dl, mid], [mid, dr]].map(async ([a, b]) => {
    const w = nw + b - a, h = hh + bh, scale = Math.min(4, 2400 / Math.max(w, h));
    const out = await piece(0, 0, w, h) // only a canvas of the right size: all of it is drawn over
      .draw(piece(nx, hy, nw, hh), { left: 0, top: 0 })
      .draw(piece(a, hy, b - a, hh), { left: nw, top: 0 })
      .draw(piece(nx, y0, nw, bh), { left: 0, top: hh })
      .draw(piece(a, y0, b - a, bh), { left: nw, top: hh })
      .transform({ width: Math.round(w * scale), height: Math.round(h * scale), fit: "contain" })
      .output({ format: "image/jpeg", quality: 90 });
    return new Response(out.image({ encoding: "base64" })).text();
  }));
};

export async function runExtract(env: Env, { userId, id, who, n }: ExtractMsg) {
  const st = stateOf(env.DB, userId), a = await userById(env.DB, userId);
  const current = async () => { const j = (await st.get("extract-job", "json")) as Job | null; return j?.id === id ? j : null; };
  const job = await current();
  if (!a || !job) return; // account gone, or a newer upload replaced this one
  let done: Job;
  try {
    const images = await Promise.all(Array.from({ length: n }, (_, i) => env.KV.get(photoKey(id, i))));
    if (images.some((x) => !x)) throw new Error("올린 사진이 만료됐어요. 다시 올려주세요");
    done = { ...job, status: "done", result: await extract(env.ANTHROPIC_API_KEY, who, images as string[], ymd(Date.now()), cropRow(env)) };
  } catch (e) {
    console.error(e);
    const msg = (e as Error).message;
    // kept a week so a failure can be looked up later (read-only D1 SELECT)
    await st.put("extract-error", `${new Date().toISOString()} ${msg}`.slice(0, 500), { expirationTtl: 7 * 86400 }).catch(() => {});
    done = { ...job, status: "failed", error: "사진 읽기 실패: " + msg };
  }
  await Promise.all(Array.from({ length: n }, (_, i) => env.KV.delete(photoKey(id, i))));
  if (!(await current())) return;
  await st.put("extract-job", JSON.stringify(done), { expirationTtl: JOB_TTL });
  if (a.barkKey) await deliver(a, done.status === "done"
    ? { kind: "info", group: "roster", url: env.BASE_URL + "/upload", title: "📋 근무표 다 읽었어요", body: "눌러서 사진과 비교하고 저장해 주세요" }
    : { kind: "info", group: "roster", url: env.BASE_URL + "/upload", title: "📋 근무표를 읽지 못했어요", body: done.error!.slice(0, 150) }).catch(console.error);
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const bad = (e: z.ZodError | Error) => json({ error: e instanceof z.ZodError ? z.prettifyError(e) : e.message }, 400);

export async function api(req: Request, env: Env, u: URL): Promise<Response> {
  const db = env.DB, base = env.BASE_URL;
  let body: unknown = null;
  if (req.method === "POST" || req.method === "PUT") try { body = await req.json(); } catch { return json({ error: "JSON을 읽을 수 없어요" }, 400); }
  const route = `${req.method} ${u.pathname}`;

  if (route === "POST /api/signup") {
    const p = SignupIn.safeParse(body);
    if (!p.success) return bad(p.error);
    const inv = await useInvite(db, p.data.invite, req.headers.get("cf-connecting-ip") ?? "");
    if (inv !== "ok") return inv === "blocked" ? json({ error: "초대 코드를 너무 많이 틀렸어요. 한 시간 뒤에 다시 해주세요" }, 429) : json({ error: "초대 코드가 틀렸거나 다 쓰였어요" }, 403);
    return json({ token: (await createUser(db, p.data.name)).token });
  }
  const a = await userByToken(db, req.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1]);
  if (!a) return json({ error: "로그인이 필요해요" }, 401);

  switch (route) {
    case "GET /api/me":
      return json(me(a, base));
    case "DELETE /api/me":
      await deleteUser(db, a.id);
      return new Response(null, { status: 204 });
    case "PUT /api/me/settings": {
      const p = SettingsIn.safeParse(body);
      if (!p.success) return bad(p.error);
      // a code dropped from the list takes its days with it (saveSettings), same as the web page
      await saveSettings(db, a.id, toSettings(p.data), {}, ymd(Date.now()));
      await setBarkKey(db, a.id, p.data.barkKey);
      return json(me((await userById(db, a.id))!, base));
    }
    case "PUT /api/me/days": {
      const p = DaysIn.safeParse(body);
      if (!p.success) return bad(p.error);
      const set = Object.fromEntries(Object.entries(p.data.days).filter((e): e is [string, string] => e[1] != null));
      try { checkRoster(ymd(Date.now()), p.data.days); checkDays(a.settings.shifts, set); } catch (e) { return bad(e as Error); }
      const { days: _, team: __, ...rest } = a.settings;
      await saveSettings(db, a.id, rest, p.data.days, ymd(Date.now()));
      return json(me((await userById(db, a.id))!, base));
    }
    case "PUT /api/me/team": {
      const p = TeamIn.safeParse(body);
      if (!p.success) return bad(p.error);
      try { checkRoster(ymd(Date.now()), {}, p.data.team, a.settings.team); } catch (e) { return bad(e as Error); }
      for (const [date, people] of Object.entries(p.data.team))
        for (const [name, code] of Object.entries(people)) if (code && !a.settings.shifts[code]) return bad(new Error(`${date} ${name}의 코드 ${code}가 근무 코드 목록에 없어요`));
      const { days: _, team: __, ...rest } = a.settings;
      await saveSettings(db, a.id, rest, {}, ymd(Date.now()), p.data.team);
      return json(me((await userById(db, a.id))!, base));
    }
    case "PUT /api/me/friends": {
      const p = FriendsIn.safeParse(body);
      if (!p.success) return bad(p.error);
      await setFriends(db, a.id, [...new Set(p.data.friends.map(baseName))].filter(Boolean));
      return json(me((await userById(db, a.id))!, base));
    }
    case "POST /api/extract": {
      const p = ExtractIn.safeParse(body);
      if (!p.success) return bad(p.error);
      if (!env.ANTHROPIC_API_KEY) return json({ error: "ANTHROPIC_API_KEY가 설정되지 않았어요" }, 500);
      if (await bump(db, a.id, "extract:" + ymd(Date.now()), 2 * 86400) > EXTRACTS_PER_DAY) return json({ error: `사진 읽기는 하루 ${EXTRACTS_PER_DAY}번까지예요. 내일 다시 해주세요` }, 429);
      const job: Job = { status: "reading", id: crypto.randomUUID(), started: Date.now(), who: p.data.who || a.name }, { images } = p.data;
      // one KV value per photo: four big ones together could pass KV's 25 MB value limit
      await Promise.all(images.map((img, i) => env.KV.put(photoKey(job.id!, i), img, { expirationTtl: 3600 })));
      await stateOf(db, a.id).put("extract-job", JSON.stringify(job), { expirationTtl: JOB_TTL });
      await env.EXTRACT.send({ userId: a.id, id: job.id!, who: job.who!, n: images.length } satisfies ExtractMsg);
      return json(job, 202);
    }
    case "GET /api/extract":
      return json((await stateOf(db, a.id).get("extract-job", "json")) ?? { status: "none" });
    case "DELETE /api/extract": // reviewed and saved, or thrown away
      await stateOf(db, a.id).put("extract-job", JSON.stringify({ status: "none" }), { expirationTtl: 60 });
      return new Response(null, { status: 204 });
    case "GET /api/plan": {
      const s = a.settings, stats = await loadStats(db), now = Date.now();
      const cfg = s.commute ? { ...s, commute: { ...s.commute, go: apply(s.commute.go, stats) } } : s;
      return json({ generated: now, days: upcoming(cfg, now).map((d) => ({ ...d, crew: crew(s, d.date).find((g) => g.same)?.names ?? [], friends: friendsOn(s, d.date) })) } satisfies z.infer<typeof PlanOut>);
    }
    case "GET /api/commute": {
      const s = a.settings, stats = await loadStats(db);
      const cfg = s.commute ? { ...s, commute: { ...s.commute, go: apply(s.commute.go, stats) } } : s;
      const v = await commuteView(cfg, Date.now(), arrivals);
      return json(commuteOut(v, v.shift ? crew(s, v.shift.date) : []));
    }
  }
  return json({ error: "없는 주소예요" }, 404);
}

export function commuteOut(v: Awaited<ReturnType<typeof commuteView>>, crewToday: z.infer<typeof CommuteOut>["crew"]): z.infer<typeof CommuteOut> {
  const bus = (b: { route: string; mins: number; remain?: number; opt: { stop: string; name: string } }) =>
    ({ route: b.route, mins: b.mins, remain: b.remain ?? null, stop: b.opt.stop, stopName: b.opt.name });
  return {
    now: v.now,
    shift: v.shift && { date: v.shift.date, code: v.shift.code, start: v.shift.startMs, end: v.shift.endMs },
    go: v.go && ("error" in v.go ? v.go : { planned: v.go.planned, buses: v.go.buses.map((b) => ({ ...bus(b), busAt: b.busAt, leaveAt: b.leaveAt, onTime: b.onTime, catchable: b.catchable, best: b === (v.go as { best: unknown }).best })) }),
    back: v.back && ("error" in v.back ? v.back : { buses: v.back.buses.map((b) => ({ ...bus(b), leaveAt: b.leaveAt })) }),
    crew: crewToday,
  };
}
