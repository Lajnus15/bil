/** Android-appen (Capacitor): anrop till servern och uppdateringar av appen.
 *
 * I webbläsaren används vanlig fetch mot samma ursprung och den här modulen är inaktiv.
 * I appen går anropen till servern via det egna pluginet `Net` (NetPlugin.java).
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export const isNative = Capacitor.isNativePlatform();

export interface NativeResponse {
  status: number; contentType?: string; contentDisposition?: string; text?: string; base64?: string;
}

interface NetPluginApi {
  request(o: {
    url: string; path: string; method: string; headers: Record<string, string>;
    body?: string; bodyBase64?: string; binary?: boolean; timeoutMs?: number;
  }): Promise<NativeResponse>;
  takeLaunchRoute(): Promise<{ route: string | null }>;
}

export interface UpdateCheck {
  currentName: string; currentCode: number; latestName: string; latestCode: number;
  updateAvailable: boolean; notes: string;
}

interface UpdaterPluginApi {
  current(): Promise<{ versionName: string; versionCode: number }>;
  check(o?: { url?: string }): Promise<UpdateCheck>;
  install(o?: { url?: string }): Promise<{ started?: boolean; needsPermission?: boolean }>;
  addListener(event: 'downloadProgress', cb: (e: { percent: number }) => void): Promise<PluginListenerHandle>;
}

export const Net = registerPlugin<NetPluginApi>('Net');
export const Updater = registerPlugin<UpdaterPluginApi>('Updater');

/** Servern som appen är inloggad mot (t.ex. Proxmox bakom Cloudflare Tunnel). */
export interface ServerConf { url: string; token: string; pairedAt: string }
const SERVER_KEY = 'korjournal.server';
export function getServer(): ServerConf | null {
  try { const raw = localStorage.getItem(SERVER_KEY); return raw ? JSON.parse(raw) as ServerConf : null; } catch { return null; }
}
export function saveServer(s: ServerConf | null) {
  try { s ? localStorage.setItem(SERVER_KEY, JSON.stringify(s)) : localStorage.removeItem(SERVER_KEY); } catch { /* privat läge */ }
}
