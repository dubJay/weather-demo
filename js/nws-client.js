/**
 * National Weather Service (api.weather.gov) Client
 *
 * Pure browser-side, zero-key, CORS-enabled client for:
 *  - NWS Forecast Zone polygons (GeoJSON)
 *  - NWS Zone (Polygon) text forecasts & Area Forecast Discussions (AFD)
 *  - NWS Point forecasts (12-hr periods, 48-hr hourly, elevation)
 *  - NWS Gridpoint enrichment (wind gusts, snowfall accumulation, sky cover, QPF)
 *  - Active NWS weather alerts & advisories
 *  - Wyoming geocoding via OpenStreetMap Nominatim + curated backcountry POIs
 */

import { EWAIC_ZONES, ZONE_BY_ID, CURATED_LOCATIONS } from './config.js';

const NWS_BASE = 'https://api.weather.gov';
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const cache = new Map();

async function fetchJson(url, { accept = 'application/geo+json', ttl = CACHE_TTL_MS } = {}) {
  const cached = cache.get(url);
  if (cached && Date.now() - cached.ts < ttl) {
    return cached.data;
  }

  const res = await fetch(url, {
    headers: { Accept: accept }
  });

  if (!res.ok) {
    let detail = '';
    try {
      const errBody = await res.json();
      detail = errBody.detail || errBody.title || '';
    } catch {
      // ignore non-JSON error bodies
    }
    const err = new Error(detail || `NWS API request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  cache.set(url, { ts: Date.now(), data });
  return data;
}

/* ============================================================================
 * Geometry Helpers (Bounds, Centroid, Point-in-Polygon)
 * ========================================================================== */

function getOuterRings(geometry) {
  if (!geometry) return [];
  if (geometry.type === 'Polygon') {
    return [geometry.coordinates[0]];
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.map((poly) => poly[0]);
  }
  return [];
}

function ringArea(ring) {
  let area = 0;
  for (let i = 0, len = ring.length; i < len - 1; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) / 2;
}

export function computeGeometryBounds(geometry) {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  const visit = (coords) => {
    if (typeof coords[0] === 'number') {
      const [lon, lat] = coords;
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
      return;
    }
    for (const c of coords) visit(c);
  };

  if (geometry && geometry.coordinates) {
    visit(geometry.coordinates);
  }
  if (!Number.isFinite(minLon)) return null;
  return [
    [minLon, minLat],
    [maxLon, maxLat]
  ];
}

export function computeVisualCenter(geometry, fallback = [-106.8, 43.0]) {
  const rings = getOuterRings(geometry);
  if (!rings.length) return fallback;

  // Use the largest polygon ring so MultiPolygons label their primary landmass
  let primaryRing = rings[0];
  let maxA = ringArea(primaryRing);
  for (let i = 1; i < rings.length; i++) {
    const a = ringArea(rings[i]);
    if (a > maxA) {
      maxA = a;
      primaryRing = rings[i];
    }
  }

  let sx = 0;
  let sy = 0;
  let area2 = 0;
  for (let i = 0, len = primaryRing.length - 1; i < len; i++) {
    const [x0, y0] = primaryRing[i];
    const [x1, y1] = primaryRing[i + 1];
    const cross = x0 * y1 - x1 * y0;
    area2 += cross;
    sx += (x0 + x1) * cross;
    sy += (y0 + y1) * cross;
  }

  if (Math.abs(area2) > 1e-8) {
    const cx = sx / (3 * area2);
    const cy = sy / (3 * area2);
    if (Number.isFinite(cx) && Number.isFinite(cy)) {
      return [cx, cy];
    }
  }

  const bounds = computeGeometryBounds(geometry);
  if (bounds) {
    return [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2];
  }
  return fallback;
}

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonCoords(lon, lat, rings) {
  if (!rings.length || !pointInRing(lon, lat, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i])) return false; // hole
  }
  return true;
}

export function pointInGeometry(lon, lat, geometry) {
  if (!geometry) return false;
  if (geometry.type === 'Polygon') {
    return pointInPolygonCoords(lon, lat, geometry.coordinates);
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.some((poly) => pointInPolygonCoords(lon, lat, poly));
  }
  return false;
}

/**
 * Finds which of the 5 EWAIC forecast zones contains the given coordinates.
 */
export function findZoneForPoint(lon, lat, zoneGeoJson) {
  if (!zoneGeoJson || !Array.isArray(zoneGeoJson.features)) return null;
  for (const feature of zoneGeoJson.features) {
    if (pointInGeometry(lon, lat, feature.geometry)) {
      return feature.properties.zoneId;
    }
  }
  return null;
}

/* ============================================================================
 * NWS Zone Polygons, Forecasts, Alerts & AFD
 * ========================================================================== */

/**
 * Builds the MapLibre polygon + label FeatureCollections from raw zone features.
 */
function buildZoneCollections(entries) {
  const polygonFeatures = [];
  const labelFeatures = [];
  const boundsByZone = {};

  for (let i = 0; i < entries.length; i++) {
    const { zone, geometry, officialName, cwa } = entries[i];
    if (!geometry) continue;

    const featureId = i + 1;
    const center = computeVisualCenter(geometry, zone.fallbackCenter);
    const bounds = computeGeometryBounds(geometry);

    polygonFeatures.push({
      type: 'Feature',
      id: featureId,
      geometry,
      properties: {
        featureId,
        zoneId: zone.id,
        label: zone.label,
        shortLabel: zone.shortLabel,
        officialName: officialName || zone.label,
        region: zone.region,
        regionLabel: zone.regionLabel,
        cwa: cwa || zone.defaultCwa,
        nwsUrl: zone.nwsUrl,
        centerLon: center[0],
        centerLat: center[1]
      }
    });

    labelFeatures.push({
      type: 'Feature',
      id: featureId,
      geometry: {
        type: 'Point',
        coordinates: center
      },
      properties: {
        zoneId: zone.id,
        shortLabel: zone.shortLabel,
        label: zone.label,
        region: zone.region
      }
    });

    if (bounds) {
      boundsByZone[zone.id] = bounds;
    }
  }

  return {
    polygons: { type: 'FeatureCollection', features: polygonFeatures },
    labels: { type: 'FeatureCollection', features: labelFeatures },
    boundsByZone
  };
}

/**
 * Loads all 5 EWAIC NWS zone polygons from the locally bundled static GeoJSON
 * (0 NWS API calls on page load), falling back to live api.weather.gov if needed.
 */
export async function fetchAllZoneGeometries() {
  // 1. Primary path: locally bundled NOAA NWS zone boundaries (instant, zero API quota)
  try {
    const res = await fetch('./data/zones.geojson');
    if (res.ok) {
      const fc = await res.json();
      const byId = new Map(
        (fc.features || []).map((f) => [f.properties?.zoneId || f.properties?.id, f])
      );
      const entries = EWAIC_ZONES.map((zone) => {
        const f = byId.get(zone.id);
        return {
          zone,
          geometry: f?.geometry || null,
          officialName: f?.properties?.officialName || f?.properties?.name || zone.label,
          cwa: f?.properties?.cwa || zone.defaultCwa
        };
      });
      if (entries.every((e) => e.geometry)) {
        return { ...buildZoneCollections(entries), source: 'local', failedZones: [] };
      }
    }
  } catch {
    // Fall through to live NWS API fallback below
  }

  // 2. Fallback path: fetch live GeoJSON from api.weather.gov
  const results = await Promise.allSettled(
    EWAIC_ZONES.map((zone) =>
      fetchJson(`${NWS_BASE}/zones/forecast/${zone.id}`, { ttl: 30 * 60 * 1000 })
    )
  );

  const entries = [];
  const failedZones = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const zone = EWAIC_ZONES[i];
    if (r.status === 'fulfilled' && r.value?.geometry) {
      const props = r.value.properties || {};
      entries.push({
        zone,
        geometry: r.value.geometry,
        officialName: props.name || zone.label,
        cwa: (Array.isArray(props.cwa) && props.cwa[0]) || zone.defaultCwa
      });
    } else {
      failedZones.push(zone.id);
    }
  }

  return { ...buildZoneCollections(entries), source: 'nws', failedZones };
}

/**
 * Fetches active NWS weather alerts across all 5 EWAIC zones in a single query.
 * Returns { byZone: Record<string, Alert[]>, all: Alert[] }.
 */
export async function fetchAllZoneAlerts() {
  const zoneList = EWAIC_ZONES.map((z) => z.id).join(',');
  try {
    const data = await fetchJson(`${NWS_BASE}/alerts/active?zone=${zoneList}`, {
      ttl: 3 * 60 * 1000
    });
    const byZone = Object.fromEntries(EWAIC_ZONES.map((z) => [z.id, []]));
    const all = [];

    for (const feat of data.features || []) {
      const p = feat.properties || {};
      const alert = normalizeAlert(p);
      all.push(alert);

      const affected = (p.affectedZones || []).map((u) => u.split('/').pop());
      for (const zId of affected) {
        if (byZone[zId]) {
          byZone[zId].push(alert);
        }
      }
    }

    return { byZone, all };
  } catch {
    return {
      byZone: Object.fromEntries(EWAIC_ZONES.map((z) => [z.id, []])),
      all: []
    };
  }
}

function normalizeAlert(p) {
  return {
    id: p.id || Math.random().toString(36).slice(2),
    event: p.event || 'Weather Alert',
    headline: p.headline || p.event || '',
    severity: p.severity || 'Unknown',
    urgency: p.urgency || '',
    certainty: p.certainty || '',
    onset: p.onset || p.effective || null,
    ends: p.ends || p.expires || null,
    senderName: p.senderName || 'National Weather Service',
    description: p.description || '',
    instruction: p.instruction || ''
  };
}

/**
 * Fetches the official NWS Zone (Polygon) forecast + active alerts for a zoneId.
 */
export async function fetchZoneForecast(zoneId) {
  const config = ZONE_BY_ID[zoneId] || {
    id: zoneId,
    label: zoneId,
    shortLabel: zoneId,
    defaultCwa: 'CYS',
    nwsOfficeName: 'National Weather Service',
    nwsUrl: `https://forecast.weather.gov/MapClick.php?zoneid=${zoneId}`
  };

  const [forecastRes, zoneMetaRes, alertsRes] = await Promise.allSettled([
    fetchJson(`${NWS_BASE}/zones/forecast/${zoneId}/forecast`),
    fetchJson(`${NWS_BASE}/zones/forecast/${zoneId}`, { ttl: 30 * 60 * 1000 }),
    fetchJson(`${NWS_BASE}/alerts/active/zone/${zoneId}`, { ttl: 3 * 60 * 1000 })
  ]);

  let forecastData = null;
  if (forecastRes.status === 'fulfilled') {
    forecastData = forecastRes.value;
  } else {
    // Fallback to /zones/land/{zoneId}/forecast
    forecastData = await fetchJson(`${NWS_BASE}/zones/land/${zoneId}/forecast`);
  }

  const fProps = forecastData.properties || forecastData;
  const zProps = zoneMetaRes.status === 'fulfilled' ? zoneMetaRes.value.properties || {} : {};
  const alerts =
    alertsRes.status === 'fulfilled'
      ? (alertsRes.value.features || []).map((f) => normalizeAlert(f.properties || {}))
      : [];

  const cwa = (Array.isArray(zProps.cwa) && zProps.cwa[0]) || config.defaultCwa;

  return {
    zoneId,
    config,
    officialName: zProps.name || config.label,
    cwa,
    state: zProps.state || 'WY',
    updated: fProps.updated || null,
    periods: fProps.periods || [],
    alerts,
    nwsUrl: config.nwsUrl
  };
}

/**
 * Fetches the latest NWS Area Forecast Discussion (AFD) for a Weather Forecast Office (CWA).
 */
export async function fetchAreaForecastDiscussion(cwa) {
  const list = await fetchJson(`${NWS_BASE}/products/types/AFD/locations/${cwa}`, {
    accept: 'application/ld+json',
    ttl: 10 * 60 * 1000
  });
  const items = list['@graph'] || [];
  if (!items.length) {
    throw new Error(`No recent Area Forecast Discussion available for ${cwa}.`);
  }
  const latestUrl = items[0]['@id'];
  const product = await fetchJson(latestUrl, {
    accept: 'application/ld+json',
    ttl: 10 * 60 * 1000
  });
  return {
    cwa,
    issuanceTime: product.issuanceTime || items[0].issuanceTime || null,
    issuingOffice: product.issuingOffice || cwa,
    text: product.productText || ''
  };
}

/* ============================================================================
 * NWS Point Forecast + Gridpoint Alpine Enrichment (Snow, Gusts, Sky Cover)
 * ========================================================================== */

function parseIsoDurationMs(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso);
  if (!m) return 0;
  const days = Number(m[1] || 0);
  const hours = Number(m[2] || 0);
  const mins = Number(m[3] || 0);
  const secs = Number(m[4] || 0);
  return (((days * 24 + hours) * 60 + mins) * 60 + secs) * 1000;
}

