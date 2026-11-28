import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewProjectDialog } from './nav.js';
import MuxBotWorkspace, { AddOfficeDialog, SelectionStrip, TabsRow } from './workspace.js';
import { ResultsPanel } from './results.js';
import { MissionControl } from './mission-control.js';
import { GenUIView } from '../genui-view.js';
import { en } from '../locales/en.js';
import type {
  MuxBotApi,
  MuxBotDetail,
  MuxBotProjectList,
} from '../../muxbot/contracts.js';
import type { MuxBotState } from './state.js';
import {
  BUILT_IN_TRADING_STATUS_LABEL,
  BUILT_IN_TRADING_UNAVAILABLE_LABEL,
} from '../../shared/built-in-trading-policy.js';

interface FoundElement {
  readonly type: unknown;
  readonly props: Record<string, any>;
}

function collectElements(node: unknown, out: FoundElement[] = []): FoundElement[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out);
    return out;
  }
  if (React.isValidElement(node)) {
    const props = (node.props ?? {}) as Record<string, any>;
    out.push({ type: node.type, props });
    collectElements(props.children, out);
  }
  return out;
}

function textContentOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContentOf).join('');
  if (React.isValidElement(node)) return textContentOf((node.props as Record<string, any>)?.children);
  return '';
}

/** Lightweight React 18 hook + element tree harness (no external jsdom required). */
function createHookHarness<P>(Component: (props: P) => JSX.Element, initialProps: P) {
  const internals = (React as any).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
  const states: any[] = [];
  const refs: { current: any }[] = [];
  const memos: { deps: readonly unknown[] | undefined; value: any }[] = [];
  const effects: { deps: readonly unknown[] | undefined; create: () => void | (() => void); cleanup?: () => void; pending: boolean }[] = [];
  let hookIdx = 0;
  let currentProps = initialProps;
  let idCounter = 0;

  const depsChanged = (prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined) => {
    if (!prev || !next || prev.length !== next.length) return true;
    return next.some((v, i) => !Object.is(v, prev[i]));
  };

  const dispatcher = {
    useState(init: any) {
      const i = hookIdx++;
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
      const setState = (updater: any) => {
        const next = typeof updater === 'function' ? updater(states[i]) : updater;
        states[i] = next;
      };
      return [states[i], setState];
    },
    useRef(init: any) {
      const i = hookIdx++;
      if (!(i in refs)) refs[i] = { current: init };
      return refs[i];
    },
    useMemo(factory: () => any, deps?: readonly unknown[]) {
      const i = hookIdx++;
      if (!(i in memos) || depsChanged(memos[i]!.deps, deps)) {
        memos[i] = { deps, value: factory() };
      }
      return memos[i]!.value;
    },
    useCallback(fn: any, deps?: readonly unknown[]) {
      return dispatcher.useMemo(() => fn, deps);
    },
    useEffect(create: () => void | (() => void), deps?: readonly unknown[]) {
      const i = hookIdx++;
      if (!(i in effects) || depsChanged(effects[i]!.deps, deps)) {
        effects[i] = { deps, create, cleanup: effects[i]?.cleanup, pending: true };
      }
    },
    useLayoutEffect(create: () => void | (() => void), deps?: readonly unknown[]) {
      dispatcher.useEffect(create, deps);
    },
    useId() {
      return `:r${++idCounter}:`;
    },
  };

  const render = (nextProps?: P) => {
    if (nextProps !== undefined) currentProps = nextProps;
    hookIdx = 0;
    const prev = internals.ReactCurrentDispatcher.current;
    internals.ReactCurrentDispatcher.current = dispatcher;
    let tree: JSX.Element;
    try {
      tree = Component(currentProps);
    } finally {
      internals.ReactCurrentDispatcher.current = prev;
    }
    for (const eff of effects) {
      if (eff && eff.pending) {
        eff.pending = false;
        eff.cleanup?.();
        const cleanup = eff.create();
        eff.cleanup = typeof cleanup === 'function' ? cleanup : undefined;
      }
    }
    return tree;
  };

  const unmount = () => {
    for (const eff of effects) {
      eff?.cleanup?.();
      if (eff) eff.cleanup = undefined;
    }
  };

  return { render, unmount };
}

