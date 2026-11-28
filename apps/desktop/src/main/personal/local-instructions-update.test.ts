import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import { PersonalAgentRuntime } from './runtime.js';
import type { ProviderCoordinator } from '../providers/core.js';
import type { MuxBotLocalPort } from '../muxbot/invoker.js';

it('local Personal turns resend changed instructions and notes once, while unchanged context stays sent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'personal-instructions-'));
  const store = new PersonalStore(
    new JsonStore<{ version: 1; data: PersonalData }>(
      join(dir, 'personal-muxbot.json'),
      { version: 1, data: PERSONAL_BLANK },
    ),
    { id: (() => { let n = 0; return () => `local-${++n}`; })(), workspaceExists: async () => true },
  );
  const inputs: string[] = [];
  const local: MuxBotLocalPort = {
    ready: async () => ({ ok: true, reason: null }),
    turn: async (_projectId, text, threadId) => {
      inputs.push(text);
      return { id: threadId, messages: [{ role: 'assistant', text: 'Acknowledged.' }] };
    },
    approvals: () => [],
    decide: () => undefined,
  };
  const providers = { subscribe: () => () => undefined } as unknown as ProviderCoordinator;
  const runtime = new PersonalAgentRuntime({
    store,
    providers,
    local,
    localReady: local.ready,
    projectPathFor: async () => dir,
    sandboxRoot: join(dir, 'sandbox'),
    emit: () => undefined,
  });

  try {
    const created = await store.createBot({
      requestId: 'create-local', name: 'Notes bot', color: 'azure',
      engine: { kind: 'local' }, permissionPolicy: 'ask',
      instructions: 'Use concise answers.',
    });
    const botId = created.detail.bot.id;

    const send = async (requestId: string, text: string) => {
      const { turn } = await store.beginTurn({ botId, text, clientRequestId: requestId, source: 'chat' });
      await runtime.run(turn.id);
      assert.equal(store.turn(turn.id)?.status, 'completed');
    };

    await send('first', 'Tell me a short story.');
    assert.match(inputs[0]!, /Use concise answers\./);

    await store.updateBot({ botId, instructions: 'Use direct answers.', memoryNotes: ['The project is called Northstar.'] });
    await send('second', 'What should I remember?');
    assert.match(inputs[1]!, /Use direct answers\./);
    assert.match(inputs[1]!, /The project is called Northstar\./);
    assert.doesNotMatch(inputs[1]!, /Use concise answers\./);

    await store.updateBot({ botId, name: 'Renamed bot', color: 'rose' });
    await send('third', 'Give me one more answer.');
    assert.doesNotMatch(inputs[2]!, /Use direct answers\./);
    assert.doesNotMatch(inputs[2]!, /The project is called Northstar\./);

    await store.updateBot({ botId, instructions: '', memoryNotes: [] });
    await send('fourth', 'Continue without saved guidance.');
    assert.match(inputs[3]!, /Host context update: Custom instructions and remembered notes are now empty\./);
    await send('fifth', 'One more answer without saved guidance.');
    assert.doesNotMatch(inputs[4]!, /Host context update: Custom instructions and remembered notes are now empty\./);
  } finally {
    await runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
