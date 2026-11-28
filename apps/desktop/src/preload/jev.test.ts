import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { JevSettingsApi } from '../jev/contracts.js';

test('actual Jev preload exposes only five fixed lifecycle capabilities and no key retrieval', async () => {
  let api!: JevSettingsApi;
  const calls: { channel: string; args: unknown[] }[] = [];
  const harness = {
    expose(name: string, value: JevSettingsApi) { assert.equal(name, 'muxJev'); api = value; },
    invoke(channel: string, ...args: unknown[]) { calls.push({ channel, args }); return Promise.resolve({ configured: true }); },
  };
  const result = await build({
    entryPoints: [resolve('apps/desktop/src/preload/jev.ts')], bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent',
    plugins: [{ name: 'jev-electron-fixture', setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'jev-fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'jev-fixture' }, () => ({ contents: 'export const contextBridge={exposeInMainWorld:(name,value)=>harness.expose(name,value)}; export const ipcRenderer={invoke:(channel,...args)=>harness.invoke(channel,...args)};', loader: 'js' }));
    } }],
  });
  runInNewContext(result.outputFiles[0].text, { harness });
  assert.deepEqual(Object.keys(api).sort(), ['cancel', 'remove', 'save', 'status', 'test']);
  const request = { requestId: 'synthetic-request', revision: 'synthetic-revision' };
  await api.status(); await api.save({ ...request, key: 'synthetic-fixture-key' });
  await api.remove(request); await api.test(request); await api.cancel({ requestId: request.requestId });
  assert.deepEqual(calls.map(call => call.channel), ['jev:status', 'jev:save', 'jev:remove', 'jev:test', 'jev:cancel']);
  assert.equal(calls[0].args.length, 0);
  assert.equal((calls[1].args[0] as { key: string }).key, 'synthetic-fixture-key');
  assert.ok(calls.slice(2).every(call => !JSON.stringify(call.args).includes('synthetic-fixture-key')));
});
