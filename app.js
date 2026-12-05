import { createGraph, findRoute, distanceToSegmentM } from "./routing.js";
import { activeAt, buildingShadows, createShadeModel, latestAt, localClock, localTime, sensorReading } from "./model.js";
import { drawChart } from "./chart.js";
import { setupLiveFeeds, sourceItem } from "./live.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const minute = 60_000;
const metersPerMinute = 75;
const floodThresholdIn = 4;
const floodBufferM = 32;
const heatMultiplier = 3;
const representative = "BK-carroll-st-4th-av-0ery00";
const colors = {
  base: "#6f7a77", route: "#235b43", explored: "#8064a0", network: "#857b93",
  water: "#247da2", flood: "#9b4d3d", sun: "#c57a22", station: "#485f9d",
};
const routeNames = {
  heat: { type: "Shade model", icon: "sun", title: "Find a shadier walk", date: "July 17, 2026", description: "Move the sun across Gowanus and compare the fastest walk with a route that favors building shade." },
  flood: { type: "Historical replay", icon: "waves", title: "Gowanus flash flood", date: "September 29, 2023", description: "Watch FloodNet’s measured water depth change a walk through Gowanus." },
  winter: { type: "Historical replay", icon: "snow", title: "New York City blizzard", date: "February 22–23, 2026", description: "Replay the city’s travel order, blizzard warning, and airport observations on the same trip." },
};

const timelines = {
  heat: { start: "2026-07-17T12:00:00Z", end: "2026-07-17T23:00:00Z", initial: "2026-07-17T21:00:00Z", step: 15, chapters: [
    ["Morning", "2026-07-17T13:00:00Z"], ["Midday", "2026-07-17T17:00:00Z"], ["Late afternoon", "2026-07-17T21:00:00Z"],
  ] },
  flood: { start: "2023-09-29T10:30:00Z", end: "2023-09-29T18:00:00Z", initial: "2023-09-29T12:50:17Z", step: 5, chapters: [
    ["Before Carroll rises", "2023-09-29T11:45:00Z"], ["Carroll peak", "2023-09-29T12:50:17Z"], ["After Carroll peak", "2023-09-29T14:00:00Z"],
  ] },
  winter: { start: "2026-02-22T17:00:00Z", end: "2026-02-24T06:00:00Z", initial: "2026-02-23T13:35:00Z", step: 30, chapters: [
    ["Travel order", "2026-02-23T13:35:00Z"], ["Order lifted", "2026-02-23T18:00:00Z"], ["Warning canceled", "2026-02-23T22:00:00Z"],
  ] },
};
for (const timeline of Object.values(timelines)) {
  timeline.start = Date.parse(timeline.start);
  timeline.end = Date.parse(timeline.end);
  timeline.initial = Date.parse(timeline.initial);
  timeline.chapters = timeline.chapters.map(([label, time]) => [label, Date.parse(time)]);
}

const state = {
  mode: "flood",
  cursors: Object.fromEntries(Object.entries(timelines).map(([mode, timeline]) => [mode, timeline.initial])),
  floodSensor: representative,
  showGraph: false,
  travel: "ebike",
  timer: null,
  overview: false,
};
const icon = (name) => `<i class="icon ${name}" aria-hidden="true"></i>`;
const duration = (distance) => Number.isFinite(distance) ? `${(distance / metersPerMinute).toFixed(1)} min` : "—";
const metric = (value, label) => {
  const card = document.createElement("div");
  card.className = "metric";
  const v = document.createElement("div");
  v.className = "metric-value";
  v.textContent = value;
  const l = document.createElement("p");
  l.className = "metric-label";
  l.textContent = label;
  card.append(v, l);
  return card;
};

let map, graph, base, heat, flood, winter, shade, bannedBySensor, localBounds;
let cachedShadeTime, cachedSun, mapLayer, graphLayer, terrainLayer, endpoints, shadeBuildings, drawnShadows;
const L = window.L;
const slider = $("#timeline-slider");

async function loadData(name) {
  const response = await fetch(`./data/${name}.json`);
  if (!response.ok) throw new Error(`Unable to load ${name}.json (HTTP ${response.status})`);
  return response.json();
}

