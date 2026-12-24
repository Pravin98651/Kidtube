const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { setupMockBackend, httpRequest } = require('../helpers/mockEnv');
const { resetRateLimiters } = require('../../src/middleware/rateLimit');

process.env.JWT_SECRET = 'ctr-test-jwt-secret-key-2026-very-strong-48chars!';
process.env.SYNC_SECRET = 'ctr-test-sync-secret-key-2026-very-strong-48chars!';

const { mockDb, firebaseTokens, createApp } = setupMockBackend();

describe('Contract: frontend & child-app payloads against real Express routes', () => {
  let server;
  const PARENT = 'contract@example.com';
  const FB_TOKEN = 'fb-contract-parent';
  const CHILD_ID = 'child-ctr-1';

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
    resetRateLimiters();
    firebaseTokens.set(FB_TOKEN, { decoded: { email: PARENT } });
    mockDb._store.set(`accounts/${PARENT}`, { email: PARENT, password: 'legacy-pw', tokenVersion: 0 });
    mockDb._store.set(`users/${PARENT}/children/${CHILD_ID}`, {
      id: CHILD_ID, name: 'Leo', stars: 0, dailyLimitMins: 60, bedtime: '', hiddenVideos: [], history: [], createdAt: '2026-01-01T00:00:00Z',
    });
  });

  it('verifies Parent Dashboard api.ts payloads succeed against strict backend validation', async () => {
    assert.equal((await httpRequest(server, 'GET', '/api/settings', { token: FB_TOKEN })).status, 200);
    assert.equal((await httpRequest(server, 'POST', '/api/settings', { token: FB_TOKEN, body: { disableShorts: false, educationalTollbooth: true } })).status, 200);
    assert.equal((await httpRequest(server, 'POST', '/api/children', { token: FB_TOKEN, body: { name: 'Mia' } })).status, 201);
    assert.equal((await httpRequest(server, 'POST', `/api/children/${CHILD_ID}/settings`, { token: FB_TOKEN, body: { dailyLimitMins: 45, bedtime: '20:30' } })).status, 200);
    assert.equal((await httpRequest(server, 'POST', '/api/channels', { token: FB_TOKEN, body: { query: 'UC_MOCK_CH1', childId: CHILD_ID } })).status, 200);
    assert.equal((await httpRequest(server, 'GET', '/api/channels/search?q=Blippi', { token: FB_TOKEN })).status, 200);
    assert.equal((await httpRequest(server, 'GET', `/api/channels?childId=${CHILD_ID}`, { token: FB_TOKEN })).status, 200);
    assert.equal((await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}&includeHidden=true&channelId=UC_MOCK_CH1`, { token: FB_TOKEN })).status, 200);
    assert.equal((await httpRequest(server, 'POST', '/api/videos/hide', { token: FB_TOKEN, body: { childId: CHILD_ID, videoId: 'vid_1' } })).status, 200);
    assert.equal((await httpRequest(server, 'POST', '/api/videos/unhide', { token: FB_TOKEN, body: { childId: CHILD_ID, videoId: 'vid_1' } })).status, 200);
    assert.equal((await httpRequest(server, 'GET', `/api/history?childId=${CHILD_ID}`, { token: FB_TOKEN })).status, 200);
    assert.equal((await httpRequest(server, 'POST', '/api/device-password', { token: FB_TOKEN, body: { password: 'new-password-123' } })).status, 200);
  });

  it('verifies Child App useApi.ts payloads succeed and receive expected shapes', async () => {
    const login = await httpRequest(server, 'POST', '/api/login', {
      body: { email: PARENT, password: 'legacy-pw' },
    });
    assert.equal(login.status, 200);
    const childToken = login.body.token;
    assert.equal(typeof childToken, 'string');
    assert.equal(login.body.userId, PARENT);

    const settings = await httpRequest(server, 'GET', '/api/settings', { token: childToken });
    assert.equal(settings.status, 200);
    assert.equal(typeof settings.body.disableShorts, 'boolean');
    assert.equal(typeof settings.body.educationalTollbooth, 'boolean');

    const children = await httpRequest(server, 'GET', '/api/children', { token: childToken });
    assert.equal(children.status, 200);
    assert.ok(Array.isArray(children.body));

    const page = await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}&offset=0&limit=20`, { token: childToken });
    assert.equal(page.status, 200);
    assert.ok(Array.isArray(page.body.videos));
    assert.equal(typeof page.body.hasMore, 'boolean');
    assert.equal(typeof page.body.total, 'number');

    const loadMore = await httpRequest(server, 'POST', '/api/videos/load-more', { token: childToken, body: { childId: CHILD_ID } });
    assert.equal(loadMore.status, 200);
    assert.equal(typeof loadMore.body.added, 'number');
    assert.equal(typeof loadMore.body.hasMoreOlder, 'boolean');

    assert.equal((await httpRequest(server, 'POST', '/api/history', {
      token: childToken,
      body: {
        childId: CHILD_ID,
        videoId: 'vid_1',
        title: 'Safe Video',
        channelTitle: 'Safe Channel',
        thumbnail: 'https://img.youtube.com/vi/vid_1/mqdefault.jpg',
      },
    })).status, 200);

    assert.equal((await httpRequest(server, 'POST', '/api/videos/stars', {
      token: childToken,
      body: { childId: CHILD_ID, starsToAdd: 10 },
    })).status, 200);
  });

  it('verifies structured error responses for 400, 401, 403, 404, and 413', async () => {
    const r400 = await httpRequest(server, 'POST', '/api/settings', { token: FB_TOKEN, body: { disableShorts: 'no' } });
    assert.equal(r400.status, 400);
    assert.equal(typeof r400.body.error, 'string');
    assert.ok(Array.isArray(r400.body.details));

    const r401 = await httpRequest(server, 'GET', '/api/settings');
    assert.equal(r401.status, 401);
    assert.equal(typeof r401.body.error, 'string');

    const login = await httpRequest(server, 'POST', '/api/login', { body: { email: PARENT, password: 'legacy-pw' } });
    const r403 = await httpRequest(server, 'POST', '/api/settings', { token: login.body.token, body: { disableShorts: false } });
    assert.equal(r403.status, 403);
    assert.equal(typeof r403.body.error, 'string');

    const r404 = await httpRequest(server, 'GET', '/api/history?childId=missing-child', { token: FB_TOKEN });
    assert.equal(r404.status, 404);
    assert.equal(typeof r404.body.error, 'string');

    const r413 = await httpRequest(server, 'POST', '/api/settings', {
      token: FB_TOKEN,
      rawBody: JSON.stringify({ pad: 'x'.repeat(1024 * 1024 + 100) }),
    });
    assert.equal(r413.status, 413);
    assert.equal(typeof r413.body.error, 'string');
  });
});
