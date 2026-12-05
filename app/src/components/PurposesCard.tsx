import { useState } from 'preact/hooks';
import { Card, openCard } from './ui';
import { IconBriefcase, IconChevronLeft, IconPlus, IconTrash } from './icons';
import { DEFAULT_PURPOSES, OWN_COMPANY, presetPurposes, savePurposes, trips, vehicleNow, withPending, type Preset } from '../lib/store';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Mer → Förvalda ärenden: listan som visas under Syfte / ärende på tjänsteresor (sparas på servern,
 *  samma i telefonen och på datorn). Varje ärende kan ha en beskrivning och kan fylla i eget företag
 *  som Kund / företag. Tom lista = appen visar tidigare skrivna ärenden i stället. */
export function PurposesCard() {
  const list = presetPurposes.value;
  const company = vehicleNow.value?.company?.trim() ?? '';
  const [text, setText] = useState('');
  const [desc, setDesc] = useState('');
  const [edit, setEdit] = useState<{ i: number; p: Preset } | null>(null);
  const has = (v: string, except = -1) => list.some((p, j) => j !== except && same(p.name, v));

  // Vanligaste ärendena från tidigare tjänsteresor som inte redan finns i listan.
  const counts = new Map<string, number>();
  for (const t of trips.value) {
    const p = withPending(t).purpose?.trim();
    if (p && !has(p)) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([v]) => v);
  const missingDefaults = DEFAULT_PURPOSES.filter((d) => !has(d.name));
  const needsCompany = !company && list.some((p) => p.customer === OWN_COMPANY);

  const add = (vals: Preset[]) => {
    const next = [...list];
    for (const v of vals) if (v.name.trim() && !next.some((p) => same(p.name, v.name))) next.push({ ...v, name: v.name.trim() });
    if (next.length !== list.length) void savePurposes(next);
  };
  const remove = (i: number) => { setEdit(null); void savePurposes(list.filter((_, j) => j !== i)); };
  const up = (i: number) => { if (i <= 0) return; setEdit(null); const n = [...list]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; void savePurposes(n); };
  const submit = (e: Event) => {
    e.preventDefault();
    if (text.trim() && !has(text)) { add([{ name: text, description: desc.trim(), customer: '' }]); setText(''); setDesc(''); }
  };
  const saveEdit = (e: Event) => {
    e.preventDefault();
    if (!edit || !edit.p.name.trim() || has(edit.p.name, edit.i)) return;
    void savePurposes(list.map((p, j) => (j === edit.i ? { ...edit.p, name: edit.p.name.trim(), description: edit.p.description.trim() } : p)));
    setEdit(null);
  };
  const tag = (p: Preset) => (p.customer === OWN_COMPANY ? `Kund: ${company || 'eget företag'}` : p.customer ? `Kund: ${p.customer}` : '');

  return (
    <Card title="Förvalda ärenden" fold icon={<IconBriefcase size={18} />} tone={needsCompany ? 'warn' : undefined}
      summary={list.length ? list.slice(0, 3).map((p) => p.name).join(' · ') + (list.length > 3 ? ` +${list.length - 3}` : '') : 'Välj vilka ärenden som visas i listan'}>
      <p class="muted small">Visas i listan under <strong>Syfte / ärende</strong> när du fyller i en tjänsteresa. Det går alltid att skriva
        något annat. Ärenden märkta <strong>Kund: …</strong> fyller i Kund / företag åt dig. Tryck på ett ärende för att ändra det.</p>
      {needsCompany && (
        <p class="small warn-text preset-warn">Ange företagsnamn under{' '}
          <a href="#/settings" onClick={(e) => { e.preventDefault(); openCard('fordon'); }}>Fordon och förare</a>{' '}
          så att ärenden märkta ”eget företag” kan fylla i kunden.</p>
      )}
      {list.length > 0 && (
        <ul class="preset-list">
          {list.map((p, i) => (edit?.i === i ? (
            <li key={`e${i}`} class="editing">
              <form class="form" onSubmit={saveEdit}>
                <input value={edit.p.name} aria-label="Ärende" placeholder="Ärende"
                  onInput={(e) => setEdit({ i, p: { ...edit.p, name: (e.target as HTMLInputElement).value } })} />
                <input value={edit.p.description} aria-label="Beskrivning" placeholder="Beskrivning (frivillig)"
                  onInput={(e) => setEdit({ i, p: { ...edit.p, description: (e.target as HTMLInputElement).value } })} />
                {(edit.p.customer === '' || edit.p.customer === OWN_COMPANY) ? (
                  <label class="preset-check">
                    <input type="checkbox" checked={edit.p.customer === OWN_COMPANY}
                      onChange={(e) => setEdit({ i, p: { ...edit.p, customer: (e.target as HTMLInputElement).checked ? OWN_COMPANY : '' } })} />
                    Fyll i eget företag som kund{company ? ` (${company})` : ''}
                  </label>
                ) : (
                  <label class="preset-check">
                    <input type="checkbox" checked onChange={() => setEdit({ i, p: { ...edit.p, customer: '' } })} />
                    Fyll i ”{edit.p.customer}” som kund
                  </label>
                )}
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
          <input value={text} onInput={(e) => setText((e.target as HTMLInputElement).value)} placeholder="Nytt ärende, t.ex. Servicebesök" aria-label="Nytt ärende" />
          <button class="btn-primary" type="submit" disabled={!text.trim() || has(text)}><IconPlus size={18} />Lägg till</button>
        </div>
        {text.trim() && <input value={desc} onInput={(e) => setDesc((e.target as HTMLInputElement).value)} placeholder="Beskrivning (frivillig)" aria-label="Beskrivning av nytt ärende" />}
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
            {common.map((c) => <button key={c} class="chip-btn" onClick={() => add([{ name: c, description: '', customer: '' }])}><IconPlus size={14} />{c}</button>)}
          </div>
        </div>
      )}
    </Card>
  );
}
