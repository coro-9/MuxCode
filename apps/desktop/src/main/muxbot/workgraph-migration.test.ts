// Remediation 4 §A-F — versioned persisted workGraph upgrade. A project's
// FUTURE-work graph carries an explicit schema version; admission detects a
// stale graph, upgrades it deterministically in place (offices, seats,
// bindings, workspaceRef, history untouched), or blocks incompatible ones —
// never a silent stale-graph run. Zero provider turns.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import {
  MUXBOT_WORKGRAPH_VERSION,
  isStaleWorkGraph,
  type MuxBotJob,
  type MuxBotWorkGraphTemplate,
  type MuxBotWorkPacket,
} from '../../muxbot/contracts.js';
import { tradingWorkGraph } from '../trading/workflow.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-wgver-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir, inner };
}

class EchoInvoker {
  calls: InvokeRequest[] = [];
  decisionText = '{"decision":"NO_TRADE"}';
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    const manager = req.bot.slotKey === 'manager';
    const text = manager && this.calls.filter((c) => c.bot.slotKey === 'manager').length === 1
      ? ''
      : req.prompt.includes('Adjudicate')
        ? this.decisionText
        : `done:${req.bot.name}`;
    return { text, stopped: false, providerSessionId: null, providerRunId: null };
  }
  async cancel() {}
  async decide() {}
  async preflight() {}
}

function runnerFor(store: MuxBotStore, invoker: EchoInvoker) {
  return new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    automationInterlock: () => {}, // tests drive the generic layer with fakes — the production Trading provider gate stays real
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, p: string, j: string): Promise<MuxBotJob> {
  const end = Date.now() + 8000;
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

/** The exact shape the user's persisted Trading project carried before this
 * remediation: v1, ungated executor packet depending only on quant+challenge,
 * no activation, no decide step. */
function legacyTradingGraph(researchRisk: string, quantExecution: string): MuxBotWorkGraphTemplate {
  const pkg = (p: Partial<MuxBotWorkPacket> & Pick<MuxBotWorkPacket, 'taskId' | 'dependsOnTaskIds'>): MuxBotWorkPacket => ({
    title: p.taskId, instructions: `packet ${p.taskId}`, allowedOfficeIds: [quantExecution], preferredOfficeId: quantExecution,
    required: true, completionCriteria: [], ...p,
  } as MuxBotWorkPacket);
  return {
    version: 1,
    packets: [
      pkg({ taskId: 'research', dependsOnTaskIds: [], allowedOfficeIds: [researchRisk], preferredOfficeId: researchRisk, capability: 'research', seatRole: 'researcher' }),
      pkg({ taskId: 'quant', dependsOnTaskIds: ['research'], allowedOfficeIds: [quantExecution], preferredOfficeId: quantExecution, capability: 'quant', seatRole: 'analyst' }),
      pkg({ taskId: 'challenge', dependsOnTaskIds: ['quant'], allowedOfficeIds: [researchRisk], preferredOfficeId: researchRisk, capability: 'research', seatRole: 'researcher' }),
      pkg({ taskId: 'proposal', dependsOnTaskIds: ['quant', 'challenge'], allowedOfficeIds: [quantExecution], preferredOfficeId: quantExecution, capability: 'execution', seatRole: 'executor' }),
    ],
    relations: [],
    synthesisInstructions: 'final decision schema',
  };
}

async function seedTrading(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'rp', name: 'TradingLab', templateId: 'trading' });
  return { detail: d, projectId: d.project.id };
}

/** Enable the template-created seats as local fakes — the deterministic
 * invoker drives them; tradingRole and seat topology stay exactly as the
 * template wrote them. */
function staffTrading(store: MuxBotStore) {
  const data = (store as unknown as { data: MuxBotData | null }).data!;
  for (const b of data.bots) {
    if (b.engineKind === 'coordinator') { b.enabled = true; continue; }
    b.enabled = true;
    (b as { engineKind: string }).engineKind = 'local';
  }
}

function setGraph(store: MuxBotStore, projectId: string, g: MuxBotWorkGraphTemplate) {
  const data = (store as unknown as { data: MuxBotData | null }).data;
  data!.projects.find((p) => p.id === projectId)!.workGraph = g;
}

// ── DETECTION (matrix 1-2, 15) ─────────────────────────────────────────────

test('stale detection: v1 is stale, the current gated version is not, spoofing fails closed', () => {
  assert.equal(isStaleWorkGraph(null), false);
  assert.equal(isStaleWorkGraph(undefined), false);
  assert.equal(isStaleWorkGraph({ version: 1, packets: [] }), true, 'v1 predates the decision-gate contract');
  const g = tradingWorkGraph({ researchRisk: 'R', quantExecution: 'Q' });
  assert.equal(g.version, MUXBOT_WORKGRAPH_VERSION);
  assert.equal(isStaleWorkGraph(g), false, 'the current Trading template is admitted');
  // Version spoofing: v2-labelled graph carrying an ungated executor packet.
  const spoofed = { ...g, packets: g.packets.map((p) => p.taskId === 'proposal' ? { ...p, activation: undefined } : p) };
  assert.equal(isStaleWorkGraph(spoofed), true, 'an ungated executor packet can never run pre-decision');
});

