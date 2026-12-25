const router = require('express').Router();
const { db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParent, requireChildAccess } = require('../middleware/authorize');
const { validateBody, strictId, strictString } = require('../middleware/validate');
const { computeLearningDiversity } = require('../services/intelligence');
const { getSharedChannelVideos, setSharedChannelVideos } = require('../services/liveState');

const MAX_VIDEOS_PER_CHANNEL_QUERY = 150;

/**
 * POST /api/assistant/ask — PARENT ONLY (Feature 12: Grounded AI Parent Assistant).
 *
 * Strictly read-only retrieval-augmented Q&A operating ONLY on authorized Firestore
 * records for the authenticated parent's selected child. Never modifies settings
 * or approves content. Every answer cites underlying record IDs.
 */
router.post(
  '/ask',
  authenticate,
  requireParent,
  validateBody({
    childId: strictId({ required: true }),
    question: strictString({ required: true, min: 3, max: 300 }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const { childId, question } = req.body;
    const q = question.toLowerCase();

    try {
      const [subsSnap, histSubSnap, usageSnap] = await Promise.all([
        req.childRef.collection('subscriptions').get(),
        req.childRef.collection('history').orderBy('timestamp', 'desc').limit(50).get(),
        req.childRef.collection('usage').orderBy('date', 'desc').limit(7).get(),
      ]);

      const childData = req.childDoc.data() || {};
      const subscriptions = subsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const history = histSubSnap.empty
        ? Array.isArray(childData.history)
          ? childData.history
          : []
        : histSubSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const recentUsage = usageSnap.docs.map((d) => d.data());

      // Collect video docs via SHARED per-channel cache (capped per channel on cold miss)
      const channelIds = subscriptions.map((s) => s.channelId || s.id);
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
      const flaggedVideos = approvedVideos.filter(
        (v) => v.moderation && (v.moderation.status === 'needs_review' || v.moderation.status === 'high_risk')
      );

      const citations = [];
      let answer = '';

      if (/\b(review|flag|unsafe|safety|moderate|moderation|risk)\b/.test(q)) {
        if (flaggedVideos.length === 0) {
          answer = `There are currently no flagged videos requiring review across ${childData.name || 'this child'}'s ${approvedVideos.length} approved videos.`;
        } else {
          const top = flaggedVideos.slice(0, 5);
          answer = `${flaggedVideos.length} video(s) are flagged for review: ${top
            .map((v) => `"${v.title}" (${v.moderation.status})`)
            .join('; ')}.`;
          top.forEach((v) => citations.push({ type: 'video', id: v.videoId, status: v.moderation.status }));
        }
      } else if (/\b(time|minute|hour|limit|usage|screen|watch time)\b/.test(q)) {
        const totalSecs = recentUsage.reduce((sum, u) => sum + (u.totalWatchSeconds || 0), 0);
        const totalMins = Math.round(totalSecs / 60);
        const limitStr =
          childData.dailyLimitMins > 0 ? `${childData.dailyLimitMins} mins/day` : 'unlimited';
        answer = `${childData.name || 'Your child'} has watched ${totalMins} minute(s) across the last ${recentUsage.length} tracked day(s). Daily limit is set to ${limitStr}${
          childData.bedtime ? ` with bedtime lock at ${childData.bedtime}` : ''
        }.`;
        recentUsage.forEach((u) => citations.push({ type: 'usage', id: u.date }));
      } else if (/\b(channel|most|watch|history|recent)\b/.test(q)) {
        if (history.length === 0) {
          answer = `No watch history has been recorded yet for ${childData.name || 'this child'}.`;
        } else {
          const counts = {};
          for (const h of history) {
            const ch = h.channelTitle || 'Unknown';
            counts[ch] = (counts[ch] || 0) + 1;
          }
          const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3);
          answer = `Based on the last ${history.length} watched video(s), top channels are: ${ranked
            .map(([ch, c]) => `${ch} (${c})`)
            .join(', ')}.`;
          history.slice(0, 5).forEach((h) => citations.push({ type: 'history', id: h.videoId }));
        }
      } else if (/\b(balance|diverse|diversity|subject|education|educational|learn)\b/.test(q)) {
        const diversity = computeLearningDiversity(approvedVideos);
        answer = `Learning Diversity Score for ${childData.name || 'this child'} is ${diversity.score}/100 (${Math.round(
          diversity.educationalRatio * 100
        )}% educational across ${diversity.totalVideos} videos). ${diversity.recommendation}`;
        citations.push({ type: 'child', id: childId });
      } else {
        const diversity = computeLearningDiversity(approvedVideos);
        answer = `${childData.name || 'This child'} has ${subscriptions.length} approved channel(s), ${approvedVideos.length} indexed video(s), ${history.length} recent watch event(s), ${flaggedVideos.length} video(s) flagged for review, and a Learning Diversity Score of ${diversity.score}/100.`;
        citations.push({ type: 'child', id: childId });
      }

      return res.status(200).json({
        childId,
        question,
        answer,
        citations,
        readOnly: true,
        generatedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[assistant] error:', err.message);
      return res.status(500).json({ error: 'Failed to answer parent assistant question.' });
    }
  }
);

module.exports = router;
