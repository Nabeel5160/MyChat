import React, { useCallback, useMemo, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  TextInput,
  StyleSheet,
  Alert,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import {
  peopleForGroupPicker,
  useMessagingStore,
} from '../store/messagingStore';
import { useAuthStore } from '../store/authStore';
import { Avatar } from '../components/Avatar';
import { PressScale } from '../components/PressScale';
import { colors, radii, spacing, typography } from '../theme/tokens';

const CreateGroupScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const {
    contacts,
    conversations,
    fetchContacts,
    fetchConversations,
    createGroup,
    setCurrentConversation,
  } = useMessagingStore();
  const { user } = useAuthStore();
  const [title, setTitle] = useState('');
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [loadingMembers, setLoadingMembers] = useState(true);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      (async () => {
        setLoadingMembers(true);
        try {
          await Promise.all([fetchContacts(), fetchConversations()]);
        } finally {
          if (alive) setLoadingMembers(false);
        }
      })();
      return () => {
        alive = false;
      };
    }, [fetchContacts, fetchConversations])
  );

  const members = useMemo(
    () => peopleForGroupPicker(contacts, conversations, user?.id),
    [contacts, conversations, user?.id]
  );

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (u) =>
        (u.fullName || '').toLowerCase().includes(q) ||
        (u.phoneNumber || '').includes(q)
    );
  }, [members, filter]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCreate = async () => {
    if (!title.trim()) {
      Alert.alert('Group name required');
      return;
    }
    if (selected.size === 0) {
      Alert.alert('Pick at least one member');
      return;
    }
    setSaving(true);
    try {
      const group = await createGroup(title.trim(), Array.from(selected));
      setCurrentConversation(group);
      navigation.replace('Chat', { conversation: group });
    } catch (e: any) {
      Alert.alert('Could not create group', e?.message || 'Failed to create group');
    } finally {
      setSaving(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 64 : 0}
    >
      <View style={[styles.container, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
        <TextInput
          style={styles.titleInput}
          placeholder="Group name"
          placeholderTextColor={colors.textSecondary}
          value={title}
          onChangeText={setTitle}
          returnKeyType="done"
        />
        <Text style={styles.section}>Select members</Text>
        <TextInput
          style={styles.filterInput}
          placeholder="Filter by name or phone"
          placeholderTextColor={colors.textSecondary}
          value={filter}
          onChangeText={setFilter}
          returnKeyType="search"
          clearButtonMode="while-editing"
        />
        {loadingMembers ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator color={colors.primary} />
          </View>
        ) : (
          <FlatList
            style={styles.flex}
            data={filtered}
            keyExtractor={(item) => item.id}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              <View style={styles.emptyWrap}>
                <Text style={styles.emptyTitle}>
                  {members.length === 0
                    ? 'No people to add yet'
                    : 'No matches'}
                </Text>
                <Text style={styles.empty}>
                  {members.length === 0
                    ? 'Start a chat from Search, or save someone as a contact — then they will show up here.'
                    : 'Try a different name or phone number.'}
                </Text>
                {members.length === 0 ? (
                  <PressScale
                    style={styles.emptyBtn}
                    onPress={() => navigation.navigate('Search')}
                  >
                    <Text style={styles.emptyBtnText}>Go to Search</Text>
                  </PressScale>
                ) : null}
              </View>
            }
            renderItem={({ item }) => {
              const on = selected.has(item.id);
              return (
                <PressScale style={styles.row} onPress={() => toggle(item.id)}>
                  <View style={[styles.check, on && styles.checkOn]}>
                    {on ? <Text style={styles.checkMark}>✓</Text> : null}
                  </View>
                  <Avatar
                    name={item.fullName || '?'}
                    size={40}
                    uri={item.profilePictureUrl}
                  />
                  <View style={styles.rowBody}>
                    <Text style={styles.name}>{item.fullName}</Text>
                    <Text style={styles.phone}>{item.phoneNumber}</Text>
                  </View>
                </PressScale>
              );
            }}
          />
        )}
        <PressScale
          style={[styles.createBtn, saving && { opacity: 0.6 }]}
          onPress={handleCreate}
          disabled={saving}
        >
          {saving ? (
            <ActivityIndicator color={colors.textInverse} />
          ) : (
            <Text style={styles.createText}>Create group</Text>
          )}
        </PressScale>
      </View>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, backgroundColor: colors.canvas, padding: spacing.lg },
  titleInput: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    ...typography.body,
    color: colors.text,
    backgroundColor: colors.surface,
    marginBottom: spacing.md,
  },
  filterInput: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    ...typography.caption,
    color: colors.text,
    backgroundColor: colors.surface,
    marginBottom: spacing.sm,
  },
  section: {
    ...typography.label,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
  },
  loadingWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xl,
  },
  emptyWrap: { paddingVertical: spacing.lg },
  emptyTitle: {
    ...typography.subtitle,
    color: colors.text,
    marginBottom: spacing.xs,
  },
  empty: { ...typography.body, color: colors.textSecondary, marginBottom: spacing.md },
  emptyBtn: {
    alignSelf: 'flex-start',
    backgroundColor: colors.primary,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
  },
  emptyBtnText: {
    ...typography.label,
    color: colors.textInverse,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    gap: spacing.sm,
  },
  check: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  checkMark: { color: colors.textInverse, fontSize: 14, fontWeight: '700' },
  rowBody: { flex: 1 },
  name: { ...typography.subtitle, color: colors.text },
  phone: { ...typography.caption, color: colors.textSecondary },
  createBtn: {
    marginTop: spacing.md,
    backgroundColor: colors.primary,
    borderRadius: radii.md,
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  createText: {
    ...typography.label,
    color: colors.textInverse,
    fontSize: 16,
  },
});

export default CreateGroupScreen;
