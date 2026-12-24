const router = require('express').Router();
const { db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParentOrChild, requireChildAccess } = require('../middleware/authorize');
const {
  validateBody,
  validateQuery,
  strictId,
  strictString,
  strictHttpUrl,
} = require('../middleware/validate');

const MAX_HISTORY_ENTRIES = 50;

// POST /api/history — PARENT or CHILD: atomically log a video watch event
router.post(
  '/',
  authenticate,
  requireParentOrChild,
  validateBody({
    childId: strictId({ required: true }),
    videoId: strictId({ required: true }),
    title: strictString({ required: false, min: 0, max: 200 }),
    channelTitle: strictString({ required: false, min: 0, max: 100 }),
    thumbnail: strictHttpUrl({ required: false, max: 500 }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const { videoId, title, channelTitle, thumbnail } = req.body;

    const historyEntry = {
      videoId,
      title: title || 'Unknown',
      channelTitle: channelTitle || 'Unknown',
      thumbnail: thumbnail || '',
      timestamp: new Date().toISOString(),
    };

    try {
      // Atomic transaction prevents concurrent watch events from overwriting each other
      const result = await db.runTransaction(async (tx) => {
        const freshDoc = await tx.get(req.childRef);
        if (!freshDoc.exists) {
          return { found: false };
        }
        const existingData = freshDoc.data() || {};
        const prevHistory = Array.isArray(existingData.history) ? existingData.history : [];

        // Prepend newest entry, deduplicate by videoId keeping newest timestamp, cap at MAX_HISTORY_ENTRIES
        const deduped = prevHistory.filter((item) => item && item.videoId !== videoId);
        const nextHistory = [historyEntry, ...deduped].slice(0, MAX_HISTORY_ENTRIES);

        tx.update(req.childRef, { history: nextHistory });
        return { found: true };
      });

      if (!result.found) {
        return res.status(404).json({ error: 'Child profile not found.' });
      }
      // Dual-write scalable subcollection document (no growing-array contention)
      await req.childRef.collection('history').doc(videoId).set(historyEntry, { merge: true });
      return res.status(200).json({ success: true });
    } catch (err) {
      console.error('[history] log error:', err.message);
      return res.status(500).json({ error: 'Failed to log watch history.' });
    }
  }
);

// GET /api/history?childId=xxx — PARENT or CHILD: fetch watch history for a child
router.get(
  '/',
  authenticate,
  requireParentOrChild,
  validateQuery({ childId: strictId({ required: true }) }),
  requireChildAccess('query'),
  async (req, res) => {
    try {
      const data = req.childDoc.data() || {};
      const history = Array.isArray(data.history) ? data.history : [];
      return res.status(200).json(history);
    } catch (err) {
      console.error('[history] fetch error:', err.message);
      return res.status(500).json({ error: 'Failed to fetch watch history.' });
    }
  }
);

module.exports = router;
