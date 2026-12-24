const router = require('express').Router();
const { db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParent, requireParentOrChild, requireChildAccess } = require('../middleware/authorize');
const {
  validateBody,
  validateQuery,
  validateParams,
  strictId,
  strictInt,
  strictString,
  strictEmail,
  strictEnum,
} = require('../middleware/validate');
const {
  loginRateLimit,
  recordLoginFailure,
  clearLoginFailures,
} = require('../middleware/rateLimit');
const { verifyPassword, verifyLegacyPlaintext } = require('../utils/password');
const { publishStateChange } = require('../services/liveState');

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

function evaluateLockStatus(childData = {}, totalWatchSeconds = 0, timeHHMM = '00:00', bonusMins = 0) {
  const paused = Boolean(childData.paused);
  const dailyLimitMins = typeof childData.dailyLimitMins === 'number' ? childData.dailyLimitMins : 0;
  const effectiveLimitMins = dailyLimitMins > 0 ? dailyLimitMins + Math.max(0, bonusMins) : 0;
  const bedtime = typeof childData.bedtime === 'string' ? childData.bedtime : '';

  const limitReached = effectiveLimitMins > 0 && totalWatchSeconds >= effectiveLimitMins * 60;
  const pastBedtime = bedtime.length === 5 && timeHHMM >= bedtime;

  return {
    paused,
    locked: paused || limitReached || pastBedtime,
    reason: paused ? 'paused' : limitReached ? 'daily_limit' : pastBedtime ? 'bedtime' : null,
    dailyLimitMins,
    bonusMins: Math.max(0, bonusMins),
    effectiveLimitMins,
    remainingSeconds:
      effectiveLimitMins > 0 ? Math.max(0, effectiveLimitMins * 60 - totalWatchSeconds) : null,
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
      const bonusMins = typeof usageData.bonusMins === 'number' ? usageData.bonusMins : 0;
      const lock = evaluateLockStatus(req.childDoc.data(), totalWatchSeconds, timeHHMM, bonusMins);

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
      const bonusMins = typeof usageData.bonusMins === 'number' ? usageData.bonusMins : 0;
      const lock = evaluateLockStatus(req.childDoc.data(), totalWatchSeconds, timeHHMM, bonusMins);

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
          bonusMins,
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
      const { totalWatchSeconds, bonusMins } = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(usageRef);
        const current = fresh.exists && typeof fresh.data().totalWatchSeconds === 'number'
          ? fresh.data().totalWatchSeconds
          : 0;
        const currentBonus = fresh.exists && typeof fresh.data().bonusMins === 'number'
          ? fresh.data().bonusMins
          : 0;
        const next = current + elapsedSeconds;
        tx.set(
          usageRef,
          {
            date: dateKey,
            totalWatchSeconds: next,
            bonusMins: currentBonus,
            lastHeartbeatAt: nowIso,
          },
          { merge: true }
        );
        return { totalWatchSeconds: next, bonusMins: currentBonus };
      });

      const lock = evaluateLockStatus(req.childDoc.data(), totalWatchSeconds, timeHHMM, bonusMins);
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

