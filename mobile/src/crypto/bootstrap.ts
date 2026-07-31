import { Alert, Platform } from 'react-native';
import { apiService } from '../services/api';
import {
  ensureIdentity,
  generateAndStoreOneTimePreKeys,
  loadIdentity,
  type StoredIdentity,
} from './keyStore';

const OPK_TOPUP_THRESHOLD = 30;
const OPK_BATCH = 100;

/**
 * Bootstrap E2E keys on login: ensure stable identity, publish public bundle.
 * Does NOT regenerate identity on ordinary start. OPKs are topped up only when low
 * (avoids SecureStore / server bloat from uploading 100 keys every launch).
 */
export async function bootstrapE2EKeys(deviceName?: string): Promise<StoredIdentity> {
  const identity = await ensureIdentity();

  const body = {
    clientDeviceId: identity.clientDeviceId,
    deviceName:
      deviceName ||
      (Platform.OS === 'ios' ? 'iPhone' : Platform.OS === 'android' ? 'Android' : 'Mobile'),
    registrationId: identity.registrationId,
    identityKeyPublic: identity.identityPublic,
    signedPreKeyId: identity.signedPreKeyId,
    signedPreKeyPublic: identity.signedPreKeyPublic,
    signedPreKeySignature: identity.signedPreKeySignature,
    oneTimePreKeys: [] as { keyId: number; publicKey: string }[],
  };

  let res;
  try {
    res = await apiService.registerDeviceKeys(body);
  } catch (err: any) {
    const status = err?.response?.status;
    const detail = err?.response?.data?.errors || err?.response?.data?.message || err?.message;
    console.warn('E2E key register failed', status, detail);
    // Legacy identities may still hold a uint32 registrationId; ensureIdentity clamps, then retry once.
    if (status === 400) {
      const healed = await ensureIdentity();
      res = await apiService.registerDeviceKeys({
        ...body,
        registrationId: healed.registrationId,
      });
    } else {
      throw err;
    }
  }

  const data = res.data || {};
  if (data.warnReplaceIdentity || data.WarnReplaceIdentity) {
    const msg =
      data.message ||
      data.Message ||
      'This looks like a new or reset install. Old encrypted messages may stay locked on this device. Old device keys were deactivated so new chats encrypt to this phone.';
    // Deactivate zombie devices left by prior installs so peers stop fan-out to dead device ids
    // (fixes E2E envelope_missing_device spam on new messages after reinstall).
    try {
      const devices = await apiService.getMyDevices(identity.clientDeviceId);
      const list = Array.isArray(devices.data) ? devices.data : devices.data?.devices || [];
      for (const d of list) {
        const id = String(d.clientDeviceId || d.ClientDeviceId || '');
        const active = d.isActive ?? d.IsActive ?? true;
        const isCurrent = d.isCurrent ?? d.IsCurrent ?? id === identity.clientDeviceId;
        if (!id || isCurrent || !active) continue;
        try {
          await apiService.revokeDevice(id, identity.clientDeviceId);
          console.log('[E2E-PROCESS] revoked_stale_device', id);
        } catch (e: any) {
          console.warn('[E2E-ERROR] revoke_stale_device_failed', id, e?.message);
        }
      }
    } catch (e: any) {
      console.warn('[E2E-ERROR] list_devices_for_revoke_failed', e?.message);
    }
    setTimeout(() => {
      Alert.alert('New device detected', String(msg), [{ text: 'OK' }]);
    }, 600);
  }

  // Ensure OPK pool is healthy after (re)registration — first install or depleted stock.
  await replenishPreKeysIfNeeded();

  return identity;
}

/** Refresh OPKs when server stock is low (or missing after first register). */
export async function replenishPreKeysIfNeeded(): Promise<void> {
  const identity = await loadIdentity();
  if (!identity) return;
  try {
    const devices = await apiService.getMyDevices(identity.clientDeviceId);
    const list = Array.isArray(devices.data) ? devices.data : devices.data?.devices || [];
    const mine = list.find(
      (d: any) => (d.clientDeviceId || d.ClientDeviceId) === identity.clientDeviceId
    );
    const remaining = mine?.remainingOneTimePreKeys ?? mine?.RemainingOneTimePreKeys ?? 0;
    if (remaining >= OPK_TOPUP_THRESHOLD) return;
    const oneTimePreKeys = await generateAndStoreOneTimePreKeys(OPK_BATCH);
    await apiService.uploadOneTimePreKeys({
      clientDeviceId: identity.clientDeviceId,
      oneTimePreKeys,
    });
  } catch (e) {
    console.warn('OPK replenish failed', e);
  }
}
