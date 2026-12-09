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
  REGION_PRESETS,
  CURATED_LOCATIONS,
  WYOMING_BOUNDS,
  POINT_FORECAST_MAX_MILES
} from './config.js';
import { buildEwaicMapStyle, getZoneOverlayPaint } from './map-styles.js';
import {
  fetchAllZoneGeometries,
  fetchAllZoneAlerts,
  fetchZoneForecast,
  fetchAreaForecastDiscussion,
  fetchPointForecast,
  fetchHourlyForecast,
  findZoneForPoint,
  searchLocalSuggestions,
  searchNominatimWyoming,
  distanceFromWyomingMiles,
  isWithinWyomingRadius
} from './nws-client.js';

/* ============================================================================
 * Application State
 * ========================================================================== */

const params = new URLSearchParams(window.location.search);

const state = {
  isEmbed: params.get('embed') === '1' || params.get('embed') === 'true',
  mode: ['models', 'loops'].includes(params.get('mode')) ? 'models' : 'nws', // 'nws' | 'models' (Forecast Loops)
  activePanelTab: 'point', // 'point' | 'zone'
  pointSubTab: 'summary', // 'summary' | 'hourly' | 'detailed'
  elevationTipsExpanded: false,
  zonesVisible: true,
  is3d: false,

  // Loaded NWS Zone geometry & alert data
  zoneGeo: null, // { polygons, labels, boundsByZone }
  featureIdByZone: {}, // internal mapping for MapLibre feature-state
  allZoneAlerts: { byZone: {}, all: [] },

  // Selection state
  hoveredFeatureId: null,
  selectedZoneId: null,
  selectedZoneData: null,
  zoneLoading: false,
  zoneLoadingId: null, // zoneId of the in-flight zone forecast request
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
  mapEl: document.getElementById('map'),
  zoneChips: document.getElementById('zoneChips'),
  btnAllZones: document.getElementById('btnAllZones'),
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
  tabZoneBadge: document.getElementById('tabZoneBadge'),
  panelBody: document.getElementById('panelBody'),
  modeNws: document.getElementById('modeNws'),
  modeModels: document.getElementById('modeModels'),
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
    const u = new URL(String(url || ''), window.location.href);
    return u.protocol === 'https:' ? u.href : '';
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

function zoneFeatureProps(zoneId) {
  const feat = state.zoneGeo?.polygons.features.find((f) => f.properties.zoneId === zoneId);
  return feat ? feat.properties : null;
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
    const m = new maplibregl.Map({
      container: 'map',
      style: buildEwaicMapStyle(),
      bounds: REGION_PRESETS.all.bounds,
      fitBoundsOptions: { padding: REGION_PRESETS.all.padding },
      minZoom: 4.8,
      maxZoom: 16.5,
      attributionControl: false
    });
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
  dom.pinHint.classList.add('visible');
}

const ZONE_LAYER_IDS = ['ewa-zones-fill', 'ewa-zones-casing', 'ewa-zones-outline', 'ewa-zones-label'];

function upsertGeoJsonSource(id, data) {
  const src = map.getSource(id);
  if (src) src.setData(data);
  else map.addSource(id, { type: 'geojson', data });
}

function addOrRefreshZoneLayers() {
  if (!map || !state.zoneGeo) return;
  const paint = getZoneOverlayPaint();
  const visibility = state.zonesVisible ? 'visible' : 'none';
  const lineLayout = { visibility, 'line-join': 'round', 'line-cap': 'round' };

  upsertGeoJsonSource('ewa-zones', state.zoneGeo.polygons);
  upsertGeoJsonSource('ewa-zone-labels', state.zoneGeo.labels);

  // Insert zone layers underneath place labels so city/peak names stay sharp.
  // Keep ewa-zones-fill at opacity 0 so hit-testing and model-loops beforeId() stay intact with zero interior tinting.
  const beforeLayerId = map.getLayer('water-name') ? 'water-name' : undefined;
  const addOnce = (layer, before) => {
    if (!map.getLayer(layer.id)) map.addLayer(layer, before);
  };

  const fillPaint = { 'fill-color': '#F26511', 'fill-opacity': 0 };
  const casingPaint = {
    'line-color': 'rgba(255, 255, 255, 0.85)',
    'line-width': [
      'case',
      ['boolean', ['feature-state', 'selected'], false],
      5.5,
      ['boolean', ['feature-state', 'hover'], false],
      4.6,
      3.8
    ]
  };
  const outlinePaint = {
    'line-color': [
      'case',
      ['boolean', ['feature-state', 'selected'], false],
      '#22130B',
      '#F26511'
    ],
    'line-width': [
      'case',
      ['boolean', ['feature-state', 'selected'], false],
      3.2,
      ['boolean', ['feature-state', 'hover'], false],
      2.7,
      2.0
    ]
  };

  addOnce({ id: 'ewa-zones-fill', type: 'fill', source: 'ewa-zones', layout: { visibility }, paint: fillPaint }, beforeLayerId);
  addOnce({ id: 'ewa-zones-casing', type: 'line', source: 'ewa-zones', layout: lineLayout, paint: casingPaint }, beforeLayerId);
  addOnce({ id: 'ewa-zones-outline', type: 'line', source: 'ewa-zones', layout: lineLayout, paint: outlinePaint }, beforeLayerId);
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
      ...paint.label,
      'text-opacity': ['interpolate', ['linear'], ['zoom'], 6, 0.95, 11.5, 0.72, 13, 0.35]
    }
  });

  syncSelectedZoneFeatureState();
}

