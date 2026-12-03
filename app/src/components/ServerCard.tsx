/** Mer → Server: körjournalens huvudlager (t.ex. Proxmox via Tailscale Funnel). */
import { useState } from 'preact/hooks';
import { Card, Field, ListRow } from './ui';
import { IconClock, IconDatabase, IconGlobe } from './icons';
import { getPairing, getServer, isNative, lastSource, Pi, saveServer, serverAuthProblem, type ServerConf } from '../lib/native';
import { setToken } from '../lib/api';
import { pushBeaconServer } from '../lib/beacon';
import { ago } from '../lib/format';
import { clearAudit, kvSet } from '../lib/db';
import { lastSync, loggedIn, resetServerSync, showToast, sync } from '../lib/store';

function normalize(u: string) {
  let s = u.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  return s;
}

async function call(url: string, path: string, method = 'GET', json?: unknown) {
  const res = await Pi.request({
    url, systemTrust: true, path, method, headers: json ? { 'Content-Type': 'application/json' } : {},
    body: json ? JSON.stringify(json) : undefined, timeoutMs: 15000, transport: 'wifi',
  });
  let data: any = null;
  try { data = res.text ? JSON.parse(res.text) : null; } catch { /* inte JSON */ }
  return { status: res.status, data };
}

/** Ansluter till servern med lösenord och sparar adress och inloggning. Kastar Error med begriplig text. */
export async function connectServer(rawUrl: string, pw: string): Promise<ServerConf> {
  const u = normalize(rawUrl);
  if (!u.startsWith('https://')) throw new Error('Servern måste nås med https://');
  const h = await call(u, '/api/health').catch(() => { throw new Error('Ingen kontakt med servern – kontrollera adressen och att den nås via internet.'); });
  if (h.status !== 200 || h.data?.role !== 'server') throw new Error('Adressen svarar men är ingen körjournalserver.');
  const l = await call(u, '/api/auth/login', 'POST', { password: pw, label: 'app' });
  if (l.status === 429) throw new Error('För många felaktiga försök – vänta en kvart.');
  if (l.status !== 200 || !l.data?.token) throw new Error('Fel lösenord.');
  const s = { url: u, token: l.data.token, pairedAt: new Date().toISOString() };
  saveServer(s);
  serverAuthProblem.value = false;
  void pushBeaconServer();
  return s;
}

export function ServerCard() {
  const [server, setServer] = useState(getServer());
  const [url, setUrl] = useState(server?.url ?? '');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!isNative) return null;

  async function connect() {
    setBusy(true);
    setErr(null);
    try {
      const s = await connectServer(url, pw);
      // Utan bilenhet är serverns inloggning appens inloggning.
      if (!getPairing()) setToken(s.token);
      setServer(s);
      setPw('');
      await resetServerSync();
      showToast('Ansluten till servern – körjournalen hämtas', { tone: 'ok' });
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!confirm('Koppla från servern? Appen synkar då bara med bilenheten igen. Inget raderas på servern.')) return;
    saveServer(null);
    setServer(null);
    void pushBeaconServer();
    if (!getPairing()) {
      // Ingen bilenhet att falla tillbaka på: appen loggas ut.
      setToken(null);
      loggedIn.value = false;
      return;
    }
    // Bilenhetens ändringslogg blir den som visas igen: hämta om den från början.
    await kvSet('syncCursor', null);
    await kvSet('auditCursor', 0);
    await clearAudit();
    void sync(true);
  }

  return (
    <Card title="Server">
      <p class="hint">Körjournalens huvudlager, t.ex. på din Proxmox-server. Appen synkar mot servern varifrån som helst via
        mobildata, och mot bilenheten när servern inte nås.</p>
      {server ? (
        <>
          <div class="list">
            <ListRow icon={<IconGlobe size={18} />} tone="ok" label="Adress" value={server.url.replace(/^https:\/\//, '')} />
            <ListRow icon={<IconDatabase size={18} />} tone={lastSource.value === 'server' ? 'ok' : 'warn'} label="Senaste synk"
              value={lastSource.value === 'server' ? `Via servern · ${ago(lastSync.value)}` : lastSource.value === 'pi' ? 'Via bilenheten (servern nås inte just nu)' : '…'} />
            <ListRow icon={<IconClock size={18} />} label="Ansluten" value={ago(server.pairedAt)} />
          </div>
          {serverAuthProblem.value && (
            <div class="form">
              <p class="small warn-text">Servern godkänner inte längre appens inloggning. Logga in igen.</p>
              <Field label="Lösenord"><input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></Field>
              <button class="btn-primary" disabled={busy || !pw} onClick={connect}>{busy ? <span class="spinner" /> : null}Logga in</button>
            </div>
          )}
          {err && <p class="small warn-text">{err}</p>}
          <div class="buttons"><button class="btn-ghost danger" onClick={disconnect}>Koppla från</button></div>
        </>
      ) : (
        <div class="form">
          <Field label="Serverns adress"><input value={url} placeholder="korjournal.exempel.ts.net" autoCapitalize="none" autoCorrect="off"
            onInput={(e) => setUrl((e.target as HTMLInputElement).value)} /></Field>
          <Field label="Lösenord"><input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></Field>
          {err && <p class="small warn-text">{err}</p>}
          <button class="btn-primary" disabled={busy || !url || !pw} onClick={connect}>{busy ? <span class="spinner" /> : null}Anslut</button>
        </div>
      )}
    </Card>
  );
}
