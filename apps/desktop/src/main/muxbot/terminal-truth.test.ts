// R5 regression — central terminal truth:
//  F01: accepted Bot/Office Stop binds to the job GENERATION it was issued
//       against — a dispatch claim can never erase it; zero-send stops must
//       never end 'completed'; a fresh generation never inherits stale stops.
//  F02: successful Manager synthesis is eligible ONLY when every required
//       packet is complete — evaluated BEFORE the synthesis invocation is
//       created, so ineligible cases produce zero synthesis sends/records.
//
// Boundary: real MuxBotRunner + MuxBotStore + invoker seams — the same
// production path the IPC handlers drive (stopBot/stopOffice + enabled flip).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import { BotInvoker, type InvokeRequest, type MuxBotLocalPort } from './invoker.js';
import type { MuxBotJob } from '../../muxbot/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-truth-'));
  const ws = mkdtempSync(join(tmpdir(), 'muxbot-truth-ws-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir, ws };
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, p: string, j: string): Promise<MuxBotJob> {
  const end = Date.now() + 9000;
  for (;;) {
    const { job } = await store.getJob(p, j);
    if (TERMINAL.has(job.state)) {
      await new Promise((r) => setTimeout(r, 60));
      return (await store.getJob(p, j)).job;
    }
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function cleanup(dir: string, ws: string) {
  await new Promise((r) => setTimeout(r, 250));
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
  rmSync(ws, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
}

/** Deterministic local port: counts sends, parks turns until released. */
function countingLocal() {
  let release: (() => void) | null = null;
  let released = false;
  let sends = 0;
  const port: MuxBotLocalPort = {
    ready: async () => ({ ok: true, reason: null }),
    turn: (_p, _t, threadId) => {
      sends += 1;
      return new Promise((resolve) => {
        if (released) return resolve({ id: threadId, messages: [{ role: 'assistant' as const, text: 'late' }] });
        release = () => { released = true; resolve({ id: threadId, messages: [{ role: 'assistant' as const, text: 'done' }] }); };
      });
    },
    approvals: () => [],
    decide: () => {},
  };
  return { port, get sends() { return sends; }, release: () => { released = true; release?.(); } };
}

/** Local port whose turns resolve immediately — for jobs that must complete. */
function instantLocal() {
  let sends = 0;
  const port: MuxBotLocalPort = {
    ready: async () => ({ ok: true, reason: null }),
    turn: async (_p, _t, threadId) => { sends += 1; return { id: threadId, messages: [{ role: 'assistant' as const, text: 'done' }] }; },
    approvals: () => [],
    decide: () => {},
  };
  return { port, get sends() { return sends; } };
}

function runnerFor(store: MuxBotStore, port: MuxBotLocalPort, wsDir: string) {
  return new MuxBotRunner({
    store,
    invoker: new BotInvoker({ providers: null as never, local: port }),
    coordinator: null,
    workspace: { projectPathFor: async () => wsDir },
    emit: () => {},
  });
}

async function seededSingle(store: MuxBotStore, req = 's1') {
  const d = await store.createProject({
    requestId: req, name: 'TruthCo', templateId: 'coding',
    workspaceRef: { kind: 'registry', projectId: 'rp', label: 'WS' },
  });
  const work = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-1', name: 'W1', engineKind: 'local' });
  const detail = await store.projectDetail(d.project.id);
  const bot = detail.bots.find((b) => b.name === 'W1')!;
  return { projectId: d.project.id, work, bot };
}

async function botTask(runner: MuxBotRunner, projectId: string, botId: string, req: string) {
  return runner.start({
    projectId, clientRequestId: req, objective: 'single-target work',
    targetMode: 'bot', targetOfficeId: null, targetBotId: botId, selectedWorkerIds: [], advisorIds: [],
  });
}

/** R5-F01 claim-window seam — fires `stop` while the job is inside dispatch's
 * claim window (pumping, not yet active): the exact boundary Astra probed. */
function armClaimWindowStop(store: MuxBotStore, runner: MuxBotRunner, stop: () => Promise<void>) {
  const internals = runner as unknown as { pumping: boolean; active: unknown };
  const original = store.projectDetail.bind(store);
  let fired = false;
  store.projectDetail = async (id: string) => {
    const result = await original(id);
    if (!fired && internals.pumping && internals.active === null) {
      fired = true;
      await stop();
    }
    return result;
  };
}

/** What the IPC botControl 'stop' handler does: runner.stopBot + the durable
 * enabled:false flip (ipc.ts). */
async function ipcBotStop(store: MuxBotStore, runner: MuxBotRunner, projectId: string, botId: string) {
  await runner.stopBot(projectId, botId);
  await store.updateBot({ projectId, botId, enabled: false });
}
async function ipcOfficeStop(store: MuxBotStore, runner: MuxBotRunner, projectId: string, officeId: string) {
  await runner.stopOffice(projectId, officeId);
  await store.updateOffice({ projectId, officeId, enabled: false });
}

// ── R5-F01: stop intent survives the dispatch-claim boundary ────────────────

test('R5-F01 case D bot: Stop accepted inside the dispatch-claim window ends cancelled, zero sends', async () => {
  const { store, dir, ws } = make();
  const local = countingLocal();
  const runner = runnerFor(store, local.port, ws);
  const { projectId, bot } = await seededSingle(store);
  armClaimWindowStop(store, runner, () => ipcBotStop(store, runner, projectId, bot.id));
  const job = await botTask(runner, projectId, bot.id, 'r5d-bot');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'cancelled', `claim-window Bot Stop must cancel, not complete (got ${done.state})`);
  assert.equal(local.sends, 0, 'TURN_SEND_COUNT must be 0 — no turn was ever sent');
  const inv = (await store.rawData()).invocations.filter((i) => i.jobId === job.id);
  assert.ok(inv.every((i) => i.status === 'cancelled'), `invocations must be cancelled (${inv.map((i) => i.status)})`);
  const exec = done.route.find((s) => s.stage === 'execute')!;
  assert.notEqual(exec.status, 'completed');
  await cleanup(dir, ws);
});

test('R5-F01 case D office: Stop accepted inside the dispatch-claim window ends cancelled, zero sends', async () => {
  const { store, dir, ws } = make();
  const local = countingLocal();
  const runner = runnerFor(store, local.port, ws);
  const { projectId, work } = await seededSingle(store, 's2');
  armClaimWindowStop(store, runner, () => ipcOfficeStop(store, runner, projectId, work.id));
  const job = await botTask(runner, projectId, (await store.projectDetail(projectId)).bots[0].id, 'r5d-off');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'cancelled', `claim-window Office Stop must cancel (got ${done.state})`);
  assert.equal(local.sends, 0);
  await cleanup(dir, ws);
});

test('R5-F01 case D bot: runner-level stopBot (no enabled flip) inside claim window still ends cancelled', async () => {
  const { store, dir, ws } = make();
  const local = countingLocal();
  const runner = runnerFor(store, local.port, ws);
  const { projectId, bot } = await seededSingle(store, 's3');
  armClaimWindowStop(store, runner, () => runner.stopBot(projectId, bot.id));
  const job = await botTask(runner, projectId, bot.id, 'r5d-bot-pure');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'cancelled', `pure stopBot inside claim window must cancel (got ${done.state})`);
  assert.equal(local.sends, 0, 'the pre-send fence must suppress the turn');
  const inv = (await store.rawData()).invocations.filter((i) => i.jobId === job.id);
  assert.ok(inv.every((i) => i.status === 'cancelled'));
  await cleanup(dir, ws);
});

test('R5-F01 case A: stop accepted while the job sits queued BEHIND a running job ends cancelled', async () => {
  const { store, dir, ws } = make();
  const local = countingLocal();
  const runner = runnerFor(store, local.port, ws);
  const { projectId, bot } = await seededSingle(store, 's4');
  const first = await botTask(runner, projectId, bot.id, 'r5a-first'); // occupies the runner
  const second = await botTask(runner, projectId, bot.id, 'r5a-second'); // sits queued
  // Stop lands while job two is fully queued (no claim started).
  await runner.stopBot(projectId, bot.id);
  await store.updateBot({ projectId, botId: bot.id, enabled: false });
  local.release();
  const doneFirst = await untilTerminal(store, projectId, first.id);
  const doneSecond = await untilTerminal(store, projectId, second.id);
  assert.equal(doneFirst.state, 'cancelled', 'the stop binds to the live generation too');
  assert.equal(doneSecond.state, 'cancelled', `queued-generation stop must not complete (got ${doneSecond.state})`);
  const inv = (await store.rawData()).invocations.filter((i) => i.jobId === second.id);
  assert.ok(inv.every((i) => i.status === 'cancelled'));
  await cleanup(dir, ws);
});

/** Wait for session/invocation setup: invocation row persisted + job owns an
 * activeInvocationId + the turn was sent — the Case C race window. */
async function untilInvocationLive(store: MuxBotStore, p: string, j: string, sends: () => number) {
  const end = Date.now() + 9000;
  for (;;) {
    const { job } = await store.getJob(p, j);
    const inv = (await store.rawData()).invocations.filter((i) => i.jobId === j);
    if (job.activeInvocationId !== null && inv.length > 0 && sends() > 0) return;
    if (Date.now() > end) throw new Error('timeout waiting for invocation setup');
    await new Promise((r) => setTimeout(r, 15));
  }
}

test('R5-F01 case C bot: Stop accepted while the invocation is in-flight (before useful output) ends cancelled', async () => {
  const { store, dir, ws } = make();
  const local = countingLocal();
  const runner = runnerFor(store, local.port, ws);
  const { projectId, bot } = await seededSingle(store, 's6');
  const job = await botTask(runner, projectId, bot.id, 'r5c-bot');
  await untilInvocationLive(store, projectId, job.id, () => local.sends);
  await ipcBotStop(store, runner, projectId, bot.id);
  local.release(); // the cancelled session returns — fenced as stopped
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'cancelled', `stop after invocation setup must cancel, not complete (got ${done.state})`);
  assert.equal(local.sends, 1, 'the turn WAS sent — this window is post-send');
  const inv = (await store.rawData()).invocations.filter((i) => i.jobId === job.id);
  assert.equal(inv.length, 1);
  assert.equal(inv[0].status, 'cancelled');
  await cleanup(dir, ws);
});

