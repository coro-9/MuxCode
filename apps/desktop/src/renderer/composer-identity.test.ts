import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeDraftIdentity,
  resolveComposerSelection,
} from './composer-identity.js';

const labelOf = (sel: { providerId: string; modelId: string }) =>
  `${sel.providerId}:${sel.modelId}`;

describe('composer identity ownership (F03, beta.13.2)', () => {
  it('a committed Copilot conversation keeps Copilot while a Meta draft exists', () => {
    const active = activeDraftIdentity({
      hasCommitted: true,
      draft: { providerId: 'muse', modelId: 'muse-spark-1.3' },
    });
    assert.equal(active, null);
    const sel = resolveComposerSelection({
      activeDraft: active,
      isLocal: false,
      bindingProvider: { providerId: 'copilot', modelId: 'auto' },
      convProvider: { providerId: 'copilot', modelId: 'auto' },
      hasBinding: true,
      effectiveModel: 'auto',
      labelOf,
    });
    assert.equal(sel?.providerId, 'copilot');
    assert.equal(sel?.label, 'copilot:auto');
  });

  it('a committed OpenAI conversation keeps OpenAI while a MU-1 draft exists', () => {
    const active = activeDraftIdentity({
      hasCommitted: true,
      draft: { providerId: 'muxboost-local', modelId: 'high' },
    });
    const sel = resolveComposerSelection({
      activeDraft: active,
      isLocal: false,
      bindingProvider: { providerId: 'codex', modelId: 'gpt-5.3-codex' },
      convProvider: { providerId: 'codex', modelId: 'gpt-5.3-codex' },
      hasBinding: true,
      effectiveModel: 'gpt-5.3-codex',
      labelOf,
    });
    assert.equal(sel?.providerId, 'codex');
  });

  it('the visible draft owns the composer when no committed conversation is selected', () => {
    const active = activeDraftIdentity({
      hasCommitted: false,
      draft: { providerId: 'muse', modelId: 'muse-spark-1.3' },
    });
    const sel = resolveComposerSelection({
      activeDraft: active,
      isLocal: false,
      bindingProvider: undefined,
      convProvider: undefined,
      hasBinding: false,
      effectiveModel: null,
      labelOf,
    });
    assert.equal(sel?.providerId, 'muse');
    assert.equal(sel?.label, 'muse:muse-spark-1.3');
  });

  it('an MU-1 draft shows MU-1; a committed local conversation shows MU-1 without a draft', () => {
    const draftSel = resolveComposerSelection({
      activeDraft: { providerId: 'muxboost-local', modelId: 'high' },
      isLocal: false,
      bindingProvider: undefined,
      convProvider: undefined,
      hasBinding: false,
      effectiveModel: null,
      labelOf,
    });
    assert.equal(draftSel?.providerId, 'muxboost-local');
    assert.equal(draftSel?.label, 'MU-1');
    const localSel = resolveComposerSelection({
      activeDraft: null,
      isLocal: true,
      bindingProvider: undefined,
      convProvider: undefined,
      hasBinding: true,
      effectiveModel: null,
      labelOf,
    });
    assert.equal(localSel?.providerId, 'muxboost-local');
  });

  it('committed conversations derive from their persisted provider record when unbound', () => {
    const sel = resolveComposerSelection({
      activeDraft: null,
      isLocal: false,
      bindingProvider: undefined,
      convProvider: { providerId: 'copilot', modelId: 'auto' },
      hasBinding: false,
      effectiveModel: null,
      labelOf,
    });
    assert.equal(sel?.providerId, 'copilot');
    assert.equal(sel?.label, 'copilot:auto');
  });

  it('mark and label stay consistent: provider and label come from the same selection', () => {
    // Switching A -> draft -> A restores A's true identity: when the
    // committed conversation is selected again the draft is dormant.
    const committed = resolveComposerSelection({
      activeDraft: activeDraftIdentity({
        hasCommitted: true,
        draft: { providerId: 'muse', modelId: 'muse-spark-1.3' },
      }),
      isLocal: false,
      bindingProvider: { providerId: 'copilot', modelId: 'auto' },
      convProvider: { providerId: 'copilot', modelId: 'auto' },
      hasBinding: true,
      effectiveModel: 'auto',
      labelOf,
    });
    assert.equal(committed?.providerId, 'copilot');
    assert.ok(committed?.label.startsWith('copilot:'));
    const draft = resolveComposerSelection({
      activeDraft: activeDraftIdentity({
        hasCommitted: false,
        draft: { providerId: 'muse', modelId: 'muse-spark-1.3' },
      }),
      isLocal: false,
      bindingProvider: { providerId: 'copilot', modelId: 'auto' },
      convProvider: { providerId: 'copilot', modelId: 'auto' },
      hasBinding: true,
      effectiveModel: 'auto',
      labelOf,
    });
    assert.equal(draft?.providerId, 'muse');
    assert.ok(draft?.label.startsWith('muse:'));
  });
});
