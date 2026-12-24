const router = require('express').Router();
const { db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParent, requireParentOrChild, requireChildAccess } = require('../middleware/authorize');
const {
  validateBody,
  validateParams,
  strictString,
  strictInt,
  strictId,
  strictBoolean,
  strictTimeHHMM,
} = require('../middleware/validate');
const { getLocalDateAndTime } = require('./usage');
const { publishStateChange } = require('../services/liveState');

const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

function strictAvatar() {
  return (raw, field) => {
    if (raw === undefined || raw === null) return { value: undefined };
    if (typeof raw !== 'string') return { error: `${field} must be a string.` };
    const val = raw.trim();
    if (val === '') return { value: '' };
    if (val.length <= 16 && !/[:/]/.test(val)) return { value: val }; // Emoji avatar
    if (val.length > 500) return { error: `${field} must be at most 500 characters.` };
    try {
      const parsed = new URL(val);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return { value: val };
    } catch {}
    return { error: `${field} must be an emoji or a valid http(s) URL.` };
  };
}

// POST /api/children — PARENT ONLY: create a new child profile
router.post(
  '/',
  authenticate,
  requireParent,
  validateBody({
    name: strictString({ required: true, min: 1, max: 80 }),
    avatar: strictAvatar(),
    accentColor: strictString({ required: false, min: 7, max: 7, pattern: HEX_COLOR_REGEX, label: 'hex color' }),
  }),
  async (req, res) => {
    const { name, avatar, accentColor } = req.body;
    try {
      const childRef = db
        .collection('users')
        .doc(req.user.uid)
        .collection('children')
        .doc();

      const childData = {
        id: childRef.id,
        name,
        avatar: avatar || '🦁',
        accentColor: accentColor || '#FF0000',
        paused: false,
        stars: 0,
        dailyLimitMins: 60,
        bedtime: '',
        hiddenVideos: [],
        createdAt: new Date().toISOString(),
      };

      await childRef.set(childData);
      publishStateChange(req.user.uid, { type: 'child_created', childId: childRef.id });
      return res.status(201).json(childData);
    } catch (err) {
      console.error('[children] create error:', err.message);
      return res.status(500).json({ error: 'Failed to create child profile.' });
    }
  }
);

// GET /api/children — PARENT or CHILD
router.get('/', authenticate, requireParentOrChild, async (req, res) => {
  try {
    if (req.user.role === 'child' && req.user.childId) {
      const boundDoc = await db
        .collection('users')
        .doc(req.user.uid)
        .collection('children')
        .doc(req.user.childId)
        .get();
      return res.status(200).json(boundDoc.exists ? [boundDoc.data()] : []);
    }

    const snapshot = await db
      .collection('users')
      .doc(req.user.uid)
      .collection('children')
      .orderBy('createdAt', 'asc')
      .get();

    const children = snapshot.docs.map((doc) => doc.data());
    return res.status(200).json(children);
  } catch (err) {
    console.error('[children] fetch error:', err.message);
    return res.status(500).json({ error: 'Failed to fetch child profiles.' });
  }
});

// POST /api/children/pause-all — PARENT ONLY: global pause/resume for ALL child profiles
router.post(
  '/pause-all',
  authenticate,
  requireParent,
  validateBody({ paused: strictBoolean({ required: true }) }),
  async (req, res) => {
    const { paused } = req.body;
    try {
      const userRef = db.collection('users').doc(req.user.uid);
      const childrenSnap = await userRef.collection('children').get();
      const batch = db.batch();

      batch.set(userRef.collection('settings').doc('global'), { pausedAll: paused }, { merge: true });
      childrenSnap.docs.forEach((doc) => {
        batch.set(doc.ref, { paused }, { merge: true });
      });

      await batch.commit();
      publishStateChange(req.user.uid, { type: 'pause_all', pausedAll: paused, paused });
      return res.status(200).json({
        success: true,
        paused,
        updatedCount: childrenSnap.docs.length,
      });
    } catch (err) {
      console.error('[children] pause-all error:', err.message);
      return res.status(500).json({ error: 'Failed to update global pause state.' });
    }
  }
);

// POST /api/children/:childId/profile — PARENT or CHILD: customize kid-friendly avatar & color theme
router.post(
  '/:childId/profile',
  authenticate,
  requireParentOrChild,
  validateParams({ childId: strictId({ required: true }) }),
  validateBody(
    {
      avatar: strictAvatar(),
      accentColor: strictString({ required: false, min: 7, max: 7, pattern: HEX_COLOR_REGEX, label: 'hex color' }),
    },
    { requireAtLeastOne: true }
  ),
  requireChildAccess('params'),
  async (req, res) => {
    const update = {};
    if (req.body.avatar !== undefined) update.avatar = req.body.avatar;
    if (req.body.accentColor !== undefined) update.accentColor = req.body.accentColor;

    try {
      await req.childRef.set(update, { merge: true });
      publishStateChange(req.user.uid, { type: 'profile_updated', childId: req.params.childId });
      return res.status(200).json({ success: true, updated: update });
    } catch (err) {
      console.error('[children] profile customization error:', err.message);
      return res.status(500).json({ error: 'Failed to update profile appearance.' });
    }
  }
);

