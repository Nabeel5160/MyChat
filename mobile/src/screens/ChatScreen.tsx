import React, { useEffect, useState, useRef, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TextInput,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  ActionSheetIOS,
  Platform,
} from 'react-native';
import { useRoute, useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardStickyView } from 'react-native-keyboard-controller';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { Audio } from 'expo-av';
import {
  useMessagingStore,
  Message,
  Conversation,
  User,
  conversationDisplayName,
  conversationPeer,
  prepareEncryptedMediaUpload,
} from '../store/messagingStore';
import { useAuthStore } from '../store/authStore';
import { useCallStore } from '../store/callStore';
import { wsService } from '../services/websocket';
import { apiService, mediaAbsoluteUrl, guessMimeFromFileName } from '../services/api';
import { isWebRtcAvailable, getWebRtcUnavailableReason } from '../services/webrtc';
import { peerHasPublishedKeys, resetSessionWithPeer } from '../crypto';
import { voiceProcessLog, voiceErrorLog } from '../crypto/voiceProcessLog';
import { Icon } from '../components/Icon';
import { PressScale } from '../components/PressScale';
import { FullscreenMediaViewer } from '../components/FullscreenMediaViewer';
import { colors, radii, spacing, typography } from '../theme/tokens';
import { springSnappy } from '../theme/motion';
import { APP_NAME } from '../theme/branding';

function StatusTicks({ status, isOwn }: { status?: string; isOwn: boolean }) {
  if (!isOwn) return null;
  const normalized = (status || 'Sent').toLowerCase();
  const isRead = normalized === 'read';
  const isDelivered = normalized === 'delivered' || isRead;
  // Single = sent, grey double = delivered, blue double = read (WhatsApp-style)
  const color = isRead ? '#34B7F1' : colors.textSecondary;
  if (!isDelivered) return <Text style={[styles.ticks, { color }]}>✓</Text>;
  return <Text style={[styles.ticks, { color }]}>✓✓</Text>;
}

