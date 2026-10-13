import assert from 'node:assert/strict';
import test from 'node:test';
import { POST } from '../src/app/api/transcribe+api';

test('old upload clients receive an upgrade message instead of sending malformed audio to Tencent', async () => {
  const response = POST();
  assert.equal(response.status, 410);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.match((await response.json()).error, /update/);
});
