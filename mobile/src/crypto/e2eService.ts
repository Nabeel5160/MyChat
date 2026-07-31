/**
 * High-level E2E encrypt/decrypt for DMs (X3DH + ratchet) and groups (sender keys).
 * Multi-device: encrypts a separate envelope for every recipient device (+ own devices for sync).
 *
 * Session resilience:
 * - All per-device ratchet ops run under `withSessionLock` (no concurrent mutate races).
 * - Type-1 (PreKey) messages always (re)establish X3DH when existing session cannot open them
 *   (peer reset / rekey). Identity keys are never regenerated on ordinary bootstrap.
 * - Message keys retained in session.openedKeys + plaintext cache for history reloads.
 */
import { apiService } from '../services/api';
import {
  ensureIdentity,
  loadSession,
  saveSession,
  loadIdentity,
  rememberPeerIdentityKey,
} from './keyStore';
import { initiateSession, acceptSession } from './ratchet';
import { encryptWithSession, decryptWithSession } from './sessionCrypto';
import { withSessionLock } from './sessionLock';
import {
  createOwnSenderKey,
  rotateOwnSenderKey,
  encryptGroupPayload,
  decryptGroupPayload,
  storeReceivedSenderKey,
} from './senderKeys';
import type {
  DevicePublicBundle,
  MultiDeviceMessageEnvelope,
  PlaintextPayload,
  PreKeyMessageBody,
  RatchetMessageBody,
} from './types';
import {
  fromBase64,
  hkdf,
  secretBox,
  secretBoxOpen,
  toBase64,
  utf8Decode,
  utf8Encode,
} from './naclUtil';
import { e2eProcessLog, e2eErrorLog } from './e2eProcessLog';

/** Peers whose ratchet desynced — next outbound DM drops local session and re-runs X3DH. */
const peersNeedingRekey = new Set<string>();

export function markPeerNeedsRekey(peerUserId: string) {
  if (peerUserId) {
    peersNeedingRekey.add(peerUserId);
    e2eProcessLog('peer_needs_rekey', { peerUserId });
  }
}

function parseEnvelope(content: string): MultiDeviceMessageEnvelope | null {
  try {
    const obj = JSON.parse(content);
    if (obj?.v === 1 && Array.isArray(obj.envelopes)) return obj as MultiDeviceMessageEnvelope;
  } catch {
    /* not envelope */
  }
  return null;
}

async function fetchBundles(userId: string, consumeOpk = true): Promise<DevicePublicBundle[]> {
  const res = await apiService.getUserDeviceBundles(userId, consumeOpk);
  const data = res.data;
  const devices = data?.devices || data?.Devices || [];
  return devices.map((d: any) => ({
    userId: String(data.userId ?? data.UserId ?? userId),
    clientDeviceId: d.clientDeviceId ?? d.ClientDeviceId,
    deviceName: d.deviceName ?? d.DeviceName,
    registrationId: d.registrationId ?? d.RegistrationId,
    identityKeyPublic: d.identityKeyPublic ?? d.IdentityKeyPublic,
    signedPreKeyId: d.signedPreKeyId ?? d.SignedPreKeyId,
    signedPreKeyPublic: d.signedPreKeyPublic ?? d.SignedPreKeyPublic,
    signedPreKeySignature: d.signedPreKeySignature ?? d.SignedPreKeySignature,
    oneTimePreKey: d.oneTimePreKey || d.OneTimePreKey
      ? {
          keyId: (d.oneTimePreKey || d.OneTimePreKey).keyId ?? (d.oneTimePreKey || d.OneTimePreKey).KeyId,
          publicKey:
            (d.oneTimePreKey || d.OneTimePreKey).publicKey ??
            (d.oneTimePreKey || d.OneTimePreKey).PublicKey,
        }
      : null,
  }));
}

function healOrphanDhSession(
  session: NonNullable<Awaited<ReturnType<typeof loadSession>>>,
  identity: Awaited<ReturnType<typeof ensureIdentity>>
) {
  // Heal sessions created by older acceptSession that advertised a fresh unused DH key
  // while the send chain was still InitRecv (peer expected SPK → "unable to decrypt" on reply).
  if (
    session.sendN === 0 &&
    session.prevSendN === 0 &&
    session.recvN > 0 &&
    session.dhSendPublic !== identity.signedPreKeyPublic
  ) {
    return {
      ...session,
      dhSendPublic: identity.signedPreKeyPublic,
      dhSendPrivate: identity.signedPreKeyPrivate,
    };
  }
  return session;
}

