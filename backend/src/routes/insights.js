const router = require('express').Router();
const { db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParent, requireChildAccess } = require('../middleware/authorize');
const { validateQuery, strictId } = require('../middleware/validate');
const { computeLearningDiversity } = require('../services/intelligence');
const { getSharedChannelVideos, setSharedChannelVideos } = require('../services/liveState');

const MAX_VIDEOS_PER_CHANNEL_QUERY = 150;

// GET /api/insights?childId=xxx — PARENT ONLY: educational balance & Learning Diversity Score
router.get(
  '/',
  authenticate,
  requireParent,
  validateQuery({ childId: strictId({ required: true }) }),
  requireChildAccess('query'),
  async (req, res) => {
    const { childId } = req.query;
    try {
      const [subsSnap, histSubSnap] = await Promise.all([
        req.childRef.collection('subscriptions').get(),
        req.childRef.collection('history').orderBy('timestamp', 'desc').limit(50).get(),
      ]);

      const channelIds = subsSnap.docs.map((d) => d.id);
      const videoLists = await Promise.all(
        channelIds.map(async (cid) => {
          const cached = getSharedChannelVideos(cid);
          if (cached) return cached;
          const snap = await db
            .collection('videos')
            .where('channelId', '==', cid)
            .limit(MAX_VIDEOS_PER_CHANNEL_QUERY)
            .get();
          const lightList = snap.docs.map((d) => {
            const { description: _desc, ...rest } = d.data();
            return { id: d.id, ...rest };
          });
          setSharedChannelVideos(cid, lightList);
          return lightList;
        })
      );

      const approvedVideos = videoLists.flat();
      const childData = req.childDoc.data() || {};
      const watchedHistory = histSubSnap.empty
        ? Array.isArray(childData.history)
          ? childData.history
          : []
        : histSubSnap.docs.map((d) => d.data());

      return res.status(200).json({
        childId,
        approvedDiversity: computeLearningDiversity(approvedVideos),
        watchedDiversity: computeLearningDiversity(watchedHistory),
        flaggedForReviewCount: approvedVideos.filter(
          (v) => v.moderation && (v.moderation.status === 'needs_review' || v.moderation.status === 'high_risk')
        ).length,
      });
    } catch (err) {
      console.error('[insights] error:', err.message);
      return res.status(500).json({ error: 'Failed to compute content insights.' });
    }
  }
);

module.exports = router;
