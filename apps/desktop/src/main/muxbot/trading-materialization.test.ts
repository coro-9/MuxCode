import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import { registerMuxBot } from './ipc.js';
import { TradingService, TRADING_BLANK } from '../trading/service.js';
import { TradingToolGateway } from '../trading/tool-gateway.js';
import { TradingVenueRegistry } from '../trading/venue.js';
import { registerTrading } from '../trading/ipc.js';
import { tradingReviewGraphBlockers, tradingWorkGraph, upgradeTradingReviewGraph } from '../trading/workflow.js';
import { applyWorkGraphTemplate } from './plan.js';
import { packageReadiness, synthesisReadiness, type PackageFacts } from '../../muxbot/office-layer.js';
import type { MuxBotJob, MuxBotWorkGraphTemplate } from '../../muxbot/contracts.js';

const graph = () => tradingWorkGraph({ researchRisk: 'R', quantExecution: 'Q' });
const oldGraph = (g: MuxBotWorkGraphTemplate): MuxBotWorkGraphTemplate => ({ ...g,
  packets: g.packets.filter(p => p.taskId !== 'risk').map(p => p.taskId === 'proposal' ? { ...p, dependsOnTaskIds: ['quant', 'challenge'] } : p),
});

async function fixture(t: { after(fn: () => void): void }, transform = oldGraph) {
  const dir = mkdtempSync(join(tmpdir(), 'trading-prelaunch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 }));
  const file = join(dir, 'muxbot.json');
  const disk = new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK });
  const seed = new MuxBotStore(disk);
  const detail = await seed.createProject({ requestId: 'seed', name: 'Prelaunch fixture', templateId: 'trading', workspaceRef: { kind: 'registry', projectId: 'workspace', label: 'Workspace' } });
  const data = await seed.rawData();
  data.projects[0].workGraph = transform(detail.project.workGraph!);
  const historical = {
    id: 'historical', projectId: detail.project.id, clientRequestId: 'old', state: 'failed',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:00.000Z',
    activeInvocationId: null, pendingUser: null, route: [], snapshot: { bots: {}, offices: {} },
    dispatchPlan: { source: 'template', packets: oldGraph(detail.project.workGraph!).packets, relations: [] },
    workGraph: { version: 1, packages: {}, reviews: {}, followUps: {}, escalations: [], obligations: {}, assist: {} },
  } as unknown as MuxBotJob;
  data.jobs.push(historical);
  await disk.save({ version: 1, data });
  let failSave = false, saves = 0, turns = 0, starts = 0, tradingWrites = 0;
  const persistence = { load: () => disk.load(), save: async (value: { version: 1; data: MuxBotData }) => {
    saves++;
    if (failSave) throw Error('offline-save-failure');
    await disk.save(value);
  } };
  const store = new MuxBotStore(persistence as never, { deferScheduleMs: [] });
  const tripwire = () => { turns++; throw Error('PROVIDER_TRIPWIRE'); };
  const runner = new MuxBotRunner({ store, invoker: { preflight: tripwire, invoke: tripwire } as never, automationInterlock: () => {}, emit: () => {}, coordinator: null, workspace: {} as never });
  const trading = structuredClone(TRADING_BLANK);
  trading.projectVenues = { [detail.project.id]: { venueId: 'binance', venueConnectionId: 'saved-connection' } };
  const service = new TradingService({ store, venues: new TradingVenueRegistry([]),
    persistence: { load: async () => ({ data: structuredClone(trading), recovered: false }), save: async () => { tradingWrites++; } },
    runner: { start: async () => { starts++; throw Error('JOB_START_TRIPWIRE'); } } as never,
    gateway: new TradingToolGateway({ emit: async () => {} }),
  });
  return { dir, file, disk, store, runner, service, projectId: detail.project.id,
    fail: () => { failSave = true; }, recover: () => { failSave = false; },
    counts: () => ({ saves, turns, starts, tradingWrites }),
  };
}

test('prelaunch upgrades the persisted v2 review shape before any provider/job admission', async t => {
  const f = await fixture(t);
  const before = await f.store.rawData();
  assert.ok(tradingReviewGraphBlockers(before.projects[0].workGraph).length);
  const prepared = await f.store.prepareTradingProjectForRun(f.projectId);
  const reread = await new MuxBotStore(f.disk).projectDetail(f.projectId);
  assert.deepEqual(tradingReviewGraphBlockers(prepared.project.workGraph), []);
  assert.deepEqual(reread.project.workGraph, prepared.project.workGraph);
  assert.equal((await f.store.rawData()).jobs.length, before.jobs.length);
  assert.deepEqual(f.counts(), { saves: 1, turns: 0, starts: 0, tradingWrites: 0 });
});

