/**
 * RFC 5869 HKDF with HMAC-SHA-256.
 * Sync + Expo Go compatible (pure JS HMAC; no SubtleCrypto required).
 */
import { hmacSha256 } from './sha256';

const HASH_LEN = 32;

/**
 * HKDF-Extract(salt, IKM) → PRK
 * Empty / omitted salt → HashLen zero bytes (RFC 5869 §2.2).
 */
export function hkdfExtract(ikm: Uint8Array, salt?: Uint8Array): Uint8Array {
  const s = salt && salt.length > 0 ? salt : new Uint8Array(HASH_LEN);
  return hmacSha256(s, ikm);
}

/**
 * HKDF-Expand(PRK, info, L) → OKM
 */
export function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  if (length < 0 || length > 255 * HASH_LEN) {
    throw new Error('hkdfExpand: invalid length');
  }
  const out = new Uint8Array(length);
  let t = new Uint8Array(0);
  let offset = 0;
  let counter = 1;
  while (offset < length) {
    const input = new Uint8Array(t.length + info.length + 1);
    input.set(t, 0);
    input.set(info, t.length);
    input[input.length - 1] = counter++;
    t = hmacSha256(prk, input);
    const take = Math.min(HASH_LEN, length - offset);
    out.set(t.subarray(0, take), offset);
    offset += take;
  }
  return out;
}

/**
 * Full HKDF: Extract + Expand.
 * @param ikm input keying material
 * @param info application-specific context string (or bytes)
 * @param length OKM length in bytes
 * @param salt optional salt (default: HashLen zeros)
 */
export function hkdf(
  ikm: Uint8Array,
  info: string | Uint8Array,
  length: number,
  salt?: Uint8Array
): Uint8Array {
  const infoBytes = typeof info === 'string' ? new TextEncoder().encode(info) : info;
  const prk = hkdfExtract(ikm, salt);
  return hkdfExpand(prk, infoBytes, length);
}
