import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { localOriginalAcceptance } from './attachment-intake-state.js';
import { localTurns as baseLocalTurns } from './muxboost/local-turn.js';
import { resolvePostSendDraft } from './paste-intake.js';
import type { LocalOriginalSubmission, LocalThread } from '../muxboost/contracts.js';

// Execute the production Shell callbacks with delayed MAIN replies. No model,
// provider, owner profile, or alternate implementation of the send path.
const ts = createRequire(`${process.cwd()}/package.json`)('typescript') as typeof import('typescript');
const sourcePath = resolve(process.cwd(), 'apps/desktop/src/renderer/shell.tsx');
const ast = ts.createSourceFile(sourcePath, readFileSync(sourcePath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const bodies: string[] = [];
function visit(node: import('typescript').Node): void {
  if (ts.isFunctionDeclaration(node) && ['sendLocal', 'localTurns'].includes(node.name?.text ?? '')) bodies.push(node.getText(ast));
  ts.forEachChild(node, visit);
}
visit(ast); assert.equal(bodies.length, 2);
const compiled = ts.transpileModule(`${bodies.join('\n')}\nglobalThis.extracted={sendLocal};`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const fileId = '11111111-1111-4111-8111-111111111111', imageId = '22222222-2222-4222-8222-222222222222';
const tick = () => new Promise<void>(done => setImmediate(done));
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

function fixture() {
  const replies: ReturnType<typeof deferred<LocalThread>>[] = [];
  const calls: { owner: string; text: string; skills: string[]; submission: LocalOriginalSubmission }[] = [];
  let snapshot: any = { conversations: [{ id: 'A', projectId: 'no-project', attachments: [fileId, imageId] }, { id: 'B', projectId: 'no-project', attachments: ['B-file'] }] };
  let threads: Record<string, LocalThread> = {}, turns: Record<string, any[]> = {};
  let modelErrors: Record<string, string> = {}, chipErrors: Record<string, string> = {};
  let ticket:NonNullable<LocalThread['submissionCursor']> = {generation:randomUUID(),nextSequence:1,nextId:randomUUID()};
  let opened = 0, open = async (): Promise<LocalThread> => ({ id: 'A', projectId: null, messages: [], submissionCursor:{...ticket} });
  let skills = async (): Promise<unknown[]> => [];
  const cleared: string[][] = [];
  const context: any = {
    convId: 'A', isLocal: true, runningConv: null, sendingRef: { current: false }, modelSelectionLock: { current: false },
    local: { snapshot: {}, api: {
      localSkills: () => skills(),
      sendLocalConversation: async (owner: string, text: string, selected: string[], submission: LocalOriginalSubmission) => { calls.push({ owner, text, skills: [...selected], submission: structuredClone(submission) }); const reply = deferred<LocalThread>(); replies.push(reply); return reply.promise; },
      openLocalConversation: async () => { opened++; return open(); },
    } },
    muxCopy: {}, localAvailability: () => null, PROJECTLESS_PROJECT_ID: 'no-project',
    epoch: 'epoch-1', selectionContext: { current: { convId: 'A' } }, attachmentContextKey: { current: 'A:1' },
    api: () => ({ conversationWriteEpoch: (owner: string) => context.selectionContext.current.convId === owner ? context.epoch : undefined }),
    snapRef: { current: snapshot }, chipIds: (owner: string) => [...(snapshot.conversations.find((row: any) => row.id === owner)?.attachments ?? [])],
    localSubmitClaim: { current: null }, localSubmissions: { current: {} }, localRun: { current: null }, snapshotEpoch: { current: 0 },
    draftWriter: { current: { flush: async () => {} } }, draftsRef: { current: { A: '  raw prompt  ', B: 'B draft' } },
    setDraftText: (owner: string, text: string) => { context.draftsRef.current[owner] = text; },
    selectedLocalSkillSlugs: () => [], crypto: { randomUUID }, localOriginalAcceptance, baseLocalTurns, resolvePostSendDraft,
    setLocalThreads: (edit: (value: typeof threads) => typeof threads) => { threads = edit(threads); },
    setTurnsByConv: (edit: (value: typeof turns) => typeof turns) => { turns = edit(turns); },
    setSnap: (edit: (value: any) => any) => { snapshot = edit(snapshot); context.snapRef.current = snapshot; },
    setOwnedError: (setter: any, owner: string, value: string | null) => setter((previous: any) => ({ ...previous, [owner]: value })),
    setModelErrors: (edit: (value: typeof modelErrors) => typeof modelErrors) => { modelErrors = edit(modelErrors); },
    setChipErrors: (edit: (value: typeof chipErrors) => typeof chipErrors) => { chipErrors = edit(chipErrors); },
    setRunningConv: (value: any) => { context.runningConv = typeof value === 'function' ? value(context.runningConv) : value; },
    intake: { clearFileNote: (_owner: string, ids: string[]) => cleared.push([...ids]) }, refresh: async () => {},
  };
  createContext(context); runInContext(compiled, context);
  const accepted = (callIndex = 0, ending: 'completed' | 'stopped' | 'none' = 'completed'): LocalThread => {
    const sent = calls[callIndex], request = sent.submission, messageId = randomUUID(), at = '2026-10-29T08:00:00.000Z';
    ticket={generation:request.generation!,nextSequence:request.sequence!+1,nextId:randomUUID()};
    return { id: 'A', projectId: null, messages: [{ id: messageId, role: 'user', text: sent.text, at,
      originalSubmission: { id: request.id, generation:request.generation, sequence:request.sequence, owner: 'A', projectId: null, authorityEpoch: request.authorityEpoch, messageId, requestSha256: 'a'.repeat(64), attachmentIds: [...request.attachmentIds], acceptedAt: at },
      attachmentReceipts: request.attachmentIds.includes(fileId) ? [{ id: fileId, runId: randomUUID(), direction: 'inbound', owner: 'A', conversationId: 'A', projectId: null, submissionId: request.id, messageId, authorityEpoch: request.authorityEpoch, name: 'memo.txt', originalName: 'memo.txt', bytes: 12, sha256: 'b'.repeat(64), extraction: 'text-extracted' }] : [],
    }, ...(ending === 'none' ? [] : [{ id: randomUUID(), role: ending === 'stopped' ? 'status' as const : 'assistant' as const, text: ending === 'stopped' ? 'Stopped' : 'Synthetic answer', at }])] };
  };
  return { context, calls, replies, accepted, send: (text = '  raw prompt  ') => context.extracted.sendLocal(text) as Promise<void>, snapshot: () => snapshot,
    threads: () => threads, turns: () => turns, cleared, errors: () => ({ modelErrors, chipErrors }), opened: () => opened,
    setOpen: (next: typeof open) => { open = next; }, setSkills: (next: typeof skills) => { skills = next; },
  };
}

test('local send passes raw prompt/IDs; exact accepted originals clear while skipped images, new files and newer text survive', async () => {
  const f = fixture(), pending = f.send(); await tick();
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].text, '  raw prompt  ');
  assert.deepEqual(f.calls[0].submission.attachmentIds, [fileId, imageId]);
  f.context.draftsRef.current.A = 'newer draft'; f.snapshot().conversations[0].attachments.push('new-file');
  const thread = f.accepted(); f.replies[0].resolve(thread); await pending;
  assert.deepEqual(f.snapshot().conversations[0].attachments, [imageId, 'new-file']);
  assert.deepEqual(f.snapshot().conversations[1].attachments, ['B-file']);
  assert.equal(f.context.draftsRef.current.A, 'newer draft'); assert.equal(f.context.draftsRef.current.B, 'B draft');
  assert.deepEqual(f.cleared, [[fileId]]); assert.equal(f.turns().A[0].attachmentReceipts[0].id, fileId);
  assert.match(f.errors().chipErrors.A, /remain attached/); assert.equal(f.context.snapshotEpoch.current, 1);
});

test('accepted originals survive a rejected inference reply and Stop; catch reopens without sending again', async () => {
  for (const stopped of [false, true]) {
    const f = fixture(), pending = f.send(); await tick();
    const thread = f.accepted(0, stopped ? 'stopped' : 'none'); f.setOpen(async () => thread);
    f.replies[0].reject(Error(stopped ? 'Stopped' : 'Inference failed')); await pending;
    assert.equal(f.calls.length, 1); assert.equal(f.opened(), 2);
    assert.deepEqual(f.snapshot().conversations[0].attachments, [imageId]);
    assert.equal(f.context.draftsRef.current.A, ''); assert.equal(f.turns().A[0].attachmentReceipts[0].id, fileId);
  }
});

test('delayed A completion, A-to-B-to-A epoch changes and deleted A cannot consume pending drafts or restore history', async () => {
  for (const mode of ['B', 'epoch', 'deleted'] as const) {
    const f = fixture(), pending = f.send(); await tick();
    if (mode === 'B') { f.context.selectionContext.current.convId = 'B'; f.context.attachmentContextKey.current = 'B:2'; }
    if (mode === 'epoch') f.context.epoch = 'epoch-3';
    if (mode === 'deleted') f.snapshot().conversations.splice(0, 1);
    f.context.draftsRef.current.A = 'new A draft';
    f.replies[0].resolve(f.accepted()); await pending;
    assert.equal(f.threads().A, undefined); assert.equal(f.cleared.length, 0); assert.equal(f.context.snapshotEpoch.current, 0);
    assert.equal(f.context.draftsRef.current.A, 'new A draft'); assert.equal(f.context.draftsRef.current.B, 'B draft');
    assert.deepEqual(f.snapshot().conversations.find((row: any) => row.id === 'B').attachments, ['B-file']);
    if (mode === 'deleted') assert.equal(f.snapshot().conversations.some((row: any) => row.id === 'A'), false);
  }
});

test('removal or revocation during preparation prevents local dispatch and preserves current draft', async () => {
  for (const mode of ['removed', 'revoked'] as const) {
    const f = fixture(), ready = deferred<unknown[]>(); f.setSkills(() => ready.promise);
    const pending = f.send(); await tick();
    f.context.draftsRef.current.A = 'newer draft';
    if (mode === 'removed') f.snapshot().conversations[0].attachments = [imageId];
    else f.context.epoch = 'revoked-epoch';
    ready.resolve([]); await pending;
    assert.equal(f.calls.length, 0); assert.equal(f.context.draftsRef.current.A, 'newer draft'); assert.equal(f.cleared.length, 0);
    assert.equal(f.context.sendingRef.current, false);
  }
});

test('a catch reopen that resolves after navigation cannot apply A receipts to either draft', async () => {
  const f = fixture(), reopen = deferred<LocalThread>();
  const pending = f.send(); await tick(); const accepted = f.accepted();
  f.setOpen(() => reopen.promise);
  f.replies[0].reject(Error('Reply lost')); await tick(); assert.equal(f.opened(), 2);
  f.context.selectionContext.current.convId = 'B'; f.context.attachmentContextKey.current = 'B:2';
  reopen.resolve(accepted); await pending;
  assert.equal(f.threads().A, undefined); assert.equal(f.cleared.length, 0);
  assert.deepEqual(f.snapshot().conversations[0].attachments, [fileId, imageId]);
  assert.equal(f.context.draftsRef.current.A, '  raw prompt  '); assert.equal(f.context.draftsRef.current.B, 'B draft');
});

test('uncertain retry reuses submission across epochs; a confirmed later explicit send gets a new identity', async () => {
  const f = fixture(), first = f.send(); await tick();
  const original = f.accepted(0, 'none');
  f.replies[0].reject(Error('Persistence outcome uncertain')); await first;
  assert.equal(f.context.draftsRef.current.A, '  raw prompt  '); assert.deepEqual(f.snapshot().conversations[0].attachments, [fileId, imageId]);
  f.context.epoch = 'epoch-2'; const retry = f.send(); await tick();
  assert.equal(f.calls[1].submission.id, f.calls[0].submission.id); assert.equal(f.calls[1].submission.authorityEpoch, 'epoch-2');
  assert.equal(f.calls[1].submission.generation, f.calls[0].submission.generation); assert.equal(f.calls[1].submission.sequence, f.calls[0].submission.sequence);
  f.replies[1].resolve(original); await retry;
  assert.deepEqual(f.snapshot().conversations[0].attachments, [imageId]); assert.equal(f.context.draftsRef.current.A, '');
  const later = f.send('later explicit prompt'); await tick();
  assert.notEqual(f.calls[2].submission.id, f.calls[0].submission.id);
  f.replies[2].resolve(f.accepted(2)); await later;
});

test('C7 text-only send uses a MAIN ticket and rejects mismatched accepted fence fields', async () => {
  const f=fixture();f.snapshot().conversations[0].attachments=[];
  const pending=f.send('Plain text');await tick();
  assert.equal(f.opened(),1);assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].submission.sequence,1);assert.match(f.calls[0].submission.generation!,/^[a-f0-9-]{36}$/);
  assert.deepEqual(f.calls[0].submission.attachmentIds,[]);
  const accepted=f.accepted();accepted.messages[0].originalSubmission!.sequence=2;
  f.replies[0].resolve(accepted);await pending;
  assert.equal(f.context.draftsRef.current.A,'  raw prompt  ');assert.equal(f.cleared.length,0);
  assert.match(f.errors().modelErrors.A,/could not be confirmed/);
});

test('C7 a ticket arriving after navigation or attachment removal cannot dispatch or consume drafts',async()=>{
  for(const transition of ['navigation','removal'] as const){
    const f=fixture(),ticket=deferred<LocalThread>();f.setOpen(()=>ticket.promise);
    const pending=f.send();await tick();assert.equal(f.opened(),1);assert.equal(f.calls.length,0);
    if(transition==='navigation'){f.context.selectionContext.current.convId='B';f.context.attachmentContextKey.current='B:2';}
    else f.snapshot().conversations[0].attachments=[];
    ticket.resolve({id:'A',projectId:null,messages:[],submissionCursor:{generation:randomUUID(),nextSequence:1,nextId:randomUUID()}});
    await pending;assert.equal(f.calls.length,0);assert.equal(f.cleared.length,0);assert.equal(f.context.draftsRef.current.A,'  raw prompt  ');
  }
});
