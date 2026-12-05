/** Karta över alla resor i ett datumspann (Resor → Karta). Fungerar offline med sparade rutter. */
import { useEffect, useRef, useState } from 'preact/hooks';
import L from 'leaflet';
import { tipText, useBaseMap } from '../lib/basemap';
import { smoothRoute } from '../lib/smooth';
import 'leaflet/dist/leaflet.css';
import { TripCard } from './TripCard';
import { dayKey, km } from '../lib/format';
import { haptic } from '../lib/haptics';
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
  // Telefonen: listan ligger som ett ark över kartan (datorn har listan bredvid).
  const sheet = !fill;
  const [snap, setSnap] = useState<Snap>('peek');
  const sheetH = useRef(0);
  const fromList = useRef(false);
  const select = (id: number | null, viaList = false) => {
    fromList.current = viaList;
    if (id != null) userMoved.current = true;
    setSel(id);
    if (id != null && !viaList && snap === 'peek') setSnap('half');
  };
  const [height, setHeight] = useState(420);
  // Vilka resor kartan senast zoomades in på. Uppdateringar i bakgrunden (synk, nya rutter) ritar om
  // linjerna men flyttar inte kartan – bara ett nytt urval av resor gör det.
  const fitted = useRef('');
  const fitOpts = useRef<() => L.FitBoundsOptions>(() => ({}));
  // Marginal för etiketter/ark över kartan – aldrig mer än en del av höjden (annars zoomar Leaflet in max på en liten karta).
  const padY = (v: number) => Math.min(v, Math.round((el.current?.clientHeight ?? 600) * 0.18));
  fitOpts.current = () => ({ paddingTopLeft: [24, padY(96)], paddingBottomRight: [24, padY(!fill ? 140 : 120)], maxZoom: 15 });
  const lastFit = useRef<L.LatLngBounds | null>(null);
  // Har användaren själv flyttat/zoomat kartan? Då zoomar vi inte om när ytan ändrar storlek.
  const userMoved = useRef(false);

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
    m.on('click', () => select(null));
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    const moved = () => { userMoved.current = true; };
    m.on('dragstart', moved);
    el.current.addEventListener('wheel', moved, { passive: true });
    el.current.addEventListener('dblclick', moved);
    // Ytan ändrar storlek (t.ex. fönstret eller panelen på datorn): rita om och zooma in resorna igen.
    const ro = new ResizeObserver(() => {
      m.invalidateSize();
      if (!userMoved.current && lastFit.current) m.fitBounds(lastFit.current, fitOpts.current());
    });
    ro.observe(el.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; };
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
      L.polyline(pts, { color, weight: 22, opacity: 0 }).on('click', (e) => { L.DomEvent.stopPropagation(e); select(t.id); }).addTo(g);
      line.on('click', (e) => { L.DomEvent.stopPropagation(e); select(t.id); });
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
      userMoved.current = false;
      lastFit.current = L.latLngBounds(all);
      m.fitBounds(lastFit.current, fitOpts.current());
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

  // Vald i listan: zooma till resan, ovanför arket.
  useEffect(() => {
    const m = map.current, line = sel != null ? lines.current.get(sel) : null;
    if (!m || !line || !fromList.current) return;
    m.flyToBounds(line.getBounds(), { paddingTopLeft: [32, 90], paddingBottomRight: [32, sheetH.current + 24], maxZoom: 16,
      duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 0.6 });
  }, [sel]);

  const total = trips.reduce((a, t) => a + t.distance_km, 0);
  const selected = trips.find((t) => t.id === sel);
  const summary = `${trips.length} ${trips.length === 1 ? 'resa' : 'resor'} · ${km(total)}`;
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
        {!sheet && <div class="map-summary">{summary}</div>}
      </div>
      {!sheet && selected && <div class="map-selected"><TripCard trip={selected} quick={false} /></div>}
      {sheet && trips.length > 0 && (
        <TripSheet trips={trips} summary={summary} snap={snap} onSnap={setSnap} sel={sel} heightRef={sheetH}
          onPick={(id) => { if (id === sel) location.hash = `#/trips/${id}`; else select(id, true); }} />
      )}
      {trips.length === 0 && <div class="map-empty">Inga resor för vald period.</div>}
    </div>
  );
}

