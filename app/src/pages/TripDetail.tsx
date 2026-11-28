import { useEffect, useMemo, useState } from 'preact/hooks';
import { Badge, Card, Empty, Field } from '../components/ui';
import { RouteMap } from '../components/RouteMap';
import { api } from '../lib/api';
import { CLASS_LABEL, date, dateTime, duration, km, num0, place, time } from '../lib/format';
import { kvGet, kvSet } from '../lib/db';
import { fetchTripDetail, hasPending, online, outbox, savePlace, saveTrip, trips, withPending } from '../lib/store';
import type { AuditEntry, Classification, Place, Trip, TripEditable } from '../lib/types';

const FIELD_LABEL: Record<string, string> = {
  classification: 'Klassificering', purpose: 'Syfte', customer: 'Kund/företag', visit_address: 'Besöksadress',
  contact: 'Kontaktperson', notes: 'Anteckningar', driver: 'Förare', start_address: 'Startadress',
  end_address: 'Slutadress', odometer_start: 'Mätarställning start', odometer_end: 'Mätarställning slut',
  distance_km_override: 'Korrigerad sträcka',
};

type Form = Record<keyof TripEditable, string>;

function toForm(t: Trip): Form {
  const s = (v: any) => (v == null ? '' : String(v));
  return {
    classification: t.classification, purpose: s(t.purpose), customer: s(t.customer), visit_address: s(t.visit_address),
    contact: s(t.contact), notes: s(t.notes), driver: s(t.driver), odometer_start: s(t.odometer_start),
    odometer_end: s(t.odometer_end), distance_km_override: s(t.distance_km_override),
    start_address: s(t.start_address_manual), end_address: s(t.end_address_manual),
  };
}

function diff(t: Trip, f: Form): Partial<TripEditable> {
  const base = toForm(t);
  const out: Record<string, any> = {};
  for (const k of Object.keys(f) as (keyof Form)[]) {
    if (f[k].trim() === base[k].trim()) continue;
    const v = f[k].trim();
    if (['odometer_start', 'odometer_end', 'distance_km_override'].includes(k)) out[k] = v === '' ? null : Number(v.replace(',', '.'));
    else out[k] = v === '' ? null : v;
  }
  return out as Partial<TripEditable>;
}

function suggestions(list: Trip[], key: 'customer' | 'purpose' | 'contact' | 'visit_address') {
  const counts = new Map<string, number>();
  for (const t of list) { const v = t[key]; if (v) counts.set(v, (counts.get(v) ?? 0) + 1); }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([v]) => v);
}

