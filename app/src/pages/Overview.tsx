import { Card, Empty, Stat, TripRow } from '../components/ui';
import { km, MONTHS, periodBounds, dateTime } from '../lib/format';
import { status, trips, withPending, online, lastSync } from '../lib/store';
import { summarize } from '../lib/summary';

function SummaryCard({ title, year, month }: { title: string; year: number; month: number | null }) {
  const [s, e] = periodBounds(year, month);
  const sum = summarize(trips.value, s, e);
  return (
    <Card title={title}>
      <div class="stats">
        <Stat label="Totalt" value={km(sum.total_km)} />
        <Stat label="Tjänst" value={km(sum.business_km)} tone="business" />
        <Stat label="Privat" value={km(sum.private_km)} tone="private" />
      </div>
      {sum.unclassified_km > 0 && <p class="muted small">Varav ej klassificerat: {km(sum.unclassified_km)}</p>}
    </Card>
  );
}

export function Overview() {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const all = trips.value;
  const unclassified = all.filter((t) => t.status === 'closed' && withPending(t).classification === 'unclassified');
  const current = all.find((t) => t.status === 'open');
  const lg = status.value?.logger;

  return (
    <div class="page">
      <h1>Översikt</h1>
      {unclassified.length > 0 ? (
        <a class="callout" href="#/trips?filter=unclassified">
          <strong>{unclassified.length}</strong> {unclassified.length > 1 ? 'resor' : 'resa'} behöver klassificeras
          <span class="arrow">›</span>
        </a>
      ) : all.length > 0 ? <p class="callout ok">Alla resor är klassificerade ✓</p> : null}

      {current && (
        <Card title="Pågående resa">
          <TripRow trip={current} />
        </Card>
      )}

      <SummaryCard title={`${MONTHS[month - 1][0].toUpperCase()}${MONTHS[month - 1].slice(1)} ${year}`} year={year} month={month} />
      <SummaryCard title={`År ${year}`} year={year} month={null} />

      {unclassified.length > 0 && (
        <Card title="Att klassificera">
          {unclassified.slice(0, 5).map((t) => <TripRow trip={t} key={t.id} />)}
          {unclassified.length > 5 && <a class="more" href="#/trips?filter=unclassified">Visa alla ({unclassified.length})</a>}
        </Card>
      )}

      <Card title="Bilenheten">
        {online.value && lg ? (
          <ul class="kv">
            <li><span>Loggning</span><strong>{lg.running ? 'aktiv' : 'stoppad'}</strong></li>
            <li><span>GPS</span><strong>{lg.has_fix ? `fix (${lg.satellites ?? '?'} satelliter)` : 'söker…'}</strong></li>
            <li><span>Senaste backup</span><strong>{status.value?.last_backup?.replace(/^korjournal-|\.db$/g, '') ?? '–'}</strong></li>
          </ul>
        ) : (
          <Empty>Ingen kontakt. Senast synkad: {lastSync.value ? dateTime(lastSync.value) : 'aldrig'}</Empty>
        )}
      </Card>
    </div>
  );
}
