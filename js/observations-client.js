/**
 * EWAIC Avalanche.org (NAC) Field Observations Client
 *
 * Attempts to fetch live EWYAIX observations directly from the NAC Public API
 * (5s timeout, no header spoofing). When running on an authorized origin (such
 * as ewyoavalanche.org), returns `{ mode: 'native', observations, byId, geojson }`.
 * When running on an unauthorized origin (HTTP 401/403 or CORS block), cleanly
 * degrades without throwing to `{ mode: 'embed', reason: 'origin_not_authorized', ... }`
 * with direct EWAIC portal links.
 */

import {
  AVALANCHE_CENTER_ID,
  OBSERVATIONS_API_URL,
  OBSERVATIONS_AVALANCHES_URL,
  OBSERVATIONS_DETAIL_API_URL,
  OBSERVATIONS_EMBED_URL,
  OBSERVATIONS_PERMALINK_BASE,
  OBSERVATIONS_SUBMIT_URL
} from './config.js';

const OBS_TIMEOUT_MS = 5000;
const CACHE_TTL_MS = 10 * 60 * 1000;

const _listCache = new Map();
const _listInFlight = new Map();
const _detailCache = new Map();
const _detailInFlight = new Map();

function emptyFeatureCollection() {
  return { type: 'FeatureCollection', features: [] };
}

function toHttpsUrl(url) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('http://')) return `https://${trimmed.slice(7)}`;
  return trimmed;
}

