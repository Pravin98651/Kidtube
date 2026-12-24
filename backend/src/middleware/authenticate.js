const jwt = require('jsonwebtoken');
const { admin, db } = require('../firebase');
const { getJwtSecret } = require('../config/secrets');

/**
 * Authentication middleware.
 *
 * Strategy 1 — Firebase ID Token (Parent Dashboard):
 *   Verified with checkRevoked = true. Always assigned role: 'parent'.
 *   Never falls through to the legacy child-JWT role fallback.
 *
 * Strategy 2 — Custom JWT (Child Device):
 *   Always assigned role: 'child' (even if a token omits role or tries to claim 'parent').
 *   Legacy child JWTs without a `role` claim are treated as unbound `role: 'child'`
 *   as long as `accounts/{uid}.tokenVersion` is 0 / unset.
 *   New child JWTs carry `tokenVersion` which must match `accounts/{uid}.tokenVersion`,
 *   allowing immediate revocation when the parent changes the device password.
 */
const authenticate = async (req, res, next) => {
  let jwtSecret;
  try {
    jwtSecret = getJwtSecret();
  } catch (_err) {
    console.error('[authenticate] FATAL: JWT_SECRET is missing or insecure.');
    return res.status(500).json({ error: 'Server authentication is misconfigured.' });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing or malformed token' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized: Missing or malformed token' });
  }

  // Strategy 1: Try Firebase ID Token (parent web dashboard)
  let looksLikeFirebaseError = false;
  try {
    const decoded = await admin.auth().verifyIdToken(token, true);
    if (!decoded || !decoded.email) {
      return res.status(401).json({ error: 'Unauthorized: Firebase token missing email claim' });
    }
    const email = decoded.email.toLowerCase();
    req.user = {
      uid: email,
      email,
      role: 'parent',
      authSource: 'firebase',
      childId: null,
      tokenVersion: null,
      isLegacy: false,
    };
    return next();
  } catch (firebaseErr) {
    // If Firebase explicitly identifies a revoked/expired/disabled ID token, reject immediately
    if (
      firebaseErr &&
      (firebaseErr.code === 'auth/id-token-revoked' ||
        firebaseErr.code === 'auth/id-token-expired' ||
        firebaseErr.code === 'auth/user-disabled')
    ) {
      return res.status(401).json({ error: 'Unauthorized: Token has expired or been revoked' });
    }
    looksLikeFirebaseError = true;
  }

  // Strategy 2: Try custom child-device JWT (never grants parent role)
  try {
    const decoded = jwt.verify(token, jwtSecret);
    const rawEmail = decoded && (decoded.email || decoded.uid);
    if (!rawEmail || typeof rawEmail !== 'string') {
      return res.status(401).json({ error: 'Unauthorized: Invalid token claims' });
    }

    const email = rawEmail.toLowerCase();
    const isLegacy = decoded.role === undefined;

    // Validate tokenVersion against trusted server-side account record for revocation
    const accountDoc = await db.collection('accounts').doc(email).get();
    if (!accountDoc.exists) {
      return res.status(401).json({ error: 'Unauthorized: Account not found' });
    }
    const currentVersion =
      typeof accountDoc.data().tokenVersion === 'number'
        ? accountDoc.data().tokenVersion
        : 0;

    if (isLegacy) {
      // Legacy unbound child JWTs remain valid ONLY until the parent rotates the device password
      if (currentVersion !== 0) {
        return res.status(401).json({ error: 'Unauthorized: Legacy token has been revoked' });
      }
    } else {
      const tokenVersion = typeof decoded.tokenVersion === 'number' ? decoded.tokenVersion : -1;
      if (tokenVersion !== currentVersion) {
        return res.status(401).json({ error: 'Unauthorized: Token has been revoked' });
      }
    }

    const boundChildId =
      !isLegacy && typeof decoded.childId === 'string' && decoded.childId.trim()
        ? decoded.childId.trim()
        : null;

    const deviceId =
      !isLegacy && typeof decoded.deviceId === 'string' && decoded.deviceId.trim()
        ? decoded.deviceId.trim()
        : null;

    // Single-device remote revocation check (only affects that specific device)
    if (deviceId) {
      const deviceRef = db
        .collection('accounts')
        .doc(email)
        .collection('devices')
        .doc(deviceId);
      const deviceDoc = await deviceRef.get();
      if (!deviceDoc.exists || deviceDoc.data()?.revoked === true) {
        return res.status(401).json({ error: 'Unauthorized: Device has been revoked' });
      }
      // Best-effort lastSeenAt update (non-blocking)
      deviceRef.set({ lastSeenAt: new Date().toISOString() }, { merge: true }).catch(() => {});
    }

    req.user = {
      uid: email,
      email,
      role: 'child', // Principle of least privilege: custom JWTs NEVER receive parent permissions
      authSource: 'jwt',
      childId: boundChildId,
      deviceId,
      tokenVersion: isLegacy ? 0 : currentVersion,
      isLegacy,
    };
    return next();
  } catch (jwtErr) {
    if (jwtErr && jwtErr.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Unauthorized: Token has expired' });
    }
    if (looksLikeFirebaseError) {
      return res.status(401).json({ error: 'Unauthorized: Invalid token' });
    }
    return res.status(401).json({ error: 'Unauthorized: Invalid token' });
  }
};

module.exports = authenticate;
