# QuickChat End-to-End Encryption

Signal-style E2E for QuickChat: **X3DH + Double Ratchet** concepts on the client, server as ciphertext relay only. Private keys never leave the device.

## Architecture

```
Mobile (Expo)                         API (ASP.NET)
─────────────────                     ─────────────────
Identity + prekeys (SecureStore)  →   POST /api/keys/devices  (public only)
Fetch peer bundles                ←   GET  /api/keys/users/{id}/devices
Encrypt (X3DH / ratchet / sender keys)
Send opaque envelope              →   POST /api/messages/send (Content = ciphertext)
SignalR ReceiveMessage            ←   relays MessageDto (ciphertext)
Decrypt locally                   →   UI shows plaintext
```

| Layer | Responsibility |
|--------|----------------|
| **Identity key** | Long-term X25519 (+ Ed25519 for signed prekeys), in SecureStore |
| **Signed prekey + OPKs** | Published to server; OPK consumed once per new session |
| **X3DH** | First message to a device establishes shared root material |
| **Double Ratchet** | Per-message chain keys + DH ratchet + skipped-message key store |
| **Sender keys (groups)** | WhatsApp-style chain per sender; distribution via 1:1 sessions |
| **Media** | AES-256-GCM when WebCrypto is available; else nacl secretbox. File key + `cipher` tag inside Signal envelope |

### EncryptionMode

- `Plaintext` — legacy conversations (body stored as cleartext).
- `E2E` — default for **new DMs when both users have keys**, and for **new groups**.
- Clients send `isEncrypted: true` with a JSON multi-device envelope in `Content`.
- Server **rejects** plaintext user messages on `EncryptionMode=E2E` (HTTP 400).
- Server last-message preview and push bodies are opaque (`Encrypted message` / media type label).
- Call lifecycle lines (`Missed video call`, …) are allowlisted system plaintext only.

### Envelope schema (v=1)

`Content` for encrypted messages must be JSON:

```json
{
  "v": 1,
  "senderDeviceId": "<clientDeviceId>",
  "payloadKind": "text" | "media" | "senderKeyDistribution",
  "envelopes": [
    {
      "recipientDeviceId": "<id>",
      "type": 1 | 2 | 3 | 4,
      "body": "{ ... opaque ciphertext JSON ... }"
    }
  ]
}
```

Validated by `E2EEnvelopeValidator` (shape only — server never decrypts). Request `senderDeviceId` must match `envelope.senderDeviceId`.

### Multi-device

- `Device` + `OneTimePreKey` tables; each install has a `clientDeviceId`.
- Send path fans out: encrypt separately for **every recipient device** and **other own devices** (sync).
- Device link: short codes + shareable QR JSON payload (`POST /api/keys/devices/link` + claim). Manual code entry on the new device; **no in-app camera QR scanner** (share / paste payload instead).
- Revoke (`DELETE /api/keys/devices/{clientDeviceId}`) clears push and drops the device from bundles / fan-out.

## Crypto library choice (Expo)

| Option | Result |
|--------|--------|
| `@privacyresearch/libsignal-protocol-typescript` | Needs Web Crypto / storage adapters; **not loaded in Expo Go** — reserved behind `signalBackend` facade + `EXPO_PUBLIC_SIGNAL_BACKEND=libsignal` (dev client) |
| Native libsignal | Breaks Expo Go |
| **Default: `tweetnacl` + `expo-secure-store` + RFC 5869 HKDF (pure JS)** | Works in Expo Go; Signal-*compatible* design |

**Loop 6 status: Done (Partial on A1)** — see Loop 6 details below.

Honest remaining deviations from official Signal:

1. Not wire-compatible with official Signal/libsignal clients (tweetnacl X3DH/DR, not libsignal protobufs).
2. Sealed sender / certificates still out of scope.
3. Media prefers AES-GCM but falls back to secretbox when SubtleCrypto AES-GCM is unavailable; envelopes mark `cipher`.
4. Official libsignal backend is a documented upgrade path requiring a **custom development build**, not Expo Go.

Module map: `mobile/src/crypto/` (`naclUtil`, `hkdf`, `sha256`, `keyStore`, `ratchet`, `sessionCrypto`, `senderKeys`, `mediaCrypto`, `signalBackend`, `e2eService`, `bootstrap`, `safetyNumber`).

## Keys & recovery (G1 — no cloud key backup)

