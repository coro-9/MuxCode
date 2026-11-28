import type {ConversationEntry,ConversationListEntry} from '@muse-code-desktop/shared-contracts';
/** Metadata projection only. Other registry/history APIs remain outside compromise isolation. */
export function conversationListMetadata(rows:readonly ConversationEntry[]):readonly ConversationListEntry[]{
 return rows.slice(0,5000).map(c=>({id:c.id,projectId:c.projectId,title:c.title,createdAt:c.createdAt,updatedAt:c.updatedAt,lastActivityAt:c.lastActivityAt,pinned:c.pinned,archived:c.archived,messageCount:c.messages.length,attachmentCount:c.attachments.length}));
}
/** Runtime binding is a MAIN host fact, never an editable renderer conversation field. */
export function assertRendererConversationPatch(patch:unknown):void{
 if(patch&&typeof patch==='object'&&Object.prototype.hasOwnProperty.call(patch,'hostSessionId'))throw Error('CONVERSATION_HOST_BINDING_MAIN_ONLY');
}
