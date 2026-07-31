import * as Crypto from 'expo-crypto';
import { fromBase64, toBase64 } from './naclUtil';

/** Safety number / fingerprint from sorted identity public keys (SHA-256 hex groups). */
export async function computeSafetyNumber(
  localIdentityPublicB64: string,
  remoteIdentityPublicB64: string
): Promise<string> {
  const a = fromBase64(localIdentityPublicB64);
  const b = fromBase64(remoteIdentityPublicB64);
  const aHex = toHex(a);
  const bHex = toHex(b);
  const [first, second] = aHex < bHex ? [aHex, bHex] : [bHex, aHex];
  const digest = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    first + second
  );
  // Format like Signal: groups of 5 digits from hex → numeric fingerprint
  const digits = digest.replace(/[^0-9a-f]/gi, '').slice(0, 60);
  const groups: string[] = [];
  for (let i = 0; i < 60; i += 5) {
    const chunk = digits.slice(i, i + 5);
    const n = parseInt(chunk || '0', 16) % 100000;
    groups.push(String(n).padStart(5, '0'));
  }
  // 12 groups of 5
  return groups.slice(0, 12).join(' ');
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function formatSafetyNumberDisplay(num: string): string {
  return num;
}

/** Split into 3 rows of 4 groups (Signal-style layout). */
export function formatSafetyNumberRows(num: string): string[] {
  const groups = num.trim().split(/\s+/).filter(Boolean);
  const rows: string[] = [];
  for (let i = 0; i < groups.length; i += 4) {
    rows.push(groups.slice(i, i + 4).join('  '));
  }
  return rows.length ? rows : [num];
}

/** Compare two safety numbers (ignore whitespace). */
export function safetyNumbersMatch(a: string, b: string): boolean {
  return a.replace(/\s/g, '') === b.replace(/\s/g, '');
}

export { toBase64 };
