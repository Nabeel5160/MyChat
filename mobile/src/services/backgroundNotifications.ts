/**
 * Background / killed-state notification handling (Android).
 * Must be required from index.js BEFORE App so TaskManager.defineTask is registered early.
 *
 * Calls: Expo data-only push wakes headless JS → Notifee full-screen intent opens app.
 * Messages: normal Expo notification (title/body) shows in system tray when app is closed.
 */
import { Platform } from 'react-native';

export const BACKGROUND_NOTIFICATION_TASK = 'DAILYCHAT-BACKGROUND-NOTIFICATION';

function parseData(raw: any): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v == null) continue;
    out[k] = String(v);
  }
  return out;
}

function extractPayload(taskData: any): Record<string, string> {
  // Expo may pass { data }, { notification: { request: { content: { data } } } }, or FCM-shaped body.
  const nested =
    taskData?.data?.data ||
    taskData?.data ||
    taskData?.notification?.request?.content?.data ||
    taskData?.notification?.data ||
    taskData;
  return parseData(nested);
}

export function registerBackgroundNotificationTask(): void {
  if (Platform.OS === 'web') return;

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const TaskManager = require('expo-task-manager');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Notifications = require('expo-notifications');

    if (!TaskManager?.defineTask || !Notifications?.registerTaskAsync) return;

    TaskManager.defineTask(BACKGROUND_NOTIFICATION_TASK, async ({ data, error }: any) => {
      if (error) {
        console.warn('[push-bg] task error', error);
        return;
      }
      try {
        const payload = extractPayload(data);
        const type = payload.type || '';
        if (type === 'incoming_call' && payload.callId) {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { displayIncomingCallFullScreen } = require('./notifications');
          await displayIncomingCallFullScreen({
            type: 'incoming_call',
            callId: payload.callId,
            callerName: payload.callerName || payload.title || 'Incoming call',
            callType: payload.callType || 'Voice',
          });
        }
        // Messages: system tray already shown by Expo when title/body present — no extra work.
      } catch (e) {
        console.warn('[push-bg] handler failed', e);
      }
    });

    Notifications.registerTaskAsync(BACKGROUND_NOTIFICATION_TASK).catch((e: any) => {
      console.warn('[push-bg] registerTaskAsync failed', e?.message || e);
    });
  } catch (e) {
    console.warn('[push-bg] setup skipped', e);
  }
}
