import { readCityGraph } from "./routing.js";

export const cityBounds = [40.49, -74.27, 40.92, -73.69];
const shadeCenter = [40.73, -73.94];
let graphRequest;
let tileIndexRequest;
const shadeCache = new Map();

async function loadJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Unable to load ${path}`);
  return response.json();
}

export async function readGzip(path) {
  const response = await fetch(path);
  if (!response.ok || !response.body) throw new Error(`Unable to load ${path}`);
  const decompressed = response.body.pipeThrough(new DecompressionStream("gzip"));
  return new Response(decompressed).arrayBuffer();
}

export function cityGraph() {
  if (!graphRequest) {
    graphRequest = readGzip("./data/nyc-network.bin.gz").then(readCityGraph).catch((error) => {
      graphRequest = null;
      throw error;
    });
  }
  return graphRequest;
}

async function shadeIndex() {
  if (!tileIndexRequest) {
    tileIndexRequest = loadJson("./data/nyc-shade/index.json").then((index) => ({
      ...index,
      available: new Set(index.tiles),
    })).catch((error) => {
      tileIndexRequest = null;
      throw error;
    });
  }
  return tileIndexRequest;
}

function loadShadeTile(key, index) {
  if (!index.available.has(key)) return [];
  if (!shadeCache.has(key)) {
    const tile = readGzip(`./data/nyc-shade/${key}.bin.gz`).then((buffer) => {
      const data = new DataView(buffer);
      if (data.getUint32(0, true) !== 0x43525348 || data.getUint32(4, true) !== 1) {
        throw new Error("Invalid shade tile");
      }
      const count = data.getUint32(8, true);
      const [x, y] = key.split("_").map(Number);
      const buildings = [];
      let offset = 12;
      for (let feature = 0; feature < count; feature += 1) {
        const heightM = data.getUint16(offset, true) / 10;
        const points = data.getUint16(offset + 2, true);
        offset += 4;
        const ring = [];
        for (let i = 0; i < points; i += 1) {
          ring.push([
            y * index.size + data.getInt16(offset, true) / index.scale,
            x * index.size + data.getInt16(offset + 2, true) / index.scale,
          ]);
          offset += 4;
        }
        buildings.push({ heightM, ring });
      }
      return buildings;
    }).catch((error) => {
      shadeCache.delete(key);
      throw error;
    });
    shadeCache.set(key, tile);
    if (shadeCache.size > 64) shadeCache.delete(shadeCache.keys().next().value);
  }
  return shadeCache.get(key);
}

export async function routeShade(graph, route) {
  const index = await shadeIndex();
  const keys = new Set();
  const padding = 0.009;
  for (const id of route.path) {
    const [lat, lon] = graph.point(id);
    for (let y = Math.floor((lat - padding) / index.size); y <= Math.floor((lat + padding) / index.size); y += 1) {
      for (let x = Math.floor((lon - padding) / index.size); x <= Math.floor((lon + padding) / index.size); x += 1) {
        keys.add(`${x}_${y}`);
      }
    }
  }
  const buildings = [];
  const needed = [...keys];
  for (let indexStart = 0; indexStart < needed.length; indexStart += 8) {
    const tiles = await Promise.all(needed.slice(indexStart, indexStart + 8).map((key) => loadShadeTile(key, index)));
    for (const tile of tiles) buildings.push(...tile);
  }
  return {
    buildings,
    center: shadeCenter,
    covers: ([lat, lon]) => keys.has(`${Math.floor(lon / index.size)}_${Math.floor(lat / index.size)}`),
  };
}
