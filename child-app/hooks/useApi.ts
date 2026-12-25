import { useCallback, useMemo } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

const BASE_URL =
  process.env.EXPO_PUBLIC_BACKEND_URL || 'https://kidtube-almy.onrender.com';

/**
 * Custom hook that provides a typed, authenticated API client for the child app.
 * Centralizes base URL and token management in one place.
 * Pattern: Custom Hook wrapping a Repository.
 */
export function useApi(onUnauthorized?: () => void) {
  const request = useCallback(
    async <T>(
      path: string,
      options: RequestInit = {}
    ): Promise<T | null> => {
      try {
        const token = await AsyncStorage.getItem('kidtube_token');
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(options.headers as Record<string, string>),
        };
        const res = await fetch(`${BASE_URL}${path}`, {
          cache: 'no-store',
          ...options,
          headers,
        });
        if (res.status === 401) {
          console.warn(`[api] ${options.method || 'GET'} ${path} → 401 (unauthorized)`);
          onUnauthorized?.();
          return null;
        }
        if (!res.ok) {
          console.warn(`[api] ${options.method || 'GET'} ${path} → ${res.status}`);
          return null;
        }
        return (await res.json()) as T;
      } catch (err) {
        console.error(`[api] network error on ${path}:`, err);
        return null;
      }
    },
    [onUnauthorized]
  );

  const liveStateEtagRef = useMemo(() => ({ value: '' }), []);

  return useMemo(() => ({
    /** Single consolidated control-state endpoint (settings + children + usage) with ETag (304) support. */
    getLiveState: async (childId?: string, tzOffsetMins = new Date().getTimezoneOffset()) => {
      const qs = new URLSearchParams({ tzOffsetMins: String(tzOffsetMins) });
      if (childId) qs.set('childId', childId);
      try {
        const token = await AsyncStorage.getItem('kidtube_token');
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(liveStateEtagRef.value ? { 'If-None-Match': liveStateEtagRef.value } : {}),
        };
        const res = await fetch(`${BASE_URL}/api/live-state?${qs.toString()}`, { headers });
        if (res.status === 304) {
          return { notModified: true as const };
        }
        if (res.status === 401) {
          onUnauthorized?.();
          return null;
        }
        if (!res.ok) return null;
        const etag = res.headers.get('etag');
        if (etag) liveStateEtagRef.value = etag;
        return (await res.json()) as {
          version: number;
          settings: { disableShorts: boolean; educationalTollbooth: boolean; pausedAll?: boolean };
          children: any[];
          usage?: {
            date: string;
            totalWatchSeconds: number;
            totalWatchMins: number;
            paused?: boolean;
            pausedAll?: boolean;
            locked: boolean;
            reason: string | null;
          };
        };
      } catch (err) {
        console.error('[api] network error on /api/live-state:', err);
        return null;
      }
    },

    /** Fetch the parent's global settings (disableShorts, educationalTollbooth, pausedAll). */
    getSettings: () =>
      request<{ disableShorts: boolean; educationalTollbooth: boolean; pausedAll?: boolean }>('/api/settings'),

    /** Fetch all child profiles for the authenticated parent account. */
    getChildren: () => request<any[]>('/api/children'),

    /** Fetch videos for a specific child's feed. */
    getVideos: (childId: string) =>
      request<any[]>(`/api/videos?childId=${childId}`),

    /** Fetch a paginated slice of videos sorted newest-first by publishedAt. */
    getVideosPage: (childId: string, offset = 0, limit = 20) =>
      request<{ videos: any[]; hasMore: boolean; total: number }>(
        `/api/videos?childId=${childId}&offset=${offset}&limit=${limit}`
      ),

    /** Pull older videos directly from YouTube uploads playlists into Firestore. */
    loadMoreFromYouTube: (childId: string) =>
      request<{ added: number; hasMoreOlder: boolean }>('/api/videos/load-more', {
        method: 'POST',
        body: JSON.stringify({ childId }),
      }),

    /** Fetch watch history for a child. */
    getHistory: (childId: string) =>
      request<any[]>(`/api/history?childId=${childId}`),

    /** Log a video watch event to the backend. */
    logHistory: (childId: string, video: {
      videoId: string;
      title: string;
      channelTitle: string;
      thumbnail: string;
    }) =>
      request('/api/history', {
        method: 'POST',
        body: JSON.stringify({ childId, ...video }),
      }),

    /** Award stars to a child for completing a math problem. */
    awardStars: (childId: string, starsToAdd = 10) =>
      request('/api/videos/stars', {
        method: 'POST',
        body: JSON.stringify({ childId, starsToAdd }),
      }),

    /** Fetch server-authoritative daily screen-time usage & lock status. */
    getUsage: (childId: string, tzOffsetMins = new Date().getTimezoneOffset()) =>
      request<{
        date: string;
        totalWatchSeconds: number;
        totalWatchMins: number;
        paused?: boolean;
        locked: boolean;
        reason: string | null;
      }>(`/api/usage?childId=${childId}&tzOffsetMins=${tzOffsetMins}`),

    /** Request permission from the backend to start a viewing session. */
    startSession: (childId: string, tzOffsetMins = new Date().getTimezoneOffset()) =>
      request<{ allowed: boolean; locked: boolean; totalWatchSeconds: number }>(
        '/api/usage/session/start',
        {
          method: 'POST',
          body: JSON.stringify({ childId, tzOffsetMins }),
        }
      ),

    /** Send a watch-time heartbeat to the backend (atomic, server-capped). */
    sendHeartbeat: (
      childId: string,
      elapsedSeconds: number,
      tzOffsetMins = new Date().getTimezoneOffset()
    ) =>
      request<{
        totalWatchSeconds: number;
        totalWatchMins: number;
        paused?: boolean;
        locked: boolean;
        reason: string | null;
      }>('/api/usage/session/heartbeat', {
        method: 'POST',
        body: JSON.stringify({ childId, elapsedSeconds, tzOffsetMins }),
      }),

    /** Fetch curated playlists for a child. */
    getPlaylists: (childId: string) =>
      request<Array<{ id: string; name: string; description?: string; videoIds: string[] }>>(
        `/api/playlists?childId=${childId}`
      ),

    /** Submit a child request for more screen time (+15 min). */
    requestMoreTime: (childId: string, minutes = 15, note = '') =>
      request('/api/usage/request-more', {
        method: 'POST',
        body: JSON.stringify({ childId, minutes, ...(note ? { note } : {}) }),
      }),

    /** Customize a child's kid-friendly avatar and accent color theme. */
    updateProfile: (childId: string, data: { avatar?: string; accentColor?: string }) =>
      request(`/api/children/${childId}/profile`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),

    /** Authenticate the parent device (login). */
    login: (email: string, password: string) =>
      request<{ token: string; userId: string }>('/api/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      }),
  }), [request]);
}
