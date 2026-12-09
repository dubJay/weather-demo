/**
 * EWAIC Forecast Loops (lazy-loaded ES module)
 *
 * Renders HRRR-derived value-encoded PNG grids as a colorized raster on the MapLibre map.
 * Loaded dynamically by app.js ONLY when Forecast Loops mode is activated.
 *
 * Wire contract: manifest.json + lossless PNGs.
 *   gray layers : R channel, px 0 = no data / below floor, px 1..255 -> min..max
 *   uv_rg layers: R,G = u,v (-80..80), B === 0 -> no data
 */

import { MODEL_DATA_BASE_URL, MODEL_SAMPLE_BASE_URL } from './config.js';

const SRC_ID = 'ewaic-model-src';
const LAYER_ID = 'ewaic-model-raster';
const ARROW_SRC_ID = 'ewaic-model-arrows-src';
const ARROW_LAYER_ID = 'ewaic-model-arrows';
const ARROW_ICON_ID = 'ewaic-wind-arrow';
const DOMAIN_SRC_ID = 'ewaic-model-domain-src';
const DOMAIN_LAYER_ID = 'ewaic-model-domain-outline';
const TZ = 'America/Denver';
const FETCH_TIMEOUT_MS = 8000;
const STALE_MS = 12 * 3600 * 1000;
const FRAME_DWELL_MS = 650;
const PRELOAD_AHEAD = 3;
const OVERLAY_OPACITY = 0.68;
const EMPTY_FC = { type: 'FeatureCollection', features: [] };
const TRANSPARENT_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=';

/* ----------------------------------------------------------------------------
 * Small helpers
 * -------------------------------------------------------------------------- */

const fmt1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
const fmt0 = (n) => String(Math.round(n));
const fmtInt = (n) => Math.round(n).toLocaleString('en-US');
const pad2 = (n) => String(n).padStart(2, '0');
const hex = (h, a = 255) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), a];

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function normUnit(u) {
  return String(u || '').toLowerCase().replace(/[°\s]/g, '').replace('deg', '');
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const compass = (deg) => COMPASS[Math.round(deg / 22.5) % 16];

function mercY(lat) {
  const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + r / 2));
}

function invMercY(my) {
  return ((2 * Math.atan(Math.exp(my)) - Math.PI / 2) * 180) / Math.PI;
}

function arrowStepForZoom(z) {
  if (z < 7.0) return 14;
  if (z < 8.5) return 8;
  if (z < 9.8) return 4;
  if (z < 11.0) return 2;
  return 1;
}

function fmtTz(iso, opts) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: TZ, ...opts }).format(new Date(iso));
  } catch (_) {
    return '';
  }
}

function paletteColor(stops, v) {
  if (v <= stops[0][0]) return stops[0][1];
  const last = stops[stops.length - 1];
  if (v >= last[0]) return last[1];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [v0, c0] = stops[i - 1];
      const [v1, c1] = stops[i];
      const t = (v - v0) / (v1 - v0);
      return [0, 1, 2, 3].map((k) => c0[k] + (c1[k] - c0[k]) * t);
    }
  }
  return last[1];
}

/* ----------------------------------------------------------------------------
 * Unit conversion to canonical display units
 * -------------------------------------------------------------------------- */

const toTempF = (u, v) => (u === 'c' ? (v * 9) / 5 + 32 : u === 'k' ? ((v - 273.15) * 9) / 5 + 32 : v);
const toMph = (u, v) =>
  u === 'm/s' || u === 'ms' ? v * 2.23694 : u === 'kt' || u === 'kts' || u === 'knots' ? v * 1.15078 : u === 'km/h' || u === 'kph' ? v * 0.621371 : v;
const toInches = (u, v) => (u === 'cm' ? v / 2.54 : u === 'mm' ? v / 25.4 : u === 'm' ? v * 39.3701 : v);
const toFeet = (u, v) => (u === 'm' ? v * 3.28084 : v);

/* ----------------------------------------------------------------------------
 * Layer definitions (the 9 HRRR v4 loops, in dropdown order)
 * -------------------------------------------------------------------------- */

const SNOW_PAL = [
  [0, [255, 255, 255, 0]], [0.1, [155, 208, 250, 205]], [1, [140, 200, 250, 215]], [3, [70, 150, 230, 225]],
  [6, [40, 100, 200, 235]], [12, [90, 60, 190, 240]], [24, [160, 50, 170, 245]], [36, [230, 60, 120, 250]], [48, [250, 200, 220, 255]]
];

const FL_PAL = [
  [0, hex('#3b0f70')], [3000, hex('#2c4fc4')], [6000, hex('#3f9ae0')], [8000, hex('#7fd0c4')], [10000, hex('#b8dc7a')],
  [12000, hex('#f4e27a')], [14000, hex('#f6b24a')], [16000, hex('#ee6a2a')], [18000, hex('#c4301f')]
];

const dualTick = (a, b, top) => `<b>${a}${top ? '+' : ''}</b><i>${b}${top ? '+' : ''}</i>`;

