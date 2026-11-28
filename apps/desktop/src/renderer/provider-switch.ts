// MUX-04 provider-switch decision (pure, chromium-free).
// Different provider => new conversation/session by default. History, draft,
// attachments, approvals, permissions, and run bindings are all keyed by
// conversation ID, so the plan below can never carry them across: it only
// decides WHETHER a new conversation starts and whether the user must
// confirm first. No context transfer without explicit user action.

import type { ProviderId } from '@muse-code-desktop/shared-contracts';

export interface SwitchInput {
  /** Target resolves in the provider's CURRENT live catalog (else noop). */
  readonly targetResolvable: boolean;
  /** Another selection already in flight (else noop). */
  readonly selectionInFlight: boolean;
  /** Open conversation is a Muse session and target is a Muse model. */
  readonly museSameSession: boolean;
  /** Already on this exact provider model (dismiss: just close). */
  readonly alreadyOnModel: boolean;
  readonly hasProject: boolean;
  readonly hasConversation: boolean;
  /** Committed user/assistant message exists (cross-provider needs confirm). */
  readonly hasCommittedMessages: boolean;
  /** Unsent draft and/or staged attachments in the current conversation. */
  readonly hasUnsentMaterial: boolean;
  readonly sameProvider: boolean;
}

export type SwitchAction =
  | 'noop'
  | 'apply-model'
  | 'dismiss'
  | 'missing-project'
  | 'confirm'
  | 'start';

export interface SwitchPlan {
  readonly action: SwitchAction;
  readonly sameProvider: boolean;
}

/**
 * Decide what a picker selection does.
 * - Same provider after commit stays in the SAME conversation (apply-model):
 *   no popup, no new chat, provider-native session semantics preserved.
 * - Cross-provider after a committed message asks first (confirm): Cancel
 *   keeps everything, Start New Chat opens ONE ephemeral draft. No
 *   provider-private state is ever transferred.
 * - Cross-provider on an empty row starts immediately without nagging.
 * `confirm` means: ask first, then open a draft — the committed draft and
 * attachments stay in the old conversation either way.
 */
export function planModelSelection(input: SwitchInput): SwitchPlan {
  if (input.selectionInFlight || !input.targetResolvable) {
    return { action: 'noop', sameProvider: input.sameProvider };
  }
  if (input.alreadyOnModel) {
    return { action: 'dismiss', sameProvider: input.sameProvider };
  }
  if (input.museSameSession || input.hasConversation && input.sameProvider) {
    return { action: 'apply-model', sameProvider: input.sameProvider };
  }
  if (input.hasConversation && !input.sameProvider && input.hasCommittedMessages) {
    return { action: 'confirm', sameProvider: input.sameProvider };
  }
  if (!input.hasProject) {
    return { action: 'missing-project', sameProvider: input.sameProvider };
  }
  return { action: 'start', sameProvider: input.sameProvider };
}

/** Dialog copy variant: cross-provider switches name the provider boundary. */
export function switchDialogKind(sameProvider: boolean): 'provider' | 'new-conversation' {
  return sameProvider ? 'new-conversation' : 'provider';
}
