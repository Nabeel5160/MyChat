import Constants from 'expo-constants';
import { isExpoGo } from './expoGo';

/** Build / runtime channel for beta debugging (P6). */
export function getAppEnv(): string {
  const extra = Constants.expoConfig?.extra as { appEnv?: string } | undefined;
  return extra?.appEnv || process.env.EXPO_PUBLIC_APP_ENV || (__DEV__ ? 'development' : 'production');
}

export function getRuntimeLabel(): string {
  if (isExpoGo()) return 'Expo Go (limited — use EAS build for calls/push)';
  return `EAS / native (${getAppEnv()})`;
}
