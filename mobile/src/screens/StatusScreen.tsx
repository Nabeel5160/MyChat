import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  TextInput,
  Alert,
  ActivityIndicator,
  RefreshControl,
  Modal,
  Image,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { useAuthStore } from '../store/authStore';
import { StatusAuthor, useStatusStore, sameUserId } from '../store/statusStore';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { PressScale } from '../components/PressScale';
import { StatusStoryViewer } from '../components/StatusStoryViewer';
import { colors, radii, spacing, typography } from '../theme/tokens';
import { APP_NAME } from '../theme/branding';
import { guessMimeFromFileName } from '../services/api';

const StatusScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const { user } = useAuthStore();
  const { authors, isLoading, error, fetchFeed, createImageStatus, deleteStatus, isAuthorFullySeen } =
    useStatusStore();

  const [refreshing, setRefreshing] = useState(false);
  const [viewerAuthor, setViewerAuthor] = useState<StatusAuthor | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [pendingUri, setPendingUri] = useState<string | null>(null);
  const [pendingName, setPendingName] = useState('status.jpg');
  const [pendingMime, setPendingMime] = useState('image/jpeg');
  const [caption, setCaption] = useState('');
  const [posting, setPosting] = useState(false);

  const load = useCallback(async () => {
    try {
      await fetchFeed({
        selfName: user?.fullName,
        selfPhoto: user?.profilePictureUrl,
        selfUserId: user?.id,
      });
    } catch {
      /* error stored in statusStore */
    } finally {
      setRefreshing(false);
    }
  }, [fetchFeed, user?.fullName, user?.profilePictureUrl, user?.id]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  // Keep open viewer in sync with store (fresh signed media URLs after refetch).
  useEffect(() => {
    if (!viewerAuthor) return;
    const fresh = authors.find((a) => sameUserId(a.userId, viewerAuthor.userId));
    if (!fresh) {
      setViewerAuthor(null);
      return;
    }
    if (fresh !== viewerAuthor) setViewerAuthor(fresh);
  }, [authors, viewerAuthor]);

  const myAuthor = useMemo(
    () => authors.find((a) => sameUserId(a.userId, user?.id)) || null,
    [authors, user?.id]
  );
  const myLatestUri = myAuthor?.updates?.[myAuthor.updates.length - 1]?.mediaUrl;
  const contactAuthors = useMemo(
    () => authors.filter((a) => !sameUserId(a.userId, user?.id)),
    [authors, user?.id]
  );

  const openPicker = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Permission needed', 'Allow photo library access to post a status.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.85,
    });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    const name =
      asset.fileName ||
      `status-${Date.now()}.${(asset.uri.split('.').pop() || 'jpg').split('?')[0]}`;
    const mime =
      asset.mimeType && asset.mimeType !== 'application/octet-stream'
        ? asset.mimeType === 'image/jpg'
          ? 'image/jpeg'
          : asset.mimeType
        : guessMimeFromFileName(name);
    setPendingUri(asset.uri);
    setPendingName(name);
    setPendingMime(mime.startsWith('image/') ? mime : 'image/jpeg');
    setCaption('');
    setComposerOpen(true);
  };

  const submitStatus = async () => {
    if (!pendingUri) return;
    if (!user?.id) {
      Alert.alert('Error', 'Please sign in again, then post your status.');
      return;
    }
    setPosting(true);
    try {
      await createImageStatus(pendingUri, pendingName, pendingMime, caption.trim() || undefined, {
        userId: user.id,
        fullName: user.fullName,
        profilePictureUrl: user.profilePictureUrl,
      });
      setComposerOpen(false);
      setPendingUri(null);
      Alert.alert(
        'Status posted',
        `Visible to your contacts for 24 hours. Status photos are stored on ${APP_NAME} servers (not end-to-end encrypted). Tap My status to view.`
      );
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not post status');
    } finally {
      setPosting(false);
    }
  };

  const closeViewer = useCallback(() => setViewerAuthor(null), []);

  const ringColor = (author: StatusAuthor, isMine: boolean) => {
    if (isMine) return myAuthor ? colors.primary : colors.border;
    return isAuthorFullySeen(author) ? colors.border : colors.primary;
  };

  const renderAuthor = ({ item }: { item: StatusAuthor }) => {
    const seen = isAuthorFullySeen(item);
    return (
      <PressScale style={styles.row} onPress={() => setViewerAuthor(item)}>
        <View style={[styles.ring, { borderColor: seen ? colors.border : colors.primary }]}>
          {item.updates[item.updates.length - 1]?.mediaUrl ? (
            <Image
              source={{ uri: item.updates[item.updates.length - 1].mediaUrl }}
              style={styles.contactThumb}
            />
          ) : (
            <Avatar name={item.fullName || '?'} size={52} uri={item.profilePictureUrl} />
          )}
        </View>
        <View style={styles.rowBody}>
          <Text style={styles.name} numberOfLines={1}>
            {item.fullName}
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            {item.updates.length} update{item.updates.length === 1 ? '' : 's'} · tap to view
          </Text>
        </View>
        <Icon name="chevron-forward" size={18} color={colors.textSecondary} />
      </PressScale>
    );
  };

  return (
    <View style={[styles.container, { paddingBottom: 100 + insets.bottom }]}>
      <View style={styles.myCard}>
        <PressScale
          style={styles.myMain}
          onPress={() => {
            if (myAuthor) setViewerAuthor(myAuthor);
            else openPicker();
          }}
        >
          <View
            style={[
              styles.ring,
              {
                borderColor: ringColor(
                  myAuthor || { userId: '', fullName: '', updates: [] },
                  true
                ),
              },
            ]}
          >
            {myLatestUri ? (
              <Image source={{ uri: myLatestUri }} style={styles.myThumb} />
            ) : (
              <Avatar name={user?.fullName || '?'} size={56} uri={user?.profilePictureUrl} />
            )}
            <View style={styles.plusBadge}>
              <Icon name="add" size={14} color={colors.textInverse} />
            </View>
          </View>
          <View style={styles.myBody}>
            <Text style={styles.myLabel}>My status</Text>
            <Text style={styles.myHint}>
              {myAuthor
                ? `${myAuthor.updates.length} active · expires in 24h`
                : 'Tap to add a photo status'}
            </Text>
          </View>
        </PressScale>
        <PressScale style={styles.addBtn} onPress={openPicker}>
          <Icon name="camera-outline" size={22} color={colors.primary} />
        </PressScale>
      </View>

      <Text style={styles.section}>Recent updates</Text>
      <Text style={styles.hint}>
        Contacts only · expires in 24 hours. Status photos are stored on our servers and are not
        end-to-end encrypted (unlike chat).
      </Text>
      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      {isLoading && authors.length === 0 ? (
        <ActivityIndicator color={colors.primary} style={{ marginTop: 24 }} />
      ) : (
        <FlatList
          data={contactAuthors}
          keyExtractor={(a) => a.userId}
          renderItem={renderAuthor}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                load();
              }}
            />
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <Icon name="images-outline" size={36} color={colors.textSecondary} />
              <Text style={styles.emptyTitle}>No contact statuses</Text>
              <Text style={styles.emptyBody}>
                When contacts post a photo status, it shows here for 24 hours. Status is not
                end-to-end encrypted.
              </Text>
            </View>
          }
          contentContainerStyle={{ paddingBottom: 24 }}
        />
      )}

      <StatusStoryViewer
        visible={!!viewerAuthor}
        author={viewerAuthor}
        canDelete={sameUserId(viewerAuthor?.userId, user?.id)}
        onClose={closeViewer}
        onDelete={async (id) => {
          try {
            await deleteStatus(id);
            setViewerAuthor(null);
          } catch (e: any) {
            Alert.alert('Error', e?.message || 'Could not delete status');
          }
        }}
      />

      <Modal visible={composerOpen} animationType="slide" onRequestClose={() => setComposerOpen(false)}>
        <View style={[styles.composer, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 16 }]}>
          <View style={styles.composerHeader}>
            <PressScale onPress={() => !posting && setComposerOpen(false)}>
              <Text style={styles.cancel}>Cancel</Text>
            </PressScale>
            <Text style={styles.composerTitle}>New status</Text>
            <PressScale onPress={submitStatus} disabled={posting}>
              {posting ? (
                <ActivityIndicator color={colors.primary} />
              ) : (
                <Text style={styles.post}>Post</Text>
              )}
            </PressScale>
          </View>
          {pendingUri ? (
            <Image source={{ uri: pendingUri }} style={styles.preview} resizeMode="contain" />
          ) : null}
          <TextInput
            style={styles.captionInput}
            placeholder="Add a caption (optional)"
            placeholderTextColor={colors.textSecondary}
            value={caption}
            onChangeText={setCaption}
            maxLength={140}
            editable={!posting}
          />
          <Text style={styles.privacyNote}>
            Visible to your contacts for 24 hours. Photos are stored on {APP_NAME} servers — not
            end-to-end encrypted. Prefer chat for private photos.
          </Text>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas, paddingHorizontal: spacing.lg },
  myCard: {
    marginTop: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    padding: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  myMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14 },
  ring: {
    padding: 3,
    borderRadius: 999,
    borderWidth: 2.5,
  },
  myThumb: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.surfaceMuted },
  contactThumb: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.surfaceMuted },
  plusBadge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.surface,
  },
  myBody: { flex: 1 },
  myLabel: { ...typography.subtitle, color: colors.text },
  myHint: { ...typography.caption, color: colors.textSecondary, marginTop: 4 },
  addBtn: { padding: 8 },
  section: { ...typography.subtitle, color: colors.text, marginTop: spacing.xl, marginBottom: 4 },
  hint: { ...typography.caption, color: colors.textSecondary, marginBottom: spacing.md, lineHeight: 18 },
  errorText: { ...typography.caption, color: colors.danger, marginBottom: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    padding: spacing.md,
    marginBottom: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  rowBody: { flex: 1 },
  name: { ...typography.subtitle, color: colors.text },
  meta: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
  empty: { alignItems: 'center', marginTop: 40, gap: 10, paddingHorizontal: 24 },
  emptyTitle: { ...typography.subtitle, color: colors.text },
  emptyBody: { ...typography.body, color: colors.textSecondary, textAlign: 'center', lineHeight: 21 },
  composer: { flex: 1, backgroundColor: colors.canvas, paddingHorizontal: spacing.lg },
  composerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  composerTitle: { ...typography.subtitle, color: colors.text },
  cancel: { ...typography.body, color: colors.textSecondary },
  post: { ...typography.subtitle, color: colors.primary },
  preview: {
    flex: 1,
    width: '100%',
    backgroundColor: '#000',
    borderRadius: radii.md,
    marginBottom: spacing.md,
  },
  captionInput: {
    ...typography.body,
    color: colors.text,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    padding: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    marginBottom: spacing.sm,
  },
  privacyNote: {
    ...typography.caption,
    color: colors.textSecondary,
    lineHeight: 18,
    marginBottom: spacing.sm,
  },
});

export default StatusScreen;
