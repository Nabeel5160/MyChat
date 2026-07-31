import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  FlatList,
  StyleSheet,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { apiService } from '../services/api';
import { useMessagingStore, User } from '../store/messagingStore';
import { useCallStore } from '../store/callStore';
import { isWebRtcAvailable, getWebRtcUnavailableReason } from '../services/webrtc';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { PressScale } from '../components/PressScale';
import { colors, radii, spacing, typography } from '../theme/tokens';

const SearchScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const startOutgoing = useCallStore((s) => s.startOutgoing);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const { addContact, contacts, fetchContacts, conversations, setCurrentConversation } =
    useMessagingStore();

  useEffect(() => {
    fetchContacts();
  }, []);

  const openChatWithUser = (peer: User) => {
    const existing = conversations.find(
      (c) =>
        (c.type !== 'Group' && c.peer?.id === peer.id) ||
        c.user1?.id === peer.id ||
        c.user2?.id === peer.id
    );

    const go = (params: object) => {
      const parent = navigation.getParent();
      if (parent) parent.navigate('Chat', params);
      else navigation.navigate('Chat', params);
    };

    if (existing) {
      setCurrentConversation(existing);
      go({ conversation: existing, peer });
      return;
    }

    setCurrentConversation(null);
    go({ peer });
  };

  const openContactInfo = (peer: User) => {
    const existing = conversations.find(
      (c) =>
        (c.type !== 'Group' && c.peer?.id === peer.id) ||
        c.user1?.id === peer.id ||
        c.user2?.id === peer.id
    );
    navigation.navigate('ContactInfo', {
      peer,
      userId: peer.id,
      conversationId: existing?.id,
    });
  };

  const startCall = (peer: User, type: 'Voice' | 'Video') => {
    if (!isWebRtcAvailable()) {
      Alert.alert('Calls unavailable', getWebRtcUnavailableReason());
      return;
    }
    const existing = conversations.find(
      (c) =>
        (c.type !== 'Group' && c.peer?.id === peer.id) ||
        c.user1?.id === peer.id ||
        c.user2?.id === peer.id
    );
    startOutgoing(peer.id, type, existing?.id);
  };

  const handleSearch = async () => {
    if (!searchQuery.trim()) {
      setSearchResults([]);
      setHasSearched(false);
      return;
    }

    setIsLoading(true);
    setHasSearched(true);
    try {
      const response = await apiService.searchUsers(searchQuery);
      const users = (response.data.users || response.data.Users || [])
        .map((u: any) => ({
          id: String(u.id ?? u.Id ?? ''),
          phoneNumber: String(u.phoneNumber ?? u.PhoneNumber ?? ''),
          fullName: String(u.fullName ?? u.FullName ?? ''),
          status: u.status ?? u.Status,
          profilePictureUrl: u.profilePictureUrl ?? u.ProfilePictureUrl,
          lastSeenAt: u.lastSeenAt ?? u.LastSeenAt,
          isOnline: u.isOnline ?? u.IsOnline,
          createdAt: u.createdAt ?? u.CreatedAt ?? new Date().toISOString(),
        }))
        .filter((u: User) => !!u.id);
      setSearchResults(users);
    } catch (error) {
      console.error('Error searching users:', error);
      setSearchResults([]);
      Alert.alert('Error', 'Search failed. Check your connection.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleAddAndChat = async (peer: User) => {
    try {
      await addContact(peer.id);
    } catch {
      // already a contact is fine — still open chat
    }
    openChatWithUser(peer);
  };

  const renderUserItem = ({ item }: { item: User }) => (
    <View style={styles.userItem}>
      <PressScale style={styles.userInfo} onPress={() => openContactInfo(item)}>
        <Avatar name={item.fullName || '?'} size={48} uri={item.profilePictureUrl} />
        <View style={styles.userDetails}>
          <Text style={styles.userName}>{item.fullName}</Text>
          <Text style={styles.userPhone}>{item.phoneNumber}</Text>
          {item.status ? <Text style={styles.userStatus}>{item.status}</Text> : null}
        </View>
      </PressScale>
      <View style={styles.rowActions}>
        <PressScale style={styles.iconBtn} onPress={() => openContactInfo(item)}>
          <Icon name="information-circle-outline" size={22} color={colors.primary} />
        </PressScale>
        <PressScale style={styles.iconBtn} onPress={() => startCall(item, 'Voice')}>
          <Icon name="call" size={20} color={colors.primary} />
        </PressScale>
        <PressScale style={styles.iconBtn} onPress={() => startCall(item, 'Video')}>
          <Icon name="videocam" size={22} color={colors.primary} />
        </PressScale>
        <PressScale style={styles.chatButton} onPress={() => handleAddAndChat(item)}>
          <Text style={styles.chatButtonText}>Chat</Text>
        </PressScale>
      </View>
    </View>
  );

  const contactUsers: User[] = contacts
    .map((c) => c.contactUser)
    .filter(Boolean) as User[];

  const listData = hasSearched ? searchResults : contactUsers;

  return (
    <View style={styles.container}>
      <View style={styles.searchRow}>
        <TextInput
          style={styles.searchInput}
          placeholder="Search by name or phone..."
          placeholderTextColor={colors.textSecondary}
          value={searchQuery}
          onChangeText={setSearchQuery}
          onSubmitEditing={handleSearch}
          returnKeyType="search"
        />
        <PressScale style={styles.searchButton} onPress={handleSearch}>
          <Text style={styles.searchButtonText}>Search</Text>
        </PressScale>
      </View>

      <Text style={styles.sectionTitle}>
        {hasSearched ? 'Search results' : 'Your contacts — tap name for info, Chat to message'}
      </Text>

      {isLoading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : listData.length === 0 ? (
        <View style={styles.centered}>
          <Text style={styles.emptyText}>
            {hasSearched
              ? 'No users found'
              : 'No contacts yet. Search for a phone/name, then tap Chat.'}
          </Text>
        </View>
      ) : (
        <FlatList
          data={listData}
          renderItem={renderUserItem}
          keyExtractor={(item) => item.id}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  searchRow: {
    flexDirection: 'row',
    padding: spacing.md,
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  searchInput: {
    flex: 1,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radii.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    ...typography.body,
    color: colors.text,
    backgroundColor: colors.surfaceMuted,
  },
  searchButton: {
    backgroundColor: colors.primary,
    borderRadius: radii.sm,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  searchButtonText: { ...typography.label, color: colors.textInverse },
  sectionTitle: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    ...typography.caption,
    color: colors.textSecondary,
  },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  emptyText: { ...typography.body, color: colors.textSecondary, textAlign: 'center' },
  userItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    gap: 8,
  },
  userInfo: { flexDirection: 'row', alignItems: 'center', flex: 1, gap: 12 },
  userDetails: { flex: 1 },
  userName: { ...typography.label, fontSize: 16, color: colors.text },
  userPhone: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
  userStatus: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  iconBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatButton: {
    backgroundColor: colors.primary,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radii.full,
    marginLeft: 4,
  },
  chatButtonText: { ...typography.label, color: colors.textInverse },
});

export default SearchScreen;
