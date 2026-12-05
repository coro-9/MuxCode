// MuxBot store + contracts unit tests (P1): invariants, seat rules,
// revisions, dedupe, persistence recovery, workspace scope validation.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, nextOfficePosition, emptySlots, type MuxBotData } from './store.js';
import {
  MANAGEMENT_SLOTS,
  WORK_SLOTS,
  defaultRoleFor,
  validateTaskRequest,
  MuxBotValidationError,
} from '../../muxbot/contracts.js';

function makeStore(deps: { workspaceExists?: (id: string) => Promise<boolean>; defaultWorkspaceRef?: (templateId: string) => Promise<{ kind: 'registry'; projectId: string; label: string } | null>; tradingCatalog?: () => Promise<never> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-test-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'muxbot.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, {
    id: () => `id${(++n).toString(36).padStart(6, '0')}`,
    workspaceExists: deps.workspaceExists,
    defaultWorkspaceRef: deps.defaultWorkspaceRef as never,
    tradingCatalog: deps.tradingCatalog,
  });
  return { store, dir };
}

test('createProject yields one empty Management office and selects it', async () => {
  const { store } = makeStore();
  const detail = await store.createProject({ requestId: 'r1', name: 'Acme', templateId: 'blank' });
  assert.equal(detail.project.name, 'Acme');
  assert.equal(detail.offices.length, 1);
  assert.equal(detail.offices[0].type, 'management');
  assert.deepEqual(detail.offices[0].slots, emptySlots('management'));
  const list = await store.listProjects();
  assert.equal(list.selectedProjectId, detail.project.id);
});

test('createProject dedupes by requestId', async () => {
  const { store } = makeStore();
  const a = await store.createProject({ requestId: 'r1', name: 'One', templateId: 'blank' });
  const b = await store.createProject({ requestId: 'r1', name: 'Two', templateId: 'coding' });
  assert.equal(a.project.id, b.project.id);
  assert.equal((await store.listProjects()).projects.length, 1);
});

test('coding template adds a linked Development office', async () => {
  const { store } = makeStore();
  const detail = await store.createProject({ requestId: 'r2', name: 'Dev', templateId: 'coding' });
  assert.equal(detail.offices.length, 2);
  const work = detail.offices.find((o) => o.type === 'work')!;
  assert.equal(work.parentManagementOfficeId, detail.offices[0].id);
  assert.deepEqual(Object.keys(work.slots), [...WORK_SLOTS]);
});

test('management office cap: exactly one per workspace', async () => {
  const { store } = makeStore();
  const d = await store.createProject({ requestId: 'r3', name: 'X', templateId: 'blank' });
  await assert.rejects(
    store.createOffice({ projectId: d.project.id, type: 'management' }),
    /at most one Management/i,
  );
});

test('seat invariants: unknown slot rejected, occupied seat busy', async () => {
  const { store } = makeStore();
  const d = await store.createProject({ requestId: 'r4', name: 'X', templateId: 'blank' });
  const mgmt = d.offices[0];
  await assert.rejects(
    store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'worker-1', name: 'B', engineKind: 'local' }),
    /slotKey not in office template/,
  );
  const next = await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Boss', engineKind: 'local' });
  assert.equal(next.bots[0].roleId, 'manager');
  await assert.rejects(
    store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Other', engineKind: 'local' }),
    /occupied/i,
  );
});

test('coordinator engine only binds to coordinator seats', async () => {
  const { store } = makeStore();
  const d = await store.createProject({ requestId: 'r5', name: 'X', templateId: 'blank' });
  const mgmt = d.offices[0];
  await assert.rejects(
    store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'C', engineKind: 'coordinator' }),
    /Coordinator seat/,
  );
  const next = await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Router', engineKind: 'coordinator' });
  assert.equal(next.bots[0].roleId, 'coordinator');
});

