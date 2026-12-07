// Server-rendered pages: settings (fallback for people without the app), join, admin, privacy, live buses.
import { addDays, at, esc, hhmm, weekday, ymd } from "../time.ts";
import { label } from "../domain/commute.ts";
import type { CommuteView } from "../domain/departure.ts";
import type { Account } from "../domain/types.ts";
import { coordsText, optionLines, shiftsText, teamText, type Form } from "./forms.ts";
import { baseName, crew, friendsOn, type CrewGroup } from "../domain/team.ts";

export const html = (body: string, status = 200, bodyAttrs = "", title = "근무 알람") =>
  new Response(
    `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer"><title>${esc(title)}</title><link rel="stylesheet" href="/app.css">
<body${bodyAttrs}>${body}`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY" } }, // pages carry login links
  );

const DEFAULT_SHIFTS = "D 07:00-15:00\nE 14:00-22:00\nN 22:00-07:00\nOFF";

export interface PageOpts { raw?: Form; msg?: string; status?: number }
const field = (label: string, hint: string, control: string) => `<label>${label}${hint ? `<small>${hint}</small>` : ""}${control}</label>`;

export function settingsPage(base: string, kakaoKey: string, testRings: number, a: Account, { raw = {}, msg = "", status = 200 }: PageOpts = {}) {
  const s = a.settings, today = ymd(Date.now()), hasSchedule = Object.keys(s.shifts).length > 0;
  const opt = optionLines(s.commute);
  const v: Form = {
    shifts: hasSchedule ? shiftsText(s.shifts) : DEFAULT_SHIFTS, wake: s.wake ? "on" : "off", before: String(s.before), recheck: String(s.recheck),
    days: Object.entries(s.days).filter(([d]) => d >= today).sort().map(([d, c]) => `${d} (${weekday(d)}) ${c}`).join("\n"),
    go_options: opt.go, back_options: opt.back, go_margin: String(s.commute?.margin ?? 10),
    home: coordsText(s.home), work: coordsText(s.work), bark_key: a.barkKey ?? "", team: teamText(s.team, today),
    ...raw,
  };
  // a code with no times rings nothing; only obvious day-off codes get to look like a quiet day
  const REST = /^(휴|OFF)$/;
  let rows = "";
  if (hasSchedule) for (let i = 0; i < 14; i++) {
    const date = addDays(today, i), code = s.days[date], sh = code ? s.shifts[code] : undefined;
    const same = sh?.start ? crew(s, date).find((g) => g.same)?.names ?? [] : [];
    const sub = [sh?.start && s.wake ? `알람 ${hhmm(at(date, sh.start) - s.before * 60e3)}` : "", same.length ? `같은 시간: ${esc(same.join(", "))}` : ""].filter(Boolean).join(" · ");
    const fr = friendsOn(s, date).map((f) => `<span${f.code === code && f.start ? ' class="same"' : ""}>${esc(f.name)} ${f.start ? `${f.start}~${f.end}` : "쉬는 날"}</span>`).join(" · ");
    rows += `<tr class="${i === 0 ? "today" : ""}${sh?.start ? "" : " off"}"><th>${+date.slice(5, 7)}/${+date.slice(8)} (${weekday(date)})</th>` +
      `<td><b>${esc(code ?? "—")}</b> ${sh?.start ? `${sh.start}~${sh.end}` : !code ? "일정 없음" : REST.test(code) ? "쉬는 날" : `<strong class="bad">시각 없음 · 알람 안 울림</strong>`}${sub ? `<span class="sub">${sub}</span>` : ""}${fr ? `<span class="sub friends">${fr}</span>` : ""}</td></tr>`;
  }
  const picked = new Set(s.friends ?? []);
  const names = [...new Set([...picked, ...Object.entries(s.team).filter(([d]) => d >= today).flatMap(([, p]) => Object.keys(p).map(baseName))])].sort((x, y) => x.localeCompare(y, "ko"));
  const calLink = `${base}/cal/${a.calKey}`; // the subscribe page (calPage); the feed itself is this + ".ics"
  const num = (name: string, max: number, unit = "분") => `<span class="row"><input type="number" inputmode="numeric" name="${name}" min="0" max="${max}" required value="${esc(v[name])}" style="margin:0"> ${unit}</span>`;

  return html(`<h1>근무 알람</h1><p class="mute">${esc(a.name)}님 설정</p>
${msg ? `<p class="flash${status >= 400 ? " error" : ""}" role="status">${esc(msg)}</p>` : ""}
<div class="row"><a class="btn primary" id="upLink" href="/upload">새 근무표 올리기</a>${s.commute ? `<a class="btn" href="${esc(base)}/bus/${esc(a.busKey)}">실시간 버스</a>` : ""}</div>

<section><h2>앞으로 2주</h2>${rows ? `<table>${rows}</table>` : `<p class="mute">아직 일정이 없어요. 위의 <b>새 근무표 올리기</b>로 근무표 사진을 올리면 채워져요.</p>`}</section>

<form method="post">
<section><h2>같이 볼 동료</h2>
${names.length ? `<p class="mute">고른 동료의 출퇴근 시간이 위 2주 표와 캘린더 일정에 같이 나와요. 내가 올린 근무표에서만 가져오고, 동료에게는 아무것도 보내지 않아요. 최대 10명.</p>
<input type="hidden" name="friends_form" value="1"><div class="chips">${names.map((n) => `<label><input type="checkbox" name="friends" value="${esc(n)}"${picked.has(n) ? " checked" : ""}>${esc(n)}</label>`).join("")}</div>`
  : `<p class="mute">근무표를 올리면 같이 근무하는 사람 중에서 고를 수 있어요. 고른 동료의 출퇴근 시간이 2주 표와 캘린더에 같이 나와요.</p>`}
</section>

<section><h2>알람</h2>
${field("기상 알람", "", `<select name="wake" id="wake"><option value="on"${v.wake === "off" ? "" : " selected"}>켜기</option><option value="off"${v.wake === "off" ? " selected" : ""}>끄기 (출발 알림만 받기)</option></select>`)}
<div id="wakeOpts"${v.wake === "off" ? " hidden" : ""}>${field("출근 몇 분 전에 깨울까요", "", num("before", 600))}
${field("다시 잠들지 않았는지 확인", "알람을 끄고 이만큼 뒤에 한 번 더 울려요. 0이면 안 울려요", num("recheck", 60))}</div>
</section>

<section><h2>출퇴근 버스</h2>
<p class="mute">지도에서 집과 회사를 찍고 경로를 찾은 뒤 마음에 드는 옵션을 추가하세요. 여러 개 넣으면 그날 가장 늦게 나가도 되는 버스를 골라 알려줘요. 비워두면 버스 알림은 꺼져요.</p>
<div id="map">지도를 불러오는 중…</div>
<div class="row"><button type="button" id="mHome">집 찍기</button><button type="button" id="mWork">회사 찍기</button><span id="mHint" class="mute" role="status"></span></div>
${field("집 좌표", "위도,경도 · 지도에서 찍으면 채워져요", `<input id="home" name="home" value="${esc(v.home)}" inputmode="decimal" autocomplete="off">`)}
${field("회사 좌표", "위도,경도", `<input id="work" name="work" value="${esc(v.work)}" inputmode="decimal" autocomplete="off">`)}
<div class="row"><button type="button" id="fGo">출근 경로 찾기</button><button type="button" id="fBack">퇴근 경로 찾기</button></div>
<div id="fOut" role="status"></div>
${field("출근 시각보다 일찍 도착", "", num("go_margin", 180))}
<details><summary>경로 직접 고치기</summary>
${field("출근 경로", "한 줄에 하나: 정류장ID 노선 집→정류장분 탑승분 내려서회사까지분 내릴정류장ID # 이름 · 노선 전부면 * · 내릴 정류장이 있으면 실제 탑승 시간을 재서 자동으로 맞춰요", `<textarea id="go_options" name="go_options" rows="4">${esc(v.go_options)}</textarea>`)}
${field("퇴근 경로", "한 줄에 하나: 정류장ID 노선 회사→정류장분 # 이름", `<textarea id="back_options" name="back_options" rows="3">${esc(v.back_options)}</textarea>`)}
</details>
</section>

<section><h2>알림 받는 곳</h2>
${field("Bark 키", "Bark 앱에 보이는 주소에서 api.day.app/ 뒤 부분. 비워두면 알람이 울리지 않아요", `<input name="bark_key" value="${esc(v.bark_key)}" autocomplete="off" autocapitalize="off" spellcheck="false">`)}
</section>

<section><details${raw.shifts ? " open" : ""}><summary>근무 코드·일정 직접 고치기</summary>
<p class="mute">보통은 <b>새 근무표 올리기</b>로 충분해요. 사진이 잘못 읽혔을 때만 여기서 고치세요.</p>
${field("근무 코드", "한 줄에 하나: 코드 출근-퇴근 · 쉬는 날은 코드만", `<textarea name="shifts" rows="6" required>${esc(v.shifts)}</textarea>`)}
${field("날짜별 근무", "한 줄에 하나: 2026-12-01 D · 적은 날짜만 바뀌고 나머지는 그대로예요", `<textarea name="days" rows="10">${esc(v.days)}</textarea>`)}
${field("팀 근무표", "한 사람에 한 줄: 이름 시작날짜 코드 코드 … · 나만 볼 수 있어요", `<textarea name="team" rows="6" wrap="off">${esc(v.team)}</textarea>`)}
</details></section>
<div class="savebar"><button class="primary wide">저장</button></div>
</form>

${a.barkKey ? `<section><h2>테스트 알람</h2><p class="mute">지금부터 1분마다 ${testRings}번, 소리가 점점 커지며 울려요. 알림을 누르면 멈춰요.</p>
<form method="post"><input type="hidden" name="test_alarm" value="1"><button>테스트 알람 보내기</button></form></section>` : ""}
${hasSchedule ? `<section><h2>캘린더에 넣기</h2><p><a class="btn" href="${esc(calLink)}">캘린더 구독 페이지 열기</a></p>
<p class="mute">다른 사람 폰에 넣어 줄 때는 아래 주소를 카카오톡으로 보내세요. 카톡에서 열어도 Safari로 넘어가서 구독할 수 있어요.</p><p><code>${esc(calLink)}</code></p></section>` : ""}
<section><h2>계정</h2><p class="mute">이 페이지 주소가 로그인 대신이에요. 북마크해 두고 다른 사람에게 보내지 마세요. <a href="/privacy">개인정보 처리방침</a></p>
<details><summary>계정 삭제</summary><form method="post">
${field("계정 삭제 확인", '일정·경로·알림 정보가 모두 지워지고 되돌릴 수 없어요. 지우려면 "삭제"라고 적어주세요', `<input name="delete_confirm" autocomplete="off">`)}
<button class="danger">계정 삭제</button></form></details></section>
${kakaoKey ? `<script src="https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(kakaoKey)}&autoload=false"></script>` : ""}
<script type="module" src="/settings.js"></script>`, status, kakaoKey ? ' data-kakao="1"' : "", "근무 알람 설정");
}

