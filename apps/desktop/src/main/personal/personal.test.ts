// Personal MuxBot store + scheduler contract tests (acceptance matrix §24):
// creation dedupe, per-bot isolation, busy gate, engine binding proofs,
// boundary messages on engine switch, task claim/settle/restart fences,
// schedule computation, heal-on-load, usage dedupe. All runtime-state claims
// are verified against disk, not just memory.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { PersonalStore, PERSONAL_BLANK, computeNextRun, validatePersonalData, type PersonalData } from './store.js';
import { PersonalValidationError } from '../../personal/contracts.js';
import { PersonalAgentRuntime } from './runtime.js';
import { restrictLegacyGoogleHistory } from './legacy-google-history.js';
import { registerPersonal } from './ipc.js';
import { ProviderFault } from '../providers/core.js';
import type { MuxBotProviderFacts } from '../muxbot/catalog.js';

function make(extra?: { providerFacts?: (id: string) => Promise<import('./store.js').PersonalProviderFacts | null>; seed?: PersonalData }) {
  const dir = mkdtempSync(join(tmpdir(), 'personal-'));
  const file = join(dir, 'personal-muxbot.json');
  const inner = new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: extra?.seed ?? PERSONAL_BLANK });
  let n = extra?.seed ? 10000 : 0;
  const store = new PersonalStore(inner, {
    id: () => `pm${(++n).toString(36).padStart(6, '0')}`,
    workspaceExists: async (id) => id === 'proj1',
    ...(extra?.providerFacts !== undefined ? { providerFacts: extra.providerFacts } : {}),
  });
  const disk = async () => (await new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: PERSONAL_BLANK }).load()).data.data;
  return { store, dir, disk };
}

const SUB_FACTS: import('./store.js').PersonalProviderFacts = {
  providerId: 'codex',
  providerLabel: 'OpenAI',
  connectionId: 'conn-1',
  generation: 1,
  accountId: 'acct-1',
  accountLabel: 'User',
  plan: 'pro',
  accessState: 'available',
  provenance: 'subscription',
  reason: null,
  models: [{ modelId: 'gpt-x', displayName: 'GPT X' }],
} satisfies import('./store.js').PersonalProviderFacts;

const localEngine = { kind: 'local' } as const;

describe('personal store — creation', () => {
  it('creates an MU-1 bot with a stable local thread handle', async () => {
    const { store } = make();
    const { detail } = await store.createBot({
      requestId: 'r1', name: 'Milo', color: 'mint',
      engine: localEngine, permissionPolicy: 'ask', connectorIds: [], instructions: '',
    });
    assert.equal(detail.bot.name, 'Milo');
    assert.equal(detail.bot.engine.kind, 'local');
    assert.equal(detail.bot.session?.kind, 'local');
    assert.match((detail.bot.session as { threadId: string }).threadId, /^pmux-/);
    assert.equal(detail.messages.length, 0);
  });

  it('dedupes a retried create by requestId', async () => {
    const { store } = make();
    const a = await store.createBot({ requestId: 'r9', name: 'A', color: 'azure', engine: localEngine, permissionPolicy: 'ask' });
    const b = await store.createBot({ requestId: 'r9', name: 'A2', color: 'rose', engine: localEngine, permissionPolicy: 'ask' });
    assert.equal(a.detail.bot.id, b.detail.bot.id);
    const snap = await store.snapshot();
    assert.equal(snap.bots.length, 1);
  });

  it('rejects provider engines without subscription facts — and rejects Jev/Kimi ids', async () => {
    const { store } = make({ providerFacts: async () => null });
    await assert.rejects(
      () => store.createBot({ requestId: 'r2', name: 'S', color: 'slate', engine: { kind: 'provider', providerId: 'codex', modelId: 'x' }, permissionPolicy: 'ask' }),
      (e: unknown) => e instanceof PersonalValidationError && e.code === 'provider-unavailable',
    );
    for (const bad of ['kimi', 'jev', 'copilot', 'bogus']) {
      await assert.rejects(
        () => store.createBot({ requestId: 'r3', name: 'S', color: 'slate', engine: { kind: 'provider', providerId: bad, modelId: 'x' }, permissionPolicy: 'ask' }),
        (e: unknown) => e instanceof PersonalValidationError && e.code === 'invalid-input',
      );
    }
  });

  it('binds a subscription provider engine to live facts (connection + account + model)', async () => {
    const { store } = make({ providerFacts: async (id) => (id === 'codex' ? SUB_FACTS : null) });
    const { detail } = await store.createBot({
      requestId: 'r4', name: 'Nova', color: 'azure',
      engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' },
      permissionPolicy: 'scoped-auto',
    });
    const e = detail.bot.engine;
    assert.equal(e.kind, 'provider');
    if (e.kind === 'provider') {
      assert.equal(e.connectionId, 'conn-1');
      assert.equal(e.accountId, 'acct-1');
      assert.equal(e.providerLabel, 'OpenAI');
    }
  });

  it('rejects a provider model the connection does not offer', async () => {
    const { store } = make({ providerFacts: async () => SUB_FACTS });
    await assert.rejects(
      () => store.createBot({ requestId: 'r5', name: 'S', color: 'slate', engine: { kind: 'provider', providerId: 'codex', modelId: 'not-real' }, permissionPolicy: 'ask' }),
      (e: unknown) => e instanceof PersonalValidationError && e.code === 'invalid-input',
    );
  });
});

describe('personal store — isolation & conversation', () => {
  it('keeps two bots fully independent (no cross-bot leakage)', async () => {
    const { store } = make();
    const a = await store.createBot({ requestId: 'a1', name: 'A', color: 'azure', engine: localEngine, permissionPolicy: 'ask' });
    const b = await store.createBot({ requestId: 'b1', name: 'B', color: 'rose', engine: localEngine, permissionPolicy: 'ask' });
    const aId = a.detail.bot.id;
    const bId = b.detail.bot.id;
    const { turn } = await store.beginTurn({ botId: aId, text: 'hello A', clientRequestId: 's1', source: 'chat' });
    await store.appendAssistant(aId, 'reply to A', turn.id, null, null);
    const bDetail = await store.detail(bId);
    assert.equal(bDetail.messages.length, 0, 'bot B sees none of A');
    assert.equal(bDetail.turns.length, 0);
    const snap = await store.snapshot();
    assert.equal(snap.conversations.find((c) => c.botId === aId)!.messages.length, 2);
    assert.equal(snap.conversations.find((c) => c.botId === bId)!.messages.length, 0);
  });

  it('persists conversation to disk and reloads it', async () => {
    const { store, disk } = make();
    const { detail } = await store.createBot({ requestId: 'x1', name: 'P', color: 'slate', engine: localEngine, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: detail.bot.id, text: 'persist me', clientRequestId: 's2', source: 'chat' });
    await store.appendAssistant(detail.bot.id, 'done', turn.id, null, null);
    const d = await disk();
    const conv = d.conversations.find((c) => c.botId === detail.bot.id)!;
    assert.equal(conv.messages.length, 2);
    assert.equal(conv.messages[0]!.text, 'persist me');
  });

  it('busy gate: a second send while a turn is live is rejected, never queued silently', async () => {
    const { store } = make();
    const { detail } = await store.createBot({ requestId: 'x2', name: 'B', color: 'slate', engine: localEngine, permissionPolicy: 'ask' });
    await store.beginTurn({ botId: detail.bot.id, text: 'one', clientRequestId: 'k1', source: 'chat' });
    await assert.rejects(
      () => store.beginTurn({ botId: detail.bot.id, text: 'two', clientRequestId: 'k2', source: 'chat' }),
      (e: unknown) => e instanceof PersonalValidationError && e.code === 'busy',
    );
  });

  it('retried send with the same clientRequestId returns the same turn', async () => {
    const { store } = make();
    const { detail } = await store.createBot({ requestId: 'x3', name: 'R', color: 'slate', engine: localEngine, permissionPolicy: 'ask' });
    const a = await store.beginTurn({ botId: detail.bot.id, text: 'hi', clientRequestId: 'dup1', source: 'chat' });
    const b = await store.beginTurn({ botId: detail.bot.id, text: 'hi', clientRequestId: 'dup1', source: 'chat' });
    assert.equal(a.turn.id, b.turn.id);
    assert.equal(b.duplicate, true);
  });

  it('marks a visible boundary when the engine is explicitly switched', async () => {
    const { store } = make({ providerFacts: async () => SUB_FACTS });
    const { detail } = await store.createBot({ requestId: 'x4', name: 'N', color: 'slate', engine: localEngine, permissionPolicy: 'ask' });
    const updated = await store.updateBot({
      botId: detail.bot.id,
      engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' },
    });
    assert.equal(updated.bot.engine.kind, 'provider');
    const boundary = updated.messages.find((m) => m.role === 'boundary');
    assert.ok(boundary, 'boundary message exists');
    assert.match(boundary!.text, /switched brain/i);
  });

  it('deleting a bot removes only its own rows', async () => {
    const { store } = make();
    const a = await store.createBot({ requestId: 'd1', name: 'A', color: 'azure', engine: localEngine, permissionPolicy: 'ask' });
    const b = await store.createBot({ requestId: 'd2', name: 'B', color: 'rose', engine: localEngine, permissionPolicy: 'ask' });
    const aId = a.detail.bot.id;
    await store.beginTurn({ botId: aId, text: 'temp', clientRequestId: 'dd1', source: 'chat' });
    await store.createTask({ botId: aId, prompt: 'later', type: 'interval', schedule: { kind: 'interval', everyMinutes: 30 } });
    await store.deleteBot({ botId: aId });
    const snap = await store.snapshot();
    assert.equal(snap.bots.length, 1);
    assert.equal(snap.bots[0]!.id, b.detail.bot.id);
    assert.equal(snap.turns.length, 0);
    assert.equal(snap.tasks.length, 0);
    assert.equal(snap.conversations.length, 1);
  });
});

