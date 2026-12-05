import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Classification } from '../lib/types';
import { ago, CLASS_LABEL, dateTime, MONTHS } from '../lib/format';
import { atFirst, lastSync, online, pendingCount, problemOps, syncing } from '../lib/store';
import { pendingSheetOpen } from './PendingSheet';
import { MenuButton } from './NavMenu';
import { IconAlert, IconChevronLeft, IconGlobe, IconChevronRight, IconSync, IconWifiOff } from './icons';

const SHORT: Record<Classification, string> = { unclassified: 'Ej klassificerad', business: 'Tjänst', private: 'Privat' };

export function Badge({ c, long = false }: { c: Classification; long?: boolean }) {
  return <span class={`cls cls-${c}`}><span class="cls-dot" />{long ? CLASS_LABEL[c] : SHORT[c]}</span>;
}

/** Anslutningsrutan: visar kontakt och väntande ändringar; tryck för detaljer (PendingSheet). */
export function StatusPill() {
  const o = online.value;
  const p = pendingCount.value;
  const bad = problemOps.value.length;
  const open = () => { pendingSheetOpen.value = true; };
  if (bad) return <button class="pill pill-warn" onClick={open}><IconAlert size={15} />{bad} att åtgärda</button>;
  if (syncing.value && o !== false) return <button class="pill" onClick={open}><IconSync size={15} class="spin" />Synkar</button>;
  if (o === false) return (
    <button class="pill pill-off" onClick={open} title={lastSync.value ? `Senast synkad ${dateTime(lastSync.value)}` : ''}>
      <IconWifiOff size={15} />{p ? `${p} väntar` : 'Offline'}
    </button>
  );
  return <button class="pill pill-ok" onClick={open}><IconGlobe size={15} />{p ? `${p} väntar` : 'Ansluten'}</button>;
}

/** Hur färsk den lokala kopian är ("nyss", "idag 08:12"). Samma form som överallt i appen. */
export const syncedAgo = (iso: string | null) => ago(iso);

export function SyncedLine({ prefix = 'Synkad med servern' }: { prefix?: string }) {
  return <p class="synced-line"><IconSync size={14} />{prefix} {syncedAgo(lastSync.value)}</p>;
}

/** Hur långt rubriken har krympt (0 = utfälld visningsyta, 1 = kompakt fält). Sätts som CSS-variabler. */
function useCollapse(ref: { current: HTMLElement | null }) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    const update = () => {
      frame = 0;
      const range = Math.max(1, el.offsetHeight - el.querySelector<HTMLElement>('.ph-bar')!.offsetHeight);
      let c = Math.min(1, Math.max(0, window.scrollY / range));
      if (reduce) c = c > 0.5 ? 1 : 0;
      el.style.setProperty('--c', c.toFixed(3));
      const ct = Math.max(0, (c - 0.55) / 0.45);
      el.style.setProperty('--ct', ct.toFixed(3));
      el.toggleAttribute('data-compact', ct > 0.5);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);
}

/** Sidhuvud i One UI-stil: stor rubrik i en visningsyta överst som krymper till ett kompakt fält vid scroll.
 *  Innehållet börjar längre ner, där tummen når, och statusfältet skyddas av det kompakta fältet. */
export function PageHeader({ title, subtitle, back }: { title: string; subtitle?: ComponentChildren; back?: string }) {
  const ref = useRef<HTMLElement>(null);
  useCollapse(ref);
  return (
    <header class="page-header" ref={ref}>
      {/* Kompakt fält som tonas in vid scroll (titel, tillbakapil och anslutning). */}
      <div class="ph-bar">
        <div class="ph-bar-inner">
          {back ? <a class="icon-btn back-btn" href={back} aria-label="Tillbaka" tabIndex={-1}><IconChevronLeft /></a> : <MenuButton tabIndex={-1} />}
          <span class={`ph-bar-title ${back ? 'with-back' : ''}`} aria-hidden="true">{title}</span>
          <div class="ph-actions"><StatusPill /></div>
        </div>
      </div>
      {/* Utfällt läge: rubrik och anslutning på samma rad, direkt under statusfältet. */}
      <div class="ph-view">
        <div class="ph-row">
          {back ? <a class="icon-btn back-btn" href={back} aria-label="Tillbaka"><IconChevronLeft /></a> : <MenuButton />}
          <h1>{title}</h1>
          <div class="ph-actions"><StatusPill /></div>
        </div>
        {subtitle && <p class="ph-sub">{subtitle}</p>}
      </div>
    </header>
  );
}

export function Card({ title, children, actions, class: cls = '', fold, summary, open, tone, icon }: {
  title?: ComponentChildren; children: ComponentChildren; actions?: ComponentChildren; class?: string;
  /** Hopfällbart kort: bara rubrik och sammanfattning syns tills det öppnas. */
  fold?: boolean; summary?: ComponentChildren; open?: boolean; tone?: 'warn' | 'ok'; icon?: ComponentChildren;
}) {
  if (fold) return <Fold {...{ title, summary, open, tone, icon, cls }}>{children}</Fold>;
  return (
    <section class={`card ${cls}`}>
      {(title || actions) && <header class="card-h">{title && <h2>{title}</h2>}{actions}</header>}
      {children}
    </section>
  );
}