function initMap() {
  map = L.map("map", { zoomControl: false, preferCanvas: true, minZoom: 11, maxZoom: 20 });
  L.control.zoom({ position: "bottomright" }).addTo(map);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxNativeZoom: 19, maxZoom: 20, className: "city-basemap",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  terrainLayer = L.layerGroup().addTo(map);
  graphLayer = L.layerGroup().addTo(map);
  mapLayer = L.layerGroup().addTo(map);
  endpoints = L.layerGroup().addTo(map);
  [graph.start, graph.goal].forEach((node, index) => {
    const letter = index ? "B" : "A";
    L.marker(graph.nodes[node], {
      icon: L.divIcon({ className: "", html: `<span class="endpoint ${index ? "endpoint-dest" : ""}">${letter}</span>`, iconSize: [25, 25], iconAnchor: [12, 12] }),
      title: index ? "Trip destination" : "Trip origin",
      alt: index ? "Trip destination" : "Trip origin",
    }).addTo(endpoints);
  });
  const tripPoints = base.path.map((point) => graph.nodes[point]);
  localBounds = L.latLngBounds(tripPoints.length ? tripPoints : [graph.nodes[graph.start], graph.nodes[graph.goal]]);
  localBounds.extend([40.675855, -73.983944]);
  fitMap(false);
}

function fitMap(overview) {
  state.overview = overview;
  const button = $("#map-focus");
  button.title = state.mode === "winter" && !overview ? "Show city weather stations" : "Fit map to trip";
  button.setAttribute("aria-label", button.title);
  if (overview && state.mode === "winter") {
    const { airport, snowfall } = winter;
    map.fitBounds(L.latLngBounds([graph.nodes[graph.start], [airport.lat, airport.lon], [snowfall.lat, snowfall.lon]]), { padding: [38, 40], animate: false });
    return;
  }
  map.fitBounds(localBounds.pad(0.42), { padding: [52, 58], maxZoom: 17, animate: false });
}

function points(path) {
  return path.map((node) => graph.nodes[node]);
}

function paintRoute(result, color = colors.route, width = 7, dashArray = null) {
  if (!result?.path?.length) return;
  const route = points(result.path);
  if (!dashArray) L.polyline(route, { color: "#fff", weight: width + 4, opacity: 0.96, interactive: false }).addTo(mapLayer);
  L.polyline(route, { color, weight: width, opacity: dashArray ? 0.9 : 1, dashArray, interactive: false }).addTo(mapLayer);
}

function paintEdges(ids, color, weight, opacity = 1, dashArray = null, layer = graphLayer) {
  if (!ids.length) return;
  const segments = ids.map((id) => {
    const edge = graph.byId.get(id);
    return [graph.nodes[edge.a], graph.nodes[edge.b]];
  });
  L.polyline(segments, { color, weight, opacity, dashArray, interactive: false }).addTo(layer);
}

function paintGraph(result) {
  if (!state.showGraph) return;
  paintEdges(graph.edges.map((edge) => edge.id), colors.network, 1.15, 0.37);
  if (!result) return;
  paintEdges(result.exploredEdges, colors.explored, 3.0, 0.74);
  result.visited.forEach((id) => L.circleMarker(graph.nodes[id], {
    radius: 2.7, weight: 0.65, color: "#fff", fillColor: colors.explored, fillOpacity: 0.93, interactive: false,
  }).addTo(graphLayer));
}

function paintLegend(items) {
  const legends = items.slice();
  if (state.showGraph) legends.push([colors.explored, "A* explored"]);
  $("#map-legend").replaceChildren(...legends.map(([color, text, style]) => {
    const row = document.createElement("li");
    const swatch = document.createElement("span");
    swatch.className = `legend-symbol ${style ? `is-${style}` : ""}`;
    swatch.style.setProperty("--swatch", color);
    row.append(swatch, text);
    return row;
  }));
}

function readFlood(time) {
  return flood.sensors.map((sensor) => ({ sensor, sample: sensorReading(sensor, time) }));
}

