/**
 * EWAIC Weather Map Configuration
 *
 * Defines the 5 NWS public forecast zones linked on
 * https://ewyoavalanche.org/weather/weather-tools, regional camera presets,
 * and built-in Wyoming mountain / backcountry search landmarks.
 */

export const EWAIC_ZONES = [
  {
    id: 'WYZ008',
    label: 'W Big Horn Snowy Mtns',
    shortLabel: 'W Big Horn',
    region: 'bighorns',
    regionLabel: 'Bighorn Mountains',
    defaultCwa: 'RIW',
    nwsOfficeName: 'NWS Riverton, WY',
    nwsUrl: 'https://forecast.weather.gov/MapClick.php?zoneid=WYZ008',
    fallbackCenter: [-107.48, 44.52],
    description: 'Western slopes & high alpine terrain of the Bighorn Mountains'
  },
  {
    id: 'WYZ009',
    label: 'SE Big Horn Snowy Mtns',
    shortLabel: 'SE Big Horn',
    region: 'bighorns',
    regionLabel: 'Bighorn Mountains',
    defaultCwa: 'RIW',
    nwsOfficeName: 'NWS Riverton, WY',
    nwsUrl: 'https://forecast.weather.gov/MapClick.php?zoneid=WYZ009',
    fallbackCenter: [-107.18, 44.18],
    description: 'Southeastern Bighorn Mountains including Powder River Pass & Hazelton area'
  },
  {
    id: 'WYZ198',
    label: 'NE Big Horn Snowy Mtns',
    shortLabel: 'NE Big Horn',
    region: 'bighorns',
    regionLabel: 'Bighorn Mountains',
    defaultCwa: 'BYZ',
    nwsOfficeName: 'NWS Billings, MT',
    nwsUrl: 'https://forecast.weather.gov/MapClick.php?zoneid=WYZ198',
    fallbackCenter: [-107.30, 44.68],
    description: 'Northeastern Bighorn Mountains including Burgess Junction & Granite Pass'
  },
  {
    id: 'WYZ114',
    label: 'Snowy Range',
    shortLabel: 'Snowy Range',
    region: 'snowy-range',
    regionLabel: 'Snowy Range',
    defaultCwa: 'CYS',
    nwsOfficeName: 'NWS Cheyenne, WY',
    nwsUrl: 'https://forecast.weather.gov/MapClick.php?zoneid=WYZ114',
    fallbackCenter: [-106.27, 41.35],
    description: 'Medicine Bow Mountains & Snowy Range high country above Centennial & Saratoga'
  },
  {
    id: 'WYZ112',
    label: 'Sierra Madre Mtns',
    shortLabel: 'Sierra Madre',
    region: 'sierra-madre',
    regionLabel: 'Sierra Madre Mtns',
    defaultCwa: 'CYS',
    nwsOfficeName: 'NWS Cheyenne, WY',
    nwsUrl: 'https://forecast.weather.gov/MapClick.php?zoneid=WYZ112',
    fallbackCenter: [-107.03, 41.18],
    description: 'Sierra Madre Range along the Continental Divide near Battle Pass & Encampment'
  }
];

export const ZONE_BY_ID = Object.fromEntries(EWAIC_ZONES.map((z) => [z.id, z]));

export const REGION_PRESETS = {
  all: {
    id: 'all',
    label: 'All Zones',
    bounds: [[-108.15, 40.85], [-105.65, 45.15]],
    padding: 36
  }
};

/**
 * Wyoming bounding box (approximate) and the maximum distance outside it,
 * in statute miles, for which point forecasts are allowed.
 */
export const WYOMING_BOUNDS = { minLat: 41.0, maxLat: 45.0, minLon: -111.05, maxLon: -104.05 };
export const POINT_FORECAST_MAX_MILES = 10;

/**
 * Curated Wyoming mountain peaks, passes, trailheads, and gateway towns
 * for instant client-side autocomplete before/alongside Nominatim geocoding.
 */
