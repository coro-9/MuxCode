import { tmpdir } from 'node:os';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { PERSONAL_BLANK, PersonalStore, type PersonalData } from './store.js';
import { PersonalFileWatches } from './file-watch.js';
import { PersonalScheduler } from './scheduler.js';
import type { PersonalTask } from '../../personal/contracts.js';

const workTmp = (): string => tmpdir();
function fixture() {
  const base = workTmp();
  const files = mkdtempSync(join(base, 'watch-files-'));
  const dataDir = mkdtempSync(join(base, 'watch-store-'));
  const file = join(files, 'notes.txt');
  writeFileSync(file, 'first version\n');
  let id = 0;
  const store = new PersonalStore(new JsonStore<{version:1;data:PersonalData}>(join(dataDir, 'personal.json'), {version:1,data:PERSONAL_BLANK}), {
    id: () => `watch-fixture-${++id}`,
  });
  return { files, dataDir, file, store, async cleanup() {
    // Stop callers before removing watched temporary files.
    rmSync(files, {recursive:true,force:true});
    rmSync(dataDir, {recursive:true,force:true});
  }};
}
async function bot(f: ReturnType<typeof fixture>): Promise<string> {
  return (await f.store.createBot({requestId:'watch-bot',name:'Watcher',color:'slate',engine:{kind:'local'},permissionPolicy:'ask'})).detail.bot.id;
}
async function notices(f: ReturnType<typeof fixture>) {
  return (await f.store.snapshot()).conversations.flatMap(c=>c.messages).filter(m=>m.notice?.kind==='file-watch');
}
async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail('file watch condition timed out');
}

test('native exact-file watch emits metadata-only notices for edits and atomic replacement', async () => {
  const f = fixture();
  const events: unknown[] = [];
  const botId = await bot(f);
  const watches = new PersonalFileWatches({store:f.store,emit:e=>events.push(e)});
  try {
    const detail = await watches.create(botId, 'Unused metadata watch prompt', f.file);
    const task = detail.tasks.find(t=>t.type==='watch')!;
    assert.ok(task.watchGrant?.grantId);
    assert.equal((await notices(f)).length, 0, 'grant baseline does not notify');

    writeFileSync(f.file, 'second and longer version\n');
    await waitFor(async()=> (await notices(f)).length === 1);
    const first = (await notices(f))[0]!;
    assert.equal(first.role, 'system');
    assert.match(first.text, /File contents were not read/);
    assert.ok(!first.text.includes('second and longer version'));

    writeFileSync(f.file, 'third version with more bytes\n');
    await waitFor(async()=> (await notices(f)).length === 2);
    const replacement = join(f.files, 'replacement.tmp');
    writeFileSync(replacement, 'atomic replacement with distinct bytes\n');
    rmSync(f.file);
    renameSync(replacement, f.file);
    await waitFor(async()=> (await notices(f)).length === 3);
    assert.ok(events.some((e:any)=>e.type==='conversation'&&e.botId===botId));
  } finally {
    watches.dispose();
    await f.cleanup();
  }
});