// The link to send someone (KakaoTalk etc.) for subscribing. In-app browsers can't subscribe (they show the .ics as text and ignore
// webcal:), so inside KakaoTalk the page reopens itself in the phone's default browser first, where one tap subscribes.
export function calPage(name: string, ics: string) {
  const webcal = ics.replace(/^https:/, "webcal:");
  return html(`<h1>근무 스케줄 캘린더</h1>
<p class="mute">${esc(name)}님의 근무 일정이에요. 한 번 구독하면 새 근무표를 올릴 때마다 캘린더에 자동으로 들어가요.</p>
<section><h2>아이폰</h2><a class="btn primary wide" href="${esc(webcal)}">아이폰 캘린더에 구독</a>
<small class="hint">누른 뒤 <b>구독</b> → <b>추가</b>를 누르세요. 아무 반응이 없으면 카카오톡 같은 앱 안에서 열린 거예요: 오른쪽 아래 <b>⋯</b> → <b>다른 브라우저로 열기</b>(Safari) 후 다시 눌러주세요.</small></section>
<section><h2>갤럭시·구글 캘린더</h2><button type="button" id="copy" class="wide">캘린더 주소 복사</button>
<small class="hint">컴퓨터에서 Google 캘린더 → 다른 캘린더 <b>+</b> → <b>URL로 추가</b>에 붙여넣으세요. 휴대폰 구글 캘린더 앱에서는 추가할 수 없어요.</small>
<p><code>${esc(ics)}</code></p></section>
<script>
if (/KAKAOTALK/i.test(navigator.userAgent)) location.href = "kakaotalk://web/openExternal?url=" + encodeURIComponent(location.href);
document.getElementById("copy").onclick = (e) => navigator.clipboard.writeText(${JSON.stringify(ics)}).then(() => (e.target.textContent = "복사했어요"), () => prompt("이 주소를 복사하세요", ${JSON.stringify(ics)}));
</script>`, 200, "", "근무 스케줄 캘린더");
}