export function TripDetail({ id }: { id: number }) {
  const cached = trips.value.find((t) => t.id === id);
  const [history, setHistory] = useState<AuditEntry[] | null>(null);
  const [places, setPlaces] = useState<Place[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [reason, setReason] = useState('');
  const [saved, setSaved] = useState(false);
  const trip = cached ? withPending(cached, outbox.value) : undefined;

  useEffect(() => {
    void fetchTripDetail(id);
    api<AuditEntry[]>(`trips/${id}/history`).then(setHistory).catch(() => setHistory(null));
    api<Place[]>('places').then((p) => { setPlaces(p); void kvSet('places', p); })
      .catch(async () => setPlaces((await kvGet<Place[]>('places')) ?? []));
  }, [id, cached?.revision]);

  useEffect(() => { if (trip && !form) setForm(toForm(trip)); }, [trip?.id, !!trip]);

  const sugg = useMemo(() => ({
    customer: suggestions(trips.value, 'customer'), purpose: suggestions(trips.value, 'purpose'),
    contact: suggestions(trips.value, 'contact'), visit_address: suggestions(trips.value, 'visit_address'),
  }), [trips.value.length]);

  if (!trip || !form) return <div class="page"><Empty>Resan finns inte lokalt. {online.value === false && 'Anslut till bilen för att hämta den.'}</Empty></div>;

  const set = (k: keyof Form) => (e: Event) => { setSaved(false); setForm({ ...form, [k]: (e.target as HTMLInputElement).value }); };
  const changes = diff(trip, form);
  const dirty = Object.keys(changes).length > 0;
  const wasClassified = cached!.classification !== 'unclassified';
  const est = trip.odometer_estimate;
  const endPlace = places.find((p) => p.name === trip.end_place);

  function classify(c: Classification) {
    const next = { ...form!, classification: c };
    // Förifyll från sparad plats vid tjänsteresa.
    if (c === 'business' && endPlace) {
      if (!next.customer && endPlace.default_customer) next.customer = endPlace.default_customer;
      if (!next.purpose && endPlace.default_purpose) next.purpose = endPlace.default_purpose;
      if (!next.contact && endPlace.default_contact) next.contact = endPlace.default_contact;
      if (!next.visit_address && endPlace.address) next.visit_address = endPlace.address;
    }
    setForm(next);
    setSaved(false);
    // Privatresa: ett tryck räcker.
    if (c === 'private' && !wasClassified) void save(next);
  }

  async function save(f: Form = form!) {
    const ch = diff(trip!, f);
    if (!Object.keys(ch).length) return;
    await saveTrip(cached!, ch, reason || undefined);
    setReason('');
    setSaved(true);
  }

  async function saveAsPlace() {
    const name = prompt('Namn på platsen (t.ex. kundens namn):', form!.customer || '');
    if (!name || trip!.end.lat == null) return;
    await savePlace({
      name, kind: form!.classification === 'business' ? 'customer' : 'other', address: trip!.end_address,
      lat: trip!.end.lat, lon: trip!.end.lon, radius_m: 150,
      default_customer: form!.customer || null, default_purpose: form!.purpose || null, default_contact: form!.contact || null,
    });
    alert('Platsen sparas. Framtida resor hit får adress och kund automatiskt.');
  }

  const dl = (k: keyof typeof sugg) => (
    <datalist id={`dl-${k}`}>{sugg[k].map((v) => <option value={v} key={v} />)}</datalist>
  );

  return (
    <div class="page trip-detail">
      <a href="#/trips" class="back">‹ Resor</a>
      <h1>{date(trip.start_ts)}</h1>
      <p class="muted">{time(trip.start_ts)}–{trip.status === 'open' ? 'pågår' : time(trip.end_ts)} · {km(trip.distance_km)} · <Badge c={trip.classification} />
        {hasPending(trip.id) && <span class="muted"> · väntar på synk</span>}</p>

      <RouteMap route={trip.route} start={trip.start} end={trip.end} />

      <Card>
        <div class="route-text">
          <div><span class="pin start" />{place(trip.start_address, trip.start)}{trip.start_place && <small> ({trip.start_place})</small>}</div>
          <div><span class="pin end" />{place(trip.end_address, trip.end)}{trip.end_place && <small> ({trip.end_place})</small>}</div>
        </div>
        <ul class="kv compact">
          <li><span>Körtid</span><strong>{duration(trip.duration_s)}</strong></li>
          <li><span>GPS-sträcka</span><strong>{km(trip.gps_distance_km)}</strong></li>
          <li><span>Snitt / max</span><strong>{num0(trip.avg_speed_kmh)} / {num0(trip.max_speed_kmh)} km/h</strong></li>
          {trip.gap_distance_km > 0.05 && <li><span>Utan GPS-täckning</span><strong>{km(trip.gap_distance_km)}</strong></li>}
        </ul>
      </Card>

      <Card title="Klassificering">
        <div class="seg">
          {(['business', 'private'] as Classification[]).map((c) => (
            <button key={c} class={`seg-btn ${form.classification === c ? `on ${c}` : ''}`} onClick={() => classify(c)}>
              {CLASS_LABEL[c]}
            </button>
          ))}
        </div>
        {form.classification === 'business' && (
          <div class="form">
            <Field label="Syfte / ärende" hint={!form.purpose ? 'Skatteverket kräver att ärendet anges för tjänsteresor.' : undefined}>
              <input list="dl-purpose" value={form.purpose} onInput={set('purpose')} placeholder="t.ex. Servicebesök" />{dl('purpose')}
            </Field>
            <Field label="Kund / företag"><input list="dl-customer" value={form.customer} onInput={set('customer')} />{dl('customer')}</Field>
            <Field label="Besöksadress"><input list="dl-visit_address" value={form.visit_address} onInput={set('visit_address')} placeholder={trip.end_address ?? ''} />{dl('visit_address')}</Field>
            <Field label="Kontaktperson"><input list="dl-contact" value={form.contact} onInput={set('contact')} />{dl('contact')}</Field>
          </div>
        )}
        <div class="form">
          <Field label={form.classification === 'private' ? 'Anteckningar (frivilligt)' : 'Anteckningar'}>
            <textarea rows={2} value={form.notes} onInput={set('notes')} />
          </Field>
        </div>
      </Card>

      <details class="card">
        <summary>Mätarställning och korrigeringar</summary>
        <div class="form">
          <div class="row2">
            <Field label="Mätarställning start (km)">
              <input inputMode="numeric" value={form.odometer_start} onInput={set('odometer_start')} placeholder={est?.start != null ? `≈ ${num0(est.start)}` : ''} />
            </Field>
            <Field label="Mätarställning slut (km)">
              <input inputMode="numeric" value={form.odometer_end} onInput={set('odometer_end')} placeholder={est?.end != null ? `≈ ${num0(est.end)}` : ''} />
            </Field>
          </div>
          {est?.start != null && !form.odometer_start && <small class="muted">≈ = beräknat från senaste mätarställning och körd sträcka.</small>}
          <Field label="Startadress (korrigering)"><input value={form.start_address} onInput={set('start_address')} placeholder={trip.start_address_auto ?? ''} /></Field>
          <Field label="Slutadress (korrigering)"><input value={form.end_address} onInput={set('end_address')} placeholder={trip.end_address_auto ?? ''} /></Field>
          <Field label="Korrigerad körsträcka (km)" hint={`GPS: ${km(trip.gps_distance_km)}. Lämna tomt för att använda GPS-värdet.`}>
            <input inputMode="decimal" value={form.distance_km_override} onInput={set('distance_km_override')} />
          </Field>
          <Field label="Förare"><input value={form.driver} onInput={set('driver')} /></Field>
          {trip.end.lat != null && <button class="link" onClick={saveAsPlace}>Spara slutpunkten som plats…</button>}
        </div>
      </details>

      {dirty && wasClassified && (
        <Card>
          <Field label="Orsak till ändring (loggas)"><input value={reason} onInput={(e) => setReason((e.target as HTMLInputElement).value)} /></Field>
        </Card>
      )}

      <div class="savebar">
        {saved && !dirty ? <span class="ok">Sparat{online.value ? '' : ' – synkas när bilen är ansluten'}</span> : null}
        <button class="primary" disabled={!dirty} onClick={() => save()}>Spara</button>
      </div>

      <details class="card">
        <summary>Ändringshistorik</summary>
        {history === null ? <Empty>Kräver anslutning till bilen.</Empty> : history.length === 0 ? <Empty>Inga ändringar.</Empty> : (
          <ul class="history">
            {history.map((h) => (
              <li key={h.id}>
                <div><strong>{FIELD_LABEL[h.field] ?? h.field}</strong> <span class="muted small">{dateTime(h.ts)}</span></div>
                <div class="small">{h.old_value ?? '–'} → {h.new_value ?? '–'}</div>
                {h.reason && <div class="small muted">Orsak: {h.reason}</div>}
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  );
}