export const CURATED_LOCATIONS = [
  // Snowy Range / Medicine Bow Mountains
  { name: 'Medicine Bow Peak', subtitle: 'Snowy Range · 12,013 ft', lat: 41.3605, lon: -106.3178, zoneId: 'WYZ114' },
  { name: 'Snowy Range Pass', subtitle: 'WY-130 · 10,847 ft', lat: 41.3458, lon: -106.3228, zoneId: 'WYZ114' },
  { name: 'Brooklyn Lake', subtitle: 'Snowy Range Trailhead · 10,550 ft', lat: 41.3702, lon: -106.2450, zoneId: 'WYZ114' },
  { name: 'Lake Marie', subtitle: 'Snowy Range · 10,564 ft', lat: 41.3347, lon: -106.3256, zoneId: 'WYZ114' },
  { name: 'Mirror Lake', subtitle: 'Snowy Range · 10,545 ft', lat: 41.3381, lon: -106.3144, zoneId: 'WYZ114' },
  { name: 'Sugarloaf Mountain', subtitle: 'Snowy Range · 11,398 ft', lat: 41.3514, lon: -106.2881, zoneId: 'WYZ114' },
  { name: 'Browns Peak', subtitle: 'Snowy Range · 11,722 ft', lat: 41.3686, lon: -106.3147, zoneId: 'WYZ114' },
  { name: 'Green Rock Trailhead', subtitle: 'Snowy Range Winter TH · 9,920 ft', lat: 41.3358, lon: -106.2392, zoneId: 'WYZ114' },
  { name: 'Snowy Range Ski Area', subtitle: 'Centennial, WY · 9,200 ft', lat: 41.3461, lon: -106.1836, zoneId: 'WYZ114' },
  { name: 'Corner Mountain', subtitle: 'Snowy Range · 9,600 ft', lat: 41.3311, lon: -106.2089, zoneId: 'WYZ114' },
  { name: 'Ryan Park', subtitle: 'West Snowy Range · 8,060 ft', lat: 41.3208, lon: -106.4945, zoneId: 'WYZ114' },
  { name: 'Albany, WY', subtitle: 'South Snowy Range · 8,360 ft', lat: 41.1844, lon: -106.1328, zoneId: 'WYZ114' },
  { name: 'Woods Landing, WY', subtitle: 'WY-230 · Snowy Range · 7,470 ft', lat: 41.1119, lon: -106.0117, zoneId: 'WYZ114' },
  { name: 'Centennial, WY', subtitle: 'Snowy Range Gateway · 8,074 ft', lat: 41.2983, lon: -106.1408, zoneId: 'WYZ114' },
  { name: 'Foxpark, WY', subtitle: 'South Snowy Range · 9,062 ft', lat: 41.0789, lon: -106.1564, zoneId: 'WYZ114' },

  // Sierra Madre Mountains
  { name: 'Battle Pass', subtitle: 'WY-70 · Continental Divide · 9,955 ft', lat: 41.1583, lon: -106.9681, zoneId: 'WYZ112' },
  { name: 'Bridger Peak', subtitle: 'Sierra Madre · 11,004 ft', lat: 41.1869, lon: -107.0339, zoneId: 'WYZ112' },
  { name: 'Blackhall Mountain', subtitle: 'Sierra Madre · 10,979 ft', lat: 41.0319, lon: -106.7128, zoneId: 'WYZ112' },
  { name: 'Vulcan Mountain', subtitle: 'Sierra Madre · 10,272 ft', lat: 41.1706, lon: -106.8753, zoneId: 'WYZ112' },
  { name: 'Hog Park Reservoir', subtitle: 'Sierra Madre · 8,390 ft', lat: 41.0233, lon: -106.8542, zoneId: 'WYZ112' },
  { name: 'Huston Park Wilderness', subtitle: 'Sierra Madre · 9,700 ft', lat: 41.1050, lon: -107.0150, zoneId: 'WYZ112' },
  { name: 'Encampment, WY', subtitle: 'Sierra Madre Gateway · 7,280 ft', lat: 41.2089, lon: -106.7912, zoneId: 'WYZ112' },
  { name: 'Riverside, WY', subtitle: 'Sierra Madre Gateway · 7,140 ft', lat: 41.2136, lon: -106.7792, zoneId: 'WYZ112' },
  { name: 'Savery, WY', subtitle: 'West Sierra Madre · 6,460 ft', lat: 41.0252, lon: -107.4342, zoneId: 'WYZ112' },
  { name: 'Saratoga, WY', subtitle: 'Platte Valley Gateway · 6,791 ft', lat: 41.4550, lon: -106.8064, zoneId: 'WYZ114' },

  // Bighorn Mountains (West, SE, NE)
  { name: 'Cloud Peak', subtitle: 'Bighorn Mountains · 13,167 ft', lat: 44.3822, lon: -107.1739, zoneId: 'WYZ008' },
  { name: 'Black Tooth Mountain', subtitle: 'Bighorn Mountains · 13,005 ft', lat: 44.3994, lon: -107.1722, zoneId: 'WYZ008' },
  { name: 'Bomber Mountain', subtitle: 'Bighorn Mountains · 12,840 ft', lat: 44.3614, lon: -107.1525, zoneId: 'WYZ008' },
  { name: 'Mather Peak', subtitle: 'Bighorn Mountains · 12,410 ft', lat: 44.3408, lon: -107.1739, zoneId: 'WYZ008' },
  { name: 'Powder River Pass', subtitle: 'US-16 · SE Bighorns · 9,666 ft', lat: 44.1525, lon: -107.0786, zoneId: 'WYZ009' },
  { name: 'Granite Pass', subtitle: 'US-14 · Bighorns · 9,033 ft', lat: 44.6458, lon: -107.5089, zoneId: 'WYZ008' },
  { name: 'Burgess Junction', subtitle: 'US-14 / 14A · NE Bighorns · 8,038 ft', lat: 44.7755, lon: -107.5236, zoneId: 'WYZ198' },
  { name: 'Bear Lodge Resort', subtitle: 'Burgess Junction · NE Bighorns · 8,050 ft', lat: 44.7750, lon: -107.5150, zoneId: 'WYZ198' },
  { name: 'Meadowlark Ski Lodge', subtitle: 'SE Bighorns · 8,500 ft', lat: 44.1667, lon: -107.2139, zoneId: 'WYZ009' },
  { name: 'Antelope Butte', subtitle: 'W Bighorns · 8,400 ft', lat: 44.6019, lon: -107.5208, zoneId: 'WYZ008' },
  { name: 'Bighorn Medicine Wheel', subtitle: 'NW Bighorns · 9,642 ft', lat: 44.8261, lon: -107.9219, zoneId: 'WYZ008' },
  { name: 'Hazelton Peak', subtitle: 'SE Bighorns · 10,545 ft', lat: 44.1153, lon: -107.0608, zoneId: 'WYZ009' },
  { name: 'Red Grade Road', subtitle: 'NE Bighorns · 7,900 ft', lat: 44.5886, lon: -107.1517, zoneId: 'WYZ198' },
  { name: 'Sibley Lake', subtitle: 'NE Bighorns · 7,920 ft', lat: 44.7564, lon: -107.4342, zoneId: 'WYZ198' },
  { name: 'Steamboat Point', subtitle: 'NE Bighorns · 7,830 ft', lat: 44.8017, lon: -107.3694, zoneId: 'WYZ198' },
  { name: 'Dome Lake', subtitle: 'NE Bighorns · 8,850 ft', lat: 44.5969, lon: -107.3114, zoneId: 'WYZ198' },
  { name: 'West Tensleep Lake', subtitle: 'W Bighorns · 9,050 ft', lat: 44.2603, lon: -107.2244, zoneId: 'WYZ008' },
  { name: 'Hunter Mesa / Circle Park', subtitle: 'SE Bighorns · 8,000 ft', lat: 44.2747, lon: -106.9564, zoneId: 'WYZ009' },
  { name: 'Shell Falls', subtitle: 'W Bighorns · 5,650 ft', lat: 44.5875, lon: -107.6197, zoneId: 'WYZ008' },

  // Gateway Towns & Regional Cities
  { name: 'Sheridan, WY', subtitle: 'NE Bighorns Gateway · 3,743 ft', lat: 44.7972, lon: -106.9562, zoneId: null },
  { name: 'Dayton, WY', subtitle: 'NE Bighorns Gateway · 3,921 ft', lat: 44.8752, lon: -107.2626, zoneId: null },
  { name: 'Story, WY', subtitle: 'Bighorns Foothills · 5,040 ft', lat: 44.5764, lon: -106.9006, zoneId: null },
  { name: 'Buffalo, WY', subtitle: 'SE Bighorns Gateway · 4,646 ft', lat: 44.3483, lon: -106.6989, zoneId: null },
  { name: 'Ten Sleep, WY', subtitle: 'W Bighorns Gateway · 4,426 ft', lat: 44.0341, lon: -107.4484, zoneId: null },
  { name: 'Lovell, WY', subtitle: 'NW Bighorns Gateway · 3,832 ft', lat: 44.8375, lon: -108.3896, zoneId: null },
  { name: 'Laramie, WY', subtitle: 'Snowy Range Gateway · 7,165 ft', lat: 41.3114, lon: -105.5911, zoneId: null },
  { name: 'Rawlins, WY', subtitle: 'EWAIC Office · 6,834 ft', lat: 41.7911, lon: -107.2387, zoneId: null },
  { name: 'Casper Mountain', subtitle: 'Casper, WY · 8,130 ft', lat: 42.7486, lon: -106.3186, zoneId: null },
  { name: 'Cheyenne, WY', subtitle: 'SE Wyoming · 6,062 ft', lat: 41.1400, lon: -104.8202, zoneId: null }
];

