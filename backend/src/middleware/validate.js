/**
 * Strict, reusable request validation middleware (zero dependencies).
 * Produces structured 400 responses:
 *   { error: 'Validation failed.', details: [{ field, message }] }
 */

const SAFE_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIME_HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function isValidId(val) {
  return typeof val === 'string' && SAFE_ID_REGEX.test(val.trim());
}

function formatError(res, details) {
  return res.status(400).json({
    error: 'Validation failed.',
    details,
  });
}

// ─── Primitive Rule Builders ──────────────────────────────────────────────────

function strictString({ required = false, min = 0, max = 500, trim = true, pattern = null, label = 'string' } = {}) {
  return (raw, field) => {
    if (raw === undefined || raw === null) {
      return required ? { error: `${field} is required.` } : { value: undefined };
    }
    if (typeof raw !== 'string') {
      return { error: `${field} must be a string.` };
    }
    const val = trim ? raw.trim() : raw;
    if (required && val.length === 0) {
      return { error: `${field} is required.` };
    }
    if (val.length < min) {
      return { error: `${field} must be at least ${min} characters.` };
    }
    if (val.length > max) {
      return { error: `${field} must be at most ${max} characters.` };
    }
    if (pattern && val.length > 0 && !pattern.test(val)) {
      return { error: `${field} has an invalid ${label} format.` };
    }
    return { value: val };
  };
}

function strictEmail({ required = true } = {}) {
  return (raw, field) => {
    if (raw === undefined || raw === null) {
      return required ? { error: `${field} is required.` } : { value: undefined };
    }
    if (typeof raw !== 'string') {
      return { error: `${field} must be a string.` };
    }
    const val = raw.trim().toLowerCase();
    if (!val) {
      return required ? { error: `${field} is required.` } : { value: undefined };
    }
    if (val.length > 254 || !EMAIL_REGEX.test(val)) {
      return { error: `${field} must be a valid email address.` };
    }
    return { value: val };
  };
}

function strictBoolean({ required = false } = {}) {
  return (raw, field) => {
    if (raw === undefined) {
      return required ? { error: `${field} is required.` } : { value: undefined };
    }
    if (typeof raw !== 'boolean') {
      return { error: `${field} must be a boolean.` };
    }
    return { value: raw };
  };
}

