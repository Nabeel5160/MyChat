import * as signalR from '@microsoft/signalr';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Prefer mobile/.env. Staging/prod: https://…/hubs/chat or wss://… (SignalR + access_token)
const HUB_URL = process.env.EXPO_PUBLIC_WS_URL || 'http://localhost:5080/hubs/chat';

type MessageHandler = (message: any) => void;
type StatusHandler = (payload: { messageId: string; status: string }) => void;
type TypingHandler = (event: { conversationId?: string; userId: string; userName?: string }) => void;
type StopTypingHandler = (event: { conversationId?: string; userId: string }) => void;
type RecordingVoiceHandler = (event: { conversationId?: string; userId: string }) => void;
type PresenceHandler = (event: { userId: string; lastSeenAt?: string }) => void;
type CallHandler = (call: any) => void;
type SdpHandler = (payload: { callId: string; sdp: string; fromUserId?: string }) => void;
type IceHandler = (payload: {
  callId: string;
  candidate: string;
  sdpMid?: string;
  sdpMLineIndex?: number;
  fromUserId?: string;
}) => void;

class SignalRService {
  private connection: signalR.HubConnection | null = null;
  private connecting: Promise<void> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  private messageListeners: MessageHandler[] = [];
  private deletedListeners: MessageHandler[] = [];
  private deliveredListeners: StatusHandler[] = [];
  private readListeners: StatusHandler[] = [];
  private typingListeners: TypingHandler[] = [];
  private stoppedTypingListeners: StopTypingHandler[] = [];
  private recordingVoiceListeners: RecordingVoiceHandler[] = [];
  private stoppedRecordingVoiceListeners: RecordingVoiceHandler[] = [];
  private onlineListeners: PresenceHandler[] = [];
  private offlineListeners: PresenceHandler[] = [];
  private callIncomingListeners: CallHandler[] = [];
  private callAcceptedListeners: CallHandler[] = [];
  private callRejectedListeners: CallHandler[] = [];
  private callCancelledListeners: CallHandler[] = [];
  private callEndedListeners: CallHandler[] = [];
  private callReadyListeners: Array<(payload: { callId: string; fromUserId?: string }) => void> = [];
  private offerListeners: SdpHandler[] = [];
  private answerListeners: SdpHandler[] = [];
  private iceListeners: IceHandler[] = [];
  private groupMembershipListeners: Array<(payload: any) => void> = [];
  private reconnectedListeners: Array<() => void> = [];

