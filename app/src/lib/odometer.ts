/** Mätarställning beräknad lokalt (port av Journal.estimate_odometers i server/korjournal/journal.py).
 *
 * Manuellt angivna värden används alltid i första hand och "nollställer" beräkningen; saknas de
 * räknas mätarställningen fram från senast kända värde + körsträcka.
 */
import { periodBounds } from './format';
import { odometerReadings, outbox, trips, withPending } from './store';
import type { OdometerReading, Trip } from './types';

export interface OdoEstimate { start: number | null; end: number | null; start_estimated: boolean; end_estimated: boolean }

/** Mätarställningar inklusive sådana som väntar i utkorgen. */
export function readingsWithPending(): OdometerReading[] {
  const list = [...odometerReadings.value];
  for (const op of outbox.value) {
    if (op.kind !== 'odometer' || op.state === 'failed') continue;
    const p = op.payload;
    if (p.delete) {
      const j = list.findIndex((r) => r.id === p.id);
      if (j >= 0) list.splice(j, 1);
      continue;
    }
    const i = p.kind !== 'other' ? list.findIndex((r) => r.year === p.year && r.kind === p.kind) : -1;
    const row: OdometerReading = { id: -1, year: p.year, kind: p.kind, value_km: p.value_km, reading_date: p.reading_date ?? null, note: p.note ?? null, revision: 0, op_id: op.op_id };
    if (i >= 0) list[i] = { ...list[i], ...row, id: list[i].id }; else list.push(row);
  }
  return list;
}

export function readingFor(year: number, kind: 'year_start' | 'year_end'): number | null {
  return readingsWithPending().find((r) => r.year === year && r.kind === kind)?.value_km ?? null;
}

export function tripKm(t: Trip) {
  return t.distance_km_override ?? t.gps_distance_km;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export function estimateOdometers(year: number, all: Trip[] = trips.value): Map<number, OdoEstimate> {
  const [s, e] = periodBounds(year);
  let prevEnd = readingFor(year, 'year_start');
  const list = all.filter((t) => t.start_ts >= s && t.start_ts < e).map((t) => withPending(t))
    .sort((a, b) => a.start_ts.localeCompare(b.start_ts));
  const out = new Map<number, OdoEstimate>();
  for (const t of list) {
    const km = tripKm(t);
    const start = t.odometer_start ?? prevEnd;
    const end = t.odometer_end ?? (start != null ? start + km : null);
    out.set(t.id, {
      start: start != null ? round1(start) : null,
      end: end != null ? round1(end) : null,
      start_estimated: t.odometer_start == null,
      end_estimated: t.odometer_end == null,
    });
    prevEnd = end;
  }
  return out;
}
