import { useState } from 'preact/hooks';
import { Empty, PageHeader, PeriodStepper, Segmented, Skeleton } from '../components/ui';
import { TripCard } from '../components/TripCard';
import { IconRoute } from '../components/icons';
import { dayKey, km, periodBounds } from '../lib/format';
import { mergeTrips, online, trips, withPending } from '../lib/store';
import { api } from '../lib/api';
import type { Trip } from '../lib/types';

const FILTERS = [['all', 'Alla'], ['unclassified', 'Att göra'], ['business', 'Tjänst'], ['private', 'Privat']] as const;
type F = typeof FILTERS[number][0];

function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (dayKey(iso) === dayKey(today.toISOString())) return 'Idag';
  if (dayKey(iso) === dayKey(y.toISOString())) return 'Igår';
  const s = d.toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' });
  return s[0].toUpperCase() + s.slice(1);
}

export function Trips({ filter }: { filter: string }) {
  const now = new Date();
  const f = (FILTERS.some(([k]) => k === filter) ? filter : 'all') as F;
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState<number | null>(f === 'unclassified' ? null : now.getMonth() + 1);
  const [loadingOld, setLoadingOld] = useState(false);

  const [s, e] = periodBounds(year, month);
  const inPeriod = trips.value.filter((t) => t.start_ts >= s && t.start_ts < e).map((t) => withPending(t));
  const list = inPeriod.filter((t) => f === 'all' || t.classification === f);
  const todo = inPeriod.filter((t) => t.classification === 'unclassified' && t.status === 'closed').length;

  const groups = new Map<string, Trip[]>();
  for (const t of list) {
    const k = dayKey(t.start_ts);
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }

  async function changePeriod(y: number, m: number | null) {
    setYear(y); setMonth(m);
    if (y < now.getFullYear() - 1) {
      setLoadingOld(true);
      try { await mergeTrips(await api<Trip[]>(`trips?year=${y}&limit=5000`, { timeout: 20000 })); }
      catch { /* offline */ }
      finally { setLoadingOld(false); }
    }
  }

  const total = list.reduce((a, t) => a + t.distance_km, 0);
  return (
    <div class="page">
      <PageHeader title="Resor" subtitle={`${list.length} resor · ${km(total)}${todo ? ` · ${todo} att klassificera` : ''}`} />
      <div class="toolbar">
        <PeriodStepper year={year} month={month} onChange={changePeriod} />
        <Segmented label="Filter" value={f} options={FILTERS.map(([k, l]) => [k, k === 'unclassified' && todo ? `${l} (${todo})` : l] as const)}
          onChange={(v) => { location.hash = `#/trips?filter=${v}`; }} />
      </div>
      {(loadingOld || (trips.value.length === 0 && online.value === null)) ? <Skeleton rows={4} /> :
        list.length === 0 ? (
          <Empty icon={<IconRoute size={28} />}>{f === 'unclassified' ? 'Allt är klassificerat för perioden.' : 'Inga resor för vald period.'}</Empty>
        ) : [...groups.entries()].map(([day, ts]) => (
          <section class="day" key={day}>
            <h3 class="day-h"><span>{dayLabel(ts[0].start_ts)}</span><span class="day-km">{km(ts.reduce((a, t) => a + t.distance_km, 0))}</span></h3>
            <div class="stack">{ts.map((t) => <TripCard trip={t} key={t.id} />)}</div>
          </section>
        ))}
    </div>
  );
}
