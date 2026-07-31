/**
 * Persist decrypted E2E payloads by message id.
 * Double Ratchet message keys are one-shot; server history reloads must not re-run the ratchet.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { PlaintextPayload } from './types';

const PREFIX = 'qc_e2e_pt_';
const INDEX_KEY = 'qc_e2e_pt_index';
const MAX_ENTRIES = 2000;

type CacheEntry = {
  payload: PlaintextPayload;
  cachedAt: string;
};

async function readIndex(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(INDEX_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}

async function writeIndex(ids: string[]) {
  await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(ids.slice(-MAX_ENTRIES)));
}

export async function getCachedPlaintext(messageId: string): Promise<PlaintextPayload | null> {
  if (!messageId) return null;
  try {
    const raw = await AsyncStorage.getItem(PREFIX + messageId);
    if (!raw) return null;
    const entry = JSON.parse(raw) as CacheEntry;
    return entry?.payload ?? null;
  } catch {
    return null;
  }
}

export async function setCachedPlaintext(
  messageId: string,
  payload: PlaintextPayload
): Promise<void> {
  if (!messageId) return;
  try {
    const entry: CacheEntry = { payload, cachedAt: new Date().toISOString() };
    await AsyncStorage.setItem(PREFIX + messageId, JSON.stringify(entry));
    const index = await readIndex();
    if (!index.includes(messageId)) {
      index.push(messageId);
      if (index.length > MAX_ENTRIES) {
        const drop = index.splice(0, index.length - MAX_ENTRIES);
        await AsyncStorage.multiRemove(drop.map((id) => PREFIX + id));
      }
      await writeIndex(index);
    }
  } catch (e) {
    console.warn('E2E plaintext cache write failed', e);
  }
}

/** Best-effort wipe (logout / identity reset). */
export async function clearPlaintextCache(): Promise<void> {
  try {
    const index = await readIndex();
    if (index.length) {
      await AsyncStorage.multiRemove(index.map((id) => PREFIX + id));
    }
    await AsyncStorage.removeItem(INDEX_KEY);
  } catch {
    /* ignore */
  }
}
