// F12 boundary test — secret-shaped failure strings must be redacted BEFORE
// persistence AND before the History/ledger index. Astra's E2E: a thrown
// 'Authorization: Bearer SYNTHETIC-NOT-A-REAL-SECRET' persisted verbatim in
// job.error + the event payload and was searchable. This drives the REAL
// runner path (store → runner → invoker throw → events) then derives the
// ledger from the REAL persisted events — exactly what History indexes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import type { MuxBotJob } from '../../muxbot/contracts.js';
import { redactSecretShape } from '../../muxbot/contracts.js';
import { searchLedger, toLedgerRows, type LedgerContext } from '../../renderer/muxbot/ledger.js';

const MARKER = 'SYNTHETIC-NOT-A-REAL-SECRET';
const SECRET_ERROR = `engine call failed: Authorization: Bearer ${MARKER}`;

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-redact-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

class SecretInvoker {
  async invoke(_req: InvokeRequest): Promise<never> {
    const { MuxBotInvokeError } = await import('./invoker.js');
    throw new MuxBotInvokeError('transport', SECRET_ERROR);
  }
  async cancel() {}
  async decide() {}
  async preflight() {}
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, projectId: string, jobId: string, ms = 5000): Promise<MuxBotJob> {
  const end = Date.now() + ms;
  for (;;) {
    const { job } = await store.getJob(projectId, jobId);
    if (TERMINAL.has(job.state)) return job;
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function seeded(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const work = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-1', name: 'W1', engineKind: 'local' });
  const detail = await store.projectDetail(d.project.id);
  return { detail, work, bots: detail.bots };
}

test('F12 E2E: credential-shaped failure is redacted in job, events, and the derived ledger', async () => {
  const { store, dir } = make();
  const runner = new MuxBotRunner({
    store,
    invoker: new SecretInvoker() as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
  const { detail, bots } = await seeded(store);
  const worker = bots.find((b) => b.roleId === 'worker')!;
  const job = await runner.start({
    projectId: detail.project.id,
    clientRequestId: 'c-redact',
    objective: 'Trigger failure',
    targetMode: 'bot',
    targetOfficeId: null,
    targetBotId: worker.id,
    selectedWorkerIds: [],
    advisorIds: [],
  });
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'failed');

  // 1. Persisted JOB is safe — marker gone, diagnostics retained.
  assert.ok(done.error !== null, 'failure recorded');
  assert.ok(!JSON.stringify(done.error).includes(MARKER), 'job.error must not contain the secret');
  assert.ok(!JSON.stringify(done).includes(MARKER), 'whole persisted job is clean');
  assert.equal(done.error?.code, 'transport', 'error code preserved');
  assert.ok(done.error?.message.includes('[redacted]'), 'bounded diagnostic marker present');

  // 2. Persisted EVENTS are safe — the raw persisted store rows.
  const detail2 = await store.projectDetail(detail.project.id);
  const raw = JSON.stringify(detail2.events);
  assert.ok(!raw.includes(MARKER), 'no persisted event contains the marker');
  assert.ok(raw.includes('[redacted]'), 'the redacted failure event exists');

  // 3. The DERIVED ledger (what History indexes/searches) is clean.
  const ctx: LedgerContext = {
    bots: detail2.bots,
    offices: detail2.offices,
    links: detail2.links,
    jobs: detail2.jobs,
    jobIndex: detail2.jobIndex,
  };
  const rows = toLedgerRows(detail2.events, ctx);
  assert.ok(!rows.some((r) => r.searchText.includes(MARKER.toLowerCase())), 'index carries no secret');
  assert.equal(searchLedger(rows, MARKER.toLowerCase(), {}).length, 0, 'secret not searchable');
  const errRows = rows.filter((r) => r.errorCode === 'transport');
  assert.ok(errRows.length > 0, 'error row still exists — diagnostic value retained');
  assert.ok(errRows[0].summary.includes('[redacted]'), 'error summary retains the safe redacted shape');

  // 4. Unit sanity on the redactor itself.
  assert.equal(redactSecretShape('Authorization: Bearer abc.def.ghi'), 'Authorization: [redacted]');
  assert.equal(redactSecretShape('api_key=sk-abc1234567890'), 'api_key=[redacted]');
  assert.equal(redactSecretShape('Set-Cookie: sid=xyz123'), 'Set-Cookie: [redacted]');
  assert.equal(redactSecretShape('plain error, no secret'), 'plain error, no secret');
  for (const value of ['api_key=[redacted]', 'approval_token=[redacted]', 'credential=[redacted]']) {
    assert.equal(redactSecretShape(value), value, 'repeated boundary redaction is idempotent');
    assert.equal(redactSecretShape(redactSecretShape(value)), value);
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
