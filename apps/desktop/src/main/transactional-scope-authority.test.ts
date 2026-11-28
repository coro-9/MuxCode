import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// When copied into apps/desktop/src/main, imports are relative to the real source modules.
import { AttachmentStore } from './attachments.js';
import { AttachmentScopes } from './attachment-ownership.js';
import { TrustedConversationAuthority } from './trusted-conversation-authority.js';

// Candidate product tests; place/adapt under apps/desktop/src/main when integrating.
// These were drafted only and were NOT executed.
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

function scopeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'mux-scope-tx-'));
  const store = new AttachmentStore();
  store.init(join(dir, 'attachments'));
  const staged = store.stageText('a', 'A_STAGED_CANARY', 'draft.txt');
  const frame = {};
  const sender = { id: 31, mainFrame: frame, isDestroyed: () => false };
  const event = { sender, senderFrame: frame };
  const registry: any = {
    projects: [{ id: 'p', archivedAt: null }],
    conversations: [
      { id: 'a', projectId: 'p', attachments: [] },
      { id: 'b', projectId: 'p', attachments: [] },
    ],
  };
  let owner = 'a';
  let epoch: object = {};
  let registryCalls = 0;
  let delayFirst: ReturnType<typeof deferred<any>> | undefined;
  const read = () => {
    registryCalls++;
    if (registryCalls === 1 && delayFirst) return delayFirst.promise;
    return Promise.resolve(registry);
  };
  let revokes = 0;
  const scopes = new AttachmentScopes(
    read,
    (e: any) => e.sender === sender && e.senderFrame === frame,
    () => { revokes++; },
    (_e: any, kind: string, id: unknown, project: unknown) => {
      if (kind === 'conversation') {
        if (id !== owner) throw Error('CONVERSATION_NOT_AUTHORIZED');
      } else if (kind === 'draft') {
        if (owner !== 'draft' || (project ?? null) !== 'p') throw Error('NATIVE_DRAFT_SELECTION_REQUIRED');
      }
      return epoch;
    },
  );
  return {
    dir, store, staged, frame, sender, event, registry, scopes,
    setOwner(value: string) { owner = value; epoch = {}; },
    get revokes() { return revokes; },
    get registryCalls() { return registryCalls; },
    delayFirst(value: ReturnType<typeof deferred<any>>) { delayFirst = value; },
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

test('invalid scope opens preserve the committed A token, staged IDs, and watcher state', async () => {
  const f = scopeFixture();
  try {
    // Extra renderer counter remains compatibility input only; MAIN allocates a small version.
    const a = await f.scopes.open(f.event, 'conversation', 'a', 'p', Number.MAX_SAFE_INTEGER);
    assert.ok(a);
    assert.notEqual(a!.generation, Number.MAX_SAFE_INTEGER);
    const captured = await f.scopes.capture(f.event, a!.token, 'a');
    f.scopes.staged(captured.context, f.staged.id);
    const beforeRevokes = f.revokes;
    const beforeGeneration = a!.generation;

    await assert.rejects(f.scopes.open(f.event, 'unknown-kind', 'a', 'p', Number.MAX_SAFE_INTEGER), /ATTACH_SCOPE/);
    assert.equal(f.scopes.visibleOwner(f.sender.id), 'a');
    assert.deepEqual(f.scopes.stagedIds(), new Set([f.staged.id]));
    assert.equal(f.revokes, beforeRevokes);
    const stillA = await f.scopes.authorize(f.event, a!.token, f.staged.id, f.store, 'a');
    assert.equal(await f.store.modelText(f.staged.id), 'A_STAGED_CANARY');
    f.scopes.current(stillA.context);

    // Resource validation after registry I/O must also be non-destructive.
    f.registry.conversations = f.registry.conversations.filter((c: any) => c.id !== 'a');
    await assert.rejects(f.scopes.open(f.event, 'conversation', 'a', 'p', Number.MAX_SAFE_INTEGER), /ATTACH_OWNER/);
    f.registry.conversations.push({ id: 'a', projectId: 'p', attachments: [] });
    assert.equal(f.scopes.visibleOwner(f.sender.id), 'a');
    assert.deepEqual(f.scopes.stagedIds(), new Set([f.staged.id]));
    assert.equal(f.revokes, beforeRevokes);
    const recovered = await f.scopes.open(f.event, 'conversation', 'a', 'p', 1);
    assert.ok(recovered);
    assert.ok(recovered!.generation <= beforeGeneration + 1);
    const after = await f.scopes.authorize(f.event, recovered!.token, f.staged.id, f.store, 'a');
    assert.equal(after.descriptor.id, f.staged.id);
  } finally { f.cleanup(); }
});

test('later A-B-A scope commit fences an older delayed A open without changing the new A scope', async () => {
  const f = scopeFixture();
  try {
    const firstLoad = deferred<any>();
    f.delayFirst(firstLoad);
    const staleA = f.scopes.open(f.event, 'conversation', 'a', 'p', 1);
    assert.equal(f.registryCalls, 1);

    f.setOwner('b');
    const b = await f.scopes.open(f.event, 'conversation', 'b', 'p', Number.MAX_SAFE_INTEGER);
    assert.equal(b!.ownerId, 'b');
    f.setOwner('a');
    const newestA = await f.scopes.open(f.event, 'conversation', 'a', 'p', 1);
    assert.equal(newestA!.ownerId, 'a');
    assert.notEqual(newestA!.token, b!.token);

    firstLoad.resolve(f.registry);
    await assert.rejects(staleA, /ATTACH_SCOPE_STALE/);
    assert.equal(f.scopes.visibleOwner(f.sender.id), 'a');
    const current = await f.scopes.capture(f.event, newestA!.token, 'a');
    f.scopes.current(current.context);
    await assert.rejects(f.scopes.capture(f.event, b!.token, 'b'), /ATTACH_OWNER/);
  } finally { f.cleanup(); }
});

test('A remains usable during CHOICE_PENDING; Cancel and flush failure preserve its exact selection', async () => {
  const sender: any = { id: 41, isDestroyed: () => false };
  const frame = {};
  sender.mainFrame = frame;
  const event = { sender, senderFrame: frame };
  const registry: any = {
    projects: [{ id: 'p', label: 'Project', archivedAt: null }],
    conversations: [
      { id: 'a', projectId: 'p', title: 'A', messages: [], attachments: [] },
      { id: 'b', projectId: 'p', title: 'B', messages: [], attachments: [] },
    ],
  };
  type Choice = { entered: ReturnType<typeof deferred<void>>; answer: ReturnType<typeof deferred<string | null>> };
  const choices: Choice[] = [];
  let nextFlushError = false;
  let flushes = 0;
  let resumes = 0;
  const native = {
    choose: async () => { const c = choices.shift()!; c.entered.resolve(); return c.answer.promise; },
    chooseMany: async () => null,
    confirm: async () => false,
    flush: async () => { flushes++; if (nextFlushError) { nextFlushError = false; throw Error('FLUSH_FAILED'); } },
    resume: () => { resumes++; },
  };
  const authority = new TrustedConversationAuthority(async () => registry, native as any,
    (e: any) => e.sender === sender && e.senderFrame === sender.mainFrame);
  const beginChoice = () => { const c = { entered: deferred<void>(), answer: deferred<string | null>() }; choices.push(c); return c; };

  const initial = beginChoice();
  const initialPick = authority.pick(event);
  await initial.entered.promise;
  initial.answer.resolve('chat:a');
  await initialPick;
  const selectedA = authority.current(event);
  let revokes = 0;
  authority.onRevoke(() => { revokes++; });
  const baselineRevokes = revokes;

  const cancelled = beginChoice();
  const cancelPick = authority.pick(event);
  await cancelled.entered.promise;
  assert.strictEqual(authority.current(event), selectedA);
  const finishAWrite = authority.operation(); // admitted while the native choice is merely open
  finishAWrite();
  cancelled.answer.resolve(null);
  assert.equal(await cancelPick, null);
  assert.strictEqual(authority.current(event), selectedA);
  assert.equal(revokes, baselineRevokes);

  const priorDisclosure=authority.disclosureGuard();
  const failed = beginChoice();
  nextFlushError = true;
  const failedPick = authority.pick(event);
  await failed.entered.promise;
  assert.strictEqual(authority.current(event), selectedA);
  failed.answer.resolve('chat:b');
  await assert.rejects(failedPick, /FLUSH_FAILED/);
  assert.strictEqual(authority.current(event), selectedA);
  assert.equal(revokes, baselineRevokes+1,'a trusted choice revokes disclosure even when draft flushing fails');
  assert.throws(priorDisclosure,/REVOKED/);
  const finishRecoveredWrite=authority.operation();finishRecoveredWrite();
  assert.ok(flushes >= 2);
  assert.ok(resumes >= 3);
});

test('selected B enters a bounded commit barrier only after the native choice; admitted A write drains before commit', async () => {
  const sender: any = { id: 51, isDestroyed: () => false };
  const frame = {};
  sender.mainFrame = frame;
  const event = { sender, senderFrame: frame };
  const registry: any = { projects: [{ id: 'p', label: 'P' }], conversations: [
    { id: 'a', projectId: 'p', title: 'A', messages: [], attachments: [] },
    { id: 'b', projectId: 'p', title: 'B', messages: [], attachments: [] },
  ] };
  const choices: Array<{ entered: ReturnType<typeof deferred<void>>; answer: ReturnType<typeof deferred<string | null>> }> = [];
  const flushEntered = deferred<void>();
  const flushGate = deferred<void>();
  let holdFlush = false;
  const native = {
    choose: async () => { const c = choices.shift()!; c.entered.resolve(); return c.answer.promise; },
    chooseMany: async () => null, confirm: async () => false,
    flush: async () => { if (holdFlush) { flushEntered.resolve(); await flushGate.promise; } }, resume: () => {},
  };
  const authority = new TrustedConversationAuthority(async () => registry, native as any,
    (e: any) => e.sender === sender && e.senderFrame === sender.mainFrame);
  const queue = () => { const c = { entered: deferred<void>(), answer: deferred<string | null>() }; choices.push(c); return c; };
  const first = queue(), firstPick = authority.pick(event); await first.entered.promise; first.answer.resolve('chat:a'); await firstPick;
  const selectedA = authority.current(event);
  const next = queue(); holdFlush = true;
  const pickB = authority.pick(event); await next.entered.promise;
  assert.strictEqual(authority.current(event), selectedA);
  const finishWrite = authority.operation();
  next.answer.resolve('chat:b');
  await flushEntered.promise;
  // Flush has not completed, so A is still selected and its admitted write is live.
  assert.strictEqual(authority.current(event), selectedA);
  flushGate.resolve();
  // Once COMMITTING begins, new work is rejected and the already admitted write must drain.
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.throws(() => authority.current(event), /NATIVE_SELECTION_IN_PROGRESS/);
  let committed = false; void pickB.then(() => { committed = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(committed, false);
  finishWrite();
  await pickB;
  assert.equal(authority.current(event).conversationId, 'b');
});