test('pause baselines resume; revoke closes and prevents later notices', async () => {
  const f = fixture();
  const botId = await bot(f);
  const watches = new PersonalFileWatches({store:f.store,emit:()=>undefined});
  try {
    const detail = await watches.create(botId, 'No model run', f.file);
    const task = detail.tasks.find(t=>t.type==='watch')!;
    writeFileSync(f.file, 'queued change while pausing\n');
    // Let fs.watch enqueue its debounce, then disarm before the queued callback
    // can begin metadata probing or deliver a notice.
    await new Promise(resolve=>setTimeout(resolve, 30));
    watches.disarm(task.id);
    await f.store.updateTask({botId,taskId:task.id,enabled:false});
    await new Promise(resolve=>setTimeout(resolve, 350));
    assert.equal((await notices(f)).length, 0);

    await f.store.updateTask({botId,taskId:task.id,enabled:true});
    await watches.reconcile();
    assert.equal((await notices(f)).length, 0, 'resume establishes a new baseline');
    writeFileSync(f.file, 'change after resume and longer\n');
    await waitFor(async()=> (await notices(f)).length === 1);

    await watches.revoke(botId, task.id);
    const probesAtRevoke = watches.diagnosticStats().metadataProbes;
    writeFileSync(f.file, 'after revoke must stay silent\n');
    await watches.reconcile();
    await new Promise(resolve=>setTimeout(resolve, 350));
    assert.equal((await notices(f)).length, 1);
    assert.equal(watches.diagnosticStats().activeWatches, 0);
    assert.equal(watches.diagnosticStats().metadataProbes, probesAtRevoke, 'revoked reconcile performs no metadata probes');
    const revoked = (await f.store.snapshot()).tasks.find(t=>t.id===task.id)!;
    assert.equal(revoked.enabled, false);
    assert.equal(revoked.watchGrant?.path, '');
    assert.equal(revoked.watchGrant?.state, 'revoked');
  } finally {
    watches.dispose();
    await f.cleanup();
  }
});

test('restart reconciles missed metadata change once and deduplicates repeated reconciliation', async () => {
  const f = fixture();
  const botId = await bot(f);
  const first = new PersonalFileWatches({store:f.store,emit:()=>undefined});
  try {
    await first.create(botId, 'No content access', f.file);
    first.dispose();
    writeFileSync(f.file, 'changed while service was stopped\n');
    const restarted = new PersonalFileWatches({store:f.store,emit:()=>undefined});
    try {
      await restarted.reconcile();
      assert.equal((await notices(f)).length, 1);
      assert.equal(restarted.diagnosticStats().activeWatches, 1);
      const count = restarted.diagnosticStats().metadataProbes;
      await restarted.reconcile();
      assert.equal((await notices(f)).length, 1, 'unchanged fingerprint does not duplicate notice');
      assert.ok(restarted.diagnosticStats().metadataProbes > count);
      await restarted.revoke(botId, (await f.store.snapshot()).tasks[0]!.id);
      const atRevoke = restarted.diagnosticStats().metadataProbes;
      writeFileSync(f.file, 'post revoke mutation\n');
      await restarted.reconcile();
      assert.equal(restarted.diagnosticStats().metadataProbes, atRevoke);
      assert.equal(restarted.diagnosticStats().events, 0, 'reconcile is independent of OS event delivery');
    } finally { restarted.dispose(); }
  } finally { first.dispose(); await f.cleanup(); }
});

test('parent directory substitution after grant is rejected', async () => {
  const f = fixture();
  const botId = await bot(f);
  const watches = new PersonalFileWatches({store:f.store,emit:()=>undefined});
  const parent = join(f.files, 'selected-parent');
  const moved = join(f.files, 'old-parent');
  mkdirSync(parent);
  const selected = join(parent, 'note.txt');
  writeFileSync(selected, 'initial\n');
  try {
    const detail = await watches.create(botId, 'No content access', selected);
    renameSync(parent, moved);
    mkdirSync(parent);
    writeFileSync(selected, 'replacement under substituted parent\n');
    await watches.reconcile();
    assert.equal(watches.diagnosticStats().activeWatches, 0);
    const task = (await f.store.snapshot()).tasks.find(item=>item.id===detail.tasks.find(t=>t.type==='watch')!.id)!;
    assert.equal(task.watchGrant?.state, 'error');
    assert.match(task.watchGrant?.error ?? '', /grant/i);
  } finally { watches.dispose(); await f.cleanup(); }
});

