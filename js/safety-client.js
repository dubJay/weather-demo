/**
 * EWAIC Backcountry Safety Shelters & County Emergency / SAR Data Client
 *
 * Loads and caches the static WyoParks 2027 backcountry safety shelters
 * dataset and overlapping Wyoming county emergency jurisdiction polygons
 * (with Sheriff, 24/7 dispatch, Emergency Radio Channel 307, and SAR links).
 */

import {
  EMERGENCY_RADIO_CHANNEL,
  SAFETY_COUNTIES_URL,
  SAFETY_SHELTERS_URL
} from './config.js';

const FETCH_TIMEOUT_MS = 8000;

let _sheltersCache = null;
let _sheltersInFlight = null;
let _countiesCache = null;
let _countiesInFlight = null;

async function fetchJsonWithTimeout(url, timeoutMs = FETCH_TIMEOUT_MS) {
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

/**
 * Load and cache the 11 verified WyoParks backcountry safety shelters.
 * Returns `{ shelters, byId, geojson, source, sourceUrl, radioChannel }`.
 */
export async function loadSafetyShelters({ force = false } = {}) {
  if (!force && _sheltersCache) return _sheltersCache;
  if (!force && _sheltersInFlight) return _sheltersInFlight;

  const run = (async () => {
    const data = await fetchJsonWithTimeout(SAFETY_SHELTERS_URL);
    const rawList = Array.isArray(data && data.shelters) ? data.shelters : [];
    const radioChannel = (data && data.radioChannel) || EMERGENCY_RADIO_CHANNEL;

    const shelters = [];
    const byId = {};
    const features = [];

    for (const s of rawList) {
      if (!s || !s.id || !Number.isFinite(Number(s.lat)) || !Number.isFinite(Number(s.lon))) {
        continue;
      }
      const item = {
        id: String(s.id),
        name: String(s.name || s.id),
        zoneId: String(s.zoneId || ''),
        zoneName: String(s.zoneName || ''),
        county: String(s.county || ''),
        countyFips: String(s.countyFips || ''),
        lat: Number(s.lat),
        lon: Number(s.lon),
        trail: s.trail != null && String(s.trail).trim() !== '' ? String(s.trail) : null,
        sourcePdf: s.sourcePdf ? String(s.sourcePdf) : null,
        notes: s.notes ? String(s.notes) : null,
        radioChannel
      };
      shelters.push(item);
      byId[item.id] = item;
      features.push({
        type: 'Feature',
        id: item.id,
        geometry: {
          type: 'Point',
          coordinates: [item.lon, item.lat]
        },
        properties: {
          id: item.id,
          name: item.name,
          zoneId: item.zoneId,
          zoneName: item.zoneName,
          county: item.county,
          countyFips: item.countyFips,
          trail: item.trail || '',
          sourcePdf: item.sourcePdf || '',
          notes: item.notes || '',
          lat: item.lat,
          lon: item.lon,
          radioChannel
        }
      });
    }

    const result = {
      shelters,
      byId,
      geojson: { type: 'FeatureCollection', features },
      source: (data && data.source) || 'Wyoming State Parks 2027 Snowmobile GeoPDFs',
      sourceUrl: (data && data.sourceUrl) || 'https://wyoparks.wyo.gov/index.php/snowmobile/snowmobile-maps-trails',
      radioChannel
    };
    _sheltersCache = result;
    return result;
  })();

  _sheltersInFlight = run;
  try {
    return await run;
  } finally {
    if (_sheltersInFlight === run) _sheltersInFlight = null;
  }
}

/**
 * Load and cache the 6 overlapping Wyoming county emergency / SAR polygons.
 * Returns `{ geojson, labelGeojson, counties, byFips }`.
 */
export async function loadSafetyCounties({ force = false } = {}) {
  if (!force && _countiesCache) return _countiesCache;
  if (!force && _countiesInFlight) return _countiesInFlight;

  const run = (async () => {
    const raw = await fetchJsonWithTimeout(SAFETY_COUNTIES_URL);
    const rawFeatures = Array.isArray(raw && raw.features) ? raw.features : [];

    const features = [];
    const labelFeatures = [];
    const counties = [];
    const byFips = {};

    for (const feat of rawFeatures) {
      if (!feat || !feat.geometry || !feat.properties) continue;
      const p = feat.properties;
      const fips = String(p.fips || p.geoid || feat.id || '').trim();
      if (!fips) continue;

      const props = {
        ...p,
        geoid: fips,
        fips,
        countyName: String(p.countyName || fips),
        zones: Array.isArray(p.zones) ? p.zones.slice() : [],
        emergencyPhone: String(p.emergencyPhone || '911'),
        radioChannel: String(p.radioChannel || EMERGENCY_RADIO_CHANNEL),
        labelLat: Number.isFinite(Number(p.labelLat)) ? Number(p.labelLat) : null,
        labelLon: Number.isFinite(Number(p.labelLon)) ? Number(p.labelLon) : null
      };

      features.push({
        type: 'Feature',
        id: fips,
        geometry: feat.geometry,
        properties: props
      });

      counties.push(props);
      byFips[fips] = props;

      if (props.labelLat != null && props.labelLon != null) {
        labelFeatures.push({
          type: 'Feature',
          id: fips,
          geometry: {
            type: 'Point',
            coordinates: [props.labelLon, props.labelLat]
          },
          properties: {
            fips,
            geoid: fips,
            countyName: props.countyName,
            dispatchPhone: props.dispatchPhone || '',
            radioChannel: props.radioChannel
          }
        });
      }
    }

    counties.sort((a, b) => a.countyName.localeCompare(b.countyName));

    const result = {
      geojson: { type: 'FeatureCollection', features },
      labelGeojson: { type: 'FeatureCollection', features: labelFeatures },
      counties,
      byFips
    };
    _countiesCache = result;
    return result;
  })();

  _countiesInFlight = run;
  try {
    return await run;
  } finally {
    if (_countiesInFlight === run) _countiesInFlight = null;
  }
}

/**
 * Filter counties overlapping a given EWAIC zoneId (or all when 'all'/empty).
 */
export function getCountiesForZone(counties, zoneId) {
  const list = Array.isArray(counties) ? counties : [];
  if (!zoneId || zoneId === 'all') return list.slice();
  const target = String(zoneId).trim().toLowerCase();
  return list.filter((c) => Array.isArray(c && c.zones) && c.zones.includes(target));
}

/**
 * Filter safety shelters in a given EWAIC zoneId (or all when 'all'/empty).
 */
export function getSheltersForZone(shelters, zoneId) {
  const list = Array.isArray(shelters) ? shelters : [];
  if (!zoneId || zoneId === 'all') return list.slice();
  const target = String(zoneId).trim().toLowerCase();
  return list.filter((s) => s && String(s.zoneId || '').toLowerCase() === target);
}
