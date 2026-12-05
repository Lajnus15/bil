import { useEffect, useState } from 'preact/hooks';
import type { Trip } from '../lib/types';
import { Card, CountUp, PageHeader, Skeleton, SyncedLine, useWide } from '../components/ui';
import { checkUpdates, UpdateBanner, updatesAvailable } from '../components/Updates';
import { ListRow } from '../components/ui';
import { IconDownload } from '../components/icons';
import { isNative } from '../lib/native';
import { MonthBars, SplitBar } from '../components/charts';
import { TripCard } from '../components/TripCard';
import { IconCheck, IconShield, IconCar, IconGlobe } from '../components/icons';
import { ago, backupTime, dateTime, km, kr, MONTHS, periodBounds, place, time } from '../lib/format';
import { lastSync, loadRoutes, needsWork, odometerReadings, online, status, trips, withPending } from '../lib/store';
import { TripsMap } from '../components/TripsMap';
import { IconBriefcase, IconRoute, IconToll, IconUser } from '../components/icons';
import { summarize } from '../lib/summary';
import { beaconStatus, fixProblem, refreshBeacon, seriousProblems } from '../lib/beacon';
import { FIX, modeText } from '../components/BeaconCard';
import { IconAlert, IconGauge } from '../components/icons';
import { showToast } from '../lib/store';

const nf1 = new Intl.NumberFormat('sv-SE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'God natt' : h < 10 ? 'God morgon' : h < 18 ? 'Hej' : 'God kväll';
}

/** Varning när något hindrar telefonen från att logga (borttagen behörighet, Bluetooth av, uppladdning som inte går fram). */
function LoggingWarning() {
  const list = seriousProblems(beaconStatus.value);
  if (!isNative || !list.length || !beaconStatus.value?.address) return null;
  const fix = (code: Parameters<typeof fixProblem>[0]) =>
    fixProblem(code).catch((e: any) => { if (e?.code !== 'CANCELLED') showToast(e?.message ?? String(e), { tone: 'warn' }); });
  return (
    <Card title={<span class="warn-title"><IconAlert size={18} />Loggningen kan ha stannat</span>}>
      <div class="list">
        {list.map((p) => <ListRow key={p.code} tone="warn" icon={<IconAlert size={18} />} label={p.text}
          value={FIX[p.code]} onClick={FIX[p.code] ? () => void fix(p.code) : () => { location.hash = '#/settings?visa=beacon'; }} />)}
      </div>
    </Card>
  );
}

/** Mätarställningen vid årsskiftet krävs i körjournalen: påminnelse i januari–februari om den saknas,
 *  och de sista dagarna i december om att läsa av mätaren. */
function OdometerReminder() {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth() + 1;
  const have = new Set(odometerReadings.value.map((r) => `${r.year}:${r.kind}`));
  const hasTrips = (year: number) => trips.value.some((t) => t.start_ts.startsWith(String(year)));
  let text: string | null = null, title = 'Mätarställning saknas';
  if (m === 12 && now.getDate() >= 28) {
    title = 'Årsskifte';
    text = 'Läs av mätaren vid årsskiftet och ange den som årets slut och nästa års början';
  } else if (m <= 2) {
    const missing = [
      hasTrips(y - 1) && !have.has(`${y - 1}:year_end`) ? `slutet av ${y - 1}` : null,
      hasTrips(y) && !have.has(`${y}:year_start`) ? `början av ${y}` : null,
    ].filter(Boolean);
    if (missing.length) text = `Mätarställningen vid ${missing.join(' och ')} saknas`;
  }
  if (!text) return null;
  return (
    <Card title={<span class="warn-title"><IconGauge size={18} />{title}</span>}>
      <div class="list">
        <ListRow icon={<IconGauge size={18} />} tone="warn" label={text} value="Tryck för att ange under Mätare" href="#/odometer" />
      </div>
    </Card>
  );
}