function parseValidTimeInterval(validTime) {
  const [startStr, durStr] = String(validTime).split('/');
  const start = Date.parse(startStr);
  const dur = durStr ? parseIsoDurationMs(durStr) : 3600 * 1000;
  if (!Number.isFinite(start)) return null;
  return { start, end: start + Math.max(dur, 1) };
}

function toInches(val, uom = '') {
  if (val == null || Number.isNaN(val)) return 0;
  if (uom.includes(':m') && !uom.includes(':mm') && !uom.includes(':cm')) return val * 39.3701;
  if (uom.includes(':cm')) return val / 2.54;
  if (uom.includes(':mm')) return val / 25.4;
  return val / 25.4;
}

function toMph(val, uom = '') {
  if (val == null || Number.isNaN(val)) return null;
  if (uom.includes('km_h-1')) return val * 0.621371;
  if (uom.includes('m_s-1')) return val * 2.23694;
  if (uom.includes('kt') || uom.includes('kn')) return val * 1.15078;
  return val;
}

/**
 * Aggregates NWS gridpoint time-series data into each 12-hour forecast period window.
 */
function enrichPeriodsWithGridData(periods, gridProps) {
  if (!gridProps) return periods;

  const snowSeries = gridProps.snowfallAmount;
  const qpfSeries = gridProps.quantitativePrecipitation;
  const gustSeries = gridProps.windGust;
  const skySeries = gridProps.skyCover;

  const sumAccumulation = (series, pStart, pEnd) => {
    if (!series || !Array.isArray(series.values)) return null;
    let total = 0;
    let matched = false;
    for (const item of series.values) {
      if (item.value == null) continue;
      const iv = parseValidTimeInterval(item.validTime);
      if (!iv) continue;
      const overlap = Math.min(iv.end, pEnd) - Math.max(iv.start, pStart);
      if (overlap > 0) {
        const fraction = overlap / (iv.end - iv.start);
        total += toInches(item.value, series.uom) * fraction;
        matched = true;
      }
    }
    return matched ? total : null;
  };

  const maxSpeedMph = (series, pStart, pEnd) => {
    if (!series || !Array.isArray(series.values)) return null;
    let maxVal = null;
    for (const item of series.values) {
      if (item.value == null) continue;
      const iv = parseValidTimeInterval(item.validTime);
      if (!iv) continue;
      const overlap = Math.min(iv.end, pEnd) - Math.max(iv.start, pStart);
      if (overlap > 0) {
        const mph = toMph(item.value, series.uom);
        if (mph != null && (maxVal == null || mph > maxVal)) {
          maxVal = mph;
        }
      }
    }
    return maxVal != null ? Math.round(maxVal) : null;
  };

  const avgPercent = (series, pStart, pEnd) => {
    if (!series || !Array.isArray(series.values)) return null;
    let weighted = 0;
    let weightSum = 0;
    for (const item of series.values) {
      if (item.value == null) continue;
      const iv = parseValidTimeInterval(item.validTime);
      if (!iv) continue;
      const overlap = Math.min(iv.end, pEnd) - Math.max(iv.start, pStart);
      if (overlap > 0) {
        weighted += item.value * overlap;
        weightSum += overlap;
      }
    }
    return weightSum > 0 ? Math.round(weighted / weightSum) : null;
  };

  return periods.map((p) => {
    const pStart = Date.parse(p.startTime);
    const pEnd = Date.parse(p.endTime);
    if (!Number.isFinite(pStart) || !Number.isFinite(pEnd)) return p;

    const snowIn = sumAccumulation(snowSeries, pStart, pEnd);
    const qpfIn = sumAccumulation(qpfSeries, pStart, pEnd);
    const windGustMph = maxSpeedMph(gustSeries, pStart, pEnd);
    const skyCoverPct = avgPercent(skySeries, pStart, pEnd);

    return {
      ...p,
      snowIn,
      qpfIn,
      windGustMph,
      skyCoverPct
    };
  });
}

