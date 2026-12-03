/** Bakgrundskartan: alltid Esris mörkgrå karta (i både ljust och mörkt läge), för alla kartor och
 *  ruttminiatyrer. Fungerar utan nyckel; upphovsrättsraden visas på kartan. */
import { computed } from '@preact/signals';

export type MapStyle = 'dark';

interface StyleDef {
  /** Mall för Leaflet ({s} = underdomän, {z}/{x}/{y} = kartbit). */
  template: string;
  /** Namn och etiketter som ett eget lager ovanpå (Esris gråkartor har dem separat). */
  labels?: string;
  subdomains?: string;
  attribution: string;
  /** Högsta zoomnivå som tjänsten har bilder för – därefter förstoras de. */
  maxNativeZoom: number;
}

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const esri = (service: string) => `${ESRI}/${service}/MapServer/tile/{z}/{y}/{x}`;

export const STYLES: Record<MapStyle, StyleDef> = {
  dark: {
    template: esri('Canvas/World_Dark_Gray_Base'), labels: esri('Canvas/World_Dark_Gray_Reference'),
    attribution: 'Karta © Esri, HERE, Garmin, © OpenStreetMap-bidragsgivare', maxNativeZoom: 16,
  },
};

/** Stilen som visas (alltid den mörka). */
export const activeStyle = computed<MapStyle>(() => 'dark');

// Tidigare kunde kartstilen väljas under Mer → Karta; valet behövs inte längre.
try { localStorage.removeItem('korjournal.mapStyle'); } catch { /* privat läge */ }

/** URL för en kartbit (för miniatyrer). */
export function tileUrlFor(style: MapStyle, z: number, x: number, y: number, which: 'base' | 'labels' = 'base'): string {
  const d = STYLES[style];
  const t = which === 'labels' ? d.labels ?? '' : d.template;
  const sub = d.subdomains ? d.subdomains[(x + y) % d.subdomains.length] : '';
  return t.replace('{s}', sub).replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
}

/** Värdar som serverar kartbitar (service workerns kartcache). */
export const TILE_HOSTS = ['server.arcgisonline.com'];
