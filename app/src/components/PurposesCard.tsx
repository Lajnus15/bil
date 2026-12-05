import { useRef, useState } from 'preact/hooks';
import { Card, Field, openCard } from './ui';
import { Combo } from './Combo';
import { IconBriefcase, IconGrip, IconPlus, IconTrash } from './icons';
import { haptic } from '../lib/haptics';
import { DEFAULT_PURPOSES, newPreset, OWN_COMPANY, presetPurposes, savePurposes, trips, vehicleNow, withPending, type Preset } from '../lib/store';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const OWN_LABEL = 'Eget företag';
const EMPTY: Preset = { name: '', description: '', customer: '', notes: '', optional: false };
const tidy = (p: Preset): Preset => ({ ...p, name: p.name.trim(), description: p.description.trim(), customer: p.customer.trim(), notes: p.notes.trim() });

/** Fälten för ett förvalt ärende (används både när man lägger till och ändrar). */
function PresetFields({ p, set, customers, company, withName }: {
  p: Preset; set: (p: Preset) => void; customers: string[]; company: string; withName: boolean;
}) {
  const shownCustomer = p.customer === OWN_COMPANY ? OWN_LABEL : p.customer;
  const options = [{ value: OWN_LABEL, sub: company || 'Företagsnamnet under Fordon och förare' }, ...customers.filter((c) => !same(c, OWN_LABEL))];
  return (
    <>
      {withName && (
        <Field label="Ärende"><input value={p.name} placeholder="Ärende" onInput={(e) => set({ ...p, name: (e.target as HTMLInputElement).value })} /></Field>
      )}
      <Field label="Beskrivning"><input value={p.description} placeholder="Frivillig – syns i listan på resan"
        onInput={(e) => set({ ...p, description: (e.target as HTMLInputElement).value })} /></Field>
      <Field label="Kund / företag" hint="Fylls i som Kund / företag när ärendet väljs. Lämna tomt för att skriva kunden själv.">
        <Combo label="Kund för ärendet" value={shownCustomer} options={options} placeholder="Ingen – t.ex. Eget företag eller Kunden AB"
          onChange={(v) => set({ ...p, customer: same(v, OWN_LABEL) ? OWN_COMPANY : v })} />
      </Field>
      <Field label="Anteckning" hint="Fylls i under Anteckningar när ärendet väljs.">
        <input value={p.notes} placeholder="Frivillig" onInput={(e) => set({ ...p, notes: (e.target as HTMLInputElement).value })} />
      </Field>
      <label class="preset-check">
        <input type="checkbox" checked={!p.optional} onChange={(e) => set({ ...p, optional: !(e.target as HTMLInputElement).checked })} />
        <span>Kund / företag krävs<small class="muted"> – av för t.ex. resa till kontoret eller hem</small></span>
      </label>
    </>
  );
}

/** Mer → Förvalda ärenden: listan som visas under Syfte / ärende på tjänsteresor (sparas på servern,
 *  samma i telefonen och på datorn). Varje ärende kan ha en beskrivning, en kund och en anteckning som
 *  fylls i på resan när ärendet väljs. Tom lista = appen visar tidigare skrivna ärenden i stället. */
