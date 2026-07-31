/**
 * Call / WebRTC pipeline logger.
 * Tags: [CALL-PROCESS] / [CALL-ERROR].
 */
import { createProcessLogger, type ProcessLogEntry } from './processLogFactory';

const logger = createProcessLogger({
  module: 'call',
  storageKey: 'qc_call_process_logs',
  tagPrefix: 'CALL',
});

export type CallProcessLogEntry = ProcessLogEntry;

export const callProcessLog = logger.processLog;
export const callErrorLog = logger.errorLog;
export const getCallProcessLogs = logger.getLogs;
export const getCallProcessLogEntries = logger.getEntries;
export const clearCallProcessLogs = logger.clear;
export const dumpCallProcessLogs = logger.dump;
