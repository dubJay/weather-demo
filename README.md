# EWAIC Interactive NWS Weather Map

An entirely web-based, 100% open-source, zero-cost interactive weather map built for the **Eastern Wyoming Avalanche Information Center (EWAIC)** to replace the static NWS zone hyperlinks on [`ewyoavalanche.org/weather/weather-tools`](https://ewyoavalanche.org/weather/weather-tools).

## Features

- **100% Open-Source & Free to Embed (Zero API Keys)**
  - **Renderer:** [MapLibre GL JS](https://maplibre.org/) (BSD-3-Clause)
  - **Vector Tiles & Glyphs:** [OpenFreeMap](https://openfreemap.org/) (OpenMapTiles / OpenStreetMap)
  - **Elevation & 3D Terrain Hillshade:** [AWS Open Data Mapzen Terrarium DEM](https://registry.opendata.aws/terrain-tiles/)
  - **Forecasts, Zone Polygons, Alerts & AFD:** Direct live browser requests to NOAA's [National Weather Service API](https://www.weather.gov/documentation/services-web-api)
  - **Search:** Instant client-side Wyoming mountain/pass search + [OpenStreetMap Nominatim](https://nominatim.org/) geocoding
- **Custom EWAIC Alpine Brand Tile Styling**
  - Snow-alabaster terrain, espresso-charcoal topographic relief & peak elevations in feet, and blaze-orange (`#F26511`) NWS forecast zone polygons tailored to `ewyoavalanche.org`.
  - **3D** elevation terrain toggle and **Zones** overlay toggle.
- **All 5 EWAIC Forecast Zone Coverages**
  - W Big Horn Snowy Mtns, SE Big Horn Snowy Mtns, NE Big Horn Snowy Mtns, Snowy Range, and Sierra Madre Mtns.
  - Fetches live GeoJSON zone boundaries, official zone forecasts, active NWS weather alerts/advisories, and the latest **Area Forecast Discussion** from the issuing NWS office.
- **CAIC-Inspired Point Forecasts with EWAIC Jackalope Pin**
  - Click anywhere on the map, drag the EWAIC jackalope marker, or search a mountain peak, pass, or town.
  - Displays **Model Elevation (ft)**, coordinates, nearest town, auto-detected containing forecast zone, elevation guidance callout, active NWS alerts, **Summary Table** (Temp, Wind & Gusts, Direction, Sky Cover, Precip %, Est. Snowfall), **48-hour Hourly Table**, and **Detailed Text** tabs.

## Running Locally

Serve the folder with any static HTTP server (no build step required):

```bash
cd ewaic-weather-map
ruby -run -e httpd . -p 8080
# or: python3 -m http.server 8080
```

Then open:
- Standalone page: `http://localhost:8080/index.html`
- Clean iframe embed mode: `http://localhost:8080/index.html?embed=1`
- Weather-tools drop-in preview: `http://localhost:8080/embed-example.html`

## Embedding on `ewyoavalanche.org/weather/weather-tools`

Host the static directory on any static host and embed it with:

```html
<iframe
  src="https://your-host.example/ewaic-weather-map/index.html?embed=1"
  title="EWAIC Interactive NWS Point & Zone Weather Map"
  style="width: 100%; min-height: 800px; border: 1px solid #e5ddd5; border-radius: 10px;"
  loading="lazy"
></iframe>
```

### Supported URL Parameters

| Parameter | Example | Behavior |
|---|---|---|
| `embed=1` | `?embed=1` | Hides the standalone preview header/footer for clean iframe embedding |
| `zone=<ID>` | `?zone=WYZ114` | Pre-selects and zooms to an NWS forecast zone on load |
| `lat` & `lon` | `?lat=41.3605&lon=-106.3178` | Drops the jackalope pin and loads its NWS point forecast on load |