- Private keys (identity, signed prekeys, session/ratchet state, sender keys) live **only** in SecureStore on the device.
- The server stores **public** bundles and one-time prekeys only. It never receives private keys and **does not offer cloud key backup / restore**.
- **Reinstall, clear app data, or a new install on another phone without a link code** = a **new identity** on that device.
- Ciphertext already stored for the old identity **cannot be decrypted** on the new install (history stays locked / undecryptable).
- Linking a second device (link code) registers a **new** device keypair and fans out future messages; it does **not** export or restore the primary’s private keys from the cloud.
- Safety number (shield icon in DM header) is a fingerprint of both identity public keys — compare out-of-band.
- Profile → **Encryption** surfaces this policy in-app (keys stay on device; no cloud backup; reinstall = new identity).

## API surface

| Method | Path | Notes |
|--------|------|--------|
| POST | `/api/keys/devices` | Register/refresh public bundle + OPKs |
| POST | `/api/keys/devices/prekeys` | Top up OPKs |
| GET | `/api/keys/devices/me` | Remaining OPK counts / device list |
| DELETE | `/api/keys/devices/{clientDeviceId}` | Revoke device |
| POST | `/api/keys/devices/link` | Create short link code + QR share payload |
| POST | `/api/keys/devices/link/claim` | Confirm secondary device |
| POST | `/api/keys/devices/push-token` | Per-device push token |
| GET | `/api/keys/users/{userId}/devices` | Bundles (consumes one OPK per device) |
| GET | `/api/keys/users/{userId}/has-keys` | Whether peer can do E2E |
| POST | `/api/messages/send` | `isEncrypted`, `senderDeviceId`, opaque `content`; E2E chats reject plaintext |

## How to test (two users) — G4 checklist

Use two accounts (**User A**, **User B**) on two devices/simulators (or two Expo sessions). Mark each row as you go.

### Setup

| # | Step | Pass when |
|---|------|-----------|
| S1 | Start API (`dotnet run` in `backend/QuickChat.API`) so migrations apply | API healthy; E2E tables present |
| S2 | Mobile: `cd mobile && npm install && npx expo start` | Expo Go loads (E2E needs no native rebuild) |
| S3 | Sign in as A and B | Both sessions authenticated |

### Acceptance checklist

| # | Scenario | Steps | Acceptance criteria |
|---|----------|-------|---------------------|
| **T1** | Bootstrap | Open app as A and B after login | No console `E2E bootstrap failed`; `POST /api/keys/devices` succeeds; Profile → Encryption available |
| **T2** | DM encrypt | A searches B, opens chat, sends text | Message sends with `isEncrypted: true`; composer not blocked once peer has keys |
| **T3** | DB / network opaque | Inspect DB `Messages.Content` or send request body | Content is JSON envelope (`"v":1`, `"envelopes":[...]`), **not** readable plaintext |
| **T4** | Decrypt | B receives via SignalR and/or history refresh | B sees the same plaintext in the bubble; no raw envelope JSON in UI |
| **T5** | Safety number | Both open shield / Safety Number in the DM | Both see the **same** safety number; match flow works; share optional |
| **T6** | Media `.enc` | A sends an image (or file/voice) | Upload is `.enc` / `application/octet-stream`; B decrypts in cache and can view; server has no useful plaintext thumb for encrypted media |
| **T7** | Group sender keys | Create group with A+B; send messages | Messages use sender-key path (`payloadKind` text/media after distribution); conversation preview stays opaque |
| **T8** | Opaque push | With a push-capable build / token registered, send E2E message | Notification body is generic (`Encrypted message` / `Encrypted photo` / …), **never** equals message text or ciphertext |
| **T9** | Plaintext reject | `POST /api/messages/send` to an `EncryptionMode=E2E` chat with plaintext / `isEncrypted: false` | **HTTP 400**; message not stored as plaintext |
| **T10** | Waiting-for-keys UX | Open DM with a user who has no published keys (or before peer bootstrap) | Banner / disabled composer (“Waiting for encryption keys…”); no plaintext fallback on E2E |
| **T11** | Device link code | Profile → Linked devices → Create link code on primary; claim on second install of same account | Code + optional QR JSON payload shareable; claim marks device linked; fan-out includes new device |
| **T12** | Revoke device | Revoke a non-current linked device | Device inactive; no longer in peer bundles / send fan-out; push cleared for that device |
| **T13** | Membership rotation *(if feasible)* | In a group, add or remove a member, then send a new message | Sender key rotates on next send after membership change; new member cannot read prior history; removed member does not get new envelopes |

**G4 pass bar:** T1–T10 required. T11–T12 required when multi-device is in scope for the build. T13 required when a third account or membership UI is available; otherwise note “skipped — no third user” and still treat Loop 4 as Done from prior automation/manual proof.

## Mobile install steps (new deps)

