/** Slå ihop resor vid ett snabbt stopp – och dela upp dem igen. Görs på bilenheten (spårbart i ändringsloggen). */
import { Card, ListRow } from './ui';
import { IconPin, IconRoute } from './icons';
import { duration, km, place, time } from '../lib/format';
import { outbox, showToast, trips } from '../lib/store';
import type { Trip } from '../lib/types';

/** Längsta stopp som går att slå ihop (samma gräns som på bilenheten). */
const MAX_STOP_S = 2 * 3600;
const secs = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / 1000;

const pendingOp = (kind: 'merge' | 'unmerge', id: number) =>
  outbox.value.some((o) => o.kind === kind && o.trip_id === id && o.state !== 'failed');

/** Nästa resa (den som startade efter att den här slutade), om stoppet var kort. */
export function nextTrip(trip: Trip): Trip | null {
  if (trip.status !== 'closed' || !trip.end_ts) return null;
  const end = trip.end_ts;
  let best: Trip | null = null;
  for (const t of trips.value) {
    if (t.id === trip.id || t.start_ts <= trip.start_ts) continue;
    if (!best || t.start_ts < best.start_ts) best = t;
  }
  if (!best || best.status !== 'closed' || best.start_ts < end) return null;
  return secs(end, best.start_ts) <= MAX_STOP_S ? best : null;
}

export function MergeCard({ trip, onMerge }: { trip: Trip; onMerge: () => void }) {
  if (pendingOp('merge', trip.id)) {
    return <Card title="Slå ihop resor"><p class="pending-note">Slås ihop med nästa resa vid nästa synk.</p></Card>;
  }
  const next = nextTrip(trip);
  if (!next) return null;
  const stop = secs(trip.end_ts!, next.start_ts);
  function merge() {
    const own = next!.classification !== 'unclassified' && next!.classification !== trip.classification;
    const extra = own || next!.purpose
      ? '\n\nNästa resa har egna uppgifter (klassning/syfte). De döljs men kommer tillbaka om du delar upp resan igen.'
      : '';
    if (!confirm(`Slå ihop med nästa resa? Stoppet på ${duration(stop)} blir en del av den här resan.${extra}`)) return;
    onMerge();
    showToast('Resorna slås ihop', { tone: 'ok' });
  }
  return (
    <Card title="Snabbt stopp?">
      <div class="list">
        <ListRow icon={<IconRoute size={18} />} label={`Nästa resa startade ${duration(stop)} senare`}
          value={`${time(next.start_ts)} → ${place(next.end_address, next.end)} · ${km(next.distance_km)}`} />
      </div>
      <div class="buttons"><button class="btn-ghost" onClick={merge}>Slå ihop med nästa resa</button></div>
    </Card>
  );
}

export function StopsCard({ trip, onSplit }: { trip: Trip; onSplit: () => void }) {
  const stops = trip.stops ?? [];
  const parts = trip.parts?.length ?? stops.length + 1;
  function split() {
    if (!confirm(`Dela upp i ${parts} resor igen? Varje resa får tillbaka sina egna uppgifter.`)) return;
    onSplit();
    showToast('Resan delas upp', { tone: 'ok' });
  }
  return (
    <Card title={`Sammanslagen av ${parts} resor`}>
      <div class="list">
        {stops.map((s) => (
          <ListRow key={s.start_ts} icon={<IconPin size={18} />} label={`Stopp ${duration(secs(s.start_ts, s.end_ts))}`}
            value={`${time(s.start_ts)}–${time(s.end_ts)} · ${place(s.address, s)}`} />
        ))}
      </div>
      {pendingOp('unmerge', trip.id)
        ? <p class="pending-note">Delas upp vid nästa synk.</p>
        : <div class="buttons"><button class="btn-ghost" onClick={split}>Dela upp igen</button></div>}
    </Card>
  );
}