test('repeated and concurrent preflight is byte-idempotent with one durable migration', async t => {
  const f = await fixture(t);
  await f.store.prepareTradingProjectForRun(f.projectId);
  const bytes = readFileSync(f.file), before = await f.store.rawData();
  await Promise.all(Array.from({ length: 6 }, () => f.store.prepareTradingProjectForRun(f.projectId)));
  assert.deepEqual(readFileSync(f.file), bytes);
  assert.deepEqual(await f.store.rawData(), before);
  assert.equal(f.counts().saves, 1);
});

test('concurrent cold opens share the initial load and commit one migration', async t => {
  const f = await fixture(t);
  let loads = 0, saves = 0;
  const store = new MuxBotStore({ load: async () => {
    loads++;
    const loaded = await f.disk.load();
    await new Promise(resolve => setTimeout(resolve, 20));
    return loaded;
  }, save: async (data: { version: 1; data: MuxBotData }) => { saves++; await f.disk.save(data); } } as never);
  const results = await Promise.all(Array.from({ length: 5 }, () => store.openProject(f.projectId)));
  assert.equal(loads, 1);
  assert.equal(saves, 1);
  for (const result of results) assert.deepEqual(result.project.workGraph, results[0].project.workGraph);
  assert.deepEqual(tradingReviewGraphBlockers(results[0].project.workGraph), []);
});

test('service preflight preserves workspace, seats, bindings, history and venue/ledger without provider turns', async t => {
  const f = await fixture(t), before = await f.store.rawData();
  const stateBefore = await f.service.state(f.projectId);
  const writesBefore = f.counts().tradingWrites;
  await f.service.preflight(f.projectId);
  const after = await f.store.rawData();
  for (const key of ['bots', 'offices', 'jobs', 'invocations', 'artifacts', 'links', 'usage'] as const) assert.deepEqual(after[key], before[key], key);
  const { workGraph: _a, revision: _b, updatedAt: _c, ...projectBefore } = before.projects[0];
  const { workGraph: _d, revision: _e, updatedAt: _f, ...projectAfter } = after.projects[0];
  assert.deepEqual(projectAfter, projectBefore);
  assert.deepEqual(await f.service.state(f.projectId), stateBefore);
  assert.equal(f.counts().turns + f.counts().starts, 0);
  assert.equal(f.counts().tradingWrites, writesBefore);
});

const fact = (execution: PackageFacts['execution']): PackageFacts => ({ execution, dispatched: execution !== 'none', review: null });
for (const completed of ['research', 'quant']) test(`${completed} alone cannot release the reviewer`, () => {
  const g = upgradeTradingReviewGraph(oldGraph(graph()))!;
  const plan = applyWorkGraphTemplate(null, g, 'offline').plan!;
  assert.equal(packageReadiness(plan, { [completed]: fact('completed') }).risk.state, 'waiting-dependency');
});
test('both mature research and quant release the true reviewer', () => {
  const g = upgradeTradingReviewGraph(oldGraph(graph()))!;
  const plan = applyWorkGraphTemplate(null, g, 'offline').plan!;
  assert.equal(packageReadiness(plan, { research: fact('completed'), quant: fact('completed') }).risk.state, 'ready');
  assert.equal(plan.packets.find(p => p.taskId === 'risk')!.seatRole, 'reviewer');
});
test('Management requires mature reviewer even when challenge researcher completed', () => {
  const g = upgradeTradingReviewGraph(oldGraph(graph()))!;
  const plan = applyWorkGraphTemplate(null, g, 'offline').plan!;
  const ready = { research: fact('completed'), quant: fact('completed'), challenge: fact('completed'), proposal: { ...fact('none'), decisionDeclined: true } };
  assert.equal(synthesisReadiness(plan, packageReadiness(plan, ready)).eligible, false);
  assert.equal(synthesisReadiness(plan, packageReadiness(plan, { ...ready, risk: fact('completed') })).eligible, true);
  assert.ok(plan.packets.find(p => p.taskId === 'proposal')!.dependsOnTaskIds.includes('risk'), 'adjudication prerequisites include independent risk');
});
test('wrong reviewer role, optional/activated reviewer and unsafe proposal gate self-heal structurally', () => {
  const base = graph();
  const stale = { ...base, packets: base.packets.map(p => p.taskId === 'risk'
    ? { ...p, seatRole: 'researcher' as const, required: false, dependsOnTaskIds: ['quant'], activation: { kind: 'decision' as const, source: 'management' as const, accept: ['WAIT'] } }
    : p.taskId === 'proposal' ? { ...p, activation: undefined } : p) };
  assert.ok(tradingReviewGraphBlockers(stale).length);
  const upgraded = upgradeTradingReviewGraph(stale)!;
  assert.deepEqual(tradingReviewGraphBlockers(upgraded), []);
  assert.equal(upgradeTradingReviewGraph(upgraded), null);
  assert.deepEqual(upgraded.packets.find(p => p.taskId === 'challenge'), base.packets.find(p => p.taskId === 'challenge'));
  const proposal = upgraded.packets.find(p => p.taskId === 'proposal')!;
  assert.equal(proposal.activation?.source, 'management');
  assert.deepEqual(proposal.activation?.accept, ['PAPER_TRADE_REQUEST', 'TESTNET_TRADE_REQUEST']);
});

