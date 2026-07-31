export { bootstrapE2EKeys, replenishPreKeysIfNeeded } from './bootstrap';
export {
  encryptDirectMessage,
  encryptGroupMessage,
  decryptMessageContent,
  getLocalIdentityKey,
  getLocalDeviceId,
  isE2EEnvelope,
  resetSessionWithPeer,
  peerHasPublishedKeys,
  markGroupSenderKeyRotation,
  consumeGroupSenderKeyRotation,
  markPeerNeedsRekey,
} from './e2eService';
export {
  computeSafetyNumber,
  safetyNumbersMatch,
  formatSafetyNumberRows,
} from './safetyNumber';
export {
  encryptMediaFile,
  decryptMediaToCache,
  decryptMediaBytes,
  isWebCryptoAesGcmAvailable,
} from './mediaCrypto';
export { ensureIdentity, loadIdentity, rememberPeerIdentityKey } from './keyStore';
export {
  getSignalBackendId,
  describeSignalBackend,
  getActiveSignalBackend,
  assertSignalBackendReady,
} from './signalBackend';
export { hkdf, hkdfExtract, hkdfExpand } from './hkdf';
export { MAX_SKIP, MAX_OPENED } from './sessionCrypto';
export { getCachedPlaintext, setCachedPlaintext, clearPlaintextCache } from './plaintextCache';
export { withSessionLock } from './sessionLock';
export {
  e2eProcessLog,
  e2eErrorLog,
  getE2eProcessLogs,
  getE2eProcessLogEntries,
  clearE2eProcessLogs,
  dumpE2eProcessLogs,
} from './e2eProcessLog';
export type { E2eProcessLogEntry } from './e2eProcessLog';
export {
  statusProcessLog,
  statusErrorLog,
  getStatusProcessLogs,
  clearStatusProcessLogs,
  dumpStatusProcessLogs,
} from './statusProcessLog';
export type { StatusProcessLogEntry } from './statusProcessLog';
export {
  voiceProcessLog,
  voiceErrorLog,
  getVoiceProcessLogs,
  clearVoiceProcessLogs,
  dumpVoiceProcessLogs,
} from './voiceProcessLog';
export type { VoiceProcessLogEntry } from './voiceProcessLog';
export {
  callProcessLog,
  callErrorLog,
  getCallProcessLogs,
  clearCallProcessLogs,
  dumpCallProcessLogs,
} from './callProcessLog';
export type { CallProcessLogEntry } from './callProcessLog';
export {
  groupProcessLog,
  groupErrorLog,
  getGroupProcessLogs,
  clearGroupProcessLogs,
  dumpGroupProcessLogs,
} from './groupProcessLog';
export type { GroupProcessLogEntry } from './groupProcessLog';
export {
  startDiagnosticsSync,
  flushDiagnostics,
  syncAllDiagnosticsNow,
} from './diagnosticsSync';
export type { MediaCipher } from './types';
export type { SignalBackendId, SignalBackendInfo } from './signalBackend';
