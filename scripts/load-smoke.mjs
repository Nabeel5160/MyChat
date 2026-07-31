/**
 * Lightweight load smoke (Production Loop P10).
 * Usage: API on http://127.0.0.1:5080 — node scripts/load-smoke.mjs
 */
/** Accept QC_API as origin or .../api (same as other QA scripts). */
const raw = (process.env.QC_API || 'http://127.0.0.1:5080').replace(/\/$/, '');
const BASE = raw.replace(/\/api$/, '');
const API = `${BASE}/api`;
const HEALTH_N = Number(process.env.LOAD_HEALTH_N || 40);
const SEND_N = Number(process.env.LOAD_SEND_N || 20);

function pct(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
}

async function time(fn) {
  const t0 = performance.now();
  await fn();
  return performance.now() - t0;
}

async function main() {
  const healthMs = [];
  for (let i = 0; i < HEALTH_N; i++) {
    healthMs.push(
      await time(async () => {
        const r = await fetch(`${BASE}/health/ready`);
        if (!r.ok) throw new Error(`health ${r.status}`);
      })
    );
  }
  healthMs.sort((a, b) => a - b);

  const phone = `+15559${String(Date.now()).slice(-7)}`;
  const otpRes = await fetch(`${API}/auth/send-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: phone }),
  });
  const otpJson = await otpRes.json();
  const ver = await fetch(`${API}/auth/verify-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: phone, otp: otpJson.otp, fullName: 'Load Smoke' }),
  });
  const verJson = await ver.json();
  const token = verJson.token;
  if (!token) throw new Error('no token — is API Development with OTP echo?');

  const peerPhone = `+15558${String(Date.now()).slice(-7)}`;
  const otpB = await (await fetch(`${API}/auth/send-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: peerPhone }),
  })).json();
  const verB = await (await fetch(`${API}/auth/verify-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: peerPhone, otp: otpB.otp, fullName: 'Load Peer' }),
  })).json();
  const peerId = verB.user?.id;

  const sendMs = [];
  for (let i = 0; i < SEND_N; i++) {
    sendMs.push(
      await time(async () => {
        const r = await fetch(`${API}/messages/send`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            receiverId: peerId,
            content: `load-${i}`,
            isEncrypted: false,
          }),
        });
        if (!r.ok) {
          const t = await r.text();
          throw new Error(`send ${r.status} ${t.slice(0, 120)}`);
        }
      })
    );
  }
  sendMs.sort((a, b) => a - b);

  const fmt = (n) => (n == null ? 'n/a' : `${n.toFixed(1)}ms`);
  console.log(
    JSON.stringify(
      {
        health: { n: HEALTH_N, p50: fmt(pct(healthMs, 50)), p95: fmt(pct(healthMs, 95)) },
        send: { n: SEND_N, p50: fmt(pct(sendMs, 50)), p95: fmt(pct(sendMs, 95)) },
      },
      null,
      2
    )
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
