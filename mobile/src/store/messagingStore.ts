import { create } from 'zustand';
import { apiService, SendMessagePayload, mediaAbsoluteUrl } from '../services/api';
import {
  encryptDirectMessage,
  encryptGroupMessage,
  decryptMessageContent,
  encryptMediaFile,
  decryptMediaToCache,
  consumeGroupSenderKeyRotation,
  markGroupSenderKeyRotation,
  isE2EEnvelope,
} from '../crypto';
import { getCachedPlaintext, setCachedPlaintext } from '../crypto/plaintextCache';
import { e2eProcessLog, e2eErrorLog } from '../crypto/e2eProcessLog';
import { groupProcessLog, groupErrorLog } from '../crypto/groupProcessLog';
import type { PlaintextPayload } from '../crypto/types';
import { useAuthStore } from './authStore';
import {
  getCachedConversationPreview,
  loadConversationPreviews,
  setCachedConversationPreview,
} from './conversationPreviewCache';

/** Serialize inbound live decrypts per conversation (no Promise.all races). */
const inboundDecryptTails = new Map<string, Promise<unknown>>();

function enqueueInboundDecrypt<T>(conversationId: string, fn: () => Promise<T>): Promise<T> {
  const key = conversationId || '_';
  const prev = inboundDecryptTails.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  inboundDecryptTails.set(
    key,
    next.then(
      () => undefined,
      () => undefined
    )
  );
  return next;
}

function looksLikeE2EEnvelope(content: string | undefined): boolean {
  return !!content && isE2EEnvelope(content);
}

function messageLooksDecrypted(m: Message): boolean {
  if (!m || m.isLocked || m.decryptionFailed) return false;
  const c = m.content || '';
  if (!c || c === '…') return false;
  if (c.trimStart().startsWith('{')) return false;
  if (looksLikeE2EEnvelope(c)) return false;
  return true;
}

/** Server never stores E2E plaintext — only this locked placeholder (or media variants). */
export function isServerLockedPreview(text?: string | null): boolean {
  if (!text) return false;
  const t = text.trim();
  if (t === '…') return true;
  if (t.startsWith('🔒')) return true;
  if (/^encrypted message$/i.test(t)) return true;
  if (looksLikeE2EEnvelope(t)) return true;
  return false;
}

/** Home-list / notification preview from a decrypted (or pending) message. */
export function previewFromMessage(m: Message | null | undefined): string {
  if (!m) return 'New message';
  if (m.isDeleted || m.deletedForEveryone) return 'Message deleted';
  if (m.isLocked || m.decryptionFailed) return 'New message';
  const c = (m.content || '').trim();
  if (!c || c === '…') return 'New message';
  if (looksLikeE2EEnvelope(c) || c.startsWith('🔒')) return 'New message';
  if (c.startsWith('http') || c === 'Image' || c === 'Photo') return 'Photo';
  if (c === 'Audio' || c === 'Voice' || c === 'Voice message' || c === 'Voice note') return 'Voice note';
  if (c === 'File' || c === 'Document') return 'File';
  return c.length > 120 ? `${c.slice(0, 117)}…` : c;
}

function rememberConversationPreview(conversationId: string, message: Message) {
  if (!conversationId || !messageLooksDecrypted(message)) return;
  const text = previewFromMessage(message);
  if (!text || isServerLockedPreview(text)) return;
  setCachedConversationPreview(conversationId, {
    text,
    at: message.createdAt,
    messageId: message.id,
  });
  e2eProcessLog('list_preview_cached', {
    conversationId,
    messageId: message.id,
    previewLen: text.length,
  });
}

function overlayClientPreviews(
  list: Conversation[],
  messagesByConv: { [id: string]: Message[] }
): Conversation[] {
  return list.map((c) => {
    const cached = getCachedConversationPreview(c.id);
    const msgs = messagesByConv[c.id] || [];
    const latestDecrypted = [...msgs].reverse().find((m) => messageLooksDecrypted(m));
    const fromMessages = latestDecrypted ? previewFromMessage(latestDecrypted) : undefined;
    const clientText = fromMessages || cached?.text;
    const clientAt = latestDecrypted?.createdAt || cached?.at;

    if (clientText && !isServerLockedPreview(clientText)) {
      // Prefer client plaintext when server only has the locked placeholder,
      // or when client preview is at least as new.
      const serverLocked = isServerLockedPreview(c.lastMessage);
      const clientNewer =
        !!clientAt &&
        !!c.lastMessageAt &&
        new Date(clientAt).getTime() >= new Date(c.lastMessageAt).getTime() - 2000;
      if (serverLocked || clientNewer || !c.lastMessage) {
        return {
          ...c,
          lastMessage: clientText,
          lastMessageAt: clientAt || c.lastMessageAt,
        };
      }
    }

    // Never show raw envelope / locked glyph as the home preview — soft placeholder.
    if (isServerLockedPreview(c.lastMessage)) {
      return { ...c, lastMessage: 'New message' };
    }
    return c;
  });
}

