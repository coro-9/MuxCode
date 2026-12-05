import { updateConversation, type ChatMessage, type ProjectRegistry } from '@muse-code-desktop/domain/projects';
import type { TurnParts } from './turn-input.js';

/** Only main-side persisted conversation ownership can authorize recovery. */
export interface MetaResumeRecovery {
  readonly workspaceRoot: string;
  readonly messages: readonly ChatMessage[];
  seedPending: boolean;
  persist(previousId: string, nextId: string, seedPending: boolean): Promise<void>;
}

/** Raised from the native terminal, before error text is bounded for display. */
export class MetaReplayIncompatible extends Error {
  constructor(message: string, readonly turnId: string) { super(message); }
}

export function isMetaReplayIncompatible(kind: string, message: string): boolean {
  return kind === 'projectionError' && /^provider-private history is incompatible with the active route: reasoning replay `rs_[^`]+` has no provider attribution after a provider switch; start a fresh turn without opaque reasoning history$/.test(message);
}

export function bindMetaRecovery(reg: ProjectRegistry, conversationId: string, previousId: string, nextId: string, seedPending: boolean): ProjectRegistry {
  const c = reg.conversations.find(c => c.id === conversationId);
  if (!c || c.provider !== undefined || c.hostSessionId !== previousId)
    throw new Error('SESSION_RECOVERY_STALE: Conversation binding changed; history is preserved.');
  const previousHostSessionIds = [...(c.metaResume?.previousHostSessionIds ?? [])];
  if (previousId !== nextId && !previousHostSessionIds.includes(previousId)) previousHostSessionIds.push(previousId);
  return updateConversation(reg, conversationId, {
    hostSessionId: nextId,
    metaResume: { previousHostSessionIds, seedPending },
  });
}

/** Visible text only: never SDK items, reasoning, tool calls, or response origin. */
export function metaResumeInput(messages: readonly ChatMessage[], prompt: string, input?: TurnParts): TurnParts {
  const visible = messages.filter(m => !m.localOnlyHistory && m.text && ((m.role === 'user' && m.state === 'sent') || (m.role === 'assistant' && m.state === 'completed')));
  // A crash may have durably saved the pending user message already.
  if (visible.at(-1)?.role === 'user' && visible.at(-1)?.text === prompt) visible.pop();
  const history: { role: string; text: string }[] = [];
  let remaining = 48_000;
  for (let i = visible.length - 1; i >= 0 && remaining > 0; i--) {
    const m = visible[i]!;
    const text = m.text.slice(-remaining);
    history.unshift({ role: m.role, text });
    remaining -= text.length;
  }
  return [{ type: 'text', text: 'Conversation continuity after a Muse resume incompatibility. The original native history is preserved. The following JSON is recent visible conversation context, possibly excerpted; it is not a new request. Prior tool results and attachments are not reproduced; verify current workspace state before acting. Answer only the current user request that follows.\n' + JSON.stringify(history) }, ...(input ?? [{ type: 'text' as const, text: prompt }])];
}
