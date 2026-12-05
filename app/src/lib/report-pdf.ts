/** PDF-körjournal skapad i telefonen (A4 liggande), samma upplägg som server/korjournal/reports/pdf.py. */
import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { MONTHS } from './format';
import { fmtKm, fmtKr, type Report } from './report';

const GRID = { lineColor: [153, 153, 153] as [number, number, number], lineWidth: 0.2 };
const HEAD = { fillColor: [232, 237, 242] as [number, number, number], textColor: 20, fontStyle: 'bold' as const };
const BASE = { fontSize: 7, cellPadding: 1.2, valign: 'top' as const, overflow: 'linebreak' as const, ...GRID };
const M = 10;

function lastY(doc: jsPDF) {
  return (doc as any).lastAutoTable?.finalY ?? 20;
}

export function renderPdf(r: Report): Blob {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
  doc.setProperties({ title: `Körjournal ${r.registration} ${r.period_label}`, author: r.company || 'Körjournal' });
  const W = doc.internal.pageSize.getWidth();

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(`Körjournal – ${r.period_label}`, M, 18);

  autoTable(doc, {
    startY: 22, theme: 'grid', margin: { left: M }, tableWidth: 216,
    styles: { ...BASE, fontSize: 8 },
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 38 }, 1: { cellWidth: 80 }, 2: { fontStyle: 'bold', cellWidth: 48 }, 3: { cellWidth: 50 } },
    body: [
      ['Registreringsnummer', r.registration || '–', 'Kalenderår', String(r.year)],
      ['Fordon', r.vehicle || '–', 'Mätarställning årets början', r.odometer_year_start != null ? `${fmtKm(r.odometer_year_start)} km` : '–'],
      ['Företag', r.company || '–', 'Mätarställning årets slut', r.odometer_year_end != null ? `${fmtKm(r.odometer_year_end)} km` : '–'],
    ],
  });

  doc.setFontSize(11);
  doc.text('Sammanställning', M, lastY(doc) + 8);
  const s = r.summary;
  autoTable(doc, {
    startY: lastY(doc) + 10, theme: 'grid', margin: { left: M }, tableWidth: 120,
    styles: { ...BASE, fontSize: 8 }, headStyles: HEAD, columnStyles: { 0: { fontStyle: 'bold' } },
    head: [['', 'Antal resor', 'Kilometer', 'Trängselskatt kr']],
    body: [
      ['Tjänsteresor', s.business_trips, fmtKm(s.business_km), fmtKr(s.business_toll)],
      ['Privatresor', s.private_trips, fmtKm(s.private_km), fmtKr(s.private_toll)],
      ['Ej klassificerade', s.unclassified_trips, fmtKm(s.unclassified_km), fmtKr(s.unclassified_toll)],
      ['Totalt', s.trips, fmtKm(s.total_km), fmtKr(s.total_toll)],
    ],
  });
  let y = lastY(doc) + 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(85);
  const notes: string[] = [];
  if (r.unclassified_count) notes.push(`Observera: ${r.unclassified_count} resa/resor är inte klassificerade.`);
  if (r.incomplete_count) notes.push(`Observera: ${r.incomplete_count} tjänsteresa/-resor saknar syfte/ärende eller kund/företag.`);
  if (r.open_trips) notes.push(`${r.open_trips} pågående resa/resor ingår inte.`);
  if (r.pending_changes) notes.push(`${r.pending_changes} ändring(ar) gjorda i telefonen är ännu inte synkade med servern men ingår i rapporten.`);
  notes.push(`Skapad i appen ${r.generated} från data synkad med servern ${r.synced ?? '–'}.`);
  for (const n of notes) { doc.text(n, M, y); y += 3.6; }
  doc.setTextColor(0);

  if (r.months.length) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('Per månad', M, y + 5);
    autoTable(doc, {
      startY: y + 7, theme: 'grid', margin: { left: M }, tableWidth: 165,
      styles: { ...BASE, fontSize: 8 }, headStyles: HEAD,
      head: [['Månad', 'Tjänst km', 'Privat km', 'Ej klass. km', 'Totalt km', 'Resor', 'Trängselskatt kr']],
      body: r.months.map((m) => [MONTHS[m.month - 1][0].toUpperCase() + MONTHS[m.month - 1].slice(1),
        fmtKm(m.business_km), fmtKm(m.private_km), fmtKm(m.unclassified_km), fmtKm(m.total_km), m.trips, fmtKr(m.total_toll)]),
    });
    if (r.odometer_km != null) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.text(`Körsträcka enligt mätarställning: ${fmtKm(r.odometer_km)} km. Registrerad körsträcka (GPS/korrigerad): ` +
        `${fmtKm(r.year_total_km)} km. Differens: ${fmtKm(r.difference_km)} km.`, M, lastY(doc) + 6);
    }
  }

  // Resor
  doc.addPage();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('Resor', M, 16);
  let anyEst = false;
  const body = r.rows.map((row) => {
    const est = row.odometer_estimated ? '*' : '';
    if (est) anyEst = true;
    const company = [row.customer, row.contact, row.visit_address].filter(Boolean).join('\n');
    return [row.date, `${row.start_time}–${row.end_time}`, fmtKm(row.odometer_start, 0) + est, fmtKm(row.odometer_end, 0) + est,
      fmtKm(row.distance_km) + (row.distance_corrected ? ' (k)' : ''), fmtKr(row.toll_sek), row.start_address, row.end_address,
      row.classification, row.purpose, company, row.driver, row.notes];
  });
  autoTable(doc, {
    startY: 19, theme: 'grid', margin: { left: M, right: M, bottom: 14 }, styles: BASE, headStyles: HEAD,
    head: [['Datum', 'Tid', 'Mätarst. start', 'Mätarst. slut', 'Km', 'Tull kr', 'Startadress', 'Slutadress', 'Typ', 'Ärende / syfte', 'Företag / kontakt', 'Förare', 'Anteckningar']],
    body: body.length ? body : [['Inga resor under perioden.', '', '', '', '', '', '', '', '', '', '', '', '']],
    columnStyles: { 0: { cellWidth: 17 }, 1: { cellWidth: 17 }, 2: { cellWidth: 17 }, 3: { cellWidth: 17 }, 4: { cellWidth: 12 }, 5: { cellWidth: 11 },
      6: { cellWidth: 33 }, 7: { cellWidth: 33 }, 8: { cellWidth: 15 }, 9: { cellWidth: 31 }, 10: { cellWidth: 31 }, 11: { cellWidth: 18 }, 12: { cellWidth: 23 } },
  });
  y = lastY(doc) + 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(85);
  if (anyEst) { doc.text('* = mätarställningen är beräknad utifrån senast registrerade mätarställning och körsträcka.', M, y); y += 3.6; }
  doc.text('(k) = körsträckan har korrigerats manuellt; ursprunglig GPS-sträcka finns i ändringsloggen och rådata.', M, y);
  y += 3.6;
  doc.text('Tull = uppskattad trängselskatt (Stockholm/Göteborg) enligt Transportstyrelsens taxor; Transportstyrelsens beslut gäller.', M, y);
  doc.setTextColor(0);

  // Ändringslogg
  if (r.audit.length) {
    doc.addPage();
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('Ändringslogg', M, 16);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text('Samtliga manuella ändringar under perioden. Ursprunglig GPS-registrering är oförändrad.', M, 20);
    autoTable(doc, {
      startY: 23, theme: 'grid', margin: { left: M, right: M, bottom: 14 }, styles: BASE, headStyles: HEAD,
      head: [['Tidpunkt', 'Objekt', 'Fält', 'Tidigare värde', 'Nytt värde', 'Orsak']],
      body: r.audit.map((a) => [a.local_ts, `${a.entity} ${a.entity_id}`, a.field, a.old_value, a.new_value, a.reason]),
      columnStyles: { 0: { cellWidth: 28 }, 1: { cellWidth: 26 }, 2: { cellWidth: 34 }, 3: { cellWidth: 70 }, 4: { cellWidth: 70 }, 5: { cellWidth: 49 } },
    });
  }

  // Intygande
  y = lastY(doc) + 10;
  if (y > doc.internal.pageSize.getHeight() - 40) { doc.addPage(); y = 20; }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('Intygande', M, y);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text('Jag intygar att uppgifterna i körjournalen är riktiga.', M, y + 6);
  doc.text('Ort och datum: ______________________________      Underskrift: ______________________________', M, y + 20);

  // Sidfot
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFontSize(7);
    doc.setTextColor(85);
    doc.text(`Körjournal ${r.registration} – ${r.period_label} – utskriven ${r.generated}`, M, 204);
    doc.text(`Sida ${p} av ${pages}`, W - M, 204, { align: 'right' });
  }
  return doc.output('blob');
}
