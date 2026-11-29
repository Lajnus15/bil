/** Sparade platser: lokal lista (med ändringar som väntar på synk), matchning mot resor och förslag. */
import { outbox, places, trips, withPending } from './store';
import type { Place, Trip } from './types';

export type PlaceKind = 'customer' | 'office' | 'home' | 'other';
export const KIND_LABEL: Record<PlaceKind, string> = { customer: 'Kund', office: 'Kontor', home: 'Hem', other: 'Övrigt' };
export const KIND_ORDER: PlaceKind[] = ['customer', 'office', 'home', 'other'];

export type LocalPlace = Place & { pending?: boolean };

/** Avstånd i meter (haversine). */
export function distance(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371008.8, r = Math.PI / 180;
  const dp = (lat2 - lat1) * r, dl = (lon2 - lon1) * r;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Platser från den lokala kopian, med ändringar som väntar på synk. */
export function currentPlaces(): LocalPlace[] {
  let list: LocalPlace[] = [...places.value];
  let tmp = -1;
  for (const op of outbox.value) {
    if (op.kind !== 'place' || op.state === 'failed') continue;
    if (op.payload.id) list = list.map((p) => (p.id === op.payload.id ? { ...p, ...op.payload.data, pending: true } : p));
    else list.push({ id: tmp--, active: 1, radius_m: 150, kind: 'other', address: null, default_customer: null,
      default_purpose: null, default_contact: null, ...op.payload.data, pending: true });
  }
  return list.filter((p) => p.active !== 0 && (p.active as unknown) !== false)
    .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
}

export function placeById(id: number) {
  return currentPlaces().find((p) => p.id === id);
}

function within(p: { lat: number; lon: number; radius_m: number }, lat: number | null, lon: number | null) {
  return lat != null && lon != null && distance(p.lat, p.lon, lat, lon) <= p.radius_m;
}

/** Resor som börjar eller slutar inom platsens radie (nyast först). */
export function tripsAt(p: { lat: number; lon: number; radius_m: number }, list: Trip[] = trips.value): Trip[] {
  return list.filter((t) => t.status === 'closed' && (within(p, t.start.lat, t.start.lon) || within(p, t.end.lat, t.end.lon)))
    .map((t) => withPending(t));
}

export interface Visits { count: number; last: string | null }

/** Antal besök (resor som slutar vid platsen) och senaste besök – för alla platser på en gång. */
export function visitsByPlace(list: LocalPlace[], all: Trip[] = trips.value): Map<number, Visits> {
  const out = new Map<number, Visits>(list.map((p) => [p.id, { count: 0, last: null }]));
  for (const t of all) {
    if (t.status !== 'closed' || t.end.lat == null || t.end.lon == null) continue;
    for (const p of list) {
      if (within(p, t.end.lat, t.end.lon)) {
        const v = out.get(p.id)!;
        v.count++;
        if (!v.last || t.start_ts > v.last) v.last = t.start_ts;
      }
    }
  }
  return out;
}

export interface Suggestion { lat: number; lon: number; count: number; address: string | null; last: string }

/** Ställen du ofta kör till men som inte är sparade: slutpunkter inom ~150 m, minst 3 besök. */
export function suggestions(list: LocalPlace[] = currentPlaces(), all: Trip[] = trips.value, min = 3): Suggestion[] {
  const clusters: { lat: number; lon: number; n: number; addrs: Map<string, number>; last: string }[] = [];
  for (const t of all) {
    if (t.status !== 'closed' || t.end.lat == null || t.end.lon == null) continue;
    const lat = t.end.lat, lon = t.end.lon;
    if (list.some((p) => distance(p.lat, p.lon, lat, lon) <= Math.max(p.radius_m, 150))) continue;
    let c = clusters.find((k) => distance(k.lat, k.lon, lat, lon) <= 150);
    if (!c) { c = { lat, lon, n: 0, addrs: new Map(), last: t.start_ts }; clusters.push(c); }
    c.lat = (c.lat * c.n + lat) / (c.n + 1);
    c.lon = (c.lon * c.n + lon) / (c.n + 1);
    c.n++;
    if (t.start_ts > c.last) c.last = t.start_ts;
    const a = t.end_address_auto;
    if (a && !/^-?\d+\.\d+, -?\d+\.\d+$/.test(a)) c.addrs.set(a, (c.addrs.get(a) ?? 0) + 1);
  }
  return clusters.filter((c) => c.n >= min)
    .map((c) => ({ lat: c.lat, lon: c.lon, count: c.n, last: c.last,
      address: [...c.addrs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);
}

/** Länk till ny plats, ifylld (från förslag eller resa). */
export function newPlaceHref(p: { lat: number; lon: number; address?: string | null; name?: string | null; customer?: string | null; purpose?: string | null; contact?: string | null; kind?: PlaceKind }) {
  const q = new URLSearchParams({ lat: p.lat.toFixed(6), lon: p.lon.toFixed(6) });
  if (p.address) q.set('address', p.address);
  if (p.name) q.set('name', p.name);
  if (p.customer) q.set('customer', p.customer);
  if (p.purpose) q.set('purpose', p.purpose);
  if (p.contact) q.set('contact', p.contact);
  if (p.kind) q.set('kind', p.kind);
  return `#/places/new?${q}`;
}
