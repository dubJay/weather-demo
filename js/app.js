/**
 * EWAIC Interactive Weather Map Application
 *
 * Open-source MapLibre GL JS + OpenFreeMap + AWS Terrarium Hillshade + NOAA NWS API.
 * Supports both Point Forecasts (click/drag jackalope pin or search) and Zone/Polygon
 * Forecasts via the forecast zone buttons for Eastern Wyoming.
 */

import { EWAIC_ZONES, ZONE_BY_ID, REGION_PRESETS } from './config.js';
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
  searchNominatimWyoming
} from './nws-client.js';

/* ============================================================================
 * Application State
 * ========================================================================== */

const params = new URLSearchParams(window.location.search);

const state = {
  isEmbed: params.get('embed') === '1' || params.get('embed') === 'true',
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
  zoneError: null,
  afdState: { open: false, loading: false, data: null, error: null },

  pinCoords: null, // { lat, lon }
  pinLabel: null,
  pointData: null,
  pointLoading: false,
  pointError: null,
  hourlyLoading: false,
  hourlyError: null,
  pointRequestSeq: 0,
  zoneRequestSeq: 0
};

if (state.isEmbed) {
  document.body.classList.add('is-embed');
}

/* ============================================================================
 * DOM References
 * ========================================================================== */

const dom = {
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
  tabPoint: document.getElementById('tabPoint'),
  tabZone: document.getElementById('tabZone'),
  tabZoneBadge: document.getElementById('tabZoneBadge'),
  panelBody: document.getElementById('panelBody')
};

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

/* ============================================================================
 * MapLibre GL JS Initialization & Brand Layers (Alpine Default)
 * ========================================================================== */

const map = new maplibregl.Map({
  container: 'map',
  style: buildEwaicMapStyle(),
  bounds: REGION_PRESETS.all.bounds,
  fitBoundsOptions: { padding: REGION_PRESETS.all.padding },
  minZoom: 4.8,
  maxZoom: 16.5,
  attributionControl: false
});

map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-left');
map.addControl(new maplibregl.ScaleControl({ maxWidth: 110, unit: 'imperial' }), 'bottom-left');
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

let pinMarker = null;

function createJackalopePinElement() {
  const el = document.createElement('div');
  el.className = 'ewaic-pin-marker';
  el.setAttribute('aria-label', 'Selected point forecast jackalope marker (draggable)');
  el.innerHTML = `
    <div class="ewaic-pin-badge">
      <img src="./assets/jackalope-mascot.jpg" alt="EWAIC Jackalope Mascot Pin" draggable="false" />
    </div>
    <div class="ewaic-pin-tail" aria-hidden="true"></div>
  `;
  return el;
}

function placeOrMovePin(lat, lon) {
  state.pinCoords = { lat, lon };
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
      state.pinLabel = null;
      selectPoint(pos.lat, pos.lng, { fly: false });
    });
  } else {
    pinMarker.setLngLat([lon, lat]);
  }
  dom.pinHint.classList.add('visible');
}

