import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
  TextInput,
  Alert,
  Share,
  Platform,
} from 'react-native';
import { useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  computeSafetyNumber,
  getLocalIdentityKey,
  formatSafetyNumberRows,
  safetyNumbersMatch,
  rememberPeerIdentityKey,
  resetSessionWithPeer,
} from '../crypto';
import { apiService } from '../services/api';
import { PressScale } from '../components/PressScale';
import { colors, radii, spacing, typography } from '../theme/tokens';
import { APP_NAME } from '../theme/branding';

/**
 * Safety number / fingerprint screen — compare out-of-band with your contact.
 */
const SafetyNumberScreen: React.FC = () => {
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const peerUserId: string = route.params?.peerUserId;
  const peerName: string = route.params?.peerName || 'Contact';
  const [number, setNumber] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [identityChanged, setIdentityChanged] = useState(false);
  const [compareInput, setCompareInput] = useState('');
  const [compareResult, setCompareResult] = useState<'idle' | 'match' | 'mismatch'>('idle');

  useEffect(() => {
    (async () => {
      try {
        const local = await getLocalIdentityKey();
        if (!local) throw new Error('Local keys not ready');
        const res = await apiService.getUserDeviceBundles(peerUserId, false);
        const devices = res.data?.devices || res.data?.Devices || [];
        const remote =
          devices[0]?.identityKeyPublic || devices[0]?.IdentityKeyPublic;
        if (!remote) throw new Error('Contact has no encryption keys yet');
        const remembered = await rememberPeerIdentityKey(peerUserId, String(remote));
        setIdentityChanged(remembered.changed);
        const sn = await computeSafetyNumber(local, String(remote));
        setNumber(sn);
      } catch (e: any) {
        setError(e?.message || 'Could not compute safety number');
      } finally {
        setLoading(false);
      }
    })();
  }, [peerUserId]);

  const onCompare = () => {
    if (!number || !compareInput.trim()) {
      setCompareResult('idle');
      return;
    }
    setCompareResult(safetyNumbersMatch(number, compareInput) ? 'match' : 'mismatch');
  };

  const onShare = async () => {
    if (!number) return;
    try {
      await Share.share({
        message: `${APP_NAME} safety number with ${peerName}:\n${number}`,
      });
    } catch {
      /* cancelled */
    }
  };

  const onResetSession = () => {
    Alert.alert(
      'Reset encrypted session',
      `Clear the local session with ${peerName}? The next message will establish a new key. Old messages may stay locked.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: async () => {
            try {
              await resetSessionWithPeer(peerUserId);
              Alert.alert('Session reset', 'Send a new message to re-establish encryption.');
            } catch (e: any) {
              Alert.alert('Reset failed', e?.message || 'Could not reset session');
            }
          },
        },
      ]
    );
  };

  const rows = number ? formatSafetyNumberRows(number) : [];

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={{ padding: spacing.lg, paddingBottom: 40 + insets.bottom }}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.title}>Safety number</Text>
      <Text style={styles.subtitle}>
        Compare this number with {peerName} in person or on a call. Matching numbers mean you share
        the same identity keys.
      </Text>

      {identityChanged ? (
        <View style={styles.warnBanner}>
          <Text style={styles.warnText}>
            {peerName}&apos;s encryption key changed. Verify this new safety number before trusting
            the chat.
          </Text>
        </View>
      ) : null}

      {loading ? (
        <ActivityIndicator color={colors.primary} style={{ marginTop: 32 }} />
      ) : error ? (
        <Text style={styles.error}>{error}</Text>
      ) : (
        <View style={styles.card}>
          {rows.map((row) => (
            <Text key={row} style={styles.numberRow} selectable>
              {row}
            </Text>
          ))}
        </View>
      )}

      {!loading && number ? (
        <>
          <Text style={styles.sectionLabel}>Compare their number</Text>
          <TextInput
            style={styles.input}
            placeholder="Paste or type their safety number"
            placeholderTextColor={colors.textSecondary}
            value={compareInput}
            onChangeText={(t) => {
              setCompareInput(t);
              setCompareResult('idle');
            }}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
          />
          <PressScale onPress={onCompare} style={styles.primaryBtn}>
            <Text style={styles.primaryBtnText}>Check match</Text>
          </PressScale>
          {compareResult === 'match' ? (
            <Text style={styles.matchOk}>Numbers match</Text>
          ) : compareResult === 'mismatch' ? (
            <Text style={styles.matchBad}>Numbers do not match — verify in person</Text>
          ) : null}

          <PressScale onPress={onShare} style={styles.secondaryBtn}>
            <Text style={styles.secondaryBtnText}>Share number</Text>
          </PressScale>
          <PressScale onPress={onResetSession} style={styles.secondaryBtn}>
            <Text style={[styles.secondaryBtnText, { color: colors.danger }]}>
              Reset encrypted session
            </Text>
          </PressScale>
        </>
      ) : null}

      <Text style={styles.hint}>
        Keys live only on your device. The server never sees private keys or message plaintext.
      </Text>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  title: { ...typography.title, color: colors.text, marginBottom: 8 },
  subtitle: { ...typography.body, color: colors.textSecondary, lineHeight: 22 },
  warnBanner: {
    marginTop: 16,
    backgroundColor: '#FBF0E0',
    borderRadius: radii.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.warning,
  },
  warnText: { ...typography.caption, color: colors.warning, lineHeight: 18 },
  card: {
    marginTop: 28,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    padding: spacing.lg,
  },
  numberRow: {
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
    fontSize: 16,
    letterSpacing: 1.2,
    lineHeight: 30,
    color: colors.text,
    textAlign: 'center',
  },
  sectionLabel: {
    ...typography.subtitle,
    color: colors.text,
    marginTop: 28,
    marginBottom: 8,
  },
  input: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    minHeight: 72,
    color: colors.text,
    ...typography.body,
    textAlignVertical: 'top',
  },
  primaryBtn: {
    marginTop: 12,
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
  matchOk: { ...typography.caption, color: colors.success, marginTop: 10, textAlign: 'center' },
  matchBad: { ...typography.caption, color: colors.danger, marginTop: 10, textAlign: 'center' },
  error: { ...typography.body, color: colors.danger, marginTop: 24 },
  hint: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 24,
    lineHeight: 18,
  },
});

export default SafetyNumberScreen;
