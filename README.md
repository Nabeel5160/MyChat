# DailyChat (QuickChat)

Real-time messaging app: Expo React Native + ASP.NET Core 8 + SignalR. Phone OTP auth, 1:1 and group E2E chat, voice/video calls, status, push.

## Layout

```
quickchat/
├── mobile/                  # Expo app (DailyChat)
├── backend/QuickChat.API/   # ASP.NET Core API + SignalR + /admin dashboard
├── scripts/                 # QA helpers (qa-api.mjs, qa-calls.mjs, …)
├── README.md                # this file
├── E2E_ENCRYPTION.md        # crypto design
└── PRODUCTION_LOOPS.md      # ops / hardening / runbooks
```

## Local run (LAN)

1. **API** (binds all interfaces for phone access):

```powershell
cd quickchat\backend\QuickChat.API
$env:ASPNETCORE_ENVIRONMENT = "Development"
dotnet run --no-launch-profile --urls http://0.0.0.0:5080
```

- Health: `http://127.0.0.1:5080/health`
- Ready: `http://127.0.0.1:5080/health/ready`
- Dev uses SQLite; Production requires Postgres (`ConnectionStrings__DefaultConnection`).

2. **Mobile** — set `EXPO_PUBLIC_API_URL=http://<your-lan-ip>:5080/api` in `mobile/.env`, then:

```powershell
cd quickchat\mobile
npx expo start --dev-client --port 8082
```

Calling / Notifee need a **dev-client APK** (EAS), not Expo Go.

```powershell
cd quickchat\mobile
$env:EAS_NO_VCS=1
npx eas-cli build --platform android --profile development --non-interactive
```

## Diagnostics dashboard

Module-wise process/error logs (DM, group, calls, voice, status, auth, push, API):

1. Set a real admin key (not `CHANGE_ME…`) in env / config: `Admin__ApiKey`
2. Open `http://<lan-ip>:5080/admin/`
3. Paste the key (sent as `X-Admin-Key`)

APIs:

| Method | Path | Auth |
|--------|------|------|
| `POST` | `/api/diagnostics/events` | User JWT (mobile batch upload) |
| `GET` | `/api/admin/diagnostics` | `X-Admin-Key` |
| `GET` | `/api/admin/diagnostics/summary` | `X-Admin-Key` |
| `GET` | `/api/admin/diagnostics/{id}` | `X-Admin-Key` |

Never put OTP, JWT, ciphertext, or signed media URLs in diagnostic details (see [PRODUCTION_LOOPS.md](./PRODUCTION_LOOPS.md)).

## Quick QA

```powershell
cd quickchat
node scripts/qa-api.mjs
node scripts/qa-calls.mjs
node scripts/qa-status.mjs
```

Smoke: OTP login → search/add contact → 1:1 send → create group → status post → voice/video call on two devices.

## Docs

| File | Contents |
|------|----------|
| [E2E_ENCRYPTION.md](./E2E_ENCRYPTION.md) | X3DH, ratchet, groups, status privacy, crypto upgrade flag |
| [PRODUCTION_LOOPS.md](./PRODUCTION_LOOPS.md) | Hardening loops, HTTPS, media, TURN, builds, backups, observability |

Secrets and env templates: `backend/QuickChat.API/.env.example`, `mobile/.env`.
