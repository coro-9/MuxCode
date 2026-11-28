// Ephemeral draft chat + committed-message detection (pure, chromium-free).
// A draft is never a persisted conversation row: provider/model switches in
// a draft mutate draft state only, and first Send commits exactly one row.

import type { ChatBackendId } from '../muxboost/chat-backend.js';

/** Display names for the cross-provider switch modal. */
export function providerDisplayName(id: ChatBackendId): string {
  switch (id) {
    case 'muse': return 'Meta Muse';
    case 'codex': return 'OpenAI Codex';
    case 'copilot': return 'GitHub Copilot';
    case 'kimi': return 'Kimi Code';
    case 'grok': return 'Grok Build';
    case 'muxboost-local': return 'MU-1';
  }
}

interface MessageLike {
  readonly role?: unknown;
  readonly text?: unknown;
}

/** True once a user or assistant message with real text is committed. */
export function hasCommittedMessages(
  conv: { readonly messages?: readonly MessageLike[] } | null | undefined,
): boolean {
  if (!conv?.messages) return false;
  return conv.messages.some(
    (m) =>
      (m.role === 'user' || m.role === 'assistant') &&
      typeof m.text === 'string' &&
      m.text.trim() !== '',
  );
}

interface ConversationLike {
  readonly messages?: readonly MessageLike[];
  readonly attachments?: readonly unknown[] | Record<string, unknown>;
  readonly provider?: unknown;
  readonly hostSessionId?: unknown;
  readonly localBackend?: unknown;
}

/**
 * Provably-empty legacy row (§08): zero user/assistant messages, zero tool
 * events (status messages count as activity), zero attachments, zero
 * approval-relevant state, and no provider-private session/resume id that
 * must be preserved. Anything else is left alone.
 */
export function isProvablyEmptyConversation(c: ConversationLike | null | undefined): boolean {
  if (!c) return false;
  if (c.provider !== undefined || c.hostSessionId !== undefined || c.localBackend !== undefined) {
    return false;
  }
  const attachments = Array.isArray(c.attachments)
    ? c.attachments
    : c.attachments && typeof c.attachments === 'object'
      ? Object.keys(c.attachments)
      : [];
  if (attachments.length > 0) return false;
  const messages = Array.isArray(c.messages) ? c.messages : [];
  // Any recorded message — including status/tool events — blocks pruning.
  return !messages.some(
    (m) => m && typeof m === 'object' && typeof (m as MessageLike).text === 'string' && ((m as MessageLike).text as string).trim() !== '',
  );
}
