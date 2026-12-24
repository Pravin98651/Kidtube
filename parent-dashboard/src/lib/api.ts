/**
 * KidTube API Client
 *
 * Centralized HTTP client for all backend calls.
 * Eliminates URL duplication and standardizes auth headers and error handling.
 */

const BASE_URL =
  process.env.NEXT_PUBLIC_BACKEND_URL || 'https://kidtube-almy.onrender.com';

/** Retrieves the stored auth token from localStorage (client-side only). */
const getToken = (): string => {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem('kidtube_token') || '';
};

/** Core fetch wrapper with auth headers and unified error handling. */
async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers as Record<string, string>),
  };

  const res = await fetch(`${BASE_URL}${path}`, { ...options, headers });

  if (res.status === 401) {
    // Token expired or invalid — clear storage and reload to login
    localStorage.removeItem('kidtube_token');
    localStorage.removeItem('kidtube_userId');
    window.location.href = '/login';
    throw new Error('Session expired. Please sign in again.');
  }

  const data = await res.json();

  if (!res.ok) {
    throw new Error(data?.error || `Request failed with status ${res.status}`);
  }

  return data as T;
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

export const api = {
  // ─── Settings ───────────────────────────────────────────────────────────────
  settings: {
    get: () => apiFetch<{ disableShorts: boolean; educationalTollbooth: boolean; pausedAll?: boolean }>('/api/settings'),
    update: (data: Partial<{ disableShorts: boolean; educationalTollbooth: boolean; pausedAll?: boolean }>) =>
      apiFetch('/api/settings', { method: 'POST', body: JSON.stringify(data) }),
  },

  // ─── Live State (Consolidated + ETag / SSE) ─────────────────────────────────
  liveState: {
    get: (childId?: string, tzOffsetMins = new Date().getTimezoneOffset()) => {
      const qs = new URLSearchParams({ tzOffsetMins: String(tzOffsetMins) });
      if (childId) qs.set('childId', childId);
      return apiFetch<{
        version: number;
        settings: { disableShorts: boolean; educationalTollbooth: boolean; pausedAll?: boolean };
        children: any[];
        usage?: any;
      }>(`/api/live-state?${qs.toString()}`);
    },
    streamUrl: (token: string) =>
      `${BASE_URL}/api/live-state/stream?token=${encodeURIComponent(token)}`,
  },

  // ─── Auth ───────────────────────────────────────────────────────────────────
  auth: {
    setDevicePassword: (password: string) =>
      apiFetch('/api/device-password', { method: 'POST', body: JSON.stringify({ password }) }),
  },

  // ─── Children ───────────────────────────────────────────────────────────────
  children: {
    list: () => apiFetch<any[]>('/api/children'),
    create: (name: string) =>
      apiFetch<any>('/api/children', { method: 'POST', body: JSON.stringify({ name }) }),
    updateSettings: (childId: string, settings: { dailyLimitMins?: number; bedtime?: string }) =>
      apiFetch(`/api/children/${childId}/settings`, {
        method: 'POST',
        body: JSON.stringify(settings),
      }),
    updateProfile: (childId: string, data: { avatar?: string; accentColor?: string }) =>
      apiFetch(`/api/children/${childId}/profile`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    setPaused: (childId: string, paused: boolean) =>
      apiFetch<{ success: boolean; paused: boolean }>(`/api/children/${childId}/pause`, {
        method: 'POST',
        body: JSON.stringify({ paused }),
      }),
    setPauseAll: (paused: boolean) =>
      apiFetch<{ success: boolean; paused: boolean; updatedCount: number }>('/api/children/pause-all', {
        method: 'POST',
        body: JSON.stringify({ paused }),
      }),
    grantBonus: (childId: string, minutes = 15, tzOffsetMins = new Date().getTimezoneOffset()) =>
      apiFetch<{ success: boolean; bonusMins: number }>(`/api/children/${childId}/bonus`, {
        method: 'POST',
        body: JSON.stringify({ minutes, tzOffsetMins }),
      }),
    delete: (childId: string) =>
      apiFetch(`/api/children/${childId}`, { method: 'DELETE' }),
  },

  // ─── Channels ───────────────────────────────────────────────────────────────
  channels: {
    search: (q: string) =>
      apiFetch<Array<{ channelId: string; title: string; description: string; thumbnail: string }>>(
        `/api/channels/search?q=${encodeURIComponent(q)}`
      ),
    list: (childId: string) => apiFetch<any[]>(`/api/channels?childId=${childId}`),
    add: (query: string, childId: string) =>
      apiFetch('/api/channels', { method: 'POST', body: JSON.stringify({ query, childId }) }),
    remove: (channelId: string, childId: string) =>
      apiFetch(`/api/channels/${channelId}?childId=${childId}`, { method: 'DELETE' }),
  },

  // ─── Videos ─────────────────────────────────────────────────────────────────
  videos: {
    list: (childId: string, includeHidden = false, channelId?: string) => {
      const qs = new URLSearchParams({ childId, includeHidden: String(includeHidden) });
      if (channelId) qs.append('channelId', channelId);
      return apiFetch<any[]>(`/api/videos?${qs.toString()}`);
    },
    hide: (childId: string, videoId: string) =>
      apiFetch('/api/videos/hide', { method: 'POST', body: JSON.stringify({ childId, videoId }) }),
    unhide: (childId: string, videoId: string) =>
      apiFetch('/api/videos/unhide', { method: 'POST', body: JSON.stringify({ childId, videoId }) }),
    search: (q: string) =>
      apiFetch<Array<{
        videoId: string;
        title: string;
        channelId: string;
        channelTitle: string;
        description: string;
        publishedAt: string;
        thumbnail: string;
      }>>(`/api/videos/search?q=${encodeURIComponent(q)}`),
    listAllowed: (childId: string) => apiFetch<any[]>(`/api/videos/allowed?childId=${childId}`),
    allow: (childId: string, query: string) =>
      apiFetch<{ message: string; video: any }>('/api/videos/allow', {
        method: 'POST',
        body: JSON.stringify({ childId, query }),
      }),
    removeAllowed: (childId: string, videoId: string) =>
      apiFetch(`/api/videos/allow/${videoId}?childId=${childId}`, { method: 'DELETE' }),
  },

  // ─── History ────────────────────────────────────────────────────────────────
  history: {
    list: (childId: string) => apiFetch<any[]>(`/api/history?childId=${childId}`),
  },

  // ─── Usage & Screen Time (Server-Authoritative) ─────────────────────────────
  usage: {
    get: (childId: string, tzOffsetMins = new Date().getTimezoneOffset()) =>
      apiFetch<any>(`/api/usage?childId=${childId}&tzOffsetMins=${tzOffsetMins}`),
    listRequests: (childId: string) =>
      apiFetch<Array<{ id: string; minutes: number; note?: string; status: string; requestedAt: string }>>(
        `/api/usage/requests?childId=${childId}`
      ),
    respondRequest: (
      childId: string,
      requestId: string,
      action: 'approve' | 'deny',
      tzOffsetMins = new Date().getTimezoneOffset()
    ) =>
      apiFetch<{ success: boolean; status: string; bonusAdded: number }>(
        `/api/usage/requests/${requestId}/respond`,
        {
          method: 'POST',
          body: JSON.stringify({ childId, action, tzOffsetMins }),
        }
      ),
  },

  // ─── Curated Playlists ──────────────────────────────────────────────────────
  playlists: {
    list: (childId: string) => apiFetch<Array<{ id: string; name: string; description?: string; videoIds: string[] }>>(`/api/playlists?childId=${childId}`),
    create: (childId: string, name: string, description?: string) =>
      apiFetch<{ id: string; name: string; description?: string; videoIds: string[] }>('/api/playlists', {
        method: 'POST',
        body: JSON.stringify({ childId, name, ...(description ? { description } : {}) }),
      }),
    addVideo: (playlistId: string, childId: string, videoId: string) =>
      apiFetch(`/api/playlists/${playlistId}/videos`, {
        method: 'POST',
        body: JSON.stringify({ childId, videoId }),
      }),
    removeVideo: (playlistId: string, childId: string, videoId: string) =>
      apiFetch(`/api/playlists/${playlistId}/videos/${videoId}?childId=${childId}`, { method: 'DELETE' }),
    delete: (playlistId: string, childId: string) =>
      apiFetch(`/api/playlists/${playlistId}?childId=${childId}`, { method: 'DELETE' }),
  },

  // ─── Linked Devices & Remote Revoke ─────────────────────────────────────────
  devices: {
    list: () => apiFetch<Array<{ id: string; deviceId: string; deviceName: string; childId?: string | null; revoked: boolean; lastSeenAt?: string }>>('/api/devices'),
    revoke: (deviceId: string) =>
      apiFetch(`/api/devices/${deviceId}/revoke`, { method: 'POST' }),
    delete: (deviceId: string) =>
      apiFetch(`/api/devices/${deviceId}`, { method: 'DELETE' }),
  },

  // ─── Content Insights & AI Parent Assistant ─────────────────────────────────
  insights: {
    get: (childId: string) => apiFetch<any>(`/api/insights?childId=${childId}`),
  },
  assistant: {
    ask: (childId: string, question: string) =>
      apiFetch<any>('/api/assistant/ask', {
        method: 'POST',
        body: JSON.stringify({ childId, question }),
      }),
  },

  // ─── Account Deletion (COPPA / GDPR) ────────────────────────────────────────
  account: {
    deleteAll: () => apiFetch<{ success: boolean; message: string }>('/api/account', { method: 'DELETE' }),
  },
};
