/**
 * Custom Open-Source MapLibre GL JS Style for EWAIC (Alpine Brand Theme)
 *
 * Uses 100% free, keyless open data:
 *  - Vector tiles & glyphs: OpenFreeMap (OpenMapTiles schema)
 *  - Elevation / Hillshade: AWS Open Data Mapzen Terrarium DEM
 *
 * Brand Palette (Eastern Wyoming Avalanche Information Center):
 *  - Blaze Orange:   #F26511 / #FF7A26 / #C44A06
 *  - Jet / Espresso: #0C0907 / #22130B / #341E0F
 *  - Snow White:     #FFFFFF / #F6F3EE
 */

import { BRAND_COLORS } from './config.js';

const OPENFREEMAP_SOURCE = {
  type: 'vector',
  url: 'https://tiles.openfreemap.org/planet'
};

const TERRARIUM_DEM_SOURCE = {
  type: 'raster-dem',
  tiles: [
    'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
  ],
  tileSize: 256,
  encoding: 'terrarium',
  maxzoom: 15,
  attribution: 'Terrain: Mapzen / AWS Open Data'
};

const GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

/**
 * Peak label expression showing a crisp mountain triangle, peak name,
 * and elevation converted from meters to feet.
 */
const PEAK_TEXT_FIELD = [
  'case',
  ['has', 'ele'],
  [
    'concat',
    '▲ ',
    ['coalesce', ['get', 'name:en'], ['get', 'name'], ''],
    '\n',
    ['to-string', ['round', ['*', ['to-number', ['get', 'ele']], 3.28084]]],
    ' ft'
  ],
  ['concat', '▲ ', ['coalesce', ['get', 'name:en'], ['get', 'name'], '']]
];

/**
 * Builds the EWAIC Alpine Brand MapLibre Style JSON.
 * @returns {object} MapLibre Style Specification v8 object
 */
