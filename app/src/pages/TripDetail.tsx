import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Badge, Card, Empty, Field, ListRow, StatusPill, useWide } from '../components/ui';
import { Combo } from '../components/Combo';
import { TripDiag } from '../components/TripDiag';
import { RouteMap } from '../components/RouteMap';
import { IconBriefcase, IconCheck, IconChevronLeft, IconClock, IconHistory, IconPin, IconRoute, IconSpeed, IconToll, IconUser } from '../components/icons';
import { date, dateTime, duration, km, kr, num0, place, time } from '../lib/format';
import { estimateOdometers } from '../lib/odometer';
import { newPlaceHref } from '../lib/places';
import { acceptSuggestion, audit, fetchTripDetail, suggestionChanges, suggestionFor, hasPending, mergeWithNext, rawTrips, odometerReadings, online, outbox, places, saveTrip, showToast, trips, unmergeTrip, withPending, missingInfo, presetPurposes, savePurposes, resolveCustomer, customerRequired, newPreset, OWN_COMPANY, type Preset } from '../lib/store';
import { MergeCard, StopsCard } from '../components/Merge';
import type { AuditEntry, Classification, Trip, TripEditable } from '../lib/types';

const FIELD_LABEL: Record<string, string> = {
  classification: 'Klassificering', purpose: 'Syfte', customer: 'Kund/företag', visit_address: 'Besöksadress',
  contact: 'Kontaktperson', notes: 'Anteckningar', driver: 'Förare', start_address: 'Startadress',
  end_address: 'Slutadress', odometer_start: 'Mätarställning start', odometer_end: 'Mätarställning slut',
  distance_km_override: 'Korrigerad sträcka', merged_into: 'Ingår i resa', merged_with: 'Sammanslagen med resa',
};
const VALUE_LABEL: Record<string, string> = { unclassified: 'Ej klassificerad', business: 'Tjänst', private: 'Privat' };

const TOLL_NOTE: Record<string, string> = {
  flerpassageregeln: 'ingår i en dyrare passage inom 60 min', dagsmax: 'dagens maxbelopp är nått',
  'skattefri dag': 'skattefri dag', 'utanför skattetid': 'utanför skattetiden', Backaundantaget: 'Backaundantaget',
};

/** Trängselskatt: passagerna och vad de kostar (beräknas på servern när resan avslutats). */
function TollCard({ trip }: { trip: Trip }) {
  const list = trip.tolls ?? [];
  if (!list.length && !trip.toll_sek) return null;
  return (
    <Card title="Trängselskatt" actions={<span class="card-total">{kr(trip.toll_sek ?? 0)}</span>}>
      {list.length > 0 && (
        <div class="list">
          {list.map((p) => {
            const note = p.note ? TOLL_NOTE[p.note] ?? p.note : null;
            const cost = p.charged < p.amount ? `${kr(p.charged)} (taxa ${kr(p.amount)})` : kr(p.charged);
            return <ListRow key={p.ts + p.station} icon={<IconToll size={18} />} label={p.station}
              value={`${time(p.ts)} · ${p.city_label} · ${cost}${note ? ` · ${note}` : ''}`} />;
          })}
        </div>
      )}
      <p class="muted small">Uppskattat från rutten och Transportstyrelsens taxor (tid, säsong, dagsmax). Transportstyrelsens beslut gäller.</p>
    </Card>
  );
}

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

/** Förvalda ärenden om sådana finns – de som använts för vald kund först, annars i vald ordning.
 *  Utan förvalda: tidigare skrivna ärenden. */
function purposeOptions(presets: Preset[], history: string[], list: Trip[], customer: string) {
  if (!presets.length) return history;
  const c = customer.trim().toLowerCase();
  const used = new Set(c ? list.filter((t) => t.customer?.trim().toLowerCase() === c).map((t) => t.purpose?.trim().toLowerCase()) : []);
  const opts = presets.map((p) => ({ value: p.name, sub: p.description || undefined }));
  return [...opts.filter((p) => used.has(p.value.toLowerCase())), ...opts.filter((p) => !used.has(p.value.toLowerCase()))];
}

