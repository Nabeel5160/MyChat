/**
 * Status / stories pipeline logger.
 * Tags: [STATUS-PROCESS] / [STATUS-ERROR].
 */
import { createProcessLogger, type ProcessLogEntry } from './processLogFactory';

const logger = createProcessLogger({
  module: 'status',
  storageKey: 'qc_status_process_logs',
  tagPrefix: 'STATUS',
});

export type StatusProcessLogEntry = ProcessLogEntry;

export const statusProcessLog = logger.processLog;
export const statusErrorLog = logger.errorLog;
export const getStatusProcessLogs = logger.getLogs;
export const getStatusProcessLogEntries = logger.getEntries;
export const clearStatusProcessLogs = logger.clear;
export const dumpStatusProcessLogs = logger.dump;
