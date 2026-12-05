import { addBasemap } from "./basemap.js";
import { cityBounds } from "./city.js";
import { floodRefreshMs } from "./flood-live.js";
import { setupFloodProximity } from "./flood-proximity.js";
import { setupHazardReports } from "./hazard-reports.js";
import { localTime, nycDateTime, parseNycDateTime } from "./model.js";
import { setupTripInputs } from "./trip.js";

const $ = (selector) => document.querySelector(selector);
const L = window.L;
const gowanusPlaces = {
  start: { label: "Carroll St & 3rd Ave", coord: [40.677081, -73.986308] },
  goal: { label: "Carroll St & 5th Ave", coord: [40.6751433, -73.9813258] },
};
const defaultPlaces = {
  start: { label: "Madison Square Park, Manhattan", coord: [40.742295, -73.988131] },
  goal: { label: "Chelsea Market, Manhattan", coord: [40.742051, -74.004897] },
};
const levels = { heat: 2, flood: 2, winter: 0 };
const draftLevels = { ...levels };
const names = ["Off", "Light", "Balanced", "Strong"];
const mobile = matchMedia("(max-width: 720px)");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const hazards = [
  { key: "heat", label: "Heat", basis: "Direct sun", icon: "sun" },
  { key: "flood", label: "Flood", basis: "Active flood alerts or heavy rain", icon: "waves" },
  { key: "winter", label: "Blizzard", basis: "Recent NYC311 reports", icon: "snow" },
];
const colors = { route: "#252525", shortest: "#676763", sunny: "#ebad45", routeHeat: "#bd333d" };
const walkStrokeWidth = 7;
const mapLayers = {
  flood: {
    colors: ["#3d7fb7", "#2d548c"], labels: ["Modeled flood risk", "Higher modeled flood risk"],
    empty: "No modeled flood risk on nearby streets.",
  },
  winter: {
    colors: ["#8f61af", "#694083"], labels: ["Near a sidewalk report", "Closest to a sidewalk report"],
    empty: "No recent snow or ice reports near this walk.",
  },
};
const floodSignalText = {
  alert: "Active flood alert nearby.",
  rain: "Heavy rain estimated in the past hour.",
};

let places = defaultPlaces;
let picking;
let fitPending = true;
let request = 0;
let layerRequest = 0;
let schedule;
let layerSchedule;
let layerState = "idle";
let layerFloodState;
let currentPlan;
let hasPath = false;
let fitted = false;

const map = L.map("map", { zoomControl: false, preferCanvas: true, minZoom: 10, maxZoom: 20 })
  .setView(defaultPlaces.start.coord, 15);
L.control.zoom({ position: "bottomright" }).addTo(map);
addBasemap(map);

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
const shortest = pathLayer({ color: colors.shortest, weight: 4, opacity: 0.72, dashArray: "7 8" });
const outline = pathLayer({ color: "#fff", weight: walkStrokeWidth + 3, smoothFactor: 0, opacity: 0.96 });
const selected = pathLayer({ color: colors.route, weight: walkStrokeWidth, smoothFactor: 0 });
const sunny = pathLayer({ color: colors.sunny, weight: 3, smoothFactor: 0 });

const markers = ["start", "goal"].map((key, i) => L.marker(places[key].coord, {
  interactive: false,
  keyboard: false,
  icon: L.divIcon({
    className: "",
    html: `<span class="endpoint ${i ? "endpoint-dest" : ""}">${i ? "B" : "A"}</span>`,
    iconSize: [25, 25], iconAnchor: [12, 12],
  }),
}).addTo(map));

const layerSelect = $("#map-layer");
const worker = new Worker(new URL("./planner-worker.js", import.meta.url), { type: "module" });
const floodProximity = setupFloodProximity(requestPlan);
const sunTime = $("#sun-time");
const sunDate = $("#sun-date");
const sunClock = $("#sun-clock");
const sunNow = $("#sun-now");
const sunTimeError = $("#sun-time-error");
let selectedSunAt;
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

function tripStatus(message = "", error = false) {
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
}

