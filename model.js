const DEG = Math.PI / 180;
const R = 6_371_008.8;

export const localTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});
export const localClock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "numeric",
  minute: "2-digit",
});
const nycInputTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function nycDateTime(timestamp) {
  const { year, month, day, hour, minute } = Object.fromEntries(
    nycInputTime.formatToParts(timestamp).map(({ type, value }) => [type, value]),
  );
  return { date: `${year.padStart(4, "0")}-${month}-${day}`, time: `${hour}:${minute}` };
}

export function parseNycDateTime(date, time) {
  const wallTime = Date.parse(`${date}T${time}Z`);
  if (!Number.isFinite(wallTime)) return undefined;

  // Sample both sides of a possible DST change. For a repeated hour, use its first occurrence.
  for (const probe of [wallTime, wallTime + 12 * 3_600_000]) {
    const local = nycDateTime(probe);
    const offset = Date.parse(`${local.date}T${local.time}Z`) - probe;
    const instant = wallTime - offset;
    if (!Number.isFinite(instant)) continue;
    const candidate = nycDateTime(instant);
    if (candidate.date === date && candidate.time === time) return instant;
  }
  return undefined;
}

export function solarPosition(time, [latitude, longitude]) {
  const date = new Date(time);
  const start = Date.UTC(date.getUTCFullYear(), 0, 1);
  const next = Date.UTC(date.getUTCFullYear() + 1, 0, 1);
  const yearDays = (next - start) / 86_400_000;
  const utcHours = date.getUTCHours() + date.getUTCMinutes() / 60;
  const angle = 2 * Math.PI * ((time - start) / 86_400_000 - 0.5) / yearDays;
  const equation = 229.18 * (0.000075 + 0.001868 * Math.cos(angle)
    - 0.032077 * Math.sin(angle) - 0.014615 * Math.cos(2 * angle) - 0.040849 * Math.sin(2 * angle));
  const declination = 0.006918 - 0.399912 * Math.cos(angle) + 0.070257 * Math.sin(angle)
    - 0.006758 * Math.cos(2 * angle) + 0.000907 * Math.sin(2 * angle)
    - 0.002697 * Math.cos(3 * angle) + 0.00148 * Math.sin(3 * angle);
  const hour = ((utcHours * 60 + equation + 4 * longitude) / 4 - 180) * DEG;
  const lat = latitude * DEG;
  const elevation = Math.asin(Math.sin(lat) * Math.sin(declination)
    + Math.cos(lat) * Math.cos(declination) * Math.cos(hour));
  const azimuth = Math.atan2(Math.sin(hour), Math.cos(hour) * Math.sin(lat)
    - Math.tan(declination) * Math.cos(lat)) + Math.PI;
  return { elevation, east: Math.sin(azimuth), north: Math.cos(azimuth) };
}

function segmentIntersectsRay(x, y, dx, dy, a, b) {
  const sx = b[0] - a[0];
  const sy = b[1] - a[1];
  const cross = dx * sy - dy * sx;
  if (Math.abs(cross) < 1e-8) return false;
  const ax = a[0] - x;
  const ay = a[1] - y;
  const t = (ax * sy - ay * sx) / cross;
  const u = (ax * dy - ay * dx) / cross;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

export function createShadeModel(buildings, center) {
  const [latitude, longitude] = center;
  const longitudeFactor = R * DEG * Math.cos(latitude * DEG);
  const latitudeFactor = R * DEG;
  const project = ([lat, lon]) => [(lon - longitude) * longitudeFactor, (lat - latitude) * latitudeFactor];
  const footprints = buildings.map(({ ring, heightM }) => {
    const projected = ring.map(project);
    const xs = projected.map(([x]) => x);
    const ys = projected.map(([, y]) => y);
    return { ring: projected, heightM, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  });
  let indexedGraph;
  let vertices;

  return (graph, time) => {
    const { elevation, east, north } = solarPosition(time, center);
    if (elevation <= 0) return { get: () => 0 };
    if (indexedGraph !== graph) {
      indexedGraph = graph;
      vertices = new Map();
    }

    const cellSize = 35;
    const cells = new Map();
    const tangent = Math.tan(elevation);
    for (const building of footprints) {
      const reach = Math.min(850, building.heightM / tangent);
      const dx = east * reach;
      const dy = north * reach;
      const bounds = {
        ring: building.ring, dx, dy,
        minX: building.minX - Math.max(0, dx),
        maxX: building.maxX - Math.min(0, dx),
        minY: building.minY - Math.max(0, dy),
        maxY: building.maxY - Math.min(0, dy),
      };
      for (let i = Math.floor(bounds.minX / cellSize); i <= Math.floor(bounds.maxX / cellSize); i += 1) {
        for (let j = Math.floor(bounds.minY / cellSize); j <= Math.floor(bounds.maxY / cellSize); j += 1) {
          const key = `${i},${j}`;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(bounds);
        }
      }
    }

    function shaded(x, y) {
      const nearby = cells.get(`${Math.floor(x / cellSize)},${Math.floor(y / cellSize)}`);
      return nearby?.some(({ ring, dx, dy, minX, maxX, minY, maxY }) => {
        if (x < minX || x > maxX || y < minY || y > maxY) return false;
        return ring.some((point, index) => segmentIntersectsRay(x, y, dx, dy, point, ring[(index + 1) % ring.length]));
      });
    }

    const cache = new Map();
    return {
      get(id) {
        if (cache.has(id)) return cache.get(id);
        const edge = graph.edge(id);
        if (!vertices.has(edge.a)) vertices.set(edge.a, project(graph.point(edge.a)));
        if (!vertices.has(edge.b)) vertices.set(edge.b, project(graph.point(edge.b)));
        const [x1, y1] = vertices.get(edge.a);
        const [x2, y2] = vertices.get(edge.b);
        const samples = Math.max(1, Math.ceil(edge.length / 6));
        let exposed = 0;
        for (let index = 0; index < samples; index += 1) {
          const along = (index + 0.5) / samples;
          if (!shaded(x1 + (x2 - x1) * along, y1 + (y2 - y1) * along)) exposed += 1;
        }
        const fraction = exposed / samples;
        cache.set(id, fraction);
        return fraction;
      },
    };
  };
}