test('subdir workspace binding validates shape', async () => {
  const { store } = makeStore();
  const d = await store.createProject({ requestId: 'r6', name: 'X', templateId: 'blank' });
  const mgmt = d.offices[0];
  for (const bad of ['../outside', 'D:\\abs', '/abs', 'a/../b']) {
    await assert.rejects(
      store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'meeting-1', name: 'B', engineKind: 'local', workspaceBinding: { kind: 'subdir', path: bad } }),
      MuxBotValidationError,
    );
  }
  const ok = await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'meeting-2', name: 'B', engineKind: 'local', workspaceBinding: { kind: 'subdir', path: 'src/app' } });
  assert.deepEqual(ok.bots[0].workspaceBinding, { kind: 'subdir', path: 'src/app' });
});

test('revision conflicts reject stale writes', async () => {
  const { store } = makeStore();
  const d = await store.createProject({ requestId: 'r7', name: 'X', templateId: 'blank' });
  await store.updateProject({ projectId: d.project.id, name: 'Y', revision: d.project.revision });
  await assert.rejects(
    store.updateProject({ projectId: d.project.id, name: 'Z', revision: d.project.revision }),
    (e: unknown) => e instanceof MuxBotValidationError && e.code === 'revision-conflict',
  );
});

test('office move is geometry-only; delete refuses occupied offices', async () => {
  const { store } = makeStore();
  const d = await store.createProject({ requestId: 'r8', name: 'X', templateId: 'coding' });
  const work = d.offices.find((o) => o.type === 'work')!;
  const moved = await store.moveOffice({ projectId: d.project.id, officeId: work.id, position: { x: 320, y: 160 } });
  assert.deepEqual(moved.offices.find((o) => o.id === work.id)!.position, { x: 320, y: 160 });
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-1', name: 'W', engineKind: 'local' });
  await assert.rejects(
    store.deleteOffice({ projectId: d.project.id, officeId: work.id }),
    /Remove the bots/,
  );
});

test('non-empty workspace binding requires an authorized registry project', async () => {
  const { store } = makeStore({ workspaceExists: async (id) => id === 'known' });
  await assert.rejects(
    store.createProject({ requestId: 'r9', name: 'X', templateId: 'blank', workspaceRef: { kind: 'registry', projectId: 'missing', label: 'x' } }),
    /not authorized/,
  );
  const ok = await store.createProject({ requestId: 'r9b', name: 'X', templateId: 'blank', workspaceRef: { kind: 'registry', projectId: 'known', label: 'Repo' } });
  assert.equal(ok.project.workspaceRef?.projectId, 'known');
});

test('trading template auto-binds the canonical workspace; explicit null stays scene-only', async () => {
  const canonical = { kind: 'registry' as const, projectId: 'canonical-ws', label: 'Trading Studio workspace' };
  const { store } = makeStore({ workspaceExists: async (id) => id === 'canonical-ws', defaultWorkspaceRef: async () => canonical });
  const d = await store.createProject({ requestId: 'rws1', name: 'Trading Studio', templateId: 'trading' });
  assert.equal(d.project.workspaceRef?.projectId, 'canonical-ws');
  assert.equal(d.project.workspaceRef?.kind, 'registry');
  assert.equal(d.offices.length, 3);
  // Explicit null is a deliberate scene-only choice — never auto-patched.
  const scene = await store.createProject({ requestId: 'rws2', name: 'Scene Only', templateId: 'trading', workspaceRef: null });
  assert.equal(scene.project.workspaceRef, null);
  // Non-trading templates never receive the default.
  const coding = await store.createProject({ requestId: 'rws3', name: 'C', templateId: 'coding' });
  assert.equal(coding.project.workspaceRef, null);
});

test('trading workspace default stays null when the host offers no canonical binding', async () => {
  const { store } = makeStore({ defaultWorkspaceRef: async () => null });
  const d = await store.createProject({ requestId: 'rws4', name: 'Trading Studio', templateId: 'trading' });
  assert.equal(d.project.workspaceRef, null);
  // No dep at all — the truthful result is still null, never a fabrication.
  const { store: bare } = makeStore();
  const d2 = await bare.createProject({ requestId: 'rws5', name: 'Trading Studio', templateId: 'trading' });
  assert.equal(d2.project.workspaceRef, null);
});

