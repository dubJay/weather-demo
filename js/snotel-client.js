/**
 * NRCS AWDB SNOTEL Telemetry Client
 *
 * Loads the curated 32-station EWAIC SNOTEL catalog, tries the pre-built
 * GitHub Pages snotel.json bundle first (5s timeout, < 12h freshness) for
 * instant snapshots + 7-day daily history, and seamlessly falls back to the
 * public USDA NRCS AWDB REST API v1 when live bundle data is unavailable/stale.
 */

import { SNOTEL_API_BASE, SNOTEL_LIVE_URL, SNOTEL_STATIONS_URL } from './config.js';

const FETCH_TIMEOUT_MS = 10000;
const LIVE_BUNDLE_TIMEOUT_MS = 5000;
const CACHE_TTL_MS = 15 * 60 * 1000;
const LIVE_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const BATCH_SIZE = 16;
const DAILY_ELEMENTS = 'SNWD,WTEQ,TOBS,TMAX,TMIN,TAVG,PREC';
const HOURLY_ELEMENTS = 'SNWD,WTEQ,TOBS,PREC';

let _catalogCache = null;
let _catalogInFlight = null;

let _liveBundleCache = null;
let _liveBundleInFlight = null;

let _snapshotsCache = null;
let _snapshotsInFlight = null;

const _detailCache = new Map();
const _detailInFlight = new Map();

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

function round1(v) {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : null;
}

function computeTavg(tmin, tavg, tmax) {
  if (Number.isFinite(tavg)) return round1(tavg);
  if (Number.isFinite(tmin) && Number.isFinite(tmax)) return round1((tmin + tmax) / 2);
  return null;
}

function extractValidValues(series) {
  if (!series || !Array.isArray(series.values)) return [];
  const out = [];
  for (const pt of series.values) {
    if (!pt || pt.value == null) continue;
    const num = Number(pt.value);
    if (!Number.isFinite(num)) continue;
    out.push({ date: String(pt.date || ''), value: num });
  }
  return out;
}

function indexElements(stationRecord) {
  const map = {};
  const data = Array.isArray(stationRecord && stationRecord.data) ? stationRecord.data : [];
  for (const series of data) {
    const code = series && series.stationElement && series.stationElement.elementCode;
    if (!code) continue;
    const key = String(code).toUpperCase();
    // Prefer ordinal 1 if multiple sensors exist for the same element
    const ord = Number(series.stationElement.ordinal || 1);
    if (!map[key] || ord < map[key].ordinal) {
      map[key] = { ordinal: ord, values: extractValidValues(series) };
    }
  }
  return map;
}

function buildDailyRows(dailyElems, maxDays = 7) {
  const byDate = new Map();
  const attach = (code, prop) => {
    const vals = dailyElems[code] ? dailyElems[code].values : [];
    for (const pt of vals) {
      if (!byDate.has(pt.date)) {
        byDate.set(pt.date, {
          date: pt.date,
          snowDepthIn: null,
          sweIn: null,
          tempF: null,
          tmin: null,
          tavg: null,
          tmax: null,
          precipWyIn: null
        });
      }
      byDate.get(pt.date)[prop] = round1(pt.value);
    }
  };
  attach('SNWD', 'snowDepthIn');
  attach('WTEQ', 'sweIn');
  attach('TOBS', 'tempF');
  attach('TMIN', 'tmin');
  attach('TAVG', 'tavg');
  attach('TMAX', 'tmax');
  attach('PREC', 'precipWyIn');

  const rows = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  for (const row of rows) {
    row.tavg = computeTavg(row.tmin, row.tavg, row.tmax);
  }
  return maxDays ? rows.slice(-maxDays) : rows;
}

function latestTempStats(dailyRows) {
  for (let i = dailyRows.length - 1; i >= 0; i--) {
    const row = dailyRows[i];
    if (row.tmin != null || row.tavg != null || row.tmax != null) {
      return {
        tempMinF: row.tmin,
        tempAvgF: computeTavg(row.tmin, row.tavg, row.tmax),
        tempMaxF: row.tmax,
        tempStatsDate: row.date || null
      };
    }
  }
  return { tempMinF: null, tempAvgF: null, tempMaxF: null, tempStatsDate: null };
}