function addOrRefreshZoneLayers() {
  if (!state.zoneGeo) return;
  const paint = getZoneOverlayPaint();
  const visibility = state.zonesVisible ? 'visible' : 'none';

  if (!map.getSource('ewa-zones')) {
    map.addSource('ewa-zones', {
      type: 'geojson',
      data: state.zoneGeo.polygons
    });
  } else {
    map.getSource('ewa-zones').setData(state.zoneGeo.polygons);
  }

  if (!map.getSource('ewa-zone-labels')) {
    map.addSource('ewa-zone-labels', {
      type: 'geojson',
      data: state.zoneGeo.labels
    });
  } else {
    map.getSource('ewa-zone-labels').setData(state.zoneGeo.labels);
  }

  // Insert polygon fills underneath place labels so city/peak names stay sharp
  const beforeLayerId = map.getLayer('water-name') ? 'water-name' : undefined;

  if (!map.getLayer('ewa-zones-fill')) {
    map.addLayer(
      {
        id: 'ewa-zones-fill',
        type: 'fill',
        source: 'ewa-zones',
        layout: { visibility },
        paint: paint.fill
      },
      beforeLayerId
    );
  }

  if (!map.getLayer('ewa-zones-outline-halo')) {
    map.addLayer(
      {
        id: 'ewa-zones-outline-halo',
        type: 'line',
        source: 'ewa-zones',
        layout: { visibility, 'line-join': 'round', 'line-cap': 'round' },
        paint: paint.outlineHalo
      },
      beforeLayerId
    );
  }

  if (!map.getLayer('ewa-zones-outline')) {
    map.addLayer(
      {
        id: 'ewa-zones-outline',
        type: 'line',
        source: 'ewa-zones',
        layout: { visibility, 'line-join': 'round', 'line-cap': 'round' },
        paint: paint.outline
      },
      beforeLayerId
    );
  }

  if (!map.getLayer('ewa-zones-label')) {
    map.addLayer({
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
  }

  syncSelectedZoneFeatureState();
}

function syncSelectedZoneFeatureState() {
  if (!map.getSource('ewa-zones')) return;
  for (const [zId, fId] of Object.entries(state.featureIdByZone)) {
    map.setFeatureState(
      { source: 'ewa-zones', id: fId },
      { selected: zId === state.selectedZoneId }
    );
  }
}

function apply3dTerrainState() {
  if (!map.getSource('terrarium-dem')) return;
  if (state.is3d) {
    map.setTerrain({ source: 'terrarium-dem', exaggeration: 1.45 });
  } else {
    map.setTerrain(null);
  }
}

function setZonesVisibility(visible) {
  state.zonesVisible = visible;
  dom.toggleZonesBtn.classList.toggle('active-orange', visible);
  const vis = visible ? 'visible' : 'none';
  for (const layerId of ['ewa-zones-fill', 'ewa-zones-outline-halo', 'ewa-zones-outline', 'ewa-zones-label']) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, 'visibility', vis);
    }
  }
}

/* ============================================================================
 * Map Interaction Handlers
 * ========================================================================== */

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

  const p = feat.properties;
  dom.mapHoverBanner.innerHTML = `<strong>${escapeHtml(p.label)}</strong> — Click for Point Forecast`;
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
map.on('click', (e) => {
  const { lng, lat } = e.lngLat;
  state.pinLabel = null;
  selectPoint(lat, lng, { fly: false });
});

/* ============================================================================
 * Core Actions: Select Point / Select Zone / Toggle 3D
 * ========================================================================== */

function setActivePanelTab(tab) {
  state.activePanelTab = tab;
  dom.tabPoint.classList.toggle('active', tab === 'point');
  dom.tabPoint.setAttribute('aria-selected', String(tab === 'point'));
  dom.tabZone.classList.toggle('active', tab === 'zone');
  dom.tabZone.setAttribute('aria-selected', String(tab === 'zone'));

  // If switching to Zone tab and we have a detected zone without loaded data yet, fetch it
  if (tab === 'zone' && state.selectedZoneId && (!state.selectedZoneData || state.selectedZoneData.zoneId !== state.selectedZoneId)) {
    loadZoneForecast(state.selectedZoneId);
  }
  renderPanel();
}

