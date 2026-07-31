/**
 * WhatsApp-style Sender Keys for groups.
 * Each sender has a chain key; distribution messages are delivered via 1:1 sessions.
 */
import nacl from 'tweetnacl';
import {
  fromBase64,
  hkdf,
  randomBytes,
  secretBox,
  secretBoxOpen,
  toBase64,
  utf8Decode,
  utf8Encode,
} from './naclUtil';
import {
  loadSenderKey,
  saveSenderKey,
  type StoredSenderKey,
  type StoredIdentity,
} from './keyStore';

export async function createOwnSenderKey(
  conversationId: string,
  identity: StoredIdentity
): Promise<StoredSenderKey> {
  const existing = await loadSenderKey(conversationId, 'self', identity.clientDeviceId);
  if (existing?.signingPrivateKey) return existing;

  const signing = nacl.sign.keyPair();
  const chainKey = randomBytes(32);
  const sk: StoredSenderKey = {
    conversationId,
    senderUserId: 'self',
    senderDeviceId: identity.clientDeviceId,
    keyId: 1,
    chainKey: toBase64(chainKey),
    signingPublicKey: toBase64(signing.publicKey),
    signingPrivateKey: toBase64(signing.secretKey),
    messageIndex: 0,
  };
  await saveSenderKey(sk);
  return sk;
}

/**
 * Force a new sender key (membership change). New members cannot decrypt prior history;
 * removed members cannot decrypt future messages once peers rotate.
 */
export async function rotateOwnSenderKey(
  conversationId: string,
  identity: StoredIdentity
): Promise<StoredSenderKey> {
  const prev = await loadSenderKey(conversationId, 'self', identity.clientDeviceId);
  const signing = nacl.sign.keyPair();
  const chainKey = randomBytes(32);
  const sk: StoredSenderKey = {
    conversationId,
    senderUserId: 'self',
    senderDeviceId: identity.clientDeviceId,
    keyId: (prev?.keyId || 0) + 1,
    chainKey: toBase64(chainKey),
    signingPublicKey: toBase64(signing.publicKey),
    signingPrivateKey: toBase64(signing.secretKey),
    messageIndex: 0,
  };
  await saveSenderKey(sk);
  return sk;
}

export function advanceSenderChain(chainKeyB64: string): {
  messageKey: Uint8Array;
  nextChainKey: string;
} {
  const ck = fromBase64(chainKeyB64);
  const messageKey = hkdf(ck, 'QuickChat-SenderMsg', 32);
  const next = hkdf(ck, 'QuickChat-SenderChain', 32);
  return { messageKey, nextChainKey: toBase64(next) };
}

export async function encryptGroupPayload(
  conversationId: string,
  identity: StoredIdentity,
  plaintext: string
): Promise<{ ciphertext: string; nonce: string; keyId: number; messageIndex: number; signature: string }> {
  const sk = await createOwnSenderKey(conversationId, identity);
  const { messageKey, nextChainKey } = advanceSenderChain(sk.chainKey);
  const { nonce, ciphertext } = secretBox(utf8Encode(plaintext), messageKey);
  const msgIndex = sk.messageIndex;
  const payload = concatStr(toBase64(ciphertext), toBase64(nonce), String(msgIndex));
  const signature = nacl.sign.detached(utf8Encode(payload), fromBase64(sk.signingPrivateKey!));

  await saveSenderKey({
    ...sk,
    chainKey: nextChainKey,
    messageIndex: msgIndex + 1,
  });

  return {
    ciphertext: toBase64(ciphertext),
    nonce: toBase64(nonce),
    keyId: sk.keyId,
    messageIndex: msgIndex,
    signature: toBase64(signature),
  };
}

export async function decryptGroupPayload(
  conversationId: string,
  senderUserId: string,
  senderDeviceId: string,
  ciphertextB64: string,
  nonceB64: string,
  messageIndex: number,
  signatureB64: string
): Promise<string> {
  const sk = await loadSenderKey(conversationId, senderUserId, senderDeviceId);
  if (!sk) throw new Error('Missing sender key — wait for distribution message');

  const payload = concatStr(ciphertextB64, nonceB64, String(messageIndex));
  const ok = nacl.sign.detached.verify(
    utf8Encode(payload),
    fromBase64(signatureB64),
    fromBase64(sk.signingPublicKey)
  );
  if (!ok) throw new Error('Invalid sender key signature');

  let chainKey = sk.chainKey;
  let idx = sk.messageIndex;
  // Advance chain to messageIndex
  while (idx < messageIndex) {
    const step = advanceSenderChain(chainKey);
    chainKey = step.nextChainKey;
    idx += 1;
  }
  const { messageKey, nextChainKey } = advanceSenderChain(chainKey);
  const plain = secretBoxOpen(fromBase64(ciphertextB64), fromBase64(nonceB64), messageKey);

  await saveSenderKey({
    ...sk,
    chainKey: nextChainKey,
    messageIndex: messageIndex + 1,
  });

  return utf8Decode(plain);
}

export async function storeReceivedSenderKey(
  conversationId: string,
  senderUserId: string,
  senderDeviceId: string,
  keyId: number,
  chainKey: string,
  signingPublicKey: string
) {
  await saveSenderKey({
    conversationId,
    senderUserId,
    senderDeviceId,
    keyId,
    chainKey,
    signingPublicKey,
    messageIndex: 0,
  });
}

function concatStr(...parts: string[]) {
  return parts.join('|');
}
