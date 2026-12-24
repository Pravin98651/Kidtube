export interface VideoLike {
  videoId?: string;
  title?: string;
  duration?: number;
  isShort?: boolean;
  publishedAt?: string;
}

export interface ChildLockConfig {
  dailyLimitMins?: number;
  bedtime?: string;
}

/**
 * Formats duration in seconds to H:MM:SS or M:SS.
 */
export function formatDuration(secs?: number): string {
  if (!secs || secs <= 0) return '';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/**
 * Formats an ISO timestamp as a compact relative time string (e.g. "3h ago", "2d ago").
 */
export function formatRelativeTime(isoDate?: string, nowMs: number = Date.now()): string {
  if (!isoDate) return 'Recent';
  const diffMs = nowMs - new Date(isoDate).getTime();
  if (Number.isNaN(diffMs) || diffMs < 0) return 'Recent';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

/**
 * Identifies whether a video should be classified as a YouTube Short.
 */
export function isShortVideo(v: VideoLike): boolean {
  return (
    Boolean(v.isShort) ||
    (typeof v.duration === 'number' && v.duration > 0 && v.duration <= 61) ||
    /#shorts?\b/i.test(v.title || '')
  );
}

/**
 * Evaluates whether a child profile is locked due to daily screen-time limit or bedtime.
 * Note: dailyLimitMins === 0 (or unset) means unlimited screen time.
 */
export function isChildLocked(
  child: ChildLockConfig | null | undefined,
  timeSpentToday: number,
  now: Date = new Date()
): boolean {
  if (!child) return false;
  if (typeof child.dailyLimitMins === 'number' && child.dailyLimitMins > 0 && timeSpentToday >= child.dailyLimitMins) {
    return true;
  }
  if (child.bedtime && child.bedtime.length === 5) {
    const currentStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
    if (currentStr >= child.bedtime) return true;
  }
  return false;
}

/**
 * Strict URL allowlist for native Android/iOS WebView playback.
 * Permits ONLY the player wrapper page and the currently selected video's embed URL.
 */
export function isAllowedYoutubeEmbedUrl(url: string | undefined, videoId: string): boolean {
  if (!url || !videoId) return false;
  if (url === 'about:blank' || url.startsWith('data:')) return true;
  if (url.startsWith('https://lonelycpp.github.io/react-native-youtube-iframe/')) return true;
  if (
    url.startsWith(`https://www.youtube.com/embed/${videoId}`) ||
    url.startsWith(`https://www.youtube-nocookie.com/embed/${videoId}`)
  ) {
    return true;
  }
  return false;
}