function renderLegend(result) {
  const legend = $("#map-legend");
  const items = [];
  const layerKey = layerSelect.value;
  const layer = mapLayers[layerKey];
  if (hasPath) items.push(["Selected walk", colors.route]);
  if (result?.shortest.length) items.push(["Shortest walk", colors.shortest, true]);
  if (result?.sunny.length) {
    items.push(["Mostly in direct sun", layerKey === "heat" ? colors.routeHeat : colors.sunny]);
  }
  if (layerState === "ready") layer.labels.forEach((label, i) => items.push([label, layer.colors[i]]));
  const heatNote = layerKey === "heat" && result?.time && !result.sunny.length
    ? result.sunMeters == null ? "Sun estimate unavailable for this walk." : "No mostly sunny sections on this walk."
    : "";
  const layerNote = heatNote || {
    loading: "Checking streets near your walk…",
    ready: "Hazard layer shows streets near this walk.",
    quiet: "No nearby flood alert or heavy rain detected.",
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
    note.textContent = [floodSignalText[layerFloodState], layerNote].filter(Boolean).join(" ");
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
  layerFloodState = undefined;
  streetLayers.forEach((line) => line.setLatLngs([]));
  sunny.setStyle({
    color: layer === "heat" ? colors.routeHeat : colors.sunny,
    weight: layer === "heat" ? walkStrokeWidth : 3,
  });
  renderLegend(currentPlan);
  layerSchedule = requestAnimationFrame(() => worker.postMessage({
    type: "layer", id, layer, at: Date.now(),
    coords: [places.start.coord, places.goal.coord], demo: places === gowanusPlaces,
  }));
}

function receiveLayer(data) {
  if (data.id !== layerRequest) return;
  layerState = data.state;
  layerFloodState = data.floodState;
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
  $("#flood-credit").hidden = !levels.flood;
  $("#winter-row").hidden = !levels.winter;
  const floodSignal = floodSignalText[result.floodState];
  $("#flood-label").textContent = floodSignal ? "Modeled flood zones" : "Live flood check";
  $("#flood-exposure").textContent = preview ? "Checking…"
    : floodSignal ? exposure(result.floodMeters, "0 mi")
      : result.floodState === "quiet" ? "No alert or heavy rain" : "Unavailable";
  $("#flood-note").hidden = !floodSignal || !levels.flood;
  $("#flood-note").textContent = floodSignal ? `${floodSignal} Routing uses modeled stormwater zones.` : "";
  $("#winter-exposure").textContent = preview || snowPending ? "Checking…" : exposure(result.snowMeters, "No reports nearby");
  $("#route-note").textContent = preview ? "" : result.sunMeters == null
    ? "Route exposure depends on available models and reports."
    : `Sun at ${localTime.format(result.time)}, estimated from building shadows.`;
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
      demo: places === gowanusPlaces,
      at: Date.now(),
      sunAt: selectedSunAt,
      preview: !hasPath,
      levels,
      watchFlood: floodProximity.enabled,
    });
  });
}

worker.addEventListener("message", ({ data }) => {
  if (data.kind === "layer") return receiveLayer(data);
  if (data.id !== request) return;
  if (data.kind === "error") {
    floodProximity.update({ floodState: "unavailable" });
    if (fitPending) fitMap();
    fitPending = false;
    $("#route-skeleton").hidden = true;
    if (!hasPath) $("#sheet-time").textContent = "Route unavailable";
    routeStatus(data.message);
    return;
  }
  currentPlan = data.result;
  if (data.kind === "plan") floodProximity.update(currentPlan);
  showResult(currentPlan, { preview: data.kind === "preview", snowPending: data.snowPending });
});
worker.addEventListener("error", () => {
  floodProximity.update({ floodState: "unavailable" });
  $("#route-skeleton").hidden = true;
  routeStatus("The route planner couldn’t start. Refresh to try again.");
});

function changeTrip(nextPlaces, fit = true) {
  places = nextPlaces;
  floodProximity.reset();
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
    tripStatus();
    changeTrip({ ...places, [key]: place });
  },
  onPick: () => {
    setPicking(picking ? null : "start");
    if (!picking) tripStatus();
  },
  onReset: () => {
    setPicking(null);
    tripInputs.setPlaces(defaultPlaces);
    tripStatus();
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
$("#gowanus-example").addEventListener("click", () => {
  setPicking(null);
  tripInputs.setPlaces(gowanusPlaces);
  tripStatus("Gowanus example loaded.");
  changeTrip(gowanusPlaces);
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
  if (!picking) tripStatus();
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
function updateActiveHazardCount() {
  const activeCount = Object.values(levels).filter(Boolean).length;
  $("#active-hazards").textContent = `${activeCount} active`;
}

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
  updateActiveHazardCount();
  $("#flood-row").hidden = !levels.flood;
  $("#flood-credit").hidden = !levels.flood;
  $("#flood-note").hidden = true;
  $("#winter-row").hidden = !levels.winter;
  if (levels.flood) $("#flood-exposure").textContent = "Checking…";
  if (levels.winter) $("#winter-exposure").textContent = "Checking…";
  requestPlan();
});

function showCurrentSunTime() {
  const { date, time } = nycDateTime(Date.now());
  sunDate.value = date;
  sunClock.value = time;
}

function selectSunTime() {
  sunNow.disabled = false;
  const instant = parseNycDateTime(sunDate.value, sunClock.value);
  sunTimeError.textContent = instant == null ? "Choose a valid NYC date and time." : "";
  if (instant == null) return;
  selectedSunAt = instant;
  requestPlan();
}

sunTime.addEventListener("change", selectSunTime);
sunNow.addEventListener("click", () => {
  selectedSunAt = undefined;
  sunNow.disabled = true;
  sunTimeError.textContent = "";
  showCurrentSunTime();
  requestPlan();
});

updateActiveHazardCount();
tripStatus();
showCurrentSunTime();
sunClock.value = "12:00";
selectSunTime();
requestLayer();
setupHazardReports();

function refreshLiveHazards() {
  if (document.hidden) return;
  if (sunNow.disabled && !sunTime.contains(document.activeElement)) showCurrentSunTime();
  if (selectedSunAt == null || levels.flood || floodProximity.enabled) requestPlan();
  if (layerSelect.value === "flood") requestLayer();
}

setInterval(refreshLiveHazards, floodRefreshMs);
document.addEventListener("visibilitychange", refreshLiveHazards);
