const crypto = require('crypto');

// Default work factor tuned for single-instance 512MB RAM containers (e.g. Render free tier):
// N=32768, r=8, p=1 => ~32MB RAM per operation (~128ms local benchmark).
// Can be upgraded to 65536 or 131072 via SCRYPT_N after benchmarking on the target host.
const DEFAULT_N = parseInt(process.env.SCRYPT_N, 10) || 32768;
const DEFAULT_R = 8;
const DEFAULT_P = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;

// Strict parsing limits to prevent unbounded CPU/memory usage from tampered hashes
const MIN_N = 16384;
const MAX_N = 131072;
const MIN_R = 1;
const MAX_R = 16;
const MIN_P = 1;
const MAX_P = 4;
const MIN_SALT_BYTES = 16;
const MAX_SALT_BYTES = 64;
const MIN_KEY_BYTES = 32;
const MAX_KEY_BYTES = 128;
const MAX_MEMORY_BYTES = 256 * 1024 * 1024; // 256 MB hard ceiling

// Concurrency limiter to protect server availability against simultaneous expensive hashes
const MAX_CONCURRENT_SCRYPT = 2;
const MAX_SCRYPT_QUEUE = 20;
let activeScryptOps = 0;
const scryptWaitQueue = [];

function runWithScryptSemaphore(fn) {
  return new Promise((resolve, reject) => {
    const start = () => {
      activeScryptOps += 1;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          activeScryptOps -= 1;
          const next = scryptWaitQueue.shift();
          if (next) next();
        });
    };

    if (activeScryptOps < MAX_CONCURRENT_SCRYPT) {
      start();
    } else if (scryptWaitQueue.length < MAX_SCRYPT_QUEUE) {
      scryptWaitQueue.push(start);
    } else {
      const err = new Error('Authentication service is busy. Please try again shortly.');
      err.code = 'SCRYPT_OVERLOADED';
      reject(err);
    }
  });
}

function isPowerOfTwo(n) {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

function deriveKey(password, salt, { N, r, p, keyLen }) {
  const estimatedMem = 128 * N * r * p;
  if (estimatedMem > MAX_MEMORY_BYTES) {
    return Promise.reject(new Error('Unsupported scrypt memory parameters.'));
  }
  const maxmem = Math.min(MAX_MEMORY_BYTES, estimatedMem * 2);

  return runWithScryptSemaphore(
    () =>
      new Promise((resolve, reject) => {
        crypto.scrypt(password, salt, keyLen, { N, r, p, maxmem }, (err, derivedKey) => {
          if (err) return reject(err);
          resolve(derivedKey);
        });
      })
  );
}

/**
 * Validates and parses a stored scrypt hash string.
 * Format: scrypt$<N>$<r>$<p>$<saltBase64>$<derivedKeyBase64>
 * Returns null for any malformed or out-of-bounds hash.
 */
function parseStoredHash(storedHash) {
  if (typeof storedHash !== 'string') return null;
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;

  const [, nStr, rStr, pStr, saltB64, keyB64] = parts;
  if (!/^\d+$/.test(nStr) || !/^\d+$/.test(rStr) || !/^\d+$/.test(pStr)) return null;
  if (!saltB64 || !keyB64) return null;

  const N = Number(nStr);
  const r = Number(rStr);
  const p = Number(pStr);

  if (!isPowerOfTwo(N) || N < MIN_N || N > MAX_N) return null;
  if (!Number.isInteger(r) || r < MIN_R || r > MAX_R) return null;
  if (!Number.isInteger(p) || p < MIN_P || p > MAX_P) return null;
  if (128 * N * r * p > MAX_MEMORY_BYTES) return null;

  const salt = Buffer.from(saltB64, 'base64');
  const key = Buffer.from(keyB64, 'base64');

  if (salt.length < MIN_SALT_BYTES || salt.length > MAX_SALT_BYTES) return null;
  if (key.length < MIN_KEY_BYTES || key.length > MAX_KEY_BYTES) return null;

  // Reject malformed base64 strings that silently decode to shorter/different bytes
  if (salt.toString('base64') !== saltB64 || key.toString('base64') !== keyB64) return null;

  return { N, r, p, salt, key };
}

/**
 * Hashes a plaintext password using memory-hard crypto.scrypt with a unique random salt.
 */
async function hashPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Password must be a non-empty string.');
  }

  const N = isPowerOfTwo(DEFAULT_N) && DEFAULT_N >= MIN_N && DEFAULT_N <= MAX_N ? DEFAULT_N : 32768;
  const r = DEFAULT_R;
  const p = DEFAULT_P;
  const salt = crypto.randomBytes(SALT_LEN);
  const derivedKey = await deriveKey(password, salt, { N, r, p, keyLen: KEY_LEN });

  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${derivedKey.toString('base64')}`;
}

/**
 * Verifies a plaintext password against a stored scrypt hash using constant-time comparison.
 */
async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || password.length === 0) return false;
  const parsed = parseStoredHash(storedHash);
  if (!parsed) return false;

  const derivedKey = await deriveKey(password, parsed.salt, {
    N: parsed.N,
    r: parsed.r,
    p: parsed.p,
    keyLen: parsed.key.length,
  });

  if (derivedKey.length !== parsed.key.length) return false;
  return crypto.timingSafeEqual(derivedKey, parsed.key);
}

/**
 * Constant-time comparison for legacy plaintext passwords during migration only.
 */
function verifyLegacyPlaintext(password, legacyPlaintext) {
  if (typeof password !== 'string' || typeof legacyPlaintext !== 'string') return false;
  const a = Buffer.from(password, 'utf8');
  const b = Buffer.from(legacyPlaintext, 'utf8');
  if (a.length !== b.length) {
    // Perform dummy comparison to reduce length-timing leakage
    crypto.timingSafeEqual(a, a);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

module.exports = {
  hashPassword,
  verifyPassword,
  verifyLegacyPlaintext,
  parseStoredHash,
  SCRYPT_PARAMS: { N: DEFAULT_N, r: DEFAULT_R, p: DEFAULT_P, keyLen: KEY_LEN, saltLen: SALT_LEN },
};
