/** Diagram i SVG (inga bibliotek). Färger: tjänst, privat, ej klassificerad (validerad palett,
 * se style.css --c-*). Identitet bärs också av förklaring med namn och värde – aldrig bara färg. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { km, MONTHS } from '../lib/format';

export interface Split { business: number; private: number; unclassified: number }
const SERIES = [
  ['business', 'Tjänst'],
  ['private', 'Privat'],
  ['unclassified', 'Ej klassificerad'],
] as const;

/** Horisontell andelsstapel med förklaring (namn + km). */
export function SplitBar({ data, compact = false }: { data: Split; compact?: boolean }) {
  const total = data.business + data.private + data.unclassified;
  const visible = SERIES.filter(([k]) => data[k] > 0);
  return (
    <div class="split">
      <div class="split-bar" role="img"
        aria-label={SERIES.map(([k, l]) => `${l} ${km(data[k])}`).join(', ')}>
        {total === 0 ? <span class="split-empty" /> : visible.map(([k]) => (
          <span key={k} class={`split-seg c-${k}`} style={{ flexGrow: data[k] }} />
        ))}
      </div>
      {!compact && (
        <ul class="legend">
          {SERIES.filter(([k]) => k !== 'unclassified' || data[k] > 0).map(([k, l]) => (
            <li key={k}><span class={`swatch c-${k}`} />{l}<strong>{km(data[k])}</strong></li>
          ))}
        </ul>
      )}
    </div>
  );
}

// PAD_R: plats till höger för skalans siffror, så att staplarna aldrig täcker dem.
const W0 = 320, H0 = 150, PAD_L = 4, PAD_R = 26, PAD_B = 20, PAD_T = 8, GAP = 2, R = 4;

function niceMax(v: number) {
  if (v <= 0) return 100;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** Rektangel med rundade övre hörn (dataänden), rak mot baslinjen. */
function topRounded(x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, h, w / 2);
  return `M${x} ${y + h}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h}Z`;
}

