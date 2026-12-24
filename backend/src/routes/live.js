const router = require('express').Router();
const { db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParentOrChild } = require('../middleware/authorize');
const { validateQuery, strictId, strictString } = require('../middleware/validate');
const {
  getAccountVersion,
  getCachedState,
  setCachedState,
  subscribe,
} = require('../services/liveState');
const { getLocalDateAndTime } = require('./usage');

const DEFAULT_SETTINGS = {
  disableShorts: true,
  educationalTollbooth: false,
  pausedAll: false,
};

function evaluateLock(childData = {}, totalWatchSeconds = 0, timeHHMM = '00:00', bonusMins = 0, pausedAll = false) {
  const childPaused = Boolean(childData.paused);
  const paused = Boolean(pausedAll) || childPaused;
  const dailyLimitMins = typeof childData.dailyLimitMins === 'number' ? childData.dailyLimitMins : 0;
  const effectiveLimitMins = dailyLimitMins > 0 ? dailyLimitMins + Math.max(0, bonusMins) : 0;
  const bedtime = typeof childData.bedtime === 'string' ? childData.bedtime : '';
  const limitReached = effectiveLimitMins > 0 && totalWatchSeconds >= effectiveLimitMins * 60;
  const pastBedtime = bedtime.length === 5 && timeHHMM >= bedtime;

  return {
    paused: childPaused,
    pausedAll: Boolean(pausedAll),
    locked: paused || limitReached || pastBedtime,
    reason: paused ? 'paused' : limitReached ? 'daily_limit' : pastBedtime ? 'bedtime' : null,
    dailyLimitMins,
    bonusMins: Math.max(0, bonusMins),
    effectiveLimitMins,
    remainingSeconds: effectiveLimitMins > 0 ? Math.max(0, effectiveLimitMins * 60 - totalWatchSeconds) : null,
    bedtime: bedtime || null,
  };
}

// Allow browser EventSource (which cannot set Authorization headers) to pass ?token= ONLY on /stream
function attachStreamToken(req, _res, next) {
  if (!req.headers.authorization && req.query && typeof req.query.token === 'string' && req.query.token.trim()) {
    req.headers.authorization = `Bearer ${req.query.token.trim()}`;
  }
  next();
}

// GET /api/live-state?childId=xxx&tzOffsetMins=0
// Single consolidated control-state endpoint with server-side cache + ETag (304 Not Modified).
router.get(
  '/',
  authenticate,
  requireParentOrChild,
  validateQuery({
    childId: strictId({ required: false }),
    tzOffsetMins: strictString({ required: false, min: 1, max: 5, pattern: /^-?\d+$/, label: 'integer' }),
  }),
  async (req, res) => {
    const uid = req.user.uid;
    const requestedChildId = req.query.childId || null;
    const tzOffset = req.query.tzOffsetMins ? Number(req.query.tzOffsetMins) : 0;
    const clampedTz = Math.max(-840, Math.min(840, tzOffset));

    if (req.user.role === 'child' && req.user.childId && requestedChildId && req.user.childId !== requestedChildId) {
      return res.status(403).json({ error: 'Access denied to this child profile.' });
    }

    const version = getAccountVersion(uid);
    const etag = `W/"state-${version}-${requestedChildId || 'all'}"`;
    res.set('ETag', etag);
    res.set('Cache-Control', 'no-cache');
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }

    try {
      let cached = getCachedState(uid);
      let baseState;
      if (cached) {
        baseState = cached.payload;
      } else {
        const userRef = db.collection('users').doc(uid);
        const [settingsDoc, childrenSnap] = await Promise.all([
          userRef.collection('settings').doc('global').get(),
          userRef.collection('children').get(),
        ]);
        const settings = settingsDoc.exists
          ? { ...DEFAULT_SETTINGS, ...settingsDoc.data() }
          : { ...DEFAULT_SETTINGS };
        const children = childrenSnap.docs.map((doc) => doc.data());
        baseState = { settings, children };
        setCachedState(uid, baseState, version);
      }

      const visibleChildren =
        req.user.role === 'child' && req.user.childId
          ? baseState.children.filter((c) => c.id === req.user.childId)
          : baseState.children;

      let usage = null;
      if (requestedChildId) {
        const childData = visibleChildren.find((c) => c.id === requestedChildId);
        if (!childData) {
          return res.status(404).json({ error: 'Child profile not found.' });
        }
        const { dateKey, timeHHMM } = getLocalDateAndTime(clampedTz);
        const usageDoc = await db
          .collection('users')
          .doc(uid)
          .collection('children')
          .doc(requestedChildId)
          .collection('usage')
          .doc(dateKey)
          .get();
        const usageData = usageDoc.exists ? usageDoc.data() : {};
        const totalWatchSeconds = typeof usageData.totalWatchSeconds === 'number' ? usageData.totalWatchSeconds : 0;
        const bonusMins = typeof usageData.bonusMins === 'number' ? usageData.bonusMins : 0;
        usage = {
          date: dateKey,
          totalWatchSeconds,
          totalWatchMins: Math.floor(totalWatchSeconds / 60),
          ...evaluateLock(childData, totalWatchSeconds, timeHHMM, bonusMins, baseState.settings.pausedAll),
        };
      }

      return res.status(200).json({
        version,
        settings: baseState.settings,
        children: visibleChildren,
        ...(usage ? { usage } : {}),
      });
    } catch (err) {
      console.error('[live-state] fetch error:', err.message);
      return res.status(500).json({ error: 'Failed to retrieve live state.' });
    }
  }
);

// GET /api/live-state/stream — Server-Sent Events (SSE) push channel for instant Pause/Resume/Updates
router.get('/stream', attachStreamToken, authenticate, requireParentOrChild, (req, res) => {
  const uid = req.user.uid;
  const boundChildId = req.user.role === 'child' ? req.user.childId : null;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // Disable proxy buffering (Nginx/Render)
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const sendEvent = (eventName, data) => {
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {}
  };

  // Initial connected snapshot (0 Firestore reads)
  sendEvent('connected', { version: getAccountVersion(uid), timestamp: new Date().toISOString() });

  const unsubscribe = subscribe(uid, (payload) => {
    // Filter child-specific events for bound child tokens
    if (boundChildId && payload.childId && payload.childId !== boundChildId && !payload.pausedAll) {
      return;
    }
    sendEvent('state', payload);
  });

  // Keep-alive ping every 25s (0 Firestore reads)
  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {}
  }, 25000);
  if (typeof keepAlive.unref === 'function') keepAlive.unref();

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

module.exports = router;
