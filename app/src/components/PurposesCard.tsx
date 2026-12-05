import { useState } from 'preact/hooks';
import { Card, Field, openCard } from './ui';
import { Combo } from './Combo';
import { IconBriefcase, IconChevronLeft, IconPlus, IconTrash } from './icons';
import { DEFAULT_PURPOSES, OWN_COMPANY, presetPurposes, savePurposes, trips, vehicleNow, withPending, type Preset } from '../lib/store';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const OWN_LABEL = 'Eget företag';
const EMPTY: Preset = { name: '', description: '', customer: '', notes: '' };
const tidy = (p: Preset): Preset => ({ name: p.name.trim(), description: p.description.trim(), customer: p.customer.trim(), notes: p.notes.trim() });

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
  const [edit, setEdit] = useState<{ i: number; p: Preset } | null>(null);
  const has = (v: string, except = -1) => list.some((p, j) => j !== except && same(p.name, v));

  // Vanligaste ärendena och kunderna från tidigare tjänsteresor.
  const counts = new Map<string, number>();
  const custCounts = new Map<string, number>();
  for (const t of trips.value) {
    const w = withPending(t);
    const p = w.purpose?.trim();
    if (p && !has(p)) counts.set(p, (counts.get(p) ?? 0) + 1);
    const c = w.customer?.trim();
    if (c) custCounts.set(c, (custCounts.get(c) ?? 0) + 1);
  }
  const top = (m: Map<string, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([v]) => v);
  const common = top(counts, 8);
  const customers = top(custCounts, 30).filter((c) => !company || !same(c, company));
  const missingDefaults = DEFAULT_PURPOSES.filter((d) => !has(d.name));
  const needsCompany = !company && list.some((p) => p.customer === OWN_COMPANY);

  const add = (vals: Preset[]) => {
    const next = [...list];
    for (const v of vals) if (v.name.trim() && !next.some((p) => same(p.name, v.name))) next.push(tidy(v));
    if (next.length !== list.length) void savePurposes(next);
  };
  const remove = (i: number) => { setEdit(null); void savePurposes(list.filter((_, j) => j !== i)); };
  const up = (i: number) => { if (i <= 0) return; setEdit(null); const n = [...list]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; void savePurposes(n); };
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
        något annat. Ett ärende kan ha en kund och en anteckning som fylls i på resan när du väljer det. Tryck på ett ärende för att ändra det.</p>
      {needsCompany && (
        <p class="small warn-text preset-warn">Ange företagsnamn under{' '}
          <a href="#/settings" onClick={(e) => { e.preventDefault(); openCard('fordon'); }}>Fordon och förare</a>{' '}
          så att ärenden med kunden ”eget företag” kan fylla i den.</p>
      )}
      {list.length > 0 && (
        <ul class="preset-list">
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
            <li key={p.name}>
              <button type="button" class="preset-main" aria-label={`Ändra ${p.name}`} onClick={() => setEdit({ i, p: { ...p } })}>
                <span class="preset-text">{p.name}</span>
                {p.description && <span class="preset-sub">{p.description}</span>}
                {p.notes && <span class="preset-note">{p.notes}</span>}
                {tag(p) && <span class="preset-tag">{tag(p)}</span>}
              </button>
              <button class="icon-btn small-icon" aria-label={`Flytta upp ${p.name}`} disabled={i === 0} onClick={() => up(i)}><IconChevronLeft size={16} class="rot-up" /></button>
              <button class="icon-btn small-icon danger" aria-label={`Ta bort ${p.name}`} onClick={() => remove(i)}><IconTrash size={16} /></button>
            </li>
          )))}
        </ul>
      )}
      <form class="form preset-add" onSubmit={submit}>
        <div class="inline">
          <input value={draft.name} onInput={(e) => setDraft({ ...draft, name: (e.target as HTMLInputElement).value })} placeholder="Nytt ärende, t.ex. Servicebesök" aria-label="Nytt ärende" />
          <button class="btn-primary" type="submit" disabled={!draft.name.trim() || has(draft.name)}><IconPlus size={18} />Lägg till</button>
        </div>
        {draft.name.trim() && <PresetFields p={draft} set={setDraft} customers={customers} company={company} withName={false} />}
      </form>
      {missingDefaults.length > 0 && (
        <div class="preset-actions">
          <button class="btn-ghost" onClick={() => add(missingDefaults)}><IconPlus size={16} />
            {missingDefaults.length === DEFAULT_PURPOSES.length ? 'Lägg in standardärenden' : `Lägg in saknade standardärenden (${missingDefaults.length})`}</button>
        </div>
      )}
      {common.length > 0 && (
        <div class="preset-common">
          <span class="muted small">Från tidigare resor:</span>
          <div class="chips-wrap">
            {common.map((c) => <button key={c} class="chip-btn" onClick={() => add([{ ...EMPTY, name: c }])}><IconPlus size={14} />{c}</button>)}
          </div>
        </div>
      )}
    </Card>
  );
}