export const BRAND_COLORS = {
  orange: '#F26511',
  orangeBright: '#FF7A26',
  orangeDark: '#C44A06',
  orangeDeep: '#974011',
  espresso: '#22130B',
  espressoMid: '#341E0F',
  obsidian: '#0D0A08',
  white: '#FFFFFF',
  snow: '#F6F3EE'
};

// Model Loops (HRRR-derived value-encoded PNG frames + manifest.json)
export const MODEL_DATA_BASE_URL = 'https://dubjay.github.io/model-data';
export const MODEL_SAMPLE_BASE_URL = './model-data-sample';

// Avalanche.org (NAC) EWYAIX Forecast Zones & Danger Scale
export const AVALANCHE_CENTER_ID = 'EWYAIX';
export const AVALANCHE_MAP_LAYER_URL = `https://api.avalanche.org/v2/public/products/map-layer/${AVALANCHE_CENTER_ID}`;
export const AVALANCHE_PRODUCTS_URL = `https://api.avalanche.org/v2/public/products?avalanche_center_id=${AVALANCHE_CENTER_ID}`;
export const AVALANCHE_PRODUCT_DETAIL_URL = 'https://api.avalanche.org/v2/public/product';
export const AVALANCHE_FALLBACK_GEOJSON_URL = './data/ewaic-zones.geojson';

