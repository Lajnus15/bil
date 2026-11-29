import { useEffect, useState } from 'preact/hooks';
import { Card, Empty, Field, ListRow, PageHeader } from '../components/ui';
import { IconAlert, IconGpsReceiver, IconDatabase, IconPower, IconRoute, IconCar, IconClock, IconDownload, IconLogout, IconPin, IconPlus, IconSatellite, IconShield, IconSync, IconWifi } from '../components/icons';
import { api, apiBlob, setToken } from '../lib/api';
import { appVersionLabel } from '../lib/version';
import { clearPairing, getPairing, isNative, Pi, shortFingerprint } from '../lib/native';
import { download, share } from '../lib/share';
import { BluetoothCard } from '../components/Bluetooth';
import { UpdatesCard } from '../components/Updates';
import { shareToken } from '../lib/native';
import { dateTime, gpsState } from '../lib/format';
import { discardOp, forceOp, lastSync, loggedIn, online, outbox, pendingCount, places, problemOps, savePlace, saveVehicle, showToast, status, sync, vehicle } from '../lib/store';
import type { Place, Vehicle } from '../lib/types';

const KIND: Record<string, string> = { home: 'Hem', office: 'Kontor', customer: 'Kund', other: 'Övrigt' };
const OP_LABEL: Record<string, string> = { trip_patch: 'Ändring av resa', odometer: 'Mätarställning', vehicle: 'Fordon', place: 'Plats', geocode: 'Adress' };

/** Fordonet från den lokala kopian, med ändringar som väntar på synk. */
function currentVehicle(): Vehicle | null {
  let v = vehicle.value;
  for (const op of outbox.value) if (op.kind === 'vehicle' && op.state !== 'failed') v = { ...(v ?? {} as Vehicle), ...op.payload.changes };
  return v;
}

/** Sparade platser från den lokala kopian, med ändringar som väntar på synk. */
function currentPlaces(): (Place & { pending?: boolean })[] {
  let list: (Place & { pending?: boolean })[] = [...places.value];
  let tmp = -1;
  for (const op of outbox.value) {
    if (op.kind !== 'place' || op.state === 'failed') continue;
    if (op.payload.id) list = list.map((p) => (p.id === op.payload.id ? { ...p, ...op.payload.data, pending: true } : p));
    else list.push({ id: tmp--, active: 1, radius_m: 150, kind: 'other', address: null, default_customer: null, default_purpose: null, default_contact: null, ...op.payload.data, pending: true });
  }
  return list.filter((p) => p.active !== 0 && (p.active as unknown) !== false).sort((a, b) => a.name.localeCompare(b.name, 'sv'));
}

function VehicleCard() {
  const v = currentVehicle();
  const [f, setF] = useState({ registration: '', description: '', default_driver: '', company: '' });
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (v && !loaded) {
      setF({ registration: v.registration ?? '', description: v.description ?? '', default_driver: v.default_driver ?? '', company: v.company ?? '' });
      setLoaded(true);
    }
  }, [v, loaded]);
  const set = (k: keyof typeof f) => (e: Event) => setF({ ...f, [k]: (e.target as HTMLInputElement).value });
  const changes: Record<string, string | null> = {};
  for (const k of Object.keys(f) as (keyof typeof f)[]) if ((v?.[k] ?? '') !== f[k]) changes[k] = f[k] || null;
  const dirty = Object.keys(changes).length > 0;
  async function save() {
    await saveVehicle(changes);
    showToast('Fordonsuppgifter sparade', { tone: 'ok' });
  }
  return (
    <Card title="Fordon och förare">
      {v?.registration && <div class="plate" aria-label="Registreringsnummer"><span class="plate-eu">S</span>{v.registration}</div>}
      <div class="form">
        <Field label="Registreringsnummer"><input value={f.registration} onInput={set('registration')} autoCapitalize="characters" placeholder="ABC 123" /></Field>
        <Field label="Fordon"><input value={f.description} onInput={set('description')} placeholder="Märke och modell" /></Field>
        <Field label="Förare (standard för nya resor)"><input value={f.default_driver} onInput={set('default_driver')} /></Field>
        <Field label="Företag"><input value={f.company} onInput={set('company')} /></Field>
        <button class="btn-primary" disabled={!dirty} onClick={save}>Spara</button>
      </div>
    </Card>
  );
}