test('R5-F01 case C office: Stop accepted while the invocation is in-flight (before useful output) ends cancelled', async () => {
  const { store, dir, ws } = make();
  const local = countingLocal();
  const runner = runnerFor(store, local.port, ws);
  const { projectId, work } = await seededSingle(store, 's7');
  const bot = (await store.projectDetail(projectId)).bots[0];
  const job = await botTask(runner, projectId, bot.id, 'r5c-off');
  await untilInvocationLive(store, projectId, job.id, () => local.sends);
  await ipcOfficeStop(store, runner, projectId, work.id);
  local.release();
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'cancelled', `office stop after invocation setup must cancel (got ${done.state})`);
  assert.equal(local.sends, 1);
  const inv = (await store.rawData()).invocations.filter((i) => i.jobId === job.id);
  assert.ok(inv.every((i) => i.status === 'cancelled'));
  await cleanup(dir, ws);
});

/** R6-F01 paused-generation seam: a Blocker job holds the runner while the
 * target job queues; Stop binds to the queued generation; the job is then
 * PAUSED (retained, non-terminal) — its control record must stay scoped to
 * that generation and never suppress a fresh job after explicit re-enable. */
function blockerLocal() {
  let n = 0;
  let release: (() => void) | null = null;
  const port: MuxBotLocalPort = {
    ready: async () => ({ ok: true, reason: null }),
    turn: (_p, _t, threadId) => {
      const k = ++n;
      if (k === 1) return new Promise((resolve) => { release = () => resolve({ id: threadId, messages: [{ role: 'assistant' as const, text: 'blocker done' }] }); });
      return Promise.resolve({ id: threadId, messages: [{ role: 'assistant' as const, text: 'fresh ran' }] });
    },
    approvals: () => [],
    decide: () => {},
  };
  return { port, get sends() { return n; }, release: () => release?.() };
}

