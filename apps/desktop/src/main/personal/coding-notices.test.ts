import {RunIdentityStore} from '../../../../../packages/run-identity/src/index.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import type { ProviderConnection, ProviderDescriptor } from '@muse-code-desktop/shared-contracts';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import { CodingPersonalNotices } from './coding-notices.js';
import { ProviderCoordinator, type ProviderAdapter, type AdapterTurn } from '../providers/core.js';

const caps = { state: 'supported' as const };
const descriptor: ProviderDescriptor = { id: 'codex', name: 'Test provider', runtime: 'test', capabilities: {
  resume: caps, modelChange: caps, cancellation: caps, approvals: caps, usage: caps, images: caps, files: caps, commands: caps,
} };

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'coding-notices-'));
  const personal = new PersonalStore(new JsonStore<{ version: 1; data: PersonalData }>(join(dir, 'personal.json'), { version: 1, data: structuredClone(PERSONAL_BLANK) }));
  const connection: ProviderConnection = { providerId: 'codex', connectionId: 'conn', generation: 1, runtimeId: 'runtime', state: 'connected' };
  let turnSink: AdapterTurn | null = null;
  let finishTurn: ((value: { text: string; stopped: boolean }) => void) | null = null;
  let rawApproval = '';
  const adapter: ProviderAdapter = {
    descriptor, connection: () => connection, inspect: async () => connection, connect: async () => connection,
    disconnect: async () => undefined, models: async () => [],
    create: async () => ({ id: 'runtime-session', modelId: 'model' }),
    send: async (_session, _input, sink) => {
      turnSink = sink;
      sink.approval('raw-approval', 'Approve action', 'Sensitive details stay private', [{ id: 'yes', label: 'Yes' }]);
      return await new Promise(resolve => { finishTurn = resolve; });
    },
    decide: async (_session, approvalId) => { rawApproval = approvalId; turnSink?.resolved(approvalId); },
    cancel: async () => { finishTurn?.({ text: 'stopped result must not be forwarded', stopped: true }); },
    subscribe: () => () => undefined, dispose: async () => undefined,
  };
  const providers = new ProviderCoordinator(new RunIdentityStore(join(dir, 'run-identity'))); providers.register(adapter);
  let observer: ((context: { conversationId: string; projectId: string; sessionId: string; runId: string }) => void) | null = null;
  let routeIsLive = true;
  let beforePendingResolve: ((approvalId: string) => Promise<void>) | null = null;
  const source = async (conversationId: string, sessionId?: string) => {
    if (!routeIsLive || conversationId !== 'conversation1' || (sessionId && sessionId !== activeSession)) return null;
    return { conversationId, projectId: 'project1', title: 'Build feature', projectName: 'Demo' };
  };
  let activeSession = '';
  const conversations = {
    setNoticeObserver: (fn: typeof observer) => { observer = fn; },
    noticeSource: source,
    pendingNotice: async (_conversationId: string, _runId: string, approvalId: string) => {
      await beforePendingResolve?.(approvalId);
      return providers.hasPendingApproval(activeSession, runId, approvalId);
    },
  };
  const emitted: unknown[] = [];
  const service = new CodingPersonalNotices({ personal, providers, conversations: conversations as never, emit: event => emitted.push(event) });
  const runId = 'run001';
  return {
    dir, personal, providers, service, emitted,
    async setupRoute() {
      await personal.createBot({ requestId: 'create01', name: 'Inbox', color: 'mint', engine: { kind: 'local' }, permissionPolicy: 'ask' });
      service.start();
      const view = await service.codingRouteView({ conversationId: 'conversation1' });
      const botId = view.recipients[0]!.botId;
      await service.codingRoute({ conversationId: 'conversation1', botId });
      const binding = await providers.create('codex', 'C:/project'); activeSession = binding.sessionId;
      return { botId, binding };
    },
    async send(binding: { sessionId: string }) {
      const task = providers.send(binding.sessionId, { text: 'do work' }, runId, undefined, () => observer?.({ conversationId: 'conversation1', projectId: 'project1', sessionId: binding.sessionId, runId }));
      for (let i = 0; i < 100 && !turnSink; i++) await new Promise(r => setTimeout(r, 2));
      assert.ok(turnSink, 'fake provider entered a canonical accepted run');
      return task;
    },
    complete: () => finishTurn?.({ text: 'Work completed successfully.', stopped: false }),
    get rawApproval() { return rawApproval; },
    revokeSource: () => { routeIsLive = false; },
    onPendingCheck: (fn: ((approvalId: string) => Promise<void>) | null) => { beforePendingResolve = fn; },
    close: async () => { service.dispose(); await providers.dispose(); rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 20 }); },
  };
}

async function until<T>(read: () => Promise<T | null>, message: string): Promise<T> {
  for (let i = 0; i < 100; i++) { const value = await read(); if (value !== null) return value; await new Promise(r => setTimeout(r, 5)); }
  assert.fail(message);
}