function patchConversationsPreview(
  conversations: Conversation[],
  conversationId: string,
  message: Message
): Conversation[] {
  const text = previewFromMessage(message);
  rememberConversationPreview(conversationId, message);
  const at = message.createdAt || new Date().toISOString();
  let found = false;
  const next = conversations.map((c) => {
    if (c.id !== conversationId) return c;
    found = true;
    const prevAt = c.lastMessageAt ? new Date(c.lastMessageAt).getTime() : 0;
    const nextAt = at ? new Date(at).getTime() : Date.now();
    // Don't regress to an older preview.
    if (prevAt > nextAt + 500) return c;
    return {
      ...c,
      lastMessage: messageLooksDecrypted(message)
        ? text
        : isServerLockedPreview(c.lastMessage)
          ? 'New message'
          : c.lastMessage || 'New message',
      lastMessageAt: at,
      updatedAt: at,
    };
  });
  if (found) return next;
  return conversations;
}

let hydratePreviewsRunning = false;

/** Decrypt latest message for list rows still showing a placeholder (no chat open). */
async function hydrateLockedListPreviews(
  get: () => {
    conversations: Conversation[];
    messages: { [id: string]: Message[] };
  },
  set: (
    partial:
      | Partial<{ conversations: Conversation[]; messages: { [id: string]: Message[] } }>
      | ((state: {
          conversations: Conversation[];
          messages: { [id: string]: Message[] };
        }) => Partial<{ conversations: Conversation[]; messages: { [id: string]: Message[] } }>)
  ) => void
) {
  if (hydratePreviewsRunning) return;
  const locked = get().conversations.filter(
    (c: Conversation) =>
      !c.lastMessage ||
      c.lastMessage === 'New message' ||
      isServerLockedPreview(c.lastMessage)
  );
  if (locked.length === 0) return;
  hydratePreviewsRunning = true;
  try {
    // Cap work so home focus stays snappy.
    const batch = locked.slice(0, 8);
    for (const conv of batch) {
      try {
        e2eProcessLog('list_preview_hydrate_start', { conversationId: conv.id });
        const response = await apiService.getConversationMessages(conv.id, 1, 5);
        const raw = (response.data?.messages || response.data || []).map(normalizeMessage);
        if (!raw.length) continue;
        const prior = get().messages[conv.id] || [];
        // Decrypt newest first for preview, then stop on first plaintext.
        const newestFirst = [...raw].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        let previewMsg: Message | null = null;
        for (const m of newestFirst.slice(0, 3)) {
          const priorHit = prior.find((p: Message) => p.id === m.id);
          const dec = await decryptOneMessage(m, conv, priorHit, 'history');
          if (messageLooksDecrypted(dec)) {
            previewMsg = dec;
            break;
          }
        }
        if (!previewMsg) {
          e2eProcessLog('list_preview_hydrate_locked', { conversationId: conv.id });
          continue;
        }
        rememberConversationPreview(conv.id, previewMsg);
        set((state) => ({
          conversations: patchConversationsPreview(state.conversations, conv.id, previewMsg!),
          // Merge decrypted bubble if we already have this thread open in memory.
          messages: state.messages[conv.id]
            ? {
                ...state.messages,
                [conv.id]: mergeDecryptedIntoList(state.messages[conv.id], previewMsg!),
              }
            : state.messages,
        }));
        e2eProcessLog('list_preview_hydrate_ok', {
          conversationId: conv.id,
          messageId: previewMsg.id,
          previewLen: previewFromMessage(previewMsg).length,
        });
      } catch (err: any) {
        e2eErrorLog('list_preview_hydrate_failed', {
          conversationId: conv.id,
          error: String(err?.message || err),
        });
      }
    }
  } finally {
    hydratePreviewsRunning = false;
  }
}

export interface User {
  id: string;
  phoneNumber: string;
  fullName: string;
  status?: string;
  profilePictureUrl?: string;
  lastSeenAt?: string;
  isOnline?: boolean;
  createdAt: string;
}

export interface Message {
  id: string;
  conversationId: string;
  senderId: string;
  receiverId?: string;
  content: string;
  isEncrypted?: boolean;
  senderDeviceId?: string;
  status: string;
  createdAt: string;
  replyToMessageId?: string;
  replyTo?: Partial<Message> & { senderName?: string };
  isDeleted?: boolean;
  deletedForEveryone?: boolean;
  mediaType?: string;
  mediaUrl?: string;
  mimeType?: string;
  fileName?: string;
  durationMs?: number;
  thumbnailUrl?: string;
  senderName?: string;
  /** Client-side decrypted media URI (cache) */
  decryptedMediaUri?: string;
  decryptionFailed?: boolean;
  /** True when ciphertext could not be opened (missing session / wrong device). */
  isLocked?: boolean;
}

export interface Conversation {
  id: string;
  type?: string;
  encryptionMode?: string;
  title?: string;
  avatarUrl?: string;
  user1?: User;
  user2?: User;
  peer?: User;
  participants?: User[];
  lastMessage?: string;
  lastMessageAt?: string;
  updatedAt: string;
  unreadCount?: number;
}

export interface Contact {
  id: string;
  contactUser: User;
  createdAt: string;
}

function normalizeUser(raw: any | null | undefined): User | undefined {
  if (!raw) return undefined;
  const id = raw.id ?? raw.Id;
  if (id == null || id === '') return undefined;
  return {
    id: String(id),
    phoneNumber: String(raw.phoneNumber ?? raw.PhoneNumber ?? ''),
    fullName: String(raw.fullName ?? raw.FullName ?? ''),
    status: raw.status ?? raw.Status,
    profilePictureUrl: raw.profilePictureUrl ?? raw.ProfilePictureUrl,
    lastSeenAt: raw.lastSeenAt ?? raw.LastSeenAt,
    isOnline: raw.isOnline ?? raw.IsOnline,
    createdAt: raw.createdAt ?? raw.CreatedAt ?? new Date().toISOString(),
  };
}