function showSensors(readings) {
  for (const { sensor, sample } of readings) {
    const coord = [sensor.lat, sensor.lon];
    const value = sample?.[1];
    const selected = state.floodSensor === sensor.id;
    const color = value == null ? "#778c96" : colors.water;
    const tooltip = document.createElement("span");
    tooltip.textContent = selected && value != null ? `${value.toFixed(1)} in` : `${sensor.name} · ${value == null ? "No sample here" : `${value.toFixed(1)} in`}`;
    if (value >= floodThresholdIn) L.circle(coord, {
      radius: floodBufferM, color: colors.water, opacity: 0.57, weight: 1, fillOpacity: 0.08, dashArray: "3 4", interactive: false,
    }).addTo(mapLayer);
    const marker = L.circleMarker(coord, {
      color: "#fff", fillColor: color, fillOpacity: 1, weight: 2,
      radius: value == null ? 5 : 6 + Math.min(value, 40) * 0.15,
    }).addTo(mapLayer);
    marker.bindTooltip(tooltip, { permanent: selected && value != null, direction: "top", offset: [0, -6], className: "sensor-label" });
    marker.on("click", () => {
      state.floodSensor = sensor.id;
      render();
    });
  }
}

function paintStations() {
  for (const station of [winter.airport, winter.snowfall]) {
    const place = document.createElement("span");
    place.textContent = station.name;
    L.circleMarker([station.lat, station.lon], {
      radius: 7, fillColor: colors.station, fillOpacity: 1, color: "white", weight: 2,
    }).bindTooltip(place, { direction: "top" }).addTo(mapLayer);
  }
}

function tripExposure(result, sun) {
  return result.edgeIds.reduce((total, id) => total + graph.byId.get(id).length * sun.get(id), 0);
}

function decision(title, detail, tone = "neutral", graphic = "navigation") {
  $("#decision").dataset.tone = tone;
  $("#decision-title").textContent = title;
  $("#decision-detail").textContent = detail;
  $("#decision-icon").innerHTML = icon(graphic);
}

function searchSummary(result, description, excluded = 0) {
  $("#graph-title").textContent = result ? "A* route search" : "A* paused";
  const summary = result
    ? `${result.visited.length} nodes visited · ${result.exploredEdges.length} edges explored${excluded ? ` · ${excluded} segments excluded` : ""}. ${description}`
    : description;
  $("#graph-detail").textContent = summary;
}

function showChart(title, source, foot, settings) {
  $("#chart-section").hidden = false;
  $("#chart-title").textContent = title;
  $("#chart-source").textContent = source;
  $("#chart-foot").textContent = foot;
  const canvas = $("#chart");
  canvas.setAttribute("aria-label", `${title}. ${foot}`);
  drawChart(canvas, settings);
}

function renderHeat(time) {
  if (time !== cachedShadeTime) {
    cachedSun = shade(graph, time);
    cachedShadeTime = time;
  }
  const sun = cachedSun;
  if (drawnShadows !== time) {
    terrainLayer.clearLayers();
    L.polygon(buildingShadows(shadeBuildings, time, heat.center), {
      stroke: false, fillColor: "#324b3f", fillOpacity: 0.18, fillRule: "nonzero", interactive: false,
    }).addTo(terrainLayer);
    drawnShadows = time;
  }
  const result = findRoute(graph, (edge) => edge.length * sun.get(edge.id) * heatMultiplier);
  const baseSun = tripExposure(base, sun);
  const bestSun = tripExposure(result, sun);
  const gain = Math.max(0, baseSun - bestSun);
  paintGraph(result);
  if (result.edgeIds.join(",") !== base.edgeIds.join(",")) paintRoute(base, colors.base, 4, "7 8");
  paintRoute(result);
  paintEdges(result.edgeIds.filter((id) => sun.get(id) >= 0.55), colors.sun, 5, 1, null, mapLayer);
  paintLegend([[colors.route, "Shade-aware route"], [colors.sun, "Mostly sun"], [colors.base, "Fastest walk", "dashed"], ["#869988", "Modeled shadow", "dot"]]);
  decision(gain >= 5 ? "Take the shadier walk" : "The fastest walk is competitive", gain >= 5
    ? `About ${duration(gain)} less direct sun in this model. Estimated walking times use the same pace.`
    : "Building shade at this time offers little improvement on these routes.");
  $("#metrics").replaceChildren(metric(duration(baseSun), "Fastest walk · estimated sun"), metric(duration(bestSun), "Shade route · estimated sun"),
    metric(duration(base.distanceM), "Fastest walk · travel time"), metric(duration(result.distanceM), "Shade route · travel time"));
  $("#chart-section").hidden = true;
  searchSummary(result, "Distance plus a penalty for modeled sun.");
}

