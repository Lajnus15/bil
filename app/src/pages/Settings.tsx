import { useEffect, useState } from 'preact/hooks';
import { Card, Empty, Field } from '../components/ui';
import { api, downloadUrl, setToken } from '../lib/api';
import { dateTime } from '../lib/format';
import { kvGet, kvSet } from '../lib/db';
import { discardOp, forceOp, lastSync, loggedIn, online, outbox, pendingCount, problemOps, savePlace, saveVehicle, status, sync } from '../lib/store';
import type { Place, Vehicle } from '../lib/types';

const KIND: Record<string, string> = { home: 'Hem', office: 'Kontor', customer: 'Kund', other: 'Övrigt' };
const OP_LABEL: Record<string, string> = { trip_patch: 'Ändring av resa', odometer: 'Mätarställning', vehicle: 'Fordon', place: 'Plats', geocode: 'Adress' };

function VehicleCard() {
  const [v, setV] = useState<Vehicle | null>(null);
  const [f, setF] = useState({ registration: '', description: '', default_driver: '', company: '' });
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const apply = (x: Vehicle) => { setV(x); setF({ registration: x.registration ?? '', description: x.description ?? '', default_driver: x.default_driver ?? '', company: x.company ?? '' }); };
    api<Vehicle>('vehicle').then((x) => { apply(x); void kvSet('vehicle', x); }).catch(async () => { const x = await kvGet<Vehicle>('vehicle'); if (x) apply(x); });
  }, []);
  const set = (k: keyof typeof f) => (e: Event) => { setSaved(false); setF({ ...f, [k]: (e.target as HTMLInputElement).value }); };
  async function save() {
    const changes: Record<string, string | null> = {};
    for (const k of Object.keys(f) as (keyof typeof f)[]) if ((v?.[k] ?? '') !== f[k]) changes[k] = f[k] || null;
    if (Object.keys(changes).length) { await saveVehicle(changes); setSaved(true); }
  }
  return (
    <Card title="Fordon och förare">
      <div class="form">
        <Field label="Registreringsnummer"><input value={f.registration} onInput={set('registration')} autoCapitalize="characters" /></Field>
        <Field label="Fordon (märke/modell)"><input value={f.description} onInput={set('description')} /></Field>
        <Field label="Förare (standard för nya resor)"><input value={f.default_driver} onInput={set('default_driver')} /></Field>
        <Field label="Företag"><input value={f.company} onInput={set('company')} /></Field>
        <div class="buttons"><button class="primary" onClick={save}>Spara</button>{saved && <span class="ok">Sparat</span>}</div>
      </div>
    </Card>
  );
}

const emptyPlace = { name: '', kind: 'customer', address: '', lat: '', lon: '', radius_m: '150', default_customer: '', default_purpose: '', default_contact: '' };

function PlacesCard() {
  const [places, setPlaces] = useState<Place[]>([]);
  const [edit, setEdit] = useState<null | { id?: number; f: typeof emptyPlace }>(null);
  const [msg, setMsg] = useState('');
  const load = () => api<Place[]>('places').then((p) => { setPlaces(p); void kvSet('places', p); })
    .catch(async () => setPlaces((await kvGet<Place[]>('places')) ?? []));
  useEffect(() => { void load(); }, [outbox.value.filter((o) => o.kind === 'place').length]);

  function here() {
    if (!navigator.geolocation) return setMsg('Telefonens position är inte tillgänglig.');
    navigator.geolocation.getCurrentPosition(
      (p) => setEdit((e) => e && { ...e, f: { ...e.f, lat: p.coords.latitude.toFixed(6), lon: p.coords.longitude.toFixed(6) } }),
      () => setMsg('Kunde inte hämta position.'), { enableHighAccuracy: true, timeout: 15000 });
  }
  async function save() {
    if (!edit) return;
    const f = edit.f;
    const lat = Number(f.lat.replace(',', '.')), lon = Number(f.lon.replace(',', '.'));
    if (!f.name || !isFinite(lat) || !isFinite(lon) || !f.lat || !f.lon) return setMsg('Namn och position krävs.');
    await savePlace({ ...f, lat, lon, radius_m: Number(f.radius_m) || 150 }, edit.id);
    setEdit(null); setMsg('Platsen sparas.');
  }
  async function remove(p: Place) {
    if (!confirm(`Ta bort ${p.name}?`)) return;
    await savePlace({ active: false }, p.id);
  }
  const set = (k: keyof typeof emptyPlace) => (e: Event) => setEdit((x) => x && { ...x, f: { ...x.f, [k]: (e.target as HTMLInputElement).value } });

  return (
    <Card title="Sparade platser" actions={!edit && <button class="small" onClick={() => setEdit({ f: { ...emptyPlace } })}>+ Ny</button>}>
      <p class="muted small">Resor som startar eller slutar inom platsens radie får adress automatiskt (helt offline). Kundplatser fyller i kund och syfte vid tjänsteresa.</p>
      {msg && <p class="small ok">{msg}</p>}
      {edit && (
        <div class="form">
          <Field label="Namn"><input value={edit.f.name} onInput={set('name')} /></Field>
          <Field label="Typ">
            <select value={edit.f.kind} onChange={set('kind')}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </Field>
          <Field label="Adress"><input value={edit.f.address} onInput={set('address')} /></Field>
          <div class="row2">
            <Field label="Latitud"><input inputMode="decimal" value={edit.f.lat} onInput={set('lat')} /></Field>
            <Field label="Longitud"><input inputMode="decimal" value={edit.f.lon} onInput={set('lon')} /></Field>
          </div>
          <button class="link" onClick={here}>Använd telefonens position</button>
          <Field label="Radie (meter)"><input inputMode="numeric" value={edit.f.radius_m} onInput={set('radius_m')} /></Field>
          <Field label="Standardkund"><input value={edit.f.default_customer} onInput={set('default_customer')} /></Field>
          <Field label="Standardsyfte"><input value={edit.f.default_purpose} onInput={set('default_purpose')} /></Field>
          <Field label="Kontaktperson"><input value={edit.f.default_contact} onInput={set('default_contact')} /></Field>
          <div class="buttons"><button class="primary" onClick={save}>Spara plats</button><button onClick={() => setEdit(null)}>Avbryt</button></div>
        </div>
      )}
      {!edit && (places.length === 0 ? <Empty>Inga sparade platser.</Empty> : (
        <ul class="places">
          {places.map((p) => (
            <li key={p.id}>
              <div><strong>{p.name}</strong> <span class="muted small">{KIND[p.kind] ?? p.kind} · {p.radius_m} m</span>
                <div class="small muted">{p.address || `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`}</div></div>
              <div class="row-actions">
                <button class="small" onClick={() => setEdit({ id: p.id, f: {
                  name: p.name, kind: p.kind, address: p.address ?? '', lat: String(p.lat), lon: String(p.lon), radius_m: String(p.radius_m),
                  default_customer: p.default_customer ?? '', default_purpose: p.default_purpose ?? '', default_contact: p.default_contact ?? '' } })}>Ändra</button>
                <button class="small danger" onClick={() => remove(p)}>Ta bort</button>
              </div>
            </li>
          ))}
        </ul>
      ))}
    </Card>
  );
}

