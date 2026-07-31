/**
 * Signal-compatible crypto primitives for QuickChat.
 * Uses tweetnacl (X25519, XSalsa20-Poly1305, Ed25519) — Expo Go compatible.
 * Not binary-compatible with official libsignal; concepts match X3DH + Double Ratchet.
 * HKDF is RFC 5869 HMAC-SHA-256 (see hkdf.ts).
 */
import nacl from 'tweetnacl';
import { hkdf } from './hkdf';
export { hkdf, hkdfExtract, hkdfExpand } from './hkdf';

/**
 * True only in real Node (crypto selftests via tsx).
 * Metro/RN polyfill `process` and often set `process.versions.node`, so that alone is unsafe —
 * requiring Node's `crypto` then breaks the RN bundle / startup.
 */
function isNodeCryptoRuntime(): boolean {
  // React Native (Hermes/JSC) — never use node:crypto
  if (typeof navigator !== 'undefined' && (navigator as { product?: string }).product === 'ReactNative') {
    return false;
  }
  if (typeof (globalThis as { nativeCallSyncHook?: unknown }).nativeCallSyncHook !== 'undefined') {
    return false;
  }
  return typeof process !== 'undefined' && !!process.versions?.node;
}

/** Node selftests must not statically import expo-crypto (pulls react-native into tsx). */
function platformRandomBytes(n: number): Uint8Array {
  if (isNodeCryptoRuntime()) {
    try {
      // Variable module name so Metro does not statically resolve node:crypto into the RN graph.
      const nodeCrypto = 'crypto';
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { randomFillSync } = require(nodeCrypto) as typeof import('crypto');
      const out = new Uint8Array(n);
      randomFillSync(out);
      return out;
    } catch {
      /* fall through to expo / tweetnacl */
    }
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ExpoCrypto = require('expo-crypto') as { getRandomBytes: (n: number) => Uint8Array };
    return ExpoCrypto.getRandomBytes(n);
  } catch {
    return nacl.randomBytes(n);
  }
}

// Prefer platform PRNG (expo-crypto on device; node:crypto in selftests).
try {
  if (typeof nacl.setPRNG === 'function') {
    nacl.setPRNG((x: Uint8Array, n: number) => {
      const bytes = platformRandomBytes(n);
      for (let i = 0; i < n; i++) x[i] = bytes[i];
    });
  }
} catch {
  /* fall through to tweetnacl default */
}

export function randomBytes(n: number): Uint8Array {
  try {
    return platformRandomBytes(n);
  } catch {
    return nacl.randomBytes(n);
  }
}

export function generateIdentityKeyPair() {
  // Curve25519 for DH; we also keep an Ed25519 signing key for signed prekeys.
  const agreement = nacl.box.keyPair();
  const signing = nacl.sign.keyPair();
  return { agreement, signing };
}

export function generateSignedPreKey(identitySigningSecret: Uint8Array, keyId: number) {
  const keyPair = nacl.box.keyPair();
  const signature = nacl.sign.detached(keyPair.publicKey, identitySigningSecret);
  return { keyId, keyPair, signature };
}

export function generateOneTimePreKeys(startId: number, count: number) {
  const keys: { keyId: number; keyPair: nacl.BoxKeyPair }[] = [];
  for (let i = 0; i < count; i++) {
    keys.push({ keyId: startId + i, keyPair: nacl.box.keyPair() });
  }
  return keys;
}

export function generateRegistrationId(): number {
  const b = nacl.randomBytes(4);
  // Must fit in signed Int32 — ASP.NET JSON binding rejects uint32 (> 2^31-1) with HTTP 400.
  const n = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  return (n & 0x7fffffff) || 1;
}

export function verifySignedPreKey(
  identitySigningPublic: Uint8Array,
  signedPreKeyPublic: Uint8Array,
  signature: Uint8Array
): boolean {
  return nacl.sign.detached.verify(signedPreKeyPublic, signature, identitySigningPublic);
}

export function sharedSecret(privateKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
  return nacl.scalarMult(privateKey, publicKey);
}

export function secretBox(plaintext: Uint8Array, key: Uint8Array): { nonce: Uint8Array; ciphertext: Uint8Array } {
  const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const ciphertext = nacl.secretbox(plaintext, nonce, key);
  if (!ciphertext) throw new Error('secretBox failed');
  return { nonce, ciphertext };
}

export function secretBoxOpen(ciphertext: Uint8Array, nonce: Uint8Array, key: Uint8Array): Uint8Array {
  const plain = nacl.secretbox.open(ciphertext, nonce, key);
  if (!plain) throw new Error('Decryption failed');
  return plain;
}

export function kdfChainKey(chainKey: Uint8Array): { messageKey: Uint8Array; nextChainKey: Uint8Array } {
  const messageKey = hkdf(chainKey, 'QuickChat-MessageKey', 32);
  const nextChainKey = hkdf(chainKey, 'QuickChat-ChainKey', 32);
  return { messageKey, nextChainKey };
}

export function kdfRootKey(rootKey: Uint8Array, dhOutput: Uint8Array): { rootKey: Uint8Array; chainKey: Uint8Array } {
  const material = hkdf(concat(rootKey, dhOutput), 'QuickChat-RootKDF', 64);
  return {
    rootKey: material.subarray(0, 32),
    chainKey: material.subarray(32, 64),
  };
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  // btoa available in RN / Hermes
  return typeof btoa !== 'undefined'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64');
}

export function fromBase64(b64: string): Uint8Array {
  const binary =
    typeof atob !== 'undefined'
      ? atob(b64)
      : Buffer.from(b64, 'base64').toString('binary');
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function utf8Encode(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

export function utf8Decode(b: Uint8Array): string {
  return new TextDecoder().decode(b);
}
