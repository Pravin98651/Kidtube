/**
 * Lightweight, proxy-aware in-memory sliding-window rate limiter.
 * Uses req.ip (requires Express `app.set('trust proxy', 1)` behind Render's proxy).
 *
 * Limitation: In-memory state is per Node.js process and resets on restart.
 * Suitable for single-instance deployments; use Redis/shared store for multi-instance scaling.
 */

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_REQUESTS_PER_IP = 30;
const MAX_FAILED_PER_IP_EMAIL = 10;

const ipRequests = new Map();
const failedAttempts = new Map();

function pruneExpired(map, now) {
  for (const [key, timestamps] of map.entries()) {
    const fresh = timestamps.filter((t) => now - t < WINDOW_MS);
    if (fresh.length === 0) {
      map.delete(key);
    } else if (fresh.length !== timestamps.length) {
      map.set(key, fresh);
    }
  }
}

// Cleanup every 5 minutes; .unref() ensures this timer never keeps Node alive on exit/tests
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  pruneExpired(ipRequests, now);
  pruneExpired(failedAttempts, now);
}, 5 * 60 * 1000);
if (typeof cleanupTimer.unref === 'function') {
  cleanupTimer.unref();
}

function getClientIp(req) {
  // Rely exclusively on Express req.ip (configured via trust proxy), never raw X-Forwarded-For
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function getEmailKey(req) {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  return `${getClientIp(req)}:${email}`;
}

function recordTimestamp(map, key, now) {
  const existing = map.get(key) || [];
  const fresh = existing.filter((t) => now - t < WINDOW_MS);
  fresh.push(now);
  map.set(key, fresh);
  return fresh;
}

function getRetryAfterSeconds(timestamps, now) {
  if (!timestamps || timestamps.length === 0) return Math.ceil(WINDOW_MS / 1000);
  const oldest = timestamps[0];
  return Math.max(1, Math.ceil((WINDOW_MS - (now - oldest)) / 1000));
}

const loginRateLimit = (req, res, next) => {
  const now = Date.now();
  const ip = getClientIp(req);
  const ipEmailKey = getEmailKey(req);

  const ipHits = (ipRequests.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (ipHits.length >= MAX_REQUESTS_PER_IP) {
    res.set('Retry-After', String(getRetryAfterSeconds(ipHits, now)));
    return res.status(429).json({ error: 'Too many requests. Please try again later.' });
  }

  const fails = (failedAttempts.get(ipEmailKey) || []).filter((t) => now - t < WINDOW_MS);
  if (fails.length >= MAX_FAILED_PER_IP_EMAIL) {
    res.set('Retry-After', String(getRetryAfterSeconds(fails, now)));
    return res.status(429).json({ error: 'Too many failed login attempts. Please try again later.' });
  }

  recordTimestamp(ipRequests, ip, now);
  return next();
};

function recordLoginFailure(req) {
  recordTimestamp(failedAttempts, getEmailKey(req), Date.now());
}

function clearLoginFailures(req) {
  failedAttempts.delete(getEmailKey(req));
}

function resetRateLimiters() {
  ipRequests.clear();
  failedAttempts.clear();
}

module.exports = {
  loginRateLimit,
  recordLoginFailure,
  clearLoginFailures,
  resetRateLimiters,
};
