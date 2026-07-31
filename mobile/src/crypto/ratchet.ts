/**
 * X3DH session establishment (Signal-style) using Curve25519 via tweetnacl.
 * IK_A, EK_A, SPK_B, OPK_B → root key material for Double Ratchet.
 */
import nacl from 'tweetnacl';
import {
  concat,
  fromBase64,
  hkdf,
  kdfRootKey,
  sharedSecret,
  toBase64,
} from './naclUtil';
import type { DevicePublicBundle, SessionState } from './types';
import type { StoredIdentity } from './keyStore';
import { loadOneTimePreKeyPrivate, deleteOneTimePreKeyPrivate } from './keyStore';

function dh(priv: Uint8Array, pub: Uint8Array) {
  return sharedSecret(priv, pub);
}

export function initiateSession(
  local: StoredIdentity,
  remoteUserId: string,
  bundle: DevicePublicBundle
): { session: SessionState; ephemeralPublic: string; usedOpkId?: number } {
  const IK_A = fromBase64(local.identityPrivate);
  const IK_B = fromBase64(bundle.identityKeyPublic);
  const SPK_B = fromBase64(bundle.signedPreKeyPublic);
  const EK = nacl.box.keyPair();

  const DH1 = dh(IK_A, SPK_B);
  const DH2 = dh(EK.secretKey, IK_B);
  const DH3 = dh(EK.secretKey, SPK_B);

  let master: Uint8Array;
  let usedOpkId: number | undefined;
  if (bundle.oneTimePreKey?.publicKey) {
    const OPK_B = fromBase64(bundle.oneTimePreKey.publicKey);
    const DH4 = dh(EK.secretKey, OPK_B);
    master = hkdf(concat(DH1, DH2, DH3, DH4), 'QuickChat-X3DH', 32);
    usedOpkId = bundle.oneTimePreKey.keyId;
  } else {
    master = hkdf(concat(DH1, DH2, DH3), 'QuickChat-X3DH', 32);
  }

  // Initiator starts with sending chain from root + DH with remote SPK as first recv DH.
  const { rootKey, chainKey } = kdfRootKey(master, dh(EK.secretKey, SPK_B));

  const session: SessionState = {
    remoteUserId,
    remoteDeviceId: bundle.clientDeviceId,
    remoteIdentityKey: bundle.identityKeyPublic,
    rootKey: toBase64(rootKey),
    sendChainKey: toBase64(chainKey),
    recvChainKey: toBase64(hkdf(master, 'QuickChat-InitRecv', 32)),
    sendN: 0,
    recvN: 0,
    prevSendN: 0,
    dhSendPublic: toBase64(EK.publicKey),
    dhSendPrivate: toBase64(EK.secretKey),
    dhRecvPublic: bundle.signedPreKeyPublic,
    localIdentityKey: local.identityPublic,
  };

  return { session, ephemeralPublic: toBase64(EK.publicKey), usedOpkId };
}

export async function acceptSession(
  local: StoredIdentity,
  remoteUserId: string,
  remoteDeviceId: string,
  remoteIdentityKey: string,
  ephemeralPublic: string,
  signedPreKeyId: number,
  oneTimePreKeyId?: number
): Promise<SessionState> {
  const IK_B = fromBase64(local.identityPrivate);
  const SPK_B = fromBase64(local.signedPreKeyPrivate);
  const IK_A = fromBase64(remoteIdentityKey);
  const EK_A = fromBase64(ephemeralPublic);

  const DH1 = dh(SPK_B, IK_A);
  const DH2 = dh(IK_B, EK_A);
  const DH3 = dh(SPK_B, EK_A);

  let master: Uint8Array;
  if (oneTimePreKeyId != null) {
    const opkPriv = await loadOneTimePreKeyPrivate(oneTimePreKeyId);
    if (!opkPriv) throw new Error(`Missing OPK ${oneTimePreKeyId}`);
    const DH4 = dh(opkPriv, EK_A);
    master = hkdf(concat(DH1, DH2, DH3, DH4), 'QuickChat-X3DH', 32);
    await deleteOneTimePreKeyPrivate(oneTimePreKeyId);
  } else {
    master = hkdf(concat(DH1, DH2, DH3), 'QuickChat-X3DH', 32);
  }

  const { rootKey, chainKey } = kdfRootKey(master, dh(SPK_B, EK_A));
  // Responder's receive chain is initiator's send chain.
  const recvChain = chainKey;
  // Matches initiator recvChainKey (QuickChat-InitRecv) — first replies must stay on this
  // chain with header.dhPublic === SPK so the initiator does not DH-ratchet into a desync.
  const sendChain = hkdf(master, 'QuickChat-InitRecv', 32);

  return {
    remoteUserId,
    remoteDeviceId,
    remoteIdentityKey,
    rootKey: toBase64(rootKey),
    sendChainKey: toBase64(sendChain),
    recvChainKey: toBase64(recvChain),
    sendN: 0,
    recvN: 0,
    prevSendN: 0,
    // Advertise SPK (already known to initiator as dhRecvPublic), not a fresh unused DH key.
    dhSendPublic: local.signedPreKeyPublic,
    dhSendPrivate: local.signedPreKeyPrivate,
    dhRecvPublic: ephemeralPublic,
    localIdentityKey: local.identityPublic,
  };
}
