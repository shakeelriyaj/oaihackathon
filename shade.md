# ShadeRoute — Agent Implementation Guide

**Scope:** Shade-aware pedestrian routing only. Part of a future climate-resilient navigation platform aligned with UN SDG 11 (Sustainable Cities and Communities).

## 1. Objective

Build a working web application that compares a shortest walking route with a shade-optimized walking route in a small area of Manhattan. Use real building footprints and roof heights, solar position, and a pedestrian graph. Render moving building shadows on an interactive map and quantify estimated direct-sun exposure along each route.

Do not implement flooding, snow, emergency routing, satellite imagery, accounts, AI agents inside the product, or citywide coverage. A coding agent is the implementation mechanism, not a required product feature. No OpenAI API key is required for the core algorithm.

### MVP acceptance criteria

- [ ] Download and cache real NYC building footprints with roof heights.
- [ ] Download and cache a real pedestrian graph around Washington Square Park.
- [ ] Calculate solar elevation and azimuth for a timezone-aware timestamp.
- [ ] Generate valid building-shadow polygons in meters.
- [ ] Compute the fraction of each walkable edge in shade without double-counting overlapping shadows.
- [ ] Return shortest and shade-optimized routes, with consistent distances and exposure metrics.
- [ ] Render both routes and shadows on a map; changing the date/time updates them.
- [ ] Run automated tests without network access using synthetic fixtures.
- [ ] Clearly label approximations and missing data; never claim the route is medically safe.

## 2. Instructions for the coding agent

Read this entire README before editing. Inspect the existing repository and preserve its conventions if possible. If empty, use the structure below. Execute tasks in order, one task at a time. For every task: inspect existing code, implement the smallest working change, run the specified tests, and record files changed, commands executed, actual test outcomes, and remaining blockers in `PROGRESS.md`. Do not claim a task is complete without evidence. Stop at the first failing dependency, resolve it or document a reproducible blocker. Do not silently substitute fabricated data for real data. If access fails, allow an explicitly labeled fixture mode so later tasks can proceed; the real-data integration remains incomplete. Never overwrite unrelated team changes or commit secrets. Do not spend time on UI polish before routing works.

Suggested initial agent prompt:

> Implement ShadeRoute according to README.md. Start with Task 0 only. After each task, run its acceptance checks and update PROGRESS.md. Continue through the next task only when the dependency is working. Prefer simple, tested code over extra abstractions. Preserve existing team files. Report any live-data failures honestly. Finish with reproducible setup and demo commands.

For parallel work, assign Tasks 1–2 to data, Tasks 3–5 to geometry/routing (using fixtures until data is ready), and Tasks 6–7 to API/UI (using a documented mock response until routing is ready). Agree on contracts first. Integrate in Task 8.

## 3. Stack and conventions

| Layer | Choice |
|---|---|
| Backend | Python 3.11 or 3.12, FastAPI, Uvicorn |
| Data | requests, pandas, GeoPandas, pyproj |
| Solar position | pvlib |
| Geometry | Shapely 2.x |
| Walking graph | OSMnx 2.x, NetworkX |
| Frontend | Vite + React + TypeScript, Leaflet, OpenStreetMap tiles |
| Tests | pytest, FastAPI TestClient |
| Cache | local files + bounded in-memory cache; no database needed |

Use WGS84 (EPSG:4326) for downloads, API coordinates and GeoJSON. Use UTM zone 18N (EPSG:32618) for geometry, distance, and shadows. GeoJSON coordinates are `[longitude, latitude]`; Leaflet click events expose `lat` and `lng` separately. Use meters and seconds internally. Use timezone-aware ISO 8601 timestamps. Display America/New_York in the UI; convert to UTC for cache keys. A datetime-local input alone has no timezone: use an explicit New York timezone conversion (e.g. Luxon) rather than treating it as the browser timezone. Retain map attribution.

### Proposed repository structure

