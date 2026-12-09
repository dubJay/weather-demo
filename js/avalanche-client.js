/**
 * EWAIC Avalanche.org (NAC) Data Client
 *
 * Fetches live EWYAIX forecast zone polygons and active forecast/summary
 * products from api.avalanche.org, normalizes them into a MapLibre-ready
 * FeatureCollection with numeric feature IDs, and falls back gracefully to
 * ./data/ewaic-zones.geojson if the live API is unreachable.
 */

import {
  AVALANCHE_DANGER_SCALE,
  AVALANCHE_FALLBACK_GEOJSON_URL,
  AVALANCHE_MAP_LAYER_URL,
  AVALANCHE_PRODUCT_DETAIL_URL,
  AVALANCHE_PRODUCTS_URL,
  AVALANCHE_ZONES,
  EWAIC_ZONE_BY_NAC_ID
} from './config.js';

const FETCH_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const PRODUCTS_WINDOW_DAYS = 90;

let _cache = null;
let _inFlightPromise = null;
const _productDetailCache = new Map();
const _productDetailInFlight = new Map();

/**
 * Fetch JSON with an AbortController timeout.
 */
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

const HTML_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  mdash: '\u2014',
  ndash: '\u2013',
  rsquo: '\u2019',
  lsquo: '\u2018',
  rdquo: '\u201D',
  ldquo: '\u201C',
  hellip: '\u2026',
  deg: '\u00B0'
};

function decodeHtmlEntities(str) {
  return str.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    const lower = code.toLowerCase();
    if (lower.startsWith('#x')) {
      const cp = parseInt(lower.slice(2), 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10FFFF
        ? String.fromCodePoint(cp)
        : ' ';
    }
    if (lower.startsWith('#')) {
      const cp = parseInt(lower.slice(1), 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10FFFF
        ? String.fromCodePoint(cp)
        : ' ';
    }
    return Object.prototype.hasOwnProperty.call(HTML_ENTITIES, lower)
      ? HTML_ENTITIES[lower]
      : match;
  });
}

function toHttpsUrl(url) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('http://')) return `https://${trimmed.slice(7)}`;
  return trimmed;
}

/**
 * Safely convert HTML snippets (e.g., Avalanche.org bottom_line) into clean
 * plain text. Strips all tags, decodes common/numeric HTML entities, and
 * normalizes whitespace so raw HTML is never exposed to the UI.
 */