async function seededWithBlocker(store: MuxBotStore) {
  const { projectId, work, bot } = await seededSingle(store, 'r6');
  const d2 = await store.createOffice({ projectId, type: 'work', name: 'Blocker office' });
  const offB = d2.offices.find((o) => o.name === 'Blocker office')!;
  await store.assignBot({ projectId, officeId: offB.id, slotKey: 'worker-1', name: 'Blocker', engineKind: 'local' });
  const blocker = (await store.projectDetail(projectId)).bots.find((b) => b.name === 'Blocker')!;
  return { projectId, work, bot, offB, blocker };
}

const controlsOf = (runner: MuxBotRunner, jobId: string) =>
  (runner as unknown as { controls: Map<string, { stoppedBots: Set<string>; stoppedOffices: Set<string> }> }).controls.get(jobId);

for (const scope of ['bot', 'office'] as const) {
  test(`R6-F01 ${scope}: a PAUSED old generation's ${scope} Stop must not suppress a fresh job after re-enable`, async () => {
    const { store, dir, ws } = make();
    const local = blockerLocal();
    const runner = runnerFor(store, local.port, ws);
    const { projectId, work, bot, offB, blocker } = await seededWithBlocker(store);
    // Blocker occupies the runner; 'old' queues behind it.
    const blockerJob = await botTask(runner, projectId, blocker.id, 'r6-blocker-' + scope);
    const end = Date.now() + 9000;
    while (local.sends < 1) { if (Date.now() > end) throw new Error('blocker turn never sent'); await new Promise((r) => setTimeout(r, 15)); }
    const oldJob = await botTask(runner, projectId, bot.id, 'r6-old-' + scope);
    // Stop the target while 'old' is queued → binds to old's generation.
    if (scope === 'bot') await ipcBotStop(store, runner, projectId, bot.id);
    else await ipcOfficeStop(store, runner, projectId, work.id);
    // Pause 'old' while queued — retained, NOT cancelled, record survives.
    await runner.pause(projectId, oldJob.id);
    // Explicit re-enable via the product reset path.
    if (scope === 'bot') await store.updateBot({ projectId, botId: bot.id, enabled: true });
    else await store.updateOffice({ projectId, officeId: work.id, enabled: true });
    // Fresh generation on the same target.
    const fresh = await botTask(runner, projectId, bot.id, 'r6-fresh-' + scope);
    local.release(); // blocker turn resolves → queue drains → fresh runs
    const doneBlocker = await untilTerminal(store, projectId, blockerJob.id);
    const doneFresh = await untilTerminal(store, projectId, fresh.id);
    const doneOld = (await store.getJob(projectId, oldJob.id)).job;
    // The old generation stays paused with its own record — no poisoning.
    assert.equal(doneOld.state, 'paused', `old generation must remain paused (got ${doneOld.state})`);
    const oldCtl = controlsOf(runner, oldJob.id);
    const stale = scope === 'bot' ? oldCtl?.stoppedBots.has(bot.id) : oldCtl?.stoppedOffices.has(work.id);
    assert.equal(stale, true, 'old generation retains its own Stop truth');
    // Fresh job: new generation, no inherited stop, real execution.
    assert.notEqual(doneFresh.id, doneOld.id, 'fresh job is a NEW generation');
    const freshCtl = controlsOf(runner, fresh.id);
    const inherited = scope === 'bot' ? freshCtl?.stoppedBots.has(bot.id) === true : freshCtl?.stoppedOffices.has(work.id) === true;
    assert.equal(inherited ?? false, false, 'fresh generation must not inherit stale Stop');
    assert.equal(doneFresh.state, 'completed', `fresh job must actually run and complete (got ${doneFresh.state})`);
    const exec = doneFresh.route.find((s) => s.stage === 'execute')!;
    assert.equal(exec.status, 'completed', 'execute step really ran — not the old false-completed+skipped shape');
    assert.ok(local.sends >= 2, `fresh job must send a real turn (sends=${local.sends})`);
    assert.equal(doneBlocker.state, 'completed');
    await cleanup(dir, ws);
  });
}

