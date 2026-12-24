const { db } = require('../firebase');
const { isValidId } = require('./validate');

/**
 * Role-based authorization middleware factory.
 * Rejects unauthenticated requests with 401 and unauthorized roles with 403.
 */
const requireRole = (...allowedRoles) => (req, res, next) => {
  if (!req.user || !req.user.role) {
    return res.status(401).json({ error: 'Unauthorized: Missing verified identity.' });
  }
  if (!allowedRoles.includes(req.user.role)) {
    return res.status(403).json({
      error: 'Forbidden: Insufficient permissions for this operation.',
    });
  }
  return next();
};

const requireParent = requireRole('parent');
const requireParentOrChild = requireRole('parent', 'child');

/**
 * Extracts target childId from the specified request source.
 */
function extractChildId(req, source) {
  if (source === 'params') return req.params?.childId;
  if (source === 'body') return req.body?.childId;
  if (source === 'query') return req.query?.childId;
  return req.params?.childId || req.body?.childId || req.query?.childId;
}

/**
 * Ensures the authenticated identity is allowed to access the requested childId:
 *   1. Child-bound tokens (req.user.childId set) may ONLY access their assigned childId (403 otherwise).
 *   2. Verifies users/{req.user.uid}/children/{childId} actually exists in Firestore (404 otherwise),
 *      preventing cross-parent IDOR and accidental creation of orphan documents.
 *   3. Attaches req.childRef, req.childDoc, and req.targetChildId for downstream handlers.
 */
const requireChildAccess = (source = 'auto') => async (req, res, next) => {
  if (!req.user || !req.user.uid) {
    return res.status(401).json({ error: 'Unauthorized: Missing verified identity.' });
  }

  const rawChildId = extractChildId(req, source);
  const childId = typeof rawChildId === 'string' ? rawChildId.trim() : '';

  if (!childId) {
    return res.status(400).json({
      error: 'Validation failed.',
      details: [{ field: 'childId', message: 'childId is required.' }],
    });
  }
  if (!isValidId(childId)) {
    return res.status(400).json({
      error: 'Validation failed.',
      details: [{ field: 'childId', message: 'childId contains invalid characters or length.' }],
    });
  }

  // Enforce strict single-child binding on bound child tokens
  if (req.user.role === 'child' && req.user.childId && req.user.childId !== childId) {
    return res.status(403).json({
      error: 'Forbidden: This device token is not authorized for the requested child profile.',
    });
  }

  try {
    const childRef = db
      .collection('users')
      .doc(req.user.uid)
      .collection('children')
      .doc(childId);

    const childDoc = await childRef.get();
    if (!childDoc.exists) {
      return res.status(404).json({ error: 'Child profile not found.' });
    }

    req.childRef = childRef;
    req.childDoc = childDoc;
    req.targetChildId = childId;
    return next();
  } catch (err) {
    console.error('[authorize] child access verification error:', err.message);
    return res.status(500).json({ error: 'Failed to verify child profile access.' });
  }
};

module.exports = {
  requireRole,
  requireParent,
  requireParentOrChild,
  requireChildAccess,
};