const LAYERS = {
  radar_refc: {
    label: 'Radar (Simulated Reflectivity)',
    encoding: 'gray',
    canon: (u, v) => v,
    palette: [
      [5, hex('#a0e0b0')], [15, hex('#4cc464')], [25, hex('#1a9a2e')], [35, hex('#f2e81a')],
      [45, hex('#f59a1a')], [55, hex('#e02020')], [65, hex('#a00060')], [75, hex('#f000f0')]
    ],
    transparentBelow: 5,
    zeroText: 'No echo',
    read: (v) => (v < 5 ? 'No echo (<5 dBZ)' : `${fmt0(v)} dBZ`),
    tick: (v, top) => `<b>${fmt0(v)}${top ? '+' : ''} dBZ</b>`
  },
  temp_2m: {
    label: 'Surface Temp (2m)',
    encoding: 'gray',
    canon: toTempF,
    palette: [
      [-40, hex('#2a0a5a')], [-20, hex('#3b0f70')], [-5, hex('#2c4fc4')], [10, hex('#3f9ae0')], [24, hex('#9fd8f2')],
      [31, hex('#d6edf8')], [32, hex('#ffffff')], [33, hex('#e4f2c8')], [40, hex('#cfe8a8')], [50, hex('#f4e27a')],
      [60, hex('#f6b24a')], [72, hex('#ee7a2c')], [90, hex('#cc3a1f')], [110, hex('#8a1010')]
    ],
    zeroText: 'No data',
    read: (v) => `${fmt0(v)}°F (${fmt0(((v - 32) * 5) / 9)}°C)`,
    tick: (v, top) => dualTick(`${fmt0(v)}°F`, `${fmt0(((v - 32) * 5) / 9)}°C`, top)
  },
  wind_10m: {
    label: 'Surface Wind (10m)',
    encoding: 'uv',
    canon: toMph,
    palette: [
      [0, hex('#eaf3ef')], [10, hex('#b5dcc9')], [20, hex('#6cc1c9')], [30, hex('#3b8fd0')],
      [40, hex('#4b5cc4')], [55, hex('#8a3fb0')], [70, hex('#c4307a')], [85, hex('#e03030')]
    ],
    zeroText: 'No data',
    read: (v, dir) => `${fmt0(v)} mph ${compass(dir)}`,
    tick: (v, top) => `<b>${fmt0(v)}${top ? '+' : ''} mph</b>`
  },
  wind_gust: {
    label: 'Wind Gust',
    encoding: 'gray',
    canon: toMph,
    palette: [
      [0, hex('#e8f1e4')], [15, hex('#b8dca0')], [25, hex('#f2e66a')], [35, hex('#f6b042')],
      [45, hex('#ee6a2a')], [60, hex('#d1302a')], [75, hex('#8e1b6e')], [100, hex('#4a0f6b')]
    ],
    zeroText: 'No data',
    read: (v) => `Gusts ${fmt0(v)} mph`,
    tick: (v, top) => `<b>${fmt0(v)}${top ? '+' : ''} mph</b>`
  },
  snow_12h: {
    label: '12h Snow',
    encoding: 'gray',
    accumulation: true,
    canon: toInches,
    palette: SNOW_PAL,
    zeroText: 'No accumulation',
    read: (v) => `${fmt1(v)}" (${fmt0(v * 2.54)} cm)`,
    tick: (v, top) => dualTick(`${v >= 10 ? fmt0(v) : fmt1(v)} in`, `${fmt0(v * 2.54)} cm`, top)
  },
  snow_total: {
    label: 'Total Snow',
    encoding: 'gray',
    accumulation: true,
    canon: toInches,
    palette: SNOW_PAL,
    zeroText: 'No accumulation',
    read: (v) => `${fmt1(v)}" (${fmt0(v * 2.54)} cm)`,
    tick: (v, top) => dualTick(`${v >= 10 ? fmt0(v) : fmt1(v)} in`, `${fmt0(v * 2.54)} cm`, top)
  },
  precip_total: {
    label: 'Total Precipitation (QPF)',
    encoding: 'gray',
    accumulation: true,
    canon: toInches,
    palette: [
      [0, [255, 255, 255, 0]], [0.01, [160, 224, 176, 195]], [0.1, hex('#8fdca8')], [0.5, hex('#3cb5a0')],
      [1, hex('#2a8fc4')], [2, hex('#2c5fd0')], [3.5, hex('#5b3fc0')], [6, hex('#8a2aa0')]
    ],
    zeroText: 'No accumulation',
    read: (v) => `${v < 1 ? v.toFixed(2) : fmt1(v)}" (${fmt0(v * 25.4)} mm)`,
    tick: (v, top) => dualTick(`${fmt1(v)} in`, `${fmt0(v * 25.4)} mm`, top)
  },
  freezing_level: {
    label: 'Freezing Level',
    encoding: 'gray',
    canon: toFeet,
    palette: FL_PAL,
    zeroText: 'At/Below Surface',
    belowSurfaceAtZero: true,
    read: (v) => `${fmtInt(v)} ft (${fmtInt(v / 3.28084)} m) MSL`,
    tick: (v, top) => dualTick(`${fmtInt(v)} ft`, `${fmtInt(v / 3.28084)} m`, top)
  },
  wetbulb_fl: {
    label: 'Wet-Bulb Freezing Level',
    encoding: 'gray',
    canon: toFeet,
    palette: FL_PAL,
    zeroText: 'At/Below Surface',
    belowSurfaceAtZero: true,
    read: (v) => `${fmtInt(v)} ft (${fmtInt(v / 3.28084)} m) MSL`,
    tick: (v, top) => dualTick(`${fmtInt(v)} ft`, `${fmtInt(v / 3.28084)} m`, top)
  }
};

const LAYER_ORDER = ['radar_refc', 'temp_2m', 'wind_10m', 'wind_gust', 'snow_12h', 'snow_total', 'precip_total', 'freezing_level', 'wetbulb_fl'];

/* ----------------------------------------------------------------------------
 * Info dialog copy
 * -------------------------------------------------------------------------- */

