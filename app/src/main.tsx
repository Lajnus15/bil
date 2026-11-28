import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import './style.css';
import { loggedIn, online, pendingCount, problemOps, startSyncLoop, sync, syncing } from './lib/store';
import { fillMissingAddresses } from './lib/geocode';
import { Login } from './pages/Login';
import { Overview } from './pages/Overview';
import { Trips } from './pages/Trips';
import { TripDetail } from './pages/TripDetail';
import { Odometer } from './pages/Odometer';
import { Reports } from './pages/Reports';
import { Settings } from './pages/Settings';

function useHash() {
  const [hash, setHash] = useState(location.hash || '#/');
  useEffect(() => {
    const on = () => { setHash(location.hash || '#/'); window.scrollTo(0, 0); };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash;
}

function ConnectionBar() {
  const o = online.value;
  const p = pendingCount.value;
  const bad = problemOps.value.length;
  let text = 'Ansluter…';
  let cls = 'conn';
  if (o === true) { text = syncing.value ? 'Synkar…' : 'Ansluten till bilen'; cls += ' ok'; }
  if (o === false) { text = 'Inte ansluten till bilen – visar sparad data'; cls += ' off'; }
  return (
    <div class={cls} onClick={() => void sync(true)} role="status">
      <span class="dot" />{text}
      {p > 0 && <span class="badge">{p} ej synkad{p > 1 ? 'e' : ''}</span>}
      {bad > 0 && <a class="badge warn" href="#/settings">{bad} att åtgärda</a>}
    </div>
  );
}

const NAV = [
  ['#/', 'Översikt', 'M3 12l9-8 9 8v8a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
  ['#/trips', 'Resor', 'M4 6h16M4 12h16M4 18h10'],
  ['#/odometer', 'Mätare', 'M12 21a9 9 0 1 1 9-9M12 12l5-4'],
  ['#/reports', 'Rapporter', 'M6 3h9l4 4v14H6zM9 13h6M9 17h6M9 9h3'],
  ['#/settings', 'Inställningar', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-2-4-2 1-2-2 1-2-4-2-1 2h-2L9 2 5 4l1 2-2 2-2-1-2 4 2 1v2'],
] as const;

function App() {
  const hash = useHash();
  useEffect(() => {
    if (loggedIn.value) startSyncLoop();
  }, [loggedIn.value]);
  useEffect(() => {
    if (online.value) void fillMissingAddresses();
  }, [online.value]);

  if (!loggedIn.value) return <Login />;

  const [path, query] = hash.slice(1).split('?');
  const params = new URLSearchParams(query || '');
  let page;
  const m = path.match(/^\/trips\/(\d+)$/);
  if (m) page = <TripDetail id={Number(m[1])} />;
  else if (path === '/trips') page = <Trips filter={params.get('filter') || 'all'} />;
  else if (path === '/odometer') page = <Odometer />;
  else if (path === '/reports') page = <Reports />;
  else if (path === '/settings') page = <Settings />;
  else page = <Overview />;

  const active = '#' + (path.startsWith('/trips') ? '/trips' : path);
  return (
    <>
      <ConnectionBar />
      <main>{page}</main>
      <nav class="tabs">
        {NAV.map(([href, label, d]) => (
          <a href={href} class={active === href ? 'active' : ''} key={href}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>
            <span>{label}</span>
          </a>
        ))}
      </nav>
    </>
  );
}

render(<App />, document.getElementById('app')!);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW', e));
}
