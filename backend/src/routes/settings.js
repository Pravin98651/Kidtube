const router = require('express').Router();
const { db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParent, requireParentOrChild } = require('../middleware/authorize');
const { validateBody, strictBoolean } = require('../middleware/validate');
const { publishStateChange } = require('../services/liveState');

const DEFAULT_SETTINGS = {
  disableShorts: true,
  educationalTollbooth: false,
  pausedAll: false,
};

// GET /api/settings — PARENT or CHILD: fetch global settings for the authenticated account
router.get('/', authenticate, requireParentOrChild, async (req, res) => {
  try {
    const doc = await db
      .collection('users')
      .doc(req.user.uid)
      .collection('settings')
      .doc('global')
      .get();

    return res.status(200).json(doc.exists ? { ...DEFAULT_SETTINGS, ...doc.data() } : DEFAULT_SETTINGS);
  } catch (err) {
    console.error('[settings] fetch error:', err.message);
    return res.status(500).json({ error: 'Failed to fetch settings.' });
  }
});

// POST /api/settings — PARENT ONLY: update global settings (strict booleans, no coercion)
router.post(
  '/',
  authenticate,
  requireParent,
  validateBody(
    {
      disableShorts: strictBoolean({ required: false }),
      educationalTollbooth: strictBoolean({ required: false }),
      pausedAll: strictBoolean({ required: false }),
    },
    { requireAtLeastOne: true }
  ),
  async (req, res) => {
    const update = {};
    if (req.body.disableShorts !== undefined) update.disableShorts = req.body.disableShorts;
    if (req.body.educationalTollbooth !== undefined) {
      update.educationalTollbooth = req.body.educationalTollbooth;
    }
    if (req.body.pausedAll !== undefined) update.pausedAll = req.body.pausedAll;

    try {
      await db
        .collection('users')
        .doc(req.user.uid)
        .collection('settings')
        .doc('global')
        .set(update, { merge: true });

      publishStateChange(req.user.uid, {
        type: 'settings_updated',
        ...(update.pausedAll !== undefined ? { pausedAll: update.pausedAll } : {}),
      });
      return res.status(200).json({ message: 'Settings updated.', settings: update });
    } catch (err) {
      console.error('[settings] update error:', err.message);
      return res.status(500).json({ error: 'Failed to update settings.' });
    }
  }
);

module.exports = router;