const LOOP_INFO = {
  radar_refc: {
    what: 'Simulated composite radar reflectivity from NOAA HRRR v4 (3 km grid): where and how hard the model thinks precipitation is falling, {cadence} out to {horizon} hours.',
    units: 'Shown in dBZ. Echoes under 5 dBZ are not drawn.',
    use: 'Use it for storm timing: when the first band arrives, how long heavy precipitation lasts, and where convective or orographic bands set up over the Bighorns, Snowy Range, and Sierra Madre. Higher dBZ means heavier precipitation, which at snow-producing temperatures means faster loading. This is model-simulated radar, not observed radar, so check real radar for what is happening now.'
  },
  temp_2m: {
    what: 'Forecast air temperature 2 meters above the ground from NOAA HRRR v4 (3 km grid), {cadence} out to {horizon} hours.',
    units: 'Shown in °F with °C in parentheses. The white band marks 32°F (0°C).',
    use: 'Watch the 32°F (0°C) line: it marks where snow can melt or refreeze, which drives wet-snow and crust formation. Rapid warming, or warm nights that never refreeze the snowpack, are classic triggers for wet avalanches on sun-exposed slopes. The 3 km grid smooths terrain, so treat values as area averages and expect high peaks to run colder than shown.'
  },
  wind_10m: {
    what: 'Forecast sustained wind 10 meters above the ground from NOAA HRRR v4 (3 km grid), {cadence} out to {horizon} hours. Color shows speed and the arrows point the way the wind is blowing toward.',
    units: 'Speed in mph with the compass direction the wind blows from (for example 24 mph WNW).',
    use: 'Wind loads snow onto lee slopes. Note the direction: a west-northwest wind builds slabs on east and southeast aspects, and a shift in direction can load slopes that were previously wind-scoured. Sustained winds above roughly 15 to 20 mph usually move snow. The model smooths terrain, so exposed ridgelines run stronger than shown.'
  },
  wind_gust: {
    what: 'Forecast peak wind gust near the surface from NOAA HRRR v4 (3 km grid), {cadence} out to {horizon} hours.',
    units: 'Shown in mph.',
    use: 'Gusts above roughly 25 to 30 mph move snow and build wind slabs on lee aspects, and the strongest gusts on exposed Wyoming ridgelines routinely exceed what the grid shows. Look for the timing of ramp-ups and for direction changes that load unexpected slopes.'
  },
  snow_12h: {
    what: 'Model snowfall accumulated over the past 12 hours from NOAA HRRR v4 (3 km grid). Before forecast hour 12 it shows the rolling total since the start of the run.',
    units: 'Shown in inches with centimeters in parentheses.',
    use: 'Rate matters more than totals: about a foot in 12 hours, or less with wind, can quickly overload weak layers. Step through the loop to see when the heaviest bursts hit each range. Snow density varies in reality, so use this for pattern and timing rather than exact amounts.'
  },
  snow_total: {
    what: 'Model snowfall accumulated since the start of the run (forecast hour 0) from NOAA HRRR v4 (3 km grid), out to {horizon} hours.',
    units: 'Shown in inches with centimeters in parentheses.',
    use: 'Compare totals across the Bighorns, Snowy Range, and Sierra Madre to see which zone the storm favors, and how much new load will sit on existing weak layers. Models differ from reality at the slope scale, so treat it as guidance, not a measurement.'
  },
  precip_total: {
    what: 'Model total liquid-equivalent precipitation (QPF) accumulated since the start of the run from NOAA HRRR v4 (3 km grid), out to {horizon} hours.',
    units: 'Shown in inches with millimeters in parentheses.',
    use: 'QPF is the water behind the storm. Combined with temperature it tells you whether it falls as snow or rain, and a high-water-content storm loads the snowpack harder than the same depth of light snow. Rain-on-snow, where liquid precipitation lands on the snowpack, is a major wet-avalanche concern.'
  },
  freezing_level: {
    what: 'Height of the 0°C (32°F) isotherm above sea level from NOAA HRRR v4 (3 km grid), {cadence} out to {horizon} hours.',
    units: 'Shown in feet with meters in parentheses, MSL. "At/Below Surface" means freezing temperatures extend to the ground.',
    use: 'Compare it with the elevation of the terrain you plan to travel in. Where the freezing level is above you, expect melt or rain; below you, expect snow. A rising freezing level during a storm signals warming and potentially wet, heavy snow at the top of the snowpack.'
  },
  wetbulb_fl: {
    what: 'Height where the wet-bulb temperature reaches 0°C (32°F) above sea level from NOAA HRRR v4 (3 km grid), {cadence} out to {horizon} hours.',
    units: 'Shown in feet with meters in parentheses, MSL. "At/Below Surface" means the wet-bulb temperature is at or below freezing at the ground.',
    use: 'Falling precipitation evaporates and cools the air around it, so the wet-bulb freezing level sits below the ordinary freezing level, often by hundreds to a couple thousand feet when the air is dry. It is a better estimate of the true rain/snow line, and tells you where precipitation will fall as snow versus rain or mixed. Use it, not the dry-bulb freezing level, to judge rain-on-snow risk.'
  }
};

/* ----------------------------------------------------------------------------
 * Network helpers
 * -------------------------------------------------------------------------- */

function fetchJson(url, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  return fetch(url, { signal: ctl.signal, cache: 'no-cache' })
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .finally(() => clearTimeout(t));
}

