import { attachmentIds, type PersonalAttachments } from './attachments.js';
import {parseReportContext} from './report-context.js';
import type { StudioPersonalReports } from './studio-reports.js';
import type { PersonalFileWatches } from './file-watch.js';
import type { CodingPersonalNotices } from './coding-notices.js';
import { CoalescedRead } from '../../shared/coalesced-read.js';
// Personal MuxBot IPC surface. Every handler goes through guardedIpc
// (main-frame sender validation + redacted errors upstream); payloads are
// re-validated in the store. The renderer gets structured {ok, value|error}
// results and typed personal:event pushes — never a generic invoke, never
// a secret. This namespace shares NOTHING with muxbot:* (Studio) or
// project/conv:* (normal chats).

import type { IpcMain } from 'electron';
import { isPersistenceError } from '@muse-code-desktop/persistence';
import type { ProviderCoordinator } from '../providers/core.js';
import {
  PersonalValidationError,
  pmId,
  pmObject,
  pmText,
  type PersonalBot,
  type PersonalBotRow,
  type PersonalBotState,
  type PersonalConnectorRow,
  type PersonalDetail,
  type PersonalEvent,
  type PersonalList,
} from '../../personal/contracts.js';
import { PersonalStore } from './store.js';
import { buildPersonalCatalog } from './catalog.js';
import type { PersonalAgentRuntime } from './runtime.js';
import type { PersonalScheduler } from './scheduler.js';
import type { PersonalChannels } from './channels/runner.js';
import { canonicalRootPath } from './local-files.js';
import { isPersonalReactionEmoji, type PersonalChannelId } from '../../personal/contracts.js';

export interface PersonalIpcDeps {
  readonly codingNotices?: CodingPersonalNotices;
  readonly watches?: PersonalFileWatches;
  readonly pickWatchFile?: () => Promise<string | null>;
  readonly studioReports?: StudioPersonalReports;
  readonly attachments?: PersonalAttachments;
  readonly pickAttachments?: () => Promise<string[]>;
  readonly store: PersonalStore;
  readonly runtime: PersonalAgentRuntime;
  readonly scheduler: PersonalScheduler;
  readonly providers: ProviderCoordinator;
  readonly localStatus: () => Promise<{ readonly ok: boolean; readonly reason: string | null }>;
  readonly workspaces: () => Promise<readonly { readonly projectId: string; readonly label: string }[]>;
  readonly connectors: () => Promise<readonly PersonalConnectorRow[]>;
  readonly emit: (event: PersonalEvent) => void;
  /** External channel owner — optional so older wiring compiles cleanly. */
  readonly channels?: PersonalChannels;
}

function toError(e: unknown): { code: string; message: string } {
  if (e instanceof PersonalValidationError) return { code: e.code, message: e.message };
  if (isPersistenceError(e)) return { code: 'persistence', message: e.message.slice(0, 500) };
  if (e instanceof Error) {
    const code = /^[a-z][a-z0-9-]{1,40}$/.test(e.message) ? e.message : 'internal';
    return { code, message: e.message.slice(0, 500) };
  }
  return { code: 'internal', message: 'MuxBot operation failed.' };
}

function wrap<T>(fn: () => Promise<T> | T) {
  return Promise.resolve()
    .then(fn)
    .then((value) => ({ ok: true as const, value }))
    .catch((e) => ({ ok: false as const, error: toError(e) }));
}