/** Gå till Resor med perioden satt till en månad. */
function openMonth(year: number, m: number) {
  const mm = String(m).padStart(2, '0'), last = new Date(year, m, 0).getDate();
  try { sessionStorage.setItem('korjournal.trips.range', JSON.stringify({ kind: 'month', from: `${year}-${mm}-01`, to: `${year}-${mm}-${last}` })); } catch { /* privat läge */ }
  location.hash = '#/trips';
}

function StatusCard() {
  return (
    <Card title="Körjournalen">
      {online.value ? (
        <div class="chips-row">
          <span class="stat-chip ok"><IconGlobe size={16} />Servern ansluten</span>
          <span class="stat-chip"><IconShield size={16} />Säkerhetskopia {dateTime(backupTime(status.value?.last_backup ?? null)) || '–'}</span>
        </div>
      ) : (
        <p class="muted small">Ingen kontakt med servern just nu. Senast synkad {ago(lastSync.value)}.</p>
      )}
      <DeviceRows />
    </Card>
  );
}

/** Topplista: de vanligaste värdena (antal resor och km), störst först. */
function top(list: Trip[], key: (t: Trip) => string | null | undefined, n = 5) {
  const m = new Map<string, { name: string; count: number; km: number }>();
  for (const t of list) {
    const k = key(t)?.trim();
    if (!k) continue;
    const e = m.get(k) ?? { name: k, count: 0, km: 0 };
    e.count++; e.km += t.distance_km;
    m.set(k, e);
  }
  return [...m.values()].sort((a, b) => b.count - a.count || b.km - a.km).slice(0, n);
}

function TopList({ rows, tone, empty }: { rows: ReturnType<typeof top>; tone: string; empty: string }) {
  if (!rows.length) return <p class="muted small">{empty}</p>;
  const max = Math.max(...rows.map((r) => r.count));
  return (
    <ol class="toplist">
      {rows.map((r) => (
        <li key={r.name}>
          <span class="tl-name" title={r.name}>{r.name}</span>
          <span class="tl-num">{r.count} st · {km(r.km)}</span>
          <span class="tl-bar"><span class={`c-${tone}`} style={{ width: `${(r.count / max) * 100}%` }} /></span>
        </li>
      ))}
    </ol>
  );
}