function renderFlood(time, timeline) {
  const readings = readFlood(time);
  const blocked = new Set();
  for (const { sensor, sample } of readings) {
    if (sample && sample[1] >= floodThresholdIn) {
      for (const id of bannedBySensor.get(sensor.id)) blocked.add(id);
    }
  }
  const result = findRoute(graph, (edge) => blocked.has(edge.id) ? Infinity : 0);
  const baseBlocked = base.edgeIds.some((id) => blocked.has(id));
  paintGraph(result);
  if (baseBlocked) paintRoute(base, colors.base, 4, "6 7");
  paintEdges([...blocked], colors.flood, 3.5, 0.88, "3 5", mapLayer);
  paintRoute(result);
  showSensors(readings);
  const legend = [[colors.route, "Route preview"], [colors.water, "Depth sensor", "dot"]];
  if (blocked.size) legend.push([colors.flood, "Excluded segment", "dashed"]);
  if (baseBlocked) legend.push([colors.base, "Baseline route", "dashed"]);
  paintLegend(legend);
  const selected = readings.find(({ sensor }) => sensor.id === state.floodSensor);
  const { sensor, sample } = selected;
  if (!result.path.length) {
    decision("No route through the demo network", "The recorded water depth excludes a critical connection at this time.", "stop", "stop");
  } else if (baseBlocked) {
    decision("Detour around measured flooding", "The baseline crosses a sensor buffer with at least 4 inches recorded. Conditions along the detour remain unverified.", "caution", "alert");
  } else {
    decision("Baseline route shown", "No active sample crossed the demo threshold along this route. Sensor coverage is limited to individual locations.");
  }
  $("#metrics").replaceChildren(metric(sample ? `${sample[1].toFixed(1)} in` : "—", "At selected sensor"),
    metric(`${sensor.peakIn.toFixed(1)} in`, "Selected sensor · event peak"),
    metric(duration(base.distanceM), "Baseline walk"), metric(duration(result.distanceM), "Current route preview"));
  showChart(sensor.name, "FloodNet",
    sample ? `Latest usable reading · ${localClock.format(sample[0])} EDT` : "No sample for this sensor at the replay time.",
    { samples: sensor.series, start: timeline.start, end: timeline.end, cursor: time, max: 40, unit: "in", color: colors.water });
  searchSummary(result, "Distance with measured-depth exclusions.", blocked.size);
}

function renderWinter(time, timeline) {
  const order = activeAt(winter.order, time);
  const orderEnded = time >= Date.parse(winter.order.end);
  const warning = activeAt(winter.warning, time);
  const advisory = activeAt(winter.advisory, time);
  const eBikeClosed = order && state.travel === "ebike";
  const walkingPreview = !(warning || advisory || order) && state.travel === "walk";
  const observation = latestAt(winter.airport.samples, time, (sample) => sample.timestamp);
  const visibility = observation?.visibilityMi;
  paintGraph(walkingPreview ? base : null);
  if (walkingPreview) paintRoute(base);
  paintStations();
  const legend = [[colors.station, "Weather stations", "dot"]];
  if (walkingPreview) legend.unshift([colors.route, "Walking reference"]);
  paintLegend(legend);
  if (eBikeClosed) {
    decision("E-bike trip restricted", "NYC’s emergency order covered nonessential vehicular travel, including e-bikes. The trip is paused.", "stop", "stop");
  } else if (warning || advisory) {
    const title = warning && orderEnded ? "Travel order lifted. Warning active." : "Delay unnecessary travel";
    decision(title, "The city advised avoiding unnecessary trips. Sidewalk snow, ice, and clearance are unverified.", "caution", "alert");
  } else {
    decision("Outside published warning windows", "Street and sidewalk conditions remain unverified. Any walking line is a reference route.");
  }
  $("#metrics").replaceChildren(metric(visibility == null ? "—" : `${visibility} mi`, "LaGuardia · visibility"),
    metric(`${winter.snowfall.totalIn.toFixed(1)} in`, "Central Park · storm total"),
    metric(warning ? "Active" : "Inactive", "NWS · blizzard warning"),
    metric(order ? "Active" : "Inactive", "NYC · vehicular order"));
  showChart("Visibility at LaGuardia", "Airport observations",
    observation ? `Last observation · ${localTime.format(observation.timestamp)}` : "No observation at this time.",
    { samples: winter.visibility, start: timeline.start, end: timeline.end, cursor: time, max: 10, unit: "mi", color: colors.station });
  searchSummary(walkingPreview ? base : null, walkingPreview ? "Walking reference only." : "Travel rules and missing street conditions take priority.");
}

