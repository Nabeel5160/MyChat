/**
 * Client-only last-message previews for E2E chats.
 * Server stores "🔒 Encrypted message" — never plaintext — so the home list
 * must remember decrypted previews across fetchConversations / restarts.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'qc_conversation_previews_v1';

export type StoredConversationPreview = {
  text: string;
  at?: string;
  messageId?: string;
};

let memory = new Map<string, StoredConversationPreview>();
let loaded = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let persistChain: Promise<void> = Promise.resolve();

async function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object') {
      memory = new Map(
        Object.entries(obj).map(([k, v]) => [k, v as StoredConversationPreview])
      );
    }
  } catch {
    /* ignore */
  }
}

function schedulePersist() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    persistChain = persistChain
      .then(async () => {
        try {
          const obj: Record<string, StoredConversationPreview> = {};
          for (const [k, v] of memory.entries()) obj[k] = v;
          await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
        } catch {
          /* ignore */
        }
      })
      .catch(() => {});
  }, 300);
}

export async function loadConversationPreviews(): Promise<Map<string, StoredConversationPreview>> {
  await ensureLoaded();
  return new Map(memory);
}

export function getCachedConversationPreview(conversationId: string): StoredConversationPreview | undefined {
  return memory.get(conversationId);
}

export function setCachedConversationPreview(
  conversationId: string,
  preview: StoredConversationPreview
) {
  if (!conversationId || !preview?.text) return;
  memory.set(conversationId, preview);
  void ensureLoaded().then(() => {
    memory.set(conversationId, preview);
    schedulePersist();
  });
  schedulePersist();
}
