// Refresh stations.json (Jeju bus stops with coordinates) from the Jeju BIS open API.
// run: node scripts/stations.mjs   (rarely needed: only when stops are added or moved)
import { writeFileSync } from "node:fs";

const xml = await (await fetch("http://busopen.jeju.go.kr/OpenAPI/service/bis/Station")).text();
const field = (item, tag) => item.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1];
const stations = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)]
  .map(([, item]) => [field(item, "stationId"), field(item, "stationNm"), Number(field(item, "localX")), Number(field(item, "localY")),
    { N: "북", S: "남", E: "동", W: "서" }[field(item, "dirTp")] ?? "", field(item, "useYn")])
  .filter(([id, name, x, y, , use]) => /^\d{9}$/.test(id) && name && use === "Y" && !name.includes("가상정류소") /* virtual stops: route endpoints nobody boards at */ && x > 126 && x < 127.1 && y > 33 && y < 33.7)
  .map(([id, name, x, y, dir]) => [id, name, +x.toFixed(6), +y.toFixed(6), dir]);
if (stations.length < 3000) throw new Error(`only ${stations.length} stations: the API answer looks wrong, keeping the old file`);
writeFileSync(new URL("../public/stations.json", import.meta.url), JSON.stringify(stations));
console.log(`${stations.length} stations`);
