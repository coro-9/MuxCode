import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import { BotInvoker, MuxBotInvokeError, type InvokeRequest } from './invoker.js';
import { registerMuxBot, createMuxBotInvoker } from './ipc.js';
import { MuxCapabilityService, compileAssistanceScope, type CapabilityRequestCtx } from './capability.js';
import { TradingToolGateway } from '../trading/tool-gateway.js';
import { createTradingRunnerToolsPort } from '../trading/runner-port.js';
import { tradingWorkGraph } from '../trading/workflow.js';
import {
  BUILT_IN_TRADING_POLICY,
  BUILT_IN_TRADING_STATUS_LABEL,
  BUILT_IN_TRADING_UNAVAILABLE_LABEL,
  isBuiltInTradingBot,
  isBuiltInTradingJob,
  isBuiltInTradingOffice,
  isBuiltInTradingProject,
  isReservedTradingToolId,
} from '../../shared/built-in-trading-policy.js';
import {
  MUXBOT_WORKGRAPH_VERSION,
  MuxBotValidationError,
  type MuxBotJob,
} from '../../muxbot/contracts.js';

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);

async function untilTerminal(store: MuxBotStore, projectId: string, jobId: string): Promise<MuxBotJob> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { job } = await store.getJob(projectId, jobId);
    if (TERMINAL.has(job.state)) {
      await new Promise((r) => setTimeout(r, 30));
      return (await store.getJob(projectId, jobId)).job;
    }
    if (Date.now() > deadline) throw new Error(`Timeout waiting for job ${jobId} (state=${job.state})`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

test('G1 / A05: pure built-in trading policy is immutable and has no runtime toggle', () => {
  assert.equal(BUILT_IN_TRADING_POLICY.enabled, false);
  assert.equal(BUILT_IN_TRADING_POLICY.statusLabel, 'Under Development');
  assert.equal(BUILT_IN_TRADING_STATUS_LABEL, 'Under Development');
  assert.equal(BUILT_IN_TRADING_UNAVAILABLE_LABEL, 'Unavailable — Under Development');
  assert.equal(Object.isFrozen(BUILT_IN_TRADING_POLICY), true);
  assert.throws(() => {
    (BUILT_IN_TRADING_POLICY as { enabled: boolean }).enabled = true;
  });
  assert.equal(BUILT_IN_TRADING_POLICY.enabled, false);
});

test('G1 / A05: ordinary Studio capability discovery, marker fallback, native utilities and cross-office assistance match baseline without Trading gateway while Trading capabilities/aliases/lineage are denied', async () => {
  const runScenario = async (withQuarantine: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), 'muxbot-g1-a05-'));
    try {
      const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'muxbot.json'), {
        version: 1,
        data: structuredClone(MUXBOT_BLANK),
      });
      let idSeq = 0;
      const store = new MuxBotStore(inner, {
        id: () => `id${(++idSeq).toString(36).padStart(6, '0')}`,
        ...(withQuarantine ? { builtInTradingPolicy: BUILT_IN_TRADING_POLICY } : {}),
      });

      const created = await store.createProject({
        requestId: 'coding-req',
        name: 'Coding Collab',
        templateId: 'coding',
      });
      const projectId = created.project.id;
      const mgmt = created.offices.find((o) => o.type === 'management')!;
      const devOffice = created.offices.find((o) => o.type === 'work')!;
      const qaDetail = await store.createOffice({
        projectId,
        type: 'work',
        name: 'QA Office',
        department: 'qa',
        capabilities: ['qa-verification'],
      });
      const qaOffice = qaDetail.offices.find((o) => o.name === 'QA Office')!;

      await store.assignBot({
        projectId,
        officeId: mgmt.id,
        slotKey: 'manager',
        name: 'ManagerBot',
        engineKind: 'local',
        seatRole: 'manager',
      });
      await store.assignBot({
        projectId,
        officeId: devOffice.id,
        slotKey: 'worker-1',
        name: 'DevWorker',
        engineKind: 'local',
        seatRole: 'worker',
      });
      await store.assignBot({
        projectId,
        officeId: qaOffice.id,
        slotKey: 'worker-1',
        name: 'QaHelper',
        engineKind: 'local',
        seatRole: 'reviewer',
      });

      let nativeCalls = 0;
      const capEvents: Record<string, unknown>[] = [];
      const capability = new MuxCapabilityService(
        {
          store,
          emit: async (p, payload, ids) => {
            capEvents.push(payload);
            return store.emitActivity(p, 'capability', 'decision', payload, ids);
          },
          ...(withQuarantine ? { builtInTradingPolicy: BUILT_IN_TRADING_POLICY } : {}),
        },
        {
          'json-parse': (args) => {
            nativeCalls++;
            return { ok: true, parsed: JSON.parse(String(args.text ?? '{}')) };
          },
          'deterministic-math': () => {
            nativeCalls++;
            return { ok: true, value: 42 };
          },
          'public-http-read': () => {
            nativeCalls++;
            return { ok: true, body: 'ok' };
          },
        },
      );

      const gateway = withQuarantine
        ? null
        : new TradingToolGateway({
            emit: (p, payload, ids) => store.emitActivity(p, 'tool', 'runtime', payload, ids ?? {}),
          });
      const tradingTools =
        gateway !== null
          ? createTradingRunnerToolsPort({ gateway, serverScript: () => undefined })
          : undefined;

      const prompts: string[] = [];
      let devTurnCount = 0;
      const fakeInvoker = {
        async preflight() {},
        async cancel() {},
        async decide() {},
        async invoke(req: InvokeRequest) {
          prompts.push(req.prompt);
          if (req.bot.name === 'ManagerBot') {
            if (prompts.filter((_, i) => i >= 0 && req.bot.name === 'ManagerBot').length === 1 && req.prompt.includes('dispatch plan')) {
              return {
                text: JSON.stringify({
                  objective: 'Build and verify feature',
                  acceptanceCriteria: ['verified'],
                  packets: [
                    {
                      taskId: 'build-pkg',
                      title: 'Build feature',
                      instructions: 'Implement feature and verify with QA',
                      allowedOfficeIds: [devOffice.id],
                      preferredOfficeId: devOffice.id,
                      required: true,
                      dependsOnTaskIds: [],
                      completionCriteria: ['done'],
                      seatRole: 'worker',
                    },
                  ],
                }),
                stopped: false,
                providerId: null,
                providerSessionId: null,
                providerRunId: null,
                usage: null,
              };
            }
            return {
              text: 'Final synthesis complete.',
              stopped: false,
              providerId: null,
              providerSessionId: null,
              providerRunId: null,
              usage: null,
            };
          }
          if (req.bot.name === 'DevWorker') {
            devTurnCount++;
            if (devTurnCount === 1) {
              return {
                text: JSON.stringify({
                  mux_capability_request: {
                    capabilityId: 'qa-verification',
                    purpose: 'Verify edge cases in QA office',
                    args: { module: 'core' },
                  },
                }),
                stopped: false,
                providerId: null,
                providerSessionId: null,
                providerRunId: null,
                usage: null,
              };
            }
            return {
              text: 'Integrated QA feedback and completed package.',
              stopped: false,
              providerId: null,
              providerSessionId: null,
              providerRunId: null,
              usage: null,
            };
          }
          return {
            text: 'QA helper verified module core.',
            stopped: false,
            providerId: null,
            providerSessionId: null,
            providerRunId: null,
            usage: null,
          };
        },
      };

      const runner = new MuxBotRunner({
        store,
        invoker: fakeInvoker as unknown as BotInvoker,
        coordinator: null,
        ...(tradingTools ? { tradingTools } : {}),
        capability,
        workspace: { projectPathFor: async () => dir },
        emit: () => {},
        ...(withQuarantine ? { builtInTradingPolicy: BUILT_IN_TRADING_POLICY } : {}),
      });

      const job = await runner.start({
        projectId,
        clientRequestId: 'run-1',
        objective: 'Implement and verify feature',
        instructionArtifactId: null,
        targetMode: 'team',
        targetOfficeId: null,
        targetBotId: null,
        selectedWorkerIds: [],
        advisorIds: [],
      });
      const finished = await untilTerminal(store, projectId, job.id);
      const detail = await store.projectDetail(projectId);
      const devBot = detail.bots.find((b) => b.name === 'DevWorker')!;
      const listed = await capability.list({
        projectId,
        jobId: finished.id,
        invocationId: '',
        officeId: devOffice.id,
        botId: devBot.id,
        seatRole: 'worker',
        role: null,
        workPackageId: 'build-pkg',
      });
      const surfaceListed = await capability.surfaceCall(
        {
          projectId,
          jobId: finished.id,
          invocationId: '',
          officeId: devOffice.id,
          botId: devBot.id,
          seatRole: 'worker',
          role: null,
          workPackageId: 'build-pkg',
        },
        'mux_list_capabilities',
        {},
      );
      const nativeRes = await capability.request(
        {
          projectId,
          jobId: finished.id,
          invocationId: '',
          officeId: devOffice.id,
          botId: devBot.id,
          seatRole: 'worker',
          role: null,
          workPackageId: 'build-pkg',
        },
        { capabilityId: 'deterministic-math', purpose: 'compute', args: { op: 'sum', values: [1, 2] } },
      );

      return {
        state: finished.state,
        listedIds: listed.map((c) => `${c.capabilityId}:${c.lane}`),
        surfaceOk: surfaceListed.ok,
        nativeOutcome: nativeRes.outcome,
        nativeCalls,
        assistStates: Object.values(finished.workGraph?.assist ?? {}).map((a) => `${a.requiredCapability}:${a.state}`),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 });
    }
  };

  const baseline = await runScenario(false);
  const quarantined = await runScenario(true);
  assert.equal(quarantined.state, 'completed');
  assert.deepEqual(quarantined, baseline, 'Ordinary Coding discovery, marker fallback, native utility and assistance handoff match baseline without Trading gateway');

  // Now verify negative capability quarantine: Trading capability IDs, renamed aliases bound to reserved Trading tools,
  // and durable Trading lineage (even with spoofed null caller role) are denied before events, obligations, helpers or native calls.
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-g1-a05-neg-'));
  try {
    const seed: MuxBotData = structuredClone(MUXBOT_BLANK);
    seed.projects.push({
      id: 'coding-p',
      schemaVersion: 1,
      revision: 1,
      name: 'Coding with alias',
      templateId: 'coding',
      workspaceRef: null,
      connectorRefs: [],
      officeIds: ['o-mgmt', 'o-work', 'o-trade-marked'],
      enabledToolIds: ['files', 'output', 'tests'],
      camera: { x: 0, y: 0, scale: 1 },
      createdAt: '2026-10-14T00:00:00.000Z',
      updatedAt: '2026-10-14T00:00:00.000Z',
      workGraph: {
        version: MUXBOT_WORKGRAPH_VERSION,
        packets: [],
        relations: [],
        synthesisInstructions: 'synth',
        capabilities: [
          {
            id: 'renamed-benign-alias',
            owner: 'office',
            officeId: 'o-work',
            seatRole: 'analyst',
            toolId: 'trading_market_snapshot',
            delegable: true,
          },
          {
            id: 'scoped-trading-alias',
            owner: 'office',
            officeId: 'o-work',
            seatRole: 'researcher',
            delegable: true,
            scope: { allowedToolIds: ['trading_order_preview'] },
          },
          {
            id: 'ordinary-review',
            owner: 'office',
            officeId: 'o-work',
            seatRole: 'worker',
            delegable: true,
          },
        ],
      },
    });
    seed.offices.push(
      {
        id: 'o-mgmt',
        projectId: 'coding-p',
        revision: 1,
        type: 'management',
        officeClass: 'MANAGEMENT',
        department: null,
        capabilities: [],
        name: 'Management',
        description: '',
        workflowProfile: 'custom',
        position: { x: 0, y: 0 },
        parentManagementOfficeId: null,
        slots: { manager: null, coordinator: null, 'meeting-1': null, 'meeting-2': null, 'meeting-3': null, 'meeting-4': null },
        enabled: true,
      },
      {
        id: 'o-work',
        projectId: 'coding-p',
        revision: 1,
        type: 'work',
        officeClass: 'WORK',
        department: 'development',
        capabilities: ['ordinary-review'],
        name: 'Work',
        description: '',
        workflowProfile: 'coding',
        position: { x: 0, y: 600 },
        parentManagementOfficeId: 'o-mgmt',
        slots: { supervisor: null, 'worker-1': 'b-ordinary', 'worker-2': 'b-marked', 'worker-3': null, 'worker-4': null, 'advisor-1': null, 'advisor-2': null },
        enabled: true,
      },
      {
        id: 'o-trade-marked',
        projectId: 'coding-p',
        revision: 1,
        type: 'work',
        officeClass: 'WORK',
        department: 'research',
        capabilities: [],
        name: 'Marked Office',
        description: '',
        workflowProfile: 'trading',
        position: { x: 800, y: 600 },
        parentManagementOfficeId: 'o-mgmt',
        slots: { supervisor: null, 'worker-1': null, 'worker-2': null, 'worker-3': null, 'worker-4': null, 'advisor-1': null, 'advisor-2': null },
        enabled: true,
      },
    );
    seed.bots.push(
      {
        id: 'b-ordinary',
        projectId: 'coding-p',
        officeId: 'o-work',
        slotKey: 'worker-1',
        revision: 1,
        name: 'OrdinaryWorker',
        enabled: true,
        engineKind: 'local',
        providerId: null,
        connectionId: null,
        accountId: null,
        modelId: null,
        providerLabel: null,
        modelLabel: null,
        roleId: 'worker',
        seatRole: 'worker',
        specialization: null,
        instructions: '',
        workspaceBinding: { kind: 'inherit' },
        permissionPolicy: 'ask',
        connectorSelection: [],
      },
      {
        id: 'b-marked',
        projectId: 'coding-p',
        officeId: 'o-work',
        slotKey: 'worker-2',
        revision: 1,
        name: 'MarkedWorker',
        enabled: true,
        engineKind: 'local',
        providerId: null,
        connectionId: null,
        accountId: null,
        modelId: null,
        providerLabel: null,
        modelLabel: null,
        roleId: 'worker',
        seatRole: 'analyst',
        tradingRole: 'quant',
        specialization: null,
        instructions: '',
        workspaceBinding: { kind: 'inherit' },
        permissionPolicy: 'ask',
        connectorSelection: [],
      },
    );
    seed.jobs.push({
      id: 'job-1',
      projectId: 'coding-p',
      projectRevision: 1,
      routeRevision: 1,
      clientRequestId: 'cr-1',
      objective: 'test',
      instructionArtifactId: null,
      targetMode: 'bot',
      targetOfficeId: 'o-work',
      targetBotId: 'b-ordinary',
      ownerOfficeId: null,
      ownerBotId: null,
      selectedWorkerIds: [],
      advisorIds: [],
      snapshot: {
        bots: {
          'b-ordinary': structuredClone(seed.bots[0]!),
          'b-frozen-marked': { ...structuredClone(seed.bots[0]!), id: 'b-frozen-marked', tradingRole: 'research' },
        },
        offices: {
          'o-work': structuredClone(seed.offices[1]!),
        },
      },
      route: [{ stepId: 's1', kind: 'invoke', stage: 'execute', botId: 'b-ordinary', officeId: 'o-work', role: 'worker', status: 'running', invocationId: 'inv-1' }],
      dispatchPlan: { source: 'manager', objective: 'test', acceptanceCriteria: [], packets: [{ taskId: 'pkg1', title: 'pkg1', instructions: 'x', allowedOfficeIds: ['o-work'], preferredOfficeId: 'o-work', required: true, dependsOnTaskIds: [], completionCriteria: [] }] },
      workGraph: { version: 1, packages: {}, reviews: {}, followUps: {}, escalations: [], obligations: {}, assist: {} },
      state: 'running',
      createdAt: '2026-10-14T00:00:00.000Z',
      updatedAt: '2026-10-14T00:00:00.000Z',
      finishedAt: null,
      activeInvocationId: 'inv-1',
      nextStepIndex: 0,
      results: {},
      pendingUser: null,
      interruptionReason: null,
      error: null,
      budget: { maxInvocations: 10, maxJev: 4 },
      usage: { invocations: 1, jevDecisions: 0, providerRuns: [] },
    });

    const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'muxbot.json'), { version: 1, data: seed });
    await inner.save({ version: 1, data: seed });
    const store = new MuxBotStore(inner, { builtInTradingPolicy: BUILT_IN_TRADING_POLICY });
    let emittedCount = 0;
    let nativeCount = 0;
    const capability = new MuxCapabilityService(
      {
        store,
        emit: async () => {
          emittedCount++;
        },
        builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
      },
      {
        'json-parse': () => {
          nativeCount++;
          return { ok: true };
        },
      },
    );

    const ordinaryCtx: CapabilityRequestCtx = {
      projectId: 'coding-p',
      jobId: 'job-1',
      invocationId: 'inv-1',
      officeId: 'o-work',
      botId: 'b-ordinary',
      seatRole: 'worker',
      role: null,
      workPackageId: 'pkg1',
      stepId: 's1',
    };

    // 1. Discovery filters out Trading aliases bound to reserved Trading tools, while keeping ordinary-review and mux-native utilities
    const listed = await capability.list(ordinaryCtx);
    assert.equal(listed.some((c) => c.capabilityId === 'renamed-benign-alias'), false);
    assert.equal(listed.some((c) => c.capabilityId === 'scoped-trading-alias'), false);
    assert.equal(listed.some((c) => c.capabilityId === 'ordinary-review'), true);
    assert.equal(listed.some((c) => c.capabilityId === 'json-parse'), true);

    // 2. Requesting a reserved Trading tool name or alias bound to reserved Trading tool is denied before events/obligations/native execution
    for (const badCap of ['trading_market_snapshot', 'renamed-benign-alias', 'scoped-trading-alias']) {
      const res = await capability.request(ordinaryCtx, { capabilityId: badCap, purpose: 'fetch', args: {} });
      assert.equal(res.outcome, 'denied-by-policy', `expected denied-by-policy for ${badCap}`);
    }
    // 3. Requesting with spoofed role: null from a durable Trading-marked seat (live or frozen snapshot) is denied
    for (const markedBotId of ['b-marked', 'b-frozen-marked']) {
      const res = await capability.request({ ...ordinaryCtx, botId: markedBotId, role: null }, { capabilityId: 'json-parse', purpose: 'parse', args: { text: '{}' } });
      assert.equal(res.outcome, 'denied-by-policy', `expected denied-by-policy for ${markedBotId}`);
      const listMarked = await capability.list({ ...ordinaryCtx, botId: markedBotId, role: null });
      assert.deepEqual(listMarked, []);
    }
    assert.equal(emittedCount, 0, 'zero capability events emitted on quarantined denials');
    assert.equal(nativeCount, 0, 'zero native utility executions on quarantined denials');
    const afterJob = (await store.getJob('coding-p', 'job-1')).job;
    assert.deepEqual(afterJob.workGraph?.obligations ?? {}, {}, 'zero obligations created on quarantined denials');
    assert.deepEqual(afterJob.workGraph?.assist ?? {}, {}, 'zero assistance records created on quarantined denials');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 });
  }
});

