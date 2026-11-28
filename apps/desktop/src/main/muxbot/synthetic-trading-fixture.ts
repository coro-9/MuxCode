// Synthetic persisted test data only. No profile, account or historical-run acquisition.
// The production template supplies topology/contracts; all bindings, IDs and history
// below are invented. This does not qualify production Trading enablement.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MUXBOT_WORKGRAPH_VERSION, type MuxBotJob, type MuxBotInvocation, type MuxBotWorkPacket } from '../../muxbot/contracts.js';
import { parseDispatchPlan, applyWorkGraphTemplate } from './plan.js';

export const SYNTHETIC_PROJECT_ID = 'fixture001';
export const SYNTHETIC_COMPLETED_JOB_ID = 'fixture-completed';
export const SYNTHETIC_INTERRUPTED_JOB_ID = 'fixture-interrupted';
const PLAN_INVOCATION_ID = 'fixture-manager-plan';
const FIXTURE_TIME = Date.UTC(2026, 0, 1);
const AT = new Date(FIXTURE_TIME).toISOString();
type Envelope = { version: 1; data: MuxBotData };

/** Build from source-defined topology in memory. No filesystem access. */
export async function syntheticTradingData(): Promise<MuxBotData> {
  let disk: Envelope = { version: 1, data: structuredClone(MUXBOT_BLANK) };
  const memory = {
    load: async () => ({ data: structuredClone(disk), recovered: false }),
    save: async (next: Envelope) => { disk = structuredClone(next); },
  } as unknown as JsonStore<Envelope>;
  let n = 0;
  const seed = new MuxBotStore(memory, {
    now: () => FIXTURE_TIME,
    id: () => `fixture${String(++n).padStart(3, '0')}`,
    defaultWorkspaceRef: async () => ({ kind: 'registry', projectId: 'fixture-workspace', label: 'Synthetic workspace' }),
  });
  await seed.createProject({ requestId: 'fixture-project-request', name: 'Synthetic Trading Lab', templateId: 'trading' });
  const data = structuredClone(await seed.rawData());
  const project = data.projects[0]!;
  if (project.id !== SYNTHETIC_PROJECT_ID || !project.workGraph) throw new Error('synthetic template identity changed');
  // Invented bindings are consumed only by scripted test invokers; no credentials.
  for (const bot of data.bots) {
    if (bot.engineKind !== 'provider') continue;
    bot.enabled = true;
    bot.connectionId = `fixture-${bot.providerId}-connection`;
    bot.accountId = 'fixture-account';
    bot.modelId = 'fixture-model';
    bot.providerLabel = `Synthetic ${bot.providerId}`;
    bot.modelLabel = 'Synthetic scripted model';
  }
  const manager = data.bots.find(b => b.tradingRole === 'manager')!;
  const management = data.offices.find(o => o.type === 'management')!;
  if (!manager || !management) throw new Error('synthetic management missing');
  const planText = JSON.stringify({
    objective: 'Synthetic decision-gated review',
    acceptanceCriteria: ['Synthetic evidence is reviewed before any execution proposal'],
    packets: project.workGraph.packets.map(p => ({ ...p, instructions: `Synthetic fixture packet ${p.taskId}. ${p.instructions}` })),
  });
  const parsed = parseDispatchPlan(planText, data.offices.map(o => o.id), 'Synthetic decision-gated review', [management.id]);
  const merged = applyWorkGraphTemplate(parsed.plan, project.workGraph, 'Synthetic decision-gated review');
  if (!parsed.plan || !merged.plan || merged.plan.source !== 'manager+template') throw new Error(`synthetic plan rejected: ${parsed.reason ?? merged.reason}`);
  const dispatchPlan = merged.plan;
  // Both terminal jobs deliberately retain five stale package projections.
  // MuxBotStore.load(), not fixture code, must settle them on fresh reload.
  data.jobs = [SYNTHETIC_COMPLETED_JOB_ID, SYNTHETIC_INTERRUPTED_JOB_ID].map((id, i): MuxBotJob => ({
    id, projectId: project.id, projectRevision: project.revision, routeRevision: 1,
    clientRequestId: `${id}-request`, objective: 'Synthetic retained terminal job', instructionArtifactId: null,
    targetMode: 'team', targetOfficeId: null, targetBotId: null, ownerOfficeId: management.id, ownerBotId: manager.id,
    selectedWorkerIds: [], advisorIds: [],
    snapshot: { bots: Object.fromEntries(data.bots.map(b => [b.id, structuredClone(b)])), offices: Object.fromEntries(data.offices.map(o => [o.id, structuredClone(o)])) },
    route: [{ stepId: `${id}-plan`, kind: 'invoke', stage: 'plan', botId: manager.id, officeId: management.id, role: 'manager', status: 'completed', invocationId: i === 0 ? PLAN_INVOCATION_ID : null }],
    dispatchPlan: structuredClone(dispatchPlan),
    workGraph: { version: 1, packages: Object.fromEntries(project.workGraph!.packets.map(p => [p.taskId, { state: 'running' as const, ownerOfficeId: p.preferredOfficeId }])), reviews: {}, followUps: {}, escalations: [] },
    state: i === 0 ? 'completed' : 'interrupted', createdAt: AT, updatedAt: AT, finishedAt: AT,
    activeInvocationId: null, nextStepIndex: 1, results: {}, pendingUser: null,
    interruptionReason: i === 0 ? null : 'Synthetic interrupted fixture', error: null,
    budget: { maxInvocations: 20, maxJev: 2 }, usage: { invocations: i === 0 ? 1 : 0, jevDecisions: 0, providerRuns: [] },
  }));
  const invocation: MuxBotInvocation = {
    id: PLAN_INVOCATION_ID, jobId: SYNTHETIC_COMPLETED_JOB_ID, botId: manager.id,
    stepId: `${SYNTHETIC_COMPLETED_JOB_ID}-plan`, stage: 'plan', engineKind: 'provider', status: 'completed',
    startedAt: AT, finishedAt: AT, providerId: manager.providerId, providerSessionId: 'fixture-session',
    providerRunId: 'fixture-run', resultText: planText, failureCode: null, cancellationState: 'none', toolReceipts: [], pendingApproval: null,
  };
  data.invocations = [invocation];
  return data;
}