test('R6-F01 negative: a CURRENT-generation stop on the fresh job still cancels it (old paused record does not weaken live stops)', async () => {
  const { store, dir, ws } = make();
  const local = blockerLocal();
  const runner = runnerFor(store, local.port, ws);
  const { projectId, work, bot, blocker } = await seededWithBlocker(store);
  const blockerJob = await botTask(runner, projectId, blocker.id, 'r6n-blocker');
  const end = Date.now() + 9000;
  while (local.sends < 1) { if (Date.now() > end) throw new Error('blocker turn never sent'); await new Promise((r) => setTimeout(r, 15)); }
  const oldJob = await botTask(runner, projectId, bot.id, 'r6n-old');
  await ipcOfficeStop(store, runner, projectId, work.id);
  await runner.pause(projectId, oldJob.id);
  await store.updateOffice({ projectId, officeId: work.id, enabled: true });
  const fresh = await botTask(runner, projectId, bot.id, 'r6n-fresh');
  // Now stop the target FOR the fresh generation (queued behind blocker).
  await ipcBotStop(store, runner, projectId, bot.id);
  local.release();
  const doneFresh = await untilTerminal(store, projectId, fresh.id);
  assert.equal(doneFresh.state, 'cancelled', `a stop bound to the fresh generation must still cancel it (got ${doneFresh.state})`);
  const doneOld = (await store.getJob(projectId, oldJob.id)).job;
  assert.equal(doneOld.state, 'paused');
  await cleanup(dir, ws);
});

