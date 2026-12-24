const crypto = require('crypto');
const router = require('express').Router();
const jwt = require('jsonwebtoken');
const { admin, db } = require('../firebase');
const authenticate = require('../middleware/authenticate');
const { requireParent } = require('../middleware/authorize');
const {
  validateBody,
  strictEmail,
  strictString,
  strictId,
} = require('../middleware/validate');
const {
  loginRateLimit,
  recordLoginFailure,
  clearLoginFailures,
} = require('../middleware/rateLimit');
const { getJwtSecret } = require('../config/secrets');
const {
  hashPassword,
  verifyPassword,
  verifyLegacyPlaintext,
} = require('../utils/password');

/**
 * Issues a signed child-device JWT.
 * Always sets role: 'child' (never 'parent').
 */
function issueChildToken({ email, childId = null, tokenVersion = 0, deviceId = null }) {
  const payload = {
    uid: email,
    email,
    role: 'child',
    childId: childId || null,
    deviceId: deviceId || null,
    tokenVersion,
    jti: crypto.randomUUID(),
  };
  return jwt.sign(payload, getJwtSecret(), { expiresIn: '365d' });
}

// POST /api/signup
router.post(
  '/signup',
  loginRateLimit,
  validateBody({
    email: strictEmail({ required: true }),
    password: strictString({ required: true, min: 6, max: 128, trim: false }),
  }),
  async (req, res) => {
    const { email: normalizedEmail, password } = req.body;

  try {
    const userRef = db.collection('accounts').doc(normalizedEmail);
    const doc = await userRef.get();
    if (doc.exists) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const passwordHash = await hashPassword(password);
    const now = new Date().toISOString();
    await userRef.set({
      email: normalizedEmail,
      passwordHash,
      passwordUpdatedAt: now,
      tokenVersion: 0,
    });

    const token = issueChildToken({ email: normalizedEmail, childId: null, tokenVersion: 0 });
    return res.status(201).json({ token, userId: normalizedEmail });
  } catch (err) {
    if (err && err.code === 'SCRYPT_OVERLOADED') {
      return res.status(503).json({ error: 'Authentication service is busy. Please try again shortly.' });
    }
    console.error('[auth] signup error:', err.message);
    return res.status(500).json({ error: 'Signup failed. Please try again.' });
  }
});

