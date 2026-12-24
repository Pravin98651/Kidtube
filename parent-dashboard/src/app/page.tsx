'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '../lib/api';

interface Child {
  id: string;
  name: string;
  avatar?: string;
  accentColor?: string;
  paused?: boolean;
  stars: number;
  dailyLimitMins: number;
  bedtime: string;
  hiddenVideos: string[];
}

interface WatchRequest {
  id: string;
  minutes: number;
  note?: string;
  status: string;
  requestedAt: string;
}

interface Playlist {
  id: string;
  name: string;
  description?: string;
  videoIds: string[];
}

interface LinkedDevice {
  id: string;
  deviceId: string;
  deviceName: string;
  childId?: string | null;
  revoked: boolean;
  lastSeenAt?: string;
}

interface Channel {
  id: string;
  channelId: string;
  channelTitle: string;
}

interface ChannelSearchResult {
  channelId: string;
  title: string;
  description: string;
  thumbnail: string;
}

interface VideoSearchResult {
  videoId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  thumbnail: string;
}

interface AllowedVideo {
  videoId: string;
  title: string;
  channelTitle: string;
  thumbnail?: string;
  moderationStatus?: string;
}

interface Video {
  id: string;
  videoId: string;
  title: string;
  channelId: string;
  thumbnails?: { medium?: { url: string }; high?: { url: string } };
  isHidden: boolean;
  moderation?: {
    status?: string;
    riskScore?: number;
    confidence?: number;
    reasons?: string[];
  };
}

interface InsightsData {
  childId: string;
  approvedDiversity: {
    score: number;
    totalVideos: number;
    educationalRatio: number;
    distribution: Record<string, number>;
    topCategory: string | null;
    recommendation: string;
  };
  watchedDiversity: {
    score: number;
    totalVideos: number;
    educationalRatio: number;
  };
  flaggedForReviewCount: number;
}

interface AssistantAnswer {
  question: string;
  answer: string;
  citations: Array<{ type: string; id: string; status?: string }>;
}

interface HistoryItem {
  videoId: string;
  title: string;
  channelTitle: string;
  thumbnail: string;
  timestamp: string;
}

type Message = { text: string; type: 'success' | 'error' | 'info' | ''; onUndo?: () => void };

