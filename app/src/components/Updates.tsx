/** Uppdatering av appen (Android) och servern – en knapp var. */
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../lib/api';
import { kvGet, kvSet } from '../lib/db';
import { isNative, Updater, type UpdateCheck } from '../lib/native';
import { showToast } from '../lib/store';
import { Card, ListRow } from './ui';
import { IconDownload } from './icons';

interface ServerVersion {
  installed: string; latest: string | null; update_available: boolean; check_error: string | null; pending: boolean;
  self_update?: boolean;
  status: null | { state: string; ts: string; target?: string; message?: string; installed?: string };
}

/** Senaste kända uppdateringsläge (för banderollen på Översikt). */
export const updatesAvailable = signal<{ app: boolean; server: boolean }>({ app: false, server: false });

const DAY = 24 * 3600 * 1000;

/** Kontrollerar högst en gång per dygn. */
export async function checkUpdates(force = false) {
  const cached = await kvGet<{ at: number; app: boolean; server: boolean }>('updateCheck:v2');
  if (!force && cached && Date.now() - cached.at < DAY) {
    updatesAvailable.value = { app: cached.app, server: cached.server };
    return;
  }
  let app = false;
  if (isNative) app = (await Updater.check().catch(() => null))?.updateAvailable ?? false;
  const v = await api<ServerVersion>('system/version').catch(() => null);
  const server = !!v?.update_available && v.self_update !== false;
  updatesAvailable.value = { app, server };
  await kvSet('updateCheck:v2', { at: Date.now(), app, server });
}

const STATE_LABEL: Record<string, string> = {
  requested: 'Begärd – startar…', checking: 'Söker efter version…', downloading: 'Laddar ner…',
  installing: 'Installerar…', done: 'Klar', up_to_date: 'Redan senaste versionen', failed: 'Misslyckades',
};

/** Android-appen: ny APK från GitHub Releases. */
export function AppUpdateCard() {
  const [app, setApp] = useState<UpdateCheck | null>(null);
  const [appErr, setAppErr] = useState<string | null>(null);
  const [appBusy, setAppBusy] = useState<number | null>(null);
  async function loadApp() {
    try { setApp(await Updater.check()); setAppErr(null); } catch (e: any) { setAppErr(e?.message ?? 'Ingen kontakt med GitHub'); }
  }
  useEffect(() => { if (isNative) void loadApp(); }, []);
  if (!isNative) return null;

  async function updateApp() {
    const h = await Updater.addListener('downloadProgress', (e) => setAppBusy(e.percent));
    setAppBusy(0);
    try {
      const r = await Updater.install();
      if (r.needsPermission) showToast('Tillåt "Installera okända appar" för Körjournal och tryck Uppdatera igen', { tone: 'info' });
    } catch (e: any) {
      showToast(e?.message ?? 'Kunde inte uppdatera appen', { tone: 'warn' });
    } finally {
      await h.remove();
      setAppBusy(null);
    }
  }

  return (
    <Card title="Uppdatering av appen" fold icon={<IconDownload size={18} />} open={!!app?.updateAvailable} tone={app?.updateAvailable ? 'warn' : 'ok'}
      summary={app ? (app.updateAvailable ? `Ny version ${app.latestName}` : `Version ${app.currentName} – senaste`) : appErr ?? 'Kontrollerar…'}>
      <div class="list">
        <ListRow icon={<IconDownload size={18} />} tone={app?.updateAvailable ? 'warn' : 'ok'}
          label={<><strong>Appen</strong><span class="lr-sub">{app ? `Version ${app.currentName}${app.updateAvailable ? ` → ${app.latestName}` : ' – senaste'}` : appErr ?? 'Kontrollerar…'}</span></>}
          value={app?.updateAvailable ? (appBusy !== null ? `${appBusy} %` : undefined) : undefined} />
      </div>
      <div class="buttons">
        {app?.updateAvailable && (
          <button class="btn-primary" disabled={appBusy !== null} onClick={updateApp}>
            {appBusy !== null ? <span class="spinner" /> : <IconDownload size={18} />}Uppdatera appen
          </button>
        )}
        <button class="btn-ghost" onClick={() => { void loadApp(); void checkUpdates(true); }}>Sök efter uppdatering</button>
      </div>
    </Card>
  );
}

