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

import {
  EWAIC_ZONES,
  ZONE_BY_ID,
  CURATED_LOCATIONS,
  WYOMING_BOUNDS,
  POINT_FORECAST_MAX_MILES
} from './config.js';

const NWS_BASE = 'https://api.weather.gov';
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CACHE_ENTRIES = 120;
const DEFAULT_TIMEOUT_MS = 12000;
const cache = new Map();
const inFlight = new Map();

function makeAbortError() {
  try {
    return new DOMException('The request was cancelled.', 'AbortError');
  } catch {
    const err = new Error('The request was cancelled.');
    err.name = 'AbortError';
    return err;
  }
}

function cacheSet(key, data) {
  cache.delete(key); // re-insert so Map order tracks recency of write
  cache.set(key, { ts: Date.now(), data });
  while (cache.size > MAX_CACHE_ENTRIES) {
    cache.delete(cache.keys().next().value); // evict oldest
  }
}

/**
 * Creates an AbortSignal that fires on caller abort OR timeout (Safari-safe;
 * does not rely on AbortSignal.any / AbortSignal.timeout). Always call cleanup().
 */
function createRequestSignal(callerSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return {
    signal: controller.signal,
    didTimeOut: () => timedOut,
    cleanup() {
      clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    }
  };
}

function normalizeFetchError(err, { timedOut, callerSignal, service = 'weather service' }) {
  if (callerSignal && callerSignal.aborted) return makeAbortError();
  if (timedOut) {
    const e = new Error(`The ${service} took too long to respond. Please try again.`);
    e.code = 'TIMEOUT';
    return e;
  }
  if (err && err.name === 'AbortError') return err;
  if (err && err.status) return err;
  const e = new Error(`Could not reach the ${service}. Check your connection and try again.`);
  e.code = 'NETWORK';
  return e;
}

