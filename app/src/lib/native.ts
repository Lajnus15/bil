/** Android-appen (Capacitor): parkoppling, säker anslutning (Wi-Fi/Bluetooth) och uppdateringar.
 *
 * I webbläsaren (PWA) används vanlig fetch mot samma ursprung och den här modulen är inaktiv.
 * I appen går all trafik via det egna pluginet `Pi` (PiPlugin.java). Det försöker först via
 * telefonens surfzon (HTTPS med certifikatpinning) och annars via Bluetooth (krypterat).
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { signal } from '@preact/signals';

export const isNative = Capacitor.isNativePlatform();

export interface Discovered { found: boolean; host?: string; port?: number; source?: string }
export interface CaInfo { pem: string; fingerprint: string; subject: string }
export interface NativeResponse {
  status: number; contentType?: string; contentDisposition?: string; text?: string; base64?: string;
  transport?: 'wifi' | 'ble';
  /** Adressen som svarade (surfzonen eller Bluetooth-internetdelningens nät). */
  host?: string;
}
export interface BleStatus {
  supported: boolean; enabled: boolean; configured: boolean; address: string | null;
  backgroundSupported: boolean; associated: boolean; backgroundEnabled: boolean; notifyNewTrips: boolean;
  lastBackgroundSync: number; lastBackgroundResult: string | null; permissions: boolean; notifications: boolean;
}

interface PiPluginApi {
  discover(o?: { timeoutMs?: number }): Promise<Discovered>;
  fetchCa(o: { host: string; port: number }): Promise<CaInfo>;
  request(o: {
    host?: string; hosts?: string[]; port?: number; caPem?: string; path: string; method: string;
    /** Servern (huvudlagret): hel bas-URL och vanliga certifikat (t.ex. Tailscale Funnel). */
    url?: string; systemTrust?: boolean;
    headers: Record<string, string>; body?: string; bodyBase64?: string; binary?: boolean; timeoutMs?: number;
    transport?: 'auto' | 'wifi' | 'ble';
  }): Promise<NativeResponse>;
  setBle(o: { clientId: string; key: string; token?: string | null }): Promise<void>;
  setToken(o: { token: string | null }): Promise<void>;
  clearBle(): Promise<void>;
  setBackgroundSync(o: { enabled: boolean }): Promise<void>;
  setNotifyNewTrips(o: { enabled: boolean }): Promise<void>;
  bleStatus(): Promise<BleStatus>;
  bleTest(): Promise<{ status: number; ms: number }>;
  requestBlePermissions(): Promise<{ bluetooth: boolean; notifications: boolean }>;
  associate(): Promise<{ address: string; background: boolean }>;
  takeInbox(): Promise<{ items: string[] }>;
  setCursors(o: { since?: string | null; auditAfter?: number }): Promise<void>;
  takeLaunchRoute(): Promise<{ route: string | null }>;
  setNetHosts(o: { hosts: string[]; port: number; caPem: string }): Promise<void>;
  openSettings(o: { page: 'bluetooth' | 'tether' }): Promise<{ opened: string }>;
}

export interface UpdateCheck {
  currentName: string; currentCode: number; latestName: string; latestCode: number;
  updateAvailable: boolean; notes: string; pi?: { url: string; sha256: string } | null;
}

interface UpdaterPluginApi {
  current(): Promise<{ versionName: string; versionCode: number }>;
  check(o?: { url?: string }): Promise<UpdateCheck>;
  install(o?: { url?: string }): Promise<{ started?: boolean; needsPermission?: boolean }>;
  fetchPiBundle(o?: { url?: string }): Promise<{ version: string; sha256: string; base64: string }>;
  addListener(event: 'downloadProgress', cb: (e: { percent: number }) => void): Promise<PluginListenerHandle>;
}

export const Pi = registerPlugin<PiPluginApi>('Pi');
export const Updater = registerPlugin<UpdaterPluginApi>('Updater');

