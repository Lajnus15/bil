/** Kommunikation med Raspberry Pi:n: samma ursprung i webbläsaren, PiPlugin i Android-appen. */
import { signal } from '@preact/signals';
import { getPairing, isNative, lastTransport, pairingHosts, Pi, rediscover, type NativeResponse } from './native';

const TOKEN_KEY = 'korjournal.token';

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: any) { super(message); }
}
export class NetworkError extends Error {}

export function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function setToken(t: string | null) {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
}

export const apiBase = new URL('./api/', location.href).toString();

/** Bilenhetens certifikat stämmer inte med den parkopplade – kräver ny parkoppling. */
export class CertMismatchError extends NetworkError {}
export const certProblem = signal(false);
function flagCertProblem() {
  certProblem.value = true;
}

type ApiInit = RequestInit & { json?: any; timeout?: number; bodyBase64?: string; transport?: 'auto' | 'wifi' | 'ble' };

/** Android-appen: anrop via PiPlugin med certifikatpinning. Försöker hitta Pi:n igen om IP:n bytts. */
async function nativeRequest(path: string, init: ApiInit, binary = false, retry = true): Promise<NativeResponse> {
  const p = getPairing();
  if (!p) throw new NetworkError('Appen är inte parkopplad med bilenheten');
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: string | undefined;
  if (init.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.json);
  } else if (typeof init.body === 'string') {
    body = init.body;
  }
  try {
    const res = await Pi.request({
      host: p.host, hosts: pairingHosts(p), port: p.port, caPem: p.caPem, path: '/api/' + path.replace(/^\//, ''),
      method: (init.method ?? 'GET').toUpperCase(), headers, body, bodyBase64: init.bodyBase64, binary,
      timeoutMs: init.timeout ?? 10000, transport: init.transport ?? 'auto',
    });
    if (res.transport) lastTransport.value = res.host && p.btHosts?.includes(res.host) ? 'btnet' : res.transport;
    return res;
  } catch (e: any) {
    if (e?.code === 'CERT_MISMATCH') { flagCertProblem(); throw new CertMismatchError(e.message); }
    if (retry && (await rediscover())) return nativeRequest(path, init, binary, false);
    throw new NetworkError('Ingen kontakt med körjournalen');
  }
}

function parseBody(text: string | undefined) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

export async function api<T = any>(path: string, init: ApiInit = {}): Promise<T> {
  if (isNative) {
    const res = await nativeRequest(path, init);
    const data = parseBody(res.text);
    if (res.status >= 400) {
      if (res.status === 401 && !path.startsWith('auth/')) setToken(null);
      throw new ApiError(res.status, (data && data.detail) || `Fel ${res.status}`, data);
    }
    return data as T;
  }
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(init.json);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeout ?? 10000);
  let res: Response;
  try {
    res = await fetch(apiBase + path.replace(/^\//, ''), { ...init, headers, body, signal: ctrl.signal, cache: 'no-store' });
  } catch (e) {
    throw new NetworkError('Ingen kontakt med körjournalen');
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data: any = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* inte JSON */ }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('auth/')) setToken(null);
    throw new ApiError(res.status, (data && data.detail) || res.statusText, data);
  }
  return data as T;
}

/** Hämtar en fil (t.ex. säkerhetskopia) som Blob – fungerar både i appen och i webbläsaren. */
export async function apiBlob(path: string, timeout = 120000): Promise<{ blob: Blob; filename: string | null }> {
  const nameFrom = (cd: string | null | undefined) => cd?.match(/filename="?([^";]+)"?/)?.[1] ?? null;
  if (isNative) {
    const res = await nativeRequest(path, { timeout }, true);
    if (res.status >= 400) throw new ApiError(res.status, `Fel ${res.status}`);
    const bin = atob(res.base64 ?? '');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { blob: new Blob([bytes], { type: res.contentType ?? 'application/octet-stream' }), filename: nameFrom(res.contentDisposition) };
  }
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(apiBase + path.replace(/^\//, ''), { headers, cache: 'no-store' });
  } catch {
    throw new NetworkError('Ingen kontakt med körjournalen');
  }
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  return { blob: await res.blob(), filename: nameFrom(res.headers.get('Content-Disposition')) };
}

/** URL för nedladdning (token som query-parameter så att vanliga länkar fungerar). */
export function downloadUrl(path: string): string {
  const u = new URL(apiBase + path.replace(/^\//, ''));
  const t = getToken();
  if (t) u.searchParams.set('token', t);
  return u.toString();
}

export function uuid(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function clientId(): string {
  const k = 'korjournal.client';
  try {
    let v = localStorage.getItem(k);
    if (!v) { v = uuid(); localStorage.setItem(k, v); }
    return v;
  } catch { return 'unknown'; }
}
