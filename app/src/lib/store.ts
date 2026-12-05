/** Appens tillstånd, synkronisering och utkorg.
 *
 * Alla ändringar sparas först lokalt i utkorgen (IndexedDB) och visas direkt.
 * De skickas till servern när den går att nå. Varje ändring har ett unikt op_id så att
 * en ändring som skickats två gånger (t.ex. vid avbrott mitt i svaret) bara verkställs en gång.
 */
import { signal, computed } from '@preact/signals';
import { api, ApiError, clientId, getToken, NetworkError, uuid } from './api';
import { isNative, Net } from './native';
import { allAudit, allTrips, clearAudit, deleteTrips, kvGet, kvSet, outboxAll, outboxDelete, outboxPut, putAudit, putTrips } from './db';
import type { AuditEntry, OdometerReading, Op, OpKind, Place, Status, Suggestion, Trip, TripEditable, Vehicle } from './types';
import { Beacon } from './beacon';

export const online = signal<boolean | null>(null);      // kontakt med servern
export const loggedIn = signal<boolean>(!!getToken());
export const outbox = signal<Op[]>([]);
/** Lokal kopia av resorna från servern (inkl. delresor i sammanslagna resor, med merged_into). */
export const rawTrips = signal<Trip[]>([]);
/** Resorna som appen visar: sammanslagningar och uppdelningar i utkorgen syns direkt, även utan kontakt. */
export const trips = computed(() => applyPendingMerges(rawTrips.value, outbox.value));
export const status = signal<Status | null>(null);
export const lastSync = signal<string | null>(null);
export const syncing = signal(false);
/** Uppgifter Skatteverket vill ha för en tjänsteresa som saknas (ärende och kund/företag). Tom lista = komplett. */
export function missingInfo(t: Pick<Trip, 'status' | 'classification' | 'purpose' | 'customer'>): ('syfte' | 'kund')[] {
  if (t.status !== 'closed' || t.classification !== 'business') return [];
  const out: ('syfte' | 'kund')[] = [];
  if (!t.purpose?.trim()) out.push('syfte');
  if (!t.customer?.trim() && customerRequired(t.purpose)) out.push('kund');
  return out;
}
/** Text för det som saknas, t.ex. "Saknar syfte och kund". */
export const missingText = (m: string[]) => m.length ? `Saknar ${m.join(' och ')}` : '';
/** Resan behöver göras klar: oklassad, eller tjänsteresa som saknar syfte/kund. */
export const needsWork = (t: Trip) => t.status === 'closed' && (t.classification === 'unclassified' || missingInfo(t).length > 0);
export const pendingCount = computed(() => outbox.value.filter((o) => o.state === 'pending').length);
export const problemOps = computed(() => outbox.value.filter((o) => o.state !== 'pending'));
/** Första månaden med data (resa eller daterad mätaravläsning) – periodväljarna backar inte längre än så.
 *  `null` = ingen data alls (då går det bara att se innevarande period). */
export const firstData = computed<{ year: number; month: number } | null>(() => {
  let best: number | null = null;   // year * 12 + (month - 1)
  const take = (d: Date) => { if (isNaN(+d)) return; const v = d.getFullYear() * 12 + d.getMonth(); if (best == null || v < best) best = v; };
  for (const t of trips.value) take(new Date(t.start_ts));
  for (const r of odometerReadings.value) if (r.kind === 'other' && r.reading_date) take(new Date(r.reading_date));
  return best == null ? null : { year: Math.floor(best / 12), month: (best % 12) + 1 };
});
/** Ligger perioden (år, eller år+månad) vid eller före första datan? Då ska "Föregående" vara avstängd.
 *  För hela år räknas även årets mätarställningar (början/slut) som data. */
