import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { IconDoc, IconGauge, IconGear, IconHome, IconRoute } from './icons';

export const NAV = [
  ['#/', 'Översikt', 'Månaden i korthet', IconHome],
  ['#/trips', 'Resor', 'Lista och karta', IconRoute],
  ['#/odometer', 'Mätare', 'Mätarställningar', IconGauge],
  ['#/reports', 'Rapporter', 'PDF och Excel', IconDoc],
  ['#/settings', 'Mer', 'Inställningar, platser och appen', IconGear],
] as const;

export const menuOpen = signal(false);
const BAR_H = 56;   // --bar-h, höjden på menyns rubrikrad

/** Aktiv huvudsida för en adress (delsidor hör till sin huvudsida). */
export function activeNav(hash: string) {
  const path = (hash || '#/').slice(1).split('?')[0];
  return '#' + (path.startsWith('/trips') ? '/trips' : path.startsWith('/places') ? '/settings' : path);
}

/** Hamburgerknappen i sidhuvudet (i telefonen; datorn har sidomenyn). */
export function MenuButton({ tabIndex }: { tabIndex?: number }) {
  return (
    <button class="icon-btn menu-btn" aria-label="Meny" aria-haspopup="true" aria-expanded={menuOpen.value}
      tabIndex={tabIndex} onClick={() => { menuOpen.value = true; }}>
      <span class="burger" aria-hidden="true"><span /><span /><span /></span>
    </button>
  );
}

/** Mjuk rullgardinsmeny från övre vänstra hörnet. */
export function NavMenu({ hash }: { hash: string }) {
  const open = menuOpen.value;
  const [shown, setShown] = useState(false);
  // Datorn: lägg panelen så att stängknappen hamnar exakt där menyknappen sitter (innehållet är centrerat).
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (open) {
      const b = innerWidth >= 1100 ? document.querySelector('.ph-row .menu-btn')?.getBoundingClientRect() : undefined;
      setAt(b ? { left: Math.max(10, b.left - 12), top: Math.max(6, b.top - (BAR_H - b.height) / 2 - 6) } : null);
      setShown(true);
      return;
    }
    const t = setTimeout(() => setShown(false), 220);   // låt stängningsanimationen spelas klart
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') menuOpen.value = false; };
    // Bakåt (gest/knapp) stänger menyn i stället för att lämna sidan.
    history.pushState({ menu: true }, '');
    const onPop = () => { menuOpen.value = false; };
    addEventListener('keydown', onKey);
    addEventListener('popstate', onPop);
    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('popstate', onPop);
      if (history.state?.menu) history.back();
    };
  }, [open]);

  if (!shown) return null;
  const active = activeNav(hash);
  const close = () => { menuOpen.value = false; };
  const go = (e: Event, href: string) => {
    e.preventDefault();
    if (history.state?.menu) addEventListener('popstate', () => { location.hash = href; }, { once: true });
    else setTimeout(() => { location.hash = href; });
    close();
  };

  return (
    <div class={`menu-layer ${open ? 'open' : 'closing'}`}>
      <div class="menu-backdrop" onClick={close} />
      <nav class="menu-panel" aria-label="Huvudmeny" style={at ? { left: `${at.left}px`, top: `${at.top}px` } : undefined}>
        <div class="menu-head">
          <button class="icon-btn menu-btn" aria-label="Stäng menyn" aria-expanded="true" onClick={close} autoFocus>
            <span class="burger x" aria-hidden="true"><span /><span /><span /></span>
          </button>
          <img src="icon.svg" alt="" width={28} height={28} />
          <span class="menu-brand">Körjournal</span>
        </div>
        {NAV.map(([href, label, sub, Icon], i) => (
          <a href={href} key={href} class={`menu-item ${active === href ? 'active' : ''}`} style={{ '--i': i }}
            aria-current={active === href ? 'page' : undefined} onClick={(e) => go(e, href)}>
            <span class="menu-icon"><Icon size={22} /></span>
            <span class="menu-text"><span class="menu-label">{label}</span><span class="menu-sub">{sub}</span></span>
          </a>
        ))}
      </nav>
    </div>
  );
}
