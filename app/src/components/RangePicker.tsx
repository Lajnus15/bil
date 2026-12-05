/** Datumspann för Resor (lista och karta): snabbval och egna datum. */
import { IconChevronLeft, IconChevronRight } from './icons';
import { MONTHS } from '../lib/format';
import { atFirst, firstData } from '../lib/store';

export type RangeKind = 'day' | 'week' | 'month' | 'year' | 'custom';
/** `from`/`to` är lokala datum (YYYY-MM-DD), båda inklusive. */
export interface Range { kind: RangeKind; from: string; to: string }

const KINDS: [RangeKind, string][] = [['day', 'Idag'], ['week', '7 dagar'], ['month', 'Månad'], ['year', 'År'], ['custom', 'Eget']];

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s: string, n: number) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
/** Går det att backa från perioden (finns det data tidigare)? */
const atStart = (r: Range) => { const f = parse(r.from); return atFirst(f.getFullYear(), r.kind === 'month' ? f.getMonth() + 1 : null); };
/** Tidigaste datum att välja i "Eget": första månaden med data. */
const minDate = () => { const f = firstData.value; return f ? `${f.year}-${String(f.month).padStart(2, '0')}-01` : undefined; };

export function presetRange(kind: RangeKind, anchor: Date = new Date()): Range {
  const today = ymd(new Date());
  switch (kind) {
    case 'day': return { kind, from: today, to: today };
    case 'week': return { kind, from: addDays(today, -6), to: today };
    case 'month': return { kind, from: ymd(new Date(anchor.getFullYear(), anchor.getMonth(), 1)), to: ymd(new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0)) };
    case 'year': return { kind, from: `${anchor.getFullYear()}-01-01`, to: `${anchor.getFullYear()}-12-31` };
    default: return { kind: 'custom', from: addDays(today, -29), to: today };
  }
}

/** ISO-gränser (UTC) för filtrering: [start, slut) i lokal tid. */
export function rangeBounds(r: Range): [string, string] {
  return [parse(r.from).toISOString(), parse(addDays(r.to, 1)).toISOString()];
}

export function rangeLabel(r: Range): string {
  const f = parse(r.from);
  if (r.kind === 'month') { const m = MONTHS[f.getMonth()]; return `${m[0].toUpperCase()}${m.slice(1)} ${f.getFullYear()}`; }
  if (r.kind === 'year') return `Hela ${f.getFullYear()}`;
  if (r.kind === 'day') return 'Idag';
  if (r.kind === 'week') return 'Senaste 7 dagarna';
  const fmt = (d: Date) => d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  return `${fmt(f)} – ${fmt(parse(r.to))}`;
}

export function RangePicker({ value, onChange, stepper = true }: { value: Range; onChange: (r: Range) => void; stepper?: boolean }) {
  const now = new Date();
  const f = parse(value.from);
  const stepable = value.kind === 'month' || value.kind === 'year';
  const step = (d: number) => {
    const a = value.kind === 'month' ? new Date(f.getFullYear(), f.getMonth() + d, 1) : new Date(f.getFullYear() + d, 0, 1);
    onChange(presetRange(value.kind, a));
  };
  const atEnd = value.kind === 'month'
    ? f.getFullYear() === now.getFullYear() && f.getMonth() === now.getMonth()
    : f.getFullYear() === now.getFullYear();
  return (
    <div class="range-picker">
      <div class="chips-scroll" role="tablist" aria-label="Period">
        {KINDS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={value.kind === k} class={`chip-btn ${value.kind === k ? 'on' : ''}`}
            onClick={() => onChange(k === 'custom' ? { kind: 'custom', from: value.from, to: value.to } : presetRange(k))}>{l}</button>
        ))}
      </div>
      {stepper && stepable && (
        <div class="stepper">
          <button class="icon-btn" onClick={() => step(-1)} disabled={atStart(value)} aria-label="Föregående"><IconChevronLeft /></button>
          <span class="stepper-label">{rangeLabel(value)}</span>
          <button class="icon-btn" onClick={() => step(1)} disabled={atEnd} aria-label="Nästa"><IconChevronRight /></button>
        </div>
      )}
      {value.kind === 'custom' && (
        <div class="range-dates">
          <label>Från<input type="date" value={value.from} min={minDate()} max={value.to}
            onInput={(e) => { const v = (e.target as HTMLInputElement).value; if (v) onChange({ ...value, from: v }); }} /></label>
          <label>Till<input type="date" value={value.to} min={value.from} max={ymd(now)}
            onInput={(e) => { const v = (e.target as HTMLInputElement).value; if (v) onChange({ ...value, to: v }); }} /></label>
        </div>
      )}
    </div>
  );
}

/** Kompakt period (kartvyn): "‹ November 2026 ›" – tryck på texten för alla periodval. */
export function RangeBar({ value, onChange, open, onToggle }: {
  value: Range; onChange: (r: Range) => void; open: boolean; onToggle: () => void;
}) {
  const now = new Date();
  const f = parse(value.from);
  const stepable = value.kind === 'month' || value.kind === 'year';
  const step = (d: number) => {
    const a = value.kind === 'month' ? new Date(f.getFullYear(), f.getMonth() + d, 1) : new Date(f.getFullYear() + d, 0, 1);
    onChange(presetRange(value.kind, a));
  };
  const atEnd = value.kind === 'month'
    ? f.getFullYear() === now.getFullYear() && f.getMonth() === now.getMonth()
    : f.getFullYear() === now.getFullYear();
  return (
    <div class="stepper range-bar">
      <button class="icon-btn" onClick={() => step(-1)} disabled={!stepable || atStart(value)} aria-label="Föregående"><IconChevronLeft /></button>
      <button class={`range-bar-label ${open ? 'open' : ''}`} onClick={onToggle} aria-expanded={open}>
        {rangeLabel(value)}<IconChevronRight size={16} class="range-bar-chev" />
      </button>
      <button class="icon-btn" onClick={() => step(1)} disabled={!stepable || atEnd} aria-label="Nästa"><IconChevronRight /></button>
    </div>
  );
}
