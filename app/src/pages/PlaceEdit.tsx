import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Card, Empty, Field, Segmented, StatusPill } from '../components/ui';
import { PlaceMap } from '../components/PlaceMap';
import { IconChevronLeft, IconPin, IconRoute, IconSearch, IconTarget } from '../components/icons';
import { reverseGeocode, searchAddress, type AddressHit } from '../lib/geocode';
import { date, km, place as placeLabel, time } from '../lib/format';
import { KIND_LABEL, placeById, tripsAt, type PlaceKind } from '../lib/places';
import { savePlace, showToast, trips } from '../lib/store';

interface Form {
  name: string; kind: PlaceKind; address: string; lat: number | null; lon: number | null; radius: number;
  customer: string; purpose: string; contact: string;
}

const KINDS = (['customer', 'office', 'home', 'other'] as PlaceKind[]).map((k) => [k, KIND_LABEL[k]] as const);

export function PlaceEdit({ id, params }: { id: number | null; params: URLSearchParams }) {
  const existing = id != null ? placeById(id) : undefined;
  const [f, setF] = useState<Form>(() => existing ? {
    name: existing.name, kind: (existing.kind as PlaceKind) ?? 'other', address: existing.address ?? '',
    lat: existing.lat, lon: existing.lon, radius: existing.radius_m,
    customer: existing.default_customer ?? '', purpose: existing.default_purpose ?? '', contact: existing.default_contact ?? '',
  } : {
    name: params.get('name') ?? '', kind: (params.get('kind') as PlaceKind) ?? 'customer',
    address: params.get('address') ?? '',
    lat: params.get('lat') ? Number(params.get('lat')) : null, lon: params.get('lon') ? Number(params.get('lon')) : null,
    radius: 150, customer: params.get('customer') ?? '', purpose: params.get('purpose') ?? '', contact: params.get('contact') ?? '',
  });
  const [applyPast, setApplyPast] = useState(true);
  const [addrAuto, setAddrAuto] = useState(!f.address);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<AddressHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [mode, setMode] = useState<null | 'search' | 'trips'>(f.lat == null ? 'search' : null);
  const searchTimer = useRef<ReturnType<typeof setTimeout>>();

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));

  // Adress från kartans läge (via mobildata) om användaren inte skrivit en egen.
  async function moveTo(lat: number, lon: number, address?: string) {
    setF((x) => ({ ...x, lat, lon, ...(address ? { address } : {}) }));
    if (address) { setAddrAuto(true); return; }
    if (addrAuto || !f.address) {
      const a = await reverseGeocode(lat, lon);
      if (a) { setF((x) => ({ ...x, address: a })); setAddrAuto(true); }
    }
  }

  useEffect(() => {
    clearTimeout(searchTimer.current);
    if (query.trim().length < 3) { setHits(null); return; }
    searchTimer.current = setTimeout(async () => {
      setSearching(true);
      const near = f.lat != null && f.lon != null ? { lat: f.lat, lon: f.lon } : null;
      setHits(await searchAddress(query, near));
      setSearching(false);
    }, 500);
  }, [query]);

  function myPosition() {
    if (!navigator.geolocation) return showToast('Telefonens position är inte tillgänglig', { tone: 'warn' });
    navigator.geolocation.getCurrentPosition(
      (p) => { void moveTo(p.coords.latitude, p.coords.longitude); setMode(null); },
      () => showToast('Kunde inte hämta position – tillåt platsåtkomst för appen', { tone: 'warn' }),
      { enableHighAccuracy: true, timeout: 15000 });
  }

  // Senaste resornas slutpunkter (unika) för "Från en resa".
  const recentEnds = useMemo(() => {
    const out: { lat: number; lon: number; label: string; ts: string }[] = [];
    for (const t of trips.value) {
      if (t.status !== 'closed' || t.end.lat == null || t.end.lon == null) continue;
      if (out.some((o) => Math.abs(o.lat - t.end.lat!) < 0.0015 && Math.abs(o.lon - t.end.lon!) < 0.0025)) continue;
      out.push({ lat: t.end.lat, lon: t.end.lon, label: placeLabel(t.end_address, t.end), ts: t.start_ts });
      if (out.length >= 8) break;
    }
    return out;
  }, [trips.value.length]);

  const inside = useMemo(() => (f.lat != null && f.lon != null ? tripsAt({ lat: f.lat, lon: f.lon, radius_m: f.radius }) : []),
    [f.lat, f.lon, f.radius, trips.value.length]);
  const moved = existing && (existing.lat !== f.lat || existing.lon !== f.lon || existing.radius_m !== f.radius);

  async function save() {
    if (!f.name.trim()) return showToast('Ge platsen ett namn', { tone: 'warn' });
    if (f.lat == null || f.lon == null) return showToast('Välj platsens läge på kartan', { tone: 'warn' });
    const data = {
      name: f.name.trim(), kind: f.kind, address: f.address.trim() || null, lat: f.lat, lon: f.lon, radius_m: f.radius,
      default_customer: f.customer.trim() || null, default_purpose: f.purpose.trim() || null, default_contact: f.contact.trim() || null,
    };
    await savePlace(data, existing?.id, applyPast && inside.length > 0);
    showToast(existing ? 'Platsen sparad' : `${data.name} sparad`, { tone: 'ok' });
    history.length > 1 ? history.back() : (location.hash = '#/places');
  }

  async function remove() {
    if (!existing || !confirm(`Ta bort ${existing.name}? Resorna finns kvar, men får inte längre platsens adress.`)) return;
    await savePlace({ active: false }, existing.id);
    showToast('Platsen borttagen', { tone: 'info' });
    location.hash = '#/places';
  }

  if (id != null && !existing) {
    return <div class="page"><Empty icon={<IconPin size={28} />}>Platsen finns inte.</Empty></div>;
  }

  const business = f.kind === 'customer' || f.kind === 'office';
  return (
    <div class="page detail place-edit">
      <div class="detail-map">
        <PlaceMap lat={f.lat} lon={f.lon} radius={f.radius} kind={f.kind} onMove={(a, b) => void moveTo(a, b)} />
        <div class="detail-top">
          <a class="icon-btn glass" href="#/places" aria-label="Tillbaka"><IconChevronLeft /></a>
          <StatusPill />
        </div>
        {f.lat == null && <div class="map-hint">Sök en adress eller tryck på kartan</div>}
      </div>

      <div class="detail-sheet">
        <div class="detail-head stacked">
          <div class="eyebrow">{existing ? 'Ändra plats' : 'Ny plats'}</div>
          <input class="title-input" value={f.name} placeholder="Namn, t.ex. kundens namn" onInput={(e) => set('name', (e.target as HTMLInputElement).value)} aria-label="Namn" />
        </div>
        <div class="timeline place-pos">
          <div class="pos-buttons">
            <button class={`chip-btn ${mode === 'search' ? 'on' : ''}`} onClick={() => setMode(mode === 'search' ? null : 'search')}><IconSearch size={16} />Sök adress</button>
            <button class="chip-btn" onClick={myPosition}><IconTarget size={16} />Min position</button>
            <button class={`chip-btn ${mode === 'trips' ? 'on' : ''}`} onClick={() => setMode(mode === 'trips' ? null : 'trips')}><IconRoute size={16} />Från en resa</button>
          </div>
          {mode === 'search' && (
            <div class="reveal">
              <input type="search" value={query} autoFocus placeholder="Gata, ort eller företag" onInput={(e) => setQuery((e.target as HTMLInputElement).value)} />
              {searching && <p class="muted small"><span class="spinner" /> Söker…</p>}
              {hits && hits.length === 0 && !searching && <p class="muted small">{navigator.onLine ? 'Inga träffar.' : 'Adressökning kräver mobildata.'}</p>}
              {hits && hits.length > 0 && (
                <div class="list hits">
                  {hits.map((h) => (
                    <button class="list-row" key={`${h.lat},${h.lon}`} onClick={() => { void moveTo(h.lat, h.lon, h.short); setMode(null); setHits(null); setQuery(''); }}>
                      <span class="lr-label"><strong>{h.short}</strong><span class="lr-sub">{h.label}</span></span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {mode === 'trips' && (
            <div class="list hits reveal">
              {recentEnds.length === 0 ? <p class="muted small">Inga resor ännu.</p> : recentEnds.map((r) => (
                <button class="list-row" key={`${r.lat},${r.lon}`} onClick={() => { void moveTo(r.lat, r.lon); setMode(null); }}>
                  <span class="lr-label"><strong>{r.label}</strong><span class="lr-sub">{date(r.ts)}</span></span>
                </button>
              ))}
            </div>
          )}
          {f.lat != null && <p class="muted small pos-note">Dra nålen eller tryck på kartan för att justera läget.</p>}
        </div>

        <Card>
          <Field label="Typ">
            <Segmented label="Typ" value={f.kind} options={KINDS} onChange={(k) => set('kind', k)} />
          </Field>
          <div class="form">
            <Field label="Adress">
              <input value={f.address} placeholder="Fylls i automatiskt" onInput={(e) => { set('address', (e.target as HTMLInputElement).value); setAddrAuto(false); }} />
            </Field>
            <Field label={`Radie: ${f.radius} m`} hint="Resor som börjar eller slutar inom radien får platsens uppgifter.">
              <input type="range" min={50} max={500} step={25} value={f.radius} onInput={(e) => set('radius', Number((e.target as HTMLInputElement).value))} />
            </Field>
          </div>
        </Card>

        {business && (
          <Card title="När du väljer Tjänst för en resa hit">
            <div class="form">
              <Field label="Kund / företag"><input value={f.customer} placeholder={f.name || 'Företagsnamn'} onInput={(e) => set('customer', (e.target as HTMLInputElement).value)} /></Field>
              <Field label="Syfte / ärende"><input value={f.purpose} placeholder="t.ex. Servicebesök" onInput={(e) => set('purpose', (e.target as HTMLInputElement).value)} /></Field>
              <Field label="Kontaktperson"><input value={f.contact} placeholder="Namn" onInput={(e) => set('contact', (e.target as HTMLInputElement).value)} /></Field>
            </div>
          </Card>
        )}

        {inside.length > 0 && (!existing || moved) && (
          <label class="card check-card">
            <input type="checkbox" checked={applyPast} onChange={(e) => setApplyPast((e.target as HTMLInputElement).checked)} />
            <span><strong>{inside.length} tidigare {inside.length === 1 ? 'resa' : 'resor'}</strong> ligger inom radien. Ge dem platsens adress.</span>
          </label>
        )}

        {existing && inside.length > 0 && (
          <Card title={`Resor hit (${inside.length})`}>
            <div class="list">
              {inside.slice(0, 5).map((t) => (
                <a class="list-row" href={`#/trips/${t.id}`} key={t.id}>
                  <span class="lr-label"><strong>{date(t.start_ts)} {time(t.start_ts)}</strong>
                    <span class="lr-sub">{placeLabel(t.start_address, t.start)} → {placeLabel(t.end_address, t.end)}</span></span>
                  <span class="lr-value">{km(t.distance_km)}</span>
                </a>
              ))}
            </div>
          </Card>
        )}

        {existing && <button class="btn-ghost danger block" onClick={remove}>Ta bort platsen</button>}
      </div>

      <div class="savebar show">
        <button class="btn-primary block" onClick={save}>{existing ? 'Spara ändringar' : 'Spara plats'}</button>
      </div>
    </div>
  );
}