function formatIsoDateUtc(dateObj) {
  const y = dateObj.getUTCFullYear();
  const m = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function fetchWithTimeout(url, timeoutMs = OBS_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeObservation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = raw.id != null ? String(raw.id) : null;
  if (!id) return null;

  const loc = raw.location_point && typeof raw.location_point === 'object' ? raw.location_point : null;
  const rawLat = loc ? loc.lat : (raw.lat ?? raw.latitude);
  const rawLon = loc ? (loc.lng ?? loc.lon) : (raw.lng ?? raw.lon ?? raw.longitude);
  const lat = rawLat != null && Number.isFinite(Number(rawLat)) ? Number(rawLat) : null;
  const lon = rawLon != null && Number.isFinite(Number(rawLon)) ? Number(rawLon) : null;

  const inst = raw.instability && typeof raw.instability === 'object' ? raw.instability : {};
  const avalanchesList = Array.isArray(raw.avalanches) ? raw.avalanches : [];
  const avalanchesCount = Number.isFinite(Number(raw.avalanches_count))
    ? Number(raw.avalanches_count)
    : avalanchesList.length;

  const mediaList = Array.isArray(raw.media)
    ? raw.media
        .map((m) => {
          if (!m || typeof m !== 'object') return null;
          const u = m.url && typeof m.url === 'object'
            ? {
                large: toHttpsUrl(m.url.large),
                medium: toHttpsUrl(m.url.medium),
                original: toHttpsUrl(m.url.original),
                thumbnail: toHttpsUrl(m.url.thumbnail)
              }
            : toHttpsUrl(m.url);
          if (!u || (typeof u === 'object' && !u.large && !u.medium && !u.original && !u.thumbnail)) {
            return null;
          }
          return {
            id: m.id ?? null,
            type: m.type || 'image',
            caption: typeof m.caption === 'string' && m.caption.trim() ? m.caption.trim() : null,
            url: u
          };
        })
        .filter(Boolean)
    : [];

  return {
    id,
    observedAt: raw.start_date || raw.observed_at || raw.created_at || null,
    createdAt: raw.created_at || null,
    locationName: typeof raw.location_name === 'string' && raw.location_name.trim()
      ? raw.location_name.trim()
      : (raw.name || 'Backcountry Observation'),
    observerType: raw.observer_type || null,
    organization: raw.organization || null,
    zoneName: raw.zone_name || (raw.forecast_zone && raw.forecast_zone.name) || null,
    lat,
    lon,
    instability: {
      avalanches: Boolean(inst.avalanches || avalanchesCount > 0),
      cracking: Boolean(inst.cracking),
      collapsing: Boolean(inst.collapsing)
    },
    avalanchesCount,
    summary: typeof raw.observation_summary === 'string' && raw.observation_summary.trim()
      ? raw.observation_summary.trim()
      : (typeof raw.activity_summary === 'string' && raw.activity_summary.trim() ? raw.activity_summary.trim() : null),
    media: mediaList,
    permalink: `${OBSERVATIONS_PERMALINK_BASE}/${encodeURIComponent(id)}`
  };
}

function buildObservationsGeoJson(observations) {
  const features = [];
  for (const obs of observations) {
    if (!obs || !Number.isFinite(obs.lat) || !Number.isFinite(obs.lon)) continue;
    features.push({
      type: 'Feature',
      id: obs.id,
      geometry: {
        type: 'Point',
        coordinates: [obs.lon, obs.lat]
      },
      properties: {
        id: obs.id,
        observedAt: obs.observedAt,
        locationName: obs.locationName,
        observerType: obs.observerType || '',
        hasAvalanches: obs.instability.avalanches,
        avalanchesCount: obs.avalanchesCount,
        hasCracking: obs.instability.cracking,
        hasCollapsing: obs.instability.collapsing,
        permalink: obs.permalink
      }
    });
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Pure helper returning 3 clearly flagged synthetic demo observations
 * (one per EWAIC forecast zone) for the interactive sample preview when
 * live NAC API access is restricted on non-authorized origins.
 */
export function getDemoObservations() {
  const observations = [
    {
      id: 'demo-snowy-range',
      isDemo: true,
      observedAt: '2026-02-18T15:30:00-07:00',
      createdAt: '2026-02-18T15:30:00-07:00',
      locationName: 'Medicine Bow Peak — South Bowl (Sample)',
      observerType: 'Backcountry Skier',
      organization: 'Sample Preview',
      zoneName: 'Snowy Range',
      lat: 41.3512,
      lon: -106.3185,
      instability: { avalanches: false, cracking: true, collapsing: true },
      avalanchesCount: 0,
      summary:
        'Illustrative sample observation (not a live NAC report): Shooting cracks 15–20 ft on wind-loaded E/NE test slopes near 10,800 ft with one localized whumpf on a low-angle meadow transition.',
      media: [],
      permalink: null
    },
    {
      id: 'demo-big-horns',
      isDemo: true,
      observedAt: '2026-02-17T13:15:00-07:00',
      createdAt: '2026-02-17T13:15:00-07:00',
      locationName: 'Powder River Pass — West Aspect (Sample)',
      observerType: 'Snowmobiler',
      organization: 'Sample Preview',
      zoneName: 'Big Horns',
      lat: 44.1565,
      lon: -107.068,
      instability: { avalanches: true, cracking: true, collapsing: false },
      avalanchesCount: 1,
      summary:
        'Illustrative sample observation (not a live NAC report): Observed one recent D1.5 wind-slab release on a steep leeward rollover (~9,900 ft) following 25+ mph westerly ridge winds.',
      media: [],
      permalink: null
    },
    {
      id: 'demo-sierra-madre',
      isDemo: true,
      observedAt: '2026-02-16T11:45:00-07:00',
      createdAt: '2026-02-16T11:45:00-07:00',
      locationName: 'Battle Pass — North Glades (Sample)',
      observerType: 'Backcountry Skier',
      organization: 'Sample Preview',
      zoneName: 'Sierra Madre',
      lat: 41.1585,
      lon: -106.9255,
      instability: { avalanches: false, cracking: false, collapsing: true },
      avalanchesCount: 0,
      summary:
        'Illustrative sample observation (not a live NAC report): Settling and muffled collapsing in sheltered trees near 9,700 ft over basal facets; avoided steeper unsupported slopes.',
      media: [],
      permalink: null
    }
  ];

  const byId = Object.fromEntries(observations.map((o) => [o.id, o]));
  return {
    mode: 'demo',
    observations,
    byId,
    geojson: buildObservationsGeoJson(observations)
  };
}

function buildEmbedFallback(reason, days, httpStatus = null) {
  return {
    mode: 'embed',
    reason,
    httpStatus,
    days,
    observations: [],
    byId: {},
    geojson: emptyFeatureCollection(),
    embedUrl: OBSERVATIONS_EMBED_URL,
    avalanchesUrl: OBSERVATIONS_AVALANCHES_URL,
    submitUrl: OBSERVATIONS_SUBMIT_URL,
    fetchedAt: Date.now()
  };
}

function extractObservationsList(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  if (payload.data && Array.isArray(payload.data.getObservationList)) {
    return payload.data.getObservationList;
  }
  if (Array.isArray(payload.results)) return payload.results;
  if (Array.isArray(payload.observations)) return payload.observations;
  if (Array.isArray(payload.data)) return payload.data;
  return [];
}

/**
 * Fetch recent EWYAIX observations (auto-upgrading native vs embed fallback).
 * Never throws on 401/403/CORS — returns `{ mode: 'embed', reason: 'origin_not_authorized', ... }`.
 */
export async function fetchObservations({ days = 14, force = false } = {}) {
  const safeDays = Number.isFinite(Number(days)) && Number(days) > 0 ? Math.round(Number(days)) : 14;
  const cacheKey = String(safeDays);
  const now = Date.now();

  const cached = _listCache.get(cacheKey);
  if (!force && cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached;
  }
  if (!force && _listInFlight.has(cacheKey)) {
    return _listInFlight.get(cacheKey);
  }

  const run = (async () => {
    const end = new Date();
    const start = new Date(end.getTime() - safeDays * 24 * 60 * 60 * 1000);
    const qs = [
      `center_id[eq]=${encodeURIComponent(AVALANCHE_CENTER_ID.toLowerCase())}`,
      `start_date[gte]=${encodeURIComponent(formatIsoDateUtc(start))}`,
      `end_date[lte]=${encodeURIComponent(formatIsoDateUtc(end))}`
    ].join('&');
    const url = `${OBSERVATIONS_API_URL}?${qs}`;

    let result;
    try {
      const res = await fetchWithTimeout(url, OBS_TIMEOUT_MS);
      if (res.status === 401 || res.status === 403) {
        result = buildEmbedFallback('origin_not_authorized', safeDays, res.status);
      } else if (!res.ok) {
        result = buildEmbedFallback('http_error', safeDays, res.status);
      } else {
        const json = await res.json();
        const rawList = extractObservationsList(json);
        const observations = rawList.map(normalizeObservation).filter(Boolean);
        const byId = Object.fromEntries(observations.map((o) => [o.id, o]));
        result = {
          mode: 'native',
          reason: null,
          httpStatus: res.status,
          days: safeDays,
          observations,
          byId,
          geojson: buildObservationsGeoJson(observations),
          embedUrl: OBSERVATIONS_EMBED_URL,
          avalanchesUrl: OBSERVATIONS_AVALANCHES_URL,
          submitUrl: OBSERVATIONS_SUBMIT_URL,
          fetchedAt: Date.now()
        };
      }
    } catch (err) {
      const isAbort = err && err.name === 'AbortError';
      const reason = isAbort ? 'timeout' : 'origin_not_authorized';
      result = buildEmbedFallback(reason, safeDays, null);
    }

    _listCache.set(cacheKey, result);
    return result;
  })();

  _listInFlight.set(cacheKey, run);
  try {
    return await run;
  } finally {
    if (_listInFlight.get(cacheKey) === run) {
      _listInFlight.delete(cacheKey);
    }
  }
}

/**
 * Fetch a single observation detail in native mode (5s timeout, no header spoofing).
 * Returns `{ mode: 'native', observation }` on HTTP 200, or `{ mode: 'embed', ... }`
 * cleanly without throwing on 401/403/CORS.
 */
export async function fetchObservationDetail(id, { force = false } = {}) {
  const key = id != null ? String(id).trim() : '';
  if (!key) {
    return {
      mode: 'embed',
      reason: 'invalid_id',
      id: null,
      observation: null,
      permalink: OBSERVATIONS_EMBED_URL,
      fetchedAt: Date.now()
    };
  }

  const now = Date.now();
  const cached = _detailCache.get(key);
  if (!force && cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached;
  }
  if (!force && _detailInFlight.has(key)) {
    return _detailInFlight.get(key);
  }

  const permalink = `${OBSERVATIONS_PERMALINK_BASE}/${encodeURIComponent(key)}`;
  const url = `${OBSERVATIONS_DETAIL_API_URL}/${encodeURIComponent(key)}`;

  const run = (async () => {
    let result;
    try {
      const res = await fetchWithTimeout(url, OBS_TIMEOUT_MS);
      if (res.status === 401 || res.status === 403) {
        result = { mode: 'embed', reason: 'origin_not_authorized', httpStatus: res.status, id: key, observation: null, permalink, fetchedAt: Date.now() };
      } else if (!res.ok) {
        result = { mode: 'embed', reason: 'http_error', httpStatus: res.status, id: key, observation: null, permalink, fetchedAt: Date.now() };
      } else {
        const json = await res.json();
        const raw = (json && json.data && json.data.getObservation) || json;
        result = {
          mode: 'native',
          reason: null,
          httpStatus: res.status,
          id: key,
          observation: normalizeObservation(raw),
          raw,
          permalink,
          fetchedAt: Date.now()
        };
      }
    } catch (err) {
      const isAbort = err && err.name === 'AbortError';
      result = {
        mode: 'embed',
        reason: isAbort ? 'timeout' : 'origin_not_authorized',
        httpStatus: null,
        id: key,
        observation: null,
        permalink,
        fetchedAt: Date.now()
      };
    }
    _detailCache.set(key, result);
    return result;
  })();

  _detailInFlight.set(key, run);
  try {
    return await run;
  } finally {
    if (_detailInFlight.get(key) === run) {
      _detailInFlight.delete(key);
    }
  }
}
