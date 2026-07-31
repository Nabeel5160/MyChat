# Production hardening loops (QuickChat)

North star: G0 LAN MVP → G1 trusted beta → G2 soft public → G3 scale.

| Loop | Theme | Gate | Status |
|------|--------|------|--------|
| **P1** | Kill data-loss & secrets | G1 | **Done** |
| **P2** | Real auth (SMS + JWT refresh) | G1 | **Done** |
| **P3** | HTTPS, CORS, prod config | G1 | **Done** |
| **P4** | Media: storage + signed URLs | G1 | **Done** |
| **P5** | Calls: real TURN | G1 | **Done** |
| **P6** | Ship builds (not Expo Go) | G1 | **Done** |
| **P7** | Safety: block / report / delete account | G2 | **Done** |
| **P8** | Status honesty or encrypt | G2 | **Done** (Option A) |
| **P9** | Observability + CI | G2 | **Done** |
| **P10** | Scale + crypto upgrade path | G3 | **Done** |

## Loop P1 — Done

### Changes
- **Never wipe DB** on migrate failure (removed `File.Delete(quickchat.db)` + `EnsureCreated` fallback).
- **Production requires PostgreSQL** via `ConnectionStrings__DefaultConnection`; SQLite is Development-only.
- **Production refuses placeholder JWT** (`JwtSettings__SecretKey` must be ≥32 chars and not the sample secret).
- `appsettings.Production.json` has **no real passwords**; use env / secret store (see `.env.example`).
- EF migration `20260730210000_AddStatusUpdates` for `StatusUpdates`; Phase4 migration tagged with `[Migration]`.
- Backup/restore notes: see **Ops runbooks** below.

### Pass bar
- [x] Migrate failure leaves DB intact (API throws / refuses to start) — verified: duplicate column → critical log, `quickchat.db` kept
- [x] Production config does not embed JWT/DB passwords — `appsettings.Production.json` + `.env.example`
- [x] Production without Postgres env refuses to start
- [x] Local Development SQLite still starts (`/health` healthy); legacy Phase4/Status stamped when already present
- [ ] Fresh Postgres migrate — run when Postgres is available (see Ops runbooks)
- [ ] `node scripts/qa-api.mjs` against Postgres staging — when Postgres is up

### Next
Dynamic loop will continue with **P3** (still Gate G1). Will **stop and ask** before starting Gate G2 (P7).

---

## Loop P2 — Done

### Changes
- **Refresh tokens**: `RefreshTokens` table (SHA-256 hash only); `POST /api/auth/refresh` rotates; reuse of revoked token revokes all user sessions; `POST /api/auth/logout` revokes.
- **Access JWT**: Development default 60m; Production config **30m**; refresh lifetime 30 days (`JwtSettings:RefreshExpirationDays`).
- **OTP**: returned only in **Development**; Production never echoes OTP; logs use phone suffix only (no code).
- **Throttle**: ≤5 OTP sends / 15m per phone + ≤10 / 15m per IP.
- **SMS**: Production **requires** `Sms:Provider=Twilio` + credentials (refuses Dev sender); Twilio never logs message body / never falls back to printing OTP.
- Mobile: stores `refreshToken`; 401 interceptor refreshes once; logout revokes server-side.

### Pass bar
- [x] Dev OTP still returned for local testing; smoke: verify → refresh rotate → reuse 401 → logout revoke
- [x] Refresh rotate + revoke verified against local API
- [x] Production Twilio/Dev-SMS gate in `Program.cs`
- [ ] Live Twilio SMS on a real device — when Twilio secrets are configured

### Next
Loop continues to **P3** on the next dynamic wake (Gate G1).

---

## Loop P3 — Done

### Changes
- **CORS**: Development keeps permissive `AllowAll` (Expo/LAN); Production uses `Cors:AllowedOrigins` allowlist only (rejects `*` / `AllowAll`). Empty allowlist = no browser origins (native-only OK).
- **Swagger**: registered and mounted **only in Development** (`/swagger` off in Production).
- **Forwarded headers**: `X-Forwarded-Proto` / `X-Forwarded-For` for TLS termination at reverse proxy (HTTPS + WSS negotiate).
- **AllowedHosts**: Production locked to concrete host (`api.example.com`); override via `AllowedHosts` env — no `*`.
- **Docs**: [OPS_HTTPS.md](./OPS_HTTPS.md) — nginx/Caddy/Kestrel, mobile `EXPO_PUBLIC_*` HTTPS/WSS, SignalR `access_token` query (already in JWT bearer `OnMessageReceived`).
- **Mobile**: `.env.example` documents LAN vs HTTPS URLs; code fallbacks no longer hard-require a LAN IP (`localhost` default).

