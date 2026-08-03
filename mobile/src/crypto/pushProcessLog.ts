/**
 * Push registration / delivery logger.
 * Tags: [PUSH-PROCESS] / [PUSH-ERROR].
 */
import { createProcessLogger, type ProcessLogEntry } from './processLogFactory';

const logger = createProcessLogger({
  module: 'push',
  storageKey: 'qc_push_process_logs',
  tagPrefix: 'PUSH',
});

export type PushProcessLogEntry = ProcessLogEntry;

export const pushProcessLog = logger.processLog;
export const pushErrorLog = logger.errorLog;
export const getPushProcessLogs = logger.getLogs;
export const getPushProcessLogEntries = logger.getEntries;
export const clearPushProcessLogs = logger.clear;
export const dumpPushProcessLogs = logger.dump;
