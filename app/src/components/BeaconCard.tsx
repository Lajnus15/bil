/** Mer → Beacon i bilen: telefonen loggar körningar med sin GPS när beaconen (t.ex. Minew MBM02) syns. */
import { useEffect, useState } from 'preact/hooks';
import { Card, ListRow } from './ui';
import { IconAlert, IconBattery, IconBell, IconBluetooth, IconCar, IconClock, IconPower, IconSatellite, IconUpload } from './icons';
import { Beacon, beaconStatus, fixProblem, pushBeaconServer, refreshBeacon, type BeaconStatus, type CarKey } from '../lib/beacon';
import { isNative } from '../lib/native';
import { ago } from '../lib/format';
import { showToast } from '../lib/store';

const MODE: Record<BeaconStatus['mode'], string> = {
  off: 'Väntar på bilen',
  listen: 'Nära bilen – loggar när bilen rullar',
  rest: 'Nära bilen – vilar tills telefonen rör sig',
  drive: 'Resa pågår',
};

/** Knapptext för att åtgärda ett problem (saknas = inget att trycka på). */
export const FIX: Partial<Record<string, string>> = {
  location: 'Tryck för att tillåta', background: 'Tryck och välj "Tillåt alltid"', notifications: 'Tryck för att tillåta',
  battery: 'Tryck och välj "Tillåt"', autorevoke: 'Tryck och stäng av "Pausa appaktivitet"', bluetooth: 'Tryck för att slå på',
  gps: 'Tryck för att slå på', beaconbattery: 'Tryck för att se beaconen', beacon: 'Tryck för att koppla beaconen igen', upload: 'Tryck för att försöka igen',
};

const CAR_ROWS: [CarKey, string][] = [
  ['odometerKm', 'Mätarställning'], ['speedKmh', 'Hastighet'], ['fuelPercent', 'Bränsle'], ['rangeKm', 'Räckvidd'],
  ['model', 'Bil'], ['fuelTypes', 'Drivmedel'], ['error', 'Fel'],
];

/** Test: vad bilen delar via Android Auto (öppna Körjournal på bilens skärm). */
function CarData({ st }: { st: BeaconStatus }) {
  const car = st.car!;
  const rows = CAR_ROWS.filter(([k]) => car[k]);
  return <>
    <h3 class="sub-head">Bilens data via Android Auto (test)</h3>
    <div class="list">
      {!car.opened && <ListRow icon={<IconCar size={18} />} label="Inte testat än"
        value="Öppna Körjournal på bilens skärm, tryck Tillåt när bilen står still, och kör en bit" />}
      {car.opened && <ListRow icon={<IconCar size={18} />} label="Senast öppnad på bilens skärm"
        value={ago(new Date(car.opened.at).toISOString())} />}
      {rows.map(([k, label]) => (
        <ListRow key={k} icon={<IconCar size={18} />} label={label}
          value={`${car[k]!.text} · ${ago(new Date(car[k]!.at).toISOString())}`} />
      ))}
    </div>
  </>;
}

function batText(st: BeaconStatus): string {
  const b = st.beaconBattery!;
  if (st.permissions.nearby === false) return 'Tryck och tillåt "Enheter i närheten" för att läsa batteriet';
  if (b.percent >= 0) {
    const v = b.millivolts > 0 ? ` · ${(b.millivolts / 1000).toFixed(2).replace('.', ',')} V` : '';
    return `${b.percent} %${v} · ${ago(new Date(b.at).toISOString())}`;
  }
  if (b.missingAt) return 'Sänder ingen batterinivå – slå på info- eller TLM-ramen i BeaconSET+';
  return 'Läses nästa gång du är vid bilen – eller tryck här nära bilen';
}

function batTone(st: BeaconStatus): 'ok' | 'warn' | undefined {
  const p = st.beaconBattery?.percent ?? -1;
  return p < 0 ? undefined : p <= 20 ? 'warn' : 'ok';
}

