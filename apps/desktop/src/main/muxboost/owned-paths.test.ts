import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { atomicJson, readJson } from './owned-paths.js';

for (const persistentlyLocked of [false, true]) {
  test(persistentlyLocked ? 'a locked connector config keeps its prior data and removes its temp file'
    : 'connector verification survives a transient Windows rename sharing violation', async t => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'mux-owned-write-'));
    const name = 'plugin-config.json';
    const destination = join(dir, name);
    const prior = { verified: {} };
    const verified = { verified: { gmail: { account: 'example@example.test' } } };
    await atomicJson(dir, name, prior);
    const rename = fs.rename.bind(fs);
    let attempts = 0;
    const mock = t.mock.method(fs, 'rename', async (from: string, to: string) => {
      if (to === destination) {
        attempts++;
        assert.deepEqual(await readJson(dir, name), prior);
        if (persistentlyLocked || attempts <= 2) {
          throw Object.assign(new Error('temporarily locked'), { code: 'EPERM' });
        }
      }
      return rename(from, to);
    });
    syncBuiltinESMExports();
    try {
      const write = atomicJson(dir, name, verified);
      if (persistentlyLocked) {
        await assert.rejects(write, { code: 'EPERM' });
        assert.equal(attempts, 6);
        assert.deepEqual(await readJson(dir, name), prior);
      } else {
        await write;
        assert.equal(attempts, 3);
        assert.deepEqual(await readJson(dir, name), verified);
      }
      assert.deepEqual(await fs.readdir(dir), [name]);
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
}
