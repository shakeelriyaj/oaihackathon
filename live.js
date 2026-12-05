import { localTime } from "./model.js";

const nwsDocs = "https://www.weather.gov/documentation/services-web-alerts";
const noaaDocs = "https://api.tidesandcurrents.noaa.gov/api/prod/";
const nwspoint = "https://api.weather.gov/alerts/active?point=40.676281,-73.984089";
const station = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=latest&station=8518750&product=water_level&datum=MHHW&time_zone=gmt&units=english&application=ClimateRoute&format=json";

async function json(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(8_000), cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

export function sourceItem(title, detail, links = []) {
  const item = document.createElement("div");
  item.className = "source-item";
  const heading = document.createElement("strong");
  heading.textContent = title;
  const description = document.createElement("p");
  description.textContent = detail;
  item.append(heading, description);
  for (const [label, href] of links) {
    if (!href || !href.startsWith("https://")) continue;
    const link = document.createElement("a");
    link.href = href;
    link.textContent = label;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    item.append(link);
  }
  return item;
}

export function setupLiveFeeds(dialog, open, refresh, container) {
  const feeds = [
    {
      title: "NWS alerts · Gowanus",
      links: [["API documentation", nwsDocs], ["Public API response", nwspoint]],
      fetch: async () => {
        const data = await json(nwspoint);
        if (!Array.isArray(data.features)) throw new Error("Invalid alert collection");
        if (!data.features.length) return "NWS returned no active alerts at this point. Street conditions remain unverified.";
        return data.features.map(({ properties }) => {
          const end = Date.parse(properties.ends || properties.expires);
          return Number.isFinite(end) ? `${properties.event} until ${localTime.format(end)}` : properties.event;
        }).join(" · ");
      },
    },
    {
      title: "NOAA water level · The Battery",
      links: [["API documentation", noaaDocs], ["Public API response", station]],
      fetch: async () => {
        const result = await json(station);
        const reading = result.data?.[0];
        if (!reading || !Number.isFinite(Number(reading.v))) throw new Error("No reading");
        const observedAt = Date.parse(reading.t.replace(" ", "T") + "Z");
        if (!Number.isFinite(observedAt)) throw new Error("Invalid observation time");
        const timestamp = localTime.format(observedAt);
        const freshness = Date.now() - observedAt > 30 * 60_000 ? " Stale reading." : "";
        const preliminary = reading.q === "p" ? " Preliminary observation." : "";
        return `${Number(reading.v).toFixed(2)} ft relative to mean higher high water (MHHW) · ${timestamp}.${freshness}${preliminary} Harbor gauge only.`;
      },
    },
  ];

  async function load() {
    refresh.disabled = true;
    const rows = feeds.map((feed) => sourceItem(feed.title, "Checking the public feed…", feed.links));
    container.replaceChildren(...rows);
    await Promise.allSettled(feeds.map(async (feed, index) => {
      const description = rows[index].querySelector("p");
      try {
        description.textContent = await feed.fetch();
      } catch {
        description.textContent = "Feed unavailable. No current reading was confirmed.";
      }
    }));
    refresh.disabled = false;
  }

  open.addEventListener("click", () => {
    dialog.showModal();
    if (!refresh.disabled) load();
  });
  refresh.addEventListener("click", load);
}
