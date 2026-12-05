const libertyStyle = "https://tiles.openfreemap.org/styles/liberty";
const osmCredit = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const vectorCredit = '<a href="https://openfreemap.org/">OpenFreeMap</a> · '
  + '<a href="https://openmaptiles.org/">&copy; OpenMapTiles</a> · ' + osmCredit;

const landColors = {
  background: "#f1f0ed",
  park: "#e2e9de",
  landcover_wood: "#d7e1d3",
  landcover_grass: "#e0e8dc",
  landuse_pitch: "#dce5d8",
  landuse_track: "#e1e7dc",
  landuse_cemetery: "#e2e8dd",
  landuse_hospital: "#eae6e8",
  landuse_school: "#ece9e2",
  landcover_sand: "#f0ebe1",
  aeroway_fill: "#e6e5e2",
  water: "#d5e2e9",
  building: "#e8e5e0",
};
const omittedLayers = new Set([
  "park_outline", "landuse_residential", "landcover_wetland", "building-3d",
  "road_one_way_arrow", "road_one_way_arrow_opposite", "highway-name-path", "poi_r20", "poi_r7",
]);

function roadColor(id) {
  if (id.endsWith("_casing")) {
    if (/motorway|trunk/.test(id)) return "#b6b5b1";
    if (/primary|secondary|tertiary|_link/.test(id)) return "#d2d0cc";
    return "#dfddd8";
  }
  if (/motorway|trunk/.test(id)) return "#e4e1db";
  if (id.includes("rail")) return "#d7d4cf";
  if (id.includes("path")) return "#d1d3cc";
  return "#ffffff";
}

function styleBasemap(style) {
  style.layers = style.layers.filter(({ id }) => !omittedLayers.has(id));
  for (const layer of style.layers) {
    const { id, type, layout, paint } = layer;
    const source = layer["source-layer"];

    if (landColors[id]) {
      paint[`${type}-color`] = landColors[id];
    }
    if (id === "park") {
      paint["fill-opacity"] = 0.85;
      delete paint["fill-outline-color"];
    }
    if (id === "building") {
      layer.minzoom = 15.5;
      delete paint["fill-outline-color"];
    }
    if (source === "waterway" && type === "line") paint["line-color"] = landColors.water;
    if (source === "transportation" && type === "line") {
      paint["line-color"] = roadColor(id);
      if (id.includes("path_pedestrian") && !id.startsWith("bridge")) {
        paint["line-opacity"] = ["interpolate", ["linear"], ["zoom"], 15, 0, 17, 0.8];
      }
    }
    if (source === "transportation_name" && id.startsWith("highway-name-")) {
      layout["symbol-spacing"] = 300;
      paint["text-color"] = "#464644";
      paint["text-halo-color"] = "#ffffff";
    }
    if (id.startsWith("highway-shield-") || id === "road_shield_us") {
      layer.filter = ["all", ["has", "ref_length"], layer.filter];
    }
    if ((source === "waterway" && type === "symbol") || source === "water_name") {
      paint["text-color"] = "#466173";
      paint["text-halo-color"] = "#e8f0f3";
    }
    if (id === "poi_r1") {
      layer.minzoom = 13;
      layer.filter = ["all", ["has", "name"], ["<", ["coalesce", ["get", "rank"], 99], 12], [
        "match", ["get", "class"], ["park", "garden", "attraction", "museum", "library", "monument", "stadium"], true, false,
      ]];
      layout["text-font"] = ["Noto Sans Regular"];
      layout["icon-size"] = 0.8;
      paint["text-color"] = ["match", ["get", "class"], ["park", "garden"], "#49614d", "#5d5865"];
    }
    if (id === "poi_transit") {
      layer.minzoom = 13;
      layer.filter = ["match", ["get", "class"], ["airport", "rail", "railway"], true, false];
      layout["icon-image"] = ["match", ["get", "class"], "airport", "airport", "railway"];
      layout["text-font"] = ["Noto Sans Regular"];
    }
    if (id === "label_other") {
      layer.maxzoom = 16;
      layout["text-font"] = ["Noto Sans Bold"];
      paint["text-color"] = "#535350";
    }
  }
  return style;
}

export async function addBasemap(map) {
  const L = window.L;
  const useRaster = () => L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxNativeZoom: 19, maxZoom: 20, updateWhenIdle: true, updateWhenZooming: false,
    attribution: osmCredit,
  }).addTo(map);

  let layer;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl || !window.maplibregl || !L.maplibreGL) return useRaster();
    gl.getExtension("WEBGL_lose_context")?.loseContext();

    const response = await fetch(libertyStyle, { signal: AbortSignal.timeout(6000) });
    if (!response.ok) return useRaster();
    layer = L.maplibreGL({
      style: styleBasemap(await response.json()),
      attributionControl: { customAttribution: vectorCredit },
      interactive: false,
      canvasContextAttributes: { antialias: true },
    }).addTo(map);
  } catch {
    return useRaster();
  }

  const renderer = layer.getMaplibreMap();
  const startupTimer = setTimeout(() => {
    map.removeLayer(layer);
    useRaster();
  }, 8000);
  // The renderer can report "load" even after a failed tile request.
  function onTile({ sourceId, tile }) {
    if (sourceId !== "openmaptiles" || !tile) return;
    clearTimeout(startupTimer);
    renderer.off("sourcedata", onTile);
  }
  renderer.on("sourcedata", onTile);
}
