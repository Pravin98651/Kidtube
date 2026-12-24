const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');

const STRONG_JWT_SECRET = 'sec-test-jwt-secret-key-2026-very-strong-48chars!';
const STRONG_SYNC_SECRET = 'sec-test-sync-secret-key-2026-very-strong-48chars!';

process.env.JWT_SECRET = STRONG_JWT_SECRET;
process.env.SYNC_SECRET = STRONG_SYNC_SECRET;

const { validateSecrets, safeCompareSecrets } = require('../src/config/secrets');
const { hashPassword, verifyPassword, parseStoredHash } = require('../src/utils/password');
const { resetRateLimiters } = require('../src/middleware/rateLimit');

// ─── In-Memory Firestore Mock with Transaction Serialization ──────────────────
function createMockFirestore() {
  const store = new Map();
  let txChain = Promise.resolve();

  function clone(val) {
    return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
  }

  function applyUpdate(existing, data, merge) {
    const base = merge && existing ? clone(existing) : {};
    for (const [k, v] of Object.entries(data)) {
      if (v && v.__op === 'increment') {
        base[k] = (typeof base[k] === 'number' ? base[k] : 0) + v.by;
      } else if (v && v.__op === 'delete') {
        delete base[k];
      } else if (v && v.__op === 'arrayUnion') {
        const arr = Array.isArray(base[k]) ? [...base[k]] : [];
        if (!arr.includes(v.val)) arr.push(v.val);
        base[k] = arr;
      } else if (v && v.__op === 'arrayRemove') {
        const arr = Array.isArray(base[k]) ? base[k] : [];
        base[k] = arr.filter((x) => x !== v.val);
      } else {
        base[k] = clone(v);
      }
    }
    return base;
  }

  function docRef(docPath) {
    const id = docPath.split('/').pop();
    return {
      id,
      path: docPath,
      collection: (sub) => colRef(`${docPath}/${sub}`),
      async get() {
        const val = store.get(docPath);
        return { id, exists: val !== undefined, data: () => clone(val) };
      },
      async set(data, opts = {}) {
        store.set(docPath, applyUpdate(store.get(docPath), data, Boolean(opts.merge)));
      },
      async update(data) {
        if (!store.has(docPath)) throw new Error(`Document not found: ${docPath}`);
        store.set(docPath, applyUpdate(store.get(docPath), data, true));
      },
      async delete() {
        store.delete(docPath);
      },
    };
  }

  function colRef(colPath) {
    return {
      doc: (id) => docRef(`${colPath}/${id}`),
      where: () => colRef(colPath),
      orderBy: () => colRef(colPath),
      limit: () => colRef(colPath),
      async get() {
        const prefix = `${colPath}/`;
        const docs = [];
        for (const [key, val] of store.entries()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (rest.includes('/')) continue;
          docs.push({ id: rest, ref: docRef(key), exists: true, data: () => clone(val) });
        }
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    };
  }

  return {
    _store: store,
    _txCount: 0,
    collection: (name) => colRef(name),
    runTransaction(fn) {
      this._txCount += 1;
      const run = txChain.then(async () => {
        const tx = {
          get: (ref) => ref.get(),
          set: (ref, data, opts) => ref.set(data, opts),
          update: (ref, data) => ref.update(data),
          delete: (ref) => ref.delete(),
        };
        return fn(tx);
      });
      txChain = run.catch(() => {});
      return run;
    },
    batch() {
      const ops = [];
      return {
        set: (ref, data, opts) => ops.push(() => ref.set(data, opts)),
        delete: (ref) => ops.push(() => ref.delete()),
        commit: async () => {
          for (const op of ops) await op();
        },
      };
    },
  };
}

// ─── Inject Mocks ─────────────────────────────────────────────────────────────
const firebaseModulePath = path.resolve(__dirname, '../src/firebase.js');
const youtubeModulePath = path.resolve(__dirname, '../src/youtube.js');

const mockDb = createMockFirestore();
const firebaseTokens = new Map();

require.cache[firebaseModulePath] = {
  id: firebaseModulePath,
  filename: firebaseModulePath,
  loaded: true,
  exports: {
    admin: {
      apps: [{}],
      firestore: {
        FieldValue: {
          increment: (by) => ({ __op: 'increment', by }),
          delete: () => ({ __op: 'delete' }),
          arrayUnion: (val) => ({ __op: 'arrayUnion', val }),
          arrayRemove: (val) => ({ __op: 'arrayRemove', val }),
        },
      },
      auth: () => ({
        async verifyIdToken(token) {
          const entry = firebaseTokens.get(token);
          if (!entry) {
            const err = new Error('Invalid token');
            err.code = 'auth/argument-error';
            throw err;
          }
          return entry.decoded;
        },
      }),
    },
    db: mockDb,
  },
};

require.cache[youtubeModulePath] = {
  id: youtubeModulePath,
  filename: youtubeModulePath,
  loaded: true,
  exports: {
    fetchChannelVideos: async () => [],
    filterAndGetVideos: async () => [],
  },
};

function createTestApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/api', require('../src/routes/auth'));
  app.use('/api/sync', require('../src/routes/sync'));
  app.use('/api/settings', require('../src/routes/settings'));
  return app;
}