// POST /api/children/:childId/pause — PARENT ONLY: one-tap Pause / Resume ("Dinner Time!")
router.post(
  '/:childId/pause',
  authenticate,
  requireParent,
  validateParams({ childId: strictId({ required: true }) }),
  validateBody({ paused: strictBoolean({ required: true }) }),
  requireChildAccess('params'),
  async (req, res) => {
    const { paused } = req.body;
    try {
      await req.childRef.set({ paused }, { merge: true });
      publishStateChange(req.user.uid, { type: 'child_pause', childId: req.params.childId, paused });
      return res.status(200).json({ success: true, paused });
    } catch (err) {
      console.error('[children] pause error:', err.message);
      return res.status(500).json({ error: 'Failed to update pause state.' });
    }
  }
);

// POST /api/children/:childId/bonus — PARENT ONLY: grant +15 (or 1–120) bonus minutes today
router.post(
  '/:childId/bonus',
  authenticate,
  requireParent,
  validateParams({ childId: strictId({ required: true }) }),
  validateBody({
    minutes: strictInt({ required: false, min: 1, max: 120 }),
    tzOffsetMins: strictInt({ required: false, min: -840, max: 840 }),
  }),
  requireChildAccess('params'),
  async (req, res) => {
    const minutes = req.body.minutes ?? 15;
    const tzOffsetMins = req.body.tzOffsetMins ?? 0;
    const { dateKey } = getLocalDateAndTime(tzOffsetMins);
    const usageRef = req.childRef.collection('usage').doc(dateKey);

    try {
      const nextBonus = await db.runTransaction(async (tx) => {
        const doc = await tx.get(usageRef);
        const current = doc.exists && typeof doc.data().bonusMins === 'number' ? doc.data().bonusMins : 0;
        const updated = current + minutes;
        tx.set(usageRef, { date: dateKey, bonusMins: updated }, { merge: true });
        return updated;
      });
      publishStateChange(req.user.uid, { type: 'bonus_granted', childId: req.params.childId });
      return res.status(200).json({ success: true, date: dateKey, minutesAdded: minutes, bonusMins: nextBonus });
    } catch (err) {
      console.error('[children] bonus error:', err.message);
      return res.status(500).json({ error: 'Failed to grant bonus minutes.' });
    }
  }
);

// POST /api/children/:childId/settings — PARENT ONLY: update screen time rules
router.post(
  '/:childId/settings',
  authenticate,
  requireParent,
  validateParams({ childId: strictId({ required: true }) }),
  validateBody(
    {
      dailyLimitMins: strictInt({ required: false, min: 0, max: 1440 }),
      bedtime: strictTimeHHMM({ required: false }),
    },
    { requireAtLeastOne: true }
  ),
  requireChildAccess('params'),
  async (req, res) => {
    const update = {};
    if (req.body.dailyLimitMins !== undefined) update.dailyLimitMins = req.body.dailyLimitMins;
    if (req.body.bedtime !== undefined) update.bedtime = req.body.bedtime;

    try {
      await req.childRef.set(update, { merge: true });
      publishStateChange(req.user.uid, { type: 'settings_updated', childId: req.params.childId });
      return res.status(200).json({ success: true, updated: update });
    } catch (err) {
      console.error('[children] settings error:', err.message);
      return res.status(500).json({ error: 'Failed to update child settings.' });
    }
  }
);

// DELETE /api/children/:childId — PARENT ONLY: remove child profile & subcollections
router.delete(
  '/:childId',
  authenticate,
  requireParent,
  validateParams({ childId: strictId({ required: true }) }),
  requireChildAccess('params'),
  async (req, res) => {
    try {
      const childRef = req.childRef;
      const batch = db.batch();
      for (const sub of ['subscriptions', 'allowedVideos', 'playlists', 'history', 'hiddenVideos', 'usage', 'watchRequests']) {
        const snap = await childRef.collection(sub).get();
        snap.docs.forEach((doc) => batch.delete(doc.ref));
      }
      batch.delete(childRef);
      await batch.commit();
      publishStateChange(req.user.uid, { type: 'child_deleted', childId: req.params.childId });

      return res.status(200).json({ success: true, message: 'Child profile deleted.' });
    } catch (err) {
      console.error('[children] delete error:', err.message);
      return res.status(500).json({ error: 'Failed to delete child profile.' });
    }
  }
);

module.exports = router;
