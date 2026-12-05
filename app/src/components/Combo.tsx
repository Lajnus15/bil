import type { Ref } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { IconChevronRight } from './icons';

/** Textfält med egen rullgardinslista av tidigare värden (fungerar likadant i telefon och dator,
 *  till skillnad från webbläsarens datalist). Fritt att skriva nytt; listan filtreras medan man skriver. */
export type ComboOption = string | { value: string; sub?: string };

export function Combo({ value, onChange, options: raw, placeholder, inputRef, label, onAdd, onPick }: {
  value: string; onChange: (v: string) => void; options: ComboOption[]; placeholder?: string;
  inputRef?: Ref<HTMLInputElement>; label: string;
  /** Visa "Lägg till … i listan" när det skrivna inte finns bland alternativen. */
  onAdd?: (v: string) => void;
  /** Anropas när ett alternativ väljs i listan (efter onChange). */
  onPick?: (v: string) => void;
}) {
  const options = raw.map((o) => (typeof o === 'string' ? { value: o, sub: undefined } : o));
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const list = useRef<HTMLUListElement>(null);
  const q = value.trim().toLowerCase();
  // Exakt träff (t.ex. nyss valt) → visa hela listan, annars de som innehåller det skrivna.
  const exact = options.some((o) => o.value.toLowerCase() === q);
  const shown = (q && !exact ? options.filter((o) => o.value.toLowerCase().includes(q) || !!o.sub?.toLowerCase().includes(q)) : options).slice(0, 30);
  const canAdd = !!onAdd && !!q && !exact;
  const visible = open && (shown.length > 0 || canAdd);

  const pick = (v: string) => { onChange(v); onPick?.(v); setOpen(false); setActive(-1); };
  const move = (d: number) => {
    if (!shown.length) return;
    if (!open) { setOpen(true); setActive(0); return; }
    const n = (active + d + shown.length) % shown.length;
    setActive(n);
    list.current?.children[n]?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div class={`combo ${visible ? 'open' : ''}`}>
      <input ref={inputRef} value={value} placeholder={placeholder} autoComplete="off" role="combobox"
        aria-expanded={visible} aria-autocomplete="list" aria-label={label}
        onInput={(e) => { onChange((e.target as HTMLInputElement).value); setOpen(true); setActive(-1); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
          else if (e.key === 'Enter' && visible && active >= 0) { e.preventDefault(); pick(shown[active].value); }
          else if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); }
        }} />
      {options.length > 0 && (
        <button type="button" class="combo-btn" tabIndex={-1} aria-label={`Visa tidigare ${label.toLowerCase()}`}
          onPointerDown={(e) => e.preventDefault()}
          onClick={(e) => { e.preventDefault(); const inp = (e.currentTarget.previousElementSibling as HTMLInputElement); inp.focus(); setOpen(!open); }}>
          <IconChevronRight size={18} />
        </button>
      )}
      {visible && (
        <ul class="combo-list" role="listbox" ref={list}>
          {shown.map((o, i) => (
            <li key={o.value} role="option" aria-selected={i === active || o.value === value} class={`${i === active ? 'active' : ''} ${o.value === value ? 'on' : ''}`}
              onPointerDown={(e) => e.preventDefault()} onClick={() => pick(o.value)}>
              {o.sub ? <><span class="combo-main">{o.value}</span><span class="combo-sub">{o.sub}</span></> : o.value}
            </li>
          ))}
          {canAdd && (
            <li class="combo-add" role="option" aria-selected={false} onPointerDown={(e) => e.preventDefault()}
              onClick={() => { onAdd!(value.trim()); setOpen(false); }}>+ Lägg till ”{value.trim()}” i listan</li>
          )}
        </ul>
      )}
    </div>
  );
}
