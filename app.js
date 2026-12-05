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
const manhattanPlaces = {
  start: { label: "Washington Square Park, Manhattan", coord: [40.73082, -73.99733] },
  goal: { label: "Union Square, Manhattan", coord: [40.73588, -73.99096] },
};
const levels = { heat: 0, flood: 2, winter: 0 };
const draftLevels = { ...levels };
const names = ["Off", "Light", "Balanced", "Strong"];
const mobile = matchMedia("(max-width: 720px)");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const hazards = [
  { key: "heat", label: "Heat", basis: "Direct sun", icon: "sun" },
  { key: "flood", label: "Flood", basis: "Stormwater model", icon: "waves" },
  { key: "winter", label: "Blizzard", basis: "Recent NYC311 reports", icon: "snow" },
];
const coverage = "Walking only · All five NYC boroughs";
const colors = { route: "#1b695b", shortest: "#65716f", sunny: "#f6c36d", search: "#6e58b0" };
const mapLayers = {
  heat: {
    colors: ["#e65a39", "#ad182d"], labels: ["25–74% direct sun", "75%+ direct sun"],
    empty: "No nearby streets meet the sun threshold.",
  },
  flood: {
    colors: ["#2785cc", "#174ba0"], labels: ["Modeled flood risk", "Higher modeled flood risk"],
    empty: "No modeled flood risk on nearby streets.",
  },
  winter: {
    colors: ["#9262bd", "#673092"], labels: ["Near a sidewalk report", "Closest to a sidewalk report"],
    empty: "No recent snow or ice reports near this walk.",
  },
};

let places = defaultPlaces;
let picking;
let fitPending = true;
let request = 0;
let layerRequest = 0;
let schedule;
let layerSchedule;
let layerState = "idle";
let currentPlan;
let hasPath = false;
let fitted = false;

const map = L.map("map", { zoomControl: false, preferCanvas: true, minZoom: 10, maxZoom: 20 })
  .setView(defaultPlaces.start.coord, 15);
L.control.zoom({ position: "bottomright" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxNativeZoom: 19, maxZoom: 20, updateWhenIdle: true, updateWhenZooming: false,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

const layerPane = map.createPane("hazardStreets");
layerPane.style.zIndex = 390;
layerPane.style.pointerEvents = "none";
const hazardCanvas = L.canvas({ pane: "hazardStreets", padding: 0.15 });
const streetLayers = [4, 5].map((weight) => L.polyline([], {
  pane: "hazardStreets", renderer: hazardCanvas, interactive: false, opacity: 0.83, weight,
}).addTo(map));
const canvas = L.canvas({ padding: 0.2 });
const pathLayer = (options) => L.polyline([], {
  renderer: canvas, interactive: false, smoothFactor: 1.25, ...options,
}).addTo(map);
const explored = pathLayer({ color: colors.search, weight: 2, opacity: 0.45 });
const shortest = pathLayer({ color: colors.shortest, weight: 4, opacity: 0.72, dashArray: "7 8" });
const outline = pathLayer({ color: "#fff", weight: 10, opacity: 0.96 });
const selected = pathLayer({ color: colors.route, weight: 7 });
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
const layerSelect = $("#map-layer");
const graphShown = () => graphToggle.getAttribute("aria-pressed") === "true";
const worker = new Worker(new URL("./planner-worker.js", import.meta.url), { type: "module" });
const sheet = $("#route-sheet");
const sheetToggle = $("#sheet-toggle");
const sheetScroll = $("#sheet-scroll");

function setSheetExpanded(expanded) {
  sheet.dataset.expanded = String(expanded);
  sheetToggle.setAttribute("aria-expanded", String(expanded));
  sheetScroll.inert = mobile.matches && !expanded;
}

setSheetExpanded(false);
mobile.addEventListener("change", () => setSheetExpanded(false));
let gesture;
let dragged = false;
sheetToggle.addEventListener("click", (event) => {
  if (!dragged || event.detail === 0) setSheetExpanded(sheet.dataset.expanded !== "true");
  dragged = false;
});
sheetToggle.addEventListener("pointerdown", (event) => {
  if (!mobile.matches || !event.isPrimary || event.button !== 0) return;
  dragged = false;
  gesture = { id: event.pointerId, y: event.clientY, expanded: sheet.dataset.expanded === "true" };
  sheetToggle.setPointerCapture(event.pointerId);
});
sheetToggle.addEventListener("pointermove", (event) => {
  if (event.pointerId !== gesture?.id) return;
  const dy = event.clientY - gesture.y;
  if (Math.abs(dy) < 7 && !dragged) return;
  dragged = true;
  sheet.dataset.dragging = "true";
  sheet.style.setProperty("--sheet-drag-px", `${gesture.expanded ? Math.max(0, dy) : Math.min(0, dy)}px`);
});
function finishDrag(event) {
  if (event.pointerId !== gesture?.id) return;
  const dy = event.clientY - gesture.y;
  if (event.type === "pointerup" && Math.abs(dy) >= 35) setSheetExpanded(dy < 0);
  sheet.style.removeProperty("--sheet-drag-px");
  delete sheet.dataset.dragging;
  gesture = null;
}
sheetToggle.addEventListener("pointerup", finishDrag);
sheetToggle.addEventListener("pointercancel", finishDrag);
sheet.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !mobile.matches || sheet.dataset.expanded !== "true") return;
  setSheetExpanded(false);
  sheetToggle.focus();
});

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
  const panel = $(".trip-panel").getBoundingClientRect();
  const size = map.getSize();
  const topLeft = mobile.matches
    ? [34, Math.min(panel.bottom + 26, size.y * 0.52)]
    : [panel.right + 35, 55];
  const sheetHeight = mobile.matches ? sheetToggle.offsetHeight : 0;
  map.fitBounds(L.latLngBounds(points), {
    paddingTopLeft: topLeft, paddingBottomRight: [56, 43 + sheetHeight], maxZoom: 17,
    animate: fitted && !reducedMotion.matches, duration: 0.22, easeLinearity: 0.32,
  });
  fitted = true;
}

