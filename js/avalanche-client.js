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
  AVALANCHE_PRODUCTS_URL,
  AVALANCHE_ZONES,
  EWAIC_ZONE_BY_NAC_ID
} from './config.js';

const FETCH_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 10 * 60 * 1000;

let _cache = null;
let _inFlightPromise = null;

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

  // Decode named and numeric HTML entities.
  str = str.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    const lower = code.toLowerCase();
    if (lower.startsWith('#x')) {
      const cp = parseInt(lower.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : ' ';
    }
    if (lower.startsWith('#')) {
      const cp = parseInt(lower.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : ' ';
    }
    return Object.prototype.hasOwnProperty.call(HTML_ENTITIES, lower)
      ? HTML_ENTITIES[lower]
      : match;
  });

  // Final safety pass in case decoded entities formed angle-bracket fragments.
  str = str.replace(/\s+/g, ' ').trim();
  return str || null;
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

    const productsPromise = fetchJsonWithTimeout(AVALANCHE_PRODUCTS_URL).catch(() => []);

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
