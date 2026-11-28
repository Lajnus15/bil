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
      setErr(e instanceof ApiError ? 'Fel lösenord' : 'Ingen kontakt med bilen. Kontrollera att telefonens surfzon är på och att bilen är igång.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main class="login">
      <img src="icon.svg" alt="" width={88} height={88} />
      <h1>Körjournal</h1>
      <p class="muted">Logga in med lösenordet som angavs vid installationen.</p>
      <form onSubmit={submit} class="card">
        <label class="field">
          <span>Lösenord</span>
          <input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} autoFocus autoComplete="current-password" />
        </label>
        {err && <p class="error">{err}</p>}
        <button class="primary" disabled={busy || !pw}>{busy ? 'Loggar in…' : 'Logga in'}</button>
      </form>
    </main>
  );
}