// POST /api/login — authenticates a child device (and verifies Parent Override password)
// Optional `childId`:
//   - If omitted: issues an unbound child JWT (preserves "Who's Watching?" multi-child selector)
//   - If provided: verifies ownership under the parent account and binds the JWT to that childId
// Legacy plaintext migration:
//   - Accounts with `passwordHash` are verified strictly against `passwordHash` (no plaintext fallback).
//   - Legacy accounts with only plaintext `password` are migrated atomically inside a transaction
//     using a precomputed hash so retries never recompute scrypt unnecessarily.
router.post(
  '/login',
  loginRateLimit,
  validateBody({
    email: strictEmail({ required: true }),
    // Keep min: 1 on login so existing legacy passwords continue working; enforce max: 128 before scrypt
    password: strictString({ required: true, min: 1, max: 128, trim: false }),
    childId: strictId({ required: false, allowEmpty: true }),
    deviceName: strictString({ required: false, min: 1, max: 60 }),
  }),
  async (req, res) => {
    const { email: normalizedEmail, password, childId, deviceName } = req.body;

  try {
    const userRef = db.collection('accounts').doc(normalizedEmail);
    const initialDoc = await userRef.get();

    if (!initialDoc.exists) {
      recordLoginFailure(req);
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const initialData = initialDoc.data() || {};
    let authenticated = false;
    let tokenVersion = typeof initialData.tokenVersion === 'number' ? initialData.tokenVersion : 0;

    if (typeof initialData.passwordHash === 'string' && initialData.passwordHash.length > 0) {
      // Already migrated account: verify strictly against passwordHash (never fall back to plaintext)
      authenticated = await verifyPassword(password, initialData.passwordHash);
    } else if (typeof initialData.password === 'string' && initialData.password.length > 0) {
      // Legacy plaintext account: verify first without mutating or hashing on failure
      const legacyMatched = verifyLegacyPlaintext(password, initialData.password);
      if (!legacyMatched) {
        recordLoginFailure(req);
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      // Precompute replacement scrypt hash ONCE before the transaction so retries are cheap
      const replacementHash = await hashPassword(password);
      const migratedAt = new Date().toISOString();

      const txResult = await db.runTransaction(async (tx) => {
        const freshDoc = await tx.get(userRef);
        if (!freshDoc.exists) {
          return { ok: false, version: 0 };
        }
        const freshData = freshDoc.data() || {};
        const freshVersion =
          typeof freshData.tokenVersion === 'number' ? freshData.tokenVersion : 0;

        if (typeof freshData.passwordHash === 'string' && freshData.passwordHash.length > 0) {
          // Another concurrent request already migrated this account: verify against the stored hash
          const matchedNew = await verifyPassword(password, freshData.passwordHash);
          return { ok: matchedNew, version: freshVersion };
        }

        if (
          typeof freshData.password === 'string' &&
          verifyLegacyPlaintext(password, freshData.password)
        ) {
          // Atomically replace plaintext with scrypt hash and delete legacy field
          tx.update(userRef, {
            passwordHash: replacementHash,
            password: admin.firestore.FieldValue.delete(),
            passwordMigratedAt: migratedAt,
            passwordUpdatedAt: migratedAt,
          });
          return { ok: true, version: freshVersion };
        }

        // Legacy password changed concurrently during migration attempt
        return { ok: false, version: freshVersion };
      });

      authenticated = txResult.ok;
      tokenVersion = txResult.version;
    }

    if (!authenticated) {
      recordLoginFailure(req);
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    let verifiedChildId = null;
    if (childId !== undefined && childId !== null && String(childId).trim() !== '') {
      const requestedChildId = String(childId).trim();
      const childDoc = await db
        .collection('users')
        .doc(normalizedEmail)
        .collection('children')
        .doc(requestedChildId)
        .get();
      if (!childDoc.exists) {
        return res.status(404).json({ error: 'Child profile not found for this account.' });
      }
      verifiedChildId = requestedChildId;
    }

    let deviceId = null;
    if (deviceName) {
      deviceId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      await db
        .collection('accounts')
        .doc(normalizedEmail)
        .collection('devices')
        .doc(deviceId)
        .set({
          deviceId,
          deviceName,
          childId: verifiedChildId,
          revoked: false,
          createdAt: nowIso,
          lastSeenAt: nowIso,
        });
    }

    clearLoginFailures(req);
    const token = issueChildToken({
      email: normalizedEmail,
      childId: verifiedChildId,
      tokenVersion,
      deviceId,
    });
    return res.status(200).json({
      token,
      userId: normalizedEmail,
      ...(verifiedChildId ? { childId: verifiedChildId } : {}),
      ...(deviceId ? { deviceId } : {}),
    });
  } catch (err) {
    if (err && err.code === 'SCRYPT_OVERLOADED') {
      return res.status(503).json({ error: 'Authentication service is busy. Please try again shortly.' });
    }
    console.error('[auth] login error:', err.message);
    return res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

// POST /api/device-password — PARENT ONLY
// Stores only the scrypt passwordHash, removes any legacy plaintext password,
// and increments tokenVersion to immediately revoke all previously issued child JWTs.
router.post(
  '/device-password',
  authenticate,
  requireParent,
  validateBody({
    password: strictString({ required: true, min: 6, max: 128, trim: false }),
  }),
  async (req, res) => {
    const { password } = req.body;
    const email = req.user.email;
  try {
    const passwordHash = await hashPassword(password);
    const now = new Date().toISOString();
    await db
      .collection('accounts')
      .doc(email)
      .set(
        {
          email,
          passwordHash,
          password: admin.firestore.FieldValue.delete(),
          passwordUpdatedAt: now,
          tokenVersion: admin.firestore.FieldValue.increment(1),
        },
        { merge: true }
      );
    authenticate.invalidateAuthCache(email);
    return res.status(200).json({ message: 'Device password updated successfully.' });
  } catch (err) {
    if (err && err.code === 'SCRYPT_OVERLOADED') {
      return res.status(503).json({ error: 'Authentication service is busy. Please try again shortly.' });
    }
    console.error('[auth] device-password error:', err.message);
    return res.status(500).json({ error: 'Failed to update device password.' });
  }
});

module.exports = router;
