const router = require('express').Router();
const { db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParent } = require('../middleware/authorize');
const { invalidateChildFeedCache } = require('./videos');

async function deleteSubcollection(parentRef, subName) {
  const snap = await parentRef.collection(subName).get();
  if (snap.empty) return 0;
  const batch = db.batch();
  for (const doc of snap.docs) {
    batch.delete(doc.ref);
  }
  await batch.commit();
  return snap.size;
}

// DELETE /api/account — PARENT ONLY: permanently deletes account, settings, children,
// subscriptions, history, hiddenVideos, and usage records across Firestore.
router.delete('/', authenticate, requireParent, async (req, res) => {
  const uid = req.user.uid;
  try {
    const userRef = db.collection('users').doc(uid);
    const childrenSnap = await userRef.collection('children').get();

    let deletedChildren = 0;
    let deletedSubDocs = 0;

    for (const childDoc of childrenSnap.docs) {
      const childRef = childDoc.ref;
      for (const subName of ['subscriptions', 'allowedVideos', 'playlists', 'history', 'hiddenVideos', 'usage', 'watchRequests']) {
        deletedSubDocs += await deleteSubcollection(childRef, subName);
      }
      await childRef.delete();
      invalidateChildFeedCache(uid, childDoc.id);
      deletedChildren += 1;
    }

    await deleteSubcollection(userRef, 'settings');
    await deleteSubcollection(db.collection('accounts').doc(uid), 'devices');
    await db.collection('accounts').doc(uid).delete();
    authenticate.invalidateAuthCache(uid);

    return res.status(200).json({
      success: true,
      message: 'Account and all associated child data permanently deleted.',
      deleted: {
        children: deletedChildren,
        subDocuments: deletedSubDocs,
      },
    });
  } catch (err) {
    console.error('[account] deletion error:', err.message);
    return res.status(500).json({ error: 'Failed to delete account data.' });
  }
});

module.exports = router;
