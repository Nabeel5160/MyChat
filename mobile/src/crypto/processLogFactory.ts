/**
 * Shared ring-buffer process logger factory for module diagnostics.
 * Persists to AsyncStorage + Metro console; notifies diagnosticsSync for upload.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { enqueueDiagnosticEvent } from './diagnosticsSync';

export type ProcessLogLevel = 'process' | 'error';

export type ProcessLogEntry = {
  ts: string;
  level: ProcessLogLevel;
  event: string;
  detail?: Record<string, unknown>;
};

export type DiagnosticsModule = 'dm' | 'group' | 'call' | 'voice' | 'status';

export type ProcessLogger = {
  processLog: (event: string, detail?: Record<string, unknown>) => void;
  errorLog: (event: string, detail?: Record<string, unknown>) => void;
  getLogs: () => Promise<string[]>;
  getEntries: () => Promise<ProcessLogEntry[]>;
  clear: () => Promise<void>;
  dump: (max?: number) => Promise<string>;
};

type FactoryOpts = {
  module: DiagnosticsModule;
  storageKey: string;
  tagPrefix: string;
  maxLines?: number;
  /** Optional custom console formatting for error lines. */
  formatErrorConsole?: (line: string, entry: ProcessLogEntry) => void;
};

export function createProcessLogger(opts: FactoryOpts): ProcessLogger {
  const maxLines = opts.maxLines ?? 200;
  let memory: ProcessLogEntry[] = [];
  let loaded = false;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let persistChain: Promise<void> = Promise.resolve();

  async function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    try {
      const raw = await AsyncStorage.getItem(opts.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          memory = parsed.filter(Boolean).slice(-maxLines);
        }
      }
    } catch {
      /* ignore corrupt */
    }
  }

  function schedulePersist() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      persistChain = persistChain
        .then(async () => {
          try {
            await AsyncStorage.setItem(
              opts.storageKey,
              JSON.stringify(memory.slice(-maxLines))
            );
          } catch {
            /* ignore */
          }
        })
        .catch(() => {});
    }, 250);
  }

  function formatLine(entry: ProcessLogEntry): string {
    const tag =
      entry.level === 'error'
        ? `[${opts.tagPrefix}-ERROR]`
        : `[${opts.tagPrefix}-PROCESS]`;
    const detail =
      entry.detail && Object.keys(entry.detail).length
        ? ` ${JSON.stringify(entry.detail)}`
        : '';
    return `${entry.ts} ${tag} ${entry.event}${detail}`;
  }

  function push(level: ProcessLogLevel, event: string, detail?: Record<string, unknown>) {
    const entry: ProcessLogEntry = {
      ts: new Date().toISOString(),
      level,
      event,
      detail,
    };
    void ensureLoaded().then(() => {
      memory = [...memory, entry].slice(-maxLines);
      schedulePersist();
    });
    memory = [...memory, entry].slice(-maxLines);

    const line = formatLine(entry);
    if (level === 'error') {
      if (opts.formatErrorConsole) opts.formatErrorConsole(line, entry);
      else console.error(line);
    } else {
      console.log(line);
    }

    enqueueDiagnosticEvent(opts.module, entry);
  }

  return {
    processLog: (event, detail) => push('process', event, detail),
    errorLog: (event, detail) => push('error', event, detail),
    getLogs: async () => {
      await ensureLoaded();
      return memory.map(formatLine);
    },
    getEntries: async () => {
      await ensureLoaded();
      return [...memory];
    },
    clear: async () => {
      memory = [];
      loaded = true;
      try {
        await AsyncStorage.removeItem(opts.storageKey);
      } catch {
        /* ignore */
      }
    },
    dump: async (max = 80) => {
      const lines = await (async () => {
        await ensureLoaded();
        return memory.map(formatLine);
      })();
      return lines.slice(-max).join('\n') || `(no ${opts.tagPrefix} process logs yet)`;
    },
  };
}
