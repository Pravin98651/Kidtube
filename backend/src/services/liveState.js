/**
 * Scalable In-Memory Live State, Shared Channel Cache & Pub/Sub Service.
 *
 * Eliminates high-frequency Firestore polling across all families:
 *   1. Account control-state versioning + instant SSE push (EventEmitter).
 *   2. Shared per-channel video catalog cache (1 cached copy serves all families following a channel).
 *   3. Consolidated control-state cache (settings + children) with bounded LRU eviction.
 *
 * Designed as a clean single-node implementation with zero external dependencies.
 * Can be backed by Redis Pub/Sub later without changing route or client contracts.
 */

const { EventEmitter } = require('events');

const MAX_STATE_CACHE_ENTRIES = 500;
const STATE_CACHE_TTL_MS = 2 * 60 * 1000; // 2 min fallback TTL; mutations invalidate immediately

const MAX_CHANNEL_CACHE_ENTRIES = 200;
const CHANNEL_CACHE_TTL_MS = 30 * 60 * 1000; // 30 min; invalidated on sync / load-more / allow

const bus = new EventEmitter();
bus.setMaxListeners(0); // Support many concurrent SSE connections

const versions = new Map(); // uid -> number (monotonic)
const stateCache = new Map(); // uid -> { payload, version, expiresAt }
const channelVideoCache = new Map(); // channelId -> { videos, expiresAt }

function setBounded(map, key, value, maxEntries) {
  if (map.has(key)) map.delete(key);
  while (map.size >= maxEntries) {
    map.delete(map.keys().next().value);
  }
  map.set(key, value);
}

function getAccountVersion(uid) {
  return versions.get(uid) || 1;
}

function bumpAccountVersion(uid) {
  const next = getAccountVersion(uid) + 1;
  setBounded(versions, uid, next, MAX_STATE_CACHE_ENTRIES * 2);
  return next;
}

function getCachedState(uid) {
  const entry = stateCache.get(uid);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    stateCache.delete(uid);
    return null;
  }
  return entry;
}

function setCachedState(uid, payload, version) {
  setBounded(
    stateCache,
    uid,
    { payload, version, expiresAt: Date.now() + STATE_CACHE_TTL_MS },
    MAX_STATE_CACHE_ENTRIES
  );
}

function invalidateAccountState(uid) {
  if (!uid) return;
  stateCache.delete(uid);
}

/**
 * Publishes an instant control-state update to all connected SSE clients for `uid`.
 * Bumps the monotonic version used for ETags and invalidates the cached snapshot.
 */
function publishStateChange(uid, event = {}) {
  if (!uid) return 1;
  const version = bumpAccountVersion(uid);
  stateCache.delete(uid);
  const message = {
    type: event.type || 'state_updated',
    version,
    childId: event.childId || null,
    feedChanged: Boolean(event.feedChanged),
    paused: event.paused,
    pausedAll: event.pausedAll,
    timestamp: new Date().toISOString(),
  };
  bus.emit(`account:${uid}`, message);
  return version;
}

/**
 * Subscribes a listener to real-time control-state events for `uid`.
 * Returns an unsubscribe callback to prevent memory leaks.
 */
function subscribe(uid, listener) {
  const topic = `account:${uid}`;
  bus.on(topic, listener);
  return () => {
    bus.off(topic, listener);
  };
}

// ─── Shared Per-Channel Video Catalog Cache ──────────────────────────────────

function getSharedChannelVideos(channelId) {
  const entry = channelVideoCache.get(channelId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    channelVideoCache.delete(channelId);
    return null;
  }
  return entry.videos;
}

function setSharedChannelVideos(channelId, videos) {
  setBounded(
    channelVideoCache,
    channelId,
    { videos, expiresAt: Date.now() + CHANNEL_CACHE_TTL_MS },
    MAX_CHANNEL_CACHE_ENTRIES
  );
}

function invalidateSharedChannel(channelId) {
  if (!channelId) return;
  channelVideoCache.delete(channelId);
}

function invalidateAllSharedChannels() {
  channelVideoCache.clear();
}

function getLiveStats() {
  return {
    cachedAccounts: stateCache.size,
    cachedChannels: channelVideoCache.size,
    activeSseListeners: bus.eventNames().reduce((sum, name) => sum + bus.listenerCount(name), 0),
  };
}

module.exports = {
  getAccountVersion,
  bumpAccountVersion,
  getCachedState,
  setCachedState,
  invalidateAccountState,
  publishStateChange,
  subscribe,
  getSharedChannelVideos,
  setSharedChannelVideos,
  invalidateSharedChannel,
  invalidateAllSharedChannels,
  getLiveStats,
};
