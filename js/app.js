/**
 * EWAIC Interactive Weather Map Application
 *
 * Open-source MapLibre GL JS + OpenFreeMap + AWS Terrarium Hillshade + NOAA NWS API.
 * Supports both Point Forecasts (click/drag jackalope or search) and Zone/Polygon
 * Forecasts via the forecast zone buttons for Eastern Wyoming.
 */

import {
  EWAIC_ZONES,
  ZONE_BY_ID,
  AVALANCHE_ZONES,
  AVALANCHE_ZONE_BY_ID,
  AVALANCHE_DANGER_SCALE,
  getEwaicZoneForNwsZone,
  OBSERVATIONS_EMBED_URL,
  OBSERVATIONS_AVALANCHES_URL,
  OBSERVATIONS_SUBMIT_URL,
  EMERGENCY_RADIO_CHANNEL,
  REGION_PRESETS,
  CURATED_LOCATIONS,
  WYOMING_BOUNDS,
  POINT_FORECAST_MAX_MILES
} from './config.js';
import { buildEwaicMapStyle, getZoneOverlayPaint } from './map-styles.js';
import {
  fetchAvalancheZones,
  fetchAvalancheProductDetail,
  findEwaicZoneAtPoint,
  findFeatureAtPoint
} from './avalanche-client.js';
import {
  fetchObservations,
  fetchObservationDetail,
  getDemoObservations
} from './observations-client.js';
import {
  fetchSnotelCatalog,
  fetchSnotelSnapshots,
  fetchSnotelStationDetail
} from './snotel-client.js';
import {
  fetchWebcams,
  buildWebcamGeoJson
} from './webcams-client.js';
import {
  loadSafetyShelters,
  loadSafetyCounties,
  getCountiesForZone,
  getSheltersForZone
} from './safety-client.js';
import {
  fetchAllZoneGeometries,
  fetchAllZoneAlerts,
  fetchZoneForecast,
  fetchAreaForecastDiscussion,
  fetchPointForecast,
  fetchHourlyForecast,
  searchLocalSuggestions,
  searchNominatimWyoming,
  distanceFromWyomingMiles,
  isWithinWyomingRadius
} from './nws-client.js';
import {
  VALID_PAGES,
  PAGE_META,
  parseUrlState,
  buildShareUrl,
  syncUrlState
} from './url-state.js';
import {
  loadSiteContent,
  renderSitePage,
  renderSponsorsStrip,
  renderSiteFooter
} from './site-pages.js';

/* ============================================================================
 * Application State
 * ========================================================================== */

const params = new URLSearchParams(window.location.search);
const initUrl = parseUrlState(window.location.search);
const initFeatureSet = new Set(initUrl.features);
if (['models', 'loops'].includes(params.get('mode'))) initFeatureSet.add('loops');
if (initUrl.loopKey) initFeatureSet.add('loops');
if (initUrl.snotelId || initUrl.snotelLabel) initFeatureSet.add('snotel');
if (initUrl.webcamId) initFeatureSet.add('webcams');
if (initUrl.obsView) initFeatureSet.add('observations');
if (initUrl.pointLatLon) initFeatureSet.add('point');
if (initUrl.shelterId) initFeatureSet.add('shelters');
if (initUrl.countyFips) initFeatureSet.add('emergency');

const state = {
  isEmbed: initUrl.embed,
  currentPage: initUrl.page, // '' (Map) or one of VALID_PAGES
  siteContent: null,
  hydrating: true,
  hasUrlCamera: Boolean(initUrl.camera),
  userMovedMap: Boolean(initUrl.camera),
  features: {
    avalanche: initFeatureSet.has('avalanche'),
    observations: initFeatureSet.has('observations'),
    snotel: initFeatureSet.has('snotel'),
    webcams: initFeatureSet.has('webcams'),
    loops: initFeatureSet.has('loops'),
    point: initFeatureSet.has('point'),
    zone: initFeatureSet.has('zone'),
    shelters: initFeatureSet.has('shelters'),
    emergency: initFeatureSet.has('emergency')
  },
  drawerOpen: false,
  activePanelTab: 'point', // 'point' | 'zone' | 'snotel' | 'webcam' | 'observations' | 'shelters' | 'emergency'
  pointSubTab: 'summary', // 'summary' | 'hourly' | 'detailed'
  elevationTipsExpanded: false,
  zonesVisible: initUrl.showZones !== false,
  is3d: initUrl.terrain3d === true,
  loopKey: initUrl.loopKey || null,
  loopFrame: initUrl.loopFrame ?? null,
  pendingSnotelId: initUrl.snotelId || null,
  pendingWebcamId: initUrl.webcamId || null,
  pendingWebcamViewIdx: initUrl.webcamViewIdx ?? null,
  pendingShelterId: initUrl.shelterId || null,
  pendingCountyFips: initUrl.countyFips || null,

  // Safety Shelters & County Emergency / SAR state
  sheltersData: null,
  sheltersLoading: false,
  selectedShelterId: null,
  countiesData: null,
  countiesLoading: false,
  selectedCountyFips: null,

  // Official Avalanche.org (EWAIC 3-zone) geometry & live danger products
  avalancheData: null, // { geojson, byZoneId, isFallback, fetchedAt }
  avalancheBoundsByZone: {}, // { [ewaicZoneId]: [[minLon, minLat], [maxLon, maxLat]] }
  avalancheLabelsGeo: null, // FeatureCollection of label points for the 3 EWAIC zones
  featureIdByEwaicZone: {}, // { [ewaicZoneId]: numeric feature.id (nacId) }
  avProductDetail: null, // { ewaicZoneId, productId, data }
  avProductLoading: false,
  avProductError: null,
  avProductRequestSeq: 0,
  avDangerDay: 'current', // 'current' | 'tomorrow'

  // Observations state (native API vs fallback + optional sample preview)
  obsData: null,
  obsLoading: false,
  obsDemoEnabled: new URLSearchParams(window.location.search).get('obsdemo') === '1',
  selectedObsId: null,
  obsDetail: null,
  obsDetailLoading: false,
  obsRequestSeq: 0,

  // Silently loaded NWS Zone geometry & alerts (in-memory only for sub-zone resolution & NWS API)
  nwsZoneGeo: null, // { polygons, labels, boundsByZone }
  allZoneAlerts: { byZone: {}, all: [] },

  // Selection state
  hoveredFeatureId: null,
  selectedEwaicZoneId: null, // 'big-horns' | 'snowy-range' | 'sierra-madre'
  selectedNwsZoneId: null, // 'WYZ008' | 'WYZ198' | 'WYZ009' | 'WYZ114' | 'WYZ112'
  selectedZoneData: null,
  zoneLoading: false,
  zoneLoadingId: null, // NWS zoneId of the in-flight zone forecast request
  zoneError: null,
  afdState: { open: false, loading: false, data: null, error: null },

  pinCoords: null, // { lat, lon } (always the last VALID, in-range pin position)
  pinLabel: null,
  pointData: null,
  pointLoading: false,
  pointError: null,
  pointRange: null, // { dist } when the latest requested point was outside the 10-mile guard
  hourlyLoading: false,
  hourlyError: null,
  // SNOTEL telemetry state
  snotelCatalog: null,
  snotelSnapshots: null,
  snotelLabelMode: initUrl.snotelLabel || 'depth', // 'depth' | 'swe' | 'name'
  snotelLoadingCatalog: false,
  selectedSnotelTriplet: null,
  snotelDetail: null,
  snotelDetailLoading: false,
  snotelDetailError: null,
  snotelRequestSeq: 0,

  // Webcams state
  webcamsData: null, // { cameras, generatedAt, isFallback }
  webcamsLoading: false,
  selectedCamId: null,
  selectedViewId: null,
  webcamCacheBust: 0,

  pointRequestSeq: 0,
  zoneRequestSeq: 0,
  afdRequestSeq: 0
};

if (state.isEmbed) {
  document.body.classList.add('is-embed');
}

/* ============================================================================
 * DOM References
 * ========================================================================== */

const dom = {
  siteHeader: document.getElementById('siteHeader'),
  siteNav: document.getElementById('siteNav'),
  btnShareLink: document.getElementById('btnShareLink'),
  shareToast: document.getElementById('shareToast'),
  btnMobileNav: document.getElementById('btnMobileNav'),
  mobileNavPanel: document.getElementById('mobileNavPanel'),
  mapViewShell: document.getElementById('mapViewShell'),
  sitePageView: document.getElementById('sitePageView'),
  sponsorsSection: document.getElementById('sponsorsSection'),
  siteFooter: document.getElementById('siteFooter'),
  mapEl: document.getElementById('map'),
  weatherGrid: document.getElementById('weatherGrid'),
  forecastDrawer: document.getElementById('forecastDrawer'),
  drawerCloseBtn: document.getElementById('drawerCloseBtn'),
  zoneChips: document.getElementById('zoneChips'),
  btnAllZones: document.getElementById('btnAllZones'),
  searchBarWrap: document.getElementById('searchBarWrap'),
  searchInput: document.getElementById('locationSearch'),
  searchClear: document.getElementById('searchClear'),
  searchDropdown: document.getElementById('searchDropdown'),
  toggle3dBtn: document.getElementById('toggle3dBtn'),
  toggleZonesBtn: document.getElementById('toggleZonesBtn'),
  pinHint: document.getElementById('pinHint'),
  centerPinBtn: document.getElementById('centerPinBtn'),
  mapHoverBanner: document.getElementById('mapHoverBanner'),
  mapNotice: document.getElementById('mapNoticeBanner'),
  tabPoint: document.getElementById('tabPoint'),
  tabZone: document.getElementById('tabZone'),
  tabZoneLabel: document.getElementById('tabZoneLabel'),
  tabZoneBadge: document.getElementById('tabZoneBadge'),
  tabSnotel: document.getElementById('tabSnotel'),
  tabWebcam: document.getElementById('tabWebcam'),
  tabObservations: document.getElementById('tabObservations'),
  tabShelters: document.getElementById('tabShelters'),
  tabEmergency: document.getElementById('tabEmergency'),
  panelBody: document.getElementById('panelBody'),
  toggleAvalanche: document.getElementById('toggleAvalanche'),
  toggleObservations: document.getElementById('toggleObservations'),
  toggleSnotel: document.getElementById('toggleSnotel'),
  toggleWebcams: document.getElementById('toggleWebcams'),
  toggleLoops: document.getElementById('toggleLoops'),
  togglePoint: document.getElementById('togglePoint'),
  toggleZone: document.getElementById('toggleZone'),
  toggleShelters: document.getElementById('toggleShelters'),
  toggleEmergency: document.getElementById('toggleEmergency'),
  avalancheLegend: document.getElementById('avalancheLegend'),
  avalancheOutlineNote: document.getElementById('avalancheOutlineNote'),
  snotelBar: document.getElementById('snotelBar'),
  snotelLabelMode: document.getElementById('snotelLabelMode'),
  modelBar: document.getElementById('modelBar'),
  modelDialog: document.getElementById('modelInfoDialog')
};

/* ============================================================================
 * Request Lanes (AbortController per lane so superseded fetches are cancelled)
 * ========================================================================== */

const abortLanes = { point: null, zone: null, hourly: null, afd: null };

function abortLane(name) {
  abortLanes[name]?.abort();
  abortLanes[name] = null;
}

/** Cancels any in-flight request on `name` and returns a fresh AbortSignal for the new one. */
function beginLane(name) {
  abortLane(name);
  abortLanes[name] = new AbortController();
  return abortLanes[name].signal;
}

function isAbortError(err) {
  return err?.name === 'AbortError';
}

/* ============================================================================
 * Utilities
 * ========================================================================== */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const MT_DT_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Denver',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
});

function formatMountainTime(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return `${MT_DT_FMT.format(d)} MT`;
}

function formatUpdated(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short'
  });
}

function formatHour(isoStr) {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    weekday: 'short',
    hour: 'numeric'
  });
}

function formatWindRange(windSpeed) {
  if (!windSpeed) return '—';
  return String(windSpeed)
    .replace(/\s*to\s*/gi, '–')
    .replace(/\s*mph/gi, '')
    .trim();
}

function fToC(f) {
  return Math.round(((f - 32) * 5) / 9);
}

function cToF(c) {
  return Math.round((c * 9) / 5 + 32);
}

function formatCmValue(inches) {
  const cm = inches * 2.54;
  return cm >= 10 ? `${Math.round(cm)}` : `${cm.toFixed(1)}`;
}

function formatTempPair(temp, unit = 'F') {
  const n = Number(temp);
  if (!Number.isFinite(n)) return { f: '—', c: '' };
  if (String(unit).toUpperCase() === 'C') {
    return { f: `${cToF(n)}°F`, c: `${Math.round(n)}°C` };
  }
  return { f: `${Math.round(n)}°F`, c: `${fToC(n)}°C` };
}

function formatTempInline(temp, unit = 'F') {
  const { f, c } = formatTempPair(temp, unit);
  return c ? `${f} / ${c}` : f;
}

function formatSnowPair(snowIn) {
  if (snowIn == null) return { primary: '—', secondary: '' };
  if (snowIn < 0.05) return { primary: '0"', secondary: '0 cm' };
  if (snowIn < 0.2) return { primary: 'Trace', secondary: '< 0.5 cm' };
  return {
    primary: `${snowIn.toFixed(1)}"`,
    secondary: `${formatCmValue(snowIn)} cm`
  };
}

/**
 * Escapes NWS forecast narrative text and appends parenthetical °C and cm
 * conversions next to °F temperatures and snowfall inch amounts.
 */
function formatForecastNarrativeHtml(rawText) {
  let html = escapeHtml(rawText || '');

  // 1. Snowfall ranges in inches (e.g., "2 to 4 inches" or "1 to 3 inches")
  html = html.replace(
    /\b(\d+(?:\.\d+)?)\s+to\s+(\d+(?:\.\d+)?)\s+inches\b/gi,
    (match, a, b) => {
      const cmA = formatCmValue(Number(a));
      const cmB = formatCmValue(Number(b));
      return `${match} <span class="unit-note">(${cmA}–${cmB} cm)</span>`;
    }
  );

  // 2. Single numeric inch amounts (avoiding already-converted ranges)
  html = html.replace(
    /(?<!to\s)\b(\d+(?:\.\d+)?)\s+(inch(?:es)?)\b(?!\s*<span)/gi,
    (match, val) => {
      const cm = formatCmValue(Number(val));
      return `${match} <span class="unit-note">(${cm} cm)</span>`;
    }
  );

  // 3. Common NWS fractional inch phrases
  html = html.replace(
    /\bless than (?:a )?half (?:an )?inch\b/gi,
    (match) => `${match} <span class="unit-note">(&lt; 1.3 cm)</span>`
  );
  html = html.replace(
    /\baround (?:a )?half (?:an )?inch\b/gi,
    (match) => `${match} <span class="unit-note">(~1.3 cm)</span>`
  );
  html = html.replace(
    /\bless than one inch\b/gi,
    (match) => `${match} <span class="unit-note">(&lt; 2.5 cm)</span>`
  );
  html = html.replace(
    /\baround (?:an|one) inch\b/gi,
    (match) => `${match} <span class="unit-note">(~2.5 cm)</span>`
  );

  // 4. Explicit °F values (e.g., "25°F")
  html = html.replace(
    /(-?\d{1,3})\s*°\s*F\b/g,
    (match, f) => `${match} <span class="unit-note">(${fToC(Number(f))}°C)</span>`
  );

  // 5. NWS prose temperature ranges (e.g., "Highs 15 to 20", "Lows 5 to 10", "in the lower 20s" left intact)
  html = html.replace(
    /\b((?:Highs?|Lows?|highs?|lows?|temperatures?(?:\s+(?:falling|rising)\s+to)?(?:\s+(?:near|around))?|wind chill values as low as)\s+)(-?\d{1,3})\s+to\s+(-?\d{1,3})(?!\s*(?:mph|feet|ft|%|percent|inch|inches|mile|miles|am|pm|cm))/g,
    (match, prefix, a, b) => {
      const cA = fToC(Number(a));
      const cB = fToC(Number(b));
      return `${prefix}${a}°F to ${b}°F <span class="unit-note">(${cA}°C to ${cB}°C)</span>`;
    }
  );

  // 6. NWS prose single temperatures (e.g., "High near 13", "Low around 4", "wind chill values as low as -15")
  html = html.replace(
    /\b((?:High near|Low around|High around|Low near|high near|low around|temperatures? (?:falling|rising) to (?:around|near)|wind chill values as low as)\s+)(-?\d{1,3})(?!\s*(?:°|to\s+-?\d|mph|feet|ft|%|percent|inch|inches|mile|miles|am|pm|cm))/g,
    (match, prefix, f) => {
      const c = fToC(Number(f));
      return `${prefix}${f}°F <span class="unit-note">(${c}°C)</span>`;
    }
  );

  return html;
}

/** Returns the URL only when it is an https:// link, otherwise ''. */
function safeHref(url) {
  try {
    const raw = String(url || '').trim();
    if (!raw) return '';
    const u = new URL(raw, window.location.href);
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'tel:' || u.protocol === 'mailto:'
      ? u.href
      : '';
  } catch {
    return '';
  }
}

/** Renders an external link, or nothing when the URL is not a safe https:// URL. */
function externalLinkHtml(url, text, attrs = '') {
  const href = safeHref(url);
  return href
    ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" ${attrs}>${text}</a>`
    : '';
}

function formatPop(period) {
  const v = period?.probabilityOfPrecipitation?.value;
  return v != null ? `${v}%` : '0%';
}

function renderLoadingHtml(title, subtitle = '', { compact = false } = {}) {
  return `
    <div class="loading-state"${compact ? ' style="padding:28px 16px;"' : ''}>
      <div class="spinner"></div>
      <div>
        <strong>${escapeHtml(title)}</strong>
        ${subtitle ? `<br /><span style="font-size:12.5px;color:var(--text-muted);">${escapeHtml(subtitle)}</span>` : ''}
      </div>
    </div>
  `;
}