export default function Home() {
  // ─── Auth ─────────────────────────────────────────────────────────────────
  const [userEmail, setUserEmail] = useState('');

  // ─── Global Settings ──────────────────────────────────────────────────────
  const [disableShorts, setDisableShorts] = useState(true);
  const [educationalTollbooth, setEducationalTollbooth] = useState(false);
  const [pausedAll, setPausedAll] = useState(false);
  const [togglingPauseAll, setTogglingPauseAll] = useState(false);
  const [devicePassword, setDevicePassword] = useState('');
  const [devicePasswordMsg, setDevicePasswordMsg] = useState<Message>({ text: '', type: '' });

  // ─── Children ─────────────────────────────────────────────────────────────
  const [children, setChildren] = useState<Child[]>([]);
  const [selectedChild, setSelectedChild] = useState<Child | null>(null);
  const [newChildName, setNewChildName] = useState('');
  const [loadingChild, setLoadingChild] = useState(false);

  // ─── Child Dashboard ──────────────────────────────────────────────────────
  const [channels, setChannels] = useState<Channel[]>([]);
  const [watchHistory, setWatchHistory] = useState<HistoryItem[]>([]);
  const [newChannel, setNewChannel] = useState('');
  const [loadingChannel, setLoadingChannel] = useState(false);
  const [searchResults, setSearchResults] = useState<ChannelSearchResult[]>([]);
  const [searchingChannels, setSearchingChannels] = useState(false);
  const [addingChannelId, setAddingChannelId] = useState<string | null>(null);
  const [allowedVideos, setAllowedVideos] = useState<AllowedVideo[]>([]);
  const [videoQuery, setVideoQuery] = useState('');
  const [videoSearchResults, setVideoSearchResults] = useState<VideoSearchResult[]>([]);
  const [searchingVideos, setSearchingVideos] = useState(false);
  const [videoSearchError, setVideoSearchError] = useState('');
  const [addingVideoId, setAddingVideoId] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // ─── Insights & AI Parent Assistant ───────────────────────────────────────
  const [insights, setInsights] = useState<InsightsData | null>(null);
  const [loadingInsights, setLoadingInsights] = useState(false);
  const [assistantQuestion, setAssistantQuestion] = useState('');
  const [assistantLoading, setAssistantLoading] = useState(false);
  const [assistantReply, setAssistantReply] = useState<AssistantAnswer | null>(null);
  const [assistantError, setAssistantError] = useState('');

  // ─── Pause, Bonus, Requests, Playlists & Devices ──────────────────────────
  const [togglingPause, setTogglingPause] = useState(false);
  const [grantingBonus, setGrantingBonus] = useState(false);
  const [watchRequests, setWatchRequests] = useState<WatchRequest[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [devices, setDevices] = useState<LinkedDevice[]>([]);
  const [message, setMessage] = useState<Message>({ text: '', type: '' });

  // ─── Child Settings ───────────────────────────────────────────────────────
  const [dailyLimitMins, setDailyLimitMins] = useState(60);
  const [bedtime, setBedtime] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);

  // ─── Video Management ─────────────────────────────────────────────────────
  const [managingChannelId, setManagingChannelId] = useState<string | null>(null);
  const [channelVideos, setChannelVideos] = useState<Video[]>([]);
  const [loadingVideos, setLoadingVideos] = useState(false);

  const router = useRouter();

  const messageTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const showMessage = (text: string, type: Message['type'], duration = 3000, onUndo?: () => void) => {
    if (messageTimeoutRef.current) clearTimeout(messageTimeoutRef.current);
    setMessage({ text, type, onUndo });
    messageTimeoutRef.current = setTimeout(() => setMessage({ text: '', type: '' }), duration);
  };

  // ─── Initial Load ─────────────────────────────────────────────────────────
  useEffect(() => {
    const tk = localStorage.getItem('kidtube_token');
    const email = localStorage.getItem('kidtube_userId');
    if (!tk) { router.push('/login'); return; }
    if (email) setUserEmail(email);

    Promise.all([api.settings.get(), api.children.list(), api.devices.list().catch(() => [])])
      .then(([settings, kids, devs]) => {
        setDisableShorts(settings.disableShorts ?? true);
        setEducationalTollbooth(settings.educationalTollbooth ?? false);
        setPausedAll(Boolean(settings.pausedAll));
        setChildren(kids);
        setDevices(devs);
      })
      .catch(console.error);

    // Real-time SSE push for instant Parent Override / Watch Request updates (0 idle Firestore reads)
    const syncLiveState = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      api.liveState
        .get()
        .then((live) => {
          setPausedAll(Boolean(live.settings?.pausedAll));
          setDisableShorts(live.settings?.disableShorts ?? true);
          setEducationalTollbooth(live.settings?.educationalTollbooth ?? false);
          if (Array.isArray(live.children)) {
            setChildren(live.children);
            setSelectedChild((prev) => {
              if (!prev) return null;
              const fresh = live.children.find((k) => k.id === prev.id);
              return fresh ? { ...prev, paused: fresh.paused } : prev;
            });
          }
        })
        .catch(() => {
          // Graceful fallback if deployed backend hasn't rolled out /api/live-state yet
          Promise.all([api.settings.get(), api.children.list()])
            .then(([settings, kids]) => {
              setPausedAll(Boolean(settings.pausedAll));
              setChildren(kids);
              setSelectedChild((prev) => {
                if (!prev) return null;
                const fresh = kids.find((k) => k.id === prev.id);
                return fresh ? { ...prev, paused: fresh.paused } : prev;
              });
            })
            .catch(() => {});
        });
    };

    let es: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      es = new EventSource(api.liveState.streamUrl(tk));
      es.addEventListener('state', () => syncLiveState());
      es.onerror = () => {
        // Keep silent; low-frequency fallback timer below handles temporary disconnects
      };
    }

    // Low-frequency 30s fallback (only when visible) in case SSE is blocked by a proxy
    const interval = setInterval(syncLiveState, 30000);
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        syncLiveState();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      if (es) es.close();
      clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [router]);

  // ─── Child-Specific Data ──────────────────────────────────────────────────
  const fetchChildData = useCallback((child: Child) => {
    setDailyLimitMins(child.dailyLimitMins ?? 60);
    setBedtime(child.bedtime ?? '');

    api.channels.list(child.id)
      .then(setChannels)
      .catch(() => setChannels([]));

    api.videos.listAllowed(child.id)
      .then(setAllowedVideos)
      .catch(() => setAllowedVideos([]));

    api.usage.listRequests(child.id)
      .then(setWatchRequests)
      .catch(() => setWatchRequests([]));

    api.playlists.list(child.id)
      .then(setPlaylists)
      .catch(() => setPlaylists([]));

    setLoadingHistory(true);
    api.history.list(child.id)
      .then(setWatchHistory)
      .catch(() => setWatchHistory([]))
      .finally(() => setLoadingHistory(false));

    setLoadingInsights(true);
    setAssistantReply(null);
    setAssistantError('');
    api.insights.get(child.id)
      .then(setInsights)
      .catch(() => setInsights(null))
      .finally(() => setLoadingInsights(false));
  }, []);

  useEffect(() => {
    if (selectedChild) fetchChildData(selectedChild);
  }, [selectedChild, fetchChildData]);

  // ─── Action: Logout ───────────────────────────────────────────────────────
  const handleLogout = () => {
    localStorage.removeItem('kidtube_token');
    localStorage.removeItem('kidtube_userId');
    router.push('/login');
  };

  // ─── Action: Create Child ─────────────────────────────────────────────────
  const handleCreateChild = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChildName.trim()) return;
    setLoadingChild(true);
    try {
      await api.children.create(newChildName.trim());
      setNewChildName('');
      const kids = await api.children.list();
      setChildren(kids);
    } catch (err: any) {
      showMessage(err.message || 'Failed to create profile.', 'error');
    } finally {
      setLoadingChild(false);
    }
  };

  // ─── Action: Delete Child ─────────────────────────────────────────────────
  const handleDeleteChild = async (e: React.MouseEvent, childId: string) => {
    e.stopPropagation(); // prevent opening the child dashboard
    if (!confirm('Are you sure you want to delete this profile? This cannot be undone.')) return;
    
    try {
      await api.children.delete(childId);
      setChildren(prev => prev.filter(c => c.id !== childId));
      if (selectedChild?.id === childId) {
        setSelectedChild(null);
      }
      showMessage('Profile deleted.', 'success');
    } catch (err: any) {
      showMessage(err.message || 'Failed to delete profile.', 'error');
    }
  };

  // ─── Action: Save Child Settings ──────────────────────────────────────────
  const handleUpdateChildSettings = async () => {
    if (!selectedChild) return;
    setSavingSettings(true);
    try {
      await api.children.updateSettings(selectedChild.id, { dailyLimitMins, bedtime });
      const updated = { ...selectedChild, dailyLimitMins, bedtime };
      setSelectedChild(updated);
      setChildren((prev) => prev.map((c) => (c.id === selectedChild.id ? updated : c)));
      showMessage('Settings saved!', 'success');
    } catch (err: any) {
      showMessage(err.message || 'Failed to save settings.', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  // ─── Action: Update Global Setting ───────────────────────────────────────
  const updateGlobalSetting = async (key: string, value: boolean) => {
    try {
      await api.settings.update({ [key]: value });
    } catch (err) {
      console.error(`Failed to update ${key}:`, err);
    }
  };

  // ─── Action: Set Device Password ──────────────────────────────────────────
  const handleSetDevicePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setDevicePasswordMsg({ text: 'Saving...', type: 'info' });
    try {
      await api.auth.setDevicePassword(devicePassword);
      setDevicePassword('');
      setDevicePasswordMsg({ text: 'Password updated! Use this to log into the child app.', type: 'success' });
    } catch (err: any) {
      setDevicePasswordMsg({ text: err.message || 'Failed to set password.', type: 'error' });
    }
  };

  // ─── Action: Search Channels by Name (debounced) ──────────────────────────
  useEffect(() => {
    const q = newChannel.trim();
    if (!selectedChild || q.length < 2 || q.includes(',')) {
      setSearchResults([]);
      setSearchingChannels(false);
      return;
    }
    const timer = setTimeout(async () => {
      setSearchingChannels(true);
      try {
        const results = await api.channels.search(q);
        setSearchResults(results);
      } catch {
        setSearchResults([]);
      } finally {
        setSearchingChannels(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [newChannel, selectedChild]);

  // ─── Action: Add Channel by Search Selection ──────────────────────────────
  const handleAllowSearchResult = async (result: ChannelSearchResult) => {
    if (!selectedChild) return;
    setAddingChannelId(result.channelId);
    showMessage(`Adding ${result.title}...`, 'info', 60000);
    try {
      const data = await api.channels.add(result.channelId, selectedChild.id) as { message?: string };
      showMessage(data.message || `${result.title} added!`, 'success');
      const updated = await api.channels.list(selectedChild.id);
      setChannels(updated);
    } catch (err: any) {
      showMessage(err.message || `Failed to add ${result.title}.`, 'error');
    } finally {
      setAddingChannelId(null);
    }
  };

  // ─── Action: Search Videos by Name (debounced, skips URLs) ────────────────
  useEffect(() => {
    const q = videoQuery.trim();
    const looksLikeUrl = q.includes('youtube.com') || q.includes('youtu.be');
    if (!selectedChild || q.length < 2 || looksLikeUrl) {
      setVideoSearchResults([]);
      setVideoSearchError('');
      setSearchingVideos(false);
      return;
    }
    const timer = setTimeout(async () => {
      setSearchingVideos(true);
      setVideoSearchError('');
      try {
        const results = await api.videos.search(q);
        setVideoSearchResults(results);
      } catch (err: any) {
        setVideoSearchResults([]);
        setVideoSearchError(err?.message || 'Failed to search YouTube videos.');
      } finally {
        setSearchingVideos(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [videoQuery, selectedChild]);

  // ─── Action: Allow Single Video (Search Result or Pasted URL/ID) ──────────
  const handleAllowVideo = async (queryOrId: string, label?: string) => {
    if (!selectedChild || !queryOrId.trim()) return;
    setAddingVideoId(queryOrId);
    showMessage(`Allowing ${label || 'video'}...`, 'info', 30000);
    try {
      const res = await api.videos.allow(selectedChild.id, queryOrId.trim());
      showMessage(res.message || 'Video allowed!', 'success');
      setVideoQuery('');
      setVideoSearchResults([]);
      const updated = await api.videos.listAllowed(selectedChild.id);
      setAllowedVideos(updated);
    } catch (err: any) {
      showMessage(err.message || 'Failed to allow video.', 'error');
    } finally {
      setAddingVideoId(null);
    }
  };

  const handleRemoveAllowedVideo = async (videoId: string) => {
    if (!selectedChild) return;
    try {
      await api.videos.removeAllowed(selectedChild.id, videoId);
      setAllowedVideos((prev) => prev.filter((v) => v.videoId !== videoId));
      showMessage('Video removed from allowed list.', 'success');
    } catch (err: any) {
      showMessage(err.message || 'Failed to remove video.', 'error');
    }
  };

  const handleTogglePauseAll = async () => {
    setTogglingPauseAll(true);
    const nextPaused = !pausedAll;
    try {
      await api.children.setPauseAll(nextPaused);
      setPausedAll(nextPaused);
      setChildren((prev) => prev.map((c) => ({ ...c, paused: nextPaused })));
      setSelectedChild((prev) => (prev ? { ...prev, paused: nextPaused } : null));
      showMessage(
        nextPaused
          ? 'All profiles paused! Child apps will lock within 5 seconds.'
          : 'All profiles resumed!',
        'success'
      );
    } catch (err: any) {
      showMessage(err?.message || 'Failed to update global pause state.', 'error');
    } finally {
      setTogglingPauseAll(false);
    }
  };

  const handleTogglePause = async () => {
    if (!selectedChild) return;
    setTogglingPause(true);
    const nextPaused = !selectedChild.paused;
    try {
      await api.children.setPaused(selectedChild.id, nextPaused);
      const updated = { ...selectedChild, paused: nextPaused };
      setSelectedChild(updated);
      setChildren((prev) => {
        const nextList = prev.map((c) => (c.id === selectedChild.id ? updated : c));
        if (!nextPaused) setPausedAll(false);
        else if (nextList.length > 0 && nextList.every((c) => c.paused)) setPausedAll(true);
        return nextList;
      });
      showMessage(nextPaused ? 'Device paused! Child app will lock within 5 seconds.' : 'Device resumed!', 'success');
    } catch (err: any) {
      showMessage(err?.message || 'Failed to update pause state.', 'error');
    } finally {
      setTogglingPause(false);
    }
  };

  const handleGrantBonus = async (mins = 15) => {
    if (!selectedChild) return;
    setGrantingBonus(true);
    try {
      await api.children.grantBonus(selectedChild.id, mins);
      showMessage(`Granted +${mins} bonus minutes for today!`, 'success');
    } catch (err: any) {
      showMessage(err?.message || 'Failed to grant bonus minutes.', 'error');
    } finally {
      setGrantingBonus(false);
    }
  };

  const handleRespondRequest = async (requestId: string, action: 'approve' | 'deny') => {
    if (!selectedChild) return;
    try {
      await api.usage.respondRequest(selectedChild.id, requestId, action);
      setWatchRequests((prev) => prev.filter((r) => r.id !== requestId));
      showMessage(action === 'approve' ? 'Approved! +15 bonus minutes granted.' : 'Request denied.', 'success');
    } catch (err: any) {
      showMessage(err?.message || 'Failed to respond to request.', 'error');
    }
  };

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedChild || !newPlaylistName.trim()) return;
    try {
      const created = await api.playlists.create(selectedChild.id, newPlaylistName.trim());
      setPlaylists((prev) => [created, ...prev]);
      setNewPlaylistName('');
      showMessage(`Playlist "${created.name}" created!`, 'success');
    } catch (err: any) {
      showMessage(err?.message || 'Failed to create playlist.', 'error');
    }
  };

  const handleDeletePlaylist = async (playlistId: string) => {
    if (!selectedChild) return;
    try {
      await api.playlists.delete(playlistId, selectedChild.id);
      setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
      showMessage('Playlist deleted.', 'success');
    } catch (err: any) {
      showMessage(err?.message || 'Failed to delete playlist.', 'error');
    }
  };

  const handleAddVideoToPlaylist = async (playlistId: string, videoId: string) => {
    if (!selectedChild || !videoId) return;
    try {
      await api.playlists.addVideo(playlistId, selectedChild.id, videoId);
      setPlaylists((prev) =>
        prev.map((p) =>
          p.id === playlistId && !p.videoIds.includes(videoId)
            ? { ...p, videoIds: [...p.videoIds, videoId] }
            : p
        )
      );
      showMessage('Added video to playlist!', 'success');
    } catch (err: any) {
      showMessage(err?.message || 'Failed to add video to playlist.', 'error');
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    try {
      await api.devices.revoke(deviceId);
      setDevices((prev) => prev.map((d) => (d.deviceId === deviceId ? { ...d, revoked: true } : d)));
      showMessage('Device revoked!', 'success');
    } catch (err: any) {
      showMessage(err?.message || 'Failed to revoke device.', 'error');
    }
  };

  const handleAskAssistant = async (questionOverride?: string) => {
    if (!selectedChild) return;
    const q = (questionOverride ?? assistantQuestion).trim();
    if (q.length < 3) return;
    setAssistantQuestion(q);
    setAssistantLoading(true);
    setAssistantError('');
    try {
      const res = await api.assistant.ask(selectedChild.id, q);
      setAssistantReply(res);
    } catch (err: any) {
      setAssistantError(err?.message || 'Failed to get assistant response.');
    } finally {
      setAssistantLoading(false);
    }
  };

  // ─── Action: Add Channel ──────────────────────────────────────────────────
  const handleAddChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChannel || !selectedChild) return;
    
    const channelToAdd = newChannel;
    setNewChannel('');
    setSearchResults([]);
    showMessage(`Analyzing ${channelToAdd}...`, 'info', 60000);
    setLoadingChannel(true);
    
    try {
      const data = await api.channels.add(channelToAdd, selectedChild.id) as { message?: string };
      showMessage(data.message || `Channel ${channelToAdd} added!`, 'success');
      const updated = await api.channels.list(selectedChild.id);
      setChannels(updated);
    } catch (err: any) {
      showMessage(err.message || `Failed to add ${channelToAdd}.`, 'error');
    } finally {
      setLoadingChannel(false);
    }
  };

  // ─── Action: Remove Channel ───────────────────────────────────────────────
  const removeTimeouts = useRef<{ [key: string]: NodeJS.Timeout }>({});

  const handleRemoveChannel = (channel: Channel) => {
    if (!selectedChild) return;

    // Optimistic removal
    setChannels((prev) => prev.filter((c) => c.id !== channel.id));

    const timeout = setTimeout(async () => {
      try {
        await api.channels.remove(channel.id, selectedChild.id);
      } catch (err: any) {
        showMessage(err.message || 'Failed to remove channel.', 'error');
        api.channels.list(selectedChild.id).then(setChannels).catch(() => {});
      }
      delete removeTimeouts.current[channel.id];
    }, 5000);

    removeTimeouts.current[channel.id] = timeout;

    showMessage(`Channel removed`, 'info', 5000, () => {
      clearTimeout(removeTimeouts.current[channel.id]);
      delete removeTimeouts.current[channel.id];
      setChannels((prev) => [...prev, channel]); // Restore
      setMessage({ text: '', type: '' });
    });
  };

  // ─── Action: Open Video Manager ───────────────────────────────────────────
  const handleOpenVideoManager = async (channelId: string) => {
    if (!selectedChild) return;
    setManagingChannelId(channelId);
    setLoadingVideos(true);
    try {
      const channelVideosData = await api.videos.list(selectedChild.id, true, channelId);
      setChannelVideos(channelVideosData);
    } catch {
      setChannelVideos([]);
    } finally {
      setLoadingVideos(false);
    }
  };

  // ─── Action: Toggle Video Visibility ─────────────────────────────────────
  const toggleVideoVisibility = async (videoId: string, isCurrentlyHidden: boolean) => {
    if (!selectedChild) return;
    // Optimistic UI update
    setChannelVideos((prev) =>
      prev.map((v) => (v.id === videoId ? { ...v, isHidden: !isCurrentlyHidden } : v))
    );
    try {
      if (isCurrentlyHidden) {
        await api.videos.unhide(selectedChild.id, videoId);
      } else {
        await api.videos.hide(selectedChild.id, videoId);
      }
    } catch (err: any) {
      // Revert optimistic update on failure
      setChannelVideos((prev) =>
        prev.map((v) => (v.id === videoId ? { ...v, isHidden: isCurrentlyHidden } : v))
      );
      showMessage(err.message || 'Failed to update video.', 'error');
    }
  };

  // ─── Render: Profile Selector ─────────────────────────────────────────────
  if (!selectedChild) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100">
        <header className="bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 p-4 flex justify-between items-center sticky top-0 z-10">
          <div className="flex items-center gap-3">
            <div className="w-8 h-6 bg-red-600 rounded flex items-center justify-center">
              <div className="w-0 h-0 border-t-[4px] border-t-transparent border-l-[6px] border-l-white border-b-[4px] border-b-transparent ml-0.5" />
            </div>
            <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100">KidTube Parent Portal</h1>
          </div>
          <div className="flex items-center gap-4">
            <span className="text-sm text-gray-500 hidden sm:block">{userEmail}</span>
            <button onClick={handleLogout} className="px-4 py-2 text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors">
              Logout
            </button>
          </div>
        </header>

        <main className="p-6 max-w-4xl mx-auto space-y-8 pb-12">

          {/* Global Pause / Dinner Time for ALL Profiles */}
          <section className={`p-5 rounded-2xl shadow-sm border flex flex-wrap items-center justify-between gap-4 transition-colors ${
            pausedAll
              ? 'bg-orange-50 dark:bg-orange-950/30 border-orange-300 dark:border-orange-800'
              : 'bg-white dark:bg-gray-800 border-gray-100 dark:border-gray-700'
          }`}>
            <div>
              <h2 className="text-lg font-semibold">
                {pausedAll ? 'All Profiles Paused (Dinner Time!)' : 'Global Controls'}
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {pausedAll
                  ? 'Every child profile and device is locked right now.'
                  : 'Pause all child profiles at once across every linked device.'}
              </p>
            </div>
            <button
              onClick={handleTogglePauseAll}
              disabled={togglingPauseAll}
              className={`px-5 py-2.5 text-sm font-semibold rounded-lg text-white transition-colors disabled:opacity-50 ${
                pausedAll
                  ? 'bg-green-600 hover:bg-green-700'
                  : 'bg-red-600 hover:bg-red-700'
              }`}
            >
              {togglingPauseAll
                ? 'Updating...'
                : pausedAll
                ? '▶ Resume All Profiles'
                : '⏸ Pause All Profiles'}
            </button>
          </section>

          {/* Who's Watching */}
          <section className="bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700">
            <h2 className="text-2xl font-semibold mb-6">Who&apos;s Watching?</h2>
            {children.length === 0 ? (
              <p className="text-gray-500 text-center py-8">No child profiles yet. Create one below!</p>
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
                {children.map((child) => (
                  <div
                    key={child.id}
                    onClick={() => setSelectedChild(child)}
                    className="flex flex-col items-center justify-center p-6 bg-gray-50 dark:bg-gray-900 rounded-xl border-2 border-transparent hover:border-blue-500 transition-all group relative cursor-pointer"
                  >
                    <button 
                      onClick={(e) => handleDeleteChild(e, child.id)}
                      className="absolute top-2 right-2 w-8 h-8 flex items-center justify-center bg-white/50 hover:bg-red-100 rounded-full text-lg opacity-0 group-hover:opacity-100 transition-opacity"
                      title="Delete Profile"
                    >
                      🗑️
                    </button>
                    <div className="w-20 h-20 bg-blue-100 dark:bg-blue-900/30 rounded-full flex items-center justify-center mb-4 group-hover:scale-105 transition-transform">
                      <span className="text-3xl">👦</span>
                    </div>
                    <h3 className="font-medium text-lg">{child.name}</h3>
                    {child.paused && (
                      <span className="mt-1 px-2 py-0.5 text-[11px] font-semibold rounded-full bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300">
                        ⏸ Paused
                      </span>
                    )}
                    <div className="text-sm text-yellow-500 font-medium flex items-center gap-1 mt-1">
                      <span>⭐</span> {child.stars || 0}
                    </div>
                    </div>
                ))}
              </div>
            )}
            <form onSubmit={handleCreateChild} className="flex gap-4 max-w-md">
              <input
                type="text"
                value={newChildName}
                onChange={(e) => setNewChildName(e.target.value)}
                placeholder="New child&apos;s name"
                className="flex-1 px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-900 dark:border-gray-700"
              />
              <button
                type="submit"
                disabled={loadingChild || !newChildName.trim()}
                className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg disabled:opacity-50 transition-colors"
              >
                {loadingChild ? 'Creating...' : 'Add Profile'}
              </button>
            </form>
          </section>

          {/* Global Settings */}
          <section className="bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700 space-y-6">
            <h2 className="text-xl font-semibold">Global App Settings</h2>

            {[
              {
                label: 'Disable YouTube Shorts',
                desc: 'Hide the Shorts tab entirely in the child app.',
                value: disableShorts,
                onChange: (v: boolean) => { setDisableShorts(v); updateGlobalSetting('disableShorts', v); },
              },
              {
                label: 'Educational Tollbooth (Gamification)',
                desc: 'Every 3 videos, child must solve a math problem to earn ⭐ Stars.',
                value: educationalTollbooth,
                onChange: (v: boolean) => { setEducationalTollbooth(v); updateGlobalSetting('educationalTollbooth', v); },
              },
            ].map(({ label, desc, value, onChange }) => (
              <div key={label} className="flex justify-between items-center border-b border-gray-100 dark:border-gray-700 pb-4 last:border-0 last:pb-0">
                <div>
                  <span className="font-medium block">{label}</span>
                  <span className="text-xs text-gray-500">{desc}</span>
                </div>
                <button
                  onClick={() => onChange(!value)}
                  className={`w-12 h-6 rounded-full p-1 transition-colors ${value ? 'bg-blue-600' : 'bg-gray-300 dark:bg-gray-600'}`}
                  aria-label={`Toggle ${label}`}
                >
                  <div className={`w-4 h-4 bg-white rounded-full transition-transform ${value ? 'translate-x-6' : 'translate-x-0'}`} />
                </button>
              </div>
            ))}
          </section>

          {/* Linked Devices & Remote Revoke */}
          <section className="bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700 mb-6">
            <h2 className="text-xl font-semibold mb-1">Linked Child Devices</h2>
            <p className="text-sm text-gray-500 mb-4">
              Revoke a single tablet or phone without resetting the password for all other devices.
            </p>
            {devices.length === 0 ? (
              <p className="text-sm text-gray-500">No named devices linked yet. Devices appear here when signing in with a device name.</p>
            ) : (
              <div className="space-y-2">
                {devices.map((dev) => (
                  <div
                    key={dev.deviceId}
                    className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-700"
                  >
                    <div>
                      <p className="font-medium text-sm">{dev.deviceName}</p>
                      <p className="text-xs text-gray-500">
                        {dev.childId ? 'Bound profile' : 'Shared device'} • {dev.revoked ? 'Revoked' : 'Active'}
                      </p>
                    </div>
                    {!dev.revoked ? (
                      <button
                        onClick={() => handleRevokeDevice(dev.deviceId)}
                        className="px-3 py-1.5 text-xs font-semibold text-red-600 bg-red-50 hover:bg-red-100 dark:bg-red-900/20 rounded-lg"
                      >
                        Revoke
                      </button>
                    ) : (
                      <span className="text-xs font-semibold text-gray-400">Revoked</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Device Password */}
          <section className="bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700">
            <h2 className="text-xl font-semibold mb-1">Child App Login Password</h2>
            <p className="text-sm text-gray-500 mb-4">Set the password used to log into the child&apos;s tablet or phone.</p>
            <form onSubmit={handleSetDevicePassword} className="flex gap-4">
              <input
                type="password"
                value={devicePassword}
                onChange={(e) => setDevicePassword(e.target.value)}
                placeholder="New password"
                required
                className="flex-1 px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-900 dark:border-gray-700"
              />
              <button type="submit" className="px-6 py-2 bg-gray-800 hover:bg-gray-900 dark:bg-gray-700 dark:hover:bg-gray-600 text-white font-medium rounded-lg transition-colors">
                Set Password
              </button>
            </form>
            {devicePasswordMsg.text && (
              <p className={`mt-3 text-sm ${devicePasswordMsg.type === 'error' ? 'text-red-500' : devicePasswordMsg.type === 'success' ? 'text-green-500' : 'text-blue-500'}`}>
                {devicePasswordMsg.text}
              </p>
            )}
          </section>
        </main>
      </div>
    );
  }

  // ─── Render: Child Dashboard ──────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100">
      <header className="bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 p-4 flex justify-between items-center sticky top-0 z-10">
        <div className="flex items-center gap-4">
          <button onClick={() => setSelectedChild(null)} className="text-blue-600 font-medium hover:underline text-sm">
            ← Profiles
          </button>
          <h1 className="text-xl font-bold">{selectedChild.name}&apos;s Dashboard</h1>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-base font-bold text-yellow-500 flex items-center gap-1">
            <span>⭐</span> {selectedChild.stars || 0}
          </div>
          <button onClick={handleLogout} className="px-4 py-2 text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors">
            Logout
          </button>
        </div>
      </header>

      <main className="p-6 max-w-4xl mx-auto space-y-8 pb-12">

        {/* Quick Controls: One-Tap Pause ("Dinner Time!") & +15 Bonus Minutes */}
        <section className="flex flex-wrap items-center justify-between gap-4 bg-white dark:bg-gray-800 p-5 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700">
          <div>
            <h2 className="text-lg font-semibold">
              {selectedChild.paused ? 'Device is Paused (Dinner Time!)' : 'Quick Controls'}
            </h2>
            <p className="text-xs text-gray-500">
              {selectedChild.paused
                ? `${selectedChild.name}'s app is locked right now.`
                : `Pause immediately locks ${selectedChild.name}'s app within 5 seconds.`}
            </p>
          </div>
          <div className="flex gap-3">
            <button
              onClick={handleTogglePause}
              disabled={togglingPause}
              className={`px-4 py-2 text-sm font-semibold rounded-lg text-white transition-colors ${
                selectedChild.paused
                  ? 'bg-green-600 hover:bg-green-700'
                  : 'bg-red-600 hover:bg-red-700'
              }`}
            >
              {selectedChild.paused ? '▶ Resume Device' : '⏸ Pause Device'}
            </button>
            <button
              onClick={() => handleGrantBonus(15)}
              disabled={grantingBonus}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-yellow-500 hover:bg-yellow-600 text-black transition-colors"
            >
              +15 Bonus Min
            </button>
          </div>
        </section>

        {/* Pending Watch Time Requests */}
        {watchRequests.length > 0 && (
          <section className="bg-amber-50 dark:bg-amber-900/20 p-5 rounded-2xl border border-amber-200 dark:border-amber-800 space-y-3">
            <h2 className="text-base font-semibold text-amber-900 dark:text-amber-200">
              Watch Time Requests from {selectedChild.name}
            </h2>
            {watchRequests.map((req) => (
              <div key={req.id} className="flex items-center justify-between gap-3 bg-white dark:bg-gray-900 p-3 rounded-lg">
                <div className="text-sm">
                  <p className="font-medium">Requested +{req.minutes} minutes</p>
                  {req.note && <p className="text-xs text-gray-500">{req.note}</p>}
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => handleRespondRequest(req.id, 'approve')}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-green-600 hover:bg-green-700 text-white"
                  >
                    Approve
                  </button>
                  <button
                    onClick={() => handleRespondRequest(req.id, 'deny')}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 text-gray-800 dark:text-gray-200"
                  >
                    Deny
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Screen Time & Limits */}
        <section className="bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700">
          <div className="flex justify-between items-center mb-6">
            <h2 className="text-xl font-semibold">Screen Time &amp; Limits</h2>
            <button
              onClick={handleUpdateChildSettings}
              disabled={savingSettings}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors"
            >
              {savingSettings ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
          <div className="grid md:grid-cols-2 gap-6">
            <div>
              <label className="block text-sm font-medium mb-2">Daily Screen Time Limit (Minutes)</label>
              <input
                type="number"
                min={0}
                value={dailyLimitMins}
                onChange={(e) => setDailyLimitMins(Number(e.target.value))}
                className="w-full px-4 py-2 border rounded-lg bg-gray-50 dark:bg-gray-900 dark:border-gray-700"
              />
              <p className="text-xs text-gray-500 mt-1">Set to 0 for unlimited. App locks when the limit is reached.</p>
            </div>
            <div>
              <label className="block text-sm font-medium mb-2">Bedtime Lock (24h format)</label>
              <input
                type="time"
                value={bedtime}
                onChange={(e) => setBedtime(e.target.value)}
                className="w-full px-4 py-2 border rounded-lg bg-gray-50 dark:bg-gray-900 dark:border-gray-700"
              />
              <p className="text-xs text-gray-500 mt-1">e.g. 20:00. Leave blank for no bedtime.</p>
            </div>
          </div>
          {message.text && message.text.includes('Settings') && (
            <p className={`mt-4 text-sm font-medium ${message.type === 'error' ? 'text-red-500' : 'text-green-500'}`}>
              {message.text}
            </p>
          )}
        </section>

        {/* Channel Management */}
        <section className="bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700">
          <h2 className="text-xl font-semibold mb-4">Add Channels for {selectedChild.name}</h2>
          <form onSubmit={handleAddChannel} className="flex gap-4 mb-3">
            <input
              type="text"
              value={newChannel}
              onChange={(e) => setNewChannel(e.target.value)}
              placeholder="Search channel name (e.g. Blippi, National Geographic Kids) or @handle"
              disabled={loadingChannel}
              className="flex-1 px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-900 dark:border-gray-700"
            />
            <button
              type="submit"
              disabled={loadingChannel || !newChannel.trim()}
              className="px-6 py-2 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-medium rounded-lg transition-colors"
            >
              {loadingChannel ? 'Adding...' : 'Allow Channel'}
            </button>
          </form>

          {/* Live YouTube Channel Search Results */}
          {(searchingChannels || searchResults.length > 0) && (
            <div className="mb-6 border border-gray-200 dark:border-gray-700 rounded-xl overflow-hidden divide-y divide-gray-100 dark:divide-gray-700 bg-gray-50 dark:bg-gray-900">
              {searchingChannels ? (
                <div className="p-4 text-sm text-gray-500">Searching YouTube channels...</div>
              ) : (
                searchResults.map((result) => {
                  const alreadyAdded = channels.some((c) => c.channelId === result.channelId || c.id === result.channelId);
                  const isAdding = addingChannelId === result.channelId;
                  return (
                    <div
                      key={result.channelId}
                      className="flex items-center gap-3 p-3 hover:bg-white dark:hover:bg-gray-800 transition-colors"
                    >
                      {result.thumbnail ? (
                        <img
                          src={result.thumbnail}
                          alt={result.title}
                          className="w-11 h-11 rounded-full object-cover flex-shrink-0"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-full bg-gray-300 dark:bg-gray-700 flex-shrink-0" />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm truncate">{result.title}</p>
                        {result.description && (
                          <p className="text-xs text-gray-500 truncate mt-0.5">{result.description}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={alreadyAdded || isAdding}
                        onClick={() => handleAllowSearchResult(result)}
                        className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors flex-shrink-0 ${
                          alreadyAdded
                            ? 'bg-gray-200 dark:bg-gray-700 text-gray-500 cursor-default'
                            : 'bg-green-600 hover:bg-green-700 text-white disabled:opacity-50'
                        }`}
                      >
                        {alreadyAdded ? 'Added ✓' : isAdding ? 'Adding...' : '+ Allow'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {message.text && !message.text.includes('Settings') && (
            <div className={`p-4 mb-6 rounded-lg text-sm flex justify-between items-center ${message.type === 'error' ? 'bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-400' : message.type === 'info' ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/20 dark:text-blue-400' : 'bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-400'}`}>
              <span>{message.text}</span>
              {message.onUndo && (
                <button onClick={message.onUndo} className="font-semibold underline ml-4 hover:opacity-80">
                  Undo
                </button>
              )}
            </div>
          )}

          <h3 className="font-semibold text-lg mb-4">Approved Channels</h3>
          {channels.length === 0 ? (
            <p className="text-gray-500 text-sm">No channels approved yet. Add one above!</p>
          ) : (
            <div className="flex flex-col gap-3">
              {channels.map((channel) => (
                <div key={channel.id} className="flex justify-between items-center p-4 bg-gray-50 dark:bg-gray-900 rounded-lg border border-gray-100 dark:border-gray-700">
                  <p className="font-medium">{channel.channelTitle || channel.channelId}</p>
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleOpenVideoManager(channel.channelId)}
                      className="px-3 py-1 text-sm text-blue-600 bg-blue-50 dark:bg-blue-900/20 rounded hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors"
                    >
                      Manage Videos
                    </button>
                    <button
                      onClick={() => handleRemoveChannel(channel)}
                      className="text-red-500 hover:text-red-700 font-medium text-sm transition-colors px-2 py-1 rounded hover:bg-red-50 dark:hover:bg-red-900/20"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Allow Specific Videos (Single-Video Whitelist + Search) */}
        <section className="bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700">
          <h2 className="text-xl font-semibold mb-1">Allow Specific Videos for {selectedChild.name}</h2>
          <p className="text-xs text-gray-500 mb-4">
            Search any YouTube video by name or paste a YouTube URL/ID to allow only that video without approving its whole channel.
          </p>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleAllowVideo(videoQuery, 'video');
            }}
            className="flex gap-4 mb-3"
          >
            <input
              type="text"
              value={videoQuery}
              onChange={(e) => setVideoQuery(e.target.value)}
              placeholder="Search video name or paste YouTube URL (e.g. https://youtu.be/...)"
              disabled={Boolean(addingVideoId)}
              className="flex-1 px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-900 dark:border-gray-700"
            />
            <button
              type="submit"
              disabled={Boolean(addingVideoId) || !videoQuery.trim()}
              className="px-6 py-2 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-medium rounded-lg transition-colors"
            >
              {addingVideoId ? 'Adding...' : 'Allow Video'}
            </button>
          </form>

          {(searchingVideos || videoSearchError || videoSearchResults.length > 0) && (
            <div className="mb-6 border border-gray-200 dark:border-gray-700 rounded-xl overflow-hidden divide-y divide-gray-100 dark:divide-gray-700 bg-gray-50 dark:bg-gray-900">
              {searchingVideos ? (
                <div className="p-4 text-sm text-gray-500">Searching YouTube videos...</div>
              ) : videoSearchError ? (
                <div className="p-4 text-sm text-red-500">{videoSearchError}</div>
              ) : (
                videoSearchResults.map((result) => {
                  const alreadyAllowed = allowedVideos.some((v) => v.videoId === result.videoId);
                  const isAdding = addingVideoId === result.videoId;
                  return (
                    <div
                      key={result.videoId}
                      className="flex items-center gap-3 p-3 hover:bg-white dark:hover:bg-gray-800 transition-colors"
                    >
                      {result.thumbnail ? (
                        <img
                          src={result.thumbnail}
                          alt={result.title}
                          className="w-20 h-12 rounded object-cover flex-shrink-0"
                        />
                      ) : (
                        <div className="w-20 h-12 rounded bg-gray-300 dark:bg-gray-700 flex-shrink-0" />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm truncate">{result.title}</p>
                        <p className="text-xs text-gray-500 truncate mt-0.5">{result.channelTitle}</p>
                      </div>
                      <button
                        type="button"
                        disabled={alreadyAllowed || isAdding}
                        onClick={() => handleAllowVideo(result.videoId, result.title)}
                        className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors flex-shrink-0 ${
                          alreadyAllowed
                            ? 'bg-gray-200 dark:bg-gray-700 text-gray-500 cursor-default'
                            : 'bg-green-600 hover:bg-green-700 text-white disabled:opacity-50'
                        }`}
                      >
                        {alreadyAllowed ? 'Allowed ✓' : isAdding ? 'Adding...' : '+ Allow'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}

          <h3 className="font-semibold text-lg mb-3">Individually Allowed Videos</h3>
          {allowedVideos.length === 0 ? (
            <p className="text-gray-500 text-sm">No single videos added yet. Search or paste a YouTube link above!</p>
          ) : (
            <div className="flex flex-col gap-3">
              {allowedVideos.map((video) => (
                <div
                  key={video.videoId}
                  className="flex items-center gap-3 p-3 bg-gray-50 dark:bg-gray-900 rounded-lg border border-gray-100 dark:border-gray-700"
                >
                  {video.thumbnail && (
                    <img
                      src={video.thumbnail}
                      alt={video.title}
                      className="w-20 h-12 rounded object-cover flex-shrink-0"
                    />
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-sm truncate">{video.title}</p>
                    <div className="flex items-center gap-2 mt-0.5">
                      <p className="text-xs text-gray-500 truncate">{video.channelTitle}</p>
                      {video.moderationStatus && video.moderationStatus !== 'safe_candidate' && (
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                            video.moderationStatus === 'high_risk'
                              ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'
                              : 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300'
                          }`}
                        >
                          {video.moderationStatus === 'high_risk' ? 'High Risk' : 'Needs Review'}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={() => handleRemoveAllowedVideo(video.videoId)}
                    className="text-red-500 hover:text-red-700 font-medium text-sm transition-colors px-2 py-1 rounded hover:bg-red-50 dark:hover:bg-red-900/20 flex-shrink-0"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Curated Playlists */}
        <section className="bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700">
          <h2 className="text-xl font-semibold mb-1">Curated Playlists</h2>
          <p className="text-xs text-gray-500 mb-4">
            Group approved videos into folders like &ldquo;Bedtime Stories&rdquo;, &ldquo;Science&rdquo;, or &ldquo;Homework&rdquo;.
          </p>
          <form onSubmit={handleCreatePlaylist} className="flex gap-3 mb-4">
            <input
              type="text"
              value={newPlaylistName}
              onChange={(e) => setNewPlaylistName(e.target.value)}
              placeholder="e.g. Bedtime Stories"
              className="flex-1 px-4 py-2 border rounded-lg dark:bg-gray-900 dark:border-gray-700"
            />
            <button
              type="submit"
              disabled={!newPlaylistName.trim()}
              className="px-5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium rounded-lg text-sm"
            >
              Create Playlist
            </button>
          </form>
          {playlists.length === 0 ? (
            <p className="text-sm text-gray-500">No playlists yet.</p>
          ) : (
            <div className="space-y-3">
              {playlists.map((pl) => (
                <div key={pl.id} className="p-4 rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-700">
                  <div className="flex items-center justify-between mb-2">
                    <p className="font-semibold text-sm">{pl.name} <span className="text-xs font-normal text-gray-500">({pl.videoIds.length} videos)</span></p>
                    <button
                      onClick={() => handleDeletePlaylist(pl.id)}
                      className="text-xs text-red-500 hover:text-red-700 font-medium"
                    >
                      Delete
                    </button>
                  </div>
                  {allowedVideos.length > 0 && (
                    <select
                      defaultValue=""
                      onChange={(e) => {
                        if (e.target.value) {
                          handleAddVideoToPlaylist(pl.id, e.target.value);
                          e.target.value = '';
                        }
                      }}
                      className="w-full text-xs px-3 py-1.5 rounded border bg-white dark:bg-gray-800 dark:border-gray-700"
                    >
                      <option value="">+ Add an individually allowed video...</option>
                      {allowedVideos.map((v) => (
                        <option key={v.videoId} value={v.videoId}>{v.title}</option>
                      ))}
                    </select>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Learning Diversity & AI Parent Assistant */}
        <section className="grid md:grid-cols-2 gap-6">
          <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold">Learning Diversity Score</h2>
              {insights && (
                <span className="text-xl font-bold text-blue-600 dark:text-blue-400">
                  {insights.approvedDiversity.score}/100
                </span>
              )}
            </div>
            {loadingInsights ? (
              <p className="text-sm text-gray-500">Calculating insights...</p>
            ) : !insights ? (
              <p className="text-sm text-gray-500">Insights will appear once your backend is updated.</p>
            ) : (
              <div className="space-y-3">
                <div className="flex justify-between text-xs text-gray-500">
                  <span>Educational share: {Math.round(insights.approvedDiversity.educationalRatio * 100)}%</span>
                  <span>
                    {insights.flaggedForReviewCount > 0 ? (
                      <span className="text-yellow-600 dark:text-yellow-400 font-semibold">
                        {insights.flaggedForReviewCount} flagged for review
                      </span>
                    ) : (
                      <span className="text-green-600 dark:text-green-400 font-medium">0 flagged</span>
                    )}
                  </span>
                </div>
                <div className="space-y-2">
                  {Object.entries(insights.approvedDiversity.distribution)
                    .filter(([, count]) => count > 0)
                    .map(([cat, count]) => {
                      const pct = insights.approvedDiversity.totalVideos > 0
                        ? Math.round((count / insights.approvedDiversity.totalVideos) * 100)
                        : 0;
                      return (
                        <div key={cat}>
                          <div className="flex justify-between text-xs mb-1 capitalize">
                            <span>{cat.replace(/_/g, ' ')}</span>
                            <span className="text-gray-500">{count} ({pct}%)</span>
                          </div>
                          <div className="h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                            <div className="h-full bg-blue-500 rounded-full" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                </div>
                <p className="text-xs text-gray-500 pt-1">{insights.approvedDiversity.recommendation}</p>
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700 flex flex-col">
            <h2 className="text-lg font-semibold mb-1">AI Parent Assistant</h2>
            <p className="text-xs text-gray-500 mb-3">Ask read-only questions about {selectedChild.name}&apos;s activity, safety flags, and balance.</p>
            <div className="flex flex-wrap gap-1.5 mb-3">
              {[
                'Any flagged videos to review?',
                'Which channels were watched most?',
                'How is the learning balance?',
                'How much screen time?',
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handleAskAssistant(preset)}
                  className="text-[11px] px-2.5 py-1 rounded-full bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors"
                >
                  {preset}
                </button>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAskAssistant();
              }}
              className="flex gap-2 mb-3"
            >
              <input
                type="text"
                value={assistantQuestion}
                onChange={(e) => setAssistantQuestion(e.target.value)}
                placeholder="Ask a question..."
                className="flex-1 px-3 py-2 text-sm border rounded-lg bg-gray-50 dark:bg-gray-900 dark:border-gray-700"
              />
              <button
                type="submit"
                disabled={assistantLoading || assistantQuestion.trim().length < 3}
                className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-lg"
              >
                {assistantLoading ? '...' : 'Ask'}
              </button>
            </form>
            {assistantError && <p className="text-xs text-red-500 mb-2">{assistantError}</p>}
            {assistantReply && (
              <div className="p-3 bg-gray-50 dark:bg-gray-900 rounded-lg border border-gray-100 dark:border-gray-700 text-sm">
                <p className="leading-relaxed">{assistantReply.answer}</p>
                {assistantReply.citations?.length > 0 && (
                  <p className="text-[11px] text-gray-500 mt-2">
                    Sources: {assistantReply.citations.map((c) => `${c.type}:${c.id}`).join(', ')}
                  </p>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Watch History */}
        <section className="bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700">
          <h2 className="text-xl font-semibold mb-4">Watch History</h2>
          {loadingHistory ? (
            <div className="py-8 text-center text-gray-500">Loading...</div>
          ) : watchHistory.length === 0 ? (
            <p className="text-gray-500">No history yet.</p>
          ) : (
            <div className="flex flex-col gap-3">
              {watchHistory.map((item, idx) => (
                <div key={`${item.videoId}-${idx}`} className="flex gap-4 items-center p-3 bg-gray-50 dark:bg-gray-900 rounded-lg">
                  {item.thumbnail && (
                    <img src={item.thumbnail} alt={item.title} className="w-24 h-16 object-cover rounded flex-shrink-0" />
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-sm truncate">{item.title}</p>
                    <p className="text-xs text-gray-500 mt-1">{item.channelTitle}</p>
                  </div>
                  <div className="text-xs text-gray-400 flex-shrink-0">
                    {new Date(item.timestamp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      {/* Manage Videos Modal */}
      {managingChannelId && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50" onClick={() => setManagingChannelId(null)}>
          <div className="bg-white dark:bg-gray-800 w-full max-w-3xl max-h-[80vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="p-6 border-b border-gray-200 dark:border-gray-700 flex justify-between items-center">
              <div>
                <h2 className="text-xl font-bold">Manage Videos</h2>
                <p className="text-sm text-gray-500">Hide specific videos you don&apos;t want your child to see.</p>
              </div>
              <button onClick={() => setManagingChannelId(null)} className="text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 text-2xl font-bold w-8 h-8 flex items-center justify-center rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors">
                &times;
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6">
              {loadingVideos ? (
                <p className="text-center text-gray-500 py-8">Loading videos...</p>
              ) : channelVideos.length === 0 ? (
                <p className="text-center text-gray-500 py-8">No videos found for this channel.</p>
              ) : (
                <div className="grid gap-4">
                  {channelVideos.map((video) => (
                    <div
                      key={video.id}
                      className={`flex gap-4 items-center p-3 rounded-lg border transition-colors ${video.isHidden ? 'bg-red-50 border-red-100 dark:bg-red-900/20 dark:border-red-900 opacity-70' : 'bg-gray-50 border-gray-100 dark:bg-gray-900 dark:border-gray-700'}`}
                    >
                      <img
                        src={video.thumbnails?.medium?.url || ''}
                        alt={video.title}
                        className="w-32 h-20 object-cover rounded flex-shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <p className={`font-medium text-sm line-clamp-2 ${video.isHidden ? 'text-red-900 dark:text-red-300' : ''}`}>
                          {video.title}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 mt-2">
                          {video.isHidden && (
                            <span className="text-xs font-bold text-red-600 bg-red-100 dark:bg-red-900/40 px-2 py-0.5 rounded">
                              HIDDEN
                            </span>
                          )}
                          {video.moderation?.status && video.moderation.status !== 'safe_candidate' && (
                            <span
                              className={`text-xs font-semibold px-2 py-0.5 rounded ${
                                video.moderation.status === 'high_risk'
                                  ? 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                                  : 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300'
                              }`}
                            >
                              {video.moderation.status === 'high_risk' ? 'High Risk' : 'Needs Review'}
                            </span>
                          )}
                        </div>
                        {video.moderation?.status &&
                          video.moderation.status !== 'safe_candidate' &&
                          video.moderation.reasons &&
                          video.moderation.reasons.length > 0 && (
                            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 line-clamp-1">
                              {video.moderation.reasons[0]}
                            </p>
                          )}
                      </div>
                      <button
                        onClick={() => toggleVideoVisibility(video.id, video.isHidden)}
                        className={`px-4 py-2 rounded font-medium text-sm transition-colors flex-shrink-0 ${video.isHidden ? 'bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200 hover:bg-gray-300' : 'bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 hover:bg-red-200'}`}
                      >
                        {video.isHidden ? 'Unhide' : 'Hide'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
