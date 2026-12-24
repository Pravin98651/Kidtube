const jwt = require('jsonwebtoken');
const { admin, db } = require('../firebase');
const { getJwtSecret } = require('../config/secrets');

const AUTH_CACHE_TTL_MS = 30 * 1000;
const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;

const accountCache = new Map(); // email -> { tokenVersion, exists, expiresAt }
const deviceCache = new Map();  // `${email}:${deviceId}` -> { revoked, exists, expiresAt }
const lastSeenMap = new Map();  // `${email}:${deviceId}` -> timestamp ms

function setBounded(map, key, val) {
  if (map.has(key)) map.delete(key);
  while (map.size >= MAX_CACHE_ENTRIES) {
    map.delete(map.keys().next().value);
  }
  map.set(key, val);
}

function invalidateAuthCache(email) {
  if (!email) return;
  const key = String(email).toLowerCase();
  accountCache.delete(key);
  const prefix = `${key}:`;
  for (const k of deviceCache.keys()) {
    if (k.startsWith(prefix)) deviceCache.delete(k);
  }
}

function invalidateDeviceCache(email, deviceId) {
  if (!email || !deviceId) return;
  deviceCache.delete(`${String(email).toLowerCase()}:${deviceId}`);
}

function peekJwtAlg(token) {
  try {
    const dot = token.indexOf('.');
    if (dot <= 0) return null;
    const header = JSON.parse(Buffer.from(token.slice(0, dot), 'base64url').toString('utf8'));
    return header && typeof header.alg === 'string' ? header.alg : null;
  } catch {
    return null;
  }
}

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

  // Fast path: custom child-device JWTs use HS256; skip expensive Firebase RS256 check
  const alg = peekJwtAlg(token);
  let looksLikeFirebaseError = false;

  if (alg !== 'HS256') {
    // Strategy 1: Try Firebase ID Token (parent web dashboard)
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
    const now = Date.now();

    // Validate tokenVersion against cached (30s TTL) trusted server-side account record
    let accEntry = accountCache.get(email);
    if (!accEntry || accEntry.expiresAt <= now) {
      const accountDoc = await db.collection('accounts').doc(email).get();
      accEntry = accountDoc.exists
        ? {
            exists: true,
            tokenVersion:
              typeof accountDoc.data().tokenVersion === 'number'
                ? accountDoc.data().tokenVersion
                : 0,
            expiresAt: now + AUTH_CACHE_TTL_MS,
          }
        : { exists: false, tokenVersion: -1, expiresAt: now + 5000 };
      setBounded(accountCache, email, accEntry);
    }

    if (!accEntry.exists) {
      return res.status(401).json({ error: 'Unauthorized: Account not found' });
    }
    const currentVersion = accEntry.tokenVersion;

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

    // Single-device remote revocation check (cached 30s TTL, invalidated immediately on revoke/delete)
    if (deviceId) {
      const devKey = `${email}:${deviceId}`;
      let devEntry = deviceCache.get(devKey);
      if (!devEntry || devEntry.expiresAt <= now) {
        const deviceRef = db
          .collection('accounts')
          .doc(email)
          .collection('devices')
          .doc(deviceId);
        const deviceDoc = await deviceRef.get();
        devEntry = {
          exists: deviceDoc.exists,
          revoked: deviceDoc.exists && deviceDoc.data()?.revoked === true,
          expiresAt: now + AUTH_CACHE_TTL_MS,
        };
        setBounded(deviceCache, devKey, devEntry);
      }
      if (!devEntry.exists || devEntry.revoked) {
        return res.status(401).json({ error: 'Unauthorized: Device has been revoked' });
      }
      // Throttle lastSeenAt writes to at most once every 5 minutes per device (avoids write storms)
      const prevSeen = lastSeenMap.get(devKey) || 0;
      if (now - prevSeen >= LAST_SEEN_THROTTLE_MS) {
        setBounded(lastSeenMap, devKey, now);
        db.collection('accounts')
          .doc(email)
          .collection('devices')
          .doc(deviceId)
          .set({ lastSeenAt: new Date(now).toISOString() }, { merge: true })
          .catch(() => {});
      }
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

authenticate.invalidateAuthCache = invalidateAuthCache;
authenticate.invalidateDeviceCache = invalidateDeviceCache;

module.exports = authenticate;
