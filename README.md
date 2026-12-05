# ClimateRoute NYC

One walking map for all five NYC boroughs with address and place suggestions and independent heat, flood, and blizzard priorities.

## Run

With Python 3 installed, run through a local HTTP server.

```sh
npm run dev
```

Open **http://127.0.0.1:4173**. The app uses browser JavaScript and bundled Leaflet. It requires no API keys or npm installation. NYC GeoSearch, the OpenStreetMap basemap, NYC311 sidewalk reports and live feeds require an internet connection. The app bundles its named places, walking network, building tiles and stormwater model.

## Cloudflare Workers

Deploy the static demo with `npx wrangler deploy` from an authenticated Cloudflare account. The default configuration publishes the web app to a `workers.dev` address. The asset allowlist includes only the browser app, its bundled datasets, and its vendor files.

When an OpenAI feature is added, make the OpenAI request in a Worker handler and read the key from its `env.OPENAI_API_KEY` secret binding. Add the key through the Worker’s **Settings → Variables and Secrets** or run `npx wrangler secret put OPENAI_API_KEY`. Keep the key in Cloudflare’s secret store. The current demo runs without it.

## Demo sequence

1. Choose a start and destination from the suggestions or use **Pick on map**. The walking graph covers all five boroughs. No transit links are included, so disconnected locations require different walking endpoints.
2. Set **Heat**, **Flood**, and **Blizzard** independently to **Off**, **Light**, **Balanced**, or **Strong**. A* adds the chosen penalties to walking distance. Set all three to Off to compare with the shortest walk.
3. Compare the walking times and estimated sun exposure. Mostly sunny segments appear in amber. The shortest walk appears as a dashed line when it differs from the selected walk.
4. Turn on **A* graph** to show a sample of the edges explored and the full search counts.

## Data and routing

- **Walking.** NYC Planning GeoSearch supplies address suggestions. An offline list of named OpenStreetMap places supplements it. Start and destination snap to mapped walking nodes within 120 m. A* uses a straight-line heuristic and a nonnegative cost of distance plus the selected hazard penalties. Time estimates use a constant 75 m/min. The graph includes mapped pedestrian bridges and omits ferry, transit and other vehicle links.
- **Heat.** Citywide building footprints and roof heights are loaded along the shortest walk’s corridor. NOAA solar geometry estimates direct sun at approximately the current time. Heat-aware alternatives stay in the loaded model area. The estimate uses building geometry, including a bounded shadow reach for low sun.
- **Flood.** NYC DEP’s modeled moderate 2.13 in/h rainfall scenario describes flood susceptibility at current sea levels. The app samples the two modeled flood categories on a roughly 15 m grid.
- **Blizzard.** The app retrieves NYC311 sidewalk snow and ice reports from the preceding 72 hours when Blizzard is enabled. Walking segments within 65 m of a report receive a penalty. The summary distinguishes a feed failure from a route with no nearby reports.
- **Live.** NWS notices for Gowanus and NOAA water levels at The Battery appear in a separate current-conditions panel.
- **Map rendering.** A web worker loads the graphs, estimates exposure and runs A*. The UI reuses a small set of canvas paths, and pan and zoom leave route calculations alone.

## Refresh bundled data

- **Walking and named places:** use the [BBBike New York extract](https://download.bbbike.org/osm/bbbike/NewYork/NewYork.osm.pbf) and [NYC Planning borough boundaries](https://data.cityofnewyork.us/d/wh2p-dxnf). Run `python3 scripts/build_nyc_network.py NewYork.osm.pbf boroughs.geojson data` with `osmium` and `shapely`.
- **Shade tiles:** use the [NYC OTI building footprints](https://services2.arcgis.com/IsDCghZ73NgoYoz5/ArcGIS/rest/services/NYC_Building_Footprint/FeatureServer/0) shapefile in WGS 84. Run `python3 scripts/build_nyc_shade_tiles.py buildings.zip data/nyc-shade` with `pyshp`.
- **Flood grid:** export the two [DEP moderate flood categories](https://services2.arcgis.com/IsDCghZ73NgoYoz5/ArcGIS/rest/services/Moderate_Current_Sea_Levels/FeatureServer/0) as WGS 84 GeoJSON. Run `python3 scripts/build_flood_grid.py flood.geojson data/nyc-flood.bin.gz` with `rasterio`.

OpenStreetMap contributors supply the bundled walking graph and named-place index under the [Open Database License](https://www.openstreetmap.org/copyright). The web map uses [OpenStreetMap standard tiles](https://operations.osmfoundation.org/policies/tiles/).