describe('personal store — tasks & restart fences', () => {
  it('claims a task run once; a second claim while held returns null', async () => {
    const { store } = make();
    const { detail } = await store.createBot({ requestId: 't1', name: 'T', color: 'slate', engine: localEngine, permissionPolicy: 'ask' });
    await store.createTask({ botId: detail.bot.id, prompt: 'check', type: 'interval', schedule: { kind: 'interval', everyMinutes: 30 } });
    const snap = await store.snapshot();
    const task = snap.tasks[0]!;
    const c1 = await store.claimTaskRun(detail.bot.id, task.id, 'tok-a');
    assert.ok(c1 !== null);
    const c2 = await store.claimTaskRun(detail.bot.id, task.id, 'tok-b');
    assert.equal(c2, null, 'held claim blocks a duplicate run');
  });

  it('settle requires the claim token — a stale token cannot corrupt the row', async () => {
    const { store } = make();
    const { detail } = await store.createBot({ requestId: 't2', name: 'T', color: 'slate', engine: localEngine, permissionPolicy: 'ask' });
    await store.createTask({ botId: detail.bot.id, prompt: 'check', type: 'interval', schedule: { kind: 'interval', everyMinutes: 30 } });
    const task = (await store.snapshot()).tasks[0]!;
    await store.claimTaskRun(detail.bot.id, task.id, 'tok-a');
    await store.settleTaskRun(detail.bot.id, task.id, 'tok-WRONG', { status: 'done', turnId: null });
    const still = (await store.snapshot()).tasks[0]!;
    assert.equal(still.activeRunToken, 'tok-a', 'stale token settle ignored');
    await store.settleTaskRun(detail.bot.id, task.id, 'tok-a', { status: 'done', turnId: 'turn1' });
    const done = (await store.snapshot()).tasks[0]!;
    assert.equal(done.activeRunToken, null);
    assert.equal(done.status, 'done');
    assert.equal(done.runCount, 1);
    assert.ok(done.nextRun !== null, 'recurring task rescheduled forward');
  });

  it('restart normalizes a live-looking claim to missed — never double-executes', async () => {
    const { store, dir } = make();
    const { detail } = await store.createBot({ requestId: 't3', name: 'T', color: 'slate', engine: localEngine, permissionPolicy: 'ask' });
    await store.createTask({ botId: detail.bot.id, prompt: 'check', type: 'interval', schedule: { kind: 'interval', everyMinutes: 30 } });
    const task = (await store.snapshot()).tasks[0]!;
    await store.claimTaskRun(detail.bot.id, task.id, 'tok-crash');
    // Simulate restart: NEW store over the SAME file.
    const file = join(dir, 'personal-muxbot.json');
    const store2 = new PersonalStore(new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: PERSONAL_BLANK }));
    const snap = await store2.snapshot();
    const healed = snap.tasks.find((t) => t.id === task.id)!;
    assert.equal(healed.activeRunToken, null, 'claim released');
    assert.equal(healed.status, 'missed', 'marked interrupted, not falsely done');
    rmSync(dir, { recursive: true, force: true });
  });

  it('restart settles live-looking turns as interrupted', async () => {
    const { store, dir } = make();
    const { detail } = await store.createBot({ requestId: 't4', name: 'T', color: 'slate', engine: localEngine, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: detail.bot.id, text: 'crash mid-run', clientRequestId: 'c9', source: 'chat' });
    await store.patchTurn(turn.id, (t) => { t.status = 'running'; });
    const file = join(dir, 'personal-muxbot.json');
    const store2 = new PersonalStore(new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: PERSONAL_BLANK }));
    const snap = await store2.snapshot();
    const healed = snap.turns.find((t) => t.id === turn.id)!;
    assert.equal(healed.status, 'interrupted');
    assert.equal(healed.pendingApproval, null);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('personal store — schedule math', () => {
  it('computes next runs: interval forward, daily tomorrow when past, once fixed', () => {
    const base = Date.parse('2026-10-01T10:00:00Z');
    const iv = computeNextRun({ kind: 'interval', everyMinutes: 30 }, base);
    assert.equal(iv, new Date(base + 30 * 60_000).toISOString());
    const daily = computeNextRun({ kind: 'daily', hhmm: '08:30' }, base);
    assert.ok(daily !== null && Date.parse(daily) > base, 'past daily rolls to tomorrow');
    const once = computeNextRun({ kind: 'once', at: '2026-10-05T09:00:00Z' }, base);
    assert.equal(once, '2026-10-05T09:00:00Z');
  });

  it('validatePersonalData heals orphans and missing conversation rows', () => {
    const data = validatePersonalData({
      schemaVersion: 1,
      revision: 3,
      selectedBotId: 'gone',
      bots: [
        { id: 'b1', revision: 1, name: 'A', color: 'azure', engine: { kind: 'local', modelId: 'high' }, permissionPolicy: 'ask', workspace: null, connectorIds: [], instructions: '', enabled: true, archivedAt: null, session: null, createdAt: 'x', updatedAt: 'x' },
      ],
      conversations: [{ botId: 'orphan', messages: [], seq: 0, lastActivityAt: null }],
      turns: [{ id: 't', botId: 'orphan', userMessageId: 'u', source: 'chat', taskId: null, status: 'queued', startedAt: 'x', finishedAt: null, progress: [], toolReceipts: [], pendingApproval: null, providerId: null, providerSessionId: null, providerRunId: null, error: null }],
      tasks: [],
      usage: [],
      requestIndex: {},
    });
    assert.equal(data.selectedBotId, null, 'dangling selection healed');
    assert.equal(data.conversations.length, 1, 'orphan conv dropped, bot conv healed in');
    assert.equal(data.conversations[0]!.botId, 'b1');
    assert.equal(data.turns.length, 0, 'orphan turn dropped');
  });

  it('usage ledger dedupes by dedupeKey', async () => {
    const { store } = make();
    const { detail } = await store.createBot({ requestId: 'u1', name: 'U', color: 'slate', engine: localEngine, permissionPolicy: 'ask' });
    const rec = {
      botId: detail.bot.id, turnId: 't1', taskId: null, providerId: null, modelId: 'high',
      service: 'local' as const, latencyMs: 5, source: 'local-runtime-reported' as const,
      confidence: 'unavailable' as const, dedupeKey: 'k1',
    };
    await store.appendUsage(rec);
    await store.appendUsage(rec);
    assert.equal(store.usageOf(detail.bot.id).length, 1);
  });
});

// ── Runtime: brain switch → send (the GPT-6 Luna no-reply defect) ─────────
// Real PersonalStore + real PersonalAgentRuntime; the coordinator is a
// recording fake so every boundary (create/approval/send/release) is proven.

function fakeCoordinator(opts: { openedModel?: string; sendFails?: boolean; createFails?: boolean; resumeFails?: boolean; resumeError?: () => unknown; duringSend?: (emit: (e: unknown) => void, runId: string, sessionId: string) => void } = {}) {
  const calls: { op: string; args: unknown[] }[] = [];
  const listeners: ((e: unknown) => void)[] = [];
  let seq = 0;
  const sessions = new Map<string, { modelId: string }>();
  const emit = (e: unknown) => { for (const fn of listeners) fn(e); };
  const coord = {
    subscribe: (fn: (e: unknown) => void) => { listeners.push(fn); return () => undefined; },
    adapter: () => ({ connection: () => ({ state: 'connected', authentication: 'signed-in', accountId: 'acct-1', accessState: 'available', connectionId: 'conn-1' }) }),
    binding: (sid: string) => { if (!sessions.has(sid)) throw new Error('no binding'); return {}; },
    create: async (providerId: string, path: string, modelId: string, resume?: unknown, signal?: unknown) => {
      calls.push({ op: 'create', args: [providerId, modelId, resume ?? null, signal ?? null] });
      if (opts.createFails) throw new Error('PROVIDER_AUTH_DOWN');
      if (opts.resumeError && resume != null) throw opts.resumeError();
      if (opts.resumeFails && resume != null) throw new Error('SESSION_RESUME_FAILED:MspError: session rt-dead was not found');
      const sid = `s${++seq}`;
      const opened = opts.openedModel ?? modelId;
      sessions.set(sid, { modelId: opened });
      return { sessionId: sid, providerId, connectionId: 'conn-1', accountId: 'acct-1', modelId: opened, runtimeSessionId: `rt-${sid}`, projectPath: path };
    },
    markInternal: () => undefined,
    setApproval: async (_sid: string, mode: string) => ({ effectiveMode: mode }),
    send: async (sid: string, input: { text: string }, runId: string) => {
      calls.push({ op: 'send', args: [sid, input.text, runId] });
      opts.duringSend?.(emit, runId, sid);
      if (opts.sendFails) throw new ProviderFault('transport', 'Provider connection dropped.');
      return { text: `echo:${input.text}`, stopped: false };
    },
    context: async () => null,
    release: async (sid: string) => { calls.push({ op: 'release', args: [sid] }); sessions.delete(sid); },
    cancel: async (sid: string) => { calls.push({ op: 'cancel', args: [sid] }); },
    decide: async (sid: string, approvalId: string, choice: string) => { calls.push({ op: 'decide', args: [sid, approvalId, choice] }); },
  };
  return { coord, calls };
}

const MUSE_FACTS: import('./store.js').PersonalProviderFacts = {
  ...SUB_FACTS,
  providerId: 'muse',
  providerLabel: 'Meta Muse',
  models: [{ modelId: 'muse-x', displayName: 'Muse X' }],
};

const FAKE_ECO_SERVERS = {
  'muxcode-eco': {
    transport: 'stdio',
    command: 'node',
    args: ['eco.js'],
    env: { MUXCODE_ECO_PROJECT_ROOT: 'x' },
    mode: 'required',
  },
} as const;

