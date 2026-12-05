import { cityBounds } from "./city.js";
import { setupLiveFeeds, sourceItem } from "./live.js";
import { localClock } from "./model.js";
import { setupTripInputs } from "./trip.js";

const $ = (selector) => document.querySelector(selector);
const L = window.L;
const defaultPlaces = {
  start: { label: "Carroll St & 3rd Ave", coord: [40.677081, -73.986308] },
  goal: { label: "Carroll St & 5th Ave", coord: [40.6751433, -73.9813258] },
};
const levels = { heat: 0, flood: 2, winter: 0 };
const names = ["Off", "Light", "Balanced", "Strong"];
const hazards = [
  { key: "heat", label: "Heat", basis: "Direct sun", icon: "sun" },
  { key: "flood", label: "Flood", basis: "Stormwater model", icon: "waves" },
  { key: "winter", label: "Blizzard", basis: "Recent NYC311 reports", icon: "snow" },
];
const coverage = "Walking only · All five NYC boroughs";
const colors = { route: "#17684d", shortest: "#5c6877", sunny: "#ffc263", search: "#6e58b0" };

let places = defaultPlaces;
let picking;
let fitPending = true;
let request = 0;
let schedule;
let currentPlan;
let hasPath = false;

const map = L.map("map", { zoomControl: false, preferCanvas: true, minZoom: 10, maxZoom: 20 })
  .setView(defaultPlaces.start.coord, 15);
