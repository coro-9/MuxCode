// F01 boundary tests: the MuxBot provider-worker path must never emit a
// machine-wide filesystem mode. 'full' is incompatible with workspace
// containment on provider engines — the seat refuses it at assign/update/
// move AND fails closed at invoke; the wire never sees it.
//
// BEFORE (Astra): assignBot accepted provider+full and invokeProvider passed
// 'full' to setApproval → codexApprovalWire('full').sandbox =
// 'danger-full-access' with no writableRoots.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { BotInvoker, MuxBotInvokeError, type InvokeRequest } from './invoker.js';
import { codexApprovalWire } from '../providers/approval-modes.js';
import type { MuxBotAssignment } from '../../muxbot/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-perm-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

const providerBot = (policy: MuxBotAssignment['permissionPolicy']): MuxBotAssignment =>
  ({
    id: 'b1',
    projectId: 'p1',
    officeId: 'o1',
    slotKey: 'worker-1',
    roleId: 'worker',
    name: 'Prov',
    engineKind: 'provider',
    providerId: 'codex',
    providerLabel: 'Codex',
    connectionId: 'conn-1',
    accountId: 'acct-1',
    modelId: 'gpt-5',
    modelLabel: 'gpt-5',
    specialization: null,
    instructions: '',
    connectorSelection: [],
    permissionPolicy: policy,
    workspaceBinding: { kind: 'inherit' },
    enabled: true,
    createdAt: 't',
    updatedAt: 't',
    revision: 1,
  }) as MuxBotAssignment;

/** Recording coordinator double — the real invoker seam, stub transport. */
function recordingCoordinator() {
  const calls: { method: string; args: unknown[] }[] = [];
  const coord = {
    calls,
    adapter: () => ({
      connection: () => ({
        state: 'connected',
        authentication: 'signed-in',
        accountId: 'acct-1',
        accessState: 'granted',
        connectionId: 'conn-1',
      }),
    }),
    create: async () => ({ sessionId: 'sess-1', providerId: 'codex', modelId: 'gpt-5' }),
    markInternal: () => {},
    subscribe: () => () => {},
    setApproval: async (_sessionId: string, mode: string) => {
      calls.push({ method: 'setApproval', args: [mode] });
      return { requested: mode, effectiveMode: mode };
    },
    binding: () => ({}),
    send: async () => ({ text: 'ok', stopped: false }),
    context: async () => null,
    cancel: async () => {},
    decide: async () => {},
    release: async () => {},
  };
  return coord;
}

const hooks = { onDelta: () => {}, onTool: () => {}, onApproval: () => {}, onApprovalResolved: () => {}, onLimitation: () => {} };

function req(bot: MuxBotAssignment): InvokeRequest {
  return {
    invocationId: 'inv-1',
    bot,
    prompt: 'hi',
    workspacePath: 'C:/ws',
    registryProjectId: 'rp',
    scopeDir: null,
    signal: new AbortController().signal,
    hooks,
  };
}

test('F01-A: provider + full is refused at assignment (durable gate)', async () => {
  const { store, dir } = make();
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const work = d.offices.find((o) => o.type === 'work')!;
  await assert.rejects(
    () =>
      store.assignBot({
        projectId: d.project.id,
        officeId: work.id,
        slotKey: 'worker-1',
        name: 'Prov',
        engineKind: 'provider',
        providerId: 'codex',
        connectionId: 'conn-1',
        accountId: 'acct-1',
        modelId: 'gpt-5',
        connectorSelection: [],
    permissionPolicy: 'full',
      }),
    (e: unknown) => e instanceof Error && /full|permission/i.test((e as Error).message),
  );
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('F01-B: a persisted provider bot with full fails closed — setApproval never receives it', async () => {
  const coord = recordingCoordinator();
  const invoker = new BotInvoker({ providers: coord as never, local: null });
  await assert.rejects(
    () => invoker.invoke(req(providerBot('full'))),
    (e: unknown) => e instanceof MuxBotInvokeError && e.code === 'permission-unsupported',
  );
  assert.equal(
    coord.calls.filter((c) => c.method === 'setApproval').length,
    0,
    'setApproval must not be reached — the machine-wide mode dies at the boundary',
  );
});

test('F01-C: allowed provider modes are workspace-contained on the wire', async () => {
  for (const mode of ['ask', 'scoped-auto'] as const) {
    const coord = recordingCoordinator();
    const invoker = new BotInvoker({ providers: coord as never, local: null });
    const res = await invoker.invoke(req(providerBot(mode)));
    assert.equal(res.text, 'ok');
    const set = coord.calls.find((c) => c.method === 'setApproval')!;
    assert.equal(set.args[0], mode);
    // The exact Codex wire this mode produces must be workspace-scoped.
    const wire = codexApprovalWire(mode);
    assert.equal(wire.sandbox, 'workspace-write', `${mode} must stay workspace-write`);
    assert.notEqual(wire.sandbox, 'danger-full-access');
  }
});

test('F01-D: local engine keeps all four policies (Host-contained)', async () => {
  const { store, dir } = make();
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const work = d.offices.find((o) => o.type === 'work')!;
  for (const [i, policy] of (['ask', 'scoped-auto', 'full', 'readonly'] as const).entries()) {
    const detail = await store.assignBot({
      projectId: d.project.id,
      officeId: work.id,
      slotKey: `worker-${i + 1}`,
      name: `L${i}`,
      engineKind: 'local',
      connectorSelection: [],
    permissionPolicy: policy,
    });
    assert.equal(detail.bots.at(-1)!.permissionPolicy, policy);
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
