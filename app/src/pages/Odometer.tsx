import { useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Card, Empty, Field, PageHeader, PeriodStepper, useWide } from '../components/ui';
import { fitView, MonthBars, useBoxSize } from '../components/charts';
import { IconGauge, IconTrash } from '../components/icons';
import { km, MONTHS, num0, periodBounds, shortDate } from '../lib/format';
import { readingFor, readingsWithPending } from '../lib/odometer';
import { deleteOdometer, saveOdometer, showToast, trips } from '../lib/store';
import type { OdometerReading } from '../lib/types';
import { summarize } from '../lib/summary';

export function Odometer() {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [vals, setVals] = useState({ year_start: '', year_end: '', other: '', otherNote: '' });
  const [editing, setEditing] = useState<null | 'year_start' | 'year_end'>(null);

  // Lokal kopia (synkas från bilen) + ändringar som väntar i utkorgen.
  const readings = readingsWithPending().filter((r) => r.year === year);
  const value = (kind: 'year_start' | 'year_end') => readingFor(year, kind);
  const ys = value('year_start');
  const ye = value('year_end');
  const [s, e] = periodBounds(year);
  const sum = summarize(trips.value, s, e);
  const meterKm = ys != null && ye != null ? ye - ys : null;
  const diffKm = meterKm != null ? meterKm - sum.total_km : null;
  const pct = meterKm ? Math.min(100, (sum.total_km / meterKm) * 100) : null;
  const wide = useWide();

  function remove(r: OdometerReading | undefined) {
    if (!r) return;
    const when = r.kind === 'year_start' ? `årets början ${r.year}` : r.kind === 'year_end' ? `årets slut ${r.year}` : shortDate(r.reading_date);
    if (!confirm(`Ta bort avläsningen ${num0(r.value_km)} km (${when})? Borttagningen sparas i ändringsloggen.`)) return;
    setEditing(null);
    void deleteOdometer(r);
  }
  const rowFor = (kind: 'year_start' | 'year_end') => readings.find((r) => r.kind === kind);
  const trash = (r: OdometerReading | undefined, label: string) => (
    <button class="icon-btn small-icon danger" aria-label={label} title={label} onClick={() => remove(r)}><IconTrash size={18} /></button>
  );

  async function submit(kind: 'year_start' | 'year_end' | 'other') {
    const raw = kind === 'other' ? vals.other : vals[kind];
    const v = Number(raw.replace(/\s/g, '').replace(',', '.'));
    if (!raw || !isFinite(v) || v < 0) { showToast('Ange en giltig mätarställning i km', { tone: 'warn' }); return; }
    const today = new Date().toISOString().slice(0, 10);
    const readingDate = kind === 'year_start' ? `${year}-01-01` : kind === 'year_end' ? `${year}-12-31` : today;
    await saveOdometer({ year, kind, value_km: v, reading_date: readingDate, note: kind === 'other' ? vals.otherNote || null : null });
    setVals({ ...vals, [kind]: '', ...(kind === 'other' ? { otherNote: '' } : {}) });
    setEditing(null);
    showToast('Mätarställning sparad', { tone: 'ok' });
  }

  const input = (k: 'year_start' | 'year_end' | 'other', placeholder: string) => (
    <div class="inline">
      <input inputMode="numeric" value={vals[k]} placeholder={placeholder}
        onInput={(e) => setVals({ ...vals, [k]: (e.target as HTMLInputElement).value })} />
      <button class="btn-primary" onClick={() => submit(k)} disabled={!vals[k]}>Spara</button>
    </div>
  );

  const reading = (k: 'year_start' | 'year_end', title: string, sub: string, v: number | null) => (
    <div class="odo">
      <div class="odo-head"><span class="eyebrow">{title}</span><span class="muted small">{sub}</span></div>
      {v != null && editing !== k ? (
        <div class="odo-value-row">
          <span class="odo-value">{num0(v)}<span class="unit">km</span></span>
          <span class="odo-actions">
            <button class="btn-ghost small" onClick={() => setEditing(k)}>Ändra</button>
            {trash(rowFor(k), `Ta bort ${title.toLowerCase()}`)}
          </span>
        </div>
      ) : (
        <Field label={v != null ? 'Ny mätarställning (ändringen loggas)' : 'Ange mätarställning'}>{input(k, 'km')}</Field>
      )}
    </div>
  );

  return (
    <div class="page">
      <PageHeader title="Mätare" subtitle="Mätarställningen anges för hand – GPS-sträckan är bara en jämförelse." />
      <div class="toolbar"><PeriodStepper year={year} month={null} allowYear={false} onChange={(y) => setYear(y)} /></div>

      <div class={wide ? 'odo-wide' : 'cols'}>
      {wide ? <OdoCharts year={year} ys={ys} ye={ye} readings={readings} /> : null}
      <Side wide={wide}>
      <section class="card odo-card">
        {reading('year_start', 'Årets början', `1 jan ${year}`, ys)}
        <div class="divider" />
        {reading('year_end', 'Årets slut', `31 dec ${year}`, ye)}
      </section>

      <Card title="Jämförelse">
        <div class="compare">
          <div><span class="eyebrow">Registrerat</span><strong>{km(sum.total_km)}</strong><span class="muted small">GPS / korrigerat</span></div>
          <div><span class="eyebrow">Enligt mätare</span><strong>{meterKm != null ? km(meterKm) : '–'}</strong><span class="muted small">{meterKm != null ? 'slut − början' : 'kräver båda värdena'}</span></div>
        </div>
        {pct != null && (
          <div class="meter-bar" role="img" aria-label={`Registrerat ${Math.round(pct)} % av mätarens sträcka`}><span style={{ width: `${pct}%` }} /></div>
        )}
        {diffKm != null && <p class="small">Differens: <strong>{km(diffKm)}</strong> {Math.abs(diffKm) > Math.max(50, (meterKm ?? 0) * 0.03) ? '– kontrollera om enheten varit avstängd under körning.' : '– inom normal avvikelse.'}</p>}
        {ys != null && ye == null && year === thisYear && <p class="small">Beräknad mätarställning nu: <strong>≈ {num0(ys + sum.total_km)} km</strong></p>}
      </Card>

      <Card title="Övriga avläsningar">
        <div class="form">
          <Field label="Ny avläsning idag">{input('other', 'km')}</Field>
          <Field label="Anteckning"><input value={vals.otherNote} onInput={(e) => setVals({ ...vals, otherNote: (e.target as HTMLInputElement).value })} placeholder="t.ex. service" /></Field>
        </div>
        {readings.filter((r) => r.kind === 'other').length === 0 ? <Empty icon={<IconGauge size={26} />}>Inga övriga avläsningar.</Empty> : (
          <div class="list">{readings.filter((r) => r.kind === 'other').map((r, i) => (
            <div class="list-row" key={`${r.id}-${i}`}><span class="lr-label"><span>{num0(r.value_km)} km</span><span class="lr-summary">{shortDate(r.reading_date)}{r.note ? ` · ${r.note}` : ''}</span></span>{trash(r, `Ta bort avläsningen ${r.reading_date ?? ''}`)}</div>
          ))}</div>
        )}
      </Card>
      </Side>
      </div>
    </div>
  );
}

