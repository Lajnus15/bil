/** Mer → Beacon i bilen: telefonen loggar körningar med sin GPS när beaconen (t.ex. Minew MBM02) syns. */
import { useEffect, useState } from 'preact/hooks';
import { Card, ListRow } from './ui';
import { IconAlert, IconBell, IconBluetooth, IconCar, IconClock, IconPower, IconSatellite, IconUpload } from './icons';
import { Beacon, beaconStatus, pushBeaconServer, refreshBeacon, type BeaconStatus } from '../lib/beacon';
import { isNative } from '../lib/native';
import { ago } from '../lib/format';
import { showToast } from '../lib/store';

const MODE: Record<BeaconStatus['mode'], string> = {
  off: 'Väntar på bilen',
  listen: 'Nära bilen – loggar när bilen rullar',
  rest: 'Nära bilen – vilar tills telefonen rör sig',
  drive: 'Resa pågår',
};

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
  const ready = p.location && p.background && !!st.address;

  return (
    <Card title="Beacon i bilen">
      <p class="hint">Utan bilenhet: lägg en beacon (t.ex. Minew MBM02) i bilen. När telefonen är nära den loggar appen
        körningen med telefonens GPS, även när appen är stängd. Resorna räknas ut på servern.</p>
      {!st.supported && <p class="notice">Kräver Android 12 eller senare.</p>}
      {!st.serverConfigured && <p class="notice">Anslut servern först (kortet <strong>Server</strong>). Dit skickas telefonens GPS-punkter.</p>}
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
      </div>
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
