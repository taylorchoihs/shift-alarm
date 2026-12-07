// Upload page: drop roster photos → read them (POST /api/extract) → review → save through the same API the app uses.
// The page URL carries the login token (?t=), sent as a Bearer token. It is remembered here too, because the "다 읽었어요"
// Bark notification opens /upload without it (that link passes through Bark's server).
import { review, shrink } from "/roster.js";

const $ = (id) => document.getElementById(id);
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const token = new URLSearchParams(location.search).get("t") || store.get("t") || "";
if (token) store.set("t", token);
const WD = "일월화수목금토";
let me, files = [], picked = null;
let doubts = new Map(), looked = new Set(); // dates the whole-photo reading saw differently from the zoomed one, and the ones the person has touched

async function call(method, path, body) {
  const r = await fetch(path, { method, headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const out = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error("링크가 만료됐거나 잘못됐어요. 새 설정 링크로 다시 열어주세요");
  if (!r.ok || out.error) throw new Error(out.error ?? "서버 오류 " + r.status); // photo reading reports failures inside a 200 (see slowJson)
  return out;
}
// kind: "" plain progress, "ok" / "error" as a colored banner
const say = (msg, kind = "") => { const st = $("status"); st.textContent = msg; st.className = kind && "flash" + (kind === "error" ? " error" : ""); };

// ---------- picking photos ----------
function add(list) {
  const imgs = [...list].filter((f) => f.type.startsWith("image/"));
  if (imgs.length < list.length) say("사진 파일만 올릴 수 있어요", "error");
  files = [...files, ...imgs].slice(0, 4);
  if (files.length === 4 && imgs.length) say("사진은 4장까지예요");
  draw();
}
function draw() {
  $("thumbs").replaceChildren(...files.map((f, i) => {
    const li = document.createElement("li"), img = document.createElement("img"), x = document.createElement("button");
    img.src = URL.createObjectURL(f); img.alt = f.name; img.onload = () => URL.revokeObjectURL(img.src);
    x.type = "button"; x.textContent = "×"; x.ariaLabel = f.name + " 빼기";
    x.onclick = () => { files.splice(i, 1); draw(); };
    li.append(img, x); return li;
  }));
  $("read").disabled = !files.length || !me;
}
const drop = $("drop");
$("file").onchange = (e) => { add(e.target.files); e.target.value = ""; };
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); add(e.dataTransfer.files); };
document.onpaste = (e) => e.clipboardData?.files.length && add(e.clipboardData.files);
window.ondragover = (e) => e.preventDefault(); // a drop outside the box shouldn't open the photo in the tab
window.ondrop = (e) => e.preventDefault();

// ---------- reading: runs on the server (1-3 min); the page only polls, so the person may leave and come back ----------
let waiting = null;
$("read").onclick = async () => {
  $("read").disabled = true; say("사진 보내는 중…");
  try {
    const images = await Promise.all(files.map(shrink));
    wait(await call("POST", "/api/extract", { who: $("who").value.trim() || me.name, images }));
  } catch (e) {
    say(e instanceof TypeError ? "연결이 끊겨서 사진을 보내지 못했어요. 다시 눌러주세요" : "사진을 보내지 못했어요: " + e.message, "error");
    $("read").disabled = false;
  }
};
// what the server has for this person: nothing, still reading, a result to review, or a failure
function wait(job) {
  clearTimeout(waiting); waiting = null;
  if (job.status === "reading" && Date.now() - job.started < 15 * 60e3) {
    $("pick").hidden = true; $("result").hidden = true;
    say(`사진 읽는 중… ${Math.max(1, Math.round((Date.now() - job.started) / 60e3))}분째 (보통 1~3분). 다른 앱으로 가도 괜찮아요${me.barkKey ? ", 다 읽으면 알림을 보내드려요" : ". 나중에 이 페이지를 다시 열면 돼요"}.`);
    waiting = setTimeout(poll, 4000);
  } else if (job.status === "done") {
    picked = review(me, job.result, job.who || me.name);
    if (Object.keys(picked.days).length) { show(job.result); say("다 읽었어요. 사진과 비교해 보고 저장해 주세요"); }
    else again(`근무표에서 "${job.who}" 줄을 못 찾았어요. 아래 "근무표에 적힌 내 이름이 다르면"을 열어 이름을 고친 뒤 다시 읽어주세요`);
  } else if (job.status === "failed" || job.status === "reading") again(job.error ?? "사진 읽기가 너무 오래 걸려서 멈췄어요. 다시 읽어주세요");
  else { $("pick").hidden = false; draw(); }
}
const poll = () => call("GET", "/api/extract").then(wait).catch(() => { waiting = setTimeout(poll, 10e3); }); // offline for a moment: keep trying
document.onvisibilitychange = () => { if (!document.hidden && waiting) poll(); }; // back from another app: check at once

