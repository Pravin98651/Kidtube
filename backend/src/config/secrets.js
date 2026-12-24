const crypto = require('crypto');

const MIN_SECRET_LENGTH = 32;

const KNOWN_PLACEHOLDER_SECRETS = new Set([
  'kidtube-super-secret-key-2026',
  'fallback-sync-secret',
  'your-secret-key-change-this-in-production',
  'a-long-random-secret-string',
  'changeme',
  'secret',
  'test',
]);

function isWeakOrPlaceholder(value) {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (KNOWN_PLACEHOLDER_SECRETS.has(trimmed)) return true;
  return false;
}

/**
 * Validates required secrets without ever exposing secret values in logs or errors.
 * In production (NODE_ENV === 'production'), enforces minimum 32-character length.
 */
function validateSecrets({ isProduction = process.env.NODE_ENV === 'production' } = {}) {
  const errors = [];

  for (const name of ['JWT_SECRET', 'SYNC_SECRET']) {
    const val = process.env[name];
    if (!val || !val.trim()) {
      errors.push(`${name} environment variable is missing.`);
      continue;
    }
    if (isWeakOrPlaceholder(val)) {
      errors.push(`${name} uses an insecure placeholder value.`);
      continue;
    }
    if (isProduction && val.trim().length < MIN_SECRET_LENGTH) {
      errors.push(`${name} must be at least ${MIN_SECRET_LENGTH} characters in production.`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid secret configuration: ${errors.join(' ')}`);
  }
}

function getJwtSecret() {
  const val = process.env.JWT_SECRET;
  if (!val || !val.trim() || isWeakOrPlaceholder(val)) {
    throw new Error('JWT_SECRET is missing or insecure.');
  }
  return val;
}

function getSyncSecret() {
  const val = process.env.SYNC_SECRET;
  if (!val || !val.trim() || isWeakOrPlaceholder(val)) {
    throw new Error('SYNC_SECRET is missing or insecure.');
  }
  return val;
}

/**
 * Constant-time string comparison for bearer secrets.
 */
function safeCompareSecrets(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    crypto.timingSafeEqual(a, a);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

module.exports = {
  MIN_SECRET_LENGTH,
  validateSecrets,
  getJwtSecret,
  getSyncSecret,
  safeCompareSecrets,
};
