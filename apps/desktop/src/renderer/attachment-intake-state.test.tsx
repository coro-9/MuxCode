import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { localOriginalAcceptance, localSubmissionOutcome, ownsDraftFile, useAttachmentIntakeState, type PasteRecovery } from './attachment-intake-state.js';
import { resolvePostSendDraft } from './paste-intake.js';
import { Composer, emptyPickerView } from './composer.js';
import { en } from './locales/en.js';
import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';
import { DraftAttachmentHandoffTray, useDraftAttachmentHandoff } from './draft-attachment-handoff.js';
import { MessageFileCard } from './message-file-card.js';

const JSDOM = createRequire(`${process.cwd()}/package.json`)('jsdom').JSDOM;
async function fixture() {
  const dom = new JSDOM('<html><body><main></main></body></html>', { url: 'http://localhost/' });
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  dom.window.ResizeObserver = class { observe() {} disconnect() {} };
  dom.window.requestAnimationFrame = (fn: FrameRequestCallback) => dom.window.setTimeout(() => fn(0), 16);
  dom.window.cancelAnimationFrame = (id: number) => dom.window.clearTimeout(id);
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Node', 'Event', 'MouseEvent', 'MutationObserver', 'ResizeObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;
  const previous = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom.window : key === 'document' ? dom.window.document : dom.window[key] });
  const [{ createRoot }, { flushSync }] = await Promise.all([import('react-dom/client'), import('react-dom')]);
  const root = createRoot(document.querySelector('main')!);
  const tick = async (fn = () => {}) => { flushSync(fn); await new Promise(resolve => setTimeout(resolve, 0)); };
  return {
    dom, tick, render: (element: React.ReactElement) => tick(() => root.render(element)),
    close() { flushSync(() => root.unmount()); dom.window.close(); for (const key of keys) { const descriptor = previous.get(key); if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } },
  };
}
const recovery: PasteRecovery = { chars: 18, bytes: 18, text: 'private to chat A', caret: 4 };

