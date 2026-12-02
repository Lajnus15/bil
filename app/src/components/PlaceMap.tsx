import { useEffect, useRef } from 'preact/hooks';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

/** Karta för en plats: flyttbar nål och en cirkel som visar radien. Tryck på kartan flyttar nålen dit. */
export function PlaceMap({ lat, lon, radius, kind, onMove }: {
  lat: number | null; lon: number | null; radius: number; kind: string;
  onMove: (lat: number, lon: number) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const marker = useRef<L.Marker | null>(null);
  const circle = useRef<L.Circle | null>(null);
  const moveRef = useRef(onMove);
  moveRef.current = onMove;

  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, { zoomControl: false, attributionControl: true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap-bidragsgivare', referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => moveRef.current(e.latlng.lat, e.latlng.lng));
    map.current = m;
    if (lat == null || lon == null) m.setView([59.33, 18.06], 11);
    return () => { m.remove(); map.current = null; marker.current = null; circle.current = null; };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m || lat == null || lon == null) return;
    const pos: L.LatLngExpression = [lat, lon];
    if (!marker.current) {
      const icon = L.divIcon({ className: '', html: `<div class="pin-marker kind-${kind}"><span></span></div>`, iconSize: [36, 40], iconAnchor: [18, 36] });
      marker.current = L.marker(pos, { draggable: true, icon, autoPan: true }).addTo(m);
      marker.current.on('dragend', () => {
        const p = marker.current!.getLatLng();
        moveRef.current(p.lat, p.lng);
      });
      circle.current = L.circle(pos, { radius, className: `radius-circle kind-${kind}` }).addTo(m);
      m.setView(pos, 16);
    } else {
      marker.current.setLatLng(pos);
      circle.current!.setLatLng(pos);
      if (!m.getBounds().contains(pos)) m.panTo(pos);
    }
  }, [lat, lon]);

  useEffect(() => {
    circle.current?.setRadius(radius);
    if (circle.current && map.current) map.current.fitBounds(circle.current.getBounds(), { padding: [40, 40], maxZoom: 17 });
  }, [radius]);

  useEffect(() => {
    const elx = marker.current?.getElement()?.querySelector('.pin-marker');
    if (elx) elx.className = `pin-marker kind-${kind}`;
    const path = (circle.current as any)?._path as SVGElement | undefined;
    if (path) path.setAttribute('class', `leaflet-interactive radius-circle kind-${kind}`);
  }, [kind]);

  return <div class="map place-map" ref={el} />;
}