```bash
cd quickchat/mobile
npm install
# Already added: tweetnacl, expo-secure-store, expo-crypto, expo-file-system
npx expo start
```

No native rebuild required for E2E itself (Expo Go compatible). Calls still need a **development build** (`expo-dev-client` + WebRTC). Push verification (T8) is most reliable on a **dev client** with a real device token.

## Implemented vs deferred

| Phase | Status |
|-------|--------|
| 0 Devices + PreKeys + bootstrap | **Done** |
| 1 DM E2E text + safety number | **Done** |
| 2 Encrypted media | **Done** (AES-GCM preferred; secretbox fallback) |
| 3 Group sender keys + membership rotation | **Done** |
| 4 Multi-device fan-out | **Done** |
| 5 Per-device push tokens | **Done** (`Device.PushToken`; legacy `User.DeviceToken` fallback) |
| 6 Device link codes + Linked devices UI | **Done** (create / share / claim / revoke) |
| In-app **camera** QR scanner | **Deferred** — link uses short code + shareable QR JSON payload / paste, not camera scan |
| Full libsignal wire / sealed sender / certificates | **Deferred** (A1 partial — facade + docs; Expo Go keeps tweetnacl) |
| Encrypted thumbnail pipeline | **Deferred / waived** (server clears `ThumbnailUrl` for encrypted media) |
| Cloud private-key backup | **Not planned** (G1 product policy) |

## Roadmap 100% scoreboard

| Loop | Items | Status |
|------|--------|--------|
| **1** | B3 envelope validation, C1 reject plaintext on E2E, B4 no content logging, G2 opaque push | **Done** |
| **2** | C2 waiting-for-key UX, C3 history/missing-session, C4 safety number polish | **Done** |
| **3** | D1–D3 media E2E polish | **Done** (AES-GCM preferred in Loop 6; thumbs still waived) |
| **4** | E1–E3 sender-key rotation on member change | **Done** |
| **5** | B1 per-device push, F1–F4 device link (code + share payload) | **Done** |
| **6** | A1–A4 libsignal / AES-GCM / HKDF / fuller DR | **Done (Partial A1)** |
| **7** | G1 no cloud key backup docs/UI, G4 two-user test script, scoreboard + sign-off | **Done** |

### Loop 1 details (Done)

- `E2EEnvelopeValidator` — validates `v:1` multi-device envelope shape.
- `MessagingService.EnforceE2ESendPolicy` — E2E chats require `IsEncrypted` + valid envelope + `senderDeviceId`.
- Clients cannot set `IsSystemMessage`; only `CallEventNotifier` posts allowlisted call lines.
- Push uses `BuildOpaquePushBody` — never `Message.Content`.
- Send errors / Expo push failures do not log message bodies or ciphertext.
- Mobile `messagingStore` refuses plaintext POST when `encryptionMode === 'E2E'`.

### Loop 2 details (Done)

- Chat banner: waiting for keys / E2E status; composer disabled while waiting.
- Locked bubbles for undecryptable history (`🔒 Waiting for key` / `Unable to decrypt`); never shows raw envelope JSON.
- Encrypted media without local key shows locked, never opens ciphertext URL.
- Session reset from Safety Number screen or locked-message menu (`resetSessionWithPeer`).
- Safety number: Signal-style rows, compare match/mismatch, share, identity-change warning.

### Loop 3 details (Done)

- `.enc` uploads forced to `application/octet-stream` with opaque stored names.
- Encrypted messages clear `ThumbnailUrl` server-side (encrypted thumb pipeline waived).
- Image / voice / file encrypt via envelope file key.

### Loop 4 details (Done)

- `rotateOwnSenderKey` + pending rotation flags on membership change.
- `GroupMembershipChanged` SignalR on add/remove → next group send rotates sender key.
- New members cannot decrypt prior history; removed members are dropped from fan-out after refresh.

### Loop 5 details (Done)

- Per-device `PushToken` on `Device`; push fans out to all active device tokens (legacy `User.DeviceToken` fallback).
- Short link codes + shareable QR JSON payload; claim confirms secondary devices.
- Settings → Linked devices: list, revoke, create/claim codes.
- Fan-out uses only `IsActive` devices; revoke clears push and drops from bundles.
- New/reset install warns when other active devices already exist.
- **Note:** “QR” here means a shareable payload string for external QR tools — not an in-app camera scanner.

### Loop 6 details (Done — Partial A1)

Closed A2–A4 on the Expo Go–compatible tweetnacl stack. A1 keeps a stable facade with an honest libsignal upgrade path for a future **dev client**.

