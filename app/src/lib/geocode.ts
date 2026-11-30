/** Adressuppslag via OpenStreetMap Nominatim, med telefonens mobildata.
 *
 * Pi:n har ingen internetanslutning; appen slår därför upp adresser för resor som
 * saknar adress (och som inte matchats mot en sparad plats) och sparar dem på Pi:n.
 * Max 1 anrop per sekund enligt Nominatims användarvillkor, och resultat cachas lokalt.
 */
import { kvGet, kvSet } from './db';
import { rawTrips, saveGeocode, trips } from './store';
import type { Trip } from './types';

const ENDPOINT = 'https://nominatim.openstreetmap.org/reverse';
let running = false;
let disabledUntil = 0;

function formatAddress(a: any): string | null {
  if (!a) return null;
  const street = [a.road || a.pedestrian || a.footway || a.cycleway, a.house_number].filter(Boolean).join(' ');
  const place = a.city || a.town || a.village || a.municipality || a.suburb || a.hamlet;
  const parts = [street || a.amenity || a.shop || a.building || a.neighbourhood, place].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

export async function reverseGeocode(lat: number, lon: number): Promise<string | null> {
  const key = `geo:${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = await kvGet<string>(key);
  if (cached) return cached;
  const url = `${ENDPOINT}?format=jsonv2&addressdetails=1&zoom=18&accept-language=sv&lat=${lat}&lon=${lon}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, referrerPolicy: 'strict-origin-when-cross-origin' });
    if (res.status === 429 || res.status === 403) { disabledUntil = Date.now() + 15 * 60_000; return null; }
    if (!res.ok) return null;
    const data = await res.json();
    const addr = formatAddress(data.address) || data.display_name || null;
    if (addr) await kvSet(key, addr);
    return addr;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Slå upp saknade adresser i bakgrunden. */
export async function fillMissingAddresses(limit = 30) {
  if (running || !navigator.onLine || Date.now() < disabledUntil) return;
  running = true;
  try {
    const todo: [Trip, 'start' | 'end'][] = [];
    for (const t of trips.value) {
      if (t.status !== 'closed') continue;
      if (!t.start_address_auto && t.start.lat != null) todo.push([t, 'start']);
      if (!t.end_address_auto && t.end.lat != null) todo.push([t, 'end']);
      if (todo.length >= limit) break;
    }
    for (const [t, which] of todo) {
      const p = which === 'start' ? t.start : t.end;
      const fromCache = await kvGet<string>(`geo:${p.lat!.toFixed(4)},${p.lon!.toFixed(4)}`);
      const addr = await reverseGeocode(p.lat!, p.lon!);
      if (addr) {
        await saveGeocode(t.id, which, addr);
        // Visa direkt lokalt.
        const key = which === 'start' ? 'start_address_auto' : 'end_address_auto';
        rawTrips.value = rawTrips.value.map((x) => (x.id === t.id ? { ...x, [key]: addr, [`${which}_address`]: x[`${which}_address` as 'start_address'] || addr } : x));
      }
      if (!fromCache) await sleep(1100);
      if (Date.now() < disabledUntil) break;
    }
  } finally {
    running = false;
  }
}

export interface AddressHit { label: string; short: string; lat: number; lon: number }

let lastSearch = 0;

/** Adressökning via Nominatim (mobildata). Max 1 anrop per sekund enligt användarvillkoren. */
export async function searchAddress(q: string, near?: { lat: number; lon: number } | null): Promise<AddressHit[]> {
  const query = q.trim();
  if (query.length < 3 || !navigator.onLine) return [];
  const wait = lastSearch + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastSearch = Date.now();
  const params = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', limit: '6', q: query, 'accept-language': 'sv', countrycodes: 'se,no,dk,fi' });
  if (near) {
    const d = 1.5;
    params.set('viewbox', `${near.lon - d},${near.lat + d},${near.lon + d},${near.lat - d}`);
  }
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { referrerPolicy: 'strict-origin-when-cross-origin' });
    if (!res.ok) return [];
    const data = await res.json();
    return (data as any[]).map((d) => ({
      label: d.display_name as string,
      short: formatAddress(d.address) || (d.display_name as string).split(',').slice(0, 2).join(','),
      lat: Number(d.lat), lon: Number(d.lon),
    }));
  } catch {
    return [];
  }
}