export function buildEwaicMapStyle() {
  const palette = {
    bg: BRAND_COLORS.snow,
    wood: '#E7E1D8',
    grass: '#EFEBE4',
    rock: '#DDD6CC',
    ice: BRAND_COLORS.white,
    parkFill: 'rgba(52, 30, 15, 0.045)',
    parkLine: 'rgba(151, 64, 17, 0.28)',
    residential: '#ECE7DF',
    hillshadeShadow: '#2B1B11',
    hillshadeHighlight: BRAND_COLORS.white,
    hillshadeAccent: '#5B4334',
    hillshadeExag: 0.52,
    water: '#C7D3DC',
    waterLine: '#9DB0BE',
    waterway: '#93A7B6',
    stateBorder: BRAND_COLORS.espressoMid,
    countyBorder: '#A39487',
    roadTrack: '#8C7665',
    roadMinor: '#D2C8BE',
    roadSecondary: '#C5B9AE',
    roadPrimary: '#B5A79B',
    roadPrimaryCasing: 'rgba(255, 255, 255, 0.72)',
    roadMotorway: '#9E8F82',
    roadMotorwayCasing: '#EAE3DA',
    roadLabel: '#6E5E52',
    roadLabelHalo: '#FAF7F2',
    waterLabel: '#4A677C',
    waterLabelHalo: BRAND_COLORS.snow,
    peakLabel: '#140C07',
    peakLabelHalo: BRAND_COLORS.white,
    placeMajor: '#140C07',
    placeMinor: '#4A392E',
    placeHalo: BRAND_COLORS.white,
    stateLabel: '#7D6A5C'
  };

  return {
    version: 8,
    name: 'EWAIC Alpine Topo',
    glyphs: GLYPHS_URL,
    sources: {
      openmaptiles: OPENFREEMAP_SOURCE,
      'terrarium-dem': TERRARIUM_DEM_SOURCE
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {
          'background-color': palette.bg
        }
      },

      // Landcover: forests, alpine grass, rock, snow/ice
      {
        id: 'landcover-grass',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landcover',
        filter: ['in', ['get', 'class'], ['literal', ['grass', 'farmland', 'wetland']]],
        paint: {
          'fill-color': palette.grass,
          'fill-opacity': 0.7
        }
      },
      {
        id: 'landcover-wood',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landcover',
        filter: ['==', ['get', 'class'], 'wood'],
        paint: {
          'fill-color': palette.wood,
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 6, 0.55, 11, 0.85]
        }
      },
      {
        id: 'landcover-rock',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landcover',
        filter: ['==', ['get', 'class'], 'rock'],
        paint: {
          'fill-color': palette.rock,
          'fill-opacity': 0.75
        }
      },
      {
        id: 'landcover-ice',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landcover',
        filter: ['==', ['get', 'class'], 'ice'],
        paint: {
          'fill-color': palette.ice,
          'fill-opacity': 0.9
        }
      },
      {
        id: 'landuse-residential',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landuse',
        minzoom: 9,
        filter: ['==', ['get', 'class'], 'residential'],
        paint: {
          'fill-color': palette.residential,
          'fill-opacity': 0.75
        }
      },

      // National Forests & Protected Mountain Lands
      {
        id: 'park-fill',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'park',
        paint: {
          'fill-color': palette.parkFill
        }
      },
      {
        id: 'park-outline',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'park',
        minzoom: 8,
        paint: {
          'line-color': palette.parkLine,
          'line-width': 1,
          'line-dasharray': [4, 3]
        }
      },

      // Topographic Hillshade (AWS Terrarium DEM)
      {
        id: 'terrain-hillshade',
        type: 'hillshade',
        source: 'terrarium-dem',
        paint: {
          'hillshade-method': 'standard',
          'hillshade-illumination-direction': 315,
          'hillshade-exaggeration': palette.hillshadeExag,
          'hillshade-shadow-color': palette.hillshadeShadow,
          'hillshade-highlight-color': palette.hillshadeHighlight,
          'hillshade-accent-color': palette.hillshadeAccent
        }
      },

      // Hydrology: rivers, streams, alpine lakes
      {
        id: 'waterway',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'waterway',
        minzoom: 7,
        paint: {
          'line-color': palette.waterway,
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            7, 0.6,
            12, ['case', ['==', ['get', 'class'], 'river'], 2.2, 1.1]
          ],
          'line-opacity': 0.85
        }
      },
      {
        id: 'water-fill',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'water',
        paint: {
          'fill-color': palette.water
        }
      },
      {
        id: 'water-outline',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'water',
        minzoom: 9,
        paint: {
          'line-color': palette.waterLine,
          'line-width': 0.75
        }
      },

      // Administrative boundaries (County & State lines)
      {
        id: 'boundary-county',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'boundary',
        minzoom: 7,
        filter: ['all', ['==', ['get', 'admin_level'], 6], ['!=', ['get', 'maritime'], 1]],
        paint: {
          'line-color': palette.countyBorder,
          'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.7, 11, 1.3],
          'line-dasharray': [5, 3],
          'line-opacity': 0.75
        }
      },
      {
        id: 'boundary-state',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'boundary',
        filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
        paint: {
          'line-color': palette.stateBorder,
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.2, 10, 2.2],
          'line-dasharray': [6, 2],
          'line-opacity': 0.85
        }
      },

      // Roads, Forest Tracks & Backcountry Trails
      {
        id: 'road-path-track',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 10,
        filter: ['in', ['get', 'class'], ['literal', ['track', 'path']]],
        paint: {
          'line-color': palette.roadTrack,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.7, 14, 1.5],
          'line-dasharray': [3, 2],
          'line-opacity': 0.85
        }
      },
      {
        id: 'road-minor',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 10,
        filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'tertiary']]],
        paint: {
          'line-color': palette.roadMinor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 14, 2.2]
        }
      },
      {
        id: 'road-secondary',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 8,
        filter: ['==', ['get', 'class'], 'secondary'],
        paint: {
          'line-color': palette.roadSecondary,
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.9, 14, 2.6],
          'line-opacity': 0.78
        }
      },
      {
        id: 'road-primary-casing',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 6,
        filter: ['in', ['get', 'class'], ['literal', ['primary', 'trunk']]],
        paint: {
          'line-color': palette.roadPrimaryCasing,
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.5, 13, 4.4],
          'line-opacity': 0.65
        }
      },
      {
        id: 'road-primary',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 6,
        filter: ['in', ['get', 'class'], ['literal', ['primary', 'trunk']]],
        paint: {
          'line-color': palette.roadPrimary,
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.9, 13, 2.8],
          'line-opacity': 0.78
        }
      },
      {
        id: 'road-motorway-casing',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 5,
        filter: ['==', ['get', 'class'], 'motorway'],
        paint: {
          'line-color': palette.roadMotorwayCasing,
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.8, 13, 5.0],
          'line-opacity': 0.68
        }
      },
      {
        id: 'road-motorway',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom: 5,
        filter: ['==', ['get', 'class'], 'motorway'],
        paint: {
          'line-color': palette.roadMotorway,
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.0, 13, 3.2],
          'line-opacity': 0.8
        }
      },

      // Labels: Waterways, Roads, Mountain Peaks, Places
      {
        id: 'water-name',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'water_name',
        minzoom: 9,
        layout: {
          'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
          'text-font': ['Noto Sans Italic'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 9, 10, 13, 12],
          'symbol-placement': 'line'
        },
        paint: {
          'text-color': palette.waterLabel,
          'text-halo-color': palette.waterLabelHalo,
          'text-halo-width': 1.4
        }
      },
      {
        id: 'road-label',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'transportation_name',
        minzoom: 10,
        layout: {
          'symbol-placement': 'line',
          'text-field': ['coalesce', ['get', 'ref'], ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': 10.5,
          'text-max-angle': 30
        },
        paint: {
          'text-color': palette.roadLabel,
          'text-halo-color': palette.roadLabelHalo,
          'text-halo-width': 1.5
        }
      },
      {
        id: 'mountain-peaks',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'mountain_peak',
        minzoom: 9,
        layout: {
          'text-field': PEAK_TEXT_FIELD,
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 9, 9.5, 13, 11.5],
          'text-line-height': 1.15,
          'text-padding': 4,
          'text-max-width': 9
        },
        paint: {
          'text-color': palette.peakLabel,
          'text-halo-color': palette.peakLabelHalo,
          'text-halo-width': 1.8
        }
      },
      {
        id: 'place-state',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        maxzoom: 8,
        filter: ['==', ['get', 'class'], 'state'],
        layout: {
          'text-field': ['upcase', ['coalesce', ['get', 'name:en'], ['get', 'name']]],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 5, 11, 7, 14],
          'text-letter-spacing': 0.22
        },
        paint: {
          'text-color': palette.stateLabel,
          'text-halo-color': palette.placeHalo,
          'text-halo-width': 1.6,
          'text-opacity': 0.72
        }
      },
      {
        id: 'place-minor',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        minzoom: 8,
        filter: ['in', ['get', 'class'], ['literal', ['village', 'hamlet', 'isolated_dwelling']]],
        layout: {
          'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 8, 10, 12, 12]
        },
        paint: {
          'text-color': palette.placeMinor,
          'text-halo-color': palette.placeHalo,
          'text-halo-width': 1.6
        }
      },
      {
        id: 'place-town-city',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        filter: ['in', ['get', 'class'], ['literal', ['city', 'town']]],
        layout: {
          'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
          'text-font': ['Noto Sans Bold'],
          'text-size': [
            'interpolate',
            ['linear'],
            ['zoom'],
            5, ['case', ['==', ['get', 'class'], 'city'], 11.5, 9.5],
            10, ['case', ['==', ['get', 'class'], 'city'], 15, 12.5]
          ]
        },
        paint: {
          'text-color': palette.placeMajor,
          'text-halo-color': palette.placeHalo,
          'text-halo-width': 1.8
        }
      }
    ]
  };
}