function syncSelectedZoneFeatureState() {
  if (!map || !map.getSource('ewa-zones')) return;
  for (const [zId, fId] of Object.entries(state.featureIdByZone)) {
    map.setFeatureState({ source: 'ewa-zones', id: fId }, { selected: zId === state.selectedZoneId });
  }
}

function apply3dTerrainState() {
  if (!map || !map.getSource('terrarium-dem')) return;
  map.setTerrain(state.is3d ? { source: 'terrarium-dem', exaggeration: 1.45 } : null);
}

function setZonesVisibility(visible) {
  state.zonesVisible = visible;
  dom.toggleZonesBtn.classList.toggle('active-orange', visible);
  if (!map) return;
  for (const layerId of ZONE_LAYER_IDS) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
    }
  }
}

/* ============================================================================
 * Map Interaction Handlers
 * ========================================================================== */

function bindMapHandlers() {
  map.on('style.load', () => {
    addOrRefreshZoneLayers();
    apply3dTerrainState();
    map.getCanvas().style.cursor = 'crosshair';
  });

  map.on('mousemove', 'ewa-zones-fill', (e) => {
    if (!e.features || !e.features.length) return;
    const feat = e.features[0];
    map.getCanvas().style.cursor = 'crosshair';

    if (state.hoveredFeatureId !== null && state.hoveredFeatureId !== feat.id) {
      map.setFeatureState({ source: 'ewa-zones', id: state.hoveredFeatureId }, { hover: false });
    }
    state.hoveredFeatureId = feat.id;
    map.setFeatureState({ source: 'ewa-zones', id: feat.id }, { hover: true });

    dom.mapHoverBanner.innerHTML = `<strong>${escapeHtml(feat.properties.label)}</strong> — Click for Point Forecast`;
    dom.mapHoverBanner.classList.add('visible');
  });

  map.on('mouseleave', 'ewa-zones-fill', () => {
    map.getCanvas().style.cursor = 'crosshair';
    if (state.hoveredFeatureId !== null && map.getSource('ewa-zones')) {
      map.setFeatureState({ source: 'ewa-zones', id: state.hoveredFeatureId }, { hover: false });
    }
    state.hoveredFeatureId = null;
    dom.mapHoverBanner.classList.remove('visible');
  });

  // Clicking anywhere on the map drops the jackalope marker and loads a Point Forecast
  map.on('click', (e) => selectPoint(e.lngLat.lat, e.lngLat.lng, { fly: false }));
}

