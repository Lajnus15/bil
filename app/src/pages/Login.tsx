import { useEffect, useState } from 'preact/hooks';
import { api, ApiError, certProblem, setToken } from '../lib/api';
import { clearPairing, getPairing, isNative, Pi, savePairing, shareToken, shortFingerprint, type CaInfo } from '../lib/native';
import { BluetoothSetup } from '../components/Bluetooth';
import { appVersionLabel } from '../lib/version';
import { loggedIn } from '../lib/store';
import { IconShield, IconWifiOff } from '../components/icons';
import { connectServer } from '../components/ServerCard';
import { resetServerSync } from '../lib/store';

/** Utan bilenhet (telefonen loggar med en beacon i bilen): appen ansluts direkt till servern. */
function ServerLogin({ onBack }: { onBack: () => void }) {
  const [url, setUrl] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function submit(e: Event) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const s = await connectServer(url, pw);
      setToken(s.token);
      await resetServerSync();
      loggedIn.value = true;
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} class="card login-card">
      <p class="small muted">Utan bilenhet loggar telefonen körningarna själv med en beacon i bilen. Resorna sparas på din server.</p>
      <label class="field">
        <span class="field-label">Serverns adress</span>
        <input value={url} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} placeholder="korjournal.exempel.se"
          inputMode="url" autoCapitalize="none" autoCorrect="off" />
      </label>
      <label class="field">
        <span class="field-label">Lösenord</span>
        <input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} autoComplete="current-password" />
      </label>
      {err && <p class="error small">{err}</p>}
      <button class="btn-primary block" disabled={busy || !url.trim() || !pw}>{busy ? 'Ansluter…' : 'Anslut'}</button>
      <button type="button" class="btn-ghost block" onClick={onBack}>Tillbaka till bilenheten</button>
    </form>
  );
}

type Step = 'search' | 'confirm' | 'notfound' | 'password' | 'bluetooth' | 'server';

/** Android-appen: hitta bilenheten och parkoppla (lita på dess certifikat). */
function Pairing({ onPaired }: { onPaired: () => void }) {
  const [step, setStep] = useState<'search' | 'confirm' | 'notfound'>('search');
  const [host, setHost] = useState<{ host: string; port: number; source?: string } | null>(null);
  const [ca, setCa] = useState<CaInfo | null>(null);
  const [manual, setManual] = useState('');
  const [err, setErr] = useState('');

  async function probe(h: string, port: number, source?: string) {
    setErr('');
    try {
      const info = await Pi.fetchCa({ host: h, port });
      setHost({ host: h, port, source });
      setCa(info);
      setStep('confirm');
    } catch (e: any) {
      setErr(e?.message ?? 'Kunde inte ansluta');
      setStep('notfound');
    }
  }

  async function search() {
    setStep('search');
    setErr('');
    const d = await Pi.discover({ timeoutMs: 7000 }).catch(() => ({ found: false } as const));
    if (d.found && 'host' in d && d.host) await probe(d.host, d.port ?? 443, d.source);
    else setStep('notfound');
  }

  useEffect(() => { void search(); }, []);

  function trust() {
    if (!host || !ca) return;
    savePairing({ host: host.host, port: host.port, caPem: ca.pem, fingerprint: ca.fingerprint, pairedAt: new Date().toISOString() });
    certProblem.value = false;
    onPaired();
  }

  function manualConnect(e: Event) {
    e.preventDefault();
    const m = manual.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!m) return;
    const [h, p] = m.split(':');
    void probe(h, p ? Number(p) : 443, 'manuell');
  }

  if (step === 'search') {
    return (
      <div class="card login-card center">
        <span class="spinner big" />
        <strong>Söker efter bilenheten…</strong>
        <p class="muted small">Telefonens surfzon ska vara på och bilen igång.</p>
      </div>
    );
  }

  if (step === 'confirm' && ca && host) {
    return (
      <div class="card login-card">
        <div class="pair-head"><span class="lr-icon ok"><IconShield size={20} /></span><div>
          <strong>Hittade bilenheten</strong>
          <div class="muted small">{host.host}{host.port !== 443 ? `:${host.port}` : ''}</div>
        </div></div>
        <p class="small">Appen kommer bara att lita på den här bilenheten. Dess säkerhetskod är:</p>
        <div class="fingerprint">{shortFingerprint(ca.fingerprint)}</div>
        <p class="muted small">Vill du kontrollera: kör <code>sudo korjournal-admin fingerprint</code> på bilenheten – de första tecknen ska vara samma.</p>
        <button class="btn-primary block" onClick={trust}>Lita på den här bilenheten</button>
        <button class="btn-ghost block" onClick={search}>Sök igen</button>
      </div>
    );
  }

  return (
    <div class="card login-card">
      <div class="pair-head"><span class="lr-icon warn"><IconWifiOff size={20} /></span><div>
        <strong>Hittade inte bilenheten</strong>
        <div class="muted small">Kontrollera att surfzonen är på, att bilen är igång och vänta en minut efter start.</div>
      </div></div>
      {err && <p class="error small">{err}</p>}
      <button class="btn-primary block" onClick={search}>Sök igen</button>
      <details class="manual">
        <summary>Ange adress manuellt</summary>
        <form onSubmit={manualConnect} class="inline">
          <input value={manual} onInput={(e) => setManual((e.target as HTMLInputElement).value)} placeholder="t.ex. 192.168.43.20" inputMode="url" autoCapitalize="none" />
          <button class="btn-ghost" disabled={!manual.trim()}>Anslut</button>
        </form>
        <p class="muted small">Bilenhetens eget Wi-Fi (Korjournal): 10.42.0.1</p>
      </details>
    </div>
  );
}