describe('Coding Personal notices', () => {
  it('routes canonical approval and completion events as durable notices without exposing approval details', async () => {
    const f = fixture();
    try {
      const { botId, binding } = await f.setupRoute();
      const run = f.send(binding);
      const approval = await until(async () => (await f.personal.detail(botId)).messages.find(m => m.notice?.kind === 'coding-approval') ?? null, 'approval notice was not committed');
      assert.equal(approval.text, 'This Coding conversation is waiting for approval. Open Coding to review the request.');
      assert.equal(approval.text.includes('Sensitive details'), false);
      assert.deepEqual(await f.service.codingNoticeOpen({ botId, messageId: approval.id }), { conversationId: 'conversation1', projectId: 'project1', status: 'pending' });
      const notice = approval.notice!;
      assert.equal(notice.kind, 'coding-approval');
      if (notice.kind !== 'coding-approval') assert.fail('expected approval notice');
      await f.providers.decide(binding.sessionId, notice.approvalId, 'yes');
      assert.equal(f.rawApproval, 'raw-approval');
      await until(async () => (await f.personal.detail(botId)).messages.find(m => m.id === approval.id && m.notice?.kind === 'coding-approval' && m.notice.status === 'resolved') ?? null, 'approval resolution was not durably reflected');
      f.complete();
      await run;
      const completed = await until(async () => (await f.personal.detail(botId)).messages.find(m => m.notice?.kind === 'coding-completed') ?? null, 'completion notice was not committed');
      assert.equal(completed.notice?.kind === 'coding-completed' ? completed.notice.summary : '', 'Work completed successfully.');
      assert.equal(completed.text.includes('run001'), false);
      assert.equal((await f.personal.detail(botId)).messages.filter(m => m.notice?.kind === 'coding-completed').length, 1);
      assert.deepEqual(await f.service.codingNoticeOpen({ botId, messageId: completed.id }), { conversationId: 'conversation1', projectId: 'project1', status: 'completed' });
      const foreign = await f.personal.createBot({ requestId: 'create02', name: 'Other', color: 'mint', engine: { kind: 'local' }, permissionPolicy: 'ask' });
      await assert.rejects(f.service.codingNoticeOpen({ botId: foreign.detail.bot.id, messageId: completed.id }));
      await f.service.codingRoute({ conversationId: 'conversation1', botId: null });
      await assert.rejects(f.service.codingNoticeOpen({ botId, messageId: completed.id }), 'route revocation closes old deep links');
      await f.personal.deleteBot({ botId });
      const cleaned = await f.personal.committedSnapshot();
      assert.equal(cleaned.codingRoutes.some(r => r.botId === botId), false);
      assert.equal(Object.values(cleaned.codingNoticeReceipts).some(r => r.botId === botId), false);
    } finally { await f.close(); }
  });

  it('does not append stale approvals after source loss', async () => {
    const f = fixture();
    try {
      const { botId, binding } = await f.setupRoute();
      let entered!: () => void, release!: () => void;
      const checked = new Promise<void>(resolve => { entered = resolve; });
      const held = new Promise<void>(resolve => { release = resolve; });
      f.onPendingCheck(async () => { entered(); await held; });
      const send = f.send(binding);
      try {
        await checked; // A real canonical approval reached its asynchronous commit check.
        f.revokeSource();
        await f.providers.cancel(binding.sessionId);
      } finally { release(); }
      await send;
      assert.equal((await f.personal.detail(botId)).messages.filter(m => m.notice?.kind === 'coding-approval').length, 0);
      const original = await f.personal.detail(botId);
      assert.equal(original.messages.length, 0);
    } finally { await f.close(); }
  });

  it('rechecks the route grant after an awaited canonical approval-state lookup', async () => {
    const f = fixture();
    try {
      const { botId, binding } = await f.setupRoute();
      const run = f.send(binding);
      const approval = await until(async () => (await f.personal.detail(botId)).messages.find(m => m.notice?.kind === 'coding-approval') ?? null, 'approval notice was not committed');
      f.onPendingCheck(async () => { await f.service.codingRoute({ conversationId: 'conversation1', botId: null }); });
      await assert.rejects(f.service.codingNoticeOpen({ botId, messageId: approval.id }), 'route revocation during canonical lookup must win');
      f.onPendingCheck(null);
      await f.providers.cancel(binding.sessionId);
      await run;
    } finally { await f.close(); }
  });

  it('does not persist a stale pending notice when the canonical approval resolves before its commit check', async () => {
    const f = fixture();
    try {
      const { botId, binding } = await f.setupRoute();
      let observed!: () => void;
      const checked = new Promise<void>(resolve => { observed = resolve; });
      f.onPendingCheck(async approvalId => {
        f.onPendingCheck(null);
        // The commit validator provides the opaque canonical approval ID.
        // Resolving it in this await window makes the subsequent hasPending
        // check fail and must prevent creating a stale inbox card.
        await f.providers.decide(binding.sessionId, approvalId, 'yes');
        observed();
      });
      const run = f.send(binding);
      await checked;
      f.complete();
      await run;
      await until(async () => (await f.personal.detail(botId)).messages.find(m => m.notice?.kind === 'coding-completed') ?? null, 'completion notice was not committed');
      const messages = (await f.personal.detail(botId)).messages;
      assert.equal(messages.some(m => m.notice?.kind === 'coding-approval'), false);
      assert.equal(messages.filter(m => m.notice?.kind === 'coding-completed').length, 1);
    } finally { await f.close(); }
  });
});
