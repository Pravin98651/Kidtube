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
  strictTimeHHMM,
  strictHttpUrl,
} = require('../middleware/validate');

// POST /api/children — PARENT ONLY: create a new child profile
router.post(
  '/',
  authenticate,
  requireParent,
  validateBody({
    name: strictString({ required: true, min: 1, max: 80 }),
    avatar: strictHttpUrl({ required: false, max: 500 }),
  }),
  async (req, res) => {
    const { name, avatar } = req.body;
    try {
      const childRef = db
        .collection('users')
        .doc(req.user.uid)
        .collection('children')
        .doc();

      const childData = {
        id: childRef.id,
        name,
        avatar: avatar || '',
        stars: 0,
        dailyLimitMins: 60,
        bedtime: '',
        hiddenVideos: [],
        createdAt: new Date().toISOString(),
      };

      await childRef.set(childData);
      return res.status(201).json(childData);
    } catch (err) {
      console.error('[children] create error:', err.message);
      return res.status(500).json({ error: 'Failed to create child profile.' });
    }
  }
);

// GET /api/children — PARENT or CHILD:
//   - Parent & unbound child tokens receive all child profiles under req.user.uid.
//   - Bound child tokens receive ONLY their assigned child profile.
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
      return res.status(200).json({ success: true, updated: update });
    } catch (err) {
      console.error('[children] settings error:', err.message);
      return res.status(500).json({ error: 'Failed to update child settings.' });
    }
  }
);

// DELETE /api/children/:childId — PARENT ONLY: remove a child profile and its subscriptions
router.delete(
  '/:childId',
  authenticate,
  requireParent,
  validateParams({ childId: strictId({ required: true }) }),
  requireChildAccess('params'),
  async (req, res) => {
    try {
      const childRef = req.childRef;
      const subsSnapshot = await childRef.collection('subscriptions').get();
      const batch = db.batch();
      subsSnapshot.docs.forEach((doc) => {
        batch.delete(doc.ref);
      });
      batch.delete(childRef);
      await batch.commit();

      return res.status(200).json({ success: true, message: 'Child profile deleted.' });
    } catch (err) {
      console.error('[children] delete error:', err.message);
      return res.status(500).json({ error: 'Failed to delete child profile.' });
    }
  }
);

module.exports = router;
