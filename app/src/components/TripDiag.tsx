import { useState } from 'preact/hooks';
import { api } from '../lib/api';
import { showToast } from '../lib/store';
import { IconAlert } from './icons';

interface Diag {
  trip: { id: number; status: string; start_ts: string; end_ts: string | null; distance_km: number; walk_m: number | null };
  summary: {
    reason: string | null; end_logged_at: string | null; left_car: string | null; drive_end: string | null;
    left_car_after_close: boolean; last_car_speed_ts: string | null; minutes_last_car_to_end: number | null;
  };
  events: { ts: string; kind: string; message: string | null }[];
  tail: { ts: string; kmh: number | null; hdop: number | null; after_gap: boolean; from_end_m: number | null; after_end: boolean }[];
}

const hms = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('sv-SE') : '–');

/** Hur resan avslutades, i klartext. */
function reasonText(r: string | null): string {
  if (!r) return 'Okänt (ingen slutrad i serverns logg för resan)';
  const [base, ...rest] = r.split('+');
  const how: Record<string, string> = {
    phone_stop: 'telefonen sa att körningen var slut (ingen bilfart på en stund)',
    stopped: 'bilen stod still i 5 minuter',
    gap: 'GPS:en tappades under körning',
    resume_stationary: 'lång paus på samma plats',
    manual: 'avslutad manuellt',
  };
  const walk = rest.join('+');
  const skip: Record<string, string> = {
    'walk-skipped:no-park': 'promenaden kortades inte: ingen parkering hittades',
    'walk-skipped:far': 'promenaden kortades inte: för långt från parkeringen (över 800 m)',
    'walk-skipped:near': 'promenaden kortades inte: slutet låg nära parkeringen',
    'walk-skipped:drove-after-left': 'promenaden kortades inte: bilen körde vidare efter beskedet (Bluetooth-glapp)',
  };
  const tail = walk === 'walk' ? 'promenaden från bilen kortades bort' : skip[walk] ?? (walk || 'ingen promenad att korta');
  return `${how[base] ?? base} – ${tail}`;
}

/** Datorn: felsökning av var och varför resan slutade (serverns händelser och de sista GPS-punkterna). */
export function TripDiag({ tripId }: { tripId: number }) {
  const [d, setD] = useState<Diag | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => {
    if (d) return;
    api<Diag>(`trips/${tripId}/diagnostics`).then(setD).catch((e) => setErr(String(e?.message ?? e)));
  };
  const copy = async () => {
    try {
      // Kompakt för att klistra in i en chatt: var 5:e sekund, alla bortfall och övergången vid slutet.
      let last = 0;
      const pts = d!.tail.filter((p, i, all) => {
        const t = Date.parse(p.ts);
        const keep = p.after_gap || i === 0 || i === all.length - 1 || p.after_end !== all[i - 1]?.after_end || t - last >= 5000;
        if (keep) last = t;
        return keep;
      }).map((p) => [hms(p.ts), p.kmh, p.from_end_m, (p.after_gap ? 'G' : '') + (p.after_end ? 'E' : '')].join(' '));
      await navigator.clipboard.writeText(JSON.stringify({ trip: d!.trip, summary: d!.summary, events: d!.events,
        tail_format: 'tid km/h meter-från-slutet [G=efter GPS-bortfall, E=efter resans slut]', tail: pts }, null, 1));
      showToast('Felsökningsdata kopierad – klistra in den i chatten', { tone: 'ok' });
    } catch {
      showToast('Kunde inte kopiera', { tone: 'warn' });
    }
  };
  const s = d?.summary;
  return (
    <details class="card disclosure trip-diag" onToggle={(e) => { if ((e.currentTarget as HTMLDetailsElement).open) load(); }}>
      <summary><span><IconAlert size={18} />Felsökning: hur resan avslutades</span></summary>
      {err && <p class="small warn-text">Kunde inte hämta felsökningen: {err}. Servern behöver vara uppdaterad.</p>}
      {!d && !err && <p class="muted small">Hämtar…</p>}
      {d && s && (
        <>
          <dl class="diag-sum">
            <dt>Avslutades</dt><dd>{reasonText(s.reason)}</dd>
            <dt>Lämnade bilen</dt><dd>{s.left_car ?? 'Inget besked från telefonen'}{s.left_car_after_close && <strong class="warn-text"> – kom efter att resan stängts</strong>}</dd>
            <dt>Körningen slut</dt><dd>{s.drive_end ?? 'Inget besked från telefonen'}</dd>
            <dt>Sista bilfart</dt><dd>{hms(s.last_car_speed_ts)}{s.minutes_last_car_to_end != null && ` (${s.minutes_last_car_to_end} min före slutet)`}</dd>
            <dt>Promenad bortklippt</dt><dd>{d.trip.walk_m ? `${d.trip.walk_m} m` : 'Nej'}</dd>
          </dl>
          <button class="btn-primary" onClick={copy}>Kopiera felsökningsdata</button>
          <h3 class="diag-h">Serverns händelser</h3>
          <div class="rep-table-wrap"><table class="rep-table">
            <thead><tr><th>Tid (servern)</th><th>Typ</th><th>Meddelande</th></tr></thead>
            <tbody>{d.events.map((e, i) => <tr key={i}><td class="nowrap">{hms(e.ts)}</td><td>{e.kind}</td><td>{e.message}</td></tr>)}</tbody>
          </table></div>
          <h3 class="diag-h">GPS-punkter runt slutet</h3>
          <div class="rep-table-wrap diag-points"><table class="rep-table">
            <thead><tr><th>Tid</th><th class="num">km/h</th><th class="num">Från slutet</th><th>Not</th></tr></thead>
            <tbody>{d.tail.map((p, i) => (
              <tr key={i} class={p.after_end ? 'muted' : ''}>
                <td class="nowrap">{hms(p.ts)}</td><td class="num">{p.kmh ?? '–'}</td>
                <td class="num">{p.from_end_m != null ? `${p.from_end_m} m` : '–'}</td>
                <td>{[p.after_gap && 'efter GPS-bortfall', p.after_end && 'efter resans slut'].filter(Boolean).join(', ')}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </>
      )}
    </details>
  );
}
