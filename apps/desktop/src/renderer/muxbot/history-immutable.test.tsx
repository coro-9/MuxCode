// F08 regression — immutable history attribution + full searchable text.
// Astra proved: (A) an old Muse event inherited the CURRENT Codex/rename
// metadata because toLedgerRow joined detail.bots, not the job's immutable
// start snapshot; (B) a sentinel at char 300 fell outside the 280-char
// display slice AND the search index; (C) retained events whose job fell
// outside the 100-job detail window lost run/task metadata; and (D) the
// pure status filter was never exposed in the History UI.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { searchLedger, toLedgerRow, type LedgerContext } from './ledger.js';
import { HistoryPanel } from './history.js';
import type {
  MuxBotActivityEvent,
  MuxBotAssignment,
  MuxBotDetail,
  MuxBotJob,
  MuxBotOffice,
} from '../../muxbot/contracts.js';

const T = '2025-06-01T12:00:00.000Z';

function bot(over: Partial<MuxBotAssignment>): MuxBotAssignment {
  return {
    id: 'b1',
    projectId: 'p1',
    officeId: 'o1',
    slotKey: 'worker-1',
    revision: 1,
    name: 'Worker',
    enabled: true,
    engineKind: 'provider',
    providerId: null,
    connectionId: null,
    accountId: null,
    modelId: null,
    providerLabel: null,
    modelLabel: null,
    roleId: 'worker',
    specialization: null,
    instructions: '',
    workspaceBinding: { kind: 'inherit' },
    permissionPolicy: 'ask',
    connectorSelection: [],
    ...over,
  };
}

const OFFICE: MuxBotOffice = {
  id: 'o1',
  projectId: 'p1',
  revision: 1,
  type: 'work',
  name: 'Quality',
  description: '',
  workflowProfile: 'custom',
  position: { x: 0, y: 0 },
  parentManagementOfficeId: null,
  slots: {},
  enabled: true,
} as MuxBotOffice;

let seq = 0;
function ev(extra: Partial<MuxBotActivityEvent> & { payload: Record<string, unknown> }): MuxBotActivityEvent {
  return {
    eventId: `e${seq}`,
    projectId: 'p1',
    jobId: 'job-old',
    botId: 'b1',
    stepId: null,
    seq: seq++,
    at: T,
    kind: 'invocation',
    evidenceClass: 'runtime',
    ...extra,
  } as MuxBotActivityEvent;
}

// A historical job whose immutable snapshot says the actor was Muse.
const JOB_OLD = {
  id: 'job-old',
  projectId: 'p1',
  objective: 'Historical Muse run objective',
  createdAt: T,
  state: 'completed',
  route: [],
  snapshot: {
    bots: {
      b1: bot({ id: 'b1', name: 'Muse Worker', providerId: 'muse', modelId: 'muse-spark-1.3' }),
    },
    offices: { o1: { ...OFFICE, name: 'Quality (original)' } },
  },
} as unknown as MuxBotJob;

// The CURRENT bot record — renamed and re-engined AFTER the run.
const BOT_NOW = bot({ id: 'b1', name: 'Renamed Worker', providerId: 'codex', modelId: 'gpt-5-codex' });

function ctx(over: Partial<LedgerContext> = {}): LedgerContext {
  return {
    bots: [BOT_NOW],
    offices: [OFFICE],
    links: [],
    jobs: [JOB_OLD],
    ...over,
  };
}

describe('F08 — immutable history attribution + full search', () => {
  it('A: historical attribution comes from the job snapshot, not the current bot', () => {
    const e = ev({ payload: { action: 'started' } });
    const row = toLedgerRow(e, ctx());
    assert.equal(row.actorName, 'Muse Worker', 'name must be the run-time identity, not the rename');
    assert.equal(row.providerId, 'muse', 'provider must be the run-time engine');
    assert.equal(row.modelId, 'muse-spark-1.3', 'model must be the run-time model');
    assert.equal(row.officeName, 'Quality (original)', 'office name from the snapshot');
    // And the snapshot identity is searchable.
    const hits = searchLedger([row], 'muse-spark-1.3', {});
    assert.equal(hits.length, 1, 'old model id is findable');
    const hitsCodex = searchLedger([row], 'gpt-5-codex', {});
    assert.equal(hitsCodex.length, 0, 'current model id must NOT match a Muse-era event');
  });

  it('B: a safe marker AFTER the 280-char display slice is still searchable', () => {
    const message = `${'x'.repeat(300)}SENTINEL-9QZ-tail`;
    const e = ev({ kind: 'error', payload: { action: 'failed', code: 'transport', message } });
    const row = toLedgerRow(e, ctx());
    assert.ok(row.summary.length <= 280, 'display summary stays truncated');
    assert.ok(!row.summary.includes('SENTINEL-9QZ'), 'display slice excludes the tail');
    const hits = searchLedger([row], 'sentinel-9qz', {});
    assert.equal(hits.length, 1, 'search index covers text beyond the display slice');
  });

  it('C: retained run metadata resolves beyond the 100-job detail window', () => {
    // The job is NOT in ctx.jobs (fell outside the cap) — only in jobIndex.
    const e = ev({ payload: { action: 'started' } });
    const row = toLedgerRow(e, ctx({ jobs: [], jobIndex: [JOB_OLD] }));
    assert.equal(row.task, 'Historical Muse run objective', 'objective reachable from the run index');
    assert.equal(row.actorName, 'Muse Worker', 'attribution resolves via indexed snapshot');
    assert.equal(row.providerId, 'muse');
    assert.equal(row.runId, 'job-old');
  });

  it('D: History exposes a status filter and the pure filter honors it', () => {
    const detail = {
      project: { id: 'p1' },
      offices: [OFFICE],
      bots: [BOT_NOW],
      jobs: [JOB_OLD],
      events: [],
      invocations: [],
      artifacts: [],
      links: [],
    } as unknown as MuxBotDetail;
    const html = renderToStaticMarkup(h(HistoryPanel, { detail, events: [] }));
    assert.ok(/aria-label="Filter by status"/.test(html), 'status selector rendered');
    // Pure filter sanity: a failed row filters to 'failed', not 'completed'.
    const failed = toLedgerRow(ev({ kind: 'error', payload: { action: 'failed', code: 'x' } }), ctx());
    const running = toLedgerRow(ev({ kind: 'invocation', payload: { action: 'started' } }), ctx());
    assert.equal(searchLedger([failed, running], '', { status: 'failed' }).length, 1);
    assert.equal(searchLedger([failed, running], '', { status: 'failed' })[0].status, 'failed');
  });
});
