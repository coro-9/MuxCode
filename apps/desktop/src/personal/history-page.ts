import type { PersonalMessage, PersonalTurn } from './contracts.js';

export const HISTORY_PAGE_SIZE = 24;
/** Presentation only: opaque message IDs remain stable when new replies arrive. */
export function historyPage(messages: readonly PersonalMessage[], turns: readonly PersonalTurn[], before?: string) {
  const end = before === undefined ? messages.length : messages.findIndex(message => message.id === before);
  if (end < 0) throw new Error('History cursor is no longer available. Reload the conversation.');
  const start = Math.max(0, end - HISTORY_PAGE_SIZE);
  const page = messages.slice(start, end);
  const ids = new Set(page.map(message => message.id));
  const turnIds = new Set(page.flatMap(message => message.turnId ? [message.turnId] : []));
  return {
    messages: page,
    turns: turns.filter(turn => turn.finishedAt === null || turnIds.has(turn.id) || ids.has(turn.userMessageId)),
    history: { before: start > 0 ? page[0]!.id : null, total: messages.length },
  };
}
