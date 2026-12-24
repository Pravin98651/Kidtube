const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { setupMockBackend, httpRequest } = require('../helpers/mockEnv');
const { evaluateVideoSafety } = require('../../src/services/moderation');
const { classifyEducationalCategory, computeLearningDiversity } = require('../../src/services/intelligence');
const { redact } = require('../../src/utils/logger');

const JWT_SECRET = 'p234-test-jwt-secret-key-2026-very-strong-48chars!';
process.env.JWT_SECRET = JWT_SECRET;
process.env.SYNC_SECRET = 'p234-test-sync-secret-key-2026-very-strong-48chars!';
process.env.NODE_ENV = 'test';

const { mockDb, firebaseTokens, createApp } = setupMockBackend();
const { withRetry, activeChannelLocks } = require('../../src/services/syncJob');
const { invalidateChildFeedCache } = require('../../src/routes/videos');

describe('Features 5–13: Usage, Cursors, Sync Jobs, Moderation, Deletion, Observability, Assistant & Insights', () => {
  let server;
  const PARENT = 'p234@example.com';
  const FB_PARENT = 'fb-p234-parent';
  const CHILD_ID = 'child-p234';
  let childToken;

  before(async () => {
    await new Promise((resolve) => {
      server = createApp().listen(0, '127.0.0.1', resolve);
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    mockDb.reset();
    firebaseTokens.clear();
    activeChannelLocks.clear();
    invalidateChildFeedCache(PARENT, CHILD_ID);

    firebaseTokens.set(FB_PARENT, { decoded: { email: PARENT } });
    mockDb._store.set(`accounts/${PARENT}`, { email: PARENT, passwordHash: 'scrypt$mock', tokenVersion: 0 });
    mockDb._store.set(`users/${PARENT}/settings/global`, { disableShorts: false, educationalTollbooth: true });
    mockDb._store.set(`users/${PARENT}/children/${CHILD_ID}`, {
      id: CHILD_ID,
      name: 'Sam',
      stars: 20,
      dailyLimitMins: 2, // 120 seconds for quick threshold test
      bedtime: '',
      hiddenVideos: [],
      history: [],
      createdAt: '2026-01-01T00:00:00Z',
    });

    childToken = jwt.sign(
      { uid: PARENT, email: PARENT, role: 'child', childId: CHILD_ID, tokenVersion: 0, jti: 'j-p234' },
      JWT_SECRET,
      { expiresIn: '1h' }
    );
  });

  it('Feature 5: enforces server-authoritative screen-time sessions and atomic heartbeats', async () => {
    const start1 = await httpRequest(server, 'POST', '/api/usage/session/start', {
      token: childToken,
      body: { childId: CHILD_ID, tzOffsetMins: 0 },
    });
    assert.equal(start1.status, 200);
    assert.equal(start1.body.allowed, true);

    // Concurrent heartbeats sum atomically (60 + 60 = 120s)
    const [hb1, hb2] = await Promise.all([
      httpRequest(server, 'POST', '/api/usage/session/heartbeat', {
        token: childToken,
        body: { childId: CHILD_ID, elapsedSeconds: 60, tzOffsetMins: 0 },
      }),
      httpRequest(server, 'POST', '/api/usage/session/heartbeat', {
        token: childToken,
        body: { childId: CHILD_ID, elapsedSeconds: 60, tzOffsetMins: 0 },
      }),
    ]);
    assert.equal(hb1.status, 200);
    assert.equal(hb2.status, 200);

    const status = await httpRequest(server, 'GET', `/api/usage?childId=${CHILD_ID}&tzOffsetMins=0`, { token: childToken });
    assert.equal(status.status, 200);
    assert.equal(status.body.totalWatchSeconds, 120);
    assert.equal(status.body.locked, true);
    assert.equal(status.body.reason, 'daily_limit');

    // Starting a new session is now denied server-side (403)
    const start2 = await httpRequest(server, 'POST', '/api/usage/session/start', {
      token: childToken,
      body: { childId: CHILD_ID, tzOffsetMins: 0 },
    });
    assert.equal(start2.status, 403);
    assert.equal(start2.body.allowed, false);
  });

  it('Feature 6 & 8: supports composite cursor pagination and dual-writes history/hiddenVideos subcollections', async () => {
    mockDb._store.set(`users/${PARENT}/children/${CHILD_ID}/subscriptions/UC_C`, {
      channelId: 'UC_C', channelTitle: 'Edu Channel', addedAt: '2026-01-01T00:00:00Z',
    });
    for (const [id, ts] of [
      ['v1', '2026-06-03T00:00:00Z'],
      ['v2', '2026-06-02T00:00:00Z'],
      ['v3', '2026-06-01T00:00:00Z'],
    ]) {
      mockDb._store.set(`videos/${id}`, {
        videoId: id, title: `Science ${id}`, channelId: 'UC_C', channelTitle: 'Edu Channel', publishedAt: ts, duration: 120, isShort: false,
      });
    }

    const p1 = await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}&limit=2`, { token: childToken });
    assert.equal(p1.status, 200);
    assert.deepEqual(p1.body.videos.map((v) => v.videoId), ['v1', 'v2']);
    assert.equal(p1.body.hasMore, true);
    assert.ok(p1.body.nextCursor);

    const p2 = await httpRequest(
      server,
      'GET',
      `/api/videos?childId=${CHILD_ID}&limit=2&cursor=${encodeURIComponent(p1.body.nextCursor)}`,
      { token: childToken }
    );
    assert.equal(p2.status, 200);
    assert.deepEqual(p2.body.videos.map((v) => v.videoId), ['v3']);
    assert.equal(p2.body.hasMore, false);

    // Invalid cursor returns 400
    assert.equal((await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}&cursor=not-valid`, { token: childToken })).status, 400);

    // Dual-write subcollections
    await httpRequest(server, 'POST', '/api/videos/hide', { token: FB_PARENT, body: { childId: CHILD_ID, videoId: 'v2' } });
    assert.ok(mockDb._store.has(`users/${PARENT}/children/${CHILD_ID}/hiddenVideos/v2`));
    await httpRequest(server, 'POST', '/api/history', { token: childToken, body: { childId: CHILD_ID, videoId: 'v1', title: 'Science v1' } });
    assert.ok(mockDb._store.has(`users/${PARENT}/children/${CHILD_ID}/history/v1`));
  });

  it('Feature 7: retries transient failures and persists syncJobs status', async () => {
    let calls = 0;
    const out = await withRetry(async () => {
      calls += 1;
      if (calls < 2) throw new Error('Transient YouTube 503');
      return 'ok';
    }, 2, 10);
    assert.equal(out, 'ok');
    assert.equal(calls, 2);

    mockDb._store.set('channels/UC_LOCKED', { channelId: 'UC_LOCKED' });
    const sync = await httpRequest(server, 'POST', '/api/sync', { token: process.env.SYNC_SECRET });
    assert.equal(sync.status, 200);
    assert.equal(sync.body.channelsChecked, 1);
    assert.ok(sync.body.jobId);
    assert.ok(mockDb._store.has(`syncJobs/${sync.body.jobId}`));
  });

  it('Feature 9 & 13: scores video safety with explanations and computes Learning Diversity Score', async () => {
    const safe = evaluateVideoSafety({ title: 'Fun Science Experiment for Kids', categoryId: '27' });
    assert.equal(safe.status, 'safe_candidate');
    assert.ok(safe.modelVersion);

    const flagged = evaluateVideoSafety({ title: 'Spooky Ghost Story' });
    assert.equal(flagged.status, 'needs_review');
    assert.ok(flagged.reasons.length > 0);

    const high = evaluateVideoSafety({ title: 'Extreme Weapon Blood Gore Fight' });
    assert.equal(high.status, 'high_risk');

    assert.equal(classifyEducationalCategory({ title: 'Addition and subtraction math puzzle' }).category, 'math');
    const diversity = computeLearningDiversity([
      { title: 'Space rocket science' },
      { title: 'Math counting numbers' },
      { title: 'Drawing and painting art' },
    ]);
    assert.ok(diversity.score > 50);
    assert.equal(diversity.educationalRatio, 1);

    // Insights endpoint (parent-only)
    assert.equal((await httpRequest(server, 'GET', `/api/insights?childId=${CHILD_ID}`, { token: childToken })).status, 403);
    const ins = await httpRequest(server, 'GET', `/api/insights?childId=${CHILD_ID}`, { token: FB_PARENT });
    assert.equal(ins.status, 200);
    assert.equal(typeof ins.body.approvedDiversity.score, 'number');
  });

  it('Feature 11 & 12: provides redacted structured metrics, X-Request-Id, and grounded Parent Assistant', async () => {
    const redacted = redact({ email: 'a@b.com', password: 'secret', passwordHash: 'scrypt$x', token: 'jwt' });
    assert.equal(redacted.password, '[REDACTED]');
    assert.equal(redacted.passwordHash, '[REDACTED]');
    assert.equal(redacted.token, '[REDACTED]');

    // Metrics parent-only
    assert.equal((await httpRequest(server, 'GET', '/api/metrics', { token: childToken })).status, 403);
    const m = await httpRequest(server, 'GET', '/api/metrics', { token: FB_PARENT });
    assert.equal(m.status, 200);
    assert.ok(m.headers['x-request-id']);
    assert.equal(typeof m.body.totalRequests, 'number');

    // Assistant parent-only & read-only
    assert.equal((await httpRequest(server, 'POST', '/api/assistant/ask', { token: childToken, body: { childId: CHILD_ID, question: 'What did my child watch?' } })).status, 403);
    const ask = await httpRequest(server, 'POST', '/api/assistant/ask', {
      token: FB_PARENT,
      body: { childId: CHILD_ID, question: 'Are there any flagged videos to review?' },
    });
    assert.equal(ask.status, 200);
    assert.equal(ask.body.readOnly, true);
    assert.ok(ask.body.answer.length > 0);
  });

  it('Feature 10: permanently deletes parent account and all child subcollections (parent-only)', async () => {
    mockDb._store.set(`users/${PARENT}/children/${CHILD_ID}/subscriptions/UC_1`, { channelId: 'UC_1' });
    mockDb._store.set(`users/${PARENT}/children/${CHILD_ID}/history/v1`, { videoId: 'v1' });
    mockDb._store.set(`users/${PARENT}/children/${CHILD_ID}/hiddenVideos/v2`, { videoId: 'v2' });
    mockDb._store.set(`users/${PARENT}/children/${CHILD_ID}/usage/2026-12-24`, { totalWatchSeconds: 120 });

    // Child cannot delete account (403)
    assert.equal((await httpRequest(server, 'DELETE', '/api/account', { token: childToken })).status, 403);

    // Parent deletes all data
    const del = await httpRequest(server, 'DELETE', '/api/account', { token: FB_PARENT });
    assert.equal(del.status, 200);
    assert.equal(del.body.deleted.children, 1);
    assert.equal(del.body.deleted.subDocuments, 4);
    assert.equal(mockDb._store.has(`accounts/${PARENT}`), false);
    assert.equal(mockDb._store.has(`users/${PARENT}/children/${CHILD_ID}`), false);
    assert.equal(mockDb._store.has(`users/${PARENT}/settings/global`), false);
  });

  it('supports Pause Device, +15 Bonus Min, Watch Requests, Playlists, Single-Device Revoke & Themes', async () => {
    // 1. Pause / Resume ("Dinner Time!")
    assert.equal((await httpRequest(server, 'POST', `/api/children/${CHILD_ID}/pause`, { token: childToken, body: { paused: true } })).status, 403);
    assert.equal((await httpRequest(server, 'POST', `/api/children/${CHILD_ID}/pause`, { token: FB_PARENT, body: { paused: true } })).status, 200);
    const pausedStatus = await httpRequest(server, 'GET', `/api/usage?childId=${CHILD_ID}`, { token: childToken });
    assert.equal(pausedStatus.status, 200);
    assert.equal(pausedStatus.body.locked, true);
    assert.equal(pausedStatus.body.reason, 'paused');
    assert.equal((await httpRequest(server, 'POST', `/api/children/${CHILD_ID}/pause`, { token: FB_PARENT, body: { paused: false } })).status, 200);

    // 1b. Global Pause / Resume ALL profiles
    assert.equal((await httpRequest(server, 'POST', '/api/children/pause-all', { token: childToken, body: { paused: true } })).status, 403);
    const pauseAllRes = await httpRequest(server, 'POST', '/api/children/pause-all', { token: FB_PARENT, body: { paused: true } });
    assert.equal(pauseAllRes.status, 200);
    assert.equal(pauseAllRes.body.paused, true);
    assert.equal(pauseAllRes.body.updatedCount, 1);
    assert.equal((await httpRequest(server, 'GET', '/api/settings', { token: childToken })).body.pausedAll, true);
    assert.equal((await httpRequest(server, 'GET', `/api/usage?childId=${CHILD_ID}`, { token: childToken })).body.reason, 'paused');
    const resumeAllRes = await httpRequest(server, 'POST', '/api/children/pause-all', { token: FB_PARENT, body: { paused: false } });
    assert.equal(resumeAllRes.status, 200);
    assert.equal((await httpRequest(server, 'GET', '/api/settings', { token: childToken })).body.pausedAll, false);
    assert.equal((await httpRequest(server, 'GET', `/api/usage?childId=${CHILD_ID}`, { token: childToken })).body.locked, false);

    // 2. +15 Bonus Minutes & Watch Request Flow
    const bonus = await httpRequest(server, 'POST', `/api/children/${CHILD_ID}/bonus`, { token: FB_PARENT, body: { minutes: 15, tzOffsetMins: 0 } });
    assert.equal(bonus.status, 200);
    assert.equal(bonus.body.bonusMins, 15);

    const reqMore = await httpRequest(server, 'POST', '/api/usage/request-more', { token: childToken, body: { childId: CHILD_ID, minutes: 15 } });
    assert.equal(reqMore.status, 201);
    const reqList = await httpRequest(server, 'GET', `/api/usage/requests?childId=${CHILD_ID}`, { token: FB_PARENT });
    assert.equal(reqList.status, 200);
    assert.equal(reqList.body.length, 1);

    const approve = await httpRequest(server, 'POST', `/api/usage/requests/${reqMore.body.id}/respond`, {
      token: FB_PARENT,
      body: { childId: CHILD_ID, action: 'approve', tzOffsetMins: 0 },
    });
    assert.equal(approve.status, 200);
    assert.equal(approve.body.bonusAdded, 15);

    // 3. Curated Playlists
    const pl = await httpRequest(server, 'POST', '/api/playlists', { token: FB_PARENT, body: { childId: CHILD_ID, name: 'Bedtime Stories' } });
    assert.equal(pl.status, 201);
    assert.equal((await httpRequest(server, 'POST', `/api/playlists/${pl.body.id}/videos`, { token: FB_PARENT, body: { childId: CHILD_ID, videoId: 'vid1' } })).status, 200);
    const pls = await httpRequest(server, 'GET', `/api/playlists?childId=${CHILD_ID}`, { token: childToken });
    assert.equal(pls.status, 200);
    assert.equal(pls.body[0].videoIds.includes('vid1'), true);
    assert.equal((await httpRequest(server, 'DELETE', `/api/playlists/${pl.body.id}?childId=${CHILD_ID}`, { token: FB_PARENT })).status, 200);

    // 4. Kid-friendly Avatar & Color Theme customization
    const theme = await httpRequest(server, 'POST', `/api/children/${CHILD_ID}/profile`, {
      token: childToken,
      body: { avatar: '🚀', accentColor: '#3B82F6' },
    });
    assert.equal(theme.status, 200);
    assert.equal(theme.body.updated.avatar, '🚀');
    assert.equal(theme.body.updated.accentColor, '#3B82F6');
    assert.equal((await httpRequest(server, 'POST', `/api/children/${CHILD_ID}/profile`, {
      token: childToken,
      body: { accentColor: 'not-hex' },
    })).status, 400);

    // 5. Device List & Single-Device Remote Revoke (leaves other devices working!)
    const { hashPassword } = require('../../src/utils/password');
    mockDb._store.set(`accounts/${PARENT}`, {
      email: PARENT,
      passwordHash: await hashPassword('pw-device-test'),
      tokenVersion: 0,
    });
    const d1 = await httpRequest(server, 'POST', '/api/login', { body: { email: PARENT, password: 'pw-device-test', deviceName: 'Living Room iPad' } });
    const d2 = await httpRequest(server, 'POST', '/api/login', { body: { email: PARENT, password: 'pw-device-test', deviceName: 'Kids Phone' } });
    assert.equal(d1.status, 200);
    assert.equal(d2.status, 200);

    const listDevs = await httpRequest(server, 'GET', '/api/devices', { token: FB_PARENT });
    assert.equal(listDevs.status, 200);
    assert.equal(listDevs.body.length, 2);

    assert.equal((await httpRequest(server, 'POST', `/api/devices/${d1.body.deviceId}/revoke`, { token: FB_PARENT })).status, 200);
    assert.equal((await httpRequest(server, 'GET', '/api/settings', { token: d1.body.token })).status, 401);
    assert.equal((await httpRequest(server, 'GET', '/api/settings', { token: d2.body.token })).status, 200);

    // 6. Parent Override unlock syncs paused/pausedAll state back to server
    assert.equal((await httpRequest(server, 'POST', '/api/children/pause-all', { token: FB_PARENT, body: { paused: true } })).status, 200);
    assert.equal((await httpRequest(server, 'POST', '/api/usage/override-unlock', {
      token: d2.body.token,
      body: { email: PARENT, password: 'wrong-password', childId: CHILD_ID },
    })).status, 401);
    assert.equal((await httpRequest(server, 'GET', `/api/usage?childId=${CHILD_ID}`, { token: d2.body.token })).body.locked, true);

    const ovChild = await httpRequest(server, 'POST', '/api/usage/override-unlock', {
      token: d2.body.token,
      body: { email: PARENT, password: 'pw-device-test', childId: CHILD_ID },
    });
    assert.equal(ovChild.status, 200);
    assert.equal(ovChild.body.resumedAll, true);
    assert.equal((await httpRequest(server, 'GET', '/api/settings', { token: d2.body.token })).body.pausedAll, false);
    assert.equal((await httpRequest(server, 'GET', `/api/usage?childId=${CHILD_ID}`, { token: d2.body.token })).body.locked, false);

    // 7. Consolidated /api/live-state ETag (304) + instant version bump & pub/sub event
    const liveStateSvc = require('../../src/services/liveState');
    const receivedEvents = [];
    const unsubscribe = liveStateSvc.subscribe(PARENT, (evt) => receivedEvents.push(evt));

    const firstLive = await httpRequest(server, 'GET', `/api/live-state?childId=${CHILD_ID}`, { token: d2.body.token });
    assert.equal(firstLive.status, 200);
    assert.ok(firstLive.headers.etag);
    const notMod = await httpRequest(server, 'GET', `/api/live-state?childId=${CHILD_ID}`, {
      token: d2.body.token,
      headers: { 'If-None-Match': firstLive.headers.etag },
    });
    assert.equal(notMod.status, 304);

    assert.equal((await httpRequest(server, 'POST', `/api/children/${CHILD_ID}/pause`, { token: FB_PARENT, body: { paused: true } })).status, 200);
    assert.equal(receivedEvents.some((e) => e.type === 'child_pause' && e.paused === true), true);

    const updatedLive = await httpRequest(server, 'GET', `/api/live-state?childId=${CHILD_ID}`, {
      token: d2.body.token,
      headers: { 'If-None-Match': firstLive.headers.etag },
    });
    assert.equal(updatedLive.status, 200);
    assert.equal(updatedLive.body.usage.locked, true);
    assert.equal(updatedLive.body.usage.reason, 'paused');
    assert.ok(updatedLive.body.version > firstLive.body.version);
    unsubscribe();
  });
});