function normalizeLatest(rawLatest, dailyRows = [], observedAt = null) {
  const base = rawLatest && typeof rawLatest === 'object' ? rawLatest : {};
  const tempStats = latestTempStats(Array.isArray(dailyRows) ? dailyRows : []);
  const fallbackAt = observedAt || base.date || null;
  const tempMinF = base.tempMinF != null ? base.tempMinF : tempStats.tempMinF;
  const tempAvgF = base.tempAvgF != null ? base.tempAvgF : tempStats.tempAvgF;
  const tempMaxF = base.tempMaxF != null ? base.tempMaxF : tempStats.tempMaxF;
  const hasTempStats = tempMinF != null || tempAvgF != null || tempMaxF != null;

  return {
    ...base,
    snowDepthAt: base.snowDepthAt || (base.snowDepthIn != null ? fallbackAt : null),
    sweAt: base.sweAt || (base.sweIn != null ? fallbackAt : null),
    tempAt: base.tempAt || (base.tempF != null ? fallbackAt : null),
    tempMinF,
    tempAvgF,
    tempMaxF,
    tempStatsDate: base.tempStatsDate || tempStats.tempStatsDate || (hasTempStats ? (base.date || null) : null),
    precipAt: base.precipAt || (base.precipWyIn != null ? fallbackAt : null)
  };
}

function parseSnapshotFromRecord(stationRecord) {
  const elems = indexElements(stationRecord);
  const dailyRows = buildDailyRows(elems, null);
  const tempStats = latestTempStats(dailyRows);

  const latestOf = (code) => {
    const vals = elems[code] ? elems[code].values : [];
    return vals.length ? vals[vals.length - 1] : null;
  };
  const deltaOf = (code) => {
    const vals = elems[code] ? elems[code].values : [];
    if (vals.length < 2) return null;
    return round1(vals[vals.length - 1].value - vals[vals.length - 2].value);
  };

  const snwd = latestOf('SNWD');
  const wteq = latestOf('WTEQ');
  const tobs = latestOf('TOBS');
  const prec = latestOf('PREC');

  const dates = [snwd, wteq, tobs, prec]
    .map((x) => (x && x.date ? x.date : null))
    .filter(Boolean)
    .sort();

  return {
    snowDepthIn: snwd ? round1(snwd.value) : null,
    snowDepth24hDelta: deltaOf('SNWD'),
    snowDepthAt: snwd && snwd.date ? snwd.date : null,
    sweIn: wteq ? round1(wteq.value) : null,
    swe24hDelta: deltaOf('WTEQ'),
    sweAt: wteq && wteq.date ? wteq.date : null,
    tempF: tobs ? round1(tobs.value) : null,
    tempAt: tobs && tobs.date ? tobs.date : null,
    tempMinF: tempStats.tempMinF,
    tempAvgF: tempStats.tempAvgF,
    tempMaxF: tempStats.tempMaxF,
    tempStatsDate: tempStats.tempStatsDate,
    precipWyIn: prec ? round1(prec.value) : null,
    precipAt: prec && prec.date ? prec.date : null,
    date: dates.length ? dates[dates.length - 1] : null
  };
}

/**
 * Load the pre-built GitHub Pages snotel.json bundle (5s timeout, 15-min cache).
 * Returns the parsed bundle if HTTP 200 and < 12h old; otherwise null.
 */
async function loadLiveSnotelBundle({ force = false } = {}) {
  const now = Date.now();
  if (!force && _liveBundleCache && now - _liveBundleCache.fetchedAt < CACHE_TTL_MS) {
    return _liveBundleCache.bundle;
  }
  if (!force && _liveBundleInFlight) {
    return _liveBundleInFlight;
  }

  const run = (async () => {
    try {
      const data = await fetchJsonWithTimeout(SNOTEL_LIVE_URL, LIVE_BUNDLE_TIMEOUT_MS);
      const genMs = data && data.generatedAt ? Date.parse(data.generatedAt) : NaN;
      const isFresh = Number.isFinite(genMs) && (Date.now() - genMs) < LIVE_MAX_AGE_MS;
      const hasStations = data && data.stations && typeof data.stations === 'object' && Object.keys(data.stations).length > 0;
      const bundle = isFresh && hasStations ? data : null;
      _liveBundleCache = { bundle, fetchedAt: Date.now() };
      return bundle;
    } catch (_) {
      _liveBundleCache = { bundle: null, fetchedAt: Date.now() };
      return null;
    }
  })();

  _liveBundleInFlight = run;
  try {
    return await run;
  } finally {
    if (_liveBundleInFlight === run) _liveBundleInFlight = null;
  }
}

/**
 * Fetch the local 32-station EWAIC SNOTEL catalog.
 */
