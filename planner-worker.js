import { cityGraph, routeShade } from "./city.js";
import { exposureMeters, floodEdgeRisk, loadFloodModel, planWalk, recentSnowReports, snowEdgeRisk } from "./hazards.js";
import { createShadeModel, solarPosition } from "./model.js";
import { createGraph, findRoute, nearbySnaps } from "./routing.js";

const snapLimit = 120;
const sunCenter = [40.73, -73.94];
const night = { get: () => 0 };
let localGraph;
let floodModel;
let currentTrip;
let latestRequest = 0;

function demoGraph() {
  localGraph ??= fetch("./data/network.json").then((response) => {
    if (!response.ok) throw new Error("Local network unavailable");
    return response.json();
  }).then(createGraph).catch((error) => {
    localGraph = null;
    throw error;
  });
  return localGraph;
}

function getFloodModel() {
  floodModel ??= loadFloodModel().catch(() => {
    floodModel = null;
    return null;
  });
  return floodModel;
}

function snapTrip(graph, coords) {
  const [starts, goals] = coords.map((coord) => nearbySnaps(graph, coord, snapLimit));
  if (!starts.length || !goals.length) {
    return { error: "Choose locations within 120 m of a mapped NYC walking path." };
  }
  const goalsByComponent = new Map(goals.map((goal) => [goal.component, goal]));
  let best;
  for (const start of starts) {
    const goal = goalsByComponent.get(start.component);
    if (!goal) continue;
    const distance = start.meters + goal.meters;
    if (!best || distance < best.distance) best = { start, goal, distance };
  }
  if (!best) return { error: "No continuous walking route connects these locations." };
  return { ...graph, start: best.start.node, goal: best.goal.node };
}

function buildTrip(coords, demo) {
  return (demo ? demoGraph() : cityGraph()).then((network) => {
    const graph = demo ? network : snapTrip(network, coords);
    if (graph.error) return graph;
    const baseline = findRoute(graph, null, graph.start, graph.goal, { trace: false });
    return baseline.path.length
      ? { graph, baseline }
      : { error: "No continuous walking route connects these locations." };
  });
}

function getShade(trip, time) {
  if (solarPosition(time, sunCenter).elevation <= 0) return { sun: night };
  if (trip.sunTime !== time || !trip.shade) {
    trip.sunTime = time;
    const shade = routeShade(trip.graph, trip.baseline).then(({ buildings, center, covers }) => ({
      sun: createShadeModel(buildings, center)(trip.graph, time),
      covers,
    })).catch(() => {
      if (trip.shade === shade) trip.shade = null;
      return {};
    });
    trip.shade = shade;
  }
  return trip.shade;
}

function segmentRuns(path, edgeIds, matches) {
  const lines = [];
  let line;
  edgeIds.forEach((id, index) => {
    if (!matches(id)) {
      line = null;
      return;
    }
    if (!line) {
      line = [path[index]];
      lines.push(line);
    }
    line.push(path[index + 1]);
  });
  return lines;
}

function resultFor(trip, route, { sun, covers, flood, snow, time }, trace) {
  const { graph, baseline } = trip;
  const path = route.path.map(graph.point);
  const isCovered = sun && (!covers || path.every(covers));
  const sameRoute = route.edgeIds.length === baseline.edgeIds.length
    && route.edgeIds.every((id, i) => id === baseline.edgeIds[i]);
  const affectedMeters = (risk) => risk ? exposureMeters(graph, route, (edge) => Number(risk(edge) > 0)) : null;

  return {
    path,
    shortest: sameRoute ? [] : baseline.path.map(graph.point),
    distance: route.distanceM,
    shortestDistance: baseline.distanceM,
    sunMeters: isCovered ? exposureMeters(graph, route, ({ id }) => sun.get(id)) : null,
    sunny: isCovered ? segmentRuns(path, route.edgeIds, (id) => sun.get(id) >= 0.5) : [],
    floodMeters: affectedMeters(flood),
    snowMeters: affectedMeters(snow),
    time,
    graph: trace ? describeSearch(graph, route) : null,
  };
}

function describeSearch(graph, route) {
  const stride = Math.max(1, Math.ceil(route.exploredEdges.length / 800));
  const lines = [];
  for (let i = 0; i < route.exploredEdges.length; i += stride) {
    const id = route.exploredEdges[i];
    lines.push([graph.point(graph.from[id]), graph.point(graph.to[id])]);
  }
  return { lines, nodes: route.visited.length, edges: route.exploredEdges.length };
}

function planWithRisks(trip, { levels, shade, flood, reports, time, trace }) {
  const { graph, baseline } = trip;
  if (flood) trip.floodRisk ??= floodEdgeRisk(graph, flood);
  if (reports && trip.reports !== reports) {
    trip.reports = reports;
    trip.snowRisk = reports.length ? snowEdgeRisk(graph, reports) : () => 0;
  }
  const floodRisk = flood ? trip.floodRisk : null;
  const snowRisk = reports ? trip.snowRisk : null;
  const weightLevels = {
    ...levels,
    heat: shade.sun === night ? 0 : levels.heat,
    winter: reports?.length ? levels.winter : 0,
  };
  if (trace && !trip.tracedBaseline) trip.tracedBaseline = findRoute(graph);
  const shortest = trace ? trip.tracedBaseline : baseline;
  const selected = planWalk(graph, shortest, {
    levels: weightLevels, sun: shade.sun, shadeCovers: shade.covers, modeledFlood: floodRisk, snow: snowRisk, trace,
  });
  const route = selected.path.length ? selected : shortest;
  return resultFor(trip, route, { ...shade, flood: floodRisk, snow: snowRisk, time }, trace);
}

self.onmessage = async ({ data: { id, coords, levels, demo, at, trace, preview } }) => {
  latestRequest = id;
  const send = (kind, data) => {
    if (id === latestRequest) self.postMessage({ id, kind, ...data });
  };
  try {
    const key = `${demo}:${coords.flat().join(",")}`;
    if (currentTrip?.key !== key) currentTrip = { key, result: buildTrip(coords, demo) };
    const trip = await currentTrip.result;
    if (id !== latestRequest) return;
    if (trip.error) return send("error", { message: trip.error });

    if (preview) send("preview", { result: resultFor(trip, trip.baseline, {}, false) });
    const time = Math.floor(at / 300_000) * 300_000;
    let reports = levels.winter ? undefined : null;
    const waitingForReports = levels.winter ? recentSnowReports(at).then((result) => {
      reports = result;
    }) : null;
    const [shade, flood] = await Promise.all([
      getShade(trip, time),
      levels.flood ? getFloodModel() : null,
    ]);
    if (id !== latestRequest) return;
    const options = { levels, shade, flood, time, trace };
    if (reports === undefined) {
      send("plan", { result: planWithRisks(trip, options), snowPending: true });
      await waitingForReports;
      if (id !== latestRequest) return;
    }
    send("plan", {
      result: planWithRisks(trip, { ...options, reports }),
    });
  } catch (error) {
    console.error(error);
    if (id === latestRequest) currentTrip = null;
    send("error", { message: "Walking data couldn’t load. Try choosing a location again." });
  }
};