/** Staplat stapeldiagram per månad (km), med tryck/hover-tooltip. */
export function MonthBars({ months, highlight, onOpen, fill = false }: {
  months: (Split & { month: number })[]; highlight?: number;
  /** Tryck på en månad visar en länk till månadens resor. */
  onOpen?: (month: number) => void;
  /** Datorn: fyll kortets lediga yta (diagrammet får ytans proportioner i stället för fast 320×150). */
  fill?: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const box = useBoxSize(wrap, fill);
  const [W, H] = box ? fitView(box, W0, 110) : [W0, H0];
  const [sel, setSel] = useState<number | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const totals = months.map((m) => m.business + m.private + m.unclassified);
  const max = niceMax(Math.max(...totals, 1));
  const plotH = H - PAD_B - PAD_T;
  const colW = (W - PAD_L - PAD_R) / 12;
  const barW = Math.min(16, colW - 8);
  const y = (v: number) => PAD_T + plotH - (v / max) * plotH;
  const active = sel ?? picked;
  const am = active != null ? months[active] : null;

  return (
    <div class={`chart ${fill ? 'fill' : ''}`}>
      <ul class="legend legend-top">
        {SERIES.map(([k, l]) => <li key={k}><span class={`swatch c-${k}`} />{l}</li>)}
      </ul>
      <div class="chart-wrap" ref={wrap} onPointerLeave={() => setSel(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} class="chart-svg" role="img" aria-label="Kilometer per månad, tjänst och privat">
          {[0.5, 1].map((f) => (
            <g key={f}>
              <line x1={PAD_L} x2={W - PAD_R} y1={y(max * f)} y2={y(max * f)} class="grid" />
              <text x={W} y={y(max * f) + 3} class="axis" text-anchor="end">{Math.round(max * f)}</text>
            </g>
          ))}
          <line x1={PAD_L} x2={W - PAD_R} y1={y(0)} y2={y(0)} class="baseline" />
          <text x={W} y={y(0) + 3} class="axis" text-anchor="end">km</text>
          {months.map((m, i) => {
            const cx = PAD_L + colW * i + colW / 2;
            const x = cx - barW / 2;
            let acc = 0;
            const segs = SERIES.map(([k]) => ({ k, v: m[k] })).filter((s) => s.v > 0);
            return (
              <g key={m.month} class={`col ${active === i ? 'on' : ''} ${active != null && active !== i ? 'dim' : ''}`} style={{ '--i': i }}>
                {segs.map((s, j) => {
                  const y0 = y(acc), y1 = y(acc + s.v);
                  acc += s.v;
                  const top = j === segs.length - 1;
                  const h = Math.max(1, y0 - y1 - (j > 0 ? GAP : 0));
                  const yy = y1;
                  return top
                    ? <path key={s.k} d={topRounded(x, yy, barW, h, R)} class={`c-${s.k}`} />
                    : <rect key={s.k} x={x} y={yy} width={barW} height={h} class={`c-${s.k}`} />;
                })}
                <text x={cx} y={H - 5} class={`axis ${highlight === m.month ? 'axis-strong' : ''}`} text-anchor="middle">
                  {MONTHS[m.month - 1][0].toUpperCase()}
                </text>
                <rect x={PAD_L + colW * i} y={0} width={colW} height={H} fill="transparent"
                  onPointerEnter={(e) => { if (e.pointerType === 'mouse') setSel(i); }}
                  onClick={() => { setPicked(picked === i ? null : i); setSel(null); }} />
              </g>
            );
          })}
        </svg>
        {am && (
          <div class="tip" style={{ left: `${Math.min(78, Math.max(22, ((PAD_L + colW * active! + colW / 2) / W) * 100))}%` }}>
            <div class="tip-title">{MONTHS[am.month - 1][0].toUpperCase() + MONTHS[am.month - 1].slice(1)}</div>
            {SERIES.filter(([k]) => am[k] > 0 || k !== 'unclassified').map(([k, l]) => (
              <div class="tip-row" key={k}><span class={`swatch c-${k}`} />{l}<strong>{km(am[k])}</strong></div>
            ))}
          </div>
        )}
      </div>
      {onOpen && picked != null && (
        <button class="chart-open reveal" onClick={() => onOpen(months[picked].month)}>
          Visa resorna i {MONTHS[months[picked].month - 1]} →
        </button>
      )}
      {/* Samma siffror som tabell för skärmläsare (visas inte). */}
      <table class="sr-only">
          <caption>Kilometer per månad</caption>
          <thead><tr><th>Månad</th><th>Tjänst</th><th>Privat</th><th>Ej klass.</th></tr></thead>
          <tbody>{months.filter((m) => m.business + m.private + m.unclassified > 0).map((m) => (
            <tr key={m.month}><td>{MONTHS[m.month - 1]}</td><td>{km(m.business)}</td><td>{km(m.private)}</td><td>{km(m.unclassified)}</td></tr>
          ))}</tbody>
      </table>
    </div>
  );
}

/** Storleken (px) på ett element, uppdaterad när det ändras. `null` när mätningen är avstängd eller ännu inte gjord. */
export function useBoxSize(ref: { current: HTMLElement | null }, on = true) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!on || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth, h = el.clientHeight;
      if (w > 0 && h > 0) setSize((s) => (s && s.w === w && s.h === h ? s : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [on]);
  return on ? size : null;
}

/** viewBox som har ytans proportioner: minst `minW` bred och skalad högst 1,2× så att text och staplar
 *  får ungefär samma storlek oavsett kortets storlek. */
export function fitView(box: { w: number; h: number }, minW: number, minH: number): [number, number] {
  const w = Math.max(minW, box.w / 1.2);
  return [Math.round(w), Math.max(minH, Math.round((w * box.h) / box.w))];
}
