const { google } = require('googleapis');
require('dotenv').config();


const youtube = google.youtube({
  version: 'v3',
  auth: process.env.YOUTUBE_API_KEY,
});

/**
 * Resolves a YouTube channel handle or ID to a canonical Channel ID.
 */
async function resolveChannelId(query) {
  try {
    // If it's a handle (starts with @)
    if (query.startsWith('@')) {
      const response = await youtube.search.list({
        part: 'snippet',
        q: query,
        type: 'channel',
        maxResults: 1
      });
      if (response.data.items && response.data.items.length > 0) {
        return response.data.items[0].snippet.channelId;
      }
      return null;
    }

    // Direct channel ID check
    const response = await youtube.channels.list({
      part: 'id,snippet',
      id: query
    });
    if (response.data.items && response.data.items.length > 0) {
      return response.data.items[0].id;
    }
    return null;
  } catch (error) {
    console.error('Error resolving channel ID:', error);
    throw error;
  }
}

/**
 * Fetches a single page of video IDs from a channel's uploads playlist.
 * Returns { videoIds, nextPageToken, uploadsPlaylistId } for cursor-based infinite scroll.
 */
async function fetchChannelVideosPage(channelId, pageToken = undefined, maxResults = 50, knownPlaylistId = null) {
  try {
    let uploadsPlaylistId = knownPlaylistId;
    if (!uploadsPlaylistId) {
      const channelRes = await youtube.channels.list({
        part: 'contentDetails',
        id: channelId,
      });
      if (!channelRes.data.items || channelRes.data.items.length === 0) {
        return { videoIds: [], nextPageToken: null, uploadsPlaylistId: null };
      }
      uploadsPlaylistId = channelRes.data.items[0].contentDetails.relatedPlaylists.uploads;
    }

    const batchSize = Math.min(50, Math.max(1, maxResults));
    const playlistRes = await youtube.playlistItems.list({
      part: 'snippet',
      playlistId: uploadsPlaylistId,
      maxResults: batchSize,
      ...(pageToken ? { pageToken } : {}),
    });

    const items = playlistRes.data.items || [];
    const videoIds = items
      .map((item) => item.snippet?.resourceId?.videoId)
      .filter(Boolean);

    return {
      videoIds,
      nextPageToken: playlistRes.data.nextPageToken || null,
      uploadsPlaylistId,
    };
  } catch (error) {
    console.error('Error fetching channel videos page:', error);
    throw error;
  }
}

/**
 * Fetches recent video IDs from a channel's uploads playlist.
 * Automatically paginates via nextPageToken when maxResults > 50.
 */
async function fetchChannelVideos(channelId, maxResults = 50) {
  try {
    // First get the 'uploads' playlist ID for the channel
    const channelRes = await youtube.channels.list({
      part: 'contentDetails',
      id: channelId
    });

    if (!channelRes.data.items || channelRes.data.items.length === 0) {
      return [];
    }

    const uploadsPlaylistId = channelRes.data.items[0].contentDetails.relatedPlaylists.uploads;
    const videoIds = [];
    let pageToken = undefined;

    while (videoIds.length < maxResults) {
      const batchSize = Math.min(50, maxResults - videoIds.length);
      const playlistRes = await youtube.playlistItems.list({
        part: 'snippet',
        playlistId: uploadsPlaylistId,
        maxResults: batchSize,
        ...(pageToken ? { pageToken } : {}),
      });

      const items = playlistRes.data.items || [];
      for (const item of items) {
        const vid = item.snippet?.resourceId?.videoId;
        if (vid) videoIds.push(vid);
      }

      pageToken = playlistRes.data.nextPageToken;
      if (!pageToken || items.length === 0) break;
    }

    return videoIds;
  } catch (error) {
    console.error('Error fetching channel videos:', error);
    throw error;
  }
}

/**
 * Parses ISO 8601 duration (e.g. PT1M2S) to seconds.
 */
