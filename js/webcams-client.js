/**
 * EWAIC Mountain-Pass & Ski-Area Webcams Client + Directional FOV Geometry Builder
 *
 * Loads live refreshed WYDOT/ski-area webcams from GitHub Pages (with seamless
 * fallback to ./data/webcams.json) and generates MapLibre-ready GeoJSON layers
 * for camera markers, directional FOV wedge polygons, and FOV boundary rays.
 */

import { WEBCAMS_FALLBACK_URL, WEBCAMS_LIVE_URL } from './config.js';

const LIVE_TIMEOUT_MS = 5000;
const FALLBACK_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const EARTH_RADIUS_KM = 6371.0088;
const ARC_STEPS = 16;

let _cache = null;
let _inFlight = null;

async function fetchJsonWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function isValidCatalog(data) {
  return Boolean(data && Array.isArray(data.cameras) && data.cameras.length > 0);
}

function parseGeneratedAt(data) {
  if (!data || typeof data.generatedAt !== 'string') return NaN;
  const ts = Date.parse(data.generatedAt);
  return Number.isFinite(ts) ? ts : NaN;
}

function fillMissingViewUrls(primary, secondary) {
  if (!secondary || !Array.isArray(secondary.cameras)) return primary;
  const liveUrls = new Map();
  for (const cam of secondary.cameras) {
    if (!cam || !Array.isArray(cam.views)) continue;
    for (const v of cam.views) {
      if (v && v.id && v.url) liveUrls.set(v.id, v.url);
    }
  }
  if (liveUrls.size === 0) return primary;
  return {
    ...primary,
    cameras: primary.cameras.map((cam) => {
      if (!cam || !Array.isArray(cam.views)) return cam;
      let changed = false;
      const views = cam.views.map((v) => {
        if (v && !v.url && v.id && liveUrls.has(v.id)) {
          changed = true;
          return { ...v, url: liveUrls.get(v.id) };
        }
        return v;
      });
      return changed ? { ...cam, views } : cam;
    })
  };
}

/**
 * Fetch the EWAIC webcam catalog from live GitHub Pages (5s timeout) and the
 * bundled ./data/webcams.json in parallel. When both succeed, prefers whichever
 * has the newer generatedAt timestamp so stale Pages builds never mask newer
 * local calibrations or coverageRadiusKm geometry.
 */
export async function fetchWebcams({ force = false } = {}) {
  const now = Date.now();
  if (!force && _cache && now - _cache.fetchedAt < CACHE_TTL_MS) {
    return _cache;
  }
  if (!force && _inFlight) {
    return _inFlight;
  }

  const run = (async () => {
    const [liveRes, localRes] = await Promise.allSettled([
      fetchJsonWithTimeout(WEBCAMS_LIVE_URL, LIVE_TIMEOUT_MS),
      fetchJsonWithTimeout(WEBCAMS_FALLBACK_URL, FALLBACK_TIMEOUT_MS)
    ]);

    const live = liveRes.status === 'fulfilled' && isValidCatalog(liveRes.value)
      ? liveRes.value
      : null;
    const local = localRes.status === 'fulfilled' && isValidCatalog(localRes.value)
      ? localRes.value
      : null;

    let data = null;
    let isFallback = false;

    if (live && local) {
      const liveTs = parseGeneratedAt(live);
      const localTs = parseGeneratedAt(local);
      if (Number.isFinite(localTs) && (!Number.isFinite(liveTs) || localTs > liveTs)) {
        data = fillMissingViewUrls(local, live);
        isFallback = false;
      } else {
        data = live;
        isFallback = false;
      }
    } else if (live) {
      data = live;
      isFallback = false;
    } else if (local) {
      data = local;
      isFallback = true;
    } else {
      const err = (localRes.status === 'rejected' && localRes.reason)
        || (liveRes.status === 'rejected' && liveRes.reason)
        || new Error('Failed to load webcams.json from live and bundled sources');
      throw err;
    }

    const result = {
      cameras: Array.isArray(data && data.cameras) ? data.cameras : [],
      generatedAt: (data && data.generatedAt) || null,
      isFallback,
      fetchedAt: Date.now()
    };
    _cache = result;
    return result;
  })();

  _inFlight = run;
  try {
    return await run;
  } finally {
    if (_inFlight === run) _inFlight = null;
  }
}

/**
 * Spherical destination point from (lat, lon) given initial bearing (degrees
 * clockwise from true north) and distance (km). Returns GeoJSON [lon, lat].
 */