// Avalanche.org (NAC) Observations API & EWAIC Portal Links
export const OBSERVATIONS_API_URL = 'https://api.avalanche.org/obs/v1/public/observation/list/';
export const OBSERVATIONS_DETAIL_API_URL = 'https://api.avalanche.org/obs/v1/public/observation';
export const OBSERVATIONS_EMBED_URL = 'https://ewyoavalanche.org/observations#/view/observations?center=%22EWYAIX%22';
export const OBSERVATIONS_AVALANCHES_URL = 'https://ewyoavalanche.org/observations#/view/avalanches?center=%22EWYAIX%22';
export const OBSERVATIONS_SUBMIT_URL = 'https://ewyoavalanche.org/observations/submit#/form';
export const OBSERVATIONS_PERMALINK_BASE = 'https://ewyoavalanche.org/observations#/observation';

export const AVALANCHE_DANGER_SCALE = {
  1: { level: 1, key: 'low', label: 'Low', color: '#50B848', textColor: '#FFFFFF' },
  2: { level: 2, key: 'moderate', label: 'Moderate', color: '#FFF200', textColor: '#111111' },
  3: { level: 3, key: 'considerable', label: 'Considerable', color: '#F7941E', textColor: '#111111' },
  4: { level: 4, key: 'high', label: 'High', color: '#ED1C24', textColor: '#FFFFFF' },
  5: { level: 5, key: 'extreme', label: 'Extreme', color: '#231F20', textColor: '#FFFFFF' },
  '-1': { level: -1, key: 'no-rating', label: 'No Rating', color: '#888888', textColor: '#FFFFFF' }
};