  async connect(): Promise<void> {
    if (this.connection?.state === signalR.HubConnectionState.Connected) return;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      const token = await AsyncStorage.getItem('authToken');
      if (!token) return;

      // Always dispose any prior hub before building a new one — avoids duplicate
      // ReceiveOffer / CallAccepted delivery from orphaned connections.
      if (this.connection) {
        try {
          await this.connection.stop();
        } catch {
          /* ignore */
        }
        this.connection = null;
      }

      this.connection = new signalR.HubConnectionBuilder()
        .withUrl(HUB_URL, {
          accessTokenFactory: async () =>
            (await AsyncStorage.getItem('authToken')) || '',
          transport: signalR.HttpTransportType.WebSockets | signalR.HttpTransportType.LongPolling,
        })
        .withAutomaticReconnect([0, 2000, 5000, 10000])
        .configureLogging(signalR.LogLevel.Warning)
        .build();

      this.connection.on('ReceiveMessage', (message) => {
        try {
          const id = message?.id || message?.Id;
          const conv = message?.conversationId || message?.ConversationId;
          const enc = !!(message?.isEncrypted ?? message?.IsEncrypted);
          console.log(
            `[E2E-PROCESS] signalr_receive id=${id} conv=${conv} isEncrypted=${enc}`
          );
        } catch {
          /* ignore */
        }
        this.messageListeners.forEach((cb) => cb(message));
      });
      this.connection.on('MessageDeleted', (message) => {
        this.deletedListeners.forEach((cb) => cb(message));
      });
      this.connection.on('MessageDelivered', (payload) => {
        const normalized =
          typeof payload === 'string'
            ? { messageId: payload, status: 'Delivered' }
            : { messageId: payload.messageId || payload.MessageId, status: 'Delivered' };
        this.deliveredListeners.forEach((cb) => cb(normalized));
      });
      this.connection.on('MessageRead', (payload) => {
        const normalized =
          typeof payload === 'string'
            ? { messageId: payload, status: 'Read' }
            : { messageId: payload.messageId || payload.MessageId, status: 'Read' };
        this.readListeners.forEach((cb) => cb(normalized));
      });
      this.connection.on('UserTyping', (event) => {
        this.typingListeners.forEach((cb) => cb(event));
      });
      this.connection.on('UserStoppedTyping', (event) => {
        const normalized = typeof event === 'string' ? { userId: event } : event;
        this.stoppedTypingListeners.forEach((cb) => cb(normalized));
      });
      this.connection.on('UserRecordingVoice', (event) => {
        this.recordingVoiceListeners.forEach((cb) => cb(event));
      });
      this.connection.on('UserStoppedRecordingVoice', (event) => {
        const normalized =
          typeof event === 'string' ? { userId: event } : event;
        this.stoppedRecordingVoiceListeners.forEach((cb) => cb(normalized));
      });
      this.connection.on('UserOnline', (event) => {
        this.onlineListeners.forEach((cb) => cb({ userId: String(event.userId || event.UserId) }));
      });
      this.connection.on('UserOffline', (event) => {
        this.offlineListeners.forEach((cb) =>
          cb({
            userId: String(event.userId || event.UserId),
            lastSeenAt: event.lastSeenAt || event.LastSeenAt,
          })
        );
      });

      const wireCall = (event: string, listeners: CallHandler[]) => {
        this.connection!.on(event, (payload) => listeners.forEach((cb) => cb(payload)));
      };
      wireCall('CallIncoming', this.callIncomingListeners);
      wireCall('CallAccepted', this.callAcceptedListeners);
      wireCall('CallRejected', this.callRejectedListeners);
      wireCall('CallCancelled', this.callCancelledListeners);
      wireCall('CallEnded', this.callEndedListeners);

      this.connection.on('CallReady', (payload) => {
        const normalized = {
          callId: String(payload?.callId || payload?.CallId || ''),
          fromUserId: payload?.fromUserId || payload?.FromUserId,
        };
        this.callReadyListeners.forEach((cb) => cb(normalized));
      });

      this.connection.on('ReceiveOffer', (payload) => {
        this.offerListeners.forEach((cb) =>
          cb({
            callId: String(payload.callId || payload.CallId),
            sdp: payload.sdp || payload.Sdp,
            fromUserId: payload.fromUserId || payload.FromUserId,
          })
        );
      });
      this.connection.on('ReceiveAnswer', (payload) => {
        this.answerListeners.forEach((cb) =>
          cb({
            callId: String(payload.callId || payload.CallId),
            sdp: payload.sdp || payload.Sdp,
            fromUserId: payload.fromUserId || payload.FromUserId,
          })
        );
      });
      this.connection.on('ReceiveIceCandidate', (payload) => {
        this.iceListeners.forEach((cb) =>
          cb({
            callId: String(payload.callId || payload.CallId),
            candidate: payload.candidate || payload.Candidate,
            sdpMid: payload.sdpMid ?? payload.SdpMid,
            sdpMLineIndex: payload.sdpMLineIndex ?? payload.SdpMLineIndex,
            fromUserId: payload.fromUserId || payload.FromUserId,
          })
        );
      });

      this.connection.on('GroupMembershipChanged', (payload) => {
        this.groupMembershipListeners.forEach((cb) => cb(payload));
      });

      this.connection.onreconnected(() => {
        this.startHeartbeat();
        this.reconnectedListeners.forEach((cb) => {
          try {
            cb();
          } catch {
            /* one bad listener must not block the others */
          }
        });
      });
      try {
        await this.connection.start();
        this.startHeartbeat();
      } catch (err) {
        try {
          await this.connection.stop();
        } catch { /* ignore */ }
        this.connection = null;
        throw err;
      }
    })().finally(() => {
      this.connecting = null;
    });

    return this.connecting;
  }

  private startHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.connection?.state === signalR.HubConnectionState.Connected) {
        this.connection.invoke('Heartbeat').catch(() => {});
      }
    }, 30000);
  }

  async disconnect(): Promise<void> {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    if (this.connection) {
      await this.connection.stop();
      this.connection = null;
    }
  }

  async joinConversation(conversationId: string): Promise<void> {
    await this.connect();
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('JoinConversation', conversationId);
    }
  }

  async leaveConversation(conversationId: string): Promise<void> {
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('LeaveConversation', conversationId);
    }
  }

  async notifyTyping(conversationId: string, userId: string, userName?: string): Promise<void> {
    if (!conversationId) return;
    await this.connect();
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('UserTyping', conversationId, userId, userName || '');
    }
  }

  async notifyStoppedTyping(conversationId: string, userId: string): Promise<void> {
    if (!conversationId) return;
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('UserStoppedTyping', conversationId, userId);
    }
  }

  async notifyRecordingVoice(conversationId: string, userId: string): Promise<void> {
    if (!conversationId) return;
    await this.connect();
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('UserRecordingVoice', conversationId, userId);
    }
  }

  async notifyStoppedRecordingVoice(conversationId: string, userId: string): Promise<void> {
    if (!conversationId) return;
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('UserStoppedRecordingVoice', conversationId, userId);
    }
  }

  async markDelivered(messageId: string): Promise<void> {
    await this.connect();
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('MarkMessageDelivered', messageId);
    }
  }

  async markRead(messageId: string): Promise<void> {
    await this.connect();
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('MarkMessageRead', messageId);
    }
  }

  onMessage(cb: MessageHandler) {
    this.messageListeners.push(cb);
    return () => {
      this.messageListeners = this.messageListeners.filter((x) => x !== cb);
    };
  }

  onMessageDeleted(cb: MessageHandler) {
    this.deletedListeners.push(cb);
    return () => {
      this.deletedListeners = this.deletedListeners.filter((x) => x !== cb);
    };
  }

  onMessageDelivered(cb: StatusHandler) {
    this.deliveredListeners.push(cb);
    return () => {
      this.deliveredListeners = this.deliveredListeners.filter((x) => x !== cb);
    };
  }

  onMessageRead(cb: StatusHandler) {
    this.readListeners.push(cb);
    return () => {
      this.readListeners = this.readListeners.filter((x) => x !== cb);
    };
  }

  onUserTyping(cb: TypingHandler) {
    this.typingListeners.push(cb);
    return () => {
      this.typingListeners = this.typingListeners.filter((x) => x !== cb);
    };
  }

  onUserStoppedTyping(cb: StopTypingHandler) {
    this.stoppedTypingListeners.push(cb);
    return () => {
      this.stoppedTypingListeners = this.stoppedTypingListeners.filter((x) => x !== cb);
    };
  }

  onUserRecordingVoice(cb: RecordingVoiceHandler) {
    this.recordingVoiceListeners.push(cb);
    return () => {
      this.recordingVoiceListeners = this.recordingVoiceListeners.filter((x) => x !== cb);
    };
  }

  onUserStoppedRecordingVoice(cb: RecordingVoiceHandler) {
    this.stoppedRecordingVoiceListeners.push(cb);
    return () => {
      this.stoppedRecordingVoiceListeners = this.stoppedRecordingVoiceListeners.filter(
        (x) => x !== cb
      );
    };
  }

  onUserOnline(cb: PresenceHandler) {
    this.onlineListeners.push(cb);
    return () => {
      this.onlineListeners = this.onlineListeners.filter((x) => x !== cb);
    };
  }

  onUserOffline(cb: PresenceHandler) {
    this.offlineListeners.push(cb);
    return () => {
      this.offlineListeners = this.offlineListeners.filter((x) => x !== cb);
    };
  }

  onGroupMembershipChanged(cb: (payload: any) => void) {
    this.groupMembershipListeners.push(cb);
    return () => {
      this.groupMembershipListeners = this.groupMembershipListeners.filter((x) => x !== cb);
    };
  }

  async callAccept(callId: string) {
    await this.connect();
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('CallAccept', callId);
    }
  }

  async callReject(callId: string) {
    await this.connect();
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('CallReject', callId);
    }
  }

  async callCancel(callId: string) {
    await this.connect();
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('CallCancel', callId);
    }
  }

  async callEnd(callId: string) {
    await this.connect();
    if (this.connection?.state === signalR.HubConnectionState.Connected) {
      await this.connection.invoke('CallEnd', callId);
    }
  }

  /**
   * Call signaling must never fail silently — a dropped offer/answer/ICE strands
   * the peer in "connecting" forever with no way to recover. Retries across a
   * reconnect window, then throws so the caller can surface or re-queue it.
   */
  private async invokeSignaling(
    method: string,
    args: unknown[],
    attempts = 5,
    baseDelayMs = 400
  ): Promise<void> {
    let lastError = 'unknown';
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        await this.connect();
        if (this.connection?.state === signalR.HubConnectionState.Connected) {
          await this.connection.invoke(method, ...args);
          return;
        }
        lastError = `hub not connected (state=${this.connection?.state ?? 'null'})`;
      } catch (e: any) {
        lastError = e?.message || String(e);
      }
      if (attempt < attempts - 1) {
        await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** attempt));
      }
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { callErrorLog } = require('../crypto/callProcessLog');
      callErrorLog('signaling_send_failed', { method, attempts, message: lastError });
    } catch {
      /* diagnostics optional */
    }
    throw new Error(`Signaling ${method} failed: ${lastError}`);
  }

  async sendCallReady(callId: string) {
    await this.invokeSignaling('CallReady', [callId]);
  }

  async sendOffer(callId: string, sdp: string) {
    await this.invokeSignaling('SendOffer', [callId, sdp]);
  }

  async sendAnswer(callId: string, sdp: string) {
    await this.invokeSignaling('SendAnswer', [callId, sdp]);
  }

  async sendIceCandidate(
    callId: string,
    candidate: string,
    sdpMid?: string | null,
    sdpMLineIndex?: number | null
  ) {
    // Candidates trickle continuously; fail fast rather than piling up backoff.
    await this.invokeSignaling(
      'SendIceCandidate',
      [callId, candidate, sdpMid ?? null, sdpMLineIndex ?? null],
      3,
      250
    );
  }

  /** True when the hub is live — used to gate call setup before creating an offer. */
  isConnected(): boolean {
    return this.connection?.state === signalR.HubConnectionState.Connected;
  }

  /** Fires whenever the hub reconnects, so in-flight calls can re-signal. */
  onReconnected(cb: () => void) {
    this.reconnectedListeners.push(cb);
    return () => {
      this.reconnectedListeners = this.reconnectedListeners.filter((x) => x !== cb);
    };
  }

  onCallIncoming(cb: CallHandler) {
    this.callIncomingListeners.push(cb);
    return () => {
      this.callIncomingListeners = this.callIncomingListeners.filter((x) => x !== cb);
    };
  }
  onCallAccepted(cb: CallHandler) {
    this.callAcceptedListeners.push(cb);
    return () => {
      this.callAcceptedListeners = this.callAcceptedListeners.filter((x) => x !== cb);
    };
  }
  onCallRejected(cb: CallHandler) {
    this.callRejectedListeners.push(cb);
    return () => {
      this.callRejectedListeners = this.callRejectedListeners.filter((x) => x !== cb);
    };
  }
  onCallCancelled(cb: CallHandler) {
    this.callCancelledListeners.push(cb);
    return () => {
      this.callCancelledListeners = this.callCancelledListeners.filter((x) => x !== cb);
    };
  }
  onCallEnded(cb: CallHandler) {
    this.callEndedListeners.push(cb);
    return () => {
      this.callEndedListeners = this.callEndedListeners.filter((x) => x !== cb);
    };
  }
  onCallReady(cb: (payload: { callId: string; fromUserId?: string }) => void) {
    this.callReadyListeners.push(cb);
    return () => {
      this.callReadyListeners = this.callReadyListeners.filter((x) => x !== cb);
    };
  }
  onReceiveOffer(cb: SdpHandler) {
    this.offerListeners.push(cb);
    return () => {
      this.offerListeners = this.offerListeners.filter((x) => x !== cb);
    };
  }
  onReceiveAnswer(cb: SdpHandler) {
    this.answerListeners.push(cb);
    return () => {
      this.answerListeners = this.answerListeners.filter((x) => x !== cb);
    };
  }
  onReceiveIceCandidate(cb: IceHandler) {
    this.iceListeners.push(cb);
    return () => {
      this.iceListeners = this.iceListeners.filter((x) => x !== cb);
    };
  }
}

export const wsService = new SignalRService();
