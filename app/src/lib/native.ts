/** Android-appen (Capacitor): parkoppling och säker anslutning till bilenheten.
 *
 * I webbläsaren (PWA) används vanlig fetch mot samma ursprung och den här modulen är inaktiv.
 * I appen går all trafik via det egna pluginet `Pi` (PiPlugin.java) som bara litar på den
 * bilenhet appen parkopplats med (certifikatpinning) – inget certifikat behöver installeras i Android.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';

export const isNative = Capacitor.isNativePlatform();

export interface Discovered { found: boolean; host?: string; port?: number; source?: string }
export interface CaInfo { pem: string; fingerprint: string; subject: string }
export interface NativeResponse { status: number; contentType?: string; contentDisposition?: string; text?: string; base64?: string }

interface PiPluginApi {
  discover(o?: { timeoutMs?: number }): Promise<Discovered>;
  fetchCa(o: { host: string; port: number }): Promise<CaInfo>;
  request(o: {
    host: string; port: number; caPem: string; path: string; method: string;
    headers: Record<string, string>; body?: string; binary?: boolean; timeoutMs?: number;
  }): Promise<NativeResponse>;
}

export const Pi = registerPlugin<PiPluginApi>('Pi');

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