/**
 * Fetches NWS Point Forecast data for any lat/lon in the US.
 * Hourly data is lazy-loaded via fetchHourlyForecast() only when requested.
 */
export async function fetchPointForecast(lat, lon) {
  const latStr = Number(lat).toFixed(4);
  const lonStr = Number(lon).toFixed(4);

  const pointMeta = await fetchJson(`${NWS_BASE}/points/${latStr},${lonStr}`, {
    ttl: 30 * 60 * 1000
  });
  const pProps = pointMeta.properties || {};

  if (!pProps.forecast) {
    throw new Error('No NWS point forecast is available for this location.');
  }

  const [forecastRes, gridRes, alertsRes] = await Promise.allSettled([
    fetchJson(pProps.forecast),
    pProps.forecastGridData ? fetchJson(pProps.forecastGridData) : Promise.resolve(null),
    fetchJson(`${NWS_BASE}/alerts/active?point=${latStr},${lonStr}`, { ttl: 3 * 60 * 1000 })
  ]);

  if (forecastRes.status !== 'fulfilled') {
    throw forecastRes.reason || new Error('Failed to load NWS point forecast.');
  }

  const forecastProps = forecastRes.value.properties || {};
  const gridProps = gridRes.status === 'fulfilled' && gridRes.value ? gridRes.value.properties || {} : null;
  const alerts =
    alertsRes.status === 'fulfilled'
      ? (alertsRes.value.features || []).map((f) => normalizeAlert(f.properties || {}))
      : [];

  // Elevation in meters -> feet (from forecast or gridpoint metadata)
  const elevObj = forecastProps.elevation || (gridProps && gridProps.elevation) || null;
  let elevationFt = null;
  if (elevObj && typeof elevObj.value === 'number') {
    elevationFt = Math.round(elevObj.value * 3.28084);
  }

  const relLoc = pProps.relativeLocation && pProps.relativeLocation.properties;
  const nearLabel = relLoc && relLoc.city ? `${relLoc.city}, ${relLoc.state || ''}`.trim() : null;

  const forecastZoneUrl = pProps.forecastZone || '';
  const nwsZoneId = forecastZoneUrl ? forecastZoneUrl.split('/').pop() : null;

  const periods = enrichPeriodsWithGridData(forecastProps.periods || [], gridProps);

  return {
    lat: Number(lat),
    lon: Number(lon),
    elevationFt,
    nearLabel,
    cwa: pProps.cwa || pProps.gridId || null,
    gridId: pProps.gridId || null,
    gridX: pProps.gridX ?? null,
    gridY: pProps.gridY ?? null,
    nwsZoneId,
    updated: forecastProps.updateTime || forecastProps.generatedAt || null,
    periods,
    hourlyUrl: pProps.forecastHourly || null,
    hourlyPeriods: null,
    alerts,
    nwsPointUrl: `https://forecast.weather.gov/MapClick.php?lat=${latStr}&lon=${lonStr}`,
    nwsGraphicalUrl: `https://forecast.weather.gov/MapClick.php?lat=${latStr}&lon=${lonStr}&FcstType=graphical`
  };
}

