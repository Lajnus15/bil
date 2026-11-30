/** Appens tillstånd, synkronisering och utkorg.
 *
 * Alla ändringar sparas först lokalt i utkorgen (IndexedDB) och visas direkt.
 * De skickas till Pi:n när den går att nå. Varje ändring har ett unikt op_id så att
 * en ändring som skickats två gånger (t.ex. vid avbrott mitt i svaret) bara verkställs en gång.
 */
import { signal, computed } from '@preact/signals';
import { api, ApiError, clientId, getToken, NetworkError, uuid } from './api';
import { isNative, learnNetwork, Pi } from './native';
import { allAudit, allTrips, kvGet, kvSet, outboxAll, outboxDelete, outboxPut, putAudit, putTrips } from './db';
import type { AuditEntry, OdometerReading, Op, OpKind, Place, Status, Trip, TripEditable, Vehicle } from './types';

export const online = signal<boolean | null>(null);      // kontakt med Pi:n
export const loggedIn = signal<boolean>(!!getToken());
export const outbox = signal<Op[]>([]);
export const trips = signal<Trip[]>([]);
export const status = signal<Status | null>(null);
export const lastSync = signal<string | null>(null);
export const syncing = signal(false);
export const pendingCount = computed(() => outbox.value.filter((o) => o.state === 'pending').length);
export const problemOps = computed(() => outbox.value.filter((o) => o.state !== 'pending'));
// Lokal kopia av övriga data – gör att appen fungerar helt utan Pi:n.
export const audit = signal<AuditEntry[]>([]);
export const odometerReadings = signal<OdometerReading[]>([]);
export const vehicle = signal<Vehicle | null>(null);
export const places = signal<Place[]>([]);

export async function loadLocal() {
  outbox.value = await outboxAll();
  trips.value = await allTrips();
  lastSync.value = (await kvGet<string>('lastSync')) ?? null;
  audit.value = await allAudit();
  odometerReadings.value = (await kvGet<OdometerReading[]>('odometer:all')) ?? [];
  vehicle.value = (await kvGet<Vehicle>('vehicle')) ?? null;
  places.value = (await kvGet<Place[]>('places')) ?? [];
}

interface SyncResponse {
  cursor: string; full: boolean; trips: Trip[]; audit: AuditEntry[]; audit_cursor: number;
  odometer: OdometerReading[]; vehicle: Vehicle; places: Place[];
}

/** Hämtar ändringar sedan förra synken (första gången: allt, alla år). */
async function pullChanges() {
  const since = await kvGet<string>('syncCursor');
  const auditAfter = (await kvGet<number>('auditCursor')) ?? 0;
  const q = new URLSearchParams();
  if (since) q.set('since', since);
  q.set('audit_after', String(auditAfter));
  // Via Bluetooth tar första synken (alla år) längre tid.
  const res = await api<SyncResponse>(`sync?${q}`, { timeout: since ? 30000 : 120000 });
  await ingest(res);
  return res;
}

/** Lägger in ett synksvar lokalt (från appens egen synk eller bakgrundssynkens inkorg). */
async function ingest(res: SyncResponse) {
  await mergeTrips(res.trips);
  await putAudit(res.audit);
  if (res.audit.length) {
    const known = new Set(audit.value.map((a) => a.id));
    audit.value = [...audit.value, ...res.audit.filter((a) => !known.has(a.id))];
  }
  await kvSet('odometer:all', res.odometer);
  await kvSet('vehicle', res.vehicle);
  await kvSet('places', res.places);
  odometerReadings.value = res.odometer;
  vehicle.value = res.vehicle;
  places.value = res.places;
  // Markörerna flyttas bara framåt (inkorgen kan vara äldre än appens senaste synk).
  const cur = await kvGet<string>('syncCursor');
  if (!cur || res.cursor > cur) await kvSet('syncCursor', res.cursor);
  const ac = (await kvGet<number>('auditCursor')) ?? 0;
  if (res.audit_cursor > ac) await kvSet('auditCursor', res.audit_cursor);
  if (isNative) {
    await Pi.setCursors({ since: await kvGet<string>('syncCursor'), auditAfter: (await kvGet<number>('auditCursor')) ?? 0 })
      .catch(() => undefined);
  }
}

