/** Telefonen som loggare: beaconen i bilen (t.ex. Minew MBM02) och telefonens GPS (BeaconPlugin.java).
 *  Loggningen sker i Android-tjänsten även när appen är stängd; punkterna skickas till servern, som
 *  räknar ut resorna. Här finns bara inställningar och status. */
import { registerPlugin } from '@capacitor/core';
import { signal } from '@preact/signals';
import { getPairing, getServer, isNative } from './native';

export interface BeaconPerms { location: boolean; background: boolean; notifications: boolean; battery: boolean }
export interface BeaconStatus {
  supported: boolean; address: string | null; name: string | null; enabled: boolean; serverConfigured: boolean;
  permissions: BeaconPerms; lastSeen: number; lastUpload: number; lastError: string | null; pendingPoints: number;
  mode: 'off' | 'listen' | 'drive' | 'rest';
  drive?: { start: number; distanceM: number };
}

interface BeaconPluginApi {
  status(): Promise<BeaconStatus>;
  configure(o: { url: string | null; token: string | null; label?: string }): Promise<void>;
  setEnabled(o: { enabled: boolean }): Promise<void>;
  uploadNow(): Promise<{ ok: boolean; error: string | null }>;
  requestPermissions(): Promise<BeaconPerms>;
  requestBackgroundLocation(): Promise<BeaconPerms>;
  requestBatteryExemption(): Promise<void>;
  openAppSettings(): Promise<void>;
  associate(): Promise<{ address: string; name: string | null; observing: boolean }>;
  disassociate(): Promise<void>;
}

export const Beacon = registerPlugin<BeaconPluginApi>('Beacon');

export const beaconStatus = signal<BeaconStatus | null>(null);

export async function refreshBeacon(): Promise<BeaconStatus | null> {
  if (!isNative) return null;
  try {
    beaconStatus.value = await Beacon.status();
  } catch {
    beaconStatus.value = null;            // äldre app utan stöd
  }
  return beaconStatus.value;
}

/** Ger Android-tjänsten serverns adress och inloggning (anropas vid start och när servern ändras). */
export function pushBeaconServer() {
  if (!isNative) return Promise.resolve();
  const s = getServer();
  return Beacon.configure({ url: s?.url ?? null, token: s?.token ?? null, label: deviceLabel() }).catch(() => undefined);
}

function deviceLabel() {
  const m = navigator.userAgent.match(/Android [\d.]+; ([^;)]+)/);
  return m ? m[1].trim().slice(0, 40) : 'Telefon';
}

/** Finns en bilenhet (Raspberry Pi) kopplad? Annars döljs dess inställningar i appen. */
export function hasCarUnit(): boolean {
  return !!getPairing();
}
