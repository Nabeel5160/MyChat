import { NativeModules, Platform } from 'react-native';
import { isExpoGo } from './expoGo';

/** Sentinel: undefined = not probed yet, null = unavailable, object = loaded. */
let cached: any | null | undefined = undefined;
let warnedMissing = false;

function warnMissingOnce(): void {
  if (warnedMissing) return;
  warnedMissing = true;
  console.warn(
    '[notifee] Native module not found — skipping full-screen call UI. App continues with expo-notifications only. Install a rebuild that includes Notifee for full-screen calls.'
  );
}

/** True when the Notifee native binary is linked in this APK/IPA. */
export function isNotifeeNativeAvailable(): boolean {
  if (isExpoGo() || Platform.OS === 'web') return false;
  return NativeModules?.NotifeeApiModule != null;
}

/**
 * Lazily load @notifee/react-native only when the native module exists.
 * Never call require() when native is missing — module init throws and can RedBox.
 */
export function getNotifee(): any | null {
  if (cached !== undefined) return cached;

  if (!isNotifeeNativeAvailable()) {
    warnMissingOnce();
    cached = null;
    return null;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@notifee/react-native');
    const api = mod?.default ?? mod;
    // Touch a stable API to confirm construction succeeded.
    if (!api || typeof api.displayNotification !== 'function') {
      warnMissingOnce();
      cached = null;
      return null;
    }
    // Merge named exports (AndroidImportance, EventType, …) onto the default API.
    cached = Object.assign(api, {
      AndroidImportance: mod.AndroidImportance ?? api.AndroidImportance,
      AndroidCategory: mod.AndroidCategory ?? api.AndroidCategory,
      EventType: mod.EventType ?? api.EventType,
    });
    return cached;
  } catch (e) {
    warnMissingOnce();
    console.warn('[notifee] Failed to load JS module:', e);
    cached = null;
    return null;
  }
}

/** Register Android background handler; no-op when notifee is absent. */
export function registerNotifeeBackgroundHandler(): void {
  if (Platform.OS !== 'android') return;
  const notifee = getNotifee();
  if (!notifee?.onBackgroundEvent) return;
  try {
    notifee.onBackgroundEvent(async ({ type, detail }: { type: unknown; detail: unknown }) => {
      void type;
      void detail;
    });
  } catch (e) {
    console.warn('[notifee] onBackgroundEvent registration failed:', e);
  }
}