test('R5-F01 case E: a NEW job after explicit re-enable inherits NO stale stop intent', async () => {
  const { store, dir, ws } = make();
  const local = countingLocal();
  const runner = runnerFor(store, local.port, ws);
  const { projectId, bot } = await seededSingle(store, 's5');
  armClaimWindowStop(store, runner, () => ipcBotStop(store, runner, projectId, bot.id));
  const first = await botTask(runner, projectId, bot.id, 'r5e-first');
  const doneFirst = await untilTerminal(store, projectId, first.id);
  assert.equal(doneFirst.state, 'cancelled');
  // Explicit re-enable — the botControl 'run' path.
  await store.updateBot({ projectId, botId: bot.id, enabled: true });
  local.release();
  const second = await botTask(runner, projectId, bot.id, 'r5e-second');
  const doneSecond = await untilTerminal(store, projectId, second.id);
  assert.equal(doneSecond.state, 'completed', `a fresh generation must not inherit stale Stop (got ${doneSecond.state})`);
  assert.ok(local.sends >= 1, 'the re-enabled seat must actually run');
  await cleanup(dir, ws);
});

// ── R5-F02: Manager synthesis eligibility is gated BEFORE invocation ────────

class PlanInvoker {
  calls: InvokeRequest[] = [];
  planText = '';
  failFor = new Set<string>();
  stopBotFor: { name: string; runner: MuxBotRunner; projectId: string; botId: string } | null = null;
  disableOnCall: { afterBot: string; runner: MuxBotRunner; projectId: string; botId: string } | null = null;
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    if (this.stopBotFor !== null && req.bot.name === this.stopBotFor.name) {
      const s = this.stopBotFor;
      this.stopBotFor = null;
      await s.runner.stopBot(s.projectId, s.botId);
      return { text: 'partial-cancel', stopped: true, providerSessionId: null, providerRunId: null };
    }
    if (this.failFor.has(req.bot.name)) throw new Error(`${req.bot.name} transport failure`);
    const text = req.bot.slotKey === 'manager' && this.planText !== '' && this.calls.filter((c) => c.bot.name === 'Morgan').length === 1
      ? this.planText
      : `done:${req.bot.name}`;
    // Post-turn seat removal: simulates botControl stop (stopBot + enabled
    // flip) landing between Patch's invoke and Bolt's step.
    if (this.disableOnCall !== null && req.bot.name === this.disableOnCall.afterBot) {
      const d = this.disableOnCall;
      this.disableOnCall = null;
      await d.runner.stopBot(d.projectId, d.botId);
      const store2 = (d.runner as unknown as { deps: { store: MuxBotStore } }).deps.store;
      await store2.updateBot({ projectId: d.projectId, botId: d.botId, enabled: false });
    }
    return { text, stopped: false, providerSessionId: null, providerRunId: null };
  }
  async cancel() {}
  async decide() {}
  async preflight() {}
}

class ScriptCoordinator {
  async choose(input: { options: readonly { id: string }[] }) {
    return { choice: input.options[0].id, confidence: 0.9, model: 'jev', latencyMs: 1, inputTokens: null, outputTokens: null };
  }
}

