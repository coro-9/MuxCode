import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { AcpProvider, acpClassifyError } from './acp.js';
import { acpFixture, deferred, sink, KIMI_SPEC, GROK_SPEC } from './acp-fixtures.js';
import { ProviderFault } from './core.js';
import { resolveKimiShell } from './kimi-shell.js';
import { privateRuntimeOptions } from './private-runtime.js';
import { ProviderRuntimeService } from './provider-runtime-service.js';
import { ToolPresentation } from './tool-presentation.js';
import { BundledSkillStore } from './bundled-skill-store.js';
import { AcpMuxBoostTools } from '../muxboost/acp-tools.js';
import { flush } from './fixtures.js';
import { StdioPeer } from './rpc.js';

it('M01: actual bash.exe standard, verified nonstandard, override, absent and stale prerequisite fixtures', t => {
  const f = acpFixture(t), standard = join(f.root, 'ProgramFiles'), custom = join(f.root, 'custom-git');
  const bash = join(standard, 'Git', 'bin', 'bash.exe'); mkdirSync(join(standard, 'Git', 'bin'), { recursive: true }); writeFileSync(bash, 'fixture');
  const version = () => 'GNU bash, version 5.2 (x86_64-pc-msys)';
  const compatible = () => true; // Synthetic files; real capability/provenance tested in kimi-shell.test.
  assert.equal(resolveKimiShell({ ProgramFiles: standard }, () => { throw Error(); }, version, compatible), bash);
  unlinkSync(bash);
  assert.throws(() => resolveKimiShell({ ProgramFiles: standard }, () => { throw Error(); }, version), /Setup required/);
  mkdirSync(join(custom, 'bin'), { recursive: true }); const customBash = join(custom, 'bin', 'bash.exe'); writeFileSync(customBash, 'fixture');
  assert.equal(resolveKimiShell({}, () => join(custom, 'cmd', 'git.exe'), version, compatible), customBash);
  assert.equal(resolveKimiShell({ KIMI_SHELL_PATH: customBash }, () => { throw Error(); }, version, compatible), customBash);
  assert.throws(() => resolveKimiShell({ KIMI_SHELL_PATH: bash }, () => join(custom, 'cmd', 'git.exe'), version), /KIMI_SHELL_PATH/);
  assert.throws(() => resolveKimiShell({ KIMI_SHELL_PATH: customBash }, () => '', () => 'not bash'), /Setup required/);
});
it('M07: exact child updater controls, private homes and parent environment preservation', t => {
  const f = acpFixture(t), source = { ...process.env, KIMI_CODE_NO_AUTO_UPDATE: '0', KIMI_MODEL_API_KEY: 'synthetic-never-forward', PATH: 'foreign-path' }, before = { ...source };
  const kimi = privateRuntimeOptions(f.root, 'kimi', undefined, source), grok = privateRuntimeOptions(f.root, 'grok', undefined, source);
  assert.equal(kimi.env.KIMI_CODE_NO_AUTO_UPDATE, '1');
  assert.equal(grok.env.GROK_DISABLE_AUTOUPDATER, '1');
  assert.equal(kimi.env.KIMI_MODEL_API_KEY, undefined);
  assert.equal(kimi.env.PATH?.includes('foreign-path'), false);
  assert.notEqual(kimi.home, grok.home); assert.deepEqual(source, before);
});
it('M04: 4.5 and 4.7 keep exact separate reasoning lists; config responses update cache and reject unsupported xhigh', async t => {
  const f = acpFixture(t, GROK_SPEC);
  const response = (id: string, model = 'grok-4.7') => ({
    ...f.response(id),
    models: { currentModelId: model, availableModels: ['grok-4.7', 'grok-4.5'].map(modelId => ({ modelId, name: modelId, _meta: { supportsReasoningEffort: true, reasoningEffort: 'high', reasoningEfforts: (modelId === 'grok-4.7' ? ['xhigh', 'high', 'low'] : ['high', 'low']).map(value => ({ value, label: value })) } })) },
    configOptions: [
      { id: 'model', name: 'Model', currentValue: model, options: ['grok-4.7', 'grok-4.5'] },
      // A session-wide superset must never override the exact model restriction.
      { id: 'reasoning', name: 'Reasoning', currentValue: 'high', options: ['xhigh', 'high', 'low'] },
    ],
  });
  let n = 0;
  f.state.configure = peer => {
    peer.handlers.set('session/new', () => response(`m${++n}`));
    peer.handlers.set('session/set_model', ({ sessionId, modelId }) => response(sessionId, modelId));
  };
  await f.adapter.connect(); const s = await f.adapter.create(f.root);
  assert.deepEqual((await f.adapter.models()).map(m=>m.modelId),['grok-4.7']);
  const models = await f.adapter.models(s.id);
  assert.deepEqual(models.find(m => m.modelId === 'grok-4.5')?.reasoning?.options.map(o => o.nativeValue), ['high', 'low']);
  assert.ok(models.find(m => m.modelId === 'grok-4.7')?.reasoning?.options.some(o => o.nativeValue === 'xhigh'));
  await f.adapter.selectModel(s.id, 'grok-4.5');
  await assert.rejects(f.adapter.send(s.id, { text: 'no prompt', reasoning: { mode: 'native', nativeValue: 'xhigh' } }, sink()), /no longer supported/);
  assert.equal(f.peers.at(-1)!.calls.some(c => c.method === 'session/prompt'), false);
  assert.equal((await f.adapter.models(s.id)).find(m => m.modelId === 'grok-4.5')?.isDefault, true);
  await f.adapter.selectModel(s.id, 'grok-4.7');
  assert.equal((await f.adapter.send(s.id, { text: 'fixture', reasoning: { mode: 'native', nativeValue: 'xhigh' } }, sink())).stopped, false);
});
it('M06: real offline JSONL process delivers only classified safe errors, never upstream secrets', async t => {
  const f = acpFixture(t), file = join(f.root, 'rpc-fixture.cjs');
  writeFileSync(file, "require('readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);process.stdout.write(JSON.stringify({id:m.id,error:{code:403,message:'Membership required api_key=SECRET_UPSTREAM'}})+'\\n');});");
  const peer = new StdioPeer(process.execPath, [file], 'jsonl', { cwd: f.root, classifyError: acpClassifyError });
  try { await assert.rejects(peer.call('session/prompt', {}), error => error instanceof ProviderFault && error.code === 'entitlement-required' && /eligible subscription/.test(error.message) && !error.message.includes('SECRET_UPSTREAM')); }
  finally { await peer.close(); }
});
it('M05/H06: partial tool merge preserves terminal identity/output/status; applied diffs contain actual old/new lines', () => {
  const p = new ToolPresentation();
  p.acp({ toolCallId: 't', kind: 'execute', title: 'node tests', status: 'in_progress', locations: [{ path: 'repo' }], content: [{ type: 'terminal', stdout: 'api_key=SECRETSTDOUT\n', stderr: 'password=SECRETSTDERR\n', output: 'test output\n', exitCode: 0 }] });
  const t = p.acp({ toolCallId: 't', status: 'completed' })!;
  assert.equal(t.kind, 'terminal'); assert.equal(t.command, 'node tests'); assert.equal(t.cwd, 'repo'); assert.equal(t.output, 'test output\n'); assert.equal(t.exitCode, 0);
  assert.equal(JSON.stringify(t).includes('SECRETSTD'), false);
  const partial = p.acp({ toolCallId: 't', content: [{ type: 'content', content: { type: 'text', text: 'more output' } }] })!;
  assert.equal(partial.state, 'completed'); assert.equal(partial.title, 'node tests');
  const proposed = p.acp({ toolCallId: 'd', kind: 'edit', title: 'Edit', content: [{ type: 'diff', path: 'src/a.ts', oldText: 'old line\n', newText: 'new line\n' }] })!;
  assert.equal(proposed.diffState, 'proposed'); assert.equal(proposed.changedFiles, undefined);
  const applied = p.acp({ toolCallId: 'd', status: 'completed' })!;
  assert.equal(applied.diffState, 'applied'); assert.ok(applied.diff?.includes('-old line')); assert.ok(applied.diff?.includes('+new line')); assert.equal(applied.changedFiles?.[0].path, 'src/a.ts');
  const secretDiff = p.acp({ toolCallId: 'secret', kind: 'edit', status: 'completed', content: [{ type: 'diff', path: 'password=SECRETFILE', oldText: 'api_key=SECRETOLD\n', newText: 'api_key=SECRETNEW\n' }] })!;
  assert.equal(JSON.stringify(secretDiff).includes('SECRET'), false);
});
it('M06: method-scoped auth, entitlement, invalid params, missing optional method and safe failures', async t => {
  assert.equal(acpClassifyError('session/new', { code: -32000, message: 'Authentication required' }), 'auth-required');
  assert.equal(acpClassifyError('session/prompt', { code: 403, message: 'Membership required api_key=SYNTHETIC' }), 'entitlement-required');
  assert.equal(acpClassifyError('session/set_mode', { code: -32602, message: 'Invalid params' }), 'invalid-input');
  assert.equal(acpClassifyError('session/new', { code: -32602, message: 'Invalid params' }), 'invalid-input');
  assert.equal(acpClassifyError('session/resume', { code: -32602, message: 'Unknown session' }), 'session-unresumable');
  assert.equal(acpClassifyError('session/set_mode', { code: -32602, message: 'Unknown session' }), 'invalid-input');
  assert.equal(acpClassifyError('session/resume', { code: -32601 }), 'method-not-found');
  for (const code of ['timeout', 'transport', 'entitlement-required']) {
    const f = acpFixture(t); f.state.configure = peer => { peer.handlers.set('session/new', () => { throw new ProviderFault(code); }); };
    await assert.rejects(f.adapter.connect()); assert.notEqual(f.adapter.connection().authentication, 'signed-in');
  }
  const f = acpFixture(t); await f.adapter.connect(); const s = await f.adapter.create(f.root), peer = f.peers.at(-1)!;
  peer.handlers.set('session/resume', () => { throw new ProviderFault('method-not-found'); });
  peer.handlers.set('session/load', () => f.response(s.id));
  await f.adapter.release(s.id); assert.equal((await f.adapter.resume(s.id, f.root, s.modelId)).id, s.id);
  peer.handlers.set('session/set_mode', () => { throw new ProviderFault('method-not-found'); });
  assert.equal(await f.adapter.setApprovalMode(s.id, 'full'), 'full'); assert.equal(peer.calls.at(-1)?.method, 'session/set_config_option');
});
it('M08/M01/M02: packaged resolver uses only private managed hash inventory; missing runtime needs consent; stale Bash fails readiness', async t => {
  const f = acpFixture(t), assets = join(f.root, 'payload', 'assets'), engines = join(f.root, 'payload', 'provider-engines'), state = join(f.root, 'state');
  mkdirSync(join(assets, 'runtime'), { recursive: true }); mkdirSync(join(engines, 'process-owner'), { recursive: true });
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const artifact = { id: 'grok', version: '1.0.40', architecture: 'x64', publisher: 'xAI', url: 'https://x.ai/fixture.exe', size: 7, sha256: sha('fixture'), format: 'exe', entrypoint: 'grok.exe', metadataUrl: 'https://x.ai/cli/stable', licenseUrl: 'https://x.ai/legal', delivery: 'managed-private-download', files: [{ path: 'grok.exe', size: 7, sha256: sha('fixture') }] };
  const json = (name: string, data: unknown) => writeFileSync(join(assets, 'runtime', name), JSON.stringify(data));
  json('manifest.json', { version: 1, artifacts: [artifact, { ...artifact, id: 'kimi', entrypoint: 'kimi.exe', files: [{ ...artifact.files[0], path: 'kimi.exe' }] }] });
  json('copilot-sdk-manifest.json', { sdkVersion: '1.0.13', runtimeVersion: '1.0.83', architecture: 'x64', entrypoint: 'prebuilds/win32-x64/copilot-runtime.exe', files: Array(67).fill({}) });
  json('powershell-bundled-manifest.json', { version: '7.4.13', entrypoint: 'pwsh.exe', files: [] });
  json('process-owner-manifest.json', { files: [{ path: 'runtime-supervisor.cjs', size: 5, sha256: sha('owner') }], dependencies: [] });
  writeFileSync(join(engines, 'process-owner', 'runtime-supervisor.cjs'), 'owner');
  const states: any[] = [], service = new ProviderRuntimeService(state, engines, assets, s => states.push(s), () => false, () => { throw new ProviderFault('setup-required', 'Git Bash missing fixture'); });
  await assert.rejects(service.prepare('grok'), /Setup required/); assert.equal(states.at(-1).phase, 'consent');
  const managed = join(state, 'managed-provider-runtimes', 'grok', '1.0.40'); mkdirSync(managed, { recursive: true }); writeFileSync(join(managed, 'grok.exe'), 'fixture');
  const prepared = await service.prepare('grok'); assert.equal(prepared.path, join(managed, 'grok.exe')); assert.ok(!prepared.path.startsWith(engines));
  writeFileSync(prepared.path, 'changed'); await assert.rejects(service.prepare('grok'), /Setup required/);
  await assert.rejects(service.prepare('kimi'), /Git Bash missing/); assert.equal(states.at(-1).phase, 'error'); await service.dispose();
});
for (const spec of [KIMI_SPEC, GROK_SPEC]) it(`M02 ${spec.id}: offline native coding fixture with Savings OFF, terminal test, edit diff, Skill invocation and resume`, async t => {
  const f = acpFixture(t, spec), skills = new BundledSkillStore(f.root);
  skills.setEnabled(spec.id, `${spec.id}-repo-map`, true);
  const adapter = new AcpProvider(f.factory, 'coding-fixture', spec, { ...f.options, skills });
  const output: any[] = [];
  adapter.configureMuxBoost(new AcpMuxBoostTools({ enabled: async () => false } as any, spec.id));
  await adapter.connect(); const s = await adapter.create(f.root), peer = f.peers.at(-1)!;
  writeFileSync(join(f.root, 'native.test.cjs'), "require('node:assert/strict').equal(2 + 2, 4);");
  peer.handlers.set('session/prompt', ({ prompt }) => {
    assert.ok(prompt[0].text.startsWith(spec.skillPrefix(`${spec.id}-repo-map`)));
    assert.ok(!prompt[0].text.includes('LocalContextSupplement'));
    writeFileSync(join(f.root, 'result.txt'), 'new contents\n');
    const childEnv = { ...process.env }; delete childEnv.NODE_TEST_CONTEXT;
    const terminal = execFileSync(process.execPath, ['--test', join(f.root, 'native.test.cjs')], { encoding: 'utf8', windowsHide: true, env: childEnv });
    peer.event('session/update', { sessionId: s.id, update: { sessionUpdate: 'tool_call', toolCallId: 'edit', kind: 'edit', status: 'completed', content: [{ type: 'diff', path: 'result.txt', oldText: null, newText: 'new contents\n' }] } });
    peer.event('session/update', { sessionId: s.id, update: { sessionUpdate: 'tool_call', toolCallId: 'terminal', kind: 'execute', title: 'node --test native.test.cjs', status: 'completed', content: [{ type: 'terminal', output: terminal, exitCode: 0 }] } });
    return { stopReason: 'end_turn' };
  });
  await adapter.send(s.id, { text: `$${spec.id}-repo-map inspect fixture` }, { ...sink(), activity: a => output.push(a) });
  assert.equal(readFileSync(join(f.root, 'result.txt'), 'utf8'), 'new contents\n');
  assert.equal(output[0].diffState, 'applied'); assert.equal(output[1].exitCode, 0);
  assert.ok(output[0].diff.includes('+new contents')); assert.ok(output[1].output.includes('pass 1'));
  await adapter.release(s.id); assert.equal((await adapter.resume(s.id, f.root, s.modelId)).id, s.id); await adapter.dispose();
});
it('M02: actual Adaptive enabled hook injects a bounded cited supplement and propagates the product signal', async t => {
  const f = acpFixture(t); await f.adapter.connect(); const s = await f.adapter.create(f.root); let delegated: any;
  const tools = new AcpMuxBoostTools({ enabled: async () => true, adaptiveTools: async () => ['search_repo'], resolve: async () => ({ projectId: 'p', conversationId: 'c' }), execute: async (task: any, signal: AbortSignal) => {
    delegated = task; assert.equal(signal.aborted, false);
    return { status: 'OK', engineUsed: 'deterministic-fixture', sources: [{ path: 'src/a.ts', lineStart: 1, lineEnd: 1, hash: 'a'.repeat(64) }], facts: [{ sourceRef: 0, text: 'export const value = 42;' }] };
  } } as any, 'kimi');
  f.adapter.configureMuxBoost(tools);
  await f.adapter.send(s.id, { text: 'Find implementation of the exported value' }, sink());
  assert.equal(delegated.allowMutation, false);
  const prompt = f.peers.at(-1)!.calls.find(c => c.method === 'session/prompt')!.params.prompt[0].text;
  assert.ok(prompt.includes('export const value = 42;')); assert.ok(prompt.includes('src/a.ts'));
});
