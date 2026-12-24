const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');

const TEST_JWT_SECRET = 'test-rbac-jwt-secret-key-2026-strong-32chars!';
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.SYNC_SECRET = 'test-sync-secret-key-2026-strong-32chars!';

// ─── Minimal In-Memory Firestore Mock ─────────────────────────────────────────
function createMockFirestore() {
  const store = new Map();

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
    const parts = docPath.split('/');
    const id = parts[parts.length - 1];
    return {
      id,
      path: docPath,
      collection: (sub) => colRef(`${docPath}/${sub}`),
      async get() {
        const val = store.get(docPath);
        return { id, exists: val !== undefined, data: () => clone(val) };
      },
      async set(data, opts = {}) {
        const existing = store.get(docPath);
        store.set(docPath, applyUpdate(existing, data, Boolean(opts.merge)));
      },
      async update(data) {
        if (!store.has(docPath)) {
          throw new Error(`Document not found: ${docPath}`);
        }
        store.set(docPath, applyUpdate(store.get(docPath), data, true));
      },
      async delete() {
        store.delete(docPath);
      },
    };
  }

  function colRef(colPath) {
    let autoId = 1;
    const filters = [];
    let limitCount = null;

    const queryObj = {
      where(field, op, val) {
        filters.push({ field, op, val });
        return queryObj;
      },
      orderBy() {
        return queryObj;
      },
      limit(n) {
        limitCount = n;
        return queryObj;
      },
      doc(id) {
        const docId = id || `auto_${autoId++}`;
        return docRef(`${colPath}/${docId}`);
      },
      async get() {
        const prefix = `${colPath}/`;
        const docs = [];
        for (const [key, val] of store.entries()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (rest.includes('/')) continue; // direct children only
          const matches = filters.every((f) => f.op === '==' && val?.[f.field] === f.val);
          if (matches) {
            docs.push({ id: rest, ref: docRef(key), exists: true, data: () => clone(val) });
          }
        }
        const finalDocs = limitCount !== null ? docs.slice(0, limitCount) : docs;
        return {
          empty: finalDocs.length === 0,
          size: finalDocs.length,
          docs: finalDocs,
        };
      },
    };
    return queryObj;
  }

  return {
    _store: store,
    collection: (name) => colRef(name),
    async runTransaction(fn) {
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, data, opts) => ref.set(data, opts),
        update: (ref, data) => ref.update(data),
        delete: (ref) => ref.delete(),
      };
      return fn(tx);
    },
    batch() {
      const ops = [];
      return {
        set: (ref, data, opts) => ops.push(() => ref.set(data, opts)),
        update: (ref, data) => ops.push(() => ref.update(data)),
        delete: (ref) => ops.push(() => ref.delete()),
        commit: async () => {
          for (const op of ops) await op();
        },
      };
    },
  };
}

// ─── Inject Mock Firebase & YouTube Before Requiring Routes ───────────────────
const firebaseModulePath = path.resolve(__dirname, '../src/firebase.js');
const youtubeModulePath = path.resolve(__dirname, '../src/youtube.js');

const mockDb = createMockFirestore();
const firebaseTokens = new Map();

const mockAdmin = {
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
    async verifyIdToken(token, checkRevoked) {
      const entry = firebaseTokens.get(token);
      if (!entry) {
        const err = new Error('Decoding Firebase ID token failed.');
        err.code = 'auth/argument-error';
        throw err;
      }
      if (entry.expired) {
        const err = new Error('Firebase ID token has expired.');
        err.code = 'auth/id-token-expired';
        throw err;
      }
      if (checkRevoked && entry.revoked) {
        const err = new Error('Firebase ID token has been revoked.');
        err.code = 'auth/id-token-revoked';
        throw err;
      }
      return entry.decoded;
    },
  }),
};

require.cache[firebaseModulePath] = {
  id: firebaseModulePath,
  filename: firebaseModulePath,
  loaded: true,
  exports: { admin: mockAdmin, db: mockDb },
};