async function seededMulti(store: MuxBotStore, staffB = true) {
  const d = await store.createProject({ requestId: 'r5m', name: 'SynthCo', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const officeA = d.offices.find((o) => o.type === 'work')!;
  const d2 = await store.createOffice({ projectId: d.project.id, type: 'work', name: 'Verification' });
  const officeB = d2.offices.find((o) => o.name === 'Verification')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: officeA.id, slotKey: 'worker-1', name: 'Patch', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: officeA.id, slotKey: 'worker-2', name: 'Bolt', engineKind: 'local' });
  if (staffB) await store.assignBot({ projectId: d.project.id, officeId: officeB.id, slotKey: 'worker-1', name: 'Kit', engineKind: 'local' });
  return { projectId: d.project.id, mgmt, officeA, officeB };
}

function pkt(taskId: string, officeId: string, required: boolean, dependsOnTaskIds: string[]) {
  return { taskId, title: `${taskId} packet`, instructions: 'do the work', allowedOfficeIds: [officeId], preferredOfficeId: officeId, required, dependsOnTaskIds, completionCriteria: [] };
}
function plan(packets: unknown[]): string {
  return JSON.stringify({ objective: 'synth test', acceptanceCriteria: [], packets });
}

async function teamJob(runner: MuxBotRunner, projectId: string, req: string) {
  return runner.start({
    projectId, clientRequestId: req, objective: 'studio run',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });
}

async function synthProof(store: MuxBotStore, projectId: string, jobId: string) {
  const data = await store.rawData();
  const summarizeInvocations = data.invocations.filter((i) => i.jobId === jobId && i.stage === 'summarize');
  return {
    created: summarizeInvocations.length,
    completed: summarizeInvocations.filter((i) => i.status === 'completed').length,
  };
}

const singleRequiredPacket = (officeId: string) => plan([pkt('required', officeId, true, [])]);

test('R5-F02 case 1/6: required worker cancelled in a dependency-free required packet — zero synthesis created/sent', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = new MuxBotRunner({ store, invoker: invoker as unknown as BotInvoker, coordinator: new ScriptCoordinator() as never, workspace: { projectPathFor: async () => dir }, emit: () => {} });
  const { projectId, officeA } = await seededMulti(store);
  const bolt = (await store.projectDetail(projectId)).bots.find((b) => b.name === 'Bolt')!;
  invoker.stopBotFor = { name: 'Bolt', runner, projectId, botId: bolt.id };
  invoker.planText = singleRequiredPacket(officeA.id);
  const job = await teamJob(runner, projectId, 'r5s-c1');
  const done = await untilTerminal(store, projectId, job.id);
  const morgan = invoker.calls.filter((c) => c.bot.name === 'Morgan');
  assert.equal(morgan.length, 1, `successful synthesis must never run — Manager calls: ${morgan.length}`);
  const proof = await synthProof(store, projectId, job.id);
  assert.equal(proof.created, 0, 'MANAGER_SYNTHESIS_INVOCATION_CREATED must be 0');
  const summarize = done.route.find((s) => s.stage === 'summarize')!;
  assert.equal(summarize.status, 'skipped', 'synthesis withheld before invocation creation');
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'required-packet-missing');
  await cleanup(dir, dir);
});

test('R5-F02 case 2: required worker stopped (IPC-equivalent enabled flip) — zero synthesis', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = new MuxBotRunner({ store, invoker: invoker as unknown as BotInvoker, coordinator: new ScriptCoordinator() as never, workspace: { projectPathFor: async () => dir }, emit: () => {} });
  const { projectId, officeA } = await seededMulti(store);
  const bolt = (await store.projectDetail(projectId)).bots.find((b) => b.name === 'Bolt')!;
  // Stop lands after Patch's invoke returns but before Bolt's step runs —
  // the seat-vacated path marks the required step skipped.
  invoker.disableOnCall = { afterBot: 'Patch', runner, projectId, botId: bolt.id };
  invoker.planText = singleRequiredPacket(officeA.id);
  const job = await teamJob(runner, projectId, 'r5s-c2');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Morgan').length, 1, 'synthesis must not run');
  assert.equal((await synthProof(store, projectId, job.id)).created, 0);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'required-packet-missing');
  await cleanup(dir, dir);
});

