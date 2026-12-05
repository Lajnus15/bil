import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import '@fontsource-variable/inter/wght.css';
import './style.css';
import { loggedIn, online, startSyncLoop } from './lib/store';
import { isNative } from './lib/native';
import { fillMissingAddresses } from './lib/geocode';
import { Login } from './pages/Login';
import { Overview } from './pages/Overview';
import { Trips } from './pages/Trips';
import { TripDetail } from './pages/TripDetail';
import { Odometer } from './pages/Odometer';
import { Reports } from './pages/Reports';
import { Settings } from './pages/Settings';
import { Places } from './pages/Places';
import { PlaceEdit } from './pages/PlaceEdit';
import { Toast } from './components/Toast';
import { PendingSheet } from './components/PendingSheet';
import { activeNav, NAV, NavMenu } from './components/NavMenu';

// Statusfältets skydd blir täckande när sidan scrollats (innehåll under klockan/kamerahålet).
let scrollFrame = 0;
addEventListener('scroll', () => {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    document.documentElement.classList.toggle('scrolled', scrollY > 4);
  });
}, { passive: true });

function routeOf(h: string) { return (h || '#/').slice(1).split('?')[0]; }
const tripOf = (h: string) => routeOf(h).match(/^\/trips\/(\d+)$/)?.[1] ?? null;

/** Resekortet "växer" in i resans sida (och tillbaka): samma namn på kortet och sidans karta under övergången. */
const HERO = 'trip-hero';
function heroEl(id: string | null, detail: boolean): HTMLElement | null {
  if (!id) return null;
  if (detail) return document.querySelector<HTMLElement>('.detail-map');
  // Bara ett kort som syns på skärmen (annars blir övergången ett hopp från ingenstans).
  const el = document.querySelector<HTMLElement>(`.view .tc-shell[data-trip-id="${id}"]`);
  const r = el?.getBoundingClientRect();
  return el && r && r.bottom > 0 && r.top < innerHeight ? el : null;
}

/** Hash-router med mjuka sidbyten (View Transitions där webbläsaren stöder det). */
function useHash() {
  const [hash, setHash] = useState(location.hash || '#/');
  useEffect(() => {
    let prev = location.hash || '#/';
    const on = () => {
      const next = location.hash || '#/';
      const depth = (h: string) => { const r = routeOf(h); return /^\/(trips|places)\/(\d+|new)/.test(r) ? 3 : r === '/places' ? 2 : r === '/settings' ? 1.5 : 1; };
      const dir = depth(next) > depth(prev) ? 'forward' : depth(next) < depth(prev) ? 'back' : 'tab';
      document.documentElement.dataset.nav = dir;
      const old = prev;
      prev = next;
      const doc = document as any;
      const from = tripOf(old), to = tripOf(next);
      const apply = () => { setHash(next); window.scrollTo(0, 0); };
      if (doc.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        // Lista → resa: kortet blir sidans karta. Resa → lista: kartan blir kortet igen.
        const named: HTMLElement[] = [];
        const name = (el: HTMLElement | null) => { if (el) { el.style.viewTransitionName = HERO; named.push(el); } };
        const open = !from && to, close = from && !to;
        const before = open ? heroEl(to, false) : close ? heroEl(from, true) : null;
        name(before);
        const t = doc.startViewTransition(async () => {
          for (const el of named.splice(0)) el.style.viewTransitionName = '';
          apply();
          if (!before) return;
          await new Promise((r) => setTimeout(r, 40));   // låt Preact rita den nya sidan
          name(open ? heroEl(to, true) : heroEl(from, false));
        });
        t.finished?.finally?.(() => { for (const el of named) el.style.viewTransitionName = ''; });
        // Snabba sidbyten avbryter föregående övergång – det är förväntat och ska inte ge fel.
        for (const pr of [t.ready, t.finished, t.updateCallbackDone]) pr?.catch?.(() => undefined);
      }
      else apply();
    };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash;
}

function App() {
  const hash = useHash();
  useEffect(() => { if (loggedIn.value) startSyncLoop(); }, [loggedIn.value]);
  useEffect(() => { if (online.value) void fillMissingAddresses(); }, [online.value]);

  if (!loggedIn.value) return <><Login /><Toast /></>;

  const path = routeOf(hash);
  const params = new URLSearchParams(hash.split('?')[1] || '');
  let page;
  const m = path.match(/^\/trips\/(\d+)$/);
  if (m) page = <TripDetail id={Number(m[1])} focus={params.get('focus')} key={m[1]} />;
  else if (path === '/trips') page = <Trips filter={params.get('filter') || 'all'} view={params.get('vy') === 'karta' ? 'map' : 'list'} />;
  else if (path === '/odometer') page = <Odometer />;
  else if (path === '/reports') page = <Reports />;
  else if (path === '/settings') page = <Settings />;
  else if (path === '/places') page = <Places />;
  else if (path === '/places/new') page = <PlaceEdit id={null} params={params} key={hash} />;
  else if (/^\/places\/\d+$/.test(path)) page = <PlaceEdit id={Number(path.split('/')[2])} params={params} key={path} />;
  else page = <Overview />;

  const active = activeNav(hash);
  return (
    <>
      <div class="status-scrim" aria-hidden="true" />
      <main class="view" key={path}>{page}</main>
      {/* Sidomeny på datorn; i telefonen används hamburgermenyn (NavMenu) uppe till vänster. */}
      <nav class="tabbar" aria-label="Huvudmeny">
        <a class="tab-brand" href="#/" tabIndex={-1} aria-hidden="true"><img src="icon.svg" alt="" width={32} height={32} />Körjournal</a>
        {NAV.map(([href, label, , Icon]) => (
          <a href={href} class={active === href ? 'active' : ''} key={href} aria-current={active === href ? 'page' : undefined}>
            <span class="tab-icon"><Icon size={24} /></span>
            <span class="tab-label">{label}</span>
          </a>
        ))}
      </nav>
      <NavMenu hash={hash} />
      <PendingSheet />
      <Toast />
    </>
  );
}

render(<App />, document.getElementById('app')!);

// I Android-appen ligger webbfilerna redan i appen – ingen service worker behövs.
if ('serviceWorker' in navigator && import.meta.env.PROD && !isNative) {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW', e));
}