function updatePath(result) {
  const lines = result?.path ?? [];
  const reveal = !hasPath && lines.length && !reducedMotion.matches;
  hasPath = !!lines.length;
  explored.setLatLngs(graphShown() ? result?.graph?.lines ?? [] : []);
  shortest.setLatLngs(result?.shortest ?? []);
  outline.setLatLngs(lines);
  selected.setLatLngs(lines);
  sunny.setLatLngs(result?.sunny ?? []);
  if (reveal) {
    $("#map .leaflet-overlay-pane canvas")?.animate([{ opacity: 0.45 }, { opacity: 1 }], {
      duration: 180, easing: "ease-out",
    });
  }
  renderLegend(result);

  const graphSummary = $("#graph-summary");
  graphSummary.hidden = !graphShown() || !result?.graph;
  if (!graphSummary.hidden) {
    graphSummary.textContent = `A* visited ${result.graph.nodes.toLocaleString()} nodes and explored ${result.graph.edges.toLocaleString()} edges.`;
  }
}

function renderLegend(result) {
  const legend = $("#map-legend");
  const items = [];
  const layer = mapLayers[layerSelect.value];
  if (hasPath) items.push(["Selected walk", colors.route]);
  if (result?.shortest.length) items.push(["Shortest walk", colors.shortest, true]);
  if (result?.sunny.length && layer !== mapLayers.heat) items.push(["Mostly in sun", colors.sunny]);
  if (graphShown() && result?.graph?.lines.length) items.push(["A* explored", colors.search]);
  if (layerState === "ready") layer.labels.forEach((label, i) => items.push([label, layer.colors[i]]));
  const layerNote = {
    loading: "Checking streets near your walk…",
    ready: "Hazard layer shows streets near this walk.",
    night: "The sun is below the horizon.",
    "no-trip": "Choose a connected walk to see the hazard layer.",
    unavailable: "The selected hazard data is unavailable.",
    empty: layer?.empty,
  }[layerState];
  legend.replaceChildren(...items.map(([label, color, dashed]) => {
    const item = document.createElement("li");
    const symbol = document.createElement("span");
    symbol.className = dashed ? "legend-symbol is-dashed" : "legend-symbol";
    symbol.style.setProperty("--swatch", color);
    item.append(symbol, label);
    return item;
  }));
  if (layerNote) {
    const note = document.createElement("li");
    note.className = "layer-note";
    note.textContent = layerNote;
    legend.append(note);
  }
  legend.hidden = !items.length && !layerNote;
}

function requestLayer() {
  const id = ++layerRequest;
  const layer = layerSelect.value;
  const config = mapLayers[layer];
  cancelAnimationFrame(layerSchedule);
  layerState = config ? "loading" : "idle";
  streetLayers.forEach((line) => line.setLatLngs([]));
  sunny.setStyle({ color: layer === "heat" ? config.colors[0] : colors.sunny });
  renderLegend(currentPlan);
  layerSchedule = requestAnimationFrame(() => worker.postMessage({
    type: "layer", id, layer, at: Date.now(),
    coords: [places.start.coord, places.goal.coord], demo: places === defaultPlaces,
  }));
}