if (map) bindMapHandlers();

/* ============================================================================
 * Core Actions: Select Point / Select Zone / Toggle 3D
 * ========================================================================== */

function setActivePanelTab(tab, { load = true } = {}) {
  state.activePanelTab = tab;
  dom.tabPoint.classList.toggle('active', tab === 'point');
  dom.tabPoint.setAttribute('aria-selected', String(tab === 'point'));
  dom.tabZone.classList.toggle('active', tab === 'zone');
  dom.tabZone.setAttribute('aria-selected', String(tab === 'zone'));

  // If switching to Zone tab and we have a detected zone without loaded data yet, fetch it
  if (
    load &&
    tab === 'zone' &&
    state.selectedZoneId &&
    state.selectedZoneData?.zoneId !== state.selectedZoneId &&
    state.zoneLoadingId !== state.selectedZoneId
  ) {
    loadZoneForecast(state.selectedZoneId);
  }
  renderPanel();
}

function updateZoneChipHighlights() {
  dom.zoneChips.querySelectorAll('[data-zone-id]').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.zoneId === state.selectedZoneId);
  });

  const zoneCfg = state.selectedZoneId ? ZONE_BY_ID[state.selectedZoneId] : null;
  if (zoneCfg) {
    dom.tabZoneBadge.textContent = zoneCfg.shortLabel;
    dom.tabZoneBadge.style.display = 'inline-block';
  } else {
    dom.tabZoneBadge.style.display = 'none';
  }
}

/** Cancels any in-flight AFD request and clears the discussion (call whenever the selected zone changes). */
function resetAfdState() {
  abortLane('afd');
  state.afdRequestSeq++;
  state.afdState = { open: false, loading: false, data: null, error: null };
}

function applyDetectedZone(zoneId) {
  if (!zoneId) return;
  if (zoneId !== state.selectedZoneId) resetAfdState();
  state.selectedZoneId = zoneId;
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
    if (state.activePanelTab === 'point') renderPanel();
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

  state.pointRange = null;
  state.pinLabel = label;
  placeOrMovePin(lat, lon);

  if (fly) {
    map?.flyTo({ center: [lon, lat], zoom, speed: 1.4, essential: true });
  }

  // Check immediately if pin is inside one of our 5 EWAIC zones
  const insideZoneId = state.zoneGeo ? findZoneForPoint(lon, lat, state.zoneGeo.polygons) : null;
  applyDetectedZone(insideZoneId);

  abortLane('hourly');
  state.pointLoading = true;
  state.pointError = null;
  state.hourlyLoading = false;
  state.hourlyError = null;
  setActivePanelTab('point');

  const reqSeq = ++state.pointRequestSeq;
  const signal = beginLane('point');

  try {
    const data = await fetchPointForecast(lat, lon, { signal });
    if (reqSeq !== state.pointRequestSeq) return; // stale response

    state.pointData = data;
    state.pointLoading = false;
    applyDetectedZone(insideZoneId || (ZONE_BY_ID[data.nwsZoneId] ? data.nwsZoneId : null));
    renderPanel();
  } catch (err) {
    if (isAbortError(err) || reqSeq !== state.pointRequestSeq) return;
    state.pointLoading = false;
    state.pointError = err.message || 'Unable to fetch NWS point forecast.';
    renderPanel();
  }
}

