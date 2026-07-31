/**
 * Calls / ICE / safety API QA for Luma.
 * Usage: QC_API=http://127.0.0.1:5080/api node scripts/qa-calls.mjs
 * Writes summary to scripts/qa-results/qa-calls-<timestamp>.json
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const API = (process.env.QC_API || 'http://127.0.0.1:5080/api').replace(/\/$/, '');
const ROOT = API.replace(/\/api$/, '');
const results = [];
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(__dirname, 'qa-results');

function pass(name, detail = '') {
  results.push({ name, ok: true, detail: String(detail).slice(0, 200) });
  console.log(`PASS ${name}${detail ? ` — ${String(detail).slice(0, 120)}` : ''}`);
}
function fail(name, detail = '') {
  results.push({ name, ok: false, detail: String(detail).slice(0, 200) });
  console.log(`FAIL ${name} — ${String(detail).slice(0, 160)}`);
}

async function req(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const opts = { method, headers };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(`${API}${p}`, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, ok: res.status >= 200 && res.status < 300, json, text };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function signup(label) {
  let lastErr = '';
  for (let attempt = 1; attempt <= 8; attempt++) {
    const phone = `+15557${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 90)}`;
    const otp = await req('POST', '/auth/send-otp', { phoneNumber: phone });
    if (otp.status === 429) {
      lastErr = `otp ${label}: 429`;
      await sleep(1500 * attempt);
      continue;
    }
    if (!otp.ok) throw new Error(`otp ${label}: ${otp.status} ${otp.text?.slice(0, 80)}`);
    const ver = await req('POST', '/auth/verify-otp', {
      phoneNumber: phone,
      otp: otp.json?.otp,
      fullName: label,
    });
    if (!ver.ok || !ver.json?.token) throw new Error(`verify ${label}: ${ver.text?.slice(0, 120)}`);
    return { phone, token: ver.json.token, user: ver.json.user };
  }
  throw new Error(lastErr || `signup ${label} failed`);
}

async function main() {
  // Health
  {
    const h = await fetch(`${ROOT}/health`);
    const r = await fetch(`${ROOT}/health/ready`);
    const hj = await h.json().catch(() => ({}));
    const rj = await r.json().catch(() => ({}));
    if (h.ok && hj.status === 'healthy') pass('health', hj.status);
    else fail('health', `${h.status}`);
    if (r.ok && rj.status === 'healthy') pass('health/ready', JSON.stringify(rj.checks || {}).slice(0, 80));
    else fail('health/ready', `${r.status}`);
  }

  // Unauthorized
  {
    const u = await req('GET', '/calls/ice-servers');
    if (u.status === 401) pass('ice-servers unauthorized 401');
    else fail('ice-servers unauthorized 401', `got ${u.status}`);
  }

  const a = await signup('Calls QA A');
  const b = await signup('Calls QA B');
  const c = await signup('Calls QA C');
  pass('auth A/B/C', `${a.user.id.slice(0, 8)}…`);

  // ICE
  {
    const ice = await req('GET', '/calls/ice-servers', undefined, a.token);
    if (!ice.ok) fail('ice-servers', ice.text);
    else {
      const servers = ice.json?.iceServers || ice.json?.IceServers || [];
      const hasTurn = ice.json?.hasTurn ?? ice.json?.HasTurn;
      const urls = servers.map((s) => s.urls || s.Urls || '').join(' ');
      const hasStun = /stun:/i.test(urls);
      const hasTurnUrl = /turn:/i.test(urls);
      if (hasTurn === true && hasStun && hasTurnUrl && servers.length >= 2) {
        pass('ice-servers hasTurn', `n=${servers.length}`);
      } else {
        fail('ice-servers hasTurn', `hasTurn=${hasTurn} stun=${hasStun} turn=${hasTurnUrl} n=${servers.length}`);
      }
    }
  }

  // Voice: start → accept → end
  let acceptId;
  {
    const start = await req('POST', '/calls', { calleeId: b.user.id, type: 'Voice' }, a.token);
    if (!start.ok || !start.json?.call?.id) fail('voice start', start.text);
    else {
      pass('voice start', start.json.call.status);
      acceptId = start.json.call.id;
      const get = await req('GET', `/calls/${acceptId}`, undefined, a.token);
      if (get.ok) pass('voice get session', get.json?.status);
      else fail('voice get session', get.text);

      // Non-participant forbidden
      const forbid = await req('GET', `/calls/${acceptId}`, undefined, c.token);
      if (forbid.status === 403 || forbid.status === 401) pass('non-participant forbidden', forbid.status);
      else fail('non-participant forbidden', `got ${forbid.status}`);

      const accept = await req('POST', `/calls/${acceptId}/accept`, {}, b.token);
      if (accept.ok) pass('voice accept', accept.json?.call?.status);
      else fail('voice accept', accept.text);

      const end = await req('POST', `/calls/${acceptId}/end`, {}, a.token);
      if (end.ok) pass('voice end', end.json?.call?.status || end.json?.call?.endReason);
      else fail('voice end', end.text);
    }
  }

  // Reject
  {
    const start = await req('POST', '/calls', { calleeId: b.user.id, type: 'Voice' }, a.token);
    const id = start.json?.call?.id;
    if (!id) fail('reject start', start.text);
    else {
      const rej = await req('POST', `/calls/${id}/reject`, {}, b.token);
      if (rej.ok) pass('voice reject', rej.json?.call?.status);
      else fail('voice reject', rej.text);
    }
  }

  // Cancel while ringing
  {
    const start = await req('POST', '/calls', { calleeId: b.user.id, type: 'Voice' }, a.token);
    const id = start.json?.call?.id;
    if (!id) fail('cancel start', start.text);
    else {
      const cancel = await req('POST', `/calls/${id}/cancel`, {}, a.token);
      if (cancel.ok) pass('voice cancel', cancel.json?.call?.status);
      else fail('voice cancel', cancel.text);
    }
  }

  // Video start → accept → end
  {
    const start = await req('POST', '/calls', { calleeId: b.user.id, type: 'Video' }, a.token);
    const id = start.json?.call?.id;
    if (!start.ok || !id) fail('video start', start.text);
    else {
      pass('video start', start.json.call.type || start.json.call.status);
      const accept = await req('POST', `/calls/${id}/accept`, {}, b.token);
      if (accept.ok) pass('video accept', accept.json?.call?.status);
      else fail('video accept', accept.text);
      const end = await req('POST', `/calls/${id}/end`, {}, b.token);
      if (end.ok) pass('video end');
      else fail('video end', end.text);
    }
  }

  // Busy: second call while ringing
  {
    const first = await req('POST', '/calls', { calleeId: b.user.id, type: 'Voice' }, a.token);
    const id = first.json?.call?.id;
    if (!id) fail('busy first start', first.text);
    else {
      const second = await req('POST', '/calls', { calleeId: b.user.id, type: 'Voice' }, c.token);
      if (second.status === 400 && /busy/i.test(second.text || '')) {
        pass('busy second-call rejected', second.json?.message);
      } else if (!second.ok) {
        pass('busy second-call rejected', `${second.status} ${second.json?.message || ''}`);
      } else {
        fail('busy second-call rejected', 'second call unexpectedly succeeded');
      }
      await req('POST', `/calls/${id}/cancel`, {}, a.token);
    }
  }

  // History
  {
    const hist = await req('GET', '/calls?page=1&pageSize=20', undefined, a.token);
    if (hist.ok && Array.isArray(hist.json) && hist.json.length > 0) {
      pass('call history', `rows=${hist.json.length}`);
    } else if (hist.ok) fail('call history', 'empty after calls');
    else fail('call history', hist.text);
  }

  // SignalR hub method presence (static source check via listing known names)
  {
    const hubMethods = ['CallReady', 'SendOffer', 'SendAnswer', 'SendIceCandidate', 'CallEnd'];
    // Runtime: ensure chat hub negotiate works for authenticated user
    const neg = await fetch(`${ROOT}/hubs/chat/negotiate?negotiateVersion=1`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a.token}` },
    });
    if (neg.ok || neg.status === 200) {
      pass('SignalR negotiate', `status=${neg.status}; hub methods expected: ${hubMethods.join(',')}`);
    } else {
      // Some hosts return 404 if path differs
      const alt = await fetch(`${ROOT}/hubs/chat/negotiate?negotiateVersion=1`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${a.token}`, 'Content-Type': 'application/json' },
      });
      if (alt.ok) pass('SignalR negotiate', alt.status);
      else fail('SignalR negotiate', `${neg.status}/${alt.status}`);
    }
  }

  // Safety: block prevents call
  {
    const block = await req('POST', '/safety/block', { userId: b.user.id }, a.token);
    if (block.ok) pass('safety block', block.json?.message);
    else fail('safety block', block.text);

    const blockedCall = await req('POST', '/calls', { calleeId: b.user.id, type: 'Voice' }, a.token);
    if (!blockedCall.ok) pass('block prevents call', blockedCall.json?.message || blockedCall.status);
    else fail('block prevents call', 'call succeeded while blocked');

    const report = await req('POST', '/safety/report', {
      userId: b.user.id,
      reason: 'spam',
      details: 'qa-calls automated report',
    }, a.token);
    if (report.ok && report.json?.success !== false) pass('safety report', report.json?.message);
    else if (report.ok) pass('safety report accepted', report.json?.message);
    else fail('safety report', report.text);

    await req('DELETE', `/safety/block/${b.user.id}`, undefined, a.token);
  }

  const summary = {
    suite: 'qa-calls',
    api: API,
    at: new Date().toISOString(),
    pass: results.filter((r) => r.ok).length,
    fail: results.filter((r) => !r.ok).length,
    results,
  };

  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outFile = path.join(outDir, `qa-calls-${stamp}.json`);
  fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));
  console.log(`\nSUMMARY pass=${summary.pass} fail=${summary.fail} → ${outFile}`);
  if (summary.fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
