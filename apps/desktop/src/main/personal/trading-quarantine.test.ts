import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import { PersonalAgentRuntime } from './runtime.js';
import { StudioPersonalReports } from './studio-reports.js';
import { MUXBOT_BLANK, type MuxBotData, type MuxBotStore } from '../muxbot/store.js';
import { PersonalValidationError } from '../../personal/contracts.js';
import type { StudioReportContextRef } from '../../personal/notices.js';
import {
  BUILT_IN_TRADING_POLICY,
  isBuiltInTradingPersonalRequest,
} from '../../shared/built-in-trading-policy.js';

test('G1 / A07: personal built-in Trading request recognizer distinguishes built-in Trading asks and follow-ups from general finance chat and quoted mentions', () => {
  for (const ask of [
    'Show the latest trading report',
    'Please summarize my built-in MuxCode Trading report',
    'Open Trading Studio',
    'Connect my Binance trading account',
    'Arm live trading',
    'Check my trading wallet',
    'عطني تقرير عن آخر عملية تداول',
    'اعرض تقرير التداول',
    'شغل استوديو التداول',
    'اربط محفظة التداول',
  ]) {
    assert.equal(isBuiltInTradingPersonalRequest(ask), true, `expected true for: ${ask}`);
  }

  for (const follow of ['try again', 'status', 'why did it wait?', 'approve it', 'حاول مرة أخرى', 'الحالة', 'ليش انتظرت']) {
    assert.equal(isBuiltInTradingPersonalRequest(follow, true), true, `expected true for follow-up: ${follow}`);
    assert.equal(
      isBuiltInTradingPersonalRequest(follow, false, ['Show the latest trading report']),
      true,
      `expected true for priorUserTexts follow-up: ${follow}`,
    );
  }

  for (const ordinary of [
    'Explain trading and how limit orders work in financial markets',
    'What is spot trading vs futures?',
    'Here is a report about BTCUSDT: "Trading Studio is mentioned in this quote"',
    '"Show the latest trading report"',
    'Can you read an email that mentions trading report?',
    'هل يمكنك قراءة بريد يحتوي على تقرير تداول؟',
    'اشرح لي كيف يعمل التداول في الأسواق المالية',
    'Explain this TypeScript error in runner.ts',
  ]) {
    assert.equal(isBuiltInTradingPersonalRequest(ordinary, false), false, `expected false for: ${ordinary}`);
  }
});

