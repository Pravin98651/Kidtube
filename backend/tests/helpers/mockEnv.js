const http = require('node:http');
const path = require('node:path');
const express = require('express');

/**
 * Reusable in-memory Firestore mock with serialized transactions,
 * query filtering (`where`, `orderBy`, `limit`), and FieldValue ops.
 */
function createMockFirestore() {
  const store = new Map();
  let txChain = Promise.resolve();
  let autoIdCounter = 1;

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
    const filters = [];
    let limitCount = null;
    let sortSpec = null;

    const queryObj = {
      where(field, op, val) {
        filters.push({ field, op, val });
        return queryObj;
      },
      orderBy(field, dir = 'asc') {
        sortSpec = { field, dir };
        return queryObj;
      },
      limit(n) {
        limitCount = n;
        return queryObj;
      },
      doc(id) {
        const docId = id || `auto_${autoIdCounter++}`;
        return docRef(`${colPath}/${docId}`);
      },
      async get() {
        const prefix = `${colPath}/`;
        let docs = [];
        for (const [key, val] of store.entries()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (rest.includes('/')) continue;
          const matches = filters.every((f) => f.op === '==' && val?.[f.field] === f.val);
          if (matches) {
            docs.push({ id: rest, ref: docRef(key), exists: true, data: () => clone(val) });
          }
        }
        if (sortSpec) {
          const mult = sortSpec.dir === 'desc' ? -1 : 1;
          docs.sort((a, b) => {
            const av = a.data()?.[sortSpec.field] ?? '';
            const bv = b.data()?.[sortSpec.field] ?? '';
            if (av < bv) return -1 * mult;
            if (av > bv) return 1 * mult;
            return 0;
          });
        }
        if (limitCount !== null) docs = docs.slice(0, limitCount);
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    };
    return queryObj;
  }

  return {
    _store: store,
    reset() {
      store.clear();
      autoIdCounter = 1;
    },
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
        update: (ref, data) => ops.push(() => ref.update(data)),
        delete: (ref) => ops.push(() => ref.delete()),
        commit: async () => {
          for (const op of ops) await op();
        },
      };
    },
  };
}

/**
 * Installs mocked firebase.js & youtube.js into require.cache and returns the shared app factory.
 */
function setupMockBackend({ youtubeOverrides = {} } = {}) {
  const firebaseModulePath = path.resolve(__dirname, '../../src/firebase.js');
  const youtubeModulePath = path.resolve(__dirname, '../../src/youtube.js');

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
          const err = new Error('Invalid token');
          err.code = 'auth/argument-error';
          throw err;
        }
        if (entry.expired) {
          const err = new Error('Token expired');
          err.code = 'auth/id-token-expired';
          throw err;
        }
        if (checkRevoked && entry.revoked) {
          const err = new Error('Token revoked');
          err.code = 'auth/id-token-revoked';
          throw err;
        }
        return entry.decoded;
      },
    }),
  };

  const defaultYoutube = {
    resolveChannelId: async (q) => (q.startsWith('UC') ? q : `UC_${q.replace(/[^A-Za-z0-9]/g, '')}`),
    searchChannels: async (q) => [
      { channelId: 'UC_MOCK_CH1', title: `Result for ${q}`, description: 'Safe channel', thumbnail: 'https://img.youtube.com/a.jpg' },
    ],
    searchVideos: async (q) => [
      {
        videoId: 'dQw4w9WgXcQ',
        title: `Video for ${q}`,
        channelId: 'UC_OTHER_CH',
        channelTitle: 'Other Channel',
        description: 'Fun science clip',
        publishedAt: '2026-06-01T12:00:00Z',
        thumbnail: 'https://img.youtube.com/v.jpg',
      },
    ],
    extractVideoId: (input) => {
      if (typeof input !== 'string') return null;
      const t = input.trim();
      if (/^[A-Za-z0-9_-]{11}$/.test(t)) return t;
      try {
        const u = new URL(t);
        if (u.hostname.includes('youtu.be')) return u.pathname.slice(1).split('/')[0] || null;
        return u.searchParams.get('v') || (u.pathname.match(/^\/(?:embed|shorts)\/([A-Za-z0-9_-]{6,20})/) || [])[1] || null;
      } catch {
        return null;
      }
    },
    fetchChannelVideos: async () => ['vid_1', 'vid_2', 'vid_short'],
    fetchChannelVideosPage: async () => ({
      videoIds: ['vid_old_1'],
      nextPageToken: null,
      uploadsPlaylistId: 'UU_MOCK',
    }),
    filterAndGetVideos: async (ids) =>
      ids.map((id) => ({
        videoId: id,
        title: id.includes('short') ? 'Quick #shorts' : `Video ${id}`,
        channelId: 'UC_MOCK_CH1',
        channelTitle: 'Mock Channel',
        duration: id.includes('short') ? 45 : 180,
        isShort: id.includes('short'),
        publishedAt: new Date('2026-06-01T12:00:00Z').toISOString(),
        thumbnails: {},
      })),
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
    exports: { ...defaultYoutube, ...youtubeOverrides },
  };

  function createApp() {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json({ limit: '1mb' }));
    const { requestLogger, getMetricsSnapshot } = require('../../src/utils/logger');
    const authenticate = require('../../src/middleware/authenticate');
    const { requireParent } = require('../../src/middleware/authorize');
    app.use(requestLogger);
    app.get('/api/metrics', authenticate, requireParent, (_req, res) => res.status(200).json(getMetricsSnapshot()));
    app.use('/api', require('../../src/routes/auth'));
    app.use('/api/children', require('../../src/routes/children'));
    app.use('/api/channels', require('../../src/routes/channels'));
    app.use('/api/videos', require('../../src/routes/videos'));
    app.use('/api/settings', require('../../src/routes/settings'));
    app.use('/api/history', require('../../src/routes/history'));
    app.use('/api/usage', require('../../src/routes/usage'));
    app.use('/api/playlists', require('../../src/routes/playlists'));
    app.use('/api/devices', require('../../src/routes/devices'));
    app.use('/api/account', require('../../src/routes/account'));
    app.use('/api/assistant', require('../../src/routes/assistant'));
    app.use('/api/insights', require('../../src/routes/insights'));
    app.use('/api/sync', require('../../src/routes/sync'));
    app.use('/api/live-state', require('../../src/routes/live'));
    app.use((err, _req, res, _next) => {
      if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        return res.status(400).json({
          error: 'Invalid JSON payload.',
          details: [{ field: 'body', message: 'Request body must be valid JSON.' }],
        });
      }
      if (err && err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'Payload too large.' });
      }
      return res.status(500).json({ error: 'An unexpected server error occurred.' });
    });
    return app;
  }

  return { mockDb, firebaseTokens, createApp };
}

function httpRequest(server, method, urlPath, { token, body, rawBody, contentType = 'application/json', headers: extraHeaders = {} } = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : null;
    const headers = { ...extraHeaders };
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
          resolve({ status: res.statusCode, body: json, raw, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

module.exports = { createMockFirestore, setupMockBackend, httpRequest };
