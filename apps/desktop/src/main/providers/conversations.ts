import {conversationOperation,conversationCommit} from '../conversation-operation.js';
import { realpathSync, statSync } from 'node:fs';
import {terminalTasks} from '../terminal-tasks.js';
import {reasoningFor} from '@muse-code-desktop/shared-contracts';
import type { IpcMain } from 'electron';
import {
  PROJECTLESS_PROJECT_ID,
  addConversation,
  deleteConversation,
  setDraft,
  updateConversation,
  type ConversationEntry,
  type ProjectRegistry,
} from '@muse-code-desktop/domain/projects';
import {
  isProviderId,
  sameProviderScope,
  type ProductPermission,
  type ProviderModel,
  type ProviderConversationOwner,
  type ProviderSessionBinding,
} from '@muse-code-desktop/shared-contracts';
import { ProviderCoordinator, ProviderFault } from './core.js';
import type { AttachmentStore } from '../attachments.js';
import { checkTurnBudget } from '../turn-input.js';
import { normalizeApprovalMode } from './approval-modes.js';

export function canonicalWorkspace(path: string): string {
  if (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(path))
    throw new ProviderFault('workspace-unavailable');
  try {
    const result = realpathSync(path);
    if (!statSync(result).isDirectory()) throw Error();
    return result;
  } catch {
    throw new ProviderFault(
      'workspace-unavailable',
      'The project folder could not be verified.',
    );
  }
}
/**
 * Legacy empty resume row (beta.12): zero text-bearing messages and zero
 * attachments. Provider/native session metadata is IGNORED here on
 * purpose — the native side just proved dead, and the general cleanup law
 * (isEmptyConversationRow) deliberately preserves rows with session
 * state. Pruning applies only after a failed resume on a row WITH a
 * persisted runtime session id, so live and fresh rows never qualify.
 */
export function isEmptyLegacyResumeRow(c: ConversationEntry): boolean {
  if (!c || c.attachments.length > 0) return false;
  const messages = Array.isArray(c.messages) ? c.messages : [];
  return !messages.some(
    (m) =>
      m !== null &&
      typeof m === 'object' &&
      typeof (m as { text?: unknown }).text === 'string' &&
      ((m as { text: string }).text.trim() !== ''),
  );
}
export function readProviderOwner(
  raw: Readonly<Record<string, unknown>>,
): ProviderConversationOwner {
  if (
    raw.version !== 1 ||
    !isProviderId(raw.providerId) ||
    raw.providerId === 'muse' ||
    !['connectionId', 'accountId', 'modelId', 'projectPath'].every(
      (k) => typeof raw[k] === 'string' && (raw[k] as string).length > 0,
    )
  )
    throw new ProviderFault(
      'unsupported',
      'This conversation has an unsupported provider binding. Its history is preserved.',
    );
  if (
    raw.runtimeSessionId !== undefined &&
    (typeof raw.runtimeSessionId !== 'string' ||
      !raw.runtimeSessionId ||
      typeof raw.runtimeId !== 'string' ||
      !Number.isInteger(raw.generation))
  )
    throw new ProviderFault('stale-binding');
  return raw as unknown as ProviderConversationOwner;
}
export class ProviderConversations {
  private readonly bindings = new Map<string, ProviderSessionBinding>();
  private readonly opening = new Map<string, Promise<ProviderSessionBinding>>();
  private noticeObserver: ((context: { readonly conversationId: string; readonly projectId: string; readonly sessionId: string; readonly runId: string }) => void) | null = null;
  constructor(
    readonly coordinator: ProviderCoordinator,
    private readonly load: () => Promise<ProjectRegistry>,
    private readonly save: (reg: ProjectRegistry) => Promise<void>,
    private readonly attachments: () => AttachmentStore,
    /**
     * Projectless general-chat root (created on demand, kept free of
     * project content). Absent in unit tests, where projectless creation
     * reports unsupported instead of touching the filesystem.
     */
    private readonly generalChatRoot?: () => Promise<string>,
  ) {}
  /** Install a synchronous, isolated observer for a host-authorized provider send. */
  setNoticeObserver(observer: ((context: { readonly conversationId: string; readonly projectId: string; readonly sessionId: string; readonly runId: string }) => void) | null): void {
    this.noticeObserver = observer;
  }

