// F02 boundary tests: stopBot/stopOffice call invoker.cancel(invocationId) —
// a local MU-1 invocation must actually abort its in-flight turn and a late
// result must be fenced as stopped, not returned as a success.
//
// BEFORE (Astra): invoker.cancel only reached provider sessions; the local
// branch assumed the runner's JOB AbortSignal was aborted. Probe showed
// aborted=false, stopped=false, result=LATE.

import test from 'node:test';
import assert from 'node:assert/strict';
import { BotInvoker, type InvokeRequest, type MuxBotLocalPort } from './invoker.js';
import type { MuxBotAssignment } from '../../muxbot/contracts.js';

const localBot = (): MuxBotAssignment =>
  ({
    id: 'b1',
    projectId: 'p1',
    officeId: 'o1',
    slotKey: 'worker-1',
    roleId: 'worker',
    name: 'Loc',
    engineKind: 'local',
    providerId: null,
    providerLabel: null,
    connectionId: null,
    accountId: null,
    modelId: null,
    modelLabel: null,
    specialization: null,
    instructions: '',
    connectorSelection: [],
    permissionPolicy: 'full',
    workspaceBinding: { kind: 'inherit' },
    enabled: true,
    createdAt: 't',
    updatedAt: 't',
    revision: 1,
  }) as MuxBotAssignment;

const hooks = { onDelta: () => {}, onTool: () => {}, onApproval: () => {}, onApprovalResolved: () => {}, onLimitation: () => {} };

/** Deterministic local port: parks inside turn() until released, records the
 * AbortSignal it was handed, and returns a LATE successful result — the exact
 * shape of Astra's probe. It deliberately never looks at the signal itself so
 * only a real abort wired by the invoker can stop it. */
function waitingLocal() {
  let release: (() => void) | null = null;
  let captured: AbortSignal | null = null;
  const port: MuxBotLocalPort = {
    ready: async () => ({ ok: true, reason: null }),
    turn: (_projectId, _text, threadId, signal) => {
      captured = signal;
      return new Promise((resolve) => {
        release = () =>
          resolve({
            id: threadId,
            messages: [{ role: 'assistant', text: 'LATE RESULT — turn kept running after stop' }],
          });
      });
    },
    approvals: () => [],
    decide: () => {},
  };
  return {
    port,
    get signal() { return captured; },
    release: () => release?.(),
    signalSeen: () => new Promise<void>((r) => {
      const t = setInterval(() => { if (captured !== null) { clearInterval(t); r(); } }, 5);
    }),
  };
}

function req(bot: MuxBotAssignment, signal: AbortSignal): InvokeRequest {
  return {
    invocationId: 'inv-stop',
    bot,
    prompt: 'work',
    workspacePath: null,
    registryProjectId: 'rp',
    scopeDir: null,
    signal,
    hooks,
  };
}

test('F02-A: cancel(invocationId) aborts the local turn signal (real invoker seam)', async () => {
  const local = waitingLocal();
  const invoker = new BotInvoker({ providers: null as never, local: local.port });
  const jobSignal = new AbortController(); // NOT aborted — seat-level stop must not kill the job
  const pending = invoker.invoke(req(localBot(), jobSignal.signal));
  await local.signalSeen();
  await invoker.cancel('inv-stop');
  assert.equal(local.signal!.aborted, true, 'the turn must receive a signal that aborts on invocation cancel');
  assert.equal(jobSignal.signal.aborted, false, 'job signal must NOT abort for a seat-level stop');
  local.release();
  const res = await pending;
  assert.equal(res.stopped, true, 'late result after abort must be fenced as stopped');
});

test('F02-B: job-level abort also aborts the local turn signal', async () => {
  const local = waitingLocal();
  const invoker = new BotInvoker({ providers: null as never, local: local.port });
  const jobSignal = new AbortController();
  const pending = invoker.invoke(req(localBot(), jobSignal.signal));
  await local.signalSeen();
  jobSignal.abort();
  assert.equal(local.signal!.aborted, true, 'job cancel must still reach the local turn');
  local.release();
  const res = await pending;
  assert.equal(res.stopped, true);
});

test('F02-C: a completed local turn is NOT stopped (no false cancel)', async () => {
  const port: MuxBotLocalPort = {
    ready: async () => ({ ok: true, reason: null }),
    turn: async (_p, _t, threadId) => ({ id: threadId, messages: [{ role: 'assistant', text: 'done' }] }),
    approvals: () => [],
    decide: () => {},
  };
  const invoker = new BotInvoker({ providers: null as never, local: port });
  const res = await invoker.invoke(req(localBot(), new AbortController().signal));
  assert.equal(res.stopped, false);
  assert.equal(res.text, 'done');
});