function renderErrorHtml(title, message, actionsHtml = '', variant = '') {
  return `
    <div class="error-box ${variant}">
      <strong>${escapeHtml(title)}</strong>
      <div>${escapeHtml(message)}</div>
      ${actionsHtml ? `<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">${actionsHtml}</div>` : ''}
    </div>
  `;
}

function renderPointSubtabsHtml(activeSubTab, rightMetaText = '') {
  const tab = (id, label) =>
    `<button type="button"${activeSubTab === id ? ' class="active"' : ''} data-action="subtab" data-subtab="${id}">${label}</button>`;
  return `
    <div class="subtab-row">
      <div class="segmented" role="tablist">
        ${tab('summary', 'Summary')}${tab('hourly', 'Hourly')}${tab('detailed', 'Detailed')}
      </div>
      ${rightMetaText ? `<span style="font-size:12px;color:var(--text-muted);">${escapeHtml(rightMetaText)}</span>` : ''}
    </div>
  `;
}

function zoneFeatureProps(nwsZoneId) {
  const feat = state.nwsZoneGeo?.polygons.features.find((f) => f.properties.zoneId === nwsZoneId);
  return feat ? feat.properties : null;
}

function computeGeometryBounds(geometry) {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  const walk = (coords) => {
    if (!Array.isArray(coords) || !coords.length) return;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      if (coords[0] < minLon) minLon = coords[0];
      if (coords[0] > maxLon) maxLon = coords[0];
      if (coords[1] < minLat) minLat = coords[1];
      if (coords[1] > maxLat) maxLat = coords[1];
    } else {
      for (const c of coords) walk(c);
    }
  };
  walk(geometry?.coordinates);
  if (!Number.isFinite(minLon)) return null;
  return {
    bounds: [
      [minLon, minLat],
      [maxLon, maxLat]
    ],
    center: [(minLon + maxLon) / 2, (minLat + maxLat) / 2]
  };
}

function indexAvalancheGeo(avData) {
  state.avalancheBoundsByZone = {};
  state.featureIdByEwaicZone = {};
  const labelFeatures = [];
  for (const feat of avData?.geojson?.features || []) {
    const zId = feat.properties?.ewaicZoneId;
    if (!zId) continue;
    state.featureIdByEwaicZone[zId] = feat.id;
    const geomBox = computeGeometryBounds(feat.geometry);
    if (geomBox) {
      state.avalancheBoundsByZone[zId] = geomBox.bounds;
      labelFeatures.push({
        type: 'Feature',
        properties: {
          ewaicZoneId: zId,
          shortLabel: feat.properties.shortName || feat.properties.name || zId
        },
        geometry: { type: 'Point', coordinates: geomBox.center }
      });
    }
  }
  state.avalancheLabelsGeo = { type: 'FeatureCollection', features: labelFeatures };
}

/* ---- Temporary on-map notice (auto-dismisses) ---- */
let mapNoticeTimer = 0;

function showMapNotice(message, ms = 5000) {
  dom.mapNotice.textContent = message;
  dom.mapNotice.classList.add('visible');
  clearTimeout(mapNoticeTimer);
  mapNoticeTimer = setTimeout(() => dom.mapNotice.classList.remove('visible'), ms);
}

/* ============================================================================
 * MapLibre GL JS Initialization & Brand Layers (Alpine Default)
 * ========================================================================== */

function createMap() {
  if (!window.maplibregl) return null; // CDN offline / blocked
  try {
    const mapOpts = {
      container: 'map',
      style: buildEwaicMapStyle(),
      minZoom: 4.8,
      maxZoom: 16.5,
      attributionControl: false
    };
    if (initUrl.camera) {
      mapOpts.center = [initUrl.camera.lon, initUrl.camera.lat];
      mapOpts.zoom = initUrl.camera.zoom;
      if (Number.isFinite(initUrl.camera.pitch)) mapOpts.pitch = initUrl.camera.pitch;
      if (Number.isFinite(initUrl.camera.bearing)) mapOpts.bearing = initUrl.camera.bearing;
    } else {
      mapOpts.bounds = REGION_PRESETS.all.bounds;
      mapOpts.fitBoundsOptions = { padding: REGION_PRESETS.all.padding };
    }
    const m = new maplibregl.Map(mapOpts);
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-left');
    m.addControl(new maplibregl.ScaleControl({ maxWidth: 110, unit: 'imperial' }), 'bottom-left');
    m.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    // Tile/style hiccups must never crash the app
    m.on('error', (e) => console.warn('Map error:', e?.error?.message || e));
    return m;
  } catch (err) {
    console.error('Map initialization failed:', err);
    return null;
  }
}

const map = createMap();
let mapStyleReady = Boolean(map && (map.isStyleLoaded?.() || map.loaded?.()));

function isMapReady() {
  return Boolean(map && (mapStyleReady || map.isStyleLoaded?.() || map.loaded?.()));
}

if (!map) {
  dom.mapEl.innerHTML = `
    <div class="map-fallback" role="alert">
      <div>
        <strong>The interactive map could not be loaded.</strong><br />
        Check your connection and reload the page. Forecast zone buttons and search still work.
      </div>
    </div>
  `;
}

let pinMarker = null;

function createJackalopePinElement() {
  const el = document.createElement('div');
  el.className = 'ewaic-pin-marker';
  el.setAttribute('aria-label', 'Selected point forecast jackalope marker (draggable)');
  el.innerHTML = `
    <div class="ewaic-pin-badge">
      <img src="./assets/jackalope-mascot.jpg" alt="EWAIC Jackalope Mascot" draggable="false" />
    </div>
    <div class="ewaic-pin-tail" aria-hidden="true"></div>
  `;
  return el;
}

function syncPointMarkerVisibility() {
  const show = Boolean(state.features.point);
  if (dom.searchBarWrap) dom.searchBarWrap.hidden = !show;
  if (!show) {
    dom.searchDropdown?.classList.remove('open');
    dom.searchInput?.setAttribute('aria-expanded', 'false');
  }
  if (pinMarker) {
    pinMarker.getElement().style.display = show ? '' : 'none';
  }
  dom.pinHint.classList.toggle('visible', Boolean(show && state.pinCoords));
  if (map) {
    map.getCanvas().style.cursor = show ? 'crosshair' : '';
  }
}

function placeOrMovePin(lat, lon) {
  state.pinCoords = { lat, lon };
  modelCtl?.sampleAt({ lng: lon, lat });
  if (!map) return;
  if (!pinMarker) {
    pinMarker = new maplibregl.Marker({
      element: createJackalopePinElement(),
      anchor: 'bottom',
      draggable: true
    })
      .setLngLat([lon, lat])
      .addTo(map);

    pinMarker.on('dragend', () => {
      const pos = pinMarker.getLngLat();
      selectPoint(pos.lat, pos.lng, { fly: false, fromDrag: true });
    });
  } else {
    pinMarker.setLngLat([lon, lat]);
  }
  syncPointMarkerVisibility();
}

const ZONE_LAYER_IDS = ['ewa-zones-fill', 'ewa-zones-casing', 'ewa-zones-outline', 'ewa-zones-label'];

function upsertGeoJsonSource(id, data) {
  const src = map.getSource(id);
  if (src) src.setData(data);
  else map.addSource(id, { type: 'geojson', data });
}

function getZoneLayerPaints() {
  if (!state.features.avalanche) {
    return {
      fill: { 'fill-color': '#F26511', 'fill-opacity': 0 },
      casing: {
        'line-color': 'rgba(255, 255, 255, 0.85)',
        'line-width': [
          'case',
          ['boolean', ['feature-state', 'selected'], false],
          5.5,
          ['boolean', ['feature-state', 'hover'], false],
          4.6,
          3.8
        ]
      },
      outline: {
        'line-color': ['case', ['boolean', ['feature-state', 'selected'], false], '#22130B', '#F26511'],
        'line-width': [
          'case',
          ['boolean', ['feature-state', 'selected'], false],
          3.2,
          ['boolean', ['feature-state', 'hover'], false],
          2.7,
          2.0
        ]
      }
    };
  }

  if (state.features.loops) {
    // Avalanche ON + Forecast Loops ON -> outline-only using official NAC dangerColor so weather colors stay undistorted
    return {
      fill: {
        'fill-color': ['coalesce', ['get', 'dangerColor'], '#888888'],
        'fill-opacity': 0
      },
      casing: {
        'line-color': 'rgba(255, 255, 255, 0.92)',
        'line-width': [
          'case',
          ['boolean', ['feature-state', 'selected'], false],
          6.6,
          ['boolean', ['feature-state', 'hover'], false],
          5.4,
          4.8
        ]
      },
      outline: {
        'line-color': [
          'case',
          ['boolean', ['get', 'warningActive'], false],
          '#ED1C24',
          ['coalesce', ['get', 'dangerColor'], '#888888']
        ],
        'line-width': [
          'case',
          ['boolean', ['feature-state', 'selected'], false],
          4.2,
          ['boolean', ['feature-state', 'hover'], false],
          3.2,
          2.8
        ]
      }
    };
  }

  // Avalanche ON + Forecast Loops OFF -> official NAC danger fill + crisp halo & outline
  return {
    fill: {
      'fill-color': ['coalesce', ['get', 'dangerColor'], '#888888'],
      'fill-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 0.52, 0.4]
    },
    casing: {
      'line-color': 'rgba(255, 255, 255, 0.9)',
      'line-width': [
        'case',
        ['boolean', ['feature-state', 'selected'], false],
        6.0,
        ['boolean', ['feature-state', 'hover'], false],
        4.8,
        3.8
      ]
    },
    outline: {
      'line-color': [
        'case',
        ['boolean', ['feature-state', 'selected'], false],
        '#22130B',
        ['boolean', ['get', 'warningActive'], false],
        '#ED1C24',
        ['coalesce', ['get', 'dangerColor'], '#666666']
      ],
      'line-width': [
        'case',
        ['boolean', ['feature-state', 'selected'], false],
        3.4,
        ['boolean', ['feature-state', 'hover'], false],
        2.8,
        2.2
      ]
    }
  };
}

function applyZoneLayerPaint() {
  if (!map) return;
  const paints = getZoneLayerPaints();
  if (map.getLayer('ewa-zones-fill')) {
    map.setPaintProperty('ewa-zones-fill', 'fill-color', paints.fill['fill-color']);
    map.setPaintProperty('ewa-zones-fill', 'fill-opacity', paints.fill['fill-opacity']);
  }
  if (map.getLayer('ewa-zones-casing')) {
    map.setPaintProperty('ewa-zones-casing', 'line-color', paints.casing['line-color']);
    map.setPaintProperty('ewa-zones-casing', 'line-width', paints.casing['line-width']);
  }
  if (map.getLayer('ewa-zones-outline')) {
    map.setPaintProperty('ewa-zones-outline', 'line-color', paints.outline['line-color']);
    map.setPaintProperty('ewa-zones-outline', 'line-width', paints.outline['line-width']);
  }
}

function addOrRefreshZoneLayers() {
  if (!isMapReady() || !state.avalancheData?.geojson) return;
  const basePaint = getZoneOverlayPaint();
  const paints = getZoneLayerPaints();
  const visibility = state.zonesVisible ? 'visible' : 'none';
  const lineLayout = { visibility, 'line-join': 'round', 'line-cap': 'round' };

  upsertGeoJsonSource('ewa-zones', state.avalancheData.geojson);
  upsertGeoJsonSource('ewa-zone-labels', state.avalancheLabelsGeo || { type: 'FeatureCollection', features: [] });

  // Insert zone layers underneath place labels so city/peak names stay sharp.
  // Keep ewa-zones-fill always present so hit-testing and model-loops beforeId() stay intact.
  const beforeLayerId = map.getLayer('water-name') ? 'water-name' : undefined;
  const addOnce = (layer, before) => {
    if (!map.getLayer(layer.id)) map.addLayer(layer, before);
  };

  addOnce({ id: 'ewa-zones-fill', type: 'fill', source: 'ewa-zones', layout: { visibility }, paint: paints.fill }, beforeLayerId);
  addOnce({ id: 'ewa-zones-casing', type: 'line', source: 'ewa-zones', layout: lineLayout, paint: paints.casing }, beforeLayerId);
  addOnce({ id: 'ewa-zones-outline', type: 'line', source: 'ewa-zones', layout: lineLayout, paint: paints.outline }, beforeLayerId);
  addOnce({
    id: 'ewa-zones-label',
    type: 'symbol',
    source: 'ewa-zone-labels',
    layout: {
      visibility,
      'text-field': ['get', 'shortLabel'],
      'text-font': ['Noto Sans Bold'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 5.5, 11, 9, 13.5, 12, 12],
      'text-line-height': 1.15,
      'text-allow-overlap': false,
      'text-padding': 4
    },
    paint: {
      ...basePaint.label,
      'text-opacity': ['interpolate', ['linear'], ['zoom'], 6, 0.95, 11.5, 0.72, 13, 0.35]
    }
  });

  applyZoneLayerPaint();
  syncSelectedZoneFeatureState();
}

function syncSelectedZoneFeatureState() {
  if (!map || !map.getSource('ewa-zones')) return;
  for (const [zId, fId] of Object.entries(state.featureIdByEwaicZone)) {
    map.setFeatureState({ source: 'ewa-zones', id: fId }, { selected: zId === state.selectedEwaicZoneId });
  }
}

function apply3dTerrainState() {
  if (!map || !map.getSource('terrarium-dem')) return;
  map.setTerrain(state.is3d ? { source: 'terrarium-dem', exaggeration: 1.45 } : null);
}

function setZonesVisibility(visible) {
  state.zonesVisible = visible;
  dom.toggleZonesBtn.classList.toggle('active-orange', visible);
  if (map) {
    for (const layerId of ZONE_LAYER_IDS) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
      }
    }
  }
  syncUrlNow();
}

/* ---- SNOTEL & Webcams MapLibre Layers ---- */

const SNOTEL_LAYER_IDS = ['ewa-snotel-circles', 'ewa-snotel-labels'];
const WEBCAM_LAYER_IDS = ['ewa-webcams-fov-fill', 'ewa-webcams-fov-rays', 'ewa-webcams-markers', 'ewa-webcams-labels'];

function buildSnotelGeoJson() {
  const list = Array.isArray(state.snotelCatalog) ? state.snotelCatalog : [];
  const snaps = state.snotelSnapshots || {};
  const mode = state.snotelLabelMode || 'depth';
  return {
    type: 'FeatureCollection',
    features: list
      .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))
      .map((s) => {
        const snap = snaps[s.triplet];
        const depthLabel = snap && snap.snowDepthIn != null ? `${Math.round(snap.snowDepthIn)}"` : '';
        const sweLabel = snap && snap.sweIn != null ? `${snap.sweIn.toFixed(1)}"` : '';
        const labelText = mode === 'name' ? s.name || '' : mode === 'swe' ? sweLabel : depthLabel;
        return {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
          properties: {
            triplet: s.triplet,
            name: s.name,
            elevationFt: s.elevationFt ?? null,
            zoneId: s.zoneId || '',
            depthLabel,
            sweLabel,
            labelText,
            isSelected: s.triplet === state.selectedSnotelTriplet
          }
        };
      })
  };
}

function addOrRefreshSnotelLayers() {
  if (!isMapReady() || !state.snotelCatalog) return;
  const visibility = state.features.snotel ? 'visible' : 'none';
  const isNameMode = state.snotelLabelMode === 'name';
  upsertGeoJsonSource('ewa-snotel', buildSnotelGeoJson());

  if (!map.getLayer('ewa-snotel-circles')) {
    map.addLayer({
      id: 'ewa-snotel-circles',
      type: 'circle',
      source: 'ewa-snotel',
      layout: { visibility },
      paint: {
        'circle-radius': ['case', ['boolean', ['get', 'isSelected'], false], 8.5, 6],
        'circle-color': ['case', ['boolean', ['get', 'isSelected'], false], '#F26511', '#0E7490'],
        'circle-stroke-color': '#FFFFFF',
        'circle-stroke-width': ['case', ['boolean', ['get', 'isSelected'], false], 2.5, 1.8]
      }
    });
  } else {
    map.setLayoutProperty('ewa-snotel-circles', 'visibility', visibility);
  }

  if (!map.getLayer('ewa-snotel-labels')) {
    map.addLayer({
      id: 'ewa-snotel-labels',
      type: 'symbol',
      source: 'ewa-snotel',
      layout: {
        visibility,
        'text-field': ['get', 'labelText'],
        'text-font': ['Noto Sans Bold'],
        'text-size': isNameMode ? 10.5 : 11,
        'text-offset': isNameMode ? [0, 1.3] : [0, -1.25],
        'text-allow-overlap': !isNameMode,
        'text-ignore-placement': false,
        'text-padding': isNameMode ? 3 : 1,
        'text-max-width': 10
      },
      paint: {
        'text-color': '#22130B',
        'text-halo-color': '#FFFFFF',
        'text-halo-width': 1.8
      }
    });
  } else {
    map.setLayoutProperty('ewa-snotel-labels', 'visibility', visibility);
    map.setLayoutProperty('ewa-snotel-labels', 'text-size', isNameMode ? 10.5 : 11);
    map.setLayoutProperty('ewa-snotel-labels', 'text-offset', isNameMode ? [0, 1.3] : [0, -1.25]);
    map.setLayoutProperty('ewa-snotel-labels', 'text-allow-overlap', !isNameMode);
    map.setLayoutProperty('ewa-snotel-labels', 'text-padding', isNameMode ? 3 : 1);
  }
}

function setSnotelLayersVisibility(visible) {
  if (!map) return;
  const vis = visible ? 'visible' : 'none';
  for (const id of SNOTEL_LAYER_IDS) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
  }
}

function addOrRefreshWebcamLayers() {
  if (!isMapReady() || !state.webcamsData?.cameras) return;
  const visibility = state.features.webcams ? 'visible' : 'none';
  const geo = buildWebcamGeoJson(state.webcamsData.cameras, state.selectedCamId, state.selectedViewId);

  upsertGeoJsonSource('ewa-webcams-fov', geo.fovPolygons);
  upsertGeoJsonSource('ewa-webcams-rays', geo.fovRays);
  upsertGeoJsonSource('ewa-webcams-points', geo.points);

  if (!map.getLayer('ewa-webcams-fov-fill')) {
    map.addLayer({
      id: 'ewa-webcams-fov-fill',
      type: 'fill',
      source: 'ewa-webcams-fov',
      layout: { visibility },
      paint: {
        'fill-color': [
          'case',
          ['boolean', ['get', 'isActiveView'], false],
          'rgba(242, 101, 17, 0.28)',
          'rgba(44, 82, 130, 0.16)'
        ]
      }
    });
  } else {
    map.setLayoutProperty('ewa-webcams-fov-fill', 'visibility', visibility);
  }

  if (!map.getLayer('ewa-webcams-fov-rays')) {
    map.addLayer({
      id: 'ewa-webcams-fov-rays',
      type: 'line',
      source: 'ewa-webcams-rays',
      layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['case', ['boolean', ['get', 'isActiveView'], false], '#F26511', '#2C5282'],
        'line-width': ['case', ['boolean', ['get', 'isActiveView'], false], 2.4, 1.3],
        'line-opacity': ['case', ['boolean', ['get', 'isActiveView'], false], 0.95, 0.7]
      }
    });
  } else {
    map.setLayoutProperty('ewa-webcams-fov-rays', 'visibility', visibility);
  }

  if (!map.getLayer('ewa-webcams-markers')) {
    map.addLayer({
      id: 'ewa-webcams-markers',
      type: 'circle',
      source: 'ewa-webcams-points',
      layout: { visibility },
      paint: {
        'circle-radius': ['case', ['boolean', ['get', 'isSelectedCam'], false], 8.5, 6.5],
        'circle-color': ['case', ['boolean', ['get', 'isSelectedCam'], false], '#F26511', '#22130B'],
        'circle-stroke-color': '#FFFFFF',
        'circle-stroke-width': ['case', ['boolean', ['get', 'isSelectedCam'], false], 2.5, 2.0]
      }
    });
  } else {
    map.setLayoutProperty('ewa-webcams-markers', 'visibility', visibility);
  }

  if (!map.getLayer('ewa-webcams-labels')) {
    map.addLayer({
      id: 'ewa-webcams-labels',
      type: 'symbol',
      source: 'ewa-webcams-points',
      minzoom: 8.5,
      layout: {
        visibility,
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Bold'],
        'text-size': 10.5,
        'text-offset': [0, 1.35],
        'text-allow-overlap': false,
        'text-padding': 3
      },
      paint: {
        'text-color': '#22130B',
        'text-halo-color': '#FFFFFF',
        'text-halo-width': 1.8
      }
    });
  } else {
    map.setLayoutProperty('ewa-webcams-labels', 'visibility', visibility);
  }
}

function setWebcamLayersVisibility(visible) {
  if (!map) return;
  const vis = visible ? 'visible' : 'none';
  for (const id of WEBCAM_LAYER_IDS) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
  }
}

const OBS_LAYER_IDS = ['ewa-obs-circles'];

function getActiveObsSource() {
  if (state.obsData?.mode === 'native' && state.obsData?.geojson) return state.obsData;
  if (state.obsDemoEnabled) return getDemoObservations();
  return null;
}

function addOrRefreshObsLayers() {
  if (!isMapReady()) return;
  const activeSrc = getActiveObsSource();
  const hasMarkers = Boolean(activeSrc?.geojson?.features?.length);
  const visibility = state.features.observations && hasMarkers ? 'visible' : 'none';
  const fc = hasMarkers
    ? {
        type: 'FeatureCollection',
        features: (activeSrc.geojson.features || []).map((f) => ({
          ...f,
          properties: {
            ...f.properties,
            isSelected: f.properties?.id === state.selectedObsId
          }
        }))
      }
    : { type: 'FeatureCollection', features: [] };

  upsertGeoJsonSource('ewa-obs', fc);

  if (!map.getLayer('ewa-obs-circles')) {
    map.addLayer({
      id: 'ewa-obs-circles',
      type: 'circle',
      source: 'ewa-obs',
      layout: { visibility },
      paint: {
        'circle-radius': ['case', ['boolean', ['get', 'isSelected'], false], 8.5, 6],
        'circle-color': [
          'case',
          ['boolean', ['get', 'isSelected'], false],
          '#F26511',
          ['boolean', ['get', 'hasAvalanches'], false],
          '#DC2626',
          '#7C3AED'
        ],
        'circle-stroke-color': '#FFFFFF',
        'circle-stroke-width': ['case', ['boolean', ['get', 'isSelected'], false], 2.5, 1.8]
      }
    });
  } else {
    map.setLayoutProperty('ewa-obs-circles', 'visibility', visibility);
  }
}

function setObsLayersVisibility(visible) {
  if (!map) return;
  const vis = visible && Boolean(getActiveObsSource()) ? 'visible' : 'none';
  for (const id of OBS_LAYER_IDS) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
  }
}

/* ---- Safety Shelters & Emergency Contact County MapLibre Layers ---- */

const SHELTER_ICON_ID = 'ewaic-shelter-icon';
const SHELTER_LAYER_IDS = ['ewa-shelter-selected', 'ewa-shelter-markers', 'ewa-shelter-labels'];
const COUNTY_LAYER_IDS = ['ewa-county-fill', 'ewa-county-line', 'ewa-county-selected', 'ewa-county-labels'];

function ensureShelterSprite() {
  if (!isMapReady() || map.hasImage?.(SHELTER_ICON_ID)) return;
  const c = document.createElement('canvas');
  c.width = 48;
  c.height = 48;
  const cx = c.getContext('2d');
  // Forest-green shield/badge with crisp white outline & white cabin silhouette
  cx.beginPath();
  cx.arc(24, 24, 20, 0, Math.PI * 2);
  cx.fillStyle = '#047857';
  cx.fill();
  cx.lineWidth = 3.5;
  cx.strokeStyle = '#FFFFFF';
  cx.stroke();

  // White cabin roof & body
  cx.fillStyle = '#FFFFFF';
  cx.beginPath();
  cx.moveTo(24, 11);
  cx.lineTo(36, 22);
  cx.lineTo(32, 22);
  cx.lineTo(32, 34);
  cx.lineTo(16, 34);
  cx.lineTo(16, 22);
  cx.lineTo(12, 22);
  cx.closePath();
  cx.fill();

  // Cabin doorway cutout
  cx.fillStyle = '#047857';
  cx.fillRect(21.5, 25, 5, 9);

  map.addImage(SHELTER_ICON_ID, cx.getImageData(0, 0, 48, 48), { pixelRatio: 2 });
}

function addOrRefreshShelterLayers() {
  if (!isMapReady() || !state.sheltersData?.geojson) return;
  ensureShelterSprite();
  const visibility = state.features.shelters ? 'visible' : 'none';
  const fc = {
    type: 'FeatureCollection',
    features: (state.sheltersData.geojson.features || []).map((f) => ({
      ...f,
      properties: {
        ...f.properties,
        isSelected: f.properties?.id === state.selectedShelterId
      }
    }))
  };
  upsertGeoJsonSource('ewa-shelters', fc);

  if (!map.getLayer('ewa-shelter-selected')) {
    map.addLayer({
      id: 'ewa-shelter-selected',
      type: 'circle',
      source: 'ewa-shelters',
      filter: ['==', ['get', 'isSelected'], true],
      layout: { visibility },
      paint: {
        'circle-radius': 15,
        'circle-color': 'rgba(242, 101, 17, 0.22)',
        'circle-stroke-color': '#F26511',
        'circle-stroke-width': 2.5
      }
    });
  } else {
    map.setLayoutProperty('ewa-shelter-selected', 'visibility', visibility);
  }

  if (!map.getLayer('ewa-shelter-markers')) {
    map.addLayer({
      id: 'ewa-shelter-markers',
      type: 'symbol',
      source: 'ewa-shelters',
      layout: {
        visibility,
        'icon-image': SHELTER_ICON_ID,
        'icon-size': ['case', ['boolean', ['get', 'isSelected'], false], 1.16, 0.94],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true
      }
    });
  } else {
    map.setLayoutProperty('ewa-shelter-markers', 'visibility', visibility);
  }

  if (!map.getLayer('ewa-shelter-labels')) {
    map.addLayer({
      id: 'ewa-shelter-labels',
      type: 'symbol',
      source: 'ewa-shelters',
      minzoom: 7.5,
      layout: {
        visibility,
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Bold'],
        'text-size': 10.5,
        'text-offset': [0, 1.55],
        'text-allow-overlap': false,
        'text-padding': 3
      },
      paint: {
        'text-color': '#064e3b',
        'text-halo-color': '#FFFFFF',
        'text-halo-width': 1.8
      }
    });
  } else {
    map.setLayoutProperty('ewa-shelter-labels', 'visibility', visibility);
  }
}

function setShelterLayersVisibility(visible) {
  if (!map) return;
  const vis = visible ? 'visible' : 'none';
  for (const id of SHELTER_LAYER_IDS) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
  }
}

function applyCountyLayerPaint() {
  if (!map || !map.getLayer('ewa-county-fill')) return;
  // Auto-switch to outline-only when Forecast Loops is ON so weather colors stay undistorted
  const fillOpacity = state.features.loops
    ? 0
    : ['case', ['boolean', ['get', 'isSelected'], false], 0.2, 0.08];
  map.setPaintProperty('ewa-county-fill', 'fill-opacity', fillOpacity);
}

function addOrRefreshCountyLayers() {
  if (!isMapReady() || !state.countiesData?.geojson) return;
  const visibility = state.features.emergency ? 'visible' : 'none';
  const fc = {
    type: 'FeatureCollection',
    features: (state.countiesData.geojson.features || []).map((f) => ({
      ...f,
      properties: {
        ...f.properties,
        isSelected: f.properties?.fips === state.selectedCountyFips
      }
    }))
  };
  upsertGeoJsonSource('ewa-counties', fc);
  upsertGeoJsonSource('ewa-county-labels', state.countiesData.labelGeojson || { type: 'FeatureCollection', features: [] });

  const beforeId = map.getLayer('ewa-zones-fill') ? 'ewa-zones-fill' : map.getLayer('water-name') ? 'water-name' : undefined;

  if (!map.getLayer('ewa-county-fill')) {
    map.addLayer(
      {
        id: 'ewa-county-fill',
        type: 'fill',
        source: 'ewa-counties',
        layout: { visibility },
        paint: {
          'fill-color': '#b91c1c',
          'fill-opacity': state.features.loops ? 0 : ['case', ['boolean', ['get', 'isSelected'], false], 0.2, 0.08]
        }
      },
      beforeId
    );
  } else {
    map.setLayoutProperty('ewa-county-fill', 'visibility', visibility);
    applyCountyLayerPaint();
  }

  if (!map.getLayer('ewa-county-line')) {
    map.addLayer(
      {
        id: 'ewa-county-line',
        type: 'line',
        source: 'ewa-counties',
        layout: { visibility, 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#991b1b',
          'line-width': 1.8,
          'line-opacity': 0.82,
          'line-dasharray': [4, 2]
        }
      },
      beforeId
    );
  } else {
    map.setLayoutProperty('ewa-county-line', 'visibility', visibility);
  }

  if (!map.getLayer('ewa-county-selected')) {
    map.addLayer(
      {
        id: 'ewa-county-selected',
        type: 'line',
        source: 'ewa-counties',
        filter: ['==', ['get', 'isSelected'], true],
        layout: { visibility, 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#b91c1c',
          'line-width': 3.4,
          'line-opacity': 0.96
        }
      },
      beforeId
    );
  } else {
    map.setLayoutProperty('ewa-county-selected', 'visibility', visibility);
  }

  if (!map.getLayer('ewa-county-labels')) {
    map.addLayer({
      id: 'ewa-county-labels',
      type: 'symbol',
      source: 'ewa-county-labels',
      layout: {
        visibility,
        'text-field': ['get', 'countyName'],
        'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 5.5, 10.5, 8.5, 12.5],
        'text-allow-overlap': false,
        'text-padding': 4
      },
      paint: {
        'text-color': '#7f1d1d',
        'text-halo-color': '#FFFFFF',
        'text-halo-width': 2
      }
    });
  } else {
    map.setLayoutProperty('ewa-county-labels', 'visibility', visibility);
  }
}

function setCountyLayersVisibility(visible) {
  if (!map) return;
  const vis = visible ? 'visible' : 'none';
  for (const id of COUNTY_LAYER_IDS) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
  }
}

/* ============================================================================
 * Map Interaction Handlers
 * ========================================================================== */

function syncAllMapLayers() {
  if (!isMapReady()) return;
  addOrRefreshZoneLayers();
  addOrRefreshSnotelLayers();
  addOrRefreshWebcamLayers();
  addOrRefreshObsLayers();
  addOrRefreshShelterLayers();
  addOrRefreshCountyLayers();
  apply3dTerrainState();
  map.getCanvas().style.cursor = state.features.point ? 'crosshair' : '';
}