function normalizeMessage(raw: any): Message {
  return {
    id: String(raw.id ?? raw.Id),
    conversationId: String(raw.conversationId ?? raw.ConversationId),
    senderId: String(raw.senderId ?? raw.SenderId),
    receiverId: raw.receiverId || raw.ReceiverId ? String(raw.receiverId || raw.ReceiverId) : undefined,
    content: raw.content ?? raw.Content ?? '',
    isEncrypted: raw.isEncrypted ?? raw.IsEncrypted ?? false,
    senderDeviceId: raw.senderDeviceId ?? raw.SenderDeviceId,
    status: raw.status ?? raw.Status ?? 'Sent',
    createdAt: raw.createdAt ?? raw.CreatedAt,
    replyToMessageId: raw.replyToMessageId || raw.ReplyToMessageId,
    replyTo: raw.replyTo || raw.ReplyTo,
    isDeleted: raw.isDeleted ?? raw.IsDeleted,
    deletedForEveryone: raw.deletedForEveryone ?? raw.DeletedForEveryone,
    mediaType: raw.mediaType ?? raw.MediaType ?? 'None',
    mediaUrl: raw.mediaUrl ?? raw.MediaUrl,
    mimeType: raw.mimeType ?? raw.MimeType,
    fileName: raw.fileName ?? raw.FileName,
    durationMs: raw.durationMs ?? raw.DurationMs,
    thumbnailUrl: raw.thumbnailUrl ?? raw.ThumbnailUrl,
    senderName: raw.senderName ?? raw.SenderName,
  };
}

function normalizeConversation(raw: any): Conversation {
  const id = raw.id ?? raw.Id;
  return {
    id: String(id),
    type: raw.type ?? raw.Type ?? 'Direct',
    encryptionMode: raw.encryptionMode ?? raw.EncryptionMode ?? 'Plaintext',
    title: raw.title ?? raw.Title,
    avatarUrl: raw.avatarUrl ?? raw.AvatarUrl,
    user1: normalizeUser(raw.user1 ?? raw.User1),
    user2: normalizeUser(raw.user2 ?? raw.User2),
    peer: normalizeUser(raw.peer ?? raw.Peer),
    participants: (raw.participants || raw.Participants || [])
      .map((p: any) => normalizeUser(p))
      .filter(Boolean) as User[],
    lastMessage: raw.lastMessage ?? raw.LastMessage,
    lastMessageAt: raw.lastMessageAt ?? raw.LastMessageAt,
    updatedAt: raw.updatedAt ?? raw.UpdatedAt ?? new Date().toISOString(),
    unreadCount: raw.unreadCount ?? raw.UnreadCount ?? 0,
  };
}

function normalizeContact(raw: any): Contact {
  return {
    id: String(raw.id ?? raw.Id),
    contactUser: normalizeUser(raw.contactUser ?? raw.ContactUser) as User,
    createdAt: raw.createdAt ?? raw.CreatedAt ?? new Date().toISOString(),
  };
}

function applyPlaintextPayload(message: Message, payload: PlaintextPayload): Message | null {
  if (payload.kind === 'text') {
    return {
      ...message,
      content: payload.text,
      isLocked: false,
      decryptionFailed: false,
    };
  }
  if (payload.kind === 'senderKeyDistribution') {
    return { ...message, content: '', isLocked: false, decryptionFailed: false };
  }
  if (payload.kind === 'media') {
    return {
      ...message,
      content:
        payload.mediaType === 'Image'
          ? 'Photo'
          : payload.mediaType === 'Voice'
            ? 'Voice note'
            : payload.fileName || message.fileName || 'File',
      mediaType: payload.mediaType || message.mediaType,
      mimeType: payload.mimeType || message.mimeType,
      fileName: payload.fileName || message.fileName,
      isLocked: false,
      decryptionFailed: false,
    };
  }
  return null;
}