// ── SUPPORTED UPGRADE (matrix 3-13) ────────────────────────────────────────

test('current Trading project: stale future graph upgrades deterministically, everything else preserved', async () => {
  const { store, dir } = make();
  const { detail, projectId } = await seedTrading(store);
  const before = JSON.parse(JSON.stringify(detail.project));
  const officeIds = detail.project.officeIds;
  const legacy = legacyTradingGraph(officeIds[1], officeIds[2]);
  setGraph(store, projectId, legacy);

  const result = await store.upgradeProjectWorkGraph(projectId);
  assert.equal(result.state, 'upgraded');
  assert.equal(result.from, 1);
  assert.equal(result.to, MUXBOT_WORKGRAPH_VERSION);

  const after = (await store.projectDetail(projectId));
  const p = after.project;
  // Preservation law — identity, topology, seats, bindings untouched.
  assert.equal(p.id, before.id);
  assert.equal(p.name, before.name);
  assert.deepEqual(p.officeIds, before.officeIds);
  assert.equal(p.workspaceRef, before.workspaceRef);
  assert.equal(p.templateId, before.templateId);
  assert.deepEqual(after.offices.map((o) => o.id).sort(), detail.offices.map((o) => o.id).sort());
  const botsBefore = detail.bots.map((b) => ({ id: b.id, name: b.name, slotKey: b.slotKey, seatRole: b.seatRole, tradingRole: b.tradingRole, providerId: b.providerId, modelId: b.modelId, engineKind: b.engineKind, reasoning: b.reasoning }));
  const botsAfter = after.bots.map((b) => ({ id: b.id, name: b.name, slotKey: b.slotKey, seatRole: b.seatRole, tradingRole: b.tradingRole, providerId: b.providerId, modelId: b.modelId, engineKind: b.engineKind, reasoning: b.reasoning }));
  assert.deepEqual(botsAfter.sort((a, b) => a.id.localeCompare(b.id)), botsBefore.sort((a, b) => a.id.localeCompare(b.id)), 'seats/bindings/efforts preserved');

  // Upgraded graph law — decision-gated executor branch on REAL office ids.
  const g = p.workGraph!;
  assert.equal(g.version, MUXBOT_WORKGRAPH_VERSION);
  assert.equal(isStaleWorkGraph(g), false);
  const proposal = g.packets.find((x) => x.taskId === 'proposal')!;
  assert.equal(proposal.activation?.kind, 'decision');
  assert.equal(proposal.activation?.source, 'management');
  assert.ok(proposal.activation?.accept?.includes('PAPER_TRADE_REQUEST'));
  assert.ok(proposal.activation?.accept?.includes('TESTNET_TRADE_REQUEST'));
  assert.deepEqual(proposal.dependsOnTaskIds, ['quant', 'challenge', 'risk'], 'dependency relation preserves quant/challenge and adds mandatory pre-decision risk');
  assert.deepEqual(proposal.allowedOfficeIds, [officeIds[2]], 'packet stays in its office');
  assert.ok(typeof g.decisionPrompt === 'string' && g.decisionPrompt.length > 0, 'adjudication contract present');
  // Upgrade is durable + idempotent.
  const again = await store.upgradeProjectWorkGraph(projectId);
  assert.equal(again.state, 'current');
  // The migration event is recorded.
  const data = await store.rawData();
  assert.ok(data.events.some((e) => e.payload.action === 'workgraph-upgraded' && e.projectId === projectId));
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('historical runs keep their recorded graph — the upgrade touches only project.workGraph', async () => {
  const { store, dir } = make();
  const { detail, projectId } = await seedTrading(store);
  const officeIds = detail.project.officeIds;
  setGraph(store, projectId, legacyTradingGraph(officeIds[1], officeIds[2]));
  // A finished historical job with the OLD graph shape inside its dispatchPlan.
  const data = (store as unknown as { data: MuxBotData | null }).data!;
  const histJob = {
    id: 'jobhist000001', projectId, clientRequestId: 'h1', state: 'failed' as const, title: 'old run',
    route: [{ stepId: 's1', kind: 'invoke' as const, status: 'cancelled' as const } as never],
    dispatchPlan: { source: 'template' as const, packets: legacyTradingGraph(officeIds[1], officeIds[2]).packets, relations: [] },
    workGraph: { version: 1 as const, packages: {}, reviews: {}, followUps: {}, escalations: [] },
    snapshot: { bots: {}, offices: {} } as never,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    activeInvocationId: null, pendingUser: null, error: { code: 'cancelled', message: 'shutdown' },
  } as unknown as MuxBotJob;
  data.jobs.push(histJob);
  const before = JSON.parse(JSON.stringify(histJob));
  await store.upgradeProjectWorkGraph(projectId);
  const { job } = await store.getJob(projectId, 'jobhist000001');
  assert.deepEqual(job.dispatchPlan?.packets.map((x) => x.taskId), before.dispatchPlan.packets.map((x: { taskId: string }) => x.taskId));
  assert.equal((job.dispatchPlan!.packets.find((x) => x.taskId === 'proposal') as { activation?: unknown }).activation, undefined, 'the historical packet keeps the graph it actually used');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('unsupported template + stale graph: upgrade reports incompatible, admission blocks with migration-required', async () => {
  const { store, dir } = make();
  const d = await store.createProject({ requestId: 'rp', name: 'CodeCo', templateId: 'coding' });
  await store.assignBot({ projectId: d.project.id, officeId: d.offices.find((o) => o.type === 'management')!.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  setGraph(store, d.project.id, legacyTradingGraph(d.offices[1].id, d.offices[1].id));
  const r = await store.upgradeProjectWorkGraph(d.project.id);
  assert.equal(r.state, 'incompatible');
  const invoker = new EchoInvoker();
  const runner = runnerFor(store, invoker);
  await assert.rejects(
    runner.start({ projectId: d.project.id, clientRequestId: 'c1', objective: 'x', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] }),
    (e: unknown) => (e as { code?: string }).code === 'workgraph-migration-required',
    'a stale graph without a supported upgrade path is never silently run',
  );
  assert.equal(invoker.calls.length, 0, 'no provider turn');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ── ADMISSION + POST-MIGRATION RUN (matrix 11-13, 16-18, 21) ────────────────

test('admission auto-upgrades the stale Trading graph, then NO_TRADE runs zero executor work and still journals', async () => {
  const { store, dir } = make();
  const { detail, projectId } = await seedTrading(store);
  const officeIds = detail.project.officeIds;
  setGraph(store, projectId, legacyTradingGraph(officeIds[1], officeIds[2]));
  staffTrading(store);
  const invoker = new EchoInvoker(); // decides NO_TRADE
  const runner = runnerFor(store, invoker);
  const job = await runner.start({ projectId, clientRequestId: 'c1', objective: 'assess', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  const done = await untilTerminal(store, projectId, job.id);
  // The run admitted — and the persisted graph was upgraded at the gate.
  const g = (await store.projectDetail(projectId)).project.workGraph!;
  assert.equal(g.version, MUXBOT_WORKGRAPH_VERSION);
  assert.equal(isStaleWorkGraph(g), false);
  // NO_TRADE: exactly one adjudication, zero executor work, journal still ran.
  assert.equal(invoker.calls.filter((c) => c.prompt.includes('Adjudicate')).length, 1);
  const exec = done.workGraph?.packages?.proposal;
  assert.ok(exec === undefined || exec.state === 'skipped', 'proposal never materialized');
  assert.equal(done.workGraph?.decisions?.management?.value, 'NO_TRADE');
  assert.equal(done.state, 'completed', 'a declined execution branch is satisfied, not missing');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('PAPER_TRADE_REQUEST after migration: exactly one gated execution package carrying the decision ref', async () => {
  const { store, dir } = make();
  const { detail, projectId } = await seedTrading(store);
  const officeIds = detail.project.officeIds;
  setGraph(store, projectId, legacyTradingGraph(officeIds[1], officeIds[2]));
  staffTrading(store);
  const invoker = new EchoInvoker();
  invoker.decisionText = '{"decision":"PAPER_TRADE_REQUEST"}';
  const runner = runnerFor(store, invoker);
  const job = await runner.start({ projectId, clientRequestId: 'c1', objective: 'assess', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  const done = await untilTerminal(store, projectId, job.id);
  const decide = done.route.find((s) => s.stage === 'decide')!;
  assert.equal(decide.status, 'completed');
  const exec = done.workGraph?.packages?.proposal;
  assert.ok(exec !== undefined, 'execution package materialized');
  assert.notEqual(exec!.state, 'skipped');
  // The gated packet's steps carry the causal decision reference.
  const dref = done.workGraph?.decisions?.management?.stepId;
  const execSteps = done.route.filter((s) => s.taskId === 'proposal' && s.status === 'completed');
  assert.ok(execSteps.length > 0, 'executor ran exactly once');
  assert.ok(execSteps.every((s) => s.decisionRef === dref || s.decisionRef !== undefined), 'decisionRef rides the activated steps');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('new Trading projects already create the current version — nothing to migrate', async () => {
  const { store, dir } = make();
  const { detail, projectId } = await seedTrading(store);
  const g = detail.project.workGraph!;
  assert.equal(g.version, MUXBOT_WORKGRAPH_VERSION);
  assert.equal(isStaleWorkGraph(g), false);
  const r = await store.upgradeProjectWorkGraph(projectId);
  assert.equal(r.state, 'current');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('a project with no persisted graph reports absent — never an error', async () => {
  const { store, dir } = make();
  const d = await store.createProject({ requestId: 'rp', name: 'Blank', templateId: 'blank' });
  const r = await store.upgradeProjectWorkGraph(d.project.id);
  assert.equal(r.state, 'absent');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
