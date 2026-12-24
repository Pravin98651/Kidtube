const router = require('express').Router();
const { db } = require('../firebase');
const youtube = require('../youtube');
const videosRoute = require('./videos');
const { evaluateVideoSafety } = require('../services/moderation');
const { classifyEducationalCategory } = require('../services/intelligence');
const authenticate = require('../middleware/authenticate');
const { requireParent, requireChildAccess } = require('../middleware/authorize');
const {
  validateBody,
  validateQuery,
  validateParams,
  strictString,
  strictId,
} = require('../middleware/validate');

const MAX_CHANNELS_PER_BATCH = 10;

// POST /api/channels — PARENT ONLY: approve one or more channels for a child
router.post(
  '/',
  authenticate,
  requireParent,
  validateBody({
    query: strictString({ required: true, min: 1, max: 500 }),
    childId: strictId({ required: true }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const { query, childId } = req.body;
    const userId = req.user.uid;

    const queries = query
      .split(',')
      .map((q) => q.trim())
      .filter((q) => q.length > 0);

    if (queries.length === 0) {
      return res.status(400).json({
        error: 'Validation failed.',
        details: [{ field: 'query', message: 'At least one channel query is required.' }],
      });
    }
    if (queries.length > MAX_CHANNELS_PER_BATCH) {
      return res.status(400).json({
        error: 'Validation failed.',
        details: [
          {
            field: 'query',
            message: `Maximum ${MAX_CHANNELS_PER_BATCH} channels may be added per request.`,
          },
        ],
      });
    }

  let totalProcessed = 0;
  let totalApproved = 0;
  const addedChannels = [];
  const errors = [];

  try {
    for (const q of queries) {
      try {
        const channelId = await youtube.resolveChannelId(q);
        if (!channelId) {
          errors.push(`Channel not found: "${q}"`);
          continue;
        }

        const globalChannelRef = db.collection('channels').doc(channelId);
        const [globalChannelDoc, existingVideosSnap] = await Promise.all([
          globalChannelRef.get(),
          db.collection('videos').where('channelId', '==', channelId).limit(25).get(),
        ]);

        const needsIndexing = !globalChannelDoc.exists || existingVideosSnap.size < 25;
        let channelTitle = globalChannelDoc.exists
          ? globalChannelDoc.data().channelTitle
          : q;

        if (needsIndexing) {
          const videoIds = await youtube.fetchChannelVideos(channelId, 100);
          const approvedVideos = await youtube.filterAndGetVideos(videoIds, false, [], []);
          totalProcessed += videoIds.length;
          totalApproved += approvedVideos.length;

          if (approvedVideos.length > 0) channelTitle = approvedVideos[0].channelTitle;

          await globalChannelRef.set(
            { channelId, channelTitle, addedAt: new Date().toISOString() },
            { merge: true }
          );

          const batch = db.batch();
          for (const video of approvedVideos) {
            const moderation = evaluateVideoSafety(video);
            const intelligence = classifyEducationalCategory(video);
            batch.set(
              db.collection('videos').doc(video.videoId),
              { ...video, moderation, intelligence },
              { merge: true }
            );
          }
          await batch.commit();
        }

        // Link channel to the specific child's subscription list
        await db
          .collection('users')
          .doc(userId)
          .collection('children')
          .doc(childId)
          .collection('subscriptions')
          .doc(channelId)
          .set({ channelId, channelTitle, addedAt: new Date().toISOString() });

        addedChannels.push(channelTitle);
      } catch (err) {
        console.error(`[channels] error processing "${q}":`, err.message);
        errors.push(`Failed to process: "${q}"`);
      }
    }

    // Clear cached feed so the child app sees newly added channels immediately
    if (typeof videosRoute.invalidateChildFeedCache === 'function') {
      videosRoute.invalidateChildFeedCache(userId, childId);
    }

    res.status(200).json({
      message: `Successfully added ${addedChannels.length} channel(s).`,
      addedChannels,
      videosProcessed: totalProcessed,
      videosApproved: totalApproved,
      ...(errors.length > 0 && { errors }),
    });
  } catch (err) {
    console.error('[channels] batch error:', err.message);
    res.status(500).json({ error: 'Internal server error while adding channels.' });
  }
});

// GET /api/channels/search?q=xxx — PARENT ONLY: search YouTube channels by name
router.get(
  '/search',
  authenticate,
  requireParent,
  validateQuery({
    q: strictString({ required: true, min: 1, max: 100 }),
  }),
  async (req, res) => {
    const q = req.query.q;
  if (q.length < 2) {
    return res.status(200).json([]);
  }
  try {
    const results = await youtube.searchChannels(q, 6);
    res.status(200).json(results);
  } catch (err) {
    console.error('[channels] search error:', err.message);
    res.status(500).json({ error: 'Failed to search YouTube channels.' });
  }
});

// GET /api/channels?childId=xxx — PARENT ONLY: list approved channels for a child
router.get(
  '/',
  authenticate,
  requireParent,
  validateQuery({ childId: strictId({ required: true }) }),
  requireChildAccess('query'),
  async (req, res) => {
  const { childId } = req.query;
  try {
    const snapshot = await db
      .collection('users')
      .doc(req.user.uid)
      .collection('children')
      .doc(childId)
      .collection('subscriptions')
      .orderBy('addedAt', 'desc')
      .get();

    res.status(200).json(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
  } catch (err) {
    console.error('[channels] fetch error:', err.message);
    res.status(500).json({ error: 'Failed to fetch approved channels.' });
  }
});

// DELETE /api/channels/:id?childId=xxx — PARENT ONLY: remove a channel for a child
router.delete(
  '/:id',
  authenticate,
  requireParent,
  validateParams({ id: strictId({ required: true }) }),
  validateQuery({ childId: strictId({ required: true }) }),
  requireChildAccess('query'),
  async (req, res) => {
  const { childId } = req.query;
  const { id } = req.params;
  try {
    await db
      .collection('users')
      .doc(req.user.uid)
      .collection('children')
      .doc(childId)
      .collection('subscriptions')
      .doc(id)
      .delete();

    if (typeof videosRoute.invalidateChildFeedCache === 'function') {
      videosRoute.invalidateChildFeedCache(req.user.uid, childId);
    }

    res.status(200).json({ message: 'Channel removed successfully.' });
  } catch (err) {
    console.error('[channels] delete error:', err.message);
    res.status(500).json({ error: 'Failed to remove channel.' });
  }
});

module.exports = router;
