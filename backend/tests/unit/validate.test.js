const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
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
} = require('../../src/middleware/validate');

describe('Unit: strict validation primitives', () => {
  it('validates safe resource IDs', () => {
    assert.equal(isValidId('child-1'), true);
    assert.equal(isValidId('UC5PYHgAzJ1wLEidB58SK6Xw'), true);
    assert.equal(isValidId('dQw4w9WgXcQ'), true);
    assert.equal(isValidId('../secret'), false);
    assert.equal(isValidId('foo/bar'), false);
    assert.equal(isValidId('has space'), false);
    assert.equal(isValidId('a'.repeat(65)), false);
  });

  it('strictString trims and enforces min/max bounds', () => {
    const rule = strictString({ required: true, min: 2, max: 5 });
    assert.equal(rule('  hi  ', 'name').value, 'hi');
    assert.ok(rule('a', 'name').error);
    assert.ok(rule('abcdef', 'name').error);
    assert.ok(rule(123, 'name').error);
  });

  it('strictEmail normalizes valid emails and rejects invalid formats', () => {
    const rule = strictEmail();
    assert.equal(rule('  Parent@Example.COM ', 'email').value, 'parent@example.com');
    assert.ok(rule('bad-email', 'email').error);
    assert.ok(rule(`${'a'.repeat(250)}@b.com`, 'email').error);
  });

  it('strictBoolean rejects coerced strings and numbers', () => {
    const rule = strictBoolean();
    assert.equal(rule(true, 'flag').value, true);
    assert.equal(rule(false, 'flag').value, false);
    assert.ok(rule('false', 'flag').error);
    assert.ok(rule(1, 'flag').error);
  });

  it('strictInt and strictQueryInt enforce integer types and bounds', () => {
    const bodyInt = strictInt({ min: 0, max: 1440 });
    assert.equal(bodyInt(0, 'limit').value, 0);
    assert.ok(bodyInt('0', 'limit').error);
    assert.ok(bodyInt(1.5, 'limit').error);
    assert.ok(bodyInt(1441, 'limit').error);

    const queryInt = strictQueryInt({ min: 1, max: 100 });
    assert.equal(queryInt('20', 'limit').value, 20);
    assert.ok(queryInt('0', 'limit').error);
    assert.ok(queryInt('101', 'limit').error);
    assert.ok(queryInt('20.5', 'limit').error);
  });

  it('strictEnum, strictTimeHHMM, strictId, and strictHttpUrl validate cleanly', () => {
    assert.equal(strictEnum(['true', 'false'])('false', 'includeHidden').value, 'false');
    assert.ok(strictEnum(['true', 'false'])('yes', 'includeHidden').error);

    assert.equal(strictTimeHHMM()('', 'bedtime').value, '');
    assert.equal(strictTimeHHMM()('20:30', 'bedtime').value, '20:30');
    assert.ok(strictTimeHHMM()('24:00', 'bedtime').error);

    assert.equal(strictId()('UC_123-abc', 'id').value, 'UC_123-abc');
    assert.ok(strictId()('bad/id', 'id').error);

    assert.equal(strictHttpUrl()('https://img.youtube.com/a.jpg', 'thumb').value, 'https://img.youtube.com/a.jpg');
    assert.ok(strictHttpUrl()('javascript:alert(1)', 'thumb').error);
  });
});