### Pass bar
- [x] Production CORS is not `AllowAll` / wildcard
- [x] Swagger off when `ASPNETCORE_ENVIRONMENT=Production`
- [x] `AllowedHosts` not `*` in Production config
- [x] HTTPS/WSS guidance + mobile env template (no LAN IP required for staging/prod)
- [x] SignalR hub JWT via `access_token` query documented + already implemented
- [x] `dotnet build` succeeds; Production still refuses missing Postgres/JWT/Twilio; Development SQLite still starts
- [ ] Live TLS cert + reverse proxy on a real host — manual ops step (see [OPS_HTTPS.md](./OPS_HTTPS.md))

### Next
Dynamic loop will continue with **P4** (media: storage + signed URLs, Gate G1). Will **stop and ask** before starting Gate G2 (P7).

---

## Loop P4 — Done

### Changes
- **`IMediaStorage` + `LocalMediaStorage`**: private disk under `App_Data/media` (legacy `wwwroot/uploads` still readable). S3/R2 path reserved via `Media:Provider` + [OPS_MEDIA.md](./OPS_MEDIA.md).
- **HMAC signed downloads**: `GET /api/media/{file}?exp=&sig=` (`IMediaUrlSigner`); TTL via `Media:SignedUrlTtlMinutes` (default 60). Bearer JWT also accepted.
- **Upload** (`POST /api/media/upload`) still JWT-only; response URL is already signed. DB keeps stable `/uploads/{guid}.ext` keys; chat/status/profile DTOs re-mint signatures.
- **Production**: middleware returns **404** for `/uploads/...` (no world-readable static media). Development may still serve legacy static uploads.
- **MIME tighten**: `application/octet-stream` only for E2E `.enc`; zip requires `.zip`; bare octet-stream rejected.
- Mobile `mediaAbsoluteUrl` resolves `/api/media/...?sig=` against API origin (unchanged contract).

### Pass bar
- [x] Authenticated upload returns signed `/api/media/...?exp=&sig=`
- [x] Signed GET works without Bearer; bad/missing sig without auth → 401
- [x] Production blocks direct `/uploads/...`
- [x] Status + chat media URLs signed on API responses; storage keys normalized on write
- [x] `.enc` E2E uploads still allowed; generic octet-stream tightened
- [x] `dotnet build` succeeds; env documented in `.env.example` + [OPS_MEDIA.md](./OPS_MEDIA.md)
- [ ] Live S3/R2 object storage — future `IMediaStorage` impl (Local is Gate G1)

### Next
Dynamic loop will continue with **P5** (calls: real TURN, Gate G1). Will **stop and ask** before starting Gate G2 (P7).

---

## Loop P5 — Done

### Changes
- Removed `YOUR_TURN_HOST` placeholder from `appsettings.json`. Development ICE defaults to **STUN only** (LAN testing OK).
- **`IIceServersService`**: merges `IceServers[]` + dedicated `Turn:Urls` / `UrlsTcp` / `Username` / `Credential` (env: `Turn__*`). Strips placeholders and credential-less TURN.
- **`Calls:RequireTurn`**: `false` in Development; **`true` in Production**. Startup refuses when required TURN is missing; `GET /api/calls/ice-servers` returns **503** with a clear message.
- Response includes `hasTurn` so clients can confirm relay is present.
- Mobile: ICE `failed` → alert + hang up (no infinite ring); 503 / missing TURN surfaces as call error.
- Docs: [OPS_TURN.md](./OPS_TURN.md) (coturn / Metered / Twilio); `.env.example` updated.

