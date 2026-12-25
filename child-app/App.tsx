import { StatusBar } from 'expo-status-bar';
import {
  StyleSheet,
  Text,
  View,
  SafeAreaView,
  TouchableOpacity,
  Pressable,
  Image,
  Platform,
  ActivityIndicator,
  FlatList,
  TextInput,
  KeyboardAvoidingView,
  ScrollView,
  LayoutChangeEvent,
  ViewToken,
  BackHandler,
  AppState,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons, MaterialIcons } from '@expo/vector-icons';
import SafeVideoPlayer from './components/SafeVideoPlayer';
import MathTollbooth from './components/MathTollbooth';
import ProfileSelector from './components/ProfileSelector';
import {
  formatDuration,
  formatRelativeTime,
  isShortVideo,
  isChildLocked,
} from './utils/videoHelpers';
import { useState, useEffect, useRef, memo, useCallback, useMemo } from 'react';
import { useApi } from './hooks/useApi';

interface Video {
  videoId: string;
  title: string;
  channelTitle: string;
  thumbnails?: any;
  thumbnail?: string;
  publishedAt?: string;
  duration?: number;
  isShort?: boolean;
}

const getThumbnailUrl = (video: Video, size: 'small' | 'medium' | 'large' = 'medium') => {
  if (video.thumbnail) return video.thumbnail;
  if (video.thumbnails) {
    if (size === 'small') {
      return (
        video.thumbnails.medium?.url ||
        video.thumbnails.default?.url ||
        video.thumbnails.high?.url ||
        ''
      );
    }
    if (size === 'medium') {
      return (
        video.thumbnails.high?.url ||
        video.thumbnails.medium?.url ||
        video.thumbnails.default?.url ||
        ''
      );
    }
    return (
      video.thumbnails.maxres?.url ||
      video.thumbnails.high?.url ||
      video.thumbnails.medium?.url ||
      video.thumbnails.default?.url ||
      ''
    );
  }
  return 'https://via.placeholder.com/640x360.png?text=No+Thumbnail';
};

// Memoized Video Card (YouTube Home Feed)
const VideoCard = memo(({ video, onPress, dark = false }: { video: Video; onPress: () => void; dark?: boolean }) => {
  const durationLabel = formatDuration(video.duration);
  const textColor = dark ? '#FFFFFF' : '#0F0F0F';
  const subColor = dark ? '#AAAAAA' : '#606060';
  return (
    <TouchableOpacity style={styles.videoCard} onPress={onPress} activeOpacity={0.9}>
      <View style={[styles.thumbnailWrapper, dark && { backgroundColor: '#272727' }]}>
        <Image source={{ uri: getThumbnailUrl(video) }} style={styles.thumbnail} resizeMode="cover" />
        {durationLabel ? (
          <View style={styles.durationBadge}>
            <Text style={styles.durationText}>{durationLabel}</Text>
          </View>
        ) : null}
      </View>
      <View style={styles.videoDetailsContainer}>
        <Image
          source={{
            uri: `https://ui-avatars.com/api/?name=${encodeURIComponent(video.channelTitle)}&background=random&color=fff&rounded=true`,
          }}
          style={styles.channelAvatar}
        />
        <View style={styles.videoTextContainer}>
          <Text style={[styles.videoTitle, { color: textColor }]} numberOfLines={2}>
            {video.title}
          </Text>
          <Text style={[styles.videoSubtitle, { color: subColor }]} numberOfLines={1}>
            {video.channelTitle} • {formatRelativeTime(video.publishedAt)}
          </Text>
        </View>
        <View style={styles.menuDotsBtn}>
          <Ionicons name="ellipsis-vertical" size={18} color={subColor} />
        </View>
      </View>
    </TouchableOpacity>
  );
});
VideoCard.displayName = 'VideoCard';

// Compact horizontal card for "Up Next" in Watch mode
const UpNextCard = memo(({ video, onPress, dark = false }: { video: Video; onPress: () => void; dark?: boolean }) => {
  const durationLabel = formatDuration(video.duration);
  const textColor = dark ? '#FFFFFF' : '#0F0F0F';
  const subColor = dark ? '#AAAAAA' : '#606060';
  return (
    <TouchableOpacity style={styles.upNextCard} onPress={onPress} activeOpacity={0.85}>
      <View style={[styles.upNextThumbWrap, dark && { backgroundColor: '#272727' }]}>
        <Image source={{ uri: getThumbnailUrl(video, 'small') }} style={styles.upNextThumb} resizeMode="cover" />
        {durationLabel ? (
          <View style={styles.upNextDurationBadge}>
            <Text style={styles.durationText}>{durationLabel}</Text>
          </View>
        ) : null}
      </View>
      <View style={styles.upNextInfo}>
        <Text style={[styles.upNextTitle, { color: textColor }]} numberOfLines={2}>
          {video.title}
        </Text>
        <Text style={[styles.upNextMeta, { color: subColor }]} numberOfLines={1}>
          {video.channelTitle} • {formatRelativeTime(video.publishedAt)}
        </Text>
      </View>
    </TouchableOpacity>
  );
});
UpNextCard.displayName = 'UpNextCard';