/** Diskret banderoll på Översikt. */
export function UpdateBanner() {
  const u = updatesAvailable.value;
  if (!u.app && !u.server) return null;
  const what = u.app && u.server ? 'appen och servern' : u.app ? 'appen' : 'servern';
  return <a class="update-banner" href="#/settings?visa=uppdateringar"><IconDownload size={18} />Ny version finns för {what}<span class="arrow">›</span></a>;
}

/** Servern (webbgränssnittet): uppdatera servern med en knapp. Själva uppdateringen görs av
 *  korjournal-server-update (root) med samma skript som installationen; servern startar om. */
export function ServerUpdateCard() {
  const [v, setV] = useState<(ServerVersion) | null>(null);
  const [busy, setBusy] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  async function load(refresh = false) {
    try {
      const r = await api<ServerVersion>(`system/version${refresh ? '?refresh=true' : ''}`);
      setV(r);
      return r;
    } catch {
      return null;
    }
  }
  useEffect(() => {
    void load(true).then((r) => { if (r?.pending || r?.status?.state === 'installing') { setBusy(true); watch(); } });
    return () => { if (poll.current) clearInterval(poll.current); };
  }, []);

  function watch() {
    if (poll.current) clearInterval(poll.current);
    let misses = 0;
    poll.current = setInterval(async () => {
      const r = await load();
      if (!r) { if (++misses > 200) { clearInterval(poll.current!); setBusy(false); } return; }   // omstart pågår
      const s = r.status?.state;
      if (!r.pending && (s === 'done' || s === 'failed' || s === 'up_to_date')) {
        clearInterval(poll.current!);
        setBusy(false);
        if (s === 'failed') showToast('Uppdateringen av servern misslyckades', { tone: 'warn' });
        else {
          showToast(`Servern är uppdaterad till ${r.installed}`, { tone: 'ok' });
          if (!isNative) setTimeout(() => location.reload(), 1500);   // ladda den nya versionen av webbgränssnittet
        }
      }
    }, 3000);
  }

  async function update() {
    if (!confirm(`Uppdatera servern till ${v?.latest}? Den startar om och är borta någon minut.`)) return;
    setBusy(true);
    try {
      await api('system/update', { method: 'POST', timeout: 10000 });
      watch();
    } catch (e: any) {
      setBusy(false);
      showToast(e?.message ?? 'Kunde inte starta uppdateringen', { tone: 'warn' });
    }
  }

  const state = v?.status?.state;
  return (
    <Card title="Uppdatering av servern" fold icon={<IconDownload size={18} />} open={!!v?.update_available || busy} tone={v?.update_available ? 'warn' : v ? 'ok' : undefined}
      summary={!v ? 'Kontrollerar…' : v.update_available ? `Ny version ${v.latest}` : `Version ${v.installed} – senaste`}>
      <div class="list">
        <ListRow icon={<IconDownload size={18} />} tone={v?.update_available ? 'warn' : 'ok'}
          label={<><strong>Servern</strong><span class="lr-sub">{
            !v ? 'Kontrollerar…'
              : busy || v.pending ? STATE_LABEL[state ?? 'requested'] ?? state
                : `Version ${v.installed}${v.update_available ? ` → ${v.latest}` : v.latest ? ' – senaste' : ''}`}</span></>} />
      </div>
      {state === 'failed' && !busy && <p class="small warn-text">{v?.status?.message}</p>}
      {v && v.self_update === false && v.update_available && (
        <p class="small muted">Servern körs i Docker – uppdatera med <code>docker compose pull && docker compose up -d</code>.</p>
      )}
      <div class="buttons">
        {v?.update_available && v.self_update !== false && !busy && (
          <button class="btn-primary" onClick={update}><IconDownload size={18} />Uppdatera servern</button>
        )}
        {busy && <span class="small muted"><span class="spinner" /> Servern uppdateras{isNative ? '' : ' – sidan laddas om när den är klar'}.</span>}
        {!busy && <button class="btn-ghost" onClick={() => void load(true)}>Sök efter uppdatering</button>}
      </div>
      {v?.check_error && !v.latest && <p class="small muted">Servern når inte GitHub just nu.</p>}
    </Card>
  );
}
