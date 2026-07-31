/**
 * Voice note pipeline logger.
 * Tags: [VOICE-PROCESS] / [VOICE-ERROR].
 */
import { createProcessLogger, type ProcessLogEntry } from './processLogFactory';

const logger = createProcessLogger({
  module: 'voice',
  storageKey: 'qc_voice_process_logs',
  tagPrefix: 'VOICE',
});

export type VoiceProcessLogEntry = ProcessLogEntry;

export const voiceProcessLog = logger.processLog;
export const voiceErrorLog = logger.errorLog;
export const getVoiceProcessLogs = logger.getLogs;
export const getVoiceProcessLogEntries = logger.getEntries;
export const clearVoiceProcessLogs = logger.clear;
export const dumpVoiceProcessLogs = logger.dump;
