import { useEffect } from 'preact/hooks';
import { viaLabel } from '../components/BtInternet';
import { Card, CountUp, PageHeader, Skeleton, SyncedLine, useWide } from '../components/ui';
import { checkUpdates, UpdateBanner, updatesAvailable } from '../components/Updates';
import { ListRow } from '../components/ui';
import { IconBluetooth, IconDownload, IconGlobe } from '../components/icons';
import { isNative, lastTransport, Pi, type BleStatus } from '../lib/native';
import { useState } from 'preact/hooks';
import { MonthBars, SplitBar } from '../components/charts';
import { TripCard } from '../components/TripCard';
import { IconCheck, IconSatellite, IconShield, IconCar } from '../components/icons';
import { ago, backupTime, dateTime, gpsState, km, MONTHS, periodBounds } from '../lib/format';
import { lastSync, online, onServerWeb, status, trips, withPending } from '../lib/store';
import { summarize } from '../lib/summary';
import { beaconStatus, hasCarUnit, refreshBeacon } from '../lib/beacon';
import { modeText } from '../components/BeaconCard';

const nf1 = new Intl.NumberFormat('sv-SE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'God natt' : h < 10 ? 'God morgon' : h < 18 ? 'Hej' : 'God kväll';
}

/** Genvägar till Bluetooth och uppdateringar (finns under Inställningar). */
function DeviceRows() {
  const [ble, setBle] = useState<BleStatus | null>(null);
  useEffect(() => { if (isNative) Pi.bleStatus().then(setBle).catch(() => setBle(null)); }, []);
  useEffect(() => {
    if (!isNative) return;
    void refreshBeacon();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void refreshBeacon(); }, 10000);
    return () => clearInterval(t);
  }, []);
  const car = hasCarUnit();
  const bc = beaconStatus.value;
  const u = updatesAvailable.value;
  const net = status.value?.network;
  const bleText = !isNative ? 'I Android-appen'
    : !ble ? '…'
      : !ble.configured ? 'Inte aktiverad – aktivera'
        : lastTransport.value === 'ble' || lastTransport.value === 'btnet' ? 'Ansluten' : ble.associated ? 'Aktiv, synkar automatiskt' : 'Aktiv';
  return (
    <div class="list device-rows">
      {isNative && bc && (bc.address || !car) && <ListRow icon={<IconCar size={18} />}
        tone={!bc.address || !bc.permissions.background ? 'warn' : bc.mode === 'drive' ? 'ok' : undefined} label="Beacon i bilen"
        value={!bc.address ? 'Inte kopplad – koppla' : !bc.permissions.background ? 'Plats "Tillåt alltid" saknas' : bc.enabled ? modeText(bc) : 'Pausad'}
        href="#/settings?visa=beacon" />}
      {!onServerWeb.value && (!isNative || car) && <ListRow icon={<IconBluetooth size={18} />} tone={ble?.configured ? 'ok' : 'warn'} label="Bluetooth" value={bleText}
        href="#/settings?visa=bluetooth" />}
      {net && <ListRow icon={<IconGlobe size={18} />} tone={net.via === 'bluetooth' || net.via === 'wifi' ? 'ok' : undefined}
        label="Bilenhetens internet" value={viaLabel(net)} href="#/settings?visa=internet" />}
      {!onServerWeb.value && <ListRow icon={<IconDownload size={18} />} tone={u.app || u.pi ? 'warn' : 'ok'} label="Uppdateringar"
        value={u.app || u.pi ? 'Ny version finns' : 'Sök'} href="#/settings?visa=uppdateringar" />}
    </div>
  );
}

