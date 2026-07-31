import 'react-native-gesture-handler';
import 'react-native-reanimated';
import { registerRootComponent } from 'expo';

// Background / killed-state push task — must register before App mounts.
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { registerBackgroundNotificationTask } = require('./src/services/backgroundNotifications');
  registerBackgroundNotificationTask();
} catch {
  /* optional until native rebuild with expo-task-manager */
}

// notifee background events (Android) — register only when native module exists.
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { registerNotifeeBackgroundHandler } = require('./src/services/notifeeOptional');
  registerNotifeeBackgroundHandler();
} catch {
  /* notifee optional until native rebuild */
}

import App from './App';

registerRootComponent(App);