const dirOf = (url) => url.replace(/[#?].*$/, '').replace(/\/[^/]*$/, '');

function resolveUrl(base, rel) {
  if (/^(https?:)?\/\//.test(rel) || rel.startsWith('data:')) return rel;
  return `${base}/${rel.replace(/^\.\//, '')}`;
}

/* ----------------------------------------------------------------------------
 * Controller
 * -------------------------------------------------------------------------- */

export function createModelLoopsController({ map, uiRoot, dialogEl, onStatusChange, onFrameChange } = {}) {
  const st = {
    attached: false,
    manifest: null,
    base: '',
    customSource: false,
    layerId: 'temp_2m',
    frameIdx: 0,
    playing: false,
    luts: {},
    cache: new Map(),
    grids: new Map(),
    renderSeq: 0,
    timer: 0,
    activeLayerId: null,
    activeGrid: null,
    hoverText: '',
    cursorLngLat: null,
    pinText: '',
    pinLngLat: null,
    handlers: {},
    ui: {},
    canvas: null,
    ctx: null
  };

  const emit = (status) => {
    try {
      onStatusChange?.(status);
    } catch (_) {}
  };

  const def = (id = st.layerId) => LAYERS[id];
  const meta = (id = st.layerId) => st.manifest?.layers?.[id];
  const unitOf = (id) => normUnit(meta(id)?.unit);
  const canon = (id, raw) => LAYERS[id].canon(unitOf(id), raw);

  /* ---------- manifest loading ---------- */

  async function loadManifest() {
    const params = new URLSearchParams(window.location.search);
    const override = params.get('modelDataUrl');
    const host = window.location.hostname;
    const isLocal = window.location.protocol === 'file:' || host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
    const sampleUrl = `${MODEL_SAMPLE_BASE_URL}/manifest.json`;
    const candidates = [];
    if (override) {
      try {
        const u = new URL(override, window.location.href);
        const live = new URL(MODEL_DATA_BASE_URL);
        if (u.origin === window.location.origin || u.origin === live.origin) {
          candidates.push({ url: override.endsWith('.json') ? u.href : `${u.href.replace(/\/$/, '')}/manifest.json`, custom: true });
        } else {
          console.warn('Ignoring ?modelDataUrl= from a non-allowed origin:', u.origin);
        }
      } catch (_) {}
    }
    if (params.get('modelData') === 'sample') {
      candidates.push({ url: sampleUrl, custom: false });
    } else {
      candidates.push({ url: `${MODEL_DATA_BASE_URL}/manifest.json`, custom: false });
      // Synthetic sample data is never used silently in production
      if (isLocal) candidates.push({ url: sampleUrl, custom: false });
    }
    let lastErr;
    for (const c of candidates) {
      try {
        const m = await fetchJson(c.url);
        if (!m || !m.layers || !m.frames || !m.bbox || !m.grid) throw new Error('Invalid manifest');
        return { manifest: m, base: dirOf(c.url), custom: c.custom };
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('No forecast data available');
  }

  /* ---------- pixel grids ---------- */

  function frameUrl(layerId, fh) {
    const rel = String(meta(layerId).pathTemplate).replace('{fh}', pad2(fh)).replace('{layer}', layerId).replace('{id}', layerId);
    return resolveUrl(st.base, rel);
  }

  function isMissing(layerId, fh) {
    const mf = meta(layerId)?.missingFrames;
    return Array.isArray(mf) && mf.includes(fh);
  }

  function loadGrid(layerId, fh) {
    const key = `${layerId}|${fh}`;
    if (st.cache.has(key)) return st.cache.get(key);
    const { width, height } = st.manifest.grid;
    const uv = LAYERS[layerId].encoding === 'uv';
    const p = new Promise((resolve) => {
      if (!meta(layerId) || isMissing(layerId, fh)) return resolve(null);
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          if (img.naturalWidth !== width || img.naturalHeight !== height) {
            console.warn('Forecast frame size mismatch', key, img.naturalWidth, img.naturalHeight);
            return resolve(null);
          }
          const c = document.createElement('canvas');
          c.width = width;
          c.height = height;
          const cx = c.getContext('2d', { willReadFrequently: true });
          cx.imageSmoothingEnabled = false;
          cx.drawImage(img, 0, 0, width, height);
          const d = cx.getImageData(0, 0, width, height).data;
          const n = width * height;
          const r = new Uint8Array(n);
          const g = uv ? new Uint8Array(n) : null;
          const b = uv ? new Uint8Array(n) : null;
          for (let i = 0; i < n; i++) {
            r[i] = d[i * 4];
            if (uv) {
              g[i] = d[i * 4 + 1];
              b[i] = d[i * 4 + 2];
            }
          }
          const grid = { r, g, b };
          st.grids.set(key, grid);
          resolve(grid);
        } catch (e) {
          console.warn('Forecast frame decode failed', key, e);
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = frameUrl(layerId, fh);
    });
    st.cache.set(key, p);
    p.then((g) => {
      if (!g && !isMissing(layerId, fh)) st.cache.delete(key); // failed loads can be retried
    });
    return p;
  }

  /* ---------- colorization ---------- */

  function lutFor(layerId) {
    if (st.luts[layerId]) return st.luts[layerId];
    const d = LAYERS[layerId];
    const m = meta(layerId);
    const lut = new Uint8ClampedArray(256 * 4);
    if (d.encoding === 'gray') {
      for (let px = 1; px <= 255; px++) {
        const raw = m.min + ((px - 1) / 254) * (m.max - m.min);
        const v = canon(layerId, raw);
        const c = d.transparentBelow != null && v < d.transparentBelow ? [0, 0, 0, 0] : paletteColor(d.palette, v);
        lut.set([c[0], c[1], c[2], c[3]], px * 4);
      }
    } else {
      // uv: 1024-entry speed LUT (0..120 mph)
      const sl = new Uint8ClampedArray(1024 * 4);
      for (let i = 0; i < 1024; i++) {
        const c = paletteColor(d.palette, (i / 1023) * 120);
        sl.set([c[0], c[1], c[2], c[3]], i * 4);
      }
      st.luts[layerId] = sl;
      return sl;
    }
    st.luts[layerId] = lut;
    return lut;
  }

  function uvDecode(grid, i) {
    const m = meta('wind_10m');
    const cMin = m?.componentMin ?? -80;
    const cMax = m?.componentMax ?? 80;
    const span = cMax - cMin;
    const u = cMin + (grid.r[i] / 255) * span;
    const v = cMin + (grid.g[i] / 255) * span;
    return { u, v };
  }

  function ensureCanvases() {
    const { width, height } = st.manifest.grid;
    if (!st.canvas) {
      st.canvas = document.createElement('canvas');
      st.canvas.width = width;
      st.canvas.height = height;
      st.ctx = st.canvas.getContext('2d');
    }
  }

  function renderDataUrl(grid) {
    ensureCanvases();
    const { width, height } = st.manifest.grid;
    if (!grid) return TRANSPARENT_PNG;
    const lut = lutFor(st.layerId);
    const out = st.ctx.createImageData(width, height);
    const o = out.data;
    const n = width * height;
    if (def().encoding === 'gray') {
      for (let i = 0; i < n; i++) {
        const p = grid.r[i] * 4;
        const j = i * 4;
        o[j] = lut[p];
        o[j + 1] = lut[p + 1];
        o[j + 2] = lut[p + 2];
        o[j + 3] = lut[p + 3];
      }
    } else {
      const unit = unitOf(st.layerId);
      for (let i = 0; i < n; i++) {
        if (grid.b[i] === 0) continue; // transparent no-data
        const { u, v } = uvDecode(grid, i);
        const sp = toMph(unit, Math.hypot(u, v));
        const p = Math.min(1023, Math.round((sp / 120) * 1023)) * 4;
        const j = i * 4;
        o[j] = lut[p];
        o[j + 1] = lut[p + 1];
        o[j + 2] = lut[p + 2];
        o[j + 3] = lut[p + 3];
      }
    }
    st.ctx.putImageData(out, 0, 0);
    return st.canvas.toDataURL('image/png');
  }

  function ensureArrowSprite() {
    if (map.hasImage?.(ARROW_ICON_ID)) return;
    const c = document.createElement('canvas');
    c.width = 48;
    c.height = 48;
    const cx = c.getContext('2d');
    cx.lineCap = 'round';
    cx.lineJoin = 'round';
    const draw = (color, w) => {
      cx.strokeStyle = color;
      cx.lineWidth = w;
      cx.beginPath();
      // North-pointing (0 deg) shaft & chevron head
      cx.moveTo(24, 38);
      cx.lineTo(24, 10);
      cx.moveTo(15, 20);
      cx.lineTo(24, 10);
      cx.lineTo(33, 20);
      cx.stroke();
    };
    draw('rgba(255,255,255,0.78)', 7.5);
    draw('rgba(34,19,11,0.88)', 3.2);
    map.addImage(ARROW_ICON_ID, cx.getImageData(0, 0, 48, 48), { pixelRatio: 2 });
  }

  function buildArrowsGeoJson(grid) {
    if (!grid || !grid.g || !st.manifest) return EMPTY_FC;
    const [w, s, e, n] = st.manifest.bbox;
    const { width, height } = st.manifest.grid;
    const myN = mercY(n);
    const myS = mercY(s);
    const mySpan = myN - myS;
    const step = arrowStepForZoom(map.getZoom());
    const half = Math.floor(step / 2);

    let xMin = 0;
    let xMax = width - 1;
    let yMin = 0;
    let yMax = height - 1;
    const bounds = map.getBounds?.();
    if (bounds) {
      xMin = Math.max(0, Math.floor(((bounds.getWest() - w) / (e - w)) * width) - step);
      xMax = Math.min(width - 1, Math.ceil(((bounds.getEast() - w) / (e - w)) * width) + step);
      yMin = Math.max(0, Math.floor(((myN - mercY(bounds.getNorth())) / mySpan) * height) - step);
      yMax = Math.min(height - 1, Math.ceil(((myN - mercY(bounds.getSouth())) / mySpan) * height) + step);
    }

    // Snap viewport start indices onto the stride lattice so arrows stay anchored while panning
    const startX = xMin <= half ? half : half + Math.ceil((xMin - half) / step) * step;
    const startY = yMin <= half ? half : half + Math.ceil((yMin - half) / step) * step;
    const unit = unitOf('wind_10m');
    const features = [];

    for (let y = startY; y <= yMax; y += step) {
      const lat = invMercY(myN - ((y + 0.5) / height) * mySpan);
      const rowOff = y * width;
      for (let x = startX; x <= xMax; x += step) {
        const i = rowOff + x;
        if (grid.b[i] === 0) continue;
        const { u, v } = uvDecode(grid, i);
        const sp = toMph(unit, Math.hypot(u, v));
        if (sp < 1) continue;
        const lon = w + ((x + 0.5) / width) * (e - w);
        const bearing = ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360;
        const size = 0.55 + Math.min(1, sp / 50) * 0.45;
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [lon, lat] },
          properties: { bearing, size }
        });
      }
    }
    return { type: 'FeatureCollection', features };
  }

  /* ---------- map layers ---------- */

  function imageCoords() {
    const [w, s, e, n] = st.manifest.bbox;
    return [[w, n], [e, n], [e, s], [w, s]];
  }

  function beforeId() {
    if (map.getLayer('ewa-zones-fill')) return 'ewa-zones-fill';
    if (map.getLayer('water-name')) return 'water-name';
    return undefined;
  }

  function addMapLayers(url) {
    const m = meta();
    ensureArrowSprite();
    if (!map.getSource(SRC_ID)) map.addSource(SRC_ID, { type: 'image', url, coordinates: imageCoords() });
    if (!map.getLayer(LAYER_ID)) {
      map.addLayer(
        {
          id: LAYER_ID,
          type: 'raster',
          source: SRC_ID,
          paint: {
            'raster-opacity': OVERLAY_OPACITY,
            'raster-fade-duration': 0,
            'raster-resampling': m?.resampling === 'nearest' ? 'nearest' : 'linear'
          }
        },
        beforeId()
      );
    }
    if (!map.getSource(ARROW_SRC_ID)) map.addSource(ARROW_SRC_ID, { type: 'geojson', data: EMPTY_FC });
    if (!map.getLayer(ARROW_LAYER_ID)) {
      map.addLayer(
        {
          id: ARROW_LAYER_ID,
          type: 'symbol',
          source: ARROW_SRC_ID,
          layout: {
            visibility: 'none',
            'icon-image': ARROW_ICON_ID,
            'icon-rotate': ['get', 'bearing'],
            'icon-rotation-alignment': 'map',
            'icon-size': ['get', 'size'],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true
          }
        },
        beforeId()
      );
    }
    if (!map.getSource(DOMAIN_SRC_ID)) {
      const [w, s, e, n] = st.manifest.bbox;
      map.addSource(DOMAIN_SRC_ID, {
        type: 'geojson',
        data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [[w, s], [e, s], [e, n], [w, n], [w, s]] }, properties: {} }
      });
    }
    if (!map.getLayer(DOMAIN_LAYER_ID)) {
      map.addLayer(
        {
          id: DOMAIN_LAYER_ID,
          type: 'line',
          source: DOMAIN_SRC_ID,
          paint: { 'line-color': '#974011', 'line-width': 1.4, 'line-opacity': 0.7, 'line-dasharray': [3, 3] }
        },
        beforeId()
      );
    }
  }

  function removeMapLayers() {
    try {
      [DOMAIN_LAYER_ID, ARROW_LAYER_ID, LAYER_ID].forEach((id) => map.getLayer(id) && map.removeLayer(id));
      [DOMAIN_SRC_ID, ARROW_SRC_ID, SRC_ID].forEach((id) => map.getSource(id) && map.removeSource(id));
    } catch (e) {
      console.warn('Forecast layer cleanup', e);
    }
  }

  function updateWindArrows(grid) {
    const showArrows = Boolean(grid && st.layerId === 'wind_10m');
    const asrc = map.getSource(ARROW_SRC_ID);
    if (asrc && typeof asrc.setData === 'function') {
      asrc.setData(showArrows ? buildArrowsGeoJson(grid) : EMPTY_FC);
    }
    if (map.getLayer(ARROW_LAYER_ID)) {
      map.setLayoutProperty(ARROW_LAYER_ID, 'visibility', showArrows ? 'visible' : 'none');
    }
  }

  function pushImages(mainUrl, grid) {
    const coords = imageCoords();
    const src = map.getSource(SRC_ID);
    if (src && typeof src.updateImage === 'function') src.updateImage({ url: mainUrl, coordinates: coords });
    else addMapLayers(mainUrl);
    updateWindArrows(grid);
  }

  /* ---------- UI ---------- */

  function buildUi() {
    const m = st.manifest;
    const ids = LAYER_ORDER.filter((id) => m.layers[id]);
    const opts = ids.map((id) => `<option value="${esc(id)}">${esc(LAYERS[id].label)}</option>`).join('');
    uiRoot.innerHTML = `
      <div class="ml-status" id="mlStatus"></div>
      <div class="ml-row ml-row-main">
        <label class="ml-field">
          <span class="ml-label">Loop</span>
          <select id="mlLayer" class="ml-select" aria-label="Forecast loop">${opts}</select>
        </label>
        <button type="button" id="mlInfo" class="ml-btn ml-btn-info" title="About this loop" aria-label="About this loop">?</button>
        <div class="ml-transport" role="group" aria-label="Playback">
          <button type="button" id="mlPrev" class="ml-btn" title="Previous frame" aria-label="Previous frame">&#9664;&#9664;</button>
          <button type="button" id="mlPlay" class="ml-btn ml-btn-play" title="Play" aria-label="Play">&#9654;</button>
          <button type="button" id="mlNext" class="ml-btn" title="Next frame" aria-label="Next frame">&#9654;&#9654;</button>
        </div>
        <div class="ml-scrub">
          <input type="range" id="mlFrame" min="0" max="${m.frames.length - 1}" step="1" value="0" aria-label="Forecast frame" />
          <div class="ml-frame-label" id="mlFrameLabel"></div>
        </div>
      </div>
      <div class="ml-row ml-row-sub">
        <div class="ml-legend" id="mlLegend"></div>
        <div class="ml-readout" id="mlReadout" aria-live="polite">
          <div class="ml-readout-slot">
            <span class="ml-readout-label">Cursor</span>
            <span class="ml-readout-val is-empty" id="mlCursorVal">&mdash;</span>
          </div>
          <div class="ml-readout-slot">
            <span class="ml-readout-label">Jackalope</span>
            <span class="ml-readout-val is-empty" id="mlJackalopeVal">&mdash;</span>
          </div>
        </div>
      </div>
      <div class="ml-note" id="mlNote" role="status"></div>`;
    const q = (id) => uiRoot.querySelector(id);
    st.ui = {
      status: q('#mlStatus'), layer: q('#mlLayer'), info: q('#mlInfo'), prev: q('#mlPrev'), play: q('#mlPlay'),
      next: q('#mlNext'), frame: q('#mlFrame'), frameLabel: q('#mlFrameLabel'),
      legend: q('#mlLegend'), readout: q('#mlReadout'),
      cursorVal: q('#mlCursorVal'), jackalopeVal: q('#mlJackalopeVal'),
      note: q('#mlNote')
    };
    st.ui.layer.value = st.layerId;
    st.ui.layer.addEventListener('change', () => setLayer(st.ui.layer.value));
    st.ui.info.addEventListener('click', openInfo);
    st.ui.prev.addEventListener('click', () => { pause(); setFrame(st.frameIdx - 1); });
    st.ui.next.addEventListener('click', () => { pause(); setFrame(st.frameIdx + 1); });
    st.ui.play.addEventListener('click', () => (st.playing ? pause() : play()));
    st.ui.frame.addEventListener('input', () => { pause(); setFrame(Number(st.ui.frame.value)); });
  }

  function renderStatus() {
    const m = st.manifest;
    const parts = [`<span class="ml-badge">${esc(m.modelDisplayName || m.model || 'Model')}</span>`];
    const iso = m.cycleIso || m.generatedAt;
    const stampMs = Date.parse(m.generatedAt || m.cycleIso || '');
    if (iso) {
      const runMt = fmtTz(iso, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
      const ageH = Math.max(0, (Date.now() - stampMs) / 3600000);
      const age = ageH < 1 ? '<1h old' : `${Math.round(ageH)}h old`;
      parts.push(`<span class="ml-run">${esc(runMt)} MT run · ${esc(age)}</span>`);
    }
    if (m.isSample) {
      parts.push('<span class="ml-pill ml-pill-info">Sample Preview Data — awaiting live HRRR feed</span>');
    } else if (Number.isFinite(stampMs) && Date.now() - stampMs > STALE_MS) {
      parts.push('<span class="ml-pill ml-pill-warn" role="alert">Stale data: this model run is more than 12 hours old</span>');
    }
    if (st.customSource) parts.push('<span class="ml-pill ml-pill-info">Custom data source</span>');
    st.ui.status.innerHTML = parts.join('');
  }

  function renderLegend() {
    const id = st.layerId;
    const d = def();
    const m = meta();
    const cmin = canon(id, m.min);
    const cmax = canon(id, m.max);
    const css = [];
    const N = 16;
    for (let i = 0; i <= N; i++) {
      const v = id === 'wind_10m' ? (i / N) * cmax : cmin + ((cmax - cmin) * i) / N;
      const c = d.transparentBelow != null && v < d.transparentBelow ? [0, 0, 0, 0] : paletteColor(d.palette, v);
      css.push(`rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${(c[3] / 255).toFixed(2)}) ${((i / N) * 100).toFixed(1)}%`);
    }
    const lo = id === 'wind_10m' ? 0 : cmin;
    const ticks = [];
    for (let i = 0; i <= 4; i++) ticks.push(lo + ((cmax - lo) * i) / 4);
    const html = ticks.map((v, i) => `<span>${d.tick(v, i === 4)}</span>`).join('');
    st.ui.legend.innerHTML = `<div class="ml-colorbar" style="background:linear-gradient(90deg,${css.join(',')})"></div><div class="ml-ticks">${html}</div>`;
  }

  function renderFrameLabel() {
    const fr = st.manifest.frames[st.frameIdx];
    if (!fr) return;
    const when = fr.validTime ? fmtTz(fr.validTime, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ' MT' : fr.label || '';
    st.ui.frameLabel.innerHTML = `<b>F${pad2(fr.fh)}</b> · ${esc(when)}`;
    st.ui.frame.value = String(st.frameIdx);
  }

  function setNote(text) {
    st.ui.note.textContent = text || '';
    st.ui.note.classList.toggle('visible', Boolean(text));
  }

  function renderReadout() {
    if (!st.ui.cursorVal || !st.ui.jackalopeVal) return;
    const setSlot = (el, text) => {
      const has = Boolean(text);
      el.textContent = has ? text : '—';
      el.classList.toggle('is-empty', !has);
    };
    setSlot(st.ui.cursorVal, st.hoverText);
    setSlot(st.ui.jackalopeVal, st.pinText);
  }

  function fillCopy(text) {
    const fr = st.manifest.frames;
    const last = fr[fr.length - 1]?.fh ?? 0;
    const horizon = st.manifest.horizonHours || last;
    const step = fr.length > 1 ? fr[1].fh - fr[0].fh : 1;
    const cadence = step === 1 ? 'hourly' : `every ${step} hours`;
    return text.replace('{cadence}', cadence).replace('{horizon}', String(horizon));
  }

  function openInfo() {
    if (!dialogEl) return;
    const info = LOOP_INFO[st.layerId];
    const m = st.manifest;
    dialogEl.innerHTML = `
      <form method="dialog" class="ml-dialog-card">
        <h3>${esc(def().label)}</h3>
        <p><strong>What you are seeing.</strong> ${esc(fillCopy(info.what))}</p>
        <p><strong>Units.</strong> ${esc(info.units)}</p>
        <p><strong>Reading it in Eastern Wyoming.</strong> ${esc(info.use)}</p>
        <p class="ml-muted">${esc(m.modelDisplayName || '')}${m.isSample ? ' · sample preview data' : ''}. Model guidance is not an avalanche forecast; always check the EWAIC forecast and the terrain.</p>
        <div class="ml-dialog-actions"><button class="ml-btn ml-btn-primary" value="close">Close</button></div>
      </form>`;
    if (typeof dialogEl.showModal === 'function') {
      if (!dialogEl.open) dialogEl.showModal();
    } else {
      dialogEl.setAttribute('open', '');
    }
  }

  /* ---------- sampling ---------- */

  function normLngLat(ll) {
    if (!ll) return null;
    if (Array.isArray(ll)) return { lng: ll[0], lat: ll[1] };
    return { lng: ll.lng ?? ll.lon, lat: ll.lat };
  }

  function cellIndex(p) {
    if (!p || !st.manifest) return -1;
    const [w, s, e, n] = st.manifest.bbox;
    if (p.lng < w || p.lng > e || p.lat < s || p.lat > n) return -1;
    const { width, height } = st.manifest.grid;
    const fx = (p.lng - w) / (e - w);
    const fy = (mercY(n) - mercY(p.lat)) / (mercY(n) - mercY(s));
    const x = Math.min(width - 1, Math.max(0, Math.floor(fx * width)));
    const y = Math.min(height - 1, Math.max(0, Math.floor(fy * height)));
    return y * width + x;
  }

  /** Decoded value at a cell: { v (canonical), dir?, none, below } */
  function decodeCell(layerId, grid, idx) {
    const d = LAYERS[layerId];
    if (d.encoding === 'uv') {
      if (grid.b[idx] === 0) return { none: true };
      const { u, v } = uvDecode(grid, idx);
      return { v: toMph(unitOf(layerId), Math.hypot(u, v)), dir: (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360 };
    }
    const px = grid.r[idx];
    if (px === 0) return d.belowSurfaceAtZero ? { below: true } : { none: true };
    const m = meta(layerId);
    return { v: canon(layerId, m.min + ((px - 1) / 254) * (m.max - m.min)) };
  }

  function cellText(layerId, c) {
    const d = LAYERS[layerId];
    if (c.below) return d.zeroText;
    if (c.none) return d.zeroText;
    return d.read(c.v, c.dir);
  }

  function textAt(ll) {
    const idx = cellIndex(normLngLat(ll));
    if (idx < 0 || !st.activeGrid || !st.activeLayerId) return '';
    return cellText(st.activeLayerId, decodeCell(st.activeLayerId, st.activeGrid, idx));
  }

  function sampleAt(lngLat) {
    const p = normLngLat(lngLat);
    st.pinLngLat = p;
    st.pinText = p && st.manifest ? textAt(p) : '';
    if (st.attached) renderReadout();
    return st.pinText;
  }

  /* ---------- frame / layer control ---------- */

  async function showFrame(idx) {
    const frames = st.manifest.frames;
    st.frameIdx = Math.max(0, Math.min(frames.length - 1, idx));
    const fr = frames[st.frameIdx];
    const seq = ++st.renderSeq;
    renderFrameLabel();
    const layerId = st.layerId;
    const grid = await loadGrid(layerId, fr.fh);
    if (seq !== st.renderSeq || !st.attached) return false;
    st.activeLayerId = layerId;
    st.activeGrid = grid || null;
    if (!grid) {
      pushImages(TRANSPARENT_PNG, null);
      setNote(
        def().accumulation && fr.fh === 0
          ? 'Run start (0h accumulation)'
          : isMissing(layerId, fr.fh) ? 'No data for this frame' : 'Frame unavailable. Try again shortly.'
      );
    } else {
      pushImages(renderDataUrl(grid), grid);
      setNote(layerId === 'snow_12h' && fr.fh >= 1 && fr.fh < 12 ? `0–${fr.fh}h rolling` : '');
    }
    st.hoverText = st.cursorLngLat ? textAt(st.cursorLngLat) : '';
    st.pinText = st.pinLngLat ? textAt(st.pinLngLat) : '';
    renderReadout();
    try {
      onFrameChange?.({ frameIdx: st.frameIdx, fh: fr.fh, layerId });
    } catch (_) {}
    if (st.playing) {
      for (let k = 1; k <= PRELOAD_AHEAD; k++) {
        const nf = frames[(st.frameIdx + k) % frames.length];
        if (nf) loadGrid(layerId, nf.fh);
      }
    }
    return true;
  }

  function setFrame(idx) {
    if (!st.attached || !st.manifest) return;
    const n = st.manifest.frames.length;
    return showFrame(((idx % n) + n) % n);
  }

  function setLayer(layerId) {
    if (!st.attached || !st.manifest || !LAYERS[layerId] || !st.manifest.layers[layerId]) return;
    st.layerId = layerId;
    st.ui.layer.value = layerId;
    if (map.getLayer(LAYER_ID)) {
      map.setPaintProperty(LAYER_ID, 'raster-resampling', meta().resampling === 'nearest' ? 'nearest' : 'linear');
    }
    const frames = st.manifest.frames;
    const curFr = frames[st.frameIdx];
    if (def().accumulation && curFr && isMissing(layerId, curFr.fh)) {
      const targetFh = layerId === 'snow_12h' ? 12 : 24;
      let nextIdx = frames.findIndex((f) => f.fh === targetFh && !isMissing(layerId, f.fh));
      if (nextIdx < 0) nextIdx = frames.findIndex((f) => f.fh >= targetFh && !isMissing(layerId, f.fh));
      if (nextIdx < 0) nextIdx = frames.findIndex((f) => !isMissing(layerId, f.fh));
      if (nextIdx >= 0) st.frameIdx = nextIdx;
    }
    renderLegend();
    showFrame(st.frameIdx);
  }

  function play() {
    if (!st.attached || st.playing) return;
    st.playing = true;
    st.ui.play.innerHTML = '&#10074;&#10074;';
    st.ui.play.title = 'Pause';
    st.ui.play.setAttribute('aria-label', 'Pause');
    const tick = async () => {
      if (!st.playing) return;
      const ok = await showFrame((st.frameIdx + 1) % st.manifest.frames.length);
      if (!st.playing) return;
      st.timer = setTimeout(tick, ok === false ? 100 : FRAME_DWELL_MS);
    };
    st.timer = setTimeout(tick, FRAME_DWELL_MS);
  }

  function pause() {
    st.playing = false;
    clearTimeout(st.timer);
    if (st.ui.play) {
      st.ui.play.innerHTML = '&#9654;';
      st.ui.play.title = 'Play';
      st.ui.play.setAttribute('aria-label', 'Play');
    }
  }

  /* ---------- lifecycle ---------- */

  function teardownHandlers() {
    if (st.handlers.mousemove) map.off('mousemove', st.handlers.mousemove);
    if (st.handlers.moveend) map.off('moveend', st.handlers.moveend);
    if (st.handlers.style) map.off('style.load', st.handlers.style);
    if (st.handlers.mouseout) (st.handlers.mouseoutTarget || map.getContainer?.() || map.getCanvas?.())?.removeEventListener('mouseleave', st.handlers.mouseout);
    if (st.handlers.vis) document.removeEventListener('visibilitychange', st.handlers.vis);
    st.handlers = {};
  }

  async function attach() {
    if (st.attached) return;
    st.attached = true;
    uiRoot.hidden = false;
    uiRoot.innerHTML = '<div class="ml-status"><span class="ml-muted">Loading forecast data…</span></div>';
    emit({ state: 'loading' });
    try {
      const { manifest, base, custom } = await loadManifest();
      if (!st.attached) return;
      st.manifest = manifest;
      st.base = base;
      st.customSource = custom;
      st.luts = {};
      st.cache.clear();
      st.grids.clear();
      if (!manifest.layers[st.layerId] || !LAYERS[st.layerId]) {
        st.layerId = LAYER_ORDER.find((id) => manifest.layers[id]) || Object.keys(manifest.layers).find((id) => LAYERS[id]);
      }
      if (!st.layerId) throw new Error('Manifest has no supported layers');
      buildUi();
      renderStatus();
      renderLegend();
      renderReadout();

      if (!map.isStyleLoaded()) await new Promise((res) => map.once('load', res));
      if (!st.attached) return;
      addMapLayers(TRANSPARENT_PNG);

      st.handlers.mousemove = (e) => {
        const p = normLngLat(e.lngLat);
        if (cellIndex(p) < 0) {
          st.cursorLngLat = null;
          st.hoverText = '';
        } else {
          st.cursorLngLat = p;
          st.hoverText = textAt(p);
        }
        renderReadout();
      };
      st.handlers.mouseout = () => {
        st.cursorLngLat = null;
        st.hoverText = '';
        renderReadout();
      };
      st.handlers.moveend = () => {
        if (st.attached && st.layerId === 'wind_10m' && st.activeGrid) {
          updateWindArrows(st.activeGrid);
        }
      };
      st.handlers.style = () => {
        if (!st.attached) return;
        removeMapLayers(); // style reloads drop custom layers; rebuild them
        addMapLayers(TRANSPARENT_PNG);
        showFrame(st.frameIdx);
      };
      st.handlers.vis = () => {
        if (document.hidden) pause();
      };
      map.on('mousemove', st.handlers.mousemove);
      map.on('moveend', st.handlers.moveend);
      st.handlers.mouseoutTarget = map.getContainer?.() || map.getCanvas?.();
      st.handlers.mouseoutTarget?.addEventListener('mouseleave', st.handlers.mouseout);
      map.on('style.load', st.handlers.style);
      document.addEventListener('visibilitychange', st.handlers.vis);

      await showFrame(0);
      emit({ state: 'ready', isSample: !!manifest.isSample, manifest });
    } catch (err) {
      console.warn('Forecast loops unavailable:', err);
      pause();
      teardownHandlers();
      removeMapLayers();
      st.attached = false;
      st.manifest = null;
      st.activeLayerId = null;
      st.activeGrid = null;
      st.cursorLngLat = null;
      st.hoverText = '';
      st.ui = {};
      uiRoot.hidden = false;
      uiRoot.innerHTML = '<div class="ml-status"><span class="ml-pill ml-pill-warn" role="alert">Forecast loop data is unavailable right now. Please try again later.</span></div>';
      emit({ state: 'error', error: String(err?.message || err) });
    }
  }

  function detach() {
    if (!st.attached) return;
    pause();
    st.attached = false;
    st.renderSeq++;
    teardownHandlers();
    removeMapLayers();
    if (dialogEl?.open) dialogEl.close?.();
    uiRoot.innerHTML = '';
    uiRoot.hidden = true;
    st.ui = {};
    st.activeLayerId = null;
    st.activeGrid = null;
    st.cursorLngLat = null;
    st.pinText = '';
    st.hoverText = '';
    emit({ state: 'detached' });
  }

  return {
    attach, detach, setLayer, setFrame, sampleAt,
    isAttached: () => st.attached,
    getFrames: () => st.manifest?.frames || [],
    getFrameIdx: () => st.frameIdx
  };
}
