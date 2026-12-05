import type { Ref } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { IconChevronRight } from './icons';

/** Textfält med egen rullgardinslista av tidigare värden (fungerar likadant i telefon och dator,
 *  till skillnad från webbläsarens datalist). Fritt att skriva nytt; listan filtreras medan man skriver. */
export function Combo({ value, onChange, options, placeholder, inputRef, label, onAdd }: {
  value: string; onChange: (v: string) => void; options: string[]; placeholder?: string;
  inputRef?: Ref<HTMLInputElement>; label: string;
  /** Visa "Lägg till … i listan" när det skrivna inte finns bland alternativen. */
  onAdd?: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const list = useRef<HTMLUListElement>(null);
  const q = value.trim().toLowerCase();
  // Exakt träff (t.ex. nyss valt) → visa hela listan, annars de som innehåller det skrivna.
  const exact = options.some((o) => o.toLowerCase() === q);
  const shown = (q && !exact ? options.filter((o) => o.toLowerCase().includes(q)) : options).slice(0, 30);
  const canAdd = !!onAdd && !!q && !exact;
  const visible = open && (shown.length > 0 || canAdd);

  const pick = (v: string) => { onChange(v); setOpen(false); setActive(-1); };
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
          else if (e.key === 'Enter' && visible && active >= 0) { e.preventDefault(); pick(shown[active]); }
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
            <li key={o} role="option" aria-selected={i === active || o === value} class={`${i === active ? 'active' : ''} ${o === value ? 'on' : ''}`}
              onPointerDown={(e) => e.preventDefault()} onClick={() => pick(o)}>{o}</li>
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
