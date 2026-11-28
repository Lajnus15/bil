import { useState } from 'preact/hooks';
import { Card, Empty, Stat, YearMonthPicker } from '../components/ui';
import { downloadUrl } from '../lib/api';
import { km, MONTHS, periodBounds } from '../lib/format';
import { online, pendingCount, trips } from '../lib/store';
import { summarize } from '../lib/summary';

export function Reports() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState<number | null>(now.getMonth() + 1);
  const [s, e] = periodBounds(year, month);
  const sum = summarize(trips.value, s, e);
  const path = month ? `reports/${year}/${month}` : `reports/${year}`;
  const label = month ? `${MONTHS[month - 1]} ${year}` : `${year}`;
  const months = Array.from({ length: 12 }, (_, i) => {
    const [ms, me] = periodBounds(year, i + 1);
    return { m: i + 1, ...summarize(trips.value, ms, me) };
  }).filter((x) => x.trips > 0);

  return (
    <div class="page">
      <h1>Rapporter</h1>
      <YearMonthPicker year={year} month={month} onChange={(y, m) => { setYear(y); setMonth(m); }} />
      <Card title={`Sammanställning ${label}`}>
        <div class="stats">
          <Stat label="Tjänst" value={km(sum.business_km)} tone="business" />
          <Stat label="Privat" value={km(sum.private_km)} tone="private" />
          <Stat label="Totalt" value={km(sum.total_km)} />
        </div>
        <p class="muted small">{sum.trips} resor · {sum.business_trips} tjänst · {sum.private_trips} privat
          {sum.unclassified_trips > 0 && <strong class="warn-text"> · {sum.unclassified_trips} ej klassificerade</strong>}</p>
      </Card>

      {!month && months.length > 0 && (
        <Card title="Per månad">
          <table class="table">
            <thead><tr><th>Månad</th><th>Tjänst</th><th>Privat</th><th>Totalt</th></tr></thead>
            <tbody>{months.map((x) => (
              <tr key={x.m}><td>{MONTHS[x.m - 1]}</td><td>{km(x.business_km)}</td><td>{km(x.private_km)}</td><td>{km(x.total_km)}</td></tr>
            ))}</tbody>
          </table>
        </Card>
      )}

      <Card title="Exportera körjournal">
        {online.value ? (
          <>
            {pendingCount.value > 0 && <p class="warn-text small">{pendingCount.value} ändringar är inte synkade ännu och kommer inte med.</p>}
            <div class="buttons">
              <a class="button primary" href={downloadUrl(`${path}.pdf`)} download>PDF ({label})</a>
              <a class="button" href={downloadUrl(`${path}.xlsx`)} download>Excel ({label})</a>
            </div>
            <p class="muted small">Fullständig körjournal enligt Skatteverkets rekommenderade uppgifter, med sammanställning och ändringslogg. Välj "Hela året" för årsrapport.</p>
          </>
        ) : <Empty>Rapporter skapas av bilenheten. Anslut telefonen till bilen för att ladda ner.</Empty>}
      </Card>
    </div>
  );
}