/** Öppna och scrolla till ett kort på Mer-sidan (id="kort-…"). */
export function openCard(target: string) {
  const el = document.getElementById(`kort-${target}`);
  el?.querySelectorAll('.fold').forEach((d) => d.dispatchEvent(new Event('fold:open')));
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/** Hopfällbart kort med mjuk öppning. Öppnas också av sig självt när ``open`` blir sant (t.ex. när något
 *  behöver åtgärdas) och av händelsen ``fold:open`` (länkar som #/settings?visa=…). */
function Fold({ title, summary, open = false, tone, icon, cls, children }: {
  title?: ComponentChildren; summary?: ComponentChildren; open?: boolean; tone?: 'warn' | 'ok';
  icon?: ComponentChildren; cls: string; children: ComponentChildren;
}) {
  const [isOpen, setOpen] = useState(open);
  const el = useRef<HTMLElement>(null);
  useEffect(() => { if (open) setOpen(true); }, [open]);
  useEffect(() => {
    const e = el.current;
    const h = () => setOpen(true);
    e?.addEventListener('fold:open', h);
    return () => e?.removeEventListener('fold:open', h);
  }, []);
  return (
    <section ref={el} class={`card fold ${isOpen ? 'open' : ''} ${cls}`}>
      <button class="fold-h" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        {icon && <span class={`lr-icon ${tone ?? ''}`}>{icon}</span>}
        <span class="fold-title"><h2>{title}</h2>{summary != null && summary !== '' && <span class={`fold-sum ${tone ?? ''}`}>{summary}</span>}</span>
        <IconChevronRight size={18} class="fold-chev" />
      </button>
      <div class="fold-wrap" aria-hidden={!isOpen}>
        <div class="fold-inner"><div class="fold-body">{children}</div></div>
      </div>
    </section>
  );
}

export function Empty({ children, icon }: { children: ComponentChildren; icon?: ComponentChildren }) {
  return <div class="empty">{icon && <div class="empty-icon">{icon}</div>}<p>{children}</p></div>;
}

export function Field({ label, children, hint, warn, required }: { label: string; children: ComponentChildren; hint?: string; warn?: boolean; required?: boolean }) {
  return (
    <label class={`field ${required ? 'required' : ''}`}>
      <span class="field-label">{label}</span>
      {children}
      {hint && <small class={warn ? 'warn-text' : 'muted'}>{hint}</small>}
    </label>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; label: string;
}) {
  const idx = Math.max(0, options.findIndex(([v]) => v === value));
  return (
    <div class="segmented" role="tablist" aria-label={label} style={{ '--n': options.length, '--i': idx } as any}>
      <span class="seg-thumb" aria-hidden="true" />
      {options.map(([v, l]) => (
        <button key={v} role="tab" aria-selected={v === value} class={v === value ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

/** ‹ november 2026 ›  – med växling till helår. */
export function PeriodStepper({ year, month, onChange, allowYear = true }: {
  year: number; month: number | null; onChange: (y: number, m: number | null) => void; allowYear?: boolean;
}) {
  const now = new Date();
  const atEnd = month ? year === now.getFullYear() && month === now.getMonth() + 1 : year === now.getFullYear();
  const step = (d: number) => {
    if (!month) return onChange(year + d, null);
    let m = month + d, y = year;
    if (m < 1) { m = 12; y--; } else if (m > 12) { m = 1; y++; }
    onChange(y, m);
  };
  const label = month ? `${MONTHS[month - 1][0].toUpperCase()}${MONTHS[month - 1].slice(1)} ${year}` : `Hela ${year}`;
  return (
    <div class="stepper">
      <button class="icon-btn" onClick={() => step(-1)} disabled={atFirst(year, month)} aria-label="Föregående"><IconChevronLeft /></button>
      <span class="stepper-label">{label}</span>
      <button class="icon-btn" onClick={() => step(1)} disabled={atEnd} aria-label="Nästa"><IconChevronRight /></button>
      {allowYear && (
        <button class="chip-btn" onClick={() => onChange(year, month ? null : (year === now.getFullYear() ? now.getMonth() + 1 : 12))}>
          {month ? 'År' : 'Månad'}
        </button>
      )}
    </div>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return <div class="skeleton-list" aria-busy="true">{Array.from({ length: rows }, (_, i) => <div class="skeleton-card" key={i} />)}</div>;
}

/** Siffra som räknar upp mjukt till sitt värde. */
export function CountUp({ value, format }: { value: number; format: (v: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { setShown(value); return; }
    const start = performance.now(), a = from.current, b = value, dur = 600;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      setShown(a + (b - a) * e);
      if (p < 1) raf = requestAnimationFrame(tick); else from.current = b;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{format(shown)}</>;
}

export function ListRow({ icon, label, value, href, onClick, tone }: {
  icon?: ComponentChildren; label: ComponentChildren; value?: ComponentChildren; href?: string; onClick?: () => void; tone?: string;
}) {
  // Värdet visas alltid som en sammanfattning under rubriken (som i One UI), så att alla rader ser likadana ut.
  const inner = (
    <>
      {icon && <span class={`lr-icon ${tone ?? ''}`}>{icon}</span>}
      <span class="lr-label">{label}{value != null && value !== '' && <span class="lr-summary">{value}</span>}</span>
      {(href || onClick) && <IconChevronRight size={18} class="lr-chev" />}
    </>
  );
  if (href) return <a class="list-row" href={href}>{inner}</a>;
  if (onClick) return <button class="list-row" onClick={onClick}>{inner}</button>;
  return <div class="list-row">{inner}</div>;
}

/** Bred skärm (dator): sidomeny, flera kolumner och lista + karta sida vid sida. Samma gräns som i style.css. */
export const WIDE_QUERY = '(min-width: 1100px)';
export function useWide() {
  const [wide, setWide] = useState(() => typeof matchMedia === 'function' && matchMedia(WIDE_QUERY).matches);
  useEffect(() => {
    const m = matchMedia(WIDE_QUERY);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}
