// Web routes: links people tap (dismiss, calendar, live buses), join/admin, and the token-protected settings page.
import { addInvite, allUsers, createUser, deleteUser, hash, invites, loadStats, resetToken, rotateKeys, saveSettings, setBarkKey, setFriends, stateOf, useInvite, userByKey, userByToken } from "../adapters/db.ts";
import { BARK_KEY, sendBark } from "../adapters/bark.ts";
import { arrivals, lookup } from "../adapters/jeju.ts";
import { checkRoster, dismiss, ics, type Dismissal } from "../domain/schedule.ts";
import { commuteView } from "../domain/departure.ts";
import { apply, summary } from "../domain/learn.ts";
import { baseName, crew } from "../domain/team.ts";
import type { Account } from "../domain/types.ts";
import { at, ymd } from "../time.ts";
import { TEST_RINGS, testAlarm } from "../jobs.ts";
import { coords, parse, type Form } from "./forms.ts";
import { PRIVACY, adminLogin, adminPage, calPage, html, joinPage, livePage, settingsPage, type PageOpts } from "./pages.ts";

export async function web(req: Request, env: Env, u: URL): Promise<Response> {
  const db = env.DB, base = env.BASE_URL;

  if (u.pathname === "/privacy") return html(PRIVACY);

  if (u.pathname === "/off") {
    const a = await userByKey(db, "off", u.searchParams.get("k")), d = u.searchParams.get("d") ?? "";
    if (!a || !(d === "test" || /^\d{4}-\d\d-\d\d$/.test(d))) return html("<h1>잘못된 링크</h1>", 403);
    // only an alarm that has started ringing can be dismissed: a leaked key can't switch off tomorrow's alarm ahead of time
    const sh = a.settings.shifts[a.settings.days[d] ?? ""];
    if (d !== "test" && !(sh?.start && Date.now() >= at(d, sh.start) - a.settings.before * 60e3)) return html("<h1>아직 울리지 않은 알람이에요</h1>", 403);
    const st = stateOf(db, a.id);
    if (d === "test") return await st.put("test", JSON.stringify({ done: true }), { expirationTtl: 3600 }), html("<h1>테스트 알람 꺼짐 ✅</h1>");
    const { next, done } = dismiss(await st.get("off:" + d, "json") as Dismissal | null, a.settings.recheck, Date.now());
    await st.put("off:" + d, JSON.stringify(next), { expirationTtl: 3 * 86400 });
    return html(done ? "<h1>좋은 하루 보내요 ✅</h1><p>오늘 알람은 끝났어요.</p>"
      : `<h1>알람 해제됨 ⏸</h1><p>${a.settings.recheck}분 뒤에 다시 잠들지 않았는지 한 번 더 울려요. 그때 한 번 더 눌러주세요.</p>`);
  }
  const calPath = u.pathname.match(/^\/cal\/([\w-]+)\.ics$/);
  if (calPath || u.pathname === "/cal.ics") { // /cal.ics?k= is the older link form, kept for existing subscriptions
    const a = await userByKey(db, "cal", calPath?.[1] ?? u.searchParams.get("k"));
    console.log(`calendar ${req.method} ${a ? 200 : 403} ${req.headers.get("user-agent")}`);
    if (!a) return new Response("forbidden", { status: 403 });
    return new Response(ics(a.settings, Date.now()), { headers: { "content-type": "text/calendar; charset=utf-8" } });
  }
  const calLinkPath = u.pathname.match(/^\/cal\/([\w-]+)$/);
  if (calLinkPath) {
    const a = await userByKey(db, "cal", calLinkPath[1]);
    return a ? calPage(a.name, `${base}/cal/${a.calKey}.ics`) : html("<h1>잘못된 링크</h1>", 403);
  }
  const busPath = u.pathname.match(/^\/bus\/([\w-]+)$/);
  if (busPath) {
    const a = await userByKey(db, "bus", busPath[1]);
    if (!a) return html("<h1>잘못된 링크</h1>", 403);
    const stats = await loadStats(db), s = a.settings;
    const cfg = s.commute ? { ...s, commute: { ...s.commute, go: apply(s.commute.go, stats) } } : s;
    const v = await commuteView(cfg, Date.now(), arrivals);
    return livePage(v, summary(s.commute?.go ?? [], stats), v.shift ? crew(s, v.shift.date) : []);
  }

  if (u.pathname === "/join") {
    if (req.method !== "POST") return joinPage("", u.searchParams.get("code") ?? "");
    const f = Object.fromEntries(await req.formData()) as Form, name = String(f.name ?? "").trim().slice(0, 50);
    if (!name) return joinPage("이름을 넣어주세요", f.invite);
    const inv = await useInvite(db, f.invite, req.headers.get("cf-connecting-ip") ?? "");
    if (inv !== "ok") return joinPage(inv === "blocked" ? "초대 코드를 너무 많이 틀렸어요. 한 시간 뒤에 다시 해주세요" : "초대 코드가 틀렸거나 다 쓰였어요", f.invite);
    const link = `${base}/?t=${(await createUser(db, name)).token}`;
    return html(`<h1>가입 완료 🎉</h1><p>아래가 <b>내 설정 링크</b>예요. 비밀번호 대신이라 다른 사람에게 보내지 말고, 지금 북마크해 두세요.</p>
<p><a href="${link}">${link}</a></p>`);
  }

  if (u.pathname === "/admin") {
    // the token comes in the POST body, never the URL: URLs end up in request logs and browser history
    if (req.method !== "POST") return adminLogin();
    const f = Object.fromEntries(await req.formData()) as Form;
    if (!env.TOKEN || await hash(f.t ?? "") !== await hash(env.TOKEN)) return html("<h1>403</h1>", 403); // hashes: no timing hint about the token
    let msg = "";
    {
      if (f.action === "invite" && /^[A-Za-z0-9-]{8,20}$/.test(f.code ?? "")) {
        const code = f.code!.toUpperCase();
        await addInvite(db, code, Math.min(500, Math.max(1, Number(f.uses) || 1)));
        msg = `초대 코드 ${code} 저장됨 · 가입 주소: ${base}/join?code=${code}`;
      } else if (f.action === "reset" && f.id) {
        msg = `새 설정 링크: <code>${base}/?t=${await resetToken(db, f.id)}</code>`;
      } else if (f.action === "keys" && f.id) {
        await rotateKeys(db, f.id);
        msg = "공유 링크를 새로 만들었어요. 캘린더는 설정 화면의 새 주소로 다시 구독해야 해요";
      }
    }
    return adminPage(await allUsers(db), await invites(db), env.TOKEN, await stateOf(db, "").get("health", "json"), msg);
  }

  // ---------- below here: the person's own settings, by the token in their link ----------
  const a = await userByToken(db, u.searchParams.get("t"));
  if (!a) return html(`<h1>링크가 맞지 않아요</h1><p>가입했다면 가입할 때 받은 설정 링크로 들어와 주세요. 처음이라면 <a href="/join">가입</a>하세요.</p>`, 403);
  const page = (acc: Account, o?: PageOpts) => settingsPage(base, env.KAKAO_JS_KEY ?? "", TEST_RINGS, acc, o);

  const jeju = u.pathname.match(/^\/jeju\/([\w-]+)\/(\d{9})$/);
  if (jeju) {
    try {
      const body = await lookup(jeju[1], jeju[2], env.KV);
      return body ? new Response(body, { headers: { "content-type": "application/json" } }) : new Response("not found", { status: 404 });
    } catch (e) {
      return new Response((e as Error).message, { status: 502 });
    }
  }

  if (req.method !== "POST") return page(a);

  const fd = await req.formData(), raw = Object.fromEntries(fd) as Form; // fd: checkboxes (friends) repeat a name
  if ("delete_confirm" in raw) {
    if (raw.delete_confirm!.trim() !== "삭제") return page(a, { msg: '계정을 지우려면 칸에 "삭제"라고 적어주세요', status: 400 });
    await deleteUser(db, a.id);
    return html("<h1>계정을 삭제했어요</h1><p>저장된 일정, 경로, 알림 정보가 모두 지워졌어요. 애플 캘린더 구독도 직접 지워 주세요.</p>");
  }
  if ("test_alarm" in raw) {
    if (!a.barkKey) return page(a, { msg: "Bark 키를 먼저 저장해 주세요", status: 400 });
    try {
      await sendBark(a.barkKey, testAlarm(base, a, 0)); // first ring right away; the cron sends the louder ones
    } catch (e) {
      return page(a, { msg: "Bark로 보내지 못했어요: " + (e as Error).message, status: 502 });
    }
    await stateOf(db, a.id).put("test", JSON.stringify({ at: Date.now() }), { expirationTtl: 3600 });
    return page(a, { msg: `테스트 알람을 보냈어요. 1분마다 커지며 ${TEST_RINGS}번 울려요` });
  }
  try {
    const bark = String(raw.bark_key ?? "").trim();
    if (bark && !BARK_KEY.test(bark)) throw new Error("Bark 키 형식이 이상해요 (Bark 앱 주소의 api.day.app/ 뒤 영문·숫자 부분)");
    const friends = [...new Set(fd.getAll("friends").map((n) => baseName(String(n))))].filter(Boolean);
    if (friends.length > 10) throw new Error("같이 볼 동료는 10명까지 고를 수 있어요");
    const { days, team, ...rest } = parse({ ...raw, self: a.name });
    if (Object.keys(rest.shifts).length > 60) throw new Error("근무 코드는 60개까지 넣을 수 있어요");
    checkRoster(ymd(Date.now()), days, team, a.settings.team);
    await saveSettings(db, a.id, { ...rest, home: coords(raw.home), work: coords(raw.work) }, days, ymd(Date.now()), team);
    await setBarkKey(db, a.id, bark || null);
    if (raw.friends_form) await setFriends(db, a.id, friends); // no picker on the page (no roster yet) → keep the list
    return page((await userByToken(db, u.searchParams.get("t")))!, { msg: "저장됨" });
  } catch (e) {
    return page(a, { raw, msg: (e as Error).message, status: 400 });
  }
}