export function modeText(st: BeaconStatus) {
  if (st.mode === 'drive' && st.drive) {
    const min = Math.max(0, Math.round((Date.now() - st.drive.start) / 60000));
    return `Resa pågår · ${(st.drive.distanceM / 1000).toFixed(1).replace('.', ',')} km · ${min} min`;
  }
  return MODE[st.mode];
}

export function BeaconCard() {
  const st = beaconStatus.value;
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!isNative) return;
    void pushBeaconServer().then(refreshBeacon);
    const t = setInterval(() => { if (document.visibilityState === 'visible') void refreshBeacon(); }, 4000);
    const vis = () => { if (document.visibilityState === 'visible') void refreshBeacon(); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, []);
  if (!isNative || !st) return null;

  async function run(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true);
    try {
      await fn();
      if (ok) showToast(ok, { tone: 'ok' });
    } catch (e: any) {
      if (e?.code !== 'CANCELLED') showToast(e?.message ?? String(e), { tone: 'warn' });
    } finally {
      setBusy(false);
      await refreshBeacon();
    }
  }

  const p = st.permissions;
  // Problem som raderna ovan inte redan visar (behörigheterna har egna rader).
  const extra = (st.problems ?? []).filter((x) => !['location', 'background', 'notifications', 'battery', 'beaconbattery'].includes(x.code));
  const serious = (st.problems ?? []).filter((x) => x.serious).length;
  const ready = p.location && p.background && !!st.address;

  return (
    <Card title="Beacon i bilen" fold icon={<IconBluetooth size={18} />} open={!ready || serious > 0 || !st.serverConfigured}
      tone={!ready || serious > 0 ? 'warn' : undefined}
      summary={!st.address ? 'Ingen beacon kopplad' : serious > 0 ? `${serious} problem hindrar loggningen`
        : !ready ? 'Behörighet saknas' : st.enabled ? modeText(st) : 'Pausad'}>
      <p class="hint">Lägg en beacon (t.ex. Minew MBM02) i bilen. När telefonen är nära den loggar appen
        körningen med telefonens GPS, även när appen är stängd. Resorna räknas ut på servern.</p>
      {!st.supported && <p class="notice">Kräver Android 12 eller senare.</p>}
      {!st.serverConfigured && <p class="notice">Logga in på servern igen. Dit skickas telefonens GPS-punkter.</p>}
      <div class="list">
        <ListRow icon={<IconSatellite size={18} />} tone={p.location ? 'ok' : 'warn'} label="Plats"
          value={p.location ? 'Tillåten' : 'Tryck för att tillåta'}
          onClick={p.location ? undefined : () => void run(() => Beacon.requestPermissions())} />
        <ListRow icon={<IconSatellite size={18} />} tone={p.background ? 'ok' : 'warn'} label="Plats när appen är stängd"
          value={p.background ? 'Tillåt alltid' : 'Välj "Tillåt alltid" – tryck här'}
          onClick={p.background ? undefined : () => void run(() => (p.location ? Beacon.requestBackgroundLocation() : Beacon.requestPermissions()))} />
        <ListRow icon={<IconBell size={18} />} tone={p.notifications ? 'ok' : 'warn'} label="Notiser"
          value={p.notifications ? 'Tillåtna' : 'Visar när en resa loggas – tryck för att tillåta'}
          onClick={p.notifications ? undefined : () => void run(() => Beacon.requestPermissions())} />
        <ListRow icon={<IconPower size={18} />} tone={p.battery ? 'ok' : 'warn'} label="Batterioptimering"
          value={p.battery ? 'Undantagen' : 'Tryck och välj "Tillåt" så att Android inte stoppar loggningen'}
          onClick={p.battery ? undefined : () => void run(() => Beacon.requestBatteryExemption())} />
        <ListRow icon={<IconBluetooth size={18} />} tone={st.address ? 'ok' : 'warn'} label="Beacon"
          value={st.address ? `${st.name ?? 'Kopplad'} · ${st.address}` : 'Ingen kopplad – tryck för att söka'}
          onClick={st.address ? undefined : () => void run(() => Beacon.associate(), 'Beaconen är kopplad')} />
        {st.address && <>
          <ListRow icon={<IconCar size={18} />} tone={st.mode === 'drive' ? 'ok' : undefined} label="Läge"
            value={st.enabled ? modeText(st) : 'Avstängd'} />
          <ListRow icon={<IconClock size={18} />} label="Senast nära bilen" value={st.lastSeen ? ago(new Date(st.lastSeen).toISOString()) : 'aldrig'} />
          <ListRow icon={<IconUpload size={18} />} tone={st.lastError ? 'warn' : 'ok'} label="Till servern"
            value={st.lastError ? st.lastError : st.pendingPoints ? `${st.pendingPoints} punkter väntar på nät` :
              st.lastUpload ? `Allt skickat · ${ago(new Date(st.lastUpload).toISOString())}` : 'Inget att skicka än'}
            onClick={() => void run(async () => { const r = await Beacon.uploadNow(); if (!r.ok && r.error) throw new Error(r.error); }, 'Skickat')} />
        </>}
        {st.address && st.beaconBattery && (
          <ListRow icon={<IconBattery size={18} />} tone={batTone(st)} label="Beaconens batteri" value={batText(st)}
            onClick={() => void run(async () => {
              if (p.nearby === false) { await Beacon.requestPermissions(); return; }
              const r = await Beacon.readBattery();
              if (!r.found) throw new Error('Ingen batteriuppgift – är beaconen nära, och är info- eller TLM-ramen påslagen?');
            }, undefined)} />
        )}
        {st.address && st.tripNotifications !== undefined && (
          <ListRow icon={<IconBell size={18} />} label="Notis efter resan"
            value={st.tripNotifications ? 'På – klassa resan direkt med Tjänst eller Privat i notisen' : 'Av – tryck för att slå på'}
            onClick={() => void run(() => Beacon.setTripNotifications({ enabled: !st.tripNotifications }),
              st.tripNotifications ? 'Notisen efter resan är avstängd' : 'Notisen efter resan är på')} />
        )}
        {st.reminders !== undefined && (
          <ListRow icon={<IconClock size={18} />} label="Påminnelser"
            value={st.reminders ? 'På – oklassade resor och mätarställning vid årsskiftet' : 'Av – tryck för att slå på'}
            onClick={() => void run(() => Beacon.setReminders({ enabled: !st.reminders }),
              st.reminders ? 'Påminnelserna är avstängda' : 'Påminnelserna är på')} />
        )}
      </div>
      {st.car && <CarData st={st} />}
      {extra.length > 0 && <>
        <h3 class="sub-head">Kontroll av loggningen</h3>
        <div class="list">
          {extra.map((pr) => (
            <ListRow key={pr.code} icon={<IconAlert size={18} />} tone={pr.serious ? 'warn' : undefined} label={pr.text}
              value={FIX[pr.code]} onClick={FIX[pr.code] ? () => void run(() => fixProblem(pr.code)) : undefined} />
          ))}
        </div>
      </>}
      {st.address && !ready && <p class="gps-problem"><IconAlert size={16} /> Loggningen startar inte automatiskt förrän plats är tillåten "alltid".</p>}
      {st.address && <>
        <p class="small muted">Tips: sänk beaconens sändstyrka i Minews app <em>BeaconSET+</em> (t.ex. −8 dBm eller lägre), så att den
          bara syns i och precis vid bilen och inte från huset.</p>
        <div class="buttons">
          <button class="btn-ghost" disabled={busy} onClick={() => void run(() => Beacon.setEnabled({ enabled: !st.enabled }))}>
            {st.enabled ? 'Pausa loggningen' : 'Starta loggningen'}</button>
          <button class="btn-ghost danger" disabled={busy} onClick={() => {
            if (confirm('Koppla från beaconen? Telefonen slutar logga körningar. Resor som redan loggats finns kvar.')) void run(() => Beacon.disassociate());
          }}>Koppla från</button>
        </div>
      </>}
    </Card>
  );
}