async function encryptForDevice(
  remoteUserId: string,
  bundle: DevicePublicBundle,
  plaintextJson: string
): Promise<{ recipientDeviceId: string; type: 1 | 2; body: string }> {
  const identity = await ensureIdentity();

  // Same-device sync: don't run X3DH against ourselves (would burn OPKs).
  if (bundle.clientDeviceId === identity.clientDeviceId) {
    const key = hkdf(fromBase64(identity.identityPrivate), 'QuickChat-SelfSync', 32);
    const { nonce, ciphertext } = secretBox(utf8Encode(plaintextJson), key);
    return {
      recipientDeviceId: identity.clientDeviceId,
      type: 2,
      body: JSON.stringify({
        self: true,
        ciphertext: toBase64(ciphertext),
        nonce: toBase64(nonce),
      }),
    };
  }

  return withSessionLock(remoteUserId, bundle.clientDeviceId, async () => {
    let session = await loadSession(remoteUserId, bundle.clientDeviceId);
    if (session) {
      const healed = healOrphanDhSession(session, identity);
      if (healed !== session) {
        session = healed;
        await saveSession(session);
      }
    }

    if (!session) {
      const init = initiateSession(identity, remoteUserId, bundle);
      session = init.session;
      const enc = encryptWithSession(session, plaintextJson);
      await saveSession(enc.session);
      const body: PreKeyMessageBody = {
        registrationId: identity.registrationId,
        identityKey: identity.identityPublic,
        ephemeralKey: init.ephemeralPublic,
        signedPreKeyId: bundle.signedPreKeyId,
        oneTimePreKeyId: init.usedOpkId,
        header: enc.header,
        ciphertext: enc.ciphertext,
        nonce: enc.nonce,
      };
      return { recipientDeviceId: bundle.clientDeviceId, type: 1, body: JSON.stringify(body) };
    }

    const enc = encryptWithSession(session, plaintextJson);
    await saveSession(enc.session);
    const body: RatchetMessageBody = {
      header: enc.header,
      ciphertext: enc.ciphertext,
      nonce: enc.nonce,
    };
    return { recipientDeviceId: bundle.clientDeviceId, type: 2, body: JSON.stringify(body) };
  });
}

async function decryptPreKeyBody(
  senderUserId: string,
  senderDeviceId: string,
  body: PreKeyMessageBody
): Promise<string> {
  const identity = await ensureIdentity();
  await rememberPeerIdentityKey(senderUserId, body.identityKey);

  return withSessionLock(senderUserId, senderDeviceId, async () => {
    let session = await loadSession(senderUserId, senderDeviceId);

    // Prefer existing session if it can still open this ciphertext (history replay / duplicate).
    if (session) {
      try {
        const dec = decryptWithSession(session, body.header, body.ciphertext, body.nonce);
        await saveSession(dec.session);
        e2eProcessLog('prekey_opened_existing_session', {
          senderUserId,
          senderDeviceId,
        });
        return dec.plaintext;
      } catch {
        e2eProcessLog('prekey_reestablish', { senderUserId, senderDeviceId });
        /* peer rekeyed — fall through to acceptSession */
      }
    } else {
      e2eProcessLog('prekey_accept_new_session', { senderUserId, senderDeviceId });
    }

    try {
      session = await acceptSession(
        identity,
        senderUserId,
        senderDeviceId,
        body.identityKey,
        body.ephemeralKey,
        body.signedPreKeyId,
        body.oneTimePreKeyId
      );
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (/Missing OPK/i.test(msg)) {
        throw new Error(
          'Decrypt key is missing — one-time prekey already used. Ask them to send a new message, or reset the encrypted session.'
        );
      }
      throw err;
    }

    const dec = decryptWithSession(session, body.header, body.ciphertext, body.nonce);
    await saveSession(dec.session);
    // Top up OPK pool after consuming one locally (dynamic import avoids circular deps).
    import('./bootstrap')
      .then((m) => m.replenishPreKeysIfNeeded())
      .catch(() => {});
    return dec.plaintext;
  });
}

