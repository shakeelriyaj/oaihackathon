# ClimateRoute NYC

One interactive NYC map with a Gowanus walking trip, modeled building shade, a FloodNet flash-flood replay, a February 2026 blizzard replay, and live NWS alerts and NOAA tide data.

## Run

With Python 3 installed, run through a local HTTP server.

```sh
npm run dev
```

Open **http://127.0.0.1:4173**. Alternatively run `python3 -m http.server 4173 --bind 127.0.0.1` from this directory. The app uses browser JavaScript and bundled Leaflet. No API keys or npm installation are required. The OpenStreetMap basemap and live feeds require an internet connection. The historical data files and local routing work without live API calls.

## Demo sequence

1. Start at the **Carroll peak** in Flood. Use **Before Carroll rises** and **Carroll peak** to compare the shortest walk with the detour. Click **A* graph** to see the streets explored during the search. Click a sensor to change the depth trace.
2. Switch to **Blizzard**. Select **Travel order**, **Order lifted**, then **Warning canceled**. Toggle between Walk and E-bike to compare the city's advisory with the vehicular restriction. The map's focus button toggles between the trip and the NYC weather stations.
3. Switch to **Heat**. Move the slider and compare estimated minutes of sun and travel time. Open **Live feeds** to fetch NWS alerts at the demo neighborhood and the latest NOAA harbor-gauge reading.

## Methods and limitations

- **Routing.** A* searches a bounded OpenStreetMap walking graph with a straight-line distance heuristic. Edge weights are distance, distance with a sun penalty, or distance with flood-excluded edges. Baseline walking-time estimates use 75 m/min. Visited nodes and explored edges are displayed independently.
- **Heat.** Building footprints and roof heights are projected using NOAA solar geometry at the selected time. Route sampling uses the mapped street line. Building shade is estimated. Tree shade, cloud cover, thermal comfort, and the two sides of a sidewalk are outside the model.
- **Flood.** FloodNet (New York University and The City University of New York) published the September 29, 2023 street-sensor series and deployment locations on NYC Open Data. The demo excludes graph segments within 32 m of a sensor with at least 4 inches in its most recent sample at replay time. This radius and threshold are visualization assumptions. It preserves sample timestamps and limits carry-forward to five minutes inside each series. Flooding elsewhere may be unobserved, and any detour remains unverified.
- **Blizzard.** NOAA Central Park daily snowfall, LaGuardia terminal observations archived by Iowa State, archived NWS warnings, and the NYC emergency order are distinct evidence sources. The total snowfall is a storm summary. Winter decisions rely on the order and warnings. Airport visibility is never used to score individual sidewalks, and the walking graph does not generate e-bike routes.
- **Live feeds.** NWS notices refer to an area. The Battery reading is referenced to mean higher high water. These feeds appear in a separate panel without changing the historical A* graph.

OpenStreetMap contributors supply the bundled walking graph under the [Open Database License](https://www.openstreetmap.org/copyright). The web map uses [OpenStreetMap standard tiles](https://operations.osmfoundation.org/policies/tiles/). Original sources and modeling notes are linked in the app.