test('G1 / A07 & A08: PersonalAgentRuntime and StudioPersonalReports refuse built-in Trading reports, actions, follow-ups, scheduled tasks and selected Trading report contexts before any downstream spy fires while preserving ordinary chat and Coding reports', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'personal-g1-quarantine-'));
  try {
    let idSeq = 0;
    const personalFile = join(dir, 'personal-muxbot.json');
    const personal = new PersonalStore(
      new JsonStore<{ version: 1; data: PersonalData }>(personalFile, {
        version: 1,
        data: structuredClone(PERSONAL_BLANK),
      }),
      {
        now: () => Date.parse('2026-10-15T00:00:00.000Z') + idSeq * 1000,
        id: () => `pm${(++idSeq).toString().padStart(8, '0')}`,
        providerFacts: async () => ({
          providerId: 'codex',
          providerLabel: 'Codex',
          connectionId: 'conn-1',
          generation: 1,
          accountId: 'acc-1',
          accountLabel: 'Owner',
          plan: 'subscription',
          accessState: 'available',
          provenance: 'subscription',
          reason: null,
          models: [{ modelId: 'gpt-6-astra', displayName: 'GPT-6 Astra' }],
        }),
        workspaceExists: async () => true,
      },
    );

    const { detail } = await personal.createBot({
      requestId: 'create-bot-1',
      name: 'Personal Assistant',
      color: 'azure',
      engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-6-astra' },
      permissionPolicy: 'ask',
      workspace: { kind: 'registry', projectId: 'ws-1', label: 'Workspace 1' },
      instructions: 'Be helpful.',
      connectorIds: ['gmail'],
    });
    const botId = detail.bot.id;

    // Seed an existing historical Trading studio-report notice in Personal to verify old notices are preserved untouched
    const studioSnapshot: MuxBotData = structuredClone(MUXBOT_BLANK);
    studioSnapshot.projects = [
      {
        id: 'proj-trading',
        schemaVersion: 1,
        revision: 1,
        name: 'Old Trading Project',
        templateId: 'trading',
        workspaceRef: { kind: 'registry', projectId: 'ws-1', label: 'WS' },
        connectorRefs: [],
        officeIds: ['off-trading'],
        enabledToolIds: ['output'],
        camera: { x: 0, y: 0, scale: 1 },
        createdAt: '2026-10-10T00:00:00.000Z',
        updatedAt: '2026-10-10T00:00:00.000Z',
      },
      {
        id: 'proj-coding',
        schemaVersion: 1,
        revision: 1,
        name: 'Active Coding Project',
        templateId: 'coding',
        workspaceRef: { kind: 'registry', projectId: 'ws-1', label: 'WS' },
        connectorRefs: [],
        officeIds: ['off-coding'],
        enabledToolIds: ['files', 'output', 'tests'],
        camera: { x: 0, y: 0, scale: 1 },
        createdAt: '2026-10-10T00:00:00.000Z',
        updatedAt: '2026-10-10T00:00:00.000Z',
      },
    ];
    studioSnapshot.offices = [
      {
        id: 'off-trading',
        projectId: 'proj-trading',
        revision: 1,
        type: 'work',
        officeClass: 'WORK',
        department: 'research',
        capabilities: [],
        name: 'Research & Risk',
        description: '',
        workflowProfile: 'trading',
        position: { x: 0, y: 0 },
        parentManagementOfficeId: null,
        slots: {},
        enabled: true,
      },
      {
        id: 'off-coding',
        projectId: 'proj-coding',
        revision: 1,
        type: 'work',
        officeClass: 'WORK',
        department: 'development',
        capabilities: ['coding'],
        name: 'Development',
        description: '',
        workflowProfile: 'coding',
        position: { x: 0, y: 0 },
        parentManagementOfficeId: null,
        slots: {},
        enabled: true,
      },
    ];
    studioSnapshot.jobs = [
      {
        id: 'job-trading-done',
        projectId: 'proj-trading',
        state: 'completed',
        finishedAt: '2026-10-15T01:00:00.000Z',
        route: [{ stepId: 'st-t1', kind: 'invoke', officeId: 'off-trading', status: 'completed', invocationId: 'inv-t1', botId: 'bot-t1', stage: 'execute' }],
        results: { 'st-t1': { summary: 'TRADING_SECRET_RESULT_BODY', limitations: null } },
      } as never,
      {
        id: 'job-coding-done', workspaceReadPolicyVersion: 1,
        projectId: 'proj-coding',
        state: 'completed',
        finishedAt: '2026-10-15T01:00:00.000Z',
        route: [{ stepId: 'st-c1', kind: 'invoke', officeId: 'off-coding', status: 'completed', invocationId: 'inv-c1', botId: 'bot-c1', stage: 'execute' }],
        results: { 'st-c1': { summary: 'CODING_ACCEPTED_SUMMARY_TEXT', limitations: null } },
      } as never,
    ];
    studioSnapshot.invocations = [
      {
        id: 'inv-t1',
        jobId: 'job-trading-done',
        stepId: 'st-t1',
        botId: 'bot-t1',
        stage: 'execute',
        status: 'completed',
        failureCode: null,
        resultText: 'TRADING_SECRET_RESULT_BODY',
      } as never,
      {
        id: 'inv-c1',
        jobId: 'job-coding-done',
        stepId: 'st-c1',
        botId: 'bot-c1',
        stage: 'execute',
        status: 'completed',
        failureCode: null,
        resultText: 'CODING_ACCEPTED_FULL_RESULT_TEXT',
      } as never,
    ];

    // Pre-seed a historical Trading route and notice in PersonalStore before attaching StudioPersonalReports
    await personal.setStudioRoute('proj-trading', 'off-trading', botId);
    const tradingRoute = (await personal.committedSnapshot()).studioRoutes.find((r) => r.projectId === 'proj-trading')!;
    const oldNoticeMsg = await personal.appendStudioReport({
      botId,
      projectId: 'proj-trading',
      officeId: 'off-trading',
      routeId: tradingRoute.routeId,
      completionAt: '2026-10-15T00:30:00.000Z',
      deliveryKey: 'old-trading-delivery-key',
      notice: {
        kind: 'studio-report',
        eventId: 'studio:proj-trading:job-old:v1',
        reportVersion: 'v1'.padEnd(24, '0'),
        deliveryKey: 'old-trading-delivery-key',
        routeId: tradingRoute.routeId,
        projectId: 'proj-trading',
        officeId: 'off-trading',
        jobId: 'job-trading-done',
        projectName: 'Old Trading Project',
        officeName: 'Research & Risk',
        title: 'Completed Studio work',
        status: 'completed',
        sourceAt: '2026-10-15T00:30:00.000Z',
        summary: 'Old historical summary',
        provenance: { stepIds: ['st-t1'] },
      },
      text: 'Old Trading Project / Research & Risk: Old historical summary',
      validateSource: async () => true,
    });
    assert.ok(oldNoticeMsg, 'historical Trading notice seeded');

    const studioStore = {
      committedSnapshot: async () => structuredClone(studioSnapshot),
      onChange: () => () => undefined,
    } as unknown as MuxBotStore;

    const studioReports = new StudioPersonalReports({
      personal,
      studio: studioStore,
      emit: () => {},
      builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
    });

    // A08: StudioPersonalReports refuses all Trading route/open/fetch/context/delivery calls and reconcile skips Trading
    await studioReports.reconcile();
    const msgsAfterReconcile = (await personal.detail(botId)).messages;
    assert.equal(
      msgsAfterReconcile.filter((m) => m.notice?.kind === 'studio-report' && m.notice.projectId === 'proj-trading').length,
      1,
      'reconcile did not deliver a new Trading report while preserving the old notice',
    );

    const expectPersonalUnavailable = (fn: () => Promise<unknown>) =>
      assert.rejects(fn, (err: unknown) => err instanceof PersonalValidationError && err.code === 'unavailable');

    await expectPersonalUnavailable(() => studioReports.studioRouteView({ projectId: 'proj-trading', officeId: 'off-trading' }));
    await expectPersonalUnavailable(() => studioReports.studioRoute({ projectId: 'proj-trading', officeId: 'off-trading', botId }));
    await expectPersonalUnavailable(() => studioReports.studioDeliveryState({ projectId: 'proj-trading', jobId: 'job-trading-done', officeId: 'off-trading' }));
    await expectPersonalUnavailable(() => studioReports.studioReportOpen({ botId, messageId: oldNoticeMsg!.id }));
    await expectPersonalUnavailable(() => studioReports.studioReportFetch({ botId, messageId: oldNoticeMsg!.id }));
    await expectPersonalUnavailable(() => studioReports.studioReportContext({ botId, messageId: oldNoticeMsg!.id }));

    const forgedTradingRef: StudioReportContextRef = {
      messageId: oldNoticeMsg!.id,
      projectId: 'proj-trading',
      officeId: 'off-trading',
      jobId: 'job-trading-done',
      reportVersion: 'v1'.padEnd(24, '0'),
      routeId: tradingRoute.routeId,
      sourceHash: 'a'.repeat(64),
    };
    await expectPersonalUnavailable(() =>
      studioReports.studioReportContext({ botId, messageId: oldNoticeMsg!.id, expected: forgedTradingRef }),
    );

    // Paired positive A08: Coding Studio report routing, delivery, open, fetch and context work normally!
    const codingRouteView = await studioReports.studioRoute({ projectId: 'proj-coding', officeId: 'off-coding', botId });
    assert.equal(codingRouteView.route?.botId, botId);
    const codingNoticeMsg = (await personal.detail(botId)).messages.find(
      (m) => m.notice?.kind === 'studio-report' && m.notice.projectId === 'proj-coding',
    );
    assert.ok(codingNoticeMsg, 'Coding Studio report delivered to Personal');
    const codingOpened = await studioReports.studioReportOpen({ botId, messageId: codingNoticeMsg!.id });
    assert.equal(codingOpened.projectId, 'proj-coding');
    const codingFetched = await studioReports.studioReportFetch({ botId, messageId: codingNoticeMsg!.id });
    assert.equal(codingFetched?.summary, 'CODING_ACCEPTED_SUMMARY_TEXT');
    const codingCtx = await studioReports.studioReportContext({ botId, messageId: codingNoticeMsg!.id });
    assert.equal(codingCtx.text, 'CODING_ACCEPTED_FULL_RESULT_TEXT');

    // Now test PersonalAgentRuntime with recording/throwing spies (A07)
    let spyReaderCalls = 0;
    let spyProviderCalls = 0;
    let spyLocalCalls = 0;
    let spyMailStatusCalls = 0;
    let spyAttachmentCalls = 0;
    let allowDownstreamForPositive = false;
    const sentPrompts: string[] = [];

    const runtime = new PersonalAgentRuntime({
      store: personal,
      builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
      tradingReports: {
        dispatch: async () => {
          spyReaderCalls++;
          throw new Error('tradingReports.dispatch must never be called under quarantine');
        },
      },
      resolveReportContext: (bId, ref) => studioReports.studioReportContext({ botId: bId, messageId: ref.messageId, expected: ref }),
      attachments: {
        validate: async () => {
          spyAttachmentCalls++;
          if (!allowDownstreamForPositive) throw new Error('attachments.validate must not fire on Trading refusal');
        },
        input: async (_b: unknown, _f: unknown, _t: unknown, text: string) => {
          spyAttachmentCalls++;
          if (!allowDownstreamForPositive) throw new Error('attachments.input must not fire on Trading refusal');
          return { text };
        },
      } as never,
      providers: {
        subscribe: () => () => undefined,
        adapter: () => {
          spyProviderCalls++;
          if (!allowDownstreamForPositive) throw new Error('providers.adapter must not fire on Trading refusal');
          return {
            connection: () => ({
              providerId: 'codex',
              connectionId: 'conn-1',
              accountId: 'acc-1',
              generation: 1,
              state: 'connected',
              authentication: 'signed-in',
              accessState: 'available',
            }),
            models: async () => [{ modelId: 'gpt-6-astra', capabilities: { images: true } }],
          };
        },
        create: async () => {
          spyProviderCalls++;
          if (!allowDownstreamForPositive) throw new Error('providers.create must not fire on Trading refusal');
          return {
            sessionId: 'sess-pos-1',
            runtimeSessionId: 'rt-pos-1',
            providerId: 'codex',
            modelId: 'gpt-6-astra',
            connectionId: 'conn-1',
            accountId: 'acc-1',
          };
        },
        setApproval: async (_s: string, mode: string) => ({ requested: mode, effectiveMode: mode }),
        binding: () => ({}),
        markInternal: () => {},
        send: async (_s: string, input: { text: string }) => {
          spyProviderCalls++;
          if (!allowDownstreamForPositive) throw new Error('providers.send must not fire on Trading refusal');
          sentPrompts.push(input.text);
          return { text: 'Ordinary provider answer.', stopped: false };
        },
        context: async () => null,
        release: async () => {},
        cancel: async () => {},
        decide: async () => {},
      } as never,
      local: {
        ready: async () => {
          spyLocalCalls++;
          throw new Error('local.ready must not fire on Trading refusal');
        },
        turn: async () => {
          spyLocalCalls++;
          throw new Error('local.turn must not fire on Trading refusal');
        },
        approvals: () => [],
        decide: () => {},
      },
      localReady: async () => {
        spyLocalCalls++;
        throw new Error('localReady must not fire on Trading refusal');
      },
      projectPathFor: async () => dir,
      sandboxRoot: join(dir, 'sandbox'),
      emit: () => {},
      capabilities: {
        mail: {
          status: async () => {
            spyMailStatusCalls++;
            if (!allowDownstreamForPositive) throw new Error('mail.status must not fire on Trading refusal');
            return { connected: false, account: null };
          },
          search: async () => {
            throw new Error('mail.search must not fire');
          },
        } as never,
        web: {} as never,
        files: {} as never,
        webEnabled: () => false,
      },
    });

    // Run negative cases: English report, Arabic report, explicit action ask, retry follow-up, scheduled task, and selected Trading report context
    const negativeCases: { text: string; source: 'chat' | 'task'; reportContext?: StudioReportContextRef }[] = [
      { text: 'Show the latest trading report', source: 'chat' },
      { text: 'try again', source: 'chat' },
      { text: 'عطني تقرير عن آخر عملية تداول', source: 'chat' },
      { text: 'الحالة', source: 'chat' },
      { text: 'Connect my Binance trading account', source: 'chat' },
      { text: 'Arm live trading', source: 'task' },
      { text: 'Discuss this report', source: 'chat', reportContext: forgedTradingRef },
    ];

    for (const [idx, neg] of negativeCases.entries()) {
      const { turn } = await personal.beginTurn({
        botId,
        text: neg.text,
        clientRequestId: `neg-${idx}`,
        source: neg.source,
        ...(neg.reportContext ? { reportContext: neg.reportContext } : {}),
      });
      await runtime.run(turn.id);
      const afterDetail = await personal.detail(botId);
      const savedTurn = afterDetail.turns.find((t) => t.id === turn.id)!;
      assert.equal(savedTurn.status, 'completed', `turn ${idx} (${neg.text}) completed with host refusal`);
      const reply = afterDetail.messages.find((m) => m.turnId === turn.id && m.role === 'assistant')!;
      assert.ok(reply, `assistant refusal message recorded for ${neg.text}`);
      assert.equal(reply.provenance?.source, 'host', `host provenance for ${neg.text}`);
      assert.match(reply.text, /Under Development/, `refusal mentions Under Development for ${neg.text}`);
    }

    assert.equal(spyReaderCalls, 0, 'zero trading report reader calls');
    assert.equal(spyProviderCalls, 0, 'zero provider calls across all Trading refusals');
    assert.equal(spyLocalCalls, 0, 'zero local engine calls across all Trading refusals');
    assert.equal(spyMailStatusCalls, 0, 'zero mail status calls across all Trading refusals');
    assert.equal(spyAttachmentCalls, 0, 'zero attachment calls across all Trading refusals');

    // Paired positive: general finance discussion and selected Coding Studio report context succeed!
    allowDownstreamForPositive = true;
    const { turn: financeTurn } = await personal.beginTurn({
      botId,
      text: 'Explain trading and how limit orders work in financial markets.',
      clientRequestId: 'pos-finance-chat',
      source: 'chat',
    });
    await runtime.run(financeTurn.id);

    const { turn: codingReportTurn } = await personal.beginTurn({
      botId,
      text: 'Summarize this Coding Studio report.',
      clientRequestId: 'pos-coding-report-chat',
      source: 'chat',
      reportContext: codingCtx.ref,
    });
    await runtime.run(codingReportTurn.id);

    assert.equal(sentPrompts.length, 2, 'both ordinary finance chat and Coding Studio report chat reached provider');
    assert.match(sentPrompts[1]!, /CODING_ACCEPTED_FULL_RESULT_TEXT/, 'Coding Studio report context was included');

    // Old historical Trading notice is still intact in conversation history
    const finalMessages = (await personal.detail(botId)).messages;
    assert.ok(finalMessages.some((m) => m.id === oldNoticeMsg!.id && m.text.includes('Old historical summary')));

    await runtime.dispose();
    studioReports.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 50 });
  }
});
