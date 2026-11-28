import { it } from 'node:test';
import assert from 'node:assert/strict';
import { historyPage, HISTORY_PAGE_SIZE } from './history-page.js';
import type { PersonalDetail, PersonalMessage } from './contracts.js';
import { mergeHistory, readHistoryUpdate } from '../renderer/personal/state.js';
import { historyRange } from '../renderer/personal/history-window.js';

const messages: PersonalMessage[] = Array.from({ length: 2000 }, (_, index) => ({ id: `m${index}`, botId: 'bot-a', role: 'assistant', text: index === 1976 ? 'العربية🙂'.repeat(5000) : `answer ${index}`, at: '2026-10-18T00:00:00Z' }));
it('pages all 2000 stable IDs once despite a concurrent append, retaining complete Unicode messages', () => {
  const latest = historyPage(messages, []);
  assert.equal(latest.messages.length, HISTORY_PAGE_SIZE);
  assert.equal(latest.messages[0]!.text, messages[1976]!.text);
  const next = [...messages, { ...messages[0]!, id: 'new' }];
  let cursor = latest.history.before;
  const seen = [...latest.messages.map(message => message.id)];
  while (cursor) { const page = historyPage(next, [], cursor); seen.unshift(...page.messages.map(message => message.id)); cursor = page.history.before; }
  assert.deepEqual(seen, messages.map(message => message.id));
  assert.equal(new Set(seen).size, 2000);
});
it('empty history and missing cursor are explicit, and active/linked turns stay attached', () => {
  assert.deepEqual(historyPage([], []).history, { before: null, total: 0 });
  assert.throws(() => historyPage(messages, [], 'missing'), /cursor/);
  const turns = [{ id: 'active', userMessageId: 'unloaded', finishedAt: null }, { id: 'linked', userMessageId: 'm1999', finishedAt: 'done' }, { id: 'old', userMessageId: 'm1', finishedAt: 'done' }] as unknown as Parameters<typeof historyPage>[1];
  assert.deepEqual(historyPage(messages, turns).turns.map(turn => turn.id), ['active', 'linked']);
});
it('page merging deduplicates snapshots and never accepts another bot', () => {
  const first = { bot: { id: 'bot-a' }, ...historyPage(messages, []) } as unknown as PersonalDetail;
  const older = { ...first, ...historyPage(messages, [], first.history!.before!) };
  const merged = mergeHistory(first, older, true);
  const refreshed = mergeHistory(merged, first, false);
  assert.equal(refreshed.messages.length, 48);
  assert.equal(refreshed.messages.at(-1), first.messages.at(-1));
  assert.equal(refreshed.history!.before, older.history!.before);
  assert.equal(mergeHistory(first, { ...older, bot: { ...older.bot, id: 'foreign' } }, true), first);
});
it('measured window stays bounded even with thousands of tiny rows', () => {
  const offsets = Array.from({ length: 2001 }, (_, index) => index * 2);
  for (const top of [0, 1000, 3500]) { const range = historyRange(offsets, top, 800); assert.ok(range.end - range.start <= 48); assert.ok(range.start >= 0 && range.end <= 2000); }
});
it('a burst larger than one page bridges the gap without dropping already loaded history', async () => {
  const prior = { bot: { id: 'bot-a' }, ...historyPage(messages, []) } as unknown as PersonalDetail;
  const next = [...messages, ...Array.from({ length: 60 }, (_, i) => ({ ...messages[0]!, id: `new${i}` }))];
  const requested: Array<string | undefined> = [];
  const api = { historyPage: async (_botId: string, cursor?: string) => { requested.push(cursor); return { ok: true, value: { ...prior, ...historyPage(next, [], cursor) } }; } } as unknown as Parameters<typeof readHistoryUpdate>[0];
  const update = await readHistoryUpdate(api, 'bot-a', prior);
  assert.equal(update.ok, true);
  if (!update.ok) return;
  const merged = mergeHistory(prior, update.value, false);
  assert.deepEqual(merged.messages.map(message => message.id), next.slice(-84).map(message => message.id));
  assert.equal(requested.length, 3);
  assert.equal(merged.history!.before, prior.history!.before);
});
it('terminal snapshots clear missing active turns and delayed older pages cannot revive them', () => {
  const running = { id: 'turn', finishedAt: null, status: 'running' } as unknown as PersonalDetail['turns'][number];
  const base = { bot: { id: 'bot-a' }, messages: [], turns: [running], history: { before: 'm1', total: 1 } } as unknown as PersonalDetail;
  const finished = { ...base, turns: [{ ...running, finishedAt: 'done', status: 'completed' as const }] };
  assert.equal(mergeHistory(finished, base, true).turns[0]!.finishedAt, 'done');
  const missing = mergeHistory(base, { ...base, turns: [] }, false);
  assert.equal(missing.turns.length, 0);
  assert.equal(mergeHistory(missing, base, true).turns.length, 0);
});