function updateZoneChipHighlights() {
  const chips = dom.zoneChips.querySelectorAll('[data-zone-id]');
  chips.forEach((chip) => {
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

async function selectPoint(lat, lon, { fly = true, zoom = 11.2, label = null } = {}) {
  placeOrMovePin(lat, lon);
  if (label) state.pinLabel = label;

  if (fly) {
    map.flyTo({ center: [lon, lat], zoom, speed: 1.4, essential: true });
  }

  // Check immediately if pin is inside one of our 5 EWAIC zones
  const insideZoneId = state.zoneGeo
    ? findZoneForPoint(lon, lat, state.zoneGeo.polygons)
    : null;

  if (insideZoneId) {
    state.selectedZoneId = insideZoneId;
    syncSelectedZoneFeatureState();
    updateZoneChipHighlights();
  }

  state.activePanelTab = 'point';
  state.pointLoading = true;
  state.pointError = null;
  state.hourlyLoading = false;
  state.hourlyError = null;
  setActivePanelTab('point');

  const reqSeq = ++state.pointRequestSeq;

  try {
    const data = await fetchPointForecast(lat, lon);
    if (reqSeq !== state.pointRequestSeq) return; // stale response

    state.pointData = data;
    state.pointLoading = false;

    const resolvedZoneId = insideZoneId || (ZONE_BY_ID[data.nwsZoneId] ? data.nwsZoneId : null);
    if (resolvedZoneId) {
      state.selectedZoneId = resolvedZoneId;
      syncSelectedZoneFeatureState();
      updateZoneChipHighlights();
    }

    renderPanel();
  } catch (err) {
    if (reqSeq !== state.pointRequestSeq) return;
    state.pointLoading = false;
    state.pointError = err.message || 'Unable to fetch NWS point forecast.';
    renderPanel();
  }
}

async function selectZone(zoneId, { fly = true } = {}) {
  state.selectedZoneId = zoneId;
  state.afdState = { open: false, loading: false, data: null, error: null };
  syncSelectedZoneFeatureState();
  updateZoneChipHighlights();

  if (!state.zonesVisible) {
    setZonesVisibility(true);
  }

  if (fly) {
    const exactBounds = state.zoneGeo && state.zoneGeo.boundsByZone[zoneId];
    if (exactBounds) {
      map.fitBounds(exactBounds, { padding: 48, maxZoom: 10.5, duration: 850 });
    } else if (ZONE_BY_ID[zoneId]) {
      map.flyTo({ center: ZONE_BY_ID[zoneId].fallbackCenter, zoom: 9.5, duration: 850 });
    }
  }

  state.activePanelTab = 'zone';
  setActivePanelTab('zone');
  await loadZoneForecast(zoneId);
}

async function loadZoneForecast(zoneId) {
  const reqSeq = ++state.zoneRequestSeq;
  state.zoneLoading = true;
  state.zoneError = null;
  renderPanel();

  try {
    const data = await fetchZoneForecast(zoneId);
    if (reqSeq !== state.zoneRequestSeq) return;
    state.selectedZoneData = data;
    state.zoneLoading = false;
    renderPanel();
  } catch (err) {
    if (reqSeq !== state.zoneRequestSeq) return;
    state.zoneLoading = false;
    const zoneLabel = ZONE_BY_ID[zoneId]?.label || 'this zone';
    state.zoneError = err.message || `Unable to fetch NWS zone forecast for ${zoneLabel}.`;
    renderPanel();
  }
}

function toggle3dTerrain() {
  state.is3d = !state.is3d;
  dom.toggle3dBtn.classList.toggle('active-orange', state.is3d);
  apply3dTerrainState();
  map.easeTo({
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

    btn.innerHTML = `
      <span>${escapeHtml(zone.label)}</span>
      ${alertBadge}
    `;

    btn.addEventListener('click', () => {
      selectZone(zone.id, { fly: true });
    });

    dom.zoneChips.appendChild(btn);
  }
  updateZoneChipHighlights();
}

// Search Combobox (100% local while typing; explicit Enter/click triggers OSM Nominatim)
let searchAbortController = null;
let currentSearchResults = [];
let highlightedSearchIdx = -1;
let isRemoteSearching = false;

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
    .map(
      (item, idx) => `
      <button type="button" class="search-option" role="option" data-idx="${idx}">
        <div>
          <div class="search-option-title">${escapeHtml(item.name)}</div>
          <div class="search-option-sub">${escapeHtml(item.subtitle)}</div>
        </div>
        <span class="search-option-tag ${item.type === 'zone' ? 'zone' : 'point'}">
          ${item.type === 'zone' ? 'Zone' : 'Point'}
        </span>
      </button>
    `
    )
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

  dom.searchDropdown.querySelectorAll('[data-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.idx);
      chooseSearchItem(currentSearchResults[idx]);
    });
  });

  document.getElementById('remoteSearchBtn')?.addEventListener('click', () => {
    runExplicitWyomingSearch(dom.searchInput.value);
  });

  dom.searchDropdown.classList.add('open');
  dom.searchInput.setAttribute('aria-expanded', 'true');
}