export function Overview() {
  const wide = useWide();
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const all = trips.value;
  const loading = all.length === 0 && online.value === null;
  const unclassified = all.filter((t) => t.status === 'closed' && withPending(t).classification === 'unclassified');
  const current = all.find((t) => t.status === 'open');
  const lg = status.value?.logger;
  useEffect(() => { if (!onServerWeb.value) void checkUpdates(); }, [online.value, onServerWeb.value]);

  const [ms, me] = periodBounds(year, month);
  const mSum = summarize(all, ms, me);
  const [ys, ye] = periodBounds(year);
  const ySum = summarize(all, ys, ye);
  const months = Array.from({ length: 12 }, (_, i) => {
    const [a, b] = periodBounds(year, i + 1);
    const s = summarize(all, a, b);
    return { month: i + 1, business: s.business_km, private: s.private_km, unclassified: s.unclassified_km };
  });
  const monthName = MONTHS[month - 1][0].toUpperCase() + MONTHS[month - 1].slice(1);

  return (
    <div class="page">
      <PageHeader title="Översikt" subtitle={<>
        {`${greeting()}! Här är din körning ${MONTHS[month - 1]} ${year}.`}
        {online.value === false && lastSync.value && <SyncedLine />}
      </>} />

      {!onServerWeb.value && <UpdateBanner />}
      {loading ? <Skeleton rows={3} /> : (
        <div class="dash"><div class="dash-main">
          <section class="hero">
            <div class="hero-label">{monthName}</div>
            <div class="hero-value"><CountUp value={mSum.total_km} format={(v) => nf1.format(v)} /><span class="hero-unit">km</span></div>
            <div class="hero-sub">{mSum.trips} resor · {km(mSum.business_km)} i tjänsten</div>
            <SplitBar data={{ business: mSum.business_km, private: mSum.private_km, unclassified: mSum.unclassified_km }} />
          </section>

          {current && (
            <Card title={<span class="live"><span class="live-dot" />Pågående resa</span>}>
              <TripCard trip={current} quick={false} />
            </Card>
          )}

          {unclassified.length > 0 ? (
            <Card title={`Att klassificera`} actions={<a class="chip-link" href="#/trips?filter=unclassified">{unclassified.length} st</a>}>
              <p class="hint">Tryck <strong>Tjänst</strong> eller <strong>Privat</strong> – eller svep kortet åt höger (tjänst) eller vänster (privat).</p>
              <div class="stack">
                {unclassified.slice(0, wide ? 6 : 3).map((t) => <TripCard trip={t} key={t.id} />)}
              </div>
              {unclassified.length > (wide ? 6 : 3) && <a class="more" href="#/trips?filter=unclassified">Visa alla {unclassified.length}</a>}
            </Card>
          ) : all.length > 0 && (
            <div class="all-done"><span class="all-done-icon"><IconCheck size={18} /></span>Alla resor är klassificerade</div>
          )}

          </div><div class="dash-side">
          <Card title={`År ${year}`} actions={<span class="card-total">{km(ySum.total_km)}</span>}>
            <MonthBars months={months} highlight={month} />
          </Card>

          <Card title="Bilenheten">
            {online.value && lg ? (
              <div class="chips-row">
                <span class={`stat-chip ${lg.running ? 'ok' : 'warn'}`}><IconCar size={16} />{lg.running ? 'Loggar' : 'Stoppad'}</span>
                <span class={`stat-chip ${gpsState(lg).tone}`}><IconSatellite size={16} />{gpsState(lg).text}</span>
                {gpsState(lg).problem && <p class="gps-problem">GPS:en registrerar inga resor just nu. Dra ur och sätt i GPS-mottagaren. Hjälper det inte: kör <code>sudo korjournal-admin gps-status</code> på bilenheten.</p>}
                <span class="stat-chip"><IconShield size={16} />Säkerhetskopia {dateTime(backupTime(status.value?.last_backup ?? null)) || '–'}</span>
              </div>
            ) : (
              <p class="muted small">Ingen kontakt med bilenheten just nu. Senast synkad {ago(lastSync.value)}.</p>
            )}
            <DeviceRows />
          </Card>
        </div></div>
      )}
    </div>
  );
}
