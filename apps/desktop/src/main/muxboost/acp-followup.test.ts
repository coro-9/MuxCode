import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { MuxBoostService, validatePreferences } from './service.js';
import { AcpMuxBoostTools } from './acp-tools.js';
import { resolveWorkerScope } from './provider-scope.js';
import type { ProviderWorkerHost } from './provider-tools.js';

async function fixture(t: any, bundled = true) {
  const root = await mkdtemp(join(tmpdir(), 'acp-worker-')), project = join(root, 'project');
  await mkdir(project); await writeFile(join(project, 'config.py'), 'VALUE = 42\n');
  const state=join(root,'state');await mkdir(state);
  // Preexisting synthetic preference state: reading it is not a master-ON
  // control request and must not start a model for deterministic context prep.
  await writeFile(join(state,'preferences.json'),JSON.stringify(validatePreferences({master:true,assist:{enabled:true,mode:'balanced'},eco:{enabled:true,gpu:false},high:{enabled:true,gpu:false}})));
  const toolRoot=process.env.MUXCODE_TEST_RIPGREP_BUNDLE_ROOT;
  if(bundled)assert.ok(toolRoot&&resolve(toolRoot)===toolRoot,'explicit absolute selected tool fixture root required');
  const service = new MuxBoostService(state, async id => {
    if (id !== 'p') throw Error('WORKER_PROJECT_AUTHORITY'); return project;
  }, false, () => {}, async (p, c) => { if (p !== 'p' || c !== 'c') throw Error('WORKER_CONVERSATION_AUTHORITY'); }, undefined,
  bundled ? toolRoot : undefined);
  t.after(async () => { await service.dispose(); await rm(root, { recursive: true, force: true }); });
  service.runtime.load=async()=>{throw Error('MODEL_MUST_NOT_START_FOR_CONTEXT_PREP');};
  service.runtime.complete=async()=>{throw Error('MODEL_MUST_NOT_RUN');};
  await service.init();
  assert.equal(service.runtime.pid,undefined);
  const host: ProviderWorkerHost = {
    enabled: () => service.workerEnabled(), adaptiveTools: async () => ['muxboost_read'],
    resolve: async () => ({ projectId: 'p', conversationId: 'c' }), execute: (task, signal) => service.delegated(task, signal),
  };
  const input = { sessionId: 's', projectPath: project, text: 'Read config.py and report VALUE.' };
  return { service, host, input };
}

it('G2: DEV verified bundled tools execute bounded context prep with no Eco/model completion', async t => {
  const f = await fixture(t);
  f.service.runtime.complete = async () => { throw Error('MODEL_MUST_NOT_RUN'); };
  const result = await new AcpMuxBoostTools(f.host, 'grok').turnContext(f.input);
  assert.equal(result?.engineUsed, 'deterministic');
  assert.ok(result!.sourceCount > 0); assert.ok(result!.byteCount <= 12000);
  assert.match(result!.textForProvider, /VALUE = 42/);
  assert.equal(await f.service.artifacts.verify('ripgrep'), true);
});

it('G2: missing tools truthfully fail open and Adaptive OFF never executes worker', async t => {
  const f = await fixture(t, false);
  assert.equal(await new AcpMuxBoostTools(f.host, 'grok').turnContext(f.input), undefined);
  let calls = 0;
  assert.equal(await new AcpMuxBoostTools({ ...f.host, enabled: async () => false, execute: async () => { calls++; throw Error(); } }, 'grok').turnContext(f.input), undefined);
  assert.equal(calls, 0);
});

it('G2: busy/setup, malformed output, stale session/project preserve fail-open', async t => {
  const f = await fixture(t);
  for (const key of ['active', 'setup', 'workerActive', 'pendingAssist']) {
    (f.service as any)[key] = {};
    assert.equal(await new AcpMuxBoostTools(f.host, 'grok').turnContext(f.input), undefined);
    (f.service as any)[key] = undefined;
  }
  assert.equal(await new AcpMuxBoostTools({ ...f.host, execute: async () => ({ status: 'OK' }) as any }, 'grok').turnContext(f.input), undefined);
  for (const error of ['WORKER_PROJECT_AUTHORITY', 'WORKER_CONVERSATION_AUTHORITY'])
    assert.equal(await new AcpMuxBoostTools({ ...f.host, resolve: async () => { throw Error(error); } }, 'grok').turnContext(f.input), undefined);
  await assert.rejects(resolveWorkerScope({ projects: [], conversations: [] } as any, { providerId: 'grok', sessionId: 'stale', projectPath: f.input.projectPath, turnId: 'pre-turn' }), /WORKER_CONVERSATION_AUTHORITY/);
});

for (const stop of [false, true]) it(`G2: ${stop ? 'Stop during prep' : 'timeout'} aborts worker ownership and never injects late results`, async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  let entered!: () => void, seen: AbortSignal | undefined;
  const ready = new Promise<void>(r => { entered = r; });
  const hook = new AcpMuxBoostTools({ ...f.host, execute: async (_task, signal) => { seen = signal; entered(); return new Promise(() => {}); } }, 'grok');
  const pending = hook.turnContext({ ...f.input, signal: controller.signal });
  await ready;
  if (stop) controller.abort(); else t.mock.timers.tick(15000);
  await assert.rejects(pending, /The turn was stopped/);
  assert.equal(seen?.aborted, true);
  t.mock.timers.reset();
});
