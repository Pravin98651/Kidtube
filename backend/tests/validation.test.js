const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');

const STRONG_JWT = 'val-test-jwt-secret-key-2026-very-strong-48chars!';
process.env.JWT_SECRET = STRONG_JWT;
process.env.SYNC_SECRET = 'val-test-sync-secret-key-2026-very-strong-48chars!';

const { resetRateLimiters } = require('../src/middleware/rateLimit');

// ─── Serialized In-Memory Firestore Mock ──────────────────────────────────────
function createMockFirestore() {
  const store = new Map();
  let txChain = Promise.resolve();

  const clone = (val) => (val === undefined ? undefined : JSON.parse(JSON.stringify(val)));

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
    let autoId = 1;
    return {
      doc: (id) => docRef(`${colPath}/${id || `auto_${autoId++}`}`),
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
    collection: (name) => colRef(name),
    runTransaction(fn) {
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
    resolveChannelId: async (q) => q,
    searchChannels: async () => [],
    fetchChannelVideos: async () => [],
    fetchChannelVideosPage: async () => ({ videoIds: [], nextPageToken: null, uploadsPlaylistId: 'UU_MOCK' }),
    filterAndGetVideos: async () => [],
  },
};

function createTestApp() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', require('../src/routes/auth'));
  app.use('/api/children', require('../src/routes/children'));
  app.use('/api/channels', require('../src/routes/channels'));
  app.use('/api/videos', require('../src/routes/videos'));
  app.use('/api/settings', require('../src/routes/settings'));
  app.use('/api/history', require('../src/routes/history'));
  // Mirror backend/index.js JSON syntax error handler
  app.use((err, _req, res, _next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      return res.status(400).json({
        error: 'Invalid JSON payload.',
        details: [{ field: 'body', message: 'Request body must be valid JSON.' }],
      });
    }
    return res.status(500).json({ error: 'An unexpected server error occurred.' });
  });
  return app;
}

function rawRequest(server, method, urlPath, { token, rawBody, body, contentType = 'application/json' } = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : null;
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload !== null) {
      headers['Content-Type'] = contentType;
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
    if (payload !== null) req.write(payload);
    req.end();
  });
}

