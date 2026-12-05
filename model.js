const DEG = Math.PI / 180;
const MINUTE = 60_000;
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

export function latestAt(samples, time, timestamp = (sample) => sample[0]) {
  let low = 0;
  let high = samples.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (timestamp(samples[middle]) <= time) low = middle + 1;
    else high = middle;
  }
  return low ? samples[low - 1] : null;
}

export function sensorReading(sensor, time) {
  const first = sensor.series[0][0];
  const end = sensor.series.at(-1)[0];
  if (time < first || time > end) return null;

  const reading = latestAt(sensor.series, time);
  return time - reading[0] <= 5 * MINUTE ? reading : null;
}

export function activeAt(interval, time) {
  return Date.parse(interval.start) <= time && time < Date.parse(interval.end);
}

function solarPosition(time, [latitude, longitude]) {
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

function orientRing(ring) {
  const area = ring.reduce((sum, a, index) => {
    const b = ring[(index + 1) % ring.length];
    return sum + a[1] * b[0] - b[1] * a[0];
  }, 0);
  return area < 0 ? ring.slice().reverse() : ring;
}

export function buildingShadows(buildings, time, center) {
  const { elevation, east, north } = solarPosition(time, center);
  if (elevation <= 0) return [];
  const longitudeFactor = R * DEG * Math.cos(center[0] * DEG);
  const latitudeFactor = R * DEG;
  const tangent = Math.tan(elevation);
  const polygons = [];
  for (const { ring, heightM } of buildings) {
    const reach = heightM / tangent;
    const shifted = ring.map(([lat, lon]) => [lat - north * reach / latitudeFactor, lon - east * reach / longitudeFactor]);
    polygons.push([orientRing(shifted)], [orientRing(ring)]);
    for (let index = 1; index < ring.length; index += 1) {
      polygons.push([orientRing([ring[index - 1], ring[index], shifted[index], shifted[index - 1]])]);
    }
  }
  return polygons;
}

export function createShadeModel(buildings, center) {
  const [latitude, longitude] = center;
  const longitudeFactor = R * DEG * Math.cos(latitude * DEG);
  const latitudeFactor = R * DEG;
  const project = ([lat, lon]) => [(lon - longitude) * longitudeFactor, (lat - latitude) * latitudeFactor];

  return (graph, time) => {
    const { elevation, east, north } = solarPosition(time, center);
    if (elevation <= 0) return new Map(graph.edges.map((edge) => [edge.id, 0]));

    const tangent = Math.tan(elevation);
    const footprints = buildings.map((building) => {
      const ring = building.ring.map(project);
      const reach = building.heightM / tangent;
      const dx = east * reach;
      const dy = north * reach;
      const xs = ring.map(([x]) => x);
      const ys = ring.map(([, y]) => y);
      return {
        ring, dx, dy,
        minX: Math.min(...xs) - Math.max(0, dx),
        maxX: Math.max(...xs) - Math.min(0, dx),
        minY: Math.min(...ys) - Math.max(0, dy),
        maxY: Math.max(...ys) - Math.min(0, dy),
      };
    });

    function shaded(x, y) {
      return footprints.some(({ ring, dx, dy, minX, maxX, minY, maxY }) => {
        if (x < minX || x > maxX || y < minY || y > maxY) return false;
        return ring.some((point, index) => segmentIntersectsRay(x, y, dx, dy, point, ring[(index + 1) % ring.length]));
      });
    }

    const projected = graph.nodes.map(project);
    return new Map(graph.edges.map((edge) => {
      const [x1, y1] = projected[edge.a];
      const [x2, y2] = projected[edge.b];
      const samples = Math.max(1, Math.ceil(edge.length / 6));
      let exposed = 0;
      for (let index = 0; index < samples; index += 1) {
        const along = (index + 0.5) / samples;
        if (!shaded(x1 + (x2 - x1) * along, y1 + (y2 - y1) * along)) exposed += 1;
      }
      return [edge.id, exposed / samples];
    }));
  };
}
