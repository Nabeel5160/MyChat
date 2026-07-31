import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
  Alert,
  TextInput,
  Share,
  RefreshControl,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiService } from '../services/api';
import { getLocalDeviceId } from '../crypto';
import { Icon } from '../components/Icon';
import { PressScale } from '../components/PressScale';
import { colors, radii, spacing, typography } from '../theme/tokens';
import { APP_NAME } from '../theme/branding';

type DeviceRow = {
  clientDeviceId: string;
  deviceName?: string;
  isActive: boolean;
  isLinked: boolean;
  isCurrent: boolean;
  hasPushToken: boolean;
  remainingOneTimePreKeys: number;
  lastSeenAt?: string;
};

/**
 * Linked devices: list, revoke, create short link code, claim code on a new install.
 */
const DevicesScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [linkCode, setLinkCode] = useState<string | null>(null);
  const [linkExpires, setLinkExpires] = useState<string | null>(null);
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [claimInput, setClaimInput] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const id = await getLocalDeviceId();
    setCurrentId(id);
    const res = await apiService.getMyDevices(id || undefined);
    const raw = Array.isArray(res.data) ? res.data : [];
    setDevices(
      raw.map((d: any) => ({
        clientDeviceId: String(d.clientDeviceId ?? d.ClientDeviceId),
        deviceName: d.deviceName ?? d.DeviceName,
        isActive: !!(d.isActive ?? d.IsActive),
        isLinked: !!(d.isLinked ?? d.IsLinked),
        isCurrent: !!(d.isCurrent ?? d.IsCurrent),
        hasPushToken: !!(d.hasPushToken ?? d.HasPushToken),
        remainingOneTimePreKeys:
          d.remainingOneTimePreKeys ?? d.RemainingOneTimePreKeys ?? 0,
        lastSeenAt: d.lastSeenAt ?? d.LastSeenAt,
      }))
    );
  }, []);

  useEffect(() => {
    (async () => {
      try {
        await load();
      } catch (e: any) {
        Alert.alert('Error', e?.message || 'Could not load devices');
      } finally {
        setLoading(false);
      }
    })();
  }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const createLink = async () => {
    if (!currentId) return;
    setBusy(true);
    try {
      const res = await apiService.createDeviceLink(currentId);
      const code = res.data?.code ?? res.data?.Code;
      const exp = res.data?.expiresAt ?? res.data?.ExpiresAt;
      const qr = res.data?.qrPayload ?? res.data?.QrPayload;
      setLinkCode(code);
      setLinkExpires(exp);
      setQrPayload(qr || null);
    } catch (e: any) {
      Alert.alert(
        'Link failed',
        e?.response?.data?.message || e?.response?.data?.Message || e?.message || 'Could not create code'
      );
    } finally {
      setBusy(false);
    }
  };

  const shareLink = async () => {
    if (!linkCode) return;
    try {
      await Share.share({
        message: `${APP_NAME} device link code: ${linkCode}\nEnter this on your new device under Settings → Linked devices.\n\n${qrPayload || ''}`,
      });
    } catch {
      /* cancelled */
    }
  };

  const claimLink = async () => {
    if (!currentId || !claimInput.trim()) return;
    setBusy(true);
    try {
      await apiService.claimDeviceLink(claimInput.trim().toUpperCase(), currentId);
      setClaimInput('');
      await load();
      Alert.alert('Linked', 'This device is now confirmed on your account.');
    } catch (e: any) {
      Alert.alert(
        'Claim failed',
        e?.response?.data?.message || e?.response?.data?.Message || e?.message || 'Invalid code'
      );
    } finally {
      setBusy(false);
    }
  };

  const revoke = (device: DeviceRow) => {
    if (device.isCurrent) {
      Alert.alert('Not allowed', 'You cannot revoke the device you are using.');
      return;
    }
    Alert.alert(
      'Revoke device',
      `Stop "${device.deviceName || device.clientDeviceId}" from receiving new encrypted messages and push?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Revoke',
          style: 'destructive',
          onPress: async () => {
            if (!currentId) return;
            try {
              await apiService.revokeDevice(device.clientDeviceId, currentId);
              await load();
            } catch (e: any) {
              Alert.alert(
                'Revoke failed',
                e?.response?.data?.message || e?.response?.data?.Message || e?.message
              );
            }
          },
        },
      ]
    );
  };

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={colors.primary} size="large" />
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={{ padding: spacing.lg, paddingBottom: 40 + insets.bottom }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.title}>Linked devices</Text>
      <Text style={styles.subtitle}>
        Each install keeps its own private keys on-device (no cloud backup). Messages fan out to
        every active device. Revoked devices stop receiving new ciphertext and push.
      </Text>

      {devices.map((d) => (
        <View key={d.clientDeviceId} style={[styles.card, !d.isActive && styles.cardInactive]}>
          <View style={styles.cardHeader}>
            <Icon name={d.isCurrent ? 'phone-portrait' : 'laptop-outline'} size={22} color={colors.primary} />
            <View style={{ flex: 1 }}>
              <Text style={styles.deviceName}>
                {d.deviceName || 'Device'}
                {d.isCurrent ? ' · This device' : ''}
              </Text>
              <Text style={styles.meta} numberOfLines={1}>
                {d.clientDeviceId}
              </Text>
            </View>
          </View>
          <Text style={styles.meta}>
            {d.isActive ? 'Active' : 'Revoked'}
            {d.isLinked ? ' · Linked' : ' · Not confirmed'}
            {d.hasPushToken ? ' · Push on' : ''}
            {d.lastSeenAt
              ? ` · Seen ${new Date(d.lastSeenAt).toLocaleString([], {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}`
              : ''}
          </Text>
          {d.isActive && !d.isCurrent ? (
            <PressScale style={styles.revokeBtn} onPress={() => revoke(d)}>
              <Text style={styles.revokeText}>Revoke</Text>
            </PressScale>
          ) : null}
        </View>
      ))}

      <Text style={styles.section}>Link a new device</Text>
      <Text style={styles.subtitle}>
        On your primary phone, create a code. Sign in on the new phone, then enter the code here (or
        share the payload).
      </Text>

      <PressScale style={styles.primaryBtn} onPress={createLink} disabled={busy}>
        <Text style={styles.primaryBtnText}>{busy ? 'Working…' : 'Create link code'}</Text>
      </PressScale>

      {linkCode ? (
        <View style={styles.linkBox}>
          <Text style={styles.linkCode}>{linkCode}</Text>
          <Text style={styles.meta}>
            Expires{' '}
            {linkExpires
              ? new Date(linkExpires).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : 'soon'}
          </Text>
          <PressScale style={styles.secondaryBtn} onPress={shareLink}>
            <Text style={styles.secondaryBtnText}>Share code / QR payload</Text>
          </PressScale>
          {qrPayload ? (
            <Text style={styles.qrPayload} selectable>
              {qrPayload}
            </Text>
          ) : null}
        </View>
      ) : null}

      <Text style={styles.section}>Enter code on this device</Text>
      <TextInput
        style={styles.input}
        value={claimInput}
        onChangeText={setClaimInput}
        placeholder="ABC123"
        placeholderTextColor={colors.textSecondary}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={8}
      />
      <PressScale style={styles.secondaryBtn} onPress={claimLink} disabled={busy || !claimInput.trim()}>
        <Text style={styles.secondaryBtnText}>Confirm this device</Text>
      </PressScale>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.canvas },
  title: { ...typography.title, color: colors.text, marginBottom: 8 },
  subtitle: { ...typography.body, color: colors.textSecondary, lineHeight: 21, marginBottom: 16 },
  section: { ...typography.subtitle, color: colors.text, marginTop: 28, marginBottom: 8 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    padding: spacing.md,
    marginBottom: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  cardInactive: { opacity: 0.55 },
  cardHeader: { flexDirection: 'row', gap: 12, alignItems: 'center', marginBottom: 6 },
  deviceName: { ...typography.subtitle, color: colors.text },
  meta: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
  revokeBtn: { marginTop: 10, alignSelf: 'flex-start' },
  revokeText: { ...typography.caption, color: colors.danger, fontWeight: '700' },
  primaryBtn: {
    backgroundColor: colors.primary,
    borderRadius: radii.md,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryBtnText: { ...typography.subtitle, color: colors.textInverse },
  secondaryBtn: {
    marginTop: 10,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    paddingVertical: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  },
  secondaryBtnText: { ...typography.subtitle, color: colors.primary },
  linkBox: {
    marginTop: 14,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    padding: spacing.lg,
    alignItems: 'center',
  },
  linkCode: {
    fontFamily: 'PlusJakartaSans_700Bold',
    fontSize: 32,
    letterSpacing: 6,
    color: colors.text,
  },
  qrPayload: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 12,
    textAlign: 'center',
  },
  input: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    color: colors.text,
    ...typography.title,
    letterSpacing: 4,
    textAlign: 'center',
  },
});

export default DevicesScreen;
