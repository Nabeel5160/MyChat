/**
 * Comprehensive smoke + status integration + regression helpers.
 * Covers: auth, contacts mutual, media, status CRUD, feed visibility,
 * expiry filtering, unauthorized access, chat message endpoints smoke.
 *
 * Run: node scripts/qa-smoke-status.mjs
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const base = process.env.QC_API || 'http://127.0.0.1:5080/api';
const results = [];

async function req(name, method, pathName, body, token, opts = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (!opts.isForm) headers['Content-Type'] = 'application/json';
  const init = { method, headers };
  if (body !== undefined) init.body = opts.isForm ? body : JSON.stringify(body);
  try {
    const res = await fetch(`${base}${pathName}`, init);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    const expect = opts.expectStatus;
    const ok = expect != null ? res.status === expect : res.status >= 200 && res.status < 300;
    results.push({ name, status: res.status, ok, detail: text.slice(0, 180) });
    return { res, json, text, ok, status: res.status };
  } catch (e) {
    results.push({ name, status: 0, ok: false, detail: String(e.message || e) });
    return { ok: false, status: 0 };
  }
}

function assert(name, cond, detail = '') {
  results.push({ name, status: cond ? 200 : 500, ok: !!cond, detail: detail || (cond ? 'ok' : 'assertion failed') });
}

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

async function login(phone, name) {
  const otp = await req(`otp ${name}`, 'POST', '/auth/send-otp', { phoneNumber: phone });
  const ver = await req(`verify ${name}`, 'POST', '/auth/verify-otp', {
    phoneNumber: phone,
    otp: otp.json?.otp,
    fullName: name,
  });
  return { token: ver.json?.token, user: ver.json?.user };
}

async function uploadPng(token, label) {
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), `${label}.png`);
  const up = await req(`upload ${label}`, 'POST', '/media/upload', form, token, { isForm: true });
  return up.json?.url || up.json?.Url;
}

(async () => {
  // --- Smoke: health (outside /api) ---
  try {
    const h = await fetch(base.replace(/\/api$/, '') + '/health');
    const t = await h.text();
    assert('smoke health', h.ok && /healthy/i.test(t), t.slice(0, 80));
  } catch (e) {
    assert('smoke health', false, String(e));
  }

  const phoneA = `+15571${String(Date.now()).slice(-6)}`;
  const phoneB = `+15572${String(Date.now()).slice(-6)}`;
  const phoneC = `+15573${String(Date.now()).slice(-6)}`;

  const A = await login(phoneA, 'Smoke A');
  const B = await login(phoneB, 'Smoke B');
  const C = await login(phoneC, 'Smoke C');

  assert('tokens issued', !!(A.token && B.token && C.token));

  // Unauthorized status feed
  await req('status feed unauthorized', 'GET', '/status/feed', undefined, undefined, { expectStatus: 401 });

  // Mutual contacts A↔B only (C is stranger)
  await req('A add B', 'POST', '/users/contacts', { contactUserId: B.user.id }, A.token);
  await req('B contacts backfill', 'GET', '/users/contacts', undefined, B.token);

  const mediaA = await uploadPng(A.token, 'status-a');
  assert('media url', !!mediaA, String(mediaA));

  const created = await req('A create status', 'POST', '/status', {
    mediaUrl: mediaA,
    mimeType: 'image/png',
    caption: 'smoke caption',
  }, A.token);
  const statusId = created.json?.id || created.json?.Id;
  assert('status id', !!statusId, String(statusId));
  const expiresAt = created.json?.expiresAt || created.json?.ExpiresAt;
  if (expiresAt) {
    const ms = new Date(expiresAt) - Date.now();
    assert('expires ~24h', ms > 23 * 3600 * 1000 && ms < 25 * 3600 * 1000, `deltaMs=${ms}`);
  } else {
    assert('expires ~24h', false, 'missing expiresAt');
  }

  // B (contact) sees A
  const feedB = await req('feed B', 'GET', '/status/feed', undefined, B.token);
  const authorsB = feedB.json?.authors || feedB.json?.Authors || [];
  const bSeesA = authorsB.some((a) => String(a.userId || a.UserId) === String(A.user.id));
  assert('contact B sees A status', bSeesA, `authors=${authorsB.length}`);

  // C (not contact) must NOT see A
  const feedC = await req('feed C stranger', 'GET', '/status/feed', undefined, C.token);
  const authorsC = feedC.json?.authors || feedC.json?.Authors || [];
  const cSeesA = authorsC.some((a) => String(a.userId || a.UserId) === String(A.user.id));
  assert('stranger C cannot see A status', !cSeesA, `authors=${authorsC.length}`);

  // A mine
  const mine = await req('mine A', 'GET', '/status/mine', undefined, A.token);
  const mineList = Array.isArray(mine.json) ? mine.json : [];
  assert('mine includes new status', mineList.some((s) => String(s.id || s.Id) === String(statusId)));

  // B cannot delete A's status
  if (statusId) {
    await req('B delete A status forbidden', 'DELETE', `/status/${statusId}`, undefined, B.token, {
      expectStatus: 404,
    });
  }

  // Invalid payloads
  await req('reject video mime', 'POST', '/status', {
    mediaUrl: mediaA, mimeType: 'video/mp4',
  }, A.token, { expectStatus: 400 });
  await req('reject external url', 'POST', '/status', {
    mediaUrl: 'https://example.com/x.png', mimeType: 'image/png',
  }, A.token, { expectStatus: 400 });

  // Second status from A
  const mediaA2 = await uploadPng(A.token, 'status-a2');
  await req('A create status 2', 'POST', '/status', {
    mediaUrl: mediaA2, mimeType: 'image/png',
  }, A.token);

  const feedB2 = await req('feed B multi', 'GET', '/status/feed', undefined, B.token);
  const aBlock = (feedB2.json?.authors || feedB2.json?.Authors || [])
    .find((a) => String(a.userId || a.UserId) === String(A.user.id));
  const updates = aBlock?.updates || aBlock?.Updates || [];
  assert('B sees 2 updates from A', updates.length >= 2, `count=${updates.length}`);

  // Chat smoke: search + send attempt
  await req('search users', 'GET', `/users/search?query=Smoke`, undefined, A.token);
  await req('conversations list', 'GET', '/messages/conversations', undefined, A.token);

  // Delete one status — gone from feeds
  if (statusId) {
    await req('A delete status', 'DELETE', `/status/${statusId}`, undefined, A.token);
    const feedAfter = await req('feed after delete', 'GET', '/status/feed', undefined, B.token);
    const afterAuthors = feedAfter.json?.authors || feedAfter.json?.Authors || [];
    const still = afterAuthors.some((a) =>
      (a.updates || a.Updates || []).some((u) => String(u.id || u.Id) === String(statusId))
    );
    assert('deleted status absent from B feed', !still);
  }

  // Profile about-text still works (regression — separate from stories)
  await req('profile about text', 'PUT', '/users/profile', {
    fullName: 'Smoke A', status: 'about text still works',
  }, A.token);
  const me = await req('me after profile', 'GET', '/users/me', undefined, A.token);
  const about = me.json?.status || me.json?.Status;
  assert('about text preserved', about === 'about text still works', String(about));

  console.log('\n=== SMOKE / STATUS / INTEGRATION QA ===');
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'} [${r.status}] ${r.name} — ${r.detail}`);
  }
  const pass = results.filter((r) => r.ok).length;
  const fail = results.filter((r) => !r.ok).length;
  console.log(`\nSUMMARY pass=${pass} fail=${fail}`);
  process.exit(fail ? 1 : 0);
})();
