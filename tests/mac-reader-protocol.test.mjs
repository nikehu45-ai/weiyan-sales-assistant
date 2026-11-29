import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

test('Mac reader keeps one process alive across independent requests', {
  skip: !existsSync('/usr/bin/python3')
}, () => {
  const script = resolve('server/native/mac_reader.py');
  const result = spawnSync('/usr/bin/python3', [script], {
    input: '{"action":"invalid-one","requestId":"first"}\n{"action":"invalid-two","requestId":"second"}\n', encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: resolve('server/native/vendor') }
  });
  assert.equal(result.status, 0);
  const events = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.length, 2);
  assert.deepEqual(events.map(event => event.requestId), ['first', 'second']);
  assert.deepEqual(events.map(event => event.type), ['error', 'error']);
});
