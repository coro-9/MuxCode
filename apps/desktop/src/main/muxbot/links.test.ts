// MuxBot Pass-05 office-link + office-stop tests (kit §12/§09, LINK-01..10,
// STATE-07/08): directed Work→Work handoff edges — store validation (self,
// duplicate, cycle), persistence, topological route order, code-only handoff
// relay, disabled-link bypass, and office stop semantics.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import type { MuxBotJob, MuxBotOffice } from '../../muxbot/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-links-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

class StubInvoker {
  calls: InvokeRequest[] = [];
  blockForOffice: string | null = null;
  private cancelled = new Set<string>();
  private waiters = new Map<string, () => void>();

  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    if (req.bot.officeId === this.blockForOffice) {
      if (!this.cancelled.has(req.invocationId))
        await new Promise<void>((resolve) => this.waiters.set(req.invocationId, resolve));
      if (this.cancelled.has(req.invocationId))
        return { text: '', stopped: true, providerSessionId: null, providerRunId: null };
    }
    return { text: `done:${req.bot.name}@${req.bot.officeId}`, stopped: false, providerSessionId: 's', providerRunId: 'r' };
  }
  async cancel(invocationId?: string) {
    if (invocationId !== undefined) this.cancelled.add(invocationId);
    for (const release of this.waiters.values()) release();
  }
  async decide() {}
  async preflight(_bot: InvokeRequest['bot']) {}
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, projectId: string, jobId: string, ms = 5000): Promise<MuxBotJob> {
  const end = Date.now() + ms;
  for (;;) {
    const { job } = await store.getJob(projectId, jobId);
    if (TERMINAL.has(job.state)) return job;
    if (Date.now() > end) throw new Error(`timeout waiting; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

function runnerFor(store: MuxBotStore, invoker: StubInvoker) {
  return new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
}

/** Management + two work offices (A 'Development', B 'Review'), each with a
 * supervisor + one worker; Management has a manager. */
async function seeded(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const dev = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: dev.id, slotKey: 'supervisor', name: 'DevSup', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: dev.id, slotKey: 'worker-1', name: 'DevW1', engineKind: 'local' });
  const d2 = await store.createOffice({ projectId: d.project.id, type: 'work', name: 'Review', workflowProfile: 'custom' });
  const review = d2.offices.find((o) => o.name === 'Review')!;
  await store.assignBot({ projectId: d.project.id, officeId: review.id, slotKey: 'supervisor', name: 'RevSup', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: review.id, slotKey: 'worker-1', name: 'RevW1', engineKind: 'local' });
  const detail = await store.projectDetail(d.project.id);
  return { detail, mgmt, dev, review };
}

const studioReq = (projectId: string, id = 'c1') => ({
  projectId, clientRequestId: id, objective: 'Build and review it',
  targetMode: 'team' as const, targetOfficeId: null, targetBotId: null,
  selectedWorkerIds: [] as string[], advisorIds: [] as string[],
});

const cleanup = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });

test('LINK-01/02/03/04: create valid link; reject self, duplicate, cycle', async () => {
  const { store, dir } = make();
  const { detail, dev, review } = await seeded(store);

  const withLink = await store.linkCreate({ projectId: detail.project.id, fromOfficeId: dev.id, toOfficeId: review.id });
  assert.equal(withLink.links.length, 1);
  assert.equal(withLink.links[0].kind, 'handoff');
  assert.equal(withLink.links[0].enabled, true);

  await assert.rejects(() => store.linkCreate({ projectId: detail.project.id, fromOfficeId: dev.id, toOfficeId: dev.id }), /itself/);
  await assert.rejects(() => store.linkCreate({ projectId: detail.project.id, fromOfficeId: dev.id, toOfficeId: review.id }), /already linked/);
  await assert.rejects(() => store.linkCreate({ projectId: detail.project.id, fromOfficeId: review.id, toOfficeId: dev.id }), /cycle/);
  cleanup(dir);
});

test('LINK-05: links persist across store reload', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-links-'));
  const file = join(dir, 'm.json');
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK });
  const store = new MuxBotStore(inner, { id: (() => { let n = 0; return () => `id${(++n).toString(36)}`; })() });
  const { detail, dev, review } = await seeded(store);
  const link = (await store.linkCreate({ projectId: detail.project.id, fromOfficeId: dev.id, toOfficeId: review.id })).links[0];
  // Fresh store instance over the same file.
  const store2 = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }), {});
  const again = await store2.projectDetail(detail.project.id);
  assert.equal(again.links.length, 1);
  assert.equal(again.links[0].id, link.id);
  assert.equal(again.links[0].fromOfficeId, dev.id);
  assert.equal(again.links[0].toOfficeId, review.id);
  cleanup(dir);
});

test('LINK-06/07/08: topo order, handoff relay is code-only, B receives A aggregate', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const { detail, dev, review } = await seeded(store);
  const link = (await store.linkCreate({ projectId: detail.project.id, fromOfficeId: dev.id, toOfficeId: review.id })).links[0];

  const job = await runner.start(studioReq(detail.project.id));
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed');

  // Topological order: every Dev step precedes every Review step.
  const idx = (officeId: string) => done.route.map((s, i) => ({ s, i })).filter((x) => x.s.officeId === officeId).map((x) => x.i);
  const devIdx = idx(dev.id);
  const revIdx = idx(review.id);
  assert.ok(Math.max(...devIdx) < Math.min(...revIdx), 'Development completes before Review starts');

  // The handoff relay exists, is tagged with the link, and ran zero model
  // calls — 'relay' steps never produce invocations.
  const handoff = done.route.find((s) => s.linkId === link.id);
  assert.ok(handoff, 'link handoff relay step exists');
  assert.equal(handoff!.kind, 'relay');
  assert.equal(handoff!.status, 'completed');
  const invokeCount = done.route.filter((s) => s.kind === 'invoke').length;
  assert.equal(invoker.calls.length, invokeCount, 'relay steps never invoked a model');

  // Review's first invocation saw Development's aggregate in prior results.
  const revFirst = invoker.calls.find((c) => c.bot.officeId === review.id)!;
  assert.ok(revFirst.prompt.includes(`done:DevSup@${dev.id}`) || revFirst.prompt.includes('done:DevW1'), 'Review packet carries the Development result');
  // Manager-owned root command (Pass-05 §11).
  assert.equal(done.ownerOfficeId, detail.offices.find((o) => o.type === 'management')!.id);
  assert.equal(done.ownerBotId, detail.bots.find((b) => b.roleId === 'manager')!.id);
  cleanup(dir);
});

test('LINK-09: disabled links are ignored — declaration order, no handoff relay', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const { detail, dev, review } = await seeded(store);
  const link = (await store.linkCreate({ projectId: detail.project.id, fromOfficeId: dev.id, toOfficeId: review.id })).links[0];
  await store.linkUpdate({ projectId: detail.project.id, linkId: link.id, enabled: false });

  const job = await runner.start(studioReq(detail.project.id));
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed');
  assert.ok(!done.route.some((s) => s.linkId === link.id), 'no handoff relay for a disabled link');
  cleanup(dir);
});

test('LINK-10 + STATE-07: stopped office target skips truthfully; the run continues', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const { detail, dev, review } = await seeded(store);
  await store.linkCreate({ projectId: detail.project.id, fromOfficeId: dev.id, toOfficeId: review.id });

  // Stop Review BEFORE the run — a disabled office is excluded at compile.
  await store.updateOffice({ projectId: detail.project.id, officeId: review.id, enabled: false });
  const job = await runner.start(studioReq(detail.project.id));
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed');
  assert.ok(!done.route.some((s) => s.officeId === review.id), 'stopped office has no route steps');
  cleanup(dir);
});

test('STATE-07b: mid-run office stop cancels only that office; Studio continues', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const { detail, dev, review } = await seeded(store);

  invoker.blockForOffice = dev.id;
  const job = await runner.start(studioReq(detail.project.id));
  // Wait until Dev's supervisor brief is actually in-flight.
  const end = Date.now() + 5000;
  for (;;) {
    const { job: j } = await store.getJob(detail.project.id, job.id);
    const cur = j.route[j.nextStepIndex];
    const inv = j.activeInvocationId ? (await store.projectDetail(detail.project.id)).invocations.find((i) => i.id === j.activeInvocationId) : null;
    if (cur?.officeId === dev.id && inv?.status === 'running') break;
    if (Date.now() > end) throw new Error('Dev invocation never started');
    await new Promise((r) => setTimeout(r, 15));
  }
  await runner.stopOffice(detail.project.id, dev.id);
  await store.updateOffice({ projectId: detail.project.id, officeId: dev.id, enabled: false });
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'completed', 'Studio continues around the stopped office');
  const devSteps = done.route.filter((s) => s.officeId === dev.id);
  assert.ok(devSteps.some((s) => s.status === 'skipped'), 'Dev remaining steps skipped');
  assert.ok(!devSteps.some((s) => s.status === 'running'), 'no Dev step left running');
  const revSteps = done.route.filter((s) => s.officeId === review.id && s.kind === 'invoke');
  assert.ok(revSteps.every((s) => s.status === 'completed'), 'Review still executed');
  assert.ok(invoker.calls.every((c) => c.bot.officeId !== dev.id || c === invoker.calls.find((x) => x.bot.officeId === dev.id)), 'only the in-flight Dev invocation ran');
  cleanup(dir);
});

test('STATE-08: Run Office is a pure availability flip — zero inference', async () => {
  const { store, dir } = make();
  const invoker = new StubInvoker();
  runnerFor(store, invoker);
  const { detail, dev } = await seeded(store);
  await store.updateOffice({ projectId: detail.project.id, officeId: dev.id, enabled: false });
  await store.updateOffice({ projectId: detail.project.id, officeId: dev.id, enabled: true });
  assert.equal(invoker.calls.length, 0, 'office enable/disable never invokes a model');
  cleanup(dir);
});
