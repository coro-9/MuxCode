import test from 'node:test';
import assert from 'node:assert/strict';
import { MuxBotRunner } from './runner.js';

test('Stop during Jev choice reaches its signal and fences late usage, activity and dispatch', async () => {
  const controller = new AbortController();
  let finish!: (value: unknown) => void, received: AbortSignal | undefined;
  let effects = 0;
  const runner = new MuxBotRunner({
    coordinator: { choose: (_input: unknown, signal: AbortSignal) => { received = signal; return new Promise(resolve => { finish = resolve; }); } },
    store: new Proxy({}, { get: () => () => { effects++; throw Error('unexpected persistence'); } }),
    emit: () => { effects++; },
  } as never);
  const work = (runner as unknown as { jevChoose(...args: unknown[]): Promise<unknown> }).jevChoose(
    { projectId: 'fixture-project', controller, detail: { offices: [], bots: [{ id: 'fixture-bot', name: 'Fixture', roleId: 'worker' }] } },
    { id: 'fixture-job', objective: 'Fixture decision', route: [] },
    { stepId: 'fixture-step', choiceKey: 'target-worker', offeredIds: ['fixture-bot'] },
  );
  assert.equal(received, controller.signal);
  controller.abort();
  finish({ choice: 'fixture-bot', confidence: 0.9, model: 'jev-latest', latencyMs: 1, inputTokens: null, outputTokens: null });
  await assert.rejects(work);
  assert.equal(effects, 0);
});