export function Login() {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<Step>(isNative && (!getPairing() || certProblem.value) ? 'search' : 'password');

  async function submit(e: Event) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const res = await api<{ token: string }>('auth/login', { target: 'pi', method: 'POST', json: { password: pw, label: navigator.userAgent.slice(0, 80) } });
      setToken(res.token);
      await shareToken(res.token);
      // Appen: erbjud Bluetooth-synk direkt efter första inloggningen.
      const ble = isNative ? await Pi.bleStatus().catch(() => null) : null;
      if (ble && ble.supported && !ble.configured) { setStep('bluetooth'); return; }
      loggedIn.value = true;
    } catch (e) {
      if (certProblem.value) { setStep('search'); setErr(''); return; }
      setErr(e instanceof ApiError ? 'Fel lösenord – försök igen.' : 'Ingen kontakt med bilenheten. Kontrollera att surfzonen är på och att bilen är igång.');
    } finally {
      setBusy(false);
    }
  }

  function repair() {
    clearPairing();
    setStep('search');
  }

  return (
    <main class="login">
      <div class="login-art" aria-hidden="true" />
      <div class="login-inner">
        <img src="icon.svg" alt="" width={76} height={76} class="login-logo" />
        <h1>Körjournal</h1>
        <p class="muted">{step === 'password' ? 'Automatisk körjournal för företagsbilen.' : step === 'bluetooth' ? 'Inloggad! Ett sista steg.' : step === 'server' ? 'Anslut appen till servern.' : 'Anslut appen till bilenheten.'}</p>
        {certProblem.value && step !== 'password' && (
          <p class="notice">Bilenhetens certifikat har ändrats (t.ex. efter ominstallation). Parkoppla igen.</p>
        )}
        {step === 'bluetooth' ? <BluetoothSetup onDone={() => { loggedIn.value = true; }} />
          : step === 'server' ? <ServerLogin onBack={() => setStep('search')} />
          : step !== 'password' ? <>
            <Pairing onPaired={() => setStep('password')} />
            {!certProblem.value && <button class="btn-ghost block" onClick={() => setStep('server')}>Ingen bilenhet? Anslut till servern</button>}
          </> : (
          <form onSubmit={submit} class="card login-card">
            <label class="field">
              <span class="field-label">Lösenord</span>
              <input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} autoFocus autoComplete="current-password" placeholder="Lösenord från installationen" />
            </label>
            {err && <p class="error">{err}</p>}
            <button class="btn-primary block" disabled={busy || !pw}>{busy ? 'Loggar in…' : 'Logga in'}</button>
            {isNative && <button type="button" class="btn-ghost block" onClick={repair}>Parkoppla om bilenheten</button>}
          </form>
        )}
        <p class="login-version">Körjournal {appVersionLabel()}</p>
      </div>
    </main>
  );
}
