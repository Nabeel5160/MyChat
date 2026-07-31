/**
 * Group chat pipeline logger (create / sender keys / membership).
 * Tags: [GROUP-PROCESS] / [GROUP-ERROR].
 */
import { createProcessLogger, type ProcessLogEntry } from './processLogFactory';

const logger = createProcessLogger({
  module: 'group',
  storageKey: 'qc_group_process_logs',
  tagPrefix: 'GROUP',
});

export type GroupProcessLogEntry = ProcessLogEntry;

export const groupProcessLog = logger.processLog;
export const groupErrorLog = logger.errorLog;
export const getGroupProcessLogs = logger.getLogs;
export const getGroupProcessLogEntries = logger.getEntries;
export const clearGroupProcessLogs = logger.clear;
export const dumpGroupProcessLogs = logger.dump;