/**
 * The 3 EWAIC Avalanche.org (EWYAIX) forecast zones mapped to their underlying
 * NWS public forecast zones. (Existing EWAIC_ZONES export above is kept intact
 * for the 5 NWS zones consumed by nws-client.js and app.js.)
 */
export const AVALANCHE_ZONES = [
  {
    id: 'big-horns',
    nacId: 3050,
    name: 'Big Horns',
    shortName: 'Big Horns',
    forecastUrl: 'https://ewyoavalanche.org/forecasts/avalanche/big-horns',
    fallbackCenter: [-107.35, 44.48],
    nwsZones: [
      { id: 'WYZ008', label: 'West', name: 'West Bighorns' },
      { id: 'WYZ198', label: 'Northeast', name: 'Northeast Bighorns' },
      { id: 'WYZ009', label: 'Southeast', name: 'Southeast Bighorns' }
    ],
    defaultNwsZone: 'WYZ008'
  },
  {
    id: 'snowy-range',
    nacId: 3052,
    name: 'Snowy Range',
    shortName: 'Snowy Range',
    forecastUrl: 'https://ewyoavalanche.org/forecasts/avalanche/snowy-range',
    fallbackCenter: [-106.27, 41.35],
    nwsZones: [
      { id: 'WYZ114', label: 'Snowy Range', name: 'Snowy Range' }
    ],
    defaultNwsZone: 'WYZ114'
  },
  {
    id: 'sierra-madre',
    nacId: 3051,
    name: 'Sierra Madre',
    shortName: 'Sierra Madre',
    forecastUrl: 'https://ewyoavalanche.org/forecasts/avalanche/sierra-madre',
    fallbackCenter: [-107.03, 41.18],
    nwsZones: [
      { id: 'WYZ112', label: 'Sierra Madre', name: 'Sierra Madre Mtns' }
    ],
    defaultNwsZone: 'WYZ112'
  }
];

export const AVALANCHE_ZONE_BY_ID = Object.fromEntries(AVALANCHE_ZONES.map((z) => [z.id, z]));
export const EWAIC_ZONE_BY_ID = AVALANCHE_ZONE_BY_ID;
export const EWAIC_ZONE_BY_NAC_ID = Object.fromEntries(AVALANCHE_ZONES.map((z) => [z.nacId, z]));

const _NWS_TO_EWAIC_ZONE = Object.fromEntries(
  AVALANCHE_ZONES.flatMap((z) => z.nwsZones.map((nz) => [nz.id.toUpperCase(), z]))
);

export function getEwaicZoneForNwsZone(nwsZoneId) {
  if (!nwsZoneId) return null;
  return _NWS_TO_EWAIC_ZONE[String(nwsZoneId).trim().toUpperCase()] || null;
}

// NRCS SNOTEL Telemetry & Mountain-Pass Webcams
export const SNOTEL_STATIONS_URL = './data/snotel-stations.json';
export const SNOTEL_API_BASE = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1';
export const SNOTEL_LIVE_URL = 'https://dubjay.github.io/model-data/snotel.json';
export const WEBCAMS_LIVE_URL = 'https://dubjay.github.io/model-data/webcams.json';
export const WEBCAMS_FALLBACK_URL = './data/webcams.json';

// Backcountry Safety Shelters & County Emergency / SAR Jurisdictions
export const SAFETY_SHELTERS_URL = './data/safety-shelters.json';
export const SAFETY_COUNTIES_URL = './data/safety-counties.geojson';
export const EMERGENCY_RADIO_CHANNEL = '307';