type Snap = 'peek' | 'half' | 'full';
const PEEK = 84;

/** Lista över resorna som ett ark över kartan. Dra i handtaget (eller tryck) för att visa mer eller mindre.
 *  Tryck på en resa: den markeras och kartan zoomar dit. Tryck igen: öppna resan. */
function TripSheet({ trips, summary, snap, onSnap, sel, onPick, heightRef }: {
  trips: Trip[]; summary: string; snap: Snap; onSnap: (s: Snap) => void; sel: number | null;
  onPick: (id: number) => void; heightRef: { current: number };
}) {
  const el = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; h: number; moved: boolean } | null>(null);
  const [dragH, setDragH] = useState<number | null>(null);
  const [box, setBox] = useState(600);

  useEffect(() => {
    const parent = el.current?.parentElement;
    if (!parent) return;
    const ro = new ResizeObserver(() => setBox(parent.clientHeight));
    ro.observe(parent);
    return () => ro.disconnect();
  }, []);
  const heights: Record<Snap, number> = { peek: PEEK, half: Math.round(box * 0.46), full: Math.max(PEEK, box - 64) };
  const h = dragH ?? heights[snap];
  heightRef.current = h;

  // Vald på kartan: visa resan i listan.
  useEffect(() => {
    if (sel == null) return;
    const row = body.current?.querySelector(`[data-trip-id="${sel}"]`);
    row?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [sel, snap]);

  const onDown = (e: PointerEvent) => {
    drag.current = { y: e.clientY, h, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dy = d.y - e.clientY;
    if (Math.abs(dy) > 4) d.moved = true;
    if (d.moved) setDragH(Math.max(PEEK - 20, Math.min(heights.full + 20, d.h + dy)));
  };
  const onUp = (e: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    let next: Snap;
    if (!d.moved) next = snap === 'peek' ? 'half' : 'peek';              // tryck: växla
    else {
      const cur = d.h + (d.y - e.clientY);
      // Närmaste läge; ett tydligt drag tar nästa läge åt det hållet.
      const order: Snap[] = ['peek', 'half', 'full'];
      next = order.reduce((a, b) => Math.abs(heights[b] - cur) < Math.abs(heights[a] - cur) ? b : a);
      if (next === snap && Math.abs(cur - d.h) > 40) {
        const i = order.indexOf(snap) + (cur > d.h ? 1 : -1);
        next = order[Math.max(0, Math.min(2, i))];
      }
    }
    setDragH(null);
    if (next !== snap) haptic(6);
    onSnap(next);
  };

  const groups: [string, Trip[]][] = [];
  for (const t of trips) {
    const k = dayKey(t.start_ts);
    if (groups.length && groups[groups.length - 1][0] === k) groups[groups.length - 1][1].push(t);
    else groups.push([k, [t]]);
  }
  const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' });

  return (
    <div ref={el} class={`tsheet ${dragH != null ? 'dragging' : ''} snap-${snap}`} style={{ height: `${h}px` }}>
      <div class="tsheet-head" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        role="button" tabIndex={0} aria-expanded={snap !== 'peek'} aria-label={`${summary}. Visa ${snap === 'peek' ? 'listan' : 'mindre'}`}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSnap(snap === 'peek' ? 'half' : 'peek'); } }}>
        <span class="sheet-grip" />
        <span class="tsheet-summary">{summary}</span>
      </div>
      <div class="tsheet-body" ref={body} inert={snap === 'peek' ? true : undefined}>
        {groups.map(([k, ts]) => (
          <section key={k}>
            <h3 class="tsheet-day"><span>{fmtDay(ts[0].start_ts)}</span><span>{km(ts.reduce((a, t) => a + t.distance_km, 0))}</span></h3>
            {ts.map((t) => (
              <div key={t.id} class={`tsheet-row ${t.id === sel ? 'on' : ''}`}>
                <TripCard trip={t} quick={false} onOpen={() => onPick(t.id)} />
                {t.id === sel && <a class="tsheet-open" href={`#/trips/${t.id}`}>Öppna resan →</a>}
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
