import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHttp, CODES } from '../core/errors.mjs';

// bl-1397: a refusal keeps the HTTP status (found 2026-11-27, site-info trailing-slash GET came back ACCESS_DENIED, status null).
test('ACCESS_DENIED keeps the HTTP status: 403 and a 401 on a live credential', () => {
  const a = fromHttp(403, { message: 'Forbidden' });
  assert.equal(a.code, CODES.ACCESS_DENIED); assert.equal(a.status, 403);
  const b = fromHttp(401, { message: 'Unauthorized', _credentialAlive: true });
  assert.equal(b.code, CODES.ACCESS_DENIED); assert.equal(b.status, 401);
});
test('TOKEN_EXPIRED keeps 401 too (control)', () => {
  const c = fromHttp(401, { message: 'Unauthorized' });
  assert.equal(c.code, CODES.TOKEN_EXPIRED); assert.equal(c.status, 401);
});
