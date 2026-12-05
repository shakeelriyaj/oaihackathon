const radians = Math.PI / 180;
const earth = 6_371_008.8;

export function distanceM(a, b) {
  const dLat = (b[0] - a[0]) * radians;
  const dLon = (b[1] - a[1]) * radians;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(a[0] * radians) * Math.cos(b[0] * radians) * Math.sin(dLon / 2) ** 2;
  return 2 * earth * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function distanceToSegmentM(point, a, b) {
  const xScale = earth * radians * Math.cos(point[0] * radians);
  const yScale = earth * radians;
  const ax = (a[1] - point[1]) * xScale;
  const ay = (a[0] - point[0]) * yScale;
  const dx = (b[1] - a[1]) * xScale;
  const dy = (b[0] - a[0]) * yScale;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / lengthSquared)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

export function createGraph({ nodes, edges, start, goal }) {
  const latitudes = Float64Array.from(nodes, ([lat]) => lat);
  const longitudes = Float64Array.from(nodes, ([, lon]) => lon);
  const from = Uint32Array.from(edges, ([a]) => a);
  const to = Uint32Array.from(edges, ([, b]) => b);
  return indexedGraph(latitudes, longitudes, from, to, { start, goal });
}

export function readCityGraph(buffer) {
  const header = new DataView(buffer, 0, 16);
  const nodeCount = header.getUint32(8, true);
  const edgeCount = header.getUint32(12, true);
  if (header.getUint32(0, true) !== 0x43524e59 || header.getUint32(4, true) !== 1
    || nodeCount === 0 || edgeCount === 0 || buffer.byteLength !== 16 + 12 * nodeCount + 8 * edgeCount) {
    throw new Error("Invalid NYC walking network");
  }
  const latitudes = new Int32Array(buffer, 16, nodeCount);
  const longitudes = new Int32Array(buffer, 16 + 4 * nodeCount, nodeCount);
  const components = new Uint32Array(buffer, 16 + 8 * nodeCount, nodeCount);
  const from = new Uint32Array(buffer, 16 + 12 * nodeCount, edgeCount);
  const to = new Uint32Array(buffer, 16 + 12 * nodeCount + 4 * edgeCount, edgeCount);
  return indexedGraph(latitudes, longitudes, from, to, { scale: 1e6, components });
}

function indexedGraph(latitudes, longitudes, from, to, { scale = 1, components, start, goal }) {
  const nodeCount = latitudes.length;
  const offsets = new Uint32Array(nodeCount + 1);
  const lengths = new Float64Array(from.length);
  const point = (id) => [latitudes[id] / scale, longitudes[id] / scale];
  for (let id = 0; id < from.length; id += 1) {
    offsets[from[id] + 1] += 1;
    offsets[to[id] + 1] += 1;
  }
  for (let id = 1; id <= nodeCount; id += 1) offsets[id] += offsets[id - 1];
  const next = offsets.slice(0, nodeCount);
  const adjacency = new Uint32Array(from.length * 2);
  for (let id = 0; id < from.length; id += 1) {
    adjacency[next[from[id]]++] = id;
    adjacency[next[to[id]]++] = id;
  }
  const cellSize = 0.005;
  const cells = new Map();
  for (let id = 0; id < nodeCount; id += 1) {
    const key = `${Math.floor(latitudes[id] / scale / cellSize)},${Math.floor(longitudes[id] / scale / cellSize)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(id);
  }

  function* nearbyNodes([south, west, north, east]) {
    for (let y = Math.floor(south / cellSize); y <= Math.floor(north / cellSize); y += 1) {
      for (let x = Math.floor(west / cellSize); x <= Math.floor(east / cellSize); x += 1) {
        for (const id of cells.get(`${y},${x}`) ?? []) {
          const [lat, lon] = point(id);
          if (lat >= south && lat <= north && lon >= west && lon <= east) yield id;
        }
      }
    }
  }

  function length(id) {
    if (!lengths[id]) lengths[id] = distanceM(point(from[id]), point(to[id]));
    return lengths[id];
  }

  const incident = (id) => adjacency.subarray(offsets[id], offsets[id + 1]);
  return {
    from, to, point, length, incident, nearbyNodes, nodeCount, edgeCount: from.length,
    components, start, goal,
    edge: (id) => ({ id, a: from[id], b: to[id], length: length(id) }),
    nearbyEdges: (bounds) => {
      const result = new Set();
      for (const node of nearbyNodes(bounds)) for (const id of incident(node)) result.add(id);
      return result;
    },
  };
}

class Frontier {
  entries = [];

  push(node, priority) {
    const queue = this.entries;
    let position = queue.length;
    while (position > 0) {
      const parent = (position - 1) >> 1;
      if (queue[parent][1] <= priority) break;
      queue[position] = queue[parent];
      position = parent;
    }
    queue[position] = [node, priority];
  }

  pop() {
    const queue = this.entries;
    const first = queue[0];
    const last = queue.pop();
    if (!queue.length) return first[0];
    let position = 0;
    for (let child = 1; child < queue.length; child = position * 2 + 1) {
      if (child + 1 < queue.length && queue[child + 1][1] < queue[child][1]) child += 1;
      if (last[1] <= queue[child][1]) break;
      queue[position] = queue[child];
      position = child;
    }
    queue[position] = last;
    return first[0];
  }
}

export function findRoute(graph, extraCost, start = graph.start, goal = graph.goal, { trace = true } = {}) {
  const { point, incident, from, to } = graph;
  const open = new Frontier();
  const goalPoint = point(goal);
  open.push(start, distanceM(point(start), goalPoint));
  const settled = new Uint8Array(graph.nodeCount);
  const distances = new Float64Array(graph.nodeCount).fill(Infinity);
  distances[start] = 0;
  const previous = new Uint32Array(graph.nodeCount);
  const touched = trace ? new Uint8Array(graph.edgeCount) : null;
  const visited = [];
  const exploredEdges = [];

  while (open.entries.length) {
    const current = open.pop();
    if (settled[current]) continue;
    settled[current] = 1;
    if (trace) visited.push(current);
    if (current === goal) {
      const path = [goal];
      const edgeIds = [];
      let length = 0;
      for (let node = goal; node !== start;) {
        const edge = previous[node];
        const parent = node === from[edge] ? to[edge] : from[edge];
        path.push(parent);
        edgeIds.push(edge);
        length += graph.length(edge);
        node = parent;
      }
      return { path: path.reverse(), edgeIds: edgeIds.reverse(), distanceM: length, cost: distances[goal], visited, exploredEdges };
    }
    for (const id of incident(current)) {
      const next = current === from[id] ? to[id] : from[id];
      if (settled[next]) continue;
      const extra = extraCost ? extraCost(graph.edge(id)) : 0;
      if (!Number.isFinite(extra) || extra < 0) continue;
      if (trace && !touched[id]) {
        touched[id] = 1;
        exploredEdges.push(id);
      }
      const cost = distances[current] + graph.length(id) + extra;
      if (cost >= distances[next]) continue;
      previous[next] = id;
      distances[next] = cost;
      open.push(next, cost + distanceM(point(next), goalPoint));
    }
  }
  return { path: [], edgeIds: [], distanceM: Infinity, cost: Infinity, visited, exploredEdges };
}

export function nearbySnaps(graph, [lat, lon], maxMeters) {
  const dLat = maxMeters / 111195 * 1.01;
  const dLon = dLat / Math.cos(lat * radians);
  const best = new Map();
  for (const id of graph.nearbyNodes([lat - dLat, lon - dLon, lat + dLat, lon + dLon])) {
    const meters = distanceM(graph.point(id), [lat, lon]);
    const component = graph.components?.[id] ?? 0;
    if (meters > maxMeters || meters >= (best.get(component)?.meters ?? Infinity)) continue;
    best.set(component, { node: id, meters, component });
  }
  return [...best.values()].sort((a, b) => a.meters - b.meters);
}
