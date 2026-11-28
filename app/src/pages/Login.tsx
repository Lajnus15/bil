import { useState } from 'preact/hooks';
import { api, ApiError, setToken } from '../lib/api';
import { loggedIn } from '../lib/store';

export function Login() {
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
      setErr(e instanceof ApiError ? 'Fel lösenord – försök igen.' : 'Ingen kontakt med bilen. Kontrollera att surfzonen är på och att bilen är igång.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main class="login">
      <div class="login-art" aria-hidden="true" />
      <div class="login-inner">
        <img src="icon.svg" alt="" width={76} height={76} class="login-logo" />
        <h1>Körjournal</h1>
        <p class="muted">Automatisk körjournal för företagsbilen.</p>
        <form onSubmit={submit} class="card login-card">
          <label class="field">
            <span class="field-label">Lösenord</span>
            <input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} autoFocus autoComplete="current-password" placeholder="Lösenord från installationen" />
          </label>
          {err && <p class="error">{err}</p>}
          <button class="btn-primary block" disabled={busy || !pw}>{busy ? 'Loggar in…' : 'Logga in'}</button>
        </form>
      </div>
    </main>
  );
}