async function decryptRatchetBody(
  senderUserId: string,
  senderDeviceId: string,
  body: RatchetMessageBody
): Promise<string> {
  return withSessionLock(senderUserId, senderDeviceId, async () => {
    let session = await loadSession(senderUserId, senderDeviceId);
    if (!session) {
      e2eErrorLog('ratchet_no_session', { senderUserId, senderDeviceId });
      throw new Error(
        'No session for ratchet message — waiting for encryption keys / first PreKey message'
      );
    }
    const identity = await ensureIdentity();
    const healed = healOrphanDhSession(session, identity);
    if (healed !== session) {
      session = healed;
      await saveSession(session);
    }
    try {
      const dec = decryptWithSession(session, body.header, body.ciphertext, body.nonce);
      await saveSession(dec.session);
      return dec.plaintext;
    } catch (err: any) {
      const msg = String(err?.message || err);
      markPeerNeedsRekey(senderUserId);
      throw new Error(
        /already consumed|behind chain|Decryption failed|too many skipped/i.test(msg)
          ? `Unable to decrypt — session out of sync (${msg}). Reset the encrypted session and exchange a new message.`
          : msg
      );
    }
  });
}

async function decryptDeviceBody(
  senderUserId: string,
  senderDeviceId: string,
  type: number,
  bodyJson: string
): Promise<string> {
  const identity = await ensureIdentity();
  const parsed = JSON.parse(bodyJson);

  if (parsed.self === true) {
    const key = hkdf(fromBase64(identity.identityPrivate), 'QuickChat-SelfSync', 32);
    const plain = secretBoxOpen(fromBase64(parsed.ciphertext), fromBase64(parsed.nonce), key);
    return utf8Decode(plain);
  }

  if (type === 1) {
    return decryptPreKeyBody(senderUserId, senderDeviceId, parsed as PreKeyMessageBody);
  }

  if (type === 2) {
    return decryptRatchetBody(senderUserId, senderDeviceId, parsed as RatchetMessageBody);
  }

  if (type === 4) {
    const body = parsed;
    return decryptGroupPayload(
      body.conversationId,
      senderUserId,
      senderDeviceId,
      body.ciphertext,
      body.nonce,
      body.messageIndex,
      body.signature
    );
  }

  throw new Error(`Unsupported envelope type ${type}`);
}

/** Encrypt DM plaintext for all peer devices + own other devices (sync). */
export async function encryptDirectMessage(
  peerUserId: string,
  payload: PlaintextPayload,
  ownUserId: string
): Promise<{ content: string; senderDeviceId: string }> {
  const identity = await ensureIdentity();
  const plaintextJson = JSON.stringify(payload);

  // Controlled recovery: after decrypt desync, drop stale sessions so this send is PreKey (type 1).
  if (peersNeedingRekey.has(peerUserId)) {
    try {
      const stale = await fetchBundles(peerUserId, false);
      const { clearSessionsForDevices } = await import('./keyStore');
      await clearSessionsForDevices(
        peerUserId,
        stale.map((b) => b.clientDeviceId)
      );
    } catch {
      /* still attempt encrypt */
    }
    peersNeedingRekey.delete(peerUserId);
  }

  // List devices without consuming OPKs; encryptForDevice fetches a fresh OPK only when starting a session.
  const peerBundles = await fetchBundles(peerUserId, false);
  if (peerBundles.length === 0) {
    throw new Error('Recipient has no E2E keys yet');
  }

  let ownBundles: DevicePublicBundle[] = [];
  try {
    ownBundles = await fetchBundles(ownUserId, false);
  } catch {
    /* optional */
  }

  const envelopes = [];
  // Always add self-sync envelope for this device (history reload).
  envelopes.push(
    await encryptForDevice(
      ownUserId,
      {
        userId: ownUserId,
        clientDeviceId: identity.clientDeviceId,
        registrationId: identity.registrationId,
        identityKeyPublic: identity.identityPublic,
        signedPreKeyId: identity.signedPreKeyId,
        signedPreKeyPublic: identity.signedPreKeyPublic,
        signedPreKeySignature: identity.signedPreKeySignature,
      },
      plaintextJson
    )
  );

  const targets = [
    ...peerBundles,
    ...ownBundles.filter((b) => b.clientDeviceId !== identity.clientDeviceId),
  ];
  for (const bundle of targets) {
    const targetUserId = String(
      bundle.userId || (peerBundles.includes(bundle) ? peerUserId : ownUserId)
    );
    // If no session yet, fetch a consuming bundle for X3DH.
    const existing = await loadSession(targetUserId, bundle.clientDeviceId);
    let bundleForEncrypt = bundle;
    if (!existing) {
      const fresh = await fetchBundles(targetUserId, true);
      bundleForEncrypt = fresh.find((b) => b.clientDeviceId === bundle.clientDeviceId) || bundle;
    }
    const env = await encryptForDevice(targetUserId, bundleForEncrypt, plaintextJson);
    envelopes.push(env);
  }

  const envelope: MultiDeviceMessageEnvelope = {
    v: 1,
    senderDeviceId: identity.clientDeviceId,
    payloadKind:
      payload.kind === 'media'
        ? 'media'
        : payload.kind === 'senderKeyDistribution'
          ? 'senderKeyDistribution'
          : 'text',
    envelopes,
  };

  return { content: JSON.stringify(envelope), senderDeviceId: identity.clientDeviceId };
}