for (const entry of ['open', 'select', 'studio-ipc', 'trading-ipc'] as const) test(`${entry} exposes durable canonical graph without a start`, async t => {
  const f = await fixture(t);
  const handlers = new Map<string, (...args: any[]) => any>();
  const ipc = { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn), removeHandler: () => {} };
  if (entry === 'open') await f.store.openProject(f.projectId);
  if (entry === 'select') await f.store.selectProject(f.projectId);
  if (entry === 'studio-ipc') {
    const registered = registerMuxBot(ipc as never, { store: f.store, providers: { subscribe: () => () => {} }, emit: () => {} } as never);
    const result = await handlers.get('muxbot:detail')!({}, f.projectId);
    assert.equal(result.ok, true);
    assert.deepEqual(tradingReviewGraphBlockers(result.value.project.workGraph), []);
    registered.dispose();
  }
  if (entry === 'trading-ipc') {
    registerTrading(ipc as never, f.service, new TradingVenueRegistry([]));
    await handlers.get('trading:state')!({}, f.projectId);
  }
  assert.deepEqual(tradingReviewGraphBlockers((await new MuxBotStore(f.disk).projectDetail(f.projectId)).project.workGraph), []);
  assert.equal(f.counts().turns + f.counts().starts, 0);
});

test('failed persistence blocks preflight, IPC Start and direct runner admission, without publishing candidate', async t => {
  const f = await fixture(t), before = await f.store.rawData(), bytes = readFileSync(f.file);
  f.fail();
  const handlers = new Map<string, (...args: any[]) => any>();
  registerTrading({ handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) } as never, f.service, new TradingVenueRegistry([]));
  await assert.rejects(handlers.get('trading:state')!({}, f.projectId), /TRADING_PROJECT_GRAPH_SAVE_FAILED/);
  await assert.rejects(handlers.get('trading:start')!({}, { projectId: f.projectId, symbol: 'BTCUSDT', environment: 'PAPER', objective: 'blocked' }), /TRADING_PROJECT_GRAPH_SAVE_FAILED/);
  await assert.rejects(f.runner.start({ projectId: f.projectId, clientRequestId: 'blocked', objective: 'blocked', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] }), /TRADING_PROJECT_GRAPH_SAVE_FAILED/);
  assert.deepEqual(readFileSync(f.file), bytes);
  assert.deepEqual(await f.store.rawData(), before);
  assert.equal(f.counts().turns + f.counts().starts + f.counts().tradingWrites, 0);
  f.recover();
  assert.deepEqual(tradingReviewGraphBlockers((await f.store.prepareTradingProjectForRun(f.projectId)).project.workGraph), []);
});

for (const shape of ['future-version', 'cycle', 'unknown-office'] as const) test(`${shape} fails closed without changing persisted graph`, async t => {
  const f = await fixture(t, g => shape === 'future-version' ? { ...g, version: 999 }
    : { ...g, packets: g.packets.map(p => p.taskId === 'research' ? { ...p, ...(shape === 'cycle' ? { dependsOnTaskIds: ['risk'] } : { allowedOfficeIds: ['unknown'] }) } : p) });
  const bytes = readFileSync(f.file);
  await assert.rejects(f.store.prepareTradingProjectForRun(f.projectId), /TRADING_PROJECT_GRAPH_INVALID/);
  assert.deepEqual(readFileSync(f.file), bytes);
  assert.equal(f.counts().turns + f.counts().starts + f.counts().saves, 0);
});
