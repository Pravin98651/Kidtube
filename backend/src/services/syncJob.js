const crypto = require('crypto');
const { db } = require('../firebase');
const youtube = require('../youtube');
const { evaluateVideoSafety } = require('./moderation');
const { classifyEducationalCategory } = require('./intelligence');
const { recordSyncJobMetric } = require('../utils/logger');

const MAX_VIDEOS_PER_CHANNEL = 5;
const MAX_RETRIES = 2;
const BASE_BACKOFF_MS = 200;

// In-process per-channel sync lock prevents duplicate concurrent sync runs
const activeChannelLocks = new Set();

async function withRetry(fn, retries = MAX_RETRIES, baseDelayMs = BASE_BACKOFF_MS) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastErr;
}

/**
 * Runs a resilient background channel synchronization job with:
 *   - Per-channel locking (prevents duplicate concurrent syncs)
 *   - Exponential backoff retries on transient YouTube errors
 *   - Moderation & educational classification on newly discovered videos
 *   - Persistent job status tracking in Firestore `syncJobs/{jobId}`
 */
async function runChannelSyncJob({ maxVideosPerChannel = MAX_VIDEOS_PER_CHANNEL, triggeredBy = 'cron' } = {}) {
  const jobId = `sync_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const startedAt = new Date().toISOString();
  const jobRef = db.collection('syncJobs').doc(jobId);

  let channelsChecked = 0;
  let skippedLocked = 0;
  let totalProcessed = 0;
  let totalAdded = 0;
  const errors = [];

  await jobRef.set({
    jobId,
    triggeredBy,
    status: 'running',
    startedAt,
    channelsChecked: 0,
    newVideosProcessed: 0,
    newVideosAdded: 0,
    errors: [],
  });

  try {
    const channelsSnapshot = await db.collection('channels').get();

    for (const doc of channelsSnapshot.docs) {
      const channelId = doc.id;
      if (activeChannelLocks.has(channelId)) {
        skippedLocked += 1;
        continue;
      }

      activeChannelLocks.add(channelId);
      channelsChecked += 1;
      try {
        const videoIds = await withRetry(() =>
          youtube.fetchChannelVideos(channelId, maxVideosPerChannel)
        );

        const newVideoIds = [];
        for (const vid of videoIds) {
          const videoDoc = await db.collection('videos').doc(vid).get();
          if (!videoDoc.exists) newVideoIds.push(vid);
        }

        if (newVideoIds.length > 0) {
          const approvedVideos = await withRetry(() =>
            youtube.filterAndGetVideos(newVideoIds, false, [], [])
          );
          totalProcessed += newVideoIds.length;
          totalAdded += approvedVideos.length;

          if (approvedVideos.length > 0) {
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
        }
      } catch (err) {
        errors.push({ channelId, message: err.message });
      } finally {
        activeChannelLocks.delete(channelId);
      }
    }

    const finishedAt = new Date().toISOString();
    const summary = {
      jobId,
      triggeredBy,
      status: errors.length > 0 ? 'completed_with_errors' : 'completed',
      startedAt,
      finishedAt,
      channelsChecked,
      skippedLocked,
      newVideosProcessed: totalProcessed,
      newVideosAdded: totalAdded,
      errors,
    };

    await jobRef.set(summary, { merge: true });
    recordSyncJobMetric({ jobId, status: summary.status, finishedAt, newVideosAdded: totalAdded, errorCount: errors.length });
    return summary;
  } catch (err) {
    const finishedAt = new Date().toISOString();
    await jobRef.set({ status: 'failed', finishedAt, errors: [{ message: err.message }] }, { merge: true });
    recordSyncJobMetric({ jobId, status: 'failed', finishedAt, errorCount: 1 });
    throw err;
  }
}

module.exports = { runChannelSyncJob, withRetry, activeChannelLocks };