async function selectZone(zoneId, { fly = true } = {}) {
  state.selectedZoneId = zoneId;
  resetAfdState();
  syncSelectedZoneFeatureState();
  updateZoneChipHighlights();

  if (!state.zonesVisible) {
    setZonesVisibility(true);
  }

  if (fly && map) {
    const exactBounds = state.zoneGeo && state.zoneGeo.boundsByZone[zoneId];
    if (exactBounds) {
      map.fitBounds(exactBounds, { padding: 48, maxZoom: 10.5, duration: 850 });
    } else if (ZONE_BY_ID[zoneId]) {
      map.flyTo({ center: ZONE_BY_ID[zoneId].fallbackCenter, zoom: 9.5, duration: 850 });
    }
  }

  setActivePanelTab('zone', { load: false });
  await loadZoneForecast(zoneId);
}

async function loadZoneForecast(zoneId) {
  const reqSeq = ++state.zoneRequestSeq;
  const signal = beginLane('zone');
  state.zoneLoading = true;
  state.zoneLoadingId = zoneId;
  state.zoneError = null;
  renderPanel();

  try {
    const data = await fetchZoneForecast(zoneId, { signal, zoneMeta: zoneFeatureProps(zoneId) });
    if (reqSeq !== state.zoneRequestSeq) return;
    state.selectedZoneData = data;
    state.zoneLoading = false;
    state.zoneLoadingId = null;
    renderPanel();
  } catch (err) {
    if (isAbortError(err) || reqSeq !== state.zoneRequestSeq) return;
    state.zoneLoading = false;
    state.zoneLoadingId = null;
    const zoneLabel = ZONE_BY_ID[zoneId]?.label || 'this zone';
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
  const isCurrent = () => reqSeq === state.afdRequestSeq && state.selectedZoneId === z.zoneId;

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
}

/* ============================================================================
 * Zone Chips Bar & Search Combobox
 * ========================================================================== */

function renderZoneChips() {
  dom.zoneChips.querySelectorAll('[data-zone-id]').forEach((el) => el.remove());

  for (const zone of EWAIC_ZONES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'zone-chip';
    btn.dataset.zoneId = zone.id;
    btn.title = `${zone.label} — Click for NWS Zone Forecast`;

    const alerts = state.allZoneAlerts.byZone[zone.id] || [];
    const alertBadge = alerts.length
      ? `<span class="zone-chip-alert" title="${alerts.length} active NWS alert(s)">${alerts.length}</span>`
      : '';

    btn.innerHTML = `<span>${escapeHtml(zone.label)}</span>${alertBadge}`;
    dom.zoneChips.appendChild(btn);
  }
  updateZoneChipHighlights();
}

dom.zoneChips.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-zone-id]');
  if (chip) selectZone(chip.dataset.zoneId, { fly: true });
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
    selectZone(item.zoneId, { fly: true });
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
    .map(
      (loc) => `
        <button type="button" class="quick-point-btn" data-action="quick-point" data-quick-name="${escapeHtml(loc.name)}">
          <span class="quick-point-name">${escapeHtml(loc.name)}</span>
          <span class="quick-point-sub">${escapeHtml(ZONE_BY_ID[loc.zoneId]?.label || loc.subtitle)}</span>
        </button>
      `
    )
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
  const ewaZone = state.selectedZoneId ? ZONE_BY_ID[state.selectedZoneId] : null;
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
      ${ewaZone ? `<button type="button" class="inside-zone-btn" data-action="jump-zone">Zone: ${escapeHtml(ewaZone.label)} →</button>` : ''}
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

