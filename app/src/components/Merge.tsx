/** Slå ihop resor vid ett snabbt stopp – och dela upp dem igen.
 *  Syns direkt i telefonen (även utan kontakt med servern) och görs på servern vid nästa synk,
 *  där den loggas i ändringshistoriken. */
import { Card, ListRow } from './ui';
import { IconPin, IconRoute } from './icons';
import { duration, km, place, time } from '../lib/format';
import { discardOp, mergeWithNext, nextMergeable, outbox, rawTrips, showToast, trips, unmergeTrip } from '../lib/store';
import type { Trip } from '../lib/types';

const secs = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / 1000;
const pendingMerges = (id: number) => outbox.value.filter((o) => o.kind === 'merge' && o.trip_id === id && o.state !== 'failed');

export function MergeCard({ trip, onMerge }: { trip: Trip; onMerge: () => void | Promise<unknown> }) {
  const next = nextMergeable(trip, trips.value);
  if (!next) return null;
  const stop = secs(trip.end_ts!, next.start_ts);
  function merge() {
    // Ingen fråga först: det går att ångra direkt, och att dela upp igen senare.
    void Promise.resolve(onMerge()).then(() => showToast('Resorna är sammanslagna', {
      tone: 'ok', action: { label: 'Ångra', run: () => void undoMerge(trip.id) },
    }));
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
  const pending = pendingMerges(trip.id);
  async function split() {
    // Sammanslagningar som inte nått servern än tas bort ur utkorgen; redan synkade delas upp på servern.
    for (const op of pending) await discardOp(op);
    if (rawTrips.value.find((t) => t.id === trip.id)?.parts?.length) onSplit();
    showToast('Resan är uppdelad', {
      tone: 'ok',
      action: { label: 'Ångra', run: () => { for (let i = 0; i < parts - 1; i++) void mergeWithNext(trip.id); } },
    });
  }
  return (
    <Card title={`Sammanslagen av ${parts} resor`}>
      <div class="list">
        {stops.map((s) => (
          <ListRow key={s.start_ts} icon={<IconPin size={18} />} label={`Stopp ${duration(secs(s.start_ts, s.end_ts))}`}
            value={`${time(s.start_ts)}–${time(s.end_ts)} · ${place(s.address, s)}`} />
        ))}
      </div>
      {pending.length > 0 && <p class="pending-note">Sparat i telefonen – skickas till servern vid nästa synk.</p>}
      <div class="buttons"><button class="btn-ghost" onClick={split}>Dela upp igen</button></div>
    </Card>
  );
}

/** Ångra en sammanslagning: ta bort den ur utkorgen om den inte skickats, annars dela upp på servern. */
async function undoMerge(id: number) {
  const queued = pendingMerges(id);
  if (queued.length) { for (const op of queued) await discardOp(op); }
  else await unmergeTrip(id);
  showToast('Ångrat', { tone: 'info' });
}