export function atFirst(year: number, month: number | null): boolean {
  const f = firstData.value, now = new Date();
  const first = f ?? { year: now.getFullYear(), month: now.getMonth() + 1 };
  if (month == null) {
    const firstYear = Math.min(first.year, ...odometerReadings.value.map((r) => r.year));
    return year <= firstYear;
  }
  return year * 12 + month <= first.year * 12 + first.month;
}
// Lokal kopia av övriga data – gör att appen fungerar utan kontakt med servern.
export const audit = signal<AuditEntry[]>([]);
export const odometerReadings = signal<OdometerReading[]>([]);
export const vehicle = signal<Vehicle | null>(null);
export const places = signal<Place[]>([]);
/** Förslag på klassificering för oklassade resor (trip-id → förslag), alltid kompletta från servern. */
export const suggestions = signal<Record<string, Suggestion>>({});

export async function loadLocal() {
  outbox.value = await outboxAll();
  rawTrips.value = await allTrips();
  lastSync.value = (await kvGet<string>('lastSync')) ?? null;
  audit.value = await allAudit();
  odometerReadings.value = (await kvGet<OdometerReading[]>('odometer:all')) ?? [];
  vehicle.value = (await kvGet<Vehicle>('vehicle')) ?? null;
  places.value = (await kvGet<Place[]>('places')) ?? [];
  suggestions.value = (await kvGet<Record<string, Suggestion>>('suggestions')) ?? {};
}

interface SyncResponse {
  cursor: string; full: boolean; trips: Trip[]; audit: AuditEntry[]; audit_cursor: number;
  odometer: OdometerReading[]; vehicle: Vehicle; places: Place[];
  /** Alla resor på servern (från 1.1.33). */
  trip_ids?: number[];
  /** Förslag för alla oklassade resor (från 1.1.34). */
  suggestions?: Record<string, Suggestion>;
}

// Markörerna heter ":server" sedan tiden då appen även kunde synka med en bilenhet.
const CURSOR_KEY = 'syncCursor:server';
const AUDIT_KEY = 'auditCursor:server';

/** Hämtar ändringar sedan förra synken (första gången: allt, alla år). */
async function pullChanges(): Promise<SyncResponse> {
  const since = await kvGet<string>(CURSOR_KEY);
  const auditAfter = (await kvGet<number>(AUDIT_KEY)) ?? 0;
  const q = new URLSearchParams();
  if (since) q.set('since', since);
  q.set('audit_after', String(auditAfter));
  const res = await api<SyncResponse>(`sync?${q}`, { timeout: since ? 30000 : 120000 });
  await ingest(res);
  return res;
}

async function ingest(res: SyncResponse) {
  await mergeTrips(res.trips);
  if (res.trip_ids) {
    // Telefonens kopia ska spegla servern: glöm resor som inte finns där (t.ex. en resa som bara
    // den tidigare bilenheten kände till och som aldrig avslutades).
    const keep = new Set(res.trip_ids);
    const gone = rawTrips.value.filter((t) => !keep.has(t.id)).map((t) => t.id);
    if (gone.length) {
      await deleteTrips(gone);
      rawTrips.value = rawTrips.value.filter((t) => keep.has(t.id));
    }
  }
  await putAudit(res.audit);
  if (res.audit.length) {
    const known = new Set(audit.value.map((a) => a.id));
    audit.value = [...audit.value, ...res.audit.filter((a) => !known.has(a.id))];
  }
  await kvSet('odometer:all', res.odometer);
  await kvSet('vehicle', res.vehicle);
  await kvSet('places', res.places);
  if (res.suggestions) {
    await kvSet('suggestions', res.suggestions);
    suggestions.value = res.suggestions;
  }
  odometerReadings.value = res.odometer;
  vehicle.value = res.vehicle;
  places.value = res.places;
  const cur = await kvGet<string>(CURSOR_KEY);
  if (!cur || res.cursor > cur) await kvSet(CURSOR_KEY, res.cursor);
  const ac = (await kvGet<number>(AUDIT_KEY)) ?? 0;
  if (res.audit_cursor > ac) await kvSet(AUDIT_KEY, res.audit_cursor);
}

/** Android-appen: öppna sidan som en notis pekar på. */
export async function openLaunchRoute() {
  if (!isNative) return;
  const { route } = await Net.takeLaunchRoute().catch(() => ({ route: null }));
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
  return outbox.value.some((o) => o.trip_id === tripId && (o.kind === 'trip_patch' || o.kind === 'merge' || o.kind === 'unmerge'));
}