test('restart marks provably-active jobs interrupted and invocations cancelled', async () => {
  const { store, dir } = makeStore();
  const d = await store.createProject({ requestId: 'r10', name: 'X', templateId: 'blank' });
  const now = new Date().toISOString();
  const created = await store.createJob({
    id: 'job1', projectId: d.project.id, projectRevision: 1, routeRevision: 1,
    clientRequestId: 'cr1', objective: 't', instructionArtifactId: null, targetMode: 'team', targetOfficeId: null, targetBotId: null,
    ownerOfficeId: null, ownerBotId: null,
    selectedWorkerIds: [], advisorIds: [], snapshot: { bots: {}, offices: {} },
    route: [{ stepId: 's1', kind: 'invoke', stage: 'execute', botId: 'b', officeId: 'o', role: 'worker', status: 'running', invocationId: 'inv1' }],
    state: 'running', createdAt: now, updatedAt: now, finishedAt: null, activeInvocationId: 'inv1',
    nextStepIndex: 0, results: {}, pendingUser: null, interruptionReason: null, error: null,
    budget: { maxInvocations: 20, maxJev: 2 }, usage: { invocations: 1, jevDecisions: 0, providerRuns: [] },
  });
  await store.upsertInvocation({
    id: 'inv1', jobId: 'job1', botId: 'b', stepId: 's1', stage: 'execute', engineKind: 'local',
    status: 'waiting-approval', startedAt: now, finishedAt: null, providerId: null, providerSessionId: null,
    providerRunId: null, resultText: null, failureCode: null, cancellationState: 'none', toolReceipts: [], pendingApproval: null,
  });
  // Fresh store instance over the same file = simulated restart.
  const inner2 = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'muxbot.json'), { version: 1, data: MUXBOT_BLANK });
  assert.equal(created.workspaceReadPolicyVersion, 1);
  // Simulate previously installed 1.0.2. Replaying its request ID after a
  // restart must resolve the original job without giving it a newer generation.
  const saved = await inner2.load();
  delete (saved.data.data.jobs[0] as { workspaceReadPolicyVersion?: number }).workspaceReadPolicyVersion;
  await inner2.save(saved.data);
  const store2 = new MuxBotStore(inner2, { id: () => 'idz' });
  const replay = await store2.createJob(created);
  assert.equal(replay.id, created.id);
  assert.equal(replay.workspaceReadPolicyVersion, undefined);
  const detail2 = await store2.projectDetail(d.project.id);
  assert.equal(detail2.jobs[0].state, 'interrupted');
  assert.ok(detail2.jobs[0].interruptionReason);
  assert.equal(detail2.invocations[0].status, 'cancelled');
  // Retry cleanup — Windows can hold the temp dir handle briefly after writes.
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('validateTaskRequest rejects malformed input', async () => {
  assert.throws(() => validateTaskRequest({}), MuxBotValidationError);
  assert.throws(() => validateTaskRequest({ projectId: 'p', clientRequestId: 'c', objective: '', targetMode: 'team' }), /objective or instructionArtifactId required/);
  assert.throws(() => validateTaskRequest({ projectId: 'p', clientRequestId: 'c', objective: 'x', targetMode: 'nope' }), /targetMode/);
  assert.throws(() => validateTaskRequest({ projectId: 'p', clientRequestId: 'c', objective: 'x', targetMode: 'team', selectedWorkerIds: ['a', 'a'] }), /duplicate/);
  const ok = validateTaskRequest({ projectId: 'p', clientRequestId: 'c', objective: 'x', targetMode: 'bot', targetBotId: 'b1' });
  assert.equal(ok.targetMode, 'bot');
});

