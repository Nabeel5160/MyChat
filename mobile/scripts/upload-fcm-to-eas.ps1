<#
.SYNOPSIS
  Uploads a Firebase FCM V1 service-account JSON to Expo EAS for Android push.

.DESCRIPTION
  Place the downloaded Firebase Admin SDK key at:
    mobile/fcm-service-account.json
  (or pass -KeyPath), then run this script.

  Download the key from:
  https://console.firebase.google.com/project/dailychat-47744/settings/serviceaccounts/adminsdk
  → Generate new private key
#>
param(
  [string]$KeyPath = (Join-Path $PSScriptRoot "..\fcm-service-account.json"),
  [string]$AppId = "f5b7b119-008c-4dc0-98ed-7cb264a20b93",
  [string]$AccountId = "1a3605ba-7ec4-4709-bcaf-96d8058cf374",
  [string]$ApplicationIdentifier = "com.quickchat.app"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $KeyPath)) {
  Write-Host @"
Missing Firebase service account file:
  $KeyPath

1) Open Firebase → Project settings → Service accounts
2) Click "Generate new private key"
3) Save/rename the file to:
   mobile/fcm-service-account.json
4) Re-run: npm run fcm:upload
"@ -ForegroundColor Yellow
  exit 1
}

$raw = Get-Content -Raw -Path $KeyPath
$keyObj = $raw | ConvertFrom-Json
if (-not $keyObj.private_key -or -not $keyObj.client_email) {
  throw "File does not look like a Firebase Admin SDK service account JSON."
}

$statePath = Join-Path $env:USERPROFILE ".expo\state.json"
if (-not (Test-Path $statePath)) { throw "Not logged into Expo. Run: npx eas-cli login" }
$state = Get-Content -Raw $statePath | ConvertFrom-Json
$sessionSecret = $state.auth.sessionSecret
$headers = @{ "Content-Type" = "application/json"; "expo-session" = $sessionSecret }

function Invoke-ExpoGql([hashtable]$Payload) {
  $body = $Payload | ConvertTo-Json -Depth 20 -Compress
  $resp = Invoke-WebRequest -Uri "https://api.expo.dev/graphql" -Method POST -Headers $headers -Body $body -UseBasicParsing
  $parsed = $resp.Content | ConvertFrom-Json
  if ($parsed.errors) {
    throw ($parsed.errors | ConvertTo-Json -Depth 6)
  }
  return $parsed
}

Write-Host "Creating Google service account key on EAS..."
$createKey = Invoke-ExpoGql @{
  query = @'
mutation($accountId: ID!, $googleServiceAccountKeyInput: GoogleServiceAccountKeyInput!) {
  googleServiceAccountKey {
    createGoogleServiceAccountKey(
      accountId: $accountId
      googleServiceAccountKeyInput: $googleServiceAccountKeyInput
    ) {
      id
      clientEmail
      projectIdentifier
    }
  }
}
'@
  variables = @{
    accountId = $AccountId
    googleServiceAccountKeyInput = @{
      jsonKey = $keyObj
    }
  }
}
$gsaId = $createKey.data.googleServiceAccountKey.createGoogleServiceAccountKey.id
Write-Host "Uploaded key id=$gsaId ($($createKey.data.googleServiceAccountKey.createGoogleServiceAccountKey.clientEmail))"

Write-Host "Resolving Android credentials for $ApplicationIdentifier..."
$creds = Invoke-ExpoGql @{
  query = @'
query($id: String!) {
  app {
    byId(appId: $id) {
      androidAppCredentials(filter: { legacyOnly: false }) {
        id
        applicationIdentifier
      }
    }
  }
}
'@
  variables = @{ id = $AppId }
}

$androidCred = $creds.data.app.byId.androidAppCredentials |
  Where-Object { $_.applicationIdentifier -eq $ApplicationIdentifier } |
  Select-Object -First 1

if (-not $androidCred) {
  Write-Host "Creating Android app credentials for $ApplicationIdentifier..."
  $created = Invoke-ExpoGql @{
    query = @'
mutation($appId: ID!, $applicationIdentifier: String!, $androidAppCredentialsInput: AndroidAppCredentialsInput!) {
  androidAppCredentials {
    createAndroidAppCredentials(
      appId: $appId
      applicationIdentifier: $applicationIdentifier
      androidAppCredentialsInput: $androidAppCredentialsInput
    ) { id applicationIdentifier }
  }
}
'@
    variables = @{
      appId = $AppId
      applicationIdentifier = $ApplicationIdentifier
      androidAppCredentialsInput = @{}
    }
  }
  $androidCredId = $created.data.androidAppCredentials.createAndroidAppCredentials.id
} else {
  $androidCredId = $androidCred.id
}

Write-Host "Linking FCM V1 key to Android credentials $androidCredId..."
$linked = Invoke-ExpoGql @{
  query = @'
mutation($id: ID!, $googleServiceAccountKeyId: ID!) {
  androidAppCredentials {
    setGoogleServiceAccountKeyForFcmV1(
      id: $id
      googleServiceAccountKeyId: $googleServiceAccountKeyId
    ) {
      id
      applicationIdentifier
      googleServiceAccountKeyForFcmV1 {
        id
        clientEmail
        projectIdentifier
      }
    }
  }
}
'@
  variables = @{
    id = $androidCredId
    googleServiceAccountKeyId = $gsaId
  }
}

$fcm = $linked.data.androidAppCredentials.setGoogleServiceAccountKeyForFcmV1.googleServiceAccountKeyForFcmV1
Write-Host "FCM V1 configured for $($linked.data.androidAppCredentials.setGoogleServiceAccountKeyForFcmV1.applicationIdentifier)" -ForegroundColor Green
Write-Host "  clientEmail: $($fcm.clientEmail)"
Write-Host "  project:     $($fcm.projectIdentifier)"
Write-Host ""
Write-Host "Next: rebuild the Android app so google-services.json is baked in:"
Write-Host "  npm run build:dev:android"
