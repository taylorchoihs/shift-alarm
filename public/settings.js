// Settings page behaviour: Kakao map, route finder. The page's URL carries the login token (?t=),
// so requests to the worker reuse location.search.
import { findOptions } from "/finder.js";

const $ = (id) => document.getElementById(id);
const withToken = (path) => path + location.search;

$("upLink").href = withToken("/upload");
$("wake").onchange = (e) => ($("wakeOpts").hidden = e.target.value === "off"); // the wake-up times only matter when it rings

// ---------- map ----------
const pt = (v) => { const m = String(v).match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/); return m && { y: +m[1], x: +m[2] }; };
let mode = "home", map, stations, stopMarks = [];
const marks = {};
function mark(k) {
  const p = pt($(k).value);
  if (!map || !p) return;
  marks[k]?.setMap(null);
  marks[k] = new kakao.maps.Marker({ map, position: new kakao.maps.LatLng(p.y, p.x), title: k === "home" ? "집" : "회사" });
}
function initMap() {
  $("map").textContent = ""; $("map").classList.add("ready");
  map = new kakao.maps.Map($("map"), { center: new kakao.maps.LatLng(33.4996, 126.5312), level: 8 });
  kakao.maps.event.addListener(map, "click", (e) => {
    $(mode).value = e.latLng.getLat().toFixed(6) + "," + e.latLng.getLng().toFixed(6);
    mark(mode);
    $("mHint").textContent = (mode === "home" ? "집" : "회사") + " 위치를 찍었어요";
  });
  ["home", "work"].forEach(mark);
}
if (window.kakao?.maps) kakao.maps.load(initMap);
else $("map").textContent = document.body.dataset.kakao
  ? "카카오 지도 스크립트를 못 불러왔어요: Kakao Developers에서 JavaScript 키, JavaScript SDK 도메인(" + location.origin + "), 카카오맵 사용 설정을 확인해 주세요."
  : "지도를 쓰려면 KAKAO_JS_KEY 설정이 필요해요. 그 전에는 좌표 칸에 직접 넣어도 경로를 찾을 수 있어요.";
$("mHome").onclick = () => { mode = "home"; $("mHint").textContent = "지도에서 집을 누르세요"; };
$("mWork").onclick = () => { mode = "work"; $("mHint").textContent = "지도에서 회사를 누르세요"; };

// ---------- route finder ----------
const getJSON = (path) => fetch(path).then((r) => (r.ok ? r.json() : Promise.reject(new Error("서버 " + r.status))));
async function find(dir) {
  const home = pt($("home").value), work = pt($("work").value), out = $("fOut");
  if (!home || !work) return (out.textContent = "집과 회사를 먼저 찍어주세요");
  out.textContent = "찾는 중… 처음 찾을 땐 20초쯤 걸려요";
  try {
    stations ??= await getJSON("/stations.json");
    const [from, to] = dir === "go" ? [home, work] : [work, home];
    render(dir, await findOptions(from, to, stations, (id) => getJSON(withToken("/jeju/stop-routes/" + id)), (id) => getJSON(withToken("/jeju/route-stops/" + id))));
  } catch (e) { out.textContent = "실패: " + e.message; }
}
function render(dir, r) {
  stopMarks.forEach((m) => m.setMap(null)); stopMarks = [];
  const out = $("fOut"); out.textContent = "";
  if (!r.options.length) return (out.textContent = r.origins.length && r.dests.length ? "직행 버스를 못 찾았어요. 환승이 필요한 경로일 수 있어요." : "700m 안에 정류장이 없어요.");
  r.options.forEach((o, i) => {
    const line = dir === "go" ? [o.from.id, o.routes.join("/"), o.walkFrom, o.ride, o.walkTo, o.to.id].join(" ") : [o.from.id, o.routes.join("/"), o.walkFrom].join(" ");
    const p = document.createElement("p"), b = document.createElement("button");
    p.textContent = `옵션${i + 1}: ${o.from.name} (도보 ${o.walkFrom}분) → ${o.routes.join(", ")}번 약 ${o.ride}분 → ${o.to.name} (도보 ${o.walkTo}분) · 총 ${o.total}분 `;
    b.type = "button"; b.textContent = dir === "go" ? "출근 경로에 추가" : "퇴근 경로에 추가";
    b.style.marginTop = "6px";
    b.onclick = () => { const ta = $(dir + "_options"); ta.value = (ta.value.trim() + "\n" + line + " # " + o.from.name).trim(); ta.closest("details").open = true; b.textContent = "추가됨 ✓ (저장을 눌러야 반영)"; b.disabled = true; };
    p.append(b); out.append(p);
    if (map) stopMarks.push(new kakao.maps.CustomOverlay({ map, position: new kakao.maps.LatLng(o.from.y, o.from.x), yAnchor: 1.8,
      content: '<div style="background:#fff;color:#000;border:1px solid #333;border-radius:4px;padding:0 5px;font-size:13px">' + (i + 1) + "</div>" }));
  });
}
$("fGo").onclick = () => find("go");
$("fBack").onclick = () => find("back");
