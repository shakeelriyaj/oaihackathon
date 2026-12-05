export const floodRefreshMs = 2 * 60_000;

const nwsAlerts = "https://api.weather.gov/alerts/active";
const weather = "https://api.open-meteo.com/v1/forecast";
const floodEvents = new Set(["Flash Flood Warning", "Flood Warning", "Flood Advisory"]);
const quarterHourSeconds = 15 * 60;
const heavyRainMmPerQuarterHour = (2.13 * 25.4) / 4;
const alertCache = new Map();
const rainfallCache = new Map();

function cachedCheck(cache, key, at, check) {
  const cached = cache.get(key);
  if (cached && at - cached.at < floodRefreshMs) return cached.result;
  const result = check().catch(() => null);
  cache.delete(key);
  cache.set(key, { at, result });
  if (cache.size > 24) cache.delete(cache.keys().next().value);
  return result;
}

async function readFeed(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), cache: "no-cache" });
  if (!response.ok) throw new Error(`Weather feed HTTP ${response.status}`);
  return response.json();
}

function alertCheck(point, at) {
  return cachedCheck(alertCache, point, at, async () => {
    const data = await readFeed(`${nwsAlerts}?${new URLSearchParams({ point })}`);
    if (!Array.isArray(data.features)) throw new Error("Invalid NWS alert list");
    return data.features.some(({ properties }) => floodEvents.has(properties?.event)
      && properties.status === "Actual"
      && Date.parse(properties.onset ?? properties.effective) <= at
      && Date.parse(properties.ends ?? properties.expires) > at);
  });
}

function rainCheck(points, at) {
  return cachedCheck(rainfallCache, points.join(";"), at, async () => {
    const coords = points.map((point) => point.split(","));
    const params = new URLSearchParams({
      latitude: coords.map(([lat]) => lat).join(","),
      longitude: coords.map(([, lon]) => lon).join(","),
      minutely_15: "rain",
      past_minutely_15: "4",
      forecast_minutely_15: "1",
      timeformat: "unixtime",
      cell_selection: "nearest",
    });
    const data = await readFeed(`${weather}?${params}`);
    const sites = Array.isArray(data) ? data : [data];
    if (sites.length !== points.length) throw new Error("Missing rainfall response locations");
    const completed = Math.floor(at / (1000 * quarterHourSeconds)) * quarterHourSeconds;
    const checks = sites.map(({ minutely_15: series, minutely_15_units: units }) => {
      if (units?.rain !== "mm" || !Array.isArray(series?.time) || !Array.isArray(series.rain)) return null;
      const rainAt = new Map(series.time.map((time, index) => [time, series.rain[index]]));
      const recent = [0, 1, 2, 3].map((i) => rainAt.get(completed - i * quarterHourSeconds));
      if (recent.some((mm) => Number.isFinite(mm) && mm >= heavyRainMmPerQuarterHour)) return true;
      return recent.every(Number.isFinite) ? false : null;
    });
    return checks.includes(true) ? true : checks.every((value) => value === false) ? false : null;
  });
}

export async function checkLiveFlood(coords, at) {
  const points = [...new Set(coords.map(([lat, lon]) => `${lat.toFixed(3)},${lon.toFixed(3)}`))];
  const [alerts, rain] = await Promise.all([
    Promise.all(points.map((point) => alertCheck(point, at))),
    rainCheck(points, at),
  ]);
  if (alerts.includes(true)) return "alert";
  if (rain === true) return "rain";
  return alerts.every((value) => value === false) && rain === false ? "quiet" : "unavailable";
}