function strictInt({ required = false, min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  return (raw, field) => {
    if (raw === undefined) {
      return required ? { error: `${field} is required.` } : { value: undefined };
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
      return { error: `${field} must be an integer.` };
    }
    if (raw < min || raw > max) {
      return { error: `${field} must be between ${min} and ${max}.` };
    }
    return { value: raw };
  };
}

function strictQueryInt({ required = false, min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  return (raw, field) => {
    if (raw === undefined || raw === '') {
      return required ? { error: `${field} is required.` } : { value: undefined };
    }
    if (typeof raw !== 'string' || !/^-?\d+$/.test(raw.trim())) {
      return { error: `${field} must be an integer.` };
    }
    const num = Number(raw.trim());
    if (!Number.isSafeInteger(num) || num < min || num > max) {
      return { error: `${field} must be between ${min} and ${max}.` };
    }
    return { value: num };
  };
}

function strictId({ required = true, allowEmpty = false } = {}) {
  return (raw, field) => {
    if (raw === undefined || raw === null) {
      return required ? { error: `${field} is required.` } : { value: undefined };
    }
    if (typeof raw !== 'string') {
      return { error: `${field} must be a valid ID string.` };
    }
    const val = raw.trim();
    if (val === '') {
      if (allowEmpty) return { value: undefined };
      return required ? { error: `${field} is required.` } : { value: undefined };
    }
    if (!SAFE_ID_REGEX.test(val)) {
      return { error: `${field} contains invalid characters or length.` };
    }
    return { value: val };
  };
}

function strictEnum(allowed, { required = false } = {}) {
  const allowedSet = new Set(allowed);
  return (raw, field) => {
    if (raw === undefined) {
      return required ? { error: `${field} is required.` } : { value: undefined };
    }
    if (typeof raw !== 'string' || !allowedSet.has(raw)) {
      return { error: `${field} must be one of: ${allowed.join(', ')}.` };
    }
    return { value: raw };
  };
}

function strictTimeHHMM({ required = false } = {}) {
  return (raw, field) => {
    if (raw === undefined) {
      return required ? { error: `${field} is required.` } : { value: undefined };
    }
    if (typeof raw !== 'string') {
      return { error: `${field} must be a string in HH:MM format.` };
    }
    const val = raw.trim();
    if (val === '') {
      return { value: '' };
    }
    if (!TIME_HHMM_REGEX.test(val)) {
      return { error: `${field} must be empty or in 24-hour HH:MM format.` };
    }
    return { value: val };
  };
}

function strictHttpUrl({ required = false, max = 500 } = {}) {
  return (raw, field) => {
    if (raw === undefined || raw === null) {
      return required ? { error: `${field} is required.` } : { value: undefined };
    }
    if (typeof raw !== 'string') {
      return { error: `${field} must be a URL string.` };
    }
    const val = raw.trim();
    if (val === '') {
      return required ? { error: `${field} is required.` } : { value: '' };
    }
    if (val.length > max) {
      return { error: `${field} must be at most ${max} characters.` };
    }
    try {
      const parsed = new URL(val);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { error: `${field} must use http or https protocol.` };
      }
    } catch {
      return { error: `${field} must be a valid URL.` };
    }
    return { value: val };
  };
}

// ─── Middleware Factories ─────────────────────────────────────────────────────

function buildValidator(target, schema, { rejectUnknown = true, requireAtLeastOne = false } = {}) {
  const allowedKeys = new Set(Object.keys(schema));

  return (req, res, next) => {
    const source = req[target];
    if (!isPlainObject(source)) {
      return formatError(res, [{ field: target, message: `Invalid ${target} payload.` }]);
    }

    const details = [];
    const validated = {};

    if (rejectUnknown) {
      for (const key of Object.keys(source)) {
        if (!allowedKeys.has(key)) {
          details.push({ field: key, message: `Unexpected field: ${key}.` });
        }
      }
    }

    for (const [field, rule] of Object.entries(schema)) {
      const result = rule(source[field], field);
      if (result.error) {
        details.push({ field, message: result.error });
      } else if (result.value !== undefined) {
        validated[field] = result.value;
      }
    }

    if (details.length > 0) {
      return formatError(res, details);
    }

    if (requireAtLeastOne && Object.keys(validated).length === 0) {
      return formatError(res, [
        { field: target, message: 'At least one valid field must be provided.' },
      ]);
    }

    // Store sanitized copy back onto request target
    req[target] = validated;
    return next();
  };
}

const validateBody = (schema, opts) => buildValidator('body', schema, opts);
const validateQuery = (schema, opts) => buildValidator('query', schema, opts);
const validateParams = (schema, opts) => buildValidator('params', schema, opts);

// Backwards-compatible helpers
const requireBody = (...fields) => (req, res, next) => {
  if (!isPlainObject(req.body)) {
    return formatError(res, [{ field: 'body', message: 'Invalid JSON body.' }]);
  }
  const missing = fields.filter(
    (f) => req.body[f] === undefined || req.body[f] === null || req.body[f] === ''
  );
  if (missing.length > 0) {
    return formatError(
      res,
      missing.map((field) => ({ field, message: `${field} is required.` }))
    );
  }
  return next();
};

const requireQuery = (...params) => (req, res, next) => {
  if (!isPlainObject(req.query)) {
    return formatError(res, [{ field: 'query', message: 'Invalid query parameters.' }]);
  }
  const missing = params.filter((p) => !req.query[p]);
  if (missing.length > 0) {
    return formatError(
      res,
      missing.map((field) => ({ field, message: `${field} is required.` }))
    );
  }
  return next();
};

module.exports = {
  isValidId,
  strictString,
  strictEmail,
  strictBoolean,
  strictInt,
  strictQueryInt,
  strictId,
  strictEnum,
  strictTimeHHMM,
  strictHttpUrl,
  validateBody,
  validateQuery,
  validateParams,
  requireBody,
  requireQuery,
};