  /** Resolve only a currently saved, non-archived cloud-provider conversation and project. */
  async noticeSource(conversationId: string, sessionId?: string): Promise<{ conversationId: string; projectId: string; title: string; projectName: string } | null> {
    try {
      const reg = await this.load();
      const conversation = reg.conversations.find(item => item.id === conversationId);
      if (!conversation || conversation.archived || conversation.localBackend || conversation.projectId === PROJECTLESS_PROJECT_ID || !conversation.provider) return null;
      const project = reg.projects.find(item => item.id === conversation.projectId);
      if (!project || project.archivedAt !== null) return null;
      const owner = readProviderOwner(conversation.provider);
      if (owner.providerId === 'muse') return null;
      if (sessionId !== undefined) {
        const binding = this.bindings.get(conversationId);
        if (!binding || binding.sessionId !== sessionId) return null;
        const live = this.coordinator.binding(sessionId);
        if (live !== binding || live.providerId !== owner.providerId || live.connectionId !== owner.connectionId || live.accountId !== owner.accountId || live.runtimeId !== owner.runtimeId || live.generation !== owner.generation || live.runtimeSessionId !== owner.runtimeSessionId || live.projectPath !== owner.projectPath || canonicalWorkspace(project.windowsPath) !== live.projectPath) return null;
      }
      return { conversationId, projectId: project.id, title: conversation.legacyContext ? 'Coding chat' : conversation.title, projectName: project.label };
    } catch {
      return null;
    }
  }