export function syntheticPlanPayload(data: MuxBotData): string {
  const row = data.invocations.find(i => i.id === PLAN_INVOCATION_ID && i.jobId === SYNTHETIC_COMPLETED_JOB_ID && i.status === 'completed');
  if (!row?.resultText) throw new Error('synthetic persisted manager plan missing');
  return row.resultText;
}

/** Generic marker-lane configuration built as a blank project through store
 * APIs. These seats never receive Trading authority or a Trading tool surface.
 * Trading gateway/isolation tests continue to use syntheticTradingData(). */
export async function syntheticGenericCapabilityData(): Promise<MuxBotData> {
  let disk: Envelope = { version: 1, data: structuredClone(MUXBOT_BLANK) };
  let n = 0;
  const seed = new MuxBotStore({
    load: async () => ({ data: structuredClone(disk), recovered: false }),
    save: async (next: Envelope) => { disk = structuredClone(next); },
  } as unknown as JsonStore<Envelope>, { now: () => FIXTURE_TIME, id: () => `fixture${String(++n).padStart(3, '0')}` });
  const initial = await seed.createProject({ requestId: 'fixture-generic', name: 'Synthetic Generic Office', templateId: 'blank',
    workspaceRef: { kind: 'registry', projectId: 'fixture-workspace', label: 'Synthetic workspace' } });
  const projectId = initial.project.id, management = initial.offices[0]!;
  await seed.createOffice({ projectId, type: 'work', name: 'Synthetic Research', workflowProfile: 'custom', department: 'research', capabilities: ['research', 'review'] });
  await seed.createOffice({ projectId, type: 'work', name: 'Synthetic Analysis', workflowProfile: 'custom', department: 'quant', capabilities: ['quant', 'analysis'] });
  const detail = await seed.projectDetail(projectId);
  const research = detail.offices.find(o => o.department === 'research')!, analysis = detail.offices.find(o => o.department === 'quant')!;
  for (const seat of [
    { officeId: management.id, slotKey: 'manager', seatRole: 'manager', providerId: 'codex' },
    { officeId: research.id, slotKey: 'worker-1', seatRole: 'researcher', providerId: 'muse' },
    { officeId: research.id, slotKey: 'worker-2', seatRole: 'reviewer', providerId: 'muse' },
    { officeId: analysis.id, slotKey: 'worker-1', seatRole: 'analyst', providerId: 'codex' },
  ]) await seed.assignBot({ projectId, ...seat, name: `Synthetic ${seat.seatRole}`, engineKind: 'provider',
    connectionId: `fixture-${seat.providerId}-connection`, modelId: 'fixture-model' });
  const data = structuredClone(await seed.rawData()), project = data.projects[0]!;
  const packet = (taskId: string, officeId: string, seatRole: MuxBotWorkPacket['seatRole'], capability: string, deps: string[]): MuxBotWorkPacket => ({
    taskId, title: `Synthetic ${taskId}`, instructions: `Complete synthetic ${taskId}; use only the declared capability protocol.`,
    allowedOfficeIds: [officeId], preferredOfficeId: officeId, required: true, dependsOnTaskIds: deps, completionCriteria: [], seatRole, capability,
  });
  project.workGraph = { version: MUXBOT_WORKGRAPH_VERSION, packets: [packet('research', research.id, 'researcher', 'research', []),
    packet('quant', analysis.id, 'analyst', 'quant', ['research']), packet('risk', research.id, 'reviewer', 'review', ['research', 'quant'])],
    capabilities: [{ id: 'public-research', owner: 'office', officeId: research.id, seatRole: 'researcher', delegable: true,
      scope: { allowNativeTools: ['web_search'], dataClassification: 'public', maxResultBytes: 4096 } }],
    relations: [], synthesisInstructions: 'Summarize the completed synthetic work.',
  };
  const manager = data.bots.find(b => b.seatRole === 'manager')!;
  const planText = JSON.stringify({ objective: 'Synthetic generic capability workflow', packets: project.workGraph.packets });
  const parsed = parseDispatchPlan(planText, data.offices.map(o => o.id), 'Synthetic generic capability workflow', [management.id]);
  if (!parsed.plan) throw new Error('synthetic generic plan rejected');
  data.jobs = [{ id: SYNTHETIC_COMPLETED_JOB_ID, projectId, projectRevision: project.revision, routeRevision: 1,
    clientRequestId: 'fixture-generic-terminal', objective: 'Synthetic retained generic plan', instructionArtifactId: null,
    targetMode: 'team', targetOfficeId: null, targetBotId: null, ownerOfficeId: management.id, ownerBotId: manager.id,
    selectedWorkerIds: [], advisorIds: [], snapshot: { bots: Object.fromEntries(data.bots.map(b => [b.id, structuredClone(b)])), offices: Object.fromEntries(data.offices.map(o => [o.id, structuredClone(o)])) },
    route: [{ stepId: 'fixture-generic-plan', kind: 'invoke', stage: 'plan', botId: manager.id, officeId: management.id, role: 'manager', status: 'completed', invocationId: PLAN_INVOCATION_ID }],
    dispatchPlan: parsed.plan, state: 'completed', createdAt: AT, updatedAt: AT, finishedAt: AT,
    activeInvocationId: null, nextStepIndex: 1, results: {}, pendingUser: null, interruptionReason: null, error: null,
    budget: { maxInvocations: 20, maxJev: 2 }, usage: { invocations: 1, jevDecisions: 0, providerRuns: [] } }];
  data.invocations = [{ id: PLAN_INVOCATION_ID, jobId: SYNTHETIC_COMPLETED_JOB_ID, botId: manager.id, stepId: 'fixture-generic-plan', stage: 'plan',
    engineKind: 'provider', status: 'completed', startedAt: AT, finishedAt: AT, providerId: manager.providerId,
    providerSessionId: 'fixture-generic-session', providerRunId: 'fixture-generic-run',
    resultText: planText,
    failureCode: null, cancellationState: 'none', toolReceipts: [], pendingApproval: null }];
  return data;
}

/** Fresh writable fixture; never copies an existing profile. */
export async function loadSyntheticTradingStore(kind: 'trading' | 'generic-capability' = 'trading') {
  const sourceData = kind === 'generic-capability' ? await syntheticGenericCapabilityData() : await syntheticTradingData();
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-synthetic-'));
  try {
    const file = join(dir, 'muxbot.json');
    writeFileSync(file, JSON.stringify({ version: 1, data: sourceData }), { flag: 'wx' });
    const normalChatFile = join(dir, 'synthetic-normal-chat.json');
    // Sentinel only: this demonstrates fixture-local non-interference, not a
    // user's registry or a fully composed normal-chat subsystem observation.
    writeFileSync(normalChatFile, JSON.stringify({ conversations: [{ id: 'fixture-chat', title: 'Synthetic sentinel', messages: [] }] }), { flag: 'wx' });
    const store = new MuxBotStore(new JsonStore<Envelope>(file, { version: 1, data: structuredClone(MUXBOT_BLANK) }), {});
    return { store, dir, file, sourceData, normalChatFile };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
