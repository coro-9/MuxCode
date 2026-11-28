import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MUXBOT_BLANK, MuxBotStore, type MuxBotData } from './store.js';
import { admittedSourceReceipt, eventReceiptSources } from '../../muxbot/source-events.js';
import { receiptSources, type MuxBotInvocation } from '../../muxbot/contracts.js';

test('source receipt and versioned causal event persist together, including burst receipts and restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mux-source-admission-'));
  const file = join(dir, 'mux.json');
  const store = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: structuredClone(MUXBOT_BLANK) }));
  const { project } = await store.createProject({ requestId: 'source-test', name: 'Source event fixture', templateId: 'coding' });
  const invocation = { id: 'receipt-invocation', jobId: 'receipt-job', botId: 'receipt-bot', stepId: 'receipt-step', status: 'completed', pendingApproval: null, toolReceipts: [] } as unknown as MuxBotInvocation;
  const writes = [];
  for (let i = 0; i < 3; i++) {
    const receipt = admittedSourceReceipt({ invocationId: invocation.id, kind: 'generic', title: 'web_search', state: 'completed', at: new Date().toISOString(), output: JSON.stringify({ results: [{ url: `https://source.example/${i}` }, { url: 'https://source.example/common' }] }) }, i);
    invocation.toolReceipts.push(receipt);
    writes.push(store.recordToolReceipt(project.id, invocation, receipt));
  }
  await Promise.all(writes);
  const disk = JSON.parse(readFileSync(file, 'utf8')).data as MuxBotData;
  const kept = disk.invocations.find(i => i.id === invocation.id)!;
  const events = disk.events.filter(e => e.stepId === invocation.stepId && e.kind === 'tool');
  assert.equal(kept.toolReceipts.length, 3);
  assert.equal(events.length, 3);
  for (let i = 0; i < 3; i++) assert.deepEqual(eventReceiptSources(events[i].payload), kept.toolReceipts[i].sources);
  assert.equal(receiptSources([kept]).length, 4);
  const reopened = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: structuredClone(MUXBOT_BLANK) }));
  const after = await reopened.rawData();
  assert.deepEqual(after.events.filter(e => e.stepId === invocation.stepId), events);
});