test('R5-F02 case 3: required worker failed — zero synthesis', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = new MuxBotRunner({ store, invoker: invoker as unknown as BotInvoker, coordinator: new ScriptCoordinator() as never, workspace: { projectPathFor: async () => dir }, emit: () => {} });
  const { projectId, officeA } = await seededMulti(store);
  invoker.failFor.add('Bolt');
  invoker.planText = singleRequiredPacket(officeA.id);
  const job = await teamJob(runner, projectId, 'r5s-c3');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Morgan').length, 1);
  assert.equal((await synthProof(store, projectId, job.id)).created, 0);
  assert.equal(done.state, 'failed');
  await cleanup(dir, dir);
});

test('R5-F02 case 4: two required packets — second partial/cancelled — zero synthesis', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = new MuxBotRunner({ store, invoker: invoker as unknown as BotInvoker, coordinator: new ScriptCoordinator() as never, workspace: { projectPathFor: async () => dir }, emit: () => {} });
  const { projectId, officeA, officeB } = await seededMulti(store);
  const kit = (await store.projectDetail(projectId)).bots.find((b) => b.name === 'Kit')!;
  invoker.stopBotFor = { name: 'Kit', runner, projectId, botId: kit.id };
  invoker.planText = plan([pkt('a-work', officeA.id, true, []), pkt('b-work', officeB.id, true, ['a-work'])]);
  const job = await teamJob(runner, projectId, 'r5s-c4');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Morgan').length, 1, 'synthesis withheld on partial required packet');
  assert.equal((await synthProof(store, projectId, job.id)).created, 0);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'required-packet-missing');
  await cleanup(dir, dir);
});

test('R5-F02 case 5: required packet missing entirely — zero synthesis', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = new MuxBotRunner({ store, invoker: invoker as unknown as BotInvoker, coordinator: new ScriptCoordinator() as never, workspace: { projectPathFor: async () => dir }, emit: () => {} });
  const { projectId, officeA, officeB } = await seededMulti(store, false); // office B unstaffed
  invoker.planText = plan([pkt('a-work', officeA.id, true, []), pkt('b-work', officeB.id, true, [])]);
  const job = await teamJob(runner, projectId, 'r5s-c5');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Morgan').length, 1);
  assert.equal((await synthProof(store, projectId, job.id)).created, 0);
  assert.equal(done.state, 'failed');
  await cleanup(dir, dir);
});

test('R5-F02 case 7: all required work succeeds — exactly one synthesis runs', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = new MuxBotRunner({ store, invoker: invoker as unknown as BotInvoker, coordinator: new ScriptCoordinator() as never, workspace: { projectPathFor: async () => dir }, emit: () => {} });
  const { projectId, officeA } = await seededMulti(store);
  invoker.planText = singleRequiredPacket(officeA.id);
  const job = await teamJob(runner, projectId, 'r5s-c7');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(invoker.calls.filter((c) => c.bot.name === 'Morgan').length, 2, 'plan + one final synthesis');
  const proof = await synthProof(store, projectId, job.id);
  assert.equal(proof.created, 1);
  assert.equal(proof.completed, 1, 'the eligible synthesis completes');
  assert.equal(done.state, 'completed');
  await cleanup(dir, dir);
});

test('R5-F02 case 8: only explicitly-OPTIONAL packets may be incomplete — synthesis still runs', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = new MuxBotRunner({ store, invoker: invoker as unknown as BotInvoker, coordinator: new ScriptCoordinator() as never, workspace: { projectPathFor: async () => dir }, emit: () => {} });
  const { projectId, officeA, officeB } = await seededMulti(store);
  const kit = (await store.projectDetail(projectId)).bots.find((b) => b.name === 'Kit')!;
  invoker.stopBotFor = { name: 'Kit', runner, projectId, botId: kit.id };
  // Kit's packet is OPTIONAL (office B); the required packet (office A, both
  // workers) must still complete. Optionality is explicit in the plan.
  invoker.planText = plan([
    pkt('required', officeA.id, true, []),
    pkt('optional-extra', officeB.id, false, []),
  ]);
  const job = await teamJob(runner, projectId, 'r5s-c8');
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed', `required packet complete — optional partial may not block (got ${done.state})`);
  assert.ok((await synthProof(store, projectId, job.id)).completed === 1, 'synthesis ran once on the completed required set');
  await cleanup(dir, dir);
});
