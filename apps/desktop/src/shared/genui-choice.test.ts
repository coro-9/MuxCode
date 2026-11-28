import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateChoiceDraft } from './genui-choice.js';

const spec = { version: 1, id: 'recommendation', blocks: [
  { id: 'choose', type: 'choice', mode: 'multiple', prompt: 'What should I explain?', options: [
    { id: 'cost', label: 'Compare cost', actionText: 'Use the supplied figures' },
    { id: 'risk', label: 'Review risks' },
    { id: 'summary', label: 'Give a summary' },
  ] },
] };
const messageId = 'assistant-message-9';
const text = 'Before\n\n```mux-view\n' + JSON.stringify(spec) + '\n```\nAfter';
const source = { messageId, viewId: `${messageId}:${spec.id}`, blockId: 'choose', optionIds: ['risk', 'cost'], botRevision: 4 };

describe('canonical GenUI choice draft admission', () => {
  it('recomputes stable, inert composer text from the persisted view in view order', () => {
    assert.equal(validateChoiceDraft(text, source, 4), 'What should I explain?\n\nSelected answers:\n- Compare cost — Use the supplied figures\n- Review risks');
  });
  it('rejects stale revisions, message/view mismatches, missing blocks, and invalid options', () => {
    assert.equal(validateChoiceDraft(text, { ...source, botRevision: 3 }, 4), null);
    assert.equal(validateChoiceDraft(text, { ...source, viewId: 'other:recommendation' }, 4), null);
    assert.equal(validateChoiceDraft(text, { ...source, messageId: 'other' }, 4), null);
    assert.equal(validateChoiceDraft(text, { ...source, blockId: 'missing' }, 4), null);
    assert.equal(validateChoiceDraft(text, { ...source, optionIds: ['risk', 'run-tool'] }, 4), null);
    assert.equal(validateChoiceDraft(text, { ...source, optionIds: ['risk', 'risk'] }, 4), null);
    assert.equal(validateChoiceDraft(text, { ...source, optionIds: [] }, 4), null);
    assert.equal(validateChoiceDraft('plain response', source, 4), null);
  });
  it('enforces single-selection cardinality from the current block', () => {
    const singleText = '```mux-view\n' + JSON.stringify({ version: 1, id: 'single', blocks: [{ id: 'answer', type: 'choice', mode: 'single', prompt: 'Pick one', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }] }) + '\n```';
    const single = { messageId, viewId: `${messageId}:single`, blockId: 'answer', optionIds: ['a'], botRevision: 1 };
    assert.equal(validateChoiceDraft(singleText, single, 1), 'Pick one\n\nSelected answer:\n- A');
    assert.equal(validateChoiceDraft(singleText, { ...single, optionIds: ['a', 'b'] }, 1), null);
  });
});
