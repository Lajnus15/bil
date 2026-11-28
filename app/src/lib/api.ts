/** Kommunikation med Raspberry Pi:n (samma ursprung som appen). */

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

export async function api<T = any>(path: string, init: RequestInit & { json?: any; timeout?: number } = {}): Promise<T> {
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
