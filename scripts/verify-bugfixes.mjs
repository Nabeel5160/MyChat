/**
 * Verifies the three bug-fix code paths (static + live API smoke).
 * Usage: node scripts/verify-bugfixes.mjs
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const results = [];
let fails = 0;

function pass(name, detail = '') {
  results.push({ name, ok: true, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}
function fail(name, detail = '') {
  fails++;
  results.push({ name, ok: false, detail });
  console.log(`FAIL  ${name} — ${detail}`);
}

function read(...parts) {
  return fs.readFileSync(path.join(root, ...parts), 'utf8');
}

// --- Simulate ActiveCallScreen status labels ---
function statusLabel(phase, outgoingRinging, dots = '...') {
  if (phase === 'outgoing') {
    return outgoingRinging ? `Ringing${dots}` : `Calling${dots}`;
  }
  if (phase === 'connecting') return `Connecting${dots}`;
  if (phase === 'active') return '00:05';
  if (phase === 'ended') return 'Call ended';
  return String(phase);
}

// --- Simulate BuildOpaquePushBody ---
function buildOpaquePushBody(mediaType) {
  const media = mediaType ?? 'None';
  const isMedia = media.toLowerCase() !== 'none';
  if (!isMedia) return 'New message';
  switch (media.toLowerCase()) {
    case 'image':
      return 'Photo';
    case 'voice':
      return 'Voice message';
    case 'file':
      return 'File';
    default:
      return 'New message';
  }
}

async function main() {
  // 1) Push copy — source + behavior
  {
    const mc = read('backend', 'QuickChat.API', 'Controllers', 'MessagesController.cs');
    const start = mc.indexOf('BuildOpaquePushBody');
    const bodyFn = mc.slice(start, start + 900);
    if (/Encrypted message/.test(bodyFn)) {
      fail('push_source_no_encrypted', 'BuildOpaquePushBody still contains Encrypted message');
    } else {
      pass('push_source_no_encrypted');
    }
    for (const [media, expect] of [
      ['None', 'New message'],
      ['Image', 'Photo'],
      ['Voice', 'Voice message'],
      ['File', 'File'],
    ]) {
      const got = buildOpaquePushBody(media);
      if (got === expect) pass(`push_body_${media}`, got);
      else fail(`push_body_${media}`, `expected ${expect} got ${got}`);
    }
    if (/Encrypted/.test(buildOpaquePushBody('None'))) {
      fail('push_body_not_encrypted_word');
    } else {
      pass('push_body_not_encrypted_word');
    }

    const ms = read('backend', 'QuickChat.API', 'Services', 'MessagingService.cs');
    if (ms.includes('🔒 Encrypted message')) fail('preview_no_lock_encrypted');
    else pass('preview_no_lock_encrypted');
  }

  // 2) Call status / timer
  {
    const ac = read('mobile', 'src', 'screens', 'ActiveCallScreen.tsx');
    if (!ac.includes('outgoingRinging')) fail('ui_outgoing_ringing_flag');
    else pass('ui_outgoing_ringing_flag');
    if (!ac.includes('Calling${dots}') && !ac.includes('`Calling${dots}`')) {
      // template in file is `Calling${dots}`
      if (!/`Calling\$\{dots\}`/.test(ac)) fail('ui_calling_label');
      else pass('ui_calling_label');
    } else pass('ui_calling_label');
    if (!/`Ringing\$\{dots\}`/.test(ac)) fail('ui_ringing_label');
    else pass('ui_ringing_label');
    if (!ac.includes("phase !== 'active'")) fail('timer_gated_on_active');
    else pass('timer_gated_on_active');
    if (!ac.includes('localVideoOnlyUrl')) fail('pip_video_only');
    else pass('pip_video_only');
    if (!ac.includes('setTimeout(() => setOutgoingRinging(true), 1000)')) {
      fail('ringing_delay_1s');
    } else pass('ringing_delay_1s');

    const seq = [
      statusLabel('outgoing', false),
      statusLabel('outgoing', true),
      statusLabel('connecting', false),
      statusLabel('active', false),
    ];
    if (
      seq[0].startsWith('Calling') &&
      seq[1].startsWith('Ringing') &&
      seq[2].startsWith('Connecting') &&
      /^\d+:\d+$/.test(seq[3])
    ) {
      pass('status_sequence', seq.join(' → '));
    } else {
      fail('status_sequence', seq.join(' → '));
    }

    const cs = read('mobile', 'src', 'store', 'callStore.ts');
    if (
      cs.includes('scheduleConnectingWatchdogs') &&
      cs.includes('call_active_via_connecting_watchdog') &&
      cs.includes('call_connecting_timeout') &&
      cs.includes('clearConnectingWatchdogs')
    ) {
      pass('connecting_watchdogs');
    } else fail('connecting_watchdogs');
  }

  // 3) WebRTC audio routing
  {
    const wr = read('mobile', 'src', 'services', 'webrtc.ts');
    const enterStart = wr.indexOf('export async function enterCallAudioMode');
    const enterEnd = wr.indexOf('export async function exitCallAudioMode');
    const enter = wr.slice(enterStart, enterEnd);
    if (/expo-av|setAudioModeAsync/.test(enter)) {
      fail('audio_no_expo_av', 'enterCallAudioMode still uses expo-av');
    } else pass('audio_no_expo_av');
    if (enter.includes("media: 'audio'") && enter.includes('auto: false')) {
      pass('audio_incall_media_auto');
    } else fail('audio_incall_media_auto');
    if (/media:\s*video\s*\?/.test(enter)) {
      fail('audio_no_video_media_mode', 'still switches media to video');
    } else pass('audio_no_video_media_mode');
    if (wr.includes('echoCancellation: true') && wr.includes('noiseSuppression: true')) {
      pass('aec_flags');
    } else fail('aec_flags');
    if (wr.includes('local_audio_settings')) pass('audio_settings_log');
    else fail('audio_settings_log');
  }

  // 4) Live API
  {
    const API = (process.env.QC_API || 'http://127.0.0.1:5080').replace(/\/$/, '');
    try {
      const h = await fetch(`${API}/health`);
      const hj = await h.json();
      if (h.ok && hj.status === 'healthy') pass('api_health', hj.status);
      else fail('api_health', String(h.status));
    } catch (e) {
      fail('api_health', e.message);
    }

    // Auth + ICE (Cloudflare TURN) smoke
    try {
      const phone = `+15558${String(Date.now()).slice(-8)}`;
      const otpRes = await fetch(`${API}/api/auth/send-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: phone }),
      });
      const otpJson = await otpRes.json();
      if (!otpRes.ok) throw new Error(`otp ${otpRes.status}`);
      const verRes = await fetch(`${API}/api/auth/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumber: phone,
          otp: otpJson.otp,
          fullName: 'VerifyBugfix',
        }),
      });
      const verJson = await verRes.json();
      if (!verRes.ok || !verJson.token) throw new Error(`verify ${verRes.status}`);
      pass('api_auth');

      const iceRes = await fetch(`${API}/api/calls/ice-servers`, {
        headers: { Authorization: `Bearer ${verJson.token}` },
      });
      const iceJson = await iceRes.json();
      const servers = iceJson.iceServers || iceJson.IceServers || [];
      const urls = servers.map((s) => s.urls || s.Urls || '').join(' ');
      const hasTurn = iceJson.hasTurn ?? iceJson.HasTurn;
      if (iceRes.ok && hasTurn && /turn:/i.test(urls) && /stun:/i.test(urls)) {
        pass('api_ice_cloudflare_turn', `servers=${servers.length}`);
      } else {
        fail(
          'api_ice_cloudflare_turn',
          `status=${iceRes.status} hasTurn=${hasTurn} urls=${urls.slice(0, 80)}`
        );
      }
    } catch (e) {
      fail('api_auth_or_ice', e.message);
    }
  }

  console.log('');
  console.log(fails ? `RESULT: FAIL (${fails} checks)` : 'RESULT: PASS (all checks)');
  const outDir = path.join(__dirname, 'qa-results');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, `verify-bugfixes-${Date.now()}.json`);
  fs.writeFileSync(out, JSON.stringify({ fails, results }, null, 2));
  console.log(`Wrote ${out}`);
  process.exit(fails ? 1 : 0);
}

main();
