// Composer/provider identity ownership law (beta.13.2, F03): the provider
// mark and model label shown on the composer belong to exactly one owner —
// the committed conversation OR the visible ephemeral draft, never a mix.
//
// A lingering draft can outlive navigation into a committed conversation
// (drafts are kept so "New Chat" restores them). While a committed
// conversation is the visible composer, that draft is dormant state and
// must never repaint the committed chat's provider/model identity,
// allowance context, or skill surface.
//
// Pure functions — unit-tested without a DOM.

import type { ChatBackendId } from '../muxboost/chat-backend.js';

export type CloudProviderId = 'muse' | 'codex' | 'copilot' | 'kimi' | 'grok';

export interface DraftIdentity {
  readonly providerId: ChatBackendId;
  readonly modelId: string;
}

export interface ProviderIdentity {
  readonly providerId?: unknown;
  readonly modelId?: unknown;
}

export interface ComposerSelection {
  readonly providerId: ChatBackendId;
  readonly modelId: string;
  readonly label: string;
}

function isCloudProviderId(v: unknown): v is CloudProviderId {
  return v === 'muse' || v === 'codex' || v === 'copilot' || v === 'kimi' || v === 'grok';
}

/**
 * The draft owns composer identity only while it is the visible composer —
 * i.e. no committed conversation object is selected. `hasCommitted` mirrors
 * the shell's draft render guard (`draftChat && !conv`).
 */
export function activeDraftIdentity(args: {
  readonly hasCommitted: boolean;
  readonly draft: DraftIdentity | null;
}): DraftIdentity | null {
  return args.hasCommitted ? null : args.draft;
}

/**
 * The composer trigger's provider/model selection for the current surface.
 * Order is ownership order: visible draft first (only reachable when no
 * committed conversation is shown), then the committed conversation's own
 * binding, then its persisted provider record, then the host session.
 * Global picker state is never consulted — a pending switch dialog cannot
 * repaint the trigger.
 */
export function resolveComposerSelection(input: {
  readonly activeDraft: DraftIdentity | null;
  readonly isLocal: boolean;
  readonly bindingProvider: ProviderIdentity | undefined;
  readonly convProvider: ProviderIdentity | undefined;
  /** True when a binding exists at all (host session or provider). */
  readonly hasBinding: boolean;
  readonly effectiveModel: string | null;
  readonly labelOf: (sel: {
    providerId: CloudProviderId;
    modelId: string;
  }) => string;
}): ComposerSelection | null {
  if (input.activeDraft) {
    const pid = input.activeDraft.providerId;
    if (pid === 'muxboost-local')
      return { providerId: 'muxboost-local', modelId: 'high', label: 'MU-1' };
    if (isCloudProviderId(pid)) {
      const sel = { providerId: pid, modelId: input.activeDraft.modelId };
      return { ...sel, label: input.labelOf(sel) };
    }
    return { providerId: pid as ChatBackendId, modelId: input.activeDraft.modelId, label: '' };
  }
  if (input.isLocal)
    return { providerId: 'muxboost-local', modelId: 'high', label: 'MU-1' };
  const bound = input.bindingProvider;
  if (bound !== undefined && isCloudProviderId(bound.providerId) && typeof bound.modelId === 'string') {
    const sel = { providerId: bound.providerId, modelId: bound.modelId };
    return { ...sel, label: input.labelOf(sel) };
  }
  const stored = input.convProvider;
  if (
    stored !== undefined &&
    isCloudProviderId(stored.providerId) &&
    typeof stored.modelId === 'string'
  ) {
    const sel = { providerId: stored.providerId, modelId: stored.modelId };
    return { ...sel, label: input.labelOf(sel) };
  }
  if (input.hasBinding && input.effectiveModel !== null) {
    const sel = { providerId: 'muse' as const, modelId: input.effectiveModel };
    return { ...sel, label: input.labelOf(sel) };
  }
  return null;
}