const REST = /^(휴|OFF)$/; // only these default to "쉬는 코드"; anything else must get times or an explicit tick
const known = () => new Map(me.shifts.map((s) => [s.code, s]));
const used = () => new Set([...Object.values(picked.days), ...Object.values(picked.team).flatMap(Object.values)]);

function codeRow(s) {
  const tr = document.createElement("tr");
  tr.dataset.code = s.code;
  tr.innerHTML = `<td><strong></strong></td><td><input type="time"> ~ <input type="time"> <label class="rest"><input type="checkbox"> 쉬는 코드</label></td>`;
  tr.querySelector("strong").textContent = s.code;
  const [a, b, rest] = tr.querySelectorAll("input");
  a.value = s.start ?? ""; b.value = s.end ?? ""; a.ariaLabel = s.code + " 출근"; b.ariaLabel = s.code + " 퇴근";
  rest.checked = !s.start && REST.test(s.code);
  a.oninput = b.oninput = () => { if (a.value || b.value) rest.checked = false; paint(); };
  rest.onchange = () => { if (rest.checked) a.value = b.value = ""; paint(); };
  return tr;
}
// what a day row says about a code: its times, a rest day, or a warning that nothing will ring
function label(code) {
  const s = known().get(code), row = $("codeRows").querySelector(`tr[data-code="${CSS.escape(code)}"]`);
  if (s && !row) return s.start ? `${s.start}~${s.end}` : REST.test(code) ? "쉬는 날" : "⚠ 시각 없는 코드 · 알람 안 울림";
  const [a, b, rest] = row?.querySelectorAll("input") ?? [], tag = s ? "" : " (새 코드)";
  return a?.value && b?.value ? `${a.value}~${b.value}${tag}` : rest?.checked ? `쉬는 날${tag}` : `⚠ ${s ? "시각 없는 코드" : "새 코드"} · 위에서 시각을 넣어주세요`;
}
const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8)}`;
const dayName = (d) => `${md(d)} (${WD[new Date(d + "T00:00:00Z").getUTCDay()]})`;
const doubtful = (d) => { const alt = doubts.get(d); return !!alt && alt !== picked.days[d] && !looked.has(d); };
// redraw the grid and hide new-code rows no day uses any more (e.g. a misread code fixed by hand)
function paint() {
  const u = used();
  for (const tr of $("codeRows").rows) tr.hidden = !u.has(tr.dataset.code);
  $("newCodes").hidden = ![...$("codeRows").rows].some((tr) => !tr.hidden);
  for (const b of $("cal").querySelectorAll("button")) {
    const d = b.dataset.date, code = picked.days[d], l = label(code);
    b.querySelector(".c").textContent = code;
    b.classList.toggle("changed", me.days[d] !== code);
    b.classList.toggle("bad", l.startsWith("⚠"));
    b.classList.toggle("doubtful", doubtful(d));
    b.ariaLabel = `${dayName(d)} ${code} · ${l}${doubtful(d) ? " · 사진 확인 필요" : ""}`;
  }
  const mine = Object.values(picked.days), count = (c) => mine.filter((x) => x === c).length;
  $("legend").replaceChildren(...[...new Set(mine)].sort().map((c) => Object.assign(document.createElement("li"), { textContent: `${c} · ${label(c)} · ${count(c)}일`, className: label(c).startsWith("⚠") ? "bad" : "" })));
  const dates = Object.keys(picked.days), left = dates.filter(doubtful).length;
  $("daySum").textContent = `${dates.length}일 · ${dates.filter((d) => me.days[d] !== picked.days[d]).length}일 바뀜${left ? ` · 확인할 날 ${left}일` : ""}`;
  const warn = ruleWarnings();
  $("ruleNote").hidden = !warn.length; $("ruleNote").textContent = warn.join("\n");
  $("doubtNote").hidden = !left;
  $("doubtNote").textContent = `빨간 칸 ${left}개는 내 줄만 크게 확대해서 읽은 값(지금 값)과 사진 전체로 읽은 값이 달라요. 확대한 쪽이 보통 정확하지만, 사진과 비교해서 다르면 칸을 눌러 고쳐주세요.`;
}
function setCode(d, c) {
  c = c.trim().toUpperCase();
  if (!c) return; // a day can't be emptied here; pick 휴 instead
  picked.days[d] = c; looked.add(d); // chosen by a person: no more warning, whatever they chose
  if (!known().has(c) && !$("codeRows").querySelector(`tr[data-code="${CSS.escape(c)}"]`)) $("codeRows").append(codeRow({ code: c }));
  paint();
}
// tapping a day: pick from the codes this roster uses instead of typing
let editing = null;
function pickFor(d) {
  editing = d;
  const now = picked.days[d], alt = doubtful(d) ? doubts.get(d) : null, was = me.days[d];
  $("dlgTitle").textContent = `${dayName(d)} · 지금 ${now}`;
  $("dlgNote").textContent = [alt && `사진 전체로 읽으면 ${alt}로 보였어요.`, was && was !== now && `원래 일정은 ${was}였어요.`].filter(Boolean).join(" ") || "사진에 적힌 코드를 고르세요.";
  const codes = [...new Set([alt, ...used(), ...known().keys()].filter(Boolean))].sort((a, b) => (a === alt ? -1 : b === alt ? 1 : a.localeCompare(b)));
  $("picks").replaceChildren(...codes.map((c) => {
    const b = document.createElement("button");
    b.type = "button"; b.onclick = () => choose(c); b.className = c === alt ? "alt" : c === now ? "now" : "";
    b.append(c, Object.assign(document.createElement("small"), { textContent: label(c).replace(/ · .*/, "").replace("⚠ ", "") }));
    return b;
  }));
  $("other").value = "";
  $("dlg").showModal();
}
const choose = (c) => { $("dlg").close(); setCode(editing, c); };
$("otherOk").onclick = () => choose($("other").value);
$("other").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); choose($("other").value); } };
$("dlgClose").onclick = () => $("dlg").close();

// checks that need no AI: a day missing inside the row (no alarm that day) and a code no coworker has all month (likely misread)
function ruleWarnings() {
  const dates = Object.keys(picked.days).sort(), out = [];
  if (dates.length) {
    const gaps = [];
    for (let d = dates[0]; d < dates.at(-1); d = new Date(Date.parse(d + "T00:00:00Z") + 864e5).toISOString().slice(0, 10)) if (!(d in picked.days)) gaps.push(`${+d.slice(5, 7)}/${+d.slice(8)}`);
    if (gaps.length) out.push(`⚠ 읽은 일정 중간에 빠진 날이 있어요: ${gaps.join(", ")}. 사진에서 그 칸을 확인해 주세요 (빠진 날은 알람이 없어요).`);
  }
  const others = new Set(Object.values(picked.team).flatMap(Object.values));
  if (others.size) {
    const lone = [...new Set(Object.values(picked.days))].filter((c) => !others.has(c) && !REST.test(c));
    if (lone.length) out.push(`⚠ 다른 사람 줄에는 한 번도 없는 코드: ${lone.join(", ")}. 잘못 읽은 건 아닌지 사진과 비교해 주세요.`);
  }
  return out;
}

function show(ex) {
  doubts = new Map((ex.doubts ?? []).map((x) => [x.date, String(x.code).trim().toUpperCase()])); looked = new Set();
  $("notes").hidden = !ex.notes; $("notes").textContent = "메모: " + ex.notes;
  // saved codes with no times (not 휴/OFF) are listed too: they silently skip the alarm
  const timeless = me.shifts.filter((s) => !s.start && !REST.test(s.code)).map((s) => ({ code: s.code }));
  $("codeRows").replaceChildren(...[...picked.newShifts, ...timeless].map(codeRow));
  const dates = Object.keys(picked.days).sort(), lead = new Date(dates[0] + "T00:00:00Z").getUTCDay(), all = [];
  for (let d = dates[0]; d <= dates.at(-1); d = new Date(Date.parse(d + "T00:00:00Z") + 864e5).toISOString().slice(0, 10)) all.push(d);
  const cell = (cls, text) => Object.assign(document.createElement("span"), { className: cls, textContent: text });
  $("cal").replaceChildren(...[...WD].map((w) => cell("wd", w)), ...Array.from({ length: lead }, () => cell("", "")), ...all.map((d) => {
    if (!(d in picked.days)) return cell("gap", md(d)); // a day the reading skipped keeps its place in the week
    const b = document.createElement("button");
    b.type = "button"; b.dataset.date = d;
    b.append(cell("d", +d.slice(8) === 1 || d === all[0] ? md(d) : String(+d.slice(8))), cell("c", ""));
    b.onclick = () => pickFor(d);
    return b;
  }));
  $("photo").hidden = !files.length;
  $("photo").querySelectorAll("img").forEach((i) => i.remove());
  $("photo").append(...files.map((f) => Object.assign(document.createElement("img"), { src: URL.createObjectURL(f), alt: "올린 근무표 사진" })));
  paint();
  $("teamSum").textContent = picked.people ? `같이 근무하는 사람 ${picked.people}명의 일정도 함께 저장돼요 (나만 볼 수 있어요)` : "";
  $("pick").hidden = true; $("result").hidden = false; scrollTo(0, 0);
}

// back to picking photos, with a message (kind "error") or none; the last reading is forgotten on the server
function again(msg = "") {
  call("DELETE", "/api/extract").catch(() => {});
  $("result").hidden = true; $("pick").hidden = false; say(msg, msg && "error"); draw(); scrollTo(0, 0);
}
$("again").onclick = () => again();

// ---------- saving: new codes first (days and team are checked against the code list) ----------
$("save").onclick = async () => {
  const u = used();
  const rows = [...$("codeRows").rows].filter((tr) => u.has(tr.dataset.code)).map((tr) => {
    const [a, b, rest] = tr.querySelectorAll("input");
    return { code: tr.dataset.code, start: a.value || null, end: b.value || null, rest: rest.checked };
  });
  const half = rows.find((s) => !s.start !== !s.end);
  if (half) return say(`${half.code}의 출근·퇴근 시각을 둘 다 넣어주세요`, "error");
  const blank = rows.find((s) => !s.start && !s.rest);
  if (blank) return say(`${blank.code}의 출퇴근 시각을 넣어주세요. 쉬는 날 코드라면 "쉬는 코드"에 체크해 주세요`, "error");
  $("save").disabled = true; say("저장 중…");
  try {
    if (rows.length) {
      const { name: _n, days: _d, team: _t, calendarUrl: _c, busUrl: _b, ...settings } = me;
      await call("PUT", "/api/me/settings", { ...settings, shifts: [...me.shifts.filter((s) => !rows.some((r) => r.code === s.code)), ...rows.map(({ rest: _r, ...s }) => s)] });
    }
    me = await call("PUT", "/api/me/days", { days: picked.days });
    if (Object.keys(picked.team).length) me = await call("PUT", "/api/me/team", { team: picked.team });
    call("DELETE", "/api/extract").catch(() => {}); // saved: don't offer this reading again next time the page opens
    $("result").hidden = true; $("done").hidden = false; say("");
    $("calSub").href = me.calendarUrl.replace(/^https:/, "webcal:");
    $("calShare").textContent = me.calendarUrl.replace(/\.ics$/, ""); // the subscribe page: safe to send over KakaoTalk
    $("doneMsg").textContent = `일정 ${Object.keys(picked.days).length}일${picked.people ? `, 동료 ${picked.people}명` : ""}을 저장했어요. 알람에는 바로 반영돼요.`;
  } catch (e) { say("저장하지 못했어요: " + e.message + " 다시 눌러주세요", "error"); }
  $("save").disabled = false;
};

$("calCopy").onclick = async () => {
  const page = me.calendarUrl.replace(/\.ics$/, ""); // the subscribe page, not the feed: a bare .ics link only subscribes when opened in Safari
  try { await navigator.clipboard.writeText(page); $("calCopy").textContent = "복사했어요"; }
  catch { prompt("이 주소를 복사하세요", page); }
};

// ---------- start ----------
$("back").href = "/" + location.search;
if (!token) say("링크에 로그인 정보(?t=…)가 없어요. 받은 설정 링크에서 다시 들어와 주세요", "error");
else call("GET", "/api/me").then((m) => {
  me = m; $("who").value = m.name;
  $("hello").textContent = `${m.name}님, 새 근무표 사진을 올려주세요. 저장 전에 확인할 수 있어요.`;
  return call("GET", "/api/extract").then(wait); // a reading may have finished while the page was closed
}).catch((e) => say(e.message, "error"));