function bindMapHandlers() {
  map.on('style.load', () => {
    mapStyleReady = true;
    syncAllMapLayers();
  });

  map.on('load', () => {
    mapStyleReady = true;
    syncAllMapLayers();
  });

  map.on('moveend', () => {
    if (state.hydrating || state.currentPage) return;
    state.userMovedMap = true;
    scheduleUrlSync();
  });

  // SNOTEL hover pointer & tooltip
  map.on('mousemove', 'ewa-snotel-circles', (e) => {
    if (!state.features.snotel || !e.features?.length) return;
    const p = e.features[0].properties || {};
    map.getCanvas().style.cursor = 'pointer';
    const depth = p.depthLabel ? ` · Snow ${escapeHtml(p.depthLabel)}` : '';
    const elev = p.elevationFt ? ` · ${Number(p.elevationFt).toLocaleString()} ft` : '';
    dom.mapHoverBanner.innerHTML = `<strong>SNOTEL: ${escapeHtml(p.name || 'Station')}</strong>${depth}${elev}`;
    dom.mapHoverBanner.classList.add('visible');
  });
  map.on('mouseleave', 'ewa-snotel-circles', () => {
    map.getCanvas().style.cursor = state.features.point ? 'crosshair' : '';
    dom.mapHoverBanner.classList.remove('visible');
  });

  // Webcam marker & FOV cone hover pointer & tooltip
  const onWebcamHover = (e) => {
    if (!state.features.webcams || !e.features?.length) return;
    const p = e.features[0].properties || {};
    map.getCanvas().style.cursor = 'pointer';
    const viewSuffix = p.label ? ` · ${escapeHtml(p.label)}` : '';
    dom.mapHoverBanner.innerHTML = `<strong>Webcam: ${escapeHtml(p.name || 'Camera')}</strong>${viewSuffix}`;
    dom.mapHoverBanner.classList.add('visible');
  };
  const onWebcamLeave = () => {
    map.getCanvas().style.cursor = state.features.point ? 'crosshair' : '';
    dom.mapHoverBanner.classList.remove('visible');
  };
  map.on('mousemove', 'ewa-webcams-markers', onWebcamHover);
  map.on('mouseleave', 'ewa-webcams-markers', onWebcamLeave);
  map.on('mousemove', 'ewa-webcams-fov-fill', onWebcamHover);
  map.on('mouseleave', 'ewa-webcams-fov-fill', onWebcamLeave);

  // Native Observation marker hover pointer & tooltip
  map.on('mousemove', 'ewa-obs-circles', (e) => {
    if (!state.features.observations || !e.features?.length) return;
    const p = e.features[0].properties || {};
    map.getCanvas().style.cursor = 'pointer';
    const dt = p.observedAt ? ` · ${escapeHtml(formatMountainTime(p.observedAt))}` : '';
    dom.mapHoverBanner.innerHTML = `<strong>Observation: ${escapeHtml(p.locationName || 'Field Report')}</strong>${dt}`;
    dom.mapHoverBanner.classList.add('visible');
  });
  map.on('mouseleave', 'ewa-obs-circles', () => {
    map.getCanvas().style.cursor = state.features.point ? 'crosshair' : '';
    dom.mapHoverBanner.classList.remove('visible');
  });

  // Shelter marker hover pointer & tooltip
  map.on('mousemove', 'ewa-shelter-markers', (e) => {
    if (!state.features.shelters || !e.features?.length) return;
    const p = e.features[0].properties || {};
    map.getCanvas().style.cursor = 'pointer';
    const sub = [p.county, p.trail ? `Trail ${p.trail}` : ''].filter(Boolean).join(' · ');
    dom.mapHoverBanner.innerHTML = `<strong>Shelter: ${escapeHtml(p.name || 'Safety Shelter')}</strong>${sub ? ` · ${escapeHtml(sub)}` : ''}`;
    dom.mapHoverBanner.classList.add('visible');
  });
  map.on('mouseleave', 'ewa-shelter-markers', () => {
    map.getCanvas().style.cursor = state.features.point ? 'crosshair' : '';
    dom.mapHoverBanner.classList.remove('visible');
  });

  // County emergency polygon hover pointer & tooltip
  map.on('mousemove', 'ewa-county-fill', (e) => {
    if (!state.features.emergency || !e.features?.length) return;
    const topLayers = [
      ...(state.features.snotel ? ['ewa-snotel-circles'] : []),
      ...(state.features.webcams ? ['ewa-webcams-markers', 'ewa-webcams-fov-fill'] : []),
      ...(state.features.shelters ? ['ewa-shelter-markers'] : []),
      ...(state.features.observations && Boolean(getActiveObsSource()) ? ['ewa-obs-circles'] : [])
    ].filter((id) => map.getLayer(id));
    if (topLayers.length && map.queryRenderedFeatures(e.point, { layers: topLayers }).length) return;
    const p = e.features[0].properties || {};
    map.getCanvas().style.cursor = state.features.point ? 'crosshair' : 'pointer';
    dom.mapHoverBanner.innerHTML = `<strong>${escapeHtml(p.countyName || 'County')}</strong> · Radio Ch ${escapeHtml(p.radioChannel || EMERGENCY_RADIO_CHANNEL)} — Click for Emergency Contact`;
    dom.mapHoverBanner.classList.add('visible');
  });
  map.on('mouseleave', 'ewa-county-fill', () => {
    map.getCanvas().style.cursor = state.features.point ? 'crosshair' : '';
    dom.mapHoverBanner.classList.remove('visible');
  });

  map.on('mousemove', 'ewa-zones-fill', (e) => {
    if (!e.features || !e.features.length) return;
    const feat = e.features[0];
    // Don't override pointer/tooltip if hovering a SNOTEL, Webcam, Shelter, or Observation feature on top
    const topLayers = [
      ...(state.features.snotel ? ['ewa-snotel-circles'] : []),
      ...(state.features.webcams ? ['ewa-webcams-markers', 'ewa-webcams-fov-fill'] : []),
      ...(state.features.shelters ? ['ewa-shelter-markers'] : []),
      ...(state.features.observations && Boolean(getActiveObsSource()) ? ['ewa-obs-circles'] : [])
    ].filter((id) => map.getLayer(id));
    if (topLayers.length && map.queryRenderedFeatures(e.point, { layers: topLayers }).length) return;

    map.getCanvas().style.cursor = state.features.point
      ? 'crosshair'
      : state.features.avalanche || state.features.zone
        ? 'pointer'
        : '';

    if (state.hoveredFeatureId !== null && state.hoveredFeatureId !== feat.id) {
      map.setFeatureState({ source: 'ewa-zones', id: state.hoveredFeatureId }, { hover: false });
    }
    state.hoveredFeatureId = feat.id;
    map.setFeatureState({ source: 'ewa-zones', id: feat.id }, { hover: true });

    const zoneName = feat.properties?.name || feat.properties?.shortName || 'Forecast Zone';
    const dangerSuffix = state.features.avalanche && feat.properties?.dangerLabel ? ` · ${escapeHtml(feat.properties.dangerLabel)}` : '';
    let actionHint = '';
    if (state.features.point) actionHint = ' — Click for Point Forecast';
    else if (state.features.avalanche && state.features.zone) actionHint = ' — Click for Avalanche & Zone Forecast';
    else if (state.features.avalanche) actionHint = ' — Click for Avalanche Conditions';
    else if (state.features.zone) actionHint = ' — Click for Zone Forecast';
    dom.mapHoverBanner.innerHTML = `<strong>${escapeHtml(zoneName)}</strong>${dangerSuffix}${actionHint}`;
    dom.mapHoverBanner.classList.add('visible');
  });

  map.on('mouseleave', 'ewa-zones-fill', () => {
    map.getCanvas().style.cursor = state.features.point ? 'crosshair' : '';
    if (state.hoveredFeatureId !== null && map.getSource('ewa-zones')) {
      map.setFeatureState({ source: 'ewa-zones', id: state.hoveredFeatureId }, { hover: false });
    }
    state.hoveredFeatureId = null;
    dom.mapHoverBanner.classList.remove('visible');
  });

  // Map click priority:
  // 1. SNOTEL markers (when snotel ON)
  // 2. Webcam markers / FOV cones (when webcams ON)
  // 3. Jackalope Point Forecast (when point ON)
  // 4. Zone / Avalanche polygons (when avalanche || zone ON)
  map.on('click', (e) => {
    if (state.features.snotel) {
      const snotelLayers = SNOTEL_LAYER_IDS.filter((id) => map.getLayer(id));
      const snotelHits = snotelLayers.length ? map.queryRenderedFeatures(e.point, { layers: snotelLayers }) : [];
      if (snotelHits.length && snotelHits[0].properties?.triplet) {
        selectSnotelStation(snotelHits[0].properties.triplet, { fly: false });
        return;
      }
    }

    if (state.features.webcams) {
      if (map.getLayer('ewa-webcams-markers')) {
        const markerHits = map.queryRenderedFeatures(e.point, { layers: ['ewa-webcams-markers'] });
        if (markerHits.length && markerHits[0].properties?.camId) {
          selectWebcam(markerHits[0].properties.camId, null, { fly: false });
          return;
        }
      }
      if (map.getLayer('ewa-webcams-fov-fill')) {
        const fovHits = map.queryRenderedFeatures(e.point, { layers: ['ewa-webcams-fov-fill'] });
        if (fovHits.length && fovHits[0].properties?.camId) {
          selectWebcam(fovHits[0].properties.camId, fovHits[0].properties.viewId || null, { fly: false });
          return;
        }
      }
    }

    if (state.features.shelters && map.getLayer('ewa-shelter-markers')) {
      const shelterHits = map.queryRenderedFeatures(e.point, { layers: ['ewa-shelter-markers'] });
      if (shelterHits.length && shelterHits[0].properties?.id) {
        selectShelter(shelterHits[0].properties.id, { fly: false });
        return;
      }
    }

    if (state.features.observations && Boolean(getActiveObsSource()) && map.getLayer('ewa-obs-circles')) {
      const obsHits = map.queryRenderedFeatures(e.point, { layers: ['ewa-obs-circles'] });
      if (obsHits.length && obsHits[0].properties?.id) {
        selectObservation(obsHits[0].properties.id, { fly: false });
        return;
      }
    }

    if (state.features.point) {
      selectPoint(e.lngLat.lat, e.lngLat.lng, { fly: false });
      return;
    }

    if (state.features.emergency && map.getLayer('ewa-county-fill')) {
      const countyHits = map.queryRenderedFeatures(e.point, { layers: ['ewa-county-fill'] });
      if (countyHits.length && countyHits[0].properties?.fips) {
        selectCounty(countyHits[0].properties.fips, { fly: false });
        return;
      }
    }

    if (state.features.avalanche || state.features.zone) {
      const clickedEwaicId = state.avalancheData?.geojson
        ? findEwaicZoneAtPoint(e.lngLat.lng, e.lngLat.lat, state.avalancheData.geojson)
        : null;
      if (clickedEwaicId) {
        const clickedNwsId = state.nwsZoneGeo?.polygons
          ? findFeatureAtPoint(e.lngLat.lng, e.lngLat.lat, state.nwsZoneGeo.polygons, 'zoneId')
          : null;
        selectEwaicZone(clickedEwaicId, { nwsZoneId: clickedNwsId, fly: false });
      }
    }
  });
}

if (map) bindMapHandlers();

/* ============================================================================
 * Portal Toggles, Collapsible Drawer & Core Actions
 * ========================================================================== */

let mapResizeTimer = 0;
let urlSyncTimer = 0;
let shareToastTimer = 0;
let notifyEmbedHeight = () => {};

function toUrlTab(tab) {
  if (!tab) return null;
  if (tab === 'webcam') return 'webcams';
  if (tab === 'zone') return state.features.avalanche && !state.features.zone ? 'avalanche' : 'zone';
  return tab;
}

function fromUrlTab(urlTab) {
  if (!urlTab) return null;
  if (urlTab === 'webcams') return 'webcam';
  if (urlTab === 'avalanche') return 'zone';
  return urlTab;
}

function getCurrentUrlState({ includeCamera = false } = {}) {
  const out = {
    page: state.currentPage || '',
    embed: state.isEmbed
  };
  if (out.page) return out;

  out.zone = state.selectedEwaicZoneId || null;
  out.features = Object.entries(state.features)
    .filter(([, on]) => Boolean(on))
    .map(([k]) => k);
  out.activeTab = state.drawerOpen ? toUrlTab(state.activePanelTab) : null;

  if ((includeCamera || state.userMovedMap) && map) {
    const c = map.getCenter();
    out.camera = {
      lat: c.lat,
      lon: c.lng,
      zoom: map.getZoom(),
      pitch: map.getPitch(),
      bearing: map.getBearing()
    };
  }

  if (state.is3d) out.terrain3d = true;
  if (!state.zonesVisible) out.showZones = false;

  if (state.features.loops && state.loopKey) {
    out.loopKey = state.loopKey;
    if (Number.isInteger(state.loopFrame) && state.loopFrame > 0) out.loopFrame = state.loopFrame;
  }

  if (state.features.snotel) {
    if (state.selectedSnotelTriplet) out.snotelId = state.selectedSnotelTriplet;
    if (state.snotelLabelMode && state.snotelLabelMode !== 'depth') out.snotelLabel = state.snotelLabelMode;
  }

  if (state.features.webcams && state.selectedCamId) {
    out.webcamId = state.selectedCamId;
    const cam = (state.webcamsData?.cameras || []).find((c) => c.id === state.selectedCamId);
    const views = Array.isArray(cam?.views) ? cam.views : [];
    const vIdx = views.findIndex((v) => v.id === state.selectedViewId);
    if (vIdx > 0) out.webcamViewIdx = vIdx;
  }

  if (state.features.point && state.pinCoords) {
    out.pointLatLon = { lat: state.pinCoords.lat, lon: state.pinCoords.lon };
  }

  if (state.features.zone && state.selectedNwsZoneId) {
    out.nwsZoneId = state.selectedNwsZoneId;
  }

  if (state.features.shelters && state.selectedShelterId) {
    out.shelterId = state.selectedShelterId;
  }

  if (state.features.emergency && state.selectedCountyFips) {
    out.countyFips = state.selectedCountyFips;
  }

  return out;
}

function syncUrlNow({ push = false } = {}) {
  if (state.hydrating) return;
  syncUrlState(getCurrentUrlState(), { push });
}

function scheduleUrlSync() {
  if (state.hydrating) return;
  clearTimeout(urlSyncTimer);
  urlSyncTimer = setTimeout(() => syncUrlNow({ push: false }), 350);
}

function resizeMapSmooth() {
  if (!map) return;
  requestAnimationFrame(() => {
    map.resize();
    notifyEmbedHeight();
  });
  clearTimeout(mapResizeTimer);
  mapResizeTimer = setTimeout(() => {
    map.resize();
    notifyEmbedHeight();
  }, 220);
}

function syncHeaderToggles() {
  const setToggle = (el, on) => {
    if (!el) return;
    el.classList.toggle('active', on);
    el.setAttribute('aria-pressed', String(on));
  };
  setToggle(dom.toggleAvalanche, state.features.avalanche);
  setToggle(dom.toggleObservations, state.features.observations);
  setToggle(dom.toggleSnotel, state.features.snotel);
  setToggle(dom.toggleWebcams, state.features.webcams);
  setToggle(dom.toggleLoops, state.features.loops);
  setToggle(dom.togglePoint, state.features.point);
  setToggle(dom.toggleZone, state.features.zone);
  setToggle(dom.toggleShelters, state.features.shelters);
  setToggle(dom.toggleEmergency, state.features.emergency);
  scheduleUrlSync();
}

function syncDrawerTabs() {
  const showPoint = state.features.point;
  const showZone = state.features.avalanche || state.features.zone;
  const showSnotel = state.features.snotel;
  const showWebcam = state.features.webcams;
  const showObs = state.features.observations;
  const showShelters = state.features.shelters;
  const showEmergency = state.features.emergency;
  dom.tabPoint.hidden = !showPoint;
  dom.tabZone.hidden = !showZone;
  if (dom.tabSnotel) dom.tabSnotel.hidden = !showSnotel;
  if (dom.tabWebcam) dom.tabWebcam.hidden = !showWebcam;
  if (dom.tabObservations) dom.tabObservations.hidden = !showObs;
  if (dom.tabShelters) dom.tabShelters.hidden = !showShelters;
  if (dom.tabEmergency) dom.tabEmergency.hidden = !showEmergency;
  if (dom.tabZoneLabel) {
    dom.tabZoneLabel.textContent =
      state.features.avalanche && state.features.zone
        ? 'Zone & Avalanche'
        : state.features.avalanche
          ? 'Avalanche Forecast'
          : 'Zone Forecast';
  }
}

function pickFallbackDrawerTab() {
  if (state.features.point) return 'point';
  if (state.features.zone || (state.features.avalanche && state.selectedEwaicZoneId)) return 'zone';
  if (state.features.observations) return 'observations';
  if (state.features.snotel && state.selectedSnotelTriplet) return 'snotel';
  if (state.features.webcams && state.selectedCamId) return 'webcam';
  if (state.features.shelters) return 'shelters';
  if (state.features.emergency) return 'emergency';
  return null;
}

async function setSheltersEnabled(enabled) {
  state.features.shelters = Boolean(enabled);
  syncHeaderToggles();
  syncDrawerTabs();

  if (state.features.shelters) {
    if (!state.sheltersData && !state.sheltersLoading) {
      state.sheltersLoading = true;
      openDrawer('shelters');
      try {
        state.sheltersData = await loadSafetyShelters();
        addOrRefreshShelterLayers();
      } catch (err) {
        console.warn('Failed to load safety shelters:', err);
      } finally {
        state.sheltersLoading = false;
      }
    } else {
      addOrRefreshShelterLayers();
      setShelterLayersVisibility(true);
      openDrawer('shelters');
    }

    if (state.pendingShelterId) {
      const targetId = state.pendingShelterId;
      state.pendingShelterId = null;
      selectShelter(targetId, { fly: !state.hasUrlCamera });
    } else if (state.drawerOpen && state.activePanelTab === 'shelters') {
      renderPanel();
    }
  } else {
    setShelterLayersVisibility(false);
    reconcileDrawerAfterToggleOff('shelters');
  }
  resizeMapSmooth();
}

function reconcileSafetySelectionForZone(ewaicZoneId) {
  if (!ewaicZoneId) return;
  if (state.selectedShelterId) {
    const sh = state.sheltersData?.byId?.[state.selectedShelterId];
    if (sh && sh.zoneId && sh.zoneId !== ewaicZoneId) {
      state.selectedShelterId = null;
      addOrRefreshShelterLayers();
    }
  }
  if (state.selectedCountyFips) {
    const ct = state.countiesData?.byFips?.[state.selectedCountyFips];
    if (ct && Array.isArray(ct.zones) && !ct.zones.includes(ewaicZoneId)) {
      state.selectedCountyFips = null;
      addOrRefreshCountyLayers();
    }
  }
}

function selectShelter(shelterId, { fly = true } = {}) {
  const shelter = state.sheltersData?.byId?.[shelterId] || null;
  if (!shelter) return;
  if (state.selectedEwaicZoneId && shelter.zoneId && shelter.zoneId !== state.selectedEwaicZoneId) {
    state.selectedEwaicZoneId = AVALANCHE_ZONE_BY_ID[shelter.zoneId] ? shelter.zoneId : null;
    syncSelectedZoneFeatureState();
    updateZoneChipHighlights();
  }
  state.selectedShelterId = shelter.id;
  addOrRefreshShelterLayers();
  if (fly && map && Number.isFinite(shelter.lat) && Number.isFinite(shelter.lon)) {
    map.flyTo({ center: [shelter.lon, shelter.lat], zoom: Math.max(map.getZoom(), 11.2), duration: 750 });
  }
  openDrawer('shelters');
  syncUrlNow();
}

async function setEmergencyEnabled(enabled) {
  state.features.emergency = Boolean(enabled);
  syncHeaderToggles();
  syncDrawerTabs();

  if (state.features.emergency) {
    if (!state.countiesData && !state.countiesLoading) {
      state.countiesLoading = true;
      openDrawer('emergency');
      try {
        state.countiesData = await loadSafetyCounties();
        addOrRefreshCountyLayers();
      } catch (err) {
        console.warn('Failed to load county emergency data:', err);
      } finally {
        state.countiesLoading = false;
      }
    } else {
      addOrRefreshCountyLayers();
      setCountyLayersVisibility(true);
      openDrawer('emergency');
    }

    if (state.pendingCountyFips) {
      const targetFips = state.pendingCountyFips;
      state.pendingCountyFips = null;
      selectCounty(targetFips, { fly: !state.hasUrlCamera });
    } else if (state.drawerOpen && state.activePanelTab === 'emergency') {
      renderPanel();
    }
  } else {
    setCountyLayersVisibility(false);
    reconcileDrawerAfterToggleOff('emergency');
  }
  resizeMapSmooth();
}

function selectCounty(fips, { fly = false } = {}) {
  const key = String(fips || '').trim();
  const county = state.countiesData?.byFips?.[key] || null;
  if (!county) return;
  if (state.selectedEwaicZoneId && Array.isArray(county.zones) && !county.zones.includes(state.selectedEwaicZoneId)) {
    const nextZone = county.zones.length === 1 && AVALANCHE_ZONE_BY_ID[county.zones[0]] ? county.zones[0] : null;
    state.selectedEwaicZoneId = nextZone;
    syncSelectedZoneFeatureState();
    updateZoneChipHighlights();
  }
  state.selectedCountyFips = county.fips;
  addOrRefreshCountyLayers();
  if (fly && map) {
    const feat = (state.countiesData.geojson.features || []).find((f) => f.properties?.fips === county.fips);
    const box = feat ? computeGeometryBounds(feat.geometry) : null;
    if (box) map.fitBounds(box.bounds, { padding: 48, maxZoom: 9.5, duration: 750 });
  }
  openDrawer('emergency');
  syncUrlNow();
}

async function loadAvalancheProductForZone(ewaicZoneId) {
  if (!state.features.avalanche || !ewaicZoneId) return;
  const av = state.avalancheData?.byZoneId?.[ewaicZoneId];
  if (!av || !av.productId) {
    state.avProductLoading = false;
    state.avProductError = null;
    if (state.avProductDetail?.ewaicZoneId !== ewaicZoneId) state.avProductDetail = null;
    return;
  }
  if (state.avProductDetail?.productId === av.productId && state.avProductDetail?.ewaicZoneId === ewaicZoneId) {
    return;
  }
  const reqSeq = ++state.avProductRequestSeq;
  state.avProductLoading = true;
  state.avProductError = null;
  state.avDangerDay = 'current';
  if (state.drawerOpen && state.activePanelTab === 'zone') renderPanel();

  try {
    const product = await fetchAvalancheProductDetail(av.productId);
    if (reqSeq !== state.avProductRequestSeq || !state.features.avalanche || state.selectedEwaicZoneId !== ewaicZoneId) {
      return;
    }
    state.avProductDetail = { ewaicZoneId, productId: av.productId, data: product };
    state.avProductLoading = false;
    if (state.drawerOpen && state.activePanelTab === 'zone') renderPanel();
  } catch (err) {
    if (reqSeq !== state.avProductRequestSeq || !state.features.avalanche || state.selectedEwaicZoneId !== ewaicZoneId) {
      return;
    }
    state.avProductLoading = false;
    state.avProductError = err.message || 'Could not load full NAC forecast detail.';
    if (state.drawerOpen && state.activePanelTab === 'zone') renderPanel();
  }
}

async function setObservationsEnabled(enabled) {
  state.features.observations = Boolean(enabled);
  syncHeaderToggles();
  syncDrawerTabs();

  if (state.features.observations) {
    if (!state.obsData && !state.obsLoading) {
      state.obsLoading = true;
      openDrawer('observations');
      try {
        const res = await fetchObservations({ days: 14 });
        if (!state.features.observations) return;
        state.obsData = res;
        addOrRefreshObsLayers();
      } catch (err) {
        console.warn('Observations load fallback:', err);
      } finally {
        state.obsLoading = false;
        if (state.features.observations && state.drawerOpen && state.activePanelTab === 'observations') {
          renderPanel();
        }
      }
    } else {
      addOrRefreshObsLayers();
      setObsLayersVisibility(true);
      openDrawer('observations');
    }
  } else {
    state.obsRequestSeq++;
    state.obsDemoEnabled = false;
    state.selectedObsId = null;
    state.obsDetail = null;
    setObsLayersVisibility(false);
    if (map && map.getSource('ewa-obs')) {
      map.getSource('ewa-obs').setData({ type: 'FeatureCollection', features: [] });
    }
    reconcileDrawerAfterToggleOff('observations');
    if (state.drawerOpen && state.activePanelTab === 'observations') renderPanel();
  }
  resizeMapSmooth();
}

async function selectObservation(obsId, { fly = false } = {}) {
  if (!obsId) return;
  const activeSrc = getActiveObsSource();
  const obs = activeSrc?.byId?.[obsId] || null;
  state.selectedObsId = obsId;
  state.obsDetail = obs;
  addOrRefreshObsLayers();

  if (fly && map && obs && Number.isFinite(obs.lat) && Number.isFinite(obs.lon)) {
    map.flyTo({ center: [obs.lon, obs.lat], zoom: Math.max(map.getZoom(), 10.5), duration: 750 });
  }

  openDrawer('observations');

  // Never hit NAC detail API for synthetic demo preview items
  if (obs?.isDemo) {
    state.obsDetailLoading = false;
    renderPanel();
    return;
  }

  const reqSeq = ++state.obsRequestSeq;
  state.obsDetailLoading = true;
  renderPanel();
  try {
    const res = await fetchObservationDetail(obsId);
    if (reqSeq !== state.obsRequestSeq || state.selectedObsId !== obsId || !state.features.observations) return;
    if (res.mode === 'native' && res.observation) {
      state.obsDetail = res.observation;
    }
  } finally {
    if (reqSeq === state.obsRequestSeq && state.selectedObsId === obsId) {
      state.obsDetailLoading = false;
      if (state.drawerOpen && state.activePanelTab === 'observations') renderPanel();
    }
  }
}

