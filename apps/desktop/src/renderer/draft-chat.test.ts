import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasCommittedMessages,
  isProvablyEmptyConversation,
  providerDisplayName,
} from './draft-chat.js';
import { planModelSelection } from './provider-switch.js';

describe('projectless provider switching', () => {
  it('requires confirmation before leaving a committed projectless conversation', () => {
    const result = planModelSelection({
      targetResolvable: true,
      selectionInFlight: false,
      museSameSession: false,
      alreadyOnModel: false,
      hasProject: false,
      hasConversation: true,
      hasCommittedMessages: true,
      hasUnsentMaterial: false,
      sameProvider: false,
    });
    assert.equal(result.action, 'confirm');
  });
});

describe('providerDisplayName', () => {
  it('names all backends', () => {
    assert.equal(providerDisplayName('muse'), 'Meta Muse');
    assert.equal(providerDisplayName('codex'), 'OpenAI Codex');
    assert.equal(providerDisplayName('copilot'), 'GitHub Copilot');
    assert.equal(providerDisplayName('muxboost-local'), 'MU-1');
  });
});

describe('hasCommittedMessages', () => {
  it('is false without real user/assistant text', () => {
    assert.equal(hasCommittedMessages(null), false);
    assert.equal(hasCommittedMessages({ messages: [] }), false);
    assert.equal(
      hasCommittedMessages({ messages: [{ role: 'status', text: 'Working…' }] }),
      false,
    );
    assert.equal(
      hasCommittedMessages({ messages: [{ role: 'user', text: '   ' }] }),
      false,
    );
  });
  it('is true once a message commits', () => {
    assert.equal(
      hasCommittedMessages({ messages: [{ role: 'user', text: 'hi' }] }),
      true,
    );
    assert.equal(
      hasCommittedMessages({ messages: [{ role: 'assistant', text: 'hello' }] }),
      true,
    );
  });
});

describe('isProvablyEmptyConversation', () => {
  it('prunes only provably empty rows', () => {
    assert.equal(
      isProvablyEmptyConversation({ messages: [], attachments: [] }),
      true,
    );
    assert.equal(
      isProvablyEmptyConversation({ messages: [{ role: 'user', text: 'hi' }] }),
      false,
    );
    assert.equal(
      isProvablyEmptyConversation({ messages: [{ role: 'status', text: 'Working…' }] }),
      false,
    );
    assert.equal(
      isProvablyEmptyConversation({ messages: [], attachments: [{ id: 'a' }] }),
      false,
    );
    assert.equal(
      isProvablyEmptyConversation({ messages: [], provider: { providerId: 'muse' } }),
      false,
    );
    assert.equal(
      isProvablyEmptyConversation({ messages: [], hostSessionId: 'h' }),
      false,
    );
    assert.equal(
      isProvablyEmptyConversation({ messages: [], localBackend: { kind: 'x' } }),
      false,
    );
    assert.equal(isProvablyEmptyConversation(null), false);
  });
});
