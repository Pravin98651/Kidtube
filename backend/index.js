/**
 * KidTube Backend API — Entry Point
 *
 * This file is intentionally minimal. Its only responsibilities are:
 *   1. Configure Express and global middleware
 *   2. Mount route modules
 *   3. Start the HTTP server and keep-alive pinger
 *
 * All business logic lives in src/routes/ and src/middleware/.
 */

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { validateSecrets } = require('./src/config/secrets');
const { requestLogger, getMetricsSnapshot } = require('./src/utils/logger');
const { getLiveStats } = require('./src/services/liveState');
const authenticate = require('./src/middleware/authenticate');
const { requireParent } = require('./src/middleware/authorize');

// ─── Environment Integrity Checks ─────────────────────────────────────────────
try {
  validateSecrets();
} catch (err) {
  console.error(`❌ FATAL: ${err.message}`);
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 8080;

// Trust first proxy hop (e.g. Render) so req.ip reflects the real client IP for rate limiting
app.set('trust proxy', 1);

// ─── Global Middleware ────────────────────────────────────────────────────────
const allowedOrigins = process.env.ALLOWED_ORIGINS 
  ? process.env.ALLOWED_ORIGINS.split(',') 
  : ['http://localhost:3000', 'exp://localhost:8081', 'http://localhost:8081'];

app.use(cors({
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.includes(origin) || origin.startsWith('exp://') || origin.endsWith('.vercel.app')) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  }
}));
app.use(express.json({ limit: '1mb' }));
app.use(requestLogger);

// ─── Health & Observability ───────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'KidTube API',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/metrics', authenticate, requireParent, (_req, res) => {
  res.status(200).json({ ...getMetricsSnapshot(), live: getLiveStats() });
});

// ─── Route Modules ────────────────────────────────────────────────────────────
app.use('/api', require('./src/routes/auth'));
app.use('/api/children', require('./src/routes/children'));
app.use('/api/channels', require('./src/routes/channels'));
app.use('/api/videos', require('./src/routes/videos'));
app.use('/api/settings', require('./src/routes/settings'));
app.use('/api/history', require('./src/routes/history'));
app.use('/api/usage', require('./src/routes/usage'));
app.use('/api/playlists', require('./src/routes/playlists'));
app.use('/api/devices', require('./src/routes/devices'));
app.use('/api/account', require('./src/routes/account'));
app.use('/api/assistant', require('./src/routes/assistant'));
app.use('/api/insights', require('./src/routes/insights'));
app.use('/api/sync', require('./src/routes/sync'));
app.use('/api/live-state', require('./src/routes/live'));

// ─── 404 Handler ─────────────────────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ error: 'Route not found.' });
});

// ─── Global Error Handler ────────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  // Handle malformed JSON payloads cleanly with 400
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      error: 'Invalid JSON payload.',
      details: [{ field: 'body', message: 'Request body must be valid JSON.' }],
    });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large.' });
  }
  if (err && err.message === 'Not allowed by CORS') {
    return res.status(403).json({ error: 'Origin not allowed by CORS.' });
  }
  console.error('[unhandled error]', err && err.message ? err.message : 'Unknown error');
  return res.status(500).json({ error: 'An unexpected server error occurred.' });
});

// ─── Start Server ─────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`✅ KidTube Backend API listening on port ${PORT}`);

  // Keep-alive pinger (0 Firestore reads): pings /health every 12 min on Render
  // Render automatically sets RENDER_EXTERNAL_URL in production.
  const keepAliveUrl = process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL;
  if (keepAliveUrl && process.env.NODE_ENV === 'production') {
    const pingUrl = `${keepAliveUrl.replace(/\/$/, '')}/health`;
    const timer = setInterval(() => {
      fetch(pingUrl)
        .then((r) => {
          if (!r.ok) console.warn(`[keep-alive] /health returned ${r.status}`);
        })
        .catch((err) => console.warn('[keep-alive] ping failed:', err.message));
    }, 12 * 60 * 1000);
    if (typeof timer.unref === 'function') timer.unref();
    console.log(`🏓 Keep-alive pinger active (every 12m → ${pingUrl})`);
  }
});