require.cache[youtubeModulePath] = {
  id: youtubeModulePath,
  filename: youtubeModulePath,
  loaded: true,
  exports: {
    resolveChannelId: async (q) => (q.startsWith('UC') ? q : 'UC_MOCK_CHANNEL'),
    searchChannels: async () => [
      { channelId: 'UC_MOCK_CHANNEL', title: 'Mock Channel', description: '', thumbnail: '' },
    ],
    fetchChannelVideos: async () => ['vid1'],
    fetchChannelVideosPage: async () => ({
      videoIds: [],
      nextPageToken: null,
      uploadsPlaylistId: 'UU_MOCK',
    }),
    filterAndGetVideos: async (ids) =>
      ids.map((id) => ({
        videoId: id,
        title: `Video ${id}`,
        channelId: 'UC_MOCK_CHANNEL',
        channelTitle: 'Mock Channel',
        duration: 120,
        isShort: false,
        publishedAt: new Date().toISOString(),
        thumbnails: {},
      })),
  },
};

// Build test Express app with real route modules
function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', require('../src/routes/auth'));
  app.use('/api/children', require('../src/routes/children'));
  app.use('/api/channels', require('../src/routes/channels'));
  app.use('/api/videos', require('../src/routes/videos'));
  app.use('/api/settings', require('../src/routes/settings'));
  app.use('/api/history', require('../src/routes/history'));
  return app;
}

