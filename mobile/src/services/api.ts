import axios, { AxiosInstance } from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Prefer mobile/.env (EXPO_PUBLIC_*). Staging/prod: https://api…/api — see OPS_HTTPS.md
const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:5080/api';

export function mediaAbsoluteUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  // Local / in-app schemes must never be rewritten to the API origin
  // (E2E decrypt writes file:// cache URIs; voice/image playback uses them directly).
  const lower = url.toLowerCase();
  if (
    lower.startsWith('file:') ||
    lower.startsWith('content:') ||
    lower.startsWith('asset:') ||
    lower.startsWith('ph:') ||
    lower.startsWith('assets-library:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('data:')
  ) {
    return url;
  }
  const origin = API_BASE_URL.replace(/\/api\/?$/, '');
  // Relative /api/media/...?sig=… or legacy /uploads/... → API origin (RN Image needs absolute URI)
  if (url.startsWith('/')) return `${origin}${url}`;
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    return `${origin}/${url.replace(/^\//, '')}`;
  }
  // Rewrite loopback absolute URLs from API Host headers so phones can load media
  try {
    const u = new URL(url);
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1') {
      const api = new URL(origin);
      u.protocol = api.protocol;
      u.hostname = api.hostname;
      u.port = api.port;
      return u.toString();
    }
  } catch {
    /* keep original */
  }
  return url;
}

/** Infer MIME when the picker only gives application/octet-stream. */
export function guessMimeFromFileName(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    m4a: 'audio/mp4',
    mp3: 'audio/mpeg',
    aac: 'audio/aac',
    wav: 'audio/wav',
    '3gp': 'audio/3gpp',
    pdf: 'application/pdf',
    txt: 'text/plain',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    zip: 'application/zip',
  };
  return map[ext] || 'application/octet-stream';
}

export type SendMessagePayload = {
  receiverId?: string;
  receiverPhone?: string;
  conversationId?: string;
  content?: string;
  isEncrypted?: boolean;
  senderDeviceId?: string;
  replyToMessageId?: string;
  mediaType?: string;
  mediaUrl?: string;
  mimeType?: string;
  fileName?: string;
  durationMs?: number;
  thumbnailUrl?: string;
  /** Client-only: media file key (not sent to API as fields — folded into envelope). */
  _mediaKey?: string;
  _mediaNonce?: string;
  /** Client-only: 'aes-gcm' | 'secretbox' (folded into envelope). */
  _mediaCipher?: string;
  /** Client-only: local plaintext file URI for immediate playback after E2E send. */
  _localMediaUri?: string;
};

class ApiService {
  private client: AxiosInstance;
  private refreshPromise: Promise<string | null> | null = null;

  constructor() {
    this.client = axios.create({
      baseURL: API_BASE_URL,
      headers: { 'Content-Type': 'application/json' },
      timeout: 30000,
    });

    this.client.interceptors.request.use(async (config) => {
      const token = await AsyncStorage.getItem('authToken');
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
      // Let RN set multipart boundary — default application/json breaks uploads.
      if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
        if (config.headers && typeof config.headers.set === 'function') {
          config.headers.set('Content-Type', undefined as any);
        } else if (config.headers) {
          delete (config.headers as Record<string, unknown>)['Content-Type'];
          delete (config.headers as Record<string, unknown>)['content-type'];
        }
      }
      return config;
    });

