import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWindowsDistributables, WINDOWS_MAKER_ORDER } from './forge-make-order.mjs';
import { loadMakeTargets } from './forge-config.mjs';
const options = { dir: 'synthetic-app', outDir: 'synthetic-output', platform: 'win32', arch: 'x64', interactive: false };
const targets = WINDOWS_MAKER_ORDER.map(name => ({ name, config: { marker: name } }));
test('causal parallel control exposes unbranded helper; ordered wrapper reads only settled bytes', async () => {
  async function scenario(ordered) {
    let helper = 'vendor', release;
    const barrier = new Promise(resolve => { release = resolve; }), events = [];
    const make = async ({ overrideTargets: [target] }) => {
      if (target.name === WINDOWS_MAKER_ORDER[0]) {
        events.push('squirrel-start'); await barrier; helper = 'final-brand'; events.push('squirrel-end');
      } else events.push('zip:' + helper);
      return [{ maker: target.name }];
    };
    const pending = ordered ? makeWindowsDistributables(make, options, targets) : Promise.all(targets.map(target => make({ overrideTargets: [target] })));
    await Promise.resolve(); release(); await pending; return events;
  }
  assert.deepEqual(await scenario(false), ['squirrel-start', 'zip:vendor', 'squirrel-end']);
  assert.deepEqual(await scenario(true), ['squirrel-start', 'squirrel-end', 'zip:final-brand']);
});
test('configured order may vary but effective target config and common options are preserved', async () => {
  const selected = loadMakeTargets(), before = JSON.stringify(selected), calls = [];
  const actual = await makeWindowsDistributables(async call => { calls.push(call); return [{ kind: call.overrideTargets[0].name }]; }, options, [...selected].reverse());
  assert.deepEqual(calls.map(call => call.overrideTargets[0].name), WINDOWS_MAKER_ORDER);
  assert.equal(JSON.stringify(selected), before);
  assert.equal(actual.length, 2);
  for (const call of calls) {
    assert.equal(call.skipPackage, true); assert.equal(call.overrideTargets.length, 1);
    assert.equal(call.overrideTargets[0], selected.find(target => target.name === call.overrideTargets[0].name));
    for (const [key, value] of Object.entries(options)) assert.equal(call[key], value);
  }
});
test('failed Squirrel cannot start ZIP and its original rejection is retained', async () => {
  const error = new Error('synthetic Squirrel failure'), calls = [];
  await assert.rejects(makeWindowsDistributables(async call => { calls.push(call); throw error; }, options, targets), value => value === error);
  assert.equal(calls.length, 1); assert.equal(calls[0].overrideTargets[0].name, WINDOWS_MAKER_ORDER[0]);
});
test('missing, duplicate, extra or unsupported makers and target platform reject before effects', async () => {
  let calls = 0; const make = async () => { calls++; return []; };
  for (const bad of [[], targets.slice(0, 1), [targets[0], targets[0]], [...targets, { name: 'other' }], [targets[0], { name: 'other' }]]) await assert.rejects(makeWindowsDistributables(make, options, bad), /exact Windows/);
  for (const override of [{ platform: 'darwin' }, { arch: 'arm64' }]) await assert.rejects(makeWindowsDistributables(make, { ...options, ...override }, targets), /exact Windows/);
  assert.equal(calls, 0);
});
