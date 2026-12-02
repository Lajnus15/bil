/** Uppdatering av appen och bilenheten – en knapp var. */
import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../lib/api';
import { kvGet, kvSet } from '../lib/db';
import { isNative, Updater, type UpdateCheck } from '../lib/native';
import { online, showToast } from '../lib/store';
import { Card, ListRow } from './ui';
import { IconCar, IconDownload } from './icons';

interface PiVersion {
  installed: string; latest: string | null; update_available: boolean; check_error: string | null; pending: boolean;
  status: null | { state: string; ts: string; target?: string; message?: string; installed?: string };
}

/** Senaste kända uppdateringsläge (för banderollen på Översikt). */
export const updatesAvailable = signal<{ app: boolean; pi: boolean }>({ app: false, pi: false });

const DAY = 24 * 3600 * 1000;

/** Kontrollerar högst en gång per dygn (appen via mobildata, bilenheten när den är ansluten). */
export async function checkUpdates(force = false) {
  const cached = await kvGet<{ at: number; app: boolean; pi: boolean }>('updateCheck');
  if (!force && cached && Date.now() - cached.at < DAY) {
    updatesAvailable.value = { app: cached.app, pi: cached.pi };
    return;
  }
  let app = false, pi = false;
  if (isNative) app = (await Updater.check().catch(() => null))?.updateAvailable ?? false;
  if (online.value) pi = (await api<PiVersion>('system/version', { target: 'pi' }).catch(() => null))?.update_available ?? false;
  updatesAvailable.value = { app, pi };
  await kvSet('updateCheck', { at: Date.now(), app, pi });
}

const STATE_LABEL: Record<string, string> = {
  requested: 'Begärd – startar…', checking: 'Söker efter version…', downloading: 'Laddar ner…',
  installing: 'Installerar…', done: 'Klar', up_to_date: 'Redan senaste versionen', failed: 'Misslyckades',
};