async function decryptOneMessage(
  message: Message,
  conversation?: Conversation | null,
  prior?: Message | null,
  source: 'live' | 'history' | 'send' = 'history'
): Promise<Message> {
  // SignalR handlers historically dropped IsEncrypted — treat envelope body as encrypted.
  const envelopeHint = looksLikeE2EEnvelope(message.content);
  const flagMissing = envelopeHint && !message.isEncrypted;
  const isEncrypted = !!(message.isEncrypted || envelopeHint);
  if (flagMissing) {
    e2eProcessLog('flag_recovered_from_envelope', {
      source,
      messageId: message.id,
      conversationId: message.conversationId,
    });
  }
  message = isEncrypted ? { ...message, isEncrypted: true } : message;

  if (!isEncrypted || message.isDeleted || message.deletedForEveryone) {
    // Never render raw envelope JSON as chat text if flags were lost.
    if (!message.isDeleted && envelopeHint) {
      e2eErrorLog('skip_decrypt_but_envelope', {
        source,
        messageId: message.id,
        isEncrypted: message.isEncrypted,
      });
      return {
        ...message,
        content: '🔒 Encrypted message',
        isLocked: true,
        decryptionFailed: true,
      };
    }
    return message;
  }

  // Reuse already-decrypted in-memory bubble (avoid re-running ratchet on refresh).
  if (
    prior &&
    prior.id === message.id &&
    messageLooksDecrypted(prior)
  ) {
    e2eProcessLog('decrypt_memory_hit', {
      source,
      messageId: message.id,
      conversationId: message.conversationId,
    });
    return {
      ...message,
      content: prior.content,
      decryptedMediaUri: prior.decryptedMediaUri,
      isLocked: false,
      decryptionFailed: false,
      mediaType: prior.mediaType || message.mediaType,
      mimeType: prior.mimeType || message.mimeType,
      fileName: prior.fileName || message.fileName,
    };
  }

  const isGroup = conversation?.type === 'Group' || false;
  const locked = (reason: string): Message => {
    // Expected lock states (other-device / missing keys) — process/warn only, not console.error
    // (console.error → LogBox "toast" when opening chat).
    e2eProcessLog('decrypt_locked', {
      source,
      messageId: message.id,
      conversationId: message.conversationId,
      senderId: message.senderId,
      senderDeviceId: message.senderDeviceId,
      reason,
      isGroup,
    });
    return {
      ...message,
      content: reason,
      isLocked: true,
      decryptionFailed: true,
      decryptedMediaUri: undefined,
    };
  };

  e2eProcessLog('decrypt_start', {
    source,
    messageId: message.id,
    conversationId: message.conversationId,
    senderId: message.senderId,
    senderDeviceId: message.senderDeviceId,
    isGroup,
    flagWasMissing: flagMissing,
  });

  // Persistent plaintext cache (survives chat re-open; ratchet is one-shot).
  try {
    const cached = await getCachedPlaintext(message.id);
    if (cached) {
      e2eProcessLog('decrypt_cache_hit', {
        source,
        messageId: message.id,
        kind: cached.kind,
      });
      const applied = applyPlaintextPayload(message, cached);
      if (applied && cached.kind === 'media') {
        let decryptedMediaUri: string | undefined = prior?.decryptedMediaUri;
        const url = mediaAbsoluteUrl(message.mediaUrl);
        if (url && !decryptedMediaUri) {
          try {
            decryptedMediaUri = await decryptMediaToCache(
              url,
              cached.mediaKey,
              cached.mediaNonce,
              cached.fileName || message.fileName || 'file',
              cached.cipher || 'secretbox'
            );
          } catch (err: any) {
            e2eErrorLog('media_decrypt_fail', {
              source,
              messageId: message.id,
              mediaType: cached.mediaType || message.mediaType,
              error: err?.message || String(err),
            });
          }
        }
        if (!decryptedMediaUri) return locked('🔒 Encrypted media');
        return { ...applied, decryptedMediaUri };
      }
      if (applied) return applied;
    } else {
      e2eProcessLog('decrypt_cache_miss', { source, messageId: message.id });
    }
  } catch {
    /* cache miss path */
  }

  try {
    e2eProcessLog('session_lock_decrypt', {
      source,
      messageId: message.id,
      senderId: message.senderId,
      senderDeviceId: message.senderDeviceId,
    });
    const payload = await decryptMessageContent(
      message.content,
      message.senderId,
      isGroup,
      message.conversationId
    );
    if (!payload) {
      return locked('🔒 Waiting for key');
    }
    await setCachedPlaintext(message.id, payload);
    e2eProcessLog('decrypt_ok', {
      source,
      messageId: message.id,
      kind: payload.kind,
    });

    if (payload.kind === 'text') {
      return {
        ...message,
        content: payload.text,
        isLocked: false,
        decryptionFailed: false,
      };
    }
    if (payload.kind === 'media') {
      let decryptedMediaUri: string | undefined;
      const url = mediaAbsoluteUrl(message.mediaUrl);
      if (url) {
        try {
          decryptedMediaUri = await decryptMediaToCache(
            url,
            payload.mediaKey,
            payload.mediaNonce,
            payload.fileName || message.fileName || 'file',
            payload.cipher || 'secretbox'
          );
        } catch (err: any) {
          e2eErrorLog('media_decrypt_fail', {
            source,
            messageId: message.id,
            mediaType: payload.mediaType || message.mediaType,
            error: err?.message || String(err),
          });
        }
      }
      if (!decryptedMediaUri) {
        return locked('🔒 Encrypted media');
      }
      return {
        ...message,
        content:
          payload.mediaType === 'Image'
            ? 'Photo'
            : payload.mediaType === 'Voice'
              ? 'Voice note'
              : payload.fileName || message.fileName || 'File',
        mediaType: payload.mediaType || message.mediaType,
        mimeType: payload.mimeType || message.mimeType,
        fileName: payload.fileName || message.fileName,
        decryptedMediaUri,
        isLocked: false,
        decryptionFailed: false,
      };
    }
    if (payload.kind === 'senderKeyDistribution') {
      return { ...message, content: '', isLocked: false, decryptionFailed: false };
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    const missingDevice = /decrypt key is missing/i.test(msg);
    if (missingDevice) {
      e2eProcessLog('decrypt_locked_other_device', {
        source,
        messageId: message.id,
        conversationId: message.conversationId,
        senderId: message.senderId,
        senderDeviceId: message.senderDeviceId,
      });
    } else {
      e2eErrorLog('decrypt_throw', {
        source,
        messageId: message.id,
        conversationId: message.conversationId,
        senderId: message.senderId,
        senderDeviceId: message.senderDeviceId,
        error: msg,
      });
    }
    if (missingDevice) {
      return locked('🔒 Locked (other device)');
    }
    if (/no session|waiting|keys|PreKey/i.test(msg)) {
      return locked('🔒 Waiting for key');
    }
    if (/out of sync|Unable to decrypt/i.test(msg)) {
      return locked('🔒 Unable to decrypt');
    }
    return locked('🔒 Unable to decrypt');
  }
  return message;
}

/** Merge decrypted result into list — never let a locked result clobber plaintext. */
function mergeDecryptedIntoList(list: Message[], decrypted: Message): Message[] {
  const idx = list.findIndex((m) => m.id === decrypted.id);
  if (idx < 0) return [...list, decrypted];
  const prev = list[idx];
  if (messageLooksDecrypted(prev) && (decrypted.isLocked || decrypted.decryptionFailed)) {
    return list;
  }
  const next = [...list];
  next[idx] = { ...prev, ...decrypted };
  return next;
}

/** Decrypt history in chronological order under session locks (never Promise.all). */
async function decryptMessagesSequential(
  raw: Message[],
  conversation?: Conversation | null,
  priorList?: Message[]
): Promise<Message[]> {
  const priorById = new Map((priorList || []).map((m) => [m.id, m]));
  const sorted = [...raw].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
  e2eProcessLog('history_decrypt_batch', {
    conversationId: conversation?.id || raw[0]?.conversationId,
    count: sorted.length,
  });
  const out: Message[] = [];
  for (const m of sorted) {
    out.push(await decryptOneMessage(m, conversation, priorById.get(m.id), 'history'));
  }
  // Preserve original API order for UI (usually already chronological).
  const byId = new Map(out.map((m) => [m.id, m]));
  return raw.map((m) => byId.get(m.id) || m);
}

interface MessagingStore {
  conversations: Conversation[];
  messages: { [conversationId: string]: Message[] };
  contacts: Contact[];
  currentConversation: Conversation | null;
  /** Shared flag for contact mutations; lists and threads use the flags below. */
  isLoading: boolean;
  conversationsLoading: boolean;
  messagesLoading: boolean;
  error: string | null;

  fetchConversations: () => Promise<void>;
  fetchConversationMessages: (conversationId: string) => Promise<void>;
  sendMessage: (payload: SendMessagePayload) => Promise<Message>;
  deleteMessage: (messageId: string, forEveryone: boolean) => Promise<void>;
  createGroup: (title: string, memberIds: string[]) => Promise<Conversation>;
  fetchContacts: () => Promise<void>;
  addContact: (contactUserId: string) => Promise<void>;
  addMessageToConversation: (conversationId: string, message: Message) => void;
  upsertMessage: (message: Message) => void;
  updateMessageStatus: (messageId: string, status: string) => void;
  setCurrentConversation: (conversation: Conversation | null) => void;
  updateUserPresence: (userId: string, isOnline: boolean, lastSeenAt?: string) => void;
  clearError: () => void;
}

export const useMessagingStore = create<MessagingStore>((set, get) => ({
  conversations: [],
  messages: {},
  contacts: [],
  currentConversation: null,
  isLoading: false,
  conversationsLoading: false,
  messagesLoading: false,
  error: null,

  fetchConversations: async () => {
    set({ conversationsLoading: true, error: null });
    try {
      await loadConversationPreviews();
      const response = await apiService.getConversations();
      const list = (response.data || []).map(normalizeConversation);
      const overlaid = overlayClientPreviews(list, get().messages);
      e2eProcessLog('list_preview_overlay', {
        count: overlaid.length,
        lockedServer: list.filter((c: Conversation) => isServerLockedPreview(c.lastMessage)).length,
        hydrated: overlaid.filter(
          (c: Conversation, i: number) =>
            c.lastMessage !== list[i]?.lastMessage && !isServerLockedPreview(c.lastMessage)
        ).length,
      });
      set({ conversationsLoading: false, conversations: overlaid });
      // Background: decrypt latest message for still-placeholder previews (home without opening chat).
      void hydrateLockedListPreviews(get, set as any);
    } catch (error: any) {
      set({
        conversationsLoading: false,
        error: error.response?.data?.message || error.message || 'Failed to fetch conversations',
      });
    }
  },

  fetchConversationMessages: async (conversationId: string) => {
    set({ messagesLoading: true, error: null });
    try {
      const response = await apiService.getConversationMessages(conversationId);
      const raw = (response.data?.messages || response.data || []).map(normalizeMessage);
      const conv =
        get().conversations.find((c) => c.id === conversationId) || get().currentConversation;
      const prior = get().messages[conversationId] || [];
      const messages = await decryptMessagesSequential(raw, conv, prior);
      const latest = [...messages].reverse().find((m) => messageLooksDecrypted(m));
      if (latest) rememberConversationPreview(conversationId, latest);
      set((state) => ({
        messagesLoading: false,
        messages: { ...state.messages, [conversationId]: messages },
        conversations: state.conversations.map((c) => {
          if (c.id !== conversationId) return c;
          const patched = latest
            ? {
                ...c,
                unreadCount: 0,
                lastMessage: previewFromMessage(latest),
                lastMessageAt: latest.createdAt || c.lastMessageAt,
              }
            : { ...c, unreadCount: 0 };
          return patched;
        }),
      }));
    } catch (error: any) {
      set({
        messagesLoading: false,
        error: error.response?.data?.message || error.message || 'Failed to fetch messages',
      });
    }
  },

  sendMessage: async (payload: SendMessagePayload) => {
    set({ error: null });
    try {
      const ownUserId = useAuthStore.getState().user?.id;
      if (!ownUserId) throw new Error('Not signed in');

      let sendPayload = { ...payload };
      const convId = payload.conversationId;
      let conv = convId
        ? get().conversations.find((c) => c.id === convId) || get().currentConversation
        : get().currentConversation;

      const isGroup = conv?.type === 'Group';
      const useE2E =
        conv?.encryptionMode === 'E2E' ||
        (!conv && !!payload.receiverId) || // new DM — try E2E
        isGroup;

      if (useE2E && ownUserId) {
        try {
          let peerId = payload.receiverId;
          if (!peerId && conv && !isGroup) {
            peerId = conversationPeer(conv, ownUserId)?.id;
          }

          const plaintextKind =
            payload.mediaType && payload.mediaType !== 'None'
              ? ('media' as const)
              : ('text' as const);

          if (plaintextKind === 'media' && payload.mediaUrl && payload._mediaKey && payload._mediaNonce) {
            const mediaPayload = {
              kind: 'media' as const,
              mediaKey: payload._mediaKey,
              mediaNonce: payload._mediaNonce,
              cipher: (payload._mediaCipher as 'aes-gcm' | 'secretbox' | undefined) || 'secretbox',
              mimeType: payload.mimeType,
              fileName: payload.fileName,
              mediaType: payload.mediaType,
            };
            const enc = isGroup
              ? await encryptGroupMessage(
                  conv!.id,
                  (conv!.participants || []).map((p) => p.id),
                  mediaPayload,
                  ownUserId,
                  { rotateSenderKey: consumeGroupSenderKeyRotation(conv!.id) }
                )
              : await encryptDirectMessage(peerId!, mediaPayload, ownUserId);
            sendPayload = {
              ...payload,
              content: enc.content,
              isEncrypted: true,
              senderDeviceId: enc.senderDeviceId,
            };
            delete (sendPayload as any)._mediaKey;
            delete (sendPayload as any)._mediaNonce;
            delete (sendPayload as any)._mediaCipher;
            delete (sendPayload as any)._localMediaUri;
          } else if (plaintextKind === 'text') {
            const textPayload = { kind: 'text' as const, text: payload.content || '' };
            if (isGroup && conv) {
              const enc = await encryptGroupMessage(
                conv.id,
                (conv.participants || []).map((p) => p.id),
                textPayload,
                ownUserId,
                { rotateSenderKey: consumeGroupSenderKeyRotation(conv.id) }
              );
              sendPayload = {
                ...payload,
                content: enc.content,
                isEncrypted: true,
                senderDeviceId: enc.senderDeviceId,
              };
            } else if (peerId) {
              // Check peer has keys; otherwise fall back to plaintext for legacy.
              try {
                const has = await apiService.userHasKeys(peerId);
                if (has.data?.hasKeys ?? has.data?.HasKeys) {
                  const enc = await encryptDirectMessage(peerId, textPayload, ownUserId);
                  sendPayload = {
                    ...payload,
                    content: enc.content,
                    isEncrypted: true,
                    senderDeviceId: enc.senderDeviceId,
                  };
                }
              } catch {
                /* plaintext fallback */
              }
            }
          }
        } catch (encErr: any) {
          // If conversation is already E2E, don't leak plaintext.
          if (conv?.encryptionMode === 'E2E') {
            throw encErr;
          }
        }

        // Hard client guard: never POST plaintext into an E2E conversation.
        if (conv?.encryptionMode === 'E2E' && !sendPayload.isEncrypted) {
          throw new Error(
            'This chat requires end-to-end encryption. Waiting for keys or session — try again.'
          );
        }
      }

      // Never send client-only fields to the API.
      delete (sendPayload as any)._mediaKey;
      delete (sendPayload as any)._mediaNonce;
      delete (sendPayload as any)._mediaCipher;
      delete (sendPayload as any)._localMediaUri;

      const response = await apiService.sendMessage(sendPayload);
      let message = normalizeMessage(response.data?.message || response.data);
      const createdConvId = message.conversationId;
      const createdConv =
        get().conversations.find((c) => c.id === createdConvId) ||
        (message.isEncrypted
          ? ({ id: createdConvId, type: isGroup ? 'Group' : 'Direct', encryptionMode: 'E2E' } as Conversation)
          : null);
      message = await decryptOneMessage(message, createdConv, null, 'send');
      // Show local plaintext immediately for own messages
      if (sendPayload.isEncrypted && payload.content && !payload._mediaKey) {
        message = { ...message, content: payload.content || message.content };
      }
      // Prefer local recording/photo URI so sender can play/view without re-download.
      if (payload._localMediaUri) {
        message = {
          ...message,
          decryptedMediaUri: message.decryptedMediaUri || payload._localMediaUri,
          isLocked: false,
          decryptionFailed: false,
        };
      }

      set((state) => ({
        messages: {
          ...state.messages,
          [createdConvId]: [
            ...(state.messages[createdConvId] || []).filter((m) => m.id !== message.id),
            message,
          ],
        },
        conversations: patchConversationsPreview(state.conversations, createdConvId, message),
      }));
      await get().fetchConversations();
      const created = get().conversations.find((c) => c.id === createdConvId) || null;
      if (created) set({ currentConversation: created });
      return message;
    } catch (error: any) {
      set({
        error: error.response?.data?.message || error.message || 'Failed to send message',
      });
      const msg =
        error.response?.data?.message ||
        error.response?.data?.Message ||
        error.message ||
        'Failed to send message';
      const enriched = Object.assign(error instanceof Error ? error : new Error(msg), {
        message: msg,
      });
      throw enriched;
    }
  },

  deleteMessage: async (messageId: string, forEveryone: boolean) => {
    const response = await apiService.deleteMessage(messageId, forEveryone);
    const message = normalizeMessage(response.data?.message || response.data);
    if (!forEveryone) {
      set((state) => {
        const list = state.messages[message.conversationId] || [];
        return {
          messages: {
            ...state.messages,
            [message.conversationId]: list.filter((m) => m.id !== messageId),
          },
        };
      });
      return;
    }
    get().upsertMessage({ ...message, isDeleted: true, deletedForEveryone: true });
  },

  createGroup: async (title: string, memberIds: string[]) => {
    try {
      groupProcessLog('group_create_start', { memberCount: memberIds.length });
      const response = await apiService.createGroup(title, memberIds);
      const id = String(response.data?.id || '');
      groupProcessLog('group_create_ok', {
        conversationId: id,
        memberCount: memberIds.length,
      });
      await get().fetchConversations();
      let created = get().conversations.find((c) => c.id === id);
      if (!created && id) {
        try {
          const full = await apiService.getGroup(id);
          created = normalizeConversation({
            ...full.data,
            type: 'Group',
            encryptionMode: full.data?.encryptionMode || 'E2E',
            unreadCount: 0,
          });
        } catch {
          created = normalizeConversation({
            ...response.data,
            type: 'Group',
            encryptionMode: response.data?.encryptionMode || 'E2E',
            title,
            unreadCount: 0,
            updatedAt: response.data?.updatedAt || new Date().toISOString(),
          });
        }
      }
      if (!created) {
        throw new Error('Group was created but could not be loaded');
      }
      // Keep participants on the conversation for first E2E group send.
      if (!created.participants?.length && response.data?.participants) {
        created = {
          ...created,
          participants: (response.data.participants || []).map((p: any) => ({
            id: String(p.id || p.userId || ''),
            fullName: p.fullName,
            phoneNumber: p.phoneNumber,
            role: p.role,
          })),
        };
      }
      return created;
    } catch (error: any) {
      const msg =
        error?.response?.data?.message ||
        error?.message ||
        'Failed to create group';
      groupErrorLog('group_create_failed', { reason: msg });
      throw new Error(msg);
    }
  },

  fetchContacts: async () => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiService.getContacts();
      const raw = response.data;
      const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
      const list = arr
        .map((c: any) => normalizeContact(c))
        .filter((c: Contact) => !!c.contactUser?.id);
      set({ isLoading: false, contacts: list });
    } catch (error: any) {
      // Keep existing contacts on failure — do not clear the list.
      set({
        isLoading: false,
        error: error.response?.data?.message || error.message || 'Failed to fetch contacts',
      });
    }
  },

  addContact: async (contactUserId: string) => {
    set({ isLoading: true, error: null });
    try {
      await apiService.addContact(contactUserId);
      const contactsResponse = await apiService.getContacts();
      const list = (contactsResponse.data || [])
        .map((c: any) => normalizeContact(c))
        .filter((c: Contact) => !!c.contactUser?.id);
      set({ isLoading: false, contacts: list });
    } catch (error: any) {
      set({
        isLoading: false,
        error: error.response?.data?.message || error.message || 'Failed to add contact',
      });
      throw error;
    }
  },

  addMessageToConversation: (conversationId: string, message: Message) => {
    const normalized = normalizeMessage(message);
    const convId = conversationId || normalized.conversationId;
    e2eProcessLog('signalr_inbound_queued', {
      messageId: normalized.id,
      conversationId: convId,
      isEncrypted: normalized.isEncrypted,
      senderDeviceId: normalized.senderDeviceId,
      hasEnvelope: looksLikeE2EEnvelope(normalized.content),
    });
    const conv =
      get().conversations.find((c) => c.id === convId) || get().currentConversation;
    const ownId = useAuthStore.getState().user?.id;
    const fromOther = !!(ownId && normalized.senderId && normalized.senderId !== ownId);
    const viewingThis = get().currentConversation?.id === convId;

    // Immediate list preview + optional message placeholder; plaintext after decrypt.
    set((state) => {
      const list = state.messages[convId] || [];
      const already = list.some((m) => m.id === normalized.id);
      const encrypted = normalized.isEncrypted || looksLikeE2EEnvelope(normalized.content);
      let nextMessages = state.messages;
      if (!already) {
        const bubble = encrypted
          ? {
              ...normalized,
              isEncrypted: true,
              content: '…',
              isLocked: false,
              decryptionFailed: false,
            }
          : normalized;
        nextMessages = {
          ...state.messages,
          [convId]: [...list, bubble],
        };
      }
      return {
        messages: nextMessages,
        conversations: state.conversations.map((c) => {
          if (c.id !== convId) return c;
          const bumpUnread = fromOther && !viewingThis && !already;
          if (encrypted) {
            return {
              ...c,
              lastMessage: 'New message',
              lastMessageAt: normalized.createdAt || new Date().toISOString(),
              updatedAt: normalized.createdAt || new Date().toISOString(),
              unreadCount: bumpUnread ? (c.unreadCount || 0) + 1 : c.unreadCount,
            };
          }
          const patched = patchConversationsPreview([c], convId, normalized)[0];
          return {
            ...patched,
            unreadCount: bumpUnread ? (c.unreadCount || 0) + 1 : c.unreadCount,
          };
        }),
      };
    });

    enqueueInboundDecrypt(convId, async () => {
      const prior = (get().messages[convId] || []).find((m) => m.id === normalized.id);
      const decrypted = await decryptOneMessage(normalized, conv, prior, 'live');
      e2eProcessLog('ui_update_after_decrypt', {
        messageId: decrypted.id,
        conversationId: convId,
        isLocked: !!decrypted.isLocked,
        decryptionFailed: !!decrypted.decryptionFailed,
        previewLen: (decrypted.content || '').length,
      });
      e2eProcessLog('list_preview_after_decrypt', {
        conversationId: convId,
        messageId: decrypted.id,
        preview: previewFromMessage(decrypted).slice(0, 40),
        isLocked: !!decrypted.isLocked,
      });
      set((state) => ({
        messages: {
          ...state.messages,
          [convId]: mergeDecryptedIntoList(state.messages[convId] || [], decrypted),
        },
        conversations: patchConversationsPreview(state.conversations, convId, decrypted),
      }));
    }).catch((err) => {
      e2eErrorLog('inbound_queue_failed', {
        messageId: normalized.id,
        conversationId: convId,
        error: String(err?.message || err),
      });
    });
  },

  upsertMessage: (message: Message) => {
    const normalized = normalizeMessage(message);
    const conv =
      get().conversations.find((c) => c.id === normalized.conversationId) ||
      get().currentConversation;
    enqueueInboundDecrypt(normalized.conversationId, async () => {
      const prior = (get().messages[normalized.conversationId] || []).find(
        (m) => m.id === normalized.id
      );
      const decrypted = await decryptOneMessage(normalized, conv, prior, 'live');
      set((state) => ({
        messages: {
          ...state.messages,
          [decrypted.conversationId]: mergeDecryptedIntoList(
            state.messages[decrypted.conversationId] || [],
            decrypted
          ),
        },
        conversations: patchConversationsPreview(
          state.conversations,
          decrypted.conversationId,
          decrypted
        ),
      }));
    }).catch((err) => {
      e2eErrorLog('upsert_queue_failed', {
        messageId: normalized.id,
        error: String(err?.message || err),
      });
    });
  },

  updateMessageStatus: (messageId: string, status: string) => {
    set((state) => {
      const target = messageId?.toLowerCase?.() || messageId;
      const updated: { [id: string]: Message[] } = {};
      for (const [convId, list] of Object.entries(state.messages)) {
        updated[convId] = list.map((m) =>
          m.id === messageId || m.id?.toLowerCase?.() === target ? { ...m, status } : m
        );
      }
      return { messages: updated };
    });
  },

  setCurrentConversation: (conversation: Conversation | null) => {
    set({ currentConversation: conversation });
  },

  updateUserPresence: (userId: string, isOnline: boolean, lastSeenAt?: string) => {
    const patchUser = (u?: User) =>
      u && u.id === userId
        ? { ...u, isOnline, ...(lastSeenAt !== undefined ? { lastSeenAt } : {}) }
        : u;

    set((state) => ({
      conversations: state.conversations.map((c) => ({
        ...c,
        peer: patchUser(c.peer),
        user1: patchUser(c.user1),
        user2: patchUser(c.user2),
        participants: c.participants?.map((p) => patchUser(p) || p),
      })),
      contacts: state.contacts.map((c) => ({
        ...c,
        contactUser: patchUser(c.contactUser) || c.contactUser,
      })),
      currentConversation: state.currentConversation
        ? {
            ...state.currentConversation,
            peer: patchUser(state.currentConversation.peer),
            user1: patchUser(state.currentConversation.user1),
            user2: patchUser(state.currentConversation.user2),
            participants: state.currentConversation.participants?.map(
              (p) => patchUser(p) || p
            ),
          }
        : null,
    }));
  },

  clearError: () => set({ error: null }),
}));

