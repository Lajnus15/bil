import { useState } from 'preact/hooks';
import { api, ApiError, setToken } from '../lib/api';
import { isNative } from '../lib/native';
import { appVersionLabel } from '../lib/version';
import { loggedIn, resetServerSync } from '../lib/store';
import { connectServer } from '../components/ServerCard';

/** Android-appen: serverns adress och lösenordet. */
function ServerLogin() {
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
      <button class="btn-primary block" disabled={busy || !url.trim() || !pw}>{busy ? 'Ansluter…' : 'Logga in'}</button>
    </form>
  );
}

/** Webbläsaren: körjournalen körs på servern, bara lösenordet behövs. */
function PasswordLogin() {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: Event) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const res = await api<{ token: string }>('auth/login', { method: 'POST', json: { password: pw, label: navigator.userAgent.slice(0, 80) } });
      setToken(res.token);
      loggedIn.value = true;
    } catch (e) {
      setErr(e instanceof ApiError ? (e.status === 429 ? 'För många felaktiga försök – vänta en kvart.' : 'Fel lösenord – försök igen.')
        : 'Ingen kontakt med servern.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} class="card login-card">
      <label class="field">
        <span class="field-label">Lösenord</span>
        <input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} autoFocus autoComplete="current-password" placeholder="Lösenord från installationen" />
      </label>
      {err && <p class="error">{err}</p>}
      <button class="btn-primary block" disabled={busy || !pw}>{busy ? 'Loggar in…' : 'Logga in'}</button>
    </form>
  );
}

export function Login() {
  return (
    <main class="login">
      <div class="login-art" aria-hidden="true" />
      <div class="login-inner">
        <img src="icon.svg" alt="" width={76} height={76} class="login-logo" />
        <h1>Körjournal</h1>
        <p class="muted">{isNative ? 'Logga in på din körjournalserver.' : 'Automatisk körjournal för företagsbilen.'}</p>
        {isNative ? <ServerLogin /> : <PasswordLogin />}
        <p class="login-version">Körjournal {appVersionLabel()}</p>
      </div>
    </main>
  );
}