/** Decrypt a DM/group message content for this device. */
export async function decryptMessageContent(
  content: string,
  senderUserId: string,
  isGroup: boolean,
  _conversationId?: string
): Promise<PlaintextPayload | null> {
  const envelope = parseEnvelope(content);
  if (!envelope) return null;

  const identity = await ensureIdentity();
  const mine = envelope.envelopes.find((e) => e.recipientDeviceId === identity.clientDeviceId);

  // Process our per-device envelope first (may be sender-key distribution).
  if (mine && (mine.type === 1 || mine.type === 2 || mine.type === 3)) {
    const plain = await decryptDeviceBody(
      senderUserId,
      envelope.senderDeviceId,
      mine.type === 3 ? 1 : mine.type,
      mine.body
    );
    const payload = JSON.parse(plain) as PlaintextPayload;
    if (payload.kind === 'senderKeyDistribution') {
      await storeReceivedSenderKey(
        payload.conversationId,
        senderUserId,
        envelope.senderDeviceId,
        payload.keyId,
        payload.chainKey,
        payload.signingPublicKey
      );
      // Fall through to type-4 group ciphertext in same envelope if present.
    } else if (!isGroup) {
      return payload;
    } else {
      return payload;
    }
  }

  if (isGroup) {
    const skEnv = envelope.envelopes.find((e) => e.type === 4);
    if (skEnv) {
      const plain = await decryptDeviceBody(senderUserId, envelope.senderDeviceId, 4, skEnv.body);
      return JSON.parse(plain) as PlaintextPayload;
    }
  }

  if (mine && mine.type === 4) {
    const plain = await decryptDeviceBody(senderUserId, envelope.senderDeviceId, 4, mine.body);
    return JSON.parse(plain) as PlaintextPayload;
  }

  // Envelope exists but nothing for this device — usually history from before this install,
  // or peer still encrypting to a revoked/zombie device id.
  if (!mine) {
    // Last chance: any self-sync blob we can open with current identity (same install, id rename).
    for (const env of envelope.envelopes || []) {
      try {
        const parsed = JSON.parse(env.body);
        if (parsed?.self === true) {
          const plain = await decryptDeviceBody(
            senderUserId,
            envelope.senderDeviceId,
            env.type === 3 ? 1 : env.type,
            env.body
          );
          e2eProcessLog('self_sync_opened_mismatched_device', {
            senderUserId,
            localDeviceId: identity.clientDeviceId,
            envelopeDevice: env.recipientDeviceId,
          });
          return JSON.parse(plain) as PlaintextPayload;
        }
      } catch {
        /* try next */
      }
    }
    e2eProcessLog('envelope_missing_device', {
      senderUserId,
      senderDeviceId: envelope.senderDeviceId,
      localDeviceId: identity.clientDeviceId,
      envelopeCount: envelope.envelopes?.length,
      recipients: (envelope.envelopes || []).map((e) => e.recipientDeviceId).slice(0, 8),
    });
    throw new Error(
      'Decrypt key is missing for this device — message was encrypted for another install. Send a new message after both devices are online (old history may stay locked).'
    );
  }

  return null;
}