const emptyPlace = { name: '', kind: 'customer', address: '', lat: '', lon: '', radius_m: '150', default_customer: '', default_purpose: '', default_contact: '' };

function PlacesCard() {
  const list = currentPlaces();
  const [edit, setEdit] = useState<null | { id?: number; f: typeof emptyPlace }>(null);

  function here() {
    if (!navigator.geolocation) return showToast('Telefonens position är inte tillgänglig', { tone: 'warn' });
    navigator.geolocation.getCurrentPosition(
      (p) => setEdit((e) => e && { ...e, f: { ...e.f, lat: p.coords.latitude.toFixed(6), lon: p.coords.longitude.toFixed(6) } }),
      () => showToast('Kunde inte hämta position', { tone: 'warn' }), { enableHighAccuracy: true, timeout: 15000 });
  }
  async function save() {
    if (!edit) return;
    const f = edit.f;
    const lat = Number(f.lat.replace(',', '.')), lon = Number(f.lon.replace(',', '.'));
    if (!f.name || !isFinite(lat) || !isFinite(lon) || !f.lat || !f.lon) return showToast('Namn och position krävs', { tone: 'warn' });
    await savePlace({ ...f, lat, lon, radius_m: Number(f.radius_m) || 150 }, edit.id);
    setEdit(null);
    showToast('Platsen sparad', { tone: 'ok' });
  }
  async function remove(p: Place) {
    if (!confirm(`Ta bort ${p.name}?`)) return;
    await savePlace({ active: false }, p.id);
    setEdit(null);
  }
  const set = (k: keyof typeof emptyPlace) => (e: Event) => setEdit((x) => x && { ...x, f: { ...x.f, [k]: (e.target as HTMLInputElement).value } });

  return (
    <Card title="Sparade platser" actions={!edit && <button class="btn-ghost small" onClick={() => setEdit({ f: { ...emptyPlace } })}><IconPlus size={16} />Ny</button>}>
      <p class="hint">Resor till och från en sparad plats får adress automatiskt – även offline. Kundplatser fyller i kund och syfte.</p>
      {edit ? (
        <div class="form reveal">
          <Field label="Namn"><input value={edit.f.name} onInput={set('name')} /></Field>
          <Field label="Typ">
            <select value={edit.f.kind} onChange={set('kind')}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </Field>
          <Field label="Adress"><input value={edit.f.address} onInput={set('address')} /></Field>
          <div class="row2">
            <Field label="Latitud"><input inputMode="decimal" value={edit.f.lat} onInput={set('lat')} /></Field>
            <Field label="Longitud"><input inputMode="decimal" value={edit.f.lon} onInput={set('lon')} /></Field>
          </div>
          <button class="btn-ghost" onClick={here}><IconPin size={18} />Använd telefonens position</button>
          <Field label="Radie (meter)"><input inputMode="numeric" value={edit.f.radius_m} onInput={set('radius_m')} /></Field>
          <Field label="Standardkund"><input value={edit.f.default_customer} onInput={set('default_customer')} /></Field>
          <Field label="Standardsyfte"><input value={edit.f.default_purpose} onInput={set('default_purpose')} /></Field>
          <Field label="Kontaktperson"><input value={edit.f.default_contact} onInput={set('default_contact')} /></Field>
          <div class="buttons">
            <button class="btn-primary" onClick={save}>Spara plats</button>
            <button class="btn-ghost" onClick={() => setEdit(null)}>Avbryt</button>
            {edit.id && <button class="btn-ghost danger" onClick={() => remove(list.find((p) => p.id === edit.id)!)}>Ta bort</button>}
          </div>
        </div>
      ) : list.length === 0 ? <Empty icon={<IconPin size={26} />}>Inga sparade platser ännu.</Empty> : (
        <div class="list">
          {list.map((p) => (
            <ListRow key={p.id} icon={<IconPin size={18} />} tone={`kind-${p.kind}`}
              label={<><strong>{p.name}</strong><span class="lr-sub">{p.pending ? 'Väntar på synk · ' : ''}{KIND[p.kind] ?? p.kind} · {p.address || `${Number(p.lat).toFixed(4)}, ${Number(p.lon).toFixed(4)}`}</span></>}
              onClick={p.id < 0 ? undefined : () => setEdit({ id: p.id, f: {
                name: p.name, kind: p.kind, address: p.address ?? '', lat: String(p.lat), lon: String(p.lon), radius_m: String(p.radius_m),
                default_customer: p.default_customer ?? '', default_purpose: p.default_purpose ?? '', default_contact: p.default_contact ?? '' } })} />
          ))}
        </div>
      )}
    </Card>
  );
}

