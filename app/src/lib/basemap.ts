/** Bakgrundskartan för Leaflet-kartor: följer valet under Mer → Karta och byts direkt när det ändras. */
import { useEffect } from 'preact/hooks';
import L from 'leaflet';
import { activeStyle, STYLES } from './maptiles';

export function useBaseMap(map: { current: L.Map | null }) {
  const style = activeStyle.value;   // prenumererar: komponenten ritas om när stilen ändras
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const d = STYLES[style];
    const opts = {
      subdomains: d.subdomains ?? 'abc', maxNativeZoom: d.maxNativeZoom, maxZoom: 19,
      referrerPolicy: 'strict-origin-when-cross-origin',
    } as L.TileLayerOptions & { referrerPolicy: string };
    const layers = [L.tileLayer(d.template, { ...opts, attribution: d.attribution, zIndex: 1 })];
    if (d.labels) layers.push(L.tileLayer(d.labels, { ...opts, zIndex: 2 }));   // namn ovanpå
    for (const l of layers) l.addTo(m);
    return () => { for (const l of layers) { try { m.removeLayer(l); } catch { /* kartan redan borttagen */ } } };
  }, [style]);   // kartan skapas i komponentens tidigare effekt, före den här
}
