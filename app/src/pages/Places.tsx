import { useMemo, useState } from 'preact/hooks';
import { Empty, PageHeader, Segmented } from '../components/ui';
import { IconChevronRight, IconPin, IconPlus, IconSync } from '../components/icons';
import { currentPlaces, KIND_LABEL, KIND_ORDER, newPlaceHref, suggestions, visitsByPlace, type PlaceKind } from '../lib/places';
import { trips } from '../lib/store';

type Filter = 'all' | PlaceKind;
const FILTERS: readonly (readonly [Filter, string])[] = [['all', 'Alla'], ['customer', 'Kunder'], ['office', 'Kontor'], ['home', 'Hem'], ['other', 'Övrigt']];

function shortDate(iso: string | null) {
  if (!iso) return null;
  return new Date(iso).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' });
}

export function Places() {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const list = currentPlaces();
  const visits = useMemo(() => visitsByPlace(list), [trips.value, list.length, list.map((p) => `${p.id}:${p.lat}:${p.lon}:${p.radius_m}`).join()]);
  const sugg = useMemo(() => suggestions(list), [trips.value, list.length]);

  const needle = q.trim().toLowerCase();
  const shown = list.filter((p) => (filter === 'all' || p.kind === filter) &&
    (!needle || [p.name, p.address, p.default_customer].some((v) => v?.toLowerCase().includes(needle))));
  const counts = Object.fromEntries(KIND_ORDER.map((k) => [k, list.filter((p) => p.kind === k).length]));

  return (
    <div class="page">
      <PageHeader title="Platser" back="#/settings" subtitle="Resor till och från en plats får adress, kund och syfte automatiskt." />

      <div class="toolbar">
        <input type="search" class="search" placeholder="Sök namn, adress eller kund" value={q}
          onInput={(e) => setQ((e.target as HTMLInputElement).value)} aria-label="Sök platser" />
        {list.length > 3 && (
          <Segmented label="Typ" value={filter} onChange={setFilter}
            options={FILTERS.filter(([k]) => k === 'all' || counts[k] > 0)} />
        )}
      </div>

      {sugg.length > 0 && !needle && filter === 'all' && (
        <section class="card suggest">
          <header class="card-h"><h2>Föreslagna platser</h2><span class="muted small">Ofta besökta</span></header>
          <div class="list">
            {sugg.map((s) => (
              <div class="list-row" key={`${s.lat},${s.lon}`}>
                <span class="lr-icon warn"><IconPin size={18} /></span>
                <span class="lr-label">
                  <strong>{s.address ?? `${s.lat.toFixed(4)}, ${s.lon.toFixed(4)}`}</strong>
                  <span class="lr-sub">{s.count} besök · senast {shortDate(s.last)}</span>
                </span>
                <a class="btn-ghost small" href={newPlaceHref({ lat: s.lat, lon: s.lon, address: s.address })}>Spara</a>
              </div>
            ))}
          </div>
        </section>
      )}

      {list.length === 0 ? (
        <Empty icon={<IconPin size={28} />}>
          Inga sparade platser ännu. Lägg till hem, kontor och kunder – eller spara ett av förslagen ovan.
        </Empty>
      ) : shown.length === 0 ? (
        <Empty>Inga platser matchar sökningen.</Empty>
      ) : (
        <div class="place-list">
          {shown.map((p) => {
            const v = visits.get(p.id);
            const href = p.id < 0 ? undefined : `#/places/${p.id}`;
            const inner = (
              <>
                <span class={`place-icon kind-${p.kind}`}><IconPin size={20} /></span>
                <span class="pl-body">
                  <span class="pl-top"><strong>{p.name}</strong><span class={`kind-badge kind-${p.kind}`}>{KIND_LABEL[p.kind as PlaceKind] ?? p.kind}</span></span>
                  <span class="pl-addr">{p.address || `${Number(p.lat).toFixed(4)}, ${Number(p.lon).toFixed(4)}`}</span>
                  <span class="pl-meta">
                    {p.pending ? <span class="pending-tag"><IconSync size={12} />Väntar på synk</span>
                      : v && v.count > 0 ? <><strong>{v.count}</strong> {v.count === 1 ? 'resa' : 'resor'} · senast {shortDate(v.last)}</>
                        : 'Inga resor ännu'}
                    {p.default_customer && p.default_customer !== p.name && <> · {p.default_customer}</>}
                  </span>
                </span>
                {href && <IconChevronRight size={18} class="lr-chev" />}
              </>
            );
            return href ? <a class="place-card" href={href} key={p.id}>{inner}</a> : <div class="place-card" key={p.id}>{inner}</div>;
          })}
        </div>
      )}

      <a class="fab" href="#/places/new" aria-label="Ny plats"><IconPlus size={22} />Ny plats</a>
    </div>
  );
}
