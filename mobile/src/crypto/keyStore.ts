import * as SecureStore from 'expo-secure-store';
import {
  fromBase64,
  generateIdentityKeyPair,
  generateOneTimePreKeys,
  generateRegistrationId,
  generateSignedPreKey,
  toBase64,
} from './naclUtil';
import type { SessionState } from './types';

const IDENTITY_KEY = 'qc_e2e_identity';
const DEVICE_ID_KEY = 'qc_e2e_device_id';
const OPK_PRIV_PREFIX = 'qc_e2e_opk_';
const SESSION_PREFIX = 'qc_e2e_sess_';
const SENDER_KEY_PREFIX = 'qc_e2e_sk_';
const NEXT_OPK_ID = 'qc_e2e_next_opk';

export type StoredIdentity = {
  clientDeviceId: string;
  registrationId: number;
  /** X25519 agreement keypair */
  identityPublic: string;
  identityPrivate: string;
  /** Ed25519 signing keypair (for signed prekeys) */
  signingPublic: string;
  signingPrivate: string;
  signedPreKeyId: number;
  signedPreKeyPublic: string;
  signedPreKeyPrivate: string;
  signedPreKeySignature: string;
};

async function setJson(key: string, value: unknown) {
  await SecureStore.setItemAsync(key, JSON.stringify(value));
}

