import { useState } from 'preact/hooks';
import { Card, PageHeader, PeriodStepper } from '../components/ui';
import { SplitBar } from '../components/charts';
import { IconAlert, IconDoc, IconDownload, IconFileSheet, IconWifiOff } from '../components/icons';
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

  return (
    <div class="page">
      <PageHeader title="Rapporter" subtitle="Körjournal enligt Skatteverkets rekommenderade uppgifter." />
      <div class="toolbar"><PeriodStepper year={year} month={month} onChange={(y, m) => { setYear(y); setMonth(m); }} /></div>

      <Card title={`Sammanställning ${label}`}>
        <div class="kpis">
          <div><span class="eyebrow">Totalt</span><strong>{km(sum.total_km)}</strong><span class="muted small">{sum.trips} resor</span></div>
          <div><span class="eyebrow">Tjänst</span><strong>{km(sum.business_km)}</strong><span class="muted small">{sum.business_trips} resor</span></div>
          <div><span class="eyebrow">Privat</span><strong>{km(sum.private_km)}</strong><span class="muted small">{sum.private_trips} resor</span></div>
        </div>
        <SplitBar data={{ business: sum.business_km, private: sum.private_km, unclassified: sum.unclassified_km }} compact />
        {sum.unclassified_trips > 0 && (
          <a class="notice" href="#/trips?filter=unclassified"><IconAlert size={18} />{sum.unclassified_trips} resor är inte klassificerade och markeras i rapporten.</a>
        )}
      </Card>

      <h2 class="section-title">Ladda ner</h2>
      {online.value ? (
        <>
          {pendingCount.value > 0 && <p class="notice"><IconAlert size={18} />{pendingCount.value} ändringar är inte synkade ännu och kommer inte med.</p>}
          <div class="downloads">
            <a class="download" href={downloadUrl(`${path}.pdf`)} download>
              <span class="dl-icon pdf"><IconDoc size={24} /></span>
              <span class="dl-text"><strong>PDF</strong><span>För utskrift och arkiv · {label}</span></span>
              <IconDownload size={20} class="dl-arrow" />
            </a>
            <a class="download" href={downloadUrl(`${path}.xlsx`)} download>
              <span class="dl-icon xlsx"><IconFileSheet size={24} /></span>
              <span class="dl-text"><strong>Excel</strong><span>För bokföring och analys · {label}</span></span>
              <IconDownload size={20} class="dl-arrow" />
            </a>
          </div>
          <p class="muted small">Innehåller registreringsnummer, mätarställningar, varje resa med adresser, syfte och kund, sammanställning per månad och ändringslogg. Välj år i stället för månad för årsrapporten.</p>
        </>
      ) : (
        <div class="offline-box"><IconWifiOff size={22} /><div><strong>Kräver anslutning till bilen</strong><p class="muted small">Rapporterna skapas av bilenheten. Slå på surfzonen och starta bilen.</p></div></div>
      )}
    </div>
  );
}