/** Hur senaste anropet till bilenheten gick: surfzonen, Bluetooth-internetdelningens nät eller Bluetooth LE. */
export const lastTransport = signal<'wifi' | 'btnet' | 'ble' | null>(null);

/** Servern som huvudlager (t.ex. Proxmox via Tailscale Funnel). Nås via mobildata var som helst. */
export interface ServerConf { url: string; token: string; pairedAt: string }
const SERVER_KEY = 'korjournal.server';
export function getServer(): ServerConf | null {
  try { const raw = localStorage.getItem(SERVER_KEY); return raw ? JSON.parse(raw) as ServerConf : null; } catch { return null; }
}
export function saveServer(s: ServerConf | null) {
  try { s ? localStorage.setItem(SERVER_KEY, JSON.stringify(s)) : localStorage.removeItem(SERVER_KEY); } catch { /* privat läge */ }
}
/** Var senaste lyckade anropet gick: servern eller bilenheten. */
export const lastSource = signal<'server' | 'pi' | null>(null);
/** Servern svarade 401 – inloggningen mot servern behöver göras om (Mer → Server). */
export const serverAuthProblem = signal(false);

export interface Pairing {
  host: string; port: number; caPem: string; fingerprint: string; pairedAt: string;
  /** Bilenhetens adresser i Bluetooth-internetdelningens nät (bnep0) – provas efter surfzonens adress. */
  btHosts?: string[];
}

const KEY = 'korjournal.pairing';

export function getPairing(): Pairing | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Pairing) : null;
  } catch {
    return null;
  }
}

export function savePairing(p: Pairing) {
  localStorage.setItem(KEY, JSON.stringify(p));
}

/** Alla adresser att prova, i ordning (PiPlugin provar senast fungerande först). */
export function pairingHosts(p: Pairing): string[] {
  return [...new Set([p.host, ...(p.btHosts ?? [])].filter(Boolean))];
}

/** Lär in bilenhetens adresser i Bluetooth-internetdelningens nät från statusen. */
export function learnNetwork(net: { addresses: { iface: string; ip: string }[] } | null | undefined) {
  const p = getPairing();
  if (!p || !isNative) return;
  const bt = (net?.addresses ?? []).filter((a) => a.iface.startsWith('bnep')).map((a) => a.ip);
  // Nyaste först; behåll några gamla (telefonen kan dela ut en annan adress nästa gång).
  const btHosts = [...new Set([...bt, ...(p.btHosts ?? [])])].slice(0, 3);
  if (btHosts.join() !== (p.btHosts ?? []).join()) savePairing({ ...p, btHosts });
  void pushNetHosts();
}

/** Ger bakgrundssynken (Android) samma adresser och certifikat som appen. */
export function pushNetHosts() {
  const p = getPairing();
  if (!p || !isNative) return Promise.resolve();
  return Pi.setNetHosts({ hosts: pairingHosts(p), port: p.port, caPem: p.caPem }).catch(() => undefined);
}

export function clearPairing() {
  localStorage.removeItem(KEY);
}

/** "A3F2 9C10 77B4 0E1D" – de första 16 tecknen i grupper, lätta att jämföra med Pi:n. */
export function shortFingerprint(fp: string) {
  return fp.replace(/[^0-9A-F]/gi, '').toUpperCase().slice(0, 16).replace(/(.{4})(?!$)/g, '$1 ');
}

/** Söker bilenheten igen (ny IP i surfzonen). Behåller pinningen; uppdaterar bara adressen. */
export async function rediscover(): Promise<boolean> {
  const p = getPairing();
  if (!p) return false;
  const d = await Pi.discover({ timeoutMs: 4000 }).catch(() => ({ found: false } as Discovered));
  if (!d.found || !d.host) return false;
  if (d.host === p.host && (d.port ?? 443) === p.port) return false;
  savePairing({ ...p, host: d.host, port: d.port ?? 443 });
  void pushNetHosts();
  return true;
}

/** Inloggningstoken behövs även av bakgrundssynken (native). */
export async function shareToken(token: string | null) {
  if (isNative) await Pi.setToken({ token }).catch(() => undefined);
}
