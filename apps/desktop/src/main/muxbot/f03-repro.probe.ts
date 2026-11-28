// F03 BEFORE probe (run with MUXBOT_REPRO_F03=1): demonstrates the original
// Astra case on the pre-fix route shape — generic wp-N packets offered to ALL
// offices, Jev assigns both to office A, office B never runs, job completes.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';

class Inv {
  calls: InvokeRequest[] = [];
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    return { text: `done:${req.bot.name}`, stopped: false, providerSessionId: null, providerRunId: null };
  }
  async cancel() {}
  async decide() {}
  async preflight() {}
}
class Coord {
  calls: { options: readonly { id: string }[] }[] = [];
  answer = '';
  async choose(input: { options: readonly { id: string; label: string; description: string }[] }) {
    this.calls.push(input);
    return { choice: this.answer !== '' ? this.answer : input.options[0].id, confidence: 0.9, model: 'jev', latencyMs: 1, inputTokens: null, outputTokens: null };
  }
}

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'f03-repro-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });

  const d = await store.createProject({ requestId: 'rp', name: 'Repro', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const officeA = d.offices.find((o) => o.type === 'work')!;
  await store.updateOffice({ projectId: d.project.id, officeId: officeA.id, name: 'Implementation' });
  const d2 = await store.createOffice({ projectId: d.project.id, type: 'work', name: 'Verification' });
  const officeB = d2.offices.find((o) => o.name === 'Verification')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: officeA.id, slotKey: 'worker-1', name: 'Patch', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: officeB.id, slotKey: 'worker-1', name: 'Kit', engineKind: 'local' });
  await store.linkCreate({ projectId: d.project.id, fromOfficeId: officeA.id, toOfficeId: officeB.id });

  const invoker = new Inv();
  const coordinator = new Coord();
  const runner = new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: coordinator as never,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
  });

  const job = await runner.start({
    projectId: d.project.id, clientRequestId: 'f03-repro', objective: 'Astra F03 repro',
    targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [],
  });

  const atCompile = job.route.filter((s) => s.kind === 'jev-choice');
  console.log(`BEFORE packets at compile time: ${atCompile.length} (${atCompile.map((s) => s.packetId).join(',')})`);
  console.log(`BEFORE dispatchPlan on job: ${JSON.stringify(job.dispatchPlan ?? null)}`);

  // Jev assigns BOTH packets to office A — the Astra adversarial pick.
  coordinator.answer = officeA.id;

  const end = Date.now() + 8000;
  let done = job;
  for (;;) {
    done = (await store.getJob(d.project.id, job.id)).job;
    if (['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown'].includes(done.state)) break;
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 15));
  }

  const exec = invoker.calls.filter((c) => c.bot.roleId === 'worker').map((c) => c.bot.name);
  console.log(`BEFORE final state: ${done.state}`);
  console.log(`BEFORE worker executions: ${JSON.stringify(exec)}`);
  console.log(`BEFORE Kit (office B / required work) ran: ${exec.includes('Kit')}`);
  console.log(`BEFORE Patch (office A) executions: ${exec.filter((x) => x === 'Patch').length}`);
  assert.equal(done.state, 'completed', 'ASTRA CASE REPRODUCED: job completes with required work skipped');
  assert.ok(exec.filter((x) => x === 'Patch').length === 2, 'office A ran both packets');
  assert.ok(!exec.includes('Kit'), 'office B skipped entirely');
  rmSync(dir, { recursive: true, force: true });
  console.log('F03-BEFORE-REPRODUCED');
}

void main();