### Pass bar
- [x] No `YOUR_TURN_HOST` in shipped config
- [x] Env-driven TURN (`Turn__*` or `IceServers__*`) wired into IceServers API used by mobile
- [x] Production `Calls:RequireTurn=true` refuses start without credentialed TURN
- [x] Development STUN-only still allowed (`RequireTurn=false`)
- [x] Mobile ICE failure UX (failed state → message + end call)
- [x] `OPS_TURN.md` + `.env.example`; `dotnet build` succeeds
- [ ] Live coturn / Metered / Twilio TURN on a public host — manual ops (see [OPS_TURN.md](./OPS_TURN.md))

### Next
**Gate G1 complete (P1–P6).** Ask before starting **Gate G2** (P7).

---

## Loop P6 — Done

### Changes
- **`app.config.js`**: runtimeVersion; exposes `extra.appEnv`; **fails EAS preview/production** builds if API/WS URLs are missing, `YOUR_API_HOST`, or localhost.
- **`eas.json`**: channels `development` / `preview` / `production`; preview/production take API URLs from **EAS Secrets** (not placeholders); npm scripts for all platforms/profiles.
- **PRNG**: `naclUtil` uses `expo-crypto.getRandomBytes` + `nacl.setPRNG` (fixes Expo Go / bootstrap `no PRNG` on native builds).
- Profile shows **Build** runtime label (Expo Go vs EAS channel + version).
- Docs: [OPS_BUILDS.md](./OPS_BUILDS.md); mobile `.env.example` updated.

### Pass bar
- [x] EAS profiles for development / preview / production (no Expo Go required for beta)
- [x] Preview/production refuse bad LAN/`YOUR_API_HOST` URLs at config time on EAS
- [x] Install/run docs without Metro for preview binaries
- [x] Crypto PRNG wired for native + Go
- [x] Version / channel visible in Profile; crash reporting documented (Sentry optional)
- [ ] Live `eas build --profile preview` + install on device — requires Expo account + API secrets (manual)
- [ ] Push with app killed on preview build — manual after install

### Next
**Stop — Gate G1 → G2 boundary.** Say **start Production Loop P7** when ready (block / report / delete account).

---

## Loop P7 — Done

### Changes
- **`UserBlock` / `UserReport`** tables + `Users.DeletedAt` soft-delete.
- **`ISafetyService`** + `POST /api/safety/block`, `DELETE /api/safety/block/{id}`, `GET /api/safety/blocked`, `POST /api/safety/report`, `POST /api/safety/delete-account` (`confirm: true`).
- Enforcement: blocked either-way → no DM create/send, no calls, hidden from search/status feed; contacts removed on block.
- **Delete account**: scrub PII, deactivate devices, revoke refresh tokens, remove status/contacts/blocks; JWT `/users/me` fails for deleted users.
- Mobile: Contact Info **Block** / **Report**; Profile **Delete account**, Privacy & Terms links (`EXPO_PUBLIC_PRIVACY_URL` / `TERMS_URL`).

### Pass bar
- [x] A blocks B → message/call path rejected; smoke OK
- [x] Report creates a record (API success)
- [x] Delete account revokes refresh + `/users/me` rejected
- [x] Legal links in Profile (URLs configurable)
- [x] `dotnet build` + local smoke

### Next
Say **start p8** for status honesty/encrypt (still Gate G2).

---

## Loop P8 — Done (Option A: honest labeling)

Chose **Option A** (label, don’t pretend E2E) over Option B (encrypt status media).

### Changes
- Status tab / composer / post alert / empty state / story viewer: clear **not end-to-end encrypted** copy; contacts-only · 24h.
- Feed DTO: `endToEndEncrypted: false` + `privacyNote`.
- Docs: [E2E_ENCRYPTION.md](./E2E_ENCRYPTION.md) (Status privacy section).

### Pass bar
- [x] UI matches reality (no fake “private” claims for status)
- [x] Chat E2E policy unchanged
- [x] 24h expiry + contacts-only unchanged
- [ ] Option B (encrypt status like chat) — deferred

### Next
Say **start p9** for observability + CI (still Gate G2).

---

## Loop P9 — Done

