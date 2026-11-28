import { it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopOwnedChild } from './rpc.js';
import { RuntimeRegistry } from './runtime-registry.js';
import { flush } from './fixtures.js';
import {ProviderCoordinator} from './core.js';
it('terminates only the owned PID tree and waits for close, including timeout retry', async () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 424242,
    exitCode: null,
    signalCode: null,
    kill: () => true,
  });
  let invocation: any[] = [];
  const spawn = (...args: any[]) => {
    invocation = args;
    return new EventEmitter();
  };
  let done = false;
  const stopping = stopOwnedChild(child as any, {
    platform: 'win32',
    spawn: spawn as any,
    timeout: 1000,
  }).then(() => {
    done = true;
  });
  await flush();
  assert.equal(done, false);
  assert.deepEqual(invocation[1], ['/PID', '424242', '/T', '/F']);
  assert.equal(invocation[2].shell, false);
  assert.equal(invocation[2].windowsHide, true);
  child.emit('close');
  await stopping;
  await assert.rejects(
    stopOwnedChild(child as any, {
      platform: 'win32',
      spawn: spawn as any,
      timeout: 5,
    }),
    /did not exit/,
  );
  const retry = stopOwnedChild(child as any, {
    platform: 'win32',
    spawn: spawn as any,
    timeout: 1000,
  });
  child.emit('close');
  await retry;
});
it('preserves unreadable or future runtime metadata without taking down the shell', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mux-runtime-metadata-'));
  try {
    for (const content of [
      'not json',
      JSON.stringify({ version: 99, entries: { future: { path: 'x' } } }),
    ]) {
      const file = join(root, 'provider-runtimes.json');
      writeFileSync(file, content);
      const registry = new RuntimeRegistry(root);
      assert.equal(registry.codex.connection().state, 'attention');
      assert.equal(registry.copilot.connection().state, 'attention');
      assert.equal(readFileSync(file, 'utf8'), content);
      await registry.codex.dispose();
      await registry.copilot.dispose();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('retired external selection cannot activate a binary or mutate legacy intent and logout identity',async()=>{
  const root=mkdtempSync(join(tmpdir(),'mux05-registry-')),path=join(root,'codex.exe');writeFileSync(path,'synthetic fixture, never executed');
  const file=join(root,'provider-runtimes.json'),fence='a'.repeat(64);
  writeFileSync(file,JSON.stringify({version:1,entries:{},intents:{muse:false,codex:false,copilot:false},requiresSignIn:{copilot:true},pendingLogoutAccountIds:{copilot:fence}}));
  const registry=new RuntimeRegistry(root),coordinator=new ProviderCoordinator();coordinator.register(registry.codex);coordinator.register(registry.copilot);
  try{await assert.rejects(registry.pick('codex',{showOpenDialog:async()=>{throw Error('External file picker must not open');}},coordinator),/bundled/);const saved=JSON.parse(readFileSync(file,'utf8'));assert.deepEqual(saved.intents,{muse:false,codex:false,copilot:false});assert.equal(saved.requiresSignIn.copilot,true);assert.equal(saved.pendingLogoutAccountIds.copilot,fence);assert.equal(saved.entries.codex,undefined);}
  finally{await coordinator.dispose();rmSync(root,{recursive:true,force:true});}
});
