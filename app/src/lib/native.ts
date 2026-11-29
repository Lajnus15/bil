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
    host?: string; port?: number; caPem?: string; path: string; method: string;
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

/** Hur senaste anropet till bilenheten gick: via surfzonen eller Bluetooth. */
export const lastTransport = signal<'wifi' | 'ble' | null>(null);

export interface Pairing { host: string; port: number; caPem: string; fingerprint: string; pairedAt: string }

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
  return true;
}

/** Inloggningstoken behövs även av bakgrundssynken (native). */
export async function shareToken(token: string | null) {
  if (isNative) await Pi.setToken({ token }).catch(() => undefined);
}