/** Datorn: Översikten som panel – nyckeltal, månadens karta, året, och listor. Telefonen har det enklare upplägget. */
function WideDash({ all, year, month, monthName, mSum, ySum, months, unclassified, current }: {
  all: Trip[]; year: number; month: number; monthName: string; mSum: ReturnType<typeof summarize>;
  ySum: ReturnType<typeof summarize>; months: Parameters<typeof MonthBars>[0]['months']; unclassified: Trip[]; current?: Trip;
}) {
  const [ms, me] = periodBounds(year, month);
  const [ys, ye] = periodBounds(year);
  const monthTrips = all.filter((t) => t.start_ts >= ms && t.start_ts < me).map((t) => withPending(t));
  const yearTrips = all.filter((t) => t.start_ts >= ys && t.start_ts < ye).map((t) => withPending(t));
  useEffect(() => { void loadRoutes(monthTrips, ms, me); }, [ms, monthTrips.length]);
  // Tjänstandel med en decimal; exakt 0 eller 100 bara när det verkligen är så (99,96 % visas som 99,9 %).
  const pct = mSum.total_km ? (mSum.business_km / mSum.total_km) * 100 : 0;
  const share = pct <= 0 ? '0' : pct >= 100 ? '100' : nf1.format(Math.min(99.9, Math.max(0.1, Math.round(pct * 10) / 10)));
  const places = top(yearTrips.filter((t) => t.status === 'closed'), (t) => t.end_place ?? t.end_address);
  const customers = top(yearTrips.filter((t) => t.classification === 'business'), (t) => t.customer);
  const recent = all.filter((t) => t.status === 'closed').slice(0, 6);
  const kpi = (icon: preact.JSX.Element, label: string, value: preact.JSX.Element, sub: string, href?: string, tone?: string) => {
    const body = <><span class={`ov-kpi-icon ${tone ?? ''}`}>{icon}</span><span class="ov-kpi-label">{label}</span><strong>{value}</strong><span class="ov-kpi-sub">{sub}</span></>;
    return href ? <a class="ov-kpi" href={href}>{body}</a> : <div class="ov-kpi">{body}</div>;
  };

  return (
    <div class="ov-wide">
      <div class="ov-kpis">
        {kpi(<IconRoute size={18} />, monthName, <><CountUp value={mSum.total_km} format={(v) => nf1.format(v)} /> <small>km</small></>, `${mSum.trips} resor`)}
        {kpi(<IconBriefcase size={18} />, 'Tjänst', <><CountUp value={mSum.business_km} format={(v) => nf1.format(v)} /> <small>km</small></>, `${share} % av körningen`, undefined, 'business')}
        {kpi(<IconUser size={18} />, 'Privat', <><CountUp value={mSum.private_km} format={(v) => nf1.format(v)} /> <small>km</small></>, `${mSum.private_trips} resor`, undefined, 'private')}
        {kpi(<IconToll size={18} />, 'Trängselskatt', <>{kr(mSum.total_toll)}</>, `${kr(ySum.total_toll)} i år`)}
        {kpi(<IconCheck size={18} />, 'Att göra', <>{unclassified.length}</>, unclassified.length ? 'Klassa eller komplettera' : 'Allt är klart',
          unclassified.length ? '#/trips?filter=unclassified' : undefined, unclassified.length ? 'unclassified' : 'ok')}
      </div>

      <div class="ov-row2">
        <Card title={`Resor i ${MONTHS[month - 1]}`} actions={<a class="chip-link" href="#/trips?vy=karta" onClick={(e) => { e.preventDefault(); openMonth(year, month); }}>Öppna i Resor</a>}>
          <div class="ov-map"><TripsMap trips={monthTrips} fill /></div>
        </Card>
        <Card title={`År ${year}`} actions={<span class="card-total">{km(ySum.total_km)}</span>}>
          <MonthBars months={months} highlight={month} onOpen={(m) => openMonth(year, m)} fill />
          <SplitBar data={{ business: ySum.business_km, private: ySum.private_km, unclassified: ySum.unclassified_km }} />
        </Card>
      </div>

      <div class="ov-row3">
        <div class="ov-col">
          {unclassified.length > 0 ? (
            <Card title="Att göra" actions={<a class="chip-link" href="#/trips?filter=unclassified">{unclassified.length} st</a>}>
              <div class="stack">{unclassified.slice(0, 6).map((t) => <TripCard trip={t} key={t.id} />)}</div>
              {unclassified.length > 6 && <a class="more" href="#/trips?filter=unclassified">Visa alla {unclassified.length}</a>}
            </Card>
          ) : (
            <Card title="Senaste resor" actions={<a class="chip-link" href="#/trips">Alla resor</a>}>
              <div class="stack">{recent.map((t) => <TripCard trip={t} key={t.id} quick={false} />)}</div>
            </Card>
          )}
        </div>
        <div class="ov-col">
          <Card title={`Vanligaste resmål ${year}`}><TopList rows={places} tone="unclassified" empty="Inga resmål med adress i år än." /></Card>
          <Card title={`Kunder ${year}`}><TopList rows={customers} tone="business" empty="Inga tjänsteresor med kund i år än." /></Card>
        </div>
        <div class="ov-col">
          {current && <LiveTrip trip={current} />}
          <LoggingWarning />
          <OdometerReminder />
          <StatusCard />
        </div>
      </div>
    </div>
  );
}

