/** Rapportmodell byggd lokalt i telefonen (port av server/korjournal/reports/model.py).
 *
 * Innehållet utgår från Skatteverkets rekommendationer för körjournal: registreringsnummer,
 * kalenderår, mätarställning vid årets början och slut, och per resa datum, mätarställning,
 * körsträcka, start- och slutadress, ärende, besökt företag/kontaktperson samt förare.
 */
import { MONTHS, periodBounds } from './format';
import { estimateOdometers, readingFor, tripKm } from './odometer';
import { audit, lastSync, missingInfo, outbox, trips, vehicle, withPending } from './store';
import type { AuditEntry, Classification, PeriodSummary, Trip } from './types';

export const CLASS_LABEL: Record<Classification, string> = { business: 'Tjänst', private: 'Privat', unclassified: 'Ej klassificerad' };
export const FIELD_LABEL: Record<string, string> = {
  classification: 'Klassificering', purpose: 'Syfte', customer: 'Kund/företag', visit_address: 'Besöksadress',
  contact: 'Kontaktperson', notes: 'Anteckningar', driver: 'Förare', start_address: 'Startadress',
  end_address: 'Slutadress', odometer_start: 'Mätarställning start', odometer_end: 'Mätarställning slut',
  distance_km_override: 'Korrigerad sträcka', value_km: 'Mätarställning', reading_date: 'Datum', note: 'Anteckning',
  registration: 'Registreringsnummer', description: 'Fordon', default_driver: 'Standardförare', company: 'Företag', purposes: 'Förvalda ärenden',
  created: 'Skapad', name: 'Namn', active: 'Aktiv', merged_into: 'Ingår i resa', merged_with: 'Sammanslagen med resa',
};
const ENTITY_LABEL: Record<string, string> = { trip: 'Resa', odometer: 'Mätarställning', vehicle: 'Fordon', place: 'Plats' };
const VALUE_LABEL: Record<string, string> = { unclassified: 'Ej klassificerad', business: 'Tjänsteresa', private: 'Privatresa' };

export interface ReportRow {
  trip_id: number; date: string; start_time: string; end_time: string;
  odometer_start: number | null; odometer_end: number | null; odometer_estimated: boolean;
  distance_km: number; gps_distance_km: number; distance_corrected: boolean; toll_sek: number;
  start_address: string; end_address: string; classification: string;
  purpose: string; customer: string; contact: string; visit_address: string; driver: string; notes: string;
}
export interface AuditRow { local_ts: string; entity: string; entity_id: number; field: string; old_value: string; new_value: string; reason: string }
export interface MonthRow extends PeriodSummary { month: number }

export interface Report {
  year: number; month: number | null; period_label: string; file_base: string;
  registration: string; vehicle: string; company: string; generated: string; synced: string | null;
  odometer_year_start: number | null; odometer_year_end: number | null;
  rows: ReportRow[]; summary: PeriodSummary; months: MonthRow[];
  odometer_km: number | null; difference_km: number | null; year_total_km: number;
  audit: AuditRow[]; unclassified_count: number;
  /** Tjänsteresor som saknar syfte/ärende eller kund/företag. */
  incomplete_count: number; open_trips: number; pending_changes: number;
}

const pad = (n: number) => String(n).padStart(2, '0');
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const r1 = (v: number) => Math.round(v * 10) / 10;

function addr(t: Trip, which: 'start' | 'end') {
  const a = which === 'start' ? t.start_address : t.end_address;
  if (a) return a;
  const p = which === 'start' ? t.start : t.end;
  return p.lat != null && p.lon != null ? `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}` : '';
}

export function summarizeTrips(list: Trip[]): PeriodSummary {
  const s: PeriodSummary = { total_km: 0, business_km: 0, private_km: 0, unclassified_km: 0, trips: 0, business_trips: 0, private_trips: 0, unclassified_trips: 0,
    total_toll: 0, business_toll: 0, private_toll: 0, unclassified_toll: 0 };
  for (const t of list) {
    const km = tripKm(t);
    s.total_km += km;
    s[`${t.classification}_km`] += km;
    s.trips += 1;
    s[`${t.classification}_trips`] += 1;
    s.total_toll += t.toll_sek ?? 0;
    s[`${t.classification}_toll`] += t.toll_sek ?? 0;
  }
  for (const k of ['total_km', 'business_km', 'private_km', 'unclassified_km', 'total_toll', 'business_toll', 'private_toll', 'unclassified_toll'] as const) s[k] = r1(s[k]);
  return s;
}

function auditValue(field: string, v: string | null) {
  if (v == null) return '';
  return field === 'classification' ? VALUE_LABEL[v] ?? v : v;
}

