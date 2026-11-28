import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {EventEmitter} from 'node:events';
import {blankRegistry, addProject, addConversation} from '@muse-code-desktop/domain/projects';
import {conversationFile} from './conversation-files.js';
import {ConversationFileWatch} from './conversation-file-watch.js';

const nativeFs: typeof import('node:fs/promises') = require('node:fs/promises');

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'file-revocation-'));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
  await writeFile(join(root, 'sample.txt'), 'SYNTHETIC_OWNER_A_BYTES');
  const project = addProject(blankRegistry(), root, 'Synthetic project');
  const added = addConversation(project.registry, project.project.id, 'Synthetic owner A');
  t.after(async () => { t.mock.restoreAll(); await rm(root, {recursive: true, force: true}); });
  let current = true, reads = 0, opens = 0, closes = 0;
  const check = () => { if (!current) throw Error('SYNTHETIC_VIEW_REVOKED'); };
  const originalOpen = nativeFs.open;
  const hookOpen = (boundary?: 'open' | 'stat' | 'read') => {
    t.mock.method(nativeFs, 'open', async (...args: Parameters<typeof nativeFs.open>) => {
      opens++;
      const handle = await originalOpen(...args);
      if (boundary === 'open') current = false;
      return {
        stat: async () => { const value = await handle.stat(); if (boundary === 'stat') current = false; return value; },
        read: async (...readArgs: any[]) => { reads++; const value = await (handle.read as any)(...readArgs); if (boundary === 'read') current = false; return value; },
        close: async () => { closes++; return handle.close(); },
      } as unknown as Awaited<ReturnType<typeof originalOpen>>;
    });
  };
  return {
    root, reg: added.registry, id: added.conversation.id, check, hookOpen,
    revoke: () => { current = false; }, current: () => current,
    stats: () => ({reads, opens, closes}),
    preview: () => conversationFile(added.registry, added.conversation.id, 'sample.txt', 'preview', () => {}, [], check),
  };
}

test('revoked view is refused before opening project bytes', async t => {
  const f = await fixture(t); f.hookOpen(); f.revoke();
  const result = await f.preview().catch(error => error);
  assert.equal(f.stats().opens, 0); assert.match(String(result), /SYNTHETIC_VIEW_REVOKED/);
});

test('revocation during path stat prevents later payload open and Reveal', async t => {
  const f = await fixture(t); f.hookOpen();
  const originalStat = nativeFs.stat;
  t.mock.method(nativeFs, 'stat', async (...args: any[]) => { const value = await (originalStat as any)(...args); f.revoke(); return value; });
  const result = await f.preview().catch(error => error);
  assert.equal(f.stats().opens, 0); assert.match(String(result), /SYNTHETIC_VIEW_REVOKED/);
  let revealed = 0;
  await conversationFile(f.reg, f.id, 'sample.txt', 'reveal', () => { revealed++; }, [], f.check).catch(() => {});
  assert.equal(revealed, 0);
});

for (const boundary of ['open', 'stat'] as const) {
  test(`revocation during ${boundary} closes the handle without a payload read`, async t => {
    const f = await fixture(t); f.hookOpen(boundary);
    const result = await f.preview().catch(error => error);
    assert.equal(f.stats().reads, 0); assert.equal(f.stats().closes, 1);
    assert.match(String(result), /SYNTHETIC_VIEW_REVOKED/);
  });
}

test('revocation during an already-admitted read suppresses the late payload', async t => {
  const f = await fixture(t); f.hookOpen('read');
  const result = await f.preview().catch(error => error);
  assert.equal(f.stats().reads, 1); assert.equal(f.stats().closes, 1);
  assert.match(String(result), /SYNTHETIC_VIEW_REVOKED/);
  assert.equal((result as any).text, undefined);
});

test('fresh authorized preview and Reveal retain exact content and destination', async t => {
  const f = await fixture(t); f.hookOpen();
  const result = await f.preview();
  assert.equal(result.available, true); assert.equal(result.text, 'SYNTHETIC_OWNER_A_BYTES');
  assert.match(result.sha256!, /^[0-9a-f]{64}$/); assert.equal(f.stats().closes, 1);
  let target = '';
  await conversationFile(f.reg, f.id, 'sample.txt', 'reveal', path => { target = path; }, [], f.check);
  assert.equal(target, join(f.root, 'sample.txt'));
  assert.equal((await conversationFile(f.reg, f.id, '../outside.txt', 'preview', () => {}, [], f.check)).available, false);
});

test('watch initial registry await cannot start a payload read after revocation', async t => {
  const f = await fixture(t); f.hookOpen();
  const watches = new ConversationFileWatch(async () => { f.revoke(); return f.reg; });
  await assert.rejects(() => watches.start(1, f.id, 'sample.txt', () => {}, f.current), /FILE_WATCH_VIEW_SCOPE/);
  assert.equal(f.stats().reads, 0); assert.equal(watches.size, 0);
});

test('watch refresh revocation suppresses bytes and stale error events', async t => {
  const f = await fixture(t); f.hookOpen();
  let loads = 0, watcherClosed = false;
  const watcher = new EventEmitter() as any;
  watcher.close = () => { watcherClosed = true; };
  const events: unknown[] = [];
  const watches = new ConversationFileWatch(async () => { if (++loads > 1) f.revoke(); return f.reg; }, () => true, (() => watcher) as any);
  t.after(() => watches.stopOwner(1));
  await watches.start(1, f.id, 'sample.txt', value => events.push(value), f.current);
  const initialReads = f.stats().reads;
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.ok(loads > 1); assert.equal(f.stats().reads, initialReads);
  assert.deepEqual(events, []); assert.equal(watches.size, 0); assert.equal(watcherClosed, true);
});