test('A01 create-workspace-card: NewProjectDialog shows exactly one muted grey disabled Trading card labeled Under Development, rejects click/keyboard/form tampering, and preserves Coding and Blank creation', async () => {
  const styles = readFileSync(join(process.cwd(), 'apps/desktop/src/renderer/styles.css'), 'utf8');
  assert.match(styles, /\.mb-template-card-disabled\s*\{[^}]*opacity:\s*0\.62[^}]*cursor:\s*not-allowed[^}]*pointer-events:\s*none/s);

  const createdPayloads: { requestId: string; name: string; templateId: string }[] = [];
  const fakeState: MuxBotState = {
    available: true,
    list: { selectedProjectId: null, projects: [] },
    detail: null,
    catalog: null,
    tools: null,
    deltas: {},
    approvals: [],
    error: null,
    api: null,
    refresh: () => {},
    clearError: () => {},
    call: async (fn) => {
      const fakeApi = {
        createProject: async (input: { requestId: string; name: string; templateId: string }) => {
          createdPayloads.push(input);
          return { ok: true as const, value: { project: { id: 'new-p' } } as never };
        },
      } as unknown as MuxBotApi;
      const r = await fn(fakeApi);
      return r.ok ? r.value : null;
    },
  };

  // Static markup verification of NewProjectDialog
  const staticHtml = renderToStaticMarkup(
    <NewProjectDialog state={fakeState} onCreated={() => {}} onClose={() => {}} />,
  );
  assert.doesNotMatch(staticHtml, /\b(?:Beta|Alpha|Coming Soon)\b/i, 'no Beta, Alpha or Coming Soon wording');
  assert.equal((staticHtml.match(/class="mb-template-card-disabled"/g) ?? []).length, 1, 'exactly one disabled Trading card');
  assert.match(staticHtml, /aria-disabled="true"[^>]*data-template-id="trading"[^>]*data-status="Under Development"/);
  assert.match(staticHtml, /<span class="mb-template-card-disabled-title">Trading<\/span>/);
  assert.match(staticHtml, /<span class="mb-template-card-disabled-badge">Under Development<\/span>/);
  assert.doesNotMatch(staticHtml, /<option value="trading">/);
  assert.match(staticHtml, /<option value="coding"[^>]*>Coding Team/);
  assert.match(staticHtml, /<option value="blank"[^>]*>Custom Studio/);

  // Interactive hook harness verification: click, keyboard and forged form value tampering
  let createdCount = 0;
  const h = createHookHarness(NewProjectDialog, {
    state: fakeState,
    onCreated: () => {
      createdCount++;
    },
    onClose: () => {},
  });
  try {
    let tree = h.render();
    let els = collectElements(tree);

    const card = els.find((e) => e.props.className === 'mb-template-card-disabled')!;
    assert.ok(card, 'disabled Trading card element found');
    assert.equal(card.props['aria-disabled'], 'true');
    assert.equal(card.props['data-status'], BUILT_IN_TRADING_STATUS_LABEL);
    assert.equal(card.props.onClick, undefined, 'disabled Trading card has no click handler');
    assert.equal(card.props.onKeyDown, undefined, 'disabled Trading card has no keydown handler');
    assert.equal(card.props.tabIndex, undefined, 'disabled Trading card is not tabbable');

    const input = els.find((e) => e.type === 'input' && e.props.className === 'mb-input')!;
    const select = els.find((e) => e.type === 'select' && e.props['aria-label'] === 'Project template')!;

    // Set project name and attempt to tamper with template select value = 'trading'
    input.props.onChange({ target: { value: 'Tampered Studio' } });
    select.props.onChange({ target: { value: 'trading' } });

    tree = h.render();
    els = collectElements(tree);
    const selectAfterTamper = els.find((e) => e.type === 'select' && e.props['aria-label'] === 'Project template')!;
    assert.equal(selectAfterTamper.props.value, 'coding', 'forged trading value is rejected; select stays coding');

    const createBtn = els.find((e) => e.type === 'button' && textContentOf(e.props.children).trim() === 'Create')!;
    createBtn.props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(createdPayloads.length, 1);
    assert.equal(createdPayloads[0]!.templateId, 'coding');
    assert.equal(createdPayloads[0]!.name, 'Tampered Studio');
    assert.equal(createdCount, 1);

    // Paired positive: select 'blank' and submit via Enter key
    tree = h.render();
    els = collectElements(tree);
    els.find((e) => e.type === 'select')!.props.onChange({ target: { value: 'blank' } });
    els.find((e) => e.type === 'input')!.props.onChange({ target: { value: 'Custom Blank Studio' } });
    tree = h.render();
    els = collectElements(tree);
    els.find((e) => e.type === 'input')!.props.onKeyDown({ key: 'Enter', preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(createdPayloads.length, 2);
    assert.equal(createdPayloads[1]!.templateId, 'blank');
    assert.equal(createdPayloads[1]!.name, 'Custom Blank Studio');
  } finally {
    h.unmount();
  }
});

