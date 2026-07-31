/**
 * Signal Protocol backend facade.
 *
 * Default (`tweetnacl`): Expo Go–compatible X3DH + Double Ratchet via tweetnacl
 * (see ratchet.ts / sessionCrypto.ts). Not wire-compatible with official libsignal.
 *
 * Optional (`libsignal`): reserved for a development / production native client that
 * can load `@privacyresearch/libsignal-protocol-typescript` (or native libsignal) with
 * WebCrypto + durable store adapters. Enabling it without those deps throws clearly
 * so existing E2E chats keep working on the default backend.
 *
 * Set EXPO_PUBLIC_SIGNAL_BACKEND=libsignal only on a custom dev client after installing
 * adapters — never as the Expo Go default.
 */

export type SignalBackendId = 'tweetnacl' | 'libsignal';

export type SignalBackendInfo = {
  id: SignalBackendId;
  /** Human-readable label for docs / settings. */
  label: string;
  /** True when this runtime can encrypt/decrypt with the selected backend. */
  available: boolean;
  /** Expo Go works with tweetnacl only. */
  requiresDevClient: boolean;
  notes: string;
};

const DEFAULT_BACKEND: SignalBackendId = 'tweetnacl';

function readEnvBackend(): SignalBackendId | null {
  try {
    // Metro / Expo inlines EXPO_PUBLIC_* at bundle time.
    const raw = (typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_SIGNAL_BACKEND) || '';
    const v = String(raw).trim().toLowerCase();
    if (v === 'libsignal' || v === 'tweetnacl') return v;
  } catch {
    /* ignore */
  }
  return null;
}

let overrideBackend: SignalBackendId | null = null;

/** Test / advanced: force backend selection (does not persist). */
export function setSignalBackendOverride(id: SignalBackendId | null): void {
  overrideBackend = id;
}

export function getSignalBackendId(): SignalBackendId {
  return overrideBackend ?? readEnvBackend() ?? DEFAULT_BACKEND;
}

export function describeSignalBackend(id: SignalBackendId = getSignalBackendId()): SignalBackendInfo {
  if (id === 'libsignal') {
    return {
      id: 'libsignal',
      label: 'libsignal (dev-client)',
      available: false,
      requiresDevClient: true,
      notes:
        'Official Signal Protocol TypeScript/native needs WebCrypto storage adapters and typically a custom Expo dev client. Not loaded in Expo Go — use tweetnacl backend.',
    };
  }
  return {
    id: 'tweetnacl',
    label: 'tweetnacl Signal-compatible',
    available: true,
    requiresDevClient: false,
    notes:
      'X3DH + Double Ratchet (skipped keys) + RFC 5869 HKDF on tweetnacl / pure JS. Works in Expo Go. Not wire-compatible with Signal clients.',
  };
}

/**
 * Assert the configured backend can run. Call from bootstrap if you want a loud fail
 * when misconfigured; messaging uses tweetnacl paths directly today.
 */
export function assertSignalBackendReady(): SignalBackendInfo {
  const info = describeSignalBackend();
  if (info.id === 'libsignal' && !info.available) {
    throw new Error(
      'EXPO_PUBLIC_SIGNAL_BACKEND=libsignal requires a custom development build with libsignal adapters. ' +
        'Unset the env var (or set tweetnacl) for Expo Go.'
    );
  }
  return info;
}

/**
 * Encrypt/decrypt entry used by future libsignal wiring.
 * Today always delegates to the tweetnacl session path (callers use sessionCrypto directly).
 * Kept so messagingStore / ChatScreen stay on a stable crypto facade.
 */
export function getActiveSignalBackend(): SignalBackendInfo {
  const id = getSignalBackendId();
  if (id === 'libsignal') {
    // Soft-fallback: do not break existing chats if someone set the env by mistake.
    // Hard fail only via assertSignalBackendReady().
    return describeSignalBackend('tweetnacl');
  }
  return describeSignalBackend('tweetnacl');
}
