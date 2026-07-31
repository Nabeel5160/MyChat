import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  Alert,
  ScrollView,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiService } from '../services/api';
import { useMessagingStore, User } from '../store/messagingStore';
import { useCallStore } from '../store/callStore';
import { isWebRtcAvailable, getWebRtcUnavailableReason } from '../services/webrtc';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { PressScale } from '../components/PressScale';
import { colors, radii, spacing, typography } from '../theme/tokens';
import { APP_NAME, APP_DEFAULT_STATUS } from '../theme/branding';

function formatLastSeen(iso?: string) {
  if (!iso) return 'Last seen recently';
  const d = new Date(iso);
  return `Last seen ${d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

function normalizePeer(raw: any): User | null {
  if (!raw) return null;
  const id = raw.id ?? raw.Id;
  if (id == null || id === '') return null;
  return {
    id: String(id),
    phoneNumber: String(raw.phoneNumber ?? raw.PhoneNumber ?? ''),
    fullName: String(raw.fullName ?? raw.FullName ?? ''),
    status: raw.status ?? raw.Status,
    profilePictureUrl: raw.profilePictureUrl ?? raw.ProfilePictureUrl,
    lastSeenAt: raw.lastSeenAt ?? raw.LastSeenAt,
    isOnline: raw.isOnline ?? raw.IsOnline,
    createdAt: raw.createdAt ?? raw.CreatedAt ?? new Date().toISOString(),
  };
}

const ContactInfoScreen: React.FC = () => {
  const route = useRoute<any>();
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const startOutgoing = useCallStore((s) => s.startOutgoing);
  const { contacts, conversations, addContact, setCurrentConversation, fetchContacts } =
    useMessagingStore();

  const initialPeer: User | null = route.params?.peer || null;
  const userId: string | undefined = route.params?.userId || initialPeer?.id;
  const conversationId: string | undefined = route.params?.conversationId;

  const [peer, setPeer] = useState<User | null>(initialPeer);
  const [loading, setLoading] = useState(!initialPeer);
  const [adding, setAdding] = useState(false);

  const isContact = contacts.some((c) => c.contactUser?.id === peer?.id);

  const load = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    try {
      const res = await apiService.getUser(userId);
      const mapped = normalizePeer(res.data);
      if (mapped) setPeer(mapped);
    } catch {
      if (!initialPeer) Alert.alert('Error', 'Could not load contact');
    } finally {
      setLoading(false);
    }
  }, [userId, initialPeer]);

  useEffect(() => {
    fetchContacts();
    load();
  }, [load, fetchContacts]);

  const openChat = () => {
    if (!peer) return;
    const existing = conversations.find(
      (c) =>
        (c.type !== 'Group' && c.peer?.id === peer.id) ||
        c.user1?.id === peer.id ||
        c.user2?.id === peer.id
    );
    if (existing) {
      setCurrentConversation(existing);
      navigation.navigate('Chat', { conversation: existing, peer });
      return;
    }
    setCurrentConversation(null);
    navigation.navigate('Chat', { peer });
  };

  const startCall = (type: 'Voice' | 'Video') => {
    if (!peer) return;
    if (!isWebRtcAvailable()) {
      Alert.alert('Calls unavailable', getWebRtcUnavailableReason());
      return;
    }
    startOutgoing(peer.id, type, conversationId);
  };

  const handleAddContact = async () => {
    if (!peer || isContact) return;
    setAdding(true);
    try {
      await addContact(peer.id);
      Alert.alert('Added', `${peer.fullName} is now in your contacts`);
    } catch {
      Alert.alert('Error', 'Could not add contact');
    } finally {
      setAdding(false);
    }
  };

  const handleBlock = () => {
    if (!peer) return;
    Alert.alert(
      'Block contact',
      `Block ${peer.fullName}? They won’t be able to message you, call you, or see your status.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block',
          style: 'destructive',
          onPress: async () => {
            try {
              const res = await apiService.blockUser(peer.id);
              if (!res.data?.success) throw new Error(res.data?.message);
              await fetchContacts();
              Alert.alert('Blocked', `${peer.fullName} is blocked.`);
              navigation.goBack();
            } catch {
              Alert.alert('Error', 'Could not block this user');
            }
          },
        },
      ]
    );
  };

  const handleReport = () => {
    if (!peer) return;
    Alert.alert('Report', 'Why are you reporting this contact?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Spam',
        onPress: () => submitReport('Spam'),
      },
      {
        text: 'Harassment',
        onPress: () => submitReport('Harassment'),
      },
      {
        text: 'Other',
        onPress: () => submitReport('Other'),
      },
    ]);
  };

  const submitReport = async (reason: string) => {
    if (!peer) return;
    try {
      const res = await apiService.reportUser(peer.id, reason);
      Alert.alert(
        res.data?.success ? 'Submitted' : 'Error',
        res.data?.message || (res.data?.success ? 'Thanks for your report.' : 'Could not submit report')
      );
    } catch {
      Alert.alert('Error', 'Could not submit report');
    }
  };

  if (loading && !peer) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  if (!peer) {
    return (
      <View style={styles.centered}>
        <Text style={styles.empty}>Contact not found</Text>
      </View>
    );
  }

  const presence = peer.isOnline
    ? 'Online'
    : formatLastSeen(peer.lastSeenAt);

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={{ paddingBottom: 40 + insets.bottom }}
    >
      <View style={styles.hero}>
        <Avatar name={peer.fullName || '?'} size={112} uri={peer.profilePictureUrl} />
        <Text style={styles.name}>{peer.fullName}</Text>
        <Text style={styles.status}>
          {peer.status?.trim() || APP_DEFAULT_STATUS}
        </Text>
        <Text style={styles.presence}>{presence}</Text>
      </View>

      <View style={styles.actions}>
        <PressScale style={styles.actionBtn} onPress={openChat}>
          <View style={styles.actionIcon}>
            <Icon name="chatbubble" size={22} color={colors.primary} />
          </View>
          <Text style={styles.actionLabel}>Message</Text>
        </PressScale>
        <PressScale style={styles.actionBtn} onPress={() => startCall('Voice')}>
          <View style={styles.actionIcon}>
            <Icon name="call" size={22} color={colors.primary} />
          </View>
          <Text style={styles.actionLabel}>Voice</Text>
        </PressScale>
        <PressScale style={styles.actionBtn} onPress={() => startCall('Video')}>
          <View style={styles.actionIcon}>
            <Icon name="videocam" size={22} color={colors.primary} />
          </View>
          <Text style={styles.actionLabel}>Video</Text>
        </PressScale>
      </View>

      <View style={styles.card}>
        <View style={styles.row}>
          <Icon name="call-outline" size={20} color={colors.primary} />
          <View style={styles.rowBody}>
            <Text style={styles.label}>Phone</Text>
            <Text style={styles.value}>{peer.phoneNumber || '—'}</Text>
          </View>
        </View>
        <View style={styles.row}>
          <Icon name="happy-outline" size={20} color={colors.primary} />
          <View style={styles.rowBody}>
            <Text style={styles.label}>Status</Text>
            <Text style={styles.value}>
              {peer.status?.trim() || 'No status set'}
            </Text>
          </View>
        </View>
      </View>

      <PressScale
        style={styles.linkCard}
        onPress={() =>
          navigation.navigate('SafetyNumber', {
            peerUserId: peer.id,
            peerName: peer.fullName,
          })
        }
      >
        <Icon name="shield-checkmark-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Verify safety number</Text>
          <Text style={styles.value}>Confirm end-to-end encryption</Text>
        </View>
        <Icon name="chevron-forward" size={18} color={colors.textSecondary} />
      </PressScale>

      {!isContact ? (
        <PressScale
          style={[styles.linkCard, adding && { opacity: 0.6 }]}
          onPress={handleAddContact}
          disabled={adding}
        >
          <Icon name="person-add-outline" size={20} color={colors.primary} />
          <View style={styles.rowBody}>
            <Text style={styles.label}>Add to contacts</Text>
            <Text style={styles.value}>Save this person for quick access</Text>
          </View>
        </PressScale>
      ) : null}

      <PressScale style={styles.linkCard} onPress={handleReport}>
        <Icon name="flag-outline" size={20} color={colors.warning || colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Report</Text>
          <Text style={styles.value}>Send a report to {APP_NAME} for review</Text>
        </View>
      </PressScale>

      <PressScale style={styles.linkCard} onPress={handleBlock}>
        <Icon name="hand-left-outline" size={20} color={colors.danger} />
        <View style={styles.rowBody}>
          <Text style={[styles.label, { color: colors.danger }]}>Block</Text>
          <Text style={styles.value}>Stop messages, calls, and status</Text>
        </View>
      </PressScale>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.canvas },
  empty: { ...typography.body, color: colors.textSecondary },
  hero: { alignItems: 'center', paddingVertical: spacing.xl, paddingHorizontal: spacing.lg },
  name: { ...typography.title, color: colors.text, marginTop: spacing.md },
  status: {
    ...typography.body,
    color: colors.textSecondary,
    marginTop: 6,
    textAlign: 'center',
  },
  presence: { ...typography.caption, color: colors.online, marginTop: 8 },
  actions: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: spacing.xl,
    marginBottom: spacing.lg,
  },
  actionBtn: { alignItems: 'center', gap: 6 },
  actionIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  actionLabel: { ...typography.caption, color: colors.primary },
  card: {
    marginHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    padding: spacing.lg,
  },
  linkCard: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    padding: spacing.lg,
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
  },
  row: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', paddingVertical: 10 },
  rowBody: { flex: 1 },
  label: { ...typography.caption, color: colors.textSecondary, marginBottom: 2 },
  value: { ...typography.body, color: colors.text },
});

export default ContactInfoScreen;
