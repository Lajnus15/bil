import { useState } from 'preact/hooks';
import { Card } from './ui';
import { IconBriefcase, IconChevronLeft, IconPlus, IconTrash } from './icons';
import { presetPurposes, savePurposes, trips, withPending } from '../lib/store';

/** Mer → Förvalda ärenden: listan som visas under Syfte / ärende på tjänsteresor (sparas på servern,
 *  samma i telefonen och på datorn). Tom lista = appen visar tidigare skrivna ärenden i stället. */
export function PurposesCard() {
  const list = presetPurposes.value;
  const [text, setText] = useState('');
  const has = (v: string) => list.some((p) => p.toLowerCase() === v.trim().toLowerCase());

  // Vanligaste ärendena från tidigare tjänsteresor som inte redan finns i listan.
  const counts = new Map<string, number>();
  for (const t of trips.value) {
    const p = withPending(t).purpose?.trim();
    if (p && !has(p)) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([v]) => v);

  const add = (vals: string[]) => {
    const next = [...list];
    for (const v of vals) if (v.trim() && !next.some((p) => p.toLowerCase() === v.trim().toLowerCase())) next.push(v.trim());
    if (next.length !== list.length) void savePurposes(next);
  };
  const remove = (i: number) => void savePurposes(list.filter((_, j) => j !== i));
  const up = (i: number) => { if (i <= 0) return; const n = [...list]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; void savePurposes(n); };
  const submit = (e: Event) => { e.preventDefault(); if (text.trim() && !has(text)) { add([text]); setText(''); } };

  return (
    <Card title="Förvalda ärenden" fold icon={<IconBriefcase size={18} />}
      summary={list.length ? list.slice(0, 3).join(' · ') + (list.length > 3 ? ` +${list.length - 3}` : '') : 'Välj vilka ärenden som visas i listan'}>
      <p class="muted small">Visas i listan under <strong>Syfte / ärende</strong> när du fyller i en tjänsteresa. Det går alltid att skriva
        något annat. Är listan tom visas de ärenden du skrivit tidigare.</p>
      {list.length > 0 && (
        <ul class="preset-list">
          {list.map((p, i) => (
            <li key={p}>
              <span class="preset-text">{p}</span>
              <button class="icon-btn small-icon" aria-label={`Flytta upp ${p}`} disabled={i === 0} onClick={() => up(i)}><IconChevronLeft size={16} class="rot-up" /></button>
              <button class="icon-btn small-icon danger" aria-label={`Ta bort ${p}`} onClick={() => remove(i)}><IconTrash size={16} /></button>
            </li>
          ))}
        </ul>
      )}
      <form class="inline preset-add" onSubmit={submit}>
        <input value={text} onInput={(e) => setText((e.target as HTMLInputElement).value)} placeholder="Nytt ärende, t.ex. Servicebesök" aria-label="Nytt ärende" />
        <button class="btn-primary" type="submit" disabled={!text.trim() || has(text)}><IconPlus size={18} />Lägg till</button>
      </form>
      {common.length > 0 && (
        <div class="preset-common">
          <span class="muted small">Från tidigare resor:</span>
          <div class="chips-wrap">
            {common.map((c) => <button key={c} class="chip-btn" onClick={() => add([c])}><IconPlus size={14} />{c}</button>)}
          </div>
        </div>
      )}
    </Card>
  );
}
