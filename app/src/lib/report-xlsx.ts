/** Excel-körjournal skapad i telefonen. En minimal XLSX-skrivare (Office Open XML + zip via fflate)
 * räcker – vi behöver bara text, tal, fetstil, kolumnbredder, låst rubrikrad och filter. */
import { strToU8, zipSync } from 'fflate';
import { MONTHS } from './format';
import type { Report, ReportRow } from './report';

type Cell = string | number | null | undefined;
type Style = 0 | 1 | 2 | 3;   // 0 normal, 1 rubrik, 2 tal 0.0, 3 heltal
interface Sheet { name: string; cols: number[]; rows: { cells: Cell[]; styles?: Style[]; bold?: boolean }[]; header?: boolean }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // Otillåtna kontrolltecken i XML
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

function colName(i: number) {
  let s = '';
  for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

function sheetXml(sh: Sheet) {
  const rows = sh.rows.map((r, ri) => {
    const cells = r.cells.map((v, ci) => {
      if (v == null || v === '') return '';
      const ref = `${colName(ci)}${ri + 1}`;
      const st = (sh.header && ri === 0) || r.bold ? 1 : r.styles?.[ci] ?? 0;
      if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}" s="${st}"><v>${v}</v></c>`;
      return `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
    }).join('');
    return `<row r="${ri + 1}">${cells}</row>`;
  }).join('');
  const lastCol = colName(Math.max(1, sh.cols.length) - 1);
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    (sh.header ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '') +
    `<cols>${sh.cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${rows}</sheetData>` +
    (sh.header && sh.rows.length > 1 ? `<autoFilter ref="A1:${lastCol}${sh.rows.length}"/>` : '') +
    '</worksheet>';
}

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="0.0"/></numFmts>' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFE8EDF2"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>' +
  '<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>' +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

export function buildXlsx(sheets: Sheet[]): Blob {
  const files: Record<string, Uint8Array> = {};
  const n = sheets.length;
  files['[Content_Types].xml'] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
    '</Types>');
  files['_rels/.rels'] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>');
  files['xl/workbook.xml'] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
    sheets.map((s, i) => `<sheet name="${esc(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
    '</sheets></workbook>');
  files['xl/_rels/workbook.xml.rels'] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
    `<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    '</Relationships>');
  files['xl/styles.xml'] = strToU8(STYLES);
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s)); });
  return new Blob([zipSync(files, { level: 6 }) as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const TRIP_COLS: [string, number][] = [
  ['Resa-ID', 8], ['Datum', 11], ['Starttid', 8], ['Sluttid', 8], ['Mätarställning start', 12], ['Mätarställning slut', 12],
  ['Mätarställning beräknad', 10], ['Km', 8], ['GPS-km', 8], ['Trängselskatt (kr)', 10], ['Startadress', 36], ['Slutadress', 36], ['Typ', 14],
  ['Syfte/ärende', 30], ['Kund/företag', 24], ['Kontaktperson', 18], ['Besöksadress', 28], ['Förare', 14], ['Anteckningar', 30],
];
const TRIP_STYLES: Style[] = [3, 0, 0, 0, 3, 3, 0, 2, 2, 3];

function tripSheet(name: string, rows: ReportRow[]): Sheet {
  return {
    name, header: true, cols: TRIP_COLS.map((c) => c[1]),
    rows: [{ cells: TRIP_COLS.map((c) => c[0]) }, ...rows.map((r) => ({
      styles: TRIP_STYLES,
      cells: [r.trip_id, r.date, r.start_time, r.end_time, r.odometer_start, r.odometer_end, r.odometer_estimated ? 'ja' : '',
        r.distance_km, r.gps_distance_km, r.toll_sek, r.start_address, r.end_address, r.classification, r.purpose, r.customer,
        r.contact, r.visit_address, r.driver, r.notes],
    }))],
  };
}

export function renderXlsx(r: Report): Blob {
  const s = r.summary;
  const info: [string, Cell][] = [
    ['Körjournal', r.period_label], ['Registreringsnummer', r.registration], ['Fordon', r.vehicle], ['Företag', r.company],
    ['Kalenderår', r.year], ['Mätarställning årets början (km)', r.odometer_year_start], ['Mätarställning årets slut (km)', r.odometer_year_end],
    ['Utskriven', r.generated], ['Synkad med servern', r.synced], ['', ''],
    ['Tjänsteresor (km)', s.business_km], ['Privatresor (km)', s.private_km], ['Ej klassificerade (km)', s.unclassified_km],
    ['Totalt (km)', s.total_km], ['Antal resor', s.trips], ['Tjänsteresor utan syfte/kund', r.incomplete_count], ['', ''],
    ['Trängselskatt tjänsteresor (kr)', s.business_toll], ['Trängselskatt privatresor (kr)', s.private_toll],
    ['Trängselskatt ej klassificerade (kr)', s.unclassified_toll], ['Trängselskatt totalt (kr)', s.total_toll],
  ];
  if (r.odometer_km != null) info.push(['Körsträcka enligt mätare (km)', r.odometer_km], ['Differens mätare − registrerat (km)', r.difference_km]);
  const summary: Sheet = {
    name: 'Sammanställning', cols: [36, 24, 12, 12, 12, 8, 14],
    rows: info.map(([k, v]) => ({ cells: [k, v], styles: [1 as Style, (typeof v === 'number' ? 2 : 0) as Style] })),
  };
  if (r.months.length) {
    summary.rows.push({ cells: [] }, { cells: ['Månad', 'Tjänst km', 'Privat km', 'Ej klass. km', 'Totalt km', 'Resor', 'Trängselskatt kr'], bold: true });
    for (const m of r.months) {
      summary.rows.push({ styles: [0, 2, 2, 2, 2, 3, 3], cells: [MONTHS[m.month - 1][0].toUpperCase() + MONTHS[m.month - 1].slice(1),
        m.business_km, m.private_km, m.unclassified_km, m.total_km, m.trips, m.total_toll] });
    }
  }
  const sheets: Sheet[] = [summary];
  if (r.month == null) {
    sheets.push(tripSheet('Alla resor', r.rows));
    for (let m = 1; m <= 12; m++) {
      const rows = r.rows.filter((x) => Number(x.date.slice(5, 7)) === m);
      if (rows.length) sheets.push(tripSheet(MONTHS[m - 1][0].toUpperCase() + MONTHS[m - 1].slice(1), rows));
    }
  } else {
    sheets.push(tripSheet('Resor', r.rows));
  }
  sheets.push({
    name: 'Ändringslogg', header: true, cols: [17, 14, 7, 22, 36, 36, 28],
    rows: [{ cells: ['Tidpunkt', 'Objekt', 'ID', 'Fält', 'Tidigare värde', 'Nytt värde', 'Orsak'] },
      ...r.audit.map((a) => ({ styles: [0, 0, 3] as Style[], cells: [a.local_ts, a.entity, a.entity_id, a.field, a.old_value, a.new_value, a.reason] }))],
  });
  return buildXlsx(sheets);
}
