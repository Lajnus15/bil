import { useState } from 'preact/hooks';
import { Empty, TripRow, YearMonthPicker } from '../components/ui';
import { date, dayKey, km, periodBounds } from '../lib/format';
import { mergeTrips, trips, withPending, syncing } from '../lib/store';
import { api } from '../lib/api';
import type { Trip } from '../lib/types';

const FILTERS = [['all', 'Alla'], ['unclassified', 'Ej klassificerade'], ['business', 'Tjänst'], ['private', 'Privat']] as const;

export function Trips({ filter }: { filter: string }) {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState<number | null>(filter === 'unclassified' ? null : now.getMonth() + 1);
  const [loadingOld, setLoadingOld] = useState(false);

  const [s, e] = periodBounds(year, month);
  const list = trips.value
    .filter((t) => t.start_ts >= s && t.start_ts < e)
    .map((t) => withPending(t))
    .filter((t) => filter === 'all' || t.classification === filter);

  const groups = new Map<string, Trip[]>();
  for (const t of list) {
    const k = dayKey(t.start_ts);
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }

  async function changePeriod(y: number, m: number | null) {
    setYear(y); setMonth(m);
    if (y < now.getFullYear() - 1) {
      // Äldre år hämtas vid behov.
      setLoadingOld(true);
      try { await mergeTrips(await api<Trip[]>(`trips?year=${y}&limit=5000`, { timeout: 20000 })); }
      catch { /* offline */ }
      finally { setLoadingOld(false); }
    }
  }

  return (
    <div class="page">
      <h1>Resor</h1>
      <div class="chips">
        {FILTERS.map(([k, label]) => (
          <a key={k} class={`chip ${filter === k ? 'active' : ''}`} href={`#/trips?filter=${k}`}>{label}</a>
        ))}
      </div>
      <YearMonthPicker year={year} month={month} onChange={changePeriod} />
      <p class="muted small">{list.length} resor · {km(list.reduce((a, t) => a + t.distance_km, 0))}
        {(syncing.value || loadingOld) && ' · hämtar…'}</p>
      {list.length === 0 && <Empty>Inga resor för vald period.</Empty>}
      {[...groups.entries()].map(([day, ts]) => (
        <section class="day" key={day}>
          <h3>{date(ts[0].start_ts)} <span class="muted">{km(ts.reduce((a, t) => a + t.distance_km, 0))}</span></h3>
          <div class="card list">{ts.map((t) => <TripRow trip={t} key={t.id} />)}</div>
        </section>
      ))}
    </div>
  );
}
