import { isRunningInExpoGo } from 'expo';
import Constants from 'expo-constants';

/** True only inside Expo Go (not EAS dev client / production). */
export function isExpoGo(): boolean {
  if (isRunningInExpoGo()) return true;
  // Fallback for older runtimes
  return Constants.appOwnership === 'expo';
}
