/**
 * Dynamic Expo config for EAS / local.
 * Prefer this over static-only app.json for env validation on preview/production builds.
 */
const appJson = require('./app.json');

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
  return {
    ...base,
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
