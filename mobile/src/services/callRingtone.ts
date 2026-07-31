/**
 * Outgoing ringback + incoming ringtone helpers.
 * Prefers react-native-incall-manager; falls back to Vibration.
 */
import { Platform, Vibration } from 'react-native';
import { callProcessLog } from '../crypto/callProcessLog';

let ringbackOn = false;
let ringtoneOn = false;
let vibrateTimer: ReturnType<typeof setInterval> | null = null;

function getInCall(): any | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('react-native-incall-manager').default;
  } catch {
    return null;
  }
}

function startVibratePulse() {
  stopVibratePulse();
  const pattern = Platform.OS === 'android' ? [0, 400, 200, 400] : [0, 500];
  Vibration.vibrate(pattern, true);
  // iOS ignore `repeat` on some versions — pulse manually
  if (Platform.OS === 'ios') {
    vibrateTimer = setInterval(() => {
      Vibration.vibrate(400);
    }, 1400);
  }
}

function stopVibratePulse() {
  if (vibrateTimer) {
    clearInterval(vibrateTimer);
    vibrateTimer = null;
  }
  try {
    Vibration.cancel();
  } catch {
    /* ignore */
  }
}

/** Caller hears ringback while waiting for answer. */
export function startOutgoingRingback() {
  if (ringbackOn) return;
  ringbackOn = true;
  callProcessLog('ringback_start');
  const ICM = getInCall();
  try {
    if (ICM?.startRingback) {
      // _DEFAULT_ maps to system ringtone on Android (same as incoming). Use DTMF.
      ICM.startRingback('_DTMF_');
      return;
    }
  } catch (e: any) {
    callProcessLog('ringback_incall_failed', { message: e?.message });
  }
  startVibratePulse();
}

export function stopOutgoingRingback() {
  const wasOn = ringbackOn;
  ringbackOn = false;
  if (wasOn) callProcessLog('ringback_stop');
  try {
    getInCall()?.stopRingback?.();
  } catch {
    /* ignore */
  }
  stopVibratePulse();
}

/** Callee hears ringtone while incoming UI is up. */
export function startIncomingRingtone() {
  if (ringtoneOn) return;
  ringtoneOn = true;
  callProcessLog('ringtone_start');
  const ICM = getInCall();
  try {
    if (ICM?.startRingtone) {
      ICM.startRingtone('_DEFAULT_', [0, 1000, 1000], 'default', 30);
      return;
    }
  } catch (e: any) {
    callProcessLog('ringtone_incall_failed', { message: e?.message });
  }
  startVibratePulse();
}

export function stopIncomingRingtone() {
  const wasOn = ringtoneOn;
  ringtoneOn = false;
  if (wasOn) callProcessLog('ringtone_stop');
  try {
    getInCall()?.stopRingtone?.();
  } catch {
    /* ignore */
  }
  stopVibratePulse();
}

/**
 * Hard-stop every call sound path (ringback, ringtone, vibration).
 * Always invokes native stop APIs even if JS flags are already false —
 * prevents dual-noise when media + leftover ringback overlap.
 */
export function stopAllCallSounds() {
  ringbackOn = false;
  ringtoneOn = false;
  try {
    const ICM = getInCall();
    ICM?.stopRingback?.();
    ICM?.stopRingtone?.();
  } catch {
    /* ignore */
  }
  stopVibratePulse();
  callProcessLog('call_sounds_hard_stop');
}
