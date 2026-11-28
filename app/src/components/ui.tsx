import type { ComponentChildren } from 'preact';
import type { Classification, Trip } from '../lib/types';
import { CLASS_LABEL, km, place, time } from '../lib/format';
import { hasPending, withPending } from '../lib/store';

export function Badge({ c }: { c: Classification }) {
  return <span class={`cls cls-${c}`}>{CLASS_LABEL[c]}</span>;
}

export function Card({ title, children, actions }: { title?: string; children: ComponentChildren; actions?: ComponentChildren }) {
  return (
    <section class="card">
      {(title || actions) && <header>{title && <h2>{title}</h2>}{actions}</header>}
      {children}
    </section>
  );
}

export function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div class={`stat ${tone ?? ''}`}>
      <div class="stat-value">{value}</div>
      <div class="stat-label">{label}</div>
    </div>
  );
}

export function TripRow({ trip }: { trip: Trip }) {
  const t = withPending(trip);
  return (
    <a class="trip-row" href={`#/trips/${t.id}`}>
      <div class="trip-time">
        <strong>{time(t.start_ts)}</strong>
        <span>{t.status === 'open' ? 'pågår' : time(t.end_ts)}</span>
      </div>
      <div class="trip-main">
        <div class="trip-route">
          <span>{place(t.start_address, t.start)}</span>
          <span class="arrow">→</span>
          <span>{place(t.end_address, t.end)}</span>
        </div>
        <div class="trip-meta">
          <Badge c={t.classification} />
          {t.customer && <span class="muted">{t.customer}</span>}
          {hasPending(t.id) && <span class="muted" title="Väntar på synk">⟳</span>}
        </div>
      </div>
      <div class="trip-km">{km(t.distance_km)}</div>
    </a>
  );
}

export function Empty({ children }: { children: ComponentChildren }) {
  return <p class="empty">{children}</p>;
}

export function Field({ label, children, hint }: { label: string; children: ComponentChildren; hint?: string }) {
  return (
    <label class="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function YearMonthPicker({ year, month, onChange, allowYear = true }: {
  year: number; month: number | null; onChange: (y: number, m: number | null) => void; allowYear?: boolean;
}) {
  const now = new Date().getFullYear();
  const years = [now, now - 1, now - 2, now - 3];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Maj', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dec'];
  return (
    <div class="picker">
      <select value={year} onChange={(e) => onChange(Number((e.target as HTMLSelectElement).value), month)} aria-label="År">
        {years.map((y) => <option value={y} key={y}>{y}</option>)}
      </select>
      <select value={month ?? ''} onChange={(e) => {
        const v = (e.target as HTMLSelectElement).value;
        onChange(year, v ? Number(v) : null);
      }} aria-label="Månad">
        {allowYear && <option value="">Hela året</option>}
        {months.map((m, i) => <option value={i + 1} key={m}>{m}</option>)}
      </select>
    </div>
  );
}
