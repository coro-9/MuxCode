import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createContext, runInContext } from 'node:vm';

// Execute the real Shell callbacks under a controlled promise schedule. This
// keeps the regression tied to production ordering without booting a provider
// or replacing the behavior with a second implementation of its state machine.
const ts = createRequire(`${process.cwd()}/package.json`)('typescript') as typeof import('typescript');
const sourcePath = resolve(process.cwd(), 'apps/desktop/src/renderer/shell.tsx');
const source = readFileSync(sourcePath, 'utf8');
const ast = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let refreshSource: string | undefined, filesSource: string | undefined;
function visit(node: import('typescript').Node): void {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'refresh') refreshSource = node.getText(ast);
  if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'files:event' && node.arguments[1] && ts.isArrowFunction(node.arguments[1])) filesSource = node.arguments[1].getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(refreshSource && filesSource, 'actual Shell refresh and file listener are present');
const extractedSource = ts.transpileModule(`${refreshSource}\nconst receive=${filesSource};\nglobalThis.extracted={refresh,receive};`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

type Snapshot = { conversations: { id: string; attachments: string[] }[]; drafts: Record<string, string> };
async function race(type: 'accepted' | 'recovered', owner = 'A', run = 'run-1') {
  let state: Snapshot = { conversations: [{ id: 'A', attachments: type === 'recovered' ? [] : ['file-1'] }, { id: 'B', attachments: ['b-file'] }], drafts: {} };
  const oldSnapshot = structuredClone(state);
  let finishRead!: (snapshot: Snapshot) => void;
  const heldRead = new Promise<Snapshot>(resolveRead => { finishRead = resolveRead; });
  let read = () => heldRead;
  const context = {
    snapshotEpoch: { current: 0 }, api: () => ({ listRecent: () => read() }),
    setSnap: (next: Snapshot | ((previous: Snapshot) => Snapshot)) => { state = typeof next === 'function' ? next(state) : next; },
    setBindings: () => {}, id: 'A', runId: 'run-1', stagedIds: ['file-1'], filesAccepted: false,
    snapshot: 'submitted prompt', draftsRef: { current: { A: 'new draft' } },
    setDraftText: () => {}, resolvePostSendDraft: () => 'new draft', intake: { clearFileNote: () => {} }, setTurnsByConv: () => {},
    extracted: undefined as unknown as { refresh(): Promise<void>; receive(event: unknown): void },
  };
  createContext(context); runInContext(extractedSource, context);
  const pending = context.extracted.refresh();
  context.extracted.receive({ type, owner, runId: run, ids: ['file-1'] });
  const afterEvent = structuredClone(state);
  finishRead(oldSnapshot); await pending;
  const afterStaleRead = structuredClone(state);
  // A later genuinely fresh MAIN snapshot still applies; the fence must not
  // permanently freeze attachments or hide an explicitly added file.
  const fresh = structuredClone(state); fresh.conversations[0].attachments.push('new-file');
  read = () => Promise.resolve(fresh); await context.extracted.refresh();
  return { afterEvent, afterStaleRead, afterFreshRead: structuredClone(state), epoch: context.snapshotEpoch.current };
}

test('accepted MAIN handoff survives a pre-accept snapshot reply; later fresh state still applies', async () => {
  const result = await race('accepted');
  assert.deepEqual(result.afterEvent.conversations[0].attachments, []);
  assert.deepEqual(result.afterStaleRead.conversations[0].attachments, [], 'stale hydration must not resurrect sent chips');
  assert.deepEqual(result.afterStaleRead.conversations[1].attachments, ['b-file']);
  assert.deepEqual(result.afterFreshRead.conversations[0].attachments, ['new-file']);
});

test('recovered retry files survive a pre-recovery snapshot reply; unrelated owner/run events do not mutate selection', async () => {
  const result = await race('recovered');
  assert.deepEqual(result.afterEvent.conversations[0].attachments, ['file-1']);
  assert.deepEqual(result.afterStaleRead.conversations[0].attachments, ['file-1'], 'stale hydration must not erase retry files');
  assert.deepEqual(result.afterFreshRead.conversations[0].attachments, ['file-1', 'new-file']);
  for (const [owner, run] of [['B', 'run-1'], ['A', 'old-run']]) {
    const ignored = await race('accepted', owner, run);
    assert.equal(ignored.epoch, 0);
    assert.deepEqual(ignored.afterEvent.conversations[0].attachments, ['file-1']);
  }
});