export function conversationDisplayName(conv: Conversation, currentUserId?: string): string {
  if (conv.type === 'Group') return conv.title || 'Group';
  if (conv.peer?.fullName) return conv.peer.fullName;
  if (conv.user1 && conv.user2 && currentUserId) {
    return conv.user1.id === currentUserId ? conv.user2.fullName : conv.user1.fullName;
  }
  return conv.title || 'Chat';
}

export function conversationPeer(conv: Conversation, currentUserId?: string): User | undefined {
  if (conv.type === 'Group') return undefined;
  if (conv.peer) return conv.peer;
  if (conv.user1 && conv.user2 && currentUserId) {
    return conv.user1.id === currentUserId ? conv.user2 : conv.user1;
  }
  return conv.user1 || conv.user2;
}

/** Deduped people for Create Group: saved contacts + 1:1 chat peers. */
export function peopleForGroupPicker(
  contacts: Contact[],
  conversations: Conversation[],
  currentUserId?: string
): User[] {
  const byId = new Map<string, User>();
  for (const c of contacts) {
    const u = c.contactUser;
    if (u?.id && u.id !== currentUserId) byId.set(u.id, u);
  }
  for (const conv of conversations) {
    const peer = conversationPeer(conv, currentUserId);
    if (peer?.id && peer.id !== currentUserId && !byId.has(peer.id)) {
      byId.set(peer.id, peer);
    }
  }
  return Array.from(byId.values());
}

/** Helper used by ChatScreen for encrypted media uploads. */
export async function prepareEncryptedMediaUpload(
  uri: string,
  fileName: string,
  mimeType: string
) {
  return encryptMediaFile(uri, fileName, mimeType);
}
