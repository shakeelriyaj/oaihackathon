# ClimateRoute NYC

One walking map for all five NYC boroughs with address and place suggestions and independent heat, flood, and blizzard priorities.

## Run

With Python 3 installed, run through a local HTTP server.

```sh
npm run dev
```

Open **http://127.0.0.1:4173**. The app uses browser JavaScript, bundled Leaflet and MapLibre GL JS. It requires no API keys or npm installation. NYC GeoSearch, the basemap, NYC311 sidewalk reports and live flood checks require an internet connection. The app bundles its named places, walking network, building tiles and stormwater model.

## Cloudflare Workers

Deploy the static demo with `npx wrangler deploy` from an authenticated Cloudflare account. The default configuration publishes the web app to a `workers.dev` address. The asset allowlist includes only the browser app, its bundled datasets, and its vendor files.

When an OpenAI feature is added, make the OpenAI request in a Worker handler and read the key from its `env.OPENAI_API_KEY` secret binding. Add the key through the Worker’s **Settings → Variables and Secrets** or run `npx wrangler secret put OPENAI_API_KEY`. Keep the key in Cloudflare’s secret store. The current demo runs without it.

## Demo sequence

1. The map opens on Madison Square Park to Chelsea Market with Heat avoidance set to **Balanced** and the Heat layer visible. Choose a start and destination from the suggestions or use **Pick on map**. The walking graph covers all five boroughs.
2. Under **Avoid hazards**, set **Heat**, **Flood**, and **Blizzard** independently to **Off**, **Light**, **Balanced**, or **Strong**, then choose **Apply settings**. A* adds the enabled penalties to walking distance.
3. Compare time and sun exposure. Change **Map layer** to inspect a different hazard. The shortest walk appears as a dashed line when it differs from the selected walk.

## Data and routing

- **Walking.** NYC Planning GeoSearch supplies address suggestions. An offline list of named OpenStreetMap places supplements it. Start and destination snap to mapped walking nodes within 120 m. A* uses a straight-line heuristic and a nonnegative cost of distance plus the selected hazard penalties. Time estimates use a constant 75 m/min. The graph includes mapped pedestrian bridges and omits ferry, transit and other vehicle links.
- **Heat.** Citywide building footprints and roof heights are loaded along the shortest walk’s corridor. NOAA solar geometry estimates direct sun for the selected NYC date and time. The demo starts at noon on the current NYC date, and **Now** switches to the current time. Heat-aware alternatives stay in the loaded model area. The estimate uses building geometry, including a bounded shadow reach for low sun.
- **Flood.** Checks refresh every two minutes while the app is visible. An active [NWS flood alert](https://www.weather.gov/documentation/services-web-alerts) or recent heavy rain estimated by [Open-Meteo](https://open-meteo.com/) activates the [NYC DEP stormwater model](https://services2.arcgis.com/IsDCghZ73NgoYoz5/ArcGIS/rest/services/Moderate_Current_Sea_Levels/FeatureServer/0). Quiet checks use a zero flood penalty. The modeled zones indicate flooding susceptibility, and street-water depth remains unverified.
- **Blizzard.** The app retrieves NYC311 sidewalk snow and ice reports from the preceding 72 hours when Blizzard is enabled. Walking segments within 65 m of a report receive a penalty. The summary distinguishes a feed failure from a route with no nearby reports.
- **Map rendering.** A web worker loads the graphs, estimates exposure and runs A*. The UI reuses a small set of canvas paths, and pan and zoom leave route calculations alone.

## Refresh bundled data

- **Walking and named places:** use the [BBBike New York extract](https://download.bbbike.org/osm/bbbike/NewYork/NewYork.osm.pbf) and [NYC Planning borough boundaries](https://data.cityofnewyork.us/d/wh2p-dxnf). Run `python3 scripts/build_nyc_network.py NewYork.osm.pbf boroughs.geojson data` with `osmium` and `shapely`.
- **Shade tiles:** use the [NYC OTI building footprints](https://services2.arcgis.com/IsDCghZ73NgoYoz5/ArcGIS/rest/services/NYC_Building_Footprint/FeatureServer/0) shapefile in WGS 84. Run `python3 scripts/build_nyc_shade_tiles.py buildings.zip data/nyc-shade` with `pyshp`.
- **Flood grid:** export the two [DEP moderate flood categories](https://services2.arcgis.com/IsDCghZ73NgoYoz5/ArcGIS/rest/services/Moderate_Current_Sea_Levels/FeatureServer/0) as WGS 84 GeoJSON. Run `python3 scripts/build_flood_grid.py flood.geojson data/nyc-flood.bin.gz` with `rasterio`.

OpenStreetMap contributors supply the bundled walking graph and named-place index under the [Open Database License](https://www.openstreetmap.org/copyright). The basemap adapts [OpenFreeMap’s Liberty style](https://openfreemap.org/quick_start/) ([OSM Liberty](https://github.com/maputnik/osm-liberty), CC BY 4.0) with a custom palette and label selection. It uses OpenMapTiles data served by OpenFreeMap, with [OpenStreetMap standard tiles](https://operations.osmfoundation.org/policies/tiles/) as a compatibility fallback.
