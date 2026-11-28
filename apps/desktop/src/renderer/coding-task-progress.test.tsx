import { it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { CodingTaskProgress, latestCodingTaskPlan } from './coding-task-progress.js';

const planTurn = (state: string, id: string, providerId: 'codex' | 'muse' = 'codex', generation = 4) => ({
  role: 'assistant' as const,
  state,
  work: [{
    invocationId: 'plan:native-turn', kind: 'generic' as const, title: 'Plan', state: 'running' as const,
    plan: [{ id: 'step-1', text: 'Inspect source', state: 'completed' as const }, { id: 'step-2', text: 'Fix issue', state: 'pending' as const }],
    providerId, conversationId: id, runId: 'run-1', generation,
  }],
});

it('selects the most recent plan only for the current conversation and connection generation', () => {
  const older = planTurn('completed', 'chat-1');
  const latestWithoutPlan = { role: 'status' as const, state: 'running', work: [] };
  assert.equal(latestCodingTaskPlan([older, { role: 'user', state: 'sent' }, latestWithoutPlan], 'chat-1', 4), null);
  assert.equal(latestCodingTaskPlan([older], 'chat-2', 4), null);
  assert.equal(latestCodingTaskPlan([older], 'chat-1', 5), null);
  assert.deepEqual(latestCodingTaskPlan([older], 'chat-1', 4)?.steps.map((step) => step.id), ['step-1', 'step-2']);
});

it('strikes only provider-completed steps and keeps failed turn state visible', () => {
  const plan = latestCodingTaskPlan([planTurn('failed', 'chat-1')], 'chat-1', 4)!;
  const html = renderToStaticMarkup(<CodingTaskProgress steps={plan.steps} turnState={plan.turnState} />);
  assert.match(html, /Turn failed/);
  assert.equal((html.match(/is-completed/g) ?? []).length, 1);
  assert.match(html, /data-state="pending"/);
  assert.match(html, /aria-expanded="true"/);
});

it('keeps stopped and incomplete plans visibly unfinished after cancellation', () => {
  const plan = latestCodingTaskPlan([planTurn('stopped', 'chat-1')], 'chat-1', 4)!;
  const html = renderToStaticMarkup(<CodingTaskProgress steps={plan.steps} turnState={plan.turnState} />);
  assert.match(html, /Turn stopped/);
  assert.match(html, /1 of 2 completed/);
  assert.equal((html.match(/is-completed/g) ?? []).length, 1);
  assert.match(html, /data-state="pending"/);
});