test('materializing files stay visible through deferred staging; interrupted A handoff retries exact bytes without touching B draft', async () => {
  type FileInput = { name: string; path: string; descriptor?: AttachmentDescriptor };
  const d = await fixture(); let state!: ReturnType<typeof useDraftAttachmentHandoff<FileInput>>;
  const observed = () => state;
  function Probe({ owner }: { owner: string }) {
    state = useDraftAttachmentHandoff<FileInput>(owner);
    return <><p>{owner === 'B' ? 'B new draft' : 'A original draft'}</p><DraftAttachmentHandoffTray handoff={state.visible} label="Pending files" removeLabel="Remove" rtl={false} onRetry={() => {}} onRemove={(token, file) => { void context.extracted.removePendingDraftFile(owner, token, file); }} /></>;
  }
  // Execute Shell's actual staging and retry functions against delayed native replies.
  const ts = createRequire(`${process.cwd()}/package.json`)('typescript') as typeof import('typescript');
  const sourcePath = resolve(process.cwd(), 'apps/desktop/src/renderer/shell.tsx');
  const source = readFileSync(sourcePath, 'utf8');
  const ast = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const functions: string[] = [];
  const visit = (node: import('typescript').Node) => { if (ts.isFunctionDeclaration(node) && ['stageDraftFiles', 'retryDraftFiles', 'removePendingDraftFile', 'submitComposer'].includes(node.name?.text ?? '')) functions.push(node.getText(ast)); ts.forEachChild(node, visit); };
  visit(ast); assert.equal(functions.length, 4);
  const compiled = ts.transpileModule(`${functions.join('\n')}\nglobalThis.extracted={retryDraftFiles,removePendingDraftFile,submitComposer};`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const files: FileInput[] = [{ name: 'report.pdf', path: 'A/report.pdf' }, { name: 'memo.docx', path: 'A/memo.docx' }];
  const registered: string[] = [], staged: string[] = [], replies: ((value: AttachmentDescriptor) => void)[] = [];
  const sent: {owner:string; text:string; files:string[]}[] = [];
  let selection = 'A', epoch = 1, newerDraft: any = { intakeId: 'draft-B', committedId: undefined, text: 'B new draft' };
  const descriptor = (index: number): AttachmentDescriptor => ({ id: `file-${index}`, ownerId: 'A', displayName: files[index].name, byteCount: 21 + index, charCount: 0, sha256: `exact-hash-${index}`, createdAt: 'fixture' });
  const context = {
    get draftHandoffs() { return observed(); },
    selectionContext: { current: { convId: 'A' } }, attachmentContextKey: { current: 'A:1' }, attachmentContext: { current: Promise.resolve(null) },
    api: () => ({ conversationWriteEpoch: (id: string) => selection === id ? epoch : undefined,
      stageFileAttachment: async (_id: string, path: string) => { if (path.endsWith('folder')) throw Error('ATTACH_DIR'); staged.push(path); return new Promise<AttachmentDescriptor>(done => replies.push(done)); },
      updateConversation: async (_id: string, patch: { attachments: string[] }, captured: number) => { assert.equal(selection, 'A'); assert.equal(captured, epoch); registered.splice(0, registered.length, ...patch.attachments); return patch; },
    }),
    chipIds: () => [...registered], upsertConversation: () => {}, setDescriptors: () => {}, t: en,
    setDraftChat: (update: (previous: any) => any) => { newerDraft = update(newerDraft); },
    convId: 'A', commandBusy: { current:false }, isLocal:false, setModelErrors: () => {},
    draftsRef: {current:{A:'Summarize these files'}},
    send: async (text:string) => { sent.push({owner:selection, text, files:[...registered]}); },
    extracted: undefined as unknown as {
      retryDraftFiles(id: string): Promise<void>;
      removePendingDraftFile(id:string, token:string, file:FileInput): Promise<void>;
      submitComposer(): Promise<void>;
    },
  };
  createContext(context); runInContext(compiled, context);
  const names = () => Array.from(document.querySelectorAll('.draft-file-info > span'), node => node.textContent);
  try {
    await d.render(<Probe owner="A" />);
    await d.tick(() => { state.begin('A', 'draft-A', files); state.fail('A', 'draft-A', 'Ready to retry'); });
    let pending!: Promise<void>;
    await d.tick(() => { pending = context.extracted.retryDraftFiles('A'); });
    assert.deepEqual(names(), files.map(file => file.name));
    assert.equal(document.querySelectorAll('.draft-file-remove:disabled').length, 2);
    await d.tick(() => replies[0](descriptor(0)));
    assert.deepEqual(registered, ['file-0']);
    assert.deepEqual(names(), files.map(file => file.name), 'partial registration never hides either original filename');
    selection = 'B'; epoch++; context.selectionContext.current.convId = 'B'; context.attachmentContextKey.current = 'B:2';
    await d.render(<Probe owner="B" />);
    assert.equal(names().length, 0);
    await d.tick(() => replies[1](descriptor(1))); await pending;
    assert.equal(observed().visible, null, 'late A failure cannot show its files on B');
    assert.equal(newerDraft.text, 'B new draft');
    assert.equal(observed().get('A')?.files[1].descriptor?.sha256, 'exact-hash-1', 'completed byte staging remains available for exact retry');
    selection = 'A'; epoch++; context.selectionContext.current.convId = 'A'; context.attachmentContextKey.current = 'A:3';
    await d.render(<Probe owner="A" />);
    assert.deepEqual(names(), files.map(file => file.name));
    assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /Retry preparing files/);
    await d.tick(() => { pending = context.extracted.retryDraftFiles('A'); }); await pending; await d.tick();
    assert.deepEqual(registered, ['file-0', 'file-1']);
    assert.deepEqual(staged, ['A/report.pdf', 'A/memo.docx'], 'retry uses existing exact staged IDs instead of duplicating bytes');
    assert.equal(observed().visible, null, 'only the fully registered handoff gives way to normal chips');
    assert.equal(newerDraft.text, 'B new draft');
    assert.equal(newerDraft.intakeId, 'draft-B', 'A completion cannot clear a newer ephemeral draft');

    const bad = { name: 'folder', path: 'A/folder' };
    registered.splice(0);
    await d.tick(() => { state.begin('A','retry-A',[bad]); state.fail('A','retry-A','initial preparation failed'); });
    await context.extracted.retryDraftFiles('A'); await d.tick();
    const remove = document.querySelector<HTMLButtonElement>('button[aria-label="Remove folder"]')!;
    assert.equal(remove.disabled, false);
    await context.extracted.submitComposer();
    assert.equal(sent.length, 0);
    await d.tick(() => remove.click());
    assert.equal(observed().get('A'), undefined, 'removing the last rejected input releases the send gate');
    assert.equal(newerDraft.intakeId, 'draft-B');
    // Stage a valid replacement through the same callback and submit from A.
    await d.tick(() => { state.begin('A','replacement-A',[files[0]]); state.fail('A','replacement-A','retry'); });
    await d.tick(() => { pending = context.extracted.retryDraftFiles('A'); });
    await d.tick(() => replies.at(-1)!(descriptor(0))); await pending; await d.tick();
    await context.extracted.submitComposer();
    assert.deepEqual(sent, [{owner:'A',text:'Summarize these files',files:['file-0']}]);
  } finally { d.close(); }
});

