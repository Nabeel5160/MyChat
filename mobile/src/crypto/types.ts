/** Wire formats for QuickChat Signal-compatible E2E envelopes. */

export type DevicePublicBundle = {
  userId: string;
  clientDeviceId: string;
  deviceName?: string;
  registrationId: number;
  identityKeyPublic: string;
  signedPreKeyId: number;
  signedPreKeyPublic: string;
  signedPreKeySignature: string;
  oneTimePreKey?: { keyId: number; publicKey: string } | null;
};

/** Per-recipient-device ciphertext (multi-device fan-out). */
export type DeviceEnvelope = {
  recipientDeviceId: string;
  /** 1 = prekey/X3DH init message, 2 = ratchet message, 3 = sender-key distribution, 4 = sender-key message */
  type: 1 | 2 | 3 | 4;
  body: string; // JSON string of typed ciphertext payload (opaque to server)
};

export type MultiDeviceMessageEnvelope = {
  v: 1;
  senderDeviceId: string;
  /** plaintext payload kind before encryption */
  payloadKind: 'text' | 'media' | 'senderKeyDistribution';
  envelopes: DeviceEnvelope[];
};

/** Media file cipher: prefer AES-GCM when WebCrypto is available; secretbox otherwise. */
export type MediaCipher = 'aes-gcm' | 'secretbox';

export type PlaintextPayload =
  | { kind: 'text'; text: string }
  | {
      kind: 'media';
      mediaKey: string; // base64 32-byte file key
      mediaNonce: string; // IV (AES-GCM 12B) or secretbox nonce (24B)
      /** Defaults to secretbox for envelopes encrypted before Loop 6. */
      cipher?: MediaCipher;
      mimeType?: string;
      fileName?: string;
      mediaType?: string;
    }
  | {
      kind: 'senderKeyDistribution';
      conversationId: string;
      chainKey: string;
      signingPublicKey: string;
      keyId: number;
    };

export type RatchetHeader = {
  dhPublic: string;
  n: number;
  pn: number;
};

export type PreKeyMessageBody = {
  registrationId: number;
  identityKey: string;
  ephemeralKey: string;
  signedPreKeyId: number;
  oneTimePreKeyId?: number;
  header: RatchetHeader;
  ciphertext: string;
  nonce: string;
};

export type RatchetMessageBody = {
  header: RatchetHeader;
  ciphertext: string;
  nonce: string;
};

export type SessionState = {
  remoteUserId: string;
  remoteDeviceId: string;
  remoteIdentityKey: string;
  rootKey: string;
  sendChainKey: string;
  recvChainKey: string;
  sendN: number;
  recvN: number;
  prevSendN: number;
  dhSendPublic: string;
  dhSendPrivate: string;
  dhRecvPublic: string;
  /** local signed identity public (agreement) for safety numbers */
  localIdentityKey: string;
  /**
   * Skipped message keys for out-of-order delivery.
   * Key format: `${dhPublic}:${n}` → base64 message key.
   */
  skippedKeys?: Record<string, string>;
  /**
   * Message keys already used once. Kept so history reloads can re-open the same
   * ciphertext without advancing the ratchet again (Double Ratchet is otherwise one-shot).
   */
  openedKeys?: Record<string, string>;
};
