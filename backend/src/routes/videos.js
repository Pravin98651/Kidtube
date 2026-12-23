const router = require('express').Router();
const { db, admin } = require('../firebase');
const youtube = require('../youtube');
const authenticate = require('../middleware/authenticate');
const { requireBody, requireQuery } = require('../middleware/validate');

// Short in-memory cache so repeated feed loads respond immediately without hitting Firestore
const FEED_CACHE_TTL_MS = 60 * 1000;
const feedCache = new Map();

function invalidateChildFeedCache(uid, childId) {
  const prefix = `${uid}:${childId}:`;
  for (const key of feedCache.keys()) {
    if (key.startsWith(prefix)) feedCache.delete(key);
  }
}

// GET /api/videos?childId=xxx[&offset=0&limit=20] — fetch videos sorted by publishedAt (newest first)
router.get('/', authenticate, requireQuery('childId'), async (req, res) => {
  const { childId, includeHidden, channelId, offset: offsetParam, limit: limitParam } = req.query;
  const isPaginated = offsetParam !== undefined || limitParam !== undefined;
  const offset = Math.max(0, parseInt(offsetParam, 10) || 0);
  const limit = Math.max(1, Math.min(100, parseInt(limitParam, 10) || 20));
  const cacheKey = `${req.user.uid}:${childId}:${channelId || 'all'}:${includeHidden || 'false'}`;

  const sendResponse = (allVideos) => {
    res.set('Cache-Control', 'private, max-age=30');
    if (isPaginated) {
      const page = allVideos.slice(offset, offset + limit);
      return res.status(200).json({
        videos: page,
        hasMore: offset + limit < allVideos.length,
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
    const childRef = db
      .collection('users')
      .doc(req.user.uid)
      .collection('children')
      .doc(childId);

    const [childDoc, subsSnapshot] = await Promise.all([
      childRef.get(),
      childRef.collection('subscriptions').get(),
    ]);

    if (!childDoc.exists) return res.status(404).json({ error: 'Child profile not found.' });

    const hiddenVideos = childDoc.data().hiddenVideos || [];
    const subscribedChannelIds = subsSnapshot.docs.map((doc) => doc.id);

    let targetChannelIds = subscribedChannelIds;
    // If a specific channelId is requested, ensure the child is subscribed to it
    if (req.query.channelId) {
      if (subscribedChannelIds.includes(req.query.channelId)) {
        targetChannelIds = [req.query.channelId];
      } else {
        return res.status(403).json({ error: 'Child is not subscribed to this channel.' });
      }
    }

    if (targetChannelIds.length === 0) return sendResponse([]);

    // Fetch all videos for target channels
    const videoSnapshots = await Promise.all(
      targetChannelIds.map((cid) =>
        db.collection('videos').where('channelId', '==', cid).get()
      )
    );

    const videos = [];
    for (const snapshot of videoSnapshots) {
      const channelVideos = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      for (const video of channelVideos) {
        const isHidden = hiddenVideos.includes(video.id);
        if (includeHidden === 'true' || !isHidden) {
          // Omit heavy description text from feed payload to keep responses fast & lightweight
          const { description: _desc, ...lightVideo } = video;
          videos.push({ ...lightVideo, isHidden });
        }
      }
    }

    // Sort all combined videos across all channels by newest publishedAt first
    videos.sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));
    feedCache.set(cacheKey, { data: videos, expiresAt: Date.now() + FEED_CACHE_TTL_MS });
    return sendResponse(videos);
  } catch (err) {
    console.error('[videos] fetch error:', err.message);
    res.status(500).json({ error: 'Failed to fetch videos.' });
  }
});

// POST /api/videos/hide — hide a video for a child
router.post('/hide', authenticate, requireBody('childId', 'videoId'), async (req, res) => {
  const { childId, videoId } = req.body;
  try {
    await db
      .collection('users')
      .doc(req.user.uid)
      .collection('children')
      .doc(childId)
      .update({ hiddenVideos: admin.firestore.FieldValue.arrayUnion(videoId) });

    invalidateChildFeedCache(req.user.uid, childId);
    res.status(200).json({ success: true });
  } catch (err) {
    console.error('[videos] hide error:', err.message);
    res.status(500).json({ error: 'Failed to hide video.' });
  }
});

// POST /api/videos/unhide — restore a hidden video for a child
router.post('/unhide', authenticate, requireBody('childId', 'videoId'), async (req, res) => {
  const { childId, videoId } = req.body;
  try {
    await db
      .collection('users')
      .doc(req.user.uid)
      .collection('children')
      .doc(childId)
      .update({ hiddenVideos: admin.firestore.FieldValue.arrayRemove(videoId) });

    invalidateChildFeedCache(req.user.uid, childId);
    res.status(200).json({ success: true });
  } catch (err) {
    console.error('[videos] unhide error:', err.message);
    res.status(500).json({ error: 'Failed to unhide video.' });
  }
});

// POST /api/stars — award stars to a child (gamification)
router.post('/stars', authenticate, requireBody('childId'), async (req, res) => {
  const { childId, starsToAdd } = req.body;
  const amount = parseInt(starsToAdd) || 10;
  try {
    await db
      .collection('users')
      .doc(req.user.uid)
      .collection('children')
      .doc(childId)
      .update({ stars: admin.firestore.FieldValue.increment(amount) });

    res.status(200).json({ success: true, starsAdded: amount });
  } catch (err) {
    console.error('[videos] stars error:', err.message);
    res.status(500).json({ error: 'Failed to award stars.' });
  }
});

// POST /api/videos/load-more — fetch the next page of older videos from YouTube for subscribed channels
router.post('/load-more', authenticate, requireBody('childId'), async (req, res) => {
  const { childId } = req.body;
  try {
    const childRef = db
      .collection('users')
      .doc(req.user.uid)
      .collection('children')
      .doc(childId);

    const subsSnapshot = await childRef.collection('subscriptions').get();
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
        } catch (chErr) {
          console.error(`[videos/load-more] channel ${channelId} error:`, chErr.message);
        }
      })
    );

    invalidateChildFeedCache(req.user.uid, childId);
    res.status(200).json({ added: totalAdded, hasMoreOlder: anyMoreOlder });
  } catch (err) {
    console.error('[videos/load-more] error:', err.message);
    res.status(500).json({ error: 'Failed to load older videos from YouTube.' });
  }
});

router.invalidateChildFeedCache = invalidateChildFeedCache;
module.exports = router;
