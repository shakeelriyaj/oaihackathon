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
  const adjacency = nodes.map(() => []);
  const indexed = edges.map(([a, b, street], index) => {
    const edge = { id: String(index), a, b, street, length: distanceM(nodes[a], nodes[b]) };
    adjacency[a].push([b, edge]);
    adjacency[b].push([a, edge]);
    return edge;
  });
  return { nodes, edges: indexed, adjacency, start, goal };
}

export function findRoute(graph, extraCost = () => 0) {
  const { nodes, adjacency, start, goal } = graph;
  const open = new Set([start]);
  const settled = new Set();
  const distance = new Map([[start, 0]]);
  const priority = new Map([[start, distanceM(nodes[start], nodes[goal])]]);
  const previous = new Map();
  const explored = new Set();

  while (open.size) {
    let current;
    let best = Infinity;
    for (const node of open) {
      if (priority.get(node) < best) {
        current = node;
        best = priority.get(node);
      }
    }
    open.delete(current);
    settled.add(current);
    if (current === goal) {
      const path = [goal];
      const edgeIds = [];
      let distanceM = 0;
      for (let node = goal; node !== start;) {
        const [parent, edge] = previous.get(node);
        path.push(parent);
        edgeIds.push(edge.id);
        distanceM += edge.length;
        node = parent;
      }
      return { path: path.reverse(), edgeIds: edgeIds.reverse(), distanceM, cost: distance.get(goal), visited: [...settled], exploredEdges: [...explored] };
    }
    for (const [next, edge] of adjacency[current]) {
      if (settled.has(next)) continue;
      const extra = extraCost(edge);
      if (!Number.isFinite(extra) || extra < 0) continue;
      explored.add(edge.id);
      const cost = distance.get(current) + edge.length + extra;
      if (cost >= (distance.get(next) ?? Infinity)) continue;
      previous.set(next, [current, edge]);
      distance.set(next, cost);
      priority.set(next, cost + distanceM(nodes[next], nodes[goal]));
      open.add(next);
    }
  }
  return { path: [], edgeIds: [], distanceM: Infinity, cost: Infinity, visited: [...settled], exploredEdges: [...explored] };
}