export function buildReport(year: number, month: number | null): Report {
  const [s, e] = periodBounds(year, month);
  const inPeriod = trips.value.filter((t) => t.start_ts >= s && t.start_ts < e).map((t) => withPending(t))
    .sort((a, b) => a.start_ts.localeCompare(b.start_ts));
  const closed = inPeriod.filter((t) => t.status === 'closed');
  const est = estimateOdometers(year);
  const rows: ReportRow[] = closed.map((t) => {
    const sd = new Date(t.start_ts), ed = t.end_ts ? new Date(t.end_ts) : null;
    const o = est.get(t.id);
    return {
      trip_id: t.id, date: localDate(sd), start_time: localTime(sd), end_time: ed ? localTime(ed) : '',
      odometer_start: o?.start ?? null, odometer_end: o?.end ?? null,
      odometer_estimated: !!o && o.start != null && (o.start_estimated || o.end_estimated),
      distance_km: r1(tripKm(t)), gps_distance_km: r1(t.gps_distance_km), distance_corrected: t.distance_km_override != null,
      toll_sek: t.toll_sek ?? 0,
      start_address: addr(t, 'start'), end_address: addr(t, 'end'), classification: CLASS_LABEL[t.classification],
      purpose: t.purpose ?? '', customer: t.customer ?? '', contact: t.contact ?? '', visit_address: t.visit_address ?? '',
      driver: t.driver ?? '', notes: t.notes ?? '',
    };
  });

  const [ys, ye] = periodBounds(year);
  const yearTrips = trips.value.filter((t) => t.start_ts >= ys && t.start_ts < ye && t.status === 'closed').map((t) => withPending(t));
  const months: MonthRow[] = month ? [] : Array.from({ length: 12 }, (_, i) => {
    const [ms, me] = periodBounds(year, i + 1);
    return { month: i + 1, ...summarizeTrips(yearTrips.filter((t) => t.start_ts >= ms && t.start_ts < me)) };
  });
  const yearTotal = summarizeTrips(yearTrips).total_km;
  const odoStart = readingFor(year, 'year_start');
  const odoEnd = readingFor(year, 'year_end');
  const odometerKm = odoStart != null && odoEnd != null ? r1(odoEnd - odoStart) : null;

  const tripIds = new Set(inPeriod.map((t) => t.id));
  const auditRows: AuditRow[] = audit.value
    .filter((a: AuditEntry) => (a.entity === 'trip' && tripIds.has(a.entity_id)) ||
      (!month && (a.entity === 'odometer' || a.entity === 'vehicle') && a.ts.slice(0, 4) === String(year)))
    .sort((a, b) => a.id - b.id)
    .map((a) => {
      const d = new Date(a.ts);
      return {
        local_ts: `${localDate(d)} ${localTime(d)}`, entity: ENTITY_LABEL[a.entity] ?? a.entity, entity_id: a.entity_id,
        field: FIELD_LABEL[a.field] ?? a.field, old_value: auditValue(a.field, a.old_value),
        new_value: auditValue(a.field, a.new_value), reason: a.reason ?? '',
      };
    });

  const v = vehicle.value;
  const reg = (v?.registration ?? '').replace(/\s/g, '') || 'bil';
  const label = month ? `${MONTHS[month - 1]} ${year}` : `kalenderår ${year}`;
  const now = new Date();
  return {
    year, month, period_label: label, file_base: `korjournal-${reg}-${year}${month ? `-${pad(month)}` : ''}`,
    registration: v?.registration ?? '', vehicle: v?.description ?? '', company: v?.company ?? '',
    generated: `${localDate(now)} ${localTime(now)}`,
    synced: lastSync.value ? `${localDate(new Date(lastSync.value))} ${localTime(new Date(lastSync.value))}` : null,
    odometer_year_start: odoStart, odometer_year_end: odoEnd,
    rows, summary: summarizeTrips(closed), months,
    odometer_km: odometerKm, difference_km: odometerKm != null ? r1(odometerKm - yearTotal) : null, year_total_km: yearTotal,
    audit: auditRows,
    unclassified_count: closed.filter((t) => t.classification === 'unclassified').length,
    incomplete_count: closed.filter((t) => missingInfo(t).length > 0).length,
    open_trips: inPeriod.length - closed.length,
    pending_changes: outbox.value.filter((o) => o.state === 'pending' && o.kind !== 'geocode').length,
  };
}

/** Svensk talformatering: mellanslag som tusentalsavgränsare, komma som decimaltecken. */
/** Kronor utan decimaler, tomt för 0 ("45"). */
export function fmtKr(v: number | null | undefined) {
  return v ? fmtKm(Math.round(v), 0) : '';
}

export function fmtKm(v: number | null | undefined, decimals = 1) {
  if (v == null) return '';
  const [i, d] = Math.abs(v).toFixed(decimals).split('.');
  const s = i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return (v < 0 ? '-' : '') + (d ? `${s},${d}` : s);
}