test('A06 no-mounted-trading: selecting old Trading project, deep links, Results and MissionControl mount zero operational Trading UI, listeners, timers, network or wallet calls; switching Coding -> Trading -> Coding clears stale approvals and restores full Coding workspace', async () => {
  let tradingBridgeCalls = 0;
  let connectorBridgeCalls = 0;
  let liveBridgeCalls = 0;
  let walletCalls = 0;
  let networkCalls = 0;

  const trapProxy = (counter: () => void, label: string) =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          return () => {
            counter();
            throw new Error(`${label}.${String(prop)} must never be called`);
          };
        },
      },
    );

  const prevWindow = (globalThis as any).window;
  const origFetch = globalThis.fetch;
  const fakeWindow: Record<string, any> = {
    muxTrading: trapProxy(() => tradingBridgeCalls++, 'muxTrading'),
    muxConnectors: trapProxy(() => connectorBridgeCalls++, 'muxConnectors'),
    muxLive: trapProxy(() => liveBridgeCalls++, 'muxLive'),
    ethereum: trapProxy(() => walletCalls++, 'ethereum'),
    solana: trapProxy(() => walletCalls++, 'solana'),
  };
  (globalThis as any).window = fakeWindow;
  globalThis.fetch = (async () => {
    networkCalls++;
    throw new Error('fetch must not be called by renderer during Trading quarantine');
  }) as typeof fetch;

  try {
    const codingDetail: MuxBotDetail = {
      project: {
        id: 'proj-coding',
        schemaVersion: 1,
        revision: 1,
        name: 'Coding Workspace',
        templateId: 'coding',
        workspaceRef: { kind: 'registry', projectId: 'ws-1', label: 'Repo' },
        connectorRefs: [],
        officeIds: ['off-c-mgmt', 'off-c-dev'],
        enabledToolIds: ['files', 'output', 'tests'],
        camera: { x: 0, y: 0, scale: 1 },
        createdAt: '2026-10-14T00:00:00.000Z',
        updatedAt: '2026-10-14T00:00:00.000Z',
      },
      offices: [
        {
          id: 'off-c-mgmt',
          projectId: 'proj-coding',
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
          slots: { manager: 'bot-c-1', coordinator: null, 'meeting-1': null, 'meeting-2': null, 'meeting-3': null, 'meeting-4': null },
          enabled: true,
        },
        {
          id: 'off-c-dev',
          projectId: 'proj-coding',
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
          slots: { supervisor: null, 'worker-1': null, 'worker-2': null, 'worker-3': null, 'worker-4': null, 'advisor-1': null, 'advisor-2': null },
          enabled: true,
        },
      ],
      bots: [
        {
          id: 'bot-c-1',
          projectId: 'proj-coding',
          officeId: 'off-c-mgmt',
          slotKey: 'manager',
          revision: 1,
          name: 'CodingBoss',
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
      ],
      jobs: [
        {
          id: 'job-c-1',
          projectId: 'proj-coding',
          projectRevision: 1,
          routeRevision: 1,
          clientRequestId: 'cr-c-1',
          objective: 'Build feature',
          instructionArtifactId: null,
          targetMode: 'team',
          targetOfficeId: null,
          targetBotId: null,
          ownerOfficeId: 'off-c-mgmt',
          ownerBotId: 'bot-c-1',
          selectedWorkerIds: [],
          advisorIds: [],
          snapshot: { bots: {}, offices: {} },
          route: [{ stepId: 'sc-1', kind: 'invoke', stage: 'summarize', botId: 'bot-c-1', officeId: 'off-c-mgmt', role: 'manager', status: 'waiting-approval', invocationId: 'inv-c-wait' }],
          state: 'waiting-approval',
          createdAt: '2026-10-14T00:00:00.000Z',
          updatedAt: '2026-10-14T00:00:00.000Z',
          finishedAt: null,
          activeInvocationId: 'inv-c-wait',
          nextStepIndex: 0,
          results: { 'sc-1': { summary: 'Coding accepted summary', limitations: null } },
          pendingUser: null,
          interruptionReason: null,
          error: null,
          budget: { maxInvocations: 10, maxJev: 2 },
          usage: { invocations: 1, jevDecisions: 0, providerRuns: [] },
        },
      ],
      invocations: [
        {
          id: 'inv-c-wait',
          jobId: 'job-c-1',
          botId: 'bot-c-1',
          stepId: 'sc-1',
          stage: 'summarize',
          engineKind: 'local',
          status: 'waiting-approval',
          startedAt: '2026-10-14T00:00:00.000Z',
          finishedAt: null,
          providerId: null,
          providerSessionId: null,
          providerRunId: null,
          resultText: 'Coding accepted summary',
          failureCode: null,
          cancellationState: 'none',
          toolReceipts: [],
          pendingApproval: {
            approvalId: 'appr-coding-1',
            title: 'Coding shell approval',
            detail: 'npm test',
            choices: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }],
            at: '2026-10-14T00:00:00.000Z',
          },
        },
      ],
      events: [],
      artifacts: [],
      links: [],
    };

    const tradingDetail: MuxBotDetail = {
      ...codingDetail,
      project: {
        ...codingDetail.project,
        id: 'proj-trading',
        name: 'Legacy Trading Project',
        templateId: 'trading',
      },
      invocations: [
        {
          ...codingDetail.invocations[0]!,
          id: 'inv-t-wait',
          pendingApproval: {
            approvalId: 'appr-trading-stale',
            title: 'Trading order approval',
            detail: 'BUY BTCUSDT',
            choices: [{ id: 'approve', label: 'Approve' }],
            at: '2026-10-14T00:00:00.000Z',
          },
        },
      ],
    };

    let selectedProjectId = 'proj-coding';
    const eventListeners = new Set<(e: any) => void>();
    const emitList = () => {
      for (const fn of eventListeners) fn({ type: 'list' });
    };
    fakeWindow.muxBot = {
      list: async () => ({
        ok: true,
        value: {
          selectedProjectId,
          projects: [
            { id: 'proj-coding', name: 'Coding Workspace', revision: 1, officeCount: 2, botCount: 1, activeJobs: 1, updatedAt: '2026-10-14T00:00:00.000Z' },
            { id: 'proj-trading', name: 'Legacy Trading Project', revision: 1, officeCount: 3, botCount: 5, activeJobs: 1, updatedAt: '2026-10-14T00:00:00.000Z' },
          ],
        } satisfies MuxBotProjectList,
      }),
      detail: async (id: string) => ({
        ok: true,
        value: id === 'proj-trading' ? tradingDetail : codingDetail,
      }),
      catalog: async () => ({ ok: true, value: { providers: [], local: { ok: true, reason: null }, coordinatorConfigured: false, workspaces: [] } }),
      tools: async (id: string) => ({
        ok: true,
        value: id === 'proj-trading'
          ? []
          : [
              { id: 'scene', label: 'Scene', category: 'workspace', implemented: true, needsWorkspace: false, note: '', enabled: true, available: true },
              { id: 'files', label: 'Files', category: 'workspace', implemented: true, needsWorkspace: true, note: '', enabled: true, available: true },
              { id: 'output', label: 'Output', category: 'workspace', implemented: true, needsWorkspace: false, note: '', enabled: true, available: true },
              { id: 'tests', label: 'Tests', category: 'workspace', implemented: true, needsWorkspace: false, note: '', enabled: true, available: true },
            ],
      }),
      selectProject: async (id: string) => {
        selectedProjectId = id;
        emitList();
        return { ok: true, value: { selectedProjectId: id } };
      },
      activity: async () => ({ ok: true, value: [] }),
      usage: async () => ({ ok: true, value: [] }),
      jobDetail: async () => ({ ok: true, value: { job: codingDetail.jobs[0]!, invocations: codingDetail.invocations } }),
      onEvent: (fn: (e: any) => void) => {
        eventListeners.add(fn);
        return () => eventListeners.delete(fn);
      },
    } as unknown as MuxBotApi;

    const wsHarness = createHookHarness<React.ComponentProps<typeof MuxBotWorkspace>>(MuxBotWorkspace, {
      t: en,
      codeRunning: false,
      approvalPending: false,
      active: true,
      reportNavigation: null,
      onReportNavigated: undefined,
    });
    const flushWorkspace = async () => {
      await new Promise((r) => setTimeout(r, 150));
      wsHarness.render();
      await new Promise((r) => setTimeout(r, 25));
      wsHarness.render();
      await new Promise((r) => setTimeout(r, 25));
      return wsHarness.render();
    };
    try {
      // 1. Initial render on Coding project (list -> projectId -> detail)
      wsHarness.render();
      let tree = await flushWorkspace();
      let html = renderToStaticMarkup(tree);
      assert.match(html, /Coding Workspace/);
      assert.match(html, /Coding shell approval/, 'Coding approval strip mounted');
      assert.match(html, /mb-deck-tabs/, 'Coding workspace tabs mounted');

      // 2. Switch to Legacy Trading Project -> operational UI, tabs, taskbar and stale approvals unmount
      selectedProjectId = 'proj-trading';
      emitList();
      tree = await flushWorkspace();
      html = renderToStaticMarkup(tree);

      assert.match(html, /mb-trading-unavailable/, 'minimal unavailable view mounted for legacy Trading project');
      assert.match(html, new RegExp(BUILT_IN_TRADING_UNAVAILABLE_LABEL));
      assert.doesNotMatch(html, /mb-trading-pane|Trading Connections|Open Trading|mb-deck-tabs|mb-footer/, 'no operational Trading UI, tabs or footer mounted');
      assert.doesNotMatch(html, /Coding shell approval|Trading order approval/, 'no stale or Trading approvals mounted');

      // 3. Deep-link reportNavigation to quarantined Trading project
      let reportNavHandled = false;
      wsHarness.render({
        t: en,
        codeRunning: false,
        approvalPending: false,
        active: true,
        reportNavigation: { projectId: 'proj-trading', officeId: 'off-t-1', jobId: 'job-t-1' },
        onReportNavigated: () => {
          reportNavHandled = true;
        },
      });
      tree = await flushWorkspace();
      html = renderToStaticMarkup(tree);
      assert.equal(reportNavHandled, true);
      assert.match(html, /Built-in Trading is unavailable/);
      assert.doesNotMatch(html, /mb-trading-pane/);

      // 4. Switch back from Trading -> Coding and verify normal Coding workspace and approval restore
      selectedProjectId = 'proj-coding';
      emitList();
      wsHarness.render({
        t: en,
        codeRunning: false,
        approvalPending: false,
        active: true,
        reportNavigation: null,
        onReportNavigated: undefined,
      });
      tree = await flushWorkspace();
      html = renderToStaticMarkup(tree);

      assert.doesNotMatch(html, /mb-trading-unavailable/, 'unavailable view cleared on return to Coding');
      assert.match(html, /mb-deck-tabs/, 'Coding tabs restored');
      assert.match(html, /mb-footer/, 'Coding footer/TaskBar restored');
      assert.match(html, /Coding shell approval/, 'Coding approval restored');

      // 5. Direct component verification on ResultsPanel, MissionControl, AddOfficeDialog, SelectionStrip, GenUIView
      const tradingResultsHtml = renderToStaticMarkup(
        <ResultsPanel state={{ api: null, deltas: {} } as unknown as MuxBotState} detail={tradingDetail} />,
      );
      assert.match(tradingResultsHtml, new RegExp(BUILT_IN_TRADING_UNAVAILABLE_LABEL));
      assert.doesNotMatch(tradingResultsHtml, /Trading verification/);

      const codingResultsHtml = renderToStaticMarkup(
        <ResultsPanel state={{ api: null, deltas: {} } as unknown as MuxBotState} detail={codingDetail} readOnly />,
      );
      assert.match(codingResultsHtml, /Coding accepted summary/);

      const tradingMcHtml = renderToStaticMarkup(
        <MissionControl detail={tradingDetail} api={null} active replay={null} onReplay={() => {}} />,
      );
      assert.doesNotMatch(tradingMcHtml, /trading-mission|Sources recorded:/, 'TradingTelemetry disconnected from MissionControl');

      const addOfficeHtml = renderToStaticMarkup(
        <AddOfficeDialog state={{ detail: codingDetail, call: async () => null } as unknown as MuxBotState} onClose={() => {}} />,
      );
      assert.doesNotMatch(addOfficeHtml, /value="trading"/, 'AddOfficeDialog excludes trading workflow profile');

      const markedBotStripHtml = renderToStaticMarkup(
        <SelectionStrip
          state={{} as unknown as MuxBotState}
          detail={{
            ...codingDetail,
            bots: [{ ...codingDetail.bots[0]!, tradingRole: 'quant' }],
          }}
          selection={{ kind: 'bot', id: 'bot-c-1' }}
          onDetails={() => {}}
          control={{ toggleBot: () => {}, toggleOffice: () => {} }}
        />,
      );
      assert.doesNotMatch(markedBotStripHtml, /Pause Bot|Enable Bot/, 'SelectionStrip hides live toggle button for Trading-marked seat');

      const genUiHtml = renderToStaticMarkup(
        <GenUIView
          spec={{
            version: 1,
            id: 'g1',
            title: 'Core GenUI',
            blocks: [{ id: 'b1', type: 'choice', mode: 'single', prompt: 'GenUI operational', options: [{ id: 'o1', label: 'Proceed' }] }],
          }}
          messageId="m1"
        />,
      );
      assert.match(genUiHtml, /Core GenUI/);
      assert.match(genUiHtml, /GenUI operational/);

      // Wait briefly to ensure no background timer fires
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(tradingBridgeCalls, 0, 'zero muxTrading calls');
      assert.equal(connectorBridgeCalls, 0, 'zero muxConnectors calls');
      assert.equal(liveBridgeCalls, 0, 'zero muxLive calls');
      assert.equal(walletCalls, 0, 'zero wallet calls');
      assert.equal(networkCalls, 0, 'zero network calls');
    } finally {
      wsHarness.unmount();
    }
  } finally {
    (globalThis as any).window = prevWindow;
    globalThis.fetch = origFetch;
  }
});
