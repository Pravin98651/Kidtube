const router = require('express').Router();
const { db, admin } = require('../firebase');
const youtube = require('../youtube');
const authenticate = require('../middleware/authenticate');
const { requireParent, requireParentOrChild, requireChildAccess } = require('../middleware/authorize');
const { evaluateVideoSafety } = require('../services/moderation');
const { classifyEducationalCategory } = require('../services/intelligence');
const {
  getSharedChannelVideos,
  setSharedChannelVideos,
  invalidateSharedChannel,
  invalidateAllSharedChannels,
  getAccountVersion,
  publishStateChange,
} = require('../services/liveState');
const {
  validateBody,
  validateQuery,
  validateParams,
  strictId,
  strictInt,
  strictQueryInt,
  strictEnum,
  strictString,
} = require('../middleware/validate');

// Bounded in-memory LRU/TTL cache so repeated feed loads respond immediately without hammering Firestore.
// Explicitly invalidated on channel/video/hidden/load-more/sync mutations, so a 30-min TTL is safe.
const FEED_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_FEED_CACHE_ENTRIES = 100;
const MAX_VIDEOS_PER_CHANNEL_QUERY = 150;
const feedCache = new Map();

function setFeedCache(key, data) {
  if (feedCache.has(key)) feedCache.delete(key);
  while (feedCache.size >= MAX_FEED_CACHE_ENTRIES) {
    const oldestKey = feedCache.keys().next().value;
    feedCache.delete(oldestKey);
  }
  feedCache.set(key, { data, expiresAt: Date.now() + FEED_CACHE_TTL_MS });
}

function encodeCursor(video) {
  return Buffer.from(
    JSON.stringify({ publishedAt: video.publishedAt || '', videoId: video.videoId || video.id || '' }),
    'utf8'
  ).toString('base64url');
}

function decodeCursor(cursorStr) {
  if (!cursorStr || typeof cursorStr !== 'string') return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursorStr, 'base64url').toString('utf8'));
    if (parsed && typeof parsed.publishedAt === 'string' && typeof parsed.videoId === 'string') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function invalidateChildFeedCache(uid, childId) {
  const prefix = `${uid}:${childId}:`;
  for (const key of feedCache.keys()) {
    if (key.startsWith(prefix)) feedCache.delete(key);
  }
}

function invalidateAllFeedCaches() {
  feedCache.clear();
  invalidateAllSharedChannels();
}

