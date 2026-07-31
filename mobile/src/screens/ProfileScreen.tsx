import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  Alert,
  ScrollView,
  Linking,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { useAuthStore } from '../store/authStore';
import { apiService } from '../services/api';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { PressScale } from '../components/PressScale';
import { colors, radii, spacing, typography } from '../theme/tokens';
import { APP_NAME, APP_DEFAULT_STATUS } from '../theme/branding';
import { getRuntimeLabel } from '../services/buildInfo';
import { describeSignalBackend, dumpE2eProcessLogs, clearE2eProcessLogs, dumpStatusProcessLogs, clearStatusProcessLogs, dumpVoiceProcessLogs, clearVoiceProcessLogs, dumpCallProcessLogs, clearCallProcessLogs, dumpGroupProcessLogs, clearGroupProcessLogs, syncAllDiagnosticsNow } from '../crypto';
import Constants from 'expo-constants';

const PRIVACY_URL =
  process.env.EXPO_PUBLIC_PRIVACY_URL || 'https://example.com/privacy';
const TERMS_URL = process.env.EXPO_PUBLIC_TERMS_URL || 'https://example.com/terms';

const ProfileScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const { user, isLoading, updateProfile, logout } = useAuthStore();
  const [fullName, setFullName] = useState(user?.fullName || '');
  const [status, setStatus] = useState(user?.status || '');
  const [isEditing, setIsEditing] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const openLegal = async (url: string, label: string) => {
    try {
      const can = await Linking.canOpenURL(url);
      if (!can) {
        Alert.alert(label, url);
        return;
      }
      await Linking.openURL(url);
    } catch {
      Alert.alert(label, url);
    }
  };

  const handleDeleteAccount = () => {
    Alert.alert(
      'Delete account',
      'This removes your profile, contacts, and status. Encrypted message history on other devices may remain undecryptable. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete forever',
          style: 'destructive',
          onPress: async () => {
            try {
              const res = await apiService.deleteAccount();
              if (!res.data?.success) throw new Error(res.data?.message);
              await logout();
              Alert.alert('Account deleted', `Your ${APP_NAME} account has been deleted.`);
            } catch (e: any) {
              Alert.alert('Error', e?.message || 'Could not delete account');
            }
          },
        },
      ]
    );
  };

  const handleSaveProfile = async () => {
    if (!fullName.trim()) {
      Alert.alert('Error', 'Full name cannot be empty');
      return;
    }
    try {
      await updateProfile(fullName, status);
      setIsEditing(false);
      Alert.alert('Success', 'Profile updated successfully');
    } catch {
      Alert.alert('Error', 'Failed to update profile');
    }
  };

  const handleChangePhoto = async () => {
    if (!user) return;
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Permission needed', 'Allow photo library access to change your picture.');
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.8,
      allowsEditing: true,
      aspect: [1, 1],
    });
    if (picked.canceled || !picked.assets?.[0]?.uri) return;

    const asset = picked.assets[0];
    const uri = asset.uri;
    const fileName = asset.fileName || `profile-${Date.now()}.jpg`;
    const mime =
      asset.mimeType ||
      (fileName.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');

    setUploadingPhoto(true);
    try {
      const uploaded = await apiService.uploadMedia(uri, fileName, mime);
      const url = uploaded.data?.url ?? uploaded.data?.Url;
      if (!url) throw new Error('Upload failed');
      await updateProfile(user.fullName, user.status || '', String(url));
      Alert.alert('Updated', 'Profile photo saved');
    } catch {
      Alert.alert('Error', 'Could not update profile photo');
    } finally {
      setUploadingPhoto(false);
    }
  };

  if (!user) {
    return (
      <View style={styles.container}>
        <Text style={styles.value}>Loading...</Text>
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={{ paddingBottom: 120 + insets.bottom }}
    >
      <View style={styles.hero}>
        <PressScale onPress={handleChangePhoto} disabled={uploadingPhoto || isLoading}>
          <Avatar name={user.fullName || '?'} size={88} uri={user.profilePictureUrl} />
        </PressScale>
        <PressScale
          style={styles.photoLink}
          onPress={handleChangePhoto}
          disabled={uploadingPhoto || isLoading}
        >
          <Icon name="camera-outline" size={16} color={colors.primary} />
          <Text style={styles.photoLinkText}>
            {uploadingPhoto ? 'Uploading…' : 'Change photo'}
          </Text>
        </PressScale>
        <Text style={styles.heroName}>{user.fullName}</Text>
        <Text style={styles.heroStatus}>{user.status || APP_DEFAULT_STATUS}</Text>
      </View>

      <View style={styles.card}>
        <View style={styles.row}>
          <Icon name="call-outline" size={20} color={colors.primary} />
          <View style={styles.rowBody}>
            <Text style={styles.label}>Phone</Text>
            <Text style={styles.value}>{user.phoneNumber}</Text>
          </View>
        </View>

        {isEditing ? (
          <>
            <View style={styles.row}>
              <Icon name="person-outline" size={20} color={colors.primary} />
              <View style={styles.rowBody}>
                <Text style={styles.label}>Full name</Text>
                <TextInput
                  style={styles.input}
                  value={fullName}
                  onChangeText={setFullName}
                  editable={!isLoading}
                />
              </View>
            </View>
            <View style={styles.row}>
              <Icon name="happy-outline" size={20} color={colors.primary} />
              <View style={styles.rowBody}>
                <Text style={styles.label}>Status</Text>
                <TextInput
                  style={styles.input}
                  value={status}
                  onChangeText={setStatus}
                  editable={!isLoading}
                />
              </View>
            </View>
            <PressScale style={styles.button} onPress={handleSaveProfile}>
              <Text style={styles.buttonText}>Save</Text>
            </PressScale>
            <PressScale onPress={() => setIsEditing(false)}>
              <Text style={styles.linkText}>Cancel</Text>
            </PressScale>
          </>
        ) : (
          <>
            <View style={styles.row}>
              <Icon name="person-outline" size={20} color={colors.primary} />
              <View style={styles.rowBody}>
                <Text style={styles.label}>Full name</Text>
                <Text style={styles.value}>{user.fullName}</Text>
              </View>
            </View>
            <View style={styles.row}>
              <Icon name="happy-outline" size={20} color={colors.primary} />
              <View style={styles.rowBody}>
                <Text style={styles.label}>Status</Text>
                <Text style={styles.value}>{user.status || 'No status'}</Text>
              </View>
            </View>
            <PressScale style={styles.button} onPress={() => setIsEditing(true)}>
              <Icon name="create-outline" size={18} color={colors.textInverse} />
              <Text style={styles.buttonText}>Edit profile</Text>
            </PressScale>
          </>
        )}
      </View>

      <PressScale
        style={styles.e2eCard}
        onPress={() => {
          const parent = navigation.getParent();
          if (parent) parent.navigate('Search');
          else navigation.navigate('Search');
        }}
      >
        <Icon name="people-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Contacts &amp; search</Text>
          <Text style={styles.value}>Find people and add contacts</Text>
        </View>
      </PressScale>

      <PressScale
        style={styles.e2eCard}
        onPress={() => navigation.navigate('Status')}
      >
        <Icon name="ellipse-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Status</Text>
          <Text style={styles.value}>{user.status?.trim() || 'Set what contacts see about you'}</Text>
        </View>
      </PressScale>

      <PressScale
        style={styles.e2eCard}
        onPress={() =>
          Alert.alert(
            'End-to-end encryption',
            `Private keys stay on this device only — ${APP_NAME} never backs them up to the server. Reinstalling or clearing app data creates a new identity; older encrypted messages cannot be read. New chats encrypt when both users have keys. Open a chat and tap the shield to verify a safety number.`
          )
        }
      >
        <Icon name="lock-closed-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Encryption</Text>
          <Text style={styles.value}>Keys on device only · no cloud backup</Text>
          <Text style={[styles.value, { marginTop: 4, color: colors.textSecondary, fontSize: 13 }]}>
            Backend: {describeSignalBackend().label}
          </Text>
        </View>
      </PressScale>

      <PressScale
        style={styles.e2eCard}
        onPress={() => {
          const parent = navigation.getParent();
          if (parent) parent.navigate('Devices');
          else navigation.navigate('Devices');
        }}
      >
        <Icon name="phone-portrait-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Linked devices</Text>
          <Text style={styles.value}>Manage devices, link codes, and revoke</Text>
        </View>
      </PressScale>

      <PressScale style={styles.e2eCard} onPress={() => openLegal(PRIVACY_URL, 'Privacy policy')}>
        <Icon name="document-text-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Privacy policy</Text>
          <Text style={styles.value}>How {APP_NAME} handles your data</Text>
        </View>
      </PressScale>

      <PressScale style={styles.e2eCard} onPress={() => openLegal(TERMS_URL, 'Terms of service')}>
        <Icon name="reader-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Terms of service</Text>
          <Text style={styles.value}>Rules for using {APP_NAME}</Text>
        </View>
      </PressScale>

      <View style={styles.e2eCard}>
        <Icon name="information-circle-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Build</Text>
          <Text style={styles.value}>{getRuntimeLabel()}</Text>
          <Text style={[styles.value, { marginTop: 4, color: colors.textSecondary, fontSize: 13 }]}>
            v{Constants.expoConfig?.version || '1.0.0'}
          </Text>
        </View>
      </View>

      <PressScale
        style={styles.e2eCard}
        onPress={async () => {
          const dump = await dumpE2eProcessLogs(60);
          console.log('[E2E-PROCESS] dump_requested\n' + dump);
          syncAllDiagnosticsNow().catch(() => {});
          Alert.alert(
            'E2E process logs',
            dump.length > 900 ? dump.slice(-900) : dump,
            [
              {
                text: 'Clear',
                style: 'destructive',
                onPress: () => {
                  clearE2eProcessLogs().catch(() => {});
                },
              },
              { text: 'OK' },
            ]
          );
        }}
      >
        <Icon name="bug-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>E2E process logs</Text>
          <Text style={styles.value}>Show / clear recent decrypt pipeline logs</Text>
        </View>
      </PressScale>

      <PressScale
        style={styles.e2eCard}
        onPress={async () => {
          const dump = await dumpGroupProcessLogs(60);
          console.log('[GROUP-PROCESS] dump_requested\n' + dump);
          syncAllDiagnosticsNow().catch(() => {});
          Alert.alert(
            'Group process logs',
            dump.length > 900 ? dump.slice(-900) : dump,
            [
              {
                text: 'Clear',
                style: 'destructive',
                onPress: () => {
                  clearGroupProcessLogs().catch(() => {});
                },
              },
              { text: 'OK' },
            ]
          );
        }}
      >
        <Icon name="people-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Group process logs</Text>
          <Text style={styles.value}>Show / clear create-group and membership logs</Text>
        </View>
      </PressScale>

      <PressScale
        style={styles.e2eCard}
        onPress={async () => {
          const dump = await dumpStatusProcessLogs(60);
          console.log('[STATUS-PROCESS] dump_requested\n' + dump);
          syncAllDiagnosticsNow().catch(() => {});
          Alert.alert(
            'Status process logs',
            dump.length > 900 ? dump.slice(-900) : dump,
            [
              {
                text: 'Clear',
                style: 'destructive',
                onPress: () => {
                  clearStatusProcessLogs().catch(() => {});
                },
              },
              { text: 'OK' },
            ]
          );
        }}
      >
        <Icon name="images-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Status process logs</Text>
          <Text style={styles.value}>Show / clear recent status feed & viewer logs</Text>
        </View>
      </PressScale>

      <PressScale
        style={styles.e2eCard}
        onPress={async () => {
          const dump = await dumpVoiceProcessLogs(60);
          console.log('[VOICE-PROCESS] dump_requested\n' + dump);
          syncAllDiagnosticsNow().catch(() => {});
          Alert.alert(
            'Voice process logs',
            dump.length > 900 ? dump.slice(-900) : dump,
            [
              {
                text: 'Clear',
                style: 'destructive',
                onPress: () => {
                  clearVoiceProcessLogs().catch(() => {});
                },
              },
              { text: 'OK' },
            ]
          );
        }}
      >
        <Icon name="mic-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Voice process logs</Text>
          <Text style={styles.value}>Show / clear recent voice record & play logs</Text>
        </View>
      </PressScale>

      <PressScale
        style={styles.e2eCard}
        onPress={async () => {
          const dump = await dumpCallProcessLogs(60);
          console.log('[CALL-PROCESS] dump_requested\n' + dump);
          syncAllDiagnosticsNow().catch(() => {});
          Alert.alert(
            'Call process logs',
            dump.length > 900 ? dump.slice(-900) : dump,
            [
              {
                text: 'Clear',
                style: 'destructive',
                onPress: () => {
                  clearCallProcessLogs().catch(() => {});
                },
              },
              { text: 'OK' },
            ]
          );
        }}
      >
        <Icon name="call-outline" size={20} color={colors.primary} />
        <View style={styles.rowBody}>
          <Text style={styles.label}>Call process logs</Text>
          <Text style={styles.value}>Show / clear WebRTC / ICE / accept pipeline logs</Text>
        </View>
      </PressScale>

      <PressScale style={styles.logoutButton} onPress={() => logout()}>
        <Icon name="log-out-outline" size={18} color={colors.danger} />
        <Text style={styles.logoutText}>Logout</Text>
      </PressScale>

      <PressScale style={[styles.logoutButton, { marginTop: spacing.sm }]} onPress={handleDeleteAccount}>
        <Icon name="trash-outline" size={18} color={colors.danger} />
        <Text style={styles.logoutText}>Delete account</Text>
      </PressScale>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  hero: { alignItems: 'center', paddingVertical: spacing.xl },
  photoLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: spacing.sm,
  },
  photoLinkText: { ...typography.subtitle, color: colors.primary },
  heroName: { ...typography.title, color: colors.text, marginTop: spacing.md },
  heroStatus: {
    ...typography.body,
    color: colors.textSecondary,
    marginTop: 6,
    textAlign: 'center',
    paddingHorizontal: 32,
  },
  card: {
    marginHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    padding: spacing.lg,
    gap: 4,
  },
  e2eCard: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    padding: spacing.lg,
    flexDirection: 'row',
    gap: 12,
    alignItems: 'flex-start',
  },
  row: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', paddingVertical: 10 },
  rowBody: { flex: 1 },
  label: { ...typography.caption, color: colors.textSecondary, marginBottom: 2 },
  value: { ...typography.body, color: colors.text },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radii.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    ...typography.body,
    color: colors.text,
    backgroundColor: colors.surfaceMuted,
  },
  button: {
    backgroundColor: colors.primary,
    borderRadius: radii.md,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 12,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
  },
  buttonText: { ...typography.label, color: colors.textInverse },
  linkText: { ...typography.body, color: colors.primary, textAlign: 'center', marginTop: 12 },
  logoutButton: {
    margin: spacing.lg,
    borderWidth: 1.5,
    borderColor: colors.danger,
    borderRadius: radii.md,
    paddingVertical: 14,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.surface,
  },
  logoutText: { ...typography.label, color: colors.danger },
});

export default ProfileScreen;