export function registerPersonal(ipc: IpcMain, deps: PersonalIpcDeps): { dispose: () => void } {
  const { store, runtime, scheduler } = deps;
  const coding = (): CodingPersonalNotices => {
    if (!deps.codingNotices) throw new PersonalValidationError('unavailable', 'Coding notifications are unavailable.');
    return deps.codingNotices;
  };
  ipc.handle('personal:codingRouteView', (_e, input: unknown) => wrap(() => {
    const v = pmObject(input, 'codingRouteView');
    return coding().codingRouteView({conversationId: pmId(v.conversationId, 'conversationId')});
  }));
  ipc.handle('personal:codingRoute', (_e, input: unknown) => wrap(() => {
    const v = pmObject(input, 'codingRoute');
    return coding().codingRoute({conversationId: pmId(v.conversationId, 'conversationId'), botId: v.botId === null ? null : pmId(v.botId, 'botId')});
  }));
  ipc.handle('personal:codingNoticeOpen', (_e, input: unknown) => wrap(() => {
    const v = pmObject(input, 'codingNoticeOpen');
    return coding().codingNoticeOpen({botId: pmId(v.botId, 'botId'), messageId: pmId(v.messageId, 'messageId')});
  }));
  ipc.handle('personal:watchCreate', (_e, input: unknown) => wrap(async () => {
    const v = pmObject(input, 'watchCreate');
    const botId = pmId(v.botId, 'botId');
    const prompt = pmText(v.prompt, 4096, 'prompt');
    if (!prompt.trim()) throw new PersonalValidationError('invalid-input', 'Describe the watch purpose.');
    if (!deps.watches || !deps.pickWatchFile) throw new PersonalValidationError('unavailable', 'File watching is unavailable.');
    const before = await store.committedSnapshot();
    const bot = before.bots.find(b => b.id === botId && b.enabled && b.archivedAt === null);
    if (!bot || before.selectedBotId !== botId) throw new PersonalValidationError('permission', 'Select the recipient MuxBot first.');
    const selected = await deps.pickWatchFile();
    if (selected === null) return null;
    const current = await store.committedSnapshot();
    if (current.selectedBotId !== botId || !current.bots.some(b => b.id === botId && b.enabled && b.archivedAt === null)) throw new PersonalValidationError('permission', 'The recipient changed while choosing a file.');
    if (v.contentFollowUp !== undefined && typeof v.contentFollowUp !== 'boolean') throw new PersonalValidationError('invalid-input','contentFollowUp');
    return withState(v.contentFollowUp === true ? await deps.watches.create(botId,prompt,selected,true) : await deps.watches.create(botId,prompt,selected));
  }));
  ipc.handle('personal:watchRevoke', (_e, input: unknown) => wrap(async () => {
    const v = pmObject(input, 'watchRevoke'), botId = pmId(v.botId, 'botId'), taskId = pmId(v.taskId, 'taskId');
    if (!deps.watches) throw new PersonalValidationError('unavailable', 'File watching is unavailable.');
    if (!(await store.detail(botId)).tasks.some(t => t.id === taskId)) throw new PersonalValidationError('not-found', 'Task not found.');
    await deps.watches.revoke(botId, taskId);
    return withState(await store.detail(botId));
  }));
  const reports = (): StudioPersonalReports => {
    if (!deps.studioReports) throw new PersonalValidationError('unavailable', 'Studio reports are unavailable.');
    return deps.studioReports;
  };
  ipc.handle('personal:studioReportContext', (_e,input:unknown)=>wrap(()=>{
    const v=pmObject(input,'studioReportContext');return reports().studioReportContext({botId:pmId(v.botId,'botId'),messageId:pmId(v.messageId,'messageId')});
  }));
  ipc.handle('personal:studioDeliveryState', (_e,input:unknown)=>wrap(()=>{
    const v=pmObject(input,'studioDeliveryState');return reports().studioDeliveryState({projectId:pmId(v.projectId,'projectId'),jobId:pmId(v.jobId,'jobId'),...(v.officeId===undefined?{}:{officeId:pmId(v.officeId,'officeId')})});
  }));
  ipc.handle('personal:studioRouteView', (_e, input: unknown) => wrap(() => {
    const v = pmObject(input, 'studioRouteView');
    return reports().studioRouteView({projectId: pmId(v.projectId, 'projectId'), officeId: pmId(v.officeId, 'officeId')});
  }));
  ipc.handle('personal:studioRoute', (_e, input: unknown) => wrap(() => {
    const v = pmObject(input, 'studioRoute');
    return reports().studioRoute({projectId: pmId(v.projectId, 'projectId'), officeId: pmId(v.officeId, 'officeId'), botId: v.botId === null ? null : pmId(v.botId, 'botId')});
  }));
  ipc.handle('personal:studioReportOpen', (_e, input: unknown) => wrap(() => {
    const v = pmObject(input, 'studioReportOpen');
    return reports().studioReportOpen({botId: pmId(v.botId, 'botId'), messageId: pmId(v.messageId, 'messageId')});
  }));
  ipc.handle('personal:studioReportFetch', (_e, input: unknown) => wrap(() => {
    const v = pmObject(input, 'studioReportFetch');
    return reports().studioReportFetch({botId: pmId(v.botId, 'botId'), messageId: pmId(v.messageId, 'messageId')});
  }));

  // Any store mutation refreshes the list rail + open detail.
  const unsubscribe = store.onChange(() => deps.emit({ type: 'list' }));

  // Connection/plug-in changes reflect automatically: provider events trigger
  // a debounced catalog rebuild and a list refresh (derived states change).
  const catalogRead = new CoalescedRead(() => buildPersonalCatalog({
    providers: deps.providers, localStatus: deps.localStatus,
    workspaces: deps.workspaces, connectors: deps.connectors,
  }));
  let catalogTimer: ReturnType<typeof setTimeout> | null = null;
  const refreshCatalog = (): void => {
    catalogRead.invalidate();
    if (catalogTimer !== null) return;
    catalogTimer = setTimeout(() => {
      catalogTimer = null;
      deps.emit({ type: 'catalog' });
      deps.emit({ type: 'list' });
    }, 250);
  };
  const unsubProviders = deps.providers.subscribe(event => {
    if (event.type === 'connection') refreshCatalog();
  });

  // Derived operational state (contract §15). Order: live turn first, then
  // availability, then the last turn's terminal state, then scheduling.
  const stateOf = (
    bot: PersonalBot,
    ctx: { readonly providerConnected: (id: string) => boolean; readonly localReady: boolean; readonly localReason: string | null },
    data: Awaited<ReturnType<PersonalStore['snapshot']>>,
  ): { state: PersonalBotState; reason: string | null } => {
    const liveTurnId = runtime.liveTurnId(bot.id);
    if (liveTurnId !== null) {
      const t = store.turn(liveTurnId);
      if (runtime.isStopping(bot.id)) return { state: 'stopping', reason: null };
      if (t?.finishedAt != null) return {state: 'standby', reason: null};
      if (t?.status === 'stopping') return { state: 'stopping', reason: null };
      if (t?.pendingApproval) return { state: 'waiting-approval', reason: t.pendingApproval.title };
      return { state: 'working', reason: null };
    }
    if (!bot.enabled || bot.archivedAt !== null) return { state: 'paused', reason: null };
    if (bot.engine.kind === 'provider') {
      if (!ctx.providerConnected(bot.engine.providerId))
        return { state: 'disconnected', reason: `${bot.engine.providerLabel} is not connected.` };
    } else if (!ctx.localReady) {
      return { state: 'disconnected', reason: ctx.localReason ?? 'The local engine is not ready.' };
    }
    const last = data.turns
      .filter((t) => t.botId === bot.id)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    if (last?.status === 'failed') return { state: 'error', reason: last.error?.message ?? 'The last turn failed.' };
    if (data.tasks.some((t) => t.botId === bot.id && t.enabled && t.nextRun !== null))
      return { state: 'scheduled', reason: null };
    return { state: 'standby', reason: null };
  };

  const ctxOf = async () => {
    const local = await deps.localStatus().catch(() => ({ ok: false, reason: 'The local engine is not available.' }));
    const connections = new Map(deps.providers.list().map((x) => [x.descriptor.id, x.connection]));
    return {
      providerConnected: (id: string) => connections.get(id as never)?.state === 'connected',
      localReady: local.ok,
      localReason: local.reason,
    };
  };

  ipc.handle('personal:list', () =>
    wrap(async (): Promise<PersonalList> => {
      void store.flushIfLagging();
      const [data, ctx] = await Promise.all([store.metadata(), ctxOf()]);
      const bots: PersonalBotRow[] = data.bots
        .filter((b) => b.archivedAt === null)
        .map((b) => {
          const { state, reason } = stateOf(b, ctx, data);
          return {
            id: b.id,
            name: b.name,
            color: b.color,
            engineKind: b.engine.kind === 'provider' ? ('provider' as const) : ('local' as const),
            providerId: b.engine.kind === 'provider' ? b.engine.providerId : null,
            providerLabel: b.engine.kind === 'provider' ? b.engine.providerLabel : 'MU-1',
            modelLabel: b.engine.kind === 'provider' ? b.engine.modelLabel : 'Local · Free',
            enabled: b.enabled,
            archivedAt: b.archivedAt,
            state,
            stateReason: reason,
            activeTaskCount: data.tasks.filter((t) => t.botId === b.id && t.enabled).length,
            lastActivityAt: data.conversations.find((c) => c.botId === b.id)?.lastActivityAt ?? null,
            unread: data.turns.some((t) => t.botId === b.id && t.pendingApproval !== null),
          };
        });
      return { selectedBotId: data.selectedBotId, bots };
    }),
  );

  ipc.handle('personal:detail', (_e, botId: unknown) =>
    wrap(async (): Promise<PersonalDetail> => {
      const id = pmId(botId, 'botId');
      void store.flushIfLagging();
      const [detail, ctx, data] = await Promise.all([store.detail(id), ctxOf(), store.snapshot()]);
      const { state, reason } = stateOf(detail.bot, ctx, data);
      return { ...detail, state, stateReason: reason, persistence: store.persistenceState() };
    }),
  );

  ipc.handle('personal:catalog', () => wrap(() => catalogRead.read()));

  ipc.handle('personal:historyPage', (_e, botId: unknown, before: unknown) =>
    wrap(async (): Promise<PersonalDetail> => {
      const id = pmId(botId, 'botId');
      const cursor = before === undefined ? undefined : pmId(before, 'before');
      const [detail, ctx, data] = await Promise.all([store.presentationPage(id, cursor), ctxOf(), store.metadata()]);
      const { state, reason } = stateOf(detail.bot, ctx, data);
      return { ...detail, state, stateReason: reason, persistence: store.persistenceState() };
    }),
  );

  ipc.handle('personal:select', (_e, botId: unknown) => wrap(() => store.selectBot(botId)));

  ipc.handle('personal:create', (_e, input: unknown) =>
    wrap(async () => {
      const { detail } = await store.createBot(input);
      return { ...detail, state: 'standby' as const, stateReason: null };
    }),
  );

  ipc.handle('personal:update', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'update');
      const botId = pmId(v.botId, 'botId');
      const engineChanged = v.engine !== undefined;
      if (v.enabled === false) for (const task of (await store.detail(botId)).tasks) deps.watches?.disarm(task.id);
      const detail = await store.updateBot(input);
      await deps.watches?.reconcile();
      if (engineChanged) await runtime.releaseBot(botId);
      // The open conversation + Settings read the bot detail, not the list:
      // push a bot event so they never keep a stale record/revision.
      deps.emit({ type: 'bot', botId });
      const [ctx, data] = await Promise.all([ctxOf(), store.snapshot()]);
      const { state, reason } = stateOf(detail.bot, ctx, data);
      return { ...detail, state, stateReason: reason, persistence: store.persistenceState() };
    }),
  );

  ipc.handle('personal:archive', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'archive');
      const botId = pmId(v.botId, 'botId');
      if (v.archived === true) for (const task of (await store.detail(botId)).tasks) deps.watches?.disarm(task.id);
      const detail = await store.setArchived(input);
      await deps.watches?.reconcile();
      await runtime.releaseBot(botId);
      deps.emit({ type: 'bot', botId });
      const [ctx, data] = await Promise.all([ctxOf(), store.snapshot()]);
      const { state, reason } = stateOf(detail.bot, ctx, data);
      return { ...detail, state, stateReason: reason, persistence: store.persistenceState() };
    }),
  );

  ipc.handle('personal:remove', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'remove');
      const botId = pmId(v.botId, 'botId');
      for (const task of (await store.detail(botId)).tasks) deps.watches?.disarm(task.id);
      await runtime.releaseBot(botId);
      const deleted = await store.deleteBot(input);
      await deps.watches?.reconcile();
      deps.attachments?.reconcile(botId,new Set());
      return deleted;
    }),
  );

  const intakes = new Map<string, {cancelled: boolean}>();
  const prepareAttachment = async (raw: unknown, bytes: boolean) => {
    const v = pmObject(raw, 'attachment'), botId = pmId(v.botId, 'botId'), intentId = pmId(v.intentId, 'intentId');
    if (!deps.attachments || !deps.pickAttachments) throw Error('Attachments unavailable.');
    const key = botId + ':' + intentId;
    if (intakes.has(key) || [...intakes.keys()].some(k=>k.startsWith(botId+':'))) throw Error('Attachment preparation is already in progress.');
    const state = {cancelled: false}; intakes.set(key,state);
    try {
      const snapshot = await store.snapshot();
      if (snapshot.selectedBotId !== botId) throw Error('Select this bot before attaching a file.');
      const {bot} = await store.detail(botId);
      const paths = bytes ? [] : await deps.pickAttachments();
      if(state.cancelled) return [];
      const fresh=await store.snapshot(); const current=fresh.bots.find(b=>b.id===botId);
      if(fresh.selectedBotId!==botId||current?.revision!==bot.revision)throw Error('Bot selection changed. No files were attached.');
      const rows=bytes?[await deps.attachments.stageBytes(bot,v.name,v.base64)]:await deps.attachments.stage(bot,paths);
      if(state.cancelled || (await store.snapshot()).selectedBotId!==botId){for(const d of rows)deps.attachments.remove(bot,d.id);return [];}
      return rows.map(({originalName, ...d})=>d);
    } finally { intakes.delete(key); }
  };
  ipc.handle('personal:attachPick', (_e,input: unknown)=>wrap(()=>prepareAttachment(input,false)));
  ipc.handle('personal:attachBytes', (_e,input: unknown)=>wrap(()=>prepareAttachment(input,true)));
  ipc.handle('personal:attachCancel', (_e,input: unknown)=>wrap(()=>{
    const v=pmObject(input,'cancel'),key=pmId(v.botId,'botId')+':'+pmId(v.intentId,'intentId');const intake=intakes.get(key);if(intake)intake.cancelled=true;
  }));
  ipc.handle('personal:attachStatus', (_e,input:unknown)=>wrap(async()=>{
    const v=pmObject(input,'status'),botId=pmId(v.botId,'botId');await store.detail(botId);
    return deps.attachments?.availability(botId,attachmentIds(v.ids)) ?? [];
  }));
  ipc.handle('personal:attachRemove', (_e,input: unknown)=>wrap(async()=>{
    const v=pmObject(input,'remove'),{bot}=await store.detail(pmId(v.botId,'botId'));if(!deps.attachments)throw Error('Attachments unavailable.');
    deps.attachments.remove(bot,pmId(v.id,'id'));
  }));
  ipc.handle('personal:attachPreview', (_e,input:unknown)=>wrap(async()=>{
    const v=pmObject(input,'preview'),botId=pmId(v.botId,'botId');
    if((await store.snapshot()).selectedBotId!==botId)throw Error('Select this bot before previewing a file.');
    const {bot}=await store.detail(botId);
    if(!deps.attachments)throw Error('Attachments unavailable.');
    return deps.attachments.previewContent(bot,pmId(v.id,'id'));
  }));

  // Admission identity exists before the first disk await, so Stop can fence
  // a pending Send without affecting any other bot, request or transport.
  const admissions = new Map<string, {botId: string; text: string; ids: readonly string[]; reportKey:string; stopped: boolean; turnId?: string; work: Promise<{turnId: string}>}>();
  ipc.handle('personal:send', (_e, input: unknown) => wrap(async () => {
    const v = pmObject(input, 'send'), botId = pmId(v.botId, 'botId');
    const text = typeof v.text === 'string' ? v.text : '';
    const clientRequestId = pmId(v.clientRequestId, 'clientRequestId');
    const ids = attachmentIds(v.attachmentIds);
    const reportContext=parseReportContext(v.reportContext);
    let choiceSource:import('../../personal/contracts.js').PersonalChoiceSource|undefined;
    if(v.choiceSource!==undefined){
      const c=pmObject(v.choiceSource,'choiceSource');
      if(Object.keys(c).some(k=>!['messageId','viewId','blockId','optionIds','botRevision'].includes(k)) ||
        !Number.isInteger(c.botRevision) || (c.botRevision as number)<0 || !Array.isArray(c.optionIds) || c.optionIds.length<1 || c.optionIds.length>4 ||
        !c.optionIds.every(x=>typeof x==='string'&&x.length>0&&x.length<=80) || new Set(c.optionIds).size!==c.optionIds.length)
        throw new PersonalValidationError('invalid-input','choiceSource');
      choiceSource={messageId:pmId(c.messageId,'messageId'),viewId:pmText(c.viewId,256,'viewId'),blockId:pmText(c.blockId,80,'blockId'),optionIds:c.optionIds as string[],botRevision:c.botRevision as number};
    }
    const reportKey=JSON.stringify([reportContext??null,choiceSource??null]);
    const key = botId + ':' + clientRequestId;
    const existing = admissions.get(key);
    if (existing) {
      if (existing.text !== text || existing.reportKey !== reportKey || JSON.stringify(existing.ids) !== JSON.stringify(ids)) throw new PersonalValidationError('invalid-input', 'Request identity does not match this message.');
      return existing.work;
    }
    const admission = {botId, text, ids, reportKey, stopped: false, turnId: undefined as string | undefined, work: null! as Promise<{turnId: string}>};
    admissions.set(key, admission);
    admission.work = (async () => {
      const bot = ids.length ? (await store.detail(botId)).bot : undefined;
      if(ids.length && !deps.attachments)throw Error('Attachments unavailable.');
      const files = ids.length ? await deps.attachments!.validate(bot!,ids) : [];
      if (ids.length && admission.stopped) throw new PersonalValidationError('cancelled', 'Stopped before delivery.');
      if(reportContext)await reports().studioReportContext({botId,messageId:reportContext.messageId,expected:reportContext});
      if(admission.stopped)throw new PersonalValidationError('cancelled','Stopped before delivery.');
      const {turn} = await store.beginTurn({botId, text, clientRequestId, source: 'chat', ...(choiceSource?{choiceSource}:{}), ...(reportContext?{reportContext}:{}), ...(files.length?{attachments:files,attachmentRevision:bot!.revision}:{})});
      if(files.length && turn.finishedAt===null) deps.attachments!.claim(bot!,files,turn.id);
      admission.turnId = turn.id;
      if (admission.stopped) {
        await store.patchTurn(turn.id, t => {
          if (t.finishedAt !== null) return;
          t.status = 'cancelled'; t.finishedAt = new Date().toISOString(); t.pendingApproval = null;
        });
      } else if (turn.status === 'queued' && !runtime.isLive(botId)) {
        // A retried failed commit may already have an in-memory dedupe row.
        // beginTurn has now saved it; start exactly that queued turn once.
        void runtime.run(turn.id).finally(async()=>{
          if(!files.length || !deps.attachments)return;
          const retained=new Set((await store.snapshot()).conversations.find(c=>c.botId===botId)?.messages.flatMap(m=>m.attachments?.map(d=>d.id)??[])??[]);
          deps.attachments.reconcile(botId,retained);
        }).catch(()=>undefined);
      }
      deps.emit({type: 'conversation', botId}); deps.emit({type: 'list'});
      return {turnId: turn.id};
    })().catch(async error => {
      // A failed beginTurn save retains its dedupe row in memory. Preserve
      // an accepted Stop there too, so a later retry can never replay it.
      if (admission.stopped) {
        const data = await store.snapshot();
        const id = data.requestIndex[clientRequestId]?.turnId;
        if (id && data.turns.some(t => t.id === id && t.botId === botId))
          await store.patchTurn(id, t => {
            if (t.finishedAt !== null) return;
            t.status = 'cancelled'; t.finishedAt = new Date().toISOString(); t.pendingApproval = null;
          }).catch(() => undefined);
      }
      throw error;
    }).finally(() => { admissions.delete(key); });
    return admission.work;
  }));

  ipc.handle('personal:cancel', (_e, input: unknown) => wrap(async () => {
    const v = pmObject(input, 'cancel'), botId = pmId(v.botId, 'botId');
    const turnId = v.turnId === undefined ? undefined : pmId(v.turnId, 'turnId');
    const requestId = v.clientRequestId === undefined ? undefined : pmId(v.clientRequestId, 'clientRequestId');
    const admission = requestId === undefined ? undefined : admissions.get(botId + ':' + requestId);
    if (admission) { admission.stopped = true; if (!admission.turnId) return {cancelled: true as const}; }
    let target = turnId ?? admission?.turnId;
    if (!target && requestId !== undefined) {
      const data = await store.snapshot();
      const candidate = data.requestIndex[requestId]?.turnId;
      if (candidate && data.turns.some(t => t.id === candidate && t.botId === botId)) target = candidate;
      else return {cancelled: true as const};
    }
    await runtime.cancel(botId, target);
    return {cancelled: true as const};
  }));

  ipc.handle('personal:decide', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'decide');
      const botId = pmId(v.botId, 'botId');
      const approvalId = pmText(v.approvalId, 256, 'approvalId');
      const choice = pmText(v.choice, 64, 'choice');
      await runtime.decide(botId, approvalId, choice);
      return { decided: true as const };
    }),
  );

  ipc.handle('personal:taskCreate', (_e, input: unknown) => wrap(() => store.createTask(input).then(withState)));
  ipc.handle('personal:taskUpdate', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'taskUpdate'), botId = pmId(v.botId, 'botId'), taskId = pmId(v.taskId, 'taskId');
      if (!(await store.detail(botId)).tasks.some(t => t.id === taskId)) throw new PersonalValidationError('not-found', 'Task not found.');
      if (v.enabled === false) deps.watches?.disarm(taskId);
      const detail = await store.updateTask(input);
      await deps.watches?.reconcile();
      scheduler.kick().catch(() => undefined);
      return detail;
    }),
  );
  ipc.handle('personal:taskDelete', (_e, input: unknown) => wrap(async () => {
    const v = pmObject(input, 'taskDelete'), botId = pmId(v.botId, 'botId'), taskId = pmId(v.taskId, 'taskId');
    if (!(await store.detail(botId)).tasks.some(t => t.id === taskId)) throw new PersonalValidationError('not-found', 'Task not found.');
    deps.watches?.disarm(taskId);
    const result = await store.deleteTask(input);
    await deps.watches?.reconcile();
    return withState(result);
  }));
  ipc.handle('personal:taskRun', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'taskRun');
      const started = await scheduler.runNow(pmId(v.botId, 'botId'), pmId(v.taskId, 'taskId'));
      if (!started) throw new PersonalValidationError('busy', 'Task could not be started.');
      return { started: true as const };
    }),
  );

  ipc.handle('personal:usage', (_e, botId: unknown) =>
    wrap(async () => store.usageOf(pmId(botId, 'botId'))),
  );

  // ── Reactions (user actor only — the muxbot actor is host-internal) ─────
  ipc.handle('personal:react', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'react');
      const emoji = v.emoji === null ? null : v.emoji;
      if (emoji !== null && !isPersonalReactionEmoji(emoji)) throw new PersonalValidationError('invalid-input', 'emoji');
      const message = await store.reactToMessage({
        botId: pmId(v.botId, 'botId'),
        messageId: pmId(v.messageId, 'messageId'),
        actor: 'user',
        emoji,
      });
      deps.emit({ type: 'conversation', botId: message.botId });
      return { message };
    }),
  );

  // ── Connectivity config (capabilities + approved roots + channels) ──────
  const connView = async () =>
    deps.channels !== undefined ? deps.channels.view() : { ...store.config(), channels: { telegram: { enabled: false, credentialSet: false, connected: false, paired: null, botId: null, pairingCode: null, lastError: null, runtime: 'idle' as const }, whatsapp: { enabled: false, credentialSet: false, connected: false, paired: null, botId: null, pairingCode: null, lastError: null, runtime: 'idle' as const, phoneNumberId: null, webhookPath: null } } };

  ipc.handle('personal:connectivity', () => wrap(connView));

  ipc.handle('personal:setCapability', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'setCapability');
      const key = pmText(v.key, 16, 'key');
      if (key !== 'web' && key !== 'files') throw new PersonalValidationError('invalid-input', 'key');
      await store.setCapabilityEnabled(key, v.enabled === true);
      return connView();
    }),
  );

  ipc.handle('personal:fileRootAdd', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'fileRootAdd');
      const raw = pmText(v.path, 1024, 'path');
      const canonical = await canonicalRootPath(raw);
      if (canonical === null) throw new PersonalValidationError('invalid-input', 'That folder cannot be approved — it must be a real folder inside the filesystem, never a drive root.');
      const label = typeof v.label === 'string' && v.label.trim() !== '' ? v.label : canonical.split(/[\\/]/).filter(Boolean).pop() ?? canonical;
      await store.addFileRoot({ path: canonical, label });
      return connView();
    }),
  );

  ipc.handle('personal:fileRootRemove', (_e, input: unknown) =>
    wrap(async () => {
      await store.removeFileRoot(pmId(pmObject(input, 'fileRootRemove').rootId, 'rootId'));
      return connView();
    }),
  );

  // ── Channels (telegram / whatsapp — pairing, connect, disconnect) ───────
  const channelId = (v: Record<string, unknown>): PersonalChannelId => {
    const c = pmText(v.channel, 16, 'channel');
    if (c !== 'telegram' && c !== 'whatsapp') throw new PersonalValidationError('invalid-input', 'channel');
    return c;
  };
  const needChannels = (): PersonalChannels => deps.channels ?? (() => { throw new PersonalValidationError('unsupported', 'Channels are not available in this build.'); })();

  ipc.handle('personal:channelConnect', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'channelConnect');
      const ch = channelId(v);
      if (ch === 'telegram') await needChannels().setTelegramToken(pmText(v.token, 200, 'token'));
      else
        await needChannels().setWhatsAppCredentials({
          phoneNumberId: pmText(v.phoneNumberId, 64, 'phoneNumberId'),
          accessToken: pmText(v.accessToken, 4096, 'accessToken'),
          appSecret: pmText(v.appSecret, 256, 'appSecret'),
          verifyToken: pmText(v.verifyToken, 256, 'verifyToken'),
        });
      return connView();
    }),
  );

  ipc.handle('personal:channelPair', (_e, input: unknown) =>
    wrap(async () => needChannels().mintPairing(channelId(pmObject(input, 'channelPair')))),
  );

  ipc.handle('personal:channelEnable', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'channelEnable');
      await needChannels().enableChannel(channelId(v), v.enabled === true);
      return connView();
    }),
  );

  ipc.handle('personal:channelBot', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'channelBot');
      const botId = v.botId === null ? null : pmId(v.botId, 'botId');
      if (botId !== null && !(await store.snapshot()).bots.some((b) => b.id === botId))
        throw new PersonalValidationError('not-found', 'botId');
      await needChannels().bindBot(channelId(v), botId);
      return connView();
    }),
  );

  ipc.handle('personal:channelUnpair', (_e, input: unknown) =>
    wrap(async () => {
      await needChannels().unpair(channelId(pmObject(input, 'channelUnpair')));
      return connView();
    }),
  );

  ipc.handle('personal:channelDisconnect', (_e, input: unknown) =>
    wrap(async () => {
      await needChannels().disconnect(channelId(pmObject(input, 'channelDisconnect')));
      return connView();
    }),
  );

  ipc.handle('personal:channelTest', (_e, input: unknown) =>
    wrap(async () => {
      const res = await needChannels().sendTest(channelId(pmObject(input, 'channelTest')));
      return { sent: res.sent };
    }),
  );

  // ── Shared-mode product link (MODE P) + deep-link/pair-confirm (MODE D) ──
  const tgOnly = (v: Record<string, unknown>): 'telegram' => {
    if (channelId(v) !== 'telegram')
      throw new PersonalValidationError('unsupported', 'This action is Telegram-only.');
    return 'telegram';
  };

  ipc.handle('personal:channelLinkBegin', (_e, input: unknown) =>
    wrap(async () => {
      tgOnly(pmObject(input, 'channelLinkBegin'));
      return needChannels().linkBegin();
    }),
  );

  ipc.handle('personal:channelLinkConfirm', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'channelLinkConfirm');
      tgOnly(v);
      const uid = pmText(v.telegramUserId, 32, 'telegramUserId');
      const cfg = store.config().channels.telegram;
      if (cfg.link?.identity === null || cfg.link?.identity === undefined || cfg.link.identity.telegramUserId !== uid)
        throw new PersonalValidationError('invalid-input', 'That identity is not the one awaiting confirmation.');
      await needChannels().linkConfirm();
      return connView();
    }),
  );

  ipc.handle('personal:channelLinkCancel', (_e, input: unknown) =>
    wrap(async () => {
      tgOnly(pmObject(input, 'channelLinkCancel'));
      await needChannels().linkCancel();
      return connView();
    }),
  );

  ipc.handle('personal:channelPairConfirm', (_e, input: unknown) =>
    wrap(async () => {
      const ch = channelId(pmObject(input, 'channelPairConfirm'));
      await needChannels().pairConfirm(ch);
      return connView();
    }),
  );

  ipc.handle('personal:channelPairDismiss', (_e, input: unknown) =>
    wrap(async () => {
      const ch = channelId(pmObject(input, 'channelPairDismiss'));
      await needChannels().pairDismiss(ch);
      return connView();
    }),
  );

  ipc.handle('personal:channelDeepLink', (_e, input: unknown) =>
    wrap(async () => {
      tgOnly(pmObject(input, 'channelDeepLink'));
      return needChannels().mintDeepLink();
    }),
  );

  ipc.handle('personal:channelOpenChat', (_e, input: unknown) =>
    wrap(async () => {
      const ch = channelId(pmObject(input, 'channelOpenChat'));
      return needChannels().openChat(ch);
    }),
  );

  // Explicit desktop → already-paired channel delivery of one existing
  // conversation message (selected result/report). Ids only — the host
  // resolves the bounded text; audited via message.delivery.
  ipc.handle('personal:deliver', (_e, input: unknown) =>
    wrap(async () => {
      const v = pmObject(input, 'deliver');
      const botId = pmId(v.botId, 'botId');
      try {
        return await needChannels().deliverMessage(
          channelId(v),
          botId,
          pmId(v.messageId, 'messageId'),
        );
      } finally {
        // Delivery audit lands on the message row — refresh the open detail
        // so the sent/failed tag appears without a manual reload.
        deps.emit({ type: 'conversation', botId });
      }
    }),
  );

  async function withState(detail: Awaited<ReturnType<PersonalStore['detail']>>) {
    const [ctx, data] = await Promise.all([ctxOf(), store.snapshot()]);
    const { state, reason } = stateOf(detail.bot, ctx, data);
    return { ...detail, state, stateReason: reason, persistence: store.persistenceState() };
  }

  return {
    dispose: () => {
      unsubscribe();
      unsubProviders();
      catalogRead.dispose();
      if (catalogTimer !== null) clearTimeout(catalogTimer);
    },
  };
}

