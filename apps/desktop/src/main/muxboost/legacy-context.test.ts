import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {IpcMain} from 'electron';
import {addConversation, blankRegistry, updateConversation} from '@muse-code-desktop/domain/projects';
import {registerMuxBoost} from './ipc.js';
import {LocalMemory, SummaryCache} from './memory.js';
import {atomicJson, shaText} from './owned-paths.js';
import {fenceLegacyProviderContext} from '../project-registry-store.js';

test('Inspect receives only post-upgrade messages and a neutral title for a migrated Coding chat', async () => {
  const {registry, conversation} = addConversation(blankRegistry(), 'no-project', 'PRIVATE_OLD_TITLE');
  const old = updateConversation(registry, conversation.id, {messages: [
    {id: 'old', role: 'assistant', state: 'completed', text: 'PRIVATE_OLD_OUTPUT', at: '2026-01-01'},
  ]});
  let saved = fenceLegacyProviderContext({...old, providerContextVersion: undefined});
  const app = registerMuxBoost({handle: () => {}} as unknown as IpcMain, {
    isPackaged: true, emit: () => {}, resolveProject: async () => {throw Error('no project');},
    registry: {loadRegistry: async () => saved, saveRegistry: async value => {saved = value;}},
  });
  try {
    assert.deepEqual((await app.inspectSource(conversation.id)).messages, []);
    const visible = saved.conversations[0].messages;
    saved = updateConversation(saved, conversation.id, {messages: [...visible,
      {id: 'new', role: 'assistant', state: 'completed', text: 'CLEAN_OUTPUT', at: '2026-01-02'}]});
    const source = await app.inspectSource(conversation.id);
    assert.match(JSON.stringify(source), /CLEAN_OUTPUT/);
    assert.doesNotMatch(JSON.stringify(source), /PRIVATE_OLD/);
    assert.equal(saved.conversations[0].messages[0].text, 'PRIVATE_OLD_OUTPUT');
  } finally { await app.dispose(); }
});

test('legacy task summaries and message-derived memories remain stored and cannot supplement new model prompts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'coding-history-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const memory = new LocalMemory(root);
  const source = {path:'file.txt', lineStart:1, lineEnd:1, hash:shaText('synthetic source')};
  const prior = {id:'old', projectId:'p', conversationId:'c', category:'FACT', text:'PRIVATE_MEMORY',
    sources:[{messageId:'old',hash:shaText('PRIVATE_MEMORY')}], createdAt:'2026-01-01', updatedAt:'2026-01-01',origin:'visible-evidence'};
  await atomicJson(root, 'memory/session.json', {version:1, items:[prior]});
  assert.equal((await memory.items())[0].text, 'PRIVATE_MEMORY');
  assert.deepEqual(await memory.snapshot('p','c'), []);
  await memory.addEvidence({projectId:'p',conversationId:'c',category:'FACT',text:'NEW_FACT',sources:[{messageId:'new',hash:shaText('NEW_FACT')}],origin:'visible-evidence'});
  assert.deepEqual((await memory.snapshot('p','c')).map(item=>item.text), ['NEW_FACT']);
  const cache = new SummaryCache(root);
  const oldKey = shaText(JSON.stringify(['p',null,source.path,source.hash,1,1,1,cache.identity]));
  const oldFile = `cache/summaries/${oldKey}.json`;
  await atomicJson(root, oldFile, {schema:1,model:cache.identity,projectId:'p',source,summary:'PRIVATE_CACHED_SUMMARY'});
  assert.equal(await cache.get('p',source), null);
  await cache.put('p',source,'NEW_SUMMARY');
  assert.equal((await cache.get('p',source))?.summary, 'NEW_SUMMARY');
  assert.match(await readFile(join(root,oldFile),'utf8'), /PRIVATE_CACHED_SUMMARY/);
});