/** Pågående resa i realtid: tiden tickar varje sekund, sträckan från telefonens loggning (eller servern). */
function LiveTrip({ trip }: { trip: Trip }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const drive = isNative && beaconStatus.value?.mode === 'drive' ? beaconStatus.value.drive : undefined;
  const start = drive?.start || new Date(trip.start_ts).getTime();
  const dist = drive ? drive.distanceM / 1000 : trip.distance_km;
  const s = Math.max(0, Math.floor((now - start) / 1000));
  const clock = `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  return (
    <a class="live-card" href={`#/trips/${trip.id}`}>
      <div class="live-head"><span class="live"><span class="live-dot" />Pågående resa</span><span class="muted small">sedan {time(trip.start_ts)}</span></div>
      <div class="live-stats">
        <div><strong><CountUp value={dist} format={(v) => nf1.format(v)} /></strong><span>km</span></div>
        <div><strong class="tabular">{clock}</strong><span>tid</span></div>
      </div>
      <div class="live-from muted small">Från {place(trip.start_address, trip.start)}</div>
    </a>
  );
}

/** Genvägar till beaconen och uppdateringar (finns under Mer). */
function DeviceRows() {
  useEffect(() => {
    if (!isNative) return;
    void refreshBeacon();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void refreshBeacon(); }, 10000);
    return () => clearInterval(t);
  }, []);
  const bc = beaconStatus.value;
  const u = updatesAvailable.value;
  return (
    <div class="list device-rows">
      {isNative && bc && <ListRow icon={<IconCar size={18} />}
        tone={!bc.address || !bc.permissions.background || seriousProblems(bc).length ? 'warn' : bc.mode === 'drive' ? 'ok' : undefined} label="Beacon i bilen"
        value={!bc.address ? 'Inte kopplad – koppla' : !bc.permissions.background ? 'Plats "Tillåt alltid" saknas' : bc.enabled ? modeText(bc) : 'Pausad'}
        href="#/settings?visa=beacon" />}
      <ListRow icon={<IconDownload size={18} />} tone={u.app || u.server ? 'warn' : 'ok'} label="Uppdateringar"
        value={u.app || u.server ? 'Ny version finns' : 'Sök'} href="#/settings?visa=uppdateringar" />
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
  // Att göra: oklassade resor och tjänsteresor som saknar syfte/kund.
  const unclassified = all.filter((t) => needsWork(withPending(t)));
  const current = all.find((t) => t.status === 'open');
  useEffect(() => { void checkUpdates(); }, [online.value]);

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

      <UpdateBanner />
      {loading ? <Skeleton rows={3} /> : wide ? (
        <WideDash all={all} year={year} month={month} monthName={monthName} mSum={mSum} ySum={ySum} months={months}
          unclassified={unclassified} current={current} />
      ) : (
        <div class="dash"><div class="dash-main">
          <section class="hero">
            <div class="hero-label">{monthName}</div>
            <div class="hero-value"><CountUp value={mSum.total_km} format={(v) => nf1.format(v)} /><span class="hero-unit">km</span></div>
            <div class="hero-sub">{mSum.trips} resor · {km(mSum.business_km)} i tjänsten{mSum.total_toll > 0 && <> · {kr(mSum.total_toll)} trängselskatt</>}</div>
            <SplitBar data={{ business: mSum.business_km, private: mSum.private_km, unclassified: mSum.unclassified_km }} />
          </section>

          <LoggingWarning />
          <OdometerReminder />

          {current && <LiveTrip trip={current} />}

          {unclassified.length > 0 ? (
            <Card title="Att göra" actions={<a class="chip-link" href="#/trips?filter=unclassified">{unclassified.length} st</a>}>
              {unclassified.some((t) => withPending(t).classification === 'unclassified') && <p class="hint">Tryck <strong>Tjänst</strong> eller <strong>Privat</strong> – eller svep kortet åt höger (tjänst) eller vänster (privat).</p>}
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
            <MonthBars months={months} highlight={month} onOpen={(m) => openMonth(year, m)} />
            {ySum.total_toll > 0 && (
              <p class="muted small">Trängselskatt {kr(ySum.total_toll)} i år, varav {kr(ySum.business_toll)} i tjänsten.</p>
            )}
          </Card>

          <StatusCard />
        </div></div>
      )}
    </div>
  );
}
