/**
 * Batches client process/error logs to POST /api/diagnostics/events.
 */
import type { DiagnosticsModule, ProcessLogEntry } from './processLogFactory';
import { apiService } from '../services/api';
import { loadIdentity } from './keyStore';

type Queued = {
  module: DiagnosticsModule;
  entry: ProcessLogEntry;
};

const queue: Queued[] = [];
const MAX_QUEUE = 300;
const BATCH = 80;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;
let started = false;

function pickIds(detail?: Record<string, unknown>) {
  const conversationId =
    (detail?.conversationId as string) ||
    (detail?.groupId as string) ||
    undefined;
  const callId = (detail?.callId as string) || undefined;
  const correlationId =
    (detail?.correlationId as string) ||
    (detail?.requestId as string) ||
    undefined;
  return { conversationId, callId, correlationId };
}

export function enqueueDiagnosticEvent(module: DiagnosticsModule, entry: ProcessLogEntry) {
  queue.push({ module, entry });
  if (queue.length > MAX_QUEUE) {
    queue.splice(0, queue.length - MAX_QUEUE);
  }
  if (entry.level === 'error') {
    scheduleFlush(400);
  } else {
    scheduleFlush(8000);
  }
}

function scheduleFlush(ms: number) {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushDiagnostics();
  }, ms);
}

export async function flushDiagnostics(): Promise<{ accepted: number; rejected: number }> {
  if (flushing || queue.length === 0) {
    return { accepted: 0, rejected: 0 };
  }
  flushing = true;
  let accepted = 0;
  let rejected = 0;
  try {
    let deviceId: string | undefined;
    try {
      deviceId = (await loadIdentity())?.clientDeviceId;
    } catch {
      deviceId = undefined;
    }

    while (queue.length > 0) {
      const batch = queue.splice(0, BATCH);
      const events = batch.map(({ module, entry }) => {
        const ids = pickIds(entry.detail);
        return {
          ts: entry.ts,
          module,
          level: entry.level,
          event: entry.event,
          deviceId,
          conversationId: ids.conversationId,
          callId: ids.callId,
          correlationId: ids.correlationId,
          detail: entry.detail,
        };
      });
      try {
        const res = await apiService.postDiagnosticsEvents(events);
        accepted += res.data?.accepted ?? events.length;
        rejected += res.data?.rejected ?? 0;
      } catch {
        queue.unshift(...batch);
        if (queue.length > MAX_QUEUE) queue.length = MAX_QUEUE;
        break;
      }
    }
  } finally {
    flushing = false;
  }
  return { accepted, rejected };
}

/** Call after login / on app foreground. */
export function startDiagnosticsSync() {
  if (started) return;
  started = true;
  scheduleFlush(3000);
}

export async function syncAllDiagnosticsNow(): Promise<{ accepted: number; rejected: number }> {
  return flushDiagnostics();
}
