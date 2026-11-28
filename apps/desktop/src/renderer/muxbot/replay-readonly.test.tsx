// F05 regression — Replay must be read-only.
// Astra proved zoom during Replay persisted the live camera into muxbot.json
// and Exit retained it. These tests pin the capability surface: no mutation
// affordance renders under readOnly, and the store-write code paths
// (persistCamera / moveOffice) are gated before any IPC leaves the renderer.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { MuxBotWorld } from './scene.js';
import { ContextDrawer } from './workspace.js';
import type { MuxBotDetail } from '../../muxbot/contracts.js';
import type { MuxBotState } from './state.js';

const P = 'proj-1';

const DETAIL: MuxBotDetail = {
  project: {
    id: P, schemaVersion: 1, revision: 3, name: 'Replay Lab', templateId: 'coding',
    workspaceRef: null, connectorRefs: [], officeIds: ['o-mgmt', 'o-work'],
    enabledToolIds: [], camera: { x: 10, y: 20, scale: 1.2 },
    createdAt: 't', updatedAt: 't',
  },
  offices: [
    {
      id: 'o-mgmt', projectId: P, revision: 1, type: 'management', name: 'Management', description: '',
      workflowProfile: 'custom', position: { x: 0, y: 0 }, parentManagementOfficeId: null, enabled: true,
      slots: { manager: null, 'meeting-1': null, 'meeting-2': null, 'meeting-3': null, 'meeting-4': null, 'meeting-5': null, coordinator: null },
    },
    {
      id: 'o-work', projectId: P, revision: 1, type: 'work', name: 'Development', description: '',
      workflowProfile: 'coding', position: { x: 0, y: 576 }, parentManagementOfficeId: 'o-mgmt', enabled: true,
      slots: { supervisor: null, 'worker-1': null, 'worker-2': null, 'worker-3': null, 'worker-4': null, 'worker-5': null, 'worker-6': null, coordinator: null },
    },
  ],
  bots: [],
  jobs: [],
  invocations: [],
  events: [],
  artifacts: [],
  links: [],
} as MuxBotDetail;

/** Spy state: any mutation call that escapes the renderer is recorded. */
function spyState(calls: string[]): MuxBotState {
  return {
    available: true, list: null, detail: DETAIL, catalog: null, tools: null,
    deltas: {}, approvals: [], error: null, api: null,
    refresh: () => undefined, clearError: () => undefined,
    call: async (fn: (api: Record<string, unknown>) => unknown) => {
      calls.push('state.call invoked');
      return fn({} as never);
    },
  } as unknown as MuxBotState;
}

describe('F05 — replay read-only capability surface', () => {
  it('readOnly world renders NO mutation affordances', () => {
    const calls: string[] = [];
    const html = renderToStaticMarkup(
      h(MuxBotWorld, {
        state: spyState(calls),
        detail: DETAIL,
        selected: { kind: 'project' },
        onSelect: () => undefined,
        onAddOffice: () => undefined,
        readOnly: true,
      }),
    );
    assert.ok(!html.includes('+ Work office'), 'no office-creation button');
    assert.ok(!html.includes('+ Management office'), 'no management-creation button');
    assert.equal(calls.length, 0, 'no mutation call escapes during render');
  });

  it('live world still renders the office controls', () => {
    const html = renderToStaticMarkup(
      h(MuxBotWorld, {
        state: spyState([]),
        detail: DETAIL,
        selected: { kind: 'project' },
        onSelect: () => undefined,
        onAddOffice: () => undefined,
      }),
    );
    assert.ok(html.includes('+ Work office'), 'live mode keeps the affordance');
  });

  it('persistCamera + moveOffice are fenced before any IPC under readOnly', () => {
    const scene = readFileSync('apps/desktop/src/renderer/muxbot/scene.tsx', 'utf8');
    // The gate must precede the store call inside each callback.
    const persist = scene.slice(scene.indexOf('const persistCamera'), scene.indexOf('const moveOffice'));
    assert.ok(/if \(readOnly\) return;[\s\S]*api\.updateProject/.test(persist), 'persistCamera returns before updateProject when readOnly');
    const move = scene.slice(scene.indexOf('const moveOffice'), scene.indexOf('const fitView'));
    assert.ok(/if \(readOnly\) return;[\s\S]*api\.moveOffice/.test(move), 'moveOffice returns before the IPC when readOnly');
    // Office drag never starts under readOnly.
    assert.ok(/dragOrigin\.current \|\| readOnly/.test(scene), 'pointer-down rejects drags under readOnly');
  });

  it('the drawer gates every inspector mutation behind a disabled fieldset', () => {
    const html = renderToStaticMarkup(
      h(ContextDrawer, {
        state: spyState([]),
        detail: DETAIL,
        drawer: { kind: 'office', id: 'o-work' },
        onSelect: () => undefined,
        onClose: () => undefined,
        readOnly: true,
      }),
    );
    assert.ok(html.includes('mb-readonly-fields'), 'read-only fieldset wraps the inspector');
    assert.ok(/<fieldset[^>]*disabled/.test(html), 'fieldset carries disabled — all form controls inert');
    assert.ok(html.includes('Replay'), 'read-only badge disclosed');
    // The inspector still shows durable facts.
    assert.ok(html.includes('Development'), 'office facts still inspectable');
  });
});