| Item | Status | Notes |
|------|--------|--------|
| **A1** Signal Protocol | **Partial** | Default backend remains tweetnacl X3DH + DR (`signalBackend.ts`). `EXPO_PUBLIC_SIGNAL_BACKEND=libsignal` is reserved for a custom Expo dev client with adapters; soft-falls back to tweetnacl so Expo Go chats never break. Not wire-compatible with Signal. |
| **A2** Fuller Double Ratchet | **Done** | Skipped-message key store (`SessionState.skippedKeys`), gap bound `MAX_SKIP`, DH ratchet on new peer DH public. Out-of-order decrypt covered by `npm run test:crypto`. Sealed sender still deferred. |
| **A3** Media AES-GCM | **Done** | Prefer WebCrypto AES-256-GCM; fall back to `nacl.secretbox`. Media plaintext payload includes `cipher: 'aes-gcm' \| 'secretbox'` (omit/`secretbox` for pre-Loop-6 envelopes). Envelope wire `v:1` unchanged. |
| **A4** RFC 5869 HKDF | **Done** | HMAC-SHA-256 extract+expand (`hkdf.ts` / `sha256.ts`). Self-test vs RFC Appendix A vectors. |

**Expo Go vs dev-client**

| Capability | Expo Go | Dev client / production native |
|------------|---------|--------------------------------|
| tweetnacl X3DH + DR + RFC HKDF | Yes | Yes |
| AES-GCM media | Yes if `crypto.subtle` AES-GCM present; else secretbox fallback | Same (usually available) |
| Official libsignal TS/native | No (not bundled) | Set `EXPO_PUBLIC_SIGNAL_BACKEND=libsignal` only after installing adapters |

**Migration note:** Replacing counter-mode `nacl.hash` HKDF with RFC 5869 changes derived session keys. Existing SecureStore ratchet sessions from pre–Loop 6 builds may fail to decrypt until peers re-establish (Safety Number → reset session / send a new prekey message). Envelope JSON shape stays `v:1`.

**Verify:** from `mobile/`, run `npm run test:crypto` (RFC HKDF vectors, out-of-order ratchet, AES-GCM/secretbox round-trip + wrong-key fail).

### Loop 7 details (Done)

- **G1:** Documented no cloud key backup; Profile Encryption copy states keys stay on device, no server backup, reinstall = new identity / old ciphertext unreadable.
- **G4:** Two-user manual checklist above with explicit acceptance criteria (T1–T13).
- Scoreboard + Implemented vs deferred updated to match codebase reality.
- Definition of done / sign-off below.

## Definition of done / sign-off

### Product E2E complete (this roadmap)

QuickChat is **product E2E complete** when:

1. New DMs (both sides keyed) and new groups use `EncryptionMode=E2E`.
2. User message bodies and media file bytes are client-encrypted; the API relays opaque envelopes and rejects plaintext on E2E (400).
3. Previews and push bodies never expose plaintext content.
4. Private keys never leave the device; **no** server-side private-key backup.
5. Multi-device fan-out, per-device push, link codes, and revoke work as documented.
6. Group sender keys rotate on membership change.
7. G4 checklist T1–T10 (and T11–T13 when in scope) can be walked manually and pass.
8. Loops 1–5 and 7 are **Done**; Loop 6 is **Done (Partial A1)** — tweetnacl Signal-compatible crypto with RFC HKDF, fuller DR, AES-GCM media + fallback; official libsignal remains a documented future/dev-client track.

### Not Signal-wire-complete

The following remain **out of scope** for “product E2E complete” until a future native/libsignal track:

- Wire compatibility with Signal / official libsignal clients (A1 partial — facade only)
- Sealed sender and sealed-sender certificates
- In-app camera QR scanning (codes + share payload are enough for product linking)
- Cloud backup of private keys (intentionally never)

**Sign-off:** With Loops 1–5 **Done**, Loop 6 **Done (Partial A1)**, and Loop 7 **Done**, the QuickChat E2E 100% roadmap is complete for the Expo Go product bar described above (plus Loop 6 crypto upgrades that remain Expo Go–compatible).

---

## Status privacy (not E2E)

**Status** photos and captions are **server-stored** (not end-to-end encrypted). Visibility: mutual contacts, 24 hours. Prefer E2E chat for private photos. Feed DTO includes `endToEndEncrypted: false`.

## Crypto backend flag

| Default | `EXPO_PUBLIC_SIGNAL_BACKEND` unset / `tweetnacl` |
| Target | `libsignal` only after native adapters exist on a custom EAS build |

`assertSignalBackendReady()` throws if `libsignal` is selected without adapters. Soft-fallback keeps misconfigured builds on tweetnacl so chats still work. See Profile for the active backend label.
