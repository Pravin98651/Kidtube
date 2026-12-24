const router = require('express').Router();
const { getSyncSecret, safeCompareSecrets } = require('../config/secrets');
const { runChannelSyncJob } = require('../services/syncJob');
const { invalidateAllFeedCaches } = require('./videos');

const MAX_VIDEOS_PER_CHANNEL = 5;

/**
 * POST /api/sync
 * Secured with a separate SYNC_SECRET (constant-time comparison).
 * Delegates to the resilient syncJob service (locks, retries, moderation, job tracking).
 */
router.post('/', async (req, res) => {
  let expectedSecret;
  try {
    expectedSecret = getSyncSecret();
  } catch (_err) {
    console.error('[sync] FATAL: SYNC_SECRET is missing or insecure.');
    return res.status(500).json({ error: 'Sync endpoint is misconfigured.' });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Invalid sync secret.' });
  }
  const providedSecret = authHeader.slice('Bearer '.length).trim();
  if (!providedSecret || !safeCompareSecrets(providedSecret, expectedSecret)) {
    return res.status(401).json({ error: 'Unauthorized: Invalid sync secret.' });
  }

  try {
    const summary = await runChannelSyncJob({
      maxVideosPerChannel: MAX_VIDEOS_PER_CHANNEL,
      triggeredBy: 'cron',
    });

    if (summary.newVideosAdded > 0 && typeof invalidateAllFeedCaches === 'function') {
      invalidateAllFeedCaches();
    }

    return res.status(200).json({
      message: 'Nightly sync completed.',
      jobId: summary.jobId,
      status: summary.status,
      channelsChecked: summary.channelsChecked,
      skippedLocked: summary.skippedLocked,
      newVideosProcessed: summary.newVideosProcessed,
      newVideosAdded: summary.newVideosAdded,
      ...(summary.errors.length > 0 ? { errors: summary.errors } : {}),
    });
  } catch (err) {
    console.error('[sync] fatal error:', err.message);
    return res.status(500).json({ error: 'Sync failed due to an internal server error.' });
  }
});

module.exports = router;
