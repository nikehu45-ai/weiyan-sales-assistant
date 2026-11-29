import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

test('encrypted live snapshots see both directions without touching source files or accepting corrupt commits', {
  skip: process.platform !== 'darwin' || !existsSync('server/native/libsqlite3.dylib')
}, () => {
  const result = spawnSync('/usr/bin/python3', ['tests/readonly-snapshot.py'], {
    encoding: 'utf8', env: { ...process.env,
      SQLCIPHER_LIBRARY: resolve('server/native/libsqlite3.dylib') }
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