export const joinPage = (msg = "", invite = "") => html(`<h1>근무 알람 가입</h1>${msg ? `<p role="status"><strong>${esc(msg)}</strong></p>` : ""}
<form method="post"><label>초대 코드<input name="invite" required value="${esc(invite)}" autocapitalize="characters"></label>
<label>이름 (스케줄표에 적힌 그대로)<input name="name" required maxlength="50"></label><button>가입</button></form>
<p><small><a href="/privacy">개인정보 처리방침</a></small></p>`, msg ? 400 : 200);

export const adminLogin = () => html(`<h1>관리</h1><form method="post" action="/admin"><label>관리자 토큰<input type="password" name="t" required autocomplete="current-password"></label><button>들어가기</button></form>`);

export function adminPage(users: Account[], codes: { code: string; uses_left: number }[], token: string, health: { lastRun?: number; failed?: number } | null, msg = "") {
  const t = `<input type="hidden" name="t" value="${esc(token)}">`;
  const act = (id: string, action: string, label: string) => `<form method="post" action="/admin" style="display:inline">${t}<input type="hidden" name="action" value="${action}"><input type="hidden" name="id" value="${esc(id)}"><button>${label}</button></form>`;
  return html(`<h1>관리</h1>${msg ? `<p class="flash">${msg}</p>` : ""}
<section><h2>서버 상태</h2><p>${health?.lastRun ? `마지막 실행 ${ymd(health.lastRun)} ${hhmm(health.lastRun)} · 실패 ${health.failed ?? 0}명` : "아직 실행 기록이 없어요"}
${health?.lastRun && Date.now() - health.lastRun > 5 * 60e3 ? " · <b>⚠️ 5분 넘게 멈춰 있어요</b>" : ""}</p></section>
<section><h2>초대 코드</h2><ul>${codes.map((c) => `<li><code>${esc(c.code)}</code> · 남은 가입 ${c.uses_left}명</li>`).join("") || "<li>없음</li>"}</ul>
<form method="post" action="/admin">${t}<input type="hidden" name="action" value="invite">
<label>코드<small>영문·숫자 8~20자. 짧으면 맞히기 쉬워요</small><input name="code" required pattern="[A-Za-z0-9-]{8,20}"></label><label>몇 명까지<input type="number" name="uses" min="1" max="500" value="20" required></label><button>만들기</button></form></section>
<section><h2>사용자 ${users.length}명</h2><ul>${users.map((x) => `<li>${esc(x.name)} · 가입 ${ymd(x.created)} · 근무 ${Object.keys(x.settings.days).length}일 · ${x.barkKey ? "Bark" : x.pushToken ? "앱" : "알림 없음"}
${act(x.id, "reset", "설정 링크 새로 발급")} ${act(x.id, "keys", "공유 링크 새로 발급")}</li>`).join("")}</ul>
<p><small>설정 링크: 잃어버린 사람에게 새 링크를 만들어 줘요. 예전 링크는 바로 막혀요.<br>공유 링크: 캘린더·실시간 버스·알람 끄기 주소가 새어 나갔을 때 써요. 예전 캘린더 구독도 끊겨요.</small></p></section>`);
}