// POST /api/usage/request-more — CHILD or PARENT: request bonus watch minutes
router.post(
  '/request-more',
  authenticate,
  requireParentOrChild,
  validateBody({
    childId: strictId({ required: true }),
    minutes: strictInt({ required: false, min: 5, max: 60 }),
    note: strictString({ required: false, min: 0, max: 120 }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const minutes = req.body.minutes ?? 15;
    const note = req.body.note || '';
    try {
      const requestRef = req.childRef.collection('watchRequests').doc();
      const entry = {
        id: requestRef.id,
        childId: req.targetChildId,
        minutes,
        note,
        status: 'pending',
        requestedAt: new Date().toISOString(),
      };
      await requestRef.set(entry);
      publishStateChange(req.user.uid, { type: 'watch_request_created', childId: req.targetChildId });
      return res.status(201).json(entry);
    } catch (err) {
      console.error('[usage] request-more error:', err.message);
      return res.status(500).json({ error: 'Failed to submit watch request.' });
    }
  }
);

// GET /api/usage/requests?childId=xxx — PARENT ONLY: list pending watch requests
router.get(
  '/requests',
  authenticate,
  requireParent,
  validateQuery({ childId: strictId({ required: true }) }),
  requireChildAccess('query'),
  async (req, res) => {
    try {
      const snap = await req.childRef
        .collection('watchRequests')
        .where('status', '==', 'pending')
        .get();
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => new Date(b.requestedAt || 0) - new Date(a.requestedAt || 0));
      return res.status(200).json(list);
    } catch (err) {
      console.error('[usage] list requests error:', err.message);
      return res.status(500).json({ error: 'Failed to fetch watch requests.' });
    }
  }
);

// POST /api/usage/requests/:requestId/respond — PARENT ONLY: approve (+bonus mins) or deny
router.post(
  '/requests/:requestId/respond',
  authenticate,
  requireParent,
  validateParams({ requestId: strictId({ required: true }) }),
  validateBody({
    childId: strictId({ required: true }),
    action: strictEnum(['approve', 'deny'], { required: true }),
    tzOffsetMins: strictInt({ required: false, min: -840, max: 840 }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const { requestId } = req.params;
    const { action, tzOffsetMins = 0 } = req.body;
    const { dateKey } = getLocalDateAndTime(tzOffsetMins);
    const nowIso = new Date().toISOString();

    try {
      const reqRef = req.childRef.collection('watchRequests').doc(requestId);
      const usageRef = req.childRef.collection('usage').doc(dateKey);

      const result = await db.runTransaction(async (tx) => {
        const reqDoc = await tx.get(reqRef);
        if (!reqDoc.exists) return { notFound: true };
        const reqData = reqDoc.data() || {};
        if (reqData.status !== 'pending') return { alreadyHandled: true, status: reqData.status };

        let bonusAdded = 0;
        if (action === 'approve') {
          bonusAdded = typeof reqData.minutes === 'number' ? reqData.minutes : 15;
          const usageDoc = await tx.get(usageRef);
          const currentBonus =
            usageDoc.exists && typeof usageDoc.data().bonusMins === 'number'
              ? usageDoc.data().bonusMins
              : 0;
          tx.set(
            usageRef,
            { date: dateKey, bonusMins: currentBonus + bonusAdded },
            { merge: true }
          );
        }

        tx.update(reqRef, {
          status: action === 'approve' ? 'approved' : 'denied',
          respondedAt: nowIso,
        });
        return { bonusAdded, status: action === 'approve' ? 'approved' : 'denied' };
      });

      if (result.notFound) {
        return res.status(404).json({ error: 'Watch request not found.' });
      }
      if (result.alreadyHandled) {
        return res.status(409).json({ error: `Request already ${result.status}.` });
      }
      publishStateChange(req.user.uid, { type: 'watch_request_responded', childId: req.body.childId });
      return res.status(200).json({ success: true, ...result });
    } catch (err) {
      console.error('[usage] respond error:', err.message);
      return res.status(500).json({ error: 'Failed to respond to watch request.' });
    }
  }
);

// POST /api/usage/override-unlock — verify parent device password and resume paused device(s) on backend
router.post(
  '/override-unlock',
  loginRateLimit,
  authenticate,
  requireParentOrChild,
  validateBody({
    email: strictEmail({ required: true }),
    password: strictString({ required: true, min: 1, max: 128, trim: false }),
    childId: strictId({ required: false }),
  }),
  async (req, res) => {
    const { email: normalizedEmail, password, childId } = req.body;

    if (normalizedEmail !== req.user.uid) {
      return res.status(403).json({ error: 'Account mismatch for override unlock.' });
    }
    if (req.user.role === 'child' && req.user.childId && childId && req.user.childId !== childId) {
      return res.status(403).json({ error: 'Access denied to this child profile.' });
    }

    try {
      const accountDoc = await db.collection('accounts').doc(normalizedEmail).get();
      if (!accountDoc.exists) {
        recordLoginFailure(req);
        return res.status(401).json({ error: 'Invalid credentials.' });
      }
      const accountData = accountDoc.data() || {};
      let valid = false;
      if (accountData.passwordHash) {
        valid = await verifyPassword(password, accountData.passwordHash);
      } else if (typeof accountData.password === 'string') {
        valid = verifyLegacyPlaintext(password, accountData.password);
      }
      if (!valid) {
        recordLoginFailure(req);
        return res.status(401).json({ error: 'Invalid credentials.' });
      }
      clearLoginFailures(req);

      const userRef = db.collection('users').doc(req.user.uid);
      const settingsRef = userRef.collection('settings').doc('global');
      const settingsDoc = await settingsRef.get();
      const wasPausedAll = settingsDoc.exists && Boolean(settingsDoc.data().pausedAll);
      let resumedAll = false;

      if (childId) {
        const childRef = userRef.collection('children').doc(childId);
        const childDoc = await childRef.get();
        if (!childDoc.exists) {
          return res.status(404).json({ error: 'Child profile not found.' });
        }
        const batch = db.batch();
        batch.set(childRef, { paused: false }, { merge: true });
        if (wasPausedAll) {
          batch.set(settingsRef, { pausedAll: false }, { merge: true });
          resumedAll = true;
        }
        await batch.commit();
      } else {
        const childrenSnap = await userRef.collection('children').get();
        const batch = db.batch();
        batch.set(settingsRef, { pausedAll: false }, { merge: true });
        childrenSnap.docs.forEach((doc) => {
          batch.set(doc.ref, { paused: false }, { merge: true });
        });
        await batch.commit();
        resumedAll = true;
      }

      publishStateChange(req.user.uid, {
        type: 'override_unlock',
        childId: childId || null,
        paused: false,
        ...(resumedAll ? { pausedAll: false } : {}),
      });
      return res.status(200).json({
        success: true,
        resumedChildId: childId || null,
        resumedAll,
      });
    } catch (err) {
      if (err && err.code === 'SCRYPT_OVERLOADED') {
        return res.status(503).json({ error: 'Authentication service is busy. Please try again shortly.' });
      }
      console.error('[usage] override-unlock error:', err.message);
      return res.status(500).json({ error: 'Failed to process override unlock.' });
    }
  }
);

module.exports = router;
module.exports.getLocalDateAndTime = getLocalDateAndTime;
