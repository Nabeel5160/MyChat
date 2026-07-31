/**
 * Client-side E2E process logger for diagnosing live vs history decrypt.
 * Tags: [E2E-PROCESS] / [E2E-ERROR].
 */
import { createProcessLogger, type ProcessLogEntry } from './processLogFactory';

const logger = createProcessLogger({
  module: 'dm',
  storageKey: 'qc_e2e_process_logs',
  tagPrefix: 'E2E',
  formatErrorConsole: (line, entry) => {
    if (/decrypt_locked|other_device|other-device/i.test(entry.event)) {
      console.warn(line);
    } else {
      console.error(line);
    }
  },
});

export type E2eProcessLogEntry = ProcessLogEntry;

export const e2eProcessLog = logger.processLog;
export const e2eErrorLog = logger.errorLog;
export const getE2eProcessLogs = logger.getLogs;
export const getE2eProcessLogEntries = logger.getEntries;
export const clearE2eProcessLogs = logger.clear;
export const dumpE2eProcessLogs = logger.dump;
