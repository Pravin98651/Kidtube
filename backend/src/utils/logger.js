const crypto = require('crypto');

const REDACT_KEYS = new Set([
  'password',
  'passwordHash',
  'authorization',
  'token',
  'jwt',
  'secret',
  'JWT_SECRET',
  'SYNC_SECRET',
  'YOUTUBE_API_KEY',
  'FIREBASE_SERVICE_ACCOUNT',
]);

function redact(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(redact);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (REDACT_KEYS.has(k) || REDACT_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else if (v && typeof v === 'object') {
      out[k] = redact(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

const metrics = {
  startedAt: new Date().toISOString(),
  totalRequests: 0,
  errorResponses: 0,
  byStatus: {},
  totalLatencyMs: 0,
  lastSyncJob: null,
};

function emit(level, message, meta = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...redact(meta),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

const logger = {
  info: (msg, meta) => emit('info', msg, meta),
  warn: (msg, meta) => emit('warn', msg, meta),
  error: (msg, meta) => emit('error', msg, meta),
};

/**
 * Express middleware attaching a request ID and logging structured latency/status telemetry.
 */
function requestLogger(req, res, next) {
  const start = Date.now();
  req.requestId =
    typeof req.headers['x-request-id'] === 'string' && req.headers['x-request-id'].length <= 64
      ? req.headers['x-request-id']
      : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.requestId);

  res.on('finish', () => {
    const durationMs = Date.now() - start;
    metrics.totalRequests += 1;
    metrics.totalLatencyMs += durationMs;
    const statusKey = String(res.statusCode);
    metrics.byStatus[statusKey] = (metrics.byStatus[statusKey] || 0) + 1;
    if (res.statusCode >= 500) metrics.errorResponses += 1;

    if (process.env.NODE_ENV !== 'test') {
      logger.info('http_request', {
        requestId: req.requestId,
        method: req.method,
        path: req.originalUrl?.split('?')[0] || req.path,
        status: res.statusCode,
        durationMs,
        role: req.user?.role || null,
      });
    }
  });

  next();
}

function getMetricsSnapshot() {
  const avgLatencyMs =
    metrics.totalRequests > 0
      ? Number((metrics.totalLatencyMs / metrics.totalRequests).toFixed(2))
      : 0;
  return {
    startedAt: metrics.startedAt,
    uptimeSeconds: Math.floor(process.uptime()),
    totalRequests: metrics.totalRequests,
    errorResponses: metrics.errorResponses,
    avgLatencyMs,
    byStatus: { ...metrics.byStatus },
    lastSyncJob: metrics.lastSyncJob,
  };
}

function recordSyncJobMetric(summary) {
  metrics.lastSyncJob = summary;
}

module.exports = { logger, requestLogger, getMetricsSnapshot, recordSyncJobMetric, redact };
