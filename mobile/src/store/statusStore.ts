import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiService, mediaAbsoluteUrl } from '../services/api';
import { statusProcessLog, statusErrorLog } from '../crypto/statusProcessLog';

export type StatusUpdateItem = {
  id: string;
  userId: string;
  mediaUrl: string;
  mimeType?: string;
  caption?: string;
  createdAt: string;
  expiresAt: string;
};

export type StatusAuthor = {
  userId: string;
  fullName: string;
  profilePictureUrl?: string;
  updates: StatusUpdateItem[];
};

type StatusState = {
  authors: StatusAuthor[];
  isLoading: boolean;
  error: string | null;
  seenIds: Set<string>;
  fetchFeed: (opts?: { selfName?: string; selfPhoto?: string; selfUserId?: string }) => Promise<void>;
  createImageStatus: (
    localUri: string,
    fileName: string,
    mimeType: string,
    caption?: string,
    self?: { userId: string; fullName?: string; profilePictureUrl?: string }
  ) => Promise<void>;
  deleteStatus: (id: string) => Promise<void>;
  markSeen: (ids: string[]) => Promise<void>;
  isAuthorFullySeen: (author: StatusAuthor) => boolean;
};

const SEEN_KEY = 'statusSeenIds';

function sameUserId(a?: string | null, b?: string | null) {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

/** Treat timezone-less ISO timestamps as UTC (SQLite / ASP.NET often omit Z). */
function parseApiDate(value?: string | null): number | null {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const hasTz = /([zZ]|[+-]\d{2}:?\d{2})$/.test(raw);
  const normalized = hasTz ? raw : `${raw.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

function isExpired(expiresAt?: string | null): boolean {
  const ms = parseApiDate(expiresAt);
  if (ms == null) return false;
  // Small skew so device clock differences don't hide fresh posts
  return ms <= Date.now() - 120_000;
}

function apiErrorMessage(e: any, fallback: string) {
  return (
    e?.response?.data?.message ||
    e?.response?.data?.Message ||
    e?.message ||
    fallback
  );
}

function normalizeUpdate(
  raw: any,
  opts?: { trustServerExpiry?: boolean }
): StatusUpdateItem | null {
  const id = String(raw.id ?? raw.Id ?? '');
  if (!id) return null;
  const expiresAt = raw.expiresAt ?? raw.ExpiresAt;
  if (!opts?.trustServerExpiry && isExpired(expiresAt)) return null;
  const mediaRaw = raw.mediaUrl ?? raw.MediaUrl;
  const mediaUrl = mediaAbsoluteUrl(mediaRaw) || String(mediaRaw || '');
  if (!mediaUrl) return null;
  return {
    id,
    userId: String(raw.userId ?? raw.UserId ?? '').toLowerCase(),
    mediaUrl,
    mimeType: raw.mimeType ?? raw.MimeType,
    caption: raw.caption ?? raw.Caption,
    createdAt: String(raw.createdAt ?? raw.CreatedAt ?? ''),
    expiresAt: String(expiresAt ?? ''),
  };
}

function normalizeAuthor(raw: any): StatusAuthor | null {
  const userId = String(raw.userId ?? raw.UserId ?? '').toLowerCase();
  if (!userId) return null;
  const updates = (raw.updates ?? raw.Updates ?? [])
    .map(normalizeUpdate)
    .filter(Boolean) as StatusUpdateItem[];
  if (updates.length === 0) return null;
  const photoRaw = raw.profilePictureUrl ?? raw.ProfilePictureUrl;
  return {
    userId,
    fullName: String(raw.fullName ?? raw.FullName ?? ''),
    profilePictureUrl: mediaAbsoluteUrl(photoRaw) || photoRaw || undefined,
    updates,
  };
}

async function loadSeen(): Promise<Set<string>> {
  try {
    const raw = await AsyncStorage.getItem(SEEN_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch {
    return new Set();
  }
}

async function saveSeen(ids: Set<string>) {
  const arr = [...ids].slice(-500);
  await AsyncStorage.setItem(SEEN_KEY, JSON.stringify(arr));
}

function mergeAuthors(primary: StatusAuthor[], extra: StatusAuthor[]): StatusAuthor[] {
  const map = new Map<string, StatusAuthor>();
  for (const a of [...primary, ...extra]) {
    const key = a.userId.toLowerCase();
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...a, userId: key });
      continue;
    }
    const byId = new Map<string, StatusUpdateItem>();
    [...prev.updates, ...a.updates].forEach((u) => byId.set(u.id, u));
    map.set(key, {
      ...prev,
      fullName: a.fullName || prev.fullName,
      profilePictureUrl: a.profilePictureUrl || prev.profilePictureUrl,
      updates: [...byId.values()].sort(
        (x, y) => (parseApiDate(x.createdAt) || 0) - (parseApiDate(y.createdAt) || 0)
      ),
    });
  }
  return [...map.values()];
}

function upsertSelfStatus(
  authors: StatusAuthor[],
  update: StatusUpdateItem,
  self?: { fullName?: string; profilePictureUrl?: string }
): StatusAuthor[] {
  return mergeAuthors(authors, [
    {
      userId: update.userId,
      fullName: self?.fullName || '',
      profilePictureUrl: self?.profilePictureUrl,
      updates: [update],
    },
  ]);
}

export const useStatusStore = create<StatusState>((set, get) => ({
  authors: [],
  isLoading: false,
  error: null,
  seenIds: new Set(),

  fetchFeed: async (opts) => {
    set({ isLoading: true, error: null });
    try {
      const seenIds = await loadSeen();
      statusProcessLog('feed_fetch_start', {
        selfName: opts?.selfName,
      });
      const [feedRes, mineRes] = await Promise.all([
        apiService.getStatusFeed(),
        apiService.getMyStatuses().catch((e) => {
          statusErrorLog('mine_fetch_failed', {
            error: String(e?.message || e),
            status: e?.response?.status,
          });
          return null;
        }),
      ]);
      const rawAuthors = feedRes.data?.authors ?? feedRes.data?.Authors ?? [];
      let authors = (rawAuthors as any[])
        .map(normalizeAuthor)
        .filter(Boolean) as StatusAuthor[];

      const mineRaw = mineRes?.data;
      const mineList = Array.isArray(mineRaw)
        ? mineRaw
        : Array.isArray(mineRaw?.items)
          ? mineRaw.items
          : Array.isArray(mineRaw?.Items)
            ? mineRaw.Items
            : [];
      statusProcessLog('feed_fetch_ok', {
        feedAuthors: authors.length,
        mineCount: mineList.length,
        feedSelf: authors.some((a) =>
          opts?.selfName ? a.fullName === opts.selfName : false
        ),
      });

      if (mineList.length > 0) {
        const first = mineList[0];
        const selfId = String(first.userId ?? first.UserId ?? '').toLowerCase();
        // Trust /status/mine — server already filtered expiry. Client clock skew was
        // dropping all mine rows (STATUS-ERROR mine_all_filtered) while contacts still saw them.
        const updates = mineList
          .map((raw: any) => normalizeUpdate(raw, { trustServerExpiry: true }))
          .filter(Boolean) as StatusUpdateItem[];
        statusProcessLog('mine_normalized', {
          selfId,
          raw: mineList.length,
          kept: updates.length,
          dropped: mineList.length - updates.length,
        });
        if (selfId && updates.length) {
          authors = mergeAuthors(authors, [
            {
              userId: selfId,
              fullName: opts?.selfName || '',
              profilePictureUrl: opts?.selfPhoto,
              updates,
            },
          ]);
        } else if (selfId && updates.length === 0) {
          statusProcessLog('mine_all_filtered', {
            selfId,
            sampleExpires: String(first.expiresAt ?? first.ExpiresAt ?? ''),
            sampleMedia: String(first.mediaUrl ?? first.MediaUrl ?? '').slice(0, 80),
            note: 'no usable media after normalize',
          });
        }
      }

      // Keep prior self row if API briefly returns empty (race after create).
      const selfKey = (opts?.selfUserId || '').toLowerCase();
      if (selfKey) {
        const prevSelf = get().authors.find((a) => sameUserId(a.userId, selfKey));
        if (prevSelf && !authors.some((a) => sameUserId(a.userId, selfKey))) {
          statusProcessLog('feed_keep_prev_self', {
            userId: prevSelf.userId,
            updates: prevSelf.updates.length,
          });
          authors = mergeAuthors(authors, [prevSelf]);
        }
      }

      set({ isLoading: false, authors, seenIds, error: null });
      statusProcessLog('feed_applied', {
        authors: authors.length,
        totalUpdates: authors.reduce((n, a) => n + a.updates.length, 0),
      });
    } catch (e: any) {
      statusErrorLog('feed_fetch_throw', { error: apiErrorMessage(e, 'Failed to load status') });
      set({
        isLoading: false,
        error: apiErrorMessage(e, 'Failed to load status'),
      });
      throw e;
    }
  },

  createImageStatus: async (localUri, fileName, mimeType, caption, self) => {
    statusProcessLog('create_start', {
      fileName,
      mimeType,
      selfId: self?.userId,
    });
    let type =
      mimeType && mimeType !== 'application/octet-stream'
        ? mimeType
        : 'image/jpeg';
    if (type === 'image/jpg') type = 'image/jpeg';
    if (!type.startsWith('image/')) type = 'image/jpeg';

    let upload;
    try {
      upload = await apiService.uploadMedia(localUri, fileName, type);
    } catch (e: any) {
      statusErrorLog('create_upload_failed', { error: apiErrorMessage(e, 'Photo upload failed') });
      throw new Error(apiErrorMessage(e, 'Photo upload failed'));
    }

    const mediaUrl = upload.data?.url ?? upload.data?.Url;
    if (!mediaUrl) {
      statusErrorLog('create_upload_no_url', {});
      throw new Error('Upload failed — no media URL returned');
    }
    statusProcessLog('create_upload_ok', { mediaUrl: String(mediaUrl).slice(0, 100) });

    let createdRaw: any;
    try {
      const created = await apiService.createStatus(mediaUrl, type, caption);
      createdRaw = created.data;
    } catch (e: any) {
      statusErrorLog('create_api_failed', { error: apiErrorMessage(e, 'Could not create status') });
      throw new Error(apiErrorMessage(e, 'Could not create status'));
    }

    const normalized = normalizeUpdate(createdRaw);
    statusProcessLog('create_api_ok', {
      id: String(createdRaw?.id ?? createdRaw?.Id ?? ''),
      normalized: !!normalized,
      expiresAt: String(createdRaw?.expiresAt ?? createdRaw?.ExpiresAt ?? ''),
      mediaUrl: String(createdRaw?.mediaUrl ?? createdRaw?.MediaUrl ?? '').slice(0, 100),
    });
    if (normalized) {
      set((state) => ({
        authors: upsertSelfStatus(state.authors, normalized, {
          fullName: self?.fullName,
          profilePictureUrl: self?.profilePictureUrl,
        }),
        error: null,
      }));
    } else if (self?.userId) {
      statusErrorLog('create_normalize_failed_using_fallback', {
        selfId: self.userId,
      });
      const now = new Date();
      const fallback: StatusUpdateItem = {
        id: String(createdRaw?.id ?? createdRaw?.Id ?? `local-${Date.now()}`),
        userId: self.userId.toLowerCase(),
        mediaUrl: mediaAbsoluteUrl(mediaUrl) || mediaUrl,
        mimeType: type,
        caption,
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 24 * 3600 * 1000).toISOString(),
      };
      set((state) => ({
        authors: upsertSelfStatus(state.authors, fallback, self),
        error: null,
      }));
    }

    try {
      await get().fetchFeed({
        selfName: self?.fullName,
        selfPhoto: self?.profilePictureUrl,
        selfUserId: self?.userId,
      });
    } catch {
      /* keep optimistic authors */
      statusProcessLog('create_refetch_skipped', { reason: 'error' });
    }
  },

  deleteStatus: async (id) => {
    await apiService.deleteStatus(id);
    set((state) => ({
      authors: state.authors
        .map((a) => ({
          ...a,
          updates: a.updates.filter((u) => u.id !== id),
        }))
        .filter((a) => a.updates.length > 0),
    }));
    try {
      await get().fetchFeed();
    } catch {
      /* keep local removal */
    }
  },

  markSeen: async (ids) => {
    if (!ids.length) return;
    const next = new Set(get().seenIds);
    ids.forEach((id) => next.add(id));
    set({ seenIds: next });
    await saveSeen(next);
  },

  isAuthorFullySeen: (author) => {
    const seen = get().seenIds;
    return author.updates.every((u) => seen.has(u.id));
  },
}));

export { sameUserId };