/** Rejects only this caller when its signal aborts; the shared request keeps going. */
function raceWithSignal(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(makeAbortError());
      return;
    }
    const onAbort = () => reject(makeAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function startSharedRequest(key, url, accept, timeoutMs) {
  const p = (async () => {
    await null; // ensure inFlight.set() below happens before any cleanup in finally
    const req = createRequestSignal(null, timeoutMs);
    try {
      let res;
      try {
        res = await fetch(url, { headers: { Accept: accept }, signal: req.signal });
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
        cacheSet(key, data);
        return data;
      } catch (err) {
        throw normalizeFetchError(err, { timedOut: req.didTimeOut() });
      }
    } finally {
      req.cleanup();
      if (inFlight.get(key) === p) inFlight.delete(key);
    }
  })();
  inFlight.set(key, p);
  return p;
}

async function fetchJson(
  url,
  { accept = 'application/geo+json', ttl = CACHE_TTL_MS, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}
) {
  if (signal && signal.aborted) throw makeAbortError();

  const key = `${accept}|${url}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.ts < ttl) {
    return cached.data;
  }

  const shared = inFlight.get(key) || startSharedRequest(key, url, accept, timeoutMs);
  return raceWithSignal(shared, signal);
}

/* ============================================================================
 * Wyoming Boundary Guard (100-mile point-forecast radius)
 * ========================================================================== */

const EARTH_RADIUS_MILES = 3958.7613;

/**
 * Great-circle (haversine) distance in statute miles from (lat, lon) to the
 * nearest point of the Wyoming bounding box. 0 when inside; Infinity if invalid.
 */
export function distanceFromWyomingMiles(lat, lon) {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return Infinity;
  }
  const clampedLat = Math.min(Math.max(lat, WYOMING_BOUNDS.minLat), WYOMING_BOUNDS.maxLat);
  const clampedLon = Math.min(Math.max(lon, WYOMING_BOUNDS.minLon), WYOMING_BOUNDS.maxLon);
  if (lat === clampedLat && lon === clampedLon) return 0;

  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(clampedLat - lat);
  const dLon = toRad(clampedLon - lon);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat)) * Math.cos(toRad(clampedLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function isWithinWyomingRadius(lat, lon, maxMiles = POINT_FORECAST_MAX_MILES) {
  return distanceFromWyomingMiles(lat, lon) <= maxMiles;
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
 * Known zones (ZONE_BY_ID or caller-supplied zoneMeta from local zones.geojson)
 * skip the extra zone-metadata call: 2 NWS requests (forecast + alerts) instead of 3.
 */
export async function fetchZoneForecast(zoneId, { signal, zoneMeta } = {}) {
  const known = ZONE_BY_ID[zoneId] || null;
  const config = known || {
    id: zoneId,
    label: zoneMeta?.label || zoneId,
    shortLabel: zoneMeta?.shortLabel || zoneMeta?.label || zoneId,
    defaultCwa: zoneMeta?.cwa || 'CYS',
    nwsOfficeName: 'National Weather Service',
    nwsUrl: `https://forecast.weather.gov/MapClick.php?zoneid=${zoneId}`
  };
  const needMeta = !known && !zoneMeta;

  const [forecastRes, zoneMetaRes, alertsRes] = await Promise.allSettled([
    fetchJson(`${NWS_BASE}/zones/forecast/${zoneId}/forecast`, { signal }),
    needMeta
      ? fetchJson(`${NWS_BASE}/zones/forecast/${zoneId}`, { ttl: 30 * 60 * 1000, signal })
      : Promise.resolve(null),
    fetchJson(`${NWS_BASE}/alerts/active/zone/${zoneId}`, { ttl: 3 * 60 * 1000, signal })
  ]);

  let forecastData = null;
  if (forecastRes.status === 'fulfilled') {
    forecastData = forecastRes.value;
  } else {
    if (forecastRes.reason?.name === 'AbortError') throw forecastRes.reason;
    // Fallback to /zones/land/{zoneId}/forecast
    forecastData = await fetchJson(`${NWS_BASE}/zones/land/${zoneId}/forecast`, { signal });
  }

  const fProps = forecastData.properties || forecastData;
  const zProps =
    zoneMetaRes.status === 'fulfilled' && zoneMetaRes.value ? zoneMetaRes.value.properties || {} : {};
  const alerts =
    alertsRes.status === 'fulfilled'
      ? (alertsRes.value.features || []).map((f) => normalizeAlert(f.properties || {}))
      : [];

  const cwa =
    zoneMeta?.cwa || (Array.isArray(zProps.cwa) && zProps.cwa[0]) || config.defaultCwa;

  return {
    zoneId,
    config,
    officialName: zoneMeta?.officialName || zProps.name || config.label,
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
export async function fetchAreaForecastDiscussion(cwa, { signal } = {}) {
  const list = await fetchJson(`${NWS_BASE}/products/types/AFD/locations/${cwa}`, {
    accept: 'application/ld+json',
    ttl: 10 * 60 * 1000,
    signal
  });
  const items = list['@graph'] || [];
  if (!items.length) {
    throw new Error(`No recent Area Forecast Discussion available for ${cwa}.`);
  }
  const latestUrl = items[0]['@id'];
  const product = await fetchJson(latestUrl, {
    accept: 'application/ld+json',
    ttl: 10 * 60 * 1000,
    signal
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
 * Calls cb(item, overlapMs, interval) for each non-null series value whose
 * valid-time interval overlaps [pStart, pEnd]. Returns false if series is unusable.
 */
function forEachOverlappingValue(series, pStart, pEnd, cb) {
  if (!series || !Array.isArray(series.values)) return false;
  for (const item of series.values) {
    if (item.value == null) continue;
    const iv = parseValidTimeInterval(item.validTime);
    if (!iv) continue;
    const overlap = Math.min(iv.end, pEnd) - Math.max(iv.start, pStart);
    if (overlap > 0) cb(item, overlap, iv);
  }
  return true;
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
    let total = 0;
    let matched = false;
    const ok = forEachOverlappingValue(series, pStart, pEnd, (item, overlap, iv) => {
      total += toInches(item.value, series.uom) * (overlap / (iv.end - iv.start));
      matched = true;
    });
    return ok && matched ? total : null;
  };

  const maxSpeedMph = (series, pStart, pEnd) => {
    let maxVal = null;
    forEachOverlappingValue(series, pStart, pEnd, (item) => {
      const mph = toMph(item.value, series.uom);
      if (mph != null && (maxVal == null || mph > maxVal)) maxVal = mph;
    });
    return maxVal != null ? Math.round(maxVal) : null;
  };

  const avgPercent = (series, pStart, pEnd) => {
    let weighted = 0;
    let weightSum = 0;
    forEachOverlappingValue(series, pStart, pEnd, (item, overlap) => {
      weighted += item.value * overlap;
      weightSum += overlap;
    });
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
export async function fetchPointForecast(lat, lon, { signal } = {}) {
  const dist = distanceFromWyomingMiles(Number(lat), Number(lon));
  if (!Number.isFinite(dist) || dist > POINT_FORECAST_MAX_MILES) {
    const err = new Error(
      `Point forecasts are limited to Wyoming and within ${POINT_FORECAST_MAX_MILES} miles of the Wyoming border${
        Number.isFinite(dist) ? ` (~${Math.round(dist)} miles outside Wyoming)` : ''
      }.`
    );
    err.code = 'OUT_OF_RANGE';
    err.distanceMiles = Number.isFinite(dist) ? Math.round(dist) : null;
    throw err;
  }

  const latStr = Number(lat).toFixed(4);
  const lonStr = Number(lon).toFixed(4);

  const pointMeta = await fetchJson(`${NWS_BASE}/points/${latStr},${lonStr}`, {
    ttl: 30 * 60 * 1000,
    signal
  });
  const pProps = pointMeta.properties || {};

  if (!pProps.forecast) {
    throw new Error('No NWS point forecast is available for this location.');
  }

  const [forecastRes, gridRes, alertsRes] = await Promise.allSettled([
    fetchJson(pProps.forecast, { signal }),
    pProps.forecastGridData ? fetchJson(pProps.forecastGridData, { signal }) : Promise.resolve(null),
    fetchJson(`${NWS_BASE}/alerts/active?point=${latStr},${lonStr}`, { ttl: 3 * 60 * 1000, signal })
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
export async function fetchHourlyForecast(hourlyUrl, { signal } = {}) {
  if (!hourlyUrl) return [];
  const data = await fetchJson(hourlyUrl, { signal });
  const props = data.properties || {};
  return (props.periods || []).slice(0, 48);
}

/* ============================================================================
 * Search (Curated EWAIC Peaks/Passes + Zone IDs + Coordinates + Nominatim)
 * ========================================================================== */

export function parseCoordinateQuery(query) {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(String(query ?? ''));
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (a >= 24 && a <= 50 && b >= -125 && b <= -66) {
    return { lat: a, lon: b };
  }
  return null;
}

export function searchLocalSuggestions(query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return [];

  const matches = [];

  // Direct coordinate input
  const coords = parseCoordinateQuery(query);
  if (coords) {
    const inRange = isWithinWyomingRadius(coords.lat, coords.lon);
    matches.push({
      type: 'point',
      name: `${coords.lat.toFixed(4)}°, ${coords.lon.toFixed(4)}°`,
      subtitle: inRange
        ? 'Custom coordinates · Point Forecast'
        : `Outside ${POINT_FORECAST_MAX_MILES}-mile Wyoming forecast area`,
      lat: coords.lat,
      lon: coords.lon,
      ...(inRange ? {} : { outOfRange: true })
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

const NOMINATIM_CACHE_MAX = 50;
const NOMINATIM_TIMEOUT_MS = 10000;
const nominatimCache = new Map();
let nextNominatimSlotTs = 0;

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(makeAbortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Explicit-submission-only Wyoming geocoder via OSM Nominatim.
 * Strictly honors OSM's usage policy (never called on keystrokes; cached & throttled >= 1.1s).
 * Search is bounded to the ~100-mile Wyoming buffer and results are re-filtered
 * with isWithinWyomingRadius() so out-of-range places are never returned.
 */
export async function searchNominatimWyoming(query, signal) {
  const q = String(query ?? '').trim();
  if (q.length < 2) return [];

  const cacheKey = q.toLowerCase();
  if (nominatimCache.has(cacheKey)) {
    return nominatimCache.get(cacheKey);
  }
  if (signal && signal.aborted) throw makeAbortError();

  // Reserve the next throttle slot synchronously so concurrent calls queue up correctly
  const now = Date.now();
  const slot = Math.max(now, nextNominatimSlotTs);
  nextNominatimSlotTs = slot + 1100;
  if (slot > now) await abortableDelay(slot - now, signal);

  const params = new URLSearchParams({
    format: 'json',
    limit: '5',
    countrycodes: 'us',
    viewbox: '-113.1,46.5,-102.0,39.5',
    bounded: '1',
    q
  });

  const req = createRequestSignal(signal, NOMINATIM_TIMEOUT_MS);
  let rows;
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: req.signal
    });
    if (!res.ok) return [];
    rows = await res.json();
  } catch (err) {
    throw normalizeFetchError(err, {
      timedOut: req.didTimeOut(),
      callerSignal: signal,
      service: 'place search service'
    });
  } finally {
    req.cleanup();
  }

  const results = (Array.isArray(rows) ? rows : [])
    .map((r) => {
      const parts = String(r.display_name || '').split(',').map((s) => s.trim());
      return {
        type: 'point',
        name: parts[0] || q,
        subtitle: parts.slice(1, 3).join(', ') || 'Wyoming',
        lat: Number(r.lat),
        lon: Number(r.lon)
      };
    })
    .filter((r) => isWithinWyomingRadius(r.lat, r.lon));

  nominatimCache.set(cacheKey, results);
  while (nominatimCache.size > NOMINATIM_CACHE_MAX) {
    nominatimCache.delete(nominatimCache.keys().next().value);
  }
  return results;
}
