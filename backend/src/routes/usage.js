const router = require('express').Router();
const { db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParentOrChild, requireChildAccess } = require('../middleware/authorize');
const {
  validateBody,
  validateQuery,
  strictId,
  strictInt,
  strictString,
} = require('../middleware/validate');

const MAX_HEARTBEAT_DELTA_SECONDS = 300; // Cap single heartbeat credit to 5 minutes

function getLocalDateAndTime(timezoneOffsetMins = 0, now = new Date()) {
  const shifted = new Date(now.getTime() - timezoneOffsetMins * 60000);
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  return { dateKey: `${yyyy}-${mm}-${dd}`, timeHHMM: `${hh}:${min}` };
}

function evaluateLockStatus(childData = {}, totalWatchSeconds = 0, timeHHMM = '00:00') {
  const dailyLimitMins = typeof childData.dailyLimitMins === 'number' ? childData.dailyLimitMins : 0;
  const bedtime = typeof childData.bedtime === 'string' ? childData.bedtime : '';

  const limitReached = dailyLimitMins > 0 && totalWatchSeconds >= dailyLimitMins * 60;
  const pastBedtime = bedtime.length === 5 && timeHHMM >= bedtime;

  return {
    locked: limitReached || pastBedtime,
    reason: limitReached ? 'daily_limit' : pastBedtime ? 'bedtime' : null,
    dailyLimitMins,
    remainingSeconds:
      dailyLimitMins > 0 ? Math.max(0, dailyLimitMins * 60 - totalWatchSeconds) : null,
    bedtime: bedtime || null,
  };
}

// GET /api/usage?childId=xxx&tzOffsetMins=0 — server-authoritative usage & lock status
router.get(
  '/',
  authenticate,
  requireParentOrChild,
  validateQuery({
    childId: strictId({ required: true }),
    tzOffsetMins: strictString({ required: false, min: 1, max: 5, pattern: /^-?\d+$/, label: 'integer' }),
  }),
  requireChildAccess('query'),
  async (req, res) => {
    const tzOffset = req.query.tzOffsetMins ? Number(req.query.tzOffsetMins) : 0;
    const clampedTz = Math.max(-840, Math.min(840, tzOffset));
    const { dateKey, timeHHMM } = getLocalDateAndTime(clampedTz);

    try {
      const usageDoc = await req.childRef.collection('usage').doc(dateKey).get();
      const usageData = usageDoc.exists ? usageDoc.data() : {};
      const totalWatchSeconds = typeof usageData.totalWatchSeconds === 'number' ? usageData.totalWatchSeconds : 0;
      const lock = evaluateLockStatus(req.childDoc.data(), totalWatchSeconds, timeHHMM);

      return res.status(200).json({
        date: dateKey,
        totalWatchSeconds,
        totalWatchMins: Math.floor(totalWatchSeconds / 60),
        lastHeartbeatAt: usageData.lastHeartbeatAt || null,
        ...lock,
      });
    } catch (err) {
      console.error('[usage] status error:', err.message);
      return res.status(500).json({ error: 'Failed to retrieve usage status.' });
    }
  }
);

// POST /api/usage/session/start — checks whether the child is allowed to start watching
router.post(
  '/session/start',
  authenticate,
  requireParentOrChild,
  validateBody({
    childId: strictId({ required: true }),
    tzOffsetMins: strictInt({ required: false, min: -840, max: 840 }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const tzOffset = req.body.tzOffsetMins ?? 0;
    const { dateKey, timeHHMM } = getLocalDateAndTime(tzOffset);
    const nowIso = new Date().toISOString();

    try {
      const usageRef = req.childRef.collection('usage').doc(dateKey);
      const usageDoc = await usageRef.get();
      const usageData = usageDoc.exists ? usageDoc.data() : {};
      const totalWatchSeconds = typeof usageData.totalWatchSeconds === 'number' ? usageData.totalWatchSeconds : 0;
      const lock = evaluateLockStatus(req.childDoc.data(), totalWatchSeconds, timeHHMM);

      if (lock.locked) {
        return res.status(403).json({
          allowed: false,
          date: dateKey,
          totalWatchSeconds,
          ...lock,
        });
      }

      await usageRef.set(
        {
          date: dateKey,
          totalWatchSeconds,
          lastSessionStartedAt: nowIso,
          lastHeartbeatAt: nowIso,
        },
        { merge: true }
      );

      return res.status(200).json({
        allowed: true,
        date: dateKey,
        totalWatchSeconds,
        lastSessionStartedAt: nowIso,
        ...lock,
      });
    } catch (err) {
      console.error('[usage] session start error:', err.message);
      return res.status(500).json({ error: 'Failed to start viewing session.' });
    }
  }
);

// POST /api/usage/session/heartbeat — atomically records elapsed watch seconds (server-capped)
router.post(
  '/session/heartbeat',
  authenticate,
  requireParentOrChild,
  validateBody({
    childId: strictId({ required: true }),
    elapsedSeconds: strictInt({ required: true, min: 1, max: MAX_HEARTBEAT_DELTA_SECONDS }),
    tzOffsetMins: strictInt({ required: false, min: -840, max: 840 }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const { elapsedSeconds, tzOffsetMins = 0 } = req.body;
    const { dateKey, timeHHMM } = getLocalDateAndTime(tzOffsetMins);
    const nowIso = new Date().toISOString();

    try {
      const usageRef = req.childRef.collection('usage').doc(dateKey);
      const totalWatchSeconds = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(usageRef);
        const current = fresh.exists && typeof fresh.data().totalWatchSeconds === 'number'
          ? fresh.data().totalWatchSeconds
          : 0;
        const next = current + elapsedSeconds;
        tx.set(
          usageRef,
          {
            date: dateKey,
            totalWatchSeconds: next,
            lastHeartbeatAt: nowIso,
          },
          { merge: true }
        );
        return next;
      });

      const lock = evaluateLockStatus(req.childDoc.data(), totalWatchSeconds, timeHHMM);
      return res.status(200).json({
        date: dateKey,
        totalWatchSeconds,
        totalWatchMins: Math.floor(totalWatchSeconds / 60),
        ...lock,
      });
    } catch (err) {
      console.error('[usage] heartbeat error:', err.message);
      return res.status(500).json({ error: 'Failed to record viewing heartbeat.' });
    }
  }
);

module.exports = router;
