/**
 * Loop 6 self-test: RFC 5869 HKDF vectors, Double Ratchet out-of-order,
 * media AES-GCM / secretbox round-trip + wrong-key fail.
 *
 * Run from mobile/:  npm run test:crypto
 * (uses npx tsx so TS extensionless imports resolve)
 */
import nacl from 'tweetnacl';
import { hkdf, hkdfExtract, hkdfExpand } from '../src/crypto/hkdf';
import { hmacSha256, sha256 } from '../src/crypto/sha256';
import { encryptWithSession, decryptWithSession, MAX_SKIP } from '../src/crypto/sessionCrypto';
import { secretBox, secretBoxOpen, toBase64 } from '../src/crypto/naclUtil';
import type { SessionState } from '../src/crypto/types';

function hex(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function assertEq(label: string, a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length || !a.every((v, i) => v === b[i])) {
    throw new Error(
      `${label} mismatch\n got: ${Buffer.from(a).toString('hex')}\n want: ${Buffer.from(b).toString('hex')}`
    );
  }
  console.log(`  OK ${label}`);
}

async function assertThrows(label: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    throw new Error(`${label}: expected throw`);
  } catch (e: any) {
    if (String(e?.message || e).includes('expected throw')) throw e;
    console.log(`  OK ${label} (threw as expected)`);
  }
}