async function runtimeFixture(opts: {
  seed?: PersonalData;
  openedModel?: string;
  sendFails?: boolean;
  resumeFails?: boolean;
  createFails?: boolean;
  resumeError?: () => unknown;
  ecoServersFor?: (bot: unknown, path: string) => Promise<Record<string, unknown> | null>;
  webEnabled?: boolean;
  mail?: { status(id: string): Promise<{ connected: boolean; account: string | null }>; search(id: string, q: string, n: number, hints?: unknown): Promise<unknown> };
  duringSend?: (emit: (e: unknown) => void, runId: string, sessionId: string) => void;
} = {}) {
  const { store, dir } = make({ seed: opts.seed, providerFacts: async (id) => (id === 'codex' ? SUB_FACTS : id === 'muse' ? MUSE_FACTS : null) });
  const { coord, calls } = fakeCoordinator(opts);
  const events: unknown[] = [];
  const mailCalls: string[] = [];
  const mailSearchArgs: { q: string; hints?: unknown }[] = [];
  const mail = opts.mail === undefined ? null : {
    status: async (id: string) => { mailCalls.push(`status:${id}`); return opts.mail!.status(id); },
    search: async (id: string, q: string, n: number, hints?: unknown) => { mailCalls.push(`search:${id}`); mailSearchArgs.push({ q, hints }); return opts.mail!.search(id, q, n, hints); },
  };
  const runtime = new PersonalAgentRuntime({
    store,
    providers: coord as never,
    local: null,
    localReady: async () => ({ ok: false, reason: 'MuxBoost access is unavailable.' }),
    projectPathFor: async () => dir,
    sandboxRoot: dir,
    emit: (e) => { events.push(e); if (e.type === "approval" && e.approval.approvalId.startsWith("host-capability:")) queueMicrotask(() => void runtime.decide(e.botId, e.approval.approvalId, "approve")); },
    capabilities: { mail: mail as never, web: null, files: null, webEnabled: () => opts.webEnabled !== false },
    ...(opts.ecoServersFor !== undefined ? { ecoServersFor: opts.ecoServersFor as never } : {}),
  });
  return { store, runtime, calls, events, mailCalls, mailSearchArgs };
}

it('1.0.2 Google history stays readable locally while the next send in the same bot opens a clean session', async () => {
  const old = await runtimeFixture();
  const engine = { kind: 'provider', providerId: 'muse', modelId: 'muse-x' };
  const makeBot = async (name: string) => (await old.store.createBot({ requestId: name, name, color: 'azure', engine, permissionPolicy: 'ask' })).detail.bot;
  const affected = await makeBot('affected'), clean = await makeBot('ordinary');
  const oldTurns = [];
  for (const bot of [affected, clean]) {
    const { turn } = await old.store.beginTurn({ botId: bot.id, source: 'chat', text: `older private input ${bot.name}`, clientRequestId: `before-${bot.name}` });
    await old.runtime.run(turn.id);
    oldTurns.push(turn.id);
  }
  await old.store.patchTurn(oldTurns[0]!, t => t.toolReceipts.push({ turnId: t.id, kind: 'capability', state: 'completed', title: 'synthetic operation',
    detail: { connector: 'Google Drive', tool: 'drive_read' }, at: t.startedAt }));
  await old.store.createTask({botId: affected.id, prompt: 'previously stored task', type:'interval', schedule:{kind:'interval',everyMinutes:15}});
  const seed = await old.store.snapshot(); delete seed.legacyGoogleHistoryReviewed;
  const handles=seed.bots.map(b=>structuredClone(b.session));
  const expected = seed.conversations.map(c=>c.messages.map(m=>[m.id,m.text]));
  const fresh = await runtimeFixture({seed});
  const migrated = await fresh.store.snapshot();
  assert.deepEqual(migrated.conversations.map(c=>c.messages.map(m=>[m.id,m.text])),expected);
  assert.ok(migrated.conversations[0]!.messages.every(m=>m.localOnlyHistory));
  assert.ok(migrated.conversations[1]!.messages.every(m=>!m.localOnlyHistory));
  assert.equal(migrated.bots[0]!.session,null);assert.deepEqual(migrated.bots[1]!.session,handles[1]);
  const task=migrated.tasks[0]!;
  await assert.rejects(fresh.store.claimTaskRun(affected.id,task.id,'blocked'),/new task instructions/);
  await fresh.store.updateTask({botId:affected.id,taskId:task.id,prompt:'fresh user-selected task'});
  assert.ok(await fresh.store.claimTaskRun(affected.id,task.id,'new-prompt'));
  const send=async(botId:string,text:string,id:string)=>{
    const {turn}=await fresh.store.beginTurn({botId,text,clientRequestId:id,source:'chat'});
    await fresh.runtime.run(turn.id);assert.equal(fresh.store.turn(turn.id)?.status,'completed');
    return String(fresh.calls.filter(c=>c.op==='send').at(-1)!.args[1]);
  };
  assert.doesNotMatch(await send(affected.id,'fresh question','after-a'),/older private input|Earlier in this conversation/);
  assert.match(await send(clean.id,'third question','after-b'),/older private input ordinary/);
  const after=await fresh.store.snapshot();
  assert.equal(after.conversations[0]!.messages.at(-1)!.localOnlyHistory,undefined);
  const reopened=await runtimeFixture({seed:after});const again=await reopened.store.snapshot();
  assert.equal(again.conversations[0]!.messages.at(-1)!.localOnlyHistory,undefined);
  assert.deepEqual(again.bots[0]!.session,after.bots[0]!.session);
});

it('an unmarked 1.0.2 Personal response cannot resume through a revoked grant, project-native tool, unknown surface, or missing settings', async () => {
  const old = await runtimeFixture();
  const created = await old.store.createBot({ requestId:'old-safe', name:'Owner bot', color:'azure',
    engine:{kind:'provider',providerId:'muse',modelId:'muse-x'},permissionPolicy:'ask' });
  const id = created.detail.bot.id;
  const { turn } = await old.store.beginTurn({botId:id,source:'chat',text:'previous source statement',clientRequestId:'old-input'});
  await old.runtime.run(turn.id);
  const baseline = await old.store.snapshot();
  delete baseline.legacyGoogleHistoryReviewed;
  for (const route of ['revoked grant','project-native','unrestricted provider','no surface history','settings healed','unlabelled assistant']) {
    const seed = structuredClone(baseline), bot = seed.bots[0]!;
    if (route === 'revoked grant') bot.revision = 2; // 1.0.2 persisted only the latest empty grant list
    if (route === 'unrestricted provider') bot.engine = {kind:'provider', providerId:'grok', modelId:'grok-x',connectionId:'synthetic-grok',accountId:null,providerLabel:'Grok',modelLabel:'grok-x'};
    if (route === 'project-native') {
      bot.engine = {kind:'local',modelId:'high'}; bot.workspace={kind:'registry',projectId:'synthetic',label:'Example'};
      bot.session={kind:'local',threadId:'old-private-thread'};
    }
    if (route === 'no surface history' && bot.session?.kind === 'provider') delete (bot.session as {surface?:string}).surface;
    if (route === 'settings healed') delete (bot as {connectorIds?:string[]}).connectorIds;
    if (route === 'unlabelled assistant') delete (seed.conversations[0]!.messages.find(m=>m.role==='assistant') as {provenance?:unknown}).provenance;
    const fresh = await runtimeFixture({seed});
    const result = await fresh.store.snapshot();
    assert.ok(result.conversations[0]!.messages.every(m => m.localOnlyHistory === 'legacy-google'), route);
    assert.deepEqual(result.conversations[0]!.messages.map(m=>m.text),baseline.conversations[0]!.messages.map(m=>m.text));
    assert.notDeepEqual(result.bots[0]!.session,bot.session);
    if (route === 'revoked grant') {
      const next=await fresh.store.beginTurn({botId:id,source:'chat',text:'fresh content',clientRequestId:'new-input'});
      await fresh.runtime.run(next.turn.id);
      const send=fresh.calls.find(c=>c.op==='send');
      assert.ok(send);assert.match(String(send.args[1]),/fresh content/);
      assert.doesNotMatch(String(send.args[1]),/previous source statement|Earlier in this conversation/);
    }
  }
});

it('recognizes attributed Google operations and grants without classifying ordinary prose or shared Outlook tools', async () => {
  const {store}=await runtimeFixture();
  const b=(await store.createBot({requestId:'evidence',name:'History',color:'azure',engine:localEngine,permissionPolicy:'ask'})).detail.bot;
  const {turn}=await store.beginTurn({botId:b.id,source:'chat',text:'ordinary words Google Drive and Gmail',clientRequestId:'evidence-msg'});
  const fixture=await store.snapshot();delete fixture.legacyGoogleHistoryReviewed;
  const at=turn.startedAt;
  for(const [label,expected] of [['grant',true],['old mail task',true],['owned tool',true],['host Gmail receipt',true],['shared tool',false],['prose',false]] as const){
    const d=structuredClone(fixture),bot=d.bots[0]!,row=d.turns[0]!;
    if(label==='grant')bot.connectorPermissions={drive:'read'};
    if(label==='old mail task')row.mailTask={provider:'gmail',operation:'search',query:'synthetic',account:'synthetic',scopeKey:'revision:1',sourceTurnId:row.id};
    if(label==='owned tool'||label==='shared tool')row.toolReceipts.push({turnId:row.id,at,kind:'capability',state:'completed',title:'tool',
      detail:{tool:label==='owned tool'?'drive.files_list':'message_read'}});
    if(label==='host Gmail receipt')row.toolReceipts.push({turnId:row.id,at,kind:'capability',state:'completed',title:'Gmail · read-only search · no matches'});
    assert.equal(restrictLegacyGoogleHistory(d,()=> 'pmux-clean-thread'),true);
    assert.equal(Boolean(d.conversations[0]!.messages[0]!.localOnlyHistory),expected,label);
    assert.equal(bot.session?.kind==='local'&&bot.session.threadId==='pmux-clean-thread',expected,label);
    assert.equal(restrictLegacyGoogleHistory(d,()=> {throw Error('must not recreate');}),false);
  }
});

