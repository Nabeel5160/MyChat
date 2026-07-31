/**
 * Double Ratchet: symmetric chain + DH ratchet with skipped-message key store.
 * Matches Signal concepts; not wire-compatible with libsignal.
 *
 * Hardening: successfully opened message keys are retained in `openedKeys` so the
 * same ciphertext can be decrypted again (server history reload) without re-advancing
 * the chain. Concurrent callers must serialize via `withSessionLock`.
 */
import nacl from 'tweetnacl';
import {
  fromBase64,
  kdfChainKey,
  kdfRootKey,
  secretBox,
  secretBoxOpen,
  sharedSecret,
  toBase64,
  utf8Decode,
  utf8Encode,
} from './naclUtil';
import type { RatchetHeader, SessionState } from './types';

/** Cap skipped keys per session (Signal uses a similar bound). */
export const MAX_SKIP = 256;
/** Cap retained opened keys (history re-decrypt). */
export const MAX_OPENED = 512;

function skippedKeyId(dhPublic: string, n: number): string {
  return `${dhPublic}:${n}`;
}

function ensureSkipped(session: SessionState): Record<string, string> {
  return { ...(session.skippedKeys || {}) };
}

function ensureOpened(session: SessionState): Record<string, string> {
  return { ...(session.openedKeys || {}) };
}

function pruneMap(map: Record<string, string>, max: number): Record<string, string> {
  const keys = Object.keys(map);
  if (keys.length <= max) return map;
  const drop = keys.length - max;
  const next = { ...map };
  for (let i = 0; i < drop; i++) delete next[keys[i]];
  return next;
}

export function encryptWithSession(
  session: SessionState,
  plaintext: string
): { session: SessionState; header: RatchetHeader; ciphertext: string; nonce: string } {
  const { messageKey, nextChainKey } = kdfChainKey(fromBase64(session.sendChainKey));
  const { nonce, ciphertext } = secretBox(utf8Encode(plaintext), messageKey);
  const header: RatchetHeader = {
    dhPublic: session.dhSendPublic,
    n: session.sendN,
    pn: session.prevSendN,
  };
  const next: SessionState = {
    ...session,
    sendChainKey: toBase64(nextChainKey),
    sendN: session.sendN + 1,
  };
  return {
    session: next,
    header,
    ciphertext: toBase64(ciphertext),
    nonce: toBase64(nonce),
  };
}

export function decryptWithSession(
  session: SessionState,
  header: RatchetHeader,
  ciphertextB64: string,
  nonceB64: string
): { session: SessionState; plaintext: string } {
  let state: SessionState = {
    ...session,
    skippedKeys: ensureSkipped(session),
    openedKeys: ensureOpened(session),
  };

  const skipId = skippedKeyId(header.dhPublic, header.n);

  // Idempotent re-open (history reload / duplicate delivery).
  if (state.openedKeys![skipId]) {
    const messageKey = fromBase64(state.openedKeys![skipId]);
    const plain = secretBoxOpen(fromBase64(ciphertextB64), fromBase64(nonceB64), messageKey);
    return { session: state, plaintext: utf8Decode(plain) };
  }

  // Try skipped-message key first (out-of-order / late delivery).
  if (state.skippedKeys![skipId]) {
    const messageKey = fromBase64(state.skippedKeys![skipId]);
    const plain = secretBoxOpen(fromBase64(ciphertextB64), fromBase64(nonceB64), messageKey);
    const skippedKeys = { ...state.skippedKeys! };
    delete skippedKeys[skipId];
    const openedKeys = pruneMap(
      { ...state.openedKeys!, [skipId]: toBase64(messageKey) },
      MAX_OPENED
    );
    return {
      session: { ...state, skippedKeys, openedKeys },
      plaintext: utf8Decode(plain),
    };
  }

  // DH ratchet step if peer published a new ratchet key.
  if (header.dhPublic && header.dhPublic !== state.dhRecvPublic) {
    state = skipMessageKeys(state, header.pn);
    state = dhRatchetReceive(state, header.dhPublic);
  }

  // Advance receive chain, storing keys for gaps (out-of-order).
  state = skipMessageKeys(state, header.n);

  const { messageKey, nextChainKey } = kdfChainKey(fromBase64(state.recvChainKey));
  const plain = secretBoxOpen(fromBase64(ciphertextB64), fromBase64(nonceB64), messageKey);
  const openedKeys = pruneMap(
    { ...ensureOpened(state), [skipId]: toBase64(messageKey) },
    MAX_OPENED
  );
  state = {
    ...state,
    recvChainKey: toBase64(nextChainKey),
    recvN: header.n + 1,
    skippedKeys: pruneMap(state.skippedKeys || {}, MAX_SKIP),
    openedKeys,
  };

  return { session: state, plaintext: utf8Decode(plain) };
}

/**
 * Derive and store message keys for indices [recvN, until) without consuming `until`.
 * Throws if the gap exceeds MAX_SKIP (desync / attack mitigation).
 */
function skipMessageKeys(session: SessionState, until: number): SessionState {
  if (until < session.recvN) {
    throw new Error('Ratchet: message index already consumed or behind chain');
  }
  const gap = until - session.recvN;
  if (gap > MAX_SKIP) {
    throw new Error(`Ratchet: too many skipped messages (${gap} > ${MAX_SKIP})`);
  }

  let recvChainKey = session.recvChainKey;
  let recvN = session.recvN;
  const skippedKeys = ensureSkipped(session);
  const dh = session.dhRecvPublic;

  while (recvN < until) {
    const step = kdfChainKey(fromBase64(recvChainKey));
    skippedKeys[skippedKeyId(dh, recvN)] = toBase64(step.messageKey);
    recvChainKey = toBase64(step.nextChainKey);
    recvN += 1;
  }

  return {
    ...session,
    recvChainKey,
    recvN,
    skippedKeys: pruneMap(skippedKeys, MAX_SKIP),
  };
}

/**
 * DH ratchet on receive: derive new recv chain from their DH public,
 * then generate a fresh local DH keypair and derive a new send chain.
 */
function dhRatchetReceive(session: SessionState, theirDhPublic: string): SessionState {
  const dhOut = sharedSecret(fromBase64(session.dhSendPrivate), fromBase64(theirDhPublic));
  const { rootKey, chainKey } = kdfRootKey(fromBase64(session.rootKey), dhOut);

  const ourDh = nacl.box.keyPair();
  const dhOut2 = sharedSecret(ourDh.secretKey, fromBase64(theirDhPublic));
  const sendDerived = kdfRootKey(rootKey, dhOut2);

  return {
    ...session,
    rootKey: toBase64(sendDerived.rootKey),
    recvChainKey: toBase64(chainKey),
    sendChainKey: toBase64(sendDerived.chainKey),
    prevSendN: session.sendN,
    sendN: 0,
    recvN: 0,
    dhRecvPublic: theirDhPublic,
    dhSendPublic: toBase64(ourDh.publicKey),
    dhSendPrivate: toBase64(ourDh.secretKey),
    skippedKeys: ensureSkipped(session),
    openedKeys: ensureOpened(session),
  };
}
