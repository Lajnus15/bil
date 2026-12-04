/** Telefonen som loggare: beaconen i bilen (t.ex. Minew MBM02) och telefonens GPS (BeaconPlugin.java).
 *  Loggningen sker i Android-tjänsten även när appen är stängd; punkterna skickas till servern, som
 *  räknar ut resorna. Här finns bara inställningar och status. */
import { registerPlugin } from '@capacitor/core';
import { signal } from '@preact/signals';
import { getServer, isNative } from './native';

export interface BeaconPerms { location: boolean; background: boolean; notifications: boolean; battery: boolean; nearby?: boolean }
export type ProblemCode = 'location' | 'background' | 'notifications' | 'battery' | 'autorevoke' | 'bluetooth' | 'gps'
  | 'beacon' | 'upload' | 'silent' | 'beaconbattery';
export interface BeaconProblem { code: ProblemCode; text: string; serious: boolean }
export interface BeaconStatus {
  supported: boolean; address: string | null; name: string | null; enabled: boolean; serverConfigured: boolean;
  permissions: BeaconPerms; lastSeen: number; lastUpload: number; lastError: string | null; pendingPoints: number;
  mode: 'off' | 'listen' | 'drive' | 'rest';
  /** Notisen efter varje resa (från 1.1.34). */
  tripNotifications?: boolean;
  /** Det som hindrar loggningen (kontrollen av loggningen, från 1.1.34). */
  problems?: BeaconProblem[];
  /** Påminnelser om oklassade resor och mätarställning (från 1.1.41). */
  reminders?: boolean;
  /** Beaconens batteri: percent/millivolts -1 = okänt; at = när det lästes; missingAt = hördes utan batteriuppgift. */
  beaconBattery?: { percent: number; millivolts: number; at: number; missingAt: number };
  drive?: { start: number; distanceM: number };
  /** Det bilen senast skickade via Android Auto (test, från 1.1.42). Tomt om bilskärmen aldrig öppnats. */
  car?: Partial<Record<CarKey, { text: string; at: number; value?: number }>>;
}

export type CarKey = 'opened' | 'model' | 'odometerKm' | 'speedKmh' | 'fuelPercent' | 'rangeKm' | 'fuelTypes' | 'error';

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
  setTripNotifications(o: { enabled: boolean }): Promise<void>;
  setReminders(o: { enabled: boolean }): Promise<void>;
  readBattery(): Promise<{ found: boolean; percent: number }>;
  dismissTrip(o: { id: number }): Promise<void>;
  openSettings(o: { what: string }): Promise<void>;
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


/** Åtgärdar ett problem från kontrollen av loggningen: frågar om behörighet eller öppnar rätt inställning. */
export async function fixProblem(code: ProblemCode): Promise<void> {
  const st = beaconStatus.value;
  switch (code) {
    case 'location': await Beacon.requestPermissions(); break;
    case 'background': await (st?.permissions.location ? Beacon.requestBackgroundLocation() : Beacon.requestPermissions()); break;
    case 'notifications':
      // Har notiser nekats två gånger frågar Android inte igen – då öppnas inställningen.
      if (!(await Beacon.requestPermissions()).notifications) await Beacon.openSettings({ what: 'notifications' });
      break;
    case 'battery': await Beacon.requestBatteryExemption(); break;
    case 'autorevoke': case 'bluetooth': case 'gps': await Beacon.openSettings({ what: code }); break;
    case 'beacon': await Beacon.associate(); break;
    case 'upload': {
      const r = await Beacon.uploadNow();
      if (!r.ok && r.error) throw new Error(r.error);
      break;
    }
    default: location.hash = '#/settings?visa=beacon';
  }
  await refreshBeacon();
}

/** Problem som stoppar loggningen (visas i översikten). */
export function seriousProblems(st: BeaconStatus | null): BeaconProblem[] {
  return st?.problems?.filter((p) => p.serious) ?? [];
}
