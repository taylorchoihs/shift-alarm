// Jeju bus information system (bus.jeju.go.kr). Unofficial, no key, no CORS, no SLA: every call to it lives in this file.
import type { Arrival } from "../domain/types.ts";

const BASE = "https://bus.jeju.go.kr/api/";

export async function arrivals(stop: string): Promise<Arrival[]> {
  const r = await fetch(`${BASE}searchArrivalInfoList.do?station_id=${stop}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`버스 정보 ${r.status}`);
  return parseArrivals(await r.json());
}
export function parseArrivals(rows: unknown): Arrival[] {
  if (!Array.isArray(rows)) throw new Error("버스 정보 형식이 달라요");
  return rows.map((b) => ({ route: String(b.ROUTE_NUM), mins: Number(b.PREDICT_TRAV_TM), remain: b.REMAIN_STATION, vh: b.VH_ID }))
    .filter((b) => Number.isFinite(b.mins));
}

// Proxy for the two lookups the in-browser route finder needs. Cached: routes rarely change.
const LOOKUPS: Record<string, [string, string]> = { "stop-routes": ["searchRouteByStationList", "station_id"], "route-stops": ["searchBusRouteStationList", "route_id"] };
export async function lookup(kind: string, id: string, kv: KVNamespace): Promise<string | null> {
  const op = LOOKUPS[kind];
  if (!op || !/^\d{9}$/.test(id)) return null;
  const key = `jeju:${kind}:${id}`;
  const hit = await kv.get(key);
  if (hit) return hit;
  const r = await fetch(`${BASE}${op[0]}.do?${op[1]}=${id}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`제주 버스 API ${r.status}`);
  const rows = await r.json();
  if (!Array.isArray(rows)) throw new Error("제주 버스 API 형식이 달라요");
  // keep only the fields the finder uses
  const slim = JSON.stringify(rows.map((x) => (kind === "stop-routes" ? [x.ROUTE_ID, x.ROUTE_NUM] : [x.STATION_ID, x.STATION_ORD, x.ROUTE_DIST])));
  if (rows.length) await kv.put(key, slim, { expirationTtl: 7 * 86400 });
  return slim;
}

// one fetch per stop per cron run, however many users share it
export function memoArrivals() {
  const memo = new Map<string, Promise<Arrival[]>>();
  return (stop: string) => memo.get(stop) ?? memo.set(stop, arrivals(stop)).get(stop)!;
}