function render() {
  const { mode } = state;
  const time = state.cursors[mode];
  const timeline = timelines[mode];
  slider.value = Math.round((time - timeline.start) / minute);
  slider.setAttribute("aria-valuetext", localTime.format(time));
  $("#timeline-time").textContent = localTime.format(time);
  $("#timeline-time").dateTime = new Date(time).toISOString();
  for (const button of $("#chapters").children) button.setAttribute("aria-pressed", Number(button.dataset.time) === time);
  mapLayer.clearLayers();
  graphLayer.clearLayers();
  if (mode === "heat") renderHeat(time);
  else if (mode === "flood") renderFlood(time, timeline);
  else renderWinter(time, timeline);
}

function present(mode) {
  stopPlayback();
  state.mode = mode;
  const notes = routeNames[mode];
  $("#scenario-type").textContent = notes.type;
  $("#scenario-icon").dataset.mode = mode;
  $("#scenario-icon").innerHTML = icon(notes.icon);
  $("#scenario-title").textContent = notes.title;
  $("#scenario-date").textContent = notes.date;
  $("#scenario-description").textContent = notes.description;
  $("#winter-modes").hidden = mode !== "winter";
  $("#timeline-label").textContent = mode === "heat" ? "Time of day · modeled shade" : "Historical replay";
  $$(".mode").forEach((button) => button.setAttribute("aria-pressed", button.dataset.mode === mode));
  const timeline = timelines[mode];
  slider.max = Math.ceil((timeline.end - timeline.start) / minute);
  const timeFormat = mode === "winter" ? localTime : localClock;
  $("#timeline-start").textContent = timeFormat.format(timeline.start);
  $("#timeline-end").textContent = timeFormat.format(timeline.end);
  $("#chapters").replaceChildren(...timeline.chapters.map(([label, time]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chapter";
    button.textContent = label;
    button.dataset.time = time;
    button.addEventListener("click", () => {
      stopPlayback();
      state.cursors[mode] = time;
      render();
    });
    return button;
  }));
  fitMap(false);
  $("#map-caption").textContent = "Gowanus trip";
  terrainLayer.clearLayers();
  drawnShadows = null;
  render();
}

function stopPlayback() {
  clearInterval(state.timer);
  state.timer = null;
  $("#play").innerHTML = icon("play");
  $("#play").setAttribute("aria-label", "Play timeline");
  $("#play").title = "Play timeline";
}

function startPlayback() {
  const timeline = timelines[state.mode];
  if (state.cursors[state.mode] >= timeline.end - timeline.step * minute) state.cursors[state.mode] = timeline.start;
  $("#play").innerHTML = icon("pause");
  $("#play").setAttribute("aria-label", "Pause timeline");
  $("#play").title = "Pause timeline";
  state.timer = setInterval(() => {
    const next = Math.min(timeline.end, state.cursors[state.mode] + timeline.step * minute);
    state.cursors[state.mode] = next;
    render();
    if (next === timeline.end) stopPlayback();
  }, 260);
  render();
}