/** Tidigare värden för ett fält, vanligast först. Med `customer` kommer värden som använts för den kunden först. */
function suggestions(list: Trip[], key: 'customer' | 'purpose' | 'contact' | 'visit_address', customer?: string) {
  const counts = new Map<string, number>();
  const c = customer?.trim().toLowerCase();
  for (const t of list) {
    const v = t[key]?.trim();
    if (!v) continue;
    const boost = c && t.customer?.trim().toLowerCase() === c ? 1000 : 0;
    counts.set(v, Math.max(counts.get(v) ?? 0, 0) + 1 + boost);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'sv')).slice(0, 40).map(([v]) => v);
}

export function TripDetail({ id, focus }: { id: number; focus?: string | null }) {
  const cached = trips.value.find((t) => t.id === id);
  const [form, setForm] = useState<Form | null>(null);
  const [reason, setReason] = useState('');
  const purposeRef = useRef<HTMLInputElement>(null);
  const wide = useWide();
  // Senaste kund som fyllts i automatiskt från ett förvalt ärende – bara den får skrivas över av nästa val.
  const autoCustomer = useRef('');
  const autoNotes = useRef('');
  const trip = cached ? withPending(cached, outbox.value) : undefined;

  // Historik från den lokala kopian av ändringsloggen + egna ändringar som väntar på synk.
  const history: (AuditEntry & { pending?: boolean })[] = useMemo(() => {
    const synced = audit.value.filter((a) => a.entity === 'trip' && a.entity_id === id).sort((a, b) => a.id - b.id);
    const pending = outbox.value.filter((o) => o.kind === 'trip_patch' && o.trip_id === id && o.state !== 'failed')
      .flatMap((o) => Object.entries(o.payload.changes).map(([field, value], i) => ({
        id: -1 - i, ts: o.created, entity: 'trip', entity_id: id, field, old_value: null,
        new_value: value == null ? null : String(value), revision: null, reason: o.payload.reason ?? null, pending: true,
      })));
    return [...pending.reverse(), ...synced.reverse()];
  }, [audit.value, outbox.value, id]);
  const est = useMemo(() => (trip ? estimateOdometers(Number(trip.start_ts.slice(0, 4))).get(id) : undefined),
    [trips.value, outbox.value, odometerReadings.value, id]);

  useEffect(() => {
    // En delresa i en sammanslagen resa visas som huvudresan (även om sammanslagningen bara finns i telefonen).
    const owner = rawTrips.value.find((t) => t.id === id)?.merged_into
      ?? trips.value.find((t) => t.id !== id && t.parts?.some((p) => p.id === id))?.id;
    if (owner) { location.replace(`#/trips/${owner}`); return; }
    void fetchTripDetail(id).then((t) => { if (t?.merged_into) location.replace(`#/trips/${t.merged_into}`); });
  }, [id, cached?.revision]);

  useEffect(() => { if (trip && !form) setForm(toForm(trip)); }, [trip?.id, !!trip]);
  useEffect(() => {
    if (form && focus === 'purpose') setTimeout(() => purposeRef.current?.focus(), 350);
  }, [!!form]);

  const formCustomer = form?.customer ?? '';
  const sugg = useMemo(() => ({
    customer: suggestions(trips.value, 'customer'), purpose: purposeOptions(presetPurposes.value, suggestions(trips.value, 'purpose', formCustomer), trips.value, formCustomer),
    contact: suggestions(trips.value, 'contact', formCustomer), visit_address: suggestions(trips.value, 'visit_address', formCustomer),
  }), [trips.value, formCustomer, presetPurposes.value]);

  if (!trip || !form) {
    return (
      <div class="page">
        <div class="detail-top floating"><a class="icon-btn glass" href="#/trips"><IconChevronLeft /></a></div>
        <Empty icon={<IconRoute size={28} />}>Resan finns inte lokalt. {online.value === false && 'Den hämtas när appen får kontakt med servern.'}</Empty>
      </div>
    );
  }

  const set = (k: keyof Form) => (e: Event) => setForm({ ...form, [k]: (e.target as HTMLInputElement).value });
  const setV = (k: keyof Form) => (v: string) => setForm((f) => (f ? { ...f, [k]: v } : f));
  // Syfte ändrat: ett förvalt ärende med kund fyller i Kund / företag om fältet är tomt eller autoifyllt.
  function setPurpose(v: string) {
    const preset = presetPurposes.value.find((p) => p.name.toLowerCase() === v.trim().toLowerCase());
    const next: Partial<Form> = { purpose: v };
    const filled: string[] = [];
    if (preset) {
      // Kund och anteckning skrivs bara in i tomma fält eller över det som fyllts i automatiskt tidigare.
      const cur = form!.customer.trim();
      const cust = resolveCustomer(preset);
      if (preset.customer && (!cur || cur === autoCustomer.current)) {
        if (cust) { next.customer = cust; autoCustomer.current = cust; if (cust !== cur) filled.push(`kund ${cust}`); }
        else if (preset.customer === OWN_COMPANY) {
          showToast('Ange företagsnamn under Mer → Fordon och förare så fylls kunden i', {
            tone: 'warn', action: { label: 'Öppna', run: () => { location.hash = '#/settings?visa=fordon'; } },
          });
        }
      }
      const notes = form!.notes.trim();
      if (preset.notes && (!notes || notes === autoNotes.current)) {
        next.notes = preset.notes; autoNotes.current = preset.notes;
        if (preset.notes !== notes) filled.push('anteckning');
      }
    }
    setForm((f) => (f ? { ...f, ...next } : f));
    if (filled.length) showToast(`Ifyllt: ${filled.join(' och ')}`, { tone: 'ok' });
  }
  const changes = diff(trip, form);
  const dirty = Object.keys(changes).length > 0;
  // Tjänsteresa: Skatteverket vill ha ärende och vem som besökts – går inte att spara utan dem.
  const missing = missingInfo({ status: 'closed', classification: form.classification as Classification, purpose: form.purpose, customer: form.customer });
  const blocked = missing.length > 0;
  const needCustomer = customerRequired(form.purpose);
  const wasClassified = cached!.classification !== 'unclassified';
  const endPlace = places.value.find((p) => p.name === trip.end_place);

  function classify(c: Classification) {
    const next = { ...form!, classification: c };
    if (c === 'business' && endPlace) {
      if (!next.customer && endPlace.default_customer) next.customer = endPlace.default_customer;
      if (!next.purpose && endPlace.default_purpose) next.purpose = endPlace.default_purpose;
      if (!next.contact && endPlace.default_contact) next.contact = endPlace.default_contact;
      if (!next.visit_address && endPlace.address) next.visit_address = endPlace.address;
    }
    setForm(next);
    if (c === 'private' && !wasClassified) void save(next);
    if (c === 'business') setTimeout(() => purposeRef.current?.focus(), 250);
  }

  const suggestion = suggestionFor(trip);

  async function acceptIt() {
    if (!suggestion) return;
    const ch = suggestionChanges(trip!, suggestion);
    const next = { ...form!, ...Object.fromEntries(Object.entries(ch).map(([k, v]) => [k, v ?? ''])) } as Form;
    setForm(next);
    await acceptSuggestion(cached!, suggestion);
    if (suggestion.classification === 'business' && !next.purpose) setTimeout(() => purposeRef.current?.focus(), 250);
  }

  async function save(f: Form = form!) {
    const ch = diff(trip!, f);
    if (!Object.keys(ch).length) return;
    if (missingInfo({ status: 'closed', classification: f.classification as Classification, purpose: f.purpose, customer: f.customer }).length) return;
    await saveTrip(cached!, ch, reason || undefined);
    setReason('');
    showToast(online.value ? 'Sparat' : 'Sparat – synkas vid kontakt med servern', { tone: 'ok' });
  }

  function saveAsPlace() {
    if (trip!.end.lat == null || trip!.end.lon == null) return;
    // Öppnar platsens sida ifylld; där kan läget, radien och uppgifterna justeras innan den sparas.
    location.hash = newPlaceHref({
      lat: trip!.end.lat, lon: trip!.end.lon, address: trip!.end_address_auto,
      name: form!.customer || null, customer: form!.customer || null, purpose: form!.purpose || null,
      contact: form!.contact || null, kind: form!.classification === 'business' ? 'customer' : 'other',
    });
  }

  const c = form.classification as Classification;

  return (
    <div class="page detail">
      <div class="detail-map">
        <RouteMap route={trip.route ?? trip.route_preview} gaps={trip.gaps} stops={trip.stops} start={trip.start} end={trip.end}
          tolls={trip.tolls} />
        <div class="detail-top">
          <a class="icon-btn glass" href="#/trips" aria-label="Tillbaka"><IconChevronLeft /></a>
          <StatusPill />
        </div>
      </div>

      <div class="detail-sheet">
        <div class="detail-head">
          <div>
            <div class="eyebrow">{date(trip.start_ts)}</div>
            <h1>{time(trip.start_ts)}–{trip.status === 'open' ? 'pågår' : time(trip.end_ts)}</h1>
          </div>
          <Badge c={trip.classification} long />
        </div>
        {hasPending(trip.id) && <p class="pending-note">Ändringar väntar på synk</p>}

        <div class="timeline">
          <div class="tl-row"><span class="tl-dot start" /><div><div class="tl-place">{place(trip.start_address, trip.start)}</div>{trip.start_place && <div class="tl-sub">{trip.start_place}</div>}</div></div>
          <div class="tl-row"><span class="tl-dot end" /><div><div class="tl-place">{place(trip.end_address, trip.end)}</div>{trip.end_place && <div class="tl-sub">{trip.end_place}</div>}</div></div>
        </div>

        <div class="tiles">
          <div class="tile"><IconRoute size={18} /><strong>{km(trip.distance_km)}</strong><span>Sträcka</span></div>
          <div class="tile"><IconClock size={18} /><strong>{duration(trip.duration_s)}</strong><span>Körtid</span></div>
          <div class="tile"><IconSpeed size={18} /><strong>{num0(trip.avg_speed_kmh)}<small> km/h</small></strong><span>Snitt · max {num0(trip.max_speed_kmh)}</span></div>
        </div>
        {trip.gap_distance_km > 0.05 && <p class="muted small center">{km(trip.gap_distance_km)} kördes utan GPS-täckning (t.ex. tunnel) – streckat på kartan.</p>}
        {trip.walk_m ? <p class="muted small center">Avslutad vid bilen – promenaden därifrån ({Math.round(trip.walk_m)} m) räknas inte.</p> : null}

        <Card title="Typ av resa">
          {suggestion && c === 'unclassified' && (
            <div class={`csug ${suggestion.classification}`}>
              <span class="csug-text">Förslag: <strong>{suggestion.classification === 'business' ? 'Tjänsteresa' : 'Privatresa'}
                {[suggestion.customer, suggestion.purpose].filter(Boolean).length ? ` · ${[suggestion.customer, suggestion.purpose].filter(Boolean).join(', ')}` : ''}</strong>
                <span class="csug-basis">{suggestion.basis}</span></span>
              <button class="csug-btn" onClick={() => void acceptIt()}><IconCheck size={16} />Godkänn</button>
            </div>
          )}
          <div class="class-picker">
            <button class={`class-opt business ${c === 'business' ? 'on' : ''}`} onClick={() => classify('business')}>
              <IconBriefcase size={22} /><span>Tjänst</span>{c === 'business' && <IconCheck size={18} class="opt-check" />}
            </button>
            <button class={`class-opt private ${c === 'private' ? 'on' : ''}`} onClick={() => classify('private')}>
              <IconUser size={22} /><span>Privat</span>{c === 'private' && <IconCheck size={18} class="opt-check" />}
            </button>
          </div>
          {c === 'business' && (
            <div class="form reveal">
              <Field label="Syfte / ärende" required hint={!form.purpose.trim() ? 'Krävs – vad gällde resan? (t.ex. servicebesök, möte, leverans)' : undefined} warn>
                <Combo inputRef={purposeRef} label="Syfte / ärende" value={form.purpose} onChange={setPurpose} options={sugg.purpose} placeholder="t.ex. Servicebesök"
                  onAdd={(v) => { void savePurposes([...presetPurposes.value, newPreset(v)]); setV('purpose')(v); showToast(`”${v}” finns nu i listan`, { tone: 'ok' }); }} />
              </Field>
              <Field label={needCustomer ? 'Kund / företag' : 'Kund / företag (frivilligt)'} required={needCustomer} hint={needCustomer && !form.customer.trim() ? 'Krävs – vilket företag eller vilken kund besökte du?' : undefined} warn><Combo label="Kund / företag" value={form.customer} onChange={setV('customer')} options={sugg.customer} placeholder="Företagsnamn" /></Field>
              <Field label="Besöksadress"><Combo label="Besöksadress" value={form.visit_address} onChange={setV('visit_address')} options={sugg.visit_address} placeholder={trip.end_address ?? 'Adress'} /></Field>
              <Field label="Kontaktperson"><Combo label="Kontaktperson" value={form.contact} onChange={setV('contact')} options={sugg.contact} placeholder="Namn" /></Field>
            </div>
          )}
          <div class="form">
            <Field label={c === 'private' ? 'Anteckningar (frivilligt)' : 'Anteckningar'}>
              <textarea rows={2} value={form.notes} onInput={set('notes')} placeholder="Valfritt" />
            </Field>
          </div>
        </Card>

        <TollCard trip={trip} />

        {trip.stops?.length ? <StopsCard trip={trip} onSplit={() => void unmergeTrip(trip.id)} /> : null}
        <MergeCard trip={trip} onMerge={() => void mergeWithNext(trip.id)} />

        <details class="card disclosure">
          <summary><span>Mätarställning och korrigeringar</span></summary>
          <div class="form">
            <div class="row2">
              <Field label="Mätare start (km)">
                <input inputMode="numeric" value={form.odometer_start} onInput={set('odometer_start')} placeholder={est?.start != null ? `≈ ${num0(est.start)}` : ''} />
              </Field>
              <Field label="Mätare slut (km)">
                <input inputMode="numeric" value={form.odometer_end} onInput={set('odometer_end')} placeholder={est?.end != null ? `≈ ${num0(est.end)}` : ''} />
              </Field>
            </div>
            {est?.start != null && !form.odometer_start && <small class="muted">≈ beräknat från senaste mätarställning och körd sträcka.</small>}
            <Field label="Startadress (korrigering)"><input value={form.start_address} onInput={set('start_address')} placeholder={trip.start_address_auto ?? ''} /></Field>
            <Field label="Slutadress (korrigering)"><input value={form.end_address} onInput={set('end_address')} placeholder={trip.end_address_auto ?? ''} /></Field>
            <Field label="Korrigerad körsträcka (km)" hint={`GPS: ${km(trip.gps_distance_km)}. Lämna tomt för att använda GPS-värdet.`}>
              <input inputMode="decimal" value={form.distance_km_override} onInput={set('distance_km_override')} />
            </Field>
            <Field label="Förare"><input value={form.driver} onInput={set('driver')} /></Field>
            {trip.end.lat != null && <button class="btn-ghost" onClick={saveAsPlace}><IconPin size={18} />Spara slutpunkten som plats</button>}
          </div>
        </details>

        {dirty && wasClassified && (
          <Card>
            <Field label="Orsak till ändring (loggas)"><input value={reason} onInput={(e) => setReason((e.target as HTMLInputElement).value)} placeholder="t.ex. fel klassad" /></Field>
          </Card>
        )}

        <details class="card disclosure">
          <summary><span><IconHistory size={18} />Ändringshistorik</span></summary>
          {history.length === 0 ? <p class="muted small">Inga ändringar ännu.</p> : (
            <ol class="history">
              {history.map((h) => (
                <li key={h.id} class={h.pending ? 'hist-pending' : ''}>
                  <div class="h-top"><strong>{FIELD_LABEL[h.field] ?? h.field}</strong><span>{h.pending ? 'Väntar på synk' : dateTime(h.ts)}</span></div>
                  <div class="h-change">{!h.pending && <><s>{VALUE_LABEL[h.old_value ?? ''] ?? h.old_value ?? '–'}</s> → </>}{VALUE_LABEL[h.new_value ?? ''] ?? h.new_value ?? '–'}</div>
                  {h.reason && <div class="h-reason">{h.reason}</div>}
                </li>
              ))}
            </ol>
          )}
        </details>
        {wide && <TripDiag tripId={trip.id} />}
      </div>

      <div class={`savebar ${dirty ? 'show' : ''}`}>
        {blocked && <p class="save-hint">Fyll i {missing.join(' och ')} för att spara tjänsteresan</p>}
        <button class="btn-primary block" disabled={!dirty || blocked} onClick={() => save()}>Spara ändringar</button>
      </div>
    </div>
  );
}