### Changes
- **`GET /health`** liveness; **`GET /health/ready`** checks DB + media writability (503 if unhealthy).
- **`IHealthProbe` / `HealthProbe`**; `IMediaStorage.ProbeWritable()`.
- Logging redaction + diagnostics dashboard (see Ops runbooks).
- **CI**: [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) — `dotnet build`, start API, `qa-api` + `qa-status`, mobile `tsc` (continue-on-error).
- `appsettings.Staging.json` placeholder for separate staging env.

### Pass bar
- [x] `/health/ready` returns database+media ok locally
- [x] Logging redaction guidelines documented
- [x] CI workflow committed
- [x] Staging config stub
- [ ] Redis multi-instance rate limits — deferred to P10 / scale-out
- [ ] Live GitHub Actions green — after push to remote

### Next
**Gate G2 nearly complete.** Say **start p10** for scale + crypto (Gate **G3**) — will confirm at boundary.

---

## Loop P10 — Done (Gate G3)

### Changes
- **SignalR Redis backplane** when `ConnectionStrings__Redis` / `Redis__ConnectionString` is set; otherwise single-node.
- **Admin moderation**: `GET /api/admin/reports`, `POST /api/admin/ban` via `X-Admin-Key` (`Admin__ApiKey`); `Users.IsBanned`.
- **Diagnostics**: `DiagnosticEvents` table, mobile upload, `/admin` dashboard.
- Crypto upgrade path: [E2E_ENCRYPTION.md](./E2E_ENCRYPTION.md) (`EXPO_PUBLIC_SIGNAL_BACKEND` flag).
- **`scripts/load-smoke.mjs`**: rough p50/p95 for `/health/ready` + message send.
- Profile shows active crypto backend label.

### Pass bar
- [x] Redis backplane opt-in (code + docs); two-instance proof requires Redis deploy (manual)
- [x] Crypto upgrade path + feature flag documented
- [x] Load smoke script
- [x] Ban tooling for reports
- [ ] Live two-API-node chat via Redis — manual ops
- [ ] Official libsignal adapters — still Partial A1 (flag reserved)

### Roadmap
**Production loops P1–P10 are Done** for the documented Gate G1–G3 hardening track. Remaining items are **ops** (Postgres, Twilio, TURN, EAS secrets, Redis, CDN, libsignal adapters) rather than missing loop scaffolding.

---

## Ops runbooks (condensed)

### Observability & diagnostics
- Health: `GET /health`, `GET /health/ready` (DB + media writable → else 503).
- Dashboard: `http://<host>:5080/admin/` with `Admin__ApiKey` as `X-Admin-Key`.
- Mobile batches process/error logs to `POST /api/diagnostics/events` (JWT).
- **Never log:** OTP/SMS bodies, JWT/refresh tokens, message ciphertext/plaintext, signed media URLs.

### Database backup (Postgres)
```powershell
$stamp = Get-Date -Format "yyyyMMdd_HHmm"
pg_dump -Fc -h HOST -U USER -d quickchat -f "quickchat_$stamp.dump"
# restore:
# pg_restore -h HOST -U USER -d quickchat --clean --if-exists quickchat_….dump
```
Production refuses to start without Postgres. Dev SQLite: `quickchat.db` — never delete to “fix” migrate errors.

### HTTPS / CORS
Terminate TLS at nginx/Caddy/Cloudflare; forward to Kestrel. Enable forwarded headers. Mobile prod: `https://` API + SignalR. Set `Cors:Origins` for allowed web origins.

### Media
Upload `POST /api/media/upload` (JWT). Downloads via signed `GET /api/media/{file}?exp=&sig=`. Prod blocks raw `/uploads`. Keys: `Media__SigningKey`, `Media__SignedUrlTtlMinutes`.

### TURN / ICE
Dev: STUN-only OK on same LAN (`Calls:RequireTurn=false`). Prod: `Calls__RequireTurn=true` + `Turn__Urls` / `Turn__Username` / `Turn__Credential`.

### EAS builds
Profiles in `mobile/eas.json`: development / preview / production. Preview+prod require HTTPS `EXPO_PUBLIC_API_URL` / `EXPO_PUBLIC_WS_URL` secrets. Calling needs **dev-client**, not Expo Go.

### Scale
Optional Redis SignalR backplane: `ConnectionStrings__Redis`. Load smoke: `node scripts/load-smoke.mjs`. Admin ban/reports via `X-Admin-Key`.
