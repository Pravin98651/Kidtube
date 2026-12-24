import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../src/lib/api.ts';

function createMockStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

describe('Parent Dashboard real api.ts client', () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as any).window;
  const originalStorage = (globalThis as any).localStorage;
  let storage: ReturnType<typeof createMockStorage>;
  let capturedCalls: Array<{ url: string; options: RequestInit }>;

  beforeEach(() => {
    storage = createMockStorage();
    storage.setItem('kidtube_token', 'fb-test-token');
    storage.setItem('kidtube_userId', 'parent@example.com');
    capturedCalls = [];
    (globalThis as any).localStorage = storage;
    (globalThis as any).window = { location: { href: '/' } };
    globalThis.fetch = (async (url: string, options: RequestInit = {}) => {
      capturedCalls.push({ url: String(url), options });
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      } as Response;
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    (globalThis as any).window = originalWindow;
    (globalThis as any).localStorage = originalStorage;
  });

  it('attaches Bearer token and JSON Content-Type header to requests', async () => {
    await api.settings.get();
    assert.equal(capturedCalls.length, 1);
    assert.ok(capturedCalls[0].url.endsWith('/api/settings'));
    const headers = capturedCalls[0].options.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer fb-test-token');
    assert.equal(headers['Content-Type'], 'application/json');
  });

  it('builds exact endpoint paths and payloads matching backend contracts', async () => {
    await api.children.create('Alice');
    await api.children.updateSettings('child-1', { dailyLimitMins: 45, bedtime: '20:30' });
    await api.channels.search('Blippi & Friends');
    await api.channels.add('UC_123', 'child-1');
    await api.videos.list('child-1', true, 'UC_123');
    await api.videos.hide('child-1', 'vid_1');
    await api.history.list('child-1');

    assert.ok(capturedCalls[0].url.endsWith('/api/children'));
    assert.deepEqual(JSON.parse(capturedCalls[0].options.body as string), { name: 'Alice' });

    assert.ok(capturedCalls[1].url.endsWith('/api/children/child-1/settings'));
    assert.deepEqual(JSON.parse(capturedCalls[1].options.body as string), { dailyLimitMins: 45, bedtime: '20:30' });

    assert.ok(capturedCalls[2].url.endsWith('/api/channels/search?q=Blippi%20%26%20Friends'));
    assert.deepEqual(JSON.parse(capturedCalls[3].options.body as string), { query: 'UC_123', childId: 'child-1' });
    assert.ok(capturedCalls[4].url.endsWith('/api/videos?childId=child-1&includeHidden=true&channelId=UC_123'));
    assert.deepEqual(JSON.parse(capturedCalls[5].options.body as string), { childId: 'child-1', videoId: 'vid_1' });
    assert.ok(capturedCalls[6].url.endsWith('/api/history?childId=child-1'));
  });

  it('clears storage and redirects to /login on 401 responses', async () => {
    globalThis.fetch = (async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: 'Unauthorized' }),
    })) as typeof fetch;

    await assert.rejects(() => api.children.list(), /Session expired/);
    assert.equal(storage.getItem('kidtube_token'), null);
    assert.equal(storage.getItem('kidtube_userId'), null);
    assert.equal((globalThis as any).window.location.href, '/login');
  });

  it('propagates backend error messages on 400, 403, 404, 429, and 500 responses', async () => {
    for (const [status, errorMsg] of [
      [400, 'Validation failed.'],
      [403, 'Forbidden'],
      [404, 'Not found'],
      [429, 'Too many requests'],
      [500, 'Server error'],
    ] as const) {
      globalThis.fetch = (async () => ({
        ok: false,
        status,
        json: async () => ({ error: errorMsg }),
      })) as typeof fetch;

      await assert.rejects(() => api.settings.get(), new RegExp(errorMsg));
    }
  });
});