async function runExplicitWyomingSearch(rawQuery) {
  const q = rawQuery.trim();
  if (q.length < 2) return;

  if (searchAbortController) {
    searchAbortController.abort();
  }
  searchAbortController = new AbortController();

  const local = searchLocalSuggestions(q);
  isRemoteSearching = true;
  renderSearchDropdown(local, { query: q, showRemotePrompt: false });

  try {
    const remote = await searchNominatimWyoming(q, searchAbortController.signal);
    isRemoteSearching = false;
    if (dom.searchInput.value.trim() !== q) return;

    const existingNames = new Set(local.map((x) => x.name.toLowerCase()));
    const merged = [
      ...local,
      ...remote.filter((r) => !existingNames.has(r.name.toLowerCase()))
    ].slice(0, 8);

    // If user submitted with no local matches and exactly 1 clear remote match, jump right to it
    if (!local.length && merged.length === 1) {
      chooseSearchItem(merged[0]);
      return;
    }

    renderSearchDropdown(merged, { query: q, showRemotePrompt: false, remoteEmpty: merged.length === 0 });
  } catch {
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
    selectPoint(item.lat, item.lon, { fly: true, zoom: 11.5, label: item.name });
  }
}

dom.searchInput.addEventListener('input', () => {
  const q = dom.searchInput.value;
  dom.searchClear.classList.toggle('visible', q.length > 0);
  isRemoteSearching = false;

  if (searchAbortController) {
    searchAbortController.abort();
    searchAbortController = null;
  }

  if (!q.trim()) {
    renderSearchDropdown([]);
    return;
  }

  // Strictly local instant lookup while typing (zero Nominatim calls on keystrokes)
  const local = searchLocalSuggestions(q);
  renderSearchDropdown(local, { query: q, showRemotePrompt: true });
});