function parseDurationToSeconds(duration) {
  const match = duration.match(/PT(\d+H)?(\d+M)?(\d+S)?/);
  if (!match) return 0;
  const hours = (parseInt(match[1]) || 0);
  const minutes = (parseInt(match[2]) || 0);
  const seconds = (parseInt(match[3]) || 0);
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Fetches video details and filters out Shorts based on KidTube logic.
 * Layer 1: Duration <= 61s (if disableShorts is true)
 * Layer 3: Tags / Title containing #shorts
 */
async function filterAndGetVideos(videoIds, disableShorts = true, blockedCategoryIds = [], blockedKeywords = []) {
  if (!videoIds || videoIds.length === 0) return [];



  try {
    // YouTube videos.list accepts max 50 IDs per request — chunk them cleanly
    const allItems = [];
    for (let i = 0; i < videoIds.length; i += 50) {
      const chunk = videoIds.slice(i, i + 50);
      const res = await youtube.videos.list({
        part: 'snippet,contentDetails',
        id: chunk.join(',')
      });
      if (res.data.items) allItems.push(...res.data.items);
    }

    const candidateVideos = [];

    for (const video of allItems) {
      const categoryId = video.snippet.categoryId;
      const durationStr = video.contentDetails.duration;
      const durationSecs = parseDurationToSeconds(durationStr);
      
      const title = (video.snippet.title || '').toLowerCase();
      const description = (video.snippet.description || '').toLowerCase();
      const tags = (video.snippet.tags || []).map(t => t.toLowerCase());

      const isShortDuration = durationSecs <= 61;
      const hasShortsTag = tags.includes('#shorts') || tags.includes('shorts') || tags.includes('#short');
      const hasShortsInTitleDesc = title.includes('#shorts') || description.includes('#shorts');
      const isBlockedCategory = blockedCategoryIds.includes(categoryId);
      
      const containsBlockedKeyword = blockedKeywords.some(kw => 
        title.includes(kw.toLowerCase()) || description.includes(kw.toLowerCase())
      );

      // If any shorts criteria met (and disableShorts is true), category is blocked, or keyword matches, skip it
      const isShort = isShortDuration || hasShortsTag || hasShortsInTitleDesc;
      if ((disableShorts && isShort) || isBlockedCategory || containsBlockedKeyword) {
        continue;
      }
      
      candidateVideos.push({ video, isShort });
    }

    // --- FORMAT APPROVED VIDEOS ---
    const approvedVideos = candidateVideos.map(({ video, isShort }) => ({
      videoId: video.id || '',
      title: video.snippet.title || '',
      description: video.snippet.description || '',
      thumbnails: video.snippet.thumbnails || {},
      channelId: video.snippet.channelId || '',
      channelTitle: video.snippet.channelTitle || 'Unknown Channel',
      categoryId: video.snippet.categoryId || '',
      duration: parseDurationToSeconds(video.contentDetails.duration) || 0,
      isShort,
      publishedAt: video.snippet.publishedAt || new Date().toISOString()
    }));

    return approvedVideos;
  } catch (error) {
    console.error('Error fetching video details:', error);
    throw error;
  }
}

/**
 * Searches YouTube for channels matching a free-text query (e.g. "Blippi").
 */
async function searchChannels(query, maxResults = 6) {
  try {
    const response = await youtube.search.list({
      part: 'snippet',
      q: query,
      type: 'channel',
      maxResults,
    });
    return (response.data.items || []).map((item) => ({
      channelId: item.snippet.channelId || item.id?.channelId || '',
      title: item.snippet.title || '',
      description: item.snippet.description || '',
      thumbnail:
        item.snippet.thumbnails?.medium?.url ||
        item.snippet.thumbnails?.default?.url ||
        '',
    })).filter((c) => c.channelId);
  } catch (error) {
    console.error('Error searching channels:', error);
    throw error;
  }
}

/**
 * Extracts a canonical YouTube video ID from a URL or raw ID string.
 * Supports: watch?v=, youtu.be/, /shorts/, /embed/, or a raw 11-char ID.
 */
function extractVideoId(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = parsed.pathname.slice(1).split('/')[0];
      return /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
    }
    if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
      const vParam = parsed.searchParams.get('v');
      if (vParam && /^[A-Za-z0-9_-]{6,20}$/.test(vParam)) return vParam;
      const match = parsed.pathname.match(/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{6,20})/);
      if (match) return match[1];
    }
  } catch {
    // Not a URL — fall through
  }
  return null;
}

/**
 * Searches YouTube for individual videos matching a free-text query (safeSearch: strict).
 */
async function searchVideos(query, maxResults = 6) {
  try {
    const response = await youtube.search.list({
      part: 'snippet',
      q: query,
      type: 'video',
      safeSearch: 'strict',
      maxResults,
    });
    return (response.data.items || [])
      .map((item) => ({
        videoId: item.id?.videoId || '',
        title: item.snippet?.title || '',
        channelId: item.snippet?.channelId || '',
        channelTitle: item.snippet?.channelTitle || 'Unknown Channel',
        description: item.snippet?.description || '',
        publishedAt: item.snippet?.publishedAt || '',
        thumbnail:
          item.snippet?.thumbnails?.medium?.url ||
          item.snippet?.thumbnails?.default?.url ||
          '',
      }))
      .filter((v) => v.videoId);
  } catch (error) {
    console.error('Error searching videos:', error);
    throw error;
  }
}

module.exports = {
  resolveChannelId,
  searchChannels,
  searchVideos,
  extractVideoId,
  fetchChannelVideos,
  fetchChannelVideosPage,
  filterAndGetVideos
};
