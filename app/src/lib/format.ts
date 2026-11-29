import type { Classification } from './types';

export const CLASS_LABEL: Record<Classification, string> = {
  unclassified: 'Ej klassificerad', business: 'Tjänst', private: 'Privat',
};
export const MONTHS = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti',
  'september', 'oktober', 'november', 'december'];

const nf1 = new Intl.NumberFormat('sv-SE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 0 });

export const km = (v: number | null | undefined) => (v == null ? '–' : `${nf1.format(v)} km`);
export const num0 = (v: number | null | undefined) => (v == null ? '–' : nf0.format(v));
/** Svensk decimalform med en decimal ("80,6"). */
export const num1 = (v: number | null | undefined) => (v == null ? '–' : nf1.format(v));

export function time(iso: string | null) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
}
/** Datum för resor: "tors 26 nov." (året visas bara om det inte är i år). */
export function date(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

/** En tidpunkt, samma form överallt: "idag 12:44", "igår 08:10", "26 nov. 12:44", "26 nov. 2025". */
export function dateTime(iso: string | number | null) {
  if (iso == null || iso === '') return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const now = new Date();
  const t = d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (days === 0) return `idag ${t}`;
  if (days === 1) return `igår ${t}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' })} ${t}`;
  return d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Hur länge sedan: "nyss", "för 12 min sedan", annars som dateTime(). */
export function ago(iso: string | number | null) {
  if (iso == null || iso === '' || iso === 0) return 'aldrig';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 2) return 'nyss';
  if (min < 60) return `för ${min} min sedan`;
  return dateTime(iso);
}

/** Dag utan tid: "26 nov." (eller "26 nov. 2025"). */
export function shortDate(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

/** Säkerhetskopians tid ur filnamnet (UTC), t.ex. korjournal-20261129-1244.db. */
export function backupTime(name: string | null): string | null {
  const m = name?.match(/(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])).toISOString() : null;
}

export function dayKey(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function duration(s: number) {
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
/** Start och slut (exklusivt) för en månad/år i lokal tid som ISO-UTC. */
export function periodBounds(year: number, month?: number | null): [string, string] {
  const s = month ? new Date(year, month - 1, 1) : new Date(year, 0, 1);
  const e = month ? new Date(year, month, 1) : new Date(year + 1, 0, 1);
  return [s.toISOString(), e.toISOString()];
}
export function place(addr: string | null, p: { lat: number | null; lon: number | null }) {
  if (addr) return addr;
  if (p.lat == null || p.lon == null) return 'Okänd plats';
  return `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`;
}

/** GPS-status i klartext och ton ("ok"/"warn"/"bad") från bilenhetens loggstatus. */
export function gpsState(lg: { running: boolean; has_fix: boolean; satellites: number | null; receiver?: string | null } | null | undefined) {
  if (!lg) return { text: '–', tone: 'warn', problem: false };
  if (lg.receiver === 'no_receiver') return { text: 'GPS-mottagare hittas inte', tone: 'bad', problem: true };
  if (lg.receiver === 'gpsd_down') return { text: 'GPS-tjänsten svarar inte', tone: 'bad', problem: true };
  if (lg.has_fix) return { text: `${lg.satellites ?? '?'} satelliter`, tone: 'ok', problem: false };
  return { text: 'Söker satelliter', tone: 'warn', problem: false };
}
