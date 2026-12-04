import { useEffect, useState } from 'preact/hooks';
import { Card, Field, ListRow, PageHeader } from '../components/ui';
import { IconAlert, IconCar, IconChevronRight, IconDoc, IconDatabase, IconRoute, IconClock, IconDownload, IconGlobe, IconLogout, IconPin, IconShield, IconSync, IconWifi } from '../components/icons';
import { api, apiBlob, setToken } from '../lib/api';
import { appVersionLabel } from '../lib/version';
import { isNative } from '../lib/native';
import { download, share } from '../lib/share';
import { currentPlaces } from '../lib/places';
import { forgetServer, ServerCard } from '../components/ServerCard';
import { ImportCard } from '../components/ImportCard';
import { BeaconCard } from '../components/BeaconCard';
import { AppUpdateCard, ServerUpdateCard } from '../components/Updates';
import { backupTime, dateTime, num0, num1 } from '../lib/format';
import { discardOp, forceOp, lastSync, loggedIn, online, outbox, pendingCount, problemOps, saveVehicle, showToast, status, sync, vehicle } from '../lib/store';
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
    <Card title="Fordon och förare" fold icon={<IconCar size={18} />} tone={v?.registration ? undefined : 'warn'}
      summary={v?.registration ? [v.registration, v.description, v.default_driver].filter(Boolean).join(' · ') : 'Ange registreringsnummer'}>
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
    <a class="card fold fold-link" href="#/places">
      <span class="fold-h">
        <span class="lr-icon"><IconPin size={18} /></span>
        <span class="fold-title"><h2>Sparade platser</h2><span class="fold-sum">{n ? `${n} st – hem, kontor och kunder` : 'Inga ännu'}</span></span>
        <IconChevronRight size={18} class="fold-chev" />
      </span>
    </a>
  );
}

function SyncCard() {
  const probs = problemOps.value;
  return (
    <Card title="Synkronisering" fold icon={<IconSync size={18} />} open={probs.length > 0} tone={probs.length || online.value === false ? 'warn' : undefined}
      summary={probs.length ? `${probs.length} ändring${probs.length > 1 ? 'ar' : ''} behöver åtgärdas`
        : `${online.value ? 'Ansluten' : online.value === false ? 'Inte ansluten' : '…'} · synkad ${lastSync.value ? dateTime(lastSync.value) : 'aldrig'}${pendingCount.value ? ` · ${pendingCount.value} väntar` : ''}`}>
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

function DataCard() {
  const st = status.value;
  return (
    <Card title="Data och säkerhetskopior" fold icon={<IconShield size={18} />} summary={st ? `Säkerhetskopia ${backupLabel(st.last_backup, st.backup_count)}` : 'Ingen kontakt med servern'}>
      {!st ? <p class="muted small">Ingen kontakt med servern.</p> : (
        <div class="list">
          <ListRow icon={<IconShield size={18} />} label="Senaste säkerhetskopia" value={backupLabel(st.last_backup, st.backup_count)} />
          <ListRow icon={<IconRoute size={18} />} label="Resor / GPS-punkter" value={`${num0(st.trip_count)} / ${num0(st.point_count)}`} />
          <ListRow icon={<IconDatabase size={18} />} label="Lagring" value={`${num1(st.db_size_mb)} MB · ${num0(st.disk_free_mb / 1000)} GB ledigt`} />
        </div>
      )}
      <div class="buttons">{online.value && <BackupButton />}</div>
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

function AboutCard() {
  const [server, setServer] = useState<string | null>(null);
  useEffect(() => {
    api<{ version: string }>('health').then((h) => setServer(h.version)).catch(() => setServer(null));
  }, []);
  return (
    <Card title="Om körjournalen" fold icon={<IconDoc size={18} />} summary={`${isNative ? 'Appen' : 'Webben'} ${appVersionLabel()}${server ? ` · servern ${server}` : ''}`}>
      <div class="list">
        <ListRow icon={<IconDownload size={18} />} label={isNative ? 'Appen' : 'Webbgränssnittet'} value={appVersionLabel()} />
        <ListRow icon={<IconGlobe size={18} />} label="Servern" value={server ?? (online.value ? '…' : 'ingen kontakt')} />
        {/* Externa länkar öppnas av appen i telefonens webbläsare. */}
        {isNative && <ListRow icon={<IconDownload size={18} />} label="Alla versioner" href="https://github.com/Lajnus15/bil/releases/latest" />}
      </div>
    </Card>
  );
}

function logout() {
  if (!confirm(isNative ? 'Logga ut från appen? Telefonen slutar då också att logga körningar tills du loggar in igen. Osynkade ändringar finns kvar i telefonen.'
    : 'Logga ut? Osynkade ändringar finns kvar i webbläsaren.')) return;
  // Inloggningen blir ogiltig även på servern (går det inte, t.ex. utan nät, försvinner den ändå här).
  void api('auth/logout', { method: 'POST' }).catch(() => undefined);
  setToken(null);
  if (isNative) forgetServer();
  loggedIn.value = false;
}

export function Settings() {
  // #/settings?visa=beacon eller ?visa=uppdateringar → scrolla till kortet.
  useEffect(() => {
    const target = new URLSearchParams(location.hash.split('?')[1] ?? '').get('visa');
    if (!target) return;
    setTimeout(() => {
      const el = document.getElementById(`kort-${target}`);
      el?.querySelectorAll('.fold').forEach((d) => d.dispatchEvent(new Event('fold:open')));
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 150);
  }, []);
  return (
    <div class="page">
      <PageHeader title="Mer" subtitle={isNative ? 'Inställningar, beaconen i bilen och appen.' : 'Inställningar och servern.'} />
      <div class="cols2">
        <div class="col">
          <div id="kort-beacon" class="anchor"><BeaconCard /></div>
          <SyncCard />
          {!isNative && <ImportCard />}
          <VehicleCard />
          <PlacesRow />
        </div>
        <div class="col">
          <div id="kort-uppdateringar" class="anchor"><AppUpdateCard /><ServerUpdateCard /></div>
          <div id="kort-server" class="anchor"><ServerCard /></div>
          <DataCard />
          <AboutCard />
        </div>
      </div>
      <button class="btn-ghost danger block logout" onClick={logout}>
        <IconLogout size={18} />Logga ut
      </button>
      <p class="version-foot">Körjournal {appVersionLabel()}</p>
    </div>
  );
}
