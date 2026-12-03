import { useEffect, useState } from 'preact/hooks';
import { Card, Field, ListRow, PageHeader, Segmented } from '../components/ui';
import { IconAlert, IconGpsReceiver, IconDatabase, IconPower, IconRoute, IconCar, IconClock, IconDownload, IconLogout, IconPin, IconSatellite, IconShield, IconSync, IconWifi } from '../components/icons';
import { api, apiBlob, setToken } from '../lib/api';
import { appVersionLabel } from '../lib/version';
import { clearPairing, getPairing, isNative, Pi, shortFingerprint } from '../lib/native';
import { download, share } from '../lib/share';
import { currentPlaces } from '../lib/places';
import { BluetoothCard } from '../components/Bluetooth';
import { BtInternetCard } from '../components/BtInternet';
import { ServerCard } from '../components/ServerCard';
import { ImportCard } from '../components/ImportCard';
import { MapStyleCard } from '../components/MapStyleCard';
import { BeaconCard } from '../components/BeaconCard';
import { hasCarUnit } from '../lib/beacon';
import { ServerUpdateCard, UpdatesCard } from '../components/Updates';
import { shareToken } from '../lib/native';
import { backupTime, dateTime, gpsState, num0, num1 } from '../lib/format';
import { discardOp, forceOp, onServerWeb, lastSync, loggedIn, online, outbox, pendingCount, problemOps, saveVehicle, showToast, status, sync, vehicle } from '../lib/store';
import type { Vehicle } from '../lib/types';

const OP_LABEL: Record<string, string> = { trip_patch: 'Ändring av resa', odometer: 'Mätarställning', vehicle: 'Fordon', place: 'Plats', geocode: 'Adress', merge: 'Slå ihop resor', unmerge: 'Dela upp resa' };

