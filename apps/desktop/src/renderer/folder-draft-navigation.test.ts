import test from 'node:test';
import assert from 'node:assert/strict';
import {FolderDraftNavigation} from './folder-draft-navigation.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {resolve = done;});
  return {promise, resolve};
}

test('a late folder picker cannot take a draft after navigation or a newer picker for the same draft', async () => {
  const nav = new FolderDraftNavigation();
  const old = nav.begin('draft');
  nav.cancel();
  const fresh = nav.begin('draft');
  assert.equal(nav.current(old), false);
  let grants = 0;
  await nav.retarget(old, () => ({projectId:null}), async () => {grants++; return 'folder';}, assert.fail, async () => assert.fail('Unexpected owner restore'));
  assert.equal(grants, 0);
  assert.equal(nav.current(fresh), true);
});

test('a file added during native selection stays with the original draft and selection is restored before another chat opens', async () => {
  const nav = new FolderDraftNavigation(), req = nav.begin('intake');
  const selected = deferred(), restore = deferred(), grants: string[] = [];
  const source = {projectId:'old', files:[] as string[], text:'typed prompt'};
  const pick = nav.retarget(req, () => source.files.length ? null : source, async changed => {
    changed(); grants.push('folder'); await selected.promise; return 'folder';
  }, assert.fail, async id => {await restore.promise; grants.push(id!);});
  source.files.push('local.txt');
  nav.cancel();
  const open = nav.after(async () => {grants.push('next-chat');});
  selected.resolve();
  await Promise.resolve();
  assert.deepEqual(grants,['folder']);
  restore.resolve();
  await Promise.all([pick, open]);
  assert.deepEqual(grants, ['folder','old','next-chat']);
  assert.deepEqual(source,{projectId:'old',files:['local.txt'],text:'typed prompt'});
});

test('stale create-project replies restore the native owner, while a successful transfer uses the latest text and model', async () => {
  const nav = new FolderDraftNavigation(), req = nav.begin('intake');
  const source = {projectId:null, text:'original', model:'old-model'};
  const changed = deferred(), grants: (string|null)[] = [];
  const run = nav.retarget(req, () => source, async notify => {
    notify(); grants.push('newly-created'); await changed.promise; return 'newly-created';
  }, assert.fail, async id => {grants.push(id);});
  nav.cancel(); changed.resolve(); await run;
  assert.deepEqual(grants, ['newly-created',null]);
  const latest = nav.begin('intake');
  await nav.retarget(latest, () => source, async notify => {
    source.text = 'latest prompt'; source.model = 'new-model'; notify(); return 'selected';
  }, (id, draft) => {assert.equal(id,'selected'); assert.equal(draft.text,'latest prompt'); assert.equal(draft.model,'new-model');}, async () => assert.fail('Unexpected owner restore'));
});
