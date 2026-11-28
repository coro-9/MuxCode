import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';
import type { PersonalChoiceSource, PersonalDetail } from '../../personal/contracts.js';
export interface PendingMessage {
  choiceSource?: PersonalChoiceSource;
  reportContext?: import('../../personal/notices.js').StudioReportContextRef;
  attachments?: readonly AttachmentDescriptor[];
  botId: string; clientRequestId: string; text: string; at: string;
  status: 'submitting' | 'accepted' | 'failed' | 'stopping'; turnId?: string; error?: string;
}
export function pendingMatch(p: PendingMessage, detail: PersonalDetail) {
  if (p.botId !== detail.bot.id) return undefined;
  return detail.messages.find(m => m.role === 'user' && (m.clientRequestId === p.clientRequestId ||
    (p.turnId !== undefined && detail.turns.some(t => t.id === p.turnId && t.userMessageId === m.id))));
}
export function pendingSettled(p: PendingMessage, detail: PersonalDetail): boolean {
  const message = pendingMatch(p, detail);
  return !!message && detail.turns.some(t => t.userMessageId === message.id && t.finishedAt !== null);
}