describe('personal runtime — brain switch then send', () => {
  it('MU-1 → OpenAI switch (release) does NOT cancel the next turn; reply lands on the new brain', async () => {
    const { store, runtime, calls } = await runtimeFixture();
    const a = await store.createBot({ requestId: 'rs1', name: 'boss', color: 'azure', engine: localEngine, permissionPolicy: 'ask' });
    const other = await store.createBot({ requestId: 'rs2', name: 'other', color: 'rose', engine: localEngine, permissionPolicy: 'ask' });
    const id = a.detail.bot.id;
    await store.updateBot({ botId: id, engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' } });
    await runtime.releaseBot(id); // exactly what personal:update does on an engine change
    await new Promise((r) => setTimeout(r, 5));
    const { turn } = await store.beginTurn({ botId: id, text: 'hi', clientRequestId: 'rs-send', source: 'chat' });
    await runtime.run(turn.id);
    const d = await store.detail(id);
    const t = d.turns.find((x) => x.id === turn.id)!;
    assert.equal(t.status, 'completed', `turn settled ${t.status} ${t.error?.message ?? ''}`);
    assert.equal(t.providerSessionId, 's1', 'real provider session recorded');
    assert.deepEqual(calls.filter((c) => c.op === 'create').map((c) => c.args.slice(0, 2)), [['codex', 'gpt-x']], 'fresh session on the exact model');
    assert.deepEqual(calls.filter((c) => c.op === 'send').map((c) => c.args[1]), ['hi'], 'provider send attempted once');
    const reply = d.messages.filter((m) => m.role === 'assistant');
    assert.equal(reply.length, 1);
    assert.equal(reply[0]!.text, 'echo:hi');
    assert.equal(reply[0]!.provenance?.modelId, 'gpt-x', 'exact model in provenance');
    assert.equal(reply[0]!.provenance?.connectionId, 'conn-1', 'exact connection in provenance');
    assert.ok(d.messages.some((m) => m.role === 'boundary'), 'one visible switch boundary');
    assert.equal((await store.detail(other.detail.bot.id)).messages.length, 0, 'other bot receives nothing');
    assert.equal(runtime.isLive(id), false);
  });

  it('a Stop with nothing in flight never poisons a later turn', async () => {
    const { store, runtime } = await runtimeFixture();
    const a = await store.createBot({ requestId: 'rs3', name: 'n', color: 'azure', engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' }, permissionPolicy: 'ask' });
    await runtime.cancel(a.detail.bot.id);
    await new Promise((r) => setTimeout(r, 5));
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hello', clientRequestId: 'rs-s2', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'completed');
  });

  it('a Stop that arrives while the turn is queued still stops it', async () => {
    const { store, runtime, calls } = await runtimeFixture();
    const a = await store.createBot({ requestId: 'rs4', name: 'n', color: 'azure', engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' }, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hello', clientRequestId: 'rs-s3', source: 'chat' });
    await runtime.cancel(a.detail.bot.id);
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'cancelled');
    assert.equal(calls.filter((c) => c.op === 'send').length, 0, 'never sent');
  });

  it('provider failure → terminal failed turn with the error; bot stays usable (no fallback)', async () => {
    const { store, runtime, calls } = await runtimeFixture({ sendFails: true });
    const a = await store.createBot({ requestId: 'rs5', name: 'n', color: 'azure', engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' }, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hello', clientRequestId: 'rs-s4', source: 'chat' });
    await runtime.run(turn.id);
    const t = store.turn(turn.id)!;
    assert.equal(t.status, 'failed');
    assert.equal(t.error?.message, 'Provider connection dropped.');
    assert.equal(runtime.isLive(a.detail.bot.id), false, 'no phantom Working');
    assert.equal((await store.detail(a.detail.bot.id)).bot.engine.kind, 'provider', 'binding untouched — no fallback');
    assert.ok(calls.every((c) => c.op !== 'create' || c.args[1] === 'gpt-x'), 'never another model');
    const retry = await store.beginTurn({ botId: a.detail.bot.id, text: 'again', clientRequestId: 'rs-s5', source: 'chat' });
    assert.ok(retry.turn.id, 'retry accepted');
  });

  it('Codex Personal ignores persisted thread handles and opens a fresh thread', async () => {
    const { store, runtime, calls } = await runtimeFixture({ resumeFails: true });
    const a = await store.createBot({ requestId: 'rs7', name: 'n', color: 'azure', engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' }, permissionPolicy: 'ask' });
    await store.setSessionHandle(a.detail.bot.id, { kind: 'provider', runtimeSessionId: 'rt-dead', providerId: 'codex', modelId: 'gpt-x', surface: 'personal-codex-v1:eco=0' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hi', clientRequestId: 'rs-r1', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'completed', `turn settled: ${store.turn(turn.id)?.error?.message ?? 'ok'}`);
    const creates = calls.filter((c) => c.op === 'create').map((c) => c.args[2]);
    assert.deepEqual(creates, [null], 'Personal Codex never resumes a persisted native thread');
    const fresh = (await store.detail(a.detail.bot.id)).bot.session;
    assert.equal(fresh?.kind === 'provider' ? fresh.runtimeSessionId : null, 'rt-s1', 'persisted handle now points at the live session');
    assert.equal(calls.filter((c) => c.op === 'send').length, 1, 'message sent on the recovered session');
  });

  it('a fresh create failure still fails the turn — no blind retry', async () => {
    const { store, runtime, calls } = await runtimeFixture({ createFails: true });
    const a = await store.createBot({ requestId: 'rs8', name: 'n', color: 'azure', engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' }, permissionPolicy: 'ask' });
    await store.setSessionHandle(a.detail.bot.id, { kind: 'provider', runtimeSessionId: 'rt-x', providerId: 'codex', modelId: 'gpt-x', surface: 'personal-codex-v1:eco=0' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hi', clientRequestId: 'rs-r2', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'failed');
    assert.deepEqual(calls.filter(c => c.op === 'create').map(c => c.args[2]), [null], 'no stale Codex thread offered after failure');
    assert.equal(store.turn(turn.id)?.error?.code, 'transport');
    assert.equal(calls.filter((c) => c.op === 'create').length, 1, 'non-resume error does not retry create');
    assert.equal((await store.detail(a.detail.bot.id)).bot.session?.kind === 'provider', true, 'handle retained — not silently wiped');
  });

  it('model substitution is refused, never sent', async () => {
    const { store, runtime, calls } = await runtimeFixture({ openedModel: 'gpt-other' });
    const a = await store.createBot({ requestId: 'rs6', name: 'n', color: 'azure', engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' }, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hello', clientRequestId: 'rs-s6', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'failed');
    assert.equal(store.turn(turn.id)?.error?.code, 'model-unavailable');
    assert.equal(calls.filter((c) => c.op === 'send').length, 0);
  });
});

describe('personal settings — update contract', () => {
  it('rename/color/permission persist; stale revision is rejected (not silently dropped)', async () => {
    const { store, disk } = make({ providerFacts: async () => SUB_FACTS });
    const a = await store.createBot({ requestId: 'u1', name: 'boss', color: 'azure', engine: localEngine, permissionPolicy: 'ask' });
    const b = await store.createBot({ requestId: 'u2', name: 'other', color: 'mint', engine: localEngine, permissionPolicy: 'ask' });
    const r0 = a.detail.bot.revision;
    const u = await store.updateBot({ botId: a.detail.bot.id, revision: r0, name: 'boss2', color: 'violet', permissionPolicy: 'scoped-auto' });
    assert.equal(u.bot.name, 'boss2');
    await store.flushIfLagging();
    const onDisk = (await disk()).bots.find((x) => x.id === a.detail.bot.id)!;
    assert.equal(onDisk.name, 'boss2');
    assert.equal(onDisk.color, 'violet');
    assert.equal(onDisk.permissionPolicy, 'scoped-auto');
    await assert.rejects(
      () => store.updateBot({ botId: a.detail.bot.id, revision: r0, name: 'stale' }),
      (e: unknown) => e instanceof PersonalValidationError && e.code === 'revision-conflict',
    );
    const e = await store.updateBot({ botId: a.detail.bot.id, revision: u.bot.revision, engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' } });
    assert.equal(e.bot.engine.kind === 'provider' && e.bot.engine.connectionId, 'conn-1', 'connection bound');
    assert.equal(e.bot.session, null, 'old session handle dropped → fresh session on next turn');
    assert.equal((await store.detail(b.detail.bot.id)).bot.name, 'other', 'another bot unaffected');
  });

  it('personal:update pushes a bot event (open Settings/conversation refresh) and releases on brain change', async () => {
    const { store, runtime, calls } = await runtimeFixture();
    const handlers = new Map<string, (e: unknown, input: unknown) => Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>>();
    const events: { type: string; botId?: string }[] = [];
    const reg = registerPersonal({ handle: (ch: string, fn: never) => handlers.set(ch, fn) } as never, {
      store,
      runtime,
      scheduler: { kick: async () => undefined, runNow: async () => false } as never,
      providers: { subscribe: () => () => undefined, list: () => [] } as never,
      localStatus: async () => ({ ok: false, reason: 'MuxBoost access is unavailable.' }),
      workspaces: async () => [],
      connectors: async () => [],
      emit: (e) => events.push(e as never),
    });
    const a = await store.createBot({ requestId: 'ip1', name: 'boss', color: 'azure', engine: localEngine, permissionPolicy: 'ask' });
    const id = a.detail.bot.id;
    const r1 = await handlers.get('personal:update')!(null, { botId: id, revision: a.detail.bot.revision, name: 'boss-renamed' });
    assert.equal(r1.ok, true);
    assert.ok(events.some((e) => e.type === 'bot' && e.botId === id), 'bot event pushed after Save');
    const stale = await handlers.get('personal:update')!(null, { botId: id, revision: a.detail.bot.revision, name: 'x' });
    assert.equal(stale.ok, false);
    assert.equal(stale.error?.code, 'revision-conflict', 'stale Save is surfaced, not dropped');
    const cur = (await store.detail(id)).bot.revision;
    const r2 = await handlers.get('personal:update')!(null, { botId: id, revision: cur, engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' } });
    assert.equal(r2.ok, true);
    await new Promise((r) => setTimeout(r, 5));
    const { turn } = await store.beginTurn({ botId: id, text: 'hi', clientRequestId: 'ip-send', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'completed', 'next message executes on the new brain');
    assert.equal(calls.filter((c) => c.op === 'send').length, 1);
    reg.dispose();
  });
});

// ── Provider tool-surface pinning + Eco boundary (Eco/P2 campaign) ─────────
describe('personal runtime — per-bot tool surface and Eco boundary', () => {
  const museProviderBot = { kind: 'provider' as const, providerId: 'muse', modelId: 'muse-x' };

  it('muse provider turns are pinned to the restricted surface — Eco OFF yields an empty MCP map', async () => {
    const { store, runtime, calls } = await runtimeFixture();
    const a = await store.createBot({ requestId: 'sf1', name: 'n', color: 'azure', engine: museProviderBot, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hello there friend', clientRequestId: 'sf-send', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'completed', `turn settled: ${store.turn(turn.id)?.error?.message ?? 'ok'}`);
    const create = calls.find((c) => c.op === 'create')!;
    const signal = create.args[3] as { toolSurface?: { kind: string; mcpServers: Record<string, unknown>; nativeToolset: readonly string[]; policyHash: string } };
    assert.equal(signal?.toolSurface?.kind, 'muse-mcp', 'personal provider turn pins a muse-mcp surface');
    assert.deepEqual(Object.keys(signal.toolSurface!.mcpServers), [], 'Eco OFF => zero MCP servers (no muxcode-eco, no plugin discovery)');
    assert.deepEqual(signal.toolSurface!.nativeToolset, ['web_search'], 'native catalog = bounded web_search only (no shell/PowerShell)');
    assert.match(signal.toolSurface!.policyHash, /^personal-muse-v1:web=1:eco=0$/);
  });

  it('web OFF drops native web_search from the pinned surface', async () => {
    const { store, runtime, calls } = await runtimeFixture({ webEnabled: false });
    const a = await store.createBot({ requestId: 'sf2', name: 'n', color: 'azure', engine: museProviderBot, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hello', clientRequestId: 'sf2-send', source: 'chat' });
    await runtime.run(turn.id);
    const signal = calls.find((c) => c.op === 'create')!.args[3] as { toolSurface?: { nativeToolset: readonly string[]; policyHash: string } };
    assert.deepEqual(signal?.toolSurface?.nativeToolset, [], 'Personal web toggle off => no native web_search either');
    assert.match(signal!.toolSurface!.policyHash, /web=0/);
  });

  it('useEco ON + global gate open binds the Eco MCP server; ON + global closed stays clean', async () => {
    const { store, runtime, calls } = await runtimeFixture({ ecoServersFor: async () => ({ ...FAKE_ECO_SERVERS }) });
    const a = await store.createBot({ requestId: 'sf3', name: 'n', color: 'azure', engine: museProviderBot, permissionPolicy: 'ask' });
    const d = await store.detail(a.detail.bot.id);
    await store.updateBot({ botId: a.detail.bot.id, revision: d.bot.revision, useEco: true });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hello', clientRequestId: 'sf3-send', source: 'chat' });
    await runtime.run(turn.id);
    const signal = calls.find((c) => c.op === 'create')!.args[3] as { toolSurface?: { mcpServers: Record<string, unknown>; policyHash: string } };
    assert.ok('muxcode-eco' in (signal?.toolSurface?.mcpServers ?? {}), 'Eco ON binds the session-scoped server');
    assert.match(signal!.toolSurface!.policyHash, /eco=1/);

    const clean = await runtimeFixture({ ecoServersFor: async () => null });
    const b = await clean.store.createBot({ requestId: 'sf4', name: 'n', color: 'azure', engine: museProviderBot, permissionPolicy: 'ask' });
    const d2 = await clean.store.detail(b.detail.bot.id);
    await clean.store.updateBot({ botId: b.detail.bot.id, revision: d2.bot.revision, useEco: true });
    const t2 = await clean.store.beginTurn({ botId: b.detail.bot.id, text: 'hello', clientRequestId: 'sf4-send', source: 'chat' });
    await clean.runtime.run(t2.turn.id);
    const s2 = clean.calls.find((c) => c.op === 'create')!.args[3] as { toolSurface?: { mcpServers: Record<string, unknown> } };
    assert.deepEqual(Object.keys(s2?.toolSurface?.mcpServers ?? { x: 1 }), [], 'per-bot ON + global OFF => still zero MCP (licensing never bypassed)');
  });

  it('codex provider turns pin an empty codex-dynamic surface — Eco dynamicTools suppressed', async () => {
    const { store, runtime, calls } = await runtimeFixture();
    const a = await store.createBot({ requestId: 'sf5', name: 'n', color: 'azure', engine: { kind: 'provider', providerId: 'codex', modelId: 'gpt-x' }, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hello', clientRequestId: 'sf5-send', source: 'chat' });
    await runtime.run(turn.id);
    const signal = calls.find((c) => c.op === 'create')!.args[3] as { toolSurface?: { kind: string; surface: { tools: unknown[] } } };
    assert.equal(signal?.toolSurface?.kind, 'codex-dynamic');
    assert.equal(signal!.toolSurface!.surface.tools.length, 0);
  });

  it('Eco ON → OFF opens a fresh session — the stale Eco manifest is never reused', async () => {
    const { store, runtime, calls } = await runtimeFixture({ ecoServersFor: async () => ({ ...FAKE_ECO_SERVERS }) });
    const a = await store.createBot({ requestId: 'sf6', name: 'n', color: 'azure', engine: museProviderBot, permissionPolicy: 'ask' });
    const id = a.detail.bot.id;
    let d = await store.detail(id);
    await store.updateBot({ botId: id, revision: d.bot.revision, useEco: true });
    const t1 = await store.beginTurn({ botId: id, text: 'one', clientRequestId: 'sf6-a', source: 'chat' });
    await runtime.run(t1.turn.id);
    const first = calls.find((c) => c.op === 'create')!.args[3] as { toolSurface?: { policyHash: string } };
    assert.match(first!.toolSurface!.policyHash, /eco=1/);
    d = await store.detail(id);
    await store.updateBot({ botId: id, revision: d.bot.revision, useEco: false });
    const t2 = await store.beginTurn({ botId: id, text: 'two', clientRequestId: 'sf6-b', source: 'chat' });
    await runtime.run(t2.turn.id);
    const creates = calls.filter((c) => c.op === 'create');
    assert.equal(creates.length, 2, 'revoked Eco => fresh session, never reuse');
    const second = creates[1]!.args[3] as { toolSurface?: { mcpServers: Record<string, unknown>; policyHash: string } };
    assert.match(second!.toolSurface!.policyHash, /eco=0/);
    assert.deepEqual(Object.keys(second!.toolSurface!.mcpServers), []);
    assert.ok(calls.some((c) => c.op === 'release' && c.args[0] === 's1'), 'stale Eco session released');
    const handle = (await store.detail(id)).bot.session;
    assert.equal(handle?.kind, 'provider');
    assert.match(handle?.kind === 'provider' ? String(handle.surface) : '', /eco=0/, 'persisted handle carries the new surface marker');
  });

  it('a handle with no surface marker never resumes (revocation survives restart)', async () => {
    const { store, runtime, calls } = await runtimeFixture();
    const a = await store.createBot({ requestId: 'sf7', name: 'n', color: 'azure', engine: museProviderBot, permissionPolicy: 'ask' });
    await store.setSessionHandle(a.detail.bot.id, { kind: 'provider', runtimeSessionId: 'rt-legacy-eco', providerId: 'muse', modelId: 'muse-x' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hi', clientRequestId: 'sf7-send', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'completed');
    const resumeArgs = calls.filter((c) => c.op === 'create').map((c) => c.args[2]);
    assert.deepEqual(resumeArgs, [null], 'pre-surface handle is never offered for resume');
  });

  it('resume requires the matching surface, revision, and verified principal scope', async () => {
    const principal = { status: async () => ({ connected: true, account: 'owner@example.com', generation: 7 }), search: async () => ({ provider: 'gmail' as const, account: 'owner@example.com', connectionId: 'host:gmail:7', query: 'x', messages: [], truncated: false }) };
    const { store, runtime, calls } = await runtimeFixture({ mail: principal });
    const a = await store.createBot({ requestId: 'sf8', name: 'n', color: 'azure', engine: museProviderBot, permissionPolicy: 'ask', connectorIds: ['gmail'] });
    const { turn: first } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hello', clientRequestId: 'sf8-first', source: 'chat' });
    await runtime.run(first.id);
    const persisted = (await store.detail(a.detail.bot.id)).bot.session;
    assert.equal(persisted?.kind, 'provider');
    assert.match(persisted?.kind === 'provider' ? persisted.surface ?? '' : '', /^personal-muse-v1:web=1:eco=0:scope=[a-f0-9]{20}$/);
    (runtime as unknown as { sessions: Map<string, unknown> }).sessions.clear();
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hi again', clientRequestId: 'sf8-send', source: 'chat' });
    await runtime.run(turn.id);
    const resumeArg = calls.find((c) => c.op === 'create')!.args[2] as { runtimeSessionId: string } | null;
    assert.equal(resumeArg, null, 'first open was fresh');
    const resumed = calls.filter((c) => c.op === 'create')[1]!.args[2] as { runtimeSessionId: string; accountId?: string } | null;
    assert.equal(resumed?.runtimeSessionId, 'rt-s1', 'matching scoped handle resumes');
    assert.equal(resumed?.accountId, 'acct-1', 'principal account is pinned on resume');
  });

  it('mcp_ approval on an Eco-off session is auto-denied at the boundary, never displayed', async () => {
    const { store, runtime, calls, events } = await runtimeFixture({
      duringSend: (emit, runId) => emit({
        type: 'approval',
        binding: { sessionId: 's1' },
        runId,
        approval: { id: 'ap1', title: 'mcp_muxcode_eco_plugin_list', detail: 'connector discovery', choices: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }] },
      }),
    });
    const a = await store.createBot({ requestId: 'sf9', name: 'n', color: 'azure', engine: museProviderBot, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'hello', clientRequestId: 'sf9-send', source: 'chat' });
    await runtime.run(turn.id);
    const decides = calls.filter((c) => c.op === 'decide');
    assert.equal(decides.length, 1, 'boundary denied once');
    assert.equal(decides[0]!.args[2], 'deny');
    const t = store.turn(turn.id)!;
    assert.equal(t.pendingApproval, null, 'no raw approval card persisted');
    assert.ok(t.toolReceipts.some((r) => /Blocked tool/.test(r.title)), 'denial lands as an activity receipt');
    assert.ok(!events.some((e) => (e as { type?: string }).type === 'approval'), 'no approval event surfaced to the chat');
  });

  it('Eco-on eco_* approval is shown with a human face — no raw mcp_ identifier', async () => {
    const { store, runtime, events } = await runtimeFixture({
      ecoServersFor: async () => ({ ...FAKE_ECO_SERVERS }),
      duringSend: (emit, runId) => emit({
        type: 'approval',
        binding: { sessionId: 's1' },
        runId,
        approval: { id: 'ap2', title: 'mcp_muxcode_eco_eco_read_file', detail: 'mcp_muxcode_eco_eco_read_file — D:\\w\\src\\a.ts', choices: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }] },
      }),
    });
    const a = await store.createBot({ requestId: 'sf10', name: 'n', color: 'azure', engine: museProviderBot, permissionPolicy: 'ask' });
    const id = a.detail.bot.id;
    const d = await store.detail(id);
    await store.updateBot({ botId: id, revision: d.bot.revision, useEco: true });
    const { turn } = await store.beginTurn({ botId: id, text: 'read the file', clientRequestId: 'sf10-send', source: 'chat' });
    await runtime.run(turn.id);
    const approvals = events.filter((e) => (e as { type?: string }).type === 'approval') as { approval: { title: string; detail?: string } }[];
    assert.equal(approvals.length, 1, 'the legitimate approval is surfaced');
    assert.equal(approvals[0]!.approval.title, 'Eco helper · read a file in the workspace', 'raw id replaced with the human face');
    assert.ok(!/mcp_/.test(approvals[0]!.approval.title));
    assert.ok(!/mcp_muxcode_eco_eco_read_file/.test(approvals[0]!.approval.detail ?? ''), 'detail de-prefixed');
    assert.equal(approvals[0]!.approval.detail, 'D:\\w\\src\\a.ts');
  });

  it('non-Eco mcp_ approval is denied even on an Eco-on session', async () => {
    const { store, runtime, calls, events } = await runtimeFixture({
      ecoServersFor: async () => ({ ...FAKE_ECO_SERVERS }),
      duringSend: (emit, runId) => emit({
        type: 'approval',
        binding: { sessionId: 's1' },
        runId,
        approval: { id: 'ap3', title: 'mcp_muxcode_eco_plugin_list', detail: 'discovery', choices: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }] },
      }),
    });
    const a = await store.createBot({ requestId: 'sf11', name: 'n', color: 'azure', engine: museProviderBot, permissionPolicy: 'ask' });
    const d = await store.detail(a.detail.bot.id);
    await store.updateBot({ botId: a.detail.bot.id, revision: d.bot.revision, useEco: true });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'list tools', clientRequestId: 'sf11-send', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(calls.filter((c) => c.op === 'decide').length, 1, 'connector-discovery denied even with Eco on');
    assert.ok(!events.some((e) => (e as { type?: string }).type === 'approval'));
  });
});

// ── Natural-language mail interpretation + direct-grant denial ─────────────
describe('personal capability — grant-off mail asks', () => {
  const mailStub = {
    status: async (_id: string) => ({ connected: true, account: 'owner@example.com' }),
    search: async (_id: string, q: string, _n: number) => ({ provider: 'gmail', query: q, account: 'owner@example.com', messages: [], truncated: false }),
  };

  it('natural-language English mail ask goes to the selected engine without direct mailbox IO', async () => {
    const { store, runtime, calls, events, mailCalls } = await runtimeFixture({ mail: mailStub });
    const a = await store.createBot({ requestId: 'g1', name: 'lol', color: 'azure', engine: { kind: 'provider', providerId: 'muse', modelId: 'muse-x' }, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'can you search my email for a message from google?', clientRequestId: 'g1-send', source: 'chat' });
    await runtime.run(turn.id);
    const t = store.turn(turn.id)!;
    assert.equal(t.status, 'completed');
    assert.deepEqual(mailCalls, [], 'zero mail API calls — grant check precedes status()');
    assert.equal(calls.filter((c) => c.op === 'create').length, 1, 'the selected engine interprets the request');
    assert.equal(calls.filter((c) => c.op === 'send').length, 1, 'the engine receives the mail interpretation protocol');
    assert.deepEqual(calls.filter((c) => c.op === 'decide'), [], 'no approval was ever requested');
    assert.ok(!events.some((e) => (e as { type?: string }).type === 'approval'), 'no approval event surfaced');
    const convo = (await store.snapshot()).conversations.find((c) => c.botId === a.detail.bot.id)!;
    const assistant = convo.messages.filter((m) => m.role === 'assistant').at(-1)!;
    assert.match(calls.find(c => c.op === 'send')!.args[1] as string, /Mail execution protocol/);
    assert.doesNotMatch(assistant.text, /not granted to this MuxBot/i, 'NL interpretation is not a host denial');
  });

  it('natural-language Arabic mail ask goes to the selected engine without direct mailbox IO', async () => {
    const { store, runtime, calls, events, mailCalls } = await runtimeFixture({ mail: mailStub });
    const a = await store.createBot({ requestId: 'g2', name: 'lol', color: 'azure', engine: { kind: 'provider', providerId: 'muse', modelId: 'muse-x' }, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'هل يمكن البحث في بريدي عن رسالة من جوجل؟', clientRequestId: 'g2-send', source: 'chat' });
    await runtime.run(turn.id);
    const t = store.turn(turn.id)!;
    assert.equal(t.status, 'completed');
    assert.deepEqual(mailCalls, [], 'zero mail API calls');
    assert.equal(calls.filter((c) => c.op === 'create').length, 1, 'the selected engine interprets the request');
    assert.equal(calls.filter((c) => c.op === 'send').length, 1, 'the engine receives the mail interpretation protocol');
    assert.deepEqual(calls.filter((c) => c.op === 'decide'), [], 'no raw MCP approval');
    assert.ok(!events.some((e) => (e as { type?: string }).type === 'approval'));
    const convo = (await store.snapshot()).conversations.find((c) => c.botId === a.detail.bot.id)!;
    const assistant = convo.messages.filter((m) => m.role === 'assistant').at(-1)!;
    assert.match(calls.find(c => c.op === 'send')!.args[1] as string, /Mail execution protocol/);
    assert.doesNotMatch(assistant.text, /Gmail غير مفعّل/, 'the fixture echo is not treated as a host denial');
    assert.ok(!/mcp_|plugin_list/.test(assistant.text), 'no raw tool identifiers in the reply');
  });

  it('an explicit direct mail command without a grant falls to ordinary conversation without mailbox calls', async () => {
    const { store, runtime, calls, mailCalls } = await runtimeFixture({ mail: mailStub });
    const a = await store.createBot({ requestId: 'g2-deny', name: 'n', color: 'azure', engine: { kind: 'provider', providerId: 'muse', modelId: 'muse-x' }, permissionPolicy: 'ask' });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'gmail search account=owner@example.com q=invoice', clientRequestId: 'g2-deny-send', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'completed');
    assert.deepEqual(mailCalls, [], 'grant check precedes identity and mailbox access');
    assert.equal(calls.filter(c => c.op === 'send').length, 1, 'rejected capability falls to one ordinary conversation');
    assert.doesNotMatch(calls.find(c => c.op === 'send')!.args[1] as string, /Summarize the host|Mail execution protocol/);
    assert.equal(store.turn(turn.id)?.toolReceipts.length, 0, 'no capability execution receipt');
  });

  it('an explicit direct command uses only the granted connector — host-brokered, receipted', async () => {
    const { store, runtime, calls, mailCalls } = await runtimeFixture({ mail: mailStub });
    const a = await store.createBot({ requestId: 'g3', name: 'lol', color: 'azure', engine: { kind: 'provider', providerId: 'muse', modelId: 'muse-x' }, permissionPolicy: 'ask' });
    const d = await store.detail(a.detail.bot.id);
    await store.updateBot({ botId: a.detail.bot.id, revision: d.bot.revision, connectorIds: ['gmail'] });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'gmail search account=owner@example.com q={from:جوجل from:google} after:2026/10/01', clientRequestId: 'g3-send', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'completed');
    assert.equal(mailCalls.includes('search:gmail'), true, 'granted connector used via the host lane');
    const creates = calls.filter((c) => c.op === 'create');
    if (creates.length === 1) {
      // muse engines summarize through a fresh restricted zero-tool session
      const signal = creates[0]!.args[3] as { toolSurface?: { mcpServers: Record<string, unknown>; nativeToolset: readonly string[] } };
      assert.deepEqual(Object.keys(signal?.toolSurface?.mcpServers ?? { x: 1 }), [], 'summarizer has zero MCP servers');
      assert.deepEqual(signal?.toolSurface?.nativeToolset, [], 'summarizer has zero native tools');
    }
  });
});

// ── Gmail facet extraction → reader boundary (Eco-free by construction) ────
describe('personal capability — gmail facets & count lane', () => {
  const countStub = {
    status: async (_id: string) => ({ connected: true, account: 'owner@example.com' }),
    search: async (_id: string, q: string, _n: number, hints?: unknown) => ({
      provider: 'gmail' as const, query: q, account: 'owner@example.com', messages: [], truncated: false, count: 7, _hints: hints,
    }),
  };

  it('explicit count command preserves Arabic Gmail syntax and reaches the reader', async () => {
    const { store, runtime, calls, mailSearchArgs } = await runtimeFixture({ mail: countStub });
    const a = await store.createBot({ requestId: 'f1', name: 'lol', color: 'azure', engine: localEngine, permissionPolicy: 'ask', connectorIds: ['gmail'] });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'gmail count account=owner@example.com q=from:جوجل newer_than:30d', clientRequestId: 'f1-send', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'completed');
    assert.equal(mailSearchArgs.length, 1);
    assert.equal(mailSearchArgs[0]!.q, 'from:جوجل newer_than:30d', 'explicit query passed without translation');
    const hints = mailSearchArgs[0]!.hints as { from?: string; newerThan?: string; countOnly?: boolean };
    assert.equal(hints.from, undefined, 'sender alias extraction is not implicit');
    assert.equal(hints.newerThan, undefined, 'date intent stays in the explicit query');
    assert.equal(hints.countOnly, true);
    assert.deepEqual(calls.filter((c) => c.op === 'create' || c.op === 'send' || c.op === 'decide'), [], 'capability lane — no provider session, no Eco, no approval');
    const convo = (await store.snapshot()).conversations.find((c) => c.botId === a.detail.bot.id)!;
    const assistant = convo.messages.filter((m) => m.role === 'assistant').at(-1)!;
    assert.match(assistant.text, /العدد:\s*7 رسالة/, 'rendered Arabic count is the reply');
    const receipt = store.turn(turn.id)!.toolReceipts.find((r) => /Gmail/.test(r.title));
    assert.ok(receipt !== undefined, 'mail receipt recorded');
  });

  it('explicit count query keeps sender and date operators exactly', async () => {
    const { store, runtime, mailSearchArgs } = await runtimeFixture({ mail: countStub });
    const a = await store.createBot({ requestId: 'f2', name: 'lol', color: 'azure', engine: localEngine, permissionPolicy: 'ask', connectorIds: ['gmail'] });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'gmail count account=owner@example.com q=from:google after:2026/09/08', clientRequestId: 'f2-send', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'completed');
    const hints = mailSearchArgs[0]?.hints as { from?: string; newerThan?: string; countOnly?: boolean } | undefined;
    assert.equal(mailSearchArgs[0]?.q, 'from:google after:2026/09/08');
    assert.equal(hints?.from, undefined);
    assert.equal(hints?.newerThan, undefined);
    assert.equal(hints?.countOnly, true);
  });

  it('MAIL_FAILED → friendly reply for the user; raw code stays in the receipt', async () => {
    const { PersonalCapabilityError } = await import('./capabilities.js');
    const failStub = {
      status: async (_id: string) => ({ connected: true, account: 'owner@example.com' }),
      search: async () => { throw new PersonalCapabilityError('MAIL_FAILED', 'Gmail search failed (PLUGIN_ARG_PATTERN:q).'); },
    };
    const { store, runtime } = await runtimeFixture({ mail: failStub });
    const a = await store.createBot({ requestId: 'f3', name: 'lol', color: 'azure', engine: localEngine, permissionPolicy: 'ask', connectorIds: ['gmail'] });
    const { turn } = await store.beginTurn({ botId: a.detail.bot.id, text: 'gmail search account=owner@example.com q=from:google', clientRequestId: 'f3-send', source: 'chat' });
    await runtime.run(turn.id);
    assert.equal(store.turn(turn.id)?.status, 'failed', 'a failed capability cannot settle as completed');
    const convo = (await store.snapshot()).conversations.find((c) => c.botId === a.detail.bot.id)!;
    const assistant = convo.messages.filter((m) => m.role === 'assistant').at(-1)!;
    assert.doesNotMatch(assistant.text, /PLUGIN_ARG_PATTERN|MAIL_FAILED/, 'no internal codes in the reply');
    assert.match(assistant.text, /Gmail/, 'friendly message names Gmail');
    const receipt = store.turn(turn.id)!.toolReceipts.find((r) => /MAIL_FAILED/.test(r.title));
    assert.ok(receipt !== undefined, 'internal code retained in Activity');
    assert.match(receipt!.output ?? '', /PLUGIN_ARG_PATTERN/, 'receipt keeps the diagnostic detail');
  });
});

// ── Conversation-context continuity: follow-ups + bounded session recap ────
describe('personal continuity — referential follow-ups', () => {
  const okMail = {
    status: async (_id: string) => ({ connected: true, account: 'owner@example.com' }),
    search: async (_id: string, q: string, _n: number, hints?: unknown) => ({
      provider: 'gmail' as const, query: q, account: 'owner@example.com',
      messages: [{ id: 'm1', subject: 'Hi', from: 'a@b.c', date: 'x', snippet: 's' }],
      truncated: false, _hints: hints,
    }),
  };
  const museEngine = { kind: 'provider' as const, providerId: 'muse', modelId: 'muse-x' };
  const codexEngine = { kind: 'provider' as const, providerId: 'codex', modelId: 'gpt-x' };

  it('ambiguous Arabic follow-up after a failed direct command returns to the selected engine', async () => {
    const { PersonalCapabilityError } = await import('./capabilities.js');
    let n = 0;
    const flaky = {
      status: async (_id: string) => ({ connected: true, account: 'owner@example.com' }),
      search: async (_id: string, _q: string, _n: number) => {
        n++;
        if (n === 1) throw new PersonalCapabilityError('MAIL_FAILED', 'Gmail search failed (PLUGIN_ARG_PATTERN:q).');
        return { provider: 'gmail' as const, query: 'compiled', account: 'x', messages: [], truncated: false, count: 4 };
      },
    };
    const { store, runtime, calls, mailCalls } = await runtimeFixture({ mail: flaky });
    const a = await store.createBot({ requestId: 'cu1', name: 'lol', color: 'azure', engine: museEngine, permissionPolicy: 'ask', connectorIds: ['gmail'] });
    const t1 = await store.beginTurn({ botId: a.detail.bot.id, text: 'gmail count account=owner@example.com q=from:جوجل newer_than:30d', clientRequestId: 'cu1-a', source: 'chat' });
    await runtime.run(t1.turn.id);
    assert.equal(store.turn(t1.turn.id)?.status, 'failed', 'first attempt failure remains failed');
    assert.equal(n, 1, 'first search ran and failed');

    const t2 = await store.beginTurn({ botId: a.detail.bot.id, text: 'ابحث الآن', clientRequestId: 'cu1-b', source: 'chat' });
    await runtime.run(t2.turn.id);
    assert.equal(store.turn(t2.turn.id)?.status, 'completed');
    assert.equal(n, 1, 'ambiguous follow-up did not replay a failed mailbox action');
    assert.deepEqual(mailCalls.filter((c) => c === 'search:gmail').length, 1, 'only the explicit first command searched');
    assert.equal(calls.filter((x) => x.op === 'send').length, 1, 'ambiguous follow-up went to the configured assistant');
    const convo = (await store.snapshot()).conversations.find((c) => c.botId === a.detail.bot.id)!;
    const reply = convo.messages.filter((m) => m.role === 'assistant').at(-1)!;
    const followupSend = calls.filter((x) => x.op === 'send').at(-1);
    assert.match(followupSend?.args[1] as string, /ابحث الآن/, 'ambiguous follow-up is interpreted by the selected assistant');
    assert.doesNotMatch(reply.text, /count[^0-9]*4/, 'fixture echo is not treated as executed mailbox evidence');
  });

  it('English "try again" after a successful direct command goes to the selected engine', async () => {
    const { store, runtime, calls, mailCalls } = await runtimeFixture({ mail: okMail });
    const a = await store.createBot({ requestId: 'cu2', name: 'lol', color: 'azure', engine: museEngine, permissionPolicy: 'ask', connectorIds: ['gmail'] });
    const t1 = await store.beginTurn({ botId: a.detail.bot.id, text: 'gmail search account=owner@example.com q=from:google', clientRequestId: 'cu2-a', source: 'chat' });
    await runtime.run(t1.turn.id);
    const t2 = await store.beginTurn({ botId: a.detail.bot.id, text: 'try again', clientRequestId: 'cu2-b', source: 'chat' });
    await runtime.run(t2.turn.id);
    assert.equal(store.turn(t2.turn.id)?.status, 'completed');
    assert.equal(mailCalls.filter((c) => c === 'search:gmail').length, 1, 'ambiguous phrase did not replay a mailbox action');
    assert.equal(calls.filter((c) => c.op === 'send').length, 2, 'direct result summarization and follow-up both go through the configured assistant');
  });

  it('"ابحث الآن" with NO capability history goes to the engine — nothing invented', async () => {
    const { store, runtime, calls, mailCalls } = await runtimeFixture({ mail: okMail });
    const a = await store.createBot({ requestId: 'cu3', name: 'lol', color: 'azure', engine: codexEngine, permissionPolicy: 'ask', connectorIds: ['gmail'] });
    const t = await store.beginTurn({ botId: a.detail.bot.id, text: 'ابحث الآن', clientRequestId: 'cu3-a', source: 'chat' });
    await runtime.run(t.turn.id);
    assert.equal(store.turn(t.turn.id)?.status, 'completed');
    assert.equal(mailCalls.includes('search:gmail'), false, 'no mailbox search with nothing to continue');
    assert.equal(calls.filter((c) => c.op === 'send').length, 1, 'fell through to the provider engine');
  });

  it('per-bot isolation: a follow-up in bot B never continues bot A’s capability', async () => {
    const { store, runtime, calls, mailCalls } = await runtimeFixture({ mail: okMail });
    const a = await store.createBot({ requestId: 'cu4a', name: 'a', color: 'azure', engine: localEngine, permissionPolicy: 'ask', connectorIds: ['gmail'] });
    const b = await store.createBot({ requestId: 'cu4b', name: 'b', color: 'mint', engine: codexEngine, permissionPolicy: 'ask' });
    const t1 = await store.beginTurn({ botId: a.detail.bot.id, text: 'gmail search account=owner@example.com q=from:google', clientRequestId: 'cu4-a', source: 'chat' });
    await runtime.run(t1.turn.id);
    assert.equal(mailCalls.filter((c) => c === 'search:gmail').length, 1);
    const t2 = await store.beginTurn({ botId: b.detail.bot.id, text: 'try again', clientRequestId: 'cu4-b', source: 'chat' });
    await runtime.run(t2.turn.id);
    assert.equal(mailCalls.filter((c) => c === 'search:gmail').length, 1, 'bot B follow-up did not touch bot A’s mail lane');
    assert.equal(calls.filter((c) => c.op === 'send').length, 1, 'bot B went to its own engine');
  });

  it('a follow-up after a non-followable intent (remember) does NOT replay it', async () => {
    const { store, runtime, calls } = await runtimeFixture();
    const a = await store.createBot({ requestId: 'cu5', name: 'n', color: 'azure', engine: codexEngine, permissionPolicy: 'ask' });
    const t1 = await store.beginTurn({ botId: a.detail.bot.id, text: 'remember this: deploy key rotated', clientRequestId: 'cu5-a', source: 'chat' });
    await runtime.run(t1.turn.id);
    const sends0 = calls.filter((c) => c.op === 'send').length;
    const t2 = await store.beginTurn({ botId: a.detail.bot.id, text: 'again please', clientRequestId: 'cu5-b', source: 'chat' });
    await runtime.run(t2.turn.id);
    assert.equal(calls.filter((c) => c.op === 'send').length, sends0 + 1, 'fell to the engine — memory lane not replayed');
  });

  it('natural-language ask and ambiguous follow-up do not bypass a missing Gmail grant', async () => {
    const { store, runtime, calls, mailCalls } = await runtimeFixture({ mail: okMail });
    const a = await store.createBot({ requestId: 'cu6', name: 'lol', color: 'azure', engine: codexEngine, permissionPolicy: 'ask' });
    const t1 = await store.beginTurn({ botId: a.detail.bot.id, text: 'search my gmail for messages from google', clientRequestId: 'cu6-a', source: 'chat' });
    await runtime.run(t1.turn.id);
    const t2 = await store.beginTurn({ botId: a.detail.bot.id, text: 'try again', clientRequestId: 'cu6-b', source: 'chat' });
    await runtime.run(t2.turn.id);
    assert.deepEqual(mailCalls, [], 'Gmail OFF — zero connector calls on both turns');
    assert.equal(calls.filter((c) => c.op === 'send').length, 2, 'natural language and ambiguous follow-up go to the selected engine');
    const convo = (await store.snapshot()).conversations.find((c) => c.botId === a.detail.bot.id)!;
    const reply = convo.messages.filter((m) => m.role === 'assistant').at(-1)!;
    assert.doesNotMatch(reply.text, /not granted|غير مفعّل/, 'the host does not invent a denial without a validated proposal');
  });
});

describe('personal continuity — bounded session recap', () => {
  const okMail = {
    status: async (_id: string) => ({ connected: true, account: 'owner@example.com' }),
    search: async (_id: string, q: string, _n: number) => ({
      provider: 'gmail' as const, query: q, account: 'owner@example.com',
      messages: [{ id: 'm1', subject: 'Invoice', from: 'a@b.c', date: 'x', snippet: 's' }],
      truncated: false,
    }),
  };
  const codexEngine = { kind: 'provider' as const, providerId: 'codex', modelId: 'gpt-x' };
  const recapSends = (calls: { op: string; args: unknown[] }[]) =>
    calls.filter((c) => c.op === 'send' && !(c.args[1] as string).startsWith('Summarize the host capability result'));

  it('natural-language mail asks go to the selected engine without direct host dispatch', async () => {
    const { store, runtime, calls, mailCalls } = await runtimeFixture({ mail: okMail });
    const a = await store.createBot({ requestId: 'cr1', name: 'lol', color: 'azure', engine: codexEngine, permissionPolicy: 'ask', connectorIds: ['gmail'] });
    const t1 = await store.beginTurn({ botId: a.detail.bot.id, text: 'search my gmail for invoices', clientRequestId: 'cr1-a', source: 'chat' });
    await runtime.run(t1.turn.id);
    const t2 = await store.beginTurn({ botId: a.detail.bot.id, text: 'what did that find?', clientRequestId: 'cr1-b', source: 'chat' });
    await runtime.run(t2.turn.id);
    const sends = recapSends(calls);
    assert.equal(sends.length, 2, 'both natural-language turns go to the selected engine');
    assert.match(sends[0]!.args[1] as string, /search my gmail for invoices/);
    assert.match(sends[0]!.args[1] as string, /Mail execution protocol/);
    assert.match(sends[1]!.args[1] as string, /what did that find\?$/);
    assert.doesNotMatch(sends[1]!.args[1] as string, /Earlier in this conversation/, 'same-session history is already known to the engine');
    assert.equal(mailCalls.some((c) => /^(search|read|count):/.test(c)), false, 'natural-language proposal fixture made no mailbox operation');
  });

  it('a live session is not re-fed history it already saw', async () => {
    const { store, runtime, calls } = await runtimeFixture();
    const a = await store.createBot({ requestId: 'cr2', name: 'n', color: 'azure', engine: codexEngine, permissionPolicy: 'ask' });
    for (const [i, text] of ['hello one', 'hello two', 'hello three'].entries()) {
      const t = await store.beginTurn({ botId: a.detail.bot.id, text, clientRequestId: `cr2-${i}`, source: 'chat' });
      await runtime.run(t.turn.id);
    }
    const sends = recapSends(calls);
    assert.equal(sends.length, 3);
    assert.doesNotMatch(sends[0]!.args[1] as string, /Earlier in this conversation/, 'first turn has nothing to recap');
    assert.doesNotMatch(sends[1]!.args[1] as string, /Earlier in this conversation/, 'same-session history is not repeated');
    assert.match(sends[1]!.args[1] as string, /hello two$/);
    assert.doesNotMatch(sends[2]!.args[1] as string, /Earlier in this conversation/, 'same-session history is not repeated again');
    assert.match(sends[2]!.args[1] as string, /hello three$/);
  });

  it('stale-session self-heal + restart: the recreated session gets the missed history', async () => {
    const { store, runtime, calls } = await runtimeFixture({ resumeFails: true });
    const a = await store.createBot({ requestId: 'cr3', name: 'n', color: 'azure', engine: codexEngine, permissionPolicy: 'ask' });
    const t1 = await store.beginTurn({ botId: a.detail.bot.id, text: 'earlier question alpha', clientRequestId: 'cr3-a', source: 'chat' });
    await runtime.run(t1.turn.id);
    assert.equal(store.turn(t1.turn.id)?.status, 'completed');
    // Simulate restart + dead provider session: drop in-memory sessions and
    // point the persisted handle at a session the provider no longer has.
    (runtime as unknown as { sessions: Map<string, unknown> }).sessions.clear();
    await store.setSessionHandle(a.detail.bot.id, { kind: 'provider', runtimeSessionId: 'rt-dead', providerId: 'codex', modelId: 'gpt-x', surface: 'personal-codex-v1:eco=0' });
    const t2 = await store.beginTurn({ botId: a.detail.bot.id, text: 'did you see it?', clientRequestId: 'cr3-b', source: 'chat' });
    await runtime.run(t2.turn.id);
    assert.equal(store.turn(t2.turn.id)?.status, 'completed');
    assert.deepEqual(calls.filter((c) => c.op === 'create').map((c) => c.args[2]), [null, null], 'Codex Personal always creates a fresh thread after restart');
    const bound = recapSends(calls);
    const last = bound.at(-1)!.args[1] as string;
    assert.match(last, /Earlier in this conversation/);
    assert.match(last, /earlier question alpha/, 'healed session received the persisted history');
  });

  it('recap is bounded: long pre-session history injects at most the last 6 messages', async () => {
    const { store, runtime, calls } = await runtimeFixture({ mail: okMail });
    const a = await store.createBot({ requestId: 'cr4', name: 'lol', color: 'azure', engine: localEngine, permissionPolicy: 'ask', connectorIds: ['gmail'] });
    for (let i = 0; i < 8; i++) {
      const t = await store.beginTurn({ botId: a.detail.bot.id, text: `gmail search account=owner@example.com q=thing-${i}`, clientRequestId: `cr4-s${i}`, source: 'chat' });
      await runtime.run(t.turn.id);
    }
    const current = await store.detail(a.detail.bot.id);
    await store.updateBot({ botId: a.detail.bot.id, revision: current.bot.revision, engine: codexEngine });
    const t = await store.beginTurn({ botId: a.detail.bot.id, text: 'summarise this chat for me', clientRequestId: 'cr4-end', source: 'chat' });
    await runtime.run(t.turn.id);
    const bound = recapSends(calls);
    const text = bound.at(-1)!.args[1] as string;
    assert.match(text, /Earlier in this conversation/);
    const lines = text.split('\n').filter((l) => /^(User|Assistant): /.test(l));
    assert.ok(lines.length <= 6, `bounded — ${lines.length} recap lines (max 6)`);
    assert.doesNotMatch(text, /thing-0\b/, 'oldest history dropped');
    assert.match(text, /thing-7/, 'most recent history kept');
  });
});

