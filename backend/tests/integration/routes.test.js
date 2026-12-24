const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { setupMockBackend, httpRequest } = require('../helpers/mockEnv');

process.env.JWT_SECRET = 'int-test-jwt-secret-key-2026-very-strong-48chars!';
process.env.SYNC_SECRET = 'int-test-sync-secret-key-2026-very-strong-48chars!';

const { mockDb, firebaseTokens, createApp } = setupMockBackend();
const { invalidateChildFeedCache } = require('../../src/routes/videos');

describe('Integration: channels, videos, history, children & sync flows', () => {
  let server;
  const PARENT = 'int-parent@example.com';
  const FB_TOKEN = 'fb-int-parent';
  const CHILD_ID = 'child-int-1';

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
    invalidateChildFeedCache(PARENT, CHILD_ID);
    firebaseTokens.set(FB_TOKEN, { decoded: { email: PARENT } });
    mockDb._store.set(`users/${PARENT}/children/${CHILD_ID}`, {
      id: CHILD_ID,
      name: 'Maya',
      stars: 0,
      dailyLimitMins: 60,
      bedtime: '',
      hiddenVideos: [],
      history: [],
      createdAt: '2026-01-01T00:00:00Z',
    });
  });

  it('adds a channel, paginates newest-first feed, hides/unhides videos, and invalidates cache', async () => {
    // Empty feed initially
    const empty = await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}&offset=0&limit=10`, { token: FB_TOKEN });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body, { videos: [], hasMore: false, nextCursor: null, total: 0 });

    // Approve channel -> indexes 3 videos & invalidates cache
    const add = await httpRequest(server, 'POST', '/api/channels', {
      token: FB_TOKEN,
      body: { query: 'UC_MOCK_CH1', childId: CHILD_ID },
    });
    assert.equal(add.status, 200);
    assert.equal(add.body.videosApproved, 3);

    // Search channels
    const search = await httpRequest(server, 'GET', '/api/channels/search?q=Blippi', { token: FB_TOKEN });
    assert.equal(search.status, 200);
    assert.equal(search.body.length, 1);

    // Paginate feed (limit=2 -> hasMore true)
    const p1 = await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}&offset=0&limit=2`, { token: FB_TOKEN });
    assert.equal(p1.status, 200);
    assert.equal(p1.body.videos.length, 2);
    assert.equal(p1.body.hasMore, true);
    assert.equal(p1.body.total, 3);

    // Hide a video -> disappears from default feed, visible with includeHidden=true
    assert.equal((await httpRequest(server, 'POST', '/api/videos/hide', { token: FB_TOKEN, body: { childId: CHILD_ID, videoId: 'vid_1' } })).status, 200);
    const afterHide = await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}`, { token: FB_TOKEN });
    assert.equal(afterHide.status, 200);
    assert.equal(afterHide.body.some((v) => v.videoId === 'vid_1'), false);

    const withHidden = await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}&includeHidden=true`, { token: FB_TOKEN });
    assert.equal(withHidden.body.some((v) => v.videoId === 'vid_1' && v.isHidden === true), true);

    // Unhide restores video
    assert.equal((await httpRequest(server, 'POST', '/api/videos/unhide', { token: FB_TOKEN, body: { childId: CHILD_ID, videoId: 'vid_1' } })).status, 200);
    const afterUnhide = await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}`, { token: FB_TOKEN });
    assert.equal(afterUnhide.body.some((v) => v.videoId === 'vid_1'), true);

    // Delete channel clears subscription & cache
    assert.equal((await httpRequest(server, 'DELETE', `/api/channels/UC_MOCK_CH1?childId=${CHILD_ID}`, { token: FB_TOKEN })).status, 200);
    const afterDel = await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}`, { token: FB_TOKEN });
    assert.equal(afterDel.body.length, 0);
  });

  it('rejects channelId filter when child is not subscribed (403)', async () => {
    const res = await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}&channelId=UC_UNSUBSCRIBED`, {
      token: FB_TOKEN,
    });
    assert.equal(res.status, 403);
  });

  it('deduplicates watch history and enforces 50-entry retention cap', async () => {
    for (let i = 1; i <= 55; i++) {
      const res = await httpRequest(server, 'POST', '/api/history', {
        token: FB_TOKEN,
        body: { childId: CHILD_ID, videoId: `v${i}`, title: `Video ${i}` },
      });
      assert.equal(res.status, 200);
    }
    // Re-watch v10 -> moves to top without duplicating
    await httpRequest(server, 'POST', '/api/history', {
      token: FB_TOKEN,
      body: { childId: CHILD_ID, videoId: 'v10', title: 'Video 10 Again' },
    });

    const hist = await httpRequest(server, 'GET', `/api/history?childId=${CHILD_ID}`, { token: FB_TOKEN });
    assert.equal(hist.status, 200);
    assert.equal(hist.body.length, 50);
    assert.equal(hist.body[0].videoId, 'v10');
    assert.equal(hist.body.filter((h) => h.videoId === 'v10').length, 1);
  });

  it('cascades subscription deletion when a child profile is deleted', async () => {
    mockDb._store.set(`users/${PARENT}/children/${CHILD_ID}/subscriptions/UC_MOCK_CH1`, {
      channelId: 'UC_MOCK_CH1',
      channelTitle: 'Mock',
      addedAt: '2026-01-01T00:00:00Z',
    });
    const del = await httpRequest(server, 'DELETE', `/api/children/${CHILD_ID}`, { token: FB_TOKEN });
    assert.equal(del.status, 200);
    assert.equal(mockDb._store.has(`users/${PARENT}/children/${CHILD_ID}`), false);
    assert.equal(mockDb._store.has(`users/${PARENT}/children/${CHILD_ID}/subscriptions/UC_MOCK_CH1`), false);
  });

  it('searches videos, allows a single video by URL without channel subscription, and removes it', async () => {
    const search = await httpRequest(server, 'GET', '/api/videos/search?q=science', { token: FB_TOKEN });
    assert.equal(search.status, 200);
    assert.equal(search.body.length, 1);
    assert.equal(search.body[0].videoId, 'dQw4w9WgXcQ');

    // Invalid URL rejected with 400
    assert.equal((await httpRequest(server, 'POST', '/api/videos/allow', {
      token: FB_TOKEN,
      body: { childId: CHILD_ID, query: 'not-a-youtube-url' },
    })).status, 400);

    // Allow a single video via youtu.be link
    const allow = await httpRequest(server, 'POST', '/api/videos/allow', {
      token: FB_TOKEN,
      body: { childId: CHILD_ID, query: 'https://youtu.be/dQw4w9WgXcQ' },
    });
    assert.equal(allow.status, 200);
    assert.equal(allow.body.video.videoId, 'dQw4w9WgXcQ');

    // Appears in allowed list
    const list = await httpRequest(server, 'GET', `/api/videos/allowed?childId=${CHILD_ID}`, { token: FB_TOKEN });
    assert.equal(list.status, 200);
    assert.equal(list.body.length, 1);

    // Appears in child feed even with ZERO channel subscriptions!
    const feed = await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}`, { token: FB_TOKEN });
    assert.equal(feed.status, 200);
    assert.equal(feed.body.some((v) => v.videoId === 'dQw4w9WgXcQ' && v.isIndividuallyAllowed === true), true);

    // Removing single video clears it from child feed immediately
    const del = await httpRequest(server, 'DELETE', `/api/videos/allow/dQw4w9WgXcQ?childId=${CHILD_ID}`, { token: FB_TOKEN });
    assert.equal(del.status, 200);
    const feedAfter = await httpRequest(server, 'GET', `/api/videos?childId=${CHILD_ID}`, { token: FB_TOKEN });
    assert.equal(feedAfter.body.some((v) => v.videoId === 'dQw4w9WgXcQ'), false);
  });

  it('syncs unseen videos via POST /api/sync and preserves Shorts (isShort)', async () => {
    mockDb._store.set('channels/UC_MOCK_CH1', { channelId: 'UC_MOCK_CH1', channelTitle: 'Mock Channel' });
    const res = await httpRequest(server, 'POST', '/api/sync', { token: process.env.SYNC_SECRET });
    assert.equal(res.status, 200);
    assert.equal(res.body.newVideosAdded, 3);
    assert.equal(mockDb._store.get('videos/vid_short').isShort, true);
    assert.equal(mockDb._store.get('videos/vid_1').isShort, false);
  });
});
