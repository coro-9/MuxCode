import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { runUpdateNativeProcess } from './update-native-process.js';

const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR };
const child = (mode: string) => [resolve('scripts/windows/fixtures/update-native-child.cjs'), mode];
test('native wait leaves MAIN event-loop work runnable', async () => {
  let heartbeat = false;
  const timer = setTimeout(() => { heartbeat = true; }, 20);
  try {
    const output = await runUpdateNativeProcess(process.execPath,
      child('heartbeat'), { env, timeout: 5000, maxBuffer: 1024 });
    assert.equal(output.toString(), 'completed'); assert.equal(heartbeat, true);
  } finally { clearTimeout(timer); }
});
test('native process failures are bounded and do not disclose stderr', async () => {
  await assert.rejects(runUpdateNativeProcess(process.execPath,
    child('redacted'),
    { env, timeout: 5000, maxBuffer: 1024 }), /^Error: update-native-process-refused$/);
  await assert.rejects(runUpdateNativeProcess(process.execPath,
    child('timeout'), { env, timeout: 80, maxBuffer: 1024 }), /^Error: update-native-process-refused$/);
  await assert.rejects(runUpdateNativeProcess(process.execPath,
    child('overflow'), { env, timeout: 5000, maxBuffer: 32 }), /^Error: update-native-process-refused$/);
});
test('native stdin is data and inherited shell execution is unavailable', async () => {
  const input = 'literal $() ` & " \\ bytes';
  const output = await runUpdateNativeProcess(process.execPath,
    child('stdin'), { input, env, timeout: 5000, maxBuffer: 1024 });
  assert.equal(output.toString(), input);
});

test('failure reports only allowlisted fixed codes and numeric exit status', async () => {
  let reported: unknown;
  await assert.rejects(runUpdateNativeProcess(process.execPath,
    child('recognized'),
    { env, timeout: 5000, maxBuffer: 1024, refusalCodes: ['set-acl-access-denied'], reportRefusal: value => { reported = value; } }),
    /^Error: update-native-process-refused$/);
  assert.deepEqual(reported, { exitCode: 7, code: 'set-acl-access-denied' });
  assert.ok(!JSON.stringify(reported).includes('synthetic-private-detail'));
});

test('unlisted or ambiguous markers cannot become diagnostic codes', async () => {
  for (const mode of ['unknown', 'ambiguous']) {
    let reported: unknown;
    await assert.rejects(runUpdateNativeProcess(process.execPath, child(mode),
      { env, timeout: 5000, maxBuffer: 1024, refusalCodes: ['set-acl-access-denied'], reportRefusal: value => { reported = value; } }));
    assert.deepEqual(reported, { exitCode: 2 });
  }
});

test('diagnostic callback failure cannot change rejection or successful execution', async () => {
  await assert.rejects(runUpdateNativeProcess(process.execPath, child('failure'),
    { env, timeout: 5000, maxBuffer: 1024, reportRefusal() { throw Error('diagnostic callback'); } }), /^Error: update-native-process-refused$/);
  let called = false;
  const result = await runUpdateNativeProcess(process.execPath, child('success'),
    { env, timeout: 5000, maxBuffer: 1024, reportRefusal() { called = true; } });
  assert.equal(result.toString(), 'ok'); assert.equal(called, false);
});