function renderZonePanel() {
  const cfg = ZONE_BY_ID[state.selectedZoneId];
  const zoneLabel = cfg?.label || '';

  if (state.zoneLoading) {
    dom.panelBody.innerHTML = renderLoadingHtml('Fetching NWS zone forecast…', `Loading ${zoneLabel}`);
    return;
  }

  if (state.zoneError) {
    const nwsLink = cfg ? externalLinkHtml(cfg.nwsUrl, 'Open NWS Page ↗', 'class="btn-secondary" style="text-decoration:none;"') : '';
    dom.panelBody.innerHTML = renderErrorHtml(
      `Could not load NWS Zone Forecast${zoneLabel ? ` (${zoneLabel})` : ''}`,
      state.zoneError,
      `<button type="button" class="btn-primary" data-action="retry-zone">Retry Request</button>${nwsLink}`
    );
    return;
  }

  if (!state.selectedZoneData) {
    dom.panelBody.innerHTML = `
      <div class="empty-state">
        <h2>Choose a Forecast Zone</h2>
        <p>Select one of the Eastern Wyoming mountain forecast zones below (or use the zone buttons above) to view its official NWS zone forecast and active alerts.</p>
        <div class="quick-points-grid" style="grid-template-columns:1fr;">
          ${EWAIC_ZONES.map(
            (z) => `
            <button type="button" class="quick-point-btn" data-action="pick-zone" data-zone-id="${escapeHtml(z.id)}">
              <span class="quick-point-name">${escapeHtml(z.label)}</span>
              <span class="quick-point-sub">${escapeHtml(z.description)}</span>
            </button>
          `
          ).join('')}
        </div>
      </div>
    `;
    return;
  }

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

  dom.panelBody.innerHTML = `
    <div class="forecast-kicker">
      <span class="kicker-pill">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
          <polygon points="12 2 22 8.5 19 20 5 20 2 8.5 12 2"/>
        </svg>
        ZONE FORECAST
      </span>
      <span class="updated-stamp">${escapeHtml(formatUpdated(z.updated))}</span>
    </div>

    <h3 class="zone-title">${escapeHtml(z.config.label)}</h3>
    <p class="zone-sub">${escapeHtml(z.officialName)} · ${escapeHtml(z.config.nwsOfficeName)}</p>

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
          : `<p style="font-size:13px;color:var(--text-muted);">No zone forecast periods were returned by NWS for ${escapeHtml(z.config.label)}.</p>`
      }
    </div>

    <div class="panel-links">
      ${externalLinkHtml(z.nwsUrl, 'Open Official NWS Zone Page ↗')}
    </div>
  `;
}