/** Android-appen: tar emot det bakgrundssynken (Bluetooth) hämtat medan appen var stängd. */
export async function ingestInbox() {
  if (!isNative) return 0;
  const { items } = await Pi.takeInbox().catch(() => ({ items: [] as string[] }));
  for (const raw of items) {
    try { await ingest(JSON.parse(raw) as SyncResponse); } catch (e) { console.warn('inkorg', e); }
  }
  if (items.length) lastSync.value = (await kvGet<string>('lastSync')) ?? lastSync.value;
  return items.length;
}

/** Android-appen: öppna sidan som en notis pekar på. */
export async function openLaunchRoute() {
  if (!isNative) return;
  const { route } = await Pi.takeLaunchRoute().catch(() => ({ route: null }));
  if (route) location.hash = route;
}

/** Resa med väntande lokala ändringar applicerade (det användaren ska se). */
export function withPending(t: Trip, ops: Op[] = outbox.value): Trip {
  let out = t;
  for (const op of ops) {
    if (op.kind === 'trip_patch' && op.trip_id === t.id && op.state !== 'failed') {
      out = { ...out, ...op.payload.changes };
      const ch = op.payload.changes;
      if ('start_address' in ch) { out.start_address_manual = ch.start_address; out.start_address = ch.start_address || t.start_address_auto; }
      if ('end_address' in ch) { out.end_address_manual = ch.end_address; out.end_address = ch.end_address || t.end_address_auto; }
      if ('distance_km_override' in ch) out.distance_km = ch.distance_km_override ?? t.gps_distance_km;
    }
  }
  return out;
}

export function hasPending(tripId: number) {
  return outbox.value.some((o) => o.trip_id === tripId && o.kind === 'trip_patch');
}

async function enqueue(kind: OpKind, payload: Record<string, any>, extra: Partial<Op> = {}) {
  const op: Op = { op_id: uuid(), kind, created: new Date().toISOString(), payload, state: 'pending', attempts: 0, ...extra };
  await outboxPut(op);
  outbox.value = [...outbox.value, op];
  void sync();
  return op;
}

export function saveTrip(t: Trip, changes: Partial<TripEditable>, reason?: string) {
  // Basrevision = senaste kända serverversion; servern slår ihop ändringar i olika fält.
  return enqueue('trip_patch', { changes, reason: reason || null }, { trip_id: t.id, base_revision: t.revision });
}
export const saveOdometer = (p: Record<string, any>) => enqueue('odometer', p);

/** Tar bort en avläsning. En som ännu inte synkats plockas bara ur utkorgen. Går att ångra. */
export async function deleteOdometer(r: OdometerReading) {
  const restore = { year: r.year, kind: r.kind, value_km: r.value_km, reading_date: r.reading_date, note: r.note };
  let op: Op | null = null;
  if (r.id < 0) {
    const pending = outbox.value.find((o) => o.op_id === r.op_id);
    if (pending) await discardOp(pending);
  } else {
    op = await enqueue('odometer', { delete: true, id: r.id, year: r.year, kind: r.kind });
  }
  showToast('Avläsningen borttagen', {
    tone: 'info',
    action: {
      label: 'Ångra',
      run: async () => {
        const still = op && outbox.value.find((o) => o.op_id === op!.op_id && o.state === 'pending');
        if (still) await discardOp(still); else await saveOdometer(restore);
      },
    },
  });
}
export const saveVehicle = (changes: Record<string, any>) => enqueue('vehicle', { changes });
export const savePlace = (data: Record<string, any>, id?: number, applyToPast = false) =>
  enqueue('place', { data, id, apply_to_past: applyToPast });
/** Slå ihop resan med nästa (snabbt stopp) / dela upp igen. Görs på bilenheten vid synk. */
export const mergeWithNext = (tripId: number) => enqueue('merge', {}, { trip_id: tripId });
export const unmergeTrip = (tripId: number) => enqueue('unmerge', {}, { trip_id: tripId });
export const saveGeocode = (tripId: number, which: 'start' | 'end', address: string) =>
  enqueue('geocode', { which, address, source: 'nominatim' }, { trip_id: tripId });

export async function discardOp(op: Op) {
  await outboxDelete(op.op_id);
  outbox.value = outbox.value.filter((o) => o.op_id !== op.op_id);
}

