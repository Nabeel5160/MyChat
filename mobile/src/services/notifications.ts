import { AppState, Platform } from 'react-native';
import Constants from 'expo-constants';
import { apiService } from './api';
import { isExpoGo as runningInExpoGo } from './expoGo';
import { getNotifee } from './notifeeOptional';
import { getLocalDeviceId } from '../crypto';
import { pushProcessLog, pushErrorLog } from '../crypto/pushProcessLog';

const isExpoGo = runningInExpoGo();

export type NotificationNavData = {
  type?: string;
  callId?: string;
  conversationId?: string;
  messageId?: string;
  senderName?: string;
  callerName?: string;
  callType?: string;
};

let Notifications: typeof import('expo-notifications') | null = null;

function getNotifications() {
  if (isExpoGo) return null;
  if (!Notifications) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      Notifications = require('expo-notifications');
      Notifications?.setNotificationHandler({
        handleNotification: async (notification) => {
          const data = (notification.request.content.data || {}) as NotificationNavData;
          const suppressMessageBanner = shouldSuppressMessageBanner(data);
          const isCall = data?.type === 'incoming_call';
          return {
            shouldShowAlert: !suppressMessageBanner,
            shouldPlaySound: !suppressMessageBanner || isCall,
            shouldSetBadge: true,
            shouldShowBanner: !suppressMessageBanner,
            shouldShowList: !suppressMessageBanner,
            priority: isCall
              ? Notifications!.AndroidNotificationPriority?.MAX
              : Notifications!.AndroidNotificationPriority?.HIGH,
          };
        },
      });
    } catch {
      Notifications = null;
    }
  }
  return Notifications;
}

/** Suppress duplicate message banners when that chat is already open in foreground. */
function shouldSuppressMessageBanner(data: NotificationNavData): boolean {
  if (data?.type === 'incoming_call') return false;
  if (!data?.conversationId) return false;
  if (AppState.currentState !== 'active') return false;
  try {
    // Lazy require to avoid circular deps at module load.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useMessagingStore } = require('../store/messagingStore');
    const current = useMessagingStore.getState().currentConversation;
    return !!current && String(current.id) === String(data.conversationId);
  } catch {
    return false;
  }
}

async function ensureAndroidChannels(
  NotificationsApi: NonNullable<typeof Notifications>
) {
  if (Platform.OS !== 'android') return;

  await NotificationsApi.setNotificationChannelAsync('messages', {
    name: 'Messages',
    importance: NotificationsApi.AndroidImportance.HIGH,
    sound: 'default',
    vibrationPattern: [0, 250, 150, 250],
    bypassDnd: false,
  });

  // Keep "default" for older payloads / Expo fallback.
  await NotificationsApi.setNotificationChannelAsync('default', {
    name: 'Messages',
    importance: NotificationsApi.AndroidImportance.HIGH,
    sound: 'default',
    vibrationPattern: [0, 250, 150, 250],
  });

  await NotificationsApi.setNotificationChannelAsync('calls', {
    name: 'Calls',
    importance: NotificationsApi.AndroidImportance.MAX,
    sound: 'default',
    vibrationPattern: [0, 500, 200, 500, 200, 500],
    bypassDnd: true,
    lockscreenVisibility: NotificationsApi.AndroidNotificationVisibility?.PUBLIC,
  });

  // Interactive category — tapping notification opens the app (Accept/Decline via in-app UI).
  try {
    if (NotificationsApi.setNotificationCategoryAsync) {
      await NotificationsApi.setNotificationCategoryAsync('incoming_call', [
        {
          identifier: 'open_call',
          buttonTitle: 'Open',
          options: { opensAppToForeground: true },
        },
      ]);
    }
  } catch {
    /* categories optional */
  }

  const notifee = getNotifee();
  if (notifee) {
    try {
      const importance = notifee.AndroidImportance?.HIGH ?? 4;
      await notifee.createChannel({
        id: 'calls',
        name: 'Calls',
        importance,
        sound: 'default',
        vibration: true,
        bypassDnd: true,
      });
      await notifee.createChannel({
        id: 'messages',
        name: 'Messages',
        importance,
        sound: 'default',
      });
    } catch {
      /* channel create optional */
    }
  }
}

/**
 * Android full-screen / heads-up incoming call via notifee when JS is alive.
 * Residual when fully killed: Expo tray notification (MAX channel) — tap opens call UI;
 * true ConnectionService/CallKeep VoIP wake is still required for WhatsApp parity.
 */