function renderPanel() {
  if (state.activePanelTab === 'zone') {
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
      if (state.selectedZoneId) loadZoneForecast(state.selectedZoneId);
      break;
    case 'zoom-wyoming':
      zoomToWyoming();
      break;
    case 'toggle-tip':
      state.elevationTipsExpanded = !state.elevationTipsExpanded;
      renderPanel();
      break;
    case 'jump-zone':
      if (state.selectedZoneId) selectZone(state.selectedZoneId, { fly: false });
      break;
    case 'subtab':
      state.pointSubTab = el.dataset.subtab;
      renderPanel();
      if (state.pointSubTab === 'hourly') loadHourly();
      break;
    case 'pick-zone':
      selectZone(el.dataset.zoneId, { fly: true });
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
      selectPoint(lat, lon, { fly: true, zoom: 10.6, label: z.config.label });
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

/* ============================================================================
 * Wire Static Toolbar Controls
 * ========================================================================== */

dom.btnAllZones.addEventListener('click', () => {
  map?.fitBounds(REGION_PRESETS.all.bounds, { padding: REGION_PRESETS.all.padding, duration: 800 });
});

dom.toggle3dBtn.addEventListener('click', toggle3dTerrain);
dom.toggleZonesBtn.addEventListener('click', () => setZonesVisibility(!state.zonesVisible));

dom.centerPinBtn.addEventListener('click', () => {
  if (state.pinCoords && map) {
    map.flyTo({ center: [state.pinCoords.lon, state.pinCoords.lat], zoom: Math.max(map.getZoom(), 11) });
  }
});

dom.tabPoint.addEventListener('click', () => setActivePanelTab('point'));
dom.tabZone.addEventListener('click', () => setActivePanelTab('zone'));

/* ============================================================================
 * Mode Switch: NWS Forecasts (default) | Forecast Loops (lazy-loaded module)
 * ========================================================================== */

let modelCtl = null;
let modelCtlPromise = null;
let modeSeq = 0;

async function ensureModelController() {
  if (modelCtl) return modelCtl;
  if (!modelCtlPromise) {
    modelCtlPromise = import('./model-loops.js')
      .then((mod) => {
        modelCtl = mod.createModelLoopsController({
          map,
          uiRoot: dom.modelBar,
          dialogEl: dom.modelDialog,
          onStatusChange: () => {} // module renders its own status banner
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

async function setMode(mode) {
  const seq = ++modeSeq;
  state.mode = mode === 'models' ? 'models' : 'nws';
  const isModels = state.mode === 'models';
  dom.modeNws.classList.toggle('active', !isModels);
  dom.modeModels.classList.toggle('active', isModels);
  dom.modeNws.setAttribute('aria-pressed', String(!isModels));
  dom.modeModels.setAttribute('aria-pressed', String(isModels));
  document.body.classList.toggle('mode-models', isModels);

  if (isModels) {
    if (!map) {
      dom.modelBar.hidden = false;
      dom.modelBar.textContent = 'Forecast loops need the map, which could not load.';
      return;
    }
    try {
      const ctl = await ensureModelController();
      if (seq !== modeSeq || state.mode !== 'models') return;
      await ctl.attach();
      if (seq !== modeSeq || state.mode !== 'models') return;
      if (state.pinCoords && ctl.isAttached()) {
        ctl.sampleAt({ lng: state.pinCoords.lon, lat: state.pinCoords.lat });
      }
    } catch (err) {
      console.warn('Forecast Loops failed to load:', err);
      dom.modelBar.hidden = false;
      dom.modelBar.textContent = 'Forecast Loops could not be loaded right now. Please try again later.';
    }
  } else {
    modelCtl?.detach();
    dom.modelBar.hidden = true;
    dom.modelBar.textContent = '';
  }
}

dom.modeNws.addEventListener('click', () => setMode('nws'));
dom.modeModels.addEventListener('click', () => setMode('models'));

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

  new ResizeObserver(() => {
    if (!frame) frame = requestAnimationFrame(post);
  }).observe(moduleEl);
  post();
}

/* ============================================================================
 * Boot Sequence: Load 5 NWS Zone Polygons + Active Alerts + URL Deep Links
 * ========================================================================== */

async function bootstrap() {
  renderZoneChips();
  renderPanel();
  setupEmbedAutoHeight();

  const [geoRes, alertsRes] = await Promise.allSettled([fetchAllZoneGeometries(), fetchAllZoneAlerts()]);

  if (alertsRes.status === 'fulfilled') {
    state.allZoneAlerts = alertsRes.value;
    renderZoneChips();
  }

  if (geoRes.status === 'fulfilled') {
    state.zoneGeo = geoRes.value;
    state.featureIdByZone = {};
    for (const f of state.zoneGeo.polygons.features) {
      state.featureIdByZone[f.properties.zoneId] = f.id;
    }

    if (map) {
      if (map.isStyleLoaded()) addOrRefreshZoneLayers();
      else map.once('load', addOrRefreshZoneLayers);
    }
  }

  // Handle optional URL deep-link parameters (?zone=WYZ114 or ?lat=...&lon=...)
  const initZone = params.get('zone')?.toUpperCase();
  const initLat = Number(params.get('lat'));
  const initLon = Number(params.get('lon'));

  if (initZone && ZONE_BY_ID[initZone]) {
    selectZone(initZone, { fly: true });
  } else if (params.has('lat') && params.has('lon') && Number.isFinite(initLat) && Number.isFinite(initLon)) {
    selectPoint(initLat, initLon, { fly: true, zoom: 11.2 });
  } else {
    renderPanel();
  }
}

bootstrap();
if (state.mode === 'models') setMode('models');