/** Skicka en konfliktande ändring igen och skriv över serverns värde. */
export async function forceOp(op: Op) {
  const next: Op = { ...op, state: 'pending', error: undefined, conflict: undefined, payload: { ...op.payload, force: true } };
  await outboxPut(next);
  outbox.value = outbox.value.map((o) => (o.op_id === op.op_id ? next : o));
  void sync();
}

async function send(op: Op): Promise<any> {
  const cid = clientId();
  switch (op.kind) {
    case 'trip_patch':
      return api(`trips/${op.trip_id}`, {
        method: 'PATCH',
        json: { changes: op.payload.changes, base_revision: op.base_revision, op_id: op.op_id,
          reason: op.payload.reason, client_id: cid, force: !!op.payload.force },
      });
    case 'odometer':
      if (op.payload.delete) return api(`odometer/${op.payload.id}/delete`, { method: 'POST', json: { op_id: op.op_id, client_id: cid } });
      return op.payload.id
        ? api(`odometer/${op.payload.id}`, { method: 'PUT', json: { ...op.payload, op_id: op.op_id, client_id: cid } })
        : api('odometer', { method: 'POST', json: { ...op.payload, op_id: op.op_id, client_id: cid } });
    case 'vehicle':
      return api('vehicle', { method: 'PUT', json: { changes: op.payload.changes, op_id: op.op_id, client_id: cid } });
    case 'place':
      return op.payload.id
        ? api(`places/${op.payload.id}`, { method: 'PUT', json: { data: op.payload.data, op_id: op.op_id, client_id: cid, apply_to_past: !!op.payload.apply_to_past } })
        : api('places', { method: 'POST', json: { data: op.payload.data, op_id: op.op_id, client_id: cid, apply_to_past: !!op.payload.apply_to_past } });
    case 'geocode':
      return api(`trips/${op.trip_id}/geocode`, { method: 'PUT', json: op.payload });
    case 'merge':
      return api(`trips/${op.trip_id}/merge-next`, { method: 'POST', json: { op_id: op.op_id, client_id: cid } });
    case 'unmerge':
      return api(`trips/${op.trip_id}/unmerge`, { method: 'POST', json: { op_id: op.op_id, client_id: cid } });
  }
}

async function updateOp(op: Op) {
  await outboxPut(op);
  outbox.value = outbox.value.map((o) => (o.op_id === op.op_id ? op : o));
}

/** Skicka utkorgen i ordning. Avbryts vid nätverksfel (försöker igen senare). */
export async function flushOutbox(): Promise<boolean> {
  const ops = await outboxAll();
  for (const op of ops) {
    if (op.state !== 'pending') continue;
    try {
      const res = await send(op);
      await outboxDelete(op.op_id);
      outbox.value = outbox.value.filter((o) => o.op_id !== op.op_id);
      if (op.kind === 'merge' && res?.trip) {
        // Delarna försvinner ur listan direkt; huvudresan visar dem som stopp.
        const parts = (res.trip.parts ?? []).filter((p: { id: number }) => p.id !== res.trip.id);
        await mergeTrips([res.trip, ...parts.map((p: { id: number }) => ({ ...trips.value.find((t) => t.id === p.id)!, id: p.id, merged_into: res.trip.id }))]);
      }
      if (op.kind === 'unmerge' && res?.trip) await mergeTrips([res.trip, ...(res.restored ?? [])]);
      if (op.kind === 'trip_patch' && res?.trip) {
        await mergeTrips([res.trip]);
        // Efterföljande ändringar av samma resa byggde på samma revision → flytta fram basen.
        for (const later of outbox.value) {
          if (later.kind === 'trip_patch' && later.trip_id === op.trip_id && later.base_revision === op.base_revision) {
            await updateOp({ ...later, base_revision: res.trip.revision });
          }
        }
      }
    } catch (e) {
      if (e instanceof NetworkError) { online.value = false; return false; }
      if (e instanceof ApiError && e.status === 401) { loggedIn.value = false; return false; }
      if (e instanceof ApiError && e.status === 409) {
        await updateOp({ ...op, state: 'conflict', conflict: { fields: e.body.fields, current: e.body.current }, attempts: op.attempts + 1 });
        if (e.body?.current) await mergeTrips([e.body.current]);
      } else if (e instanceof ApiError && e.status >= 500) {
        await updateOp({ ...op, attempts: op.attempts + 1 });
        return false;
      } else {
        await updateOp({ ...op, state: 'failed', error: (e as Error).message, attempts: op.attempts + 1 });
      }
    }
  }
  return true;
}

