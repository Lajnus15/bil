import { useEffect, useState } from 'preact/hooks';
import { Empty, PageHeader, Segmented, Skeleton, useWide } from '../components/ui';
import { TripCard } from '../components/TripCard';
import { TripsMap } from '../components/TripsMap';
import { presetRange, RangeBar, RangePicker, rangeBounds, type Range } from '../components/RangePicker';
import { IconRoute } from '../components/icons';
import { dayKey, km } from '../lib/format';
import { loadRoutes, online, trips, withPending } from '../lib/store';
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

const RANGE_KEY = 'korjournal.trips.range';
function initialRange(f: F): Range {
  try {
    const r = JSON.parse(sessionStorage.getItem(RANGE_KEY) ?? 'null') as Range | null;
    if (r?.from && r.to) return r.kind === 'custom' ? r : presetRange(r.kind, new Date(r.from));
  } catch { /* ingen sparad period */ }
  return presetRange(f === 'unclassified' ? 'year' : 'month');
}

const VIEWS = [['list', 'Lista'], ['map', 'Karta']] as const;

export function Trips({ filter, view = 'list' }: { filter: string; view?: 'list' | 'map' }) {
  const f = (FILTERS.some(([k]) => k === filter) ? filter : 'all') as F;
  const [range, setRange] = useState<Range>(() => initialRange(f));
  const [pickerOpen, setPickerOpen] = useState(false);
  const wide = useWide();                       // dator: lista och karta sida vid sida
  const [hover, setHover] = useState<number | null>(null);
  if (wide) view = 'list';
  const go = (o: { filter?: F; view?: 'list' | 'map' }) => {
    const p = new URLSearchParams();
    const nf = o.filter ?? f, nv = o.view ?? view;
    if (nf !== 'all') p.set('filter', nf);
    if (nv === 'map') p.set('vy', 'karta');
    location.replace(`#/trips${p.toString() ? `?${p}` : ''}`);
  };

  const [s, e] = rangeBounds(range);
  const inPeriod = trips.value.filter((t) => t.start_ts >= s && t.start_ts < e).map((t) => withPending(t));
  const list = inPeriod.filter((t) => f === 'all' || t.classification === f);
  const todo = inPeriod.filter((t) => t.classification === 'unclassified' && t.status === 'closed').length;

  const groups = new Map<string, Trip[]>();
  for (const t of list) {
    const k = dayKey(t.start_ts);
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }

  // Alla år finns lokalt i telefonen (synkas från bilen) – ingen hämtning behövs.
  function changeRange(r: Range) {
    setRange(r);
    try { sessionStorage.setItem(RANGE_KEY, JSON.stringify(r)); } catch { /* privat läge */ }
  }
  // Kartan: detaljerade rutter för spannet (sparade i telefonen, annars från servern).
  useEffect(() => { if (view === 'map' || wide) void loadRoutes(list, s, e); }, [view, wide, s, e, list.length]);

  const total = list.reduce((a, t) => a + t.distance_km, 0);
  const filterOptions = FILTERS.map(([k, l]) => [k, k === 'unclassified' && todo ? `${l} (${todo})` : l] as const);
  const listView = (trips.value.length === 0 && online.value === null) ? <Skeleton rows={4} /> :
    list.length === 0 ? (
      <Empty icon={<IconRoute size={28} />}>{f === 'unclassified' ? 'Allt är klassificerat för perioden.' : 'Inga resor för vald period.'}</Empty>
    ) : [...groups.entries()].map(([day, ts]) => (
      <section class="day" key={day}>
        <h3 class="day-h"><span>{dayLabel(ts[0].start_ts)}</span><span class="day-km">{km(ts.reduce((a, t) => a + t.distance_km, 0))}</span></h3>
        <div class="stack">{ts.map((t) => wide
          ? <div key={t.id} onMouseEnter={() => setHover(t.id)} onMouseLeave={() => setHover(null)}><TripCard trip={t} /></div>
          : <TripCard trip={t} key={t.id} />)}</div>
      </section>
    ));
  const subtitle = `${list.length} resor · ${km(total)}${todo ? ` · ${todo} att klassificera` : ''}`;

  if (wide) return (
    <div class="page">
      <PageHeader title="Resor" subtitle={subtitle} />
      <div class="trips-split">
        <div class="trips-split-list">
          <div class="toolbar">
            <RangePicker value={range} onChange={changeRange} />
            <Segmented label="Filter" value={f} options={filterOptions} onChange={(v) => go({ filter: v })} />
          </div>
          {listView}
        </div>
        <div class="trips-split-map">
          <TripsMap trips={list} fill highlight={hover} />
          <p class="map-credit">Kartor © Esri, HERE, Garmin, © OpenStreetMap-bidragsgivare</p>
        </div>
      </div>
    </div>
  );

  return (
    <div class="page">
      <PageHeader title="Resor" subtitle={view === 'map' ? undefined : subtitle} />
      <div class="toolbar">
        <Segmented label="Visa som" value={view} options={VIEWS} onChange={(v) => go({ view: v })} />
        {view === 'map' ? (
          <>
            <RangeBar value={range} onChange={changeRange} open={pickerOpen} onToggle={() => setPickerOpen(!pickerOpen)} />
            {pickerOpen && <div class="reveal"><RangePicker value={range} onChange={changeRange} stepper={false} /></div>}
          </>
        ) : (
          <>
            <RangePicker value={range} onChange={changeRange} />
            <Segmented label="Filter" value={f} options={filterOptions} onChange={(v) => go({ filter: v })} />
          </>
        )}
      </div>
      {view === 'map' ? <TripsMap trips={list} filter={f} filters={filterOptions} onFilter={(v) => go({ filter: v as F })} /> : listView}
      {view === 'list' && list.length > 0 && <p class="map-credit">Kartor © Esri, HERE, Garmin, © OpenStreetMap-bidragsgivare</p>}
    </div>
  );
}