function receiveLayer(data) {
  if (data.id !== layerRequest) return;
  layerState = data.state;
  const config = mapLayers[data.layer];
  streetLayers.forEach((line, index) => {
    line.setStyle({ color: config.colors[index] });
    line.setLatLngs(data.lines[index] ?? []);
  });
  renderLegend(currentPlan);
}
layerSelect.addEventListener("change", requestLayer);

const minutes = (meters) => `${(meters / 75).toFixed(1)} min`;
const miles = (meters) => `${(meters / 1609.344).toFixed(2)} mi`;
const exposure = (meters, empty) => meters == null ? "Unavailable" : meters === 0 ? empty : miles(meters);

function showResult(result, { preview, snowPending }) {
  $("#route-skeleton").hidden = true;
  $("#route-results").hidden = false;
  $("#selected-time").textContent = minutes(result.distance);
  $("#selected-distance").textContent = miles(result.distance);
  $("#shortest-time").textContent = minutes(result.shortestDistance);
  $("#shortest-distance").textContent = miles(result.shortestDistance);
  const sunPercent = result.distance ? Math.round(result.sunMeters / result.distance * 100) : 0;
  $("#sun-exposure").textContent = preview ? "Estimating…" : result.sunMeters == null
    ? "Unavailable"
    : `${sunPercent}% · ${minutes(result.sunMeters)}`;
  $("#sheet-time").textContent = `${minutes(result.distance)} walk`;
  $("#sheet-sun").textContent = result.sunMeters == null ? "" : `${sunPercent}% direct sun`;
  const extraMeters = result.distance - result.shortestDistance;
  $("#route-delta").textContent = extraMeters >= 7.5 ? `+${minutes(extraMeters)} vs. shortest` : "";
  $("#route-delta").hidden = extraMeters < 7.5;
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
  $("#route-skeleton").hidden = hasPath;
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
  if (data.kind === "layer") return receiveLayer(data);
  if (data.id !== request) return;
  if (data.kind === "error") {
    if (fitPending) fitMap();
    fitPending = false;
    $("#route-skeleton").hidden = true;
    if (!hasPath) $("#sheet-time").textContent = "Route unavailable";
    routeStatus(data.message);
    return;
  }
  currentPlan = data.result;
  showResult(currentPlan, { preview: data.kind === "preview", snowPending: data.snowPending });
});
worker.addEventListener("error", () => {
  $("#route-skeleton").hidden = true;
  routeStatus("The route planner couldn’t start. Refresh to try again.");
});

function changeTrip(nextPlaces, fit = true) {
  places = nextPlaces;
  if (mobile.matches && fit) setSheetExpanded(false);
  [places.start, places.goal].forEach((place, i) => markers[i].setLatLng(place.coord));
  fitPending = fit;
  currentPlan = null;
  $("#sheet-time").textContent = "Finding a walk…";
  $("#sheet-sun").textContent = "";
  $("#route-results").hidden = true;
  updatePath(null);
  requestPlan();
  requestLayer();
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
const swap = $("#trip-swap");
swap.disabled = false;
swap.addEventListener("click", () => {
  setPicking(null);
  const reversed = { start: places.goal, goal: places.start };
  tripInputs.setPlaces(reversed);
  tripStatus("Start and destination swapped.");
  changeTrip(reversed);
});
$("#manhattan-example").addEventListener("click", () => {
  setPicking(null);
  tripInputs.setPlaces(manhattanPlaces);
  tripStatus("Manhattan example loaded.");
  layerSelect.value = "heat";
  changeTrip(manhattanPlaces);
});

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

$("#map-focus").addEventListener("click", () => {
  if (mobile.matches) setSheetExpanded(false);
  fitMap(currentPlan?.path, currentPlan?.shortest);
});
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
const applyHazards = $("#apply-hazards");
$("#hazard-levels").addEventListener("change", ({ target }) => {
  draftLevels[target.name] = Number(target.value);
  const changed = Object.keys(levels).some((key) => levels[key] !== draftLevels[key]);
  applyHazards.disabled = !changed;
  $("#hazard-draft").textContent = changed ? "Changes ready to apply." : "";
});
applyHazards.addEventListener("click", () => {
  Object.assign(levels, draftLevels);
  $("#hazard-draft").textContent = "Settings applied.";
  applyHazards.disabled = true;
  const activeCount = Object.values(levels).filter(Boolean).length;
  $("#active-hazards").textContent = `${activeCount} active`;
  $("#flood-row").hidden = !levels.flood;
  $("#winter-row").hidden = !levels.winter;
  if (levels.flood) $("#flood-exposure").textContent = "Checking…";
  if (levels.winter) $("#winter-exposure").textContent = "Checking…";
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