L.control.zoom({ position: "bottomright" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxNativeZoom: 19, maxZoom: 20, updateWhenIdle: true, updateWhenZooming: false,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

const canvas = L.canvas({ padding: 0.2 });
const pathLayer = (options) => L.polyline([], {
  renderer: canvas, interactive: false, smoothFactor: 1.25, ...options,
}).addTo(map);
const explored = pathLayer({ color: colors.search, weight: 2, opacity: 0.45 });
const shortest = pathLayer({ color: colors.shortest, weight: 4, opacity: 0.8, dashArray: "7 8" });
const outline = pathLayer({ color: "#fff", weight: 9 });
const selected = pathLayer({ color: colors.route, weight: 6 });
const sunny = pathLayer({ color: colors.sunny, weight: 3 });

const markers = ["start", "goal"].map((key, i) => L.marker(places[key].coord, {
  interactive: false,
  keyboard: false,
  icon: L.divIcon({
    className: "",
    html: `<span class="endpoint ${i ? "endpoint-dest" : ""}">${i ? "B" : "A"}</span>`,
    iconSize: [25, 25], iconAnchor: [12, 12],
  }),
}).addTo(map));

const graphToggle = $("#graph-toggle");
const graphShown = () => graphToggle.getAttribute("aria-pressed") === "true";
const worker = new Worker(new URL("./planner-worker.js", import.meta.url), { type: "module" });

function tripStatus(message = coverage, error = false) {
  const status = $("#trip-status");
  status.textContent = message;
  status.dataset.error = error;
}

function routeStatus(message) {
  $("#route-status").textContent = message;
}

function setPicking(key) {
  picking = key;
  tripInputs.setPicking(!!key);
  $("#map").classList.toggle("is-picking", !!key);
  if (key) tripStatus(key === "start" ? "Click the map to place your start." : "Click the map to place your destination.");
}

function fitMap(path = [], comparison = []) {
  const points = [places.start.coord, places.goal.coord, ...path, ...comparison];
  map.fitBounds(L.latLngBounds(points), { padding: [46, 62], maxZoom: 17, animate: false });
}

function updatePath(result) {
  const lines = result?.path ?? [];
  hasPath = !!lines.length;
  explored.setLatLngs(graphShown() ? result?.graph?.lines ?? [] : []);
  shortest.setLatLngs(result?.shortest ?? []);
  outline.setLatLngs(lines);
  selected.setLatLngs(lines);
  sunny.setLatLngs(result?.sunny ?? []);

  const legend = $("#map-legend");
  const items = [];
  if (hasPath) items.push(["Selected walk", colors.route]);
  if (result?.shortest.length) items.push(["Shortest walk", colors.shortest, true]);
  if (result?.sunny.length) items.push(["Mostly in sun", colors.sunny]);
  if (graphShown() && result?.graph?.lines.length) items.push(["A* explored", colors.search]);
  legend.replaceChildren(...items.map(([label, color, dashed]) => {
    const item = document.createElement("li");
    const symbol = document.createElement("span");
    symbol.className = dashed ? "legend-symbol is-dashed" : "legend-symbol";
    symbol.style.setProperty("--swatch", color);
    item.append(symbol, label);
    return item;
  }));
  legend.hidden = !items.length;

  const graphSummary = $("#graph-summary");
  graphSummary.hidden = !graphShown() || !result?.graph;
  if (!graphSummary.hidden) {
    graphSummary.textContent = `A* visited ${result.graph.nodes.toLocaleString()} nodes and explored ${result.graph.edges.toLocaleString()} edges.`;
  }
}

const minutes = (meters) => `${(meters / 75).toFixed(1)} min`;
const miles = (meters) => `${(meters / 1609.344).toFixed(2)} mi`;
const exposure = (meters, empty) => meters == null ? "Unavailable" : meters === 0 ? empty : miles(meters);

function showResult(result, { preview, snowPending }) {
  $("#route-results").hidden = false;
  $("#selected-time").textContent = minutes(result.distance);
  $("#selected-distance").textContent = miles(result.distance);
  $("#shortest-time").textContent = minutes(result.shortestDistance);
  $("#shortest-distance").textContent = miles(result.shortestDistance);
  $("#sun-exposure").textContent = preview ? "Estimating…" : result.sunMeters == null
    ? "Unavailable"
    : `${result.distance ? Math.round(result.sunMeters / result.distance * 100) : 0}% · ${minutes(result.sunMeters)}`;
  $("#flood-row").hidden = !levels.flood;
  $("#winter-row").hidden = !levels.winter;
  $("#flood-exposure").textContent = preview ? "Checking…" : exposure(result.floodMeters, "0 mi");
  $("#winter-exposure").textContent = preview || snowPending ? "Checking…" : exposure(result.snowMeters, "No reports nearby");
  $("#route-note").textContent = preview ? "" : result.sunMeters == null
    ? "Route exposure depends on available models and reports."
    : `Sun at about ${localClock.format(result.time)} NYC time, estimated from building shadows.`;
  routeStatus(preview ? "Shortest walk found · checking exposure…"
    : snowPending ? "Checking recent sidewalk reports…" : "");
  updatePath(result);
  if (fitPending) {
    fitMap(result.path, result.shortest);
    fitPending = false;
  }
}

function requestPlan() {
  const id = ++request;
  cancelAnimationFrame(schedule);
  routeStatus(hasPath ? "Updating the walking route…" : "Finding a walk…");
  schedule = requestAnimationFrame(() => {
    worker.postMessage({
      id,
      coords: [places.start.coord, places.goal.coord],
      demo: places === defaultPlaces,
      at: Date.now(),
      trace: graphShown(),
      preview: !hasPath,
      levels,
    });
  });
}

worker.addEventListener("message", ({ data }) => {
  if (data.id !== request) return;
  if (data.kind === "error") {
    if (fitPending) fitMap();
    fitPending = false;
    routeStatus(data.message);
    return;
  }
  currentPlan = data.result;
  showResult(currentPlan, { preview: data.kind === "preview", snowPending: data.snowPending });
});
worker.addEventListener("error", () => routeStatus("The route planner couldn’t start. Refresh to try again."));

function changeTrip(nextPlaces, fit = true) {
  places = nextPlaces;
  [places.start, places.goal].forEach((place, i) => markers[i].setLatLng(place.coord));
  fitPending = fit;
  currentPlan = null;
  $("#route-results").hidden = true;
  updatePath(null);
  requestPlan();
}

const tripInputs = setupTripInputs({
  bounds: cityBounds,
  onSelect: (key, place) => {
    setPicking(null);
    tripStatus(coverage);
    changeTrip({ ...places, [key]: place });
  },
  onPick: () => {
    setPicking(picking ? null : "start");
    if (!picking) tripStatus(coverage);
  },
  onReset: () => {
    setPicking(null);
    tripInputs.setPlaces(defaultPlaces);
    tripStatus(coverage);
    changeTrip(defaultPlaces);
  },
  status: tripStatus,
});
tripInputs.setPlaces(places);

map.on("dragstart zoomstart", () => { fitPending = false; });
map.on("click", ({ latlng }) => {
  if (!picking) return;
  const coords = [latlng.lat, latlng.lng];
  const newPlace = { label: `Map pin · ${coords.map((number) => number.toFixed(4)).join(", ")}`, coord: coords };
  const pickingStart = picking === "start";
  changeTrip({ ...places, [picking]: newPlace }, !pickingStart);
  tripInputs.setPlaces(places);
  setPicking(pickingStart ? "goal" : null);
  if (!picking) tripStatus(coverage);
});

$("#map-focus").addEventListener("click", () => fitMap(currentPlan?.path, currentPlan?.shortest));
graphToggle.addEventListener("click", () => {
  graphToggle.setAttribute("aria-pressed", String(!graphShown()));
  if (graphShown()) requestPlan();
  else updatePath(currentPlan);
});

$("#hazard-levels").innerHTML = hazards.map(({ key, label, icon, basis }) => `
  <fieldset class="hazard" data-hazard="${key}">
    <legend><i class="icon ${icon}" aria-hidden="true"></i> ${label}</legend>
    <p class="hazard-source">${basis}</p>
    <div class="segments">
      ${names.map((name, level) => `
        <label class="segment">
          <input type="radio" class="sr-only" name="${key}" value="${level}" ${levels[key] === level ? "checked" : ""}>
          <span>${name}</span>
        </label>`).join("")}
    </div>
  </fieldset>`).join("");
$("#hazard-levels").addEventListener("change", ({ target }) => {
  levels[target.name] = Number(target.value);
  $("#flood-row").hidden = !levels.flood;
  $("#winter-row").hidden = !levels.winter;
  if (levels.flood && target.name === "flood") $("#flood-exposure").textContent = "Checking…";
  if (levels.winter && target.name === "winter") $("#winter-exposure").textContent = "Checking…";
  requestPlan();
});

const sources = [
  ["Heat · Building shadows", "NYC building heights and solar geometry estimate the time and fraction of a walk in direct sun. The estimate uses building shadows at departure time and omits clouds and tree shade.", [["NYC Building Footprints", "https://data.cityofnewyork.us/d/5zhs-2jue"], ["NOAA solar equations", "https://gml.noaa.gov/grad/solcalc/solareqns.PDF"]]],
  ["Flood · NYC stormwater model", "Routes can avoid streets in DEP’s 2.13-inch-per-hour stormwater scenario. These zones describe modeled susceptibility. Current street-water depth varies with rainfall and drainage.", [["NYC DEP moderate flood model", "https://services2.arcgis.com/IsDCghZ73NgoYoz5/ArcGIS/rest/services/Moderate_Current_Sea_Levels/FeatureServer/0"]]],
  ["Blizzard · Recent sidewalk reports", "Blizzard avoidance uses geolocated NYC311 sidewalk snow or ice requests from the past 72 hours. Segments within 65 m of reports can receive a routing penalty. Report coverage varies by location.", [["NYC311 service requests", "https://data.cityofnewyork.us/d/erm2-nwe9"]]],
  ["Trip search and A*", "NYC GeoSearch and OpenStreetMap suggest locations in all five boroughs. A* combines walking distance and the penalties for enabled hazards. Walking times assume 75 m/min.", [["NYC GeoSearch", "https://geosearch.planninglabs.nyc/docs/"], ["OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"]]],
  ["Live feeds", "NWS warnings for Gowanus and the Battery tide gauge provide live context in their own panel.", [["NWS alerts", "https://www.weather.gov/documentation/services-web-alerts"], ["NOAA tide API", "https://api.tidesandcurrents.noaa.gov/api/prod/"]]],
];
$("#source-list").replaceChildren(...sources.map((args) => sourceItem(...args)));
$("#sources-open").addEventListener("click", () => $("#sources-dialog").showModal());
setupLiveFeeds($("#live-dialog"), $("#live-open"), $("#live-refresh"), $("#live-results"));
tripStatus(coverage);
requestPlan();
