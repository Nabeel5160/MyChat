import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
  TextInput,
} from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  useMessagingStore,
  Conversation,
  conversationDisplayName,
  conversationPeer,
  isServerLockedPreview,
  previewFromMessage,
} from '../store/messagingStore';
import { useAuthStore } from '../store/authStore';
import { wsService } from '../services/websocket';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { PressScale } from '../components/PressScale';
import { BootLoader } from '../components/BootLoader';
import { colors, radii, spacing, typography } from '../theme/tokens';

const ChatListScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const [searchQuery, setSearchQuery] = useState('');
  const {
    conversations,
    messages,
    isLoading,
    fetchConversations,
    setCurrentConversation,
    addMessageToConversation,
    updateUserPresence,
  } = useMessagingStore();
  const { user } = useAuthStore();

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={styles.headerActions}>
          <PressScale onPress={() => navigation.navigate('CreateGroup')} style={styles.headerBtn}>
            <Icon name="people" size={22} color={colors.primary} />
          </PressScale>
          <PressScale onPress={() => navigation.navigate('Search')} style={styles.headerBtn}>
            <Icon name="person-add" size={22} color={colors.primary} />
          </PressScale>
        </View>
      ),
    });
  }, [navigation]);

  useFocusEffect(
    useCallback(() => {
      fetchConversations();
    }, [])
  );

  useEffect(() => {
    const off = wsService.onMessage((raw) => {
      const convId = String(raw.conversationId || raw.ConversationId);
      if (!convId) return;
      addMessageToConversation(convId, {
        id: String(raw.id || raw.Id),
        conversationId: convId,
        senderId: String(raw.senderId || raw.SenderId),
        content: raw.content || raw.Content || '',
        isEncrypted: !!(raw.isEncrypted ?? raw.IsEncrypted),
        senderDeviceId: raw.senderDeviceId || raw.SenderDeviceId,
        status: raw.status || raw.Status || 'Sent',
        createdAt: raw.createdAt || raw.CreatedAt,
        mediaType: raw.mediaType || raw.MediaType,
        mediaUrl: raw.mediaUrl || raw.MediaUrl,
        mimeType: raw.mimeType || raw.MimeType,
        fileName: raw.fileName || raw.FileName,
      });
      // Do not fetchConversations() here — server lastMessage is locked for E2E and
      // would wipe the client plaintext preview we set after decrypt.
    });
    const offOnline = wsService.onUserOnline(({ userId }) => {
      updateUserPresence(userId, true);
    });
    const offOffline = wsService.onUserOffline(({ userId, lastSeenAt }) => {
      updateUserPresence(userId, false, lastSeenAt);
    });
    return () => {
      off();
      offOnline();
      offOffline();
    };
  }, []);

  const filteredConversations = conversations.filter((conv) => {
    const name = conversationDisplayName(conv, user?.id).toLowerCase();
    return name.includes(searchQuery.toLowerCase());
  });

  const handleSelectConversation = (conversation: Conversation) => {
    setCurrentConversation(conversation);
    navigation.navigate('Chat', { conversation });
  };

  const previewText = (item: Conversation) => {
    const thread = messages[item.id] || [];
    const latestPlain = [...thread].reverse().find((m) => {
      if (m.isLocked || m.decryptionFailed) return false;
      const c = (m.content || '').trim();
      return !!c && c !== '…' && !c.startsWith('🔒') && !c.trimStart().startsWith('{');
    });
    if (latestPlain) return previewFromMessage(latestPlain);

    if (!item.lastMessage) return 'No messages yet';
    if (isServerLockedPreview(item.lastMessage)) return 'New message';
    if (item.lastMessage.startsWith('http') || item.lastMessage === 'Image' || item.lastMessage === 'Photo')
      return 'Photo';
    if (
      item.lastMessage === 'Audio' ||
      item.lastMessage === 'Voice' ||
      item.lastMessage === 'Voice message' ||
      item.lastMessage === 'Voice note'
    )
      return 'Voice note';
    if (item.lastMessage === 'File' || item.lastMessage === 'Document') return 'File';
    return item.lastMessage;
  };

  const renderConversationItem = ({ item }: { item: Conversation }) => {
    const name = conversationDisplayName(item, user?.id);
    const peer = conversationPeer(item, user?.id);
    const lastMessageTime = item.lastMessageAt
      ? new Date(item.lastMessageAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';
    const unread = item.unreadCount || 0;

    return (
      <PressScale
        style={styles.conversationItem}
        onPress={() => handleSelectConversation(item)}
      >
        <View style={styles.avatarWrap}>
          <Avatar
            name={name}
            size={52}
            uri={
              item.type === 'Group'
                ? item.avatarUrl
                : peer?.profilePictureUrl
            }
          />
          {peer?.isOnline ? <View style={styles.onlineDot} /> : null}
        </View>
        <View style={styles.conversationContent}>
          <View style={styles.conversationHeader}>
            <Text style={styles.conversationName} numberOfLines={1}>
              {name}
            </Text>
            <Text style={styles.conversationTime}>{lastMessageTime}</Text>
          </View>
          <View style={styles.previewRow}>
            <Text style={styles.conversationPreview} numberOfLines={1}>
              {previewText(item)}
            </Text>
            {unread > 0 ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{unread > 99 ? '99+' : unread}</Text>
              </View>
            ) : null}
          </View>
        </View>
      </PressScale>
    );
  };

  return (
    <View style={styles.container}>
      <View style={styles.searchWrap}>
        <Icon name="search" size={18} color={colors.textSecondary} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search chats"
          placeholderTextColor={colors.textSecondary}
          value={searchQuery}
          onChangeText={setSearchQuery}
        />
      </View>

      {isLoading && conversations.length === 0 ? (
        <BootLoader compact label="Loading chats…" />
      ) : (
        <FlatList
          data={filteredConversations}
          renderItem={renderConversationItem}
          keyExtractor={(item) => item.id}
          refreshControl={
            <RefreshControl
              refreshing={isLoading}
              onRefresh={fetchConversations}
              colors={[colors.primary]}
            />
          }
          contentContainerStyle={{ paddingBottom: 100 + insets.bottom }}
          ListEmptyComponent={
            <View style={styles.empty}>
              <View style={styles.emptyOrb}>
                <Icon name="chatbubbles" size={36} color={colors.primary} />
              </View>
              <Text style={styles.emptyTitle}>No chats yet</Text>
              <Text style={styles.emptyBody}>
                Find people to message, or set your status so contacts can see you.
              </Text>
              <PressScale style={styles.emptyBtn} onPress={() => navigation.navigate('Search')}>
                <Icon name="person-add" size={18} color={colors.textInverse} />
                <Text style={styles.emptyBtnText}>Find people</Text>
              </PressScale>
              <PressScale onPress={() => navigation.navigate('Status')}>
                <Text style={styles.emptyLink}>Set your status</Text>
              </PressScale>
            </View>
          }
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  headerActions: { flexDirection: 'row', marginRight: 4 },
  headerBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: spacing.lg,
    marginVertical: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radii.full,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  searchInput: { flex: 1, ...typography.body, color: colors.text, padding: 0 },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  conversationItem: {
    flexDirection: 'row',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    backgroundColor: colors.surface,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    borderRadius: radii.md,
    alignItems: 'center',
  },
  avatarWrap: { position: 'relative' },
  onlineDot: {
    position: 'absolute',
    right: 1,
    bottom: 1,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.online,
    borderWidth: 2,
    borderColor: colors.surface,
  },
  conversationContent: { flex: 1, marginLeft: spacing.md },
  conversationHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  conversationName: { ...typography.label, fontSize: 16, color: colors.text, flex: 1, marginRight: 8 },
  conversationTime: { ...typography.caption, color: colors.textSecondary },
  previewRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  conversationPreview: { ...typography.body, color: colors.textSecondary, flex: 1, fontSize: 14 },
  badge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.unread,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  badgeText: { ...typography.caption, color: colors.textInverse, fontSize: 11 },
  empty: { alignItems: 'center', paddingTop: 80, paddingHorizontal: 32 },
  emptyOrb: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  emptyTitle: { ...typography.title, color: colors.text, marginBottom: 8 },
  emptyBody: { ...typography.body, color: colors.textSecondary, textAlign: 'center', marginBottom: spacing.lg },
  emptyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.primary,
    borderRadius: radii.md,
    paddingHorizontal: 18,
    paddingVertical: 12,
    marginBottom: spacing.md,
  },
  emptyBtnText: { ...typography.subtitle, color: colors.textInverse },
  emptyLink: { ...typography.subtitle, color: colors.primary },
});

export default ChatListScreen;
