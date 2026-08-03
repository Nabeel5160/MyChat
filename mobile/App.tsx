import React, { Component, useEffect, useRef, useState } from 'react';
import { NavigationContainer, NavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { LogBox, ScrollView, Text, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { useFonts, PlusJakartaSans_400Regular, PlusJakartaSans_500Medium, PlusJakartaSans_600SemiBold, PlusJakartaSans_700Bold } from '@expo-google-fonts/plus-jakarta-sans';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';

import { useAuthStore } from './src/store/authStore';
import { useMessagingStore, conversationDisplayName } from './src/store/messagingStore';
import { useCallStore } from './src/store/callStore';
import { wsService } from './src/services/websocket';
import { isExpoGo } from './src/services/expoGo';
import LoginScreen from './src/screens/LoginScreen';
import ChatListScreen from './src/screens/ChatListScreen';
import ChatScreen from './src/screens/ChatScreen';
import SearchScreen from './src/screens/SearchScreen';
import ProfileScreen from './src/screens/ProfileScreen';
import CreateGroupScreen from './src/screens/CreateGroupScreen';
import CallHistoryScreen from './src/screens/CallHistoryScreen';
import IncomingCallScreen from './src/screens/IncomingCallScreen';
import ActiveCallScreen from './src/screens/ActiveCallScreen';
import SafetyNumberScreen from './src/screens/SafetyNumberScreen';
import DevicesScreen from './src/screens/DevicesScreen';
import StatusScreen from './src/screens/StatusScreen';
import ContactInfoScreen from './src/screens/ContactInfoScreen';
import GroupInfoScreen from './src/screens/GroupInfoScreen';
import { apiService } from './src/services/api';
import { markGroupSenderKeyRotation, startDiagnosticsSync } from './src/crypto';
import { callProcessLog } from './src/crypto/callProcessLog';
import { isWebRtcAvailable } from './src/services/webrtc';
import { FloatingTabBar } from './src/components/FloatingTabBar';
import { BootLoader } from './src/components/BootLoader';
import { navigationTheme } from './src/theme/navigationTheme';
import { colors } from './src/theme/tokens';
import { APP_NAME } from './src/theme/branding';

SplashScreen.preventAutoHideAsync().catch(() => {});

// Expo / SignalR noise — real call failures surface in-call banner + [CALL-ERROR] logs.
// Expected E2E locked bubbles must not raise LogBox toasts on chat open.
LogBox.ignoreLogs([
  'Expo AV has been deprecated',
  'expo-av',
  'Failed to complete negotiation with the server',
  'Failed to start the connection',
  'Error: Failed to start the connection',
  'WebSocket failed to connect',
  'Invocation canceled due to the underlying connection being closed',
  '[E2E-ERROR] decrypt_locked',
  'decrypt_locked',
  'decrypt_locked_other_device',
  '[E2E-PROCESS] decrypt_locked',
]);

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

class ErrorBoundary extends Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <SafeAreaProvider>
          <ScrollView contentContainerStyle={styles.errorBox}>
            <Text style={styles.errorTitle}>{APP_NAME} crash (copy this)</Text>
            <Text style={styles.errorMsg}>{this.state.error.message}</Text>
            <Text style={styles.errorStack}>{String(this.state.error.stack || '')}</Text>
          </ScrollView>
        </SafeAreaProvider>
      );
    }
    return this.props.children;
  }
}

const ChatTabs = () => {
  return (
    <Tab.Navigator
      tabBar={(props) => <FloatingTabBar {...props} />}
      screenOptions={{
        headerShown: true,
        headerStyle: { backgroundColor: colors.surface },
        headerTitleStyle: {
          fontFamily: 'PlusJakartaSans_700Bold',
          color: colors.text,
          fontSize: 20,
        },
        headerShadowVisible: false,
      }}
    >
      <Tab.Screen name="ChatList" component={ChatListScreen} options={{ title: 'Chats' }} />
      <Tab.Screen name="Status" component={StatusScreen} options={{ title: 'Status' }} />
      <Tab.Screen name="Calls" component={CallHistoryScreen} options={{ title: 'Calls' }} />
      <Tab.Screen name="Profile" component={ProfileScreen} options={{ title: 'Settings' }} />
    </Tab.Navigator>
  );
};

/**
 * Splash floor exists only so the brand animation isn't a flicker in dev.
 * In release the app should appear as soon as it is genuinely ready.
 */
const MIN_BOOT_MS = __DEV__ ? 600 : 0;