export async function fetchSnotelCatalog({ force = false } = {}) {
  const now = Date.now();
  if (!force && _catalogCache && now - _catalogCache.fetchedAt < CACHE_TTL_MS) {
    return _catalogCache.stations;
  }
  if (!force && _catalogInFlight) {
    return _catalogInFlight;
  }

  const run = (async () => {
    const data = await fetchJsonWithTimeout(SNOTEL_STATIONS_URL);
    const stations = Array.isArray(data) ? data : [];
    _catalogCache = { stations, fetchedAt: Date.now() };
    return stations;
  })();

  _catalogInFlight = run;
  try {
    return await run;
  } finally {
    if (_catalogInFlight === run) _catalogInFlight = null;
  }
}

/**
 * Fetch batched 3-day DAILY snapshots (SNWD, WTEQ, TOBS, TMAX, TMIN, TAVG, PREC)
 * for the given SNOTEL stations. Serves instantly from GitHub Pages snotel.json
 * when fresh (< 12h), otherwise falls back seamlessly to live NRCS AWDB REST API.
 */
export async function fetchSnotelSnapshots(stations, { force = false } = {}) {
  const list = Array.isArray(stations) && stations.length
    ? stations
    : await fetchSnotelCatalog();

  const triplets = list
    .map((s) => (typeof s === 'string' ? s : s && s.triplet))
    .filter(Boolean);

  if (!triplets.length) return {};

  const cacheKey = triplets.slice().sort().join(',');
  const now = Date.now();
  if (
    !force &&
    _snapshotsCache &&
    _snapshotsCache.key === cacheKey &&
    now - _snapshotsCache.fetchedAt < CACHE_TTL_MS
  ) {
    return _snapshotsCache.data;
  }
  if (!force && _snapshotsInFlight && _snapshotsInFlight.key === cacheKey) {
    return _snapshotsInFlight.promise;
  }

  const run = (async () => {
    const bundle = await loadLiveSnotelBundle({ force });
    if (bundle && bundle.stations) {
      const fromBundle = {};
      let matched = 0;
      for (const t of triplets) {
        const entry = bundle.stations[t];
        if (entry && entry.latest) {
          const daily = Array.isArray(entry.daily) ? entry.daily : [];
          fromBundle[t] = normalizeLatest(entry.latest, daily, entry.observedAt || null);
          matched += 1;
        }
      }
      if (matched > 0) {
        _snapshotsCache = { key: cacheKey, data: fromBundle, fetchedAt: Date.now() };
        return fromBundle;
      }
    }

    const chunks = [];
    for (let i = 0; i < triplets.length; i += BATCH_SIZE) {
      chunks.push(triplets.slice(i, i + BATCH_SIZE));
    }

    const batchResults = await Promise.all(
      chunks.map((chunk) => {
        const params = new URLSearchParams({
          stationTriplets: chunk.join(','),
          elements: DAILY_ELEMENTS,
          duration: 'DAILY',
          beginDate: '-3',
          endDate: '0'
        });
        return fetchJsonWithTimeout(`${SNOTEL_API_BASE}/data?${params.toString()}`).catch(() => []);
      })
    );

    const out = {};
    for (const batch of batchResults) {
      if (!Array.isArray(batch)) continue;
      for (const rec of batch) {
        if (rec && rec.stationTriplet) {
          out[rec.stationTriplet] = parseSnapshotFromRecord(rec);
        }
      }
    }

    _snapshotsCache = { key: cacheKey, data: out, fetchedAt: Date.now() };
    return out;
  })();

  _snapshotsInFlight = { key: cacheKey, promise: run };
  try {
    return await run;
  } finally {
    if (_snapshotsInFlight && _snapshotsInFlight.promise === run) {
      _snapshotsInFlight = null;
    }
  }
}

/**
 * Fetch detailed 7-day DAILY + 24h HOURLY telemetry for a single SNOTEL station.
 * Serves instantly from GitHub Pages snotel.json when fresh (< 12h), otherwise
 * falls back seamlessly to live NRCS AWDB REST API.
 * Returns { triplet, latest, daily, observedAt, nrcsUrl }.
 */