/** Encrypt group message with sender keys; also distribute sender key to members lacking it. */
export async function encryptGroupMessage(
  conversationId: string,
  memberUserIds: string[],
  payload: PlaintextPayload,
  ownUserId: string,
  options?: { rotateSenderKey?: boolean }
): Promise<{ content: string; senderDeviceId: string }> {
  const identity = await ensureIdentity();
  const sk = options?.rotateSenderKey
    ? await rotateOwnSenderKey(conversationId, identity)
    : await createOwnSenderKey(conversationId, identity);

  // Distribute sender key to all member devices via 1:1 sessions (type 3 inside DM-style envelopes)
  const distPayload: PlaintextPayload = {
    kind: 'senderKeyDistribution',
    conversationId,
    chainKey: sk.chainKey,
    signingPublicKey: sk.signingPublicKey,
    keyId: sk.keyId,
  };
  const distJson = JSON.stringify(distPayload);

  const envelopes: MultiDeviceMessageEnvelope['envelopes'] = [];
  for (const memberId of memberUserIds) {
    if (memberId === ownUserId) continue;
    try {
      const bundles = await fetchBundles(memberId, false);
      for (const bundle of bundles) {
        const existing = await loadSession(memberId, bundle.clientDeviceId);
        let bundleForEncrypt = bundle;
        if (!existing) {
          const fresh = await fetchBundles(memberId, true);
          bundleForEncrypt =
            fresh.find((b) => b.clientDeviceId === bundle.clientDeviceId) || bundle;
        }
        const env = await encryptForDevice(memberId, bundleForEncrypt, distJson);
        envelopes.push(env);
      }
    } catch (e) {
      console.warn('Sender key distribute failed for', memberId, e);
    }
  }

  // Actual group ciphertext (type 4) — shared body for all members
  const groupPlain = JSON.stringify(payload);
  const enc = await encryptGroupPayload(conversationId, identity, groupPlain);
  envelopes.push({
    recipientDeviceId: '*',
    type: 4,
    body: JSON.stringify({
      conversationId,
      ...enc,
    }),
  });

  const envelope: MultiDeviceMessageEnvelope = {
    v: 1,
    senderDeviceId: identity.clientDeviceId,
    payloadKind: payload.kind === 'media' ? 'media' : 'text',
    envelopes,
  };

  return { content: JSON.stringify(envelope), senderDeviceId: identity.clientDeviceId };
}

/** Mark a group for sender-key rotation on the next outbound encrypt. */
const pendingGroupRotations = new Set<string>();

export function markGroupSenderKeyRotation(conversationId: string) {
  pendingGroupRotations.add(conversationId);
}

export function consumeGroupSenderKeyRotation(conversationId: string): boolean {
  if (!pendingGroupRotations.has(conversationId)) return false;
  pendingGroupRotations.delete(conversationId);
  return true;
}

export async function getLocalIdentityKey(): Promise<string | null> {
  const id = await loadIdentity();
  return id?.identityPublic ?? null;
}

export async function getLocalDeviceId(): Promise<string | null> {
  const id = await loadIdentity();
  return id?.clientDeviceId ?? null;
}

export function isE2EEnvelope(content: string): boolean {
  return !!parseEnvelope(content);
}

/** Reset 1:1 sessions with a peer (next outbound message re-runs X3DH). */
export async function resetSessionWithPeer(peerUserId: string): Promise<void> {
  const { clearSessionsForDevices } = await import('./keyStore');
  const bundles = await fetchBundles(peerUserId, false);
  await clearSessionsForDevices(
    peerUserId,
    bundles.map((b) => b.clientDeviceId)
  );
  peersNeedingRekey.delete(peerUserId);
}

export async function peerHasPublishedKeys(peerUserId: string): Promise<boolean> {
  try {
    const res = await apiService.userHasKeys(peerUserId);
    return !!(res.data?.hasKeys ?? res.data?.HasKeys);
  } catch {
    return false;
  }
}