test('deferred first Send submits its captured prompt and preserves typing made during file preparation', async () => {
  const ts = createRequire(`${process.cwd()}/package.json`)('typescript') as typeof import('typescript');
  const sourcePath = resolve(process.cwd(), 'apps/desktop/src/renderer/shell.tsx');
  const ast = ts.createSourceFile(sourcePath, readFileSync(sourcePath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let submit: string | undefined, effect: string | undefined;
  const visit = (node: import('typescript').Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'submitComposer') submit = node.getText(ast);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'useEffect' && node.arguments[0] && ts.isArrowFunction(node.arguments[0]) && node.arguments[0].getText(ast).includes('pendingDraftSendRef.current')) effect = node.arguments[0].getText(ast);
    ts.forEachChild(node, visit);
  };
  visit(ast); assert.ok(submit && effect);
  const sent: string[] = [];
  const context = {
    pendingDraftSendRef: { current: { ownerId: 'A', text: 'original prompt' } as { ownerId: string; text: string } | null },
    convId: 'A', draftChat: null, draftsRef: { current: { A: 'new draft typed while files prepare' } },
    commandBusy: { current: false }, draftHandoffs: { get: () => null }, isLocal: false,
    send: async (text: string) => { sent.push(text); }, extracted: undefined as unknown as { effect(): void },
  };
  createContext(context);
  runInContext(ts.transpileModule(`${submit}\nglobalThis.extracted={effect:${effect}};`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText, context);
  context.extracted.effect(); await Promise.resolve();
  assert.deepEqual(sent, ['original prompt']);
  assert.equal(context.draftsRef.current.A, 'new draft typed while files prepare');
  assert.equal(context.pendingDraftSendRef.current, null);
  context.extracted.effect(); await Promise.resolve();
  assert.equal(sent.length, 1, 'settling another render must not submit twice');
});

test('delayed paste failure stays with A through A→B→A, preserving B recovery and staging state', async () => {
  const d = await fixture(); let state!: ReturnType<typeof useAttachmentIntakeState>;
  const observed = (): ReturnType<typeof useAttachmentIntakeState> => state;
  function Probe({ owner }: { owner: string }) { state = useAttachmentIntakeState(owner); return <span>{state.failed?.text ?? 'empty'}:{state.pending}</span>; }
  try {
    await d.render(<Probe owner="A" />);
    const origin = state; let finish!: () => void;
    await d.tick(() => { finish = origin.begin('A'); });
    assert.equal(state.pending, 1);
    await d.render(<Probe owner="B" />);
    assert.equal(state.pending, 0); assert.equal(state.failed, null);
    await d.tick(() => { state.setFailed('B', { ...recovery, text: 'B recovery' }); origin.setFailed('A', recovery); finish(); });
    assert.equal(observed().failed?.text, 'B recovery'); assert.equal(state.pending, 0);
    await d.render(<Probe owner="A" />);
    assert.deepEqual(state.failed, recovery); assert.equal(state.pending, 0);
    await d.render(<Probe owner="B" />);
    assert.equal(observed().failed?.text, 'B recovery');
  } finally { d.close(); }
});

test('concurrent staging settles once each; old clipboard completion cannot discard a newer paste', async () => {
  const d = await fixture(); let state!: ReturnType<typeof useAttachmentIntakeState>;
  function Probe() { state = useAttachmentIntakeState('A'); return null; }
  try {
    await d.render(<Probe />); let first!: () => void, second!: () => void;
    await d.tick(() => { first = state.begin('A'); second = state.begin('A'); state.setFailed('A', recovery); });
    assert.equal(state.pending, 2);
    await d.tick(() => { first(); first(); }); assert.equal(state.pending, 1);
    const newer = { ...recovery, text: 'new paste' };
    await d.tick(() => { state.setFailed('A', newer); state.setFailed('A', null, recovery); second(); });
    assert.equal(state.pending, 0); assert.equal(state.failed, newer);
    await d.tick(() => state.setFailed('A', null, newer)); assert.equal(state.failed, null);
  } finally { d.close(); }
});

test('accepted file IDs clear only their own note, preserving newer pending material and another owner', async () => {
  const d = await fixture(); let state!: ReturnType<typeof useAttachmentIntakeState>;
  const observed = (): ReturnType<typeof useAttachmentIntakeState> => state;
  function Probe({ owner }: { owner: string }) { state = useAttachmentIntakeState(owner); return null; }
  try {
    await d.render(<Probe owner="A" />);
    await d.tick(() => { state.setNote('A', { ...recovery, id: 'new-file' }); state.setOversized('A', recovery); state.setNote('B', { ...recovery, id: 'b-file' }); state.clearFileNote('A', ['sent-file']); });
    assert.equal(state.note?.id, 'new-file'); assert.equal(state.oversized?.text, recovery.text);
    await d.tick(() => state.clearFileNote('A', ['new-file'])); assert.equal(state.note, null);
    await d.render(<Probe owner="B" />); assert.equal(observed().note?.id, 'b-file'); assert.equal(state.oversized, null);
  } finally { d.close(); }
});

test('draft preview rejects replacement drafts and reused indices, while preserving the same file across other edits', () => {
  const file = { name: 'report.txt' }, replacement = { name: 'report.txt' };
  assert.equal(ownsDraftFile({ intakeId: 'A', files: [file] }, 'A', file), true);
  assert.equal(ownsDraftFile({ intakeId: 'A', files: [{ name: 'other.txt' }, file] }, 'A', file), true);
  assert.equal(ownsDraftFile({ intakeId: 'A', files: [replacement] }, 'A', file), false);
  assert.equal(ownsDraftFile({ intakeId: 'B', files: [file] }, 'A', file), false);
  assert.equal(ownsDraftFile(null, 'A', file), false);
});

test('MU-1 durable return confirms exact new user and assistant; failed, stopped, stale and wrong-owner returns preserve draft', () => {
  const user = { id: 'new-user', role: 'user' as const, text: 'prompt\n[file: report.txt]\nreal bytes', at: 'fixture' };
  const answer = { id: 'new-answer', role: 'assistant' as const, text: 'answer', at: 'fixture' };
  const prior = new Set(['old-user', 'old-answer']);
  const outcome = (messages: any[], owner = 'A') => localSubmissionOutcome({ id: owner, projectId: null, messages }, 'A', prior, user.text);
  assert.equal(outcome([user, answer]), 'completed');
  for (const text of ['Stopped', 'Local task failed: refused']) {
    assert.equal(outcome([user, { ...answer, role: 'status', text }]), 'failed');
  }
  assert.equal(outcome([{ ...user, id: 'old-user' }, { ...answer, id: 'old-answer' }]), 'unconfirmed', 'old matching prose cannot acknowledge a new send');
  assert.equal(outcome([user]), 'unconfirmed');
  assert.equal(outcome([{ ...user, text: 'different bytes' }, answer]), 'unconfirmed');
  assert.equal(outcome([user, answer], 'B'), 'unconfirmed');
  assert.equal(outcome([user, { ...user, id: 'second-user' }, answer]), 'unconfirmed');
  assert.equal(resolvePostSendDraft('submitted', 'newly typed', 'accepted'), 'newly typed');
  assert.equal(resolvePostSendDraft('submitted', 'newly typed', 'rejected'), 'newly typed');
  assert.equal(resolvePostSendDraft('submitted', '', 'rejected'), 'submitted');
});

test('local original acceptance is independent of inference and rejects mismatched provenance', () => {
  const fileId = '11111111-1111-4111-8111-111111111111', imageId = '22222222-2222-4222-8222-222222222222';
  const request = { id: '33333333-3333-4333-8333-333333333333', attachmentIds: [fileId, imageId], authorityEpoch: 'current-epoch' };
  const user = { id: 'local-user', role: 'user' as const, text: 'raw prompt', at: '2026-10-29T08:00:00.000Z',
    originalSubmission: { id: request.id, owner: 'A', projectId: null, messageId: 'local-user', authorityEpoch: 'accepted-epoch', attachmentIds: [...request.attachmentIds], requestSha256: 'a'.repeat(64), acceptedAt: '2026-10-29T08:00:00.000Z' },
    attachmentReceipts: [{ id: fileId, runId: '44444444-4444-4444-8444-444444444444', direction: 'inbound' as const, owner: 'A', conversationId: 'A', projectId: null, submissionId: request.id, messageId: 'local-user', authorityEpoch: 'accepted-epoch', name: 'memo.txt', originalName: 'memo.txt', bytes: 12, sha256: 'b'.repeat(64), extraction: 'text-extracted' as const }] };
  const result = (message: typeof user = user, after: any[] = []) => localOriginalAcceptance({ id: 'A', projectId: null, messages: [message, ...after] }, 'A', null, 'raw prompt', request);
  assert.deepEqual(result()?.acceptedIds, [fileId], 'skipped image remains pending');
  assert.equal(result()?.inference, 'unconfirmed', 'receipt alone never claims inference completion');
  assert.equal(result(user, [{ id: 'status', role: 'status', text: 'Stopped', at: user.at }])?.inference, 'failed');
  assert.equal(result(user, [{ id: 'answer', role: 'assistant', text: 'answer', at: user.at }])?.inference, 'completed');
  const markup = renderToStaticMarkup(<MessageFileCard file={user.attachmentReceipts[0]} owner="A" messageId={user.id}/>);
  assert.match(markup, /Original preserved/); assert.match(markup, /text extracted for input/);
  for (const patch of [{ owner: 'B' }, { conversationId: 'B' }, { projectId: 'foreign-project' }, { submissionId: 'foreign' }, { messageId: 'foreign' }, { authorityEpoch: 'foreign' }, { id: '55555555-5555-4555-8555-555555555555' }, { sha256: 'not-a-hash' }, { bytes: -1 }]) {
    const changed = structuredClone(user); Object.assign(changed.attachmentReceipts[0], patch);
    assert.equal(result(changed), null, JSON.stringify(patch));
  }
  const reordered = structuredClone(user); reordered.originalSubmission.attachmentIds.reverse();
  assert.equal(result(reordered), null);
  const duplicate = structuredClone(user); duplicate.attachmentReceipts.push(duplicate.attachmentReceipts[0]);
  assert.equal(result(duplicate), null);
  assert.equal(localOriginalAcceptance({ id: 'B', projectId: null, messages: [user] }, 'A', null, 'raw prompt', request), null);
  assert.equal(localOriginalAcceptance({ id: 'A', projectId: null, messages: [{ ...user, originalSubmission: undefined, attachmentReceipts: undefined }] }, 'A', null, 'raw prompt', request), null, 'legacy prose is not original-file acceptance');
});

const noop = () => {};
function composerProps(chips: unknown[]): any {
  return { t: en, draft: '', sendReady: false, running: false, sendKey: 'ctrl-enter', chips, staging: false, stagedNote: null, chipError: null, failedPaste: null, oversized: null,
    picker: emptyPickerView(), pickerOpen: false, pickerProvider: null, pickerPendingId: null, pickerError: null, permOptions: [], permRequested: 'ask', permMenuOpen: false, permEnabled: false, permDisabledReason: null,
    skillOpen: false, activeSkillCount: 0, skillRows: [], skillQuery: '', skillsUnavailable: null, skillsEmptyNote: null, skillsEnabled: false, skillsDisabledReason: null, confirmFull: false, sendKeyHint: null,
    onDraft: noop, onSend: noop, onStop: noop, onPaste: noop, onAttach: noop, onDropFiles: noop, onChipRemove: noop, onChipPreview: noop, onStagedUndo: noop, onPasteInline: noop, onPasteRetry: noop, onFailedCopy: noop, onFailedDiscard: noop, onOversizedCopy: noop, onOversizedDiscard: noop,
    onPickerToggle: noop, onPickerOpenProvider: noop, onPickerSelect: noop, onPickerFavorite: noop, onPickerConnections: noop, onPickerRetry: noop, onPermToggle: noop, onPermChange: noop, onSkillToggle: noop, onSkillQuery: noop, onSkillSelect: noop, onSkillClose: noop, onManageSkills: noop, onConfirmFull: noop, onCancelFull: noop, onDismissSendKeyHint: noop,
    modelAnchorRef: { current: null }, permAnchorRef: { current: null }, skillAnchorRef: { current: null } };
}
test('folder drops preserve the draft, require a separate project action, and allow the next ordinary file', async () => {
  const d = await fixture();
  let opened = 0, folders = 0;
  const staged: string[] = [];
  function Probe() {
    const [error, setError] = React.useState<string | null>(null);
    return <Composer {...composerProps([])} draft="Keep this draft" chipError={error}
      onFolderDrop={() => { folders++; setError(en.folderAttachmentHint); }}
      onOpenFolder={() => { opened++; }}
      onDropFiles={(files: File[]) => { staged.push(...files.map(f=>f.name)); }}/>;
  }
  function drop(isDirectory:boolean) {
    const event = new d.dom.window.Event('drop', {bubbles:true,cancelable:true});
    Object.defineProperty(event, 'dataTransfer', {value:{
      items:[{webkitGetAsEntry:()=>({isDirectory})}], files:[new d.dom.window.File(['hello'],'normal.txt')],
    }});
    document.querySelector('form')!.dispatchEvent(event);
    assert.equal(event.defaultPrevented,true);
  }
  try {
    await d.render(<Probe/>);
    await d.tick(() => drop(true));
    assert.deepEqual(staged, []);
    assert.equal(folders,1); assert.equal(opened,0);
    assert.equal(document.querySelector('textarea')!.value,'Keep this draft');
    const project = document.querySelector<HTMLButtonElement>('.attachment-notice button')!;
    assert.equal(project.textContent,en.menuOpenProject);
    await d.tick(() => project.click());
    assert.equal(opened,1);
    await d.tick(() => drop(false));
    assert.deepEqual(staged,['normal.txt']);
  } finally { d.close(); }
});

test('composer hides a loading file honestly and never reopens a preview after switching away and back', async () => {
  const d = await fixture();
  const file: AttachmentDescriptor = { id: 'file-A', ownerId: 'A', displayName: 'report.txt', kind: 'text', mediaType: 'text/plain', status: 'ready', delivery: 'text-inline', byteCount: 5, charCount: 5, sha256: '0'.repeat(64), createdAt: 'fixture' };
  const chip = { descriptor: file, missing: false, previewOpen: false, preview: null };
  (window as any).museCode = { previewAttachmentText: async () => ({ text: 'hello', totalBytes: 5 }) };
  try {
    await d.render(<Composer {...composerProps([{ ...chip, loading: true }])} />);
    assert.equal(document.querySelector<HTMLButtonElement>('.chip-name')?.disabled, true);
    assert.match(document.querySelector('.chip-meta')?.textContent ?? '', /Loading attachment/);
    assert.doesNotMatch(document.querySelector('.chip-meta')?.textContent ?? '', /Ready/);
    await d.render(<Composer {...composerProps([chip])} />);
    await d.tick(() => document.querySelector<HTMLButtonElement>('.chip-name')!.click());
    assert.ok(document.querySelector('[role="dialog"]'));
    await d.render(<Composer {...composerProps([])} />);
    assert.equal(document.querySelector('[role="dialog"]'), null);
    await d.render(<Composer {...composerProps([chip])} />);
    assert.equal(document.querySelector('[role="dialog"]'), null, 'returning to A requires a new preview click');
    await d.tick(() => document.querySelector<HTMLButtonElement>('.chip-name')!.click());
    assert.ok(document.querySelector('[role="dialog"]'), 'explicit reopening still works');
  } finally { d.close(); }
});
