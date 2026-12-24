const router = require('express').Router();
const { db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParent } = require('../middleware/authorize');
const { validateParams, strictId } = require('../middleware/validate');

// GET /api/devices — PARENT ONLY: list linked child devices for the account
router.get('/', authenticate, requireParent, async (req, res) => {
  try {
    const snap = await db
      .collection('accounts')
      .doc(req.user.uid)
      .collection('devices')
      .orderBy('createdAt', 'desc')
      .get();
    return res.status(200).json(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  } catch (err) {
    console.error('[devices] list error:', err.message);
    return res.status(500).json({ error: 'Failed to list linked devices.' });
  }
});

// POST /api/devices/:deviceId/revoke — PARENT ONLY: revoke a single device without resetting password
router.post(
  '/:deviceId/revoke',
  authenticate,
  requireParent,
  validateParams({ deviceId: strictId({ required: true }) }),
  async (req, res) => {
    const { deviceId } = req.params;
    try {
      const deviceRef = db
        .collection('accounts')
        .doc(req.user.uid)
        .collection('devices')
        .doc(deviceId);
      const doc = await deviceRef.get();
      if (!doc.exists) {
        return res.status(404).json({ error: 'Device not found.' });
      }
      await deviceRef.update({
        revoked: true,
        revokedAt: new Date().toISOString(),
      });
      authenticate.invalidateDeviceCache(req.user.uid, deviceId);
      return res.status(200).json({ success: true, message: 'Device revoked successfully.' });
    } catch (err) {
      console.error('[devices] revoke error:', err.message);
      return res.status(500).json({ error: 'Failed to revoke device.' });
    }
  }
);

// DELETE /api/devices/:deviceId — PARENT ONLY: remove a device entry
router.delete(
  '/:deviceId',
  authenticate,
  requireParent,
  validateParams({ deviceId: strictId({ required: true }) }),
  async (req, res) => {
    const { deviceId } = req.params;
    try {
      const deviceRef = db
        .collection('accounts')
        .doc(req.user.uid)
        .collection('devices')
        .doc(deviceId);
      const doc = await deviceRef.get();
      if (!doc.exists) {
        return res.status(404).json({ error: 'Device not found.' });
      }
      await deviceRef.delete();
      authenticate.invalidateDeviceCache(req.user.uid, deviceId);
      return res.status(200).json({ success: true, message: 'Device removed.' });
    } catch (err) {
      console.error('[devices] delete error:', err.message);
      return res.status(500).json({ error: 'Failed to delete device.' });
    }
  }
);

module.exports = router;
