import { useEffect, useRef } from 'preact/hooks';
import L from 'leaflet';
import { tipText, useBaseMap } from '../lib/basemap';
import { smoothRoute } from '../lib/smooth';
import 'leaflet/dist/leaflet.css';

/** Karta med körvägen. Kartbilder hämtas från OpenStreetMap via telefonens mobildata
 * och cachas av service workern. Utan nät visas rutten ändå (utan bakgrundskarta). */
export function RouteMap({ route, start, end, gaps, stops, tolls, cursor }: {
  route: [number, number][] | null | undefined;
  /** Sträckor utan GPS (tunnel m.m.) – ritas streckade. */
  gaps?: [number, number, number, number][] | null;
  /** Stopp i en sammanslagen resa. */
  stops?: { lat: number; lon: number; address: string | null }[] | null;
  start: { lat: number | null; lon: number | null };
  end: { lat: number | null; lon: number | null };
  /** Passerade betalstationer (trängselskatt). */
  tolls?: { lat: number; lon: number; station: string; charged: number; ts: string }[] | null;
  /** Bilens position vid uppspelning. */
  cursor?: { lat: number; lon: number } | null;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  // Samma rutt ritas om när resan uppdateras i bakgrunden; då ska kartan inte hoppa tillbaka till hela rutten.
  const fitted = useRef('');
  const car = useRef<L.CircleMarker | null>(null);

  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, { zoomControl: false, attributionControl: true });
    map.current = m;
    return () => { m.remove(); map.current = null; };
  }, []);
  useBaseMap(map);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    m.eachLayer((l) => { if (!(l instanceof L.TileLayer)) m.removeLayer(l); });
    const pts: L.LatLngExpression[] = route && route.length ? smoothRoute(route) : [];
    if (start.lat != null && start.lon != null && !pts.length) pts.push([start.lat, start.lon]);
    if (end.lat != null && end.lon != null && pts.length < 2) pts.push([end.lat, end.lon]);
    const key = JSON.stringify([pts[0], pts[pts.length - 1], pts.length]);
    const refit = key !== fitted.current;
    fitted.current = key;
    if (!pts.length) { if (refit) m.setView([62, 15], 4); return; }
    const line = L.polyline(pts, { color: '#5b9bff', weight: 5, opacity: 0.95, lineCap: 'round', lineJoin: 'round' }).addTo(m);
    const dot = (p: L.LatLngExpression, color: string, title: string) =>
      L.circleMarker(p, { radius: 8, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 }).bindTooltip(tipText(title)).addTo(m);
    // Utan GPS: "sudda" den heldragna linjen och rita en streckad i stället.
    for (const [a, b, c, d] of gaps ?? []) {
      L.polyline([[a, b], [c, d]], { color: '#2a2a2a', weight: 7, opacity: 1 }).addTo(m);
      L.polyline([[a, b], [c, d]], { color: '#5b9bff', weight: 4, opacity: 0.95, dashArray: '2 9', lineCap: 'round' })
        .bindTooltip(tipText('Utan GPS (t.ex. tunnel)')).addTo(m);
    }
    for (const s of stops ?? []) {
      L.circleMarker([s.lat, s.lon], { radius: 6, color: '#fff', weight: 2, fillColor: '#e8a33d', fillOpacity: 1 })
        .bindTooltip(tipText(s.address ? `Stopp · ${s.address}` : 'Stopp')).addTo(m);
    }
    for (const p of tolls ?? []) {
      const kr = p.charged > 0 ? `${Math.round(p.charged)} kr` : '0 kr';
      L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: `<div class="toll-pin">${kr}</div>`, iconSize: [44, 22], iconAnchor: [22, 11] }) })
        .bindTooltip(tipText(`${p.station} · ${new Date(p.ts).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })} · ${kr}`)).addTo(m);
    }
    car.current = null;
    dot(pts[0], '#2e8b57', 'Start');
    dot(pts[pts.length - 1], '#c0392b', 'Slut');
    if (refit) m.fitBounds(line.getBounds(), { padding: [24, 24], maxZoom: 16 });
  }, [route, gaps, stops, tolls, start.lat, start.lon, end.lat, end.lon]);

  // Uppspelning: en markör som följer bilen, och kartan panorerar med när den närmar sig kanten.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!cursor) { if (car.current) { m.removeLayer(car.current); car.current = null; } return; }
    const ll = L.latLng(cursor.lat, cursor.lon);
    if (!car.current) car.current = L.circleMarker(ll, { radius: 9, color: '#fff', weight: 3, fillColor: '#5b9bff', fillOpacity: 1, className: 'car-dot' }).addTo(m);
    else car.current.setLatLng(ll);
    car.current.bringToFront();
    if (!m.getBounds().pad(-0.15).contains(ll)) m.panTo(ll, { animate: true, duration: 0.4 });
  }, [cursor?.lat, cursor?.lon]);

  return <div class="map" ref={el} />;
}
