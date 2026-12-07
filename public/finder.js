// Direct-bus route finder. Plain browser module (served as a static file to the settings page) and imported by the tests.
// from/to: {x: lng, y: lat}. stations: [[id, name, lng, lat, dir]]. getStopRoutes(id) → [[routeId, routeNum]],
// getRouteStops(routeId) → [[stationId, order, cumulativeMeters]].
// Returns options sorted by total minutes: {from, to (stops), routes: [nums], walkFrom, ride, walkTo, total}.
export async function findOptions(from, to, stations, getStopRoutes, getRouteStops) {
  const RADIUS = 700, WALK_M_PER_MIN = 67, DETOUR = 1.3, BUS_M_PER_MIN = 300, MAX_ROUTES = 80;
  const rad = Math.PI / 180;
  const meters = (a, b) => {
    const h = Math.sin(((b.y - a.y) * rad) / 2) ** 2 + Math.cos(a.y * rad) * Math.cos(b.y * rad) * Math.sin(((b.x - a.x) * rad) / 2) ** 2;
    return 2 * 6371e3 * Math.asin(Math.sqrt(h));
  };
  const walk = (m) => Math.max(1, Math.round((m * DETOUR) / WALK_M_PER_MIN));
  const near = (p, n) => stations
    .map(([id, name, x, y, dir]) => ({ id, name: dir ? `${name}[${dir}]` : name, x, y, walk: walk(meters(p, { x, y })), m: meters(p, { x, y }) }))
    .filter((s) => s.m <= RADIUS).sort((a, b) => a.m - b.m).slice(0, n);
  const origins = new Map(near(from, 8).map((s) => [s.id, s]));
  const dests = new Map(near(to, 12).map((s) => [s.id, s]));
  if (!origins.size || !dests.size) return { options: [], origins: [...origins.values()], dests: [...dests.values()] };

  const routeNum = new Map(), atDest = new Set();
  for (const rows of await Promise.all([...origins.keys()].map(getStopRoutes)))
    for (const [rid, num] of rows) routeNum.set(String(rid), String(num));
  for (const rows of await Promise.all([...dests.keys()].map(getStopRoutes))) for (const [rid] of rows) atDest.add(String(rid));
  // only routes serving both ends: hubs like the airport have 100+ route variants, which used to crowd out the right ones
  const rids = [...routeNum.keys()].filter((rid) => atDest.has(rid)).slice(0, MAX_ROUTES);

  const lists = [];
  for (let i = 0; i < rids.length; i += 6) lists.push(...(await Promise.all(rids.slice(i, i + 6).map(getRouteStops)))); // 6 at a time

  const best = new Map(); // "origin|dest" → option
  rids.forEach((rid, k) => {
    const stops = [...lists[k]].sort((a, b) => a[1] - b[1]);
    stops.forEach(([sid, , d0], i) => {
      const o = origins.get(String(sid));
      if (!o) return;
      for (const [did, , d1] of stops.slice(i + 1)) {
        const d = dests.get(String(did));
        if (!d) continue;
        const ride = Math.max(1, Math.round((d1 - d0) / BUS_M_PER_MIN));
        const key = `${o.id}|${d.id}`, cur = best.get(key);
        const total = o.walk + ride + d.walk;
        if (!cur || total < cur.total) best.set(key, { from: o, to: d, routes: [...new Set([...(cur?.routes ?? []), routeNum.get(rid)])], walkFrom: o.walk, ride, walkTo: d.walk, total });
        else if (!cur.routes.includes(routeNum.get(rid)) && ride <= cur.ride + 5) cur.routes.push(routeNum.get(rid));
      }
    });
  });
  // one option per boarding stop: its fastest way to work; drop detours like loop routes that go round the island
  const sorted = [...best.values()].sort((a, b) => a.total - b.total);
  const limit = sorted.length ? sorted[0].total * 2.5 + 10 : 0;
  const perOrigin = new Map();
  for (const opt of sorted) if (opt.total <= limit && !perOrigin.has(opt.from.id)) perOrigin.set(opt.from.id, opt);
  return { options: [...perOrigin.values()].slice(0, 6), origins: [...origins.values()], dests: [...dests.values()] };
}