/**
 * Lazily fetches 48-hour NWS hourly forecast only when the user opens the Hourly tab.
 */
export async function fetchHourlyForecast(hourlyUrl) {
  if (!hourlyUrl) return [];
  const data = await fetchJson(hourlyUrl);
  const props = data.properties || {};
  return (props.periods || []).slice(0, 48);
}

/* ============================================================================
 * Search (Curated EWAIC Peaks/Passes + Zone IDs + Coordinates + Nominatim)
 * ========================================================================== */

export function parseCoordinateQuery(query) {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(query);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a >= 24 && a <= 50 && b >= -125 && b <= -66) {
    return { lat: a, lon: b };
  }
  return null;
}

export function searchLocalSuggestions(query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const matches = [];

  // Direct coordinate input
  const coords = parseCoordinateQuery(query);
  if (coords) {
    matches.push({
      type: 'point',
      name: `${coords.lat.toFixed(4)}°, ${coords.lon.toFixed(4)}°`,
      subtitle: 'Custom coordinates · Point Forecast',
      lat: coords.lat,
      lon: coords.lon
    });
  }

  // Matching EWAIC forecast zones
  for (const z of EWAIC_ZONES) {
    if (
      z.label.toLowerCase().includes(q) ||
      z.regionLabel.toLowerCase().includes(q)
    ) {
      matches.push({
        type: 'zone',
        zoneId: z.id,
        name: z.label,
        subtitle: `Forecast Zone · ${z.nwsOfficeName}`
      });
    }
  }

  // Matching curated Wyoming peaks, passes, trailheads & towns
  for (const loc of CURATED_LOCATIONS) {
    if (
      loc.name.toLowerCase().includes(q) ||
      loc.subtitle.toLowerCase().includes(q)
    ) {
      matches.push({
        type: 'point',
        name: loc.name,
        subtitle: loc.subtitle,
        lat: loc.lat,
        lon: loc.lon,
        zoneId: loc.zoneId
      });
    }
  }

  return matches.slice(0, 7);
}

