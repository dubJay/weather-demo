/**
 * EWAIC Unified Portal URL State & Deep-Link Router
 *
 * Zero-dependency ES module that encodes/decodes compact canonical query
 * parameters for both Map views and Site Content pages, while preserving full
 * backward compatibility with legacy query params (?avalanche=1, ?zone=..., etc.).
 */

export const VALID_PAGES = [
  '',
  'education/learn',
  'education/avalanche-awareness-classes',
  'education/courses-by-external-providers',
  'about/about-us',
  'about/who-we-are',
  'support/donate',
  'support/community-partnership'
];

const VALID_PAGE_SET = new Set(VALID_PAGES);

export const PAGE_META = {
  '': {
    title: 'Eastern Wyoming Avalanche Information Center — Forecasts, Weather & Backcountry Map',
    description: 'Live avalanche forecasts, field observations, SNOTEL snowpack telemetry, mountain-pass webcams, HRRR weather loops, and NWS mountain forecasts for Eastern Wyoming.',
    navGroup: 'map'
  },
  'education/learn': {
    title: 'Are You Ready? — Education | EWAIC',
    description: 'Avalanche safety resources, rescue training flyers, and backcountry preparation from EWAIC.',
    navGroup: 'education'
  },
  'education/avalanche-awareness-classes': {
    title: 'Avalanche Awareness Classes | EWAIC',
    description: 'Community avalanche awareness classes and companion rescue events hosted by EWAIC.',
    navGroup: 'education'
  },
  'education/courses-by-external-providers': {
    title: 'Find a Course — External Providers | EWAIC',
    description: 'American Avalanche Association approved Level 1, Level 2, and Rescue courses in Wyoming, Idaho, and Colorado.',
    navGroup: 'education'
  },
  'about/about-us': {
    title: 'About Us | EWAIC',
    description: 'The origin story, nonprofit mission, and community-powered avalanche forecasting of the Eastern Wyoming Avalanche Information Center.',
    navGroup: 'about'
  },
  'about/who-we-are': {
    title: 'Who We Are | EWAIC',
    description: 'Meet the forecasters, volunteer observers, and board members of the Eastern Wyoming Avalanche Information Center.',
    navGroup: 'about'
  },
  'support/donate': {
    title: 'Donate & Memberships | EWAIC',
    description: 'Support the Eastern Wyoming Avalanche Information Center (501(c)(3), EIN 39-4237512) with a membership or tax-deductible donation.',
    navGroup: 'support'
  },
  'support/community-partnership': {
    title: 'Community Partnership | EWAIC',
    description: 'Partner with the Eastern Wyoming Avalanche Information Center as a business or community sponsor.',
    navGroup: 'support'
  }
};

export const ZONE_TO_SHORT = {
  'big-horns': 'bh',
  'snowy-range': 'sr',
  'sierra-madre': 'sm'
};

export const SHORT_TO_ZONE = Object.fromEntries(
  Object.entries(ZONE_TO_SHORT).map(([k, v]) => [v, k])
);

export const FEATURE_TO_SHORT = {
  avalanche: 'af',
  observations: 'ob',
  snotel: 'st',
  webcams: 'wc',
  loops: 'lp',
  point: 'pt',
  zone: 'zn',
  shelters: 'sh',
  emergency: 'em'
};

export const SHORT_TO_FEATURE = Object.fromEntries(
  Object.entries(FEATURE_TO_SHORT).map(([k, v]) => [v, k])
);

export const TAB_TO_SHORT = {
  avalanche: 'af',
  observations: 'ob',
  snotel: 'st',
  webcams: 'wc',
  point: 'pt',
  zone: 'zn',
  shelters: 'sh',
  emergency: 'em'
};

export const SHORT_TO_TAB = Object.fromEntries(
  Object.entries(TAB_TO_SHORT).map(([k, v]) => [v, k])
);

const VALID_NWS_ZONES = new Set(['WYZ008', 'WYZ009', 'WYZ198', 'WYZ114', 'WYZ112']);
const VALID_OBS_VIEWS = new Set(['observations', 'avalanches']);
const VALID_SNOTEL_LABELS = new Set(['depth', 'swe', 'temp', 'delta', 'name', 'none']);

function isTruthyFlag(val) {
  if (val == null) return false;
  const s = String(val).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

function parseQueryString(search) {
  const map = new Map();
  if (typeof search !== 'string' || !search) return map;
  const raw = search.startsWith('?') ? search.slice(1) : search;
  if (!raw) return map;
  for (const part of raw.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    let k, v;
    try {
      k = eq >= 0 ? decodeURIComponent(part.slice(0, eq).replace(/\+/g, ' ')) : decodeURIComponent(part.replace(/\+/g, ' '));
      v = eq >= 0 ? decodeURIComponent(part.slice(eq + 1).replace(/\+/g, ' ')) : '';
    } catch (_) {
      continue;
    }
    if (k) map.set(k, v);
  }
  return map;
}

function normalizePage(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/^\/+|\/+$/g, '').toLowerCase();
  return VALID_PAGE_SET.has(cleaned) ? cleaned : '';
}