export async function displayIncomingCallFullScreen(data: NotificationNavData): Promise<void> {
  if (Platform.OS !== 'android' || !data.callId) return;
  const notifee = getNotifee();
  if (!notifee) return;

  const caller = data.callerName || 'DailyChat';
  const isVideo = String(data.callType || '').toLowerCase() === 'video';
  const title = isVideo ? 'Incoming video call' : 'Incoming voice call';

  try {
    // Android 14+: user must allow full-screen intents for auto-open over lock screen.
    try {
      const settings = await notifee.getNotificationSettings?.();
      const canFs = settings?.android?.canUseFullScreenIntent;
      if (canFs === false && typeof notifee.openFullScreenIntentSettings === 'function') {
        // Do not block display — open settings only once per session from register path.
      }
    } catch {
      /* optional */
    }

    const importance =
      notifee.AndroidImportance?.HIGH ?? 4; /* AndroidImportance.HIGH */
    const category = notifee.AndroidCategory?.CALL ?? 'call';
    await notifee.displayNotification({
      id: `call-${data.callId}`,
      title,
      body: caller,
      data: {
        type: 'incoming_call',
        callId: String(data.callId),
        callerName: caller,
        callType: String(data.callType || 'Voice'),
      },
      android: {
        channelId: 'calls',
        importance,
        category,
        visibility: notifee.AndroidVisibility?.PUBLIC ?? 1,
        pressAction: { id: 'default', launchActivity: 'default' },
        fullScreenAction: { id: 'default', launchActivity: 'default' },
        actions: [
          {
            title: 'Decline',
            pressAction: { id: 'decline' },
          },
          {
            title: 'Accept',
            pressAction: { id: 'accept', launchActivity: 'default' },
          },
        ],
        ongoing: true,
        autoCancel: false,
        loopSound: true,
        vibrationPattern: [0, 500, 200, 500, 200, 500],
        lightUpScreen: true,
        asForegroundService: false,
      },
    });
  } catch (e) {
    console.warn('[notifee] displayIncomingCallFullScreen skipped:', e);
  }
}

export async function cancelIncomingCallNotification(callId?: string): Promise<void> {
  const notifee = getNotifee();
  if (!notifee) return;
  try {
    if (callId) await notifee.cancelNotification(`call-${callId}`);
    else await notifee.cancelAllNotifications();
  } catch {
    /* ignore */
  }
}

export async function registerForPushNotificationsAsync(): Promise<string | null> {
  if (isExpoGo) {
    pushErrorLog('register_skipped', { reason: 'expo_go' });
    return null;
  }

  const NotificationsApi = getNotifications();
  if (!NotificationsApi) {
    pushErrorLog('register_skipped', { reason: 'expo_notifications_unavailable' });
    return null;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Device = require('expo-device');
    if (!Device.isDevice) {
      pushProcessLog('register_skipped', { reason: 'simulator' });
      return null;
    }

    const { status: existing } = await NotificationsApi.getPermissionsAsync();
    let finalStatus = existing;
    if (existing !== 'granted') {
      const { status } = await NotificationsApi.requestPermissionsAsync();
      finalStatus = status;
    }
    if (finalStatus !== 'granted') {
      pushErrorLog('permission_denied', { status: finalStatus });
      return null;
    }

    await ensureAndroidChannels(NotificationsApi);

    // Prompt Android 14+ full-screen intent permission (required for auto-open over lock screen).
    try {
      const notifee = getNotifee();
      if (notifee?.getNotificationSettings) {
        const settings = await notifee.getNotificationSettings();
        if (settings?.android?.canUseFullScreenIntent === false) {
          await notifee.openFullScreenIntentSettings?.();
        }
      }
    } catch {
      /* optional */
    }

    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId ??
      Constants.easConfig?.projectId;

    let token: string | null = null;
    try {
      token = (
        await NotificationsApi.getExpoPushTokenAsync(
          projectId ? { projectId } : undefined
        )
      ).data;
    } catch (e: any) {
      const message = e?.message || String(e);
      const firebaseNotInit =
        /FirebaseApp is not initialized/i.test(message) ||
        /google-services/i.test(message) ||
        /fcm-credentials/i.test(message);
      // Avoid LogBox spam for the known “old native binary / wrong package” case.
      // The fix is installing a build that includes google-services.json for this app id.
      if (firebaseNotInit) {
        pushProcessLog('expo_token_needs_native_rebuild', {
          platform: Platform.OS,
          hasProjectId: !!projectId,
          hint:
            'Install the latest EAS development APK (package com.quickchat.app) that includes google-services.json.',
          message: message.slice(0, 240),
        });
      } else {
        pushErrorLog('expo_token_failed', {
          message,
          platform: Platform.OS,
          hasProjectId: !!projectId,
        });
      }
      return null;
    }

    if (!token) {
      pushErrorLog('expo_token_empty', { hasProjectId: !!projectId });
      return null;
    }

    const clientDeviceId = await getLocalDeviceId();
    try {
      if (clientDeviceId) {
        try {
          await apiService.registerDevicePushToken(token, clientDeviceId);
        } catch {
          // Per-device endpoint needs E2E keys registered first; fall back to
          // the legacy user-level token so pushes still land.
          await apiService.registerDeviceToken(token, clientDeviceId);
        }
      } else {
        await apiService.registerDeviceToken(token);
      }
      pushProcessLog('token_registered', {
        hasDeviceId: !!clientDeviceId,
        tokenSuffix: token.slice(-6),
      });
    } catch (e: any) {
      pushErrorLog('token_upload_failed', { message: e?.message || String(e) });
      return null;
    }

    return token;
  } catch (e: any) {
    pushErrorLog('register_failed', { message: e?.message || String(e) });
    return null;
  }
}

