/** Kartstilar (bakgrundskartor) som går att välja under Mer → Karta. Valet sparas i den här
 *  enheten (webbläsaren eller telefonen) och gäller alla kartor och ruttminiatyrer.
 *  Alla stilar fungerar utan nyckel; respektive tjänsts upphovsrättsrad visas på kartan. */
import { computed, effect, signal } from '@preact/signals';

export type MapStyle = 'auto' | 'clean' | 'dark' | 'topo' | 'osm' | 'satellite';
type Concrete = Exclude<MapStyle, 'auto'>;

interface StyleDef {
  label: string;
  desc: string;
  /** Mall för Leaflet ({s} = underdomän, {z}/{x}/{y} = kartbit). */
  template: string;
  /** Namn och etiketter som ett eget lager ovanpå (Esris gråkartor har dem separat). */
  labels?: string;
  subdomains?: string;
  attribution: string;
  /** Högsta zoomnivå som tjänsten har bilder för – därefter förstoras de. */
  maxNativeZoom: number;
}

const OSM_ATTR = '© OpenStreetMap-bidragsgivare';
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const esri = (service: string) => `${ESRI}/${service}/MapServer/tile/{z}/{y}/{x}`;
const ESRI_CANVAS_ATTR = 'Karta © Esri, HERE, Garmin, © OpenStreetMap-bidragsgivare';

// CARTO:s kartor kräver numera nyckel (visar "API KEY REQUIRED") – Esris kartor fungerar utan.
export const STYLES: Record<Concrete, StyleDef> = {
  clean: {
    label: 'Ren', desc: 'Ljusgrå och lugn – resorna syns tydligt',
    template: esri('Canvas/World_Light_Gray_Base'), labels: esri('Canvas/World_Light_Gray_Reference'),
    attribution: ESRI_CANVAS_ATTR, maxNativeZoom: 16,
  },
  dark: {
    label: 'Mörk', desc: 'Mörkgrå – passar mörkt läge',
    template: esri('Canvas/World_Dark_Gray_Base'), labels: esri('Canvas/World_Dark_Gray_Reference'),
    attribution: ESRI_CANVAS_ATTR, maxNativeZoom: 16,
  },
  topo: {
    label: 'Topo', desc: 'Ljus karta med lite färg och namn',
    template: esri('World_Topo_Map'),
    attribution: 'Karta © Esri, HERE, Garmin, © OpenStreetMap-bidragsgivare', maxNativeZoom: 18,
  },
  osm: {
    label: 'Detaljerad', desc: 'OpenStreetMaps standardkarta med mycket information',
    template: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: OSM_ATTR, maxNativeZoom: 19,
  },
  satellite: {
    label: 'Flygfoto', desc: 'Satellit- och flygbilder',
    template: esri('World_Imagery'),
    attribution: 'Bilder © Esri, Maxar, Earthstar Geographics', maxNativeZoom: 18,
  },
};

export const STYLE_CHOICES: readonly [MapStyle, string, string][] = [
  ['auto', 'Automatisk', 'Ren i ljust läge, Mörk i mörkt läge'],
  ...(Object.entries(STYLES) as [Concrete, StyleDef][]).map(([k, d]) => [k, d.label, d.desc] as [MapStyle, string, string]),
];

const KEY = 'korjournal.mapStyle';
function initial(): MapStyle {
  try {
    const v = localStorage.getItem(KEY) as MapStyle | null;
    if (v && (v === 'auto' || v in STYLES)) return v;
  } catch { /* privat läge */ }
  return 'auto';
}

export const mapStyle = signal<MapStyle>(initial());
export function setMapStyle(s: MapStyle) {
  mapStyle.value = s;
  try { localStorage.setItem(KEY, s); } catch { /* privat läge */ }
}

const darkQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
export const prefersDark = signal(!!darkQuery?.matches);
darkQuery?.addEventListener('change', (e) => { prefersDark.value = e.matches; });

export const resolveStyle = (s: MapStyle, dark = prefersDark.value): Concrete => (s === 'auto' ? (dark ? 'dark' : 'clean') : s);
/** Stilen som faktiskt visas just nu. */
export const activeStyle = computed<Concrete>(() => resolveStyle(mapStyle.value, prefersDark.value));

// Bara den detaljerade OSM-kartan saknar mörk variant: den inverteras i mörkt läge (CSS).
if (typeof document !== 'undefined') {
  effect(() => { document.documentElement.toggleAttribute('data-map-invert', activeStyle.value === 'osm'); });
}

/** URL för en kartbit i en viss stil (för miniatyrer och förhandsvisningar). */
export function tileUrlFor(style: Concrete, z: number, x: number, y: number, which: 'base' | 'labels' = 'base'): string {
  const d = STYLES[style];
  const t = which === 'labels' ? d.labels ?? '' : d.template;
  const sub = d.subdomains ? d.subdomains[(x + y) % d.subdomains.length] : '';
  return t.replace('{s}', sub).replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
}

/** Värdar som serverar kartbitar (service workerns kartcache). */
export const TILE_HOSTS = ['tile.openstreetmap.org', 'server.arcgisonline.com'];