function request(server, method, urlPath, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = {};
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
          resolve({ status: res.statusCode, body: json, raw });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ─── Seed Helpers ─────────────────────────────────────────────────────────────
const PARENT_A = 'parent-a@example.com';
const PARENT_B = 'parent-b@example.com';

const TOKEN_PARENT_A = 'fb-parent-a';
const TOKEN_PARENT_B = 'fb-parent-b';
const TOKEN_PARENT_REVOKED = 'fb-parent-revoked';
const TOKEN_PARENT_EXPIRED = 'fb-parent-expired';

function seedData() {
  mockDb._store.clear();
  firebaseTokens.clear();
  const authenticate = require('../src/middleware/authenticate');
  if (authenticate.invalidateAuthCache) {
    authenticate.invalidateAuthCache(PARENT_A);
    authenticate.invalidateAuthCache(PARENT_B);
  }

  firebaseTokens.set(TOKEN_PARENT_A, { decoded: { email: PARENT_A } });
  firebaseTokens.set(TOKEN_PARENT_B, { decoded: { email: PARENT_B } });
  firebaseTokens.set(TOKEN_PARENT_REVOKED, { decoded: { email: PARENT_A }, revoked: true });
  firebaseTokens.set(TOKEN_PARENT_EXPIRED, { decoded: { email: PARENT_A }, expired: true });

  mockDb._store.set(`accounts/${PARENT_A}`, { email: PARENT_A, password: 'pw-a', tokenVersion: 0 });
  mockDb._store.set(`accounts/${PARENT_B}`, { email: PARENT_B, password: 'pw-b', tokenVersion: 0 });

  mockDb._store.set(`users/${PARENT_A}/settings/global`, { disableShorts: false, educationalTollbooth: true });
  mockDb._store.set(`users/${PARENT_B}/settings/global`, { disableShorts: true, educationalTollbooth: false });

  mockDb._store.set(`users/${PARENT_A}/children/child-a1`, {
    id: 'child-a1', name: 'Alice', stars: 0, dailyLimitMins: 60, bedtime: '', hiddenVideos: [], history: [], createdAt: '2026-01-01T00:00:00Z',
  });
  mockDb._store.set(`users/${PARENT_A}/children/child-a2`, {
    id: 'child-a2', name: 'Alex', stars: 0, dailyLimitMins: 30, bedtime: '20:00', hiddenVideos: [], history: [], createdAt: '2026-01-02T00:00:00Z',
  });
  mockDb._store.set(`users/${PARENT_B}/children/child-b1`, {
    id: 'child-b1', name: 'Bob', stars: 0, dailyLimitMins: 45, bedtime: '', hiddenVideos: [], history: [], createdAt: '2026-01-01T00:00:00Z',
  });

  mockDb._store.set(`users/${PARENT_A}/children/child-a1/subscriptions/UC_MOCK_CHANNEL`, {
    channelId: 'UC_MOCK_CHANNEL', channelTitle: 'Mock Channel', addedAt: '2026-01-01T00:00:00Z',
  });
  mockDb._store.set('channels/UC_MOCK_CHANNEL', { channelId: 'UC_MOCK_CHANNEL', channelTitle: 'Mock Channel', exhausted: true });
  mockDb._store.set('videos/vid1', {
    videoId: 'vid1', title: 'Video vid1', channelId: 'UC_MOCK_CHANNEL', channelTitle: 'Mock Channel', duration: 120, isShort: false, publishedAt: '2026-01-01T00:00:00Z',
  });
}

// ─── Tests ────────────────────────────────────────────────────────────────────
describe('KidTube Parent/Child RBAC Security Suite', () => {
  let server;
  let unboundChildToken;
  let boundChildToken;
  let legacyChildToken;
  let forgedParentJwt;
  let expiredJwt;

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
    seedData();
    unboundChildToken = jwt.sign(
      { uid: PARENT_A, email: PARENT_A, role: 'child', childId: null, tokenVersion: 0, jti: 'j1' },
      TEST_JWT_SECRET,
      { expiresIn: '1h' }
    );
    boundChildToken = jwt.sign(
      { uid: PARENT_A, email: PARENT_A, role: 'child', childId: 'child-a1', tokenVersion: 0, jti: 'j2' },
      TEST_JWT_SECRET,
      { expiresIn: '1h' }
    );
    legacyChildToken = jwt.sign(
      { uid: PARENT_A, email: PARENT_A }, // no role, no tokenVersion
      TEST_JWT_SECRET,
      { expiresIn: '1h' }
    );
    forgedParentJwt = jwt.sign(
      { uid: PARENT_A, email: PARENT_A, role: 'parent', tokenVersion: 0 },
      TEST_JWT_SECRET,
      { expiresIn: '1h' }
    );
    expiredJwt = jwt.sign(
      { uid: PARENT_A, email: PARENT_A, role: 'child', tokenVersion: 0 },
      TEST_JWT_SECRET,
      { expiresIn: -10 }
    );
  });

  // 1. Invalid / Missing / Expired / Revoked Tokens
  it('rejects missing, malformed, invalid, expired, and revoked tokens with 401', async () => {
    assert.equal((await request(server, 'GET', '/api/settings')).status, 401);
    assert.equal((await request(server, 'GET', '/api/settings', { token: 'not-a-valid-token' })).status, 401);
    assert.equal((await request(server, 'GET', '/api/settings', { token: expiredJwt })).status, 401);
    assert.equal((await request(server, 'GET', '/api/settings', { token: TOKEN_PARENT_REVOKED })).status, 401);
    assert.equal((await request(server, 'GET', '/api/settings', { token: TOKEN_PARENT_EXPIRED })).status, 401);
  });

  // 2. Parent-only operations blocked for ALL child token types + forged JWT
  const parentOnlyCalls = [
    ['POST', '/api/device-password', { password: 'hacked' }],
    ['POST', '/api/settings', { disableShorts: false, educationalTollbooth: false }],
    ['POST', '/api/children', { name: 'Rogue Kid' }],
    ['POST', '/api/children/child-a1/settings', { dailyLimitMins: 0 }],
    ['DELETE', '/api/children/child-a1'],
    ['GET', '/api/channels/search?q=Blippi'],
    ['GET', '/api/channels?childId=child-a1'],
    ['POST', '/api/channels', { query: 'UC_MOCK_CHANNEL', childId: 'child-a1' }],
    ['DELETE', '/api/channels/UC_MOCK_CHANNEL?childId=child-a1'],
    ['POST', '/api/videos/hide', { childId: 'child-a1', videoId: 'vid1' }],
    ['POST', '/api/videos/unhide', { childId: 'child-a1', videoId: 'vid1' }],
  ];

  it('blocks unbound child, bound child, legacy child, and forged-parent JWT from EVERY parent-only endpoint (403)', async () => {
    const tokens = [
      ['unboundChild', unboundChildToken],
      ['boundChild', boundChildToken],
      ['legacyChild', legacyChildToken],
      ['forgedParentJwt', forgedParentJwt],
    ];
    for (const [label, token] of tokens) {
      for (const [method, urlPath, body] of parentOnlyCalls) {
        const res = await request(server, method, urlPath, { token, body });
        assert.equal(res.status, 403, `${label} should get 403 on ${method} ${urlPath}, got ${res.status}`);
      }
    }
  });

  // 3. Firebase Parent allowed on own resources
  it('allows Firebase parent token on all own parent & child operations', async () => {
    assert.equal((await request(server, 'GET', '/api/children', { token: TOKEN_PARENT_A })).status, 200);
    assert.equal((await request(server, 'POST', '/api/settings', { token: TOKEN_PARENT_A, body: { disableShorts: true } })).status, 200);
    assert.equal((await request(server, 'POST', '/api/children/child-a1/settings', { token: TOKEN_PARENT_A, body: { dailyLimitMins: 40 } })).status, 200);
    assert.equal((await request(server, 'GET', '/api/channels/search?q=Blippi', { token: TOKEN_PARENT_A })).status, 200);
    assert.equal((await request(server, 'GET', '/api/channels?childId=child-a1', { token: TOKEN_PARENT_A })).status, 200);
    assert.equal((await request(server, 'POST', '/api/videos/hide', { token: TOKEN_PARENT_A, body: { childId: 'child-a1', videoId: 'vid1' } })).status, 200);
    assert.equal((await request(server, 'POST', '/api/videos/unhide', { token: TOKEN_PARENT_A, body: { childId: 'child-a1', videoId: 'vid1' } })).status, 200);
    assert.equal((await request(server, 'POST', '/api/children', { token: TOKEN_PARENT_A, body: { name: 'Charlie' } })).status, 201);
  });

  // 4. Unbound & Legacy Child tokens keep "Who's Watching?" and permitted reads/writes
  it('allows unbound and legacy child tokens to list own profiles and use child endpoints', async () => {
    for (const [label, token] of [['unbound', unboundChildToken], ['legacy', legacyChildToken]]) {
      const kids = await request(server, 'GET', '/api/children', { token });
      assert.equal(kids.status, 200, `${label} GET /api/children`);
      assert.equal(kids.body.length, 2, `${label} sees both profiles of own parent`);

      assert.equal((await request(server, 'GET', '/api/settings', { token })).status, 200);
      assert.equal((await request(server, 'GET', '/api/videos?childId=child-a1&offset=0&limit=10', { token })).status, 200);
      assert.equal((await request(server, 'POST', '/api/videos/load-more', { token, body: { childId: 'child-a1' } })).status, 200);
      assert.equal((await request(server, 'POST', '/api/history', { token, body: { childId: 'child-a1', videoId: 'vid1', title: 'Video 1' } })).status, 200);
      assert.equal((await request(server, 'GET', '/api/history?childId=child-a1', { token })).status, 200);
      assert.equal((await request(server, 'POST', '/api/videos/stars', { token, body: { childId: 'child-a1', starsToAdd: 10 } })).status, 200);
    }
  });

  // 5. Bound Child token strictly isolated to its assigned childId
  it('restricts bound child token to its assigned childId only (403 on sibling)', async () => {
    const kids = await request(server, 'GET', '/api/children', { token: boundChildToken });
    assert.equal(kids.status, 200);
    assert.deepEqual(kids.body.map((c) => c.id), ['child-a1']);

    // Allowed on assigned child-a1
    assert.equal((await request(server, 'GET', '/api/videos?childId=child-a1', { token: boundChildToken })).status, 200);
    assert.equal((await request(server, 'GET', '/api/history?childId=child-a1', { token: boundChildToken })).status, 200);
    assert.equal((await request(server, 'POST', '/api/videos/stars', { token: boundChildToken, body: { childId: 'child-a1', starsToAdd: 10 } })).status, 200);

    // Forbidden on sibling child-a2
    assert.equal((await request(server, 'GET', '/api/videos?childId=child-a2', { token: boundChildToken })).status, 403);
    assert.equal((await request(server, 'POST', '/api/videos/load-more', { token: boundChildToken, body: { childId: 'child-a2' } })).status, 403);
    assert.equal((await request(server, 'GET', '/api/history?childId=child-a2', { token: boundChildToken })).status, 403);
    assert.equal((await request(server, 'POST', '/api/history', { token: boundChildToken, body: { childId: 'child-a2', videoId: 'vid1' } })).status, 403);
    assert.equal((await request(server, 'POST', '/api/videos/stars', { token: boundChildToken, body: { childId: 'child-a2', starsToAdd: 10 } })).status, 403);
  });

  // 6. Cross-parent IDOR prevention
  it('prevents cross-parent access to another parent’s children (404)', async () => {
    assert.equal((await request(server, 'GET', '/api/videos?childId=child-b1', { token: TOKEN_PARENT_A })).status, 404);
    assert.equal((await request(server, 'POST', '/api/children/child-b1/settings', { token: TOKEN_PARENT_A, body: { dailyLimitMins: 0 } })).status, 404);
    assert.equal((await request(server, 'DELETE', '/api/children/child-b1', { token: TOKEN_PARENT_A })).status, 404);
    assert.equal((await request(server, 'GET', '/api/channels?childId=child-b1', { token: TOKEN_PARENT_A })).status, 404);
    assert.equal((await request(server, 'POST', '/api/videos/hide', { token: TOKEN_PARENT_A, body: { childId: 'child-b1', videoId: 'vid1' } })).status, 404);
    assert.equal((await request(server, 'GET', '/api/history?childId=child-b1', { token: TOKEN_PARENT_A })).status, 404);
    assert.equal((await request(server, 'GET', '/api/videos?childId=child-b1', { token: unboundChildToken })).status, 404);
  });

  // 7. POST /api/login optional childId binding & Parent Override compatibility
  it('supports optional childId on login and preserves Parent Override workflow', async () => {
    // Unbound login (also used by Parent Override)
    const unbound = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_A, password: 'pw-a' },
    });
    assert.equal(unbound.status, 200);
    assert.ok(unbound.body.token);
    const decodedUnbound = jwt.verify(unbound.body.token, TEST_JWT_SECRET);
    assert.equal(decodedUnbound.role, 'child');
    assert.equal(decodedUnbound.childId, null);

    // Wrong password rejected (Parent Override fails safely)
    assert.equal(
      (await request(server, 'POST', '/api/login', { body: { email: PARENT_A, password: 'wrong' } })).status,
      401
    );

    // Bound login with valid own childId
    const bound = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_A, password: 'pw-a', childId: 'child-a1' },
    });
    assert.equal(bound.status, 200);
    const decodedBound = jwt.verify(bound.body.token, TEST_JWT_SECRET);
    assert.equal(decodedBound.role, 'child');
    assert.equal(decodedBound.childId, 'child-a1');

    // Bound login with another parent's childId rejected (404)
    const crossBound = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_A, password: 'pw-a', childId: 'child-b1' },
    });
    assert.equal(crossBound.status, 404);
  });

  // 8. Token revocation via device password rotation
  it('revokes old and legacy child JWTs immediately when parent updates device password', async () => {
    const rot = await request(server, 'POST', '/api/device-password', {
      token: TOKEN_PARENT_A,
      body: { password: 'new-strong-password' },
    });
    assert.equal(rot.status, 200);

    // Both new and legacy tokens issued before rotation are now revoked
    assert.equal((await request(server, 'GET', '/api/settings', { token: unboundChildToken })).status, 401);
    assert.equal((await request(server, 'GET', '/api/settings', { token: boundChildToken })).status, 401);
    assert.equal((await request(server, 'GET', '/api/settings', { token: legacyChildToken })).status, 401);

    // Fresh login with the new password works again
    const fresh = await request(server, 'POST', '/api/login', {
      body: { email: PARENT_A, password: 'new-strong-password' },
    });
    assert.equal(fresh.status, 200);
    assert.equal((await request(server, 'GET', '/api/settings', { token: fresh.body.token })).status, 200);
  });

  // 9. Stars bounds validation
  it('validates starsToAdd bounds (1–50)', async () => {
    assert.equal((await request(server, 'POST', '/api/videos/stars', { token: boundChildToken, body: { childId: 'child-a1', starsToAdd: 0 } })).status, 400);
    assert.equal((await request(server, 'POST', '/api/videos/stars', { token: boundChildToken, body: { childId: 'child-a1', starsToAdd: -10 } })).status, 400);
    assert.equal((await request(server, 'POST', '/api/videos/stars', { token: boundChildToken, body: { childId: 'child-a1', starsToAdd: 500 } })).status, 400);
    assert.equal((await request(server, 'POST', '/api/videos/stars', { token: boundChildToken, body: { childId: 'child-a1', starsToAdd: 'abc' } })).status, 400);
    assert.equal((await request(server, 'POST', '/api/videos/stars', { token: boundChildToken, body: { childId: 'child-a1', starsToAdd: 10 } })).status, 200);
  });
});