export async function fetchSnotelStationDetail(triplet, { force = false } = {}) {
  const key = String(triplet || '').trim();
  if (!key) throw new Error('SNOTEL triplet is required');

  const now = Date.now();
  const cached = _detailCache.get(key);
  if (!force && cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.detail;
  }
  if (!force && _detailInFlight.has(key)) {
    return _detailInFlight.get(key);
  }

  const run = (async () => {
    const bundle = await loadLiveSnotelBundle({ force });
    if (bundle && bundle.stations && bundle.stations[key]) {
      const entry = bundle.stations[key];
      const siteNum = key.split(':')[0];
      const daily = Array.isArray(entry.daily)
        ? entry.daily.map((r) => ({
            ...r,
            tavg: computeTavg(r.tmin, r.tavg, r.tmax)
          }))
        : [];
      const latest = normalizeLatest(entry.latest, daily, entry.observedAt || null);
      const detail = {
        triplet: key,
        latest,
        daily,
        observedAt: entry.observedAt || latest.date || null,
        nrcsUrl: entry.nrcsUrl || `https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=${encodeURIComponent(siteNum)}`
      };
      _detailCache.set(key, { detail, fetchedAt: Date.now() });
      return detail;
    }

    const dailyParams = new URLSearchParams({
      stationTriplets: key,
      elements: DAILY_ELEMENTS,
      duration: 'DAILY',
      beginDate: '-7',
      endDate: '0'
    });
    const hourlyParams = new URLSearchParams({
      stationTriplets: key,
      elements: HOURLY_ELEMENTS,
      duration: 'HOURLY',
      beginDate: '-1',
      endDate: '0'
    });

    const [dailyResp, hourlyResp] = await Promise.all([
      fetchJsonWithTimeout(`${SNOTEL_API_BASE}/data?${dailyParams.toString()}`).catch(() => []),
      fetchJsonWithTimeout(`${SNOTEL_API_BASE}/data?${hourlyParams.toString()}`).catch(() => [])
    ]);

    const dailyRec = Array.isArray(dailyResp) ? dailyResp[0] : null;
    const hourlyRec = Array.isArray(hourlyResp) ? hourlyResp[0] : null;

    const dailyElems = indexElements(dailyRec);
    const hourlyElems = indexElements(hourlyRec);
    const dailySnap = parseSnapshotFromRecord(dailyRec);
    const daily = buildDailyRows(dailyElems, 7);
    const tempStats = latestTempStats(daily);

    // Prefer freshest HOURLY reading when available, falling back to DAILY
    const latestHourly = (code) => {
      const vals = hourlyElems[code] ? hourlyElems[code].values : [];
      return vals.length ? vals[vals.length - 1] : null;
    };
    const hourlyDelta24 = (code) => {
      const vals = hourlyElems[code] ? hourlyElems[code].values : [];
      if (vals.length < 2) return null;
      return round1(vals[vals.length - 1].value - vals[0].value);
    };

    const hSnwd = latestHourly('SNWD');
    const hWteq = latestHourly('WTEQ');
    const hTobs = latestHourly('TOBS');
    const hPrec = latestHourly('PREC');

    const hourlyDates = [hSnwd, hWteq, hTobs, hPrec]
      .map((x) => (x && x.date ? x.date : null))
      .filter(Boolean)
      .sort();

    const latest = {
      snowDepthIn: hSnwd ? round1(hSnwd.value) : dailySnap.snowDepthIn,
      snowDepth24hDelta: hourlyDelta24('SNWD') ?? dailySnap.snowDepth24hDelta,
      snowDepthAt: (hSnwd && hSnwd.date) || dailySnap.snowDepthAt || null,
      sweIn: hWteq ? round1(hWteq.value) : dailySnap.sweIn,
      swe24hDelta: hourlyDelta24('WTEQ') ?? dailySnap.swe24hDelta,
      sweAt: (hWteq && hWteq.date) || dailySnap.sweAt || null,
      tempF: hTobs ? round1(hTobs.value) : dailySnap.tempF,
      tempAt: (hTobs && hTobs.date) || dailySnap.tempAt || null,
      tempMinF: tempStats.tempMinF,
      tempAvgF: tempStats.tempAvgF,
      tempMaxF: tempStats.tempMaxF,
      tempStatsDate: tempStats.tempStatsDate,
      precipWyIn: hPrec ? round1(hPrec.value) : dailySnap.precipWyIn,
      precipAt: (hPrec && hPrec.date) || dailySnap.precipAt || null,
      date: dailySnap.date
    };

    const observedAt = hourlyDates.length
      ? hourlyDates[hourlyDates.length - 1]
      : dailySnap.date;

    const siteNum = key.split(':')[0];
    const detail = {
      triplet: key,
      latest,
      daily,
      observedAt,
      nrcsUrl: `https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=${encodeURIComponent(siteNum)}`
    };

    _detailCache.set(key, { detail, fetchedAt: Date.now() });
    return detail;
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