// GET /api/videos?childId=xxx[&offset=0&limit=20] — PARENT or CHILD: fetch videos sorted by publishedAt
router.get(
  '/',
  authenticate,
  requireParentOrChild,
  validateQuery({
    childId: strictId({ required: true }),
    channelId: strictId({ required: false, allowEmpty: true }),
    includeHidden: strictEnum(['true', 'false'], { required: false }),
    offset: strictQueryInt({ required: false, min: 0, max: 10000 }),
    limit: strictQueryInt({ required: false, min: 1, max: 100 }),
    cursor: strictString({ required: false, min: 1, max: 300 }),
  }),
  requireChildAccess('query'),
  async (req, res) => {
    const { childId, includeHidden, channelId, offset: offsetParam, limit: limitParam, cursor: cursorParam } = req.query;
    const isPaginated = offsetParam !== undefined || limitParam !== undefined || cursorParam !== undefined;
    const offset = offsetParam !== undefined ? offsetParam : 0;
    const limit = limitParam !== undefined ? limitParam : 20;
    const decodedCursor = cursorParam ? decodeCursor(cursorParam) : null;
    if (cursorParam && !decodedCursor) {
      return res.status(400).json({
        error: 'Validation failed.',
        details: [{ field: 'cursor', message: 'Invalid pagination cursor.' }],
      });
    }
    const cacheKey = `${req.user.uid}:${childId}:${channelId || 'all'}:${includeHidden || 'false'}`;

    const sendResponse = (allVideos) => {
      const etag = `W/"feed-${getAccountVersion(req.user.uid)}-${childId}-${offset}-${limit}-${includeHidden || 'false'}-${allVideos.length}"`;
      res.set('ETag', etag);
      res.set('Cache-Control', 'no-cache');
      if (req.headers['if-none-match'] === etag) {
        return res.status(304).end();
      }
      if (isPaginated) {
        let startIdx = offset;
        if (decodedCursor) {
          const idx = allVideos.findIndex(
            (v) =>
              (v.publishedAt || '') < decodedCursor.publishedAt ||
              ((v.publishedAt || '') === decodedCursor.publishedAt &&
                (v.videoId || v.id || '') < decodedCursor.videoId)
          );
          startIdx = idx === -1 ? allVideos.length : idx;
        }
        const page = allVideos.slice(startIdx, startIdx + limit);
        const hasMore = startIdx + limit < allVideos.length;
        const nextCursor = hasMore && page.length > 0 ? encodeCursor(page[page.length - 1]) : null;
        return res.status(200).json({
          videos: page,
          hasMore,
          nextCursor,
          total: allVideos.length,
        });
      }
      return res.status(200).json(allVideos);
    };

  const cached = feedCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return sendResponse(cached.data);
  }

  try {
    const childRef = req.childRef;
    const childDoc = req.childDoc;
    const [subsSnapshot, allowedSnap] = await Promise.all([
      childRef.collection('subscriptions').get(),
      childRef.collection('allowedVideos').get(),
    ]);

    const hiddenVideos = childDoc.data().hiddenVideos || [];
    const hiddenSet = new Set(hiddenVideos);
    const subscribedChannelIds = subsSnapshot.docs.map((doc) => doc.id);
    const allowedVideoIds = allowedSnap.docs.map((doc) => doc.id);

    let targetChannelIds = subscribedChannelIds;
    // If a specific channelId is requested, ensure the child is subscribed to it
    if (req.query.channelId) {
      if (subscribedChannelIds.includes(req.query.channelId)) {
        targetChannelIds = [req.query.channelId];
      } else {
        return res.status(403).json({ error: 'Child is not subscribed to this channel.' });
      }
    }

    if (targetChannelIds.length === 0 && allowedVideoIds.length === 0) return sendResponse([]);

    // Fetch videos for subscribed channels using the SHARED per-channel cache
    // (1 cached copy serves ALL families following a channel; capped per channel on cache miss)
    const videoLists = await Promise.all(
      targetChannelIds.map(async (cid) => {
        const cachedChannel = getSharedChannelVideos(cid);
        if (cachedChannel) return cachedChannel;
        const snapshot = await db
          .collection('videos')
          .where('channelId', '==', cid)
          .limit(MAX_VIDEOS_PER_CHANNEL_QUERY)
          .get();
        const lightList = snapshot.docs.map((doc) => {
          const { description: _desc, ...lightVideo } = doc.data();
          return { id: doc.id, ...lightVideo };
        });
        setSharedChannelVideos(cid, lightList);
        return lightList;
      })
    );

    const seenIds = new Set();
    const videos = [];
    for (const channelVideos of videoLists) {
      for (const video of channelVideos) {
        if (seenIds.has(video.id)) continue;
        seenIds.add(video.id);
        const isHidden = hiddenSet.has(video.id);
        if (includeHidden === 'true' || !isHidden) {
          videos.push({ ...video, isHidden });
        }
      }
    }

    // Merge individually allowed videos (only when not filtering to a single subscribed channel)
    if (!req.query.channelId && allowedVideoIds.length > 0) {
      const missingAllowedIds = allowedVideoIds.filter((vid) => !seenIds.has(vid));
      if (missingAllowedIds.length > 0) {
        const allowedDocs = await Promise.all(
          missingAllowedIds.map((vid) => db.collection('videos').doc(vid).get())
        );
        for (const doc of allowedDocs) {
          if (!doc.exists) continue;
          const video = { id: doc.id, ...doc.data() };
          seenIds.add(video.id);
          const isHidden = hiddenSet.has(video.id);
          if (includeHidden === 'true' || !isHidden) {
            const { description: _desc, ...lightVideo } = video;
            videos.push({ ...lightVideo, isHidden, isIndividuallyAllowed: true });
          }
        }
      }
    }

    // Stable composite ordering: newest publishedAt desc, then videoId desc
    videos.sort((a, b) => {
      const timeDiff = new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0);
      if (timeDiff !== 0) return timeDiff;
      return String(b.videoId || b.id || '').localeCompare(String(a.videoId || a.id || ''));
    });
    setFeedCache(cacheKey, videos);
    return sendResponse(videos);
  } catch (err) {
    console.error('[videos] fetch error:', err.message);
    res.status(500).json({ error: 'Failed to fetch videos.' });
  }
});

// GET /api/videos/search?q=xxx — PARENT ONLY: search YouTube videos directly (safeSearch: strict)
router.get(
  '/search',
  authenticate,
  requireParent,
  validateQuery({ q: strictString({ required: true, min: 1, max: 120 }) }),
  async (req, res) => {
    const q = req.query.q;
    if (q.length < 2) return res.status(200).json([]);
    try {
      const results = await youtube.searchVideos(q, 6);
      return res.status(200).json(results);
    } catch (err) {
      console.error('[videos] search error:', err.message);
      return res.status(500).json({ error: 'Failed to search YouTube videos.' });
    }
  }
);

