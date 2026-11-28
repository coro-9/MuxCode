import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';

it('presentation paging and appending preserve full stored context after restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'history-retention-'));
  try {
    const file = join(dir, 'personal.json');
    const inner = new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: structuredClone(PERSONAL_BLANK) });
    const setup = new PersonalStore(inner);
    const { detail } = await setup.createBot({ requestId: 'fixture', name: 'Fixture', color: 'azure', engine: { kind: 'local' }, permissionPolicy: 'ask' });
    const data = await setup.snapshot();
    data.conversations[0]!.messages = Array.from({ length: 2000 }, (_, index) => ({ id: `fixture${index}`, botId: detail.bot.id, role: 'assistant', text: `complete ${index}`, at: '2026-10-18T00:00:00Z' }));
    await inner.save({ version: 1, data });
    const store = new PersonalStore(new JsonStore(file, { version: 1 as const, data: structuredClone(PERSONAL_BLANK) }));
    assert.equal((await store.presentationPage(detail.bot.id)).messages.length, 24);
    assert.equal((await store.metadata()).conversations[0]!.messages.length, 0);
    assert.equal((await store.snapshot()).conversations[0]!.messages.length, 2000);
    await store.appendAssistant(detail.bot.id, 'latest', null, null, null);
    const restarted = new PersonalStore(new JsonStore(file, { version: 1 as const, data: structuredClone(PERSONAL_BLANK) }));
    assert.equal((await restarted.detail(detail.bot.id)).messages.length, 2001);
    assert.equal((await restarted.detail(detail.bot.id)).messages[0]!.text, 'complete 0');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