const nominatimCache = new Map();
let lastNominatimRequestTs = 0;

/**
 * Explicit-submission-only Wyoming geocoder via OSM Nominatim.
 * Strictly honors OSM's usage policy (never called on keystrokes; cached & throttled >= 1.1s).
 */
export async function searchNominatimWyoming(query, signal) {
  const q = query.trim();
  if (q.length < 2) return [];

  const cacheKey = q.toLowerCase();
  if (nominatimCache.has(cacheKey)) {
    return nominatimCache.get(cacheKey);
  }

  const now = Date.now();
  const waitMs = Math.max(0, 1100 - (now - lastNominatimRequestTs));
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  lastNominatimRequestTs = Date.now();

  const params = new URLSearchParams({
    format: 'json',
    limit: '5',
    countrycodes: 'us',
    viewbox: '-111.1,45.05,-104.0,40.95',
    bounded: '1',
    q
  });

  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
    headers: { Accept: 'application/json' },
    signal
  });
  if (!res.ok) return [];
  const rows = await res.json();

  const results = rows.map((r) => {
    const parts = String(r.display_name || '').split(',').map((s) => s.trim());
    const name = parts[0] || q;
    const subtitle = parts.slice(1, 3).join(', ') || 'Wyoming';
    return {
      type: 'point',
      name,
      subtitle,
      lat: Number(r.lat),
      lon: Number(r.lon)
    };
  });

  nominatimCache.set(cacheKey, results);
  return results;
}