dom.searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' && currentSearchResults.length) {
    e.preventDefault();
    highlightedSearchIdx = (highlightedSearchIdx + 1) % currentSearchResults.length;
    updateSearchHighlight();
  } else if (e.key === 'ArrowUp' && currentSearchResults.length) {
    e.preventDefault();
    highlightedSearchIdx =
      (highlightedSearchIdx - 1 + currentSearchResults.length) % currentSearchResults.length;
    updateSearchHighlight();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (highlightedSearchIdx >= 0 && currentSearchResults[highlightedSearchIdx]) {
      chooseSearchItem(currentSearchResults[highlightedSearchIdx]);
    } else if (currentSearchResults.length === 1 && currentSearchResults[0].type === 'zone') {
      chooseSearchItem(currentSearchResults[0]);
    } else if (currentSearchResults.length > 0 && currentSearchResults[0].name.toLowerCase() === dom.searchInput.value.trim().toLowerCase()) {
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
          const isSevere =
            /warning|emergency/i.test(a.event) || /extreme|severe/i.test(a.severity);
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
          <p>Click anywhere on the map (or search a peak or pass) to drop the jackalope pin for an elevation-specific forecast.</p>
        </div>
        <div class="howto-card">
          <div class="howto-card-title"><span class="howto-card-dot"></span>Zone Forecast</div>
          <p>Select any of the forecast zone buttons above to zoom to that mountain range and read its full NWS zone forecast.</p>
        </div>
      </div>

      ${alertsSection}

      <div class="quick-points-title">Quick Mountain Point Forecasts</div>
      <div class="quick-points-grid">
        <button type="button" class="quick-point-btn" data-quick-lat="41.3605" data-quick-lon="-106.3178" data-quick-name="Medicine Bow Peak">
          <span class="quick-point-name">Medicine Bow Peak</span>
          <span class="quick-point-sub">Snowy Range</span>
        </button>
        <button type="button" class="quick-point-btn" data-quick-lat="41.1583" data-quick-lon="-106.9681" data-quick-name="Battle Pass">
          <span class="quick-point-name">Battle Pass</span>
          <span class="quick-point-sub">Sierra Madre Mtns</span>
        </button>
        <button type="button" class="quick-point-btn" data-quick-lat="44.3822" data-quick-lon="-107.1739" data-quick-name="Cloud Peak">
          <span class="quick-point-name">Cloud Peak</span>
          <span class="quick-point-sub">W Big Horn Snowy Mtns</span>
        </button>
        <button type="button" class="quick-point-btn" data-quick-lat="44.1525" data-quick-lon="-107.0786" data-quick-name="Powder River Pass">
          <span class="quick-point-name">Powder River Pass</span>
          <span class="quick-point-sub">SE Big Horn Snowy Mtns</span>
        </button>
      </div>
    </div>
  `;

  dom.panelBody.querySelectorAll('[data-quick-lat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectPoint(Number(btn.dataset.quickLat), Number(btn.dataset.quickLon), {
        fly: true,
        zoom: 11.2,
        label: btn.dataset.quickName
      });
    });
  });
}

function renderPointPanel() {
  if (state.pointLoading) {
    dom.panelBody.innerHTML = `
      <div class="loading-state">
        <div class="spinner"></div>
        <div>
          <strong>Fetching NWS point forecast…</strong><br />
          <span style="font-size:12.5px;color:var(--text-muted);">Loading elevation &amp; forecast periods</span>
        </div>
      </div>
    `;
    return;
  }

  if (state.pointError) {
    dom.panelBody.innerHTML = `
      <div class="error-box">
        <strong>Could not load NWS Point Forecast</strong>
        <div>${escapeHtml(state.pointError)}</div>
        <div style="margin-top:10px;">
          <button type="button" class="btn-primary" id="retryPointBtn">Retry Request</button>
        </div>
      </div>
    `;
    document.getElementById('retryPointBtn')?.addEventListener('click', () => {
      if (state.pinCoords) selectPoint(state.pinCoords.lat, state.pinCoords.lon, { fly: false });
    });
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
    'For the best point forecast, zoom in and drop or drag the jackalope along your route. Because the NWS 2.5 km NDFD grid approximates steep mountain topography, the model elevation shown above may differ from the ground elevation under your pin. Adjust the marker until the model elevation closely matches your actual elevation—mountain wind, temperature, and snow vary dramatically with height.';

  let subContentHtml = '';
  if (state.pointSubTab === 'summary') {
    const slice = d.periods.slice(0, 4);

    const hasSnow = slice.some((p) => p.snowIn != null);

    subContentHtml = `
      <div class="subtab-row">
        <div class="segmented" role="tablist">
          <button type="button" class="active" data-subtab="summary">Summary</button>
          <button type="button" data-subtab="hourly">Hourly</button>
          <button type="button" data-subtab="detailed">Detailed</button>
        </div>
      </div>

      <div class="forecast-table-wrap">
        <table class="forecast-table">
          <thead>
            <tr>
              <th>Metric</th>
              ${slice.map((p) => `<th>${escapeHtml(p.name)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th>Temperature (°F / °C)</th>
              ${slice
                .map((p) => {
                  const t = formatTempPair(p.temperature, p.temperatureUnit);
                  return `<td><span class="temp-val ${p.isDaytime ? '' : 'night'}">${escapeHtml(t.f)}</span>${t.c ? `<span class="unit-alt">${escapeHtml(t.c)}</span>` : ''}</td>`;
                })
                .join('')}
            </tr>
            <tr>
              <th>Wind (mph)</th>
              ${slice
                .map((p) => {
                  const gust =
                    p.windGustMph && p.windGustMph > 12
                      ? `<span class="gust-tag">Gusts ${p.windGustMph}</span>`
                      : '';
                  return `<td>${escapeHtml(formatWindRange(p.windSpeed))}${gust}</td>`;
                })
                .join('')}
            </tr>
            <tr>
              <th>Wind Direction</th>
              ${slice.map((p) => `<td>${escapeHtml(p.windDirection || '—')}</td>`).join('')}
            </tr>
            <tr>
              <th>Sky Cover</th>
              ${slice
                .map((p) => {
                  const pct = p.skyCoverPct != null ? ` <span style="color:var(--text-muted);">(${p.skyCoverPct}%)</span>` : '';
                  return `<td class="sky-cell">${escapeHtml(p.shortForecast || '—')}${pct}</td>`;
                })
                .join('')}
            </tr>
            <tr>
              <th>Precip Chance</th>
              ${slice
                .map((p) => {
                  const pop =
                    p.probabilityOfPrecipitation && p.probabilityOfPrecipitation.value != null
                      ? `${p.probabilityOfPrecipitation.value}%`
                      : '0%';
                  return `<td>${escapeHtml(pop)}</td>`;
                })
                .join('')}
            </tr>
            ${
              hasSnow
                ? `
              <tr>
                <th>Est. Snowfall (in / cm)</th>
                ${slice
                  .map((p) => {
                    const s = formatSnowPair(p.snowIn);
                    const cls = p.snowIn && p.snowIn >= 0.2 ? 'snow-val' : '';
                    return `<td><span class="${cls}">${escapeHtml(s.primary)}</span>${s.secondary ? `<span class="unit-alt">${escapeHtml(s.secondary)}</span>` : ''}</td>`;
                  })
                  .join('')}
              </tr>
            `
                : ''
            }
          </tbody>
        </table>
      </div>
    `;
  } else if (state.pointSubTab === 'hourly') {
    const rows = d.hourlyPeriods || [];
    const hourlyBodyHtml = state.hourlyLoading
      ? `
        <div class="loading-state" style="padding:28px 16px;">
          <div class="spinner"></div>
          <div style="font-size:13px;">Loading 48-hour NWS hourly forecast…</div>
        </div>
      `
      : state.hourlyError
        ? `<p style="font-size:13px;color:#991b1b;">${escapeHtml(state.hourlyError)}</p>`
        : rows.length
          ? `
        <div class="hourly-scroll">
          <table class="hourly-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Temp</th>
                <th>Wind</th>
                <th>Precip</th>
                <th>Conditions</th>
              </tr>
            </thead>
            <tbody>
              ${rows
                .map((h) => {
                  const pop =
                    h.probabilityOfPrecipitation && h.probabilityOfPrecipitation.value != null
                      ? `${h.probabilityOfPrecipitation.value}%`
                      : '0%';
                  const t = formatTempPair(h.temperature, h.temperatureUnit);
                  return `
                    <tr>
                      <td><strong>${escapeHtml(formatHour(h.startTime))}</strong></td>
                      <td><strong>${escapeHtml(t.f)}</strong> ${t.c ? `<span class="unit-alt-inline">(${escapeHtml(t.c)})</span>` : ''}</td>
                      <td>${escapeHtml(formatWindRange(h.windSpeed))} ${escapeHtml(h.windDirection || '')}</td>
                      <td>${escapeHtml(pop)}</td>
                      <td>${escapeHtml(h.shortForecast || '')}</td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `
          : `<p style="font-size:13px;color:var(--text-muted);">Hourly NWS data is temporarily unavailable for this gridpoint.</p>`;

    subContentHtml = `
      <div class="subtab-row">
        <div class="segmented" role="tablist">
          <button type="button" data-subtab="summary">Summary</button>
          <button type="button" class="active" data-subtab="hourly">Hourly</button>
          <button type="button" data-subtab="detailed">Detailed</button>
        </div>
        <span style="font-size:12px;color:var(--text-muted);">${rows.length ? `Next ${rows.length} hours` : '48-hour forecast'}</span>
      </div>
      ${hourlyBodyHtml}
    `;
  } else {
    subContentHtml = `
      <div class="subtab-row">
        <div class="segmented" role="tablist">
          <button type="button" data-subtab="summary">Summary</button>
          <button type="button" data-subtab="hourly">Hourly</button>
          <button type="button" class="active" data-subtab="detailed">Detailed</button>
        </div>
        <span style="font-size:12px;color:var(--text-muted);">7-Day NWS Narrative</span>
      </div>
      <div class="period-list">
        ${d.periods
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
      ${
        ewaZone
          ? `<button type="button" class="inside-zone-btn" id="jumpToZoneBtn">Zone: ${escapeHtml(ewaZone.label)} →</button>`
          : ''
      }
    </div>

    <div class="elevation-callout">
      <div class="elevation-callout-head">Get the Best Forecast</div>
      <p>
        ${escapeHtml(state.elevationTipsExpanded ? tipLong : tipShort)}
        <button type="button" class="text-link-btn" id="toggleElevTip">
          ${state.elevationTipsExpanded ? 'Less' : 'More'}
        </button>
      </p>
    </div>

    ${renderAlertsHtml(d.alerts)}
    ${subContentHtml}

    <div class="panel-links">
      <a href="${escapeHtml(d.nwsPointUrl)}" target="_blank" rel="noopener">Official NWS Point Forecast ↗</a>
      <a href="${escapeHtml(d.nwsGraphicalUrl)}" target="_blank" rel="noopener">NWS Hourly Weather Graph ↗</a>
    </div>
  `;

  document.getElementById('toggleElevTip')?.addEventListener('click', () => {
    state.elevationTipsExpanded = !state.elevationTipsExpanded;
    renderPanel();
  });

  document.getElementById('jumpToZoneBtn')?.addEventListener('click', () => {
    if (ewaZone) {
      selectZone(ewaZone.id, { fly: false });
    }
  });

  dom.panelBody.querySelectorAll('[data-subtab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.pointSubTab = btn.dataset.subtab;
      if (
        state.pointSubTab === 'hourly' &&
        state.pointData &&
        state.pointData.hourlyPeriods === null &&
        !state.hourlyLoading
      ) {
        const targetData = state.pointData;
        state.hourlyLoading = true;
        state.hourlyError = null;
        renderPanel();
        try {
          const hourly = await fetchHourlyForecast(targetData.hourlyUrl);
          if (state.pointData === targetData) {
            targetData.hourlyPeriods = hourly;
            state.hourlyLoading = false;
            renderPanel();
          }
        } catch (err) {
          if (state.pointData === targetData) {
            state.hourlyLoading = false;
            state.hourlyError = err.message || 'Unable to load hourly NWS forecast.';
            renderPanel();
          }
        }
        return;
      }
      renderPanel();
    });
  });
}

function renderZonePanel() {
  const zoneLabel = ZONE_BY_ID[state.selectedZoneId]?.label || '';

  if (state.zoneLoading) {
    dom.panelBody.innerHTML = `
      <div class="loading-state">
        <div class="spinner"></div>
        <div>
          <strong>Fetching NWS zone forecast…</strong><br />
          <span style="font-size:12.5px;color:var(--text-muted);">Loading ${escapeHtml(zoneLabel)}</span>
        </div>
      </div>
    `;
    return;
  }

  if (state.zoneError) {
    const cfg = ZONE_BY_ID[state.selectedZoneId];
    dom.panelBody.innerHTML = `
      <div class="error-box">
        <strong>Could not load NWS Zone Forecast${zoneLabel ? ` (${escapeHtml(zoneLabel)})` : ''}</strong>
        <div>${escapeHtml(state.zoneError)}</div>
        <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn-primary" id="retryZoneBtn">Retry Request</button>
          ${cfg ? `<a class="btn-secondary" style="text-decoration:none;" href="${escapeHtml(cfg.nwsUrl)}" target="_blank" rel="noopener">Open NWS Page ↗</a>` : ''}
        </div>
      </div>
    `;
    document.getElementById('retryZoneBtn')?.addEventListener('click', () => {
      if (state.selectedZoneId) loadZoneForecast(state.selectedZoneId);
    });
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
            <button type="button" class="quick-point-btn" data-pick-zone="${escapeHtml(z.id)}">
              <span class="quick-point-name">${escapeHtml(z.label)}</span>
              <span class="quick-point-sub">${escapeHtml(z.description)}</span>
            </button>
          `
          ).join('')}
        </div>
      </div>
    `;
    dom.panelBody.querySelectorAll('[data-pick-zone]').forEach((btn) => {
      btn.addEventListener('click', () => selectZone(btn.dataset.pickZone, { fly: true }));
    });
    return;
  }

  const z = state.selectedZoneData;
  const afdHtml = state.afdState.open
    ? `
      <div class="afd-box">
        <div class="afd-box-head">
          <span>NWS Area Forecast Discussion (${escapeHtml(z.config.nwsOfficeName)})</span>
          <button type="button" class="text-link-btn" id="closeAfdBtn">Hide</button>
        </div>
        ${
          state.afdState.loading
            ? `<div style="font-size:12.5px;color:var(--text-muted);">Loading latest meteorologist discussion from ${escapeHtml(z.config.nwsOfficeName)}…</div>`
            : state.afdState.error
              ? `<div style="font-size:12.5px;color:#991b1b;">${escapeHtml(state.afdState.error)}</div>`
              : `<pre class="afd-pre">${escapeHtml(state.afdState.data?.text || '')}</pre>`
        }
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
    <p class="zone-sub">
      ${escapeHtml(z.officialName)} · ${escapeHtml(z.config.nwsOfficeName)}
    </p>

    <div class="zone-action-row">
      <button type="button" class="btn-primary" id="dropPinInZoneBtn">
        Drop Point Pin in Zone
      </button>
      <button type="button" class="btn-secondary" id="toggleAfdBtn">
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
      <a href="${escapeHtml(z.nwsUrl)}" target="_blank" rel="noopener">Open Official NWS Zone Page ↗</a>
    </div>
  `;

  document.getElementById('dropPinInZoneBtn')?.addEventListener('click', () => {
    const feat = state.zoneGeo?.polygons.features.find((f) => f.properties.zoneId === z.zoneId);
    const lat = feat ? feat.properties.centerLat : z.config.fallbackCenter[1];
    const lon = feat ? feat.properties.centerLon : z.config.fallbackCenter[0];
    selectPoint(lat, lon, { fly: true, zoom: 10.6, label: z.config.label });
  });

  document.getElementById('toggleAfdBtn')?.addEventListener('click', async () => {
    if (state.afdState.open) {
      state.afdState.open = false;
      renderPanel();
      return;
    }
    state.afdState = { open: true, loading: true, data: null, error: null };
    renderPanel();
    try {
      const afd = await fetchAreaForecastDiscussion(z.cwa);
      state.afdState = { open: true, loading: false, data: afd, error: null };
    } catch (err) {
      state.afdState = { open: true, loading: false, data: null, error: err.message };
    }
    renderPanel();
  });

  document.getElementById('closeAfdBtn')?.addEventListener('click', () => {
    state.afdState.open = false;
    renderPanel();
  });
}

function renderPanel() {
  if (state.activePanelTab === 'zone') {
    renderZonePanel();
  } else {
    renderPointPanel();
  }
}

/* ============================================================================
 * Wire Static Toolbar Controls
 * ========================================================================== */

dom.btnAllZones.addEventListener('click', () => {
  map.fitBounds(REGION_PRESETS.all.bounds, {
    padding: REGION_PRESETS.all.padding,
    duration: 800
  });
});

dom.toggle3dBtn.addEventListener('click', () => toggle3dTerrain());
dom.toggleZonesBtn.addEventListener('click', () => setZonesVisibility(!state.zonesVisible));

dom.centerPinBtn.addEventListener('click', () => {
  if (state.pinCoords) {
    map.flyTo({ center: [state.pinCoords.lon, state.pinCoords.lat], zoom: Math.max(map.getZoom(), 11) });
  }
});

dom.tabPoint.addEventListener('click', () => setActivePanelTab('point'));
dom.tabZone.addEventListener('click', () => setActivePanelTab('zone'));

/* ============================================================================
 * Boot Sequence: Load 5 NWS Zone Polygons + Active Alerts + URL Deep Links
 * ========================================================================== */

async function bootstrap() {
  renderZoneChips();
  renderPanel();

  const [geoRes, alertsRes] = await Promise.allSettled([
    fetchAllZoneGeometries(),
    fetchAllZoneAlerts()
  ]);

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

    if (map.isStyleLoaded()) {
      addOrRefreshZoneLayers();
    } else {
      map.once('load', () => addOrRefreshZoneLayers());
    }
  }

  // Handle optional URL deep-link parameters (?zone=WYZ114 or ?lat=...&lon=...)
  const initZone = params.get('zone')?.toUpperCase();
  const initLat = Number(params.get('lat'));
  const initLon = Number(params.get('lon'));

  if (initZone && ZONE_BY_ID[initZone]) {
    selectZone(initZone, { fly: true });
  } else if (Number.isFinite(initLat) && Number.isFinite(initLon) && params.has('lat') && params.has('lon')) {
    selectPoint(initLat, initLon, { fly: true, zoom: 11.2 });
  } else {
    renderPanel();
  }
}

bootstrap();
