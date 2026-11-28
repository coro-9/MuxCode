import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWindowsUpdateOs } from './windows-update-native.js';

test('fresh asynchronous Windows batch preserves the individual ACL observations', { skip: process.platform !== 'win32' }, async () => {
  const os = createWindowsUpdateOs('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  const requests = ['C:\\', 'C:\\ProgramData', 'C:\\Windows', 'C:\\Windows\\System32'].map(file => ({ file, signature: false, parent: false }));
  const expected = requests.map(r => os.inspect(r.file, r.signature, r.parent));
  let heartbeats = 0;
  const timer = setInterval(() => { heartbeats++; }, 10);
  try {
    assert.deepEqual(await os.inspectManyAsync!(requests), expected);
    assert.ok(heartbeats > 0, 'Windows inspection must yield the event loop');
  } finally { clearInterval(timer); }
  assert.deepEqual(os.inspectMany!(requests), expected);
});
test('batch rejects empty or excessive requests before subprocess work', async () => {
  const os = createWindowsUpdateOs('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  await assert.rejects(os.inspectManyAsync!([]), /inspection-batch/);
  const request = { file: 'C:\\', signature: false, parent: false };
  await assert.rejects(os.inspectManyAsync!(Array(65).fill(request)), /inspection-batch/);
});

test('Windows inspection does not create directories at a missing inspected path', { skip: process.platform !== 'win32' }, async () => {
  const os = createWindowsUpdateOs('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  const fixture = mkdtempSync(join(tmpdir(), 'mux-inspection-'));
  const absent = join(fixture, 'authority', 'bin');
  const request = { file: join(absent, 'UpdateAuthorityHost.exe'), signature: false, parent: false };
  try {
    await assert.rejects(os.inspectManyAsync!([request]));
    assert.equal(existsSync(absent), false, 'PowerShell scratch must stay outside the inspected path');
    assert.throws(() => os.inspect(request.file, false, false));
    assert.equal(existsSync(absent), false);
    assert.throws(() => os.inspectMany!([request]));
    assert.equal(existsSync(absent), false);
  } finally {
    // Preserve unexpected output as regression evidence.
    if (!existsSync(absent)) rmdirSync(fixture);
  }
});