/**
 * Registration can lose a race with E2E device-key setup on first login, and a
 * token can be rotated by the OS. Retry with backoff and again on foreground.
 */
export function startPushRegistrationLoop(): () => void {
  let cancelled = false;
  let attempt = 0;

  const tryRegister = async () => {
    if (cancelled) return;
    const token = await registerForPushNotificationsAsync();
    if (token || cancelled) return;
    attempt += 1;
    if (attempt > 4) {
      pushErrorLog('registration_gave_up', { attempts: attempt });
      return;
    }
    const delay = 3000 * 2 ** (attempt - 1);
    pushProcessLog('registration_retry', { attempt, delayMs: delay });
    setTimeout(() => void tryRegister(), delay);
  };

  void tryRegister();

  const sub = AppState.addEventListener('change', (next) => {
    if (next === 'active') {
      attempt = 0;
      void registerForPushNotificationsAsync();
    }
  });

  return () => {
    cancelled = true;
    sub.remove();
  };
}

function parseNavData(raw: Record<string, unknown> | undefined | null): NotificationNavData {
  if (!raw) return {};
  return {
    type: raw.type != null ? String(raw.type) : undefined,
    callId: raw.callId != null ? String(raw.callId) : undefined,
    conversationId: raw.conversationId != null ? String(raw.conversationId) : undefined,
    messageId: raw.messageId != null ? String(raw.messageId) : undefined,
    senderName: raw.senderName != null ? String(raw.senderName) : undefined,
    callerName: raw.callerName != null ? String(raw.callerName) : undefined,
    callType: raw.callType != null ? String(raw.callType) : undefined,
  };
}

export function subscribeNotificationResponse(
  handler: (data: NotificationNavData) => void
) {
  const NotificationsApi = getNotifications();
  const cleanups: Array<() => void> = [];

  if (NotificationsApi) {
    const sub = NotificationsApi.addNotificationResponseReceivedListener((response) => {
      const data = parseNavData(
        (response.notification.request.content.data || {}) as Record<string, unknown>
      );
      handler(data);
    });
    cleanups.push(() => sub.remove());
  }

  const notifee = getNotifee();
  if (notifee) {
    try {
      const unsub = notifee.onForegroundEvent(({ type, detail }: any) => {
        try {
          const EventType = notifee.EventType;
          const press = EventType?.PRESS ?? 1;
          const actionPress = EventType?.ACTION_PRESS ?? 2;
          const delivered = EventType?.DELIVERED ?? 3;

          const data = parseNavData(
            (detail?.notification?.data || {}) as Record<string, unknown>
          );

          // Declining must never route into the call UI.
          if (type === actionPress && detail?.pressAction?.id === 'decline') {
            void cancelIncomingCallNotification(data.callId);
            if (data.callId) {
              // eslint-disable-next-line @typescript-eslint/no-require-imports
              const { apiService } = require('./api');
              apiService.rejectCall(String(data.callId)).catch(() => {});
            }
            return;
          }

          if (type === press || type === actionPress || type === delivered) {
            if (data.type === 'incoming_call' || data.callId) handler(data);
          }
        } catch {
          /* ignore event parse errors */
        }
      });
      cleanups.push(() => {
        try {
          unsub();
        } catch {
          /* ignore */
        }
      });
    } catch {
      /* ignore */
    }
  }

  return () => cleanups.forEach((c) => c());
}

/** Foreground / background (JS alive) push delivery — open Incoming UI without requiring a tap. */
export function subscribeNotificationReceived(
  handler: (data: NotificationNavData) => void
) {
  const NotificationsApi = getNotifications();
  if (!NotificationsApi?.addNotificationReceivedListener) {
    return () => {};
  }
  const sub = NotificationsApi.addNotificationReceivedListener((notification) => {
    const data = parseNavData(
      (notification.request.content.data || {}) as Record<string, unknown>
    );
    handler(data);
  });
  return () => sub.remove();
}

/**
 * Cold-start: notification that launched the app (tap while killed/background).
 * Residual: fully killed with no interaction still needs ConnectionService / CallKeep.
 */
export async function getInitialNotificationData(): Promise<NotificationNavData | null> {
  const NotificationsApi = getNotifications();
  if (NotificationsApi) {
    try {
      const getLast =
        NotificationsApi.getLastNotificationResponseAsync ||
        NotificationsApi.getLastNotificationResponse;
      if (getLast) {
        const response = await Promise.resolve(getLast.call(NotificationsApi));
        if (response?.notification) {
          return parseNavData(
            (response.notification.request.content.data || {}) as Record<string, unknown>
          );
        }
      }
    } catch {
      /* fall through to notifee */
    }
  }

  const notifee = getNotifee();
  if (notifee) {
    try {
      const initial = await notifee.getInitialNotification();
      if (initial?.notification?.data) {
        return parseNavData(initial.notification.data as Record<string, unknown>);
      }
    } catch {
      /* ignore */
    }
  }

  return null;
}
