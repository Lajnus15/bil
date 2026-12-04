import { useState } from 'preact/hooks';
import { Card, PageHeader, PeriodStepper, SyncedLine } from '../components/ui';
import { SplitBar } from '../components/charts';
import { IconAlert, IconDoc, IconDownload, IconFileSheet, IconShare } from '../components/icons';
import { km, kr, MONTHS, periodBounds } from '../lib/format';
import { lastSync, pendingCount, showToast, trips } from '../lib/store';
import { summarize } from '../lib/summary';
import { canShareFiles, download, share } from '../lib/share';

type Fmt = 'pdf' | 'xlsx';

export function Reports() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState<number | null>(now.getMonth() + 1);
  const [busy, setBusy] = useState<string | null>(null);
  const [s, e] = periodBounds(year, month);
  const sum = summarize(trips.value, s, e);
  const label = month ? `${MONTHS[month - 1]} ${year}` : `${year}`;
  const shareOk = canShareFiles();

  async function make(fmt: Fmt, action: 'download' | 'share') {
    const key = `${fmt}-${action}`;
    setBusy(key);
    try {
      // Lokal data används direkt (synkas löpande när bilen är ansluten). Ingen väntan på nätet,
      // så att dela-menyn fortfarande räknas som en direkt följd av knapptrycket.
      // Rapportmodulerna laddas först när de behövs (finns i appens offline-cache).
      const { buildReport } = await import('../lib/report');
      const r = buildReport(year, month);
      const blob = fmt === 'pdf'
        ? (await import('../lib/report-pdf')).renderPdf(r)
        : (await import('../lib/report-xlsx')).renderXlsx(r);
      const name = `${r.file_base}.${fmt}`;
      if (action === 'share') await share(blob, name, `Körjournal ${label}`);
      else { const where = await download(blob, name); showToast(`${fmt === 'pdf' ? 'PDF' : 'Excel'}: ${where}`, { tone: 'ok' }); }
    } catch (err) {
      console.error(err);
      showToast('Kunde inte skapa rapporten', { tone: 'warn' });
    } finally {
      setBusy(null);
    }
  }

  const item = (fmt: Fmt, title: string, sub: string, icon: preact.JSX.Element) => (
    <div class="download">
      <span class={`dl-icon ${fmt}`}>{icon}</span>
      <span class="dl-text"><strong>{title}</strong><span>{sub} · {label}</span></span>
      <span class="dl-actions">
        {shareOk && (
          <button class="icon-btn soft" aria-label={`Dela ${title}`} disabled={!!busy} onClick={() => make(fmt, 'share')}>
            {busy === `${fmt}-share` ? <span class="spinner" /> : <IconShare size={19} />}
          </button>
        )}
        <button class="icon-btn soft" aria-label={`Ladda ner ${title}`} disabled={!!busy} onClick={() => make(fmt, 'download')}>
          {busy === `${fmt}-download` ? <span class="spinner" /> : <IconDownload size={19} />}
        </button>
      </span>
    </div>
  );

  return (
    <div class="page">
      <PageHeader title="Rapporter" subtitle="Körjournal enligt Skatteverkets rekommenderade uppgifter." />
      <div class="toolbar"><PeriodStepper year={year} month={month} onChange={(y, m) => { setYear(y); setMonth(m); }} /></div>

      <div class="cols">
      <Card title={`Sammanställning ${label}`}>
        <div class="kpis">
          <div><span class="eyebrow">Totalt</span><strong>{km(sum.total_km)}</strong><span class="muted small">{sum.trips} resor</span></div>
          <div><span class="eyebrow">Tjänst</span><strong>{km(sum.business_km)}</strong><span class="muted small">{sum.business_trips} resor</span></div>
          <div><span class="eyebrow">Privat</span><strong>{km(sum.private_km)}</strong><span class="muted small">{sum.private_trips} resor</span></div>
        </div>
        <SplitBar data={{ business: sum.business_km, private: sum.private_km, unclassified: sum.unclassified_km }} compact />
        {sum.total_toll > 0 && (
          <p class="muted small">Trängselskatt {kr(sum.total_toll)} · tjänst {kr(sum.business_toll)} · privat {kr(sum.private_toll)}</p>
        )}
        {sum.unclassified_trips > 0 && (
          <a class="notice" href="#/trips?filter=unclassified"><IconAlert size={18} />{sum.unclassified_trips} resor är inte klassificerade och markeras i rapporten.</a>
        )}
      </Card>

      <Card title="Skapa körjournal">
        <div class="downloads">
          {item('pdf', 'PDF', 'För utskrift och arkiv', <IconDoc size={24} />)}
          {item('xlsx', 'Excel', 'För bokföring och analys', <IconFileSheet size={24} />)}
        </div>
        {!lastSync.value ? (
          <p class="notice"><IconAlert size={18} />Ingen data från servern ännu – anslut en gång för att synka.</p>
        ) : (
          <SyncedLine prefix="Skapas i telefonen från data synkad" />
        )}
        {pendingCount.value > 0 && <p class="muted small">{pendingCount.value === 1 ? '1 ändring' : `${pendingCount.value} ändringar`} som ännu inte synkats med servern kommer med i rapporten.</p>}
        <p class="muted small">Innehåller registreringsnummer, mätarställningar, varje resa med adresser, syfte och kund, sammanställning per månad och ändringslogg. Välj "År" för årsrapporten.</p>
      </Card>
      </div>
    </div>
  );
}
