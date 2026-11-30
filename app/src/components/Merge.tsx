/** Slå ihop resor vid ett snabbt stopp – och dela upp dem igen.
 *  Syns direkt i telefonen (även utan kontakt med bilenheten) och görs på bilenheten vid nästa synk,
 *  där den loggas i ändringshistoriken. */
import { Card, ListRow } from './ui';
import { IconPin, IconRoute } from './icons';
import { duration, km, place, time } from '../lib/format';
import { discardOp, nextMergeable, outbox, rawTrips, showToast, trips } from '../lib/store';
import type { Trip } from '../lib/types';

const secs = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / 1000;
const pendingMerges = (id: number) => outbox.value.filter((o) => o.kind === 'merge' && o.trip_id === id && o.state !== 'failed');

export function MergeCard({ trip, onMerge }: { trip: Trip; onMerge: () => void }) {
  const next = nextMergeable(trip, trips.value);
  if (!next) return null;
  const stop = secs(trip.end_ts!, next.start_ts);
  function merge() {
    const own = next!.classification !== 'unclassified' && next!.classification !== trip.classification;
    const extra = own || next!.purpose
      ? '\n\nNästa resa har egna uppgifter (klassning/syfte). De döljs men kommer tillbaka om du delar upp resan igen.'
      : '';
    if (!confirm(`Slå ihop med nästa resa? Stoppet på ${duration(stop)} blir en del av den här resan.${extra}`)) return;
    onMerge();
    showToast('Resorna är sammanslagna', { tone: 'ok' });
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
    if (!confirm(`Dela upp i ${parts} resor igen? Varje resa får tillbaka sina egna uppgifter.`)) return;
    // Sammanslagningar som inte nått bilenheten än tas bort ur utkorgen; redan synkade delas upp på bilenheten.
    for (const op of pending) await discardOp(op);
    if (rawTrips.value.find((t) => t.id === trip.id)?.parts?.length) onSplit();
    showToast('Resan är uppdelad', { tone: 'ok' });
  }
  return (
    <Card title={`Sammanslagen av ${parts} resor`}>
      <div class="list">
        {stops.map((s) => (
          <ListRow key={s.start_ts} icon={<IconPin size={18} />} label={`Stopp ${duration(secs(s.start_ts, s.end_ts))}`}
            value={`${time(s.start_ts)}–${time(s.end_ts)} · ${place(s.address, s)}`} />
        ))}
      </div>
      {pending.length > 0 && <p class="pending-note">Sparat i telefonen – skickas till bilenheten vid nästa synk.</p>}
      <div class="buttons"><button class="btn-ghost" onClick={split}>Dela upp igen</button></div>
    </Card>
  );
}
