/** Karta över alla resor i ett datumspann (Resor → Karta). Fungerar offline med sparade rutter. */
import { useEffect, useRef, useState } from 'preact/hooks';
import L from 'leaflet';
import { tipText, useBaseMap } from '../lib/basemap';
import { smoothRoute } from '../lib/smooth';
import 'leaflet/dist/leaflet.css';
import { TripCard } from './TripCard';
import { km } from '../lib/format';
import { currentPlaces } from '../lib/places';
import { routeCache, routeKey } from '../lib/store';
import type { Trip } from '../lib/types';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
const TONE: Record<string, string> = { business: '--c-business', private: '--c-private', unclassified: '--c-unclassified' };
const KIND: Record<string, string> = { customer: '--c-business', office: '--c-private', home: '--c-unclassified', other: '--muted' };

export function TripsMap({ trips, filter, filters, onFilter, fill = false, highlight = null }: {
  trips: Trip[]; filter?: string; filters?: readonly (readonly [string, string])[]; onFilter?: (v: string) => void;
  /** Fyller sin behållare (datorns delade vy) i stället för att räkna höjden ner till menyraden. */
  fill?: boolean;
  /** Resa som markeras utan att väljas (musen över resan i listan bredvid). */
  highlight?: number | null;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const lines = useRef(new Map<number, L.Polyline>());
  const [sel, setSel] = useState<number | null>(null);
  const [height, setHeight] = useState(420);
  // Vilka resor kartan senast zoomades in på. Uppdateringar i bakgrunden (synk, nya rutter) ritar om
  // linjerna men flyttar inte kartan – bara ett nytt urval av resor gör det.
  const fitted = useRef('');

  // Kartan fyller ytan ner till menyraden (räknas om när t.ex. periodvalet öppnas).
  const fit = () => {
    if (!el.current || fill) return;
    const top = el.current.getBoundingClientRect().top + window.scrollY;
    // Ända ner till skärmkanten – menyraden ligger genomskinlig ovanpå kartan.
    const h = Math.max(320, Math.round(window.innerHeight + window.scrollY - top));
    if (h !== height) setHeight(h);
  };
  useEffect(fit);
  useEffect(() => {
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  });

  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, { zoomControl: false, attributionControl: false });
    L.control.attribution({ position: 'topright', prefix: false }).addTo(m);
    m.setView([62, 15], 5);
    m.on('click', () => setSel(null));
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => { m.remove(); map.current = null; };
  }, []);
  useBaseMap(map);

  useEffect(() => { map.current?.invalidateSize(); }, [height]);

  // Rita resorna (detaljerad rutt om den finns sparad, annars förhandsrutten).
  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    lines.current.clear();
    const all: L.LatLngExpression[] = [];
    for (const p of currentPlaces()) {
      L.circleMarker([p.lat, p.lon], { radius: 5, color: '#fff', weight: 2, fillColor: css(KIND[p.kind] ?? '--muted'), fillOpacity: 1 })
        .bindTooltip(tipText(p.name)).addTo(g);
    }
    for (const t of [...trips].reverse()) {
      const r = routeCache.value[routeKey(t)];
      const raw = (r?.route?.length ? r.route : t.route ?? t.route_preview) ?? [];
      const pts = smoothRoute(raw as [number, number][]);
      if (pts.length < 2) continue;
      const color = css(TONE[t.classification] ?? '--muted');
      const line = L.polyline(pts, { color, weight: 4, opacity: 0.85, lineCap: 'round', lineJoin: 'round' }).addTo(g);
      // Bredare osynlig linje som träffyta för fingret.
      L.polyline(pts, { color, weight: 22, opacity: 0 }).on('click', (e) => { L.DomEvent.stopPropagation(e); setSel(t.id); }).addTo(g);
      line.on('click', (e) => { L.DomEvent.stopPropagation(e); setSel(t.id); });
      for (const [a, b, c, d] of r?.gaps ?? t.gaps ?? []) {
        L.polyline([[a, b], [c, d]], { color: '#2a2a2a', weight: 6, opacity: 1 }).addTo(g);
        L.polyline([[a, b], [c, d]], { color, weight: 3, dashArray: '2 8', lineCap: 'round' }).addTo(g);
      }
      lines.current.set(t.id, line);
      all.push(...pts);
    }
    const ids = trips.map((t) => t.id).join(',');
    if (all.length && ids !== fitted.current) {
      fitted.current = ids;
      m.fitBounds(L.latLngBounds(all), { paddingTopLeft: [24, 96], paddingBottomRight: [24, 120], maxZoom: 15 });
    }
  }, [trips, routeCache.value]);

  // Markera vald resa (eller den musen är över i listan).
  const active = sel ?? highlight;
  useEffect(() => {
    for (const [id, line] of lines.current) {
      line.setStyle({ weight: id === active ? 7 : 4, opacity: active == null || id === active ? 0.9 : 0.25 });
      if (id === active) line.bringToFront();
    }
  }, [active, trips, routeCache.value]);

  const total = trips.reduce((a, t) => a + t.distance_km, 0);
  const selected = trips.find((t) => t.id === sel);
  return (
    <div class={`trips-map dark-tiles ${fill ? 'fill' : ''}`} style={fill ? undefined : { height: `${height}px` }}>
      <div ref={el} class="trips-map-canvas" />
      <div class="map-top">
        {filters && onFilter && (
          <div class="map-filters" role="tablist" aria-label="Filter">
            {filters.map(([k, l]) => (
              <button key={k} role="tab" aria-selected={filter === k} class={`map-chip ${filter === k ? 'on' : ''}`} onClick={() => onFilter(k)}>{l}</button>
            ))}
          </div>
        )}
        <div class="map-summary">{trips.length} {trips.length === 1 ? 'resa' : 'resor'} · {km(total)}</div>
      </div>
      {selected && <div class="map-selected"><TripCard trip={selected} quick={false} /></div>}
      {trips.length === 0 && <div class="map-empty">Inga resor för vald period.</div>}
    </div>
  );
}