// R2-02 regression — Replay must mount ZERO live mutation controls.
// Astra R2 clicked SelectionStrip's 'Stop Office' during Replay: the office
// went enabled→false, revision +1, store hash changed. The strip's mutation
// surface is now a capability object — absent during Replay, so no mounted
// control can reach a live mutation API.

import { SelectionStrip, type SelectionControl } from './workspace.js';
import { ProjectNav } from './nav.js';
import type { MuxBotAssignment } from '../../muxbot/contracts.js';

const BOT: MuxBotAssignment = {
  id: 'b-w1', projectId: P, officeId: 'o-work', slotKey: 'worker-1', name: 'Patch',
  roleId: 'worker', specialization: '', engineKind: 'local', providerId: null, modelLabel: null,
  engineProfileId: null, connectorSelection: null, permission: 'scoped-auto', enabled: true,
  workspaceBinding: { kind: 'none' }, createdAt: 't', updatedAt: 't',
} as unknown as MuxBotAssignment;

describe('R2-02 — Replay mounts zero live mutation controls', () => {
  it('SelectionStrip without the control capability renders NO mutation buttons', () => {
    for (const selection of [{ kind: 'office', id: 'o-work' }, { kind: 'bot', id: 'b-w1' }] as const) {
      const detail = selection.kind === 'bot' ? { ...DETAIL, bots: [BOT] } : DETAIL;
      const html = renderToStaticMarkup(
        h(SelectionStrip, {
          state: spyState([]),
          detail,
          selection,
          onDetails: () => undefined,
          // control intentionally ABSENT — the replay surface
        }),
      );
      assert.ok(!html.includes('Stop Office') && !html.includes('Run Office'), `no office toggle for ${selection.kind}`);
      assert.ok(!html.includes('Stop Bot') && !html.includes('Run Bot'), `no bot toggle for ${selection.kind}`);
      // Read-only affordances stay.
      assert.ok(html.includes('Details'), 'Details button remains');
      assert.ok(selection.kind === 'office' ? html.includes('Development') : html.includes('Patch'), 'identity facts still render');
    }
  });

  it('SelectionStrip WITH control renders the live toggles (live mode unchanged)', () => {
    const control: SelectionControl = { toggleBot: () => undefined, toggleOffice: () => undefined };
    const officeHtml = renderToStaticMarkup(
      h(SelectionStrip, { state: spyState([]), detail: DETAIL, selection: { kind: 'office', id: 'o-work' }, onDetails: () => undefined, control }),
    );
    assert.ok(officeHtml.includes('Pause Office (cancel work)'), 'live office discloses cancellation');
    const botHtml = renderToStaticMarkup(
      h(SelectionStrip, { state: spyState([]), detail: { ...DETAIL, bots: [BOT] }, selection: { kind: 'bot', id: 'b-w1' }, onDetails: () => undefined, control }),
    );
    assert.ok(botHtml.includes('Pause Bot (cancel work)'), 'live bot discloses cancellation');
  });

  it('ProjectNav readOnly mounts no project creation and no switch mutation', () => {
    const calls: string[] = [];
    const state = {
      ...spyState(calls),
      list: { projects: [{ id: P, name: 'Replay Lab', officeCount: 2, botCount: 1, activeJobs: 0 }, { id: 'p2', name: 'Other', officeCount: 1, botCount: 0, activeJobs: 0 }], selectedProjectId: P },
    } as unknown as MuxBotState;
    const html = renderToStaticMarkup(h(ProjectNav, { state, onNew: () => undefined, readOnly: true }));
    assert.ok(!html.includes('mb-new-project'), 'new-project control absent');
    assert.ok(html.includes('disabled'), 'inactive project rows disabled — selectProject cannot fire');
  });

  it('workspace wiring: mutation surfaces are gated on replay === null', () => {
    const src = readFileSync('apps/desktop/src/renderer/muxbot/workspace.tsx', 'utf8');
    // SelectionStrip control object only exists outside replay.
    assert.ok(/control=\{\s*replay === null/.test(src), 'SelectionStrip control gated on replay === null');
    // Replay entry closes every mutation dialog before the view mounts.
    const openReplay = src.slice(src.indexOf('const openReplay'), src.indexOf('const openHistoryEvent'));
    for (const close of ['setToolsOpen(false)', 'setAddOfficeOpen(false)', 'setNewOpen(false)']) {
      assert.ok(openReplay.includes(close), `openReplay closes ${close}`);
    }
    // Mutation dialogs cannot mount during replay.
    assert.ok(/toolsOpen && detail && replay === null/.test(src), 'ToolsDialog gated');
    assert.ok(/addOfficeOpen && detail && replay === null/.test(src), 'AddOfficeDialog gated');
    assert.ok(/newOpen && replay === null/.test(src), 'NewProjectDialog gated');
    assert.ok(/readOnly=\{replay !== null\}/.test(src), 'ProjectNav readOnly during replay');
  });

  it('replay-exit remount never steals the live camera (mount-pan skipped)', () => {
    const scene = readFileSync('apps/desktop/src/renderer/muxbot/scene.tsx', 'utf8');
    assert.ok(/focusMounted\.current/.test(scene), 'first-mount focus-pan is skipped — persisted camera restores exactly');
  });
});

// R3-F02 regression — Replay read-only applies to the WHOLE workspace, not
// only the scene. Astra R3 clicked Tasks → Pin/Pinned during Replay:
// muxbot:jobPin mutated the live retained job (store revision +1). The Tasks
// surface must carry the same readOnly capability — Pin, pendingUser
// choices, and Pause/Resume/Cancel are inert while a replay is mounted.

import { TasksPanel } from './panels.js';
import type { MuxBotJob } from '../../muxbot/contracts.js';

const JOB: MuxBotJob = {
  id: 'job-1', projectId: P, clientRequestId: 'r1', schemaVersion: 1, revision: 2,
  objective: 'Pin me during replay', targetMode: 'team', targetOfficeId: null, targetBotId: null,
  ownerOfficeId: 'o-mgmt', state: 'completed', interruptionReason: null, error: null,
  pendingUser: null, instructionArtifactId: null, dispatchPlan: null,
  route: [], results: {}, snapshot: { bots: {}, offices: {} },
  usage: { invocations: 1, jevDecisions: 0, providerRuns: [] },
  budget: { maxInvocations: 20, maxJev: 2 }, activeInvocationId: null,
  nextStepIndex: 0, routeRevision: 0, pinned: false,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:01:00Z', finishedAt: '2026-01-01T00:01:00Z',
} as unknown as MuxBotJob;

const PENDING_JOB: MuxBotJob = {
  ...JOB,
  id: 'job-2', state: 'waiting-user',
  pendingUser: { kind: 'choose-office', options: [{ id: 'o-work', label: 'Development' }] },
} as unknown as MuxBotJob;

const PAUSED_JOB: MuxBotJob = { ...JOB, id: 'job-3', state: 'paused' } as unknown as MuxBotJob;

describe('R3-F02 — Tasks surface is read-only during Replay', () => {
  const jobDetail = { ...DETAIL, jobs: [JOB] } as MuxBotDetail;

  it('live Tasks mounts the Pin affordance (unchanged outside replay)', () => {
    const html = renderToStaticMarkup(
      h(TasksPanel, { state: spyState([]), detail: jobDetail, selectedJobId: null, onSelectJob: () => undefined, onOpenArtifact: () => undefined }),
    );
    assert.ok(html.includes('mb-job-pin'), 'Pin control renders in live mode');
    assert.ok(!/mb-job-pin[^>]*disabled/.test(html), 'Pin is enabled in live mode');
  });

  it('readOnly Tasks disables Pin — jobPin cannot be reached', () => {
    const html = renderToStaticMarkup(
      h(TasksPanel, {
        state: spyState([]), detail: jobDetail, selectedJobId: null, onSelectJob: () => undefined,
        onOpenArtifact: () => undefined, readOnly: true,
      }),
    );
    assert.ok(/mb-job-pin[^>]*disabled/.test(html), 'Pin must render disabled under readOnly');
    assert.ok(html.includes('Replay'), 'the read-only reason is disclosed');
  });

  it('readOnly Tasks inerts pendingUser choices and task control (Pause/Resume/Cancel)', () => {
    const pendingDetail = { ...DETAIL, jobs: [PENDING_JOB, PAUSED_JOB] } as MuxBotDetail;
    const html = renderToStaticMarkup(
      h(TasksPanel, {
        state: spyState([]), detail: pendingDetail, selectedJobId: 'job-2', onSelectJob: () => undefined,
        onOpenArtifact: () => undefined, readOnly: true,
      }),
    );
    // Pending choice buttons must be disabled — taskResolve must not fire.
    const choiceSection = html.slice(html.indexOf('mb-choice'), html.indexOf('mb-choice') + 1200);
    assert.ok(/disabled/.test(choiceSection), 'pendingUser choice disabled under readOnly');
    // Pause/Resume/Cancel are live task mutations — hidden under readOnly.
    assert.ok(!html.includes('>Pause<') && !html.includes('>Resume<') && !html.includes('>Cancel<'), 'no task control buttons under readOnly');
  });

  it('workspace wiring: TasksPanel carries the replay readOnly capability', () => {
    const src = readFileSync('apps/desktop/src/renderer/muxbot/workspace.tsx', 'utf8');
    assert.ok(/<TasksPanel[\s\S]*?readOnly=\{replay !== null\}/.test(src), 'TasksPanel readOnly during replay');
  });
});
