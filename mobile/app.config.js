/**
 * Dynamic Expo config for EAS / local.
 * Prefer this over static-only app.json for env validation on preview/production builds.
 */
const fs = require('fs');
const path = require('path');
const appJson = require('./app.json');

const GOOGLE_SERVICES_FILE = './google-services.json';
let warnedNoGoogleServices = false;

/**
 * Android push only works when google-services.json is baked into the build.
 * Referencing a missing file breaks `expo prebuild` outright, so wire it up
 * only when present — and fail the build rather than silently shipping an APK
 * that can never receive a notification.
 */
function resolveGoogleServicesFile() {
  const exists = fs.existsSync(path.resolve(__dirname, GOOGLE_SERVICES_FILE));
  if (exists) return GOOGLE_SERVICES_FILE;

  if (process.env.EAS_BUILD === 'true') {
    throw new Error(
      'mobile/google-services.json is missing. Android push (messages + incoming calls) ' +
        'cannot work without it. Create a Firebase Android app for package com.quickchat.app, ' +
        'download google-services.json into mobile/, and upload the FCM v1 service account ' +
        'key with: eas credentials -p android'
    );
  }

  if (!warnedNoGoogleServices) {
    warnedNoGoogleServices = true;
    console.warn(
      '[push] google-services.json not found — push notifications will not be delivered on Android.'
    );
  }
  return undefined;
}

function assertShipApiUrl() {
  // Set by EAS Build; skip for local `expo start`.
  if (process.env.EAS_BUILD !== 'true') return;

  const profile = process.env.EAS_BUILD_PROFILE || '';
  if (profile !== 'preview' && profile !== 'production') return;

  const api = process.env.EXPO_PUBLIC_API_URL || '';
  const ws = process.env.EXPO_PUBLIC_WS_URL || '';
  const bad = (u) =>
    !u ||
    /YOUR_API_HOST/i.test(u) ||
    /localhost|127\.0\.0\.1/i.test(u);

  if (bad(api) || bad(ws)) {
    throw new Error(
      `[P6] EAS profile "${profile}" requires real EXPO_PUBLIC_API_URL and EXPO_PUBLIC_WS_URL ` +
        `(https://…/api and https://…/hubs/chat or wss://…). ` +
        `Set them in eas.json env, EAS Secrets, or eas env:create. See OPS_BUILDS.md.`
    );
  }

  if (profile === 'production' && !/^https:/i.test(api)) {
    throw new Error('[P6] production builds require https:// EXPO_PUBLIC_API_URL');
  }
}

assertShipApiUrl();

const appEnv =
  process.env.EXPO_PUBLIC_APP_ENV ||
  process.env.EAS_BUILD_PROFILE ||
  'development';

module.exports = () => {
  const base = appJson.expo;
  const googleServicesFile = resolveGoogleServicesFile();
  return {
    ...base,
    android: {
      ...(base.android || {}),
      ...(googleServicesFile ? { googleServicesFile } : {}),
    },
    runtimeVersion: {
      policy: 'appVersion',
    },
    extra: {
      ...(base.extra || {}),
      appEnv,
      apiUrl: process.env.EXPO_PUBLIC_API_URL || null,
      wsUrl: process.env.EXPO_PUBLIC_WS_URL || null,
      eas: {
        ...(base.extra?.eas || {}),
      },
    },
  };
};