async function testHkdfRfc5869() {
  console.log('A4 RFC 5869 HKDF-SHA-256');

  const ikm1 = hex('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b');
  const salt1 = hex('000102030405060708090a0b0c');
  const info1 = hex('f0f1f2f3f4f5f6f7f8f9');
  const prk1 = hkdfExtract(ikm1, salt1);
  assertEq(
    'TC1 PRK',
    prk1,
    hex('077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5')
  );
  const okm1 = hkdfExpand(prk1, info1, 42);
  assertEq(
    'TC1 OKM',
    okm1,
    hex(
      '3cb25f25faacd57a90434f64d0362f2a' +
        '2d2d0a90cf1a5a4c5db02d56ecc4c5bf' +
        '34007208d5b887185865'
    )
  );

  const ikm2 = hex(
    '000102030405060708090a0b0c0d0e0f' +
      '101112131415161718191a1b1c1d1e1f' +
      '202122232425262728292a2b2c2d2e2f' +
      '303132333435363738393a3b3c3d3e3f' +
      '404142434445464748494a4b4c4d4e4f'
  );
  const salt2 = hex(
    '606162636465666768696a6b6c6d6e6f' +
      '707172737475767778797a7b7c7d7e7f' +
      '808182838485868788898a8b8c8d8e8f' +
      '909192939495969798999a9b9c9d9e9f' +
      'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf'
  );
  const info2 = hex(
    'b0b1b2b3b4b5b6b7b8b9babbbcbdbebf' +
      'c0c1c2c3c4c5c6c7c8c9cacbcccdcecf' +
      'd0d1d2d3d4d5d6d7d8d9dadbdcdddedf' +
      'e0e1e2e3e4e5e6e7e8e9eaebecedeeef' +
      'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff'
  );
  const okm2 = hkdf(ikm2, info2, 82, salt2);
  assertEq(
    'TC2 OKM',
    okm2,
    hex(
      'b11e398dc80327a1c8e7f78c596a4934' +
        '4f012eda2d4efad8a050cc4c19afa97c' +
        '59045a99cac7827271cb41c65e590e09' +
        'da3275600c2f09b8367793a9aca3db71' +
        'cc30c58179ec3e87c14c01d5c1f3434f' +
        '1d87'
    )
  );

  const ikm3 = hex('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b');
  const okm3 = hkdf(ikm3, new Uint8Array(0), 42);
  assertEq(
    'TC3 OKM',
    okm3,
    hex(
      '8da4e775a563c18f715f802a063c5a31' +
        'b8a11f5c5ee1879ec3454e5f3c738d2d' +
        '9d201395faa4b61a96c8'
    )
  );

  assertEq(
    'SHA-256("abc")',
    sha256(new TextEncoder().encode('abc')),
    hex('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  );
  void hmacSha256;
}

function baseSession(overrides: Partial<SessionState> = {}): SessionState {
  const root = nacl.randomBytes(32);
  const send = nacl.randomBytes(32);
  const dh = nacl.box.keyPair();
  return {
    remoteUserId: 'u',
    remoteDeviceId: 'd',
    remoteIdentityKey: 'ik',
    rootKey: toBase64(root),
    sendChainKey: toBase64(send),
    recvChainKey: toBase64(nacl.randomBytes(32)),
    sendN: 0,
    recvN: 0,
    prevSendN: 0,
    dhSendPublic: toBase64(dh.publicKey),
    dhSendPrivate: toBase64(dh.secretKey),
    dhRecvPublic: toBase64(dh.publicKey),
    localIdentityKey: 'local',
    skippedKeys: {},
    ...overrides,
  };
}

async function testRatchetOutOfOrder() {
  console.log('A2 Double Ratchet skipped-message keys');

  const aliceSend = nacl.randomBytes(32);
  const aliceDh = nacl.box.keyPair();
  let alice: SessionState = baseSession({
    sendChainKey: toBase64(aliceSend),
    recvChainKey: toBase64(nacl.randomBytes(32)),
    dhSendPublic: toBase64(aliceDh.publicKey),
    dhSendPrivate: toBase64(aliceDh.secretKey),
    dhRecvPublic: 'bob-old',
  });
  let bob: SessionState = baseSession({
    sendChainKey: toBase64(nacl.randomBytes(32)),
    recvChainKey: toBase64(aliceSend),
    dhSendPublic: toBase64(nacl.box.keyPair().publicKey),
    dhSendPrivate: toBase64(nacl.box.keyPair().secretKey),
    dhRecvPublic: toBase64(aliceDh.publicKey),
  });

  const enc0 = encryptWithSession(alice, 'm0');
  alice = enc0.session;
  const enc1 = encryptWithSession(alice, 'm1');
  alice = enc1.session;
  const enc2 = encryptWithSession(alice, 'm2');

  let d2 = decryptWithSession(bob, enc2.header, enc2.ciphertext, enc2.nonce);
  bob = d2.session;
  if (d2.plaintext !== 'm2') throw new Error('expected m2');
  if (!bob.skippedKeys || Object.keys(bob.skippedKeys).length < 2) {
    throw new Error('expected skipped keys for 0 and 1');
  }
  console.log('  OK decrypt late index first (stored skips)');

  let d0 = decryptWithSession(bob, enc0.header, enc0.ciphertext, enc0.nonce);
  bob = d0.session;
  if (d0.plaintext !== 'm0') throw new Error('expected m0');
  console.log('  OK decrypt skipped m0');

  let d1 = decryptWithSession(bob, enc1.header, enc1.ciphertext, enc1.nonce);
  bob = d1.session;
  if (d1.plaintext !== 'm1') throw new Error('expected m1');
  console.log('  OK decrypt skipped m1');

  await assertThrows('too many skips rejected', () => {
    const bad = { ...enc2.header, n: bob.recvN + MAX_SKIP + 5 };
    decryptWithSession(bob, bad, enc2.ciphertext, enc2.nonce);
  });
}

async function testMediaCiphers() {
  console.log('A3 Media AES-GCM / secretbox');

  const plain = new TextEncoder().encode('quickchat-media-bytes');
  const key = nacl.randomBytes(32);

  const boxed = secretBox(plain, key);
  assertEq('secretbox round-trip', secretBoxOpen(boxed.ciphertext, boxed.nonce, key), plain);
  await assertThrows('secretbox wrong key', () => {
    secretBoxOpen(boxed.ciphertext, boxed.nonce, nacl.randomBytes(32));
  });

  const subtle = globalThis.crypto.subtle;
  const iv = nacl.randomBytes(12);
  const cryptoKey = await subtle.importKey('raw', key, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, plain));
  const pt = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, ct));
  assertEq('aes-gcm round-trip', pt, plain);
  await assertThrows('aes-gcm wrong key', async () => {
    const badKey = await subtle.importKey('raw', nacl.randomBytes(32), { name: 'AES-GCM' }, false, [
      'decrypt',
    ]);
    await subtle.decrypt({ name: 'AES-GCM', iv }, badKey, ct);
  });
}

async function main() {
  console.log('QuickChat Loop 6 crypto self-test\n');
  await testHkdfRfc5869();
  await testRatchetOutOfOrder();
  await testMediaCiphers();
  console.log('\nAll Loop 6 self-tests passed.');
}

main().catch((e) => {
  console.error('\nFAILED:', e);
  process.exit(1);
});