  /** Approval identity is valid only while the canonical coordinator owns it in this run. */
  async pendingNotice(conversationId: string, runId: string, approvalId: string): Promise<boolean> {
    const binding = this.bindings.get(conversationId);
    if (!binding || !(await this.noticeSource(conversationId, binding.sessionId))) return false;
    return this.coordinator.hasPendingApproval(binding.sessionId, runId, approvalId);
  }
  private async projectlessRoot(): Promise<string> {
    if (!this.generalChatRoot)
      throw new ProviderFault('unsupported', 'Projectless chat is unavailable.');
    return this.generalChatRoot();
  }
  async create(
    projectId: string,
    target: ProviderModel,
    draft?: unknown,
  ): Promise<import('@muse-code-desktop/domain/projects').ConversationEntry> {
    if (
      !target ||
      !isProviderId(target.providerId) ||
      target.providerId === 'muse' ||
      typeof target.modelId !== 'string' ||
      (draft !== undefined &&
        draft !== null &&
        (typeof draft !== 'string' || draft.length > 100_000))
    )
      throw new ProviderFault('invalid-input');
    const adapter = this.coordinator.adapter(target.providerId),
      connection = adapter.connection();
    if (
      connection.state !== 'connected' ||
      !connection.accountId ||
      !sameProviderScope(target, connection)
    )
      throw new ProviderFault('stale-binding');
    const catalog = await adapter.models();
    if (
      !catalog.some(
        (m) => m.modelId === target.modelId && sameProviderScope(m, target),
      )
    )
      throw new ProviderFault('unsupported');
    const registry = await this.load();
    // Projectless general chat binds the provider session to a neutral
    // sandbox directory: no Project entry is created and no project
    // content is exposed. Project tools stay unavailable for that turn.
    const projectless = projectId === PROJECTLESS_PROJECT_ID;
    const projectPath = projectless
      ? canonicalWorkspace(await this.projectlessRoot())
      : canonicalWorkspace(
          registry.projects.find((p) => p.id === projectId)?.windowsPath ??
            '',
        );
    if (!projectless && !registry.projects.some((p) => p.id === projectId))
      throw new ProviderFault('workspace-unavailable');
    const created = addConversation(registry, projectId);
    const provider = {
      version: 1,
      providerId: target.providerId,
      connectionId: connection.connectionId,
      accountId: connection.accountId,
      modelId: target.modelId,
      projectPath,
    };
    // beta.13.1 (F01): accepted first-send text is persisted as the draft in
    // the same atomic registry write as the conversation + provider owner.
    let next = updateConversation(created.registry, created.conversation.id, {
      provider,
    });
    if (typeof draft === 'string' && draft !== '')
      next = setDraft(next, created.conversation.id, draft);
    await this.save(next);
    return next.conversations.find((c) => c.id === created.conversation.id)!;
  }
  async open(conversationId: string): Promise<ProviderSessionBinding> {
    const pending = this.opening.get(conversationId);
    if (pending) return pending;
    const work = this.openInner(conversationId);
    this.opening.set(conversationId, work);
    try {
      return await work;
    } finally {
      if (this.opening.get(conversationId) === work)
        this.opening.delete(conversationId);
    }
  }
  private async openInner(
    conversationId: string,
  ): Promise<ProviderSessionBinding> {
    const reg = await this.load(),
      c = reg.conversations.find((c) => c.id === conversationId);
    if (!c?.provider) throw new ProviderFault('invalid-input');
    const owner = readProviderOwner(c.provider);
    // A session already proven unresumable stays in its recoverable state:
    // no RPC hammering on every open; recovery opens an explicit new draft.
    if ((c.provider as { resumable?: unknown }).resumable === false)
      throw new ProviderFault(
        'session-unresumable',
        'This GitHub session can’t be resumed. Start a new chat.',
      );
    const adapter = this.coordinator.adapter(owner.providerId),
      connection = await adapter.inspect();
    if (
      connection.state !== 'connected' ||
      connection.connectionId !== owner.connectionId ||
      connection.accountId !== owner.accountId
    )
      throw new ProviderFault(
        'stale-binding',
        'Reconnect the account that owns this conversation.',
      );
    if (c.projectId === PROJECTLESS_PROJECT_ID) {
      // Projectless conversations stay bound to the neutral sandbox root;
      // they never resolve or adopt a registry project.
      if (owner.projectPath !== canonicalWorkspace(await this.projectlessRoot()))
        throw new ProviderFault(
          'stale-binding',
          'Reconnect the account that owns this conversation.',
        );
    } else {
      const project = reg.projects.find((p) => p.id === c.projectId);
      if (
        !project ||
        canonicalWorkspace(project.windowsPath) !== owner.projectPath
      )
        throw new ProviderFault(
          'workspace-unavailable',
          'This conversation belongs to its original project folder.',
        );
    }
    const prior = this.bindings.get(c.id);
    if (prior) {
      try {
        return this.coordinator.binding(prior.sessionId);
      } catch {
        /* A restarted owned runtime may resume its persisted session below. */
      }
    }
    // Renderer supplies a local conversation ID only. Resume authority comes from persisted app metadata.
    let b: ProviderSessionBinding;
    try {
      b = await this.coordinator.create(
        owner.providerId,
        owner.projectPath,
        owner.modelId,
        owner.runtimeSessionId
          ? {
              runtimeSessionId: owner.runtimeSessionId,
              accountId: owner.accountId,
            }
          : undefined,
        // Fresh sessions only: the committed first draft drives the one
        // bounded pre-session Adaptive Savings decision (session-scoped
        // tool exposure). Resumed threads carry their original surface.
        owner.runtimeSessionId
          ? undefined
          : { initialRequest: c.legacyContext ? undefined : reg.drafts?.[c.id] },
      );
    } catch (error) {
      if (error instanceof ProviderFault && error.code === 'session-unresumable') {
        const latest = await this.load();
        await this.save(
          updateConversation(latest, c.id, {
            provider: { ...owner, resumable: false },
          }),
        );
      }
      // Legacy empty-chat recovery (beta.12): a resume failure on a row
      // that provably holds zero user content (no messages, no
      // attachments) is a dead legacy artifact, not a disconnect. The
      // empty row is pruned and the renderer opens an ephemeral draft
      // for the same backend — no generic-transport dead end, no history
      // loss (there is nothing to lose), non-empty history untouched.
      // Fresh rows (no persisted runtime session) never take this path.
      if (
        error instanceof ProviderFault &&
        (error.code === 'session-unresumable' || error.code === 'transport') &&
        owner.runtimeSessionId &&
        isEmptyLegacyResumeRow(c)
      ) {
        const latest = await this.load();
        conversationOperation()?.check();
        if (latest.conversations.some((x) => x.id === c.id&&isEmptyLegacyResumeRow(x))) {
          await this.save(deleteConversation(latest, c.id).registry);
        }
        throw new ProviderFault(
          'empty-legacy-pruned',
          'This empty legacy chat could not be resumed. A fresh draft was started instead — nothing was lost.',
        );
      }
      throw error;
    }
    try {
      await conversationCommit(async()=>{
      const latest = await this.load(),
        current = latest.conversations.find((x) => x.id === c.id);
      if (
        !current?.provider ||
        JSON.stringify(current.provider) !== JSON.stringify(c.provider)
      )
        throw new ProviderFault('stale-binding');
      await this.save(
        updateConversation(latest, c.id, {
          provider: {
            ...owner,
            modelId: b.modelId,
            runtimeSessionId: b.runtimeSessionId,
            runtimeId: b.runtimeId,
            generation: b.generation,
          },
        }),
      );
      conversationOperation()?.check();
      });
      this.bindings.set(c.id, b);
      // Restart hydration order (beta.12.1): conversation metadata (with
      // approvalMode) hydrates first; the freshly constructed adapter
      // starts from its default, so the persisted product mode is applied
      // through the backend adapter here, before any turn. Per-turn wire
      // fields (Codex) and the permission handler (Copilot) then enforce
      // the persisted mode. Best-effort: the approvalState read reconciles
      // any mode the runtime refused, without mutating storage.
      const persisted = normalizeApprovalMode(
        (c as { approvalMode?: unknown }).approvalMode,
      );
      try {
        if (b.providerId === 'kimi' || b.providerId === 'grok' || b.providerId === 'muse' || persisted !== 'ask') await this.coordinator.setApproval(b.sessionId, persisted);
      } catch (error) {
        if (b.providerId === 'kimi' || b.providerId === 'grok' || b.providerId === 'muse') { this.bindings.delete(c.id); throw error; }
        /* Existing providers reconcile on the next approvalState read. */
      }
      return b;
    } catch (e) {
      await this.coordinator.release(b.sessionId);
      throw e;
    }
  }
  disclosureDestination(conversationId:string,sessionId:string){this.binding(conversationId,sessionId);return this.coordinator.disclosureDestination(sessionId);}
  binding(conversationId: string, sessionId: string): ProviderSessionBinding {
    const b = this.bindings.get(conversationId);
    if (!b || b.sessionId !== sessionId)
      throw new ProviderFault('stale-binding');
    return this.coordinator.binding(sessionId);
  }
  /**
   * Persist a unified approval mode to the conversation registry
   * (beta.12.1 canonical source). Only called AFTER the adapter accepted
   * the mode, so stored mode and runtime mode cannot disagree. Never
   * touches any other conversation. Fail-closed: a registry write failure
   * surfaces instead of reporting success with a lost mode.
   */
  private async persistApprovalMode(
    conversationId: string,
    mode: ProductPermission,
  ): Promise<void> {
    const latest = await this.load();
    const current = latest.conversations.find((c) => c.id === conversationId);
    if (!current?.provider) throw new ProviderFault('stale-binding');
    await this.save(updateConversation(latest, conversationId, { approvalMode: mode }));
  }
  /** Read the persisted product mode: legacy rows without the field → 'ask'. */
  private async persistedApprovalMode(conversationId: string): Promise<ProductPermission> {
    const reg = await this.load();
    const c = reg.conversations.find((c) => c.id === conversationId);
    if (!c?.provider) throw new ProviderFault('stale-binding');
    return normalizeApprovalMode(
      (c as { approvalMode?: unknown }).approvalMode,
    );
  }
  /**
   * Unified approval mode for a provider conversation (beta.12.1). The
   * persisted registry mode is canonical: on read, a fresh adapter whose
   * in-memory map was lost to a restart is re-seeded from storage before
   * reporting, so UI effective == runtime effective == persisted. If the
   * runtime rejects the persisted mode (e.g. busy mid-turn), the stored
   * mode is NOT mutated: the persisted request is reported alongside the
   * truthful adapter effective mode.
   */
  async approvalState(
    conversationId: string,
    sessionId: string,
  ): Promise<{ readonly requested: ProductPermission; readonly effectiveMode: ProductPermission | 'unknown' }> {
    this.binding(conversationId, sessionId);
    const persisted = await this.persistedApprovalMode(conversationId);
    const live = await this.coordinator.approvalState(sessionId);
    if (live.effectiveMode === persisted) return live;
    try {
      return await this.coordinator.setApproval(sessionId, persisted);
    } catch {
      // Runtime refused (busy/managed policy): report the persisted
      // request plus the truthful effective restriction, keep storage.
      return { requested: persisted, effectiveMode: live.effectiveMode };
    }
  }
  async setApproval(
    conversationId: string,
    sessionId: string,
    mode: ProductPermission,
  ): Promise<{ readonly requested: ProductPermission; readonly effectiveMode: ProductPermission | 'unknown' }> {
    this.binding(conversationId, sessionId);
    if (mode !== 'ask' && mode !== 'scoped-auto' && mode !== 'full')
      throw new ProviderFault('invalid-input');
    const result = await this.coordinator.setApproval(sessionId, mode);
    // Persist only the adapter-accepted mode (requested == effective in
    // current adapters). A registry failure throws: the caller sees an
    // error, never a silent revert to Ask on next restart.
    await this.persistApprovalMode(conversationId, result.requested);
    return result;
  }
  async selectModel(conversationId:string,sessionId:string,target:ProviderModel):Promise<{conversation:import('@muse-code-desktop/domain/projects').ConversationEntry;binding:ProviderSessionBinding}>{
    const b=this.binding(conversationId,sessionId),adapter=this.coordinator.adapter(b.providerId);
    if(!target||typeof target.modelId!=='string'||target.providerId!==b.providerId||!sameProviderScope(target,b))throw new ProviderFault('stale-binding');
    const models=await adapter.models();this.binding(conversationId,sessionId);
    if(!models.some(m=>m.modelId===target.modelId&&sameProviderScope(m,b)))throw new ProviderFault('unsupported');
    let conversation:import('@muse-code-desktop/domain/projects').ConversationEntry|undefined;
    const next=await this.coordinator.selectModel(sessionId,target.modelId,async selected=>conversationCommit(async()=>{
      const reg=await this.load(),c=reg.conversations.find(c=>c.id===conversationId);
      if(!c?.provider)throw new ProviderFault('stale-binding');
      const owner=readProviderOwner(c.provider);
      if(owner.providerId!==b.providerId||owner.accountId!==b.accountId||owner.connectionId!==b.connectionId||owner.runtimeSessionId!==b.runtimeSessionId)throw new ProviderFault('stale-binding');
      const updated=updateConversation(reg,conversationId,{provider:{...owner,modelId:selected.modelId}});
      await this.save(updated);conversation=updated.conversations.find(c=>c.id===conversationId)!;
    }));
    this.bindings.set(conversationId,next);return {conversation:conversation!,binding:next};
  }
  async send(
    conversationId: string,
    sessionId: string,
    runId: string,
    prompt: string,
    ids: readonly string[],
    skillSelections?: readonly import('@muse-code-desktop/shared-contracts').SkillSelection[],
    trustedDispatch?: import('../trusted-cross-files.js').CrossFileDispatch,
  ): Promise<void> {
    if (typeof runId !== 'string' || !/^[0-9a-f-]{36}$/i.test(runId))
      throw new ProviderFault('invalid-input');
    const b = this.binding(conversationId, sessionId),
      reg = await this.load(),
      c = reg.conversations.find((c) => c.id === conversationId);
    if (!c?.provider) throw new ProviderFault('stale-binding');
    const owner = readProviderOwner(c.provider);
    if (c.projectId === PROJECTLESS_PROJECT_ID) {
      if (
        owner.projectPath !== canonicalWorkspace(await this.projectlessRoot()) ||
        owner.providerId !== b.providerId ||
        owner.accountId !== b.accountId ||
        owner.runtimeSessionId !== b.runtimeSessionId
      )
        throw new ProviderFault('stale-binding');
    } else {
      const project = reg.projects.find((p) => p.id === c.projectId);
      if (
        !project ||
        canonicalWorkspace(project.windowsPath) !== b.projectPath ||
        owner.providerId !== b.providerId ||
        owner.accountId !== b.accountId ||
        owner.runtimeSessionId !== b.runtimeSessionId
      )
        throw new ProviderFault('stale-binding');
    }
    if (
      typeof prompt !== 'string' ||
      prompt.length > 100_000 ||
      !Array.isArray(ids) ||
      ids.length > 32 ||
      new Set(ids).size !== ids.length
    )
      throw new ProviderFault('invalid-input');
    const store = this.attachments(),
      descriptors = ids.map((id) => {
        if (typeof id !== 'string') throw new ProviderFault('invalid-input');
        const d = store.stat(id);
        if (d.ownerId !== conversationId || !c.attachments.includes(id))
          throw new ProviderFault(
            'invalid-input',
            'An attachment belongs to another conversation.',
          );
        if (d.status !== undefined && d.status !== 'ready')
          throw new ProviderFault(
            'unsupported',
            'An attachment cannot be sent.',
          );
        return d;
      });
    const releaseAttachments=store.hold(ids,conversationId);
    try {
    if (checkTurnBudget(descriptors).over)
      throw new ProviderFault(
        'invalid-input',
        'Attachments exceed the turn budget.',
      );
    if (descriptors.some((d) => d.kind === 'image')) {
      const catalog = await this.coordinator.adapter(b.providerId).models();
      if (
        !catalog.some(
          (m) =>
            sameProviderScope(m, b) &&
            m.modelId === b.modelId &&
            m.capabilities.images,
        )
      )
        throw new ProviderFault(
          'unsupported',
          'This model has not advertised image support.',
        );
    }
    if(descriptors.some(d=>d.warning))throw new ProviderFault('invalid-input','Sensitive attachment transmission needs explicit consent; remove it before sending.');
    const texts = [prompt,...(trustedDispatch?[trustedDispatch.text]:[])],
      images: string[] = [];
    for (const d of descriptors) {
      if (d.kind === 'image') {
        const bytes = store.dispatchBytes(d.id);
        const type = d.mediaType;
        if (!type || !/^image\/(png|jpeg|gif|webp)$/.test(type))
          throw new ProviderFault('unsupported');
        images.push(
          `data:${type};base64,${Buffer.from(bytes).toString('base64')}`,
        );
      } else
        texts.push(`[Attachment: ${d.displayName}]\n${await store.dispatchText(d.id)}`);
    }
    if(Buffer.byteLength(texts.join('\n'),'utf8')>256*1024)throw new ProviderFault('invalid-input','Extracted text exceeds the bounded dispatch limit. Nothing was sent.');
    if(this.binding(conversationId, sessionId)!==b)throw new ProviderFault('stale-binding','The model changed while preparing this turn. Review it before sending again.');
    // beta.13.3: parent scope for the Meta→Eco bridge. Ownership was
    // verified above (conversation, project, provider, runtime session
    // all agree); the coordinator fences the delegation to this run.
    let admitted=false;
    const observe=this.coordinator.subscribe(e=>{if(!('binding'in e)||!('runId'in e)||e.runId!==runId||e.binding.sessionId!==sessionId)return;if(e.type==='tool')terminalTasks.activity(runId,sessionId,e.activity,e.sequence);else if(e.type==='delta')terminalTasks.publicText(runId,sessionId,e.text,e.sequence);else if(e.type==='completed')terminalTasks.finalText(runId,sessionId,e.text,e.sequence);else if(e.type==='approval')terminalTasks.approval(runId,sessionId,false,e.approval.id);else if(e.type==='approval-resolved')terminalTasks.approval(runId,sessionId,true,e.approvalId);});
    let taskStatus:'completed'|'stopped'|'failed'='failed';
    try{const result=await this.coordinator.send(
      sessionId,
      { text: texts.join('\n'), images, skillSelections, reasoning:c.reasoning?(reasoningFor(c.reasoning,b,b.modelId)??{mode:'providerDefault'}):undefined },
      runId,
      trustedDispatch?undefined:{ conversationId, projectId: c.projectId },
      async signal => { try { this.noticeObserver?.({ conversationId, projectId: c.projectId, sessionId, runId }); } catch { /* isolated host notice observer */ }
        admitted=true;
        const scope={conversationId,taskId:runId,sessionId,providerId:b.providerId,generation:b.generation,projectPath:b.projectPath};
        try{await terminalTasks.start(scope,signal);}catch{terminalTasks.degraded(scope,signal.aborted?'cancelled':'snapshot-failed');}
      },
      conversationOperation()?undefined:trustedDispatch?.beforeDispatch,
    );
    taskStatus=result.stopped?'stopped':'completed';
    }catch(error){await conversationOperation()?.recoverFiles?.().catch(()=>console.warn('FILE_DRAFT_RECOVERY_UNCONFIRMED'));throw error;}finally{observe();if(admitted)await terminalTasks.finish(runId,sessionId,taskStatus).catch(()=>{});}
    for (const id of ids) {
      try {
        store.recordSent(id, sessionId);
      } catch {
        /* Retention does not change the completed result. */
      }
    }
    } finally {releaseAttachments();}
  }
}
export function registerProviderConversationIpc(
  ipc: IpcMain,
  service: ProviderConversations,
): void {
  const id = (x: unknown): string => {
    if (typeof x !== 'string' || !x || x.length > 256)
      throw new ProviderFault('invalid-input');
    return x;
  };
  ipc.handle('provider:conversationNew', (_e, projectId, target, draft) =>
    service.create(id(projectId), target, draft),
  );
  ipc.handle('provider:conversationOpen', (_e, conversationId) =>
    service.open(id(conversationId)),
  );
  ipc.handle('provider:conversationModel',(_e,conversationId,sessionId,target)=>service.selectModel(id(conversationId),id(sessionId),target));
  ipc.handle(
    'provider:send',
    (_e, conversationId, sessionId, runId, prompt, ids, skillSelections, trustedDispatch) =>
      service.send(
        id(conversationId),
        id(sessionId),
        id(runId),
        prompt,
        ids ?? [],
        skillSelections,
        trustedDispatch,
      ),
  );
  ipc.handle('provider:stop', (_e, conversationId, sessionId) => {
    service.binding(id(conversationId), id(sessionId));
    return service.coordinator.cancel(sessionId);
  });
  ipc.handle(
    'provider:decide',
    (_e, conversationId, sessionId, approvalId, choice) => {
      service.binding(id(conversationId), id(sessionId));
      return service.coordinator.decide(sessionId, id(approvalId), id(choice));
    },
  );
  ipc.handle('provider:approvalGet', (_e, conversationId, sessionId) =>
    service.approvalState(id(conversationId), id(sessionId)),
  );
  ipc.handle('provider:approvalSet', (_e, conversationId, sessionId, mode) =>
    service.setApproval(id(conversationId), id(sessionId), mode as import('@muse-code-desktop/shared-contracts').ProductPermission),
  );
}
