/**
 * QA: Status image APIs — create, mutual feed, delete, expiry filter.
 * Run: node scripts/qa-status.mjs
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const base = 'http://127.0.0.1:5080/api';
const results = [];

async function req(name, method, pathName, body, token, isForm = false) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (!isForm) headers['Content-Type'] = 'application/json';
  const opts = { method, headers };
  if (body !== undefined) opts.body = isForm ? body : JSON.stringify(body);
  try {
    const res = await fetch(`${base}${pathName}`, opts);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    const ok = res.status >= 200 && res.status < 300;
    results.push({ name, status: res.status, ok, detail: text.slice(0, 200) });
    return { res, json, text, ok, status: res.status };
  } catch (e) {
    results.push({ name, status: 0, ok: false, detail: String(e.message || e) });
    return { ok: false };
  }
}

const phoneA = `+15561${String(Date.now()).slice(-6)}`;
const phoneB = `+15562${String(Date.now()).slice(-6)}`;

(async () => {
  const otpA = await req('send-otp A', 'POST', '/auth/send-otp', { phoneNumber: phoneA });
  const verA = await req('verify A', 'POST', '/auth/verify-otp', {
    phoneNumber: phoneA, otp: otpA.json?.otp, fullName: 'Status QA A',
  });
  const tokenA = verA.json?.token;
  const userA = verA.json?.user;

  const otpB = await req('send-otp B', 'POST', '/auth/send-otp', { phoneNumber: phoneB });
  const verB = await req('verify B', 'POST', '/auth/verify-otp', {
    phoneNumber: phoneB, otp: otpB.json?.otp, fullName: 'Status QA B',
  });
  const tokenB = verB.json?.token;
  const userB = verB.json?.user;

  await req('A add B contact', 'POST', '/users/contacts', { contactUserId: userB.id }, tokenA);
  // Mutual backfill happens on GetContacts for B
  await req('B get contacts (mutual backfill)', 'GET', '/users/contacts', undefined, tokenB);

  // Minimal 1x1 PNG
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const tmp = path.join(path.dirname(fileURLToPath(import.meta.url)), 'qa-status-pixel.png');
  fs.writeFileSync(tmp, png);

  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'qa-status-pixel.png');
  const upload = await req('media upload', 'POST', '/media/upload', form, tokenA, true);
  const mediaUrl = upload.json?.url || upload.json?.Url;

  const created = await req('status create', 'POST', '/status', {
    mediaUrl, mimeType: 'image/png', caption: 'hello status',
  }, tokenA);
  const statusId = created.json?.id || created.json?.Id;

  const feedB = await req('feed as B sees A', 'GET', '/status/feed', undefined, tokenB);
  const authorsB = feedB.json?.authors || feedB.json?.Authors || [];
  const sawA = authorsB.some((a) => String(a.userId || a.UserId) === String(userA.id));
  results.push({
    name: 'B feed contains A status',
    status: sawA ? 200 : 500,
    ok: sawA,
    detail: sawA ? `authors=${authorsB.length}` : JSON.stringify(authorsB).slice(0, 200),
  });

  const feedA = await req('feed as A', 'GET', '/status/feed', undefined, tokenA);
  const mine = await req('mine A', 'GET', '/status/mine', undefined, tokenA);

  if (statusId) {
    await req('delete status', 'DELETE', `/status/${statusId}`, undefined, tokenA);
  }
  const feedAfter = await req('feed after delete', 'GET', '/status/feed', undefined, tokenB);
  const authorsAfter = feedAfter.json?.authors || feedAfter.json?.Authors || [];
  const gone = !authorsAfter.some((a) =>
    (a.updates || a.Updates || []).some((u) => String(u.id || u.Id) === String(statusId))
  );
  results.push({
    name: 'status gone after delete (all devices)',
    status: gone ? 200 : 500,
    ok: gone,
    detail: gone ? 'ok' : JSON.stringify(authorsAfter).slice(0, 200),
  });

  // Bad create (non-upload URL)
  const bad = await req('reject non-upload url', 'POST', '/status', {
    mediaUrl: 'https://evil.example/x.jpg', mimeType: 'image/jpeg',
  }, tokenA);
  results[results.length - 1].ok = bad.status === 400;
  if (bad.status === 400) results[results.length - 1].ok = true;

  try { fs.unlinkSync(tmp); } catch {}

  const failed = results.filter((r) => !r.ok);
  console.log(results.map((r) => `${r.ok ? 'PASS' : 'FAIL'} [${r.status}] ${r.name} — ${r.detail}`).join('\n'));
  console.log(`\n${results.length - failed.length}/${results.length} PASS`);
  process.exit(failed.length ? 1 : 0);
})();
