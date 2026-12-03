/** Android-appen: servern som appen är inloggad mot. */
import { Card, ListRow } from './ui';
import { IconClock, IconDatabase, IconGlobe } from './icons';
import { getServer, isNative, Net, saveServer, type ServerConf } from '../lib/native';
import { pushBeaconServer } from '../lib/beacon';
import { ago } from '../lib/format';
import { lastSync, online } from '../lib/store';

function normalize(u: string) {
  let s = u.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  return s;
}

async function call(url: string, path: string, method = 'GET', json?: unknown) {
  const res = await Net.request({
    url, path, method, headers: json ? { 'Content-Type': 'application/json' } : {},
    body: json ? JSON.stringify(json) : undefined, timeoutMs: 15000,
  });
  let data: any = null;
  try { data = res.text ? JSON.parse(res.text) : null; } catch { /* inte JSON */ }
  return { status: res.status, data };
}

/** Loggar in på servern med lösenord och sparar adress och inloggning. Kastar Error med begriplig text. */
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
  void pushBeaconServer();
  return s;
}

/** Utloggning i appen: glöm servern (telefonen slutar då också ladda upp körningar). */
export function forgetServer() {
  saveServer(null);
  void pushBeaconServer();
}

export function ServerCard() {
  const server = getServer();
  if (!isNative || !server) return null;
  return (
    <Card title="Server" fold icon={<IconGlobe size={18} />} tone={online.value === false ? 'warn' : undefined}
      summary={`${server.url.replace(/^https:\/\//, '')}${online.value === false ? ' · ingen kontakt' : ''}`}>
      <div class="list">
        <ListRow icon={<IconGlobe size={18} />} tone="ok" label="Adress" value={server.url.replace(/^https:\/\//, '')} />
        <ListRow icon={<IconDatabase size={18} />} tone={online.value === false ? 'warn' : 'ok'} label="Senaste synk"
          value={online.value === false ? `Ingen kontakt · ${ago(lastSync.value)}` : ago(lastSync.value)} />
        <ListRow icon={<IconClock size={18} />} label="Inloggad" value={ago(server.pairedAt)} />
      </div>
    </Card>
  );
}
