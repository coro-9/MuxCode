import { randomUUID,createHash } from 'node:crypto';
import {conversationOperation,conversationCommit} from '../conversation-operation.js';
import { setDraft, type ConversationEntry, type ProjectRegistry } from '@muse-code-desktop/domain/projects';
import { isLocalConversation, localAvailability } from '../../muxboost/chat-backend.js';
import type { LocalThread,LocalMessage,LocalOriginalSubmission } from '../../muxboost/contracts.js';
import type {MessageFiles} from '../message-files.js';
import {redactSecrets} from './safety.js';
import { atomicJson, readJson } from './owned-paths.js';
import { productToLocalPolicy } from '../providers/approval-modes.js';
import type { MuxBoostService } from './service.js';

export interface LocalRegistry {
  loadRegistry(): Promise<ProjectRegistry>;
  saveRegistry(registry: ProjectRegistry): Promise<void>;
}
/** Created only by the guarded MAIN route; renderer arguments are overwritten. */
export interface LocalOriginalAuthority {owner:string;projectId:string|null;epoch:string;check:()=>void}
/** Registry stores navigation metadata. LocalChats remains the transcript authority. */
export class MainLocalChat {
  private active?: {id:string;controller:AbortController};
  private importing?: Promise<void>;
  readonly importWarnings: string[] = [];
  constructor(readonly service: MuxBoostService, readonly registry: LocalRegistry, readonly files?:MessageFiles) {}
  private entry(thread: LocalThread): ConversationEntry {
    const at = thread.messages[0]?.at ?? new Date().toISOString();
    return {
      id: thread.id, projectId: thread.projectId ?? 'muxboost-no-project',
      localBackend: {kind: 'muxboost-local', modelId: 'high', threadId: thread.id},
      title: thread.messages.find(m => m.role === 'user')?.text.slice(0, 72) || 'MU-1',
      ...(thread.messages.some(m => m.localOnlyHistory) ? {legacyContext: true as const} : {}),
      createdAt: at, updatedAt: at, lastActivityAt: thread.messages.at(-1)?.at ?? at,
      pinned: false, archived: false, messages: [], attachments: [],
    };
  }
  async importLegacy(): Promise<void> {
    this.importing ??= this.importOnce().catch(error => { this.importing = undefined; throw error; });
    return this.importing;
  }
  private async importOnce(): Promise<void> {
    const initial = await this.registry.loadRegistry();
    let imported: string[] = [];
    try {
      const saved = await readJson(this.service.root, 'main-chat-import.json', 200_000) as { imported: string[] };
      if (!Array.isArray(saved.imported) || saved.imported.some(id => typeof id !== 'string')) throw Error('IMPORT_MARKER_SCHEMA');
      imported = saved.imported;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.importWarnings.push('Local import index is unreadable; original conversations are preserved.');
        return;
      }
    }
    for (const projectId of [null, ...initial.projects.map(p => p.id)]) {
      try {
        const thread = await this.service.chats.load(projectId);
        if (!thread.messages.length || imported.includes(thread.id)) continue;
        const reg = await this.registry.loadRegistry();
        const existing = reg.conversations.find(c => c.id === thread.id);
        if (existing && !isLocalConversation(existing)) throw Error('LOCAL_ID_COLLISION');
        if (!existing) {
          await this.service.chats.save(thread, true);
          await this.registry.saveRegistry({...reg, conversations: [...reg.conversations, this.entry(thread)]});
        }
        imported.push(thread.id);
        await atomicJson(this.service.root, 'main-chat-import.json', {version: 1, imported});
      } catch {
        this.importWarnings.push(`A legacy local conversation could not be imported (${projectId ?? 'no project'}). Its original file is preserved.`);
      }
    }
  }
  async create(projectId: string | null, draft?: unknown): Promise<ConversationEntry> {
    const reason = localAvailability(await this.service.snapshot());
    if (reason) throw Error(reason);
    if (projectId) await this.service.resolveProject(projectId);
    if (draft !== undefined && draft !== null && (typeof draft !== 'string' || draft.length > 100_000))
      throw Error('INVALID_DRAFT');
    const thread: LocalThread = {id: randomUUID(), projectId, messages: []};
    await this.service.chats.save(thread, true);
    // beta.13.1 (F01): accepted first-send text is persisted as the draft in
    // the same atomic registry write as the conversation row.
    const loaded = await this.registry.loadRegistry(), entry = this.entry(thread);
    let reg: ProjectRegistry = {...loaded, conversations: [...loaded.conversations, entry]};
    if (typeof draft === 'string' && draft !== '')
      reg = setDraft(reg, entry.id, draft);
    await this.registry.saveRegistry(reg);
    return entry;
  }
  async owner(id: string): Promise<ConversationEntry> {
    const scope=conversationOperation();if(scope){scope.check();if(scope.owner!==id)throw Error('LOCAL_CONVERSATION_OWNERSHIP');}
    const c = (await this.registry.loadRegistry()).conversations.find(c => c.id === id);
    scope?.check();
    if (!c || (scope&&scope.project!==(c.projectId==='muxboost-no-project'?null:c.projectId)) || !isLocalConversation(c) || c.provider || c.hostSessionId || c.localBackend?.threadId !== id) throw Error('LOCAL_CONVERSATION_OWNERSHIP');
    return c;
  }
  /**
   * Restart hydration (beta.12.1): the registry's persisted product
   * approvalMode is canonical. The in-memory Host authority policy is a
   * runtime cache — reseeded here on every open/send so a sidecar
   * unload/reload or app restart never resets the mode to Ask. Never
   * inferred from whether an Approval Card is pending.
   */
  private hydrateApprovalPolicy(entry: ConversationEntry): void {
    const persisted = entry.approvalMode ?? 'ask';
    const mapped = productToLocalPolicy(persisted);
    if (this.service.actions.policyOf(entry.id) !== mapped) {
      this.service.actions.setPolicy(entry.id, mapped);
    }
  }
  async open(id: string, issueSubmission = false): Promise<LocalThread> {
    const c = await this.owner(id);
    this.hydrateApprovalPolicy(c);
    const thread=await this.recoverReservation(c,()=>conversationOperation()?.check(),issueSubmission);
    await this.owner(id);
    if(thread.messages.some(m=>m.originalSubmission?.pendingRegistryCleanup)){
      try{await this.settleOriginals(thread,()=>conversationOperation()?.check());}
      catch{await this.owner(id);/* Preserve the receipt and pending state; actions verify availability. */}
    }
    return thread;
  }
  private async recoverReservation(c:ConversationEntry,check:()=>void,issueSubmission=false):Promise<LocalThread>{
    return conversationCommit(async()=>{
      check();await this.owner(c.id);check();
      const thread=await this.service.chats.load(c.projectId==='muxboost-no-project'?null:c.projectId,c.id);check();
      if(thread.pendingOriginalReservation){
        if(!this.files)throw Error('LOCAL_ORIGINAL_STORE_UNAVAILABLE');
        this.files.releaseLocalPending(thread,check);check();delete thread.pendingOriginalReservation;
        await this.service.chats.save(thread,true,check);
      }
      await this.files?.reconcileLocal(thread,check);check();
      if(issueSubmission&&!thread.submissionCursor){
        thread.submissionCursor={generation:randomUUID(),nextSequence:1,nextId:randomUUID()};
        await this.service.chats.save(thread,true,check);
      }
      return thread;
    });
  }
  private async settleOriginals(thread:LocalThread,check:()=>void):Promise<void>{
    await conversationCommit(async()=>{
      check();await this.owner(thread.id);check();
      const latest=await this.service.chats.load(thread.projectId,thread.id);check();
      const pending=latest.messages.filter(m=>m.originalSubmission?.pendingRegistryCleanup);
      if(!pending.length){Object.assign(thread,latest);return;}
      // If any original is missing/changed, preserve pending state; file actions
      // separately report unavailable. Reopen never retries extraction or inference.
      if(!this.files)throw Error('LOCAL_ORIGINAL_STORE_UNAVAILABLE');
      for(const m of pending)this.files.verifyLocal(thread.id,m,check);
      const reg=await this.registry.loadRegistry();check();const c=reg.conversations.find(c=>c.id===thread.id);if(!c)throw Error('LOCAL_CONVERSATION_OWNERSHIP');
      const ids=pending.flatMap(m=>(m.attachmentReceipts??[]).map(r=>r.id));
      const draft=reg.drafts[thread.id]??'';
      const last=pending.at(-1)!;
      await this.registry.saveRegistry({...reg,conversations:reg.conversations.map(row=>row.id===thread.id?{...row,attachments:row.attachments.filter(id=>!ids.includes(id)),title:(row.title==='MU-1'||row.title==='High Performance')&&last.text.trim()?last.text.slice(0,72):row.title,lastActivityAt:last.at,updatedAt:new Date().toISOString()}:row),drafts:{...reg.drafts,[thread.id]:pending.some(m=>m.text===draft)?'':draft}});
      check();for(const m of pending)m.originalSubmission!.pendingRegistryCleanup=false;
      await this.service.chats.save(latest,true,check);
      Object.assign(thread,latest);
    });
  }
  async stop(id:string):Promise<void> {
    await this.owner(id);
    if(this.active?.id===id)this.active.controller.abort();
  }
  async send(id: string, text: string, skillSlugs?: string[], submission?:unknown, authority?:LocalOriginalAuthority): Promise<LocalThread> {
    if(this.active)throw Error('A local task is already running.');
    const request={id,controller:new AbortController()};this.active=request;
    try {
    const c = await this.owner(id);
    if(submission!==undefined)return await this.sendOriginals(c,text,skillSlugs,submission,authority,request.controller.signal);
    const reason = localAvailability(await this.service.snapshot());
    if (reason) throw Error(reason);
    request.controller.signal.throwIfAborted();
    this.hydrateApprovalPolicy(c);
    const thread = await this.service.chat(c.projectId === 'muxboost-no-project' ? null : c.projectId, text, id, request.controller.signal, skillSlugs);
    await conversationCommit(async()=>{
    const reg = await this.registry.loadRegistry();
    // Deleting a conversation while a run settles never recreates it.
    await this.registry.saveRegistry({...reg, conversations: reg.conversations.map(row => row.id === id ? {
      ...row, title: row.title === 'High Performance' || row.title === 'MU-1' ? text.slice(0,72) : row.title,
      lastActivityAt: thread.messages.filter(m => m.role === 'user').at(-1)?.at ?? row.lastActivityAt,
      updatedAt: new Date().toISOString(),
    } : row)});
    });
    return thread;
    } finally {if(this.active===request)this.active=undefined;}
  }
  /** A fixed-size MAIN ticket fence replaces growth of the legacy UUID index.
   * Retired identities can return a retained acceptance, never start inference.
   * Closing legacy admission also prevents stripping a ticket's fence fields. */
  private priorSubmission(thread:LocalThread,s:LocalOriginalSubmission,requestSha256:string):LocalMessage|undefined{
    const legacy=thread.submissionHistory?.find(h=>h.id===s.id);
    if(legacy){
      if(legacy.requestSha256!==requestSha256)throw Error('LOCAL_SUBMISSION_CONFLICT');
      const message=thread.messages.find(m=>m.id===legacy.messageId&&m.originalSubmission?.id===s.id);
      if(!message)throw Error('LOCAL_SUBMISSION_RETIRED_OR_UNAVAILABLE');
      return message;
    }
    const cursor=thread.submissionCursor;
    if(s.sequence===undefined){
      if(cursor||(thread.submissionHistory?.length??0)>=4096)throw Error('LOCAL_SUBMISSION_CURSOR_REQUIRED: Open this conversation again to send. Your draft and originals were kept.');
      return;
    }
    if(!cursor||s.generation!==cursor.generation)throw Error('LOCAL_SUBMISSION_RETIRED_OR_UNAVAILABLE');
    if(s.sequence<cursor.nextSequence){
      const message=thread.messages.find(m=>m.originalSubmission?.generation===s.generation&&m.originalSubmission?.sequence===s.sequence);
      if(!message)throw Error('LOCAL_SUBMISSION_RETIRED_OR_UNAVAILABLE');
      if(message.originalSubmission!.id!==s.id||message.originalSubmission!.requestSha256!==requestSha256)throw Error('LOCAL_SUBMISSION_CONFLICT');
      return message;
    }
    if(s.sequence!==cursor.nextSequence||s.id!==cursor.nextId)throw Error('LOCAL_SUBMISSION_CURSOR');
  }
  private async sendOriginals(c:ConversationEntry,text:string,skills:string[]|undefined,raw:unknown,authority:LocalOriginalAuthority|undefined,signal:AbortSignal):Promise<LocalThread>{
    const id=c.id,projectId=c.projectId==='muxboost-no-project'?null:c.projectId;
    const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
    const s=raw as LocalOriginalSubmission;
    if(!s||typeof s!=='object'||Object.keys(s).some(k=>!['id','attachmentIds','authorityEpoch','generation','sequence'].includes(k))||!uuid(s.id)||!uuid(s.authorityEpoch)||!Array.isArray(s.attachmentIds)||s.attachmentIds.length>32||!s.attachmentIds.every(uuid)||new Set(s.attachmentIds).size!==s.attachmentIds.length||((s.sequence!==undefined||s.generation!==undefined)&&(!uuid(s.generation)||!Number.isSafeInteger(s.sequence)||s.sequence!<1)))throw Error('LOCAL_SUBMISSION_INPUT');
    if(!authority||authority.owner!==id||authority.projectId!==projectId||s.authorityEpoch!==authority.epoch||!this.files)throw Error('LOCAL_SUBMISSION_AUTHORITY');
    const check=()=>{signal.throwIfAborted();authority.check();conversationOperation()?.check();};
    check();if(text.length>3000||redactSecrets(text)!==text)throw Error('LOCAL_SUBMISSION_TEXT');
    const requestSha256=createHash('sha256').update(JSON.stringify({owner:id,projectId,text,ids:s.attachmentIds,skills:skills??[]})).digest('hex');
    let thread=await this.recoverReservation(c,check);check();await this.owner(id);check();
    const prior=this.priorSubmission(thread,s,requestSha256);
    if(prior){
      if(prior.originalSubmission!.pendingRegistryCleanup)await this.settleOriginals(thread,check);
      check();return thread; // Identity replay is never an inference retry.
    }
    const reason=localAvailability(await this.service.snapshot());check();if(reason)throw Error(reason);
    const prepared=await this.files.prepareLocal(id,projectId,text,s.attachmentIds,check);check();
    // Revalidate membership and exact bytes in the serialized mutation lane.
    // Reservations -> LocalChats acceptance -> registry cleanup are separate durable steps.
    await conversationCommit(async()=>{
      check();const current=await this.owner(id);check();
      if(!s.attachmentIds.every(file=>current.attachments.includes(file)))throw Error('LOCAL_ORIGINAL_REMOVED');
      thread=await this.service.chats.load(projectId,id);check();
      if(this.priorSubmission(thread,s,requestSha256))throw Error('LOCAL_SUBMISSION_CONFLICT');
      const at=new Date().toISOString(),messageId=randomUUID();
      const message:LocalMessage={id:messageId,role:'user',text,at,originalSubmission:{id:s.id,owner:id,projectId,authorityEpoch:authority.epoch,...(s.sequence===undefined?{}:{generation:s.generation,sequence:s.sequence}),messageId,requestSha256,attachmentIds:[...s.attachmentIds],acceptedAt:at,pendingRegistryCleanup:true}};
      thread.pendingOriginalReservation={messageId,submissionId:s.id,attachmentIds:prepared.descriptors.map(d=>d.id)};
      await this.service.chats.save(thread,true,check);
      message.attachmentReceipts=this.files!.reserveLocal(id,message,prepared.descriptors,check);
      check();thread.messages.push(message);
      if(s.sequence===undefined)thread.submissionHistory=[...(thread.submissionHistory??[]),{id:s.id,requestSha256,messageId}];
      else thread.submissionCursor={generation:s.sequence===Number.MAX_SAFE_INTEGER?randomUUID():s.generation!,nextSequence:s.sequence===Number.MAX_SAFE_INTEGER?1:s.sequence+1,nextId:randomUUID()};
      delete thread.pendingOriginalReservation;
      await this.service.chats.save(thread,true,check);
    });
    check();await this.settleOriginals(thread,check);check();this.hydrateApprovalPolicy(c);
    const messageId=thread.messages.find(m=>m.originalSubmission?.id===s.id)!.id;
    return this.service.chat(projectId,prepared.input,id,signal,skills,undefined,{
      messageId,check,
      save:result=>conversationCommit(async()=>{check();await this.owner(id);check();await this.service.chats.save(result,true,check);}),
    });
  }
}