function htmlToPlainText(raw) {
  if (raw == null) return null;
  let str = String(raw);
  if (!str.trim()) return null;

  // Preserve word separation across block/line breaks before stripping tags.
  str = str
    .replace(/<\s*br\s*\/?>/gi, ' ')
    .replace(/<\/\s*(p|div|li|h[1-6]|tr|blockquote)\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');

  str = decodeHtmlEntities(str);
  str = str.replace(/\s+/g, ' ').trim();
  return str || null;
}

/**
 * Safely convert rich HTML discussions into an array of clean plain-text
 * paragraphs (zero raw HTML, safe codepoint bounds <= 0x10FFFF).
 */
export function paragraphsFromHtml(raw) {
  if (raw == null) return [];
  const str = String(raw);
  if (!str.trim()) return [];

  const marked = str
    .replace(/\r\n?/g, '\n')
    .replace(/<\s*br\s*\/?>\s*<\s*br\s*\/?>/gi, '\n\n')
    .replace(/<\/\s*(p|div|li|h[1-6]|tr|blockquote)\s*>/gi, '\n\n')
    .replace(/<\s*br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');

  const decoded = decodeHtmlEntities(marked);
  return decoded
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/**
 * Index the latest published forecast/summary product per NAC zone ID.
 */
function indexProductsByNacId(products) {
  const byNacId = new Map();
  if (!Array.isArray(products)) return byNacId;

  const typeRank = (t) => {
    const s = String(t || '').toLowerCase();
    if (s === 'forecast') return 2;
    if (s === 'summary') return 1;
    return 0;
  };

  for (const prod of products) {
    if (!prod || typeof prod !== 'object') continue;
    if (prod.status && String(prod.status).toLowerCase() !== 'published') continue;
    const pType = String(prod.product_type || '').toLowerCase();
    if (pType && pType !== 'forecast' && pType !== 'summary') continue;

    const zones = Array.isArray(prod.forecast_zone) ? prod.forecast_zone : [];
    const pubMs = prod.published_time ? Date.parse(prod.published_time) : 0;
    const safePubMs = Number.isFinite(pubMs) ? pubMs : 0;

    for (const fz of zones) {
      const nacId = Number(fz && fz.id);
      if (!Number.isFinite(nacId)) continue;
      const prev = byNacId.get(nacId);
      if (!prev) {
        byNacId.set(nacId, { prod, pubMs: safePubMs, rank: typeRank(pType) });
      } else if (
        safePubMs > prev.pubMs ||
        (safePubMs === prev.pubMs && typeRank(pType) > prev.rank)
      ) {
        byNacId.set(nacId, { prod, pubMs: safePubMs, rank: typeRank(pType) });
      }
    }
  }

  return byNacId;
}

/**
 * Resolve danger scale metadata from numeric danger_level (1..5 or -1).
 */
function resolveDangerMeta(rawLevel) {
  const n = Number(rawLevel);
  if (Number.isInteger(n) && n >= 1 && n <= 5 && AVALANCHE_DANGER_SCALE[n]) {
    return AVALANCHE_DANGER_SCALE[n];
  }
  return AVALANCHE_DANGER_SCALE['-1'];
}

/**
 * Match a raw Avalanche.org feature to our EWAIC zone config entry.
 */
function matchZoneConfig(feature) {
  const rawId = Number(feature && feature.id);
  if (Number.isFinite(rawId) && EWAIC_ZONE_BY_NAC_ID[rawId]) {
    return EWAIC_ZONE_BY_NAC_ID[rawId];
  }
  const name = String((feature && feature.properties && feature.properties.name) || '')
    .trim()
    .toLowerCase();
  return (
    AVALANCHE_ZONES.find(
      (z) => z.name.toLowerCase() === name || z.id.toLowerCase() === name
    ) || null
  );
}

/**
 * Normalize raw map-layer GeoJSON + optional products array into our
 * MapLibre-ready FeatureCollection and lookup map.
 */
function normalizeAvalancheData(rawGeojson, products, isFallback) {
  const productIndex = indexProductsByNacId(products);
  const rawFeatures = Array.isArray(rawGeojson && rawGeojson.features)
    ? rawGeojson.features
    : [];

  const features = [];
  const byZoneId = {};

  for (const feat of rawFeatures) {
    if (!feat || !feat.geometry) continue;
    const cfg = matchZoneConfig(feat);
    const props = (feat.properties && typeof feat.properties === 'object') ? feat.properties : {};
    const nacId = cfg ? cfg.nacId : Number(feat.id);
    if (!Number.isFinite(nacId)) continue;

    const prodEntry = productIndex.get(nacId);
    const prod = prodEntry ? prodEntry.prod : null;

    const dangerMeta = resolveDangerMeta(props.danger_level);
    const warningObj = props.warning && typeof props.warning === 'object' ? props.warning : null;
    const warningProduct = warningObj && warningObj.product ? warningObj.product : null;
    const warningActive = Boolean(warningProduct);
    const warningReason = warningProduct
      ? htmlToPlainText(
          typeof warningProduct === 'string'
            ? warningProduct
            : (warningProduct.reason || warningProduct.headline || warningProduct.title || '')
        )
      : null;

    const ewaicZoneId = cfg
      ? cfg.id
      : String(props.name || nacId).toLowerCase().replace(/[^a-z0-9]+/g, '-');

    const normalizedProps = {
      ewaicZoneId,
      nacId,
      name: cfg ? cfg.name : String(props.name || ewaicZoneId),
      shortName: cfg ? cfg.shortName : String(props.name || ewaicZoneId),
      danger: String(props.danger || dangerMeta.label.toLowerCase()),
      dangerLevel: dangerMeta.level,
      dangerLabel: dangerMeta.label,
      dangerColor: dangerMeta.color,
      dangerTextColor: dangerMeta.textColor,
      strokeColor: typeof props.stroke === 'string' && props.stroke ? props.stroke : '#104efb',
      travelAdvice: htmlToPlainText(props.travel_advice),
      warningActive,
      warningReason,
      offSeason: Boolean(props.off_season),
      link: (typeof props.link === 'string' && props.link) || (cfg && cfg.forecastUrl) || 'https://ewyoavalanche.org',
      centerLink: (typeof props.center_link === 'string' && props.center_link) || 'https://ewyoavalanche.org',
      startDate: props.start_date || (prod && prod.start_date) || null,
      endDate: props.end_date || (prod && prod.end_date) || null,
      productId: prod && prod.id != null && Number.isFinite(Number(prod.id)) ? Number(prod.id) : null,
      publishedTime: (prod && prod.published_time) || null,
      productType: (prod && prod.product_type) || null,
      bottomLine: prod ? htmlToPlainText(prod.bottom_line) : null,
      defaultNwsZone: cfg ? cfg.defaultNwsZone : null,
      nwsZoneIds: cfg ? cfg.nwsZones.map((nz) => nz.id) : []
    };

    const normalizedFeature = {
      type: 'Feature',
      id: nacId,
      geometry: feat.geometry,
      properties: normalizedProps
    };

    features.push(normalizedFeature);
    byZoneId[ewaicZoneId] = normalizedProps;
  }

  return {
    geojson: {
      type: 'FeatureCollection',
      features
    },
    byZoneId,
    isFallback: Boolean(isFallback),
    fetchedAt: Date.now()
  };
}

/**
 * Fetch and normalize EWAIC Avalanche.org forecast zones + latest products.
 * Uses a 10-minute in-memory cache and deduplicates concurrent in-flight calls.
 */
export async function fetchAvalancheZones({ force = false } = {}) {
  const now = Date.now();
  if (!force && _cache && now - _cache.fetchedAt < CACHE_TTL_MS) {
    return _cache;
  }
  if (!force && _inFlightPromise) {
    return _inFlightPromise;
  }

  const run = (async () => {
    const mapLayerPromise = fetchJsonWithTimeout(AVALANCHE_MAP_LAYER_URL)
      .then((data) => {
        if (!data || data.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
          throw new Error('Invalid Avalanche.org map-layer GeoJSON');
        }
        return { data, isFallback: false };
      })
      .catch(async () => {
        const fallbackData = await fetchJsonWithTimeout(AVALANCHE_FALLBACK_GEOJSON_URL);
        return { data: fallbackData, isFallback: true };
      });

    const since = new Date(Date.now() - PRODUCTS_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const sinceIso = `${since.getUTCFullYear()}-${String(since.getUTCMonth() + 1).padStart(2, '0')}-${String(since.getUTCDate()).padStart(2, '0')}`;
    const windowedUrl = `${AVALANCHE_PRODUCTS_URL}&date_start=${encodeURIComponent(sinceIso)}`;

    const productsPromise = fetchJsonWithTimeout(windowedUrl)
      .then((list) => {
        if (Array.isArray(list) && list.length > 0) return list;
        return fetchJsonWithTimeout(AVALANCHE_PRODUCTS_URL).catch(() => []);
      })
      .catch(() => fetchJsonWithTimeout(AVALANCHE_PRODUCTS_URL).catch(() => []));

    const [mapLayerResult, products] = await Promise.all([mapLayerPromise, productsPromise]);
    const normalized = normalizeAvalancheData(
      mapLayerResult.data,
      products,
      mapLayerResult.isFallback
    );
    _cache = normalized;
    return normalized;
  })();

  _inFlightPromise = run;
  try {
    return await run;
  } finally {
    if (_inFlightPromise === run) {
      _inFlightPromise = null;
    }
  }
}

function normalizeDangerBand(val) {
  if (val == null || val === '') return null;
  const n = Number(val);
  if (Number.isInteger(n) && ((n >= 1 && n <= 5) || n === -1)) return n;
  return null;
}

function normalizeDangerDay(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const upper = normalizeDangerBand(entry.upper);
  const middle = normalizeDangerBand(entry.middle);
  const lower = normalizeDangerBand(entry.lower);
  if (upper == null && middle == null && lower == null) return null;
  return {
    upper,
    middle,
    lower,
    validDay: typeof entry.valid_day === 'string' ? entry.valid_day.toLowerCase() : null
  };
}

function normalizeMediaItem(item) {
  if (!item || typeof item !== 'object') return null;
  const rawUrl = item.url;
  let url = null;
  if (rawUrl && typeof rawUrl === 'object') {
    const obj = {
      large: toHttpsUrl(rawUrl.large),
      medium: toHttpsUrl(rawUrl.medium),
      original: toHttpsUrl(rawUrl.original),
      thumbnail: toHttpsUrl(rawUrl.thumbnail)
    };
    if (obj.large || obj.medium || obj.original || obj.thumbnail) url = obj;
  } else if (typeof rawUrl === 'string') {
    const u = toHttpsUrl(rawUrl);
    if (u) url = { large: u, medium: u, original: u, thumbnail: u };
  }
  if (!url) return null;
  return {
    id: item.id ?? null,
    type: typeof item.type === 'string' && item.type.trim() ? item.type.trim() : 'image',
    caption: htmlToPlainText(item.caption),
    url
  };
}

/**
 * Normalize a raw NAC `/v2/public/product/<id>` payload (summary or full rated
 * forecast) into a clean, safe UI model with plain-text paragraphs, HTTPS asset
 * URLs, danger ratings by elevation band, and sorted avalanche problems.
 */
export function normalizeAvalancheProduct(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const dangerArr = Array.isArray(raw.danger) ? raw.danger : [];
  let current = null;
  let tomorrow = null;
  for (const d of dangerArr) {
    if (!d || typeof d !== 'object') continue;
    const vd = String(d.valid_day || '').toLowerCase();
    if (vd === 'current' && !current) current = normalizeDangerDay(d);
    else if (vd === 'tomorrow' && !tomorrow) tomorrow = normalizeDangerDay(d);
  }
  if (!current && dangerArr.length > 0) {
    const first = normalizeDangerDay(dangerArr[0]);
    if (first && first.validDay !== 'tomorrow') current = first;
  }

  const rawProblems = Array.isArray(raw.forecast_avalanche_problems)
    ? raw.forecast_avalanche_problems
    : [];
  const problems = rawProblems
    .filter((p) => p && typeof p === 'object')
    .map((p, idx) => {
      const rank = Number.isFinite(Number(p.rank)) ? Number(p.rank) : idx + 1;
      const sizeArr = Array.isArray(p.size) ? p.size : [];
      const sizeMin = sizeArr[0] != null && String(sizeArr[0]).trim() !== '' ? String(sizeArr[0]).trim() : null;
      const sizeMax = sizeArr[1] != null && String(sizeArr[1]).trim() !== '' ? String(sizeArr[1]).trim() : sizeMin;
      const locations = Array.isArray(p.location)
        ? p.location
            .map((loc) => String(loc || '').trim().toLowerCase())
            .filter(Boolean)
        : [];
      return {
        id: p.id != null ? Number(p.id) : null,
        rank,
        avalancheProblemId: p.avalanche_problem_id != null ? Number(p.avalanche_problem_id) : null,
        name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Avalanche Problem',
        likelihood: typeof p.likelihood === 'string' && p.likelihood.trim() ? p.likelihood.trim().toLowerCase() : null,
        sizeMin,
        sizeMax,
        locations,
        discussionParagraphs: paragraphsFromHtml(p.discussion),
        problemDescription: htmlToPlainText(p.problem_description),
        iconUrl: toHttpsUrl(p.icon),
        media: normalizeMediaItem(p.media)
      };
    })
    .sort((a, b) => a.rank - b.rank);

  const media = (Array.isArray(raw.media) ? raw.media : [])
    .map(normalizeMediaItem)
    .filter(Boolean);

  const zones = (Array.isArray(raw.forecast_zone) ? raw.forecast_zone : [])
    .filter((z) => z && typeof z === 'object')
    .map((z) => ({
      id: z.id != null ? Number(z.id) : null,
      name: z.name || '',
      url: toHttpsUrl(z.url),
      state: z.state || null,
      zoneId: z.zone_id || null
    }));

  return {
    id: raw.id != null && Number.isFinite(Number(raw.id)) ? Number(raw.id) : null,
    productType: raw.product_type ? String(raw.product_type).toLowerCase() : null,
    status: raw.status ? String(raw.status).toLowerCase() : null,
    author: typeof raw.author === 'string' && raw.author.trim() ? raw.author.trim() : null,
    publishedTime: raw.published_time || null,
    expiresTime: raw.expires_time || null,
    danger: { current, tomorrow },
    problems,
    bottomLineParagraphs: paragraphsFromHtml(raw.bottom_line),
    hazardDiscussionParagraphs: paragraphsFromHtml(raw.hazard_discussion),
    weatherDiscussionParagraphs: paragraphsFromHtml(raw.weather_discussion),
    weatherProductId: raw.weather_data && raw.weather_data.weather_product_id != null
      ? Number(raw.weather_data.weather_product_id)
      : null,
    media,
    zones
  };
}

/**
 * Fetch and normalize a full NAC forecast/summary product detail from
 * `https://api.avalanche.org/v2/public/product/<id>` with 10-minute caching
 * and concurrent request deduplication.
 */
export async function fetchAvalancheProductDetail(productId, { force = false } = {}) {
  const id = Number(productId);
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error('Valid numeric Avalanche.org productId is required');
  }
  const key = String(id);
  const now = Date.now();
  const cached = _productDetailCache.get(key);
  if (!force && cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.product;
  }
  if (!force && _productDetailInFlight.has(key)) {
    return _productDetailInFlight.get(key);
  }

  const run = (async () => {
    const raw = await fetchJsonWithTimeout(`${AVALANCHE_PRODUCT_DETAIL_URL}/${encodeURIComponent(key)}`);
    const product = normalizeAvalancheProduct(raw);
    if (!product) {
      throw new Error(`Invalid Avalanche.org product detail for id=${key}`);
    }
    _productDetailCache.set(key, { product, fetchedAt: Date.now() });
    return product;
  })();

  _productDetailInFlight.set(key, run);
  try {
    return await run;
  } finally {
    if (_productDetailInFlight.get(key) === run) {
      _productDetailInFlight.delete(key);
    }
  }
}

// === Geometry Point-in-Polygon Helpers ===

function pointInRing(lng, lat, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects =
      (yi > lat) !== (yj > lat) &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInPolygonCoords(lng, lat, rings) {
  if (!Array.isArray(rings) || rings.length === 0) return false;
  if (!pointInRing(lng, lat, rings[0])) return false;
  for (let h = 1; h < rings.length; h++) {
    if (pointInRing(lng, lat, rings[h])) return false;
  }
  return true;
}

function pointInGeometry(lng, lat, geometry) {
  if (!geometry || !geometry.type || !Array.isArray(geometry.coordinates)) return false;
  if (geometry.type === 'Polygon') {
    return pointInPolygonCoords(lng, lat, geometry.coordinates);
  }
  if (geometry.type === 'MultiPolygon') {
    for (const poly of geometry.coordinates) {
      if (pointInPolygonCoords(lng, lat, poly)) return true;
    }
  }
  return false;
}

/**
 * Find the first Polygon/MultiPolygon feature in a GeoJSON FeatureCollection
 * containing (lng, lat). If propKey is provided, returns feature.properties[propKey]
 * (or null); otherwise returns the matching feature (or null).
 */
export function findFeatureAtPoint(lng, lat, geojson, propKey) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  const features = geojson && Array.isArray(geojson.features) ? geojson.features : null;
  if (!features) return null;

  for (const feat of features) {
    if (feat && pointInGeometry(lng, lat, feat.geometry)) {
      if (propKey) {
        return (feat.properties && feat.properties[propKey] !== undefined)
          ? feat.properties[propKey]
          : null;
      }
      return feat;
    }
  }
  return null;
}

/**
 * Resolve which EWAIC Avalanche.org zone ('big-horns' | 'snowy-range' | 'sierra-madre')
 * contains (lng, lat) in the given GeoJSON FeatureCollection, or null if outside.
 */
export function findEwaicZoneAtPoint(lng, lat, geojson) {
  const feat = findFeatureAtPoint(lng, lat, geojson);
  if (!feat) return null;
  if (feat.properties && feat.properties.ewaicZoneId) {
    return feat.properties.ewaicZoneId;
  }
  const cfg = matchZoneConfig(feat);
  return cfg ? cfg.id : null;
}