// ------------------------------------------------------------------ sammanslagning i telefonen
/** Längsta stopp som går att slå ihop (samma gräns som på servern). */
export const MERGE_MAX_STOP_S = 2 * 3600;
const secsBetween = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / 1000;

/** Nästa synliga resa efter `trip`, om stoppet var kort nog att slå ihop. */
export function nextMergeable(trip: Trip, list: Trip[]): Trip | null {
  if (trip.status !== 'closed' || !trip.end_ts || trip.merged_into) return null;
  let best: Trip | null = null;
  for (const t of list) {
    if (t.id === trip.id || t.merged_into || t.start_ts <= trip.start_ts) continue;
    if (!best || t.start_ts < best.start_ts) best = t;
  }
  if (!best || best.status !== 'closed' || best.start_ts < trip.end_ts) return null;
  return secsBetween(trip.end_ts, best.start_ts) <= MERGE_MAX_STOP_S ? best : null;
}

/** Samma beräkning som servern gör (Journal._combine), för en sammanslagning som väntar på synk. */
function combineLocal(a: Trip, b: Trip): Trip {
  const aParts = a.parts ?? [{ id: a.id, start_ts: a.start_ts, end_ts: a.end_ts!, distance_km: a.gps_distance_km }];
  const bParts = b.parts ?? [{ id: b.id, start_ts: b.start_ts, end_ts: b.end_ts!, distance_km: b.gps_distance_km }];
  const gps = a.gps_distance_km + b.gps_distance_km;
  const dur = (a.duration_s ?? 0) + (b.duration_s ?? 0);
  const stop = { start_ts: a.end_ts!, end_ts: b.start_ts, lat: a.end.lat!, lon: a.end.lon!, address: a.end_address, place: a.end_place };
  return {
    ...a,
    end_ts: b.end_ts, end: b.end, end_address: b.end_address, end_address_auto: b.end_address_auto,
    end_address_source: b.end_address_source, end_place: b.end_place, end_address_manual: b.end_address_manual,
    odometer_end: b.odometer_end, walk_m: b.walk_m,
    gps_distance_km: gps, gap_distance_km: a.gap_distance_km + b.gap_distance_km,
    distance_km: a.distance_km_override ?? gps, duration_s: dur, moving_s: (a.moving_s ?? 0) + (b.moving_s ?? 0),
    avg_speed_kmh: dur ? Math.round((gps / (dur / 3600)) * 10) / 10 : 0, max_speed_kmh: Math.max(a.max_speed_kmh, b.max_speed_kmh),
    parts: [...aParts, ...bParts], stops: [...(a.stops ?? []), stop, ...(b.stops ?? [])],
    route: a.route && b.route ? [...a.route, ...b.route] : null,
    route_preview: [...(a.route_preview ?? []), ...(b.route_preview ?? [])],
    gaps: [...(a.gaps ?? []), ...(b.gaps ?? [])],
    toll_sek: (a.toll_sek ?? 0) + (b.toll_sek ?? 0),
    tolls: a.tolls && b.tolls ? [...a.tolls, ...b.tolls] : null,
  };
}

/** Huvudresan som den såg ut före sammanslagningen (för en uppdelning som väntar på synk). */
function splitLocal(a: Trip): Trip {
  const first = a.parts?.[0];
  const stop = a.stops?.[0];
  if (!first || !stop) return a;
  return {
    ...a, end_ts: first.end_ts, end: { lat: stop.lat, lon: stop.lon }, end_address: stop.address, end_place: stop.place,
    end_address_auto: stop.address, end_address_manual: null, odometer_end: null, walk_m: null,
    gps_distance_km: first.distance_km, distance_km: a.distance_km_override ?? first.distance_km,
    duration_s: secsBetween(first.start_ts, first.end_ts), parts: null, stops: null, route: null,
    route_preview: a.route_preview, gaps: null, tolls: null,
  };
}

