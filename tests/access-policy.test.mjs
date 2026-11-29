import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { createAccessPolicy } = createRequire(import.meta.url)('../electron/access-policy.cjs');

test('denied permission stops queued reads and subsequent polls until explicit reconnect', async () => {
  let pauses = 0, reads = 0;
  const gate = createAccessPolicy(() => { pauses++; });
  let queue = Promise.resolve();
  function submit() {
    const job = queue.then(() => {
      gate.assertReadable(); reads++;
      throw Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
    }).catch(error => { throw gate.pause(error); });
    queue = job.catch(() => {});
    return job;
  }
  const results = await Promise.allSettled(Array.from({ length: 16 }, submit));
  assert.equal(reads, 1); assert.equal(pauses, 1);
  assert.ok(results.every(r => r.status === 'rejected' && r.reason.code === 'WECHAT_PERMISSION_REQUIRED'));
  assert.throws(() => gate.assertReadable(), { code: 'WECHAT_PERMISSION_REQUIRED' });
  gate.resume(); gate.assertReadable();
});

test('reader timeout pauses polling; EINTR leaves bounded transient recovery available', () => {
  const gate = createAccessPolicy();
  const transient = Object.assign(new Error('Interrupted system call'), { code: 'EINTR' });
  assert.equal(gate.pause(transient), transient); gate.assertReadable();
  gate.pause({ code: 'WECHAT_READ_TIMEOUT' });
  assert.throws(() => gate.assertReadable(), { code: 'WECHAT_PERMISSION_REQUIRED' });
});