```text
README.md
PROGRESS.md
.gitignore
backend/
  requirements.txt
  app/
    __init__.py
    config.py
    schemas.py
    main.py
    data/
      buildings.py
      graph.py
    shade/
      solar.py
      shadows.py
      exposure.py
    routing.py
    cache.py
  scripts/
    fetch_data.py
  tests/
    fixtures/
    test_solar.py
    test_shadows.py
    test_exposure.py
    test_routing.py
    test_api.py
  data/
    raw/
    processed/
frontend/
  src/
    App.tsx
    api.ts
    components/
      MapView.tsx
      RouteControls.tsx
      RouteComparison.tsx
```

Target commands (agent must implement and verify these; they are not existing commands yet):

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m scripts.fetch_data
python -m pytest -q
python -m uvicorn app.main:app --reload --port 8000
```

In a separate terminal:

```bash
cd frontend
npm install
npm run dev
# Before shipping:
npm run build
```

On Windows activate with `.venv\Scripts\activate`. Record resolved dependency versions after successful installation. Do not require paid API keys.

## 4. Tasks in execution order

### Task 0 — Scaffold and configuration

**Goal:** A reproducible local project that starts successfully.

Create backend and frontend scaffolding, dependencies, `.gitignore`, and `PROGRESS.md`. Define these configurable defaults:

```python
CENTER_LAT = 40.7308
CENTER_LON = -73.9973
ROUTE_RADIUS_M = 600
BUILDING_BUFFER_M = 1000
METRIC_CRS = "EPSG:32618"
API_CRS = "EPSG:4326"
TIMEZONE = "America/New_York"
WALK_SPEED_MPS = 1.3
MAX_SNAP_DISTANCE_M = 100
```

Build a 600 m radius area in projected coordinates; fetch buildings covering this area plus a 1 km buffer on all sides. Use the same configured AOI everywhere. This buffer is a practical approximation, not a guarantee of complete low-angle shadows. Use data paths relative to the backend project, not the working directory.

**Done when:** `GET /health` returns HTTP 200, pytest runs a smoke test, the frontend loads, and config values are centralized.

### Task 1 — Download NYC buildings

**Goal:** Obtain valid building polygons with known roof height in meters.

Primary source: [NYC Building Footprints](https://data.cityofnewyork.us/City-Government/Building-Footprints/3g6p-4u5s).

Official metadata: [NYC building footprint field definitions](https://github.com/CityOfNewYork/nyc-geo-metadata/blob/main/Metadata/Metadata_BuildingFootprints.md). Roof height is height above ground, in feet; zero/null means unavailable. Do not add ground elevation to roof height or use it as building height.

API discovery: `https://data.cityofnewyork.us/api/views/3g6p-4u5s.json` and `https://data.cityofnewyork.us/resource/3g6p-4u5s.geojson`. Inspect the metadata and a small sample before writing queries. Resolve geometry and height fields from actual API metadata (often `the_geom` and `height_roof`); do not assume field names. Use a spatial bounding query or spatial intersection if supported, with pagination and a stable unique sort; otherwise download an official subset/export and spatially filter locally. Use timeouts, bounded retries, clear errors and local caching. Do not download all NYC buildings if a smaller query works.

Normalize each record to:

```text
building_id: stable unique source identifier
height_m: float or null
geometry: Polygon or MultiPolygon (EPSG:32618)
```

Convert feet with `height_m = roof_height_ft * 0.3048`. Preserve missing heights as null; skip those buildings in shadow generation and count them. Repair invalid polygons with `make_valid`, retain polygonal components only, reject empty geometries. Save `data/processed/buildings.gpkg` plus metadata (source, retrieval date, CRS, row count, missing heights, AOI).

**Done when:** file exists; nonempty valid polygons; projected CRS verified; known heights positive and finite; logs report missing/invalid records; a second fetch uses the cache. Unit test: 100 feet becomes 30.48 m.

### Task 2 — Download the pedestrian graph

**Goal:** A connected, routable walking network using real streets and paths.

