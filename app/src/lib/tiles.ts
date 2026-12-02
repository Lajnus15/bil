/** Kartbitar (vald kartstil, se maptiles.ts) för miniatyrer: cache-först via Cache API, som finns både i
 *  webbläsaren och i Android-appens WebView (där ingen service worker körs).
 *  Högst 4 hämtningar samtidigt – OSM:s användningsregler tillåter inte massnedladdning. */

const CACHE = 'tiles-v2';   // samma cache som service workern (v1 kunde innehålla 403-svar)
const MAX_PARALLEL = 4;
let active = 0;
const queue: (() => void)[] = [];
const memo = new Map<string, Promise<string | null>>();
/** Efter ett nätverksfel: försök inte igen på en stund (t.ex. utan mobildata). */
let offlineUntil = 0;

import { activeStyle, tileUrlFor, type MapStyle } from './maptiles';

export const TILE = 256;

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_PARALLEL) await new Promise<void>((r) => queue.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    queue.shift()?.();
  }
}

async function load(url: string): Promise<string | null> {
  const cache = typeof caches !== 'undefined' ? await caches.open(CACHE).catch(() => null) : null;
  const hit = await cache?.match(url);
  if (hit) return URL.createObjectURL(await hit.blob());
  if (Date.now() < offlineUntil) return null;
  try {
    const res = await slot(() => fetch(url, { mode: 'cors', referrerPolicy: 'strict-origin-when-cross-origin' }));
    if (!res.ok) return null;
    await cache?.put(url, res.clone());
    return URL.createObjectURL(await res.blob());
  } catch {
    offlineUntil = Date.now() + 60_000;
    return null;
  }
}

/** Object-URL för en kartbit, eller null utan nät (anroparen visar då en tecknad reserv). */
export function tile(z: number, x: number, y: number, style: Exclude<MapStyle, 'auto'> = activeStyle.value): Promise<string | null> {
  const url = tileUrlFor(style, z, x, y);
  let p = memo.get(url);
  if (!p) {
    p = load(url);
    memo.set(url, p);
    void p.then((v) => { if (!v) memo.delete(url); });
  }
  return p;
}

/** Web Mercator: grad → pixel på zoomnivå z. */
export function project(lat: number, lon: number, z: number): [number, number] {
  const n = TILE * 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return [x, y];
}