export const PRIVACY = `<h1>개인정보 처리방침</h1>
<p>근무 알람은 교대 근무자의 출근 알람과 버스 안내를 위한 서비스예요.</p>
<h2>저장하는 정보</h2><ul><li>이름(스케줄표에서 내 줄을 찾는 용도)</li><li>근무 코드와 날짜별 근무</li><li>집·회사 좌표와 출퇴근 버스 경로</li><li>알림을 보내기 위한 Bark 키 또는 기기 푸시 토큰</li>
<li>팀 근무표를 넣은 경우: 같은 근무표에 있는 동료의 이름과 날짜별 근무 코드 (같이 근무하는 사람을 보여주는 용도, 넣은 본인만 볼 수 있어요)</li>
<li>같이 볼 동료로 고른 이름 (위 근무표에서 그 사람들의 근무 시간만 골라 보여주는 용도, 동료에게 알리거나 공유하지 않아요)</li></ul>
<h2>저장하지 않는 정보</h2><p>근무표 사진은 읽은 뒤 바로 버리고 저장하지 않아요. 동료의 사번 등 이름과 근무 코드 외의 정보는 저장하지 않아요.</p>
<h2>외부로 보내는 곳</h2><ul><li>Anthropic(Claude): 근무표 사진 읽기</li><li>제주특별자치도 버스정보시스템: 정류장 도착 정보 조회(정류장 번호만)</li><li>카카오: 설정 화면의 지도 표시</li><li>Bark: 알림 전송(Bark를 쓰는 경우)</li></ul>
<h2>버스 측정</h2><p>정류장 사이 버스 운행 시간은 개인과 상관없이 버스 전체를 기준으로 재고, 같은 정류장을 쓰는 사람끼리 공유해요.</p>
<h2>보관과 삭제</h2><p>지난 근무 기록과 팀 근무표는 35일 뒤 지워져요. 설정 화면 맨 아래 "계정 삭제"로 모든 정보를 바로 지울 수 있어요.</p>`;

