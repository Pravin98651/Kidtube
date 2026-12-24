const router = require('express').Router();
const { admin, db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParent, requireParentOrChild, requireChildAccess } = require('../middleware/authorize');
const {
  validateBody,
  validateQuery,
  validateParams,
  strictId,
  strictString,
} = require('../middleware/validate');

// GET /api/playlists?childId=xxx — PARENT or CHILD: list curated playlists for a child
router.get(
  '/',
  authenticate,
  requireParentOrChild,
  validateQuery({ childId: strictId({ required: true }) }),
  requireChildAccess('query'),
  async (req, res) => {
    try {
      const snap = await req.childRef
        .collection('playlists')
        .orderBy('createdAt', 'desc')
        .get();
      return res.status(200).json(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      console.error('[playlists] fetch error:', err.message);
      return res.status(500).json({ error: 'Failed to fetch playlists.' });
    }
  }
);

// POST /api/playlists — PARENT ONLY: create a curated playlist
router.post(
  '/',
  authenticate,
  requireParent,
  validateBody({
    childId: strictId({ required: true }),
    name: strictString({ required: true, min: 1, max: 60 }),
    description: strictString({ required: false, min: 0, max: 200 }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const { name, description } = req.body;
    try {
      const playlistRef = req.childRef.collection('playlists').doc();
      const playlistData = {
        id: playlistRef.id,
        name,
        description: description || '',
        videoIds: [],
        createdAt: new Date().toISOString(),
      };
      await playlistRef.set(playlistData);
      return res.status(201).json(playlistData);
    } catch (err) {
      console.error('[playlists] create error:', err.message);
      return res.status(500).json({ error: 'Failed to create playlist.' });
    }
  }
);

// POST /api/playlists/:playlistId/videos — PARENT ONLY: add a video to a playlist
router.post(
  '/:playlistId/videos',
  authenticate,
  requireParent,
  validateParams({ playlistId: strictId({ required: true }) }),
  validateBody({
    childId: strictId({ required: true }),
    videoId: strictId({ required: true }),
  }),
  requireChildAccess('body'),
  async (req, res) => {
    const { playlistId } = req.params;
    const { videoId } = req.body;
    try {
      const playlistRef = req.childRef.collection('playlists').doc(playlistId);
      const doc = await playlistRef.get();
      if (!doc.exists) {
        return res.status(404).json({ error: 'Playlist not found.' });
      }
      await playlistRef.update({
        videoIds: admin.firestore.FieldValue.arrayUnion(videoId),
      });
      return res.status(200).json({ success: true, playlistId, videoId });
    } catch (err) {
      console.error('[playlists] add video error:', err.message);
      return res.status(500).json({ error: 'Failed to add video to playlist.' });
    }
  }
);

// DELETE /api/playlists/:playlistId/videos/:videoId?childId=xxx — PARENT ONLY
router.delete(
  '/:playlistId/videos/:videoId',
  authenticate,
  requireParent,
  validateParams({
    playlistId: strictId({ required: true }),
    videoId: strictId({ required: true }),
  }),
  validateQuery({ childId: strictId({ required: true }) }),
  requireChildAccess('query'),
  async (req, res) => {
    const { playlistId, videoId } = req.params;
    try {
      const playlistRef = req.childRef.collection('playlists').doc(playlistId);
      const doc = await playlistRef.get();
      if (!doc.exists) {
        return res.status(404).json({ error: 'Playlist not found.' });
      }
      await playlistRef.update({
        videoIds: admin.firestore.FieldValue.arrayRemove(videoId),
      });
      return res.status(200).json({ success: true });
    } catch (err) {
      console.error('[playlists] remove video error:', err.message);
      return res.status(500).json({ error: 'Failed to remove video from playlist.' });
    }
  }
);

// DELETE /api/playlists/:playlistId?childId=xxx — PARENT ONLY: delete a playlist
router.delete(
  '/:playlistId',
  authenticate,
  requireParent,
  validateParams({ playlistId: strictId({ required: true }) }),
  validateQuery({ childId: strictId({ required: true }) }),
  requireChildAccess('query'),
  async (req, res) => {
    const { playlistId } = req.params;
    try {
      const playlistRef = req.childRef.collection('playlists').doc(playlistId);
      const doc = await playlistRef.get();
      if (!doc.exists) {
        return res.status(404).json({ error: 'Playlist not found.' });
      }
      await playlistRef.delete();
      return res.status(200).json({ success: true, message: 'Playlist deleted.' });
    } catch (err) {
      console.error('[playlists] delete error:', err.message);
      return res.status(500).json({ error: 'Failed to delete playlist.' });
    }
  }
);

module.exports = router;
