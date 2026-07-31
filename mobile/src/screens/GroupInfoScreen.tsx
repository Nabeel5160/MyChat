import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  Alert,
  FlatList,
  TextInput,
  Modal,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiService } from '../services/api';
import { useMessagingStore, User } from '../store/messagingStore';
import { useAuthStore } from '../store/authStore';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { PressScale } from '../components/PressScale';
import { colors, radii, spacing, typography } from '../theme/tokens';

type GroupMember = User & { role?: string };

const GroupInfoScreen: React.FC = () => {
  const route = useRoute<any>();
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const { user } = useAuthStore();
  const { contacts, fetchContacts, fetchConversations, setCurrentConversation } =
    useMessagingStore();

  const conversationId: string =
    route.params?.conversationId || route.params?.conversation?.id || '';
  const initialTitle: string =
    route.params?.conversation?.title || route.params?.title || 'Group';

  const [title, setTitle] = useState(initialTitle);
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState(initialTitle);
  const [addOpen, setAddOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const myRole = members.find((m) => m.id === user?.id)?.role;
  const canManage =
    myRole === 'Admin' || String(myRole || '').toLowerCase() === 'admin';

  const load = useCallback(async () => {
    if (!conversationId) return;
    setLoading(true);
    try {
      const res = await apiService.getGroup(conversationId);
      const data = res.data || {};
      setTitle(data.title || data.Title || initialTitle);
      setDraftTitle(data.title || data.Title || initialTitle);
      const list = (data.participants || data.Participants || []).map((p: any) => ({
        id: String(p.id ?? p.Id ?? ''),
        phoneNumber: String(p.phoneNumber ?? p.PhoneNumber ?? ''),
        fullName: String(p.fullName ?? p.FullName ?? 'Member'),
        status: p.status ?? p.Status,
        profilePictureUrl: p.profilePictureUrl ?? p.ProfilePictureUrl,
        lastSeenAt: p.lastSeenAt ?? p.LastSeenAt,
        isOnline: p.isOnline ?? p.IsOnline,
        createdAt: p.createdAt ?? p.CreatedAt ?? new Date().toISOString(),
        role: p.role ?? p.Role,
      })) as GroupMember[];
      setMembers(list.filter((m) => !!m.id));
    } catch {
      Alert.alert('Error', 'Could not load group');
    } finally {
      setLoading(false);
    }
  }, [conversationId, initialTitle]);

  useEffect(() => {
    fetchContacts();
    load();
  }, [load, fetchContacts]);

  const candidates = useMemo(() => {
    const memberIds = new Set(members.map((m) => m.id));
    return contacts
      .map((c) => c.contactUser)
      .filter((u): u is User => !!u && u.id !== user?.id && !memberIds.has(u.id));
  }, [contacts, members, user?.id]);

  const saveRename = async () => {
    if (!draftTitle.trim()) {
      Alert.alert('Name required');
      return;
    }
    setBusy(true);
    try {
      await apiService.updateGroup(conversationId, draftTitle.trim());
      setTitle(draftTitle.trim());
      setRenaming(false);
      await fetchConversations();
      const updated = useMessagingStore
        .getState()
        .conversations.find((c) => c.id === conversationId);
      if (updated) setCurrentConversation(updated);
    } catch {
      Alert.alert('Error', 'Could not rename group');
    } finally {
      setBusy(false);
    }
  };

  const addMember = async (memberId: string) => {
    setBusy(true);
    try {
      await apiService.addGroupMembers(conversationId, [memberId]);
      setAddOpen(false);
      await load();
      await fetchConversations();
    } catch {
      Alert.alert('Error', 'Could not add member');
    } finally {
      setBusy(false);
    }
  };

  const removeMember = (member: GroupMember) => {
    const isSelf = member.id === user?.id;
    if (!isSelf && !canManage) {
      Alert.alert('Not allowed', 'Only admins can remove other members');
      return;
    }
    Alert.alert(
      isSelf ? 'Leave group?' : 'Remove member?',
      isSelf
        ? 'You will leave this group.'
        : `Remove ${member.fullName} from the group?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: isSelf ? 'Leave' : 'Remove',
          style: 'destructive',
          onPress: async () => {
            setBusy(true);
            try {
              await apiService.removeGroupMember(conversationId, member.id);
              if (isSelf) {
                await fetchConversations();
                navigation.navigate('MainTabs');
                return;
              }
              await load();
              await fetchConversations();
            } catch {
              Alert.alert('Error', 'Could not remove member');
            } finally {
              setBusy(false);
            }
          },
        },
      ]
    );
  };

  const openMember = (member: GroupMember) => {
    if (member.id === user?.id) return;
    navigation.navigate('ContactInfo', { peer: member, userId: member.id });
  };

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingBottom: insets.bottom }]}>
      <View style={styles.hero}>
        <Avatar name={title || 'Group'} size={88} />
        {renaming ? (
          <View style={styles.renameRow}>
            <TextInput
              style={styles.renameInput}
              value={draftTitle}
              onChangeText={setDraftTitle}
              autoFocus
            />
            <PressScale style={styles.saveBtn} onPress={saveRename} disabled={busy}>
              <Text style={styles.saveBtnText}>Save</Text>
            </PressScale>
            <PressScale onPress={() => setRenaming(false)}>
              <Text style={styles.cancelText}>Cancel</Text>
            </PressScale>
          </View>
        ) : (
          <>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.subtitle}>{members.length} members</Text>
            {canManage ? (
              <PressScale style={styles.renameLink} onPress={() => setRenaming(true)}>
                <Icon name="create-outline" size={16} color={colors.primary} />
                <Text style={styles.renameLinkText}>Rename group</Text>
              </PressScale>
            ) : null}
          </>
        )}
      </View>

      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Members</Text>
        <PressScale
          style={styles.addBtn}
          onPress={() => setAddOpen(true)}
          disabled={busy}
        >
          <Icon name="person-add" size={16} color={colors.textInverse} />
          <Text style={styles.addBtnText}>Add</Text>
        </PressScale>
      </View>

      <FlatList
        data={members}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ paddingBottom: 24 }}
        renderItem={({ item }) => {
          const isAdmin = String(item.role || '').toLowerCase() === 'admin';
          const isSelf = item.id === user?.id;
          return (
            <PressScale style={styles.memberRow} onPress={() => openMember(item)}>
              <Avatar
                name={item.fullName || '?'}
                size={44}
                uri={item.profilePictureUrl}
              />
              <View style={styles.memberBody}>
                <Text style={styles.memberName}>
                  {item.fullName}
                  {isSelf ? ' (you)' : ''}
                </Text>
                <Text style={styles.memberMeta}>
                  {isAdmin ? 'Admin' : 'Member'}
                  {item.phoneNumber ? ` · ${item.phoneNumber}` : ''}
                </Text>
              </View>
              {(isSelf || canManage) ? (
                <PressScale
                  onPress={() => removeMember(item)}
                  hitSlop={12}
                  style={styles.removeBtn}
                >
                  <Icon
                    name={isSelf ? 'exit-outline' : 'close-circle-outline'}
                    size={22}
                    color={colors.danger}
                  />
                </PressScale>
              ) : null}
            </PressScale>
          );
        }}
      />

      <Modal visible={addOpen} animationType="slide" transparent>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, { paddingBottom: 24 + insets.bottom }]}>
            <Text style={styles.modalTitle}>Add from contacts</Text>
            {candidates.length === 0 ? (
              <Text style={styles.empty}>No contacts left to add</Text>
            ) : (
              <FlatList
                data={candidates}
                keyExtractor={(item) => item.id}
                style={{ maxHeight: 360 }}
                renderItem={({ item }) => (
                  <PressScale
                    style={styles.memberRow}
                    onPress={() => addMember(item.id)}
                    disabled={busy}
                  >
                    <Avatar
                      name={item.fullName || '?'}
                      size={40}
                      uri={item.profilePictureUrl}
                    />
                    <View style={styles.memberBody}>
                      <Text style={styles.memberName}>{item.fullName}</Text>
                      <Text style={styles.memberMeta}>{item.phoneNumber}</Text>
                    </View>
                    <Icon name="add-circle" size={24} color={colors.primary} />
                  </PressScale>
                )}
              />
            )}
            <PressScale style={styles.closeModal} onPress={() => setAddOpen(false)}>
              <Text style={styles.closeModalText}>Close</Text>
            </PressScale>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: colors.canvas,
  },
  hero: { alignItems: 'center', paddingVertical: spacing.xl, paddingHorizontal: spacing.lg },
  title: { ...typography.title, color: colors.text, marginTop: spacing.md },
  subtitle: { ...typography.caption, color: colors.textSecondary, marginTop: 4 },
  renameLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: spacing.md,
  },
  renameLinkText: { ...typography.subtitle, color: colors.primary },
  renameRow: { width: '100%', marginTop: spacing.md, gap: 8 },
  renameInput: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radii.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: colors.surface,
    ...typography.body,
    color: colors.text,
  },
  saveBtn: {
    backgroundColor: colors.primary,
    borderRadius: radii.md,
    paddingVertical: 12,
    alignItems: 'center',
  },
  saveBtnText: { ...typography.label, color: colors.textInverse },
  cancelText: { ...typography.body, color: colors.primary, textAlign: 'center' },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.sm,
  },
  sectionTitle: { ...typography.label, color: colors.textSecondary },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    borderRadius: radii.full,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  addBtnText: { ...typography.caption, color: colors.textInverse },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    padding: spacing.md,
  },
  memberBody: { flex: 1 },
  memberName: { ...typography.label, fontSize: 15, color: colors.text },
  memberMeta: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
  removeBtn: { padding: 4 },
  empty: { ...typography.body, color: colors.textSecondary, textAlign: 'center', padding: 24 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: colors.canvas,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    paddingTop: spacing.lg,
  },
  modalTitle: {
    ...typography.title,
    fontSize: 18,
    color: colors.text,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md,
  },
  closeModal: { padding: spacing.lg, alignItems: 'center' },
  closeModalText: { ...typography.subtitle, color: colors.primary },
});

export default GroupInfoScreen;