export function PurposesCard() {
  const list = presetPurposes.value;
  const company = vehicleNow.value?.company?.trim() ?? '';
  const [draft, setDraft] = useState<Preset>(EMPTY);
  const auto = (d: Preset) => { const n = newPreset(d.name); return d.description === n.description && d.customer === n.customer && d.notes === n.notes; };
  // Nytt ärende: så länge inget annat fyllts i följer standardinställningarna namnet (t.ex. Resa till kontoret → kund krävs inte).
  const setName = (name: string) => setDraft(auto(draft)
    ? { ...newPreset(name), name } : { ...draft, name });
  const [edit, setEdit] = useState<{ i: number; p: Preset } | null>(null);
  const has = (v: string, except = -1) => list.some((p, j) => j !== except && same(p.name, v));

  // Kunder från tidigare tjänsteresor (förslag i kundfältet), vanligast först.
  const custCounts = new Map<string, number>();
  for (const t of trips.value) {
    const c = withPending(t).customer?.trim();
    if (c) custCounts.set(c, (custCounts.get(c) ?? 0) + 1);
  }
  const customers = [...custCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([v]) => v)
    .filter((c) => !company || !same(c, company));
  const needsCompany = !company && list.some((p) => p.customer === OWN_COMPANY);

  const add = (vals: Preset[]) => {
    const next = [...list];
    for (const v of vals) if (v.name.trim() && !next.some((p) => same(p.name, v.name))) next.push(tidy(v));
    if (next.length !== list.length) void savePurposes(next);
  };
  const remove = (i: number) => { setEdit(null); void savePurposes(list.filter((_, j) => j !== i)); };
  const move = (from: number, to: number) => {
    if (to === from || to < 0 || to >= list.length) return;
    const n = [...list];
    const [x] = n.splice(from, 1);
    n.splice(to, 0, x);
    void savePurposes(n);
  };

  // Dra i handtaget för att sortera (mus och finger). Raderna mäts vid första rörelsen.
  const ul = useRef<HTMLUListElement>(null);
  const geo = useRef<{ startY: number; mids: number[]; slot: number } | null>(null);
  const [drag, setDrag] = useState<{ from: number; over: number; dy: number } | null>(null);
  const pageY = (e: PointerEvent) => e.clientY + window.scrollY;
  const onDown = (i: number) => (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setEdit(null);
    geo.current = null;
    setDrag({ from: i, over: i, dy: 0 });
    (e.currentTarget as HTMLElement).dataset.y = String(pageY(e));
  };
  const onMove = (e: PointerEvent) => {
    if (!drag) return;
    if (!geo.current) {
      const rows = [...(ul.current?.children ?? [])].map((el) => el.getBoundingClientRect());
      const r = rows[drag.from];
      if (!r) return;
      geo.current = {
        startY: Number((e.currentTarget as HTMLElement).dataset.y),
        mids: rows.map((x) => x.top + window.scrollY + x.height / 2),
        slot: r.height + (rows[1] ? Math.abs(rows[1].top - rows[0].bottom) : 0),
      };
    }
    const g = geo.current;
    const dy = pageY(e) - g.startY;
    const mid = g.mids[drag.from] + dy;
    let over = drag.from;
    // Byter plats när den dragna raden passerat halva grannraden.
    for (let j = drag.from + 1; j < g.mids.length; j++) if (mid > g.mids[j] - g.slot / 2) over = j;
    for (let j = drag.from - 1; j >= 0; j--) if (mid < g.mids[j] + g.slot / 2) over = j;
    if (over !== drag.over) haptic(6);
    setDrag({ ...drag, over, dy });
  };
  const onUp = () => {
    if (drag && drag.over !== drag.from) { move(drag.from, drag.over); haptic(12); }
    setDrag(null);
    geo.current = null;
  };
  const shiftOf = (i: number) => {
    if (!drag || !geo.current || i === drag.from) return 0;
    const { from, over } = drag;
    if (from < over && i > from && i <= over) return -geo.current.slot;
    if (over < from && i >= over && i < from) return geo.current.slot;
    return 0;
  };
  const submit = (e: Event) => {
    e.preventDefault();
    if (draft.name.trim() && !has(draft.name)) { add([draft]); setDraft(EMPTY); }
  };
  const saveEdit = (e: Event) => {
    e.preventDefault();
    if (!edit || !edit.p.name.trim() || has(edit.p.name, edit.i)) return;
    void savePurposes(list.map((p, j) => (j === edit.i ? tidy(edit.p) : p)));
    setEdit(null);
  };
  const tag = (p: Preset) => (p.customer === OWN_COMPANY ? `Kund: ${company || 'eget företag'}` : p.customer ? `Kund: ${p.customer}` : '');

  return (
    <Card title="Förvalda ärenden" fold icon={<IconBriefcase size={18} />} tone={needsCompany ? 'warn' : undefined}
      summary={list.length ? list.slice(0, 3).map((p) => p.name).join(' · ') + (list.length > 3 ? ` +${list.length - 3}` : '') : 'Välj vilka ärenden som visas i listan'}>
      <p class="muted small">Visas i listan under <strong>Syfte / ärende</strong> när du fyller i en tjänsteresa. Det går alltid att skriva
        något annat. Ett ärende kan ha en kund och en anteckning som fylls i på resan när du väljer det. Tryck på ett ärende för att ändra det och dra i handtaget för att ändra ordning.</p>
      {needsCompany && (
        <p class="small warn-text preset-warn">Ange företagsnamn under{' '}
          <a href="#/settings" onClick={(e) => { e.preventDefault(); openCard('fordon'); }}>Fordon och förare</a>{' '}
          så att ärenden med kunden ”eget företag” kan fylla i den.</p>
      )}
      {list.length > 0 && (
        <ul class={`preset-list ${drag ? 'sorting' : ''}`} ref={ul}>
          {list.map((p, i) => (edit?.i === i ? (
            <li key={`e${i}`} class="editing">
              <form class="form" onSubmit={saveEdit}>
                <PresetFields p={edit.p} set={(np) => setEdit({ i, p: np })} customers={customers} company={company} withName />
                {has(edit.p.name, i) && <span class="small warn-text">Det ärendet finns redan i listan.</span>}
                <div class="preset-edit-row">
                  <button type="button" class="btn-ghost" onClick={() => setEdit(null)}>Avbryt</button>
                  <button type="submit" class="btn-primary" disabled={!edit.p.name.trim() || has(edit.p.name, i)}>Spara</button>
                </div>
              </form>
            </li>
          ) : (
            <li key={p.name} class={drag?.from === i ? 'dragging' : ''}
              style={drag ? { transform: `translateY(${drag.from === i ? drag.dy : shiftOf(i)}px)` } : undefined}>
              <button type="button" class="preset-grip" aria-label={`Dra för att flytta ${p.name} (pil upp/ned)`}
                onPointerDown={onDown(i)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); move(i, i + (e.key === 'ArrowUp' ? -1 : 1)); }
                }}><IconGrip size={18} /></button>
              <button type="button" class="preset-main" aria-label={`Ändra ${p.name}`} onClick={() => setEdit({ i, p: { ...p } })}>
                <span class="preset-text">{p.name}</span>
                {p.description && <span class="preset-sub">{p.description}</span>}
                {p.notes && <span class="preset-note">{p.notes}</span>}
                {(tag(p) || p.optional) && (
                  <span class="preset-tags">
                    {tag(p) && <span class="preset-tag">{tag(p)}</span>}
                    {p.optional && <span class="preset-tag muted-tag">Kund krävs inte</span>}
                  </span>
                )}
              </button>
              <button class="icon-btn small-icon danger" aria-label={`Ta bort ${p.name}`} onClick={() => remove(i)}><IconTrash size={16} /></button>
            </li>
          )))}
        </ul>
      )}
      <form class="form preset-add" onSubmit={submit}>
        <div class="inline">
          <input value={draft.name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="Nytt ärende, t.ex. Servicebesök" aria-label="Nytt ärende" />
          <button class="btn-primary" type="submit" disabled={!draft.name.trim() || has(draft.name)}><IconPlus size={18} />Lägg till</button>
        </div>
        {draft.name.trim() && <PresetFields p={draft} set={setDraft} customers={customers} company={company} withName={false} />}
      </form>
      {list.length === 0 && (
        <div class="preset-actions">
          <button class="btn-ghost" onClick={() => add(DEFAULT_PURPOSES)}><IconPlus size={16} />Lägg in standardärenden</button>
        </div>
      )}
    </Card>
  );
}