function normalizeZone(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (SHORT_TO_ZONE[s]) return SHORT_TO_ZONE[s];
  if (ZONE_TO_SHORT[s]) return s;
  return null;
}

function parseLatLonPair(raw) {
  if (typeof raw !== 'string' || !raw.includes(',')) return null;
  const parts = raw.split(',');
  if (parts.length < 2) return null;
  const lat = Number(parts[0]);
  const lon = Number(parts[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

function parseCamera(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  const parts = raw.split(',');
  if (parts.length < 3) return null;
  const lat = Number(parts[0]);
  const lon = Number(parts[1]);
  const zoom = Number(parts[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(zoom)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180 || zoom < 1 || zoom > 22) return null;
  const cam = { lat, lon, zoom };
  if (parts.length >= 4 && parts[3] !== '') {
    const pitch = Number(parts[3]);
    if (Number.isFinite(pitch) && pitch >= 0 && pitch <= 85) cam.pitch = pitch;
  }
  if (parts.length >= 5 && parts[4] !== '') {
    const bearing = Number(parts[4]);
    if (Number.isFinite(bearing) && bearing >= -360 && bearing <= 360) cam.bearing = bearing;
  }
  return cam;
}

/**
 * Parse compact and legacy URL query parameters into a normalized state object.
 * Never throws on malformed inputs.
 */
export function parseUrlState(search = (typeof window !== 'undefined' && window.location ? window.location.search : '')) {
  const params = parseQueryString(search);

  const page = normalizePage(params.get('p') || params.get('page') || '');
  const embed = isTruthyFlag(params.get('embed'));

  // Zone (compact `z` or legacy `zone`, plus legacy NWS zone IDs like WYZ114)
  let zone = normalizeZone(params.get('z') || params.get('zone') || '');
  let nwsZoneId = null;
  const rawNw = (params.get('nw') || '').trim().toUpperCase();
  if (VALID_NWS_ZONES.has(rawNw)) {
    nwsZoneId = rawNw;
  } else {
    const legacyZoneUpper = (params.get('zone') || '').trim().toUpperCase();
    if (VALID_NWS_ZONES.has(legacyZoneUpper)) {
      nwsZoneId = legacyZoneUpper;
    }
  }

  // Features (compact `f=af,st,wc` + legacy flags)
  const featureSet = new Set();
  const rawF = params.get('f');
  if (rawF) {
    for (const token of rawF.split(',')) {
      const t = token.trim().toLowerCase();
      if (SHORT_TO_FEATURE[t]) featureSet.add(SHORT_TO_FEATURE[t]);
      else if (FEATURE_TO_SHORT[t]) featureSet.add(t);
    }
  }
  if (isTruthyFlag(params.get('avalanche')) || isTruthyFlag(params.get('forecast'))) featureSet.add('avalanche');
  if (isTruthyFlag(params.get('observations'))) featureSet.add('observations');
  if (isTruthyFlag(params.get('snotel'))) featureSet.add('snotel');
  if (isTruthyFlag(params.get('webcams'))) featureSet.add('webcams');
  if (isTruthyFlag(params.get('loops'))) featureSet.add('loops');
  if (isTruthyFlag(params.get('point'))) featureSet.add('point');
  if (isTruthyFlag(params.get('shelters'))) featureSet.add('shelters');
  if (isTruthyFlag(params.get('emergency'))) featureSet.add('emergency');

  // Active tab (`t` or `tab`)
  let activeTab = null;
  const rawT = (params.get('t') || params.get('tab') || '').trim().toLowerCase();
  if (SHORT_TO_TAB[rawT]) activeTab = SHORT_TO_TAB[rawT];
  else if (TAB_TO_SHORT[rawT]) activeTab = rawT;

  // Camera (`ll=lat,lon,zoom[,pitch[,bearing]]`)
  const camera = parseCamera(params.get('ll') || '');

  // Terrain 3D (`d=3` or `terrain=3d`)
  const rawD = (params.get('d') || '').trim().toLowerCase();
  const rawTerrain = (params.get('terrain') || '').trim().toLowerCase();
  let terrain3d = null;
  if (rawD === '3' || rawD === '3d' || rawTerrain === '3d') terrain3d = true;
  else if (rawD === '2' || rawD === '2d' || rawTerrain === '2d') terrain3d = false;

  // Show zones toggle (`zo=0|1`)
  let showZones = null;
  if (params.has('zo')) {
    const rawZo = (params.get('zo') || '').trim().toLowerCase();
    if (rawZo === '0' || rawZo === 'false') showZones = false;
    else if (rawZo === '1' || rawZo === 'true') showZones = true;
  }

  // Model loop key + frame (`lp=snow_total:12` or `loop=snow_total`)
  let loopKey = null;
  let loopFrame = null;
  const rawLp = (params.get('lp') || params.get('loop') || '').trim();
  if (rawLp) {
    const [lk, lf] = rawLp.split(':');
    if (lk && /^[a-z0-9_]+$/i.test(lk)) {
      loopKey = lk;
      if (lf !== undefined && lf !== '') {
        const fNum = Number(lf);
        if (Number.isInteger(fNum) && fNum >= 0 && fNum <= 240) loopFrame = fNum;
      }
    }
  }

  // SNOTEL station & label mode (`st=512:WY:SNTL`, `sl=depth|swe|...`)
  const rawSt = (params.get('st') || '').trim();
  const snotelId = rawSt && /^[a-z0-9:_-]{2,32}$/i.test(rawSt) ? rawSt : null;
  const rawSl = (params.get('sl') || '').trim().toLowerCase();
  const snotelLabel = VALID_SNOTEL_LABELS.has(rawSl) ? rawSl : null;

  // Webcam ID + optional view index (`wc=wydot-us16-powder-river-pass:1`)
  let webcamId = null;
  let webcamViewIdx = null;
  const rawWc = (params.get('wc') || '').trim();
  if (rawWc) {
    const [wid, vIdx] = rawWc.split(':');
    if (wid && /^[a-z0-9_-]{2,64}$/i.test(wid)) {
      webcamId = wid;
      if (vIdx !== undefined && vIdx !== '') {
        const idxNum = Number(vIdx);
        if (Number.isInteger(idxNum) && idxNum >= 0 && idxNum <= 20) webcamViewIdx = idxNum;
      }
    }
  }

  // Observations view (`ov=observations|avalanches`)
  const rawOv = (params.get('ov') || '').trim().toLowerCase();
  const obsView = VALID_OBS_VIEWS.has(rawOv) ? rawOv : null;

  // Safety shelter ID (`sh=quealy-safety-hut`) & county FIPS/slug (`ct=56007`)
  const rawSh = (params.get('sh') || '').trim();
  const shelterId = rawSh && /^[a-z0-9_-]{2,64}$/i.test(rawSh) ? rawSh : null;
  const rawCt = (params.get('ct') || '').trim();
  const countyFips = rawCt && /^[a-z0-9_-]{2,32}$/i.test(rawCt) ? rawCt : null;

  // Point forecast lat/lon (`pt=lat,lon` or legacy `lat=...&lon=...`)
  let pointLatLon = parseLatLonPair(params.get('pt') || '');
  if (!pointLatLon && params.has('lat') && params.has('lon')) {
    pointLatLon = parseLatLonPair(`${params.get('lat')},${params.get('lon')}`);
  }

  return {
    page,
    embed,
    zone,
    features: Array.from(featureSet),
    activeTab,
    camera,
    terrain3d,
    showZones,
    loopKey,
    loopFrame,
    snotelId,
    snotelLabel,
    webcamId,
    webcamViewIdx,
    obsView,
    shelterId,
    countyFips,
    pointLatLon,
    nwsZoneId
  };
}

function fmtCoord(n, decimals = 4) {
  return Number(n).toFixed(decimals).replace(/\.?0+$/, '');
}

/**
 * Build the shortest canonical static URL for the given state, omitting
 * default/empty values and preserving origin + pathname cleanly.
 */
export function buildShareUrl(
  state = {},
  baseHref = (typeof window !== 'undefined' && window.location ? window.location.href : 'https://ewyoavalanche.org/')
) {
  let base = 'https://ewyoavalanche.org/';
  try {
    const hashIdx = baseHref.indexOf('#');
    const noHash = hashIdx >= 0 ? baseHref.slice(0, hashIdx) : baseHref;
    const qIdx = noHash.indexOf('?');
    base = qIdx >= 0 ? noHash.slice(0, qIdx) : noHash;
  } catch (_) {
    base = 'https://ewyoavalanche.org/';
  }

  const pairs = [];
  const add = (k, v) => {
    if (v != null && v !== '') pairs.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  };

  const page = normalizePage(state.page || '');
  if (page) {
    // Content pages emit only `?p=<route>` (plus optional `embed=1`)
    pairs.push(`p=${page}`);
    if (state.embed) add('embed', '1');
    return `${base}?${pairs.join('&')}`;
  }

  if (state.embed) add('embed', '1');

  const zone = normalizeZone(state.zone || '');
  if (zone && ZONE_TO_SHORT[zone]) add('z', ZONE_TO_SHORT[zone]);

  if (Array.isArray(state.features) && state.features.length > 0) {
    const shorts = [];
    for (const f of state.features) {
      const s = FEATURE_TO_SHORT[String(f || '').toLowerCase()] || (SHORT_TO_FEATURE[String(f || '').toLowerCase()] ? String(f).toLowerCase() : null);
      if (s && !shorts.includes(s)) shorts.push(s);
    }
    if (shorts.length > 0) pairs.push(`f=${shorts.join(',')}`);
  }

  if (state.activeTab) {
    const tabShort = TAB_TO_SHORT[String(state.activeTab).toLowerCase()] || (SHORT_TO_TAB[String(state.activeTab).toLowerCase()] ? String(state.activeTab).toLowerCase() : null);
    if (tabShort) add('t', tabShort);
  }

  if (state.camera && Number.isFinite(state.camera.lat) && Number.isFinite(state.camera.lon) && Number.isFinite(state.camera.zoom)) {
    const parts = [
      fmtCoord(state.camera.lat, 4),
      fmtCoord(state.camera.lon, 4),
      fmtCoord(state.camera.zoom, 2)
    ];
    const hasBearing = Number.isFinite(state.camera.bearing) && Math.abs(state.camera.bearing) >= 0.5;
    const hasPitch = Number.isFinite(state.camera.pitch) && Math.abs(state.camera.pitch) >= 0.5;
    if (hasPitch || hasBearing) {
      parts.push(fmtCoord(hasPitch ? state.camera.pitch : 0, 1));
      if (hasBearing) parts.push(fmtCoord(state.camera.bearing, 1));
    }
    pairs.push(`ll=${parts.join(',')}`);
  }

  if (state.terrain3d === true) add('d', '3');
  else if (state.terrain3d === false) add('d', '2');

  if (state.showZones === false) add('zo', '0');

  if (state.loopKey && /^[a-z0-9_]+$/i.test(state.loopKey)) {
    const lf = Number.isInteger(state.loopFrame) && state.loopFrame > 0 ? `:${state.loopFrame}` : '';
    pairs.push(`lp=${encodeURIComponent(state.loopKey)}${lf}`);
  }

  if (state.snotelId) add('st', state.snotelId);
  if (state.snotelLabel && VALID_SNOTEL_LABELS.has(String(state.snotelLabel).toLowerCase())) {
    add('sl', String(state.snotelLabel).toLowerCase());
  }

  if (state.webcamId) {
    const vIdx = Number.isInteger(state.webcamViewIdx) && state.webcamViewIdx > 0 ? `:${state.webcamViewIdx}` : '';
    pairs.push(`wc=${encodeURIComponent(state.webcamId)}${vIdx}`);
  }

  if (state.obsView && VALID_OBS_VIEWS.has(String(state.obsView).toLowerCase())) {
    add('ov', String(state.obsView).toLowerCase());
  }

  if (state.shelterId && /^[a-z0-9_-]{2,64}$/i.test(String(state.shelterId))) {
    add('sh', String(state.shelterId));
  }

  if (state.countyFips && /^[a-z0-9_-]{2,32}$/i.test(String(state.countyFips))) {
    add('ct', String(state.countyFips));
  }

  if (state.pointLatLon && Number.isFinite(state.pointLatLon.lat) && Number.isFinite(state.pointLatLon.lon)) {
    pairs.push(`pt=${fmtCoord(state.pointLatLon.lat, 4)},${fmtCoord(state.pointLatLon.lon, 4)}`);
  }

  if (state.nwsZoneId && VALID_NWS_ZONES.has(String(state.nwsZoneId).toUpperCase())) {
    add('nw', String(state.nwsZoneId).toUpperCase());
  }

  return pairs.length > 0 ? `${base}?${pairs.join('&')}` : base;
}

/**
 * Sync the browser address bar to the canonical URL for `state`.
 * Uses pushState when `push: true`, replaceState otherwise, and no-ops if unchanged.
 */
export function syncUrlState(state, { push = false } = {}) {
  try {
    if (typeof window === 'undefined' || !window.history || !window.location) return;
    const nextUrl = buildShareUrl(state, window.location.href);
    const currentUrl = window.location.href.split('#')[0];
    if (nextUrl === currentUrl) return;
    if (push && typeof window.history.pushState === 'function') {
      window.history.pushState({ ewaicState: state }, '', nextUrl);
    } else if (typeof window.history.replaceState === 'function') {
      window.history.replaceState({ ewaicState: state }, '', nextUrl);
    }
  } catch (_) {
    // Ignore history errors in sandboxed/file:// environments
  }
}