/** Fordonet från den lokala kopian, med ändringar som väntar på synk. */
function currentVehicle(): Vehicle | null {
  let v = vehicle.value;
  for (const op of outbox.value) if (op.kind === 'vehicle' && op.state !== 'failed') v = { ...(v ?? {} as Vehicle), ...op.payload.changes };
  return v;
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

function PlacesRow() {
  const n = currentPlaces().length;
  return (
    <Card title="Sparade platser">
      <p class="hint">Resor till och från hem, kontor och kunder får adress, kund och syfte automatiskt.</p>
      <div class="list">
        <ListRow icon={<IconPin size={18} />} tone="ok" label="Hantera platser" value={n ? `${n} st` : 'Inga ännu'} href="#/places" />
      </div>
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
  const t = backupTime(name);
  return t ? `${dateTime(t)} · ${count} st` : '–';
}

function DeviceCard() {
  const st = status.value;
  const lg = st?.logger;
  return (
    <Card title="Bilenheten">
      {!st ? <p class="muted small">Ingen kontakt med bilenheten.</p> : (
        <div class="list">
          <ListRow icon={<IconCar size={18} />} tone={lg?.running ? 'ok' : 'warn'} label="Loggning" value={lg?.running ? 'Aktiv' : 'Stoppad'} />
          <ListRow icon={<IconSatellite size={18} />} tone={gpsState(lg).tone === 'bad' ? 'warn' : gpsState(lg).tone} label="GPS" value={gpsState(lg).text} />
          {lg?.device?.path && <ListRow icon={<IconGpsReceiver size={18} />} tone="ok" label="GPS-mottagare"
            value={`${lg.device.path}${lg.device.driver ? ` (${lg.device.driver})` : ''}${lg.device.rate_hz ? ` · ${num1(lg.device.rate_hz).replace(',0', '')} Hz` : ''}`} />}
          {lg?.ttff && <ListRow icon={<IconClock size={18} />} tone={lg.ttff.s <= 60 ? 'ok' : 'warn'} label="Tid till GPS-fix"
            value={`${fmtTtff(lg.ttff.s)} · senaste start${lg.ttff.assisted ? ' · med GPS-hjälp' : ''}`} />}
          {online.value && !onServerWeb.value && <GpsRate actual={lg?.device?.rate_hz ?? null} />}
          {gpsState(lg).problem && <p class="gps-problem">Dra ur och sätt i GPS-mottagaren. Hjälper det inte: kör <code>sudo korjournal-admin gps-status</code> på bilenheten.</p>}
          <ListRow icon={<IconClock size={18} />} label="GPS-tid" value={lg?.gps_time ? dateTime(lg.gps_time) : '–'} />
          <ListRow icon={<IconShield size={18} />} label="Senaste säkerhetskopia" value={backupLabel(st.last_backup, st.backup_count)} />
          <ListRow icon={<IconRoute size={18} />} label="Resor / GPS-punkter" value={`${num0(st.trip_count)} / ${num0(st.point_count)}`} />
          <ListRow icon={<IconDatabase size={18} />} label="Lagring" value={`${num1(st.db_size_mb)} MB · ${num0(st.disk_free_mb / 1000)} GB ledigt`} />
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

/** Hur ofta GPS:en ger en position. Bilenheten ställer in mottagaren varje gång den kopplas in. */
const fmtTtff = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);

function GpsRate({ actual }: { actual: number | null }) {
  const [rate, setRate] = useState<number | null>(null);
  useEffect(() => { api<{ rate_hz: number }>('system/gps', { target: 'pi' }).then((r) => setRate(r.rate_hz)).catch(() => setRate(null)); }, []);
  if (rate == null) return null;
  async function choose(v: string) {
    const hz = Number(v);
    setRate(hz);
    try {
      await api('system/gps', { method: 'PUT', json: { rate_hz: hz }, target: 'pi' });
      showToast(`GPS:en ställs in på ${hz} Hz`, { tone: 'ok' });
    } catch {
      showToast('Kunde inte ändra GPS-frekvensen', { tone: 'warn' });
    }
  }
  const differs = actual != null && Math.abs(actual - rate) > 0.01;
  return (
    <div class="gps-rate">
      <div class="field-label">Uppdateringsfrekvens</div>
      <Segmented label="Uppdateringsfrekvens" value={String(rate)} onChange={choose}
        options={[['1', '1 Hz'], ['2', '2 Hz'], ['5', '5 Hz']] as const} />
      <p class="small muted">Positioner per sekund under körning. 2 Hz ger mjukare rutter; 5 Hz mest data för liten nytta.
        {differs ? ` Mottagaren kör just nu ${num1(actual!).replace(',0', '')} Hz – ändringen görs inom en halv minut när bilen är igång.` : ''}</p>
    </div>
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
    api<{ version: string }>('health', { target: 'pi' }).then((h) => setPi(h.version)).catch(() => setPi(null));
  }, []);
  return (
    <Card title="Om appen">
      <div class="list">
        <ListRow icon={<IconDownload size={18} />} label="Appen" value={appVersionLabel()} />
        {(!isNative || hasCarUnit()) && <ListRow icon={<IconCar size={18} />} label="Bilenheten" value={pi ?? (online.value ? '…' : 'ingen kontakt')} />}
      </div>
    </Card>
  );
}

export function Settings() {
  const car = hasCarUnit();
  // #/settings?visa=bluetooth eller ?visa=uppdateringar → scrolla till kortet.
  useEffect(() => {
    const target = new URLSearchParams(location.hash.split('?')[1] ?? '').get('visa');
    if (target) setTimeout(() => document.getElementById(`kort-${target}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
  }, []);
  return (
    <div class="page">
      <PageHeader title="Mer" subtitle="Inställningar, bilenheten och appen." />
      {!onServerWeb.value && <>
        <div id="kort-uppdateringar" class="anchor"><UpdatesCard /></div>
        {(!isNative || car) && <div id="kort-bluetooth" class="anchor"><BluetoothCard /></div>}
        {(!isNative || car) && <div id="kort-internet" class="anchor"><BtInternetCard /></div>}
      </>}
      <div class="cols">
      {onServerWeb.value && <Card title="Server"><p class="hint">Du använder körjournalen på servern (huvudlagret). Bilenhetens
        inställningar – uppdateringar, Bluetooth och GPS – görs i appen i telefonen.</p></Card>}
      {onServerWeb.value && <ImportCard />}
      {onServerWeb.value && <div id="kort-uppdateringar" class="anchor"><ServerUpdateCard /></div>}
      <SyncCard />
      <div id="kort-server" class="anchor"><ServerCard /></div>
      <div id="kort-beacon" class="anchor"><BeaconCard /></div>
      <VehicleCard />
      <PlacesRow />
      <MapStyleCard />
      {(!isNative || car) && <DeviceCard />}
      {car && <PairingCard />}
      <AboutCard />
      </div>
      <button class="btn-ghost danger block logout" onClick={() => { if (confirm('Logga ut från appen? Osynkade ändringar finns kvar i telefonen.')) { setToken(null); void shareToken(null); loggedIn.value = false; } }}>
        <IconLogout size={18} />Logga ut
      </button>
      <p class="version-foot">Körjournal {appVersionLabel()}</p>
    </div>
  );
}