export function applyPendingMerges(list: Trip[], ops: Op[]): Trip[] {
  const active = ops.filter((o) => (o.kind === 'merge' || o.kind === 'unmerge') && o.state !== 'failed');
  if (!active.length) return list.filter((t) => !t.merged_into);
  let view = list.filter((t) => !t.merged_into);
  for (const op of active) {
    const a = view.find((t) => t.id === op.trip_id);
    if (op.kind === 'merge') {
      const b = a && nextMergeable(a, view);
      if (!a || !b) continue;
      view = view.filter((t) => t.id !== b.id).map((t) => (t.id === a.id ? combineLocal(a, b) : t));
    } else {
      const primary = a ?? view.find((t) => t.parts?.some((p) => p.id === op.trip_id));
      if (!primary?.parts) continue;
      const ids = new Set(primary.parts.map((p) => p.id).filter((id) => id !== primary.id));
      const restored = list.filter((t) => ids.has(t.id)).map((t) => ({ ...t, merged_into: null }));
      view = [...view.map((t) => (t.id === primary.id ? splitLocal(primary) : t)), ...restored];
    }
  }
  return view.sort((x, y) => y.start_ts.localeCompare(x.start_ts));
}

async function enqueue(kind: OpKind, payload: Record<string, any>, extra: Partial<Op> = {}) {
  const op: Op = { op_id: uuid(), kind, created: new Date().toISOString(), payload, state: 'pending', attempts: 0, ...extra };
  await outboxPut(op);
  outbox.value = [...outbox.value, op];
  void sync();
  return op;
}