test('slot vocabulary and role defaults', async () => {
  assert.equal(MANAGEMENT_SLOTS.length, 7);
  assert.equal(WORK_SLOTS.length, 8);
  assert.equal(defaultRoleFor('meeting-3'), 'advisor');
  assert.equal(defaultRoleFor('worker-4'), 'worker');
  assert.equal(defaultRoleFor('coordinator'), 'coordinator');
  assert.equal(defaultRoleFor('supervisor'), 'supervisor');
});

test('nextOfficePosition never overlaps existing rooms', async () => {
  const a = { id: 'a', projectId: 'p', revision: 1, type: 'management' as const, name: '', description: '', workflowProfile: 'custom' as const, position: { x: 0, y: 0 }, parentManagementOfficeId: null, slots: {}, enabled: true };
  const p1 = nextOfficePosition([a], 'work');
  const overlapX = Math.abs(p1.x - 0) < 640 + 96;
  const overlapY = Math.abs(p1.y - 0) < 480 + 96;
  assert.ok(!(overlapX && overlapY));
  assert.ok(p1.x % 16 === 0 && p1.y % 16 === 0);
});

test('artifact CRUD: put hashes full content, detail lists it, delete removes it', async () => {
  const { store, dir } = makeStore();
  const d = await store.createProject({ requestId: 'ra', name: 'A', templateId: 'blank' });
  const body = 'line one\nline two\n'.repeat(50);
  const a = await store.artifactPut({ projectId: d.project.id, name: 'Brief', content: body });
  assert.equal(a.kind, 'studio-instruction');
  assert.equal(a.bytes, Buffer.byteLength(body, 'utf8'));
  assert.equal(a.content, body, 'full content preserved byte-for-byte');
  assert.equal(a.sha256.length, 64);
  const detail = await store.projectDetail(d.project.id);
  assert.equal(detail.artifacts.length, 1);
  assert.equal(store.artifactContent(d.project.id, a.id)?.content, body);
  const after = await store.artifactDelete({ projectId: d.project.id, artifactId: a.id });
  assert.equal(after.artifacts.length, 0);
  assert.equal(store.artifactContent(d.project.id, a.id), undefined);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('artifact validation: empty content and unknown project rejected', async () => {
  const { store, dir } = makeStore();
  const d = await store.createProject({ requestId: 'rb', name: 'B', templateId: 'blank' });
  await assert.rejects(() => store.artifactPut({ projectId: d.project.id, name: 'x', content: '   ' }), /content required/);
  await assert.rejects(() => store.artifactPut({ projectId: 'nope', name: 'x', content: 'y' }));
  await assert.rejects(() => store.artifactDelete({ projectId: d.project.id, artifactId: 'missing' }), /not found/);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('coordinator seat accepts provider/local engines (bounded Pass-04 choice)', async () => {
  const { store, dir } = makeStore();
  const d = await store.createProject({ requestId: 'rc', name: 'C', templateId: 'blank' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  // Jev (coordinator engine) remains valid on the coordinator seat.
  const assigned = await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Coord', engineKind: 'coordinator' });
  const jev = assigned.bots.find((b) => b.name === 'Coord')!;
  assert.equal(jev.engineKind, 'coordinator');
  await store.updateBot({ projectId: d.project.id, botId: jev.id, engineKind: 'local', providerId: null, connectionId: null, modelId: null });
  const detail = await store.projectDetail(d.project.id);
  assert.equal(detail.bots.find((b) => b.id === jev.id)?.engineKind, 'local');
  // Jev must NOT land on non-coordinator seats.
  await assert.rejects(() => store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'M', engineKind: 'coordinator' }));
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('workflow profiles: createOffice accepts a profile; invalid rejected', async () => {
  const { store, dir } = makeStore();
  const d = await store.createProject({ requestId: 'rd', name: 'D', templateId: 'blank' });
  const created = await store.createOffice({ projectId: d.project.id, type: 'work', name: 'Trade', workflowProfile: 'trading' });
  assert.equal(created.offices.find((o) => o.name === 'Trade')?.workflowProfile, 'trading');
  await assert.rejects(() => store.createOffice({ projectId: d.project.id, type: 'work', name: 'Bad', workflowProfile: 'moon' }));
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