export function UpdatesCard() {
  const [app, setApp] = useState<UpdateCheck | null>(null);
  const [appErr, setAppErr] = useState<string | null>(null);
  const [appBusy, setAppBusy] = useState<number | null>(null);
  const [pi, setPi] = useState<PiVersion | null>(null);
  const [piBusy, setPiBusy] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  async function loadApp() {
    if (!isNative) return;
    try { setApp(await Updater.check()); setAppErr(null); } catch (e: any) { setAppErr(e?.message ?? 'Ingen kontakt med GitHub'); }
  }
  async function loadPi(refresh = false) {
    try {
      const v = await api<PiVersion>(`system/version${refresh ? '?refresh=true' : ''}`, { target: 'pi' });
      setPi(v);
      return v;
    } catch {
      return null;
    }
  }
  useEffect(() => {
    void loadApp();
    void loadPi(true);
    return () => { if (poll.current) clearInterval(poll.current); };
  }, []);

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

  function watchPi() {
    if (poll.current) clearInterval(poll.current);
    let misses = 0;
    poll.current = setInterval(async () => {
      const v = await loadPi();
      if (!v) { if (++misses > 100) clearInterval(poll.current!); return; }   // omstart pågår
      const s = v.status?.state;
      if (!v.pending && (s === 'done' || s === 'failed' || s === 'up_to_date')) {
        clearInterval(poll.current!);
        setPiBusy(false);
        if (s === 'done') { showToast(`Bilenheten är uppdaterad till ${v.installed}`, { tone: 'ok' }); void checkUpdates(true); }
        if (s === 'failed') showToast('Uppdateringen av bilenheten misslyckades', { tone: 'warn' });
      }
    }, 3000);
  }

  async function updatePi() {
    setPiBusy(true);
    try {
      await api('system/update', { method: 'POST', timeout: 10000, target: 'pi' });
      watchPi();
    } catch {
      setPiBusy(false);
      showToast('Ingen kontakt med bilenheten', { tone: 'warn' });
    }
  }

  /** När bilenheten saknar internet: appen hämtar paketet via mobildata och skickar det. */
  async function sendFromPhone() {
    setPiBusy(true);
    try {
      const b = await Updater.fetchPiBundle();
      await api(`system/update-bundle?version=${encodeURIComponent(b.version)}&sha256=${b.sha256}`, {
        method: 'POST', bodyBase64: b.base64, headers: { 'Content-Type': 'application/octet-stream' },
        transport: 'wifi', timeout: 120000, target: 'pi',
      });
      watchPi();
    } catch (e: any) {
      setPiBusy(false);
      showToast(e?.message?.includes('Wi-Fi') ? e.message : 'Kunde inte skicka uppdateringen. Telefonen behöver nå bilenheten via surfzonen eller Bluetooth-internetdelningen.', { tone: 'warn' });
    }
  }

  const piState = pi?.status?.state;
  const piFailedNoNet = piState === 'failed' && (pi?.status?.message ?? '').includes('når inte GitHub');

  return (
    <Card title="Uppdateringar">
      <div class="list">
        {isNative && (
          <ListRow icon={<IconDownload size={18} />} tone={app?.updateAvailable ? 'warn' : 'ok'}
            label={<><strong>Appen</strong><span class="lr-sub">{app ? `Version ${app.currentName}${app.updateAvailable ? ` → ${app.latestName}` : ' – senaste'}` : appErr ?? 'Kontrollerar…'}</span></>}
            value={app?.updateAvailable ? (appBusy !== null ? `${appBusy} %` : undefined) : undefined} />
        )}
        <ListRow icon={<IconCar size={18} />} tone={pi?.update_available ? 'warn' : 'ok'}
          label={<><strong>Bilenheten</strong><span class="lr-sub">{
            !pi ? (online.value ? 'Kontrollerar…' : 'Kräver kontakt med bilenheten')
              : piBusy || pi.pending ? STATE_LABEL[piState ?? 'requested'] ?? piState
                : `Version ${pi.installed}${pi.update_available ? ` → ${pi.latest}` : pi.latest ? ' – senaste' : ''}`}</span></>} />
      </div>
      {pi?.status?.state === 'failed' && !piBusy && <p class="small warn-text">{pi.status.message}</p>}
      <div class="buttons">
        {isNative && app?.updateAvailable && (
          <button class="btn-primary" disabled={appBusy !== null} onClick={updateApp}>
            {appBusy !== null ? <span class="spinner" /> : <IconDownload size={18} />}Uppdatera appen
          </button>
        )}
        {pi?.update_available && !piBusy && <button class="btn-primary" onClick={updatePi}><IconCar size={18} />Uppdatera bilenheten</button>}
        {isNative && piFailedNoNet && !piBusy && <button class="btn-ghost" onClick={sendFromPhone}>Skicka uppdateringen från telefonen</button>}
        {piBusy && <span class="small muted"><span class="spinner" /> Bilenheten uppdateras – låt bilen vara igång.</span>}
        {!piBusy && <button class="btn-ghost" onClick={() => { void loadApp(); void loadPi(true); void checkUpdates(true); }}>Sök efter uppdatering</button>}
      </div>
      {pi?.check_error && !pi.latest && <p class="small muted">Bilenheten når inte GitHub just nu. Den får internet via surfzonen eller telefonens Bluetooth-internetdelning (Mer → Internet via Bluetooth).</p>}
    </Card>
  );
}

/** Diskret banderoll på Översikt. */
export function UpdateBanner() {
  const u = updatesAvailable.value;
  if (!u.app && !u.pi) return null;
  const what = u.app && u.pi ? 'appen och bilenheten' : u.app ? 'appen' : 'bilenheten';
  return <a class="update-banner" href="#/settings"><IconDownload size={18} />Ny version finns för {what}<span class="arrow">›</span></a>;
}

/** Servern (webbgränssnittet): uppdatera servern med en knapp. Själva uppdateringen görs av
 *  korjournal-server-update (root) med samma skript som installationen; servern startar om. */
export function ServerUpdateCard() {
  const [v, setV] = useState<(PiVersion & { self_update?: boolean }) | null>(null);
  const [busy, setBusy] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  async function load(refresh = false) {
    try {
      const r = await api<PiVersion & { self_update?: boolean }>(`system/version${refresh ? '?refresh=true' : ''}`);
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
          setTimeout(() => location.reload(), 1500);   // ladda den nya versionen av webbgränssnittet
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
    <Card title="Uppdatering">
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
        {busy && <span class="small muted"><span class="spinner" /> Servern uppdateras – sidan laddas om när den är klar.</span>}
        {!busy && <button class="btn-ghost" onClick={() => void load(true)}>Sök efter uppdatering</button>}
      </div>
      {v?.check_error && !v.latest && <p class="small muted">Servern når inte GitHub just nu.</p>}
    </Card>
  );
}