function reconcileDrawerAfterToggleOff(turnedOffTab) {
  if (!state.drawerOpen || state.activePanelTab !== turnedOffTab) return;
  const fallback = pickFallbackDrawerTab();
  if (fallback) {
    setActivePanelTab(fallback, { load: fallback === 'zone' ? state.features.zone : true });
  } else {
    setDrawerOpen(false);
  }
}

function updateSnotelBar() {
  if (dom.snotelBar) dom.snotelBar.hidden = !state.features.snotel;
}

async function setSnotelEnabled(enabled) {
  state.features.snotel = Boolean(enabled);
  syncHeaderToggles();
  syncDrawerTabs();
  updateSnotelBar();

  if (state.features.snotel) {
    if (!state.snotelCatalog && !state.snotelLoadingCatalog) {
      state.snotelLoadingCatalog = true;
      try {
        const stations = await fetchSnotelCatalog();
        state.snotelCatalog = stations;
        addOrRefreshSnotelLayers();

        // Fetch 3-day snapshots in background to populate snow-depth map labels
        fetchSnotelSnapshots(stations)
          .then((snaps) => {
            state.snotelSnapshots = snaps;
            addOrRefreshSnotelLayers();
            if (state.drawerOpen && state.activePanelTab === 'snotel') renderPanel();
          })
          .catch(() => {});
      } catch (err) {
        console.warn('Failed to load SNOTEL catalog:', err);
      } finally {
        state.snotelLoadingCatalog = false;
      }
    } else {
      addOrRefreshSnotelLayers();
      setSnotelLayersVisibility(true);
    }
    if (state.pendingSnotelId) {
      const target = state.pendingSnotelId;
      state.pendingSnotelId = null;
      selectSnotelStation(target, { fly: !state.hasUrlCamera });
    } else if (state.selectedSnotelTriplet) {
      openDrawer('snotel');
    }
  } else {
    setSnotelLayersVisibility(false);
    reconcileDrawerAfterToggleOff('snotel');
  }
  resizeMapSmooth();
}

async function setWebcamsEnabled(enabled) {
  state.features.webcams = Boolean(enabled);
  syncHeaderToggles();
  syncDrawerTabs();

  if (state.features.webcams) {
    if (!state.webcamsData && !state.webcamsLoading) {
      state.webcamsLoading = true;
      try {
        state.webcamsData = await fetchWebcams();
        addOrRefreshWebcamLayers();
      } catch (err) {
        console.warn('Failed to load Webcams:', err);
      } finally {
        state.webcamsLoading = false;
      }
    } else {
      addOrRefreshWebcamLayers();
      setWebcamLayersVisibility(true);
    }
    if (state.pendingWebcamId) {
      const targetCam = state.pendingWebcamId;
      const targetIdx = state.pendingWebcamViewIdx;
      state.pendingWebcamId = null;
      state.pendingWebcamViewIdx = null;
      const camObj = (state.webcamsData?.cameras || []).find((c) => c.id === targetCam);
      const viewObj =
        camObj && Number.isInteger(targetIdx) && camObj.views?.[targetIdx] ? camObj.views[targetIdx] : null;
      selectWebcam(targetCam, viewObj?.id || null, { fly: !state.hasUrlCamera });
    } else if (state.selectedCamId) {
      openDrawer('webcam');
    }
  } else {
    setWebcamLayersVisibility(false);
    reconcileDrawerAfterToggleOff('webcam');
  }
  resizeMapSmooth();
}

async function selectSnotelStation(triplet, { fly = false } = {}) {
  if (!triplet) return;
  const station = (state.snotelCatalog || []).find((s) => s.triplet === triplet);
  state.selectedSnotelTriplet = triplet;
  addOrRefreshSnotelLayers();

  if (fly && map && station && Number.isFinite(station.lat) && Number.isFinite(station.lon)) {
    map.flyTo({ center: [station.lon, station.lat], zoom: Math.max(map.getZoom(), 10.5), duration: 750 });
  }

  openDrawer('snotel');
  await loadSnotelDetail(triplet);
}

async function loadSnotelDetail(triplet) {
  const reqSeq = ++state.snotelRequestSeq;
  state.snotelDetailLoading = true;
  state.snotelDetailError = null;
  if (state.snotelDetail?.triplet !== triplet) state.snotelDetail = null;
  renderPanel();

  try {
    const detail = await fetchSnotelStationDetail(triplet);
    if (reqSeq !== state.snotelRequestSeq || state.selectedSnotelTriplet !== triplet) return;
    state.snotelDetail = detail;
    state.snotelDetailLoading = false;
    renderPanel();
  } catch (err) {
    if (reqSeq !== state.snotelRequestSeq || state.selectedSnotelTriplet !== triplet) return;
    state.snotelDetailLoading = false;
    state.snotelDetailError = err.message || 'Unable to load NRCS SNOTEL station telemetry.';
    renderPanel();
  }
}

function selectWebcam(camId, viewId = null, { fly = false } = {}) {
  const cameras = state.webcamsData?.cameras || [];
  const cam = cameras.find((c) => c.id === camId);
  if (!cam) return;

  const views = Array.isArray(cam.views) ? cam.views : [];
  const chosenView =
    (viewId && views.find((v) => v.id === viewId)) ||
    (state.selectedCamId === camId && views.find((v) => v.id === state.selectedViewId)) ||
    views[0] ||
    null;

  state.selectedCamId = cam.id;
  state.selectedViewId = chosenView ? chosenView.id : null;
  addOrRefreshWebcamLayers();

  if (fly && map && Number.isFinite(cam.lat) && Number.isFinite(cam.lon)) {
    map.flyTo({ center: [cam.lon, cam.lat], zoom: Math.max(map.getZoom(), 10.5), duration: 750 });
  }

  openDrawer('webcam');
}

function selectWebcamView(viewId) {
  if (!state.selectedCamId || !viewId) return;
  state.selectedViewId = viewId;
  addOrRefreshWebcamLayers();
  renderPanel();
  syncUrlNow();
}

function updateAvalancheLegend() {
  if (dom.avalancheLegend) dom.avalancheLegend.hidden = !state.features.avalanche;
  if (dom.avalancheOutlineNote) dom.avalancheOutlineNote.hidden = !(state.features.avalanche && state.features.loops);
}

function setAvalancheEnabled(enabled) {
  state.features.avalanche = Boolean(enabled);
  if (state.features.avalanche && !state.zonesVisible) {
    setZonesVisibility(true);
  }
  syncHeaderToggles();
  syncDrawerTabs();
  updateAvalancheLegend();
  applyZoneLayerPaint();

  if (state.features.avalanche) {
    // On All Zones, keep map full-width with shaded polygons + legend; if a specific zone is already selected, open its Avalanche forecast
    if (state.selectedEwaicZoneId) {
      openDrawer('zone', { load: state.features.zone });
      loadAvalancheProductForZone(state.selectedEwaicZoneId);
    } else if (state.drawerOpen) {
      renderPanel();
    }
  } else {
    state.avProductRequestSeq++;
    state.avProductLoading = false;
    if (state.drawerOpen && state.activePanelTab === 'zone') {
      if (state.features.zone) renderPanel();
      else reconcileDrawerAfterToggleOff('zone');
    }
  }
  resizeMapSmooth();
}

function setPointEnabled(enabled) {
  state.features.point = Boolean(enabled);
  syncPointMarkerVisibility();
  syncHeaderToggles();
  syncDrawerTabs();

  if (state.features.point) {
    openDrawer('point');
  } else {
    reconcileDrawerAfterToggleOff('point');
  }
  resizeMapSmooth();
}

function setZoneEnabled(enabled) {
  state.features.zone = Boolean(enabled);
  syncHeaderToggles();
  syncDrawerTabs();

  if (state.features.zone) {
    openDrawer('zone', { load: true });
  } else if (state.drawerOpen && state.activePanelTab === 'zone') {
    if (state.features.avalanche && state.selectedEwaicZoneId) renderPanel();
    else reconcileDrawerAfterToggleOff('zone');
  }
  resizeMapSmooth();
}

function closeDrawer() {
  // Closing the drawer toggles OFF Point Forecast, Zone Forecast, and marker-less Observations fallback,
  // while keeping active map layers (Avalanche, SNOTEL, Webcams, native/sample Observations) ON.
  state.features.point = false;
  state.features.zone = false;
  if (state.features.observations && !getActiveObsSource()) {
    state.features.observations = false;
    state.obsRequestSeq++;
    if (dom.panelBody) dom.panelBody.innerHTML = '';
  }
  syncPointMarkerVisibility();
  syncHeaderToggles();
  syncDrawerTabs();
  setDrawerOpen(false);
}

function setDrawerOpen(open) {
  const next = Boolean(open);
  if (state.drawerOpen === next) {
    syncHeaderToggles();
    syncDrawerTabs();
    return;
  }
  state.drawerOpen = next;
  dom.weatherGrid.classList.toggle('drawer-collapsed', !next);
  dom.forecastDrawer.hidden = !next;
  dom.forecastDrawer.setAttribute('aria-hidden', String(!next));
  syncHeaderToggles();
  syncDrawerTabs();
  resizeMapSmooth();
}

function openDrawer(tab, opts) {
  setDrawerOpen(true);
  setActivePanelTab(tab, opts);
}

function setActivePanelTab(tab, { load = true } = {}) {
  state.activePanelTab = tab;
  dom.tabPoint.classList.toggle('active', tab === 'point');
  dom.tabPoint.setAttribute('aria-selected', String(tab === 'point'));
  dom.tabZone.classList.toggle('active', tab === 'zone');
  dom.tabZone.setAttribute('aria-selected', String(tab === 'zone'));
  if (dom.tabSnotel) {
    dom.tabSnotel.classList.toggle('active', tab === 'snotel');
    dom.tabSnotel.setAttribute('aria-selected', String(tab === 'snotel'));
  }
  if (dom.tabWebcam) {
    dom.tabWebcam.classList.toggle('active', tab === 'webcam');
    dom.tabWebcam.setAttribute('aria-selected', String(tab === 'webcam'));
  }
  if (dom.tabObservations) {
    dom.tabObservations.classList.toggle('active', tab === 'observations');
    dom.tabObservations.setAttribute('aria-selected', String(tab === 'observations'));
  }
  if (dom.tabShelters) {
    dom.tabShelters.classList.toggle('active', tab === 'shelters');
    dom.tabShelters.setAttribute('aria-selected', String(tab === 'shelters'));
  }
  if (dom.tabEmergency) {
    dom.tabEmergency.classList.toggle('active', tab === 'emergency');
    dom.tabEmergency.setAttribute('aria-selected', String(tab === 'emergency'));
  }
  syncHeaderToggles();
  syncDrawerTabs();

  if (tab === 'zone' && state.features.avalanche && state.selectedEwaicZoneId) {
    loadAvalancheProductForZone(state.selectedEwaicZoneId);
  }

  // If switching to Zone tab and Zone Forecast is ON with a selected EWAIC zone without loaded NWS data yet, fetch it
  if (load && tab === 'zone' && state.features.zone && state.selectedEwaicZoneId) {
    const ewaicCfg = AVALANCHE_ZONE_BY_ID[state.selectedEwaicZoneId];
    const targetNwsId = state.selectedNwsZoneId || ewaicCfg?.defaultNwsZone || null;
    if (
      targetNwsId &&
      state.selectedZoneData?.zoneId !== targetNwsId &&
      state.zoneLoadingId !== targetNwsId
    ) {
      state.selectedNwsZoneId = targetNwsId;
      loadZoneForecast(targetNwsId);
    }
  }
  renderPanel();
}

function updateZoneChipHighlights() {
  dom.btnAllZones.classList.toggle('active', !state.selectedEwaicZoneId);
  dom.zoneChips.querySelectorAll('[data-ewaic-zone-id]').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.ewaicZoneId === state.selectedEwaicZoneId);
  });

  const ewaicCfg = state.selectedEwaicZoneId ? AVALANCHE_ZONE_BY_ID[state.selectedEwaicZoneId] : null;
  if (ewaicCfg) {
    dom.tabZoneBadge.textContent = ewaicCfg.shortName;
    dom.tabZoneBadge.style.display = 'inline-block';
  } else {
    dom.tabZoneBadge.style.display = 'none';
  }
}

/** Cancels any in-flight AFD request and clears the discussion (call whenever the selected NWS zone changes). */
function resetAfdState() {
  abortLane('afd');
  state.afdRequestSeq++;
  state.afdState = { open: false, loading: false, data: null, error: null };
}

function applyDetectedZones(ewaicZoneId, nwsZoneId) {
  const resolvedEwaic = ewaicZoneId || (nwsZoneId ? getEwaicZoneForNwsZone(nwsZoneId)?.id : null) || null;
  const ewaicCfg = resolvedEwaic ? AVALANCHE_ZONE_BY_ID[resolvedEwaic] : null;
  let resolvedNws = nwsZoneId || null;
  if (ewaicCfg && (!resolvedNws || !ewaicCfg.nwsZones.some((nz) => nz.id === resolvedNws))) {
    resolvedNws = ewaicCfg.defaultNwsZone;
  }

  if (resolvedNws && resolvedNws !== state.selectedNwsZoneId) {
    resetAfdState();
  }
  if (resolvedEwaic) {
    state.selectedEwaicZoneId = resolvedEwaic;
  }
  if (resolvedNws) {
    state.selectedNwsZoneId = resolvedNws;
  }
  syncSelectedZoneFeatureState();
  updateZoneChipHighlights();
}

/**
 * Handles a point outside the 10-mile Wyoming guard: never moves the jackalope / never calls NWS.
 * A dragged jackalope snaps back to its previous valid position.
 */
function rejectOutOfRange(lat, lon, fromDrag) {
  const dist = distanceFromWyomingMiles(lat, lon);
  if (fromDrag && pinMarker && state.pinCoords) {
    pinMarker.setLngLat([state.pinCoords.lon, state.pinCoords.lat]);
  }
  showMapNotice(
    `Point forecasts are limited to within ${POINT_FORECAST_MAX_MILES} miles of Wyoming (~${Math.round(dist)} mi outside border).`
  );
  // Nothing valid on screen yet -> explain in the Point Forecast panel too
  if (!state.pointData && !state.pointLoading) {
    state.pointRange = { dist };
    state.pointError = null;
    if (state.drawerOpen && state.activePanelTab === 'point') renderPanel();
  }
}

function zoomToWyoming() {
  state.pointRange = null;
  const b = WYOMING_BOUNDS;
  map?.fitBounds(
    [
      [b.minLon, b.minLat],
      [b.maxLon, b.maxLat]
    ],
    { padding: 40, duration: 800 }
  );
  renderPanel();
}

async function selectPoint(lat, lon, { fly = true, zoom = 11.2, label = null, fromDrag = false } = {}) {
  if (!isWithinWyomingRadius(lat, lon)) {
    rejectOutOfRange(lat, lon, fromDrag);
    return;
  }

  if (!state.features.point) {
    state.features.point = true;
    syncPointMarkerVisibility();
    syncHeaderToggles();
    syncDrawerTabs();
  }

  state.pointRange = null;
  state.pinLabel = label;
  placeOrMovePin(lat, lon);

  if (fly) {
    map?.flyTo({ center: [lon, lat], zoom, speed: 1.4, essential: true });
  }

  // Resolve official EWAIC zone and silent in-memory NWS sub-zone
  const insideEwaicId = state.avalancheData?.geojson
    ? findEwaicZoneAtPoint(lon, lat, state.avalancheData.geojson)
    : null;
  const insideNwsId = state.nwsZoneGeo?.polygons
    ? findFeatureAtPoint(lon, lat, state.nwsZoneGeo.polygons, 'zoneId')
    : null;
  applyDetectedZones(insideEwaicId, insideNwsId);

  abortLane('hourly');
  state.pointLoading = true;
  state.pointError = null;
  state.hourlyLoading = false;
  state.hourlyError = null;
  openDrawer('point');

  const reqSeq = ++state.pointRequestSeq;
  const signal = beginLane('point');

  try {
    const data = await fetchPointForecast(lat, lon, { signal });
    if (reqSeq !== state.pointRequestSeq) return; // stale response

    state.pointData = data;
    state.pointLoading = false;
    const apiNwsId = ZONE_BY_ID[data.nwsZoneId] ? data.nwsZoneId : null;
    applyDetectedZones(insideEwaicId, insideNwsId || apiNwsId);
    renderPanel();
  } catch (err) {
    if (isAbortError(err) || reqSeq !== state.pointRequestSeq) return;
    state.pointLoading = false;
    state.pointError = err.message || 'Unable to fetch NWS point forecast.';
    renderPanel();
  }
}

async function selectEwaicZone(ewaicZoneId, { nwsZoneId = null, fly = true } = {}) {
  const cfg = AVALANCHE_ZONE_BY_ID[ewaicZoneId];
  if (!cfg) return;

  const targetNwsId =
    nwsZoneId && cfg.nwsZones.some((nz) => nz.id === nwsZoneId)
      ? nwsZoneId
      : state.selectedEwaicZoneId === ewaicZoneId &&
          state.selectedNwsZoneId &&
          cfg.nwsZones.some((nz) => nz.id === state.selectedNwsZoneId)
        ? state.selectedNwsZoneId
        : cfg.defaultNwsZone;

  const nwsChanged = targetNwsId !== state.selectedNwsZoneId;
  state.selectedEwaicZoneId = ewaicZoneId;
  state.selectedNwsZoneId = targetNwsId;
  if (nwsChanged) resetAfdState();
  reconcileSafetySelectionForZone(ewaicZoneId);
  syncSelectedZoneFeatureState();
  updateZoneChipHighlights();

  if (!state.zonesVisible) {
    setZonesVisibility(true);
  }

  if (fly && map) {
    const exactBounds = state.avalancheBoundsByZone[ewaicZoneId];
    if (exactBounds) {
      map.fitBounds(exactBounds, { padding: 48, maxZoom: 10.5, duration: 850 });
    } else {
      map.flyTo({ center: cfg.fallbackCenter, zoom: 9.5, duration: 850 });
    }
  }

  // Keep Shelters / Emergency Contact sidebar focused & live-filtered when active
  if (state.drawerOpen && (state.activePanelTab === 'shelters' || state.activePanelTab === 'emergency')) {
    renderPanel();
    syncUrlNow();
    return;
  }

  // Strict feature gating: only open/update the drawer if Avalanche or Zone Forecast is ON
  if (state.features.avalanche || state.features.zone) {
    openDrawer('zone', { load: false });
    if (state.features.avalanche) {
      loadAvalancheProductForZone(ewaicZoneId);
    }
    if (state.features.zone) {
      await loadZoneForecast(targetNwsId);
    } else {
      renderPanel();
    }
  } else {
    syncUrlNow();
  }
}

async function selectNwsSubZone(nwsZoneId) {
  if (!nwsZoneId || !ZONE_BY_ID[nwsZoneId]) return;
  const parent = getEwaicZoneForNwsZone(nwsZoneId);
  if (parent) state.selectedEwaicZoneId = parent.id;
  if (nwsZoneId === state.selectedNwsZoneId && state.selectedZoneData?.zoneId === nwsZoneId) return;
  state.selectedNwsZoneId = nwsZoneId;
  resetAfdState();
  syncSelectedZoneFeatureState();
  updateZoneChipHighlights();
  syncUrlNow();
  await loadZoneForecast(nwsZoneId);
}

async function loadZoneForecast(nwsZoneId) {
  const reqSeq = ++state.zoneRequestSeq;
  const signal = beginLane('zone');
  state.zoneLoading = true;
  state.zoneLoadingId = nwsZoneId;
  state.zoneError = null;
  renderPanel();

  try {
    const data = await fetchZoneForecast(nwsZoneId, { signal, zoneMeta: zoneFeatureProps(nwsZoneId) });
    if (reqSeq !== state.zoneRequestSeq) return;
    state.selectedZoneData = data;
    state.zoneLoading = false;
    state.zoneLoadingId = null;
    renderPanel();
  } catch (err) {
    if (isAbortError(err) || reqSeq !== state.zoneRequestSeq) return;
    state.zoneLoading = false;
    state.zoneLoadingId = null;
    const zoneLabel = ZONE_BY_ID[nwsZoneId]?.label || 'this zone';
    state.zoneError = err.message || `Unable to fetch NWS zone forecast for ${zoneLabel}.`;
    renderPanel();
  }
}

async function loadHourly() {
  const target = state.pointData;
  if (!target || target.hourlyPeriods !== null || state.hourlyLoading) return;

  const signal = beginLane('hourly');
  state.hourlyLoading = true;
  state.hourlyError = null;
  renderPanel();

  try {
    const hourly = await fetchHourlyForecast(target.hourlyUrl, { signal });
    if (state.pointData !== target) return;
    target.hourlyPeriods = hourly;
    state.hourlyLoading = false;
    renderPanel();
  } catch (err) {
    if (isAbortError(err) || state.pointData !== target) return;
    state.hourlyLoading = false;
    state.hourlyError = err.message || 'Unable to load hourly NWS forecast.';
    renderPanel();
  }
}

async function toggleAfd() {
  if (state.afdState.open) {
    abortLane('afd');
    state.afdRequestSeq++;
    state.afdState.open = false;
    renderPanel();
    return;
  }

  const z = state.selectedZoneData;
  if (!z) return;

  const reqSeq = ++state.afdRequestSeq;
  const signal = beginLane('afd');
  state.afdState = { open: true, loading: true, data: null, error: null };
  renderPanel();

  // Ignore the response if the user switched zones / toggled / re-requested meanwhile
  const isCurrent = () => reqSeq === state.afdRequestSeq && state.selectedNwsZoneId === z.zoneId;

  try {
    const afd = await fetchAreaForecastDiscussion(z.cwa, { signal });
    if (!isCurrent()) return;
    state.afdState = { open: true, loading: false, data: afd, error: null };
  } catch (err) {
    if (isAbortError(err) || !isCurrent()) return;
    state.afdState = { open: true, loading: false, data: null, error: err.message };
  }
  renderPanel();
}

function toggle3dTerrain() {
  state.is3d = !state.is3d;
  dom.toggle3dBtn.classList.toggle('active-orange', state.is3d);
  apply3dTerrainState();
  map?.easeTo({
    pitch: state.is3d ? 54 : 0,
    bearing: state.is3d ? -12 : 0,
    duration: 700
  });
  syncUrlNow();
}

/* ============================================================================
 * Zone Chips Bar & Search Combobox
 * ========================================================================== */

function countAlertsForEwaicZone(ewaicZone) {
  const seen = new Set();
  for (const nz of ewaicZone.nwsZones) {
    for (const a of state.allZoneAlerts.byZone[nz.id] || []) {
      seen.add(a.id || `${a.event}|${a.ends || ''}`);
    }
  }
  return seen.size;
}

function renderZoneChips() {
  dom.zoneChips.querySelectorAll('[data-ewaic-zone-id]').forEach((el) => el.remove());

  for (const zone of AVALANCHE_ZONES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'zone-chip';
    btn.dataset.ewaicZoneId = zone.id;

    const av = state.avalancheData?.byZoneId?.[zone.id] || null;
    const dangerDot = av
      ? `<span class="zone-chip-dot" style="background:${escapeHtml(av.dangerColor)}" title="Avalanche Danger: ${escapeHtml(av.dangerLabel)}"></span>`
      : '';

    const alertCount = countAlertsForEwaicZone(zone);
    const alertBadge = alertCount
      ? `<span class="zone-chip-alert" title="${alertCount} active NWS alert(s)">${alertCount}</span>`
      : '';

    btn.title = av
      ? `${zone.name} (${av.dangerLabel}) — Click for Avalanche & Zone Forecast`
      : `${zone.name} — Click for Avalanche & Zone Forecast`;
    btn.innerHTML = `${dangerDot}<span>${escapeHtml(zone.name)}</span>${alertBadge}`;
    dom.zoneChips.appendChild(btn);
  }
  updateZoneChipHighlights();
}

dom.zoneChips.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-ewaic-zone-id]');
  if (chip) selectEwaicZone(chip.dataset.ewaicZoneId, { fly: true });
});

// Search Combobox (100% local while typing; explicit Enter/click triggers OSM Nominatim)
let searchAbortController = null;
let currentSearchResults = [];
let highlightedSearchIdx = -1;
let isRemoteSearching = false;

function isItemOutOfRange(item) {
  if (item.type === 'zone') return false;
  if (item.outOfRange != null) return !!item.outOfRange;
  return Number.isFinite(item.lat) && Number.isFinite(item.lon) && !isWithinWyomingRadius(item.lat, item.lon);
}

