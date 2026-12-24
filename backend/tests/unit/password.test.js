const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  hashPassword,
  verifyPassword,
  verifyLegacyPlaintext,
  parseStoredHash,
} = require('../../src/utils/password');

describe('Unit: password hashing utilities', () => {
  it('produces unique salted scrypt hashes for identical passwords', async () => {
    const h1 = await hashPassword('same-password-123');
    const h2 = await hashPassword('same-password-123');
    assert.notEqual(h1, h2);
    assert.ok(parseStoredHash(h1));
    assert.ok(parseStoredHash(h2));
    assert.equal(await verifyPassword('same-password-123', h1), true);
    assert.equal(await verifyPassword('same-password-123', h2), true);
  });

  it('rejects empty or non-string passwords when hashing', async () => {
    await assert.rejects(() => hashPassword(''));
    await assert.rejects(() => hashPassword(null));
    await assert.rejects(() => hashPassword(12345));
  });

  it('verifies legacy plaintext passwords in constant time and rejects mismatches', () => {
    assert.equal(verifyLegacyPlaintext('abc123', 'abc123'), true);
    assert.equal(verifyLegacyPlaintext('abc123', 'abc124'), false);
    assert.equal(verifyLegacyPlaintext('short', 'much-longer-value'), false);
    assert.equal(verifyLegacyPlaintext(null, 'abc'), false);
  });

  it('rejects non-canonical base64 and invalid scrypt parameter shapes', () => {
    assert.equal(parseStoredHash('scrypt$32768$8$1$not_valid$also_invalid'), null);
    assert.equal(parseStoredHash('argon2id$v=19$m=65536$abc$def'), null);
    assert.equal(parseStoredHash('scrypt$32768$0$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), null);
    assert.equal(parseStoredHash('scrypt$32768$8$5$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), null);
  });
});
