import type { PeriodSummary, Trip } from './types';
import { withPending } from './store';

/** Sammanställning beräknad lokalt (fungerar även utan anslutning). */
export function summarize(list: Trip[], start: string, end: string): PeriodSummary {
  const s: PeriodSummary = { total_km: 0, business_km: 0, private_km: 0, unclassified_km: 0,
    trips: 0, business_trips: 0, private_trips: 0, unclassified_trips: 0,
    total_toll: 0, business_toll: 0, private_toll: 0, unclassified_toll: 0 };
  for (const raw of list) {
    if (raw.start_ts < start || raw.start_ts >= end) continue;
    const t = withPending(raw);
    const kmv = t.distance_km_override ?? t.gps_distance_km;
    s.total_km += kmv;
    s[`${t.classification}_km`] += kmv;
    s.trips += 1;
    s[`${t.classification}_trips`] += 1;
    s.total_toll += t.toll_sek ?? 0;
    s[`${t.classification}_toll`] += t.toll_sek ?? 0;
  }
  return s;
}
