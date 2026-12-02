/** Panel som öppnas från anslutningsrutan: vad som väntar på att skickas till bilenheten. */
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { ListRow } from './ui';
import { IconAlert, IconCar, IconClock, IconGauge, IconPin, IconRoute, IconSync, IconWifi, IconWifiOff } from './icons';
import { ago, date, num0, time } from '../lib/format';
import { FIELD_LABEL } from '../lib/report';
import { lastSync, online, outbox, problemOps, rawTrips, sync, syncing } from '../lib/store';
import type { Op } from '../lib/types';
import { getServer, lastSource } from '../lib/native';

export const pendingSheetOpen = signal(false);

const VALUE: Record<string, string> = { business: 'Tjänst', private: 'Privat', unclassified: 'Ej klassificerad' };
const KIND: Record<string, string> = { year_start: 'årets början', year_end: 'årets slut', other: 'avläsning' };

function tripLabel(id?: number) {
  const t = rawTrips.value.find((x) => x.id === id);
  return t ? `Resa ${date(t.start_ts)} ${time(t.start_ts)}` : `Resa ${id ?? ''}`;
}

function changes(c: Record<string, any>) {
  return Object.entries(c).map(([k, v]) => {
    const val = v == null || v === '' ? '–' : VALUE[v] ?? (typeof v === 'number' ? num0(v) : String(v));
    return `${FIELD_LABEL[k] ?? k}: ${val}`;
  }).join(' · ');
}

/** Klartext för en väntande ändring: rubrik, detaljer, ikon och länk. */
export function describe(op: Op): { title: string; detail: string; icon: any; href?: string } {
  const p = op.payload ?? {};
  const trip = op.trip_id ? `#/trips/${op.trip_id}` : undefined;
  switch (op.kind) {
    case 'trip_patch': return { title: tripLabel(op.trip_id), detail: changes(p.changes ?? {}), icon: <IconRoute size={18} />, href: trip };
    case 'merge': return { title: tripLabel(op.trip_id), detail: 'Slås ihop med nästa resa', icon: <IconRoute size={18} />, href: trip };
    case 'unmerge': return { title: tripLabel(op.trip_id), detail: 'Delas upp i sina resor igen', icon: <IconRoute size={18} />, href: trip };
    case 'geocode': return { title: tripLabel(op.trip_id), detail: `Adress (${p.which === 'start' ? 'start' : 'slut'}): ${p.address}`, icon: <IconPin size={18} />, href: trip };
    case 'odometer':
      return p.delete
        ? { title: 'Mätarställning', detail: `Borttagen (${KIND[p.kind] ?? 'avläsning'} ${p.year})`, icon: <IconGauge size={18} />, href: '#/odometer' }
        : { title: 'Mätarställning', detail: `${num0(p.value_km)} km – ${KIND[p.kind] ?? 'avläsning'} ${p.year}`, icon: <IconGauge size={18} />, href: '#/odometer' };
    case 'vehicle': return { title: 'Fordon och förare', detail: changes(p.changes ?? {}), icon: <IconCar size={18} />, href: '#/settings' };
    case 'place': {
      const name = p.data?.name ?? 'plats';
      const what = p.data?.active === false ? 'Borttagen' : p.id ? 'Ändrad' : 'Ny';
      return { title: `${what} plats`, detail: p.data?.active === false ? `Plats ${p.id}` : name, icon: <IconPin size={18} />, href: p.id && p.data?.active !== false ? `#/places/${p.id}` : '#/places' };
    }
    default: return { title: 'Ändring', detail: op.kind, icon: <IconSync size={18} /> };
  }
}

export function PendingSheet() {
  const open = pendingSheetOpen.value;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') pendingSheetOpen.value = false; };
    // Bakåt (gest/knapp) stänger panelen i stället för att lämna sidan.
    history.pushState({ sheet: true }, '');
    const onPop = () => { pendingSheetOpen.value = false; };
    addEventListener('keydown', onKey);
    addEventListener('popstate', onPop);
    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('popstate', onPop);
      if (history.state?.sheet) history.back();
    };
  }, [open]);
  if (!open) return null;

  const pending = outbox.value.filter((o) => o.state === 'pending');
  const problems = problemOps.value;
  const close = () => { pendingSheetOpen.value = false; };
  const go = (href?: string) => {
    if (!href) return;
    close();
    setTimeout(() => { location.hash = href; }, 60);
  };
  const o = online.value;
  return (
    <div class="sheet-backdrop" onClick={close}>
      <section class="sheet" role="dialog" aria-modal="true" aria-label="Synk med bilenheten" onClick={(e) => e.stopPropagation()}>
        <div class="sheet-grip" aria-hidden="true" />
        <header class="sheet-h">
          <h2>{pending.length ? `${pending.length} ${pending.length === 1 ? 'ändring väntar' : 'ändringar väntar'}` : 'Allt är synkat'}</h2>
        </header>
        <div class="list">
          <ListRow icon={o === false ? <IconWifiOff size={18} /> : <IconWifi size={18} />} tone={o === false ? 'warn' : 'ok'}
            label={o === false ? (getServer() ? 'Ingen kontakt med servern eller bilenheten' : 'Ingen kontakt med bilenheten')
              : lastSource.value === 'server' ? 'Ansluten via servern' : 'Kontakt med bilenheten'}
            value={o === false ? 'Ändringarna skickas automatiskt nästa gång appen når bilenheten.' : syncing.value ? 'Synkar…' : 'Ändringar skickas direkt.'} />
          <ListRow icon={<IconClock size={18} />} label="Senast synkad" value={ago(lastSync.value)} />
        </div>
        {problems.length > 0 && (
          <a class="notice" href="#/settings" onClick={close}><IconAlert size={18} />{problems.length} {problems.length === 1 ? 'ändring' : 'ändringar'} behöver åtgärdas – öppna Mer</a>
        )}
        {pending.length > 0 && (
          <div class="list sheet-list">
            {pending.map((op) => {
              const d = describe(op);
              return (
                <ListRow key={op.op_id} icon={d.icon} label={d.title}
                  value={`${d.detail}${d.detail ? ' · ' : ''}${ago(op.created)}`}
                  onClick={d.href ? () => go(d.href) : undefined} />
              );
            })}
          </div>
        )}
        <div class="buttons sheet-buttons">
          <button class="btn-primary" disabled={syncing.value} onClick={() => void sync(true)}>
            {syncing.value ? <span class="spinner" /> : <IconSync size={18} />}Synka nu
          </button>
          <button class="btn-ghost" onClick={close}>Stäng</button>
        </div>
      </section>
    </div>
  );
}