describe('KidTube Feature 3: API Validation & Authorization Hardening', () => {
  let server;
  const PARENT = 'val-parent@example.com';
  const OTHER_PARENT = 'other-parent@example.com';
  const PARENT_TOKEN = 'fb-val-parent';
  let boundChildToken;
  let unboundChildToken;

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
    firebaseTokens.clear();
    resetRateLimiters();
    firebaseTokens.set(PARENT_TOKEN, { decoded: { email: PARENT } });
    mockDb._store.set(`accounts/${PARENT}`, { email: PARENT, password: 'pw', tokenVersion: 0 });
    mockDb._store.set(`users/${PARENT}/children/child-1`, {
      id: 'child-1', name: 'Alice', stars: 0, dailyLimitMins: 60, bedtime: '', hiddenVideos: [], history: [], createdAt: '2026-01-01T00:00:00Z',
    });
    mockDb._store.set(`users/${PARENT}/children/child-2`, {
      id: 'child-2', name: 'Alex', stars: 0, dailyLimitMins: 30, bedtime: '20:00', hiddenVideos: [], history: [], createdAt: '2026-01-02T00:00:00Z',
    });
    mockDb._store.set(`users/${OTHER_PARENT}/children/child-other`, {
      id: 'child-other', name: 'Bob', stars: 0, dailyLimitMins: 45, bedtime: '', hiddenVideos: [], history: [], createdAt: '2026-01-01T00:00:00Z',
    });
    boundChildToken = jwt.sign(
      { uid: PARENT, email: PARENT, role: 'child', childId: 'child-1', tokenVersion: 0, jti: 'vb1' },
      STRONG_JWT,
      { expiresIn: '1h' }
    );
    unboundChildToken = jwt.sign(
      { uid: PARENT, email: PARENT, role: 'child', childId: null, tokenVersion: 0, jti: 'vu1' },
      STRONG_JWT,
      { expiresIn: '1h' }
    );
  });

  it('returns structured 400 for malformed JSON and non-object bodies', async () => {
    const badJson = await rawRequest(server, 'POST', '/api/settings', {
      token: PARENT_TOKEN,
      rawBody: '{bad json',
    });
    assert.equal(badJson.status, 400);
    assert.ok(Array.isArray(badJson.body.details));

    const arrayBody = await rawRequest(server, 'POST', '/api/settings', {
      token: PARENT_TOKEN,
      body: ['invalid'],
    });
    assert.equal(arrayBody.status, 400);
    assert.ok(Array.isArray(arrayBody.body.details));
  });

  it('rejects JS boolean coercion ("false", 1) and unexpected/protected fields on /api/settings', async () => {
    assert.equal((await rawRequest(server, 'POST', '/api/settings', { token: PARENT_TOKEN, body: { disableShorts: 'false' } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/settings', { token: PARENT_TOKEN, body: { disableShorts: 1 } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/settings', { token: PARENT_TOKEN, body: { disableShorts: false, role: 'admin' } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/settings', { token: PARENT_TOKEN, body: {} })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/settings', { token: PARENT_TOKEN, body: { disableShorts: false } })).status, 200);
  });

  it('validates child creation, screen-time ranges, bedtime HH:MM, and rejects protected fields', async () => {
    assert.equal((await rawRequest(server, 'POST', '/api/children', { token: PARENT_TOKEN, body: { name: 123 } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/children', { token: PARENT_TOKEN, body: { name: 'Kid', stars: 999 } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/children', { token: PARENT_TOKEN, body: { name: 'Kid', avatar: 'javascript:alert(1)' } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/children', { token: PARENT_TOKEN, body: { name: 'Kid' } })).status, 201);

    assert.equal((await rawRequest(server, 'POST', '/api/children/child-1/settings', { token: PARENT_TOKEN, body: { dailyLimitMins: -1 } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/children/child-1/settings', { token: PARENT_TOKEN, body: { dailyLimitMins: 1441 } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/children/child-1/settings', { token: PARENT_TOKEN, body: { dailyLimitMins: '60' } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/children/child-1/settings', { token: PARENT_TOKEN, body: { bedtime: '25:00' } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/children/child-1/settings', { token: PARENT_TOKEN, body: { bedtime: '8pm' } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/children/child-1/settings', { token: PARENT_TOKEN, body: { dailyLimitMins: 45, bedtime: '20:30' } })).status, 200);
    assert.equal((await rawRequest(server, 'POST', '/api/children/child-1/settings', { token: PARENT_TOKEN, body: { bedtime: '' } })).status, 200);
  });

  it('validates email, password length bounds (before scrypt), and unexpected fields on auth routes', async () => {
    assert.equal((await rawRequest(server, 'POST', '/api/signup', { body: { email: 'not-an-email', password: 'password123' } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/signup', { body: { email: 'new@example.com', password: '123' } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/signup', { body: { email: 'new@example.com', password: 'a'.repeat(129) } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/signup', { body: { email: 'new@example.com', password: 'password123', role: 'parent' } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/login', { body: { email: PARENT, password: 'a'.repeat(129) } })).status, 400);
    // Legacy short password remains accepted on /api/login
    assert.equal((await rawRequest(server, 'POST', '/api/login', { body: { email: PARENT, password: 'pw' } })).status, 200);
  });

  it('validates channel batch size, query types, and ID formats', async () => {
    const tooMany = Array.from({ length: 11 }, (_, i) => `UC_${i}`).join(',');
    assert.equal((await rawRequest(server, 'POST', '/api/channels', { token: PARENT_TOKEN, body: { query: tooMany, childId: 'child-1' } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/channels', { token: PARENT_TOKEN, body: { query: ['UC_1'], childId: 'child-1' } })).status, 400);
    assert.equal((await rawRequest(server, 'GET', '/api/channels?childId=bad%20id!', { token: PARENT_TOKEN })).status, 400);
    assert.equal((await rawRequest(server, 'DELETE', '/api/channels/bad$id?childId=child-1', { token: PARENT_TOKEN })).status, 400);
  });

  it('validates video pagination, includeHidden enum, videoId, and strict integer starsToAdd', async () => {
    assert.equal((await rawRequest(server, 'GET', '/api/videos?childId=child-1&offset=-1', { token: boundChildToken })).status, 400);
    assert.equal((await rawRequest(server, 'GET', '/api/videos?childId=child-1&limit=9999', { token: boundChildToken })).status, 400);
    assert.equal((await rawRequest(server, 'GET', '/api/videos?childId=child-1&limit=abc', { token: boundChildToken })).status, 400);
    assert.equal((await rawRequest(server, 'GET', '/api/videos?childId=child-1&includeHidden=yes', { token: boundChildToken })).status, 400);
    assert.equal((await rawRequest(server, 'GET', '/api/videos?childId=child-1&offset=0&limit=10&includeHidden=false', { token: boundChildToken })).status, 200);

    assert.equal((await rawRequest(server, 'POST', '/api/videos/stars', { token: boundChildToken, body: { childId: 'child-1', starsToAdd: '10' } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/videos/stars', { token: boundChildToken, body: { childId: 'child-1', starsToAdd: true } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/videos/stars', { token: boundChildToken, body: { childId: 'child-1', starsToAdd: 1.5 } })).status, 400);
    assert.equal((await rawRequest(server, 'POST', '/api/videos/stars', { token: boundChildToken, body: { childId: 'child-1', starsToAdd: 15 } })).status, 200);

    assert.equal((await rawRequest(server, 'POST', '/api/videos/hide', { token: PARENT_TOKEN, body: { childId: 'child-1', videoId: 'bad/id' } })).status, 400);
  });

  it('rejects javascript: thumbnail URLs and preserves all concurrent history writes atomically', async () => {
    const xssThumb = await rawRequest(server, 'POST', '/api/history', {
      token: boundChildToken,
      body: { childId: 'child-1', videoId: 'vid1', thumbnail: 'javascript:alert(1)' },
    });
    assert.equal(xssThumb.status, 400);

    const videoIds = ['vidA', 'vidB', 'vidC', 'vidD', 'vidE'];
    const responses = await Promise.all(
      videoIds.map((vid) =>
        rawRequest(server, 'POST', '/api/history', {
          token: boundChildToken,
          body: {
            childId: 'child-1',
            videoId: vid,
            title: `Title ${vid}`,
            channelTitle: 'Safe Channel',
            thumbnail: `https://img.youtube.com/vi/${vid}/mqdefault.jpg`,
          },
        })
      )
    );
    for (const r of responses) assert.equal(r.status, 200);

    const hist = await rawRequest(server, 'GET', '/api/history?childId=child-1', { token: boundChildToken });
    assert.equal(hist.status, 200);
    assert.equal(hist.body.length, 5);
    const savedIds = new Set(hist.body.map((h) => h.videoId));
    for (const vid of videoIds) assert.ok(savedIds.has(vid), `Missing ${vid} after concurrent writes`);
  });

  it('enforces RBAC + IDOR boundaries together with strict validation', async () => {
    // Bound child cannot access sibling
    assert.equal((await rawRequest(server, 'GET', '/api/videos?childId=child-2', { token: boundChildToken })).status, 403);
    // Unbound child can list both own profiles
    const list = await rawRequest(server, 'GET', '/api/children', { token: unboundChildToken });
    assert.equal(list.status, 200);
    assert.equal(list.body.length, 2);
    // Cross-parent IDOR blocked (404)
    assert.equal((await rawRequest(server, 'GET', '/api/history?childId=child-other', { token: PARENT_TOKEN })).status, 404);
    assert.equal((await rawRequest(server, 'POST', '/api/children/child-other/settings', { token: PARENT_TOKEN, body: { dailyLimitMins: 0 } })).status, 404);
  });
});
