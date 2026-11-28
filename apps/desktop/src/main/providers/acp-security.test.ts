import {RunIdentityStore} from '../../../../../packages/run-identity/src/index.mjs';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { findBundledSkill } from '@muse-code-desktop/shared-contracts';
import { syncHomeSkills } from './acp-skills.js';
import { acpFixture, deferred } from './acp-fixtures.js';
import { AcpMuxBoostTools } from '../muxboost/acp-tools.js';
import { registerInspect } from '../muxboost/inspect.js';
import { ProviderCoordinator } from './core.js';
import { flush } from './fixtures.js';

function staged(root: string) {
  const id = 'kimi-repo-map', source = join(root, 'staged'), home = join(root, 'home');
  mkdirSync(join(source, id), { recursive: true });
  writeFileSync(join(source, id, 'SKILL.md'), findBundledSkill(id)!.skmd);
  mkdirSync(join(home, 'skills'), { recursive: true });
  return { id, source, home, target: join(home, 'skills'), manifest: join(home, 'skills', '.muxcode-skills.json') };
}
for (const malicious of ['..\\..\\..\\github\\copilot-home', '..', 'C:\\outside', '\\\\server\\share', '/absolute']) {
  it(`H07: rejects manifest path ${JSON.stringify(malicious)} without touching foreign state`, t => {
    const f = acpFixture(t), s = staged(f.root);
    const foreign = join(f.root, 'github', 'copilot-home'); mkdirSync(foreign, { recursive: true }); writeFileSync(join(foreign, 'keep'), 'unchanged');
    writeFileSync(s.manifest, JSON.stringify({ version: 2, dirs: [malicious] }));
    assert.throws(() => syncHomeSkills(s.home, s.source, []));
    assert.equal(readFileSync(join(foreign, 'keep'), 'utf8'), 'unchanged');
  });
}
it('H07: corrupt/missing manifest and foreign SKILL.md fail safe; normal cleanup/update is bounded', t => {
  const f = acpFixture(t), s = staged(f.root);
  syncHomeSkills(s.home, s.source, [s.id]);
  syncHomeSkills(s.home, s.source, [s.id]);
  assert.equal(readFileSync(join(s.target, s.id, 'SKILL.md'), 'utf8'), findBundledSkill(s.id)!.skmd);
  syncHomeSkills(s.home, s.source, []);
  assert.equal(existsSync(join(s.target, s.id)), false);
  mkdirSync(join(s.target, s.id)); writeFileSync(join(s.target, s.id, 'SKILL.md'), 'foreign');
  assert.throws(() => syncHomeSkills(s.home, s.source, [s.id]));
  writeFileSync(s.manifest, '{broken');
  assert.throws(() => syncHomeSkills(s.home, s.source, []));
  assert.equal(readFileSync(join(s.target, s.id, 'SKILL.md'), 'utf8'), 'foreign');
  const other = join(f.root, 'missing'); mkdirSync(join(other, 'skills', s.id), { recursive: true }); writeFileSync(join(other, 'skills', s.id, 'SKILL.md'), 'foreign');
  assert.throws(() => syncHomeSkills(other, s.source, [s.id]));
  assert.equal(readFileSync(join(other, 'skills', s.id, 'SKILL.md'), 'utf8'), 'foreign');
});
it('H07: junction escape and unexpected contents inside owned directory are preserved', t => {
  const f = acpFixture(t), s = staged(f.root), outside = join(f.root, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'SKILL.md'), 'foreign');
  symlinkSync(outside, join(s.target, s.id), 'junction');
  assert.throws(() => syncHomeSkills(s.home, s.source, [s.id]), /link/);
  assert.equal(readFileSync(join(outside, 'SKILL.md'), 'utf8'), 'foreign');
  const other = join(f.root, 'owned'); syncHomeSkills(other, s.source, [s.id]);
  writeFileSync(join(other, 'skills', s.id, 'foreign.txt'), 'keep');
  assert.throws(() => syncHomeSkills(other, s.source, []));
  assert.equal(readFileSync(join(other, 'skills', s.id, 'foreign.txt'), 'utf8'), 'keep');
});
it('H07: forged ownership metadata cannot authorize deleting foreign skill contents', t => {
  const f = acpFixture(t), s = staged(f.root);
  syncHomeSkills(s.home, s.source, [s.id]);
  const skill = join(s.target, s.id, 'SKILL.md');
  writeFileSync(skill, 'foreign user contents');
  writeFileSync(join(s.target, s.id, '.muxcode-owned.json'), JSON.stringify({ version: 1, id: s.id, sha256: 'arbitrary-forged-hash' }));
  assert.throws(() => syncHomeSkills(s.home, s.source, []));
  assert.equal(readFileSync(skill, 'utf8'), 'foreign user contents');
});
it('H04: the actual Adaptive hook links the product abort and bounds ignored worker cancellation', async t => {
  const f = acpFixture(t), pending = deferred<any>(); let workerSignal: AbortSignal | undefined;
  const tool = new AcpMuxBoostTools({ enabled: async () => true, adaptiveTools: async () => ['search_repo'], resolve: async () => ({ conversationId: 'c', projectId: 'p' }), execute: async (_task: any, signal: AbortSignal) => { workerSignal = signal; return pending.promise; } } as any, 'kimi');
  const controller = new AbortController();
  const work = tool.turnContext({ sessionId: 's', projectPath: f.root, text: 'Find relevant implementation function', signal: controller.signal });
  const rejected = assert.rejects(work, /stopped/); await flush(); controller.abort(); await rejected;
  assert.equal(workerSignal?.aborted, true);
  pending.resolve({ status: 'OK', sources: [], facts: [] });
});
it('H04: Stop during coordinator Jev preparation dispatches no prompt and releases project ownership', async t => {
  const f = acpFixture(t), coordinator = new ProviderCoordinator(new RunIdentityStore(join(f.root,'run-identity'))); coordinator.register(f.adapter); await f.adapter.connect();
  const binding = await coordinator.create('kimi', f.root), pending = deferred<any>();
  coordinator.configureEcoBridge({ instruction: () => pending.promise } as any);
  const work = coordinator.send(binding.sessionId, { text: 'fixture' }, undefined, { conversationId: 'c', projectId: 'p' });
  await coordinator.cancel(binding.sessionId); assert.equal((await work).stopped, true);
  assert.equal(coordinator.hasWork(), false);
  assert.equal(f.peers.flatMap(p => p.calls).some(c => c.method === 'session/prompt'), false);
  pending.resolve(null); coordinator.configureEcoBridge(undefined);
  assert.equal((await coordinator.send(binding.sessionId, { text: 'released' })).stopped, false);
});
for (const providerId of ['kimi', 'grok']) it(`H08 ${providerId}: Cross-Review fails before any write/terminal/permission authority exists; whole project stays unchanged`, async t => {
  const f = acpFixture(t), handlers = new Map<string, Function>();
  const root = join(f.root, 'project'); mkdirSync(root); writeFileSync(join(root, 'sample.ts'), 'original'); mkdirSync(join(root, 'unsampled')); writeFileSync(join(root, 'unsampled', 'keep.txt'), 'original outside sampled files');
  let touched = false;
  registerInspect({ handle: (channel, handler) => { handlers.set(channel, handler); } }, {
    providers: { adapter: () => { touched = true; throw Error('must not obtain tool/terminal/permission authority'); }, create: () => { touched = true; throw Error(); } } as any,
    enabled: async () => true, busy: () => false, isPackaged: () => false, scratchDir: f.root,
  } as any);
  for (const target of [{ kind: 'code-file', projectId: 'p', paths: ['sample.ts'] }, { kind: 'project-changes', projectId: 'p' }, { kind: 'conversation', conversationId: 'c' }]) {
    await assert.rejects(handlers.get('muxboost:inspectPrepare')!(null, { providerId, target, mode: 'review', focus: 'security' }), /INSPECT_READ_ONLY_UNSUPPORTED/);
  }
  assert.equal(touched, false);
  assert.deepEqual(readdirSync(root).sort(), ['sample.ts', 'unsampled']);
  assert.equal(readFileSync(join(root, 'sample.ts'), 'utf8'), 'original');
  assert.equal(readFileSync(join(root, 'unsampled', 'keep.txt'), 'utf8'), 'original outside sampled files');
  await f.adapter.connect(); const s = await f.adapter.create(root); assert.equal((await f.adapter.send(s.id, { text: 'normal coding fixture' }, { delta() {}, approval() {}, resolved() {} })).stopped, false);
});