function sources() {
  const records = [
    ["NYC FloodNet", "Published street-water depth samples from four sensor locations. Route previews exclude segments within 32 m of a sensor reporting at least 4 in, a demo rule. Data credit: FloodNet (New York University and The City University of New York).", [["Flood event data", flood.sourceUrl], ["Sensor coordinates", flood.sensorMetadataUrl], ["Research paper", flood.citation.doi]]],
    ["February 2026 blizzard", "The official NYC vehicular order, NWS warning, and city travel advisory have separate times. The city advisory’s start is known at date-level precision. Airport weather and Central Park snow apply to those stations.", [["NWS storm report", winter.sourceUrl], ["NYC order", winter.order.sourceUrl], ["City travel advisory", winter.advisory.sourceUrl], ["Archived NWS warning", winter.warning.sourceUrl], ["LaGuardia observations", winter.airport.sourceUrl], ["Central Park API", winter.snowfall.sourceUrl]]],
    ["Shade model", "Building footprints and roof heights are combined with NOAA solar geometry. Shade is modeled at street-graph sample points. Tree cover, clouds, temperature, and separate sidewalk sides are outside the model.", [["NYC Building Footprints", heat.sourceLinks[0].url], ["NOAA solar equations", "https://gml.noaa.gov/grad/solcalc/solareqns.PDF"]]],
    ["A* walking graph", "The app searches a local network. The straight-line distance heuristic guides the search. Edge costs use travel distance and, when relevant, modeled sun exposure or recorded flood exclusions.", [["OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"]]],
    ["Live feed scope", "NWS warning areas and the Battery tide gauge provide current context. Both are separate from the historical graph replay.", [["NWS alerts", "https://www.weather.gov/documentation/services-web-alerts"], ["NOAA tide API", "https://api.tidesandcurrents.noaa.gov/api/prod/"]]],
  ];
  $("#source-list").replaceChildren(...records.map(([title, detail, links]) => sourceItem(title, detail, links)));
}

setupLiveFeeds($("#live-dialog"), $("#live-open"), $("#live-refresh"), $("#live-results"));
$("#sources-open").addEventListener("click", () => $("#sources-dialog").showModal());

async function init() {
  const network = await loadData("network");
  [heat, flood, winter] = await Promise.all([loadData("heat"), loadData("flood"), loadData("winter")]);
  graph = createGraph(network);
  graph.byId = new Map(graph.edges.map((edge) => [edge.id, edge]));
  base = findRoute(graph);
  if (!base.path.length) throw new Error("No baseline trip is present in the bundled network.");
  shade = createShadeModel(heat.buildings, heat.center);
  shadeBuildings = heat.buildings.filter(({ ring }) => {
    const [lat, lon] = ring[0];
    return Math.abs(lat - heat.center[0]) < 0.0022 && Math.abs(lon - heat.center[1]) < 0.004;
  });
  flood.sensors.forEach((sensor) => {
    sensor.series = sensor.samples.map(([time, depth]) => [Date.parse(time), depth]);
  });
  winter.airport.samples.forEach((sample) => { sample.timestamp = Date.parse(sample.time); });
  winter.visibility = winter.airport.samples.map((sample) => [sample.timestamp, sample.visibilityMi]);
  bannedBySensor = new Map(flood.sensors.map((sensor) => {
    const position = [sensor.lat, sensor.lon];
    const hits = graph.edges.filter((edge) => distanceToSegmentM(position, graph.nodes[edge.a], graph.nodes[edge.b]) <= floodBufferM);
    return [sensor.id, hits.map((edge) => edge.id)];
  }));

  initMap();
  sources();
  slider.disabled = false;
  $$(".mode").forEach((button) => button.addEventListener("click", () => present(button.dataset.mode)));
  $$("[data-travel]").forEach((button) => button.addEventListener("click", () => {
    state.travel = button.dataset.travel;
    $$("[data-travel]").forEach((item) => item.setAttribute("aria-pressed", item === button));
    render();
  }));
  $("#graph-toggle").addEventListener("click", (event) => {
    state.showGraph = !state.showGraph;
    event.currentTarget.setAttribute("aria-pressed", state.showGraph);
    render();
  });
  $("#map-focus").addEventListener("click", () => {
    fitMap(state.mode === "winter" && !state.overview);
    $("#map-caption").textContent = state.overview ? "NYC weather stations" : "Gowanus trip";
  });
  slider.addEventListener("input", () => {
    stopPlayback();
    const timeline = timelines[state.mode];
    state.cursors[state.mode] = Math.min(timeline.end, timeline.start + Number(slider.value) * minute);
    render();
  });
  $("#play").addEventListener("click", () => state.timer ? stopPlayback() : startPlayback());
  window.addEventListener("resize", () => {
    map.invalidateSize({ pan: false });
    render();
  });
  present(state.mode);
}

init().catch((error) => {
  console.error(error);
  decision("Unable to open replay data", "Run the app through its local server and check that the bundled data files are available.", "stop", "alert");
});
