const base = 'http://127.0.0.1:5080/api';
const results = [];

async function req(name, method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const opts = { method, headers };
  if (body !== undefined) opts.body = JSON.stringify(body);
  try {
    const res = await fetch(`${base}${path}`, opts);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    const ok = res.status >= 200 && res.status < 300;
    results.push({ name, status: res.status, ok, detail: text.slice(0, 160) });
    return { res, json, text, ok, status: res.status };
  } catch (e) {
    results.push({ name, status: 0, ok: false, detail: String(e.message || e) });
    return { ok: false };
  }
}

function b64(n) {
  const a = Buffer.alloc(n);
  for (let i = 0; i < n; i++) a[i] = (i * 17 + 3) & 255;
  return a.toString('base64');
}

const phoneA = `+15551${String(Date.now()).slice(-6)}`;
const phoneB = `+15552${String(Date.now()).slice(-6)}`;

(async () => {
  const otpA = await req('auth/send-otp A', 'POST', '/auth/send-otp', { phoneNumber: phoneA });
  const verA = await req('auth/verify-otp A', 'POST', '/auth/verify-otp', {
    phoneNumber: phoneA, otp: otpA.json?.otp, fullName: 'QA User A',
  });
  const tokenA = verA.json?.token;
  const userA = verA.json?.user;

  const otpB = await req('auth/send-otp B', 'POST', '/auth/send-otp', { phoneNumber: phoneB });
  const verB = await req('auth/verify-otp B', 'POST', '/auth/verify-otp', {
    phoneNumber: phoneB, otp: otpB.json?.otp, fullName: 'QA User B',
  });
  const tokenB = verB.json?.token;
  const userB = verB.json?.user;

  await req('users/me', 'GET', '/users/me', undefined, tokenA);
  await req('users/search', 'GET', `/users/search?query=QA`, undefined, tokenA);

  const ik = b64(32), spk = b64(32), sig = b64(64), opk = b64(32);
  const devA = `qa_a_${Date.now().toString(36)}`;
  const devB = `qa_b_${Date.now().toString(36)}`;

  await req('keys/devices register A', 'POST', '/keys/devices', {
    clientDeviceId: devA, deviceName: 'QA-A', registrationId: 111,
    identityKeyPublic: ik, signedPreKeyId: 1, signedPreKeyPublic: spk, signedPreKeySignature: sig,
    oneTimePreKeys: [{ keyId: 1, publicKey: opk }],
  }, tokenA);

  await req('keys/devices register B', 'POST', '/keys/devices', {
    clientDeviceId: devB, deviceName: 'QA-B', registrationId: 222,
    identityKeyPublic: ik, signedPreKeyId: 1, signedPreKeyPublic: spk, signedPreKeySignature: sig,
    oneTimePreKeys: [{ keyId: 1, publicKey: opk }],
  }, tokenB);

  const regWarn = await req('keys/devices me', 'GET', `/keys/devices/me?clientDeviceId=${devA}`, undefined, tokenA);
  await req('keys/has-keys', 'GET', `/keys/users/${userB.id}/has-keys`, undefined, tokenA);
  await req('keys/bundles', 'GET', `/keys/users/${userB.id}/devices?consumeOpk=false`, undefined, tokenA);

  const link = await req('keys/link create', 'POST', '/keys/devices/link', { clientDeviceId: devA }, tokenA);
  await req('keys/push-token', 'POST', '/keys/devices/push-token', {
    deviceToken: 'ExponentPushToken[qa]', clientDeviceId: devA,
  }, tokenA);
  await req('users/device-token', 'POST', '/users/device-token', {
    deviceToken: 'ExponentPushToken[qa2]', clientDeviceId: devA,
  }, tokenA);

  // First send may auto-create E2E conversation (both have keys) — plaintext is expected to fail.
  const send1 = await req('messages/send plaintext attempt', 'POST', '/messages/send', {
    receiverId: userB.id, content: 'hello plaintext', mediaType: 'None', isEncrypted: false,
  }, tokenA);
  if (send1.status === 400 && /end-to-end|Plaintext/i.test(send1.text || '')) {
    const last = results[results.length - 1];
    last.ok = true;
    last.detail = `expected reject (E2E): ${last.detail}`;
  }

  const convs = await req('messages/conversations', 'GET', '/messages/conversations', undefined, tokenA);
  const list = Array.isArray(convs.json) ? convs.json : [];
  const conv = list[0];
  const convId = conv?.id || conv?.Id;
  const mode = conv?.encryptionMode || conv?.EncryptionMode;

  const envelope = JSON.stringify({
    v: 1,
    senderDeviceId: devA,
    payloadKind: 'text',
    envelopes: [{
      recipientDeviceId: devB,
      type: 2,
      body: JSON.stringify({ ciphertext: 'YWJj', nonce: 'ZGVm', header: { dhPublic: ik, n: 0, pn: 0 } }),
    }],
  });

  await req('messages/send E2E envelope', 'POST', '/messages/send', {
    conversationId: convId, receiverId: userB.id, content: envelope,
    mediaType: 'None', isEncrypted: true, senderDeviceId: devA,
  }, tokenA);

  const reject = await req('messages/send reject plaintext on E2E', 'POST', '/messages/send', {
    conversationId: convId, content: 'should-fail', mediaType: 'None', isEncrypted: false,
  }, tokenA);
  // Expect 400 when mode is E2E
  if (mode === 'E2E' || mode === 'e2e') {
    const last = results[results.length - 1];
    last.ok = last.status === 400;
    last.detail = `expected 400 on E2E plaintext, got ${last.status}: ${last.detail}`;
  }

  if (convId) {
    await req('messages/history', 'GET', `/messages/conversations/${convId}`, undefined, tokenA);
    await req('messages/read', 'POST', `/messages/conversations/${convId}/read`, {}, tokenA);
  }

  const grp = await req('groups/create', 'POST', '/groups', {
    title: 'QA Group', memberIds: [userB.id],
  }, tokenA);
  const grpId = grp.json?.id;
  if (grpId) {
    await req('groups/get', 'GET', `/groups/${grpId}`, undefined, tokenA);
    await req('groups/add-members', 'POST', `/groups/${grpId}/members`, { memberIds: [] }, tokenA);
  }

  const devA2 = `qa_a2_${Date.now().toString(36)}`;
  await req('keys/devices register A2', 'POST', '/keys/devices', {
    clientDeviceId: devA2, deviceName: 'QA-A2', registrationId: 333,
    identityKeyPublic: ik, signedPreKeyId: 1, signedPreKeyPublic: spk, signedPreKeySignature: sig,
    oneTimePreKeys: [{ keyId: 2, publicKey: opk }],
  }, tokenA);
  await req('keys/revoke A2', 'DELETE', `/keys/devices/${encodeURIComponent(devA2)}?currentClientDeviceId=${encodeURIComponent(devA)}`, undefined, tokenA);

  if (link.json?.code) {
    // Claim from "second device" of same user A after registering A2 already revoked — use new A3
    const devA3 = `qa_a3_${Date.now().toString(36)}`;
    await req('keys/devices register A3', 'POST', '/keys/devices', {
      clientDeviceId: devA3, deviceName: 'QA-A3', registrationId: 444,
      identityKeyPublic: ik, signedPreKeyId: 1, signedPreKeyPublic: spk, signedPreKeySignature: sig,
      oneTimePreKeys: [{ keyId: 3, publicKey: opk }],
    }, tokenA);
    await req('keys/link claim', 'POST', '/keys/devices/link/claim', {
      code: link.json.code, clientDeviceId: devA3,
    }, tokenA);
  }

  console.log('\n=== API QA RESULTS ===');
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'} [${r.status}] ${r.name} — ${r.detail}`);
  }
  const pass = results.filter(r => r.ok).length;
  const fail = results.filter(r => !r.ok).length;
  console.log(`\nSUMMARY pass=${pass} fail=${fail} convMode=${mode || 'n/a'} phones=${phoneA},${phoneB}`);
  if (fail) process.exit(1);
})();
