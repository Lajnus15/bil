import { useEffect, useState } from 'preact/hooks';
import { Card, PageHeader, PeriodStepper, SyncedLine, useWide } from '../components/ui';
import type { Report } from '../lib/report';
import { SplitBar } from '../components/charts';
import { IconAlert, IconDoc, IconDownload, IconFileSheet, IconShare } from '../components/icons';
import { km, kr, MONTHS, periodBounds } from '../lib/format';
import { lastSync, missingInfo, outbox, pendingCount, showToast, trips, withPending } from '../lib/store';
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
  const incomplete = trips.value.filter((t) => t.start_ts >= s && t.start_ts < e && missingInfo(withPending(t)).length > 0).length;
  const label = month ? `${MONTHS[month - 1]} ${year}` : `${year}`;
  const shareOk = canShareFiles();
  const wide = useWide();
  // Datorn: körjournalen visas direkt på sidan (samma uppgifter som i PDF/Excel).
  const [preview, setPreview] = useState<Report | null>(null);
  useEffect(() => {
    if (!wide) return;
    let on = true;
    void import('../lib/report').then((m) => { if (on) setPreview(m.buildReport(year, month)); });
    return () => { on = false; };
  }, [wide, year, month, trips.value, outbox.value]);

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

      <Layout wide={wide} preview={<ReportPreview r={preview} label={label} />}>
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
        {incomplete > 0 && (
          <a class="notice" href="#/trips?filter=unclassified"><IconAlert size={18} />{incomplete === 1 ? '1 tjänsteresa saknar' : `${incomplete} tjänsteresor saknar`} syfte eller kund – komplettera innan du skapar rapporten.</a>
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
      </Layout>
    </div>
  );
}

const CLS: Record<string, string> = { Tjänst: 'business', Privat: 'private' };
const nf = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('sv-SE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Körjournalen som tabell (datorn). Klick på en rad öppnar resan. */
function ReportPreview({ r, label }: { r: Report | null; label: string }) {
  if (!r) return <Card title={`Körjournal ${label}`}><p class="muted small">Laddar…</p></Card>;
  return (
    <Card title={`Körjournal ${label}`} class="rep-preview"
      actions={<span class="card-total">{r.rows.length} resor · {km(r.summary.total_km)}</span>}>
      {r.rows.length === 0 ? <p class="muted small">Inga avslutade resor under perioden.</p> : (
        <div class="rep-table-wrap">
          <table class="rep-table">
            <thead><tr>
              <th>Datum</th><th>Tid</th><th class="num">Mätare</th><th class="num">Km</th><th>Från</th><th>Till</th>
              <th>Typ</th><th>Syfte / kund</th><th class="num">Tull</th>
            </tr></thead>
            <tbody>{r.rows.map((x) => (
              <tr key={x.trip_id} onClick={() => { location.hash = `#/trips/${x.trip_id}`; }} tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter') location.hash = `#/trips/${x.trip_id}`; }}>
                <td class="nowrap">{x.date}</td>
                <td class="nowrap">{x.start_time}–{x.end_time}</td>
                <td class="num nowrap">{x.odometer_start != null ? `${nf.format(x.odometer_start)}–${nf.format(x.odometer_end ?? 0)}${x.odometer_estimated ? '*' : ''}` : '–'}</td>
                <td class="num nowrap">{nf1.format(x.distance_km)}{x.distance_corrected ? '*' : ''}</td>
                <td class="clip" title={x.start_address}>{x.start_address}</td>
                <td class="clip" title={x.end_address}>{x.end_address}</td>
                <td><span class={`pill-dot ${CLS[x.classification] ?? 'unclassified'}`}>{x.classification}</span></td>
                <td class="clip" title={[x.purpose, x.customer].filter(Boolean).join(' · ')}>{[x.purpose, x.customer].filter(Boolean).join(' · ') || <span class="muted">–</span>}</td>
                <td class="num nowrap">{x.toll_sek ? kr(x.toll_sek) : ''}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <p class="muted small">* beräknad mätarställning eller korrigerad sträcka. Klicka på en rad för att öppna resan.</p>
    </Card>
  );
}

/** Telefonen: korten under varandra. Datorn: korten till vänster och körjournalen till höger. */
function Layout({ wide, preview, children }: { wide: boolean; preview: preact.ComponentChildren; children: preact.ComponentChildren }) {
  if (!wide) return <div class="cols">{children}</div>;
  return <div class="rep-wide"><div class="rep-side">{children}</div>{preview}</div>;
}
