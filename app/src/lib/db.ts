/** Lokal lagring i telefonen (IndexedDB): cache av resor och utkorg med osynkade ändringar. */
import { openDB, type IDBPDatabase } from 'idb';
import type { AuditEntry, Op, Trip } from './types';

let dbp: Promise<IDBPDatabase> | null = null;

export function db() {
  if (!dbp) {
    dbp = openDB('korjournal', 2, {
      upgrade(d, oldVersion) {
        if (oldVersion < 1) {
          const trips = d.createObjectStore('trips', { keyPath: 'id' });
          trips.createIndex('start_ts', 'start_ts');
          d.createObjectStore('outbox', { keyPath: 'op_id' }).createIndex('created', 'created');
          d.createObjectStore('kv');
        }
        if (oldVersion < 2) {
          // Ändringsloggen lokalt (för historik och rapporter offline). Synkmarkören nollställs
          // så att nästa synk hämtar allt.
          d.createObjectStore('audit', { keyPath: 'id' });
        }
      },
    });
    // Be webbläsaren att inte rensa lagringen automatiskt.
    navigator.storage?.persist?.().catch(() => undefined);
  }
  return dbp;
}

export async function putTrips(trips: Trip[]) {
  const d = await db();
  const tx = d.transaction('trips', 'readwrite');
  for (const t of trips) {
    // Delresor i sammanslagna resor sparas också (med merged_into) – de visas igen om resan delas upp utan kontakt.
    const old = await tx.store.get(t.id) as Trip | undefined;
    // Behåll rutt från detaljhämtning om listan saknar den (men inte om resan slagits ihop/delats upp).
    const keep = old?.route && !t.route && (old.parts?.length ?? 0) === (t.parts?.length ?? 0);
    await tx.store.put(keep ? { ...t, route: old!.route, gaps: old!.gaps, odometer_estimate: t.odometer_estimate ?? old!.odometer_estimate } : t);
  }
  await tx.done;
}

export async function deleteTrips(ids: number[]) {
  if (!ids.length) return;
  const d = await db();
  const tx = d.transaction('trips', 'readwrite');
  for (const id of ids) await tx.store.delete(id);
  await tx.done;
}

export async function getTrip(id: number): Promise<Trip | undefined> {
  return (await db()).get('trips', id);
}

export async function tripsBetween(startIso: string, endIso: string): Promise<Trip[]> {
  const d = await db();
  const all = await d.getAllFromIndex('trips', 'start_ts', IDBKeyRange.bound(startIso, endIso, false, true));
  return (all as Trip[]).sort((a, b) => b.start_ts.localeCompare(a.start_ts));
}

export async function allTrips(): Promise<Trip[]> {
  return ((await (await db()).getAll('trips')) as Trip[]).sort((a, b) => b.start_ts.localeCompare(a.start_ts));
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  return (await db()).get('kv', key);
}
export async function kvSet(key: string, value: any) {
  await (await db()).put('kv', value, key);
}

export async function putAudit(rows: AuditEntry[]) {
  if (!rows.length) return;
  const tx = (await db()).transaction('audit', 'readwrite');
  for (const r of rows) await tx.store.put(r);
  await tx.done;
}
export async function clearAudit() {
  await (await db()).clear('audit');
}

export async function allAudit(): Promise<AuditEntry[]> {
  return (await (await db()).getAll('audit')) as AuditEntry[];
}

export async function outboxAll(): Promise<Op[]> {
  return (await (await db()).getAllFromIndex('outbox', 'created')) as Op[];
}
export async function outboxPut(op: Op) {
  await (await db()).put('outbox', op);
}
export async function outboxDelete(id: string) {
  await (await db()).delete('outbox', id);
}
