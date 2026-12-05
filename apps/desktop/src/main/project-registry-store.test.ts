import test from 'node:test';
import assert from 'node:assert/strict';
import { addConversation, addProject, blankRegistry, setDraft, updateConversation, type ProjectRegistry } from '@muse-code-desktop/domain/projects';
import { openProjectRegistry } from './project-registry-store.js';
import { metaResumeInput } from './meta-resume.js';

test('legacy Meta history is visible locally and cannot seed subsequent recovery, even after a restart', async () => {
  const {registry: empty, conversation} = addConversation(blankRegistry(), 'no-project', 'Synthetic Meta chat');
  const before = updateConversation(empty, conversation.id, {
    hostSessionId: 'old-native-session', metaResume: {previousHostSessionIds: ['older-session'], seedPending: true},
    messages: [{role: 'assistant', id: 'old', text: 'SYNTHETIC_PRIVATE', state: 'completed', at: '2026-01-01'}],
  });
  let data: ProjectRegistry = {...before, providerContextVersion: undefined, drafts: {[conversation.id]: 'existing draft'}};
  const store = {load: async () => ({data: {version: 1 as const, registry: data}}),
    save: async (value: {version: 1; registry: ProjectRegistry}) => {data = JSON.parse(JSON.stringify(value.registry));}};
  await assert.rejects(openProjectRegistry({...store, save: async () => {throw Error('write not available');}}));
  assert.equal(data.conversations[0].hostSessionId, 'old-native-session');
  const app = await openProjectRegistry(store);
  const saved = (await app.loadRegistry()).conversations[0];
  assert.equal(saved.id, conversation.id);
  assert.equal(saved.hostSessionId, undefined);
  assert.equal(saved.metaResume, undefined);
  assert.equal(saved.messages[0].text, 'SYNTHETIC_PRIVATE');
  assert.equal(saved.messages[0].localOnlyHistory, 'legacy');
  assert.equal(data.drafts[conversation.id], 'existing draft');
  await app.saveRegistry(updateConversation(data, conversation.id, {hostSessionId: 'clean-native-session',
    messages: [...saved.messages, {role: 'assistant', id: 'new', text: 'SYNTHETIC_CLEAN', state: 'completed', at: '2026-01-02'}]}));
  const restarted = (await (await openProjectRegistry(store)).loadRegistry()).conversations[0];
  assert.equal(restarted.hostSessionId, 'clean-native-session');
  const payload = JSON.stringify(metaResumeInput(restarted.messages, 'new question'));
  assert.match(payload, /SYNTHETIC_CLEAN/);
  assert.doesNotMatch(payload, /SYNTHETIC_PRIVATE/);
});

test('startup cleanup preserves live attachment-only creation through adoption and restart', async () => {
  const p = addProject(blankRegistry(), 'C:\\synthetic-project');
  const legacy = addConversation(p.registry, p.project.id);
  let data = { version: 1 as const, registry: legacy.registry };
  const store = { load: async () => ({ data: structuredClone(data) }), save: async (value: typeof data) => { data = structuredClone(value); } };
  const access = await openProjectRegistry(store);
  assert.equal((await access.loadRegistry()).conversations.length, 0);
  const created = addConversation(await access.loadRegistry(), p.project.id);
  await access.saveRegistry(created.registry);
  // MAIN selection/content and attachment scope each read after creation.
  for (let n = 0; n < 3; n++) assert.equal((await access.loadRegistry()).conversations[0]?.id, created.conversation.id);
  await access.saveRegistry(updateConversation(await access.loadRegistry(), created.conversation.id, { attachments: ['synthetic-file'] }));
  const reopened = await openProjectRegistry(store);
  assert.deepEqual((await reopened.loadRegistry()).conversations[0]?.attachments, ['synthetic-file']);
});

test('startup retains text drafts and history while pruning only legacy empty rows', async () => {
  const p = addProject(blankRegistry(), 'C:\\synthetic-project');
  const empty = addConversation(p.registry, p.project.id);
  const draft = addConversation(empty.registry, p.project.id);
  let registry = setDraft(draft.registry, draft.conversation.id, 'SYNTHETIC draft');
  const store = { load: async () => ({ data: { version: 1 as const, registry } }), save: async (value: { version: 1; registry: ProjectRegistry }) => { registry = value.registry; } };
  const access = await openProjectRegistry(store);
  assert.deepEqual((await access.loadRegistry()).conversations.map(c => c.id), [draft.conversation.id]);
  assert.equal((await access.loadRegistry()).drafts[draft.conversation.id], 'SYNTHETIC draft');
});