function renderSearchDropdown(items, { query = '', showRemotePrompt = false, remoteEmpty = false } = {}) {
  currentSearchResults = items;
  highlightedSearchIdx = -1;

  if (!items.length && !showRemotePrompt && !isRemoteSearching && !remoteEmpty) {
    dom.searchDropdown.classList.remove('open');
    dom.searchDropdown.innerHTML = '';
    dom.searchInput.setAttribute('aria-expanded', 'false');
    return;
  }

  const optionsHtml = items
    .map((item, idx) => {
      const [tagCls, tagTxt] =
        item.type === 'zone' ? ['zone', 'Zone'] : isItemOutOfRange(item) ? ['out', 'Out of range'] : ['point', 'Point'];
      return `
      <button type="button" class="search-option" role="option" data-idx="${idx}">
        <div>
          <div class="search-option-title">${escapeHtml(item.name)}</div>
          <div class="search-option-sub">${escapeHtml(item.subtitle)}</div>
        </div>
        <span class="search-option-tag ${tagCls}">${tagTxt}</span>
      </button>
    `;
    })
    .join('');

  let footerHtml = '';
  if (isRemoteSearching) {
    footerHtml = `<div class="search-option-empty">Searching Wyoming places for “${escapeHtml(query)}”…</div>`;
  } else if (remoteEmpty && !items.length) {
    footerHtml = `<div class="search-option-empty">No Wyoming matches found for “${escapeHtml(query)}”. Try clicking the map directly.</div>`;
  } else if (showRemotePrompt && query.trim().length >= 2) {
    footerHtml = `
      <button type="button" class="search-option search-option-submit" id="remoteSearchBtn">
        <div>
          <div class="search-option-title">Search all of Wyoming for “${escapeHtml(query.trim())}”</div>
          <div class="search-option-sub">Press Enter or click to look up any town, peak, or address</div>
        </div>
        <span class="search-option-tag point">Enter ↵</span>
      </button>
    `;
  }

  dom.searchDropdown.innerHTML = optionsHtml + footerHtml;
  dom.searchDropdown.classList.add('open');
  dom.searchInput.setAttribute('aria-expanded', 'true');
}

dom.searchDropdown.addEventListener('click', (e) => {
  const optionBtn = e.target.closest('[data-idx]');
  if (optionBtn) {
    chooseSearchItem(currentSearchResults[Number(optionBtn.dataset.idx)]);
  } else if (e.target.closest('#remoteSearchBtn')) {
    runExplicitWyomingSearch(dom.searchInput.value);
  }
});

async function runExplicitWyomingSearch(rawQuery) {
  const q = rawQuery.trim();
  if (q.length < 2) return;

  searchAbortController?.abort();
  searchAbortController = new AbortController();

  const local = searchLocalSuggestions(q);
  isRemoteSearching = true;
  renderSearchDropdown(local, { query: q, showRemotePrompt: false });

  try {
    const remote = await searchNominatimWyoming(q, searchAbortController.signal);
    isRemoteSearching = false;
    if (dom.searchInput.value.trim() !== q) return;

    const existingNames = new Set(local.map((x) => x.name.toLowerCase()));
    const merged = [...local, ...remote.filter((r) => !existingNames.has(r.name.toLowerCase()))].slice(0, 8);

    // If user submitted with no local matches and exactly 1 clear remote match, jump right to it
    if (!local.length && merged.length === 1) {
      chooseSearchItem(merged[0]);
      return;
    }

    renderSearchDropdown(merged, { query: q, showRemotePrompt: false, remoteEmpty: merged.length === 0 });
  } catch (err) {
    if (isAbortError(err)) return;
    isRemoteSearching = false;
    if (dom.searchInput.value.trim() === q) {
      renderSearchDropdown(local, { query: q, showRemotePrompt: false, remoteEmpty: local.length === 0 });
    }
  }
}

function chooseSearchItem(item) {
  if (!item) return;
  dom.searchInput.value = item.name;
  dom.searchClear.classList.add('visible');
  dom.searchDropdown.classList.remove('open');
  dom.searchInput.setAttribute('aria-expanded', 'false');

  if (item.type === 'zone') {
    const ewaicZone = getEwaicZoneForNwsZone(item.zoneId);
    if (ewaicZone) {
      selectEwaicZone(ewaicZone.id, { nwsZoneId: item.zoneId, fly: true });
    }
  } else {
    // selectPoint enforces the 10-mile guard (notice instead of fly/jackalope for out-of-range items)
    selectPoint(item.lat, item.lon, { fly: true, zoom: 11.5, label: item.name });
  }
}

dom.searchInput.addEventListener('input', () => {
  const q = dom.searchInput.value;
  dom.searchClear.classList.toggle('visible', q.length > 0);
  isRemoteSearching = false;

  searchAbortController?.abort();
  searchAbortController = null;

  if (!q.trim()) {
    renderSearchDropdown([]);
    return;
  }

  // Strictly local instant lookup while typing (zero Nominatim calls on keystrokes)
  renderSearchDropdown(searchLocalSuggestions(q), { query: q, showRemotePrompt: true });
});

dom.searchInput.addEventListener('keydown', (e) => {
  const n = currentSearchResults.length;
  if (e.key === 'ArrowDown' && n) {
    e.preventDefault();
    highlightedSearchIdx = (highlightedSearchIdx + 1) % n;
    updateSearchHighlight();
  } else if (e.key === 'ArrowUp' && n) {
    e.preventDefault();
    highlightedSearchIdx = (highlightedSearchIdx - 1 + n) % n;
    updateSearchHighlight();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const typed = dom.searchInput.value.trim().toLowerCase();
    if (highlightedSearchIdx >= 0 && currentSearchResults[highlightedSearchIdx]) {
      chooseSearchItem(currentSearchResults[highlightedSearchIdx]);
    } else if (n === 1 && currentSearchResults[0].type === 'zone') {
      chooseSearchItem(currentSearchResults[0]);
    } else if (n > 0 && currentSearchResults[0].name.toLowerCase() === typed) {
      chooseSearchItem(currentSearchResults[0]);
    } else {
      runExplicitWyomingSearch(dom.searchInput.value);
    }
  } else if (e.key === 'Escape') {
    dom.searchDropdown.classList.remove('open');
  }
});

function updateSearchHighlight() {
  dom.searchDropdown.querySelectorAll('.search-option').forEach((el, idx) => {
    el.classList.toggle('highlighted', idx === highlightedSearchIdx);
  });
}

dom.searchClear.addEventListener('click', () => {
  dom.searchInput.value = '';
  dom.searchClear.classList.remove('visible');
  renderSearchDropdown([]);
  dom.searchInput.focus();
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.search-input-shell')) {
    dom.searchDropdown.classList.remove('open');
    dom.searchInput.setAttribute('aria-expanded', 'false');
  }
});

/* ============================================================================
 * Forecast Side Panel Rendering
 * ========================================================================== */

function renderAlertsHtml(alerts) {
  if (!alerts || !alerts.length) return '';
  return `
    <div class="alerts-stack">
      ${alerts
        .map((a) => {
          const isSevere = /warning|emergency/i.test(a.event) || /extreme|severe/i.test(a.severity);
          const endsText = a.ends ? `Until ${formatUpdated(a.ends)}` : '';
          return `
            <details class="alert-card ${isSevere ? 'severe' : ''}">
              <summary>
                <span>⚠ ${escapeHtml(a.event)}</span>
                <span style="font-size:11px;font-weight:700;text-decoration:underline;">Details</span>
              </summary>
              ${endsText ? `<div class="alert-card-meta">${escapeHtml(endsText)} · ${escapeHtml(a.senderName)}</div>` : ''}
              <div class="alert-card-body">${escapeHtml(a.description)}${a.instruction ? `\n\n${escapeHtml(a.instruction)}` : ''}</div>
            </details>
          `;
        })
        .join('')}
    </div>
  `;
}

const QUICK_POINT_NAMES = ['Medicine Bow Peak', 'Battle Pass', 'Cloud Peak', 'Powder River Pass'];

function renderQuickPointsHtml() {
  return QUICK_POINT_NAMES.map((name) => CURATED_LOCATIONS.find((l) => l.name === name))
    .filter(Boolean)
    .map((loc) => {
      const ewaicZone = getEwaicZoneForNwsZone(loc.zoneId);
      return `
        <button type="button" class="quick-point-btn" data-action="quick-point" data-quick-name="${escapeHtml(loc.name)}">
          <span class="quick-point-name">${escapeHtml(loc.name)}</span>
          <span class="quick-point-sub">${escapeHtml(ewaicZone?.name || loc.subtitle)}</span>
        </button>
      `;
    })
    .join('');
}

function renderWelcomeState() {
  const activeAlerts = state.allZoneAlerts.all || [];
  const alertsSection = activeAlerts.length
    ? `
      <div class="quick-points-title">Active NWS Alerts Across EWAIC Zones (${activeAlerts.length})</div>
      ${renderAlertsHtml(activeAlerts.slice(0, 4))}
    `
    : `
      <div class="elevation-callout" style="border-left-color: #22c55e;">
        <div class="elevation-callout-head">Active NWS Alerts</div>
        <p>No active NWS weather warnings or advisories currently issued across the Eastern Wyoming forecast zones.</p>
      </div>
    `;

  dom.panelBody.innerHTML = `
    <div class="empty-state">
      <h2>Select a Point or Forecast Zone</h2>
      <p>
        Explore live National Weather Service mountain forecasts across the Bighorn Mountains,
        Snowy Range, and Sierra Madre Range.
      </p>

      <div class="howto-grid">
        <div class="howto-card">
          <div class="howto-card-title"><span class="howto-card-dot"></span>Point Forecast</div>
          <p>Click anywhere on the map (or search a peak or pass) to drop the jackalope for an elevation-specific forecast.</p>
        </div>
        <div class="howto-card">
          <div class="howto-card-title"><span class="howto-card-dot"></span>Zone Forecast</div>
          <p>Select any of the forecast zone buttons above to zoom to that mountain range and read its full NWS zone forecast.</p>
        </div>
      </div>

      ${alertsSection}

      <div class="quick-points-title">Quick Mountain Point Forecasts</div>
      <div class="quick-points-grid">${renderQuickPointsHtml()}</div>
    </div>
  `;
}