export async function mergeTrips(list: Trip[]) {
  await putTrips(list);
  const map = new Map(trips.value.map((t) => [t.id, t]));
  for (const t of list) {
    if (t.merged_into) { map.delete(t.id); continue; }
    const old = map.get(t.id);
    const keep = (old?.parts?.length ?? 0) === (t.parts?.length ?? 0);
    map.set(t.id, { ...old, ...t, route: t.route ?? (keep ? old?.route : undefined), gaps: t.gaps ?? (keep ? old?.gaps : undefined) });
  }
  trips.value = [...map.values()].sort((a, b) => b.start_ts.localeCompare(a.start_ts));
}

let syncPromise: Promise<void> | null = null;

/** Full synk: skicka utkorg, hämta resor (aktuellt + föregående år) och status. */
export function sync(full = false): Promise<void> {
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    if (!getToken()) { loggedIn.value = false; return; }
    syncing.value = true;
    try {
      const flushed = await flushOutbox();
      if (!flushed) return;
      void full;
      await pullChanges();
      status.value = await api<Status>('status');
      learnNetwork(status.value.network);
      online.value = true;
      lastSync.value = new Date().toISOString();
      await kvSet('lastSync', lastSync.value);
    } catch (e) {
      if (e instanceof NetworkError) online.value = false;
      else if (e instanceof ApiError && e.status === 401) loggedIn.value = false;
      else console.error(e);
    } finally {
      syncing.value = false;
    }
  })().finally(() => { syncPromise = null; });
  return syncPromise;
}

export async function fetchTripDetail(id: number): Promise<Trip | null> {
  try {
    const t = await api<Trip>(`trips/${id}`);
    await mergeTrips([t]);
    online.value = true;
    return t;
  } catch (e) {
    if (e instanceof NetworkError) online.value = false;
    return null;
  }
}

/** Startar periodisk synk och synk när appen blir synlig/nätet ändras. */
let loopStarted = false;
export function startSyncLoop() {
  if (loopStarted) { void sync(true); return; }
  loopStarted = true;
  void loadLocal().then(ingestInbox).then(() => { void openLaunchRoute(); return sync(true); });
  setInterval(() => { if (document.visibilityState === 'visible') void sync(); }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void ingestInbox().then(() => { void openLaunchRoute(); return sync(); });
  });
  window.addEventListener('online', () => void sync());
  window.addEventListener('offline', () => { online.value = false; });
}

// ---------------------------------------------------------------------------- toast och ångra
export interface ToastMsg { id: number; text: string; tone?: 'ok' | 'info' | 'warn'; action?: { label: string; run: () => void } }
export const toast = signal<ToastMsg | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function showToast(text: string, opts: Omit<ToastMsg, 'id' | 'text'> = {}) {
  clearTimeout(toastTimer);
  toast.value = { id: Date.now(), text, ...opts };
  toastTimer = setTimeout(() => { toast.value = null; }, opts.action ? 5000 : 2600);
}

/** Snabbklassificering från listan, med möjlighet att ångra. */
export async function quickClassify(t: Trip, c: 'business' | 'private') {
  const op = await saveTrip(t, { classification: c });
  const label = c === 'private' ? 'Privatresa' : 'Tjänsteresa';
  showToast(online.value ? `Sparad som ${label.toLowerCase()}` : `${label} – synkas vid kontakt med bilenheten`, {
    tone: 'ok',
    action: { label: 'Ångra', run: () => void undoOp(op, t) },
  });
  return op;
}

async function undoOp(op: Op, original: Trip) {
  const still = (await outboxAll()).find((o) => o.op_id === op.op_id);
  if (still) {
    await discardOp(still);
  } else {
    const current = trips.value.find((x) => x.id === original.id) ?? original;
    await saveTrip(current, { classification: original.classification }, 'ångrad i appen');
  }
  showToast('Ångrat', { tone: 'info' });
}
