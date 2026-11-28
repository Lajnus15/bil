import { useEffect, useRef } from 'preact/hooks';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

/** Karta med körvägen. Kartbilder hämtas från OpenStreetMap via telefonens mobildata
 * och cachas av service workern. Utan nät visas rutten ändå (utan bakgrundskarta). */
export function RouteMap({ route, start, end }: {
  route: [number, number][] | null | undefined;
  start: { lat: number | null; lon: number | null };
  end: { lat: number | null; lon: number | null };
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);

  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, { zoomControl: false, attributionControl: true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© OpenStreetMap-bidragsgivare',
    }).addTo(m);
    map.current = m;
    return () => { m.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    m.eachLayer((l) => { if (!(l instanceof L.TileLayer)) m.removeLayer(l); });
    const pts: L.LatLngExpression[] = route && route.length ? route : [];
    if (start.lat != null && start.lon != null && !pts.length) pts.push([start.lat, start.lon]);
    if (end.lat != null && end.lon != null && pts.length < 2) pts.push([end.lat, end.lon]);
    if (!pts.length) { m.setView([62, 15], 4); return; }
    const line = L.polyline(pts, { color: '#1f4e79', weight: 5, opacity: 0.85 }).addTo(m);
    const dot = (p: L.LatLngExpression, color: string, title: string) =>
      L.circleMarker(p, { radius: 8, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 }).bindTooltip(title).addTo(m);
    dot(pts[0], '#2e8b57', 'Start');
    dot(pts[pts.length - 1], '#c0392b', 'Slut');
    m.fitBounds(line.getBounds(), { padding: [24, 24], maxZoom: 16 });
  }, [route, start.lat, start.lon, end.lat, end.lon]);

  return <div class="map" ref={el} />;
}