const App = () => {
  const token = useAuthStore((s) => s.token);
  const restoreToken = useAuthStore((s) => s.restoreToken);
  const phase = useCallStore((s) => s.phase);
  const bindSignaling = useCallStore((s) => s.bindSignaling);
  const handleIncoming = useCallStore((s) => s.handleIncoming);
  const [initializing, setInitializing] = useState(true);
  const [minBootElapsed, setMinBootElapsed] = useState(MIN_BOOT_MS === 0);
  const bootStartedAt = useRef(Date.now());
  const stopPushRegistration = useRef<(() => void) | null>(null);
  const navRef = useRef<NavigationContainerRef<any>>(null);

  const [fontsLoaded] = useFonts({
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
  });

  useEffect(() => {
    if (MIN_BOOT_MS === 0) return;
    const remaining = Math.max(0, MIN_BOOT_MS - (Date.now() - bootStartedAt.current));
    const t = setTimeout(() => setMinBootElapsed(true), remaining);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const bootstrap = async () => {
      try {
        await restoreToken();
        const authToken = useAuthStore.getState().token;
        if (authToken) {
          // Not awaited: the hub connecting is not a precondition for first paint.
          wsService.connect().catch(() => {
            /* offline is fine at startup */
          });
          if (!isExpoGo()) {
            try {
              // eslint-disable-next-line @typescript-eslint/no-require-imports
              const { startPushRegistrationLoop } = require('./src/services/notifications');
              stopPushRegistration.current = startPushRegistrationLoop();
            } catch {
              /* push optional */
            }
          }
        }
      } catch (e) {
        console.warn('Bootstrap failed', e);
      } finally {
        setInitializing(false);
      }
    };
    bootstrap();
    return () => {
      stopPushRegistration.current?.();
      stopPushRegistration.current = null;
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    startDiagnosticsSync();
    const unbind = bindSignaling();
    // One-shot boot diagnostics for calling (dev-client)
    (async () => {
      try {
        const webrtcOk = isWebRtcAvailable();
        let hasTurn = false;
        try {
          const ice = await apiService.getIceServers();
          hasTurn = !!ice.data?.hasTurn;
        } catch {
          /* offline */
        }
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { isNotifeeNativeAvailable } = require('./src/services/notifeeOptional');
        callProcessLog('boot_call_diagnostics', {
          webrtcOk,
          hasTurn,
          expoGo: isExpoGo(),
          notifee: isNotifeeNativeAvailable(),
        });
      } catch {
        /* ignore */
      }
    })();
    return unbind;
  }, [token]);

  // Single global ingest point for inbound messages, delivery and read receipts.
  // Screens read from the store instead of subscribing to the hub themselves,
  // so a message is never decrypted or applied twice.
  useEffect(() => {
    if (!token) return;
    let offMessage: (() => void) | undefined;
    let offDelivered: (() => void) | undefined;
    let offRead: (() => void) | undefined;
    let offMembership: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      try {
        await wsService.connect();
        if (cancelled) return;
        offMessage = wsService.onMessage((raw) => {
          const conversationId = String(raw.conversationId || raw.ConversationId || '');
          if (!conversationId) return;
          useMessagingStore.getState().addMessageToConversation(conversationId, {
            id: String(raw.id || raw.Id),
            conversationId,
            senderId: String(raw.senderId || raw.SenderId),
            receiverId:
              raw.receiverId || raw.ReceiverId
                ? String(raw.receiverId || raw.ReceiverId)
                : undefined,
            content: raw.content || raw.Content || '',
            isEncrypted: !!(raw.isEncrypted ?? raw.IsEncrypted),
            senderDeviceId: raw.senderDeviceId || raw.SenderDeviceId,
            status: raw.status || raw.Status || 'Sent',
            createdAt: raw.createdAt || raw.CreatedAt,
            mediaType: raw.mediaType || raw.MediaType,
            mediaUrl: raw.mediaUrl || raw.MediaUrl,
            mimeType: raw.mimeType || raw.MimeType,
            fileName: raw.fileName || raw.FileName,
            durationMs: raw.durationMs || raw.DurationMs,
            replyToMessageId: raw.replyToMessageId || raw.ReplyToMessageId,
            replyTo: raw.replyTo || raw.ReplyTo,
            senderName: raw.senderName || raw.SenderName,
            isDeleted: raw.isDeleted || raw.IsDeleted,
          });
        });
        offDelivered = wsService.onMessageDelivered(({ messageId }) => {
          useMessagingStore.getState().updateMessageStatus(messageId, 'Delivered');
        });
        offRead = wsService.onMessageRead(({ messageId }) => {
          useMessagingStore.getState().updateMessageStatus(messageId, 'Read');
        });
        offMembership = wsService.onGroupMembershipChanged((payload) => {
          const id = String(payload?.conversationId || payload?.ConversationId || '');
          if (!id) return;
          if (payload?.rotateSenderKeys ?? payload?.RotateSenderKeys) {
            markGroupSenderKeyRotation(id);
          }
          useMessagingStore.getState().fetchConversations().catch(() => {});
        });
      } catch {
        /* reconnect later */
      }
    })();
    return () => {
      cancelled = true;
      offMessage?.();
      offDelivered?.();
      offRead?.();
      offMembership?.();
    };
  }, [token]);

  useEffect(() => {
    if (!token || isExpoGo()) return;

    // Residual when fully killed with no notification interaction:
    // true VoIP ConnectionService / CallKeep. Expo high-priority + notifee
    // fullScreenAction cover background / locked with JS-or-tap wake.
    const openIncomingFromPush = async (data: any, source: string) => {
      if (data?.type !== 'incoming_call' || !data.callId) return;
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { displayIncomingCallFullScreen } = require('./src/services/notifications');
        // Heads-up / full-screen tray while we hydrate call state.
        void displayIncomingCallFullScreen(data);

        const res = await apiService.getCall(String(data.callId));
        const raw = res.data?.call || res.data;
        if (!raw) return;
        const status = String(raw.status || raw.Status || '');
        // Harden: only surface Incoming UI while still Ringing.
        if (status && !/^ringing$/i.test(status)) {
          callProcessLog('push_call_not_ringing', {
            callId: data.callId,
            status,
            source,
          });
          return;
        }
        handleIncoming({
          id: String(raw.id || raw.Id || data.callId),
          callerId: String(raw.callerId || raw.CallerId || ''),
          calleeId: String(raw.calleeId || raw.CalleeId || ''),
          conversationId: raw.conversationId
            ? String(raw.conversationId)
            : raw.ConversationId
              ? String(raw.ConversationId)
              : undefined,
          type: (raw.type === 'Video' || raw.Type === 'Video' || data.callType === 'Video'
            ? 'Video'
            : 'Voice') as 'Voice' | 'Video',
          status: status || 'Ringing',
          startedAt: raw.startedAt || raw.StartedAt || new Date().toISOString(),
          peer: raw.peer || raw.Peer,
          caller: raw.caller || raw.Caller,
          callee: raw.callee || raw.Callee,
          direction: raw.direction || raw.Direction,
        });
        callProcessLog('push_incoming_opened', { callId: data.callId, source });
      } catch (e: any) {
        callProcessLog('push_incoming_failed', {
          callId: data.callId,
          source,
          message: e?.message,
        });
      }
    };

    const openChatFromPush = async (data: any) => {
      const conversationId = data?.conversationId ? String(data.conversationId) : '';
      if (!conversationId) return;
      try {
        await useMessagingStore.getState().fetchConversations();
      } catch {
        /* offline ok */
      }
      const store = useMessagingStore.getState();
      const conv =
        store.conversations.find((c) => c.id === conversationId) || {
          id: conversationId,
          updatedAt: new Date().toISOString(),
          title: data?.senderName ? String(data.senderName) : undefined,
        };
      store.setCurrentConversation(conv);

      const tryNavigate = (attempts = 0) => {
        const nav = navRef.current;
        if (nav?.isReady?.()) {
          nav.navigate('Chat', { conversation: conv });
          return;
        }
        if (attempts < 20) setTimeout(() => tryNavigate(attempts + 1), 100);
      };
      tryNavigate();
    };

    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const {
        subscribeNotificationResponse,
        subscribeNotificationReceived,
        getInitialNotificationData,
      } = require('./src/services/notifications');

      const unsubTap = subscribeNotificationResponse(async (data: any) => {
        if (data?.type === 'incoming_call' && data.callId) {
          await openIncomingFromPush(data, 'tap');
          return;
        }
        if (data?.type === 'message' || data?.conversationId) {
          await openChatFromPush(data);
        }
      });

      const unsubReceived = subscribeNotificationReceived(async (data: any) => {
        if (data?.type === 'incoming_call' && data.callId) {
          await openIncomingFromPush(data, 'received');
        }
      });

      // Cold-start from notification tap while app was killed.
      getInitialNotificationData()
        .then((data: any) => {
          if (!data) return;
          if (data.type === 'incoming_call' && data.callId) {
            void openIncomingFromPush(data, 'cold_start');
          } else if (data.type === 'message' || data.conversationId) {
            void openChatFromPush(data);
          }
        })
        .catch(() => {});

      return () => {
        unsubTap();
        unsubReceived();
      };
    } catch {
      return undefined;
    }
  }, [token, handleIncoming]);

  // Dismiss sticky call notification once ringing UI is left.
  useEffect(() => {
    if (isExpoGo()) return;
    if (phase === 'incoming') return;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { cancelIncomingCallNotification } = require('./src/services/notifications');
      const callId = useCallStore.getState().call?.id;
      void cancelIncomingCallNotification(callId);
    } catch {
      /* optional */
    }
  }, [phase]);

  const bootReady = !initializing && fontsLoaded && minBootElapsed;

  // Hide native splash once fonts load so branded BootLoader is visible for the min duration.
  useEffect(() => {
    if (!fontsLoaded) return;
    SplashScreen.hideAsync().catch(() => {});
  }, [fontsLoaded]);

  if (!bootReady) {
    return (
      <SafeAreaProvider>
        <BootLoader />
      </SafeAreaProvider>
    );
  }

  const inCallUi =
    phase === 'incoming' || phase === 'outgoing' || phase === 'connecting' || phase === 'active';

  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        <KeyboardProvider>
          <StatusBar style="dark" />
          <NavigationContainer ref={navRef} theme={navigationTheme}>
            <Stack.Navigator
              screenOptions={{
                headerStyle: { backgroundColor: colors.surface },
                headerTitleStyle: {
                  fontFamily: 'PlusJakartaSans_700Bold',
                  color: colors.text,
                },
                headerTintColor: colors.primary,
                contentStyle: { backgroundColor: colors.canvas },
              }}
            >
              {token ? (
                <>
                  <Stack.Screen
                    name="MainTabs"
                    component={ChatTabs}
                    options={{ headerShown: false }}
                  />
                  <Stack.Screen
                    name="Chat"
                    component={ChatScreen}
                    options={({ route }: any) => ({
                      headerShown: true,
                      title: route.params?.conversation
                        ? conversationDisplayName(
                            route.params.conversation,
                            useAuthStore.getState().user?.id
                          )
                        : route.params?.peer?.fullName || 'Chat',
                    })}
                  />
                  <Stack.Screen
                    name="CreateGroup"
                    component={CreateGroupScreen}
                    options={{ title: 'New group' }}
                  />
                  <Stack.Screen name="Search" component={SearchScreen} options={{ title: 'Search' }} />
                  <Stack.Screen
                    name="ContactInfo"
                    component={ContactInfoScreen}
                    options={{ title: 'Contact info' }}
                  />
                  <Stack.Screen
                    name="GroupInfo"
                    component={GroupInfoScreen}
                    options={{ title: 'Group info' }}
                  />
                  <Stack.Screen
                    name="SafetyNumber"
                    component={SafetyNumberScreen}
                    options={{ title: 'Safety number' }}
                  />
                  <Stack.Screen
                    name="Devices"
                    component={DevicesScreen}
                    options={{ title: 'Linked devices' }}
                  />
                  <Stack.Screen
                    name="IncomingCall"
                    component={IncomingCallScreen}
                    options={{ headerShown: false, presentation: 'fullScreenModal' }}
                  />
                  <Stack.Screen
                    name="ActiveCall"
                    component={ActiveCallScreen}
                    options={{ headerShown: false, presentation: 'fullScreenModal' }}
                  />
                </>
              ) : (
                <Stack.Screen name="Login" component={LoginScreen} options={{ headerShown: false }} />
              )}
            </Stack.Navigator>
          </NavigationContainer>

          {token && inCallUi ? (
            <View style={styles.callOverlay}>
              {phase === 'incoming' ? <IncomingCallScreen /> : <ActiveCallScreen />}
            </View>
          ) : null}
        </KeyboardProvider>
      </SafeAreaProvider>
    </ErrorBoundary>
  );
};

const styles = StyleSheet.create({
  callOverlay: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, zIndex: 100 },
  errorBox: { flexGrow: 1, padding: 24, justifyContent: 'center', backgroundColor: '#111' },
  errorTitle: { color: '#fff', fontSize: 18, fontWeight: '700', marginBottom: 12 },
  errorMsg: { color: '#ff8a80', fontSize: 14, marginBottom: 12 },
  errorStack: { color: '#ccc', fontSize: 11, fontFamily: 'monospace' },
});

export default App;
