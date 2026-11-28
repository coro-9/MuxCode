import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MuxUsageRecord, MuxBotDetail } from '../../muxbot/contracts.js';
import { templatePresentation } from './nav.js';
import { seatRoleDescription, seatRoleLabel } from './inspector.js';
import { UsagePanel, usageCoverage, usageQueryForKey, usageQuerySnapshot } from './history.js';
import type { MuxBotState } from './state.js';

const usage = (fields: Partial<MuxUsageRecord> = {}): MuxUsageRecord => ({
  id: 'u1', timestamp: '2026-10-09T00:00:00.000Z', projectId: 'p1', jobId: 'j1', stepId: null,
  invocationId: null, botId: null, officeId: null, providerId: null, modelId: null, service: 'model',
  source: 'provider-reported', confidence: 'exact', dedupeKey: 'd1', ...fields,
});

test('Custom Studio keeps the blank template key and explains unstaffed setup', () => {
  const custom = templatePresentation('blank');
  assert.match(custom.label, /Custom Studio/);
  assert.match(custom.description, /no staffed bots/i);
  assert.match(custom.description, /custom team/i);
  assert.equal(templatePresentation('coding').description.includes('Starts unstaffed'), true);
  assert.match(templatePresentation('trading').description, /provider readiness/i);
});

test('seat role presentation names Manager and Coordinator from seat authority', () => {
  assert.equal(seatRoleLabel('manager'), 'Manager');
  assert.match(seatRoleDescription('manager') ?? '', /plans work and reports/i);
  assert.equal(seatRoleLabel('coordinator'), 'Coordinator');
  assert.match(seatRoleDescription('coordinator') ?? '', /dispatches work packets/i);
  assert.equal(seatRoleDescription('worker'), null);
});

test('Mux Meter exposes query errors and rejects stale filter snapshots', () => {
  const queryError = usageQuerySnapshot('p1|j1', { ok: false, error: { message: 'Filter query failed.' } });
  assert.equal(queryError.status, 'error');
  assert.equal(queryError.error, 'Filter query failed.');
  assert.equal(usageQueryForKey(queryError, 'p1|j2').status, 'loading');
  assert.equal(usageQueryForKey(queryError, 'p1|j2').records, null);
  const html = renderToStaticMarkup(h(UsagePanel, {
    state: { api: null } as unknown as MuxBotState,
    detail: { project: { id: 'p1' }, jobs: [], bots: [], offices: [] } as unknown as MuxBotDetail,
  }));
  assert.match(html, /Usage query failed/);
  assert.match(html, /role="alert"/);
});

test('Mux Meter coverage counts reported fields in the selected record set', () => {
  assert.equal(usageCoverage([]), 'No usage fields reported.');
  assert.equal(
    usageCoverage([
      usage({ inputTokens: 10, outputTokens: 4, reasoningTokens: 2 }),
      usage({ id: 'u2', dedupeKey: 'd2', inputTokens: 6 }),
    ]),
    'input 2/2 · output 1/2 · cache read 0/2 · cache write 0/2 · reasoning 1/2',
  );
});