function SyncCard() {
  const probs = problemOps.value;
  return (
    <Card title="Synkronisering">
      <div class="list">
        <ListRow icon={<IconWifi size={18} />} label="Anslutning" value={online.value ? 'Ansluten' : online.value === false ? 'Inte ansluten' : '…'} />
        <ListRow icon={<IconClock size={18} />} label="Senast synkad" value={lastSync.value ? dateTime(lastSync.value) : 'aldrig'} />
        <ListRow icon={<IconSync size={18} />} label="Synka nu" value={pendingCount.value ? `${pendingCount.value} väntar` : undefined} onClick={() => void sync(true)} />
      </div>
      {probs.map((op) => (
        <div class="problem" key={op.op_id}>
          <div class="problem-h"><IconAlert size={18} /><strong>{OP_LABEL[op.kind]}{op.trip_id ? ` – resa ${op.trip_id}` : ''}</strong></div>
          {op.state === 'conflict' ? (
            <p class="small">Samma uppgift ändrades på annat håll ({op.conflict?.fields.join(', ')}). Din ändring: {Object.entries(op.payload.changes ?? {}).map(([k, v]) => `${k}: ${v ?? '–'}`).join(', ')}</p>
          ) : <p class="small">Kunde inte sparas: {op.error}</p>}
          <div class="buttons">
            {op.state === 'conflict' && <button class="btn-primary small" onClick={() => forceOp(op)}>Använd min ändring</button>}
            <button class="btn-ghost small danger" onClick={() => discardOp(op)}>Släng min ändring</button>
          </div>
        </div>
      ))}
    </Card>
  );
}

function backupLabel(name: string | null, count: number) {
  const m = name?.match(/(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)/);
  if (!m) return '–';
  // Filnamnet är i UTC.
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  return `${d.toLocaleString('sv-SE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${count} st`;
}

function DeviceCard() {
  const st = status.value;
  const lg = st?.logger;
  return (
    <Card title="Bilenhet">
      {!st ? <p class="muted small">Ingen kontakt med bilenheten.</p> : (
        <div class="list">
          <ListRow icon={<IconCar size={18} />} tone={lg?.running ? 'ok' : 'warn'} label="Loggning" value={lg?.running ? 'Aktiv' : 'Stoppad'} />
          <ListRow icon={<IconSatellite size={18} />} tone={gpsState(lg).tone === 'bad' ? 'warn' : gpsState(lg).tone} label="GPS" value={gpsState(lg).text} />
          {lg?.device?.path && <ListRow icon={<IconGpsReceiver size={18} />} tone="ok" label="GPS-mottagare" value={`${lg.device.path}${lg.device.driver ? ` (${lg.device.driver})` : ''}`} />}
          {gpsState(lg).problem && <p class="gps-problem">Dra ur och sätt i GPS-mottagaren. Hjälper det inte: kör <code>sudo korjournal-admin gps-status</code> på bilenheten.</p>}
          <ListRow icon={<IconClock size={18} />} label="GPS-tid" value={lg?.gps_time ? dateTime(lg.gps_time) : '–'} />
          <ListRow icon={<IconShield size={18} />} label="Senaste backup" value={backupLabel(st.last_backup, st.backup_count)} />
          <ListRow icon={<IconRoute size={18} />} label="Resor / GPS-punkter" value={`${st.trip_count} / ${st.point_count.toLocaleString('sv-SE')}`} />
          <ListRow icon={<IconDatabase size={18} />} label="Lagring" value={`${st.db_size_mb} MB · ${Math.round(st.disk_free_mb / 1000)} GB ledigt`} />
          {st.last_power_loss && <ListRow icon={<IconPower size={18} />} label="Senaste strömavbrott" value={dateTime(st.last_power_loss)} />}
        </div>
      )}
      <div class="buttons">
        {online.value && <BackupButton />}
        {!isNative && <a class="btn-ghost" href="api/ca.crt" download><IconShield size={18} />CA-certifikat</a>}
      </div>
    </Card>
  );
}

