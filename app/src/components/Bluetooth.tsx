/** Android-appen: aktivera och visa Bluetooth-synk med bilenheten. */
import { useEffect, useState } from 'preact/hooks';
import { api, getToken } from '../lib/api';
import { isNative, Pi, type BleStatus } from '../lib/native';
import { showToast } from '../lib/store';
import { Card, ListRow } from './ui';
import { IconBell, IconCheck, IconClock, IconSync, IconWifi } from './icons';

type StepState = 'todo' | 'busy' | 'ok' | 'fail';
interface Step { label: string; state: StepState; note?: string }

/** Steg: behörigheter → nyckel från bilenheten (via surfzonen) → test via Bluetooth → koppling för bakgrundssynk. */
export async function enableBluetooth(onStep: (steps: Step[]) => void): Promise<boolean> {
  const steps: Step[] = [
    { label: 'Behörighet för Bluetooth och notiser', state: 'todo' },
    { label: 'Krypteringsnyckel från bilenheten', state: 'todo' },
    { label: 'Test av Bluetooth-anslutningen', state: 'todo' },
    { label: 'Automatisk synk när du sätter dig i bilen', state: 'todo' },
  ];
  const set = (i: number, state: StepState, note?: string) => { steps[i] = { ...steps[i], state, note }; onStep([...steps]); };

  set(0, 'busy');
  const perm = await Pi.requestBlePermissions().catch(() => ({ bluetooth: false, notifications: false }));
  if (!perm.bluetooth) { set(0, 'fail', 'Bluetooth-behörighet nekades. Tillåt "Enheter i närheten" för Körjournal i telefonens inställningar.'); return false; }
  set(0, 'ok', perm.notifications ? undefined : 'Notiser är avstängda – du får ingen avisering om nya resor.');

  set(1, 'busy');
  const st = await Pi.bleStatus();
  if (!st.configured) {
    try {
      const pair = await api<{ client_id: string; key: string }>('ble/pair', {
        method: 'POST', json: { label: navigator.userAgent.slice(0, 80) }, transport: 'wifi', timeout: 8000,
      });
      await Pi.setBle({ clientId: pair.client_id, key: pair.key, token: getToken() });
    } catch {
      set(1, 'fail', 'Första gången måste telefonen vara ansluten till bilenheten via surfzonen. Slå på surfzonen och försök igen.');
      return false;
    }
  }
  set(1, 'ok');

  set(2, 'busy');
  try {
    const t = await Pi.bleTest();
    set(2, 'ok', `Svarstid ${t.ms} ms`);
  } catch (e: any) {
    set(2, 'fail', `${e?.message ?? 'Fick ingen kontakt'}. Kontrollera att bilen är igång och att Bluetooth är på.`);
    return false;
  }

  set(3, 'busy');
  if (!st.backgroundSupported) {
    set(3, 'ok', 'Kräver Android 12 – appen synkar via Bluetooth när den öppnas.');
    return true;
  }
  try {
    const a = await Pi.associate();
    set(3, a.background ? 'ok' : 'fail', a.background ? undefined : 'Telefonen tillåter inte bakgrundsbevakning – synk sker när appen öppnas.');
  } catch (e: any) {
    set(3, 'fail', e?.code === 'CANCELLED' ? 'Avbrutet – kan göras senare under Inställningar.' : e?.message);
  }
  return true;
}

export function StepList({ steps }: { steps: Step[] }) {
  return (
    <ol class="steps">
      {steps.map((s, i) => (
        <li key={i} class={`step step-${s.state}`}>
          <span class="step-mark">{s.state === 'ok' ? <IconCheck size={14} /> : s.state === 'busy' ? <span class="spinner" /> : s.state === 'fail' ? '!' : i + 1}</span>
          <div><div>{s.label}</div>{s.note && <div class="small muted">{s.note}</div>}</div>
        </li>
      ))}
    </ol>
  );
}

/** Används efter inloggning i appen. */
export function BluetoothSetup({ onDone }: { onDone: () => void }) {
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [done, setDone] = useState(false);
  async function run() {
    const ok = await enableBluetooth(setSteps);
    setDone(ok);
  }
  return (
    <div class="card login-card">
      <div class="pair-head"><span class="lr-icon ok"><IconSync size={20} /></span><div>
        <strong>Synka via Bluetooth</strong>
        <div class="muted small">Då hämtas nya resor automatiskt när du sätter dig i bilen – utan att slå på surfzonen.</div>
      </div></div>
      {steps && <StepList steps={steps} />}
      {!steps && <button class="btn-primary block" onClick={run}>Aktivera Bluetooth-synk</button>}
      {steps && !done && steps.some((s) => s.state === 'fail') && <button class="btn-primary block" onClick={run}>Försök igen</button>}
      <button class="btn-ghost block" onClick={onDone}>{done ? 'Klart' : 'Hoppa över'}</button>
    </div>
  );
}

