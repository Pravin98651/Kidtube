import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDuration,
  formatRelativeTime,
  isShortVideo,
  isChildLocked,
  isAllowedYoutubeEmbedUrl,
} from '../utils/videoHelpers.ts';

describe('Child App real videoHelpers.ts utilities', () => {
  it('formats durations cleanly', () => {
    assert.equal(formatDuration(0), '');
    assert.equal(formatDuration(undefined), '');
    assert.equal(formatDuration(45), '0:45');
    assert.equal(formatDuration(125), '2:05');
    assert.equal(formatDuration(3661), '1:01:01');
  });

  it('formats relative timestamps deterministically', () => {
    const now = Date.parse('2026-12-24T12:00:00Z');
    assert.equal(formatRelativeTime(undefined, now), 'Recent');
    assert.equal(formatRelativeTime('2026-12-24T11:45:00Z', now), '15m ago');
    assert.equal(formatRelativeTime('2026-12-24T09:00:00Z', now), '3h ago');
    assert.equal(formatRelativeTime('2026-12-22T12:00:00Z', now), '2d ago');
    assert.equal(formatRelativeTime('2026-12-10T12:00:00Z', now), '2w ago');
    assert.equal(formatRelativeTime('2026-09-24T12:00:00Z', now), '3mo ago');
    assert.equal(formatRelativeTime('2024-12-24T12:00:00Z', now), '2y ago');
  });

  it('classifies Shorts via isShort flag, duration <= 61s, or #shorts title', () => {
    assert.equal(isShortVideo({ isShort: true, duration: 180, title: 'Long' }), true);
    assert.equal(isShortVideo({ duration: 60, title: 'Quick clip' }), true);
    assert.equal(isShortVideo({ duration: 61, title: 'Edge clip' }), true);
    assert.equal(isShortVideo({ duration: 120, title: 'Fun #Shorts video' }), true);
    assert.equal(isShortVideo({ duration: 120, title: 'Normal Episode' }), false);
  });

  it('enforces daily screen-time limit (0 = unlimited) and bedtime lock', () => {
    assert.equal(isChildLocked(null, 100), false);
    assert.equal(isChildLocked({ dailyLimitMins: 0, bedtime: '' }, 500), false);
    assert.equal(isChildLocked({ dailyLimitMins: 60, bedtime: '' }, 59), false);
    assert.equal(isChildLocked({ dailyLimitMins: 60, bedtime: '' }, 60), true);

    const beforeBed = new Date('2026-12-24T19:59:00');
    const atBed = new Date('2026-12-24T20:00:00');
    assert.equal(isChildLocked({ dailyLimitMins: 0, bedtime: '20:00' }, 10, beforeBed), false);
    assert.equal(isChildLocked({ dailyLimitMins: 0, bedtime: '20:00' }, 10, atBed), true);
  });

  it('strictly allows only the active video embed and blocks Watch on YouTube / external redirects', () => {
    const vid = 'dQw4w9WgXcQ';
    assert.equal(isAllowedYoutubeEmbedUrl('about:blank', vid), true);
    assert.equal(isAllowedYoutubeEmbedUrl('https://lonelycpp.github.io/react-native-youtube-iframe/iframe_v2.html?data=x', vid), true);
    assert.equal(isAllowedYoutubeEmbedUrl(`https://www.youtube.com/embed/${vid}?autoplay=1`, vid), true);
    assert.equal(isAllowedYoutubeEmbedUrl(`https://www.youtube-nocookie.com/embed/${vid}`, vid), true);

    // Blocked redirects
    assert.equal(isAllowedYoutubeEmbedUrl(`https://www.youtube.com/watch?v=${vid}`, vid), false);
    assert.equal(isAllowedYoutubeEmbedUrl('https://www.youtube.com/watch?v=OTHER_VIDEO', vid), false);
    assert.equal(isAllowedYoutubeEmbedUrl('https://youtu.be/OTHER_VIDEO', vid), false);
    assert.equal(isAllowedYoutubeEmbedUrl('https://www.youtube.com/embed/OTHER_VIDEO', vid), false);
    assert.equal(isAllowedYoutubeEmbedUrl('vnd.youtube://OTHER_VIDEO', vid), false);
    assert.equal(isAllowedYoutubeEmbedUrl('intent://www.youtube.com/watch?v=x', vid), false);
    assert.equal(isAllowedYoutubeEmbedUrl('https://evil.example.com/', vid), false);
    assert.equal(isAllowedYoutubeEmbedUrl('', vid), false);
  });
});
