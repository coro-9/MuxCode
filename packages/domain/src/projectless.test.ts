import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROJECTLESS_PROJECT_ID,
  addConversation,
  blankRegistry,
  isProjectlessConversation,
  pruneEmptyConversations,
  validateRegistry,
} from './projects.js';

describe('projectless conversations (New Chat)', () => {
  it('creates conversations with no Project entry', () => {
    const reg = blankRegistry();
    const { registry: next, conversation } = addConversation(reg, PROJECTLESS_PROJECT_ID);
    assert.equal(conversation.projectId, PROJECTLESS_PROJECT_ID);
    assert.equal(next.projects.length, 0);
    assert.ok(isProjectlessConversation(conversation));
    assert.ok(!isProjectlessConversation({ projectId: 'something-else' }));
  });
  it('still rejects unknown project ids', () => {
    assert.throws(() => addConversation(blankRegistry(), 'missing'), /PROJECT_UNKNOWN/);
  });
  it('survives registry validation without a project', () => {
    const { registry } = addConversation(blankRegistry(), PROJECTLESS_PROJECT_ID, 'Chat');
    const repaired = validateRegistry(JSON.parse(JSON.stringify(registry)));
    assert.equal(repaired.conversations.length, 1);
    assert.ok(isProjectlessConversation(repaired.conversations[0]));
  });
  it('prunes only provably empty rows, idempotently', () => {
    const empty = addConversation(blankRegistry(), PROJECTLESS_PROJECT_ID, 'Empty').registry;
    const withMessage = addConversation(empty, PROJECTLESS_PROJECT_ID, 'Real');
    const used = {
      ...withMessage.registry,
      conversations: withMessage.registry.conversations.map((c, i) =>
        i === 1 ? { ...c, messages: [{ role: 'user', text: 'hi' }] } : c,
      ),
    };
    const first = pruneEmptyConversations(validateRegistry(JSON.parse(JSON.stringify(used))));
    assert.equal(first.pruned, 1);
    assert.equal(first.registry.conversations.length, 1);
    const second = pruneEmptyConversations(first.registry);
    assert.equal(second.pruned, 0);
  });
  it('keeps an unbound row that carries a durable first-send draft (F01)', () => {
    // The shared first-send lifecycle persists the accepted text as the row's
    // draft BEFORE provider/local binding. A bare row plus a non-empty draft
    // is durable user state — never a ghost to prune.
    const { registry: withRow, conversation } = addConversation(blankRegistry(), PROJECTLESS_PROJECT_ID, 'Chat');
    const seeded = {
      ...withRow,
      drafts: { [conversation.id]: 'the accepted first message' },
      draftRevisions: { [conversation.id]: 1 },
    };
    const kept = pruneEmptyConversations(validateRegistry(JSON.parse(JSON.stringify(seeded))));
    assert.equal(kept.pruned, 0);
    assert.equal(kept.registry.conversations.length, 1);
    assert.equal(kept.registry.drafts[conversation.id], 'the accepted first message');
    // A whitespace-only draft is not durable: the row still prunes and the
    // draft entry is dropped with it.
    const blank = {
      ...withRow,
      drafts: { [conversation.id]: '   ' },
      draftRevisions: { [conversation.id]: 1 },
    };
    const pruned = pruneEmptyConversations(validateRegistry(JSON.parse(JSON.stringify(blank))));
    assert.equal(pruned.pruned, 1);
    assert.equal(pruned.registry.drafts[conversation.id], undefined);
  });
});