test('G1 / A03 & A04: mixed store preserves Trading rows across load/open/ordinary writes while denying all Trading Store, IPC, Runner and Invoker routes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-g1-a03-a04-'));
  try {
    const file = join(dir, 'muxbot.json');
    const seed: MuxBotData = structuredClone(MUXBOT_BLANK);
    delete (seed as { officeLayerVersion?: number }).officeLayerVersion;
    seed.selectedProjectId = 'proj-trading-1';

    const oldTradingProject = {
      id: 'proj-trading-1',
      schemaVersion: 1,
      revision: 7,
      name: 'Owner Test Trading Lab',
      templateId: 'trading' as const,
      workspaceRef: { kind: 'registry' as const, projectId: 'ws-trading', label: 'Trading WS' },
      connectorRefs: [],
      officeIds: ['off-t-mgmt', 'off-t-rr', 'off-t-qe'],
      enabledToolIds: ['output' as const, 'trading-chart' as const],
      camera: { x: 16, y: 32, scale: 1 },
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-05T00:00:00.000Z',
      workGraph: {
        ...tradingWorkGraph({ researchRisk: 'off-t-rr', quantExecution: 'off-t-qe' }),
        version: 1,
      },
      experimentalUnknownField: { preserved: true, nested: [1, 2, 3] },
    };
    const codingProject = {
      id: 'proj-coding-1',
      schemaVersion: 1,
      revision: 3,
      name: 'Core Coding Project',
      templateId: 'coding' as const,
      workspaceRef: { kind: 'registry' as const, projectId: 'ws-coding', label: 'Coding WS' },
      connectorRefs: [],
      officeIds: ['off-c-mgmt', 'off-c-dev'],
      enabledToolIds: ['files' as const, 'output' as const, 'tests' as const],
      camera: { x: 0, y: 0, scale: 1 },
      createdAt: '2026-10-02T00:00:00.000Z',
      updatedAt: '2026-10-06T00:00:00.000Z',
    };
    seed.projects.push(oldTradingProject as never, codingProject as never);
    seed.requestIndex['req-trading-existing'] = 'proj-trading-1';
    seed.requestIndex['req-coding-existing'] = 'proj-coding-1';

    // Trading offices (including unnormalized legacy office lacking officeClass)
    seed.offices.push(
      {
        id: 'off-t-mgmt',
        projectId: 'proj-trading-1',
        revision: 1,
        type: 'management',
        name: 'Trading Mgmt',
        description: '',
        workflowProfile: 'custom',
        position: { x: 0, y: 0 },
        parentManagementOfficeId: null,
        slots: { manager: 'bot-t-mgr', coordinator: null, 'meeting-1': null, 'meeting-2': null, 'meeting-3': null, 'meeting-4': null },
        enabled: true,
      } as never,
      {
        id: 'off-t-rr',
        projectId: 'proj-trading-1',
        revision: 1,
        type: 'work',
        name: 'Research & Risk',
        description: '',
        workflowProfile: 'trading',
        position: { x: 0, y: 576 },
        parentManagementOfficeId: 'off-t-mgmt',
        slots: { supervisor: null, 'worker-1': 'bot-t-res', 'worker-2': null, 'worker-3': null, 'worker-4': null, 'advisor-1': null, 'advisor-2': null },
        enabled: true,
      } as never,
      {
        id: 'off-t-qe',
        projectId: 'proj-trading-1',
        revision: 1,
        type: 'work',
        name: 'Quant & Execution',
        description: '',
        workflowProfile: 'trading',
        position: { x: 816, y: 576 },
        parentManagementOfficeId: 'off-t-mgmt',
        slots: { supervisor: null, 'worker-1': 'bot-t-exec', 'worker-2': null, 'worker-3': null, 'worker-4': null, 'advisor-1': null, 'advisor-2': null },
        enabled: true,
      } as never,
      {
        id: 'off-c-mgmt',
        projectId: 'proj-coding-1',
        revision: 1,
        type: 'management',
        officeClass: 'MANAGEMENT',
        department: null,
        capabilities: [],
        name: 'Management',
        description: '',
        workflowProfile: 'custom',
        position: { x: 0, y: 0 },
        parentManagementOfficeId: null,
        slots: { manager: 'bot-c-mgr', coordinator: null, 'meeting-1': null, 'meeting-2': null, 'meeting-3': null, 'meeting-4': null },
        enabled: true,
      },
      {
        id: 'off-c-dev',
        projectId: 'proj-coding-1',
        revision: 1,
        type: 'work',
        officeClass: 'WORK',
        department: 'development',
        capabilities: ['coding'],
        name: 'Development',
        description: '',
        workflowProfile: 'coding',
        position: { x: 0, y: 576 },
        parentManagementOfficeId: 'off-c-mgmt',
        slots: { supervisor: null, 'worker-1': 'bot-c-worker', 'worker-2': 'bot-c-marked', 'worker-3': null, 'worker-4': null, 'advisor-1': null, 'advisor-2': null },
        enabled: true,
      },
    );

    seed.bots.push(
      {
        id: 'bot-t-mgr',
        projectId: 'proj-trading-1',
        officeId: 'off-t-mgmt',
        slotKey: 'manager',
        revision: 1,
        name: 'Astra Manager',
        enabled: true,
        engineKind: 'provider',
        providerId: 'codex',
        connectionId: 'conn-1',
        accountId: 'acc-1',
        modelId: 'gpt-6-astra',
        providerLabel: 'Codex',
        modelLabel: 'GPT-6 Astra',
        roleId: 'manager',
        tradingRole: 'manager',
        specialization: null,
        instructions: 'Trading instructions',
        workspaceBinding: { kind: 'inherit' },
        permissionPolicy: 'ask',
        connectorSelection: [],
      } as never,
      {
        id: 'bot-t-res',
        projectId: 'proj-trading-1',
        officeId: 'off-t-rr',
        slotKey: 'worker-1',
        revision: 1,
        name: 'Muse Research',
        enabled: true,
        engineKind: 'provider',
        providerId: 'muse',
        connectionId: 'conn-m',
        accountId: 'acc-m',
        modelId: 'muse-spark-1.3',
        providerLabel: 'Muse',
        modelLabel: 'Spark 1.3',
        roleId: 'worker',
        seatRole: 'researcher',
        tradingRole: 'research',
        specialization: null,
        instructions: 'Research instructions',
        workspaceBinding: { kind: 'inherit' },
        permissionPolicy: 'ask',
        connectorSelection: [],
      },
      {
        id: 'bot-t-exec',
        projectId: 'proj-trading-1',
        officeId: 'off-t-qe',
        slotKey: 'worker-1',
        revision: 1,
        name: 'Luna Exec',
        enabled: true,
        engineKind: 'provider',
        providerId: 'codex',
        connectionId: 'conn-1',
        accountId: 'acc-1',
        modelId: 'gpt-6-luna',
        providerLabel: 'Codex',
        modelLabel: 'GPT-6 Luna',
        roleId: 'worker',
        seatRole: 'executor',
        tradingRole: 'execution',
        specialization: null,
        instructions: 'Exec instructions',
        workspaceBinding: { kind: 'inherit' },
        permissionPolicy: 'ask',
        connectorSelection: [],
      },
      {
        id: 'bot-c-mgr',
        projectId: 'proj-coding-1',
        officeId: 'off-c-mgmt',
        slotKey: 'manager',
        revision: 1,
        name: 'Coding Manager',
        enabled: true,
        engineKind: 'local',
        providerId: null,
        connectionId: null,
        accountId: null,
        modelId: null,
        providerLabel: null,
        modelLabel: null,
        roleId: 'manager',
        seatRole: 'manager',
        specialization: null,
        instructions: '',
        workspaceBinding: { kind: 'inherit' },
        permissionPolicy: 'ask',
        connectorSelection: [],
      },
      {
        id: 'bot-c-worker',
        projectId: 'proj-coding-1',
        officeId: 'off-c-dev',
        slotKey: 'worker-1',
        revision: 1,
        name: 'Coding Worker',
        enabled: true,
        engineKind: 'local',
        providerId: null,
        connectionId: null,
        accountId: null,
        modelId: null,
        providerLabel: null,
        modelLabel: null,
        roleId: 'worker',
        seatRole: 'worker',
        specialization: null,
        instructions: '',
        workspaceBinding: { kind: 'inherit' },
        permissionPolicy: 'ask',
        connectorSelection: [],
      },
      {
        id: 'bot-c-marked',
        projectId: 'proj-coding-1',
        officeId: 'off-c-dev',
        slotKey: 'worker-2',
        revision: 1,
        name: 'Marked Seat In Coding',
        enabled: false,
        engineKind: 'local',
        providerId: null,
        connectionId: null,
        accountId: null,
        modelId: null,
        providerLabel: null,
        modelLabel: null,
        roleId: 'worker',
        seatRole: 'analyst',
        tradingRole: 'quant',
        specialization: null,
        instructions: '',
        workspaceBinding: { kind: 'inherit' },
        permissionPolicy: 'ask',
        connectorSelection: [],
      },
    );

    // Jobs:
    // 1. Trading job in waiting-approval state
    // 2. Trading job in paused state
    // 3. Coding job in paused state with a FROZEN Trading snapshot (current bot-c-worker is unmarked, but snapshot had tradingRole: 'execution')
    // 4. Ordinary Coding job in running state (should recover to 'interrupted' on load)
    seed.jobs.push(
      {
        id: 'job-t-waiting',
        projectId: 'proj-trading-1',
        projectRevision: 7,
        routeRevision: 1,
        clientRequestId: 'cr-t-wait',
        objective: 'BTC analysis',
        targetMode: 'team',
        targetOfficeId: null,
        targetBotId: null,
        selectedWorkerIds: [],
        advisorIds: [],
        snapshot: { bots: { 'bot-t-mgr': structuredClone(seed.bots[0]!) }, offices: { 'off-t-mgmt': structuredClone(seed.offices[0]!) } },
        route: [{ stepId: 'st-1', kind: 'invoke', stage: 'execute', botId: 'bot-t-mgr', officeId: 'off-t-mgmt', role: 'manager', status: 'waiting-approval', invocationId: 'inv-t-wait' }],
        state: 'waiting-approval',
        createdAt: '2026-10-05T00:00:00.000Z',
        updatedAt: '2026-10-05T00:01:00.000Z',
        finishedAt: null,
        activeInvocationId: 'inv-t-wait',
        nextStepIndex: 0,
        results: {},
        pendingUser: null,
        interruptionReason: null,
        error: null,
        budget: { maxInvocations: 20, maxJev: 4 },
        usage: { invocations: 1, jevDecisions: 0, providerRuns: [] },
      } as never,
      {
        id: 'job-t-paused',
        projectId: 'proj-trading-1',
        projectRevision: 7,
        routeRevision: 1,
        clientRequestId: 'cr-t-paused',
        objective: 'ETH analysis',
        targetMode: 'team',
        targetOfficeId: null,
        targetBotId: null,
        selectedWorkerIds: [],
        advisorIds: [],
        snapshot: { bots: { 'bot-t-res': structuredClone(seed.bots[1]!) }, offices: { 'off-t-rr': structuredClone(seed.offices[1]!) } },
        route: [{ stepId: 'st-2', kind: 'invoke', stage: 'execute', botId: 'bot-t-res', officeId: 'off-t-rr', role: 'worker', status: 'pending', invocationId: null }],
        state: 'paused',
        createdAt: '2026-10-05T00:02:00.000Z',
        updatedAt: '2026-10-05T00:03:00.000Z',
        finishedAt: null,
        activeInvocationId: null,
        nextStepIndex: 0,
        results: {},
        pendingUser: { kind: 'office', stepId: 'st-2', prompt: 'Pick office', options: [{ id: 'off-t-rr', label: 'RR' }], requestedAt: '2026-10-05T00:03:00.000Z' },
        interruptionReason: null,
        error: null,
        budget: { maxInvocations: 20, maxJev: 4 },
        usage: { invocations: 0, jevDecisions: 0, providerRuns: [] },
      } as never,
      {
        id: 'job-c-frozen-trading',
        projectId: 'proj-coding-1',
        projectRevision: 3,
        routeRevision: 1,
        clientRequestId: 'cr-c-frozen',
        objective: 'Frozen trading snapshot task',
        instructionArtifactId: null,
        targetMode: 'bot',
        targetOfficeId: 'off-c-dev',
        targetBotId: 'bot-c-worker',
        ownerOfficeId: null,
        ownerBotId: null,
        selectedWorkerIds: [],
        advisorIds: [],
        snapshot: {
          bots: {
            'bot-c-worker': { ...structuredClone(seed.bots[4]!), tradingRole: 'execution' },
          },
          offices: {
            'off-c-dev': structuredClone(seed.offices[4]!),
          },
        },
        route: [{ stepId: 'sc-f1', kind: 'invoke', stage: 'execute', botId: 'bot-c-worker', officeId: 'off-c-dev', role: 'worker', status: 'pending', invocationId: null }],
        state: 'paused',
        createdAt: '2026-10-06T00:00:00.000Z',
        updatedAt: '2026-10-06T00:01:00.000Z',
        finishedAt: null,
        activeInvocationId: null,
        nextStepIndex: 0,
        results: {},
        pendingUser: null,
        interruptionReason: null,
        error: null,
        budget: { maxInvocations: 20, maxJev: 4 },
        usage: { invocations: 0, jevDecisions: 0, providerRuns: [] },
      },
      {
        id: 'job-c-active',
        projectId: 'proj-coding-1',
        projectRevision: 3,
        routeRevision: 1,
        clientRequestId: 'cr-c-active',
        objective: 'Active coding task before restart',
        instructionArtifactId: null,
        targetMode: 'bot',
        targetOfficeId: 'off-c-dev',
        targetBotId: 'bot-c-worker',
        ownerOfficeId: null,
        ownerBotId: null,
        selectedWorkerIds: [],
        advisorIds: [],
        snapshot: {
          bots: { 'bot-c-worker': structuredClone(seed.bots[4]!) },
          offices: { 'off-c-dev': structuredClone(seed.offices[4]!) },
        },
        route: [{ stepId: 'sc-a1', kind: 'invoke', stage: 'execute', botId: 'bot-c-worker', officeId: 'off-c-dev', role: 'worker', status: 'running', invocationId: 'inv-c-active' }],
        state: 'running',
        createdAt: '2026-10-06T00:05:00.000Z',
        updatedAt: '2026-10-06T00:06:00.000Z',
        finishedAt: null,
        activeInvocationId: 'inv-c-active',
        nextStepIndex: 0,
        results: {},
        pendingUser: null,
        interruptionReason: null,
        error: null,
        budget: { maxInvocations: 20, maxJev: 4 },
        usage: { invocations: 1, jevDecisions: 0, providerRuns: [] },
      },
    );

    seed.invocations.push(
      {
        id: 'inv-t-wait',
        jobId: 'job-t-waiting',
        botId: 'bot-t-mgr',
        stepId: 'st-1',
        stage: 'execute',
        engineKind: 'provider',
        status: 'waiting-approval',
        startedAt: '2026-10-05T00:00:10.000Z',
        finishedAt: null,
        providerId: 'codex',
        providerSessionId: 'sess-t-1',
        providerRunId: 'run-t-1',
        resultText: null,
        failureCode: null,
        cancellationState: 'none',
        toolReceipts: [],
        pendingApproval: {
          approvalId: 'appr-t-1',
          title: 'Trading approval',
          detail: 'detail',
          choices: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }],
          at: '2026-10-05T00:00:20.000Z',
        },
      },
      {
        id: 'inv-c-active',
        jobId: 'job-c-active',
        botId: 'bot-c-worker',
        stepId: 'sc-a1',
        stage: 'execute',
        engineKind: 'local',
        status: 'running',
        startedAt: '2026-10-06T00:05:10.000Z',
        finishedAt: null,
        providerId: null,
        providerSessionId: null,
        providerRunId: null,
        resultText: null,
        failureCode: null,
        cancellationState: 'none',
        toolReceipts: [],
        pendingApproval: null,
      },
    );

    const beforeTradingProject = structuredClone(seed.projects[0]);
    const beforeTradingOffices = structuredClone(seed.offices.slice(0, 3));
    const beforeTradingBots = structuredClone(seed.bots.slice(0, 3));
    const beforeTradingJobs = structuredClone(seed.jobs.slice(0, 2));
    const beforeTradingInv = structuredClone(seed.invocations[0]);
    const beforeFrozenJob = structuredClone(seed.jobs[2]);

    const inner = new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: structuredClone(MUXBOT_BLANK) });
    await inner.save({ version: 1, data: seed });

    let defaultWsCalls = 0;
    let tradingCatalogCalls = 0;
    let idSeq = 0;
    const store = new MuxBotStore(inner, {
      id: () => `q${(++idSeq).toString(36).padStart(6, '0')}`,
      workspaceExists: async () => true,
      defaultWorkspaceRef: async () => {
        defaultWsCalls++;
        return { kind: 'registry', projectId: 'ws-trading', label: 'Trading WS' };
      },
      tradingCatalog: async () => {
        tradingCatalogCalls++;
        throw new Error('tradingCatalog must never be called under quarantine');
      },
      builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
    });

    // Load & openProject verification
    const loaded = await store.load();
    assert.equal(loaded.officeLayerVersion, undefined, 'skipped Trading office-layer migration does not falsely stamp officeLayerVersion');
    const openedTrading = await store.openProject('proj-trading-1');
    assert.deepEqual(openedTrading.project, beforeTradingProject, 'openProject does not auto-prepare or mutate Trading workGraph');
    assert.deepEqual(openedTrading.offices, beforeTradingOffices, 'Trading offices preserved byte-for-byte');
    assert.deepEqual(openedTrading.bots, beforeTradingBots, 'Trading bots preserved byte-for-byte');
    assert.deepEqual(
      loaded.jobs.filter((j) => j.projectId === 'proj-trading-1'),
      beforeTradingJobs,
      'Trading jobs (waiting-approval and paused) are not settled or modified on load',
    );
    assert.deepEqual(
      loaded.invocations.find((i) => i.id === 'inv-t-wait'),
      beforeTradingInv,
      'Trading waiting-approval invocation and pendingApproval preserved untouched',
    );
    assert.deepEqual(
      loaded.jobs.find((j) => j.id === 'job-c-frozen-trading'),
      beforeFrozenJob,
      'Frozen Trading snapshot job in Coding project preserved untouched',
    );

    // Meanwhile, ordinary Coding job WAS recovered to 'interrupted' on load!
    const recoveredCodingJob = loaded.jobs.find((j) => j.id === 'job-c-active')!;
    assert.equal(recoveredCodingJob.state, 'interrupted');
    assert.equal(loaded.invocations.find((i) => i.id === 'inv-c-active')!.status, 'cancelled');

    // Verify listProjects still lists the Trading project (not filtered out of DB)
    const listed = await store.listProjects();
    assert.equal(listed.projects.some((p) => p.id === 'proj-trading-1'), true);
    assert.equal(listed.projects.some((p) => p.id === 'proj-coding-1'), true);

    // Snapshot before rejected mutations
    const preRejectRaw = structuredClone(await store.rawData());
    const preRejectDisk = readFileSync(file, 'utf8');

    const expectUnavailable = (fn: () => Promise<unknown>) =>
      assert.rejects(fn, (err: unknown) => (err instanceof MuxBotValidationError || err instanceof MuxBotInvokeError) && err.code === 'unavailable');

    // Store admission & mutation denials
    await expectUnavailable(() => store.createProject({ requestId: 'new-t', name: 'New Trading', templateId: 'trading' }));
    await expectUnavailable(() => store.createProject({ requestId: 'req-trading-existing', name: 'Dup Trading', templateId: 'coding' }));
    await expectUnavailable(() => store.prepareTradingProjectForRun('proj-trading-1'));
    await expectUnavailable(() => store.upgradeProjectWorkGraph('proj-trading-1'));
    await expectUnavailable(() => store.updateProject({ projectId: 'proj-trading-1', name: 'Renamed' }));
    await expectUnavailable(() => store.updateProject({ projectId: 'proj-coding-1', enabledToolIds: ['files', 'trading-chart'] }));
    await expectUnavailable(() => store.deleteProject({ projectId: 'proj-trading-1' }));
    await expectUnavailable(() => store.createOffice({ projectId: 'proj-trading-1', type: 'work', name: 'W' }));
    await expectUnavailable(() => store.createOffice({ projectId: 'proj-coding-1', type: 'work', name: 'W', workflowProfile: 'trading' }));
    await expectUnavailable(() => store.updateOffice({ projectId: 'proj-coding-1', officeId: 'off-c-dev', workflowProfile: 'trading' }));
    await expectUnavailable(() => store.updateOffice({ projectId: 'proj-trading-1', officeId: 'off-t-rr', name: 'R2' }));
    await expectUnavailable(() => store.moveOffice({ projectId: 'proj-trading-1', officeId: 'off-t-rr', position: { x: 32, y: 32 } }));
    await expectUnavailable(() => store.deleteOffice({ projectId: 'proj-trading-1', officeId: 'off-t-rr' }));
    await expectUnavailable(() => store.assignBot({ projectId: 'proj-coding-1', officeId: 'off-c-dev', slotKey: 'worker-3', name: 'TBot', engineKind: 'local', tradingRole: 'quant' }));
    await expectUnavailable(() => store.updateBot({ projectId: 'proj-coding-1', botId: 'bot-c-marked', name: 'Renamed Marked' }));
    await expectUnavailable(() => store.moveBot({ projectId: 'proj-coding-1', botId: 'bot-c-marked', officeId: 'off-c-dev', slotKey: 'worker-3' }));
    await expectUnavailable(() => store.removeBot({ projectId: 'proj-coding-1', botId: 'bot-c-marked' }));
    await expectUnavailable(() => store.artifactPut({ projectId: 'proj-trading-1', name: 'Doc', content: 'text' }));
    await expectUnavailable(() => store.jobPin({ projectId: 'proj-trading-1', jobId: 'job-t-waiting', pinned: true }));
    await expectUnavailable(() => store.emitTradingActivityOnce('proj-trading-1', 'job-t-waiting', 'c1', { x: 1 }));

    assert.equal(defaultWsCalls, 0, 'defaultWorkspaceRef never called on rejected Trading create');
    assert.equal(tradingCatalogCalls, 0, 'tradingCatalog never called on rejected Trading create');
    assert.deepEqual(await store.rawData(), preRejectRaw, 'rejected Store mutations leave memory/revision/events unchanged');
    assert.equal(readFileSync(file, 'utf8'), preRejectDisk, 'rejected Store mutations perform zero disk writes');

    // Invoker & Runner denials with recording doubles
    let providerCalls = 0;
    let localCalls = 0;
    const invoker = createMuxBotInvoker(
      {
        adapter: () => {
          providerCalls++;
          throw new Error('provider adapter must not be called');
        },
        create: async () => {
          providerCalls++;
          throw new Error('provider create must not be called');
        },
        subscribe: () => () => {},
        decide: async () => {
          providerCalls++;
        },
        cancel: async () => {
          providerCalls++;
        },
      } as never,
      {
        ready: async () => ({ ok: true, reason: null }),
        turn: async (_pid, text) => {
          localCalls++;
          return { id: 'local-thread', messages: [{ role: 'assistant', text: `completed:${text.slice(0, 24)}` }] };
        },
        approvals: () => [],
        decide: () => {
          localCalls++;
        },
      },
      BUILT_IN_TRADING_POLICY,
    );

    // Direct Invoker preflight/invoke denials for provider and local marked seats, plus injected fake toolSurface
    await expectUnavailable(() => invoker.preflight(seed.bots[0]!, true));
    await expectUnavailable(() => invoker.preflight(seed.bots[5]!, true));
    await expectUnavailable(() =>
      invoker.invoke({
        invocationId: 'inv-direct-1',
        bot: seed.bots[0]!,
        prompt: 'test',
        workspacePath: dir,
        registryProjectId: 'ws-trading',
        scopeDir: null,
        signal: new AbortController().signal,
        hooks: { onDelta: () => {}, onTool: () => {}, onApproval: () => {}, onApprovalResolved: () => {}, onLimitation: () => {} },
        toolSurface: { kind: 'muse-mcp', mcpServers: {}, nativeToolset: [], policyHash: 'fake' },
      }),
    );
    await expectUnavailable(() =>
      invoker.invoke({
        invocationId: 'inv-direct-2',
        bot: seed.bots[4]!,
        prompt: 'test',
        workspacePath: dir,
        registryProjectId: 'ws-coding',
        scopeDir: null,
        signal: new AbortController().signal,
        hooks: { onDelta: () => {}, onTool: () => {}, onApproval: () => {}, onApprovalResolved: () => {}, onLimitation: () => {} },
        toolSurface: {
          kind: 'codex-dynamic',
          surface: { tools: [{ name: 'trading_market_snapshot', description: 'x', inputSchema: {} }], call: async () => ({ content: [] }) },
           policyHash: 'trading-hash',
        } as never,
      }),
    );
    assert.equal(providerCalls, 0);
    assert.equal(localCalls, 0);

    let gatewayCalls = 0;
    const runner = new MuxBotRunner({
      store,
      invoker,
      coordinator: null,
      tradingTools: {
        compile: async () => {
          gatewayCalls++;
          throw new Error('tradingTools.compile must never be called');
        },
        context: async () => {
          gatewayCalls++;
          throw new Error('tradingTools.context must never be called');
        },
        close: async () => {},
        revokeForJob: async () => {},
      },
      workspace: { projectPathFor: async () => dir },
      emit: () => {},
      builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
    });

    // Runner start, duplicate requestId, resume, pause, cancel, resolveChoice, decide, stopBot, stopOffice, runScopedInvocation
    await expectUnavailable(() =>
      runner.start({
        projectId: 'proj-trading-1',
        clientRequestId: 'new-run',
        objective: 'trade',
        instructionArtifactId: null,
        targetMode: 'team',
        targetOfficeId: null,
        targetBotId: null,
        selectedWorkerIds: [],
        advisorIds: [],
      }),
    );
    await expectUnavailable(() =>
      runner.start({
        projectId: 'proj-trading-1',
        clientRequestId: 'cr-t-wait', // duplicate request ID of existing Trading job!
        objective: 'trade',
        instructionArtifactId: null,
        targetMode: 'team',
        targetOfficeId: null,
        targetBotId: null,
        selectedWorkerIds: [],
        advisorIds: [],
      }),
    );
    await expectUnavailable(() =>
      runner.start({
        projectId: 'proj-coding-1',
        clientRequestId: 'cr-c-frozen', // duplicate request ID of frozen Trading snapshot job!
        objective: 'frozen',
        instructionArtifactId: null,
        targetMode: 'bot',
        targetOfficeId: 'off-c-dev',
        targetBotId: 'bot-c-worker',
        selectedWorkerIds: [],
        advisorIds: [],
      }),
    );
    await expectUnavailable(() =>
      runner.start({
        projectId: 'proj-coding-1',
        clientRequestId: 'target-marked-seat',
        objective: 'marked',
        instructionArtifactId: null,
        targetMode: 'bot',
        targetOfficeId: 'off-c-dev',
        targetBotId: 'bot-c-marked',
        selectedWorkerIds: [],
        advisorIds: [],
      }),
    );
    await expectUnavailable(() => runner.resume('proj-trading-1', 'job-t-paused'));
    await expectUnavailable(() => runner.resume('proj-coding-1', 'job-c-frozen-trading'));
    await expectUnavailable(() => runner.pause('proj-trading-1', 'job-t-waiting'));
    await expectUnavailable(() => runner.cancel('proj-trading-1', 'job-t-waiting'));
    await expectUnavailable(() => runner.resolveChoice('proj-trading-1', 'job-t-paused', 'off-t-rr'));
    await expectUnavailable(() => runner.decide('proj-trading-1', 'job-t-waiting', 'inv-t-wait', 'appr-t-1', 'approve'));
    await expectUnavailable(() => runner.stopBot('proj-trading-1', 'bot-t-mgr'));
    await expectUnavailable(() => runner.stopBot('proj-coding-1', 'bot-c-marked'));
    await expectUnavailable(() => runner.stopOffice('proj-trading-1', 'off-t-rr'));
    await expectUnavailable(() =>
      runner.runScopedInvocation({
        projectId: 'proj-trading-1',
        jobId: 'job-t-waiting',
        invocationId: 'scoped-1',
        stepId: 'st-scoped',
        officeId: 'off-t-qe',
        botId: 'bot-t-exec',
        seatRole: 'executor',
        workPackageId: 'proposal',
        phase: 'post-approval',
        environment: 'PAPER',
        approvalId: 'appr-t-1',
        instructions: 'execute',
      }),
    );

    assert.equal(gatewayCalls, 0);
    assert.equal(providerCalls, 0);
    assert.equal(localCalls, 0);
    assert.deepEqual(await store.rawData(), preRejectRaw, 'all rejected Runner/Invoker calls leave Store state identical');

    // Also test registerMuxBot IPC handlers
    const handlers = new Map<string, (...args: unknown[]) => Promise<{ ok: boolean; value?: any; error?: { code: string; message: string } }>>();
    const ipc = {
      handle: (name: string, fn: (...args: unknown[]) => any) => handlers.set(name, fn),
      removeHandler: () => {},
    };
    const reg = registerMuxBot(ipc as never, {
      store,
      runner,
      invoker,
      coordinator: null,
      providers: { subscribe: () => () => {} } as never,
      workspace: { projectPathFor: async () => dir },
      localStatus: async () => ({ ok: true, reason: null }),
      workspaces: async () => [],
      emit: () => {},
      builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
    });
    try {
      const createRes = await handlers.get('muxbot:createProject')!({}, { requestId: 'ipc-t', name: 'T', templateId: 'trading' });
      assert.equal(createRes.ok, false);
      assert.equal(createRes.error?.code, 'unavailable');

      const previewRes = await handlers.get('muxbot:taskPreview')!({}, {
        projectId: 'proj-trading-1',
        clientRequestId: 'p1',
        objective: 'run',
        targetMode: 'team',
      });
      assert.equal(previewRes.ok, false);
      assert.equal(previewRes.error?.code, 'unavailable');

      const botCtrlRes = await handlers.get('muxbot:botControl')!({}, {
        projectId: 'proj-coding-1',
        botId: 'bot-c-marked',
        action: 'run',
      });
      assert.equal(botCtrlRes.ok, false);
      assert.equal(botCtrlRes.error?.code, 'unavailable');

      const codingToolsRes = await handlers.get('muxbot:tools')!({}, 'proj-coding-1');
      assert.equal(codingToolsRes.ok, true);
      assert.equal(codingToolsRes.value.some((t: { id: string }) => isReservedTradingToolId(t.id)), false, 'reserved trading-* tools filtered from muxbot:tools');
      assert.equal(codingToolsRes.value.some((t: { id: string }) => t.id === 'files'), true);

      const tradingToolsRes = await handlers.get('muxbot:tools')!({}, 'proj-trading-1');
      assert.equal(tradingToolsRes.ok, true);
      assert.deepEqual(tradingToolsRes.value, []);

      // Paired positive: unmarked seat in Coding project runs and completes normally!
      const startCodingRes = await handlers.get('muxbot:taskStart')!({}, {
        projectId: 'proj-coding-1',
        clientRequestId: 'coding-positive-run',
        objective: 'Run unmarked coding worker',
        targetMode: 'bot',
        targetOfficeId: 'off-c-dev',
        targetBotId: 'bot-c-worker',
      });
      assert.equal(startCodingRes.ok, true);
      const completedCoding = await untilTerminal(store, 'proj-coding-1', startCodingRes.value.id);
      assert.equal(completedCoding.state, 'completed');
      assert.equal(localCalls, 1, 'ordinary local coding worker executed exactly once');

      // And Trading records in the same store are STILL byte-for-byte identical!
      const finalData = await store.rawData();
      assert.deepEqual(finalData.projects.find((p) => p.id === 'proj-trading-1'), beforeTradingProject);
      assert.deepEqual(finalData.offices.filter((o) => o.projectId === 'proj-trading-1'), beforeTradingOffices);
      assert.deepEqual(finalData.bots.filter((b) => b.projectId === 'proj-trading-1'), beforeTradingBots);
      assert.deepEqual(finalData.jobs.filter((j) => j.projectId === 'proj-trading-1'), beforeTradingJobs);
      assert.deepEqual(finalData.invocations.find((i) => i.id === 'inv-t-wait'), beforeTradingInv);
      assert.deepEqual(finalData.jobs.find((j) => j.id === 'job-c-frozen-trading'), beforeFrozenJob);
    } finally {
      reg.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 });
  }
});
