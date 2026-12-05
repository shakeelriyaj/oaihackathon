import { readGzip } from "./city.js";
import { distanceToSegmentM, findRoute } from "./routing.js";

const levelWeight = [0, 0.8, 2.6, 8];
const reportWindow = 72 * 60 * 60_000;
const reportCacheTime = 10 * 60_000;
const nycTime = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
let reportCache;

export async function loadFloodModel() {
  const data = await readGzip("./data/nyc-flood.bin.gz");
  const header = new DataView(data, 0, 40);
  const width = header.getUint32(8, true);
  const height = header.getUint32(12, true);
  if (header.getUint32(0, true) !== 0x4352464c || header.getUint32(4, true) !== 1
    || data.byteLength !== 40 + width * height) throw new Error("Invalid city flood map");
  const west = header.getFloat64(16, true);
  const north = header.getFloat64(24, true);
  const step = header.getFloat64(32, true);
  const pixels = new Uint8Array(data, 40);
  return ([lat, lon]) => {
    const x = Math.floor((lon - west) / step);
    const y = Math.floor((north - lat) / step);
    return x >= 0 && y >= 0 && x < width && y < height ? pixels[y * width + x] : 0;
  };
}

export function floodEdgeRisk(graph, depthAt) {
  const cache = new Map();
  return (edge) => {
    if (cache.has(edge.id)) return cache.get(edge.id);
    const [lat, lon] = graph.point(edge.a);
    const [lat2, lon2] = graph.point(edge.b);
    const n = Math.max(1, Math.ceil(edge.length / 8));
    let risk = 0;
    for (let i = 0; i < n; i += 1) {
      const f = (i + 0.5) / n;
      const depth = depthAt([lat + (lat2 - lat) * f, lon + (lon2 - lon) * f]);
      risk += [0, 0.55, 1][depth];
    }
    const score = risk / n;
    cache.set(edge.id, score);
    return score;
  };
}

export function recentSnowReports(time) {
  if (reportCache && time - reportCache.time < reportCacheTime) return reportCache.result;
  const parts = Object.fromEntries(nycTime.formatToParts(time - reportWindow).map(({ type, value }) => [type, value]));
  const since = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
  const params = new URLSearchParams({
    $select: "latitude,longitude",
    $where: `complaint_type='Snow or Ice' AND descriptor='Sidewalk' AND created_date >= '${since}' AND latitude IS NOT NULL AND longitude IS NOT NULL`,
    $order: "created_date DESC",
    $limit: "5000",
  });
  const url = `https://data.cityofnewyork.us/resource/erm2-nwe9.json?${params}`;
  const result = fetch(url, { signal: AbortSignal.timeout(9000) }).then(async (response) => {
    if (!response.ok) throw new Error("NYC311 reports unavailable");
    const rows = await response.json();
    return rows.map(({ latitude, longitude }) => ({ coord: [Number(latitude), Number(longitude)] }))
      .filter(({ coord }) => coord.every(Number.isFinite));
  }).catch(() => {
    reportCache = null;
    return null;
  });
  reportCache = { time, result };
  return result;
}

export function snowEdgeRisk(graph, reports) {
  const radius = 65;
  const span = 0.001;
  const cells = new Map();
  for (const report of reports) {
    const [lat, lon] = report.coord;
    const key = `${Math.floor(lat / span)},${Math.floor(lon / span)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(report.coord);
  }
  const cache = new Map();
  return (edge) => {
    if (cache.has(edge.id)) return cache.get(edge.id);
    const a = graph.point(edge.a);
    const b = graph.point(edge.b);
    const south = Math.min(a[0], b[0]) - 0.00061;
    const north = Math.max(a[0], b[0]) + 0.00061;
    const west = Math.min(a[1], b[1]) - 0.00080;
    const east = Math.max(a[1], b[1]) + 0.00080;
    let nearest = radius;
    for (let y = Math.floor(south / span); y <= Math.floor(north / span); y += 1) {
      for (let x = Math.floor(west / span); x <= Math.floor(east / span); x += 1) {
        for (const coord of cells.get(`${y},${x}`) ?? []) {
          nearest = Math.min(nearest, distanceToSegmentM(coord, a, b));
        }
      }
    }
    const score = 1 - nearest / radius;
    cache.set(edge.id, score);
    return score;
  };
}

export function planWalk(graph, baseline, { levels, sun, shadeCovers, modeledFlood, snow, trace }) {
  const heatWeight = sun ? levelWeight[levels.heat] : 0;
  const floodWeight = modeledFlood ? levelWeight[levels.flood] : 0;
  const winterWeight = snow ? levelWeight[levels.winter] : 0;
  if (!heatWeight && !floodWeight && !winterWeight) return baseline;
  return findRoute(graph, (edge) => {
    if (heatWeight && shadeCovers && (!shadeCovers(graph.point(edge.a)) || !shadeCovers(graph.point(edge.b)))) {
      return Infinity;
    }
    return edge.length * (
      (heatWeight ? heatWeight * sun.get(edge.id) : 0)
      + (floodWeight ? floodWeight * modeledFlood(edge) : 0)
      + (winterWeight ? winterWeight * snow(edge) : 0)
    );
  }, graph.start, graph.goal, { trace });
}

export function exposureMeters(graph, route, risk) {
  return route.edgeIds.reduce((sum, id) => sum + graph.length(id) * risk(graph.edge(id)), 0);
}