/**
 * Returns the polygon overlay paint properties tuned for the Alpine brand basemap.
 */
export function getZoneOverlayPaint() {
  return {
    fill: {
      'fill-color': BRAND_COLORS.orange,
      'fill-opacity': [
        'case',
        ['boolean', ['feature-state', 'selected'], false],
        0.16,
        ['boolean', ['feature-state', 'hover'], false],
        0.15,
        0.09
      ]
    },
    outlineHalo: {
      'line-color': BRAND_COLORS.white,
      'line-width': [
        'case',
        ['boolean', ['feature-state', 'selected'], false],
        6.5,
        ['boolean', ['feature-state', 'hover'], false],
        5,
        3.5
      ],
      'line-opacity': 0.82
    },
    outline: {
      'line-color': [
        'case',
        ['boolean', ['feature-state', 'selected'], false],
        BRAND_COLORS.espresso,
        ['boolean', ['feature-state', 'hover'], false],
        BRAND_COLORS.orangeBright,
        '#D8540A'
      ],
      'line-width': [
        'case',
        ['boolean', ['feature-state', 'selected'], false],
        3.2,
        ['boolean', ['feature-state', 'hover'], false],
        2.6,
        2.0
      ]
    },
    label: {
      'text-color': BRAND_COLORS.espresso,
      'text-halo-color': BRAND_COLORS.white,
      'text-halo-width': 2.2
    }
  };
}