// GET /api/videos/allowed?childId=xxx — PARENT ONLY: list individually allowed videos for a child
router.get(
  '/allowed',
  authenticate,
  requireParent,
  validateQuery({ childId: strictId({ required: true }) }),
  requireChildAccess('query'),
  async (req, res) => {
    try {
      const snap = await req.childRef
        .collection('allowedVideos')
        .orderBy('addedAt', 'desc')
        .get();
      return res.status(200).json(snap.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
    } catch (err) {
      console.error('[videos] list allowed error:', err.message);
      return res.status(500).json({ error: 'Failed to fetch allowed videos.' });
    }
  }
);

// POST /api/videos/allow — PARENT ONLY: allow a single video by YouTube URL or videoId
router.post(
  '/allow',
  authenticate,
  requireParent,
  validateBody({
    childId: strictId({ required: true }),
    query: strictString({ required: true, min: 6, max: 300 }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const { childId, query } = req.body;
    const videoId = youtube.extractVideoId(query);
    if (!videoId) {
      return res.status(400).json({
        error: 'Validation failed.',
        details: [{ field: 'query', message: 'Provide a valid YouTube video URL or 11-character video ID.' }],
      });
    }

    try {
      const videoRef = db.collection('videos').doc(videoId);
      const existingDoc = await videoRef.get();
      let videoData = existingDoc.exists ? existingDoc.data() : null;

      if (!videoData) {
        const fetched = await youtube.filterAndGetVideos([videoId], false, [], []);
        if (!fetched || fetched.length === 0) {
          return res.status(404).json({ error: 'Video not found on YouTube.' });
        }
        const rawVideo = fetched[0];
        const moderation = evaluateVideoSafety(rawVideo);
        const intelligence = classifyEducationalCategory(rawVideo);
        videoData = { ...rawVideo, moderation, intelligence };
        await videoRef.set(videoData, { merge: true });
      }

      const moderation = videoData.moderation || evaluateVideoSafety(videoData);
      const thumbnail =
        videoData.thumbnails?.medium?.url ||
        videoData.thumbnails?.high?.url ||
        videoData.thumbnails?.default?.url ||
        '';

      const allowedEntry = {
        videoId,
        title: videoData.title || 'Unknown Title',
        channelId: videoData.channelId || '',
        channelTitle: videoData.channelTitle || 'Unknown Channel',
        thumbnail,
        duration: videoData.duration || 0,
        isShort: Boolean(videoData.isShort),
        moderationStatus: moderation.status,
        moderationReasons: moderation.reasons || [],
        addedAt: new Date().toISOString(),
      };

      const batch = db.batch();
      batch.set(req.childRef.collection('allowedVideos').doc(videoId), allowedEntry, { merge: true });
      // Ensure it is not hidden if the parent explicitly allows it
      batch.update(req.childRef, { hiddenVideos: admin.firestore.FieldValue.arrayRemove(videoId) });
      batch.delete(req.childRef.collection('hiddenVideos').doc(videoId));
      await batch.commit();

      invalidateChildFeedCache(req.user.uid, childId);
      return res.status(200).json({ message: 'Video allowed successfully.', video: allowedEntry });
    } catch (err) {
      console.error('[videos] allow error:', err.message);
      return res.status(500).json({ error: 'Failed to allow video.' });
    }
  }
);

// DELETE /api/videos/allow/:videoId?childId=xxx — PARENT ONLY: remove an individually allowed video
router.delete(
  '/allow/:videoId',
  authenticate,
  requireParent,
  validateParams({ videoId: strictId({ required: true }) }),
  validateQuery({ childId: strictId({ required: true }) }),
  requireChildAccess('query'),
  async (req, res) => {
    const { videoId } = req.params;
    const { childId } = req.query;
    try {
      await req.childRef.collection('allowedVideos').doc(videoId).delete();
      invalidateChildFeedCache(req.user.uid, childId);
      return res.status(200).json({ success: true, message: 'Video removed from allowed list.' });
    } catch (err) {
      console.error('[videos] remove allowed error:', err.message);
      return res.status(500).json({ error: 'Failed to remove allowed video.' });
    }
  }
);

// POST /api/videos/hide — PARENT ONLY: hide a video for a child
router.post(
  '/hide',
  authenticate,
  requireParent,
  validateBody({
    childId: strictId({ required: true }),
    videoId: strictId({ required: true }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const { childId, videoId } = req.body;
    try {
      const batch = db.batch();
      batch.update(req.childRef, { hiddenVideos: admin.firestore.FieldValue.arrayUnion(videoId) });
      batch.set(
        req.childRef.collection('hiddenVideos').doc(videoId),
        { videoId, hiddenAt: new Date().toISOString() },
        { merge: true }
      );
      await batch.commit();

      invalidateChildFeedCache(req.user.uid, childId);
      res.status(200).json({ success: true });
    } catch (err) {
      console.error('[videos] hide error:', err.message);
      res.status(500).json({ error: 'Failed to hide video.' });
    }
  }
);

// POST /api/videos/unhide — PARENT ONLY: restore a hidden video for a child
router.post(
  '/unhide',
  authenticate,
  requireParent,
  validateBody({
    childId: strictId({ required: true }),
    videoId: strictId({ required: true }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const { childId, videoId } = req.body;
    try {
      const batch = db.batch();
      batch.update(req.childRef, { hiddenVideos: admin.firestore.FieldValue.arrayRemove(videoId) });
      batch.delete(req.childRef.collection('hiddenVideos').doc(videoId));
      await batch.commit();

      invalidateChildFeedCache(req.user.uid, childId);
      res.status(200).json({ success: true });
    } catch (err) {
      console.error('[videos] unhide error:', err.message);
      res.status(500).json({ error: 'Failed to unhide video.' });
    }
  }
);

// POST /api/videos/stars — PARENT or CHILD: award stars (strict integer 1–50, no coercion)
router.post(
  '/stars',
  authenticate,
  requireParentOrChild,
  validateBody({
    childId: strictId({ required: true }),
    starsToAdd: strictInt({ required: false, min: 1, max: 50 }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const parsed = req.body.starsToAdd === undefined ? 10 : req.body.starsToAdd;
    try {
      await req.childRef.update({ stars: admin.firestore.FieldValue.increment(parsed) });
      return res.status(200).json({ success: true, starsAdded: parsed });
    } catch (err) {
      console.error('[videos] stars error:', err.message);
      return res.status(500).json({ error: 'Failed to award stars.' });
    }
  }
);

// POST /api/videos/load-more — PARENT or CHILD: fetch older videos for approved channels
router.post(
  '/load-more',
  authenticate,
  requireParentOrChild,
  validateBody({
    childId: strictId({ required: true }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const { childId } = req.body;
    try {
      const subsSnapshot = await req.childRef.collection('subscriptions').get();
    const channelIds = subsSnapshot.docs.map((doc) => doc.id);

    if (channelIds.length === 0) {
      return res.status(200).json({ added: 0, hasMoreOlder: false });
    }

    let totalAdded = 0;
    let anyMoreOlder = false;

    await Promise.all(
      channelIds.map(async (channelId) => {
        try {
          const chRef = db.collection('channels').doc(channelId);
          const chDoc = await chRef.get();
          const chData = chDoc.exists ? chDoc.data() : {};
          if (chData.exhausted) return;

          let pageToken = chData.nextPageToken || undefined;
          let playlistId = chData.uploadsPlaylistId || null;
          let newVideoIds = [];
          let exhausted = false;

          // Walk up to 2 pages per channel per scroll request to get past already-indexed videos
          for (let attempt = 0; attempt < 2; attempt++) {
            const page = await youtube.fetchChannelVideosPage(channelId, pageToken, 50, playlistId);
            playlistId = page.uploadsPlaylistId || playlistId;
            pageToken = page.nextPageToken;

            if (page.videoIds.length > 0) {
              const existingSnaps = await Promise.all(
                page.videoIds.map((vid) => db.collection('videos').doc(vid).get())
              );
              const missing = page.videoIds.filter((_, idx) => !existingSnaps[idx].exists);
              newVideoIds.push(...missing);
            }

            if (!pageToken) {
              exhausted = true;
              break;
            }
            if (newVideoIds.length >= 10) break;
          }

          if (newVideoIds.length > 0) {
            const uniqueNew = Array.from(new Set(newVideoIds));
            const formatted = await youtube.filterAndGetVideos(uniqueNew, false, [], []);
            if (formatted.length > 0) {
              const batch = db.batch();
              for (const video of formatted) {
                batch.set(db.collection('videos').doc(video.videoId), video, { merge: true });
              }
              await batch.commit();
              totalAdded += formatted.length;
            }
          }

          await chRef.set(
            {
              uploadsPlaylistId: playlistId || null,
              nextPageToken: pageToken || null,
              exhausted,
            },
            { merge: true }
          );

          if (!exhausted) anyMoreOlder = true;
          invalidateSharedChannel(channelId);
        } catch (chErr) {
          console.error(`[videos/load-more] channel ${channelId} error:`, chErr.message);
        }
      })
    );

    invalidateChildFeedCache(req.user.uid, childId);
    publishStateChange(req.user.uid, { type: 'feed_updated', childId, feedChanged: true });
    res.status(200).json({ added: totalAdded, hasMoreOlder: anyMoreOlder });
  } catch (err) {
    console.error('[videos/load-more] error:', err.message);
    res.status(500).json({ error: 'Failed to load older videos from YouTube.' });
  }
});

router.invalidateChildFeedCache = invalidateChildFeedCache;
router.invalidateAllFeedCaches = invalidateAllFeedCaches;
module.exports = router;