function formatLastSeen(iso?: string) {
  if (!iso) return 'last seen recently';
  const d = new Date(iso);
  return `last seen ${d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
}

const ChatScreen: React.FC = () => {
  const route = useRoute<any>();
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const storeConversation = useMessagingStore((s) => s.currentConversation);
  const startOutgoing = useCallStore((s) => s.startOutgoing);
  const [conversation, setConversation] = useState<Conversation | null>(
    route.params?.conversation || storeConversation
  );
  const peerFromRoute: User | null = route.params?.peer || null;

  const [messageText, setMessageText] = useState('');
  const [peerTyping, setPeerTyping] = useState(false);
  const [peerRecordingVoice, setPeerRecordingVoice] = useState(false);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [recording, setRecording] = useState<Audio.Recording | null>(null);
  const [peerOnline, setPeerOnline] = useState(false);
  const [peerLastSeen, setPeerLastSeen] = useState<string | undefined>();
  const [peerHasKeys, setPeerHasKeys] = useState<boolean | null>(null);
  const [e2eBanner, setE2eBanner] = useState<string | null>(null);
  const [viewerUri, setViewerUri] = useState<string | null>(null);
  const flatListRef = useRef<FlatList>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerTypingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerRecordingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerIsRecordingRef = useRef(false);
  const recordingPresenceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const soundRef = useRef<Audio.Sound | null>(null);
  const pulse = useSharedValue(1);

  const user = useAuthStore((s) => s.user);
  const token = useAuthStore((s) => s.token);
  // Selector subscriptions only — reading the whole store re-rendered the thread
  // on unrelated conversation, contact and presence updates.
  const messages = useMessagingStore((s) => s.messages);
  const isLoading = useMessagingStore((s) => s.messagesLoading);
  const fetchConversationMessages = useMessagingStore((s) => s.fetchConversationMessages);
  const sendMessage = useMessagingStore((s) => s.sendMessage);
  const deleteMessage = useMessagingStore((s) => s.deleteMessage);
  const setCurrentConversation = useMessagingStore((s) => s.setCurrentConversation);
  const upsertMessage = useMessagingStore((s) => s.upsertMessage);

  const isGroup = conversation?.type === 'Group';
  const peer: User | null = conversation
    ? conversationPeer(conversation, user?.id) || null
    : peerFromRoute;
  const otherUser = peer || peerFromRoute;
  const title = conversation
    ? conversationDisplayName(conversation, user?.id)
    : otherUser?.fullName || 'Chat';

  const conversationId = conversation?.id;
  const conversationMessages = conversationId ? messages[conversationId] || [] : [];
  const isE2EChat = conversation?.encryptionMode === 'E2E' || isGroup;
  const waitingForKeys = isE2EChat && !isGroup && peerHasKeys === false;
  const canSend = !!messageText.trim() && !waitingForKeys;

  useEffect(() => {
    let cancelled = false;
    let poll: ReturnType<typeof setInterval> | null = null;

    const checkKeys = async () => {
      if (isGroup || !otherUser?.id) {
        setPeerHasKeys(null);
        setE2eBanner(isGroup ? 'Messages in this group are end-to-end encrypted.' : null);
        return;
      }
      try {
        const has = await peerHasPublishedKeys(otherUser.id);
        if (cancelled) return;
        setPeerHasKeys(has);
        if (conversation?.encryptionMode === 'E2E' && !has) {
          setE2eBanner(`Waiting for encryption keys — ask them to open ${APP_NAME} once.`);
        } else if (conversation?.encryptionMode === 'E2E' && has) {
          setE2eBanner('End-to-end encrypted. Tap the shield to verify.');
        } else if (!has) {
          setE2eBanner(null);
        } else {
          setE2eBanner('This chat will encrypt when both of you have keys.');
        }
        if (has && poll) {
          clearInterval(poll);
          poll = null;
        }
      } catch {
        if (!cancelled) setPeerHasKeys(null);
      }
    };

    checkKeys();
    // Peer may publish keys after opening the app — poll while blocked.
    poll = setInterval(checkKeys, 8000);

    return () => {
      cancelled = true;
      if (poll) clearInterval(poll);
    };
  }, [otherUser?.id, conversation?.encryptionMode, isGroup]);

  useEffect(() => {
    if (recording) {
      pulse.value = withRepeat(withTiming(1.15, { duration: 500 }), -1, true);
    } else {
      pulse.value = withSpring(1, springSnappy);
    }
  }, [recording]);

  const clearRecordingPresence = useCallback(() => {
    if (recordingPresenceTimerRef.current) {
      clearInterval(recordingPresenceTimerRef.current);
      recordingPresenceTimerRef.current = null;
    }
  }, []);

  const startRecordingPresence = useCallback(() => {
    if (!conversationId || !user) return;
    // Stop typing so peer never sees "typing…" while we record.
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    }
    wsService.notifyStoppedTyping(conversationId, user.id).catch(() => {});
    const ping = () => {
      wsService.notifyRecordingVoice(conversationId, user.id).catch(() => {});
    };
    ping();
    clearRecordingPresence();
    // Peer auto-clears after ~3s; refresh while mic is live.
    recordingPresenceTimerRef.current = setInterval(ping, 1500);
    voiceProcessLog('recording_presence_start', { conversationId });
  }, [clearRecordingPresence, conversationId, user]);

  const stopRecordingPresence = useCallback(() => {
    clearRecordingPresence();
    if (conversationId && user) {
      wsService.notifyStoppedRecordingVoice(conversationId, user.id).catch(() => {});
      voiceProcessLog('recording_presence_stop', { conversationId });
    }
  }, [clearRecordingPresence, conversationId, user]);

  useEffect(() => {
    return () => {
      if (soundRef.current) {
        soundRef.current.unloadAsync().catch(() => {});
        soundRef.current = null;
      }
      stopRecordingPresence();
      if (recording) {
        recording.stopAndUnloadAsync().catch(() => {});
      }
    };
  }, []);

  const pulseStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulse.value }],
  }));

  const subtitle = peerRecordingVoice
    ? 'recording voice…'
    : peerTyping
      ? 'typing…'
      : isGroup
        ? `${conversation?.participants?.length || 0} members`
        : peerOnline
          ? otherUser?.status?.trim()
            ? `online · ${otherUser.status.trim()}`
            : 'online'
          : formatLastSeen(peerLastSeen || otherUser?.lastSeenAt);

  const openInfo = useCallback(() => {
    if (isGroup && conversation?.id) {
      navigation.navigate('GroupInfo', {
        conversationId: conversation.id,
        conversation,
        title,
      });
      return;
    }
    if (otherUser) {
      navigation.navigate('ContactInfo', {
        peer: otherUser,
        userId: otherUser.id,
        conversationId: conversation?.id,
      });
    }
  }, [isGroup, conversation, title, otherUser, navigation]);

  useEffect(() => {
    navigation.setOptions({
      title,
      headerTitle: () => (
        <PressScale onPress={openInfo} style={styles.navTitlePress}>
          <Text style={styles.navTitle} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.navSubtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        </PressScale>
      ),
      headerRight: () =>
        isGroup || !otherUser ? null : (
          <View style={styles.headerActions}>
            <PressScale
              onPress={() =>
                navigation.navigate('SafetyNumber', {
                  peerUserId: otherUser.id,
                  peerName: otherUser.fullName,
                })
              }
              style={styles.headerIconBtn}
            >
              <Icon name="shield-checkmark-outline" size={20} color={colors.primary} />
            </PressScale>
            <PressScale
              onPress={() => {
                if (!isWebRtcAvailable()) {
                  Alert.alert('Calls unavailable', getWebRtcUnavailableReason());
                  return;
                }
                startOutgoing(otherUser.id, 'Voice', conversation?.id);
              }}
              style={styles.headerIconBtn}
            >
              <Icon name="call" size={20} color={colors.primary} />
            </PressScale>
            <PressScale
              onPress={() => {
                if (!isWebRtcAvailable()) {
                  Alert.alert('Calls unavailable', getWebRtcUnavailableReason());
                  return;
                }
                startOutgoing(otherUser.id, 'Video', conversation?.id);
              }}
              style={styles.headerIconBtn}
            >
              <Icon name="videocam" size={22} color={colors.primary} />
            </PressScale>
          </View>
        ),
    });
  }, [
    title,
    subtitle,
    isGroup,
    otherUser?.id,
    conversation?.id,
    navigation,
    startOutgoing,
    openInfo,
  ]);

  useEffect(() => {
    if (route.params?.conversation) {
      setConversation(route.params.conversation);
      setCurrentConversation(route.params.conversation);
    }
  }, [route.params?.conversation]);

  useEffect(() => {
    if (peer) {
      setPeerOnline(!!peer.isOnline);
      setPeerLastSeen(peer.lastSeenAt);
    }
  }, [peer?.id, peer?.isOnline, peer?.lastSeenAt]);

  useEffect(() => {
    if (!token) return;
    wsService.connect().catch(() => {});
  }, [token]);

  useEffect(() => {
    if (!conversationId) return;

    fetchConversationMessages(conversationId);
    wsService.joinConversation(conversationId).catch(() => {});

    const offMessage = wsService.onMessage((raw) => {
      const msg: Message = {
        id: String(raw.id || raw.Id),
        conversationId: String(raw.conversationId || raw.ConversationId),
        senderId: String(raw.senderId || raw.SenderId),
        receiverId: raw.receiverId || raw.ReceiverId ? String(raw.receiverId || raw.ReceiverId) : undefined,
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
      };
      if (msg.conversationId !== conversationId) return;
      if (msg.senderId === user?.id) return;
      // Ingest happens once globally in App.tsx; this listener only owns the
      // read receipts that are specific to the chat being viewed.
      wsService.markDelivered(msg.id).catch(() => {});
      apiService.markAsRead(msg.id).catch(() => {});
      wsService.markRead(msg.id).catch(() => {});
    });

    const offDeleted = wsService.onMessageDeleted((raw) => {
      upsertMessage({
        id: String(raw.id || raw.Id),
        conversationId: String(raw.conversationId || raw.ConversationId),
        senderId: String(raw.senderId || raw.SenderId),
        content: raw.content || '',
        status: raw.status || 'Sent',
        createdAt: raw.createdAt || raw.CreatedAt,
        isDeleted: true,
        deletedForEveryone: raw.deletedForEveryone || raw.DeletedForEveryone,
        mediaType: raw.mediaType || 'None',
      });
    });

    // Delivered/read ticks are handled globally in App.tsx — a second listener
    // here ran updateMessageStatus twice for every receipt.
    const offDelivered = () => {};
    const offRead = () => {};
    const offTyping = wsService.onUserTyping((event) => {
      if (event.userId === user?.id) return;
      if (event.conversationId && event.conversationId !== conversationId) return;
      // Ignore stale typing while peer is recording voice.
      if (peerIsRecordingRef.current) return;
      setPeerTyping(true);
      if (peerTypingTimeoutRef.current) clearTimeout(peerTypingTimeoutRef.current);
      peerTypingTimeoutRef.current = setTimeout(() => setPeerTyping(false), 2500);
    });
    const offStopped = wsService.onUserStoppedTyping((event) => {
      if (event.userId === user?.id) return;
      setPeerTyping(false);
    });
    const offRecording = wsService.onUserRecordingVoice((event) => {
      if (event.userId === user?.id) return;
      if (event.conversationId && event.conversationId !== conversationId) return;
      setPeerTyping(false);
      if (peerTypingTimeoutRef.current) clearTimeout(peerTypingTimeoutRef.current);
      peerIsRecordingRef.current = true;
      setPeerRecordingVoice(true);
      if (peerRecordingTimeoutRef.current) clearTimeout(peerRecordingTimeoutRef.current);
      peerRecordingTimeoutRef.current = setTimeout(() => {
        peerIsRecordingRef.current = false;
        setPeerRecordingVoice(false);
        peerRecordingTimeoutRef.current = null;
      }, 3500);
    });
    const offStoppedRecording = wsService.onUserStoppedRecordingVoice((event) => {
      if (event.userId === user?.id) return;
      if (event.conversationId && event.conversationId !== conversationId) return;
      peerIsRecordingRef.current = false;
      setPeerRecordingVoice(false);
      if (peerRecordingTimeoutRef.current) {
        clearTimeout(peerRecordingTimeoutRef.current);
        peerRecordingTimeoutRef.current = null;
      }
    });
    const offOnline = wsService.onUserOnline(({ userId }) => {
      if (peer && userId === peer.id) setPeerOnline(true);
    });
    const offOffline = wsService.onUserOffline(({ userId, lastSeenAt }) => {
      if (peer && userId === peer.id) {
        setPeerOnline(false);
        setPeerLastSeen(lastSeenAt || new Date().toISOString());
      }
    });

    return () => {
      offMessage();
      offDeleted();
      offDelivered();
      offRead();
      offTyping();
      offStopped();
      offRecording();
      offStoppedRecording();
      offOnline();
      offOffline();
      wsService.leaveConversation(conversationId).catch(() => {});
      if (peerTypingTimeoutRef.current) clearTimeout(peerTypingTimeoutRef.current);
      if (peerRecordingTimeoutRef.current) clearTimeout(peerRecordingTimeoutRef.current);
    };
  }, [conversationId, user?.id, peer?.id]);

  useEffect(() => {
    if (conversationId || !otherUser || !user) return;
    const offMessage = wsService.onMessage((raw) => {
      const senderId = String(raw.senderId || raw.SenderId);
      const receiverId = String(raw.receiverId || raw.ReceiverId || '');
      const convId = String(raw.conversationId || raw.ConversationId);
      if (senderId !== otherUser.id && receiverId !== otherUser.id) return;
      const msg: Message = {
        id: String(raw.id || raw.Id),
        conversationId: convId,
        senderId,
        receiverId,
        content: raw.content || raw.Content || '',
        isEncrypted: !!(raw.isEncrypted ?? raw.IsEncrypted),
        senderDeviceId: raw.senderDeviceId || raw.SenderDeviceId,
        status: raw.status || raw.Status || 'Sent',
        createdAt: raw.createdAt || raw.CreatedAt,
      };
      useMessagingStore.getState().addMessageToConversation(convId, msg);
      const next = {
        id: convId,
        type: 'Direct',
        user1: user as User,
        user2: otherUser,
        peer: otherUser,
        updatedAt: new Date().toISOString(),
      } as Conversation;
      setConversation(next);
      setCurrentConversation(next);
      wsService.joinConversation(convId).catch(() => {});
    });
    return () => offMessage();
  }, [conversationId, otherUser?.id, user?.id]);

  useEffect(() => {
    requestAnimationFrame(() => {
      flatListRef.current?.scrollToEnd({ animated: true });
    });
  }, [conversationMessages.length, peerTyping, peerRecordingVoice]);

  const handleChangeText = useCallback(
    (text: string) => {
      setMessageText(text);
      if (!conversationId || !user) return;
      // Don't broadcast typing while recording a voice note.
      if (recording) return;
      wsService.notifyTyping(conversationId, user.id, user.fullName).catch(() => {});
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = setTimeout(() => {
        wsService.notifyStoppedTyping(conversationId, user.id).catch(() => {});
      }, 1500);
    },
    [conversationId, recording, user]
  );

  if (!otherUser && !isGroup) {
    return (
      <View style={styles.centered}>
        <Text style={styles.emptyHint}>No contact selected</Text>
      </View>
    );
  }

  const doSend = async (payload: Parameters<typeof sendMessage>[0]) => {
    try {
      const message = await sendMessage(payload);
      setReplyTo(null);
      if (message?.conversationId && !conversation) {
        const updated = useMessagingStore
          .getState()
          .conversations.find((c) => c.id === message.conversationId);
        const next =
          updated ||
          ({
            id: message.conversationId,
            type: 'Direct',
            user1: user as User,
            user2: otherUser!,
            peer: otherUser!,
            updatedAt: new Date().toISOString(),
          } as Conversation);
        setConversation(next);
        setCurrentConversation(next);
        wsService.joinConversation(message.conversationId).catch(() => {});
      }
    } catch (error: any) {
      Alert.alert('Error', error?.message || 'Failed to send message');
      throw error;
    }
  };

  const handleSendMessage = async () => {
    if (!messageText.trim() || !user) return;
    const text = messageText.trim();
    setMessageText('');
    if (conversationId) wsService.notifyStoppedTyping(conversationId, user.id).catch(() => {});
    try {
      await doSend({
        receiverId: conversation?.id ? undefined : isGroup ? undefined : otherUser?.id,
        receiverPhone: conversation?.id ? undefined : isGroup ? undefined : otherUser?.phoneNumber,
        conversationId: conversation?.id,
        content: text,
        replyToMessageId: replyTo?.id,
      });
    } catch {
      setMessageText(text);
    }
  };

  const uploadAndSend = async (
    uri: string,
    fileName: string,
    mimeType: string,
    mediaType: string,
    durationMs?: number
  ) => {
    try {
      const resolvedMime =
        mimeType && mimeType !== 'application/octet-stream'
          ? mimeType
          : guessMimeFromFileName(fileName);

      const useE2E =
        conversation?.encryptionMode === 'E2E' || conversation?.type === 'Group';

      let uploadUri = uri;
      let uploadName = fileName;
      let uploadMime = resolvedMime;
      let mediaKey: string | undefined;
      let mediaNonce: string | undefined;
      let mediaCipher: string | undefined;

      if (mediaType === 'Voice') {
        voiceProcessLog('upload_start', {
          e2e: useE2E,
          mime: resolvedMime,
          durationMs: durationMs ?? null,
        });
      }

      if (useE2E) {
        const enc = await prepareEncryptedMediaUpload(uri, fileName, resolvedMime);
        uploadUri = enc.encryptedUri;
        uploadName = `${fileName}.enc`;
        uploadMime = 'application/octet-stream';
        mediaKey = enc.mediaKeyB64;
        mediaNonce = enc.mediaNonceB64;
        mediaCipher = enc.cipher;
        if (mediaType === 'Voice') {
          voiceProcessLog('encrypt_ok', { cipher: enc.cipher });
        }
      } else if (!conversation && otherUser) {
        // New DM: encrypt media only if peer already published keys.
        try {
          const has = await apiService.userHasKeys(otherUser.id);
          if (has.data?.hasKeys ?? has.data?.HasKeys) {
            const enc = await prepareEncryptedMediaUpload(uri, fileName, resolvedMime);
            uploadUri = enc.encryptedUri;
            uploadName = `${fileName}.enc`;
            uploadMime = 'application/octet-stream';
            mediaKey = enc.mediaKeyB64;
            mediaNonce = enc.mediaNonceB64;
            mediaCipher = enc.cipher;
            if (mediaType === 'Voice') {
              voiceProcessLog('encrypt_ok', { cipher: enc.cipher, newDm: true });
            }
          }
        } catch {
          /* plaintext media */
        }
      }

      const uploaded = await apiService.uploadMedia(uploadUri, uploadName, uploadMime);
      const url = uploaded.data?.url ?? uploaded.data?.Url;
      if (!url) {
        throw new Error('Upload succeeded but no file URL was returned');
      }
      if (mediaType === 'Voice') {
        voiceProcessLog('upload_ok', {
          urlPrefix: String(url).slice(0, 64),
          encrypted: !!mediaKey,
        });
      }
      await doSend({
        receiverId: conversation?.id ? undefined : isGroup ? undefined : otherUser?.id,
        receiverPhone: conversation?.id ? undefined : isGroup ? undefined : otherUser?.phoneNumber,
        conversationId: conversation?.id,
        content: mediaType === 'Image' ? 'Photo' : mediaType === 'Voice' ? 'Voice note' : fileName,
        mediaType,
        mediaUrl: url,
        mimeType: mediaKey
          ? resolvedMime
          : uploaded.data?.mimeType || uploaded.data?.MimeType || resolvedMime,
        fileName: fileName,
        durationMs,
        replyToMessageId: replyTo?.id,
        _mediaKey: mediaKey,
        _mediaNonce: mediaNonce,
        _mediaCipher: mediaCipher,
        _localMediaUri: uri,
      });
      if (mediaType === 'Voice') {
        voiceProcessLog('send_ok', { mediaType });
      }
    } catch (e: any) {
      const detail =
        e?.response?.data?.message ||
        e?.response?.data?.Message ||
        e?.message ||
        'Could not send media';
      if (mediaType === 'Voice') {
        voiceErrorLog('upload_or_send_fail', { error: String(detail) });
      }
      Alert.alert('Upload failed', String(detail));
    }
  };

  const pickImage = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Permission needed', 'Allow photo library access');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.8,
    });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    const name = asset.fileName || `image-${Date.now()}.jpg`;
    await uploadAndSend(asset.uri, name, asset.mimeType || guessMimeFromFileName(name), 'Image');
  };

  const pickDocument = async () => {
    const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    const name = asset.name || `file-${Date.now()}`;
    const mime = asset.mimeType || guessMimeFromFileName(name);
    await uploadAndSend(asset.uri, name, mime, 'File');
  };

  const openAttachMenu = () => {
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        { options: ['Cancel', 'Photo', 'File'], cancelButtonIndex: 0 },
        (i) => {
          if (i === 1) pickImage();
          if (i === 2) pickDocument();
        }
      );
      return;
    }
    Alert.alert('Attach', undefined, [
      { text: 'Photo', onPress: pickImage },
      { text: 'File', onPress: pickDocument },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const toggleRecording = async () => {
    try {
      if (recording) {
        const rec = recording;
        setRecording(null);
        stopRecordingPresence();
        // Capture status before unload — getStatusAsync fails after stopAndUnloadAsync.
        let durationMs: number | undefined;
        try {
          const status = await rec.getStatusAsync();
          if (typeof (status as any).durationMillis === 'number') {
            durationMs = (status as any).durationMillis;
          }
        } catch {
          // ignore — duration is optional metadata
        }
        await rec.stopAndUnloadAsync();
        // Leave recording mode so playback can use the speaker.
        try {
          await Audio.setAudioModeAsync({
            allowsRecordingIOS: false,
            playsInSilentModeIOS: true,
            playThroughEarpieceAndroid: false,
          });
        } catch {
          /* ignore */
        }
        const uri = rec.getURI();
        voiceProcessLog('record_stop', {
          hasUri: !!uri,
          durationMs: durationMs ?? null,
        });
        if (!uri) {
          voiceErrorLog('record_no_uri');
          Alert.alert('Recording error', 'No audio file was produced. Try again.');
          return;
        }
        await uploadAndSend(uri, `voice-${Date.now()}.m4a`, 'audio/mp4', 'Voice', durationMs);
        return;
      }
      const perm = await Audio.requestPermissionsAsync();
      if (!perm.granted) {
        voiceErrorLog('mic_permission_denied');
        Alert.alert('Permission needed', 'Allow microphone access');
        return;
      }
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
        playThroughEarpieceAndroid: false,
      });
      const { recording: rec } = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.HIGH_QUALITY
      );
      setRecording(rec);
      startRecordingPresence();
      voiceProcessLog('record_start');
    } catch (e: any) {
      setRecording(null);
      stopRecordingPresence();
      voiceErrorLog('record_fail', { error: e?.message || String(e) });
      Alert.alert('Recording error', e?.message || 'Could not record');
    }
  };

  const playAudio = async (url?: string) => {
    if (!url) {
      voiceErrorLog('play_missing_url');
      return;
    }
    try {
      if (soundRef.current) {
        await soundRef.current.unloadAsync();
        soundRef.current = null;
      }
      // Recording mode blocks speaker playback on iOS; always reset before play.
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
        playThroughEarpieceAndroid: false,
      });
      const resolved = mediaAbsoluteUrl(url) || url;
      voiceProcessLog('play_start', {
        kind: url.startsWith('file:') ? 'local' : url.startsWith('/') ? 'relative' : 'remote',
        uriPrefix: String(resolved).slice(0, 72),
      });
      const { sound } = await Audio.Sound.createAsync(
        { uri: resolved },
        { shouldPlay: true }
      );
      soundRef.current = sound;
      voiceProcessLog('play_ok');
    } catch (e: any) {
      voiceErrorLog('play_fail', { error: e?.message || String(e) });
      Alert.alert('Playback failed', e?.message || 'Could not play voice note');
    }
  };

  const confirmDelete = (item: Message) => {
    const isOwn = item.senderId === user?.id;
    Alert.alert('Delete message', undefined, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete for me',
        onPress: () => deleteMessage(item.id, false).catch(() => Alert.alert('Failed')),
      },
      ...(isOwn
        ? [
            {
              text: 'Delete for everyone',
              style: 'destructive' as const,
              onPress: () => deleteMessage(item.id, true).catch(() => Alert.alert('Failed')),
            },
          ]
        : []),
    ]);
  };

  const confirmResetSession = () => {
    if (!otherUser?.id) return;
    Alert.alert(
      'Reset encrypted session',
      'Clear the local key session with this contact? Both of you should reset if messages stay locked, then either person sends a new message to negotiate fresh keys. Older messages may stay locked.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: async () => {
            try {
              await resetSessionWithPeer(otherUser.id);
              Alert.alert(
                'Session reset',
                'Ask them to reset too if needed, then send a new message to re-establish encryption.'
              );
            } catch (e: any) {
              Alert.alert('Reset failed', e?.message || 'Could not reset');
            }
          },
        },
      ]
    );
  };

  const renderMessageItem = ({ item }: { item: Message }) => {
    const isOwnMessage = item.senderId === user?.id;
    const deleted = item.isDeleted || item.deletedForEveryone;
    const mediaType = (item.mediaType || 'None').toLowerCase();
    const locked = !!(item.isLocked || item.decryptionFailed);

    return (
      <PressScale
        onPress={() => {
          if (mediaType === 'image' && !deleted && !locked) return;
          const actions: { text: string; style?: 'cancel' | 'destructive'; onPress?: () => void }[] = [
            { text: 'Reply', onPress: () => setReplyTo(item) },
            { text: 'Delete', style: 'destructive', onPress: () => confirmDelete(item) },
          ];
          if (locked && otherUser && !isGroup) {
            actions.push({ text: 'Reset session', onPress: confirmResetSession });
          }
          actions.push({ text: 'Cancel', style: 'cancel' });
          Alert.alert('Message', undefined, actions);
        }}
        onLongPress={() => {
          const actions: { text: string; style?: 'cancel' | 'destructive'; onPress?: () => void }[] = [
            { text: 'Reply', onPress: () => setReplyTo(item) },
            { text: 'Delete', style: 'destructive', onPress: () => confirmDelete(item) },
          ];
          if (locked && otherUser && !isGroup) {
            actions.push({ text: 'Reset session', onPress: confirmResetSession });
          }
          actions.push({ text: 'Cancel', style: 'cancel' });
          Alert.alert('Message', undefined, actions);
        }}
        style={[styles.messageContainer, isOwnMessage && styles.ownMessageContainer]}
      >
        <View
          style={[
            styles.messageBubble,
            isOwnMessage ? styles.ownMessageBubble : styles.otherMessageBubble,
            locked && styles.lockedBubble,
          ]}
        >
          {isGroup && !isOwnMessage ? (
            <Text style={styles.senderLabel}>{item.senderName || 'Member'}</Text>
          ) : null}
          {item.replyTo ? (
            <View style={styles.replyPreview}>
              <Text style={styles.replyPreviewText} numberOfLines={1}>
                {item.replyTo.content || item.replyTo.mediaType || 'Message'}
              </Text>
            </View>
          ) : null}
          {deleted ? (
            <Text style={styles.deletedText}>This message was deleted</Text>
          ) : locked ? (
            <View style={styles.mediaRow}>
              <Icon name="lock-closed" size={16} color={colors.textSecondary} />
              <Text style={[styles.messageText, styles.lockedText]}>
                {item.content || 'Encrypted message'}
              </Text>
            </View>
          ) : mediaType === 'image' && item.decryptedMediaUri ? (
            <PressScale onPress={() => setViewerUri(item.decryptedMediaUri!)}>
              <Image
                source={{ uri: item.decryptedMediaUri }}
                style={styles.imageBubble}
                resizeMode="cover"
              />
            </PressScale>
          ) : mediaType === 'image' && item.mediaUrl && !item.isEncrypted ? (
            <PressScale
              onPress={() => setViewerUri(mediaAbsoluteUrl(item.mediaUrl) || item.mediaUrl!)}
            >
              <Image
                source={{ uri: mediaAbsoluteUrl(item.mediaUrl) }}
                style={styles.imageBubble}
                resizeMode="cover"
              />
            </PressScale>
          ) : (mediaType === 'audio' || mediaType === 'voice') &&
            (item.decryptedMediaUri || (!item.isEncrypted && item.mediaUrl)) ? (
            <PressScale
              onPress={() => playAudio(item.decryptedMediaUri || item.mediaUrl)}
              style={styles.mediaRow}
            >
              <Icon name="play-circle" size={22} color={colors.primary} />
              <Text style={styles.messageText}>
                Voice{item.durationMs ? ` · ${Math.round(item.durationMs / 1000)}s` : ''}
              </Text>
            </PressScale>
          ) : mediaType === 'file' &&
            (item.decryptedMediaUri || (!item.isEncrypted && item.mediaUrl)) ? (
            <PressScale
              onPress={() =>
                Linking.openURL(item.decryptedMediaUri || mediaAbsoluteUrl(item.mediaUrl)!)
              }
              style={styles.mediaRow}
            >
              <Icon name="document-attach" size={20} color={colors.primary} />
              <Text style={styles.messageText}>{item.fileName || 'File'}</Text>
            </PressScale>
          ) : (
            <Text style={styles.messageText}>{item.content}</Text>
          )}
          <View style={styles.metaRow}>
            <Text style={styles.messageTime}>
              {new Date(item.createdAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </Text>
            <StatusTicks status={item.status} isOwn={isOwnMessage} />
          </View>
        </View>
      </PressScale>
    );
  };

  return (
    <View style={styles.container}>
      <FullscreenMediaViewer
        visible={!!viewerUri}
        uri={viewerUri}
        onClose={() => setViewerUri(null)}
      />
      {e2eBanner ? (
        <PressScale
          onPress={() => {
            if (otherUser && !isGroup) {
              navigation.navigate('SafetyNumber', {
                peerUserId: otherUser.id,
                peerName: otherUser.fullName,
              });
            }
          }}
          style={[styles.e2eBanner, waitingForKeys && styles.e2eBannerWarn]}
        >
          <Icon
            name={waitingForKeys ? 'hourglass-outline' : 'lock-closed'}
            size={14}
            color={waitingForKeys ? colors.warning : colors.primary}
          />
          <Text style={[styles.e2eBannerText, waitingForKeys && { color: colors.warning }]}>
            {e2eBanner}
          </Text>
        </PressScale>
      ) : null}
      <View style={styles.body}>
        {isLoading && conversationId && conversationMessages.length === 0 ? (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : (
          <FlatList
            ref={flatListRef}
            data={conversationMessages}
            renderItem={renderMessageItem}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.messagesList}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            onContentSizeChange={() => flatListRef.current?.scrollToEnd({ animated: false })}
            ListEmptyComponent={<Text style={styles.emptyHint}>Say hello — send the first message</Text>}
            ListFooterComponent={
              peerRecordingVoice ? (
                <Text style={styles.typingBanner}>recording voice…</Text>
              ) : peerTyping ? (
                <Text style={styles.typingBanner}>typing…</Text>
              ) : null
            }
          />
        )}
      </View>

      <KeyboardStickyView offset={{ closed: 0, opened: 0 }}>
        {replyTo ? (
          <View style={styles.replyBar}>
            <Icon name="arrow-undo" size={16} color={colors.primary} />
            <Text style={styles.replyBarText} numberOfLines={1}>
              {replyTo.content || replyTo.mediaType || 'message'}
            </Text>
            <PressScale onPress={() => setReplyTo(null)}>
              <Icon name="close" size={18} color={colors.textSecondary} />
            </PressScale>
          </View>
        ) : null}

        <View style={[styles.composer, { paddingBottom: Math.max(insets.bottom, 10) }]}>
          <PressScale
            onPress={() => {
              if (waitingForKeys) {
                Alert.alert('Waiting for keys', e2eBanner || 'Peer has not published encryption keys yet.');
                return;
              }
              openAttachMenu();
            }}
            style={styles.roundBtn}
          >
            <Icon name="add" size={26} color={colors.primary} />
          </PressScale>

          <View style={styles.inputPill}>
            <TextInput
              style={styles.input}
              placeholder={waitingForKeys ? 'Waiting for encryption keys…' : 'Message'}
              placeholderTextColor={colors.textSecondary}
              value={messageText}
              onChangeText={handleChangeText}
              multiline
              editable={!waitingForKeys}
              textAlignVertical="center"
            />
          </View>

          {canSend ? (
            <PressScale onPress={handleSendMessage} style={[styles.roundBtn, styles.sendBtn]}>
              <Icon name="send" size={20} color={colors.textInverse} />
            </PressScale>
          ) : (
            <PressScale
              onPress={() => {
                if (waitingForKeys) {
                  Alert.alert('Waiting for keys', e2eBanner || 'Peer has not published encryption keys yet.');
                  return;
                }
                toggleRecording();
              }}
            >
              <Animated.View
                style={[
                  styles.roundBtn,
                  recording ? styles.recordingBtn : null,
                  recording ? pulseStyle : null,
                ]}
              >
                <Icon
                  name={recording ? 'stop' : 'mic'}
                  size={22}
                  color={recording ? colors.textInverse : colors.primary}
                />
              </Animated.View>
            </PressScale>
          )}
        </View>
      </KeyboardStickyView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  body: { flex: 1 },
  e2eBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    backgroundColor: colors.surfaceMuted,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  e2eBannerWarn: {
    backgroundColor: '#FBF0E0',
  },
  e2eBannerText: {
    ...typography.caption,
    color: colors.primary,
    flex: 1,
    lineHeight: 16,
  },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  lockedBubble: {
    opacity: 0.92,
  },
  lockedText: {
    color: colors.textSecondary,
    fontStyle: 'italic',
  },
  navTitlePress: { maxWidth: 220 },
  navTitle: { ...typography.label, fontSize: 16, color: colors.text },
  navSubtitle: { ...typography.caption, color: colors.textSecondary, marginTop: 1 },
  headerActions: { flexDirection: 'row', gap: 4, marginRight: 4 },
  headerIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  messagesList: { padding: spacing.md, flexGrow: 1, justifyContent: 'flex-end', paddingBottom: 12 },
  emptyHint: { textAlign: 'center', color: colors.textSecondary, marginTop: 40, ...typography.body },
  typingBanner: {
    color: colors.primary,
    fontStyle: 'italic',
    ...typography.caption,
    paddingVertical: 6,
  },
  messageContainer: { marginBottom: 8, alignItems: 'flex-start' },
  ownMessageContainer: { alignItems: 'flex-end' },
  messageBubble: {
    maxWidth: '80%',
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 6,
  },
  ownMessageBubble: {
    backgroundColor: colors.bubbleOwn,
    borderBottomRightRadius: 6,
  },
  otherMessageBubble: {
    backgroundColor: colors.bubbleOther,
    borderBottomLeftRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  senderLabel: { ...typography.caption, fontWeight: '700', color: colors.primary, marginBottom: 2 },
  replyPreview: {
    borderLeftWidth: 3,
    borderLeftColor: colors.primary,
    paddingLeft: 8,
    marginBottom: 4,
    opacity: 0.85,
  },
  replyPreviewText: { ...typography.caption, color: colors.textSecondary },
  messageText: { ...typography.body, color: colors.text, lineHeight: 21 },
  deletedText: { ...typography.body, fontStyle: 'italic', color: colors.textSecondary },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4, marginTop: 4 },
  messageTime: { ...typography.caption, fontSize: 10, color: colors.textSecondary },
  ticks: { fontSize: 11 },
  imageBubble: { width: 220, height: 220, borderRadius: 12 },
  mediaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surfaceMuted,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  replyBarText: { flex: 1, ...typography.caption, color: colors.text },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  roundBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceMuted,
  },
  sendBtn: { backgroundColor: colors.primary },
  recordingBtn: { backgroundColor: colors.danger },
  inputPill: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    borderRadius: radii.xl,
    backgroundColor: colors.surfaceMuted,
    paddingHorizontal: 14,
    paddingVertical: Platform.OS === 'ios' ? 10 : 4,
    justifyContent: 'center',
  },
  input: {
    ...typography.body,
    color: colors.text,
    maxHeight: 100,
    padding: 0,
  },
});

export default ChatScreen;