Use [OSMnx documentation](https://osmnx.readthedocs.io/en/stable/user-reference.html). Construct the AOI polygon in meters, convert to WGS84, then call `ox.graph.graph_from_polygon(aoi_wgs84, network_type="walk")`. Project with `ox.projection.project_graph(G, to_crs="EPSG:32618")`. Cache using OSMnx GraphML save/load. Respect the source's usage policies; do not hit Overpass on every request.

The graph is a MultiDiGraph. Keep edge identifiers `(u, v, key)`. Ensure each edge has geometry; derive a LineString from endpoint coordinates when missing. Store `length_m = geometry.length`, using this same length for exposure and route metrics. Ignore zero-length edges. Preserve edge direction and access restrictions rather than inventing sidewalk connections. Save `walk.graphml` and optionally `edges.gpkg`.

**Done when:** graph has nodes/edges, all usable edge lengths are positive, sample start/end nodes are connected, and an ordinary shortest route can be exported to GeoJSON. Record graph counts and map bounds. Do not claim sidewalk-level precision: many OSM walking edges follow road centerlines.

### Task 3 — Solar position

**Goal:** Determine where the sun is at a specified time, without imagery or a weather API.

Implement `get_solar_position(timestamp, lat, lon) -> SolarPosition(elevation_deg, azimuth_deg)` in `shade/solar.py`.

```python
import pandas as pd
from pvlib.solarposition import get_solarposition

def solar_position(timestamp, lat, lon):
    t = pd.Timestamp(timestamp)
    if t.tzinfo is None:
        raise ValueError("Timestamp must include a timezone offset")
    row = get_solarposition(pd.DatetimeIndex([t]), lat, lon).iloc[0]
    return float(row["apparent_elevation"]), float(row["azimuth"])
```

Azimuth is clockwise from north. Use the configured AOI center for all buildings (adequate for a small area). If elevation <= 0, direct sun exposure is zero; do not generate infinite shadows. For 0 < elevation < 5 degrees, mark the model unsupported or low-confidence, and do not return a falsely precise shade estimate. Restrict the demo to daylight times above this threshold.

**Done when:** summer noon in NYC has positive elevation, midnight has negative elevation, equivalent UTC/local timestamps match, naive timestamps fail, and azimuth is normalized to [0, 360). Use fixed timestamps in tests.

### Task 4 — Generate shadow polygons

**Goal:** Project the full building footprint onto level ground in the opposite direction of the sun.

For height H, solar elevation alpha, and azimuth A:

```text
L = H / tan(alpha)
dx = -L * sin(A)   # easting
dy = -L * cos(A)  # northing
```

Convert degrees to radians. The model approximates buildings as vertical extrusions of a footprint with a flat roof. Project each footprint along the vector (dx, dy), sweeping the entire shape, not just translating it. Construct the union of the original polygon, translated polygon and quadrilaterals connecting corresponding vertices on every ring (including holes). Handle MultiPolygon components separately and union the results. Subtract the building footprint to produce exterior shadow. Ignore degenerate connecting polygons. Do not use a convex hull for arbitrary concave footprints because it overestimates shade.

Reference implementation for the agent to adapt and test:

```python
import math
from shapely.affinity import translate
from shapely.geometry import Polygon
from shapely.ops import unary_union

def sweep_polygon(polygon, dx, dy):
    parts = [polygon, translate(polygon, xoff=dx, yoff=dy)]
    for ring in [polygon.exterior, *polygon.interiors]:
        coords = list(ring.coords)
        for p, q in zip(coords, coords[1:]):
            face = Polygon([p, q, (q[0]+dx, q[1]+dy),
                            (p[0]+dx, p[1]+dy)])
            if face.is_valid and face.area > 0:
                parts.append(face)
    return unary_union(parts)

def building_shadow(footprint, height_m, elevation_deg, azimuth_deg):
    if height_m <= 0 or not 5 <= elevation_deg <= 90:
        return Polygon()
    L = height_m / math.tan(math.radians(elevation_deg))
    A = math.radians(azimuth_deg)
    dx, dy = -L * math.sin(A), -L * math.cos(A)
    polygons = ([footprint] if footprint.geom_type == "Polygon"
                else list(footprint.geoms))
    swept = unary_union([sweep_polygon(p, dx, dy) for p in polygons])
    return swept.difference(footprint)
```

Caller must filter missing/nonfinite heights and nonpolygonal geometry. Preserve CRS in the output. Clip shadows to the routing AOI for display, but do not clip buildings before projecting. Build a Shapely STRtree of shadow polygons for edge queries. If needed, cap the geographic scope rather than silently truncating shadow lengths. Flag potential missing shadows where the buffered dataset boundary could matter; for the demo document this limitation.

**Done when:** a 10 m building at 45° casts a 10 m shadow; sun from east casts west, south casts north; a 10 x 10 m rectangle swept by 10 m cardinally produces 100 m² of exterior shade; multipolygons and concave shapes work; outputs are valid; shadow layer appears in a GeoJSON viewer. Test zero/missing height handling and low-sun policy.

### Task 5 — Edge exposure and routing

**Goal:** Assign realistic exposure weights and produce two comparable walking routes.

For each usable edge with projected geometry `line`, query the STRtree for intersecting shadow polygons. Union only the local candidates, then intersect with the line. This prevents overlapping shadows being counted twice. Shapely 2.x STRtree query returns integer indices; retrieve geometries by index.

```python
indices = shadow_tree.query(line, predicate="intersects")
local = unary_union([shadow_polygons[i] for i in indices])
shaded_m = min(line.length, max(0.0, line.intersection(local).length))
sun_m = line.length - shaded_m
shade_fraction = shaded_m / line.length
travel_s = line.length / walk_speed_mps
sun_s = sun_m / walk_speed_mps
cost = travel_s + shade_penalty * sun_s
```

Handle an empty shadow list; at night set `sun_m = 0` and label this as no direct sun, not building shade. For low-sun unsupported times, return shortest path with no exposure estimate or an explicit error. Use a separate field for model status. Daytime metrics assume clear sky and constant walking speed; buildings with missing heights are not modeled.

Route A minimizes `travel_s`. Route B minimizes `cost` with a configurable nonnegative penalty, default 2. Use NetworkX Dijkstra or OSMnx shortest path. For a MultiDiGraph, ensure the chosen edge key for each consecutive pair is the one minimizing that route's weight; use that same edge's geometry and metrics when exporting. Snap start/end WGS84 points to projected graph nodes using `always_xy=True` and reject out-of-area or distant snaps. Handle no path and same-node requests explicitly. Do not allow arbitrary unbounded detours: compare against shortest time and choose the lowest-exposure candidate within a user-specified extra-time limit. MVP: evaluate several penalties (0, 0.5, 1, 2, 4, 8) and filter the resulting candidates; this is a heuristic, not an exact constrained shortest path. Always include the baseline so the selected candidate cannot have more exposure than the baseline. Report if no improvement exists. If the slider changes penalty instead of detour, document its meaning.

Aggregate metrics using the actual selected edges:

```text
distance_m = sum(edge.length_m)
travel_time_s = sum(edge.travel_s)
direct_sun_time_s = sum(edge.sun_s)
shade_percent = 100 * (1 - direct_sun_time_s / travel_time_s)
sun_reduction_percent = 100 * (baseline_sun_s - selected_sun_s) / baseline_sun_s
```

For zero denominators return null/not applicable, not NaN or infinity. For night return shade_percent null. Report snapped endpoints. Export geometries in travel order, reversing edge coordinates if needed; use GeoJSON FeatureCollection or MultiLineString so no artificial gaps are connected.

**Done when:** synthetic graph has a short sunny route and longer shaded route; penalty zero selects shortest; shade preference finds the shaded route within detour limit; overlapping shadows are counted once; no-path and identical endpoints are handled; returned route metrics match geometry; baseline and shade candidate use same timestamp and graph.

### Task 6 — FastAPI and caching

**Goal:** Provide a stable interface that frontend teammates can implement independently.

Implement:

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/health` | API health and data readiness |
| GET | `/api/config` | AOI bounds, center, timezone, data provenance |
| GET | `/api/shadows?timestamp=...` | WGS84 GeoJSON plus solar metadata |
| POST | `/api/routes` | Compare baseline and shade route |

Request example (coordinates are illustrative; snap and validate them):

```json
{
  "start": {"lat": 40.7308, "lon": -73.9973},
  "end": {"lat": 40.7340, "lon": -73.9935},
  "timestamp": "2026-07-15T15:00:00-04:00",
  "max_extra_minutes": 5,
  "walking_speed_mps": 1.3
}
```

Response shape (numbers below are synthetic contract examples, not measured routes):

```json
{
  "requested_timestamp": "2026-07-15T19:00:00Z",
  "model_timestamp": "2026-07-15T19:00:00Z",
  "model_status": "daylight_building_only",
  "solar": {"elevation_deg": 50, "azimuth_deg": 240},
  "shortest": {
    "geometry": {"type": "MultiLineString", "coordinates": []},
    "distance_m": 780, "travel_time_s": 600,
    "direct_sun_time_s": 420, "shade_percent": 30
  },
  "shade_optimized": {
    "geometry": {"type": "MultiLineString", "coordinates": []},
    "distance_m": 936, "travel_time_s": 720,
    "direct_sun_time_s": 180, "shade_percent": 75
  },
  "extra_time_s": 120,
  "sun_reduction_percent": 57.14,
  "warnings": ["Clear-sky, building-only estimate; street-centerline approximation"]
}
```

Actual API response must contain nonempty geometries for nonzero routes, data provenance, snapped endpoints and coverage warnings. Keep solar time and cache bucket consistent between route and map. Validate finite inputs, coordinate bounds, timestamp offset, nonnegative detour limits, and reasonable speed (e.g. 0.5–2.5 m/s). Return 422 for invalid/out-of-area input, 404 for disconnected routes, 503 when real datasets are unavailable. Document specific error behavior.

Cache shadows and edge shade fractions by AOI/data version plus UTC timestamp bucket (15-minute floor). Compute solar position at the bucket timestamp and return that timestamp to UI. Cache exposure fractions independently of walking speed and preference; compute weights per request without mutating a shared graph (copy or per-request weight mapping). Bound cache size (e.g. 32 buckets). Lazy compute; no need to precompute a full year. For long routes the MVP assumes shade is constant over the walk; state this limitation. Enable CORS for the local frontend origin only or configure a Vite proxy.

**Done when:** API tests pass using fixtures, `/docs` shows schemas, repeated identical requests hit cache, changing timestamp changes shadow geometry, invalid inputs fail cleanly, and no internet requests occur during normal routing after data is cached.

### Task 7 — Frontend

**Goal:** Show a compelling, interactive map with no unnecessary features.

Use React, TypeScript and Leaflet. Show OSM tiles with attribution, AOI outline, semitransparent gray/blue building-shadow polygons, shortest route in orange, shade route in green, and start/end markers. Use click-to-select start and destination (no geocoder needed). Include reset and swap buttons, date/time selector (New York time), maximum detour slider, and loading/error states. Default to July 15, 2026 at 3 PM local time so the demo illustrates summer heat even during a winter hackathon. Clearly mark this as a simulated departure time, not today's conditions.

Show both routes in a comparison panel: walking time, distance, estimated direct-sun minutes, percentage shaded, additional travel time, and percentage reduction in direct sun. Distinguish nighttime, unsupported low-sun conditions and missing data. Do not label direct sun estimates as measured heat or health risk. Display model timestamp and source attribution. Debounce slider requests; abort or ignore stale responses so late network responses cannot overwrite newer selections. Provide a map layer toggle for shadows.

**Done when:** click two points and see two real routes; change timestamp and see updated shadows/routes; compare metrics; loading and errors visible; frontend production build passes. The map and route requests must use the same timestamp bucket.

### Task 8 — Integration, evaluation and demo

**Goal:** Verify the whole system on real data and prepare a reliable presentation.

Run all tests, download real data, start both services and verify end-to-end. Select a real start/end pair with a measurable shade tradeoff using the implemented engine, not invented output. Save the AOI and demo endpoints in a small configuration file. Test at 9 AM, noon and 3 PM on the same summer date. Measure cold data-load time, uncached shadow computation time and cached route latency; report actual hardware and observations without inventing targets achieved. Try at least five routes and record baseline/optimized direct-sun seconds and walking time. Verify by visually checking shadows against expected solar direction. If possible compare a few safe daylight field observations; otherwise say the model is not field-validated. If no route improves, show the true result and investigate data coverage or choose another real route.

**Done when:** real-data smoke test passes, test results and measured demo metrics are recorded, map attribution is visible, README run commands verified, and a clean local restart succeeds. If upstream data fails, present fixture mode as synthetic only and clearly distinguish what remains incomplete.

## 5. Optional Task 9 — Tree canopy (only after MVP passes)

Add [NYC 2017 Land Cover Raster](https://data.cityofnewyork.us/Environment/Land-Cover-Raster-Data-2017-6in-Resolution/he6d-2qns/about_data) or [2015 Street Tree Census](https://data.cityofnewyork.us/Environment/2015-Street-Tree-Census-Tree-Data/uvpi-gqnh). Verify actual dataset coverage, classification codes, CRS and age. Prefer canopy polygons clipped to the AOI. For a quick summer approximation, treat mapped canopy footprints as potential shade; do not claim this models time-dependent tree shadows. If only tree points exist, do not treat trunk diameter as canopy diameter; use explicitly assumed crown radii and label the estimate. Union canopy with building shadows before computing exposure. Add a UI toggle, source-age warning and overlap test. Actual time-dependent tree shade requires canopy heights/shape and leaf transmission assumptions. Raw satellite imagery is out of scope.

## 6. Test checklist

| Test | Expected result |
|---|---|
| Feet to meters | 100 ft = 30.48 m |
| 45° sun, 10 m building | 10 m shadow length |
| Sun from east | Shadow projects west |
| Sun from south | Shadow projects north |
| Concave / multipart footprint | Valid swept geometry; no arbitrary convex hull |
| Two overlapping shadows on a 100 m edge | Count union length once |
| Edge fully shaded / fully exposed | Shade fraction 1 / 0 |
| Missing roof height | Skip and report missing data |
| Night | Zero direct sun, shade percentage not applicable |
| Very low sun | Unsupported/low-confidence warning |
| Same instant with different timezone offsets | Same solar position/cache key |
| Penalty zero | Same cost and travel time as baseline |
| Parallel edges | Metrics and exported geometry use selected edge key |
| Max detour zero | No extra walking time |
| Disconnected / invalid endpoints | Explicit error |
| Same-node route | Zero travel, no divide-by-zero |
| Cache reuse | Same bucket reuses computed shade fractions |
| Frontend rapid time changes | Latest request controls map |

## 7. Demo and SDG connection

1. Choose a summer afternoon and two points around NYU.
2. Show the ordinary shortest path and the shade-optimized alternative.
3. Compare estimated minutes in direct sunlight and additional walking time.
4. Move the departure time and watch shadows and routes change.
5. Explain that this same edge-weighting architecture can later support other environmental hazards, without claiming those features are implemented.

Pitch: **The fastest route is not always the most comfortable route. ShadeRoute uses real building geometry and solar physics to help pedestrians reduce direct sun exposure while keeping walking time reasonable.** It supports SDG 11, particularly urban climate adaptation and resilient public spaces (targets 11.b and 11.7). This prototype is not an emergency navigation service or a validated thermal-comfort model.

## 8. References and limitations

- [UN SDG 11](https://sdgs.un.org/goals/goal11)
- [NYC Building Footprints and official metadata](https://github.com/CityOfNewYork/nyc-geo-metadata/blob/main/Metadata/Metadata_BuildingFootprints.md)
- [OSMnx API reference](https://osmnx.readthedocs.io/en/stable/user-reference.html)
- [pvlib solar position documentation](https://pvlib-python.readthedocs.io/en/stable/reference/generated/pvlib.solarposition.get_solarposition.html)
- [Shapely STRtree documentation](https://shapely.readthedocs.io/en/stable/strtree.html)
- [OpenStreetMap attribution](https://www.openstreetmap.org/copyright)

The implementation assumes level ground, simple extruded buildings, clear skies, a static departure-time shade snapshot and constant walking speed. Street centerlines may not represent actual sidewalks; the app does not distinguish opposite sidewalks unless the graph explicitly maps them. Tall buildings outside the data buffer, missing heights, roof shapes, trees and awnings can affect actual shadows. Direct sunlight is not the same as air temperature, UV dose or thermal comfort. The README is an implementation specification, not a completed or tested application. The coding agent must verify actual API schema, data access, dependency versions and all run commands in its environment.
