/**
 * Encrypted media: prefer AES-256-GCM via WebCrypto when available;
 * fall back to XSalsa20-Poly1305 (nacl.secretbox) for Expo Go / missing SubtleCrypto.
 * Payload marks `cipher: 'aes-gcm' | 'secretbox'` so decrypt can choose the right path.
 * Older envelopes without `cipher` decrypt as secretbox.
 */
import * as FileSystem from 'expo-file-system/legacy';
import { fromBase64, randomBytes, secretBox, secretBoxOpen, toBase64 } from './naclUtil';
import type { MediaCipher } from './types';

const AES_GCM_IV_LEN = 12;

export type EncryptedMediaResult = {
  encryptedUri: string;
  mediaKeyB64: string;
  mediaNonceB64: string;
  cipher: MediaCipher;
  mimeType: string;
  fileName: string;
};

function getSubtle(): SubtleCrypto | null {
  try {
    const c = globalThis.crypto;
    if (c && c.subtle && typeof c.subtle.encrypt === 'function') return c.subtle;
  } catch {
    /* unavailable */
  }
  return null;
}

async function aesGcmEncrypt(
  plain: Uint8Array,
  keyBytes: Uint8Array
): Promise<{ iv: Uint8Array; ciphertext: Uint8Array } | null> {
  const subtle = getSubtle();
  if (!subtle) return null;
  try {
    const iv = randomBytes(AES_GCM_IV_LEN);
    const key = await subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [
      'encrypt',
    ]);
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
    return { iv, ciphertext: new Uint8Array(ct) };
  } catch {
    return null;
  }
}

async function aesGcmDecrypt(
  ciphertext: Uint8Array,
  iv: Uint8Array,
  keyBytes: Uint8Array
): Promise<Uint8Array | null> {
  const subtle = getSubtle();
  if (!subtle) return null;
  try {
    const key = await subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [
      'decrypt',
    ]);
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    return new Uint8Array(plain);
  } catch {
    return null;
  }
}

export function isWebCryptoAesGcmAvailable(): boolean {
  return !!getSubtle();
}

export async function encryptMediaFile(
  uri: string,
  fileName: string,
  mimeType: string
): Promise<EncryptedMediaResult> {
  const b64 = await FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  const plain = fromBase64(b64);
  const key = randomBytes(32);

  const aes = await aesGcmEncrypt(plain, key);
  let cipher: MediaCipher;
  let nonce: Uint8Array;
  let ciphertext: Uint8Array;

  if (aes) {
    cipher = 'aes-gcm';
    nonce = aes.iv;
    ciphertext = aes.ciphertext;
  } else {
    cipher = 'secretbox';
    const boxed = secretBox(plain, key);
    nonce = boxed.nonce;
    ciphertext = boxed.ciphertext;
  }

  const outUri = `${FileSystem.cacheDirectory}enc_${Date.now()}_${fileName}.enc`;
  await FileSystem.writeAsStringAsync(outUri, toBase64(ciphertext), {
    encoding: FileSystem.EncodingType.Base64,
  });
  return {
    encryptedUri: outUri,
    mediaKeyB64: toBase64(key),
    mediaNonceB64: toBase64(nonce),
    cipher,
    mimeType,
    fileName,
  };
}

/**
 * Decrypt media bytes in memory (for tests / non-file paths).
 * Throws on wrong key or corrupt ciphertext.
 */
export async function decryptMediaBytes(
  ciphertext: Uint8Array,
  mediaKeyB64: string,
  mediaNonceB64: string,
  cipher: MediaCipher = 'secretbox'
): Promise<Uint8Array> {
  const key = fromBase64(mediaKeyB64);
  const nonce = fromBase64(mediaNonceB64);
  if (cipher === 'aes-gcm') {
    const plain = await aesGcmDecrypt(ciphertext, nonce, key);
    if (!plain) throw new Error('AES-GCM decryption failed');
    return plain;
  }
  return secretBoxOpen(ciphertext, nonce, key);
}

export async function decryptMediaToCache(
  encryptedUrl: string,
  mediaKeyB64: string,
  mediaNonceB64: string,
  fileName: string,
  cipher: MediaCipher = 'secretbox'
): Promise<string> {
  const localEnc = `${FileSystem.cacheDirectory}dl_${Date.now()}.enc`;
  const dl = await FileSystem.downloadAsync(encryptedUrl, localEnc);
  if (dl.status != null && dl.status !== 200) {
    throw new Error(`Media download failed (HTTP ${dl.status})`);
  }
  const b64 = await FileSystem.readAsStringAsync(dl.uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  const cipherBytes = fromBase64(b64);
  const plain = await decryptMediaBytes(cipherBytes, mediaKeyB64, mediaNonceB64, cipher);
  const safeName = (fileName || 'file').replace(/[^\w.\-]+/g, '_');
  const outUri = `${FileSystem.cacheDirectory}dec_${Date.now()}_${safeName}`;
  await FileSystem.writeAsStringAsync(outUri, toBase64(plain), {
    encoding: FileSystem.EncodingType.Base64,
  });
  return outUri;
}