type TabName = 'Home' | 'Shorts' | 'Subs' | 'You';

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [loginError, setLoginError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Settings & Gamification
  const [disableShorts, setDisableShorts] = useState(false);
  const [educationalTollbooth, setEducationalTollbooth] = useState(false);
  const [pausedAll, setPausedAll] = useState(false);
  const [videosWatchedCount, setVideosWatchedCount] = useState(0);
  const [showTollbooth, setShowTollbooth] = useState(false);

  // Child Profiles State
  const [children, setChildren] = useState<any[]>([]);
  const [selectedChild, setSelectedChild] = useState<any | null>(null);
  const [timeSpentToday, setTimeSpentToday] = useState(0);

  // Navigation & Player State
  const [activeVideo, setActiveVideo] = useState<Video | null>(null);
  const [showDescription, setShowDescription] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [subsChannelFilter, setSubsChannelFilter] = useState<string>('All');
  const [currentTab, setCurrentTab] = useState<TabName>('Home');
  const [playingShortId, setPlayingShortId] = useState<string | null>(null);
  const [darkMode, setDarkMode] = useState(false);
  const [currentShortIndex, setCurrentShortIndex] = useState(0);
  const [shortsMuted, setShortsMuted] = useState(false);

  // Search & Interactive Likes
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [likedIds, setLikedIds] = useState<Record<string, boolean>>({});
  const [savedIds, setSavedIds] = useState<Record<string, boolean>>({});

  // Data & Infinite Scroll Pagination
  const PAGE_SIZE = 20;
  const [videos, setVideos] = useState<Video[]>([]);
  const [categories, setCategories] = useState<string[]>(['All']);
  const [watchHistory, setWatchHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [hasMoreOlder, setHasMoreOlder] = useState(true);
  const nextOffsetRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const autoFillAttemptsRef = useRef(0);

  // Shorts viewport measurement for exact 1:1 paging
  const [shortsViewport, setShortsViewport] = useState({ width: 400, height: 640 });
  const shortsListRef = useRef<FlatList<Video>>(null);
  const loggedShortsRef = useRef<Set<string>>(new Set());
  const currentShortIndexRef = useRef(0);
  const wheelLockRef = useRef(false);
  useEffect(() => {
    currentShortIndexRef.current = currentShortIndex;
  }, [currentShortIndex]);

  // Override State
  const [overrideUnlocked, setOverrideUnlocked] = useState(false);
  const [showOverrideInput, setShowOverrideInput] = useState(false);
  const [overridePassword, setOverridePassword] = useState('');
  const [serverLocked, setServerLocked] = useState(false);
  const [lockReason, setLockReason] = useState<string | null>(null);
  const [watchRequestSent, setWatchRequestSent] = useState(false);
  const prevPauseStateRef = useRef(false);
  const pausedAllRef = useRef(false);
  const serverLockedRef = useRef(false);
  const overrideUnlockedRef = useRef(false);
  useEffect(() => {
    pausedAllRef.current = pausedAll;
  }, [pausedAll]);
  useEffect(() => {
    serverLockedRef.current = serverLocked;
  }, [serverLocked]);
  useEffect(() => {
    overrideUnlockedRef.current = overrideUnlocked;
  }, [overrideUnlocked]);
  const [playlists, setPlaylists] = useState<Array<{ id: string; name: string; videoIds: string[] }>>([]);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);

  const baseUrl = process.env.EXPO_PUBLIC_BACKEND_URL || 'https://kidtube-almy.onrender.com';

  // Only log out on explicit HTTP 401 (never on transient network/500 errors)
  const handleUnauthorized = useCallback(() => {
    Promise.all([
      AsyncStorage.removeItem('kidtube_token'),
      AsyncStorage.removeItem('kidtube_email'),
      AsyncStorage.removeItem('kidtube_cached_children'),
    ]).catch(() => {});
    setToken(null);
    setSelectedChild(null);
    setServerLocked(false);
  }, []);

  const api = useApi(handleUnauthorized);

  // Reset description drawer whenever switching videos
  useEffect(() => {
    setShowDescription(false);
  }, [activeVideo?.videoId]);

  // Android hardware Back button: navigate within the app instead of exiting or resetting session
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showOverrideInput) {
        setShowOverrideInput(false);
        return true;
      }
      if (activeVideo) {
        setActiveVideo(null);
        return true;
      }
      if (searchOpen) {
        setSearchOpen(false);
        setSearchQuery('');
        return true;
      }
      if (currentTab !== 'Home') {
        setCurrentTab('Home');
        setPlayingShortId(null);
        return true;
      }
      const isPausedNow = Boolean(pausedAll || lockReason === 'paused' || selectedChild?.paused);
      if (selectedChild && !isPausedNow) {
        setSelectedChild(null);
        setOverrideUnlocked(false);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [showOverrideInput, activeVideo, searchOpen, currentTab, selectedChild, pausedAll, lockReason]);

  // INITIAL LOAD (hydrate cached profiles immediately so session persists even offline)
  useEffect(() => {
    const checkTokenAndTheme = async () => {
      const [storedToken, storedEmail, storedTheme, cachedChildren] = await Promise.all([
        AsyncStorage.getItem('kidtube_token'),
        AsyncStorage.getItem('kidtube_email'),
        AsyncStorage.getItem('kidtube_theme'),
        AsyncStorage.getItem('kidtube_cached_children'),
      ]);
      if (storedToken) setToken(storedToken);
      if (storedEmail) setEmail(storedEmail);
      if (storedTheme === 'dark') setDarkMode(true);
      if (cachedChildren) {
        try {
          const parsed = JSON.parse(cachedChildren);
          if (Array.isArray(parsed)) setChildren(parsed);
        } catch {}
      }
    };
    checkTokenAndTheme();
  }, []);

  const toggleDarkMode = useCallback(() => {
    setDarkMode((prev) => {
      const next = !prev;
      AsyncStorage.setItem('kidtube_theme', next ? 'dark' : 'light').catch(() => {});
      return next;
    });
  }, []);

  // FETCH GLOBAL SETTINGS & CHILDREN
  useEffect(() => {
    if (!token) return;
    const fetchInitialData = async () => {
      const [settings, childrenData] = await Promise.all([
        api.getSettings(),
        api.getChildren(),
      ]);
      if (settings) {
        if (settings.disableShorts !== undefined) setDisableShorts(settings.disableShorts);
        if (settings.educationalTollbooth !== undefined) setEducationalTollbooth(settings.educationalTollbooth);
        if (settings.pausedAll !== undefined) setPausedAll(Boolean(settings.pausedAll));
      }
      if (childrenData) {
        setChildren(childrenData);
        AsyncStorage.setItem('kidtube_cached_children', JSON.stringify(childrenData)).catch(() => {});
      }
      // NOTE: Do NOT log out if childrenData is null (could be offline / 500 / quota error).
      // Explicit 401 responses are already handled by handleUnauthorized passed to useApi().
    };
    fetchInitialData();
  }, [token]);

  // FETCH CHILD-SPECIFIC DATA
  useEffect(() => {
    if (!token || !selectedChild) return;

    const fetchVideos = async () => {
      try {
        const cachedVids = await AsyncStorage.getItem(`kidtube_cached_videos_${selectedChild.id}`);
        if (cachedVids) {
          const parsedVids = JSON.parse(cachedVids);
          setVideos(parsedVids);
          const uniqueChannelTitles = Array.from(new Set(parsedVids.map((v: Video) => v.channelTitle))).filter(Boolean);
          setCategories(['All', ...uniqueChannelTitles] as string[]);
        }
      } catch (e) {}

      setLoading(true);
      setHasMore(true);
      setHasMoreOlder(true);
      nextOffsetRef.current = 0;
      autoFillAttemptsRef.current = 0;
      const [pageRes, hist] = await Promise.all([
        api.getVideosPage(selectedChild.id, 0, PAGE_SIZE),
        api.getHistory(selectedChild.id),
      ]);
      if (pageRes) {
        const pageVideos: Video[] = Array.isArray(pageRes)
          ? pageRes
          : Array.isArray(pageRes.videos)
          ? pageRes.videos
          : [];
        const more = Array.isArray(pageRes) ? false : Boolean(pageRes.hasMore);
        pageVideos.sort(
          (a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime()
        );
        setVideos(pageVideos);
        setHasMore(more);
        nextOffsetRef.current = pageVideos.length;
        AsyncStorage.setItem(`kidtube_cached_videos_${selectedChild.id}`, JSON.stringify(pageVideos));
        const uniqueChannelTitles = Array.from(new Set(pageVideos.map((v: any) => v.channelTitle))).filter(Boolean);
        setCategories(['All', ...uniqueChannelTitles] as string[]);
      }
      if (hist) {
        setWatchHistory(hist);
      }
      setLoading(false);
    };

    fetchVideos();

    const today = new Date().toISOString().split('T')[0];
    AsyncStorage.getItem(`timeSpent_${selectedChild.id}_${today}`).then((val) => {
      setTimeSpentToday(val ? parseInt(val, 10) : 0);
    });
    // Sync with server-authoritative usage (if available)
    setServerLocked(false);
    api.getUsage(selectedChild.id).then((usage) => {
      if (usage && typeof usage.totalWatchMins === 'number') {
        setTimeSpentToday((prev) => Math.max(prev, usage.totalWatchMins));
        setServerLocked(Boolean(usage.locked));
        setLockReason(usage.reason || null);
      }
    });
    api.getPlaylists(selectedChild.id).then((pls) => {
      if (pls) setPlaylists(pls);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, selectedChild?.id]);

  // LOAD NEXT PAGE ON SCROLL (ordered newest-first by publishedAt)
  // 1) Serves remaining cached videos from Firestore
  // 2) Once Firestore is exhausted, pulls older pages directly from YouTube via /api/videos/load-more
  const loadMoreVideos = useCallback(async () => {
    if (!token || !selectedChild || loadingMoreRef.current || loading) return;
    if (!hasMore && !hasMoreOlder) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const mergeNewVideos = (newVids: Video[]) => {
        if (newVids.length === 0) return;
        nextOffsetRef.current += newVids.length;
        setVideos((prev) => {
          const seen = new Set(prev.map((v) => v.videoId));
          const merged = [...prev, ...newVids.filter((v) => !seen.has(v.videoId))];
          merged.sort(
            (a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime()
          );
          const uniqueChannelTitles = Array.from(new Set(merged.map((v) => v.channelTitle))).filter(Boolean);
          setCategories(['All', ...uniqueChannelTitles]);
          return merged;
        });
      };

      if (hasMore) {
        const pageRes = await api.getVideosPage(selectedChild.id, nextOffsetRef.current, PAGE_SIZE);
        if (pageRes) {
          const newVids: Video[] = Array.isArray(pageRes)
            ? []
            : Array.isArray(pageRes.videos)
            ? pageRes.videos
            : [];
          const more = Array.isArray(pageRes) ? false : Boolean(pageRes.hasMore);
          mergeNewVideos(newVids);
          setHasMore(more && newVids.length > 0);
          if (more || newVids.length > 0) return;
        } else {
          setHasMore(false);
        }
      }

      // Firestore cache exhausted — fetch older videos directly from YouTube
      if (hasMoreOlder) {
        const olderRes = await api.loadMoreFromYouTube(selectedChild.id);
        if (olderRes) {
          setHasMoreOlder(Boolean(olderRes.hasMoreOlder));
          if (olderRes.added > 0) {
            const pageRes = await api.getVideosPage(selectedChild.id, nextOffsetRef.current, PAGE_SIZE);
            if (pageRes && !Array.isArray(pageRes)) {
              mergeNewVideos(pageRes.videos || []);
              setHasMore(Boolean(pageRes.hasMore));
            }
          }
        } else {
          setHasMoreOlder(false);
        }
      }
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [token, selectedChild, hasMore, hasMoreOlder, loading, api]);

  // Reliable scroll-bottom detector (fixes flaky FlatList onEndReached on React Native Web)
  const handleFeedScroll = useCallback(
    (e: any) => {
      const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
      if (layoutMeasurement.height + contentOffset.y >= contentSize.height - 600) {
        loadMoreVideos();
      }
    },
    [loadMoreVideos]
  );

  // If Shorts get disabled while on Shorts tab, return to Home
  useEffect(() => {
    if (disableShorts && currentTab === 'Shorts') {
      setCurrentTab('Home');
      setPlayingShortId(null);
    }
  }, [disableShorts, currentTab]);

  // REAL-TIME PUSH + SCALABLE SYNC:
  // - Web: native SSE (/api/live-state/stream) pushes Pause/Resume/Settings in <0.5s with 0 idle Firestore reads.
  // - Consolidated /api/live-state replaces 2 separate polls (settings + usage) with 1 cached ETag request.
  // - Heavier content sync (playlists + videos) only runs on feedChanged SSE events, tab focus, or every 60s.
  useEffect(() => {
    if (!token || !selectedChild) return;
    let cancelled = false;
    let lastContentSync = Date.now();

    const applyLiveState = (settings: any, usage: any) => {
      if (settings) {
        if (settings.disableShorts !== undefined) setDisableShorts(settings.disableShorts);
        if (settings.educationalTollbooth !== undefined) setEducationalTollbooth(settings.educationalTollbooth);
        if (settings.pausedAll !== undefined) setPausedAll(Boolean(settings.pausedAll));
      }
      const nextPausedAll = settings?.pausedAll !== undefined ? Boolean(settings.pausedAll) : pausedAllRef.current;
      const nextChildPaused = usage ? Boolean(usage.paused || usage.reason === 'paused') : Boolean(selectedChild.paused);
      const nextIsPaused = nextPausedAll || nextChildPaused;

      if (nextIsPaused !== prevPauseStateRef.current) {
        // Reset parent override on any pause/resume transition so Resume -> Pause always re-locks
        setOverrideUnlocked(false);
        prevPauseStateRef.current = nextIsPaused;
      }

      if (usage) {
        setServerLocked(Boolean(usage.locked));
        setLockReason(usage.reason || null);
        setSelectedChild((prev: any) => (prev && Boolean(prev.paused) !== nextChildPaused ? { ...prev, paused: nextChildPaused } : prev));
        setChildren((prev) =>
          prev.map((c) => (c.id === selectedChild.id && Boolean(c.paused) !== nextChildPaused ? { ...c, paused: nextChildPaused } : c))
        );
        if (typeof usage.totalWatchMins === 'number') {
          setTimeSpentToday(usage.totalWatchMins);
          timeSpentTodayRef.current = usage.totalWatchMins;
        }
        if (!usage.locked) setWatchRequestSent(false);
      }
    };

    const syncContent = async () => {
      lastContentSync = Date.now();
      const [pls, pageRes] = await Promise.all([
        api.getPlaylists(selectedChild.id),
        api.getVideosPage(selectedChild.id, 0, Math.max(PAGE_SIZE, nextOffsetRef.current || PAGE_SIZE)),
      ]);
      if (cancelled) return;
      if (pls) setPlaylists(pls);
      if (pageRes) {
        const freshVideos: Video[] = Array.isArray(pageRes)
          ? pageRes
          : Array.isArray(pageRes.videos)
          ? pageRes.videos
          : [];
        freshVideos.sort(
          (a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime()
        );
        setVideos((prev) => {
          if (
            prev.length === freshVideos.length &&
            prev.every((v, i) => v.videoId === freshVideos[i]?.videoId)
          ) {
            return prev;
          }
          const uniqueChannelTitles = Array.from(
            new Set(freshVideos.map((v) => v.channelTitle))
          ).filter(Boolean);
          setCategories(['All', ...uniqueChannelTitles]);
          AsyncStorage.setItem(
            `kidtube_cached_videos_${selectedChild.id}`,
            JSON.stringify(freshVideos)
          );
          return freshVideos;
        });
        if (!Array.isArray(pageRes) && nextOffsetRef.current <= freshVideos.length) {
          setHasMore(Boolean(pageRes.hasMore));
          nextOffsetRef.current = freshVideos.length;
        }
      }
    };

    const silentSync = async (forceContentSync = false) => {
      if (loadingMoreRef.current) return;
      if (Platform.OS === 'web' && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      try {
        const live = await api.getLiveState(selectedChild.id);
        if (cancelled) return;
        if (live && 'notModified' in live) {
          // 304 Not Modified — 0 Firestore reads & nothing changed!
        } else if (live) {
          applyLiveState(live.settings, live.usage);
        } else {
          // Graceful fallback if deployed backend lacks /api/live-state
          const [settings, usage] = await Promise.all([api.getSettings(), api.getUsage(selectedChild.id)]);
          if (cancelled) return;
          applyLiveState(settings, usage);
        }
        if (forceContentSync || Date.now() - lastContentSync >= 60000) {
          await syncContent();
        }
      } catch {}
    };

    // Connect SSE on Web for instant push (<0.5s pause/resume, 0 idle Firestore reads)
    let es: EventSource | null = null;
    if (Platform.OS === 'web' && typeof EventSource !== 'undefined') {
      es = new EventSource(`${baseUrl}/api/live-state/stream?token=${encodeURIComponent(token)}`);
      es.addEventListener('state', (evt: MessageEvent) => {
        try {
          const payload = JSON.parse(evt.data);
          silentSync(Boolean(payload?.feedChanged));
        } catch {
          silentSync(false);
        }
      });
      es.onerror = () => {
        // Fallback interval below keeps state in sync if SSE disconnects
      };
    }

    // Native RN (no EventSource) polls consolidated endpoint every 15s; Web with SSE uses 30s safety net
    const pollMs = es ? 30000 : 15000;
    const interval = setInterval(() => silentSync(false), pollMs);
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        silentSync(true);
      }
    };
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    const appStateSub =
      Platform.OS !== 'web'
        ? AppState.addEventListener('change', (nextState) => {
            if (nextState === 'active') silentSync(true);
          })
        : null;
    return () => {
      cancelled = true;
      if (es) es.close();
      clearInterval(interval);
      if (appStateSub) appStateSub.remove();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [token, selectedChild?.id, api, baseUrl]);

  // Also listen to SSE on "Who's Watching?" for instant Pause All (skip when tab is hidden)
  useEffect(() => {
    if (!token || selectedChild) return;
    let cancelled = false;
    const pollGlobal = async () => {
      if (Platform.OS === 'web' && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      try {
        const live = await api.getLiveState();
        if (live && 'notModified' in live) return;
        const settings = live?.settings || (await api.getSettings());
        if (cancelled || !settings) return;
        if (settings.pausedAll !== undefined) {
          const nextPausedAll = Boolean(settings.pausedAll);
          if (nextPausedAll !== prevPauseStateRef.current) {
            setOverrideUnlocked(false);
            prevPauseStateRef.current = nextPausedAll;
          }
          setPausedAll(nextPausedAll);
        }
        if (settings.disableShorts !== undefined) setDisableShorts(settings.disableShorts);
        if (settings.educationalTollbooth !== undefined) setEducationalTollbooth(settings.educationalTollbooth);
      } catch {}
    };

    let es: EventSource | null = null;
    if (Platform.OS === 'web' && typeof EventSource !== 'undefined') {
      es = new EventSource(`${baseUrl}/api/live-state/stream?token=${encodeURIComponent(token)}`);
      es.addEventListener('state', () => pollGlobal());
    }

    const interval = setInterval(pollGlobal, es ? 30000 : 15000);
    const appStateSub =
      Platform.OS !== 'web'
        ? AppState.addEventListener('change', (nextState) => {
            if (nextState === 'active') pollGlobal();
          })
        : null;
    return () => {
      cancelled = true;
      if (es) es.close();
      clearInterval(interval);
      if (appStateSub) appStateSub.remove();
    };
  }, [token, selectedChild, api, baseUrl]);

  // SCREEN TIME TRACKING LOOP
  const timeSpentTodayRef = useRef(timeSpentToday);
  useEffect(() => {
    timeSpentTodayRef.current = timeSpentToday;
  }, [timeSpentToday]);

  useEffect(() => {
    if (!selectedChild) return;
    const childId = selectedChild.id;
    const interval = setInterval(() => {
      // Do not burn screen-time while paused/locked (unless overridden) or when app is backgrounded
      if ((pausedAllRef.current || serverLockedRef.current) && !overrideUnlockedRef.current) return;
      if (Platform.OS !== 'web' && AppState.currentState !== 'active') return;
      const next = timeSpentTodayRef.current + 1;
      timeSpentTodayRef.current = next;
      setTimeSpentToday(next);
      const today = new Date().toISOString().split('T')[0];
      AsyncStorage.setItem(`timeSpent_${childId}_${today}`, String(next));
      // Send server-authoritative 60s heartbeat; fallback gracefully if offline
      api.sendHeartbeat(childId, 60).then((usage) => {
        if (usage && typeof usage.totalWatchMins === 'number') {
          setTimeSpentToday(usage.totalWatchMins);
          timeSpentTodayRef.current = usage.totalWatchMins;
          if (usage.locked) setServerLocked(true);
        }
      });
    }, 60000);
    return () => clearInterval(interval);
  }, [selectedChild?.id, api]);

  const isLocked = () => pausedAll || serverLocked || isChildLocked(selectedChild, timeSpentToday);

  const handleLogin = async () => {
    if (!email || !password) return;
    setIsLoggingIn(true);
    setLoginError('');
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const res = await fetch(`${baseUrl}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: normalizedEmail,
          password,
          ...(deviceName.trim() ? { deviceName: deviceName.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      await Promise.all([
        AsyncStorage.setItem('kidtube_token', data.token),
        AsyncStorage.setItem('kidtube_email', normalizedEmail),
      ]);
      setEmail(normalizedEmail);
      setToken(data.token);
    } catch (err: any) {
      setLoginError(err.message);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const logHistory = useCallback(
    async (video: Video) => {
      if (!selectedChild) return;
      const entry = {
        videoId: video.videoId,
        title: video.title,
        channelTitle: video.channelTitle,
        thumbnail: getThumbnailUrl(video),
        timestamp: new Date().toISOString(),
      };
      setWatchHistory((prev) => [entry, ...prev.filter((h) => h.videoId !== video.videoId)].slice(0, 50));
      await api.logHistory(selectedChild.id, {
        videoId: video.videoId,
        title: video.title,
        channelTitle: video.channelTitle,
        thumbnail: getThumbnailUrl(video),
      });
    },
    [selectedChild, api]
  );

  const trackWatchForTollbooth = useCallback(() => {
    if (educationalTollbooth) {
      setVideosWatchedCount((prev) => {
        const next = prev + 1;
        if (next >= 3) setShowTollbooth(true);
        return next;
      });
    }
  }, [educationalTollbooth]);

  const handleVideoSelect = useCallback(
    (video: Video) => {
      if (selectedChild) {
        api.startSession(selectedChild.id).then((session) => {
          if (session && session.locked) {
            setServerLocked(true);
            setActiveVideo(null);
          }
        });
      }
      setPlayingShortId(null);
      setCurrentTab('Home');
      setActiveVideo(video);
      logHistory(video);
      trackWatchForTollbooth();
    },
    [selectedChild, api, logHistory, trackWatchForTollbooth]
  );

  const handleTollboothSuccess = async () => {
    setShowTollbooth(false);
    setVideosWatchedCount(0);
    if (!selectedChild) return;
    const newStars = (selectedChild.stars || 0) + 10;
    setSelectedChild({ ...selectedChild, stars: newStars });
    await api.awardStars(selectedChild.id, 10);
  };

  const toggleLike = (videoId: string) => {
    setLikedIds((prev) => ({ ...prev, [videoId]: !prev[videoId] }));
  };

  const toggleSave = (videoId: string) => {
    setSavedIds((prev) => ({ ...prev, [videoId]: !prev[videoId] }));
  };

  const shortsVideos = useMemo(
    () => (disableShorts ? [] : videos.filter((v) => isShortVideo(v))),
    [disableShorts, videos]
  );
  const regularVideos = useMemo(() => videos.filter((v) => !isShortVideo(v)), [videos]);

  // Auto-fill Home feed if the initial page had mostly Shorts so scrolling always works
  useEffect(() => {
    if (
      !token ||
      !selectedChild ||
      loading ||
      loadingMore ||
      currentTab !== 'Home' ||
      activeVideo
    ) {
      return;
    }
    if (
      regularVideos.length < 10 &&
      (hasMore || hasMoreOlder) &&
      autoFillAttemptsRef.current < 3
    ) {
      autoFillAttemptsRef.current += 1;
      loadMoreVideos();
    }
  }, [
    token,
    selectedChild,
    loading,
    loadingMore,
    currentTab,
    activeVideo,
    regularVideos.length,
    hasMore,
    hasMoreOlder,
    loadMoreVideos,
  ]);

  const filteredHomeVideos = useMemo(() => {
    let list = selectedCategory === 'All' ? regularVideos : regularVideos.filter((v) => v.channelTitle === selectedCategory);
    if (selectedPlaylistId) {
      const pl = playlists.find((p) => p.id === selectedPlaylistId);
      if (pl) {
        const idSet = new Set(pl.videoIds);
        list = videos.filter((v) => idSet.has(v.videoId));
      }
    }
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter(
        (v) => v.title.toLowerCase().includes(q) || v.channelTitle.toLowerCase().includes(q)
      );
    }
    return list;
  }, [regularVideos, videos, selectedCategory, selectedPlaylistId, playlists, searchQuery]);

  const filteredSubsVideos = useMemo(() => {
    const pool = disableShorts ? regularVideos : videos;
    return subsChannelFilter === 'All' ? pool : pool.filter((v) => v.channelTitle === subsChannelFilter);
  }, [disableShorts, regularVideos, videos, subsChannelFilter]);

  const openShortAtIndex = useCallback(
    (index: number) => {
      if (shortsVideos.length === 0) return;
      const safeIndex = Math.max(0, Math.min(index, shortsVideos.length - 1));
      const target = shortsVideos[safeIndex];
      setActiveVideo(null);
      setCurrentTab('Shorts');
      setCurrentShortIndex(safeIndex);
      setPlayingShortId(target.videoId);
      if (!loggedShortsRef.current.has(target.videoId)) {
        loggedShortsRef.current.add(target.videoId);
        logHistory(target);
      }
      setTimeout(() => {
        shortsListRef.current?.scrollToIndex({ index: safeIndex, animated: false });
      }, 60);
    },
    [shortsVideos, logHistory]
  );

  const handleShortsTab = () => {
    setActiveVideo(null);
    setCurrentTab('Shorts');
    if (shortsVideos.length > 0) {
      const target = shortsVideos[currentShortIndex] || shortsVideos[0];
      setPlayingShortId(target.videoId);
      if (!loggedShortsRef.current.has(target.videoId)) {
        loggedShortsRef.current.add(target.videoId);
        logHistory(target);
      }
    }
  };

  const scrollToShort = useCallback(
    (targetIdx: number) => {
      if (shortsVideos.length === 0) return;
      const safeIdx = Math.max(0, Math.min(targetIdx, shortsVideos.length - 1));
      if (safeIdx === currentShortIndexRef.current && playingShortId === shortsVideos[safeIdx]?.videoId) return;
      currentShortIndexRef.current = safeIdx;
      setCurrentShortIndex(safeIdx);
      const target = shortsVideos[safeIdx];
      setPlayingShortId(target.videoId);
      shortsListRef.current?.scrollToIndex({ index: safeIdx, animated: true });
      if (!loggedShortsRef.current.has(target.videoId)) {
        loggedShortsRef.current.add(target.videoId);
        logHistory(target);
        trackWatchForTollbooth();
      }
    },
    [shortsVideos, playingShortId, logHistory, trackWatchForTollbooth]
  );

  // Keyboard (ArrowDown/ArrowUp) & mouse-wheel snapping on Web for real YouTube Shorts feel
  useEffect(() => {
    if (Platform.OS !== 'web' || currentTab !== 'Shorts' || shortsVideos.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        scrollToShort(currentShortIndexRef.current + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        scrollToShort(currentShortIndexRef.current - 1);
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < 25) return;
      e.preventDefault();
      if (wheelLockRef.current) return;
      wheelLockRef.current = true;
      scrollToShort(currentShortIndexRef.current + (e.deltaY > 0 ? 1 : -1));
      setTimeout(() => {
        wheelLockRef.current = false;
      }, 450);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', onWheel);
    };
  }, [currentTab, shortsVideos.length, scrollToShort]);

  const onShortsViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      if (viewableItems && viewableItems.length > 0) {
        const first = viewableItems[0];
        if (first.index !== null && first.index !== undefined && first.item) {
          const item = first.item as Video;
          currentShortIndexRef.current = first.index;
          setCurrentShortIndex(first.index);
          setPlayingShortId(item.videoId);
          if (!loggedShortsRef.current.has(item.videoId)) {
            loggedShortsRef.current.add(item.videoId);
            logHistory(item);
            trackWatchForTollbooth();
          }
        }
      }
    }
  ).current;

  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 60 }).current;

  const onShortsLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setShortsViewport({ width, height });
    }
  };

  const renderHomeItem = useCallback(
    ({ item }: { item: Video }) => (
      <VideoCard video={item} dark={darkMode} onPress={() => handleVideoSelect(item)} />
    ),
    [handleVideoSelect, darkMode]
  );

  const renderShortItem = useCallback(
    ({ item: video, index }: { item: Video; index: number }) => {
      const isPlaying = playingShortId === video.videoId;
      const isLiked = Boolean(likedIds[video.videoId]);
      return (
        <View
          style={[
            styles.shortCard,
            { width: shortsViewport.width, height: shortsViewport.height },
          ]}
        >
          <Image
            source={{ uri: getThumbnailUrl(video) }}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
            blurRadius={isPlaying ? 12 : 2}
          />
          <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.45)' }]} />

          {isPlaying ? (
            <View style={styles.shortPlayerWrapper}>
              <SafeVideoPlayer
                key={video.videoId}
                videoId={video.videoId}
                autoplay={true}
                vertical={true}
                mute={shortsMuted}
                containerWidth={shortsViewport.width}
                containerHeight={shortsViewport.height}
              />
            </View>
          ) : (
            <TouchableOpacity
              style={styles.shortPlayButton}
              onPress={() => scrollToShort(index)}
              activeOpacity={0.85}
            >
              <View style={styles.shortPlayIcon}>
                <Ionicons name="play" size={32} color="#FFFFFF" style={{ marginLeft: 4 }} />
              </View>
            </TouchableOpacity>
          )}

          {/* Right-side YouTube Shorts action rail */}
          <View style={styles.shortActionRail}>
            <TouchableOpacity style={styles.shortActionBtn} onPress={() => toggleLike(video.videoId)}>
              <Ionicons name={isLiked ? 'thumbs-up' : 'thumbs-up-outline'} size={28} color={isLiked ? '#FF0000' : '#FFFFFF'} />
              <Text style={styles.shortActionLabel}>{isLiked ? 'Liked' : 'Like'}</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.shortActionBtn} onPress={() => setShortsMuted((m) => !m)}>
              <Ionicons name={shortsMuted ? 'volume-mute' : 'volume-high'} size={26} color="#FFFFFF" />
              <Text style={styles.shortActionLabel}>{shortsMuted ? 'Muted' : 'Sound'}</Text>
            </TouchableOpacity>

            {index > 0 && (
              <TouchableOpacity style={styles.shortNavArrow} onPress={() => scrollToShort(index - 1)}>
                <Ionicons name="chevron-up" size={24} color="#FFFFFF" />
              </TouchableOpacity>
            )}
            {index < shortsVideos.length - 1 && (
              <TouchableOpacity style={styles.shortNavArrow} onPress={() => scrollToShort(index + 1)}>
                <Ionicons name="chevron-down" size={24} color="#FFFFFF" />
              </TouchableOpacity>
            )}
          </View>

          {/* Bottom-left metadata overlay */}
          <View style={styles.shortOverlay} pointerEvents="none">
            <View style={styles.shortChannelRow}>
              <Image
                source={{
                  uri: `https://ui-avatars.com/api/?name=${encodeURIComponent(video.channelTitle)}&background=random&color=fff&rounded=true&size=64`,
                }}
                style={styles.shortChannelAvatar}
              />
              <Text style={styles.shortSubtitle}>@{video.channelTitle.replace(/\s+/g, '')}</Text>
              <View style={styles.shortSubscribedPill}>
                <Text style={styles.shortSubscribedPillText}>Subscribed</Text>
              </View>
            </View>
            <Text style={styles.shortTitle} numberOfLines={2}>
              {video.title}
            </Text>
          </View>
        </View>
      );
    },
    [playingShortId, likedIds, shortsMuted, shortsViewport, shortsVideos.length, scrollToShort]
  );

  const handleLogout = async () => {
    await Promise.all([
      AsyncStorage.removeItem('kidtube_token'),
      AsyncStorage.removeItem('kidtube_email'),
      AsyncStorage.removeItem('kidtube_cached_children'),
    ]);
    setToken(null);
    setSelectedChild(null);
    setServerLocked(false);
  };

  if (!token) {
    return (
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.loginContainer}>
        <View style={styles.loginCard}>
          <View style={styles.logoContainer}>
            <View style={styles.youtubeIcon}>
              <Ionicons name="play" size={12} color="#FFFFFF" style={{ marginLeft: 1 }} />
            </View>
            <Text style={styles.headerTitle}>KidTube Login</Text>
          </View>
          <Text style={styles.loginSubtitle}>Parent authentication required</Text>
          {loginError ? <Text style={styles.errorText}>{loginError}</Text> : null}
          <TextInput
            style={styles.input}
            placeholder="Parent Email"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
          />
          <TextInput
            style={styles.input}
            placeholder="Device Password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
          />
          <TextInput
            style={styles.input}
            placeholder="Device Name (optional, e.g. iPad)"
            value={deviceName}
            onChangeText={setDeviceName}
          />
          <TouchableOpacity style={styles.loginBtn} onPress={handleLogin} disabled={isLoggingIn}>
            <Text style={styles.loginBtnText}>{isLoggingIn ? 'Logging in...' : 'Link Device'}</Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    );
  }

  const handleOverrideUnlock = async () => {
    if (!overridePassword) return;
    try {
      const targetEmail = (email || (await AsyncStorage.getItem('kidtube_email')) || '').trim().toLowerCase();
      if (!targetEmail) {
        alert('Please log in again to verify parent password.');
        return;
      }
      const res = await fetch(`${baseUrl}/api/usage/override-unlock`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          email: targetEmail,
          password: overridePassword,
          ...(selectedChild?.id ? { childId: selectedChild.id } : {}),
        }),
      });

      let ok = res.ok;
      let resumedAll = false;
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        resumedAll = Boolean(data?.resumedAll);
      } else if (res.status === 404) {
        // Fallback for older backend deployments without /api/usage/override-unlock
        const legacyRes = await fetch(`${baseUrl}/api/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: targetEmail, password: overridePassword }),
        });
        ok = legacyRes.ok;
      }

      if (ok) {
        prevPauseStateRef.current = false;
        if (resumedAll || !selectedChild) {
          setPausedAll(false);
          pausedAllRef.current = false;
        }
        if (selectedChild) {
          setSelectedChild((prev: any) => (prev ? { ...prev, paused: false } : prev));
          setChildren((prev) =>
            prev.map((c) => (c.id === selectedChild.id || resumedAll ? { ...c, paused: false } : c))
          );
        } else if (resumedAll) {
          setChildren((prev) => prev.map((c) => ({ ...c, paused: false })));
        }
        if (lockReason === 'paused') {
          setServerLocked(false);
          setLockReason(null);
        }
        setOverrideUnlocked(true);
        setShowOverrideInput(false);
        setOverridePassword('');
      } else {
        alert('Incorrect password');
      }
    } catch (e) {
      alert('Error verifying password');
    }
  };

  // GLOBAL PAUSE ("DINNER TIME!") LOCK SCREEN ON PROFILE SELECTOR
  if (!selectedChild && pausedAll && !overrideUnlocked) {
    return (
      <View style={styles.sleepContainer}>
        <Pressable
          delayLongPress={3000}
          onLongPress={() => setShowOverrideInput(true)}
          accessibilityLabel="Lock status icon"
        >
          <Ionicons name="restaurant" size={72} color="#F97316" style={{ marginBottom: 20 }} />
        </Pressable>
        <Text style={styles.sleepTitle}>Dinner Time!</Text>
        <Text style={styles.sleepSubtitle}>Your parent paused all profiles for a little break.</Text>
        {showOverrideInput && (
          <View style={{ width: '80%', maxWidth: 340, marginTop: 20 }}>
            <TextInput
              style={styles.input}
              placeholder="Parent Password"
              secureTextEntry
              autoFocus
              value={overridePassword}
              onChangeText={setOverridePassword}
            />
            <TouchableOpacity style={styles.loginBtn} onPress={handleOverrideUnlock}>
              <Text style={styles.loginBtnText}>Unlock</Text>
            </TouchableOpacity>
            <TouchableOpacity style={{ marginTop: 12 }} onPress={() => setShowOverrideInput(false)}>
              <Text style={{ textAlign: 'center', color: '#9CA3AF' }}>Cancel</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  }

  // ANIMATED PROFILE SELECTOR SCREEN (with Kid-Friendly Avatars & Color Themes)
  if (!selectedChild) {
    return (
      <ProfileSelector
        profiles={children}
        onSelect={(child) => setSelectedChild(child)}
        onCustomize={async (childId, update) => {
          await api.updateProfile(childId, update);
          setChildren((prev) => prev.map((c) => (c.id === childId ? { ...c, ...update } : c)));
        }}
        onLogout={handleLogout}
      />
    );
  }

  // SLEEP / PAUSED ("DINNER TIME!") LOCK SCREEN
  if (isLocked() && !overrideUnlocked) {
    const isPausedByParent = pausedAll || lockReason === 'paused' || Boolean(selectedChild.paused);
    return (
      <View style={styles.sleepContainer}>
        <Pressable
          delayLongPress={3000}
          onLongPress={() => setShowOverrideInput(true)}
          accessibilityLabel="Lock status icon"
        >
          <Ionicons
            name={isPausedByParent ? 'restaurant' : 'moon'}
            size={72}
            color={isPausedByParent ? '#F97316' : '#FBBF24'}
            style={{ marginBottom: 20 }}
          />
        </Pressable>
        <Text style={styles.sleepTitle}>
          {isPausedByParent ? 'Dinner Time!' : 'Time to Rest!'}
        </Text>
        <Text style={styles.sleepSubtitle}>
          {isPausedByParent
            ? 'Your parent paused this device for a little break.'
            : "You've reached your screen time limit or it's past bedtime."}
        </Text>

        {!isPausedByParent && !showOverrideInput && (
          <TouchableOpacity
            style={[
              styles.switchProfileBtn,
              {
                backgroundColor: watchRequestSent ? '#10B981' : selectedChild.accentColor || '#3B82F6',
                marginBottom: 14,
              },
            ]}
            disabled={watchRequestSent}
            onPress={async () => {
              await api.requestMoreTime(selectedChild.id, 15, 'Finished limit, asking for +15 min');
              setWatchRequestSent(true);
            }}
          >
            <Text style={styles.switchProfileText}>
              {watchRequestSent ? 'Request Sent! Waiting for Parent' : 'Ask Parent for +15 min'}
            </Text>
          </TouchableOpacity>
        )}

        {showOverrideInput ? (
          <View style={{ width: '80%', maxWidth: 340, marginTop: 20 }}>
            <TextInput
              style={styles.input}
              placeholder="Parent Password"
              secureTextEntry
              autoFocus
              value={overridePassword}
              onChangeText={setOverridePassword}
            />
            <TouchableOpacity style={styles.loginBtn} onPress={handleOverrideUnlock}>
              <Text style={styles.loginBtnText}>Unlock</Text>
            </TouchableOpacity>
            <TouchableOpacity style={{ marginTop: 12 }} onPress={() => setShowOverrideInput(false)}>
              <Text style={{ textAlign: 'center', color: '#9CA3AF' }}>Cancel</Text>
            </TouchableOpacity>
          </View>
        ) : (
          !isPausedByParent && (
            <TouchableOpacity
              style={styles.switchProfileBtn}
              onPress={() => {
                setSelectedChild(null);
                setOverrideUnlocked(false);
              }}
            >
              <Text style={styles.switchProfileText}>Switch Profile</Text>
            </TouchableOpacity>
          )
        )}
      </View>
    );
  }

  // Theme Palette (YouTube Light / YouTube Dark)
  const theme = darkMode
    ? {
        bg: '#0F0F0F',
        surface: '#272727',
        border: '#272727',
        text: '#FFFFFF',
        subText: '#AAAAAA',
        pillBg: '#272727',
        pillActiveBg: '#FFFFFF',
        pillActiveText: '#0F0F0F',
        divider: '#272727',
      }
    : {
        bg: '#FFFFFF',
        surface: '#F9FAFB',
        border: '#E5E5E5',
        text: '#0F0F0F',
        subText: '#606060',
        pillBg: '#F2F2F2',
        pillActiveBg: '#0F0F0F',
        pillActiveText: '#FFFFFF',
        divider: '#F2F2F2',
      };

  const YouTubeHeader = (
    <View style={[styles.headerSection, { backgroundColor: theme.bg, borderBottomColor: theme.border }]}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.logoContainer}
          onPress={() => {
            setCurrentTab('Home');
            setSelectedCategory('All');
            setSearchQuery('');
            setSearchOpen(false);
            setActiveVideo(null);
            setPlayingShortId(null);
          }}
        >
          <View style={styles.youtubeIcon}>
            <Ionicons name="play" size={12} color="#FFFFFF" style={{ marginLeft: 1 }} />
          </View>
          <Text style={[styles.headerTitle, { color: theme.text }]}>YouTube</Text>
        </TouchableOpacity>

        <View style={styles.headerIcons}>
          <TouchableOpacity onPress={toggleDarkMode} style={styles.headerIconBtn} accessibilityLabel="Toggle dark theme">
            <Ionicons name={darkMode ? 'sunny-outline' : 'moon-outline'} size={21} color={theme.text} />
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => {
              setSearchOpen((prev) => !prev);
              if (searchOpen) setSearchQuery('');
            }}
            style={styles.headerIconBtn}
          >
            <Ionicons name={searchOpen ? 'close' : 'search'} size={22} color={theme.text} />
          </TouchableOpacity>

          <TouchableOpacity onPress={() => setSelectedChild(null)} style={[styles.avatarBtn, { backgroundColor: selectedChild.accentColor || '#FF0000' }]}>
            <Text style={styles.avatarInitial}>
              {selectedChild.avatar || (selectedChild.name || 'K').charAt(0).toUpperCase()}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {searchOpen && (
        <View style={[styles.searchBarRow, { backgroundColor: theme.pillBg }]}>
          <Ionicons name="search" size={18} color={theme.subText} style={{ marginRight: 8 }} />
          <TextInput
            style={[styles.searchInput, { color: theme.text }]}
            placeholder="Search YouTube"
            placeholderTextColor={theme.subText}
            value={searchQuery}
            onChangeText={(text) => {
              setSearchQuery(text);
              if (text.trim()) {
                setActiveVideo(null);
                setCurrentTab('Home');
              }
            }}
            autoFocus
          />
          {searchQuery ? (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Ionicons name="close-circle" size={18} color={theme.subText} />
            </TouchableOpacity>
          ) : null}
        </View>
      )}
    </View>
  );

  const ListHeader = () => (
    <View>
      {/* Category Chips */}
      <View style={[styles.categoriesWrapper, { backgroundColor: theme.bg, borderBottomColor: theme.border }]}>
        <FlatList
          horizontal
          showsHorizontalScrollIndicator={false}
          data={categories}
          keyExtractor={(item) => item}
          renderItem={({ item }) => (
            <TouchableOpacity
              style={[
                styles.categoryPill,
                { backgroundColor: theme.pillBg },
                selectedCategory === item && { backgroundColor: theme.pillActiveBg },
              ]}
              onPress={() => setSelectedCategory(item)}
            >
              <Text
                style={[
                  styles.categoryText,
                  { color: theme.text },
                  selectedCategory === item && { color: theme.pillActiveText },
                ]}
              >
                {item}
              </Text>
            </TouchableOpacity>
          )}
          contentContainerStyle={styles.categoriesContainer}
        />
      </View>

      {/* Curated Playlists Strip */}
      {playlists.length > 0 && !searchQuery.trim() && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8, gap: 8 }}
          style={{ backgroundColor: theme.bg, borderBottomWidth: 1, borderBottomColor: theme.border }}
        >
          {playlists.map((pl) => {
            const active = selectedPlaylistId === pl.id;
            return (
              <TouchableOpacity
                key={pl.id}
                onPress={() => setSelectedPlaylistId(active ? null : pl.id)}
                style={[
                  styles.categoryPill,
                  {
                    backgroundColor: active ? selectedChild.accentColor || '#FF0000' : theme.pillBg,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                  },
                ]}
              >
                <Ionicons name="list" size={14} color={active ? '#FFFFFF' : theme.text} />
                <Text style={[styles.categoryText, { color: active ? '#FFFFFF' : theme.text }]}>
                  {pl.name}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}

      {/* Real YouTube Shorts Shelf inside Home Feed */}
      {!disableShorts && shortsVideos.length > 0 && selectedCategory === 'All' && !searchQuery.trim() && (
        <View style={[styles.shortsShelfSection, { backgroundColor: theme.bg, borderBottomColor: theme.divider }]}>
          <View style={styles.shortsShelfHeader}>
            <View style={styles.shortsShelfBadge}>
              <Ionicons name="flash" size={16} color="#FFFFFF" />
            </View>
            <Text style={[styles.shortsShelfTitle, { color: theme.text }]}>Shorts</Text>
          </View>
          <FlatList
            horizontal
            showsHorizontalScrollIndicator={false}
            data={shortsVideos.slice(0, 12)}
            keyExtractor={(item) => `shelf-${item.videoId}`}
            contentContainerStyle={styles.shortsShelfList}
            renderItem={({ item, index }) => (
              <TouchableOpacity
                style={styles.shortsShelfCard}
                onPress={() => openShortAtIndex(index)}
                activeOpacity={0.9}
              >
                <Image
                  source={{ uri: getThumbnailUrl(item, 'small') }}
                  style={styles.shortsShelfThumb}
                  resizeMode="cover"
                />
                <View style={styles.shortsShelfGradient} />
                <Text style={styles.shortsShelfCardTitle} numberOfLines={2}>
                  {item.title}
                </Text>
              </TouchableOpacity>
            )}
          />
        </View>
      )}
    </View>
  );

  const renderWatchView = () => {
    if (!activeVideo) return null;
    const isLiked = Boolean(likedIds[activeVideo.videoId]);
    const isSaved = Boolean(savedIds[activeVideo.videoId]);
    const upNextVideos = regularVideos
      .filter((v) => v.videoId !== activeVideo.videoId)
      .slice(0, 20);

    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        {YouTubeHeader}
        <View style={styles.playerSectionPinned}>
          <SafeVideoPlayer key={activeVideo.videoId} videoId={activeVideo.videoId} />
        </View>

        <ScrollView showsVerticalScrollIndicator={false} style={{ flex: 1 }}>
          <View style={[styles.watchDetails, { borderBottomColor: theme.border }]}>
            <TouchableOpacity
              style={styles.watchTitleRow}
              onPress={() => setShowDescription((prev) => !prev)}
              activeOpacity={0.75}
              accessibilityLabel="Toggle video description"
            >
              <Text style={[styles.watchTitle, { color: theme.text }]}>{activeVideo.title}</Text>
              <View style={styles.watchCloseBtn}>
                <Ionicons
                  name={showDescription ? 'chevron-up' : 'chevron-down'}
                  size={22}
                  color={theme.text}
                />
              </View>
            </TouchableOpacity>

            <Text style={[styles.watchMeta, { color: theme.subText }]}>
              {formatRelativeTime(activeVideo.publishedAt)}
            </Text>

            {showDescription && (
              <View
                style={{
                  marginTop: 8,
                  marginBottom: 10,
                  padding: 12,
                  borderRadius: 10,
                  backgroundColor: theme.pillBg,
                }}
              >
                <Text style={{ color: theme.text, fontWeight: '600', fontSize: 13, marginBottom: 4 }}>
                  {activeVideo.channelTitle}
                </Text>
                <Text style={{ color: theme.subText, fontSize: 12, lineHeight: 18 }}>
                  {(activeVideo as any).description ||
                    `Approved safe video from ${activeVideo.channelTitle}. Published ${formatRelativeTime(activeVideo.publishedAt)}.`}
                </Text>
              </View>
            )}

            <View style={styles.watchChannelRow}>
              <Image
                source={{
                  uri: `https://ui-avatars.com/api/?name=${encodeURIComponent(activeVideo.channelTitle)}&background=random&color=fff&rounded=true`,
                }}
                style={styles.watchChannelAvatar}
              />
              <View style={{ flex: 1 }}>
                <Text style={[styles.watchChannelName, { color: theme.text }]}>{activeVideo.channelTitle}</Text>
              </View>
              <View style={[styles.subscribedChannelBadge, { backgroundColor: theme.pillBg }]}>
                <Ionicons name="notifications-outline" size={14} color={theme.text} />
                <Text style={[styles.subscribedChannelText, { color: theme.text }]}>Subscribed</Text>
                <Ionicons name="chevron-down" size={14} color={theme.text} />
              </View>
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.watchActionsRow}>
              <TouchableOpacity
                style={[
                  styles.watchActionPill,
                  { backgroundColor: theme.pillBg },
                  isLiked && { backgroundColor: theme.pillActiveBg },
                ]}
                onPress={() => toggleLike(activeVideo.videoId)}
              >
                <Ionicons
                  name={isLiked ? 'thumbs-up' : 'thumbs-up-outline'}
                  size={16}
                  color={isLiked ? theme.pillActiveText : theme.text}
                />
                <Text style={[styles.watchActionText, { color: isLiked ? theme.pillActiveText : theme.text }]}>
                  {isLiked ? 'Liked' : 'Like'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.watchActionPill, { backgroundColor: theme.pillBg }]}
                onPress={() => setActiveVideo(null)}
              >
                <Ionicons name="arrow-back" size={16} color={theme.text} />
                <Text style={[styles.watchActionText, { color: theme.text }]}>Back</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.watchActionPill,
                  { backgroundColor: theme.pillBg },
                  isSaved && { backgroundColor: theme.pillActiveBg },
                ]}
                onPress={() => toggleSave(activeVideo.videoId)}
              >
                <Ionicons
                  name={isSaved ? 'bookmark' : 'bookmark-outline'}
                  size={16}
                  color={isSaved ? theme.pillActiveText : theme.text}
                />
                <Text style={[styles.watchActionText, { color: isSaved ? theme.pillActiveText : theme.text }]}>
                  {isSaved ? 'Saved' : 'Save'}
                </Text>
              </TouchableOpacity>

            </ScrollView>
          </View>

          <View style={styles.upNextSection}>
            <Text style={[styles.upNextHeader, { color: theme.text }]}>Up Next</Text>
            {upNextVideos.map((v) => (
              <UpNextCard key={v.videoId} video={v} dark={darkMode} onPress={() => handleVideoSelect(v)} />
            ))}
          </View>
        </ScrollView>
      </View>
    );
  };

  const renderShortsTab = () => {
    if (shortsVideos.length === 0) {
      return (
        <View style={styles.shortsContainer}>
          <View style={styles.shortsHeader}>
            <View style={styles.shortsLogoPill}>
              <Ionicons name="flash" size={16} color="#FFFFFF" />
            </View>
            <Text style={styles.shortsHeaderTitle}>Shorts</Text>
          </View>
          <View style={styles.shortsEmptyContainer}>
            <Ionicons name="flash-outline" size={56} color="#717171" style={{ marginBottom: 16 }} />
            <Text style={styles.shortsEmptyTitle}>No Shorts yet</Text>
            <Text style={styles.shortsEmptySubtitle}>
              No Shorts available right now.
            </Text>
          </View>
        </View>
      );
    }

    return (
      <View style={styles.shortsContainer}>
        <View style={styles.shortsHeaderOverlay} pointerEvents="box-none">
          <Text style={styles.shortsHeaderTitle}>Shorts</Text>
        </View>

        <View style={{ flex: 1 }} onLayout={onShortsLayout}>
          <FlatList
            ref={shortsListRef}
            data={shortsVideos}
            extraData={{ playingShortId, likedIds, shortsMuted }}
            keyExtractor={(item) => item.videoId}
            renderItem={renderShortItem}
            pagingEnabled
            showsVerticalScrollIndicator={false}
            decelerationRate="fast"
            snapToInterval={shortsViewport.height}
            snapToAlignment="start"
            getItemLayout={(_, index) => ({
              length: shortsViewport.height,
              offset: shortsViewport.height * index,
              index,
            })}
            onViewableItemsChanged={onShortsViewableItemsChanged}
            viewabilityConfig={viewabilityConfig}
            windowSize={3}
            initialNumToRender={2}
          />
        </View>
      </View>
    );
  };

  const renderSubsTab = () => {
    const channelNames = categories.filter((c) => c !== 'All');
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        {YouTubeHeader}
        <View style={[styles.subsChannelsBar, { backgroundColor: theme.bg, borderBottomColor: theme.border }]}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12, gap: 16 }}>
            <TouchableOpacity
              style={styles.subsAvatarItem}
              onPress={() => setSubsChannelFilter('All')}
            >
              <View style={[styles.subsAllCircle, { backgroundColor: theme.pillBg }, subsChannelFilter === 'All' && styles.subsAvatarRing]}>
                <Ionicons name="albums" size={24} color={subsChannelFilter === 'All' ? '#FF0000' : theme.text} />
              </View>
              <Text style={[styles.subsAvatarLabel, { color: theme.subText }]} numberOfLines={1}>
                All
              </Text>
            </TouchableOpacity>

            {channelNames.map((name) => {
              const active = subsChannelFilter === name;
              return (
                <TouchableOpacity
                  key={name}
                  style={styles.subsAvatarItem}
                  onPress={() => setSubsChannelFilter(name)}
                >
                  <Image
                    source={{
                      uri: `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=random&color=fff&rounded=true`,
                    }}
                    style={[styles.subsAvatarImg, active && styles.subsAvatarRing]}
                  />
                  <Text style={[styles.subsAvatarLabel, active && { fontWeight: '700', color: '#0F0F0F' }]} numberOfLines={1}>
                    {name}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>

          <FlatList
            data={filteredSubsVideos}
            keyExtractor={(item) => `sub-${item.videoId}`}
            showsVerticalScrollIndicator={false}
            renderItem={renderHomeItem}
            initialNumToRender={5}
            maxToRenderPerBatch={5}
            windowSize={5}
            removeClippedSubviews={Platform.OS !== 'web'}
            onScroll={handleFeedScroll}
            scrollEventThrottle={200}
            onEndReached={loadMoreVideos}
            onEndReachedThreshold={0.5}
            ListFooterComponent={
              loadingMore ? (
                <ActivityIndicator size="small" color="#FF0000" style={{ paddingVertical: 20 }} />
              ) : hasMore || hasMoreOlder ? (
                <TouchableOpacity onPress={loadMoreVideos} style={styles.loadMoreBtn}>
                  <Text style={styles.loadMoreText}>Load more videos</Text>
                </TouchableOpacity>
              ) : null
            }
            ListEmptyComponent={
              <Text style={styles.emptyText}>No subscriptions yet.</Text>
            }
        />
      </View>
    );
  };

  const renderYouTab = () => {
    const limit = selectedChild.dailyLimitMins || 0;
    const progressPct = limit > 0 ? Math.min(100, Math.round((timeSpentToday / limit) * 100)) : 0;

    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        {YouTubeHeader}
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 16 }}>
          {/* Profile Banner */}
          <View style={[styles.youProfileCard, { backgroundColor: theme.surface }]}>
            <View style={styles.youAvatarLarge}>
              <Text style={styles.youAvatarInitial}>
                {(selectedChild.name || 'K').charAt(0).toUpperCase()}
              </Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.youName, { color: theme.text }]}>{selectedChild.name}</Text>
              <Text style={[styles.youSub, { color: theme.subText }]}>⭐ {selectedChild.stars || 0} Stars earned</Text>
            </View>
            <TouchableOpacity
              style={[styles.youSwitchBtn, { backgroundColor: theme.pillBg }]}
              onPress={() => {
                setSelectedChild(null);
                setActiveVideo(null);
                setCurrentTab('Home');
              }}
            >
              <Ionicons name="people-outline" size={16} color={theme.text} />
              <Text style={[styles.youSwitchText, { color: theme.text }]}>Switch</Text>
            </TouchableOpacity>
          </View>

          {/* Appearance Toggle */}
          <TouchableOpacity
            style={[styles.screenTimeCard, { backgroundColor: theme.surface, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }]}
            onPress={toggleDarkMode}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Ionicons name={darkMode ? 'moon' : 'sunny-outline'} size={20} color={theme.text} />
              <Text style={[styles.screenTimeTitle, { flex: 0, color: theme.text }]}>Appearance</Text>
            </View>
            <Text style={{ fontSize: 13, fontWeight: '600', color: theme.subText }}>
              {darkMode ? 'Dark theme' : 'Light theme'}
            </Text>
          </TouchableOpacity>

          {/* Screen Time Card */}
          <View style={[styles.screenTimeCard, { backgroundColor: theme.surface }]}>
            <View style={styles.screenTimeHeader}>
              <Ionicons name="time-outline" size={20} color={theme.text} />
              <Text style={[styles.screenTimeTitle, { color: theme.text }]}>Today's Screen Time</Text>
              <Text style={[styles.screenTimeValue, { color: theme.text }]}>
                {limit > 0 ? `${timeSpentToday}m / ${limit}m` : `${timeSpentToday}m (Unlimited)`}
              </Text>
            </View>
            {limit > 0 && (
              <View style={[styles.progressTrack, darkMode && { backgroundColor: '#3F3F3F' }]}>
                <View style={[styles.progressFill, { width: `${progressPct}%` }]} />
              </View>
            )}
            {selectedChild.bedtime ? (
              <Text style={[styles.bedtimeNote, { color: theme.subText }]}>Bedtime lock at {selectedChild.bedtime}</Text>
            ) : null}
          </View>

          {/* History Section */}
          <Text style={[styles.youSectionTitle, { color: theme.text }]}>Watch History</Text>
          {watchHistory.length === 0 ? (
            <Text style={[styles.emptyHistoryText, { color: theme.subText }]}>Videos you watch will show up here.</Text>
          ) : (
            watchHistory.slice(0, 20).map((item, idx) => (
              <UpNextCard
                key={`hist-${item.videoId}-${idx}`}
                dark={darkMode}
                video={{
                  videoId: item.videoId,
                  title: item.title,
                  channelTitle: item.channelTitle,
                  thumbnail: item.thumbnail,
                  publishedAt: item.timestamp,
                }}
                onPress={() =>
                  handleVideoSelect({
                    videoId: item.videoId,
                    title: item.title,
                    channelTitle: item.channelTitle,
                    thumbnail: item.thumbnail,
                    publishedAt: item.timestamp,
                  })
                }
              />
            ))
          )}
        </ScrollView>
      </View>
    );
  };

  const isDarkTab = darkMode || currentTab === 'Shorts';

  return (
    <SafeAreaView style={[styles.container, isDarkTab && { backgroundColor: '#0F0F0F' }]}>
      <StatusBar style={isDarkTab ? 'light' : 'dark'} />

      {currentTab === 'Home' &&
        (activeVideo ? (
          renderWatchView()
        ) : (
          <View style={{ flex: 1 }}>
            {YouTubeHeader}
            <FlatList
              data={filteredHomeVideos}
              keyExtractor={(item) => item.videoId}
              ListHeaderComponent={ListHeader()}
              showsVerticalScrollIndicator={false}
              renderItem={renderHomeItem}
              initialNumToRender={5}
              maxToRenderPerBatch={5}
              windowSize={5}
              removeClippedSubviews={Platform.OS !== 'web'}
              onScroll={handleFeedScroll}
              scrollEventThrottle={200}
              onEndReached={loadMoreVideos}
              onEndReachedThreshold={0.5}
              ListFooterComponent={
                loadingMore ? (
                  <ActivityIndicator size="small" color="#FF0000" style={{ paddingVertical: 20 }} />
                ) : hasMore || hasMoreOlder ? (
                  <TouchableOpacity onPress={loadMoreVideos} style={styles.loadMoreBtn}>
                    <Text style={styles.loadMoreText}>Load more videos</Text>
                  </TouchableOpacity>
                ) : null
              }
              ListEmptyComponent={
                loading ? (
                  <ActivityIndicator size="large" color="#FF0000" style={{ marginTop: 40 }} />
                ) : (
                  <Text style={styles.emptyText}>
                    {searchQuery.trim()
                      ? 'No matching videos found.'
                      : 'No videos available right now.'}
                  </Text>
                )
              }
            />
          </View>
        ))}

      {currentTab === 'Shorts' && renderShortsTab()}
      {currentTab === 'Subs' && renderSubsTab()}
      {currentTab === 'You' && renderYouTab()}

      {/* Real YouTube Bottom Navigation */}
      <View style={[styles.bottomNav, isDarkTab && styles.bottomNavDark]}>
        <TouchableOpacity
          style={styles.navItem}
          onPress={() => {
            setCurrentTab('Home');
            setPlayingShortId(null);
          }}
        >
          <Ionicons
            name={currentTab === 'Home' ? 'home' : 'home-outline'}
            size={22}
            color={isDarkTab ? '#FFFFFF' : '#0F0F0F'}
          />
          <Text style={[styles.navLabel, isDarkTab && { color: '#FFFFFF' }]}>Home</Text>
        </TouchableOpacity>

        {!disableShorts && (
          <TouchableOpacity style={styles.navItem} onPress={handleShortsTab}>
            <Ionicons
              name={currentTab === 'Shorts' ? 'flash' : 'flash-outline'}
              size={22}
              color={isDarkTab ? '#FFFFFF' : '#0F0F0F'}
            />
            <Text style={[styles.navLabel, isDarkTab && { color: '#FFFFFF' }]}>Shorts</Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={styles.navItem}
          onPress={() => {
            setActiveVideo(null);
            setPlayingShortId(null);
            setCurrentTab('Subs');
          }}
        >
          <MaterialIcons
            name="subscriptions"
            size={22}
            color={
              currentTab === 'Subs'
                ? '#0F0F0F'
                : isDarkTab
                ? '#AAAAAA'
                : '#606060'
            }
          />
          <Text style={[styles.navLabel, isDarkTab && { color: '#FFFFFF' }]}>Subscriptions</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.navItem}
          onPress={() => {
            setActiveVideo(null);
            setPlayingShortId(null);
            setCurrentTab('You');
          }}
        >
          <Ionicons
            name={currentTab === 'You' ? 'person-circle' : 'person-circle-outline'}
            size={24}
            color={isDarkTab ? '#FFFFFF' : '#0F0F0F'}
          />
          <Text style={[styles.navLabel, isDarkTab && { color: '#FFFFFF' }]}>You</Text>
        </TouchableOpacity>
      </View>

      {showTollbooth && <MathTollbooth onSuccess={handleTollboothSuccess} />}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFFFFF', paddingTop: Platform.OS === 'android' ? 30 : 0 },
  loginContainer: { flex: 1, backgroundColor: '#F9FAFB', justifyContent: 'center', alignItems: 'center', padding: 20 },
  loginCard: {
    backgroundColor: '#FFF',
    padding: 30,
    borderRadius: 16,
    width: '100%',
    maxWidth: 400,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 5,
  },
  loginSubtitle: { textAlign: 'center', color: '#6B7280', marginBottom: 24, marginTop: 8 },
  errorText: { color: '#DC2626', backgroundColor: '#FEF2F2', padding: 10, borderRadius: 8, marginBottom: 16, textAlign: 'center' },
  input: { backgroundColor: '#F3F4F6', borderRadius: 8, padding: 14, marginBottom: 16, fontSize: 16 },
  loginBtn: { backgroundColor: '#FF0000', padding: 14, borderRadius: 8, alignItems: 'center', marginTop: 8 },
  loginBtnText: { color: '#FFF', fontWeight: 'bold', fontSize: 16 },

  // Profile Selector
  profileContainer: { flex: 1, backgroundColor: '#0F0F0F', paddingTop: Platform.OS === 'android' ? 40 : 20 },
  profileHeader: { flexDirection: 'row', justifyContent: 'space-between', padding: 20, alignItems: 'center' },
  profileTitle: { fontSize: 24, fontWeight: '700', color: '#FFF' },
  logoutText: { color: '#AAAAAA', fontSize: 16 },
  profilesGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 20, marginTop: 40 },
  profileCard: { alignItems: 'center', margin: 10 },
  profileAvatar: { width: 100, height: 100, borderRadius: 16, backgroundColor: '#272727', justifyContent: 'center', alignItems: 'center', marginBottom: 12 },
  profileName: { color: '#FFF', fontSize: 16, fontWeight: '500' },
  emptyTextLight: { padding: 40, textAlign: 'center', color: '#AAAAAA' },

  // Sleep Mode
  sleepContainer: { flex: 1, backgroundColor: '#111827', justifyContent: 'center', alignItems: 'center', padding: 20 },
  sleepTitle: { fontSize: 32, fontWeight: 'bold', color: '#F3F4F6', marginBottom: 10 },
  sleepSubtitle: { fontSize: 16, color: '#9CA3AF', textAlign: 'center', marginBottom: 40, paddingHorizontal: 20 },
  switchProfileBtn: { backgroundColor: '#374151', paddingHorizontal: 24, paddingVertical: 12, borderRadius: 30 },
  switchProfileText: { color: '#FFF', fontSize: 16, fontWeight: '600' },

  // Header
  headerSection: { backgroundColor: '#FFF', borderBottomWidth: 1, borderBottomColor: '#E5E5E5' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10 },
  logoContainer: { flexDirection: 'row', alignItems: 'center' },
  youtubeIcon: { width: 30, height: 21, backgroundColor: '#FF0000', borderRadius: 6, justifyContent: 'center', alignItems: 'center', marginRight: 6 },
  headerTitle: { fontSize: 20, fontWeight: '800', color: '#0F0F0F', letterSpacing: -0.8 },
  headerIcons: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headerIconBtn: { padding: 4 },
  starBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FEF3C7', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14 },
  starBadgeText: { color: '#D97706', fontWeight: '700', fontSize: 13 },
  avatarBtn: { width: 28, height: 28, borderRadius: 14, backgroundColor: '#FF0000', justifyContent: 'center', alignItems: 'center' },
  avatarInitial: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  searchBarRow: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 12, marginBottom: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: '#F2F2F2', borderRadius: 20 },
  searchInput: { flex: 1, fontSize: 15, color: '#0F0F0F' },

  // Category Chips
  categoriesWrapper: { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#E5E5E5', backgroundColor: '#FFF' },
  categoriesContainer: { paddingHorizontal: 12, gap: 8 },
  categoryPill: { backgroundColor: '#F2F2F2', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 },
  categoryPillActive: { backgroundColor: '#0F0F0F' },
  categoryText: { color: '#0F0F0F', fontSize: 14, fontWeight: '500' },
  categoryTextActive: { color: '#FFFFFF' },

  // Home Shorts Shelf
  shortsShelfSection: { paddingVertical: 14, borderBottomWidth: 6, borderBottomColor: '#F2F2F2', backgroundColor: '#FFF' },
  shortsShelfHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, marginBottom: 12, gap: 8 },
  shortsShelfBadge: { width: 24, height: 24, borderRadius: 6, backgroundColor: '#FF0000', justifyContent: 'center', alignItems: 'center' },
  shortsShelfTitle: { fontSize: 18, fontWeight: '700', color: '#0F0F0F' },
  shortsShelfList: { paddingHorizontal: 12, gap: 10 },
  shortsShelfCard: { width: 140, height: 230, borderRadius: 12, overflow: 'hidden', backgroundColor: '#1F1F1F', position: 'relative' },
  shortsShelfThumb: { width: '100%', height: '100%' },
  shortsShelfGradient: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 90, backgroundColor: 'rgba(0,0,0,0.45)' },
  shortsShelfCardTitle: { position: 'absolute', left: 8, right: 8, bottom: 8, color: '#FFFFFF', fontSize: 13, fontWeight: '600', lineHeight: 17 },

  // Video Feed Card
  videoCard: { marginBottom: 14 },
  thumbnailWrapper: { position: 'relative', width: '100%', aspectRatio: 16 / 9, backgroundColor: '#E5E5E5' },
  thumbnail: { width: '100%', height: '100%' },
  durationBadge: { position: 'absolute', bottom: 8, right: 8, backgroundColor: 'rgba(0,0,0,0.82)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  durationText: { color: '#FFF', fontSize: 12, fontWeight: '600' },
  videoDetailsContainer: { flexDirection: 'row', padding: 12, paddingRight: 8 },
  channelAvatar: { width: 36, height: 36, borderRadius: 18, marginRight: 12, marginTop: 2 },
  videoTextContainer: { flex: 1, paddingRight: 8 },
  videoTitle: { fontSize: 15, fontWeight: '600', color: '#0F0F0F', lineHeight: 20, marginBottom: 4 },
  videoSubtitle: { fontSize: 12, color: '#606060' },
  menuDotsBtn: { paddingTop: 2, paddingHorizontal: 4 },
  emptyText: { padding: 40, textAlign: 'center', color: '#606060' },
  loadMoreBtn: { alignSelf: 'center', marginVertical: 18, paddingHorizontal: 22, paddingVertical: 10, borderRadius: 20, backgroundColor: '#F2F2F2' },
  loadMoreText: { fontSize: 14, fontWeight: '600', color: '#0F0F0F' },

  // Watch View
  playerSectionPinned: { backgroundColor: '#000', width: '100%' },
  watchDetails: { padding: 14, borderBottomWidth: 1, borderBottomColor: '#E5E5E5' },
  watchTitleRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
  watchTitle: { flex: 1, fontSize: 18, fontWeight: '700', color: '#0F0F0F', lineHeight: 24 },
  watchCloseBtn: { padding: 4 },
  watchMeta: { fontSize: 12, color: '#606060', marginTop: 4, marginBottom: 14 },
  watchChannelRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  watchChannelAvatar: { width: 36, height: 36, borderRadius: 18, marginRight: 10 },
  watchChannelName: { fontSize: 15, fontWeight: '600', color: '#0F0F0F' },
  watchChannelSub: { fontSize: 12, color: '#606060' },
  subscribedChannelBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#F2F2F2', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20 },
  subscribedChannelText: { fontSize: 13, fontWeight: '600', color: '#0F0F0F' },
  watchActionsRow: { gap: 8 },
  watchActionPill: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#F2F2F2', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20 },
  watchActionPillActive: { backgroundColor: '#0F0F0F' },
  watchActionText: { fontSize: 13, fontWeight: '600', color: '#0F0F0F' },

  // Up Next
  upNextSection: { padding: 14 },
  upNextHeader: { fontSize: 16, fontWeight: '700', color: '#0F0F0F', marginBottom: 12 },
  upNextCard: { flexDirection: 'row', marginBottom: 12, gap: 10 },
  upNextThumbWrap: { width: 150, aspectRatio: 16 / 9, borderRadius: 8, overflow: 'hidden', backgroundColor: '#E5E5E5', position: 'relative' },
  upNextThumb: { width: '100%', height: '100%' },
  upNextDurationBadge: { position: 'absolute', bottom: 4, right: 4, backgroundColor: 'rgba(0,0,0,0.82)', paddingHorizontal: 4, paddingVertical: 1, borderRadius: 3 },
  upNextInfo: { flex: 1, justifyContent: 'center' },
  upNextTitle: { fontSize: 14, fontWeight: '600', color: '#0F0F0F', lineHeight: 19, marginBottom: 4 },
  upNextMeta: { fontSize: 12, color: '#606060' },

  // Shorts Tab
  shortsContainer: { flex: 1, backgroundColor: '#0F0F0F' },
  shortsHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
  shortsLogoPill: { width: 26, height: 26, borderRadius: 6, backgroundColor: '#FF0000', justifyContent: 'center', alignItems: 'center' },
  shortsHeaderOverlay: {
    position: 'absolute',
    top: 10,
    left: 14,
    right: 14,
    zIndex: 20,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  shortsHeaderTitle: { fontSize: 20, fontWeight: '800', color: '#FFFFFF', letterSpacing: -0.5 },
  shortsCounter: { color: 'rgba(255,255,255,0.75)', fontSize: 12, fontWeight: '600', backgroundColor: 'rgba(0,0,0,0.45)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
  shortsEmptyContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 40 },
  shortsEmptyTitle: { fontSize: 20, fontWeight: '700', color: '#FFFFFF', marginBottom: 8 },
  shortsEmptySubtitle: { fontSize: 14, color: '#AAAAAA', textAlign: 'center', lineHeight: 22 },
  shortCard: { backgroundColor: '#000', overflow: 'hidden', justifyContent: 'center', position: 'relative' },
  shortPlayerWrapper: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  shortPlayButton: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  shortPlayIcon: { width: 68, height: 68, borderRadius: 34, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', alignItems: 'center' },
  shortActionRail: { position: 'absolute', right: 12, bottom: 24, alignItems: 'center', gap: 18, zIndex: 25 },
  shortActionBtn: { alignItems: 'center', gap: 4 },
  shortActionLabel: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
  shortNavArrow: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.18)', justifyContent: 'center', alignItems: 'center' },
  shortOverlay: { position: 'absolute', bottom: 20, left: 14, right: 76, zIndex: 20 },
  shortTitle: { color: '#FFF', fontSize: 15, fontWeight: '600', marginTop: 8, textShadowColor: 'rgba(0,0,0,0.85)', textShadowOffset: { width: 1, height: 1 }, textShadowRadius: 4, lineHeight: 20 },
  shortChannelRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  shortChannelAvatar: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.4)' },
  shortSubtitle: { color: '#FFF', fontSize: 14, fontWeight: '700' },
  shortSubscribedPill: { backgroundColor: 'rgba(255,255,255,0.2)', paddingHorizontal: 9, paddingVertical: 3, borderRadius: 14 },
  shortSubscribedPillText: { color: '#FFF', fontSize: 11, fontWeight: '600' },

  // Subscriptions Tab
  subsChannelsBar: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#E5E5E5', backgroundColor: '#FFF' },
  subsAvatarItem: { alignItems: 'center', width: 64 },
  subsAllCircle: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#F2F2F2', justifyContent: 'center', alignItems: 'center', marginBottom: 4 },
  subsAvatarImg: { width: 52, height: 52, borderRadius: 26, marginBottom: 4 },
  subsAvatarRing: { borderWidth: 2, borderColor: '#FF0000' },
  subsAvatarLabel: { fontSize: 11, color: '#606060', textAlign: 'center' },

  // You / Library Tab
  youProfileCard: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, backgroundColor: '#F9FAFB', borderRadius: 16, marginBottom: 14 },
  youAvatarLarge: { width: 56, height: 56, borderRadius: 28, backgroundColor: '#FF0000', justifyContent: 'center', alignItems: 'center' },
  youAvatarInitial: { color: '#FFFFFF', fontSize: 24, fontWeight: '800' },
  youName: { fontSize: 18, fontWeight: '700', color: '#0F0F0F' },
  youSub: { fontSize: 13, color: '#606060', marginTop: 2 },
  youSwitchBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#E5E7EB', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20 },
  youSwitchText: { fontSize: 13, fontWeight: '600', color: '#0F0F0F' },
  screenTimeCard: { padding: 16, backgroundColor: '#F9FAFB', borderRadius: 16, marginBottom: 20 },
  screenTimeHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  screenTimeTitle: { flex: 1, fontSize: 15, fontWeight: '600', color: '#0F0F0F' },
  screenTimeValue: { fontSize: 14, fontWeight: '700', color: '#0F0F0F' },
  progressTrack: { height: 8, backgroundColor: '#E5E7EB', borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: '#FF0000', borderRadius: 4 },
  bedtimeNote: { fontSize: 12, color: '#606060', marginTop: 8 },
  youSectionTitle: { fontSize: 17, fontWeight: '700', color: '#0F0F0F', marginBottom: 12 },
  emptyHistoryText: { fontSize: 14, color: '#606060', paddingVertical: 20 },

  // Bottom Nav
  bottomNav: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingVertical: 8,
    paddingBottom: Platform.OS === 'ios' ? 22 : 10,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E5E5E5',
  },
  bottomNavDark: { backgroundColor: '#0F0F0F', borderTopColor: '#272727' },
  navItem: { alignItems: 'center', justifyContent: 'center', minWidth: 64 },
  navLabel: { fontSize: 10, color: '#0F0F0F', marginTop: 2, fontWeight: '500' },
});