export function livePage(v: CommuteView, measured: string[], crewToday: CrewGroup[] = []) {
  const fail = (e: { error: string }) => `<p>버스 정보를 못 받았어요 (${esc(e.error)})</p>`;
  let out = `<h1>🚌 출퇴근 버스</h1><p>${hhmm(v.now)} 기준 · 30초마다 새로고침</p>`;
  out += v.shift ? `<p><b>${v.shift.date} ${esc(v.shift.code)}</b> ${hhmm(v.shift.startMs)}~${hhmm(v.shift.endMs)}</p>` : "<p>앞으로 일주일 안에 근무가 없어요.</p>";
  if (crewToday.length) out += `<h2>같이 근무</h2><ul>${crewToday.map((g) => `<li${g.same ? ' style="font-weight:bold"' : ""}>${esc(g.code)} ${g.start}~${g.end}${g.same ? " (나랑 같음)" : ""}: ${esc(g.names.join(", "))}</li>`).join("")}</ul>`;
  if (v.go) {
    out += "<h2>출근</h2>";
    if ("error" in v.go) out += fail(v.go);
    else if (!v.go.buses.length) out += "<p>도착 예정 버스가 없어요.</p>";
    else if (v.go.planned) {
      const best = v.go.best;
      out += "<ul>" + v.go.buses.map((b) => `<li${b === best ? ' style="font-weight:bold"' : ""}>${esc(label(b))} ${b.mins}분 뒤 (${hhmm(b.busAt)}, ${esc(b.remain)}정거장 전) → ` +
        (!b.catchable ? "이미 못 타요" : `${hhmm(b.leaveAt)}에 나가기`) + (b.onTime ? "" : " · 지각") + (b === best ? " ⭐ 추천" : "") + "</li>").join("") + "</ul>";
    } else out += "<ul>" + v.go.buses.map((b) => `<li>${esc(label(b))} ${b.mins}분 뒤</li>`).join("") + "</ul>";
  }
  if (v.back) {
    out += "<h2>퇴근</h2>";
    if ("error" in v.back) out += fail(v.back);
    else if (!v.back.buses.length) out += "<p>도착 예정 버스가 없어요.</p>";
    else out += "<ul>" + v.back.buses.map((b) => `<li>${esc(label(b))} ${b.mins}분 뒤 (${esc(b.remain)}정거장 전) → ` +
      (b.leaveAt != null ? `${hhmm(b.leaveAt)}에 나가기` : "이미 못 타요") + "</li>").join("") + "</ul>";
  }
  if (!v.go && !v.back) out += "<p>설정 페이지에서 출퇴근 경로를 먼저 넣어주세요.</p>";
  if (measured.length) out += `<h2>실측</h2><ul>${measured.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`;
  return html(`<meta http-equiv="refresh" content="30"><meta name="apple-mobile-web-app-capable" content="yes">${out}`);
}