function ago(ms: number) {
  if (!ms) return 'aldrig';
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 2) return 'nyss';
  if (min < 60) return `för ${min} min sedan`;
  const h = Math.round(min / 60);
  return h < 48 ? `för ${h} h sedan` : new Date(ms).toLocaleDateString('sv-SE');
}

/** Inställningar → Bluetooth. */
export function BluetoothCard() {
  const [st, setSt] = useState<BleStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [steps, setSteps] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => {
    if (!isNative) return Promise.resolve();
    return Pi.bleStatus().then((s) => { setSt(s); setErr(null); }).catch((e) => setErr(e?.message ?? String(e)));
  };
  useEffect(() => { void load(); }, []);
  if (!isNative) {
    return (
      <Card title="Bluetooth">
        <p class="muted small">Synk via Bluetooth – utan surfzon och automatiskt i bakgrunden – finns i Android-appen.
          Ladda ner den från <a href="https://github.com/Lajnus15/bil/releases/latest" target="_blank" rel="noopener">GitHub Releases</a>.</p>
      </Card>
    );
  }
  if (err) {
    return (
      <Card title="Bluetooth">
        <p class="small warn-text">Kunde inte läsa Bluetooth-status: {err}</p>
        <div class="buttons"><button class="btn-ghost" onClick={() => void load()}>Försök igen</button></div>
      </Card>
    );
  }
  if (!st) return <Card title="Bluetooth"><p class="muted small"><span class="spinner" /> Läser status…</p></Card>;
  if (!st.supported) return <Card title="Bluetooth"><p class="muted small">Telefonen saknar stöd för Bluetooth LE.</p></Card>;

  async function setup() {
    setBusy(true);
    await enableBluetooth(setSteps);
    setBusy(false);
    void load();
  }
  async function test() {
    setBusy(true);
    try {
      const t = await Pi.bleTest();
      showToast(`Bluetooth fungerar (${t.ms} ms)`, { tone: 'ok' });
    } catch (e: any) {
      showToast(e?.message ?? 'Ingen kontakt via Bluetooth', { tone: 'warn' });
    } finally {
      setBusy(false);
    }
  }
  async function toggleBg() {
    await Pi.setBackgroundSync({ enabled: !st!.backgroundEnabled });
    void load();
  }
  async function toggleNotify() {
    await Pi.setNotifyNewTrips({ enabled: !st!.notifyNewTrips });
    void load();
  }
  async function remove() {
    if (!confirm('Stänga av Bluetooth-synk? Du kan aktivera den igen när telefonen är ansluten via surfzonen.')) return;
    await Pi.clearBle();
    setSteps(null);
    void load();
  }

  const ready = st.configured;
  return (
    <Card title="Bluetooth">
      {!ready ? (
        <>
          <p class="hint">Synka med bilen via Bluetooth i stället för surfzonen. Kräver en gång att telefonen är ansluten via surfzonen.</p>
          {steps && <StepList steps={steps} />}
          <button class="btn-primary" disabled={busy} onClick={setup}>Aktivera Bluetooth-synk</button>
        </>
      ) : (
        <>
          <div class="list">
            <ListRow icon={<IconWifi size={18} />} tone={st.enabled ? 'ok' : 'warn'} label="Bluetooth i telefonen" value={st.enabled ? 'På' : 'Av'} />
            <ListRow icon={<IconSync size={18} />} tone={st.associated ? 'ok' : 'warn'} label="Automatisk synk i bakgrunden"
              value={!st.backgroundSupported ? 'Kräver Android 12' : !st.associated ? 'Inte kopplad' : st.backgroundEnabled ? 'På' : 'Av'}
              onClick={st.associated ? toggleBg : undefined} />
            <ListRow icon={<IconBell size={18} />} tone={st.notifyNewTrips ? 'ok' : undefined} label="Notis om nya resor"
              value={st.notifyNewTrips ? 'På' : 'Av'} onClick={toggleNotify} />
            <ListRow icon={<IconClock size={18} />} label="Senaste bakgrundssynk"
              value={`${ago(st.lastBackgroundSync)}${st.lastBackgroundResult?.startsWith('fel') ? ' (misslyckades)' : ''}`} />
          </div>
          {steps && <StepList steps={steps} />}
          <div class="buttons">
            <button class="btn-ghost" disabled={busy} onClick={test}>{busy ? <span class="spinner" /> : null}Testa</button>
            {st.backgroundSupported && !st.associated && <button class="btn-primary" disabled={busy} onClick={setup}>Koppla för bakgrundssynk</button>}
            <button class="btn-ghost danger" onClick={remove}>Stäng av</button>
          </div>
          {st.notifyNewTrips && !st.notifications && <p class="small warn-text">Notiser är avstängda för Körjournal – slå på dem i telefonens inställningar för att få besked om nya resor.</p>}
        </>
      )}
    </Card>
  );
}
