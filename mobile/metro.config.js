const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const indexEntry = path.resolve(__dirname, 'index.js');

const argv = process.argv.join(' ');
// Never stub native modules when running a development client (calls need WebRTC).
const isDevClient =
  process.env.EXPO_NO_GO === '1' ||
  /\s--dev-client(\s|$)/.test(` ${argv} `);
const stubForExpoGo =
  !isDevClient &&
  (process.env.EXPO_USE_GO === '1' || /\s--go(\s|$)/.test(` ${argv} `));

const stubs = stubForExpoGo
  ? {
      'react-native-webrtc': path.resolve(__dirname, 'src/shims/react-native-webrtc.js'),
      'expo-notifications': path.resolve(__dirname, 'src/shims/expo-notifications.js'),
    }
  : {};

const previous = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  // Expo Go sometimes caches a wrong entry from another project and asks for
  // expo-router even though QuickChat uses classic index.js + App.tsx.
  const normalized = String(moduleName || '').replace(/\\/g, '/');
  if (
    normalized === 'expo-router/entry' ||
    normalized === './node_modules/expo-router/entry' ||
    normalized.endsWith('/expo-router/entry') ||
    normalized === 'expo-router/entry.js'
  ) {
    return { type: 'sourceFile', filePath: indexEntry };
  }

  if (stubs[moduleName]) {
    return { type: 'sourceFile', filePath: stubs[moduleName] };
  }

  if (previous) {
    return previous(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