function request(server, method, urlPath, { token, body, headers: extraHeaders = {} } = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = { ...extraHeaders };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(
      { hostname: '127.0.0.1', port: addr.port, path: urlPath, method, headers },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch {}
          resolve({ status: res.statusCode, body: json, raw, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('KidTube Feature 2: Password Hashing, Secret Management & Rate Limiting', () => {
  let server;
  const PARENT_EMAIL = 'family@example.com';
  const FB_PARENT_TOKEN = 'fb-family-parent';

  before(async () => {
    const app = createTestApp();
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    mockDb._store.clear();
    mockDb._txCount = 0;
    firebaseTokens.clear();
    resetRateLimiters();
    process.env.JWT_SECRET = STRONG_JWT_SECRET;
    process.env.SYNC_SECRET = STRONG_SYNC_SECRET;
    firebaseTokens.set(FB_PARENT_TOKEN, { decoded: { email: PARENT_EMAIL } });
  });

  // 1. New device passwords stored only as hashes
  it('stores new signup passwords strictly as scrypt hashes and never exposes them', async () => {
    const res = await request(server, 'POST', '/api/signup', {
      body: { email: PARENT_EMAIL, password: 'my-secret-password-123' },
    });
    assert.equal(res.status, 201);
    assert.ok(res.body.token);
    assert.equal(res.raw.includes('my-secret-password-123'), false);
    assert.equal(res.raw.includes('scrypt$'), false);

    const account = mockDb._store.get(`accounts/${PARENT_EMAIL}`);
    assert.equal(account.password, undefined);
    assert.ok(typeof account.passwordHash === 'string');
    assert.ok(account.passwordHash.startsWith('scrypt$'));
    assert.ok(parseStoredHash(account.passwordHash));
    assert.equal(await verifyPassword('my-secret-password-123', account.passwordHash), true);
    assert.equal(await verifyPassword('wrong-password', account.passwordHash), false);
  });

  // 2 & 3. Strict hash parsing rejects tampered/malformed/oversized parameters
  it('strictly rejects malformed, unsupported, or unbounded scrypt hash strings', async () => {
    assert.equal(parseStoredHash(''), null);
    assert.equal(parseStoredHash('md5$abc$def'), null);
    assert.equal(parseStoredHash('scrypt$999999999$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), null);
    assert.equal(parseStoredHash('scrypt$1024$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), null); // N too low
    assert.equal(parseStoredHash('scrypt$24576$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), null); // not power of 2
    assert.equal(parseStoredHash('scrypt$32768$99$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), null); // r too high
    assert.equal(parseStoredHash('scrypt$32768$8$1$short$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), null); // salt too short
    assert.equal(await verifyPassword('pass', 'scrypt$999999999$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), false);
  });

  // 4 & 5. Legacy plaintext migration on success only; untouched on failure
  it('does NOT modify legacy plaintext account on failed login, and migrates atomically on success', async () => {
    mockDb._store.set(`accounts/${PARENT_EMAIL}`, {
      email: PARENT_EMAIL,
      password: 'legacy-plaintext-pw',
      tokenVersion: 0,
    });

    // Failed login must NOT migrate or touch doc
    const bad = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_EMAIL, password: 'wrong-password' },
    });
    assert.equal(bad.status, 401);
    const afterFail = mockDb._store.get(`accounts/${PARENT_EMAIL}`);
    assert.equal(afterFail.password, 'legacy-plaintext-pw');
    assert.equal(afterFail.passwordHash, undefined);
    assert.equal(mockDb._txCount, 0);

    // Successful login migrates atomically and removes plaintext field
    const ok = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_EMAIL, password: 'legacy-plaintext-pw' },
    });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.token);
    assert.equal(ok.raw.includes('legacy-plaintext-pw'), false);
    assert.equal(ok.raw.includes('passwordHash'), false);

    const afterSuccess = mockDb._store.get(`accounts/${PARENT_EMAIL}`);
    assert.equal(afterSuccess.password, undefined);
    assert.ok(afterSuccess.passwordHash.startsWith('scrypt$'));
    assert.ok(afterSuccess.passwordMigratedAt);
    assert.equal(mockDb._txCount, 1);

    // Subsequent login verifies against passwordHash without running migration transaction
    const second = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_EMAIL, password: 'legacy-plaintext-pw' },
    });
    assert.equal(second.status, 200);
    assert.equal(mockDb._txCount, 1);
  });

  // 6. Concurrent legacy logins cannot corrupt migration
  it('handles concurrent legacy logins safely without corrupting the migrated hash', async () => {
    mockDb._store.set(`accounts/${PARENT_EMAIL}`, {
      email: PARENT_EMAIL,
      password: 'shared-legacy-password',
      tokenVersion: 0,
    });

    const [r1, r2] = await Promise.all([
      request(server, 'POST', '/api/login', { body: { email: PARENT_EMAIL, password: 'shared-legacy-password' } }),
      request(server, 'POST', '/api/login', { body: { email: PARENT_EMAIL, password: 'shared-legacy-password' } }),
    ]);

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);

    const account = mockDb._store.get(`accounts/${PARENT_EMAIL}`);
    assert.equal(account.password, undefined);
    assert.ok(account.passwordHash.startsWith('scrypt$'));
    assert.equal(await verifyPassword('shared-legacy-password', account.passwordHash), true);
  });

  // 7. Never falls back to plaintext if passwordHash already exists
  it('never falls back to stray legacy plaintext once passwordHash is present', async () => {
    const realHash = await hashPassword('new-real-password');
    mockDb._store.set(`accounts/${PARENT_EMAIL}`, {
      email: PARENT_EMAIL,
      passwordHash: realHash,
      password: 'stale-old-plaintext',
      tokenVersion: 0,
    });

    const res = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_EMAIL, password: 'stale-old-plaintext' },
    });
    assert.equal(res.status, 401);

    const ok = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_EMAIL, password: 'new-real-password' },
    });
    assert.equal(ok.status, 200);
  });

  // 8 & 9. Password update replaces hash, deletes legacy field, and revokes old tokens
  it('replaces passwordHash and revokes prior child tokens on POST /api/device-password', async () => {
    mockDb._store.set(`accounts/${PARENT_EMAIL}`, {
      email: PARENT_EMAIL,
      passwordHash: await hashPassword('initial-pw'),
      tokenVersion: 0,
    });

    const login1 = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_EMAIL, password: 'initial-pw' },
    });
    assert.equal(login1.status, 200);
    const oldToken = login1.body.token;
    const oldHash = mockDb._store.get(`accounts/${PARENT_EMAIL}`).passwordHash;

    const update = await request(server, 'POST', '/api/device-password', {
      token: FB_PARENT_TOKEN,
      body: { password: 'updated-strong-pw' },
    });
    assert.equal(update.status, 200);
    assert.equal(update.raw.includes('updated-strong-pw'), false);

    const updatedAccount = mockDb._store.get(`accounts/${PARENT_EMAIL}`);
    assert.equal(updatedAccount.password, undefined);
    assert.notEqual(updatedAccount.passwordHash, oldHash);
    assert.equal(updatedAccount.tokenVersion, 1);

    // Old token revoked immediately
    assert.equal((await request(server, 'GET', '/api/settings', { token: oldToken })).status, 401);
    // Old password rejected
    assert.equal(
      (await request(server, 'POST', '/api/login', { body: { email: PARENT_EMAIL, password: 'initial-pw' } })).status,
      401
    );
    // New password succeeds
    const login2 = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_EMAIL, password: 'updated-strong-pw' },
    });
    assert.equal(login2.status, 200);
    assert.equal(jwt.verify(login2.body.token, STRONG_JWT_SECRET).role, 'child');
  });

  // 10 & 11. Secret validation rejects missing, placeholder, and short secrets in production
  it('fails validation for missing, placeholder, or weak secrets without exposing secret values', () => {
    const origJwt = process.env.JWT_SECRET;
    const origSync = process.env.SYNC_SECRET;

    try {
      delete process.env.JWT_SECRET;
      assert.throws(() => validateSecrets({ isProduction: true }), /JWT_SECRET/);

      process.env.JWT_SECRET = 'kidtube-super-secret-key-2026';
      assert.throws(() => validateSecrets({ isProduction: true }), (err) => {
        return err.message.includes('JWT_SECRET') && !err.message.includes('kidtube-super-secret-key-2026');
      });

      process.env.JWT_SECRET = 'too-short-secret';
      assert.throws(() => validateSecrets({ isProduction: true }), (err) => {
        return err.message.includes('32 characters') && !err.message.includes('too-short-secret');
      });

      process.env.JWT_SECRET = STRONG_JWT_SECRET;
      delete process.env.SYNC_SECRET;
      assert.throws(() => validateSecrets({ isProduction: true }), /SYNC_SECRET/);

      process.env.SYNC_SECRET = 'fallback-sync-secret';
      assert.throws(() => validateSecrets({ isProduction: true }), (err) => {
        return err.message.includes('SYNC_SECRET') && !err.message.includes('fallback-sync-secret');
      });

      process.env.SYNC_SECRET = STRONG_SYNC_SECRET;
      assert.doesNotThrow(() => validateSecrets({ isProduction: true }));
    } finally {
      process.env.JWT_SECRET = origJwt;
      process.env.SYNC_SECRET = origSync;
    }
  });

  // 12. Nightly sync rejects invalid/missing/malformed secrets using constant-time comparison
  it('protects POST /api/sync against missing, malformed, and invalid sync secrets', async () => {
    assert.equal(safeCompareSecrets(STRONG_SYNC_SECRET, STRONG_SYNC_SECRET), true);
    assert.equal(safeCompareSecrets('short', STRONG_SYNC_SECRET), false);
    assert.equal((await request(server, 'POST', '/api/sync')).status, 401);
    assert.equal((await request(server, 'POST', '/api/sync', { token: 'wrong-secret' })).status, 401);
    assert.equal((await request(server, 'POST', '/api/sync', { token: 'fallback-sync-secret' })).status, 401);
    assert.equal((await request(server, 'POST', '/api/sync', { token: STRONG_SYNC_SECRET })).status, 200);
  });

  // 13. Rate limiting prevents brute force without revealing account existence
  it('rate-limits repeated failed logins (429) with Retry-After and generic errors', async () => {
    mockDb._store.set(`accounts/${PARENT_EMAIL}`, {
      email: PARENT_EMAIL,
      passwordHash: await hashPassword('correct-password'),
      tokenVersion: 0,
    });

    for (let i = 0; i < 10; i++) {
      const res = await request(server, 'POST', '/api/login', {
        body: { email: `  ${PARENT_EMAIL.toUpperCase()}  `, password: 'bad' },
      });
      assert.equal(res.status, 401);
      assert.equal(res.body.error, 'Invalid email or password.');
    }

    const blocked = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_EMAIL, password: 'correct-password' },
    });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers['retry-after']);
  });
});
