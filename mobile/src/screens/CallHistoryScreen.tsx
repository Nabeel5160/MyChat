import React, { useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  RefreshControl,
  ActivityIndicator,
} from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCallStore, CallSessionInfo } from '../store/callStore';
import {
  isExpoGo,
  isWebRtcAvailable,
  getWebRtcUnavailableReason,
} from '../services/webrtc';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { PressScale } from '../components/PressScale';
import { colors, radii, spacing, typography } from '../theme/tokens';

const CallHistoryScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const { history, fetchHistory, startOutgoing, webrtcReady } = useCallStore();
  const [loading, setLoading] = React.useState(false);

  useFocusEffect(
    useCallback(() => {
      setLoading(true);
      fetchHistory().finally(() => setLoading(false));
    }, [])
  );

  const timeFor = (item: CallSessionInfo) => {
    const d = new Date(item.startedAt);
    return d.toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const callback = (item: CallSessionInfo) => {
    const peerId = item.peer?.id;
    if (!peerId) return;
    startOutgoing(peerId, item.type === 'Video' ? 'Video' : 'Voice', item.conversationId);
  };

  const statusTone = (status: string) => {
    const s = (status || '').toLowerCase();
    if (s.includes('miss')) return colors.danger;
    if (s.includes('declin') || s.includes('cancel')) return colors.warning;
    return colors.success;
  };

  if (isExpoGo() || (!webrtcReady && !isWebRtcAvailable())) {
    return (
      <View style={[styles.centered, { paddingBottom: 100 + insets.bottom }]}>
        <View style={styles.banner}>
          <Icon name="construct" size={28} color={colors.primary} />
          <Text style={styles.warnTitle}>Dev Client required</Text>
          <Text style={styles.warnBody}>{getWebRtcUnavailableReason()}</Text>
          <Text style={styles.warnHint}>After installing: npx expo start --dev-client</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {loading && history.length === 0 ? (
        <View style={styles.centered}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : (
        <FlatList
          data={history}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingBottom: 120 + insets.bottom, paddingTop: spacing.sm }}
          refreshControl={
            <RefreshControl refreshing={loading} onRefresh={fetchHistory} colors={[colors.primary]} />
          }
          ListEmptyComponent={
            <Text style={styles.empty}>No calls yet. Start one from a chat.</Text>
          }
          renderItem={({ item }) => {
            const name = item.peer?.fullName || 'Unknown';
            const incoming = item.direction === 'Incoming';
            return (
              <PressScale style={styles.row} onPress={() => callback(item)}>
                <Avatar name={name} size={48} />
                <View style={{ flex: 1, marginLeft: spacing.md }}>
                  <Text style={styles.title} numberOfLines={1}>
                    {name}
                  </Text>
                  <View style={styles.metaRow}>
                    <Icon
                      name={incoming ? 'arrow-down' : 'arrow-up'}
                      size={14}
                      color={statusTone(item.status)}
                    />
                    <Text style={[styles.chip, { color: statusTone(item.status) }]}>
                      {item.status}
                    </Text>
                    <Text style={styles.meta}>
                      · {item.type} · {timeFor(item)}
                      {item.durationSeconds != null ? ` · ${item.durationSeconds}s` : ''}
                    </Text>
                  </View>
                </View>
                <Icon
                  name={item.type === 'Video' ? 'videocam' : 'call'}
                  size={20}
                  color={colors.primary}
                />
              </PressScale>
            );
          }}
        />
      )}
      <PressScale
        style={[styles.searchBtn, { marginBottom: 88 + insets.bottom }]}
        onPress={() => navigation.navigate('Search')}
      >
        <Icon name="search" size={18} color={colors.textInverse} />
        <Text style={styles.searchText}>Find contact to call</Text>
      </PressScale>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  empty: { textAlign: 'center', color: colors.textSecondary, marginTop: 48, ...typography.body },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
  },
  title: { ...typography.label, fontSize: 16, color: colors.text },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, flexWrap: 'wrap' },
  chip: { ...typography.caption, fontWeight: '700' },
  meta: { ...typography.caption, color: colors.textSecondary },
  searchBtn: {
    marginHorizontal: spacing.lg,
    backgroundColor: colors.primary,
    borderRadius: radii.full,
    paddingVertical: 14,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
  },
  searchText: { ...typography.label, color: colors.textInverse },
  banner: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    padding: spacing.xl,
    alignItems: 'center',
    gap: 8,
    maxWidth: 360,
  },
  warnTitle: { ...typography.title, fontSize: 18, color: colors.text },
  warnBody: { textAlign: 'center', color: colors.textSecondary, lineHeight: 20, ...typography.body },
  warnHint: { marginTop: 8, color: colors.primary, ...typography.label, textAlign: 'center' },
});

export default CallHistoryScreen;