/** På datorn ligger korten i en egen kolumn bredvid diagrammen; på telefonen direkt i `.cols`. */
function Side({ wide, children }: { wide: boolean; children: ComponentChildren }) {
  return wide ? <div class="odo-side">{children}</div> : <>{children}</>;
}

/** Datorn: mätarställningen under året (beräknad från körda km + avläsningar) och km per månad. */
function OdoCharts({ year, ys, ye, readings }: { year: number; ys: number | null; ye: number | null; readings: OdometerReading[] }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const box = useBoxSize(boxRef);
  const months = Array.from({ length: 12 }, (_, i) => {
    const [a, b] = periodBounds(year, i + 1);
    const s = summarize(trips.value, a, b);
    return { month: i + 1, business: s.business_km, private: s.private_km, unclassified: s.unclassified_km };
  });
  const now = new Date();
  const lastMonth = year < now.getFullYear() ? 12 : year === now.getFullYear() ? now.getMonth() + 1 : 0;
  // Beräknad mätarställning vid varje månadsslut (eller körda km totalt om årets början saknas).
  let acc = 0;
  const line: [number, number][] = [[0, ys ?? 0]];
  months.forEach((m, i) => {
    if (i + 1 > lastMonth) return;
    acc += m.business + m.private + m.unclassified;
    const x = i + 1 === lastMonth && year === now.getFullYear() ? i + now.getDate() / 31 : i + 1;
    line.push([x, (ys ?? 0) + acc]);
  });
  const doy = (iso: string) => { const d = new Date(iso); return (d.getMonth() + (d.getDate() - 1) / 31); };
  const dots: { x: number; v: number; label: string }[] = [];
  if (ys != null) dots.push({ x: 0, v: ys, label: `Årets början: ${num0(ys)} km` });
  for (const r of readings) if (r.kind === 'other' && r.reading_date) dots.push({ x: doy(r.reading_date), v: r.value_km, label: `${shortDate(r.reading_date)}: ${num0(r.value_km)} km${r.note ? ` (${r.note})` : ''}` });
  if (ye != null) dots.push({ x: 12, v: ye, label: `Årets slut: ${num0(ye)} km` });

  const vals = [...line.map((p) => p[1]), ...dots.map((d) => d.v)];
  const lo = Math.min(...vals), hi = Math.max(...vals, lo + 10);
  const [W, H] = box ? fitView(box, 480, 150) : [640, 220];
  const L = 8, R = 64, T = 12, B = 24;
  const X = (x: number) => L + (x / 12) * (W - L - R);
  const Y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const path = line.map(([x, v], i) => `${i ? 'L' : 'M'}${X(x).toFixed(1)} ${Y(v).toFixed(1)}`).join('');
  const area = `${path}L${X(line[line.length - 1][0]).toFixed(1)} ${H - B}L${X(0)} ${H - B}Z`;
  const fmt = (v: number) => ys != null ? num0(v) : `${num0(v)}`;

  return (
    <div class="odo-charts">
      <Card title={ys != null ? `Mätarställning ${year}` : `Körda km ${year}`}
        actions={<span class="card-total">{ys != null ? `≈ ${num0(line[line.length - 1][1])} km` : km(acc)}</span>}>
        <div class="odo-box" ref={boxRef}><svg viewBox={`0 0 ${W} ${H}`} class="chart-svg odo-svg" role="img"
          aria-label={ys != null ? `Beräknad mätarställning under ${year}` : `Körda kilometer under ${year}`}>
          {[0, 0.5, 1].map((f) => {
            const v = lo + (hi - lo) * f;
            return (
              <g key={f}>
                <line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} class="grid" />
                <text x={W - R + 8} y={Y(v) + 3} class="axis">{fmt(v)}</text>
              </g>
            );
          })}
          {MONTHS.map((m, i) => <text key={m} x={X(i + 0.5)} y={H - 6} class="axis" text-anchor="middle">{m[0].toUpperCase()}</text>)}
          {line.length > 1 && <path d={area} class="odo-area" />}
          {line.length > 1 && <path d={path} class="odo-line" />}
          {dots.map((d) => <circle key={d.label} cx={X(d.x)} cy={Y(d.v)} r={5} class="odo-dot"><title>{d.label}</title></circle>)}
        </svg></div>
        <p class="muted small">{ys != null
          ? 'Linjen är årets början plus registrerade km. Prickarna är dina avläsningar – ligger de långt från linjen saknas körning i journalen.'
          : 'Ange mätarställningen vid årets början för att se den beräknade mätarställningen.'}</p>
      </Card>
      <Card title={`Km per månad ${year}`}><MonthBars months={months} highlight={year === now.getFullYear() ? now.getMonth() + 1 : undefined} fill /></Card>
    </div>
  );
}