    this.client.interceptors.response.use(
      (response) => response,
      async (error) => {
        const original: any = error.config;
        if (error.response?.status === 401 && original && !original._retry) {
          original._retry = true;
          const newToken = await this.refreshAccessToken();
          if (newToken) {
            original.headers = original.headers || {};
            original.headers.Authorization = `Bearer ${newToken}`;
            return this.client.request(original);
          }
          await AsyncStorage.multiRemove(['authToken', 'refreshToken', 'user']);
        }
        return Promise.reject(error);
      }
    );
  }

  private async refreshAccessToken(): Promise<string | null> {
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = (async () => {
      try {
        const refreshToken = await AsyncStorage.getItem('refreshToken');
        if (!refreshToken) return null;
        const { data } = await axios.post(
          `${API_BASE_URL}/auth/refresh`,
          { refreshToken },
          { timeout: 15000 }
        );
        if (!data?.success || !data?.token) return null;
        await AsyncStorage.setItem('authToken', data.token);
        if (data.refreshToken) {
          await AsyncStorage.setItem('refreshToken', data.refreshToken);
        }
        return data.token as string;
      } catch {
        return null;
      } finally {
        this.refreshPromise = null;
      }
    })();
    return this.refreshPromise;
  }

  sendOtp(phoneNumber: string) {
    return this.client.post('/auth/send-otp', { phoneNumber });
  }

  verifyOtp(phoneNumber: string, otp: string, fullName: string) {
    return this.client.post('/auth/verify-otp', { phoneNumber, otp, fullName });
  }

  login(phoneNumber: string, password: string) {
    return this.client.post('/auth/login', { phoneNumber, password });
  }

  refresh(refreshToken: string) {
    return this.client.post('/auth/refresh', { refreshToken });
  }

  logout(refreshToken?: string | null) {
    return this.client.post('/auth/logout', { refreshToken: refreshToken || undefined });
  }

  blockUser(userId: string) {
    return this.client.post('/safety/block', { userId });
  }

  unblockUser(userId: string) {
    return this.client.delete(`/safety/block/${encodeURIComponent(userId)}`);
  }

  listBlockedUsers() {
    return this.client.get('/safety/blocked');
  }

  reportUser(userId: string, reason: string, details?: string, messageId?: string) {
    return this.client.post('/safety/report', { userId, reason, details, messageId });
  }

  deleteAccount() {
    return this.client.post('/safety/delete-account', { confirm: true });
  }

  searchUsers(query: string) {
    return this.client.get('/users/search', { params: { query } });
  }

  getMe() {
    return this.client.get('/users/me');
  }

  getUser(userId: string) {
    return this.client.get(`/users/${userId}`);
  }

  getContacts() {
    return this.client.get('/users/contacts');
  }

  addContact(contactUserId: string) {
    return this.client.post('/users/contacts', { contactUserId });
  }

  updateProfile(fullName: string, status?: string, profilePictureUrl?: string) {
    return this.client.put('/users/profile', {
      fullName,
      status,
      ...(profilePictureUrl !== undefined ? { profilePictureUrl } : {}),
    });
  }

  updateLastSeen() {
    return this.client.post('/users/last-seen');
  }

  registerDeviceToken(deviceToken: string, clientDeviceId?: string) {
    return this.client.post('/users/device-token', {
      deviceToken,
      clientDeviceId,
    });
  }

  registerDevicePushToken(deviceToken: string, clientDeviceId: string) {
    return this.client.post('/keys/devices/push-token', {
      deviceToken,
      clientDeviceId,
    });
  }

  getConversations() {
    return this.client.get('/messages/conversations');
  }

  getConversationMessages(conversationId: string, pageNumber = 1, pageSize = 50) {
    return this.client.get(`/messages/conversations/${conversationId}`, {
      params: { pageNumber, pageSize },
    });
  }

  markConversationRead(conversationId: string) {
    return this.client.post(`/messages/conversations/${conversationId}/read`);
  }

  sendMessage(payload: SendMessagePayload) {
    return this.client.post('/messages/send', {
      receiverId: payload.receiverId,
      receiverPhone: payload.receiverPhone,
      conversationId: payload.conversationId,
      content: payload.content ?? '',
      isEncrypted: payload.isEncrypted ?? false,
      senderDeviceId: payload.senderDeviceId,
      replyToMessageId: payload.replyToMessageId,
      mediaType: payload.mediaType ?? 'None',
      mediaUrl: payload.mediaUrl,
      mimeType: payload.mimeType,
      fileName: payload.fileName,
      durationMs: payload.durationMs,
      thumbnailUrl: payload.thumbnailUrl,
    });
  }

  registerDeviceKeys(body: {
    clientDeviceId: string;
    deviceName?: string;
    registrationId: number;
    identityKeyPublic: string;
    signedPreKeyId: number;
    signedPreKeyPublic: string;
    signedPreKeySignature: string;
    oneTimePreKeys: { keyId: number; publicKey: string }[];
  }) {
    return this.client.post('/keys/devices', body);
  }

  uploadOneTimePreKeys(body: {
    clientDeviceId: string;
    oneTimePreKeys: { keyId: number; publicKey: string }[];
  }) {
    return this.client.post('/keys/devices/prekeys', body);
  }

  getMyDevices(clientDeviceId?: string) {
    return this.client.get('/keys/devices/me', {
      params: clientDeviceId ? { clientDeviceId } : undefined,
    });
  }

  revokeDevice(clientDeviceId: string, currentClientDeviceId: string) {
    return this.client.delete(`/keys/devices/${encodeURIComponent(clientDeviceId)}`, {
      params: { currentClientDeviceId },
    });
  }

  createDeviceLink(clientDeviceId: string) {
    return this.client.post('/keys/devices/link', { clientDeviceId });
  }

  claimDeviceLink(code: string, clientDeviceId: string) {
    return this.client.post('/keys/devices/link/claim', { code, clientDeviceId });
  }

  getUserDeviceBundles(userId: string, consumeOpk = true) {
    return this.client.get(`/keys/users/${userId}/devices`, {
      params: { consumeOpk },
    });
  }

  userHasKeys(userId: string) {
    return this.client.get(`/keys/users/${userId}/has-keys`);
  }

  deleteMessage(messageId: string, forEveryone: boolean) {
    return this.client.delete(`/messages/${messageId}`, {
      params: { forEveryone },
      data: { forEveryone },
    });
  }

  markAsRead(messageId: string) {
    return this.client.post(`/messages/${messageId}/read`);
  }

  createGroup(title: string, memberIds: string[], avatarUrl?: string) {
    return this.client.post('/groups', { title, memberIds, avatarUrl });
  }

  postDiagnosticsEvents(
    events: Array<{
      ts?: string;
      module: string;
      level: string;
      event: string;
      deviceId?: string;
      conversationId?: string;
      callId?: string;
      correlationId?: string;
      detail?: Record<string, unknown>;
    }>
  ) {
    return this.client.post('/diagnostics/events', { events });
  }

  getGroup(conversationId: string) {
    return this.client.get(`/groups/${conversationId}`);
  }

  updateGroup(conversationId: string, title?: string, avatarUrl?: string) {
    return this.client.put(`/groups/${conversationId}`, { title, avatarUrl });
  }

  addGroupMembers(conversationId: string, memberIds: string[]) {
    return this.client.post(`/groups/${conversationId}/members`, { memberIds });
  }

  removeGroupMember(conversationId: string, memberId: string) {
    return this.client.delete(`/groups/${conversationId}/members/${memberId}`);
  }

  getStatusFeed() {
    return this.client.get('/status/feed');
  }

  getMyStatuses() {
    return this.client.get('/status/mine');
  }

  createStatus(mediaUrl: string, mimeType?: string, caption?: string) {
    return this.client.post('/status', { mediaUrl, mimeType, caption });
  }

  deleteStatus(statusId: string) {
    return this.client.delete(`/status/${statusId}`);
  }

  async uploadMedia(uri: string, fileName: string, mimeType: string) {
    const form = new FormData();
    // RN needs a real MIME; octet-stream is often rejected or ambiguous.
    const type = mimeType && mimeType !== 'application/octet-stream'
      ? mimeType
      : guessMimeFromFileName(fileName);

    form.append('file', {
      uri,
      name: fileName,
      type,
    } as any);

    const token = await AsyncStorage.getItem('authToken');
    // Do NOT set Content-Type manually — RN must add multipart boundary.
    return this.client.post('/media/upload', form, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      transformRequest: [
        (data, headers) => {
          if (headers && typeof headers === 'object') {
            delete (headers as Record<string, unknown>)['Content-Type'];
            delete (headers as Record<string, unknown>)['content-type'];
          }
          return data;
        },
      ],
      timeout: 120000,
    });
  }

  getIceServers() {
    return this.client.get('/calls/ice-servers');
  }

  getCallHistory(page = 1, pageSize = 50) {
    return this.client.get('/calls', { params: { page, pageSize } });
  }

  getCall(callId: string) {
    return this.client.get(`/calls/${callId}`);
  }

  startCall(calleeId: string, type: 'Voice' | 'Video', conversationId?: string) {
    return this.client.post('/calls', { calleeId, type, conversationId });
  }

  acceptCall(callId: string) {
    return this.client.post(`/calls/${callId}/accept`);
  }

  rejectCall(callId: string) {
    return this.client.post(`/calls/${callId}/reject`);
  }

  cancelCall(callId: string) {
    return this.client.post(`/calls/${callId}/cancel`);
  }

  endCall(callId: string) {
    return this.client.post(`/calls/${callId}/end`);
  }
}

export const apiService = new ApiService();