export function destPoint(lat, lon, bearingDeg, rangeKm) {
  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;
  const phi1 = lat * rad;
  const lam1 = lon * rad;
  const theta = bearingDeg * rad;
  const delta = rangeKm / EARTH_RADIUS_KM;

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const sinDelta = Math.sin(delta);
  const cosDelta = Math.cos(delta);

  const sinPhi2 = sinPhi1 * cosDelta + cosPhi1 * sinDelta * Math.cos(theta);
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
  const y = Math.sin(theta) * sinDelta * cosPhi1;
  const x = cosDelta - sinPhi1 * Math.sin(phi2);
  const lam2 = lam1 + Math.atan2(y, x);

  const outLon = (((lam2 * deg) + 540) % 360) - 180;
  const outLat = phi2 * deg;
  return [
    Math.round(outLon * 1e6) / 1e6,
    Math.round(outLat * 1e6) / 1e6
  ];
}

/**
 * Build MapLibre-ready GeoJSON FeatureCollections for camera points,
 * directional FOV wedge polygons, and FOV boundary rays + outer arc.
 */
export function buildWebcamGeoJson(cameras, selectedCamId = null, selectedViewId = null) {
  const pointFeatures = [];
  const polygonFeatures = [];
  const rayFeatures = [];

  const list = Array.isArray(cameras) ? cameras : [];

  for (const cam of list) {
    if (!cam || !Number.isFinite(cam.lat) || !Number.isFinite(cam.lon)) continue;
    const views = Array.isArray(cam.views) ? cam.views : [];
    const isSelectedCam = Boolean(selectedCamId && cam.id === selectedCamId);
    const origin = [cam.lon, cam.lat];

    pointFeatures.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: origin
      },
      properties: {
        camId: cam.id,
        name: cam.name,
        route: cam.route || '',
        provider: cam.provider || '',
        zoneId: cam.zoneId || '',
        elevationFt: Number.isFinite(cam.elevationFt) ? cam.elevationFt : null,
        viewCount: views.length,
        isSelectedCam
      }
    });

    const coverageKm = cam.coverageRadiusKm != null ? Number(cam.coverageRadiusKm) : NaN;
    if (Number.isFinite(coverageKm) && coverageKm > 0) {
      const circleSteps = 36;
      const circleRing = [];
      for (let i = 0; i < circleSteps; i++) {
        circleRing.push(destPoint(cam.lat, cam.lon, (i / circleSteps) * 360, coverageKm));
      }
      circleRing.push(circleRing[0]);

      const circleProps = {
        camId: cam.id,
        viewId: '',
        name: cam.name,
        label: 'Coverage Area',
        zoneId: cam.zoneId || '',
        coverageRadiusKm: coverageKm,
        isSelectedCam,
        isActiveView: isSelectedCam
      };

      polygonFeatures.push({
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [circleRing]
        },
        properties: circleProps
      });

      rayFeatures.push({
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: circleRing
        },
        properties: circleProps
      });
    }

    for (const view of views) {
      if (!view || view.bearingDeg == null || !Number.isFinite(Number(view.bearingDeg))) {
        continue;
      }
      const bearingDeg = Number(view.bearingDeg);
      const fovDeg = Number.isFinite(Number(view.fovDeg)) ? Number(view.fovDeg) : 55;
      const rangeKm = Number.isFinite(Number(view.rangeKm)) ? Number(view.rangeKm) : 4.5;
      const half = fovDeg / 2;
      const startBearing = bearingDeg - half;
      const endBearing = bearingDeg + half;

      const viewLat = view.lat != null && Number.isFinite(Number(view.lat)) ? Number(view.lat) : cam.lat;
      const viewLon = view.lon != null && Number.isFinite(Number(view.lon)) ? Number(view.lon) : cam.lon;
      const viewOrigin = [viewLon, viewLat];

      const arcPoints = [];
      for (let i = 0; i <= ARC_STEPS; i++) {
        const b = startBearing + (i / ARC_STEPS) * (endBearing - startBearing);
        arcPoints.push(destPoint(viewLat, viewLon, b, rangeKm));
      }

      const isActiveView = Boolean(
        isSelectedCam && selectedViewId && view.id === selectedViewId
      );

      const props = {
        camId: cam.id,
        viewId: view.id,
        name: cam.name,
        label: view.label,
        zoneId: cam.zoneId || '',
        bearingDeg,
        fovDeg,
        rangeKm,
        isSelectedCam,
        isActiveView
      };

      polygonFeatures.push({
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [[viewOrigin, ...arcPoints, viewOrigin]]
        },
        properties: props
      });

      rayFeatures.push({
        type: 'Feature',
        geometry: {
          type: 'MultiLineString',
          coordinates: [
            [viewOrigin, arcPoints[0]],
            [viewOrigin, arcPoints[arcPoints.length - 1]],
            arcPoints
          ]
        },
        properties: props
      });
    }
  }

  return {
    points: { type: 'FeatureCollection', features: pointFeatures },
    fovPolygons: { type: 'FeatureCollection', features: polygonFeatures },
    fovRays: { type: 'FeatureCollection', features: rayFeatures }
  };
}