async function getJson<T>(key: string): Promise<T | null> {
  const raw = await SecureStore.getItemAsync(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function getOrCreateClientDeviceId(): Promise<string> {
  let id = await SecureStore.getItemAsync(DEVICE_ID_KEY);
  if (!id) {
    id = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    await SecureStore.setItemAsync(DEVICE_ID_KEY, id);
  }
  return id;
}

export async function loadIdentity(): Promise<StoredIdentity | null> {
  return getJson<StoredIdentity>(IDENTITY_KEY);
}

export async function createAndStoreIdentity(): Promise<StoredIdentity> {
  const clientDeviceId = await getOrCreateClientDeviceId();
  const { agreement, signing } = generateIdentityKeyPair();
  const signedPreKeyId = 1;
  const spk = generateSignedPreKey(signing.secretKey, signedPreKeyId);
  const identity: StoredIdentity = {
    clientDeviceId,
    registrationId: generateRegistrationId(),
    identityPublic: toBase64(agreement.publicKey),
    identityPrivate: toBase64(agreement.secretKey),
    signingPublic: toBase64(signing.publicKey),
    signingPrivate: toBase64(signing.secretKey),
    signedPreKeyId,
    signedPreKeyPublic: toBase64(spk.keyPair.publicKey),
    signedPreKeyPrivate: toBase64(spk.keyPair.secretKey),
    signedPreKeySignature: toBase64(spk.signature),
  };
  await setJson(IDENTITY_KEY, identity);
  return identity;
}

/** ASP.NET RegisterDeviceKeysRequest.RegistrationId is Int32 — clamp legacy uint32 ids. */
function sanitizeRegistrationId(id: number): number {
  if (!Number.isFinite(id) || id <= 0 || id > 0x7fffffff) {
    return generateRegistrationId();
  }
  return id | 0;
}

export async function ensureIdentity(): Promise<StoredIdentity> {
  const existing = await loadIdentity();
  if (existing) {
    const fixed = sanitizeRegistrationId(existing.registrationId);
    if (fixed !== existing.registrationId) {
      const next = { ...existing, registrationId: fixed };
      await setJson(IDENTITY_KEY, next);
      return next;
    }
    return existing;
  }
  return createAndStoreIdentity();
}

export async function generateAndStoreOneTimePreKeys(count = 100): Promise<
  { keyId: number; publicKey: string }[]
> {
  const startRaw = await SecureStore.getItemAsync(NEXT_OPK_ID);
  const startId = startRaw ? parseInt(startRaw, 10) || 1 : 1;
  const pairs = generateOneTimePreKeys(startId, count);
  const published: { keyId: number; publicKey: string }[] = [];
  for (const p of pairs) {
    await SecureStore.setItemAsync(
      `${OPK_PRIV_PREFIX}${p.keyId}`,
      toBase64(p.keyPair.secretKey)
    );
    published.push({ keyId: p.keyId, publicKey: toBase64(p.keyPair.publicKey) });
  }
  await SecureStore.setItemAsync(NEXT_OPK_ID, String(startId + count));
  return published;
}

export async function loadOneTimePreKeyPrivate(keyId: number): Promise<Uint8Array | null> {
  const b64 = await SecureStore.getItemAsync(`${OPK_PRIV_PREFIX}${keyId}`);
  if (!b64) return null;
  return fromBase64(b64);
}

export async function deleteOneTimePreKeyPrivate(keyId: number) {
  await SecureStore.deleteItemAsync(`${OPK_PRIV_PREFIX}${keyId}`);
}

function sessionKey(remoteUserId: string, remoteDeviceId: string) {
  return `${SESSION_PREFIX}${remoteUserId}_${remoteDeviceId}`;
}

export async function saveSession(state: SessionState) {
  await setJson(sessionKey(state.remoteUserId, state.remoteDeviceId), state);
}

export async function loadSession(
  remoteUserId: string,
  remoteDeviceId: string
): Promise<SessionState | null> {
  return getJson<SessionState>(sessionKey(remoteUserId, remoteDeviceId));
}

export async function deleteSession(remoteUserId: string, remoteDeviceId: string): Promise<void> {
  await SecureStore.deleteItemAsync(sessionKey(remoteUserId, remoteDeviceId));
}

/** Drop ratchet sessions for known peer device ids (SecureStore has no key listing). */
export async function clearSessionsForDevices(
  remoteUserId: string,
  remoteDeviceIds: string[]
): Promise<void> {
  for (const id of remoteDeviceIds) {
    if (id) await deleteSession(remoteUserId, id);
  }
}

const PEER_IDENTITY_PREFIX = 'qc_e2e_peer_id_';

export async function rememberPeerIdentityKey(
  peerUserId: string,
  identityPublicB64: string
): Promise<{ changed: boolean; previous: string | null }> {
  const key = `${PEER_IDENTITY_PREFIX}${peerUserId}`;
  const previous = await SecureStore.getItemAsync(key);
  if (previous && previous !== identityPublicB64) {
    await SecureStore.setItemAsync(key, identityPublicB64);
    return { changed: true, previous };
  }
  if (!previous) await SecureStore.setItemAsync(key, identityPublicB64);
  return { changed: false, previous };
}

export async function getRememberedPeerIdentityKey(peerUserId: string): Promise<string | null> {
  return SecureStore.getItemAsync(`${PEER_IDENTITY_PREFIX}${peerUserId}`);
}

export type StoredSenderKey = {
  conversationId: string;
  senderUserId: string;
  senderDeviceId: string;
  keyId: number;
  chainKey: string;
  signingPublicKey: string;
  /** only present for our own sender key */
  signingPrivateKey?: string;
  messageIndex: number;
};

function senderKeyStoreKey(conversationId: string, senderUserId: string, senderDeviceId: string) {
  return `${SENDER_KEY_PREFIX}${conversationId}_${senderUserId}_${senderDeviceId}`;
}

export async function saveSenderKey(sk: StoredSenderKey) {
  await setJson(senderKeyStoreKey(sk.conversationId, sk.senderUserId, sk.senderDeviceId), sk);
}

export async function loadSenderKey(
  conversationId: string,
  senderUserId: string,
  senderDeviceId: string
): Promise<StoredSenderKey | null> {
  return getJson(senderKeyStoreKey(conversationId, senderUserId, senderDeviceId));
}

export async function clearAllE2EKeys() {
  const identity = await loadIdentity();
  if (identity) await SecureStore.deleteItemAsync(IDENTITY_KEY);
  // Device id kept so re-register maps to same row; wipe on logout optionally.
}