function SyncCard() {
  const probs = problemOps.value;
  return (
    <Card title="Synkronisering">
      <ul class="kv">
        <li><span>Anslutning</span><strong>{online.value ? 'Ansluten' : online.value === false ? 'Inte ansluten' : '…'}</strong></li>
        <li><span>Senast synkad</span><strong>{lastSync.value ? dateTime(lastSync.value) : 'aldrig'}</strong></li>
        <li><span>Väntande ändringar</span><strong>{pendingCount.value}</strong></li>
      </ul>
      <div class="buttons"><button onClick={() => void sync(true)}>Synka nu</button></div>
      {probs.length > 0 && <h3>Behöver åtgärdas</h3>}
      {probs.map((op) => (
        <div class="problem" key={op.op_id}>
          <strong>{OP_LABEL[op.kind]}{op.trip_id ? ` (resa ${op.trip_id})` : ''}</strong>
          {op.state === 'conflict' ? (
            <p class="small">Ändrades samtidigt på annat håll ({op.conflict?.fields.join(', ')}). Din ändring: {JSON.stringify(op.payload.changes)}</p>
          ) : <p class="small">Fel: {op.error}</p>}
          <div class="buttons">
            {op.state === 'conflict' && <button class="small" onClick={() => forceOp(op)}>Använd min ändring</button>}
            <button class="small danger" onClick={() => discardOp(op)}>Släng min ändring</button>
          </div>
        </div>
      ))}
    </Card>
  );
}

function DeviceCard() {
  const st = status.value;
  const lg = st?.logger;
  return (
    <Card title="Bilenhet (Raspberry Pi)">
      {!st ? <Empty>Ingen kontakt.</Empty> : (
        <ul class="kv">
          <li><span>Loggning</span><strong>{lg?.running ? 'aktiv' : 'stoppad'}</strong></li>
          <li><span>GPS</span><strong>{lg?.has_fix ? `fix, ${lg.satellites ?? '?'} sat.` : 'ingen fix'}</strong></li>
          <li><span>GPS-tid</span><strong>{lg?.gps_time ? dateTime(lg.gps_time) : '–'}</strong></li>
          <li><span>Resor / punkter</span><strong>{st.trip_count} / {st.point_count}</strong></li>
          <li><span>Databas</span><strong>{st.db_size_mb} MB</strong></li>
          <li><span>Ledigt utrymme</span><strong>{Math.round(st.disk_free_mb / 1000)} av {Math.round(st.disk_total_mb / 1000)} GB</strong></li>
          <li><span>Senaste backup</span><strong>{st.last_backup?.replace(/^korjournal-|\.db$/g, '') ?? '–'} ({st.backup_count} st)</strong></li>
          {st.last_power_loss && <li><span>Senaste strömavbrott</span><strong>{dateTime(st.last_power_loss)}</strong></li>}
        </ul>
      )}
      <div class="buttons">
        {online.value && <a class="button" href={downloadUrl('backup/export')} download>Ladda ner fullständig säkerhetskopia</a>}
        <a class="button" href="api/ca.crt" download>CA-certifikat</a>
      </div>
    </Card>
  );
}

export function Settings() {
  return (
    <div class="page">
      <h1>Inställningar</h1>
      <SyncCard />
      <VehicleCard />
      <PlacesCard />
      <DeviceCard />
      <Card title="Konto">
        <button class="danger" onClick={() => { if (confirm('Logga ut från appen? Osynkade ändringar finns kvar i telefonen.')) { setToken(null); loggedIn.value = false; } }}>Logga ut</button>
      </Card>
    </div>
  );
}