function BackupButton() {
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const { blob, filename } = await apiBlob('backup/export');
      const name = filename ?? `korjournal-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      if (isNative) await share(blob, name, 'Körjournal – säkerhetskopia');
      else showToast(await download(blob, name), { tone: 'ok' });
    } catch {
      showToast('Kunde inte hämta säkerhetskopian', { tone: 'warn' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <button class="btn-ghost" disabled={busy} onClick={run}>
      {busy ? <span class="spinner" /> : <IconDownload size={18} />}Fullständig säkerhetskopia
    </button>
  );
}

/** Android-appen: vilken bilenhet appen är parkopplad med. */
function PairingCard() {
  const p = getPairing();
  if (!isNative) return null;
  function unpair() {
    if (!confirm('Koppla från bilenheten? Du behöver parkoppla och logga in igen. Data i telefonen och osynkade ändringar finns kvar.')) return;
    clearPairing();
    setToken(null);
    void shareToken(null);
    void Pi.clearBle();
    loggedIn.value = false;
  }
  return (
    <Card title="Parkopplad bilenhet">
      <div class="list">
        <ListRow icon={<IconShield size={18} />} tone="ok" label="Certifikat" value={p ? shortFingerprint(p.fingerprint) : '–'} />
        <ListRow icon={<IconWifi size={18} />} label="Senaste adress" value={p ? p.host : '–'} />
        <ListRow icon={<IconClock size={18} />} label="Parkopplad" value={p ? dateTime(p.pairedAt) : '–'} />
        {/* Externa länkar öppnas av appen i telefonens webbläsare. */}
        <ListRow icon={<IconDownload size={18} />} label="Sök efter uppdatering av appen"
          href="https://github.com/Lajnus15/bil/releases/latest" />
      </div>
      <div class="buttons"><button class="btn-ghost danger" onClick={unpair}>Koppla från</button></div>
    </Card>
  );
}

function AboutCard() {
  const [pi, setPi] = useState<string | null>(null);
  useEffect(() => {
    api<{ version: string }>('health').then((h) => setPi(h.version)).catch(() => setPi(null));
  }, []);
  return (
    <Card title="Om appen">
      <div class="list">
        <ListRow label="Körjournal" value={appVersionLabel()} />
        <ListRow label="Bilenheten" value={pi ?? (online.value ? '…' : 'ingen kontakt')} />
      </div>
    </Card>
  );
}

export function Settings() {
  // #/settings?visa=bluetooth eller ?visa=uppdateringar → scrolla till kortet.
  useEffect(() => {
    const target = new URLSearchParams(location.hash.split('?')[1] ?? '').get('visa');
    if (target) setTimeout(() => document.getElementById(`kort-${target}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
  }, []);
  return (
    <div class="page">
      <PageHeader title="Inställningar" back="#/" settings={false} />
      <div id="kort-uppdateringar" class="anchor"><UpdatesCard /></div>
      <div id="kort-bluetooth" class="anchor"><BluetoothCard /></div>
      <SyncCard />
      <VehicleCard />
      <PlacesCard />
      <DeviceCard />
      <PairingCard />
      <AboutCard />
      <button class="btn-ghost danger block logout" onClick={() => { if (confirm('Logga ut från appen? Osynkade ändringar finns kvar i telefonen.')) { setToken(null); void shareToken(null); loggedIn.value = false; } }}>
        <IconLogout size={18} />Logga ut
      </button>
      <p class="version-foot">Körjournal {appVersionLabel()}</p>
    </div>
  );
}