export function saveTrip(t: Trip, changes: Partial<TripEditable>, reason?: string) {
  // Resan är klassad: notisen om den i telefonen behövs inte längre.
  if (isNative && changes.classification && changes.classification !== 'unclassified') {
    Beacon.dismissTrip({ id: t.id }).catch(() => undefined);
  }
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
/** Fordonet från den lokala kopian, med ändringar som väntar på synk. */
export const vehicleNow = computed<Vehicle | null>(() => {
  let v = vehicle.value;
  for (const op of outbox.value) if (op.kind === 'vehicle' && op.state !== 'failed') v = { ...(v ?? {} as Vehicle), ...op.payload.changes };
  return v;
});
/** Förvalda ärenden (Mer → Förvalda ärenden), i vald ordning. */
/** Förvalt ärende. `customer` fylls i som Kund / företag när ärendet väljs; OWN_COMPANY = företagsnamnet under Fordon och förare. */
export interface Preset { name: string; description: string; customer: string; notes: string;
  /** Kund / företag krävs inte för resor med det här ärendet (t.ex. resa till kontoret eller hem). */
  optional: boolean }
export const OWN_COMPANY = '@företag';
const clean = (s: string) => s.replace(/[\t\n\r]+/g, ' ').trim();
/** Ärenden där kund inte krävs om inget annat är valt (gäller rader sparade innan valet fanns).
 *  Samma lista finns i servern (korjournal/reports/model.py). */
export const NO_CUSTOMER_PURPOSES = ['Tillfälligt boende', 'Återresa till bostaden', 'Återresa efter tjänsteresa', 'Resa till kontoret', 'Kontorsarbete'];
const defaultOptional = (name: string) => NO_CUSTOMER_PURPOSES.some((n) => n.toLowerCase() === name.trim().toLowerCase());
// Sparas som en rad per ärende: "Namn<TAB>Beskrivning<TAB>Kund<TAB>Anteckning<TAB>kund|valfri" (äldre rader har färre kolumner).
export const presetPurposes = computed<Preset[]>(() => (vehicleNow.value?.purposes ?? '').split('\n')
  .map((line) => {
    const [name = '', description = '', customer = '', notes = '', req = ''] = line.split('\t').map((s) => s.trim());
    return { name, description, customer, notes, optional: req ? req === 'valfri' : defaultOptional(name) };
  })
  .filter((p) => p.name));
export const savePurposes = (list: Preset[]) => saveVehicle({
  purposes: list.length ? list.map((p) => [clean(p.name), clean(p.description), clean(p.customer), clean(p.notes), p.optional ? 'valfri' : 'kund'].join('\t')).join('\n') : null,
});
/** Krävs Kund / företag för en tjänsteresa med det här syftet? Nej för förvalda ärenden markerade "krävs inte". */
export function customerRequired(purpose: string | null | undefined) {
  const p = (purpose ?? '').trim().toLowerCase();
  if (!p) return true;
  const preset = presetPurposes.value.find((x) => x.name.toLowerCase() === p);
  return preset ? !preset.optional : !defaultOptional(p);
}
/** Ett nytt ärende med standardinställningar (kund krävs inte för t.ex. Resa till kontoret). */
export const newPreset = (name: string): Preset => {
  const d = DEFAULT_PURPOSES.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
  return d ? { ...d, name: name.trim() } : { name: name.trim(), description: '', customer: '', notes: '', optional: defaultOptional(name) };
};
/** Kunden ett förvalt ärende ska fylla i ('' = ingen, eller eget företag saknar namn). */
export const resolveCustomer = (p: Preset) => (p.customer === OWN_COMPANY ? (vehicleNow.value?.company ?? '').trim() : p.customer);
export const DEFAULT_PURPOSES: Preset[] = [
  { name: 'Installation', description: 'Installation och driftsättning hos kund', customer: '', notes: '', optional: false },
  { name: 'Service / felsökning', description: 'Service, reparation och teknisk support', customer: '', notes: '', optional: false },
  { name: 'Kundbesök / arbetsmöte', description: 'Möten och uppföljningar', customer: '', notes: '', optional: false },
  { name: 'Kontorsarbete', description: 'Administration, planering och dokumentation', customer: OWN_COMPANY, notes: '', optional: true },
  { name: 'Materialhantering', description: 'Hämta eller lämna material och utrustning', customer: OWN_COMPANY, notes: '', optional: false },
  { name: 'Utbildning', description: 'Kurser och utbildningar', customer: OWN_COMPANY, notes: '', optional: false },
  { name: 'Tjänsteresa / övrigt', description: 'Övriga arbetsrelaterade resor', customer: '', notes: '', optional: false },
  { name: 'Resa till kontoret', description: 'Resa mellan uppdrag och det egna kontoret', customer: '', notes: '', optional: true },
  { name: 'Återresa efter tjänsteresa', description: 'Tillbaka efter avslutat uppdrag', customer: '', notes: '', optional: true },
  { name: 'Återresa till bostaden', description: 'Hemresa efter tjänsteresa', customer: '', notes: '', optional: true },
  { name: 'Tillfälligt boende', description: 'Resa till eller från hotell vid uppdrag på annan ort', customer: OWN_COMPANY, notes: '', optional: true },
];
export const savePlace = (data: Record<string, any>, id?: number, applyToPast = false) =>
  enqueue('place', { data, id, apply_to_past: applyToPast });
/** Slå ihop resan med nästa (snabbt stopp) / dela upp igen. Görs på servern vid synk. */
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
        await mergeTrips([res.trip, ...parts.map((p: { id: number }) => ({ ...rawTrips.value.find((t) => t.id === p.id)!, id: p.id, merged_into: res.trip.id }))]);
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
  const map = new Map(rawTrips.value.map((t) => [t.id, t]));
  for (const t of list) {
    const old = map.get(t.id);
    const keep = (old?.parts?.length ?? 0) === (t.parts?.length ?? 0);
    map.set(t.id, { ...old, ...t, route: t.route ?? (keep ? old?.route : undefined), gaps: t.gaps ?? (keep ? old?.gaps : undefined),
      tolls: t.tolls ?? (keep && old?.toll_sek === t.toll_sek ? old?.tolls : undefined) });
  }
  rawTrips.value = [...map.values()].sort((a, b) => b.start_ts.localeCompare(a.start_ts));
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

/** Efter inloggning eller import: hämta allt på nytt från servern. */
export async function resetServerSync() {
  await kvSet(CURSOR_KEY, null);
  await kvSet(AUDIT_KEY, 0);
  await clearAudit();
  audit.value = [];
  void sync(true);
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

// ------------------------------------------------------------------ rutter för kartvyn
export interface MapRoute { route: [number, number][]; gaps: [number, number, number, number][] }
/** Detaljerade rutter (hämtade från servern och sparade i telefonen), nyckel `routes:<id>:<antal delar>`. */
export const routeCache = signal<Record<string, MapRoute>>({});
export const routeKey = (t: Trip) => `routes:${t.id}:${t.parts?.length ?? 1}`;

/** Läser sparade rutter för resorna och hämtar saknade från servern när det finns kontakt. */
export async function loadRoutes(list: Trip[], startIso: string, endIso: string) {
  const known = routeCache.value;
  const loaded: Record<string, MapRoute> = {};
  await Promise.all(list.filter((t) => !known[routeKey(t)]).map(async (t) => {
    const v = await kvGet<MapRoute>(routeKey(t));
    if (v) loaded[routeKey(t)] = v;
  }));
  if (Object.keys(loaded).length) routeCache.value = { ...routeCache.value, ...loaded };
  // Avslutade resors rutter ändras inte – hämta bara det som saknas (och pågående resor).
  const missing = list.filter((t) => !routeCache.value[routeKey(t)] || t.status === 'open');
  if (!missing.length || online.value === false) return;
  try {
    const res = await api<({ id: number; parts: number } & MapRoute)[]>(
      `routes?start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}`, { timeout: 30000 });
    const add: Record<string, MapRoute> = {};
    for (const r of res) {
      const k = `routes:${r.id}:${r.parts}`;
      add[k] = { route: r.route, gaps: r.gaps };
      void kvSet(k, add[k]);
    }
    routeCache.value = { ...routeCache.value, ...add };
  } catch {
    // Ingen kontakt: kartan använder resornas förhandsrutter.
  }
}

/** Startar periodisk synk och synk när appen blir synlig/nätet ändras. */
let loopStarted = false;
export function startSyncLoop() {
  if (loopStarted) { void sync(true); return; }
  loopStarted = true;
  // Android: beacon-loggningen får serverns adress och inloggning.
  void import('./beacon').then((b) => b.pushBeaconServer());
  void loadLocal().then(() => { void openLaunchRoute(); return sync(true); });
  setInterval(() => { if (document.visibilityState === 'visible') void sync(); }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { void openLaunchRoute(); void sync(); }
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

/** Förslaget för en oklassad, avslutad resa (eller null). */
export function suggestionFor(t: Trip): Suggestion | null {
  if (t.status !== 'closed' || t.classification !== 'unclassified') return null;
  return suggestions.value[String(t.id)] ?? t.suggestion ?? null;
}

/** Ändringarna som ett godkänt förslag ger: klassificering, och kund/ärende/adress där de saknas. */
export function suggestionChanges(t: Trip, s: Suggestion): Partial<TripEditable> {
  const ch: Partial<TripEditable> = { classification: s.classification };
  if (s.classification === 'business') {
    if (s.purpose && !t.purpose) ch.purpose = s.purpose;
    if (s.customer && !t.customer) ch.customer = s.customer;
    if (s.visit_address && !t.visit_address) ch.visit_address = s.visit_address;
  }
  return ch;
}

/** Godkänn förslaget med ett tryck (kan ångras). */
export async function acceptSuggestion(t: Trip, s: Suggestion) {
  const op = await saveTrip(t, suggestionChanges(t, s));
  const label = s.classification === 'private' ? 'Privatresa' : 'Tjänsteresa' + (s.customer ? ` · ${s.customer}` : '');
  showToast(online.value ? `Sparad: ${label}` : `${label} – synkas vid kontakt med servern`, {
    tone: 'ok',
    action: { label: 'Ångra', run: () => void undoOp(op, t) },
  });
  return op;
}

/** Snabbklassificering från listan, med möjlighet att ångra. */
export async function quickClassify(t: Trip, c: 'business' | 'private') {
  const op = await saveTrip(t, { classification: c });
  const label = c === 'private' ? 'Privatresa' : 'Tjänsteresa';
  showToast(online.value ? `Sparad som ${label.toLowerCase()}` : `${label} – synkas vid kontakt med servern`, {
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