test('disarm fences a notice waiting behind the store mutation queue', async () => {
  const f = fixture();
  const botId = await bot(f);
  const watches = new PersonalFileWatches({store:f.store,emit:()=>undefined});
  try {
    const detail = await watches.create(botId, 'No content access', f.file);
    const task = detail.tasks.find(t=>t.type==='watch')!;
    const original = f.store.observeWatch.bind(f.store);
    let entered!: () => void;
    let release!: () => void;
    const inStore = new Promise<void>(resolve=>{entered=resolve;});
    const gate = new Promise<void>(resolve=>{release=resolve;});
    f.store.observeWatch = async (...args: Parameters<typeof f.store.observeWatch>) => {
      entered();
      await gate;
      return original(...args);
    };
    writeFileSync(f.file, 'wait behind persistent store mutation\n');
    await inStore;
    watches.disarm(task.id);
    release();
    await new Promise(resolve=>setTimeout(resolve, 100));
    assert.equal((await notices(f)).length, 0, 'store-level generation fence prevents stale notice persistence');
    assert.equal(watches.diagnosticStats().activeWatches, 0);
  } finally { watches.dispose(); await f.cleanup(); }
});

test('path traversal and credential-like targets are rejected; notice stays content-free', async () => {
  const f = fixture();
  const botId = await bot(f);
  const watches = new PersonalFileWatches({store:f.store,emit:()=>undefined});
  const parentTarget = join(f.files, '..', 'watch-traversal-target.txt');
  writeFileSync(parentTarget, 'private traversal fixture\n');
  const credential = join(f.files, 'credentials.txt');
  writeFileSync(credential, 'do-not-disclose-this-secret\n');
  try {
    const rawTraversal = `${f.files}\\..\\watch-traversal-target.txt`;
    await assert.rejects(()=>watches.create(botId, 'fixture', rawTraversal), /WATCH_PATH_DENIED/);
    await assert.rejects(()=>watches.create(botId, 'fixture', credential), /WATCH_PATH_DENIED/);
    assert.equal((await f.store.snapshot()).tasks.length,0);

    const detail = await watches.create(botId, 'fixture', f.file);
    writeFileSync(f.file, 'content-injection-marker-do-not-disclose\n');
    await waitFor(async()=> (await notices(f)).length === 1);
    const notice = (await notices(f))[0]!;
    assert.ok(!notice.text.includes('content-injection-marker-do-not-disclose'));
    assert.ok(!notice.text.includes('private traversal fixture'));
    assert.ok(!notice.text.includes('do-not-disclose-this-secret'));
    await watches.revoke(botId, detail.tasks.find(t=>t.type==='watch')!.id);
  } finally {
    watches.dispose();
    rmSync(parentTarget,{force:true});
    await f.cleanup();
  }
});

test('symlink or junction ancestor is rejected before a watch is granted', async (t) => {
  const f = fixture();
  const botId = await bot(f);
  const watches = new PersonalFileWatches({store:f.store,emit:()=>undefined});
  const real = join(f.files, 'real');
  const linked = join(f.files, 'linked');
  mkdirSync(real);
  writeFileSync(join(real,'note.txt'),'synthetic fixture');
  try {
    try { symlinkSync(real, linked, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch { t.skip('host does not permit creating a directory symlink/junction'); return; }
    await assert.rejects(()=>watches.create(botId,'fixture',join(linked,'note.txt')), /WATCH_LINK_DENIED/);
    assert.equal((await f.store.snapshot()).tasks.length,0);
  } finally {
    watches.dispose();
    await f.cleanup();
  }
});

test('legacy watch tasks never stat raw paths or enter the model dispatch lane', async () => {
  const task = {id:'legacy',botId:'b',type:'watch',enabled:true,activeRunToken:null,nextRun:new Date(0).toISOString(),schedule:{kind:'watch',path:'C:/untrusted/private.txt',everyMinutes:1}} as unknown as PersonalTask;
  let probes = 0, runs = 0;
  const scheduler = new PersonalScheduler({
    store: {dueTasks:()=>[task],snapshot:async()=>({tasks:[task]})} as unknown as PersonalStore,
    runtime: {run:async()=>{runs++;}} as unknown as never,
    emit:()=>undefined,
    watchMtime:async()=>{probes++;return 1;},
  });
  await scheduler.kick();
  assert.equal(await scheduler.runNow('b','legacy'), false);
  assert.equal(probes,0);
  assert.equal(runs,0);
  scheduler.stop();
});