function renderSummaryTableHtml(periods) {
  const slice = periods.slice(0, 4); // Strictly 4 periods: Today, Tonight, Tomorrow, Tomorrow Night
  const withUnitAlt = (main, alt, cls = '') =>
    `<span class="${cls}">${escapeHtml(main)}</span>${alt ? `<span class="unit-alt">${escapeHtml(alt)}</span>` : ''}`;

  // [row label, cell renderer, optional <td> class]
  const rows = [
    ['Temperature (°F / °C)', (p) => {
      const t = formatTempPair(p.temperature, p.temperatureUnit);
      return withUnitAlt(t.f, t.c, `temp-val ${p.isDaytime ? '' : 'night'}`);
    }],
    ['Wind (mph)', (p) =>
      escapeHtml(formatWindRange(p.windSpeed)) +
      (p.windGustMph && p.windGustMph > 12 ? `<span class="gust-tag">Gusts ${p.windGustMph}</span>` : '')],
    ['Wind Direction', (p) => escapeHtml(p.windDirection || '—')],
    ['Sky Cover', (p) =>
      escapeHtml(p.shortForecast || '—') +
      (p.skyCoverPct != null ? ` <span style="color:var(--text-muted);">(${p.skyCoverPct}%)</span>` : ''), 'sky-cell'],
    ['Precip Chance', (p) => escapeHtml(formatPop(p))]
  ];
  if (slice.some((p) => p.snowIn != null)) {
    rows.push(['Est. Snowfall (in / cm)', (p) => {
      const s = formatSnowPair(p.snowIn);
      return withUnitAlt(s.primary, s.secondary, p.snowIn && p.snowIn >= 0.2 ? 'snow-val' : '');
    }]);
  }

  return `
    <div class="forecast-table-wrap">
      <table class="forecast-table">
        <thead>
          <tr><th>Metric</th>${slice.map((p) => `<th>${escapeHtml(p.name)}</th>`).join('')}</tr>
        </thead>
        <tbody>
          ${rows
            .map(([label, render, tdCls]) => `
          <tr>
            <th>${label}</th>${slice.map((p) => `<td${tdCls ? ` class="${tdCls}"` : ''}>${render(p)}</td>`).join('')}
          </tr>`)
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderHourlyBodyHtml(rows) {
  if (state.hourlyLoading) {
    return renderLoadingHtml('Loading 48-hour NWS hourly forecast…', '', { compact: true });
  }
  if (state.hourlyError) {
    return `<p style="font-size:13px;color:#991b1b;">${escapeHtml(state.hourlyError)}</p>`;
  }
  if (!rows.length) {
    return `<p style="font-size:13px;color:var(--text-muted);">Hourly NWS data is temporarily unavailable for this gridpoint.</p>`;
  }
  return `
    <div class="hourly-scroll">
      <table class="hourly-table">
        <thead>
          <tr><th>Time</th><th>Temp</th><th>Wind</th><th>Precip</th><th>Conditions</th></tr>
        </thead>
        <tbody>
          ${rows
            .map((h) => {
              const t = formatTempPair(h.temperature, h.temperatureUnit);
              return `
                <tr>
                  <td><strong>${escapeHtml(formatHour(h.startTime))}</strong></td>
                  <td><strong>${escapeHtml(t.f)}</strong> ${t.c ? `<span class="unit-alt-inline">(${escapeHtml(t.c)})</span>` : ''}</td>
                  <td>${escapeHtml(formatWindRange(h.windSpeed))} ${escapeHtml(h.windDirection || '')}</td>
                  <td>${escapeHtml(formatPop(h))}</td>
                  <td>${escapeHtml(h.shortForecast || '')}</td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderDetailedHtml(periods) {
  return `
    <div class="period-list">
      ${periods
        .map(
          (p) => `
        <article class="period-card">
          <div class="period-card-head">
            <span class="period-card-name">${escapeHtml(p.name)}</span>
            <span class="period-card-quick">${escapeHtml(formatTempInline(p.temperature, p.temperatureUnit))} · ${escapeHtml(p.windSpeed || '')} ${escapeHtml(p.windDirection || '')}</span>
          </div>
          <p class="period-card-text">${formatForecastNarrativeHtml(p.detailedForecast || p.shortForecast || '')}</p>
        </article>
      `
        )
        .join('')}
    </div>
  `;
}

function renderPointPanel() {
  if (state.pointLoading) {
    dom.panelBody.innerHTML = renderLoadingHtml('Fetching NWS point forecast…', 'Loading elevation & forecast periods');
    return;
  }

  if (state.pointError) {
    dom.panelBody.innerHTML = renderErrorHtml(
      'Could not load NWS Point Forecast',
      state.pointError,
      '<button type="button" class="btn-primary" data-action="retry-point">Retry Request</button>'
    );
    return;
  }

  if (!state.pointData && state.pointRange) {
    dom.panelBody.innerHTML = renderErrorHtml(
      'Outside the point forecast area',
      `Point forecasts are limited to within ${POINT_FORECAST_MAX_MILES} miles of Wyoming (~${Math.round(state.pointRange.dist)} mi outside the border). Choose a spot closer to Wyoming, or zoom back to the forecast area.`,
      '<button type="button" class="btn-primary" data-action="zoom-wyoming">Zoom to Wyoming</button>',
      'notice'
    );
    return;
  }

  if (!state.pointData) {
    renderWelcomeState();
    return;
  }

  const d = state.pointData;
  const ewaicZone = state.selectedEwaicZoneId ? AVALANCHE_ZONE_BY_ID[state.selectedEwaicZoneId] : null;
  const elevText = d.elevationFt != null ? `${d.elevationFt.toLocaleString()} ft` : 'N/A';

  const tipShort =
    'For the best point forecast, zoom in and drop or drag the jackalope along your route. Check the model elevation above so it closely matches your terrain elevation.';
  const tipLong =
    'For the best point forecast, zoom in and drop or drag the jackalope along your route. Because the NWS 2.5 km NDFD grid approximates steep mountain topography, the model elevation shown above may differ from the ground elevation under your jackalope. Adjust the marker until the model elevation closely matches your actual elevation—mountain wind, temperature, and snow vary dramatically with height.';

  let subContentHtml;
  if (state.pointSubTab === 'summary') {
    subContentHtml = renderPointSubtabsHtml('summary') + renderSummaryTableHtml(d.periods);
  } else if (state.pointSubTab === 'hourly') {
    const rows = d.hourlyPeriods || [];
    subContentHtml =
      renderPointSubtabsHtml('hourly', rows.length ? `Next ${rows.length} hours` : '48-hour forecast') +
      renderHourlyBodyHtml(rows);
  } else {
    subContentHtml = renderPointSubtabsHtml('detailed', '7-Day NWS Narrative') + renderDetailedHtml(d.periods);
  }

  dom.panelBody.innerHTML = `
    <div class="forecast-kicker">
      <span class="kicker-pill">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2C7.6 2 4 5.6 4 10c0 5.7 7.1 11.4 7.4 11.6a1 1 0 0 0 1.2 0C12.9 21.4 20 15.7 20 10c0-4.4-3.6-8-8-8Zm0 11a3 3 0 1 1 0-6 3 3 0 0 1 0 6Z"/>
        </svg>
        POINT FORECAST${state.pinLabel ? ` · ${escapeHtml(state.pinLabel)}` : ''}
      </span>
      <span class="updated-stamp">${escapeHtml(formatUpdated(d.updated))}</span>
    </div>

    <div class="point-meta-grid tabular">
      <span class="point-meta-item"><strong>Lat:</strong> ${d.lat.toFixed(3)}°</span>
      <span class="point-meta-item"><strong>Lon:</strong> ${d.lon.toFixed(3)}°</span>
      <span class="point-meta-elev">Model elevation: ${escapeHtml(elevText)}</span>
    </div>

    <div class="point-near-row">
      ${d.nearLabel ? `<span><strong>Near:</strong> ${escapeHtml(d.nearLabel)}</span>` : ''}
      ${ewaicZone ? `<button type="button" class="inside-zone-btn" data-action="jump-zone">Zone: ${escapeHtml(ewaicZone.name)} →</button>` : ''}
    </div>

    <div class="elevation-callout">
      <div class="elevation-callout-head">Get the Best Forecast</div>
      <p>
        ${escapeHtml(state.elevationTipsExpanded ? tipLong : tipShort)}
        <button type="button" class="text-link-btn" data-action="toggle-tip">${state.elevationTipsExpanded ? 'Less' : 'More'}</button>
      </p>
    </div>

    ${renderAlertsHtml(d.alerts)}
    ${subContentHtml}

    <div class="panel-links">
      ${externalLinkHtml(d.nwsPointUrl, 'Official NWS Point Forecast ↗')}
      ${externalLinkHtml(d.nwsGraphicalUrl, 'NWS Hourly Weather Graph ↗')}
    </div>
  `;
}

const NAC_LIKELIHOOD_STEPS = [
  { key: 'unlikely', label: 'Unlikely' },
  { key: 'possible', label: 'Possible' },
  { key: 'likely', label: 'Likely' },
  { key: 'very likely', label: 'Very Likely' },
  { key: 'almost certain', label: 'Almost Certain' }
];

const NAC_ASPECTS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
const NAC_BANDS = [
  { key: 'upper', r0: 7, r1: 23 },
  { key: 'middle', r0: 23, r1: 39 },
  { key: 'lower', r0: 39, r1: 55 }
];

function nacDangerMeta(level) {
  const n = Number(level);
  if (Number.isInteger(n) && n >= 1 && n <= 5 && AVALANCHE_DANGER_SCALE[n]) {
    return AVALANCHE_DANGER_SCALE[n];
  }
  return AVALANCHE_DANGER_SCALE['-1'];
}

function renderProseParagraphs(paragraphs) {
  if (!Array.isArray(paragraphs) || !paragraphs.length) return '';
  return `<div class="nac-prose">${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}</div>`;
}

function renderNacDangerPyramidSvg(dayDanger) {
  if (!dayDanger) return '';
  const tiers = [
    { key: 'upper', label: 'Above Treeline', pts: '124,6 196,6 232,43 88,43', ty: 24, subY: 36 },
    { key: 'middle', label: 'Near Treeline', pts: '86,46 234,46 270,83 50,83', ty: 63, subY: 75 },
    { key: 'lower', label: 'Below Treeline', pts: '48,86 272,86 308,123 12,123', ty: 103, subY: 115 }
  ];
  const shapes = tiers
    .map((t) => {
      const m = nacDangerMeta(dayDanger[t.key]);
      const lvlText = m.level >= 1 ? `${m.level} - ${m.label}` : m.label;
      return `
        <polygon points="${t.pts}" fill="${escapeHtml(m.color)}" stroke="#ffffff" stroke-width="2" stroke-linejoin="round" />
        <text x="160" y="${t.ty}" text-anchor="middle" fill="${escapeHtml(m.textColor)}" font-size="10.5" font-weight="900" font-family="Lato, sans-serif">${escapeHtml(t.label)}</text>
        <text x="160" y="${t.subY}" text-anchor="middle" fill="${escapeHtml(m.textColor)}" font-size="10" font-weight="700" font-family="Lato, sans-serif">${escapeHtml(lvlText)}</text>
      `;
    })
    .join('');
  return `<svg viewBox="0 0 320 128" class="nac-pyramid-svg" role="img" aria-label="Avalanche danger by elevation band">${shapes}</svg>`;
}

function renderAspectElevationRoseSvg(locations) {
  const active = new Set((Array.isArray(locations) ? locations : []).map((s) => String(s || '').trim().toLowerCase()));
  const cx = 70;
  const cy = 70;
  const toXY = (deg, r) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
  };

  let sectors = '';
  for (const band of NAC_BANDS) {
    for (let k = 0; k < NAC_ASPECTS.length; k++) {
      const aspect = NAC_ASPECTS[k];
      const a0 = k * 45 - 22.5;
      const a1 = k * 45 + 22.5;
      const [x0o, y0o] = toXY(a0, band.r1);
      const [x1o, y1o] = toXY(a1, band.r1);
      const [x1i, y1i] = toXY(a1, band.r0);
      const [x0i, y0i] = toXY(a0, band.r0);
      const d = `M${x0o.toFixed(1)} ${y0o.toFixed(1)} A${band.r1} ${band.r1} 0 0 1 ${x1o.toFixed(1)} ${y1o.toFixed(1)} L${x1i.toFixed(1)} ${y1i.toFixed(1)} A${band.r0} ${band.r0} 0 0 0 ${x0i.toFixed(1)} ${y0i.toFixed(1)} Z`;
      const isOn = active.has(`${aspect} ${band.key}`);
      const fill = isOn ? '#F26511' : '#e5e7eb';
      sectors += `<path d="${d}" fill="${fill}" stroke="#ffffff" stroke-width="1.2" />`;
    }
  }

  return `
    <svg viewBox="0 0 140 140" class="nac-rose-svg" role="img" aria-label="Aspect and elevation avalanche problem rose">
      ${sectors}
      <circle cx="${cx}" cy="${cy}" r="7" fill="#ffffff" stroke="#d1d5db" stroke-width="1" />
      <text x="70" y="10" text-anchor="middle" fill="#22130B" font-size="10" font-weight="900" font-family="Lato, sans-serif">N</text>
      <text x="133" y="73.5" text-anchor="middle" fill="#22130B" font-size="10" font-weight="900" font-family="Lato, sans-serif">E</text>
      <text x="70" y="138" text-anchor="middle" fill="#22130B" font-size="10" font-weight="900" font-family="Lato, sans-serif">S</text>
      <text x="7" y="73.5" text-anchor="middle" fill="#22130B" font-size="10" font-weight="900" font-family="Lato, sans-serif">W</text>
    </svg>
  `;
}

function renderNacProblemsHtml(problems) {
  if (!Array.isArray(problems) || !problems.length) return '';
  const cards = problems
    .map((p) => {
      const likeIdx = NAC_LIKELIHOOD_STEPS.findIndex((s) => s.key === p.likelihood);
      const likeLabel = likeIdx >= 0 ? NAC_LIKELIHOOD_STEPS[likeIdx].label : p.likelihood || '—';
      const likeBars = NAC_LIKELIHOOD_STEPS.map(
        (s, idx) => `<span class="nac-scale-seg ${idx === likeIdx ? 'is-active' : ''}" title="${escapeHtml(s.label)}">${idx + 1}</span>`
      ).join('');

      const sMin = Number(p.sizeMin);
      const sMax = Number(p.sizeMax ?? p.sizeMin);
      const hasSize = Number.isFinite(sMin) && sMin > 0;
      const sizeText = hasSize
        ? sMax > sMin
          ? `D${p.sizeMin}–D${p.sizeMax}`
          : `D${p.sizeMin}`
        : '—';
      const sizeBars = [1, 2, 3, 4, 5]
        .map((d) => {
          const on = hasSize && d >= Math.floor(sMin) && d <= Math.ceil(Number.isFinite(sMax) ? sMax : sMin);
          return `<span class="nac-scale-seg ${on ? 'is-active' : ''}">D${d}</span>`;
        })
        .join('');

      const iconHref = safeHref(p.iconUrl);
      const iconHtml = iconHref
        ? `<img class="nac-prob-icon" src="${escapeHtml(iconHref)}" alt="" referrerpolicy="no-referrer" />`
        : '';

      const pMediaThumb = p.media?.url?.thumbnail || p.media?.url?.medium || p.media?.url?.large || null;
      const pMediaFull = p.media?.url?.large || p.media?.url?.original || pMediaThumb;
      const pMediaHtml =
        pMediaThumb && safeHref(pMediaThumb) && safeHref(pMediaFull)
          ? `<a class="nac-media-item" href="${escapeHtml(safeHref(pMediaFull))}" target="_blank" rel="noopener noreferrer">
              <img src="${escapeHtml(safeHref(pMediaThumb))}" alt="${escapeHtml(p.media.caption || p.name)}" loading="lazy" referrerpolicy="no-referrer" />
              ${p.media.caption ? `<span>${escapeHtml(p.media.caption)}</span>` : ''}
            </a>`
          : '';

      return `
        <article class="nac-problem-card">
          <div class="nac-prob-head">
            <span class="nac-prob-rank">#${escapeHtml(p.rank)}</span>
            <h4 class="nac-prob-title">${escapeHtml(p.name)}</h4>
            ${iconHtml}
          </div>
          <div class="nac-prob-visuals">
            ${renderAspectElevationRoseSvg(p.locations)}
            <div class="nac-scales">
              <div class="nac-scale-block">
                <div class="nac-scale-head"><span>Likelihood</span><b>${escapeHtml(likeLabel)}</b></div>
                <div class="nac-scale-bar">${likeBars}</div>
              </div>
              <div class="nac-scale-block">
                <div class="nac-scale-head"><span>Size</span><b>${escapeHtml(sizeText)}</b></div>
                <div class="nac-scale-bar">${sizeBars}</div>
              </div>
            </div>
          </div>
          ${renderProseParagraphs(p.discussionParagraphs)}
          ${pMediaHtml}
        </article>
      `;
    })
    .join('');

  return `
    <div class="nac-section">
      <h4 class="nac-section-title">Avalanche Problems</h4>
      <div class="nac-problems">${cards}</div>
    </div>
  `;
}

function formatAuthorName(raw) {
  if (!raw) return '';
  const str = String(raw).trim();
  if (!str) return '';
  if (str === str.toLowerCase()) {
    return str.replace(/\b([a-z])/g, (m) => m.toUpperCase());
  }
  return str;
}

function renderAvalancheCardHtml(ewaicZoneId) {
  const cfg = AVALANCHE_ZONE_BY_ID[ewaicZoneId];
  if (!cfg) return '';
  const av = state.avalancheData?.byZoneId?.[ewaicZoneId] || null;
  const prod = state.avProductDetail?.ewaicZoneId === ewaicZoneId ? state.avProductDetail.data : null;
  const fallbackScale = AVALANCHE_DANGER_SCALE['-1'];

  const dangerLevel = av ? av.dangerLevel : -1;
  const dangerColor = av ? av.dangerColor : fallbackScale.color;
  const dangerTextColor = av ? av.dangerTextColor : fallbackScale.textColor;
  const isLightBg = dangerTextColor === '#111111';
  const badgeText =
    dangerLevel === -1
      ? prod?.productType === 'summary'
        ? 'No Rating · Snowpack Summary'
        : 'No Rating'
      : `${dangerLevel} · ${av.dangerLabel}`;

  const issuedRaw = prod?.publishedTime || av?.publishedTime || av?.startDate || null;
  const expiresRaw = prod?.expiresTime || av?.endDate || null;
  const metaParts = [];
  if (prod?.author) metaParts.push(`By ${formatAuthorName(prod.author)}`);
  if (issuedRaw) metaParts.push(`Issued ${formatMountainTime(issuedRaw)}`);
  if (expiresRaw) metaParts.push(`Expires ${formatMountainTime(expiresRaw)}`);

  const warningHtml = av?.warningActive
    ? `<div class="av-warning-banner" role="alert">⚠ Avalanche Warning Active${av.warningReason ? `: ${escapeHtml(av.warningReason)}` : ''}</div>`
    : '';

  // 3-band elevation danger pyramid (when rated 1..5) or compact summary pill
  const activeDay = state.avDangerDay === 'tomorrow' && prod?.danger?.tomorrow ? 'tomorrow' : 'current';
  const dayDanger = prod?.danger?.[activeDay] || prod?.danger?.current || null;
  const hasRatedBand =
    dayDanger &&
    [dayDanger.upper, dayDanger.middle, dayDanger.lower].some((v) => Number.isInteger(v) && v >= 1 && v <= 5);

  let dangerVisualHtml = '';
  if (hasRatedBand) {
    const dayToggleHtml = prod?.danger?.tomorrow
      ? `<div class="nac-day-toggle" role="group" aria-label="Forecast day">
          <button type="button" class="nac-day-btn ${activeDay === 'current' ? 'active' : ''}" data-action="nac-danger-day" data-day="current" aria-pressed="${String(activeDay === 'current')}">Today</button>
          <button type="button" class="nac-day-btn ${activeDay === 'tomorrow' ? 'active' : ''}" data-action="nac-danger-day" data-day="tomorrow" aria-pressed="${String(activeDay === 'tomorrow')}">Tomorrow</button>
        </div>`
      : '';
    dangerVisualHtml = `<div class="nac-pyramid-box">${dayToggleHtml}${renderNacDangerPyramidSvg(dayDanger)}</div>`;
  } else {
    const statusLabel = av?.offSeason
      ? 'Off-Season · No Daily Rating'
      : 'Snowpack Summary · No Daily Danger Rating';
    dangerVisualHtml = `<span class="nac-summary-pill">${escapeHtml(statusLabel)}</span>`;
  }

  const bottomLineParas =
    prod?.bottomLineParagraphs?.length
      ? prod.bottomLineParagraphs
      : [av?.bottomLine || av?.travelAdvice || 'Check the Eastern Wyoming Avalanche Information Center for current backcountry snowpack and avalanche conditions.'];

  const loadingHtml = state.avProductLoading
    ? '<div class="nac-loading-note">Loading full NAC avalanche forecast details…</div>'
    : '';

  const problemsHtml = prod ? renderNacProblemsHtml(prod.problems) : '';

  const hazardHtml =
    prod?.hazardDiscussionParagraphs?.length
      ? `<div class="nac-section">
          <h4 class="nac-section-title">Hazard Discussion</h4>
          ${renderProseParagraphs(prod.hazardDiscussionParagraphs)}
        </div>`
      : '';

  const weatherDiscHtml =
    prod?.weatherDiscussionParagraphs?.length
      ? `<div class="nac-section">
          <h4 class="nac-section-title">Weather Discussion</h4>
          ${renderProseParagraphs(prod.weatherDiscussionParagraphs)}
        </div>`
      : '';

  const mediaItems = (prod?.media || [])
    .filter((m) => m && m.url)
    .map((m) => {
      const thumb = safeHref(m.url.thumbnail || m.url.medium || m.url.large || m.url.original);
      const full = safeHref(m.url.large || m.url.original || m.url.medium || thumb);
      if (!thumb || !full) return '';
      return `
        <a class="nac-media-item" href="${escapeHtml(full)}" target="_blank" rel="noopener noreferrer">
          <img src="${escapeHtml(thumb)}" alt="${escapeHtml(m.caption || `${cfg.name} avalanche media`)}" loading="lazy" referrerpolicy="no-referrer" />
          ${m.caption ? `<span>${escapeHtml(m.caption)}</span>` : ''}
        </a>
      `;
    })
    .filter(Boolean)
    .join('');

  const mediaGalleryHtml = mediaItems
    ? `<div class="nac-section">
        <h4 class="nac-section-title">Media</h4>
        <div class="nac-media-grid">${mediaItems}</div>
      </div>`
    : '';

  const advisoryUrl = safeHref(av?.link || cfg.forecastUrl);

  return `
    <section class="nac-forecast" aria-label="Avalanche forecast for ${escapeHtml(cfg.name)}">
      <div class="nac-banner ${isLightBg ? 'is-light-bg' : ''}" style="background:${escapeHtml(dangerColor)};color:${escapeHtml(dangerTextColor)};">
        <div class="nac-banner-top">
          <span class="nac-banner-zone">${escapeHtml(cfg.name)}</span>
          <span class="nac-banner-level">${escapeHtml(badgeText)}</span>
        </div>
        ${metaParts.length ? `<div class="nac-banner-meta">${metaParts.map((m) => `<span>${escapeHtml(m)}</span>`).join('')}</div>` : ''}
      </div>
      <div class="nac-body">
        ${warningHtml}
        ${dangerVisualHtml}
        ${loadingHtml}
        <div class="nac-bottom-line">
          <h4 class="nac-section-title">Bottom Line</h4>
          ${renderProseParagraphs(bottomLineParas)}
        </div>
        ${problemsHtml}
        ${hazardHtml}
        ${weatherDiscHtml}
        ${mediaGalleryHtml}
      </div>
      <div class="nac-footer">
        <span>Source: Avalanche.org · EWAIC (NAC Public API)</span>
        ${advisoryUrl ? `<a href="${escapeHtml(advisoryUrl)}" target="_blank" rel="noopener noreferrer">View on Avalanche.org / EWAIC ↗</a>` : ''}
      </div>
    </section>
  `;
}

function renderZonePanel() {
  const showAv = state.features.avalanche;
  const showZone = state.features.zone;
  const ewaicCfg = state.selectedEwaicZoneId ? AVALANCHE_ZONE_BY_ID[state.selectedEwaicZoneId] : null;

  if (!ewaicCfg) {
    const heading =
      showAv && showZone
        ? 'Choose a Forecast Zone'
        : showAv
          ? 'Choose an Avalanche Zone'
          : 'Choose a Forecast Zone';
    const desc =
      showAv && showZone
        ? 'Select one of Eastern Wyoming’s three forecast zones below (or click a zone on the map) to view live Avalanche.org conditions and NWS zone forecasts.'
        : showAv
          ? 'Select a zone below (or click a shaded zone on the map) to view its current Avalanche.org conditions.'
          : 'Select one of Eastern Wyoming’s three mountain forecast zones below (or click a zone on the map) to view its official NWS zone forecast and active alerts.';
    dom.panelBody.innerHTML = `
      <div class="empty-state">
        <h2>${escapeHtml(heading)}</h2>
        <p>${escapeHtml(desc)}</p>
        <div class="quick-points-grid" style="grid-template-columns:1fr;">
          ${AVALANCHE_ZONES.map((z) => {
            const av = state.avalancheData?.byZoneId?.[z.id];
            const dot = av
              ? `<span class="zone-chip-dot" style="background:${escapeHtml(av.dangerColor)}"></span>`
              : '';
            const sub =
              showAv && av
                ? `${av.dangerLabel} · Click to view details`
                : showZone
                  ? 'Click for NWS Zone Forecast & Alerts'
                  : 'Click to view zone details';
            return `
              <button type="button" class="quick-point-btn" data-action="pick-zone" data-ewaic-zone-id="${escapeHtml(z.id)}">
                <span class="quick-point-name" style="display:inline-flex;align-items:center;gap:7px;">${dot}${escapeHtml(z.name)}</span>
                <span class="quick-point-sub">${escapeHtml(sub)}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
    return;
  }

  const avCardHtml = showAv ? renderAvalancheCardHtml(ewaicCfg.id) : '';
  let nwsBodyHtml = '';

  if (showZone) {
    const activeNwsId = state.selectedNwsZoneId || ewaicCfg.defaultNwsZone;
    const nwsCfg = ZONE_BY_ID[activeNwsId];
    const subZoneMeta = ewaicCfg.nwsZones.find((nz) => nz.id === activeNwsId) || ewaicCfg.nwsZones[0];

    const subZoneSwitcherHtml =
      ewaicCfg.nwsZones.length > 1
        ? `
          <div class="subzone-switcher" role="group" aria-label="${escapeHtml(ewaicCfg.name)} NWS sub-zones">
            ${ewaicCfg.nwsZones
              .map(
                (nz) => `
                <button
                  type="button"
                  class="subzone-btn ${nz.id === activeNwsId ? 'active' : ''}"
                  data-action="pick-subzone"
                  data-nws-zone-id="${escapeHtml(nz.id)}"
                  aria-pressed="${String(nz.id === activeNwsId)}"
                >
                  ${escapeHtml(nz.label)}
                </button>
              `
              )
              .join('')}
          </div>
        `
        : '';

    if (state.zoneLoading) {
      nwsBodyHtml = `${subZoneSwitcherHtml}${renderLoadingHtml('Fetching NWS zone forecast…', `Loading ${subZoneMeta?.name || ewaicCfg.name}`)}`;
    } else if (state.zoneError) {
      const nwsLink = nwsCfg
        ? externalLinkHtml(nwsCfg.nwsUrl, 'Open NWS Page ↗', 'class="btn-secondary" style="text-decoration:none;"')
        : '';
      nwsBodyHtml = `${subZoneSwitcherHtml}${renderErrorHtml(
        `Could not load NWS Zone Forecast (${subZoneMeta?.name || ewaicCfg.name})`,
        state.zoneError,
        `<button type="button" class="btn-primary" data-action="retry-zone">Retry Request</button>${nwsLink}`
      )}`;
    } else if (state.selectedZoneData && state.selectedZoneData.zoneId === activeNwsId) {
      const z = state.selectedZoneData;
      const afdBody = state.afdState.loading
        ? `<div style="font-size:12.5px;color:var(--text-muted);">Loading latest meteorologist discussion from ${escapeHtml(z.config.nwsOfficeName)}…</div>`
        : state.afdState.error
          ? `<div style="font-size:12.5px;color:#991b1b;">${escapeHtml(state.afdState.error)}</div>`
          : `<pre class="afd-pre">${escapeHtml(state.afdState.data?.text || '')}</pre>`;
      const afdHtml = state.afdState.open
        ? `
          <div class="afd-box">
            <div class="afd-box-head">
              <span>NWS Area Forecast Discussion (${escapeHtml(z.config.nwsOfficeName)})</span>
              <button type="button" class="text-link-btn" data-action="close-afd">Hide</button>
            </div>
            ${afdBody}
          </div>
        `
        : '';

      nwsBodyHtml = `
        <div class="forecast-kicker">
          <span class="kicker-pill">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
              <polygon points="12 2 22 8.5 19 20 5 20 2 8.5 12 2"/>
            </svg>
            NWS ZONE FORECAST
          </span>
          <span class="updated-stamp">${escapeHtml(formatUpdated(z.updated))}</span>
        </div>

        <h3 class="zone-title">${escapeHtml(subZoneMeta?.name || ewaicCfg.name)}</h3>
        <p class="zone-sub">${escapeHtml(z.officialName)} · ${escapeHtml(z.config.nwsOfficeName)}</p>
        ${subZoneSwitcherHtml}

        <div class="zone-action-row">
          <button type="button" class="btn-primary" data-action="drop-pin">Drop Jackalope in Zone</button>
          <button type="button" class="btn-secondary" data-action="toggle-afd">
            ${state.afdState.open ? 'Hide' : 'Read'} Forecast Discussion
          </button>
        </div>

        ${renderAlertsHtml(z.alerts)}
        ${afdHtml}

        <div class="period-list">
          ${
            z.periods.length
              ? z.periods
                  .map(
                    (p) => `
                  <article class="period-card">
                    <div class="period-card-head">
                      <span class="period-card-name">${escapeHtml(p.name)}</span>
                    </div>
                    <p class="period-card-text">${formatForecastNarrativeHtml(p.detailedForecast || '')}</p>
                  </article>
                `
                  )
                  .join('')
              : `<p style="font-size:13px;color:var(--text-muted);">No zone forecast periods were returned by NWS for ${escapeHtml(subZoneMeta?.name || ewaicCfg.name)}.</p>`
          }
        </div>

        <div class="panel-links">
          ${externalLinkHtml(z.nwsUrl, 'Open Official NWS Zone Page ↗')}
        </div>
      `;
    } else {
      nwsBodyHtml = `${subZoneSwitcherHtml}${renderLoadingHtml('Fetching NWS zone forecast…', `Loading ${subZoneMeta?.name || ewaicCfg.name}`)}`;
    }
  }

  dom.panelBody.innerHTML = `${avCardHtml}${nwsBodyHtml}`;
}

/* ============================================================================
 * SNOTEL Telemetry & Webcams Drawer Rendering
 * ========================================================================== */

const SNOTEL_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatSnotelTimestamp(raw) {
  if (!raw) return '';
  const str = String(raw).trim();
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return str;
  const mon = SNOTEL_MONTHS[Number(m[2]) - 1];
  const day = Number(m[3]);
  if (!mon || !Number.isFinite(day)) return str;
  if (m[4] != null && m[5] != null) {
    const h24 = Number(m[4]);
    const min = m[5];
    const ampm = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 || 12;
    return `${mon} ${day}, ${h12}:${min} ${ampm} MT`;
  }
  return `${mon} ${day}`;
}

function formatSnotelDeltaHtml(deltaIn) {
  if (deltaIn == null || !Number.isFinite(deltaIn)) return '';
  if (Math.abs(deltaIn) < 0.05) return '<span class="snotel-delta">24h: 0"</span>';
  const sign = deltaIn > 0 ? '+' : '';
  const cls = deltaIn > 0 ? 'pos' : 'neg';
  return `<span class="snotel-delta ${cls}">24h: ${sign}${deltaIn.toFixed(1)}"</span>`;
}

function formatShortMd(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(isoDate || '').slice(5);
  return `${Number(m[2])}/${Number(m[3])}`;
}

function renderSnotelSparklineHtml(daily) {
  if (!Array.isArray(daily) || daily.length === 0) return '';
  const depths = daily.map((d) => (Number.isFinite(d?.snowDepthIn) ? Number(d.snowDepthIn) : null));
  const swes = daily.map((d) => (Number.isFinite(d?.sweIn) ? Number(d.sweIn) : null));
  const allVals = [...depths, ...swes].filter((v) => v !== null);
  if (!allVals.length) return '';

  const rawMax = Math.max(1, ...allVals);
  let step;
  if (rawMax <= 15) step = 5;
  else if (rawMax <= 30) step = 10;
  else if (rawMax <= 60) step = 20;
  else if (rawMax <= 90) step = 30;
  else if (rawMax <= 120) step = 40;
  else step = Math.ceil(rawMax / 3 / 10) * 10;
  const hi = Math.max(10, Math.ceil(rawMax / step) * step);

  const yTicks = [];
  for (let v = 0; v <= hi; v += step) yTicks.push(v);

  const W = 320;
  const H = 126;
  const padLeft = 36;
  const padRight = 12;
  const padTop = 10;
  const padBottom = 22;
  const plotW = W - padLeft - padRight;
  const plotH = H - padTop - padBottom;
  const baseY = padTop + plotH;
  const n = daily.length;

  const px = (i) => (n > 1 ? padLeft + (i / (n - 1)) * plotW : padLeft + plotW / 2);
  const py = (v) => {
    const clamped = Math.max(0, Math.min(hi, v));
    return padTop + (1 - clamped / hi) * plotH;
  };

  const buildPath = (arr) => {
    let d = '';
    let pen = false;
    arr.forEach((v, i) => {
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${px(i).toFixed(1)} ${py(v).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  };

  const buildDots = (arr, fill, r) =>
    arr
      .map((v, i) =>
        v === null
          ? ''
          : `<circle cx="${px(i).toFixed(1)}" cy="${py(v).toFixed(1)}" r="${r}" fill="${fill}" stroke="#ffffff" stroke-width="1"/>`
      )
      .join('');

  const gridAndYAxis = yTicks
    .map((v) => {
      const y = py(v).toFixed(1);
      const isZero = v === 0;
      const line = isZero
        ? `<line x1="${padLeft}" y1="${y}" x2="${W - padRight}" y2="${y}" class="snotel-axis-base"/>`
        : `<line x1="${padLeft}" y1="${y}" x2="${W - padRight}" y2="${y}" class="snotel-axis-grid"/>`;
      const label = `<text x="${padLeft - 6}" y="${(Number(y) + 3).toFixed(1)}" text-anchor="end" class="snotel-axis-label">${v}&quot;</text>`;
      return `${line}${label}`;
    })
    .join('');

  const xLabelIndices = [];
  if (n <= 7) {
    for (let i = 0; i < n; i++) xLabelIndices.push(i);
  } else {
    const stride = Math.ceil((n - 1) / 4);
    for (let i = 0; i < n; i += stride) xLabelIndices.push(i);
    if (xLabelIndices[xLabelIndices.length - 1] !== n - 1) xLabelIndices.push(n - 1);
  }

  const xAxisLabels = xLabelIndices
    .map((i) => {
      const x = px(i).toFixed(1);
      const anchor = n > 1 && i === n - 1 ? 'end' : 'middle';
      const lbl = escapeHtml(formatShortMd(daily[i]?.date));
      return `<text x="${x}" y="${(baseY + 14).toFixed(1)}" text-anchor="${anchor}" class="snotel-axis-label">${lbl}</text>`;
    })
    .join('');

  const depthPath = buildPath(depths);
  const swePath = buildPath(swes);
  const depthDots = buildDots(depths, '#0E7490', '2.6');
  const sweDots = buildDots(swes, '#F26511', '2.3');
  const firstDay = formatShortMd(daily[0]?.date);
  const lastDay = formatShortMd(daily[daily.length - 1]?.date);
  const rangeText = n > 1 ? `${firstDay} – ${lastDay}` : firstDay;

  return `
    <div class="snotel-chart-card">
      <div class="snotel-chart-head">
        <span>7-Day Snowpack Trend (${escapeHtml(rangeText)})</span>
        <span class="snotel-chart-legend">
          <span><i style="background:#0E7490"></i>Depth (in)</span>
          <span><i style="background:#F26511"></i>SWE (in)</span>
        </span>
      </div>
      <svg viewBox="0 0 ${W} ${H}" class="snotel-svg" role="img" aria-label="7-day Snow Depth and SWE trend in inches">
        ${gridAndYAxis}
        ${xAxisLabels}
        ${depthPath ? `<path d="${depthPath}" fill="none" stroke="#0E7490" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
        ${swePath ? `<path d="${swePath}" fill="none" stroke="#F26511" stroke-width="2.0" stroke-dasharray="4 2" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
        ${depthDots}
        ${sweDots}
      </svg>
    </div>
  `;
}

function renderSnotelPanel() {
  const catalog = state.snotelCatalog || [];
  const station = state.selectedSnotelTriplet
    ? catalog.find((s) => s.triplet === state.selectedSnotelTriplet) || null
    : null;

  if (!station) {
    const snaps = state.snotelSnapshots || {};
    dom.panelBody.innerHTML = `
      <div class="empty-state">
        <h2>SNOTEL Stations</h2>
        <p>Click any teal SNOTEL station circle on the map (or choose a station below) for live NRCS snow depth, SWE, temperature, and 7-day trends.</p>
        <div class="picker-list">
          ${catalog
            .map((s) => {
              const snap = snaps[s.triplet];
              const rangeName = AVALANCHE_ZONE_BY_ID[s.zoneId]?.name || s.state || '';
              const depthText = snap && snap.snowDepthIn != null ? ` · Snow ${Math.round(snap.snowDepthIn)}"` : '';
              return `
                <button type="button" class="quick-point-btn" data-action="pick-snotel" data-triplet="${escapeHtml(s.triplet)}">
                  <span class="quick-point-name">${escapeHtml(s.name)}</span>
                  <span class="quick-point-sub">${escapeHtml(rangeName)} · ${Number(s.elevationFt || 0).toLocaleString()} ft${escapeHtml(depthText)}</span>
                </button>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
    return;
  }

  const rangeName = AVALANCHE_ZONE_BY_ID[station.zoneId]?.name || station.county || station.state || '';
  const elevText = Number.isFinite(station.elevationFt) ? `${station.elevationFt.toLocaleString()} ft` : '';
  const detail = state.snotelDetail?.triplet === station.triplet ? state.snotelDetail : null;
  const obsStamp = detail?.observedAt ? `Observed ${formatSnotelTimestamp(detail.observedAt)}` : 'NRCS SNOTEL';

  const headerHtml = `
    <div class="snotel-head">
      <div class="forecast-kicker">
        <span class="kicker-pill">SNOTEL STATION</span>
        <span class="updated-stamp">${escapeHtml(obsStamp)}</span>
      </div>
      <h3 class="snotel-title">${escapeHtml(station.name)}</h3>
      <p class="snotel-meta">${escapeHtml([rangeName, elevText].filter(Boolean).join(' · '))}</p>
    </div>
  `;

  if (state.snotelDetailLoading) {
    dom.panelBody.innerHTML = `${headerHtml}${renderLoadingHtml('Fetching NRCS SNOTEL telemetry…', `Loading 7-day & 24h readings for ${station.name}`)}`;
    return;
  }

  if (state.snotelDetailError || !detail) {
    dom.panelBody.innerHTML = `${headerHtml}${renderErrorHtml(
      'Could not load SNOTEL telemetry',
      state.snotelDetailError || 'NRCS AWDB did not return data for this station.',
      '<button type="button" class="btn-primary" data-action="retry-snotel">Retry Request</button>'
    )}`;
    return;
  }

  const L = detail.latest || {};
  const fmtInCm = (v) =>
    v == null ? { main: '—', sub: '' } : { main: `${v.toFixed(1)}"`, sub: `${Math.round(v * 2.54)} cm` };
  const fmtTemp = (v) =>
    v == null ? { main: '—', sub: '' } : { main: `${Math.round(v)}°F`, sub: `${Math.round(((v - 32) * 5) / 9)}°C` };
  const fmtTempCell = (v) =>
    v == null ? '—' : `${Math.round(v)}°F<span>${Math.round(((v - 32) * 5) / 9)}°C</span>`;

  const depthKpi = fmtInCm(L.snowDepthIn);
  const sweKpi = fmtInCm(L.sweIn);
  const tempKpi = fmtTemp(L.tempF);
  const precipKpi = fmtInCm(L.precipWyIn);

  const tMin = L.tempMinF != null ? L.tempMinF : null;
  const tMax = L.tempMaxF != null ? L.tempMaxF : null;
  const tAvg =
    L.tempAvgF != null
      ? L.tempAvgF
      : tMin != null && tMax != null
        ? Math.round(((tMin + tMax) / 2) * 10) / 10
        : null;
  const minKpi = fmtTemp(tMin);
  const avgKpi = fmtTemp(tAvg);
  const maxKpi = fmtTemp(tMax);

  const fallbackAt = detail.observedAt || L.date || null;
  const fmtSampled = (ts) => {
    const formatted = formatSnotelTimestamp(ts || fallbackAt);
    return formatted ? `<span class="snotel-kpi-time">Sampled ${escapeHtml(formatted)}</span>` : '';
  };
  const fallbackTempStatsRow = (detail.daily || [])
    .slice()
    .reverse()
    .find((d) => d && (d.tmin != null || d.tavg != null || d.tmax != null));
  const rawRangeDate = L.tempStatsDate || fallbackTempStatsRow?.date || null;
  const rangeDateLabel = rawRangeDate
    ? `Daily Range (${formatSnotelTimestamp(rawRangeDate)})`
    : 'Daily Range (Latest Full Day)';

  const tableRows = (detail.daily || [])
    .slice()
    .reverse()
    .map((d) => {
      const sd = d.snowDepthIn != null ? `${d.snowDepthIn.toFixed(1)}"<span>${Math.round(d.snowDepthIn * 2.54)} cm</span>` : '—';
      const sw = d.sweIn != null ? `${d.sweIn.toFixed(1)}"<span>${Math.round(d.sweIn * 2.54)} cm</span>` : '—';
      const rowTmin = d.tmin != null ? d.tmin : null;
      const rowTmax = d.tmax != null ? d.tmax : null;
      const rowTavg =
        d.tavg != null
          ? d.tavg
          : rowTmin != null && rowTmax != null
            ? (rowTmin + rowTmax) / 2
            : d.tempF != null
              ? d.tempF
              : null;
      return `<tr>
        <td>${escapeHtml(d.date.slice(5))}</td>
        <td>${sd}</td>
        <td>${sw}</td>
        <td>${fmtTempCell(rowTmin)}</td>
        <td>${fmtTempCell(rowTavg)}</td>
        <td>${fmtTempCell(rowTmax)}</td>
      </tr>`;
    })
    .join('');

  dom.panelBody.innerHTML = `
    ${headerHtml}
    <div class="snotel-kpi-grid">
      <div class="snotel-kpi">
        <span class="snotel-kpi-label">Snow Depth</span>
        <span class="snotel-kpi-val">${escapeHtml(depthKpi.main)}</span>
        <span class="snotel-kpi-sub">${escapeHtml(depthKpi.sub)} ${formatSnotelDeltaHtml(L.snowDepth24hDelta)}</span>
        ${fmtSampled(L.snowDepthAt)}
      </div>
      <div class="snotel-kpi">
        <span class="snotel-kpi-label">Snow Water Eq (SWE)</span>
        <span class="snotel-kpi-val">${escapeHtml(sweKpi.main)}</span>
        <span class="snotel-kpi-sub">${escapeHtml(sweKpi.sub)} ${formatSnotelDeltaHtml(L.swe24hDelta)}</span>
        ${fmtSampled(L.sweAt)}
      </div>
      <div class="snotel-kpi">
        <span class="snotel-kpi-label">Air Temp</span>
        <span class="snotel-kpi-val">${escapeHtml(tempKpi.main)}</span>
        <span class="snotel-kpi-sub">${escapeHtml(tempKpi.sub)}</span>
        ${fmtSampled(L.tempAt)}
        <div class="snotel-temp-range-label">${escapeHtml(rangeDateLabel)}</div>
        <div class="snotel-temp-stats">
          <div class="snotel-temp-stat"><em>Min</em><b>${escapeHtml(minKpi.main)}</b><span>${escapeHtml(minKpi.sub)}</span></div>
          <div class="snotel-temp-stat"><em>Avg</em><b>${escapeHtml(avgKpi.main)}</b><span>${escapeHtml(avgKpi.sub)}</span></div>
          <div class="snotel-temp-stat"><em>Max</em><b>${escapeHtml(maxKpi.main)}</b><span>${escapeHtml(maxKpi.sub)}</span></div>
        </div>
      </div>
      <div class="snotel-kpi">
        <span class="snotel-kpi-label">Water Year Precip</span>
        <span class="snotel-kpi-val">${escapeHtml(precipKpi.main)}</span>
        <span class="snotel-kpi-sub">${escapeHtml(precipKpi.sub)}</span>
        ${fmtSampled(L.precipAt)}
      </div>
    </div>

    ${renderSnotelSparklineHtml(detail.daily)}

    ${
      tableRows
        ? `<div class="snotel-table-wrap"><table class="snotel-table snotel-table-compact">
            <thead><tr><th>Date</th><th>Depth</th><th>SWE</th><th>Min</th><th>Avg</th><th>Max</th></tr></thead>
            <tbody>${tableRows}</tbody>
          </table></div>`
        : ''
    }

    <div class="panel-links">
      ${externalLinkHtml(detail.nrcsUrl, 'View Official NRCS Report ↗')}
    </div>
  `;
}

function renderWebcamPanel() {
  const cameras = state.webcamsData?.cameras || [];
  const cam = state.selectedCamId ? cameras.find((c) => c.id === state.selectedCamId) || null : null;

  if (!cam) {
    dom.panelBody.innerHTML = `
      <div class="empty-state">
        <h2>Mountain Webcams</h2>
        <p>Click any dark camera marker or directional field-of-view cone on the map (or choose a camera below) to inspect live pass and ski-area conditions.</p>
        <div class="picker-list">
          ${cameras
            .map((c) => {
              const rangeName = AVALANCHE_ZONE_BY_ID[c.zoneId]?.name || c.route || '';
              const elev = Number.isFinite(c.elevationFt) ? ` · ${c.elevationFt.toLocaleString()} ft` : '';
              return `
                <button type="button" class="quick-point-btn" data-action="pick-webcam" data-cam-id="${escapeHtml(c.id)}">
                  <span class="quick-point-name">${escapeHtml(c.name)}</span>
                  <span class="quick-point-sub">${escapeHtml(rangeName)}${escapeHtml(elev)} · ${escapeHtml(c.provider || 'Webcam')}</span>
                </button>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
    return;
  }

  const views = Array.isArray(cam.views) ? cam.views : [];
  const activeView = views.find((v) => v.id === state.selectedViewId) || views[0] || null;
  const rangeName = AVALANCHE_ZONE_BY_ID[cam.zoneId]?.name || '';
  const elevText = Number.isFinite(cam.elevationFt) ? `${cam.elevationFt.toLocaleString()} ft` : '';
  const metaLine = [cam.route, elevText, rangeName, cam.provider].filter(Boolean).join(' · ');

  const viewPillsHtml =
    views.length > 1
      ? `<div class="webcam-views" role="group" aria-label="Camera directions">
          ${views
            .map((v) => {
              const dirText =
                v.bearingDeg != null && Number.isFinite(Number(v.bearingDeg))
                  ? `${v.label} (${Math.round(Number(v.bearingDeg))}°)`
                  : v.label;
              const isAct = activeView && v.id === activeView.id;
              return `<button type="button" class="webcam-view-btn ${isAct ? 'active' : ''}" data-action="pick-webcam-view" data-view-id="${escapeHtml(v.id)}" aria-pressed="${String(isAct)}">${escapeHtml(dirText)}</button>`;
            })
            .join('')}
        </div>`
      : '';

  const sourceHref = safeHref(cam.sourceUrl) || '#';
  let mediaHtml = '';
  let actionsHtml = '';

  if (activeView && activeView.type === 'iframe') {
    const iframeUrl = safeHref(activeView.url);
    mediaHtml = iframeUrl
      ? `<div class="webcam-media-box">
          <iframe class="webcam-iframe" src="${escapeHtml(iframeUrl)}" title="${escapeHtml(cam.name)} — ${escapeHtml(activeView.label)}" loading="lazy" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-popups"></iframe>
        </div>`
      : `<div class="webcam-media-box"><div class="webcam-fallback"><span>Live webcam embed URL unavailable.</span></div></div>`;
    actionsHtml = `
      <div class="webcam-actions">
        ${externalLinkHtml(cam.sourceUrl || activeView.url, 'Open Source Webcam Page ↗', 'class="btn-secondary" style="text-decoration:none;"')}
      </div>
    `;
  } else if (activeView) {
    const baseImgUrl = safeHref(activeView.url);
    const bustedUrl = baseImgUrl
      ? `${baseImgUrl}${baseImgUrl.includes('?') ? '&' : '?'}_cb=${state.webcamCacheBust || 1}`
      : '';
    const openLabel = cam.provider === 'WYDOT' ? 'Open Live Camera on WYDOT 511 ↗' : 'Open Source Webcam Page ↗';
    mediaHtml = `
      <div class="webcam-media-box">
        ${
          bustedUrl
            ? `<img class="webcam-img" src="${escapeHtml(bustedUrl)}" alt="${escapeHtml(cam.name)} — ${escapeHtml(activeView.label)}" referrerpolicy="no-referrer" />`
            : ''
        }
        <div class="webcam-fallback" ${bustedUrl ? 'hidden' : ''}>
          <span>Live camera snapshot could not be loaded right now.</span>
          ${sourceHref !== '#' ? externalLinkHtml(sourceHref, openLabel, 'class="btn-primary" style="text-decoration:none;"') : ''}
        </div>
      </div>
    `;
    actionsHtml = `
      <div class="webcam-actions">
        <button type="button" class="btn-primary" data-action="refresh-webcam">↻ Refresh</button>
        ${externalLinkHtml(cam.sourceUrl, openLabel, 'class="btn-secondary" style="text-decoration:none;"')}
      </div>
    `;
  }

  dom.panelBody.innerHTML = `
    <div class="webcam-head">
      <div class="forecast-kicker">
        <span class="kicker-pill">MOUNTAIN WEBCAM</span>
        <span class="updated-stamp">${escapeHtml(cam.provider || 'Live Feed')}</span>
      </div>
      <h3 class="webcam-title">${escapeHtml(cam.name)}</h3>
      <p class="webcam-meta">${escapeHtml(metaLine)}</p>
    </div>
    ${viewPillsHtml}
    ${mediaHtml}
    ${actionsHtml}
  `;
}

function renderObsDetailHtml(selected, { submitBtnHtml = '', isDemo = false } = {}) {
  const dt = selected.observedAt ? formatMountainTime(selected.observedAt) : '';
  const badges = [];
  if (selected.instability?.avalanches) {
    badges.push(`<span class="obs-badge warn">Avalanches${selected.avalanchesCount ? ` (${selected.avalanchesCount})` : ''}</span>`);
  }
  if (selected.instability?.cracking) badges.push('<span class="obs-badge">Cracking</span>');
  if (selected.instability?.collapsing) badges.push('<span class="obs-badge">Collapsing</span>');
  if (selected.observerType) badges.push(`<span class="obs-badge">${escapeHtml(selected.observerType)}</span>`);

  const mediaHtml = (selected.media || [])
    .map((m) => {
      const u = typeof m.url === 'object' ? m.url : { large: m.url, thumbnail: m.url };
      const thumb = safeHref(u.thumbnail || u.medium || u.large || u.original);
      const full = safeHref(u.large || u.original || u.medium || thumb);
      if (!thumb || !full) return '';
      return `<a class="nac-media-item" href="${escapeHtml(full)}" target="_blank" rel="noopener noreferrer">
        <img src="${escapeHtml(thumb)}" alt="${escapeHtml(m.caption || selected.locationName)}" loading="lazy" referrerpolicy="no-referrer" />
        ${m.caption ? `<span>${escapeHtml(m.caption)}</span>` : ''}
      </a>`;
    })
    .filter(Boolean)
    .join('');

  const permHref = safeHref(selected.permalink);

  return `
    <div class="obs-toolbar">
      <button type="button" class="btn-secondary" data-action="obs-back">${isDemo ? '← All Sample Observations' : '← All Observations'}</button>
      ${submitBtnHtml}
    </div>
    <div class="forecast-kicker">
      <span class="kicker-pill">${isDemo ? 'SAMPLE OBSERVATION' : 'FIELD OBSERVATION'}</span>
      ${dt ? `<span class="updated-stamp">${escapeHtml(dt)}</span>` : ''}
    </div>
    <h3 class="snotel-title">${escapeHtml(selected.locationName)}</h3>
    <p class="snotel-meta">${escapeHtml([selected.zoneName, selected.organization].filter(Boolean).join(' · '))}</p>
    ${badges.length ? `<div class="obs-badges">${badges.join('')}</div>` : ''}
    ${!isDemo && state.obsDetailLoading ? '<div class="nac-loading-note">Loading full observation details…</div>' : ''}
    ${selected.summary ? `<div class="nac-prose"><p>${escapeHtml(selected.summary)}</p></div>` : ''}
    ${mediaHtml ? `<div class="nac-media-grid">${mediaHtml}</div>` : ''}
    ${permHref ? `<div class="panel-links">${externalLinkHtml(permHref, 'View Full Observation ↗')}</div>` : ''}
  `;
}

function renderObsListHtml(list) {
  return `
    <div class="obs-list">
      ${list
        .map((o) => {
          const dt = o.observedAt ? formatMountainTime(o.observedAt) : '';
          const flags = [];
          if (o.instability?.avalanches) flags.push('<span class="obs-badge warn">Avalanches</span>');
          if (o.instability?.cracking) flags.push('<span class="obs-badge">Cracking</span>');
          if (o.instability?.collapsing) flags.push('<span class="obs-badge">Collapsing</span>');
          return `
            <button type="button" class="obs-item" data-action="pick-obs" data-obs-id="${escapeHtml(o.id)}">
              <span class="obs-item-title">${escapeHtml(o.locationName)}</span>
              <span class="obs-item-meta">${escapeHtml([dt, o.zoneName, o.observerType].filter(Boolean).join(' · '))}</span>
              ${flags.length ? `<div class="obs-badges">${flags.join('')}</div>` : ''}
            </button>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderObservationsPanel() {
  if (state.obsLoading && !state.obsData) {
    dom.panelBody.innerHTML = renderLoadingHtml('Loading field observations…', 'Checking NAC Avalanche.org observations feed');
    return;
  }

  const data = state.obsData;
  const submitHref = safeHref(data?.submitUrl || OBSERVATIONS_SUBMIT_URL) || OBSERVATIONS_SUBMIT_URL;
  const submitBtnHtml = `<a class="obs-submit-btn" href="${escapeHtml(submitHref)}" target="_blank" rel="noopener noreferrer">Submit an Observation ↗</a>`;

  // Fallback mode (HTTP 401/403/CORS on non-authorized origins like github.io)
  if (!data || data.mode !== 'native') {
    const embedHref = safeHref(data?.embedUrl || OBSERVATIONS_EMBED_URL) || OBSERVATIONS_EMBED_URL;
    const avalanchesHref = safeHref(data?.avalanchesUrl || OBSERVATIONS_AVALANCHES_URL) || OBSERVATIONS_AVALANCHES_URL;
    const demoSrc = state.obsDemoEnabled ? getDemoObservations() : null;
    const selectedDemo =
      demoSrc && state.selectedObsId ? state.obsDetail || demoSrc.byId[state.selectedObsId] || null : null;

    const demoSectionHtml = state.obsDemoEnabled
      ? `
        <div class="obs-demo-banner" role="note">
          <strong>SAMPLE PREVIEW</strong> · Illustrative demo data (not live NAC reports)
        </div>
        ${
          selectedDemo
            ? renderObsDetailHtml(selectedDemo, { isDemo: true })
            : renderObsListHtml(demoSrc.observations)
        }
      `
      : '';

    dom.panelBody.innerHTML = `
      <div class="obs-wrap">
        <section class="obs-fallback-card" aria-label="Field Observations">
          <div class="obs-fallback-head">
            <h3 class="obs-fallback-title">Field Observations</h3>
            <span class="obs-fallback-badge">Live Markers on ewyoavalanche.org</span>
          </div>
          <p class="obs-fallback-note">
            NAC restricts live observation API access to authorized domains. On <code>ewyoavalanche.org</code>, field reports automatically plot as interactive map markers here.
          </p>
          <div class="obs-fallback-actions">
            <a class="btn-primary obs-fallback-link" href="${escapeHtml(embedHref)}" target="_blank" rel="noopener noreferrer">Open Live Observations ↗</a>
            <div class="obs-fallback-secondary-row">
              <a class="btn-secondary obs-fallback-link" href="${escapeHtml(avalanchesHref)}" target="_blank" rel="noopener noreferrer">Avalanche Activity ↗</a>
              <a class="btn-secondary obs-fallback-link" href="${escapeHtml(submitHref)}" target="_blank" rel="noopener noreferrer">Submit an Observation ↗</a>
            </div>
          </div>
          <div class="obs-demo-toggle-row">
            <button type="button" class="btn-secondary obs-demo-toggle-btn ${state.obsDemoEnabled ? 'is-active' : ''}" data-action="toggle-obs-demo" aria-pressed="${String(Boolean(state.obsDemoEnabled))}">
              ${state.obsDemoEnabled ? 'Hide Sample Markers' : 'Preview Sample Map Markers'}
            </button>
          </div>
        </section>
        ${demoSectionHtml}
      </div>
    `;
    return;
  }

  // Native mode (HTTP 200 on NAC-authorized origins & localhost)
  const selected = state.selectedObsId ? state.obsDetail || data.byId[state.selectedObsId] || null : null;

  if (selected) {
    dom.panelBody.innerHTML = `
      <div class="obs-wrap">
        ${renderObsDetailHtml(selected, { submitBtnHtml, isDemo: false })}
      </div>
    `;
    return;
  }

  const list = data.observations || [];
  dom.panelBody.innerHTML = `
    <div class="obs-wrap">
      <div class="obs-toolbar">
        <span class="kicker-pill">RECENT OBSERVATIONS (${list.length})</span>
        ${submitBtnHtml}
      </div>
      ${
        list.length
          ? renderObsListHtml(list)
          : '<p style="font-size:13px;color:var(--text-muted);">No field observations posted in the past 14 days.</p>'
      }
    </div>
  `;
}

function renderSheltersPanel() {
  if (state.sheltersLoading && !state.sheltersData) {
    dom.panelBody.innerHTML = renderLoadingHtml('Loading backcountry safety shelters…', 'Reading WyoParks 2027 shelter locations');
    return;
  }

  const data = state.sheltersData;
  const allShelters = data?.shelters || [];
  const radioCh = data?.radioChannel || EMERGENCY_RADIO_CHANNEL;
  const activeZoneId = state.selectedEwaicZoneId;
  const activeZoneCfg = activeZoneId ? AVALANCHE_ZONE_BY_ID[activeZoneId] : null;
  const filtered = activeZoneId ? getSheltersForZone(allShelters, activeZoneId) : allShelters;
  const selected = state.selectedShelterId
    ? filtered.find((s) => s.id === state.selectedShelterId) || null
    : null;

  let selectedHtml = '';
  if (selected) {
    const coordsText = `${selected.lat.toFixed(5)}, ${selected.lon.toFixed(5)}`;
    const googleMapUrl = `https://www.google.com/maps?q=${encodeURIComponent(`${selected.lat},${selected.lon}`)}&t=k&z=16`;
    selectedHtml = `
      <section class="shelter-card" aria-label="${escapeHtml(selected.name)}">
        <div class="shelter-card-head">
          <span class="shelter-zone-pill">${escapeHtml(selected.zoneName || 'Eastern Wyoming')}</span>
          <span class="radio-badge">Emergency Radio Ch ${escapeHtml(selected.radioChannel || radioCh)}</span>
        </div>
        <h3>${escapeHtml(selected.name)}</h3>
        <p class="shelter-meta">
          <strong>${escapeHtml(selected.county)}</strong>${selected.trail ? ` · Snowmobile Trail ${escapeHtml(selected.trail)}` : ''}
        </p>
        ${selected.notes ? `<p class="shelter-meta">${escapeHtml(selected.notes)}</p>` : ''}
        <div class="shelter-coords-row">
          <span class="shelter-coords-code">${escapeHtml(coordsText)}</span>
          <button type="button" class="btn-secondary" data-action="copy-shelter-coords" data-coords="${escapeHtml(coordsText)}" style="padding:4px 9px;font-size:11.5px;">Copy Coords</button>
          <a class="btn-secondary" href="${escapeHtml(googleMapUrl)}" target="_blank" rel="noopener noreferrer" title="Google Maps (Satellite)" aria-label="Open ${escapeHtml(selected.name)} in Google Maps (Satellite)" style="padding:4px 9px;font-size:11.5px;text-decoration:none;">Google Maps ↗</a>
        </div>
        ${
          selected.countyFips
            ? `<div class="shelter-actions">
                <button type="button" class="btn-primary" data-action="shelter-to-emergency" data-fips="${escapeHtml(selected.countyFips)}">View ${escapeHtml(selected.county)} Emergency Contact →</button>
              </div>`
            : ''
        }
      </section>
    `;
  }

  const filterBarHtml = activeZoneCfg
    ? `<div class="safety-filter-bar">
        <span>Showing <strong>${filtered.length}</strong> ${filtered.length === 1 ? 'shelter' : 'shelters'} in <strong>${escapeHtml(activeZoneCfg.name)}</strong></span>
        <span class="radio-badge">Radio Ch ${escapeHtml(radioCh)}</span>
      </div>`
    : `<div class="safety-filter-bar"><span>All <strong>${allShelters.length}</strong> verified backcountry safety shelters</span><span class="radio-badge">Radio Ch ${escapeHtml(radioCh)}</span></div>`;

  const listHtml = filtered
    .map(
      (s) => `
      <button type="button" class="shelter-item ${s.id === state.selectedShelterId ? 'is-selected' : ''}" data-action="pick-shelter" data-shelter-id="${escapeHtml(s.id)}">
        <span class="shelter-item-name">${escapeHtml(s.name)}</span>
        <span class="shelter-item-sub">${escapeHtml(s.zoneName)} · ${escapeHtml(s.county)}${s.trail ? ` · Trail ${escapeHtml(s.trail)}` : ''}</span>
      </button>
    `
    )
    .join('');

  const sourceHref = safeHref(data?.sourceUrl || 'https://wyoparks.wyo.gov/index.php/snowmobile/snowmobile-maps-trails');

  dom.panelBody.innerHTML = `
    <div class="safety-wrap" id="panelShelters">
      ${selectedHtml}
      ${filterBarHtml}
      <div class="shelter-list">${listHtml}</div>
      <div class="safety-source-footer">
        Source: ${sourceHref ? `<a href="${escapeHtml(sourceHref)}" target="_blank" rel="noopener noreferrer">Wyoming State Parks 2027 Snowmobile GeoPDFs ↗</a>` : 'Wyoming State Parks 2027 Snowmobile GeoPDFs'}
      </div>
    </div>
  `;
}

function renderCountyCardHtml(c, { isSelected = false, isZoneMatch = false } = {}) {
  const zoneTags = (c.zones || [])
    .map((zId) => AVALANCHE_ZONE_BY_ID[zId]?.name || zId)
    .map((zName) => `<span class="county-zone-tag">${escapeHtml(zName)}</span>`)
    .join('');

  const dispatchTel = c.dispatchPhone ? safeHref(`tel:${c.dispatchPhone.replace(/[^+\d]/g, '')}`) : '';
  const hasDistinctOffice = c.officePhone && c.officePhone !== c.dispatchPhone;
  const officeTel = hasDistinctOffice ? safeHref(`tel:${c.officePhone.replace(/[^+\d]/g, '')}`) : '';
  const sheriffHref = safeHref(c.sheriffUrl);
  const sarHref = safeHref(c.sarUrl);

  return `
    <article class="county-card ${isSelected ? 'is-selected' : ''} ${isZoneMatch ? 'is-zone-match' : ''}">
      <div class="county-card-head">
        <button type="button" class="county-name-btn" data-action="pick-county" data-fips="${escapeHtml(c.fips)}">${escapeHtml(c.countyName)}</button>
        <div class="county-zone-tags">${zoneTags}</div>
      </div>
      <div class="county-detail-row">
        <strong>Sheriff ${escapeHtml(c.sheriffName || '')}</strong> · ${escapeHtml(c.sheriffOffice || '')}
      </div>
      <div class="county-phone-row">
        ${dispatchTel ? `<a class="county-phone-btn" href="${escapeHtml(dispatchTel)}">24/7 Dispatch: ${escapeHtml(c.dispatchPhone)}</a>` : ''}
        ${officeTel ? `<a class="btn-secondary" href="${escapeHtml(officeTel)}" style="padding:4px 9px;font-size:11.5px;text-decoration:none;">Office: ${escapeHtml(c.officePhone)}</a>` : ''}
        <span class="radio-badge">Radio Ch ${escapeHtml(c.radioChannel || EMERGENCY_RADIO_CHANNEL)}</span>
      </div>
      ${
        c.sarName
          ? `<div class="county-detail-row"><strong>Search &amp; Rescue:</strong> ${escapeHtml(c.sarName)}</div>`
          : ''
      }
      <div class="county-links">
        ${sheriffHref ? `<a class="btn-secondary" href="${escapeHtml(sheriffHref)}" target="_blank" rel="noopener noreferrer" style="padding:4px 9px;font-size:11.5px;text-decoration:none;">County Sheriff Website ↗</a>` : ''}
        ${sarHref ? `<a class="btn-primary" href="${escapeHtml(sarHref)}" target="_blank" rel="noopener noreferrer" style="padding:4px 9px;font-size:11.5px;text-decoration:none;">SAR Website ↗</a>` : ''}
      </div>
    </article>
  `;
}

function renderEmergencyPanel() {
  if (state.countiesLoading && !state.countiesData) {
    dom.panelBody.innerHTML = renderLoadingHtml('Loading county emergency contacts…', 'Sheriff dispatch & Search and Rescue directories');
    return;
  }

  const allCounties = state.countiesData?.counties || [];
  const activeZoneId = state.selectedEwaicZoneId;
  const activeZoneCfg = activeZoneId ? AVALANCHE_ZONE_BY_ID[activeZoneId] : null;
  const filteredCounties = activeZoneId ? getCountiesForZone(allCounties, activeZoneId) : allCounties;
  const selected = state.selectedCountyFips
    ? filteredCounties.find((c) => c.fips === state.selectedCountyFips) || null
    : null;

  const restCounties = filteredCounties
    .filter((c) => !selected || c.fips !== selected.fips)
    .sort((a, b) => a.countyName.localeCompare(b.countyName));

  const filterBarHtml = activeZoneCfg
    ? `<div class="safety-filter-bar"><span>Showing <strong>${filteredCounties.length}</strong> ${filteredCounties.length === 1 ? 'county' : 'counties'} for <strong>${escapeHtml(activeZoneCfg.name)}</strong></span></div>`
    : `<div class="safety-filter-bar"><span>All <strong>${allCounties.length}</strong> Eastern Wyoming counties</span></div>`;

  const bannerHtml = `
    <div class="emergency-banner" role="region" aria-label="Emergency dispatch and radio">
      <a class="emergency-911-btn" href="tel:911">Emergency: Call 911</a>
      <span class="emergency-radio-pill">Emergency Radio Channel: ${escapeHtml(EMERGENCY_RADIO_CHANNEL)}</span>
    </div>
  `;

  dom.panelBody.innerHTML = `
    <div class="safety-wrap" id="panelEmergency">
      ${bannerHtml}
      ${filterBarHtml}
      ${selected ? renderCountyCardHtml(selected, { isSelected: true, isZoneMatch: Boolean(activeZoneId) }) : ''}
      <div class="county-list">
        ${restCounties.map((c) => renderCountyCardHtml(c, { isSelected: false, isZoneMatch: Boolean(activeZoneId) })).join('')}
      </div>
    </div>
  `;
}

function renderPanel() {
  if (state.activePanelTab === 'shelters') {
    renderSheltersPanel();
  } else if (state.activePanelTab === 'emergency') {
    renderEmergencyPanel();
  } else if (state.activePanelTab === 'observations') {
    renderObservationsPanel();
  } else if (state.activePanelTab === 'snotel') {
    renderSnotelPanel();
  } else if (state.activePanelTab === 'webcam') {
    renderWebcamPanel();
  } else if (state.activePanelTab === 'zone') {
    renderZonePanel();
  } else {
    renderPointPanel();
  }
}

/* ---- Single delegated click handler for everything rendered into the panel ---- */
dom.panelBody.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !dom.panelBody.contains(el)) return;

  switch (el.dataset.action) {
    case 'retry-point':
      if (state.pinCoords) selectPoint(state.pinCoords.lat, state.pinCoords.lon, { fly: false, label: state.pinLabel });
      break;
    case 'retry-zone':
      if (state.selectedNwsZoneId) loadZoneForecast(state.selectedNwsZoneId);
      break;
    case 'zoom-wyoming':
      zoomToWyoming();
      break;
    case 'toggle-tip':
      state.elevationTipsExpanded = !state.elevationTipsExpanded;
      renderPanel();
      break;
    case 'jump-zone':
      if (state.selectedEwaicZoneId) {
        if (!state.features.zone && !state.features.avalanche) {
          state.features.zone = true;
          syncHeaderToggles();
          syncDrawerTabs();
        }
        selectEwaicZone(state.selectedEwaicZoneId, { nwsZoneId: state.selectedNwsZoneId, fly: false });
      }
      break;
    case 'subtab':
      state.pointSubTab = el.dataset.subtab;
      renderPanel();
      if (state.pointSubTab === 'hourly') loadHourly();
      break;
    case 'pick-zone':
      selectEwaicZone(el.dataset.ewaicZoneId, { fly: true });
      break;
    case 'pick-subzone':
      selectNwsSubZone(el.dataset.nwsZoneId);
      break;
    case 'pick-snotel':
      selectSnotelStation(el.dataset.triplet, { fly: true });
      break;
    case 'retry-snotel':
      if (state.selectedSnotelTriplet) loadSnotelDetail(state.selectedSnotelTriplet);
      break;
    case 'pick-webcam':
      selectWebcam(el.dataset.camId, null, { fly: true });
      break;
    case 'pick-webcam-view':
      selectWebcamView(el.dataset.viewId);
      break;
    case 'refresh-webcam':
      state.webcamCacheBust = Date.now();
      renderPanel();
      break;
    case 'nac-danger-day':
      state.avDangerDay = el.dataset.day === 'tomorrow' ? 'tomorrow' : 'current';
      renderPanel();
      break;
    case 'toggle-obs-demo':
      state.obsDemoEnabled = !state.obsDemoEnabled;
      if (!state.obsDemoEnabled) {
        state.selectedObsId = null;
        state.obsDetail = null;
      }
      addOrRefreshObsLayers();
      renderPanel();
      break;
    case 'pick-obs':
      selectObservation(el.dataset.obsId, { fly: true });
      break;
    case 'obs-back':
      state.selectedObsId = null;
      state.obsDetail = null;
      addOrRefreshObsLayers();
      renderPanel();
      break;
    case 'pick-shelter':
      selectShelter(el.dataset.shelterId, { fly: true });
      break;
    case 'copy-shelter-coords': {
      const txt = el.dataset.coords || '';
      if (!txt) break;
      const done = () => {
        el.textContent = 'Copied!';
        setTimeout(() => {
          if (el.isConnected) el.textContent = 'Copy Coords';
        }, 1800);
      };
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(txt).then(done).catch(() => done());
      } else {
        done();
      }
      break;
    }
    case 'shelter-to-emergency': {
      const targetFips = el.dataset.fips;
      if (!targetFips) break;
      state.pendingCountyFips = targetFips;
      setEmergencyEnabled(true);
      break;
    }
    case 'pick-county':
      selectCounty(el.dataset.fips, { fly: true });
      break;
    case 'quick-point': {
      const loc = CURATED_LOCATIONS.find((l) => l.name === el.dataset.quickName);
      if (loc) selectPoint(loc.lat, loc.lon, { fly: true, zoom: 11.2, label: loc.name });
      break;
    }
    case 'drop-pin': {
      const z = state.selectedZoneData;
      if (!z) break;
      const props = zoneFeatureProps(z.zoneId);
      const lat = props ? props.centerLat : z.config.fallbackCenter[1];
      const lon = props ? props.centerLon : z.config.fallbackCenter[0];
      const ewaicCfg = state.selectedEwaicZoneId ? AVALANCHE_ZONE_BY_ID[state.selectedEwaicZoneId] : null;
      selectPoint(lat, lon, { fly: true, zoom: 10.6, label: ewaicCfg?.name || z.config.label });
      break;
    }
    case 'toggle-afd':
      toggleAfd();
      break;
    case 'close-afd':
      abortLane('afd');
      state.afdRequestSeq++;
      state.afdState.open = false;
      renderPanel();
      break;
  }
});

/* Capture-phase image error handler for webcam snapshots & NAC problem icons (clean fallback without inline JS) */
dom.panelBody.addEventListener(
  'error',
  (e) => {
    const img = e.target;
    if (!img || !img.classList) return;
    if (img.classList.contains('nac-prob-icon')) {
      img.hidden = true;
      return;
    }
    if (!img.classList.contains('webcam-img')) return;
    img.hidden = true;
    const fb = img.parentElement?.querySelector('.webcam-fallback');
    if (fb) fb.hidden = false;
  },
  true
);

/* ============================================================================
 * Wire Static Toolbar & Portal Toggle Controls
 * ========================================================================== */

dom.btnAllZones.addEventListener('click', () => {
  state.selectedEwaicZoneId = null;
  syncSelectedZoneFeatureState();
  updateZoneChipHighlights();
  map?.fitBounds(REGION_PRESETS.all.bounds, { padding: REGION_PRESETS.all.padding, duration: 800 });
  if (state.drawerOpen && (state.activePanelTab === 'shelters' || state.activePanelTab === 'emergency')) {
    renderPanel();
  } else if (state.drawerOpen && state.activePanelTab === 'zone') {
    if (state.features.zone) {
      renderPanel();
    } else if (state.features.point) {
      setActivePanelTab('point');
    } else {
      // Avalanche ON alone on All Zones -> collapse drawer to show full-width shaded map
      setDrawerOpen(false);
    }
  }
  syncUrlNow();
});

dom.toggle3dBtn.addEventListener('click', toggle3dTerrain);
dom.toggleZonesBtn.addEventListener('click', () => setZonesVisibility(!state.zonesVisible));

dom.centerPinBtn.addEventListener('click', () => {
  if (state.pinCoords && map) {
    map.flyTo({ center: [state.pinCoords.lon, state.pinCoords.lat], zoom: Math.max(map.getZoom(), 11) });
  }
});

dom.tabPoint.addEventListener('click', () => openDrawer('point'));
dom.tabZone.addEventListener('click', () => openDrawer('zone'));
dom.tabSnotel?.addEventListener('click', () => openDrawer('snotel'));
dom.tabWebcam?.addEventListener('click', () => openDrawer('webcam'));
dom.tabObservations?.addEventListener('click', () => openDrawer('observations'));
dom.tabShelters?.addEventListener('click', () => openDrawer('shelters'));
dom.tabEmergency?.addEventListener('click', () => openDrawer('emergency'));
dom.drawerCloseBtn.addEventListener('click', closeDrawer);

dom.toggleAvalanche.addEventListener('click', () => setAvalancheEnabled(!state.features.avalanche));
dom.toggleObservations?.addEventListener('click', () => setObservationsEnabled(!state.features.observations));
dom.toggleSnotel?.addEventListener('click', () => setSnotelEnabled(!state.features.snotel));
dom.toggleWebcams?.addEventListener('click', () => setWebcamsEnabled(!state.features.webcams));
dom.togglePoint.addEventListener('click', () => setPointEnabled(!state.features.point));
dom.toggleZone.addEventListener('click', () => setZoneEnabled(!state.features.zone));
dom.toggleShelters?.addEventListener('click', () => setSheltersEnabled(!state.features.shelters));
dom.toggleEmergency?.addEventListener('click', () => setEmergencyEnabled(!state.features.emergency));

dom.snotelLabelMode?.addEventListener('change', () => {
  state.snotelLabelMode = dom.snotelLabelMode.value || 'depth';
  addOrRefreshSnotelLayers();
  syncUrlNow();
});

/* ============================================================================
 * Forecast Loops (lazy-loaded module, independent toggle)
 * ========================================================================== */

let modelCtl = null;
let modelCtlPromise = null;
let loopsSeq = 0;

async function ensureModelController() {
  if (modelCtl) return modelCtl;
  if (!modelCtlPromise) {
    modelCtlPromise = import('./model-loops.js')
      .then((mod) => {
        modelCtl = mod.createModelLoopsController({
          map,
          uiRoot: dom.modelBar,
          dialogEl: dom.modelDialog,
          onStatusChange: () => {}, // module renders its own status banner
          onFrameChange: ({ frameIdx, layerId } = {}) => {
            if (layerId) state.loopKey = layerId;
            if (Number.isInteger(frameIdx)) state.loopFrame = frameIdx;
            scheduleUrlSync();
          }
        });
        return modelCtl;
      })
      .catch((err) => {
        modelCtlPromise = null;
        throw err;
      });
  }
  return modelCtlPromise;
}

async function setLoopsEnabled(enabled) {
  const seq = ++loopsSeq;
  state.features.loops = Boolean(enabled);
  document.body.classList.toggle('mode-models', state.features.loops);
  syncHeaderToggles();
  updateAvalancheLegend();
  applyZoneLayerPaint();
  applyCountyLayerPaint();

  if (state.features.loops) {
    if (!map) {
      dom.modelBar.hidden = false;
      dom.modelBar.textContent = 'Forecast loops need the map, which could not load.';
      return;
    }
    try {
      const ctl = await ensureModelController();
      if (seq !== loopsSeq || !state.features.loops) return;
      await ctl.attach();
      if (seq !== loopsSeq || !state.features.loops) return;
      if (state.loopKey) ctl.setLayer(state.loopKey);
      if (Number.isInteger(state.loopFrame) && state.loopFrame >= 0) ctl.setFrame(state.loopFrame);
      if (state.pinCoords && ctl.isAttached()) {
        ctl.sampleAt({ lng: state.pinCoords.lon, lat: state.pinCoords.lat });
      }
      resizeMapSmooth();
    } catch (err) {
      console.warn('Forecast Loops failed to load:', err);
      dom.modelBar.hidden = false;
      dom.modelBar.textContent = 'Forecast Loops could not be loaded right now. Please try again later.';
    }
  } else {
    modelCtl?.detach();
    dom.modelBar.hidden = true;
    dom.modelBar.textContent = '';
    resizeMapSmooth();
  }
}

dom.toggleLoops.addEventListener('click', () => setLoopsEnabled(!state.features.loops));

/* ============================================================================
 * Full EWAIC Site Navigation, Dropdowns, Mobile Drawer & Share Link
 * ========================================================================== */

function closeAllNavMenus() {
  dom.siteNav?.querySelectorAll('.site-nav-dropdown.open').forEach((dd) => {
    dd.classList.remove('open');
    dd.querySelector('.site-nav-trigger')?.setAttribute('aria-expanded', 'false');
  });
  if (dom.mobileNavPanel) {
    dom.mobileNavPanel.hidden = true;
    dom.btnMobileNav?.setAttribute('aria-expanded', 'false');
  }
}

function updateNavActiveState(pageId) {
  const meta = PAGE_META[pageId] || PAGE_META[''];
  const activeGroup = meta.navGroup || 'map';
  dom.siteHeader?.querySelectorAll('[data-nav-group]').forEach((el) => {
    el.classList.toggle('active', el.dataset.navGroup === activeGroup);
  });
  dom.siteHeader?.querySelectorAll('[data-nav-page]').forEach((el) => {
    el.classList.toggle('active', (el.dataset.navPage || '') === pageId);
  });
}

async function navigateToPage(pageId, { push = true } = {}) {
  const target = VALID_PAGES.includes(pageId) ? pageId : '';
  state.currentPage = target;
  closeAllNavMenus();

  const meta = PAGE_META[target] || PAGE_META[''];
  document.title = meta.title;
  const metaDesc = document.querySelector('meta[name="description"]');
  if (metaDesc && meta.description) metaDesc.setAttribute('content', meta.description);

  updateNavActiveState(target);

  if (!target) {
    if (dom.sitePageView) dom.sitePageView.hidden = true;
    if (dom.mapViewShell) dom.mapViewShell.hidden = false;
    resizeMapSmooth();
  } else {
    if (dom.mapViewShell) dom.mapViewShell.hidden = true;
    if (dom.sitePageView) {
      dom.sitePageView.hidden = false;
      if (!state.siteContent) {
        dom.sitePageView.innerHTML = renderLoadingHtml('Loading page…', '');
        try {
          state.siteContent = await loadSiteContent();
        } catch (err) {
          console.warn('Could not load site content:', err);
        }
      }
      if (state.currentPage === target && state.siteContent) {
        renderSitePage(dom.sitePageView, target, state.siteContent, {
          onNavigate: (nextPage) => navigateToPage(nextPage, { push: true })
        });
      }
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  syncUrlNow({ push });
}

async function copyShareUrl() {
  const url = buildShareUrl(getCurrentUrlState({ includeCamera: true }), window.location.href);
  syncUrlState(getCurrentUrlState({ includeCamera: true }), { push: false });

  let copied = false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(url);
      copied = true;
    }
  } catch (_) {}

  if (!copied) {
    try {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      copied = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (_) {}
  }

  if (dom.shareToast) {
    dom.shareToast.textContent = copied ? 'Share link copied!' : 'URL updated in address bar';
    dom.shareToast.hidden = false;
    clearTimeout(shareToastTimer);
    shareToastTimer = setTimeout(() => {
      dom.shareToast.hidden = true;
    }, 2500);
  }
}

// Header dropdowns, mobile menu, Share & SPA nav link delegation
dom.siteHeader?.addEventListener('click', (e) => {
  const trigger = e.target.closest('.site-nav-trigger');
  if (trigger) {
    const dd = trigger.closest('.site-nav-dropdown');
    const wasOpen = dd.classList.contains('open');
    closeAllNavMenus();
    if (!wasOpen) {
      dd.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
    }
    return;
  }

  if (e.target.closest('[data-mobile-share]')) {
    closeAllNavMenus();
    copyShareUrl();
    return;
  }

  const navLink = e.target.closest('[data-nav-page]');
  if (navLink && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)) {
    e.preventDefault();
    navigateToPage(navLink.dataset.navPage || '', { push: true });
  }
});

dom.btnMobileNav?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!dom.mobileNavPanel) return;
  const open = dom.mobileNavPanel.hidden;
  closeAllNavMenus();
  dom.mobileNavPanel.hidden = !open;
  dom.btnMobileNav.setAttribute('aria-expanded', String(open));
});

dom.btnShareLink?.addEventListener('click', copyShareUrl);

document.addEventListener('click', (e) => {
  if (!e.target.closest('#siteHeader')) {
    closeAllNavMenus();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAllNavMenus();
});

window.addEventListener('popstate', () => {
  const next = parseUrlState(window.location.search);
  navigateToPage(next.page, { push: false });
});

/* ============================================================================
 * Iframe Auto-Height (postMessage to the embedding page; no-op unless embedded)
 * ========================================================================== */

function setupEmbedAutoHeight() {
  if (!state.isEmbed || window.parent === window || typeof ResizeObserver === 'undefined') return;
  const moduleEl = document.querySelector('.weather-module');
  if (!moduleEl) return;

  let frame = 0;
  let lastHeight = 0;
  const post = () => {
    frame = 0;
    const height = Math.ceil(moduleEl.getBoundingClientRect().height);
    if (height === lastHeight) return;
    lastHeight = height;
    window.parent.postMessage({ type: 'ewaic-weather-resize', height }, '*');
  };
  notifyEmbedHeight = () => {
    if (!frame) frame = requestAnimationFrame(post);
  };

  new ResizeObserver(notifyEmbedHeight).observe(moduleEl);
  post();
}

/* ============================================================================
 * Boot Sequence: Site Content + Official Avalanche.org Zones + NWS + URL Hydration
 * ========================================================================== */

async function bootstrap() {
  if (dom.snotelLabelMode) dom.snotelLabelMode.value = state.snotelLabelMode;
  dom.toggle3dBtn.classList.toggle('active-orange', state.is3d);
  dom.toggleZonesBtn.classList.toggle('active-orange', state.zonesVisible);

  syncPointMarkerVisibility();
  syncHeaderToggles();
  syncDrawerTabs();
  updateAvalancheLegend();
  updateSnotelBar();
  renderZoneChips();
  renderPanel();
  setupEmbedAutoHeight();
  updateNavActiveState(state.currentPage);

  // Prevent map flash when landing directly on a content page (?p=...)
  if (state.currentPage) {
    if (dom.mapViewShell) dom.mapViewShell.hidden = true;
    if (dom.sitePageView) {
      dom.sitePageView.hidden = false;
      dom.sitePageView.innerHTML = renderLoadingHtml('Loading page…', '');
    }
  }

  // If landing on a content page (?p=...), render it right away once site-content.json resolves
  const siteContentPromise = !state.isEmbed || state.currentPage
    ? loadSiteContent().catch((err) => {
        console.warn('Site content unavailable:', err);
        return null;
      })
    : Promise.resolve(null);

  siteContentPromise.then((content) => {
    if (!content) return;
    state.siteContent = content;
    const onNav = (p) => navigateToPage(p, { push: true });
    if (!state.isEmbed) {
      renderSponsorsStrip(dom.sponsorsSection, content, { onNavigate: onNav });
      renderSiteFooter(dom.siteFooter, content, { onNavigate: onNav });
    }
    if (state.currentPage) {
      navigateToPage(state.currentPage, { push: false });
    }
  });

  const [avRes, nwsGeoRes, alertsRes] = await Promise.allSettled([
    fetchAvalancheZones(),
    fetchAllZoneGeometries(),
    fetchAllZoneAlerts()
  ]);

  if (alertsRes.status === 'fulfilled') {
    state.allZoneAlerts = alertsRes.value;
  }

  if (nwsGeoRes.status === 'fulfilled') {
    state.nwsZoneGeo = nwsGeoRes.value;
  }

  if (avRes.status === 'fulfilled') {
    state.avalancheData = avRes.value;
    indexAvalancheGeo(avRes.value);
    addOrRefreshZoneLayers();
  }

  renderZoneChips();

  // Hydrate URL state (compact & legacy params) without overriding a URL-provided camera
  const shouldFly = !state.hasUrlCamera;
  const resolvedZone =
    initUrl.zone ||
    (initUrl.nwsZoneId ? getEwaicZoneForNwsZone(initUrl.nwsZoneId)?.id : null) ||
    null;

  if (resolvedZone && AVALANCHE_ZONE_BY_ID[resolvedZone]) {
    if (!state.features.avalanche && !state.features.zone && !initUrl.pointLatLon) {
      state.features.zone = true;
      syncHeaderToggles();
      syncDrawerTabs();
    }
    await selectEwaicZone(resolvedZone, { nwsZoneId: initUrl.nwsZoneId, fly: shouldFly });
  }

  if (initUrl.pointLatLon) {
    await selectPoint(initUrl.pointLatLon.lat, initUrl.pointLatLon.lon, { fly: shouldFly, zoom: 11.2 });
  }

  if (state.features.loops) setLoopsEnabled(true);
  if (state.features.snotel) setSnotelEnabled(true);
  if (state.features.webcams) setWebcamsEnabled(true);
  if (state.features.observations) setObservationsEnabled(true);
  if (state.features.shelters) setSheltersEnabled(true);
  if (state.features.emergency) setEmergencyEnabled(true);

  if (initUrl.activeTab) {
    const mappedTab = fromUrlTab(initUrl.activeTab);
    if (mappedTab) openDrawer(mappedTab);
  } else if (!resolvedZone && !initUrl.pointLatLon) {
    renderPanel();
  }

  state.hydrating = false;
}

bootstrap();
