import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';
import { CoalescedRead } from '../../shared/coalesced-read.js';
import { pendingSettled, type PendingMessage } from './pending.js';
// Personal MuxBot renderer state: one hook owns the window.muxPersonal
// bridge, event subscription, and per-bot live deltas. Mirrors the Studio
// state hook pattern — structured results, typed events, never a generic
// invoke.

import * as React from 'react';
import type {
  PersonalApi,
  PersonalCatalog,
  PersonalChoiceSource,
  PersonalDetail,
  PersonalList,
} from '../../personal/contracts.js';

export interface PersonalState {
  readonly pending?: readonly PendingMessage[];
  /** True only after the request and report ref are captured in pending state. */
  readonly send?: (botId: string, text: string, retryId?: string, attachments?: readonly AttachmentDescriptor[], reportContext?:import('../../personal/notices.js').StudioReportContextRef, choiceSource?: PersonalChoiceSource) => boolean;
  readonly stop?: (botId: string) => void;
  readonly api: PersonalApi | null;
  readonly list: PersonalList | null;
  readonly detail: PersonalDetail | null;
  readonly catalog: PersonalCatalog | null;
  /** Live streamed text per turnId — arrives over 'delta' events. */
  readonly deltas: Readonly<Record<string, string>>;
  readonly error: string | null;
  readonly refreshList: () => Promise<void>;
  readonly refreshDetail: (botId: string) => Promise<void>;
  readonly loadEarlier?: (botId: string) => Promise<void>;
  readonly refreshCatalog: () => Promise<void>;
  readonly call: <T>(fn: (api: PersonalApi) => Promise<{ ok: true; value: T } | { ok: false; error: { code: string; message: string } }>) => Promise<T | null>;
}

export function usePersonalMuxBot(): PersonalState {
  const api = React.useMemo<PersonalApi | null>(
    () => (typeof window === 'undefined' ? null : (window.muxPersonal ?? null)),
    [],
  );
  const [list, setList] = React.useState<PersonalList | null>(null);
  const [detail, setDetail] = React.useState<PersonalDetail | null>(null);
  const [catalog, setCatalog] = React.useState<PersonalCatalog | null>(null);
  const [deltas, setDeltas] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState<PendingMessage[]>(() => {
    try { return JSON.parse(sessionStorage.getItem('mux-personal-pending-v1') ?? '[]')
      .filter((p: PendingMessage) => typeof p.botId === 'string' && typeof p.clientRequestId === 'string' && typeof p.text === 'string')
      .slice(-50).map((p: PendingMessage) => ({...p, status: 'failed', error: 'Delivery is unconfirmed. Check the conversation or retry safely.'})); }
    catch { return []; }
  });
  const pendingRef = React.useRef(pending);
  const updatePending = React.useCallback((fn: (p: PendingMessage[]) => PendingMessage[]) => {
    const next = fn(pendingRef.current); pendingRef.current = next; setPending(next);
    try { sessionStorage.setItem('mux-personal-pending-v1', JSON.stringify(next)); } catch { /* Storage may be unavailable; visible draft remains. */ }
  }, []);
  const detailRef = React.useRef(detail); detailRef.current = detail;
  const historyCache = React.useRef(new Map<string, PersonalDetail>());
  const olderReads = React.useRef(new Set<string>());
  const selectedRef = React.useRef<string | null>(null);
  const selectionEpoch = React.useRef(0);
  selectedRef.current = list?.selectedBotId ?? null;

  const call = React.useCallback(
    async <T,>(fn: (api: PersonalApi) => Promise<{ ok: true; value: T } | { ok: false; error: { code: string; message: string } }>): Promise<T | null> => {
      if (api === null) return null;
      const r = await fn(api);
      if (!r.ok) {
        setError(r.error.message);
        return null;
      }
      setError(null);
      return r.value;
    },
    [api],
  );

  const reads = React.useRef<{
    list: CoalescedRead<Awaited<ReturnType<PersonalApi['list']>>>;
    catalog: CoalescedRead<Awaited<ReturnType<PersonalApi['catalog']>>>;
    details: Map<string, CoalescedRead<Awaited<ReturnType<PersonalApi['detail']>>>>;
  } | null>(null);
  const refreshList = React.useCallback(async () => {
    const read = reads.current?.list; if (!read) return;
    read.invalidate(); await read.read().catch(() => undefined);
  }, []);
  const refreshCatalog = React.useCallback(async () => {
    const read = reads.current?.catalog; if (!read) return;
    read.invalidate(); await read.read().catch(() => undefined);
  }, []);
  const refreshDetail = React.useCallback(async (botId: string) => {
    const owner = reads.current; if (!owner || !api) return;
    let read = owner.details.get(botId);
    if (!read) {
      read = new CoalescedRead(() => readHistoryUpdate(api, botId, historyCache.current.get(botId)), r => {
        if (reads.current !== owner) return;
        if (!r.ok) { if (selectedRef.current === botId) setError(r.error.message); return; }
        updatePending(items => items.filter(p => !pendingSettled(p, r.value)));
        if (selectedRef.current !== botId) return;
        const prior = historyCache.current.get(botId);
        const value = r.value.history && prior ? mergeHistory(prior, r.value, false) : r.value;
        historyCache.current.set(botId, value);
        setDetail(value);
        const live = new Set(value.turns.filter(t => t.finishedAt === null).map(t => t.id));
        const settled = new Set([...r.value.turns.filter(t => t.finishedAt !== null).map(t => t.id), ...(prior?.turns.filter(t => t.finishedAt === null && !live.has(t.id)).map(t => t.id) ?? [])]);
        setDeltas(d => {
          const next = Object.fromEntries(Object.entries(d).filter(([k]) => !settled.has(k)));
          return Object.keys(next).length === Object.keys(d).length ? d : next;
        });
      }); owner.details.set(botId, read);
    }
    read.invalidate(); await read.read().catch(() => undefined);
  }, [api, updatePending]);
  const loadEarlier = React.useCallback(async (botId: string) => {
    const owner = reads.current;
    const epoch = selectionEpoch.current;
    const current = historyCache.current.get(botId);
    const before = current?.history?.before;
    if (!owner || !api?.historyPage || !before || olderReads.current.has(botId)) return;
    olderReads.current.add(botId);
    try {
      const result = await api.historyPage(botId, before);
      if (reads.current !== owner || selectedRef.current !== botId || selectionEpoch.current !== epoch) return;
      if (!result.ok) { setError(result.error.message); return; }
      const latest = historyCache.current.get(botId);
      if (!latest || latest.history?.before !== before) return;
      const merged = mergeHistory(latest, result.value, true);
      historyCache.current.set(botId, merged); setDetail(merged);
    } catch (error) { if (reads.current === owner && selectedRef.current === botId) setError(String(error)); }
    finally { olderReads.current.delete(botId); }
  }, [api]);
  React.useEffect(() => {
    if (!api) return;
    const owner = {
      list: new CoalescedRead(() => api.list(), r => {
        if (!r.ok) return;
        if (selectedRef.current !== r.value.selectedBotId) { selectionEpoch.current++; setDetail(null); }
        selectedRef.current = r.value.selectedBotId; setList(r.value);
      }),
      catalog: new CoalescedRead(() => api.catalog(), r => { if (r.ok) setCatalog(r.value); }),
      details: new Map<string, CoalescedRead<Awaited<ReturnType<PersonalApi['detail']>>>>(),
    }; reads.current = owner;
    void refreshList(); void refreshCatalog();
    const off = api.onEvent(event => {
      switch (event.type) {
        case 'list':
          void refreshList();
          if (selectedRef.current) void refreshDetail(selectedRef.current);
          break;
        case 'bot': case 'conversation': case 'task':
          if (event.botId === selectedRef.current) void refreshDetail(event.botId);
          void refreshList(); break;
        case 'turn': case 'approval': case 'approval-resolved':
          if (event.botId === selectedRef.current || pendingRef.current.some(p => p.botId === event.botId)) void refreshDetail(event.botId);
          else void refreshList(); break;
        case 'delta': setDeltas(d => ({...d, [event.turnId]: (d[event.turnId] ?? '') + event.text})); break;
        case 'catalog': void refreshCatalog(); break;
      }
    });
    return () => { off(); owner.list.dispose(); owner.catalog.dispose(); for (const r of owner.details.values()) r.dispose(); if (reads.current === owner) reads.current = null; };
  }, [api, refreshList, refreshDetail, refreshCatalog]);

  const send = React.useCallback((botId: string, text: string, retryId?: string, attachments?: readonly AttachmentDescriptor[], reportContext?:import('../../personal/notices.js').StudioReportContextRef, choiceSource?: PersonalChoiceSource): boolean => {
    if (!api) return false;
    const retry = retryId === undefined ? undefined : pendingRef.current.find(p => p.clientRequestId === retryId);
    if (retryId !== undefined && (!retry || retry.botId !== botId || retry.status !== 'failed')) return false;
    if (pendingRef.current.some(p => p.botId === botId && p.status !== 'failed')) return false;
    const clientRequestId = retryId ?? 'req-' + crypto.randomUUID();
    const files = retry?.attachments ?? (retryId === undefined ? attachments : undefined);
    const context = retry?.reportContext ?? (retryId === undefined && reportContext ? {
      messageId: reportContext.messageId,
      projectId: reportContext.projectId,
      officeId: reportContext.officeId,
      jobId: reportContext.jobId,
      reportVersion: reportContext.reportVersion,
      routeId: reportContext.routeId,
      sourceHash: reportContext.sourceHash,
    } : undefined);
    const choice = retry?.choiceSource ?? (retryId === undefined && choiceSource ? {
      messageId: choiceSource.messageId,
      viewId: choiceSource.viewId,
      blockId: choiceSource.blockId,
      optionIds: [...choiceSource.optionIds],
      botRevision: choiceSource.botRevision,
    } : undefined);
    const capturedText = retry?.text ?? text;
    const row: PendingMessage = {botId, clientRequestId, text: capturedText, ...(context?{reportContext:context}:{}), ...(choice?{choiceSource:choice}:{}), ...(files?.length?{attachments:files}:{}), at: new Date().toISOString(), status: 'submitting'};
    updatePending(p => [...p.filter(x => x.clientRequestId !== clientRequestId), row]);
    void api.send({botId, text: capturedText, clientRequestId, ...(context?{reportContext:context}:{}), ...(choice?{choiceSource:choice}:{}), ...(files?.length?{attachmentIds:files.map(f=>f.id)}:{})}).then(r => {
      updatePending(p => p.map(x => x.clientRequestId !== clientRequestId ? x : r.ok
        ? {...x, turnId: r.value.turnId, status: x.status === 'stopping' ? 'stopping' : 'accepted'}
        : {...x, status: 'failed', error: r.error.message}));
      void refreshDetail(botId); void refreshList();
    }, error => { updatePending(p => p.map(x => x.clientRequestId !== clientRequestId ? x : {...x, status: 'failed', error: String(error)})); });
    return true;
  }, [api, updatePending, refreshDetail, refreshList]);
  const stop = React.useCallback((botId: string) => {
    if (!api) return;
    const existing = pendingRef.current.find(p => p.botId === botId && p.status !== 'failed');
    if (existing?.status === 'stopping') return;
    const d = detailRef.current?.bot.id === botId ? detailRef.current : null;
    const turn = d?.turns.find(t => t.finishedAt === null);
    if (!existing && !turn) return;
    const message = turn && d?.messages.find(m => m.id === turn.userMessageId);
    const row: PendingMessage = existing ?? {botId, clientRequestId: message?.clientRequestId ?? 'stop-' + turn!.id,
      turnId: turn!.id, text: message?.text ?? '', at: message?.at ?? new Date().toISOString(), status: 'accepted'};
    updatePending(p => [...p.filter(x => x.clientRequestId !== row.clientRequestId), {...row, status: 'stopping'}]);
    void api.cancel({botId, ...(row.turnId ? {turnId: row.turnId} : {clientRequestId: row.clientRequestId})}).then(r => {
      if (!r.ok) {
        setError(r.error.message);
        updatePending(p => p.map(x => x.clientRequestId === row.clientRequestId ? {...x, status: 'accepted', error: r.error.message} : x));
      }
      void refreshDetail(botId);
    }, error => {
      setError(String(error));
      updatePending(p => p.map(x => x.clientRequestId === row.clientRequestId ? {...x, status: 'accepted', error: String(error)} : x));
    });
  }, [api, updatePending, refreshDetail]);

  // Detail follows the selected bot.
  React.useEffect(() => {
    const id = list?.selectedBotId;
    if (id !== undefined && id !== null) void refreshDetail(id);
    if (id === null) setDetail(null);
  }, [list?.selectedBotId, refreshDetail]);

  return { api, list, detail, catalog, deltas, error, pending, send, stop, refreshList, refreshDetail, loadEarlier, refreshCatalog, call };
}

/** Bridge missed recent pages before publishing; a burst must not strand a hole
 * behind the older cursor or discard the reader's already loaded messages. */
export async function readHistoryUpdate(api: PersonalApi, botId: string, prior?: PersonalDetail): Promise<Awaited<ReturnType<PersonalApi['detail']>>> {
  if (!api.historyPage) return api.detail(botId);
  const result = await api.historyPage(botId);
  if (!result.ok) return result;
  let value = result.value;
  const tail = prior?.messages.at(-1)?.id;
  const cursors = new Set<string>();
  while (tail && value.history?.before && !value.messages.some(message => message.id === tail)) {
    const cursor = value.history.before;
    if (cursors.has(cursor)) return { ok: false, error: { code: 'HISTORY_CURSOR_STALLED', message: 'History could not be synchronized. Retry loading this conversation.' } };
    cursors.add(cursor);
    const older = await api.historyPage(botId, cursor);
    if (!older.ok) return older;
    value = mergeHistory(value, older.value, true);
  }
  return { ok: true, value };
}

/** Existing object identities survive unchanged snapshots, so completed rows stay memoized. */
export function mergeHistory(current: PersonalDetail, page: PersonalDetail, older: boolean): PersonalDetail {
  if (current.bot.id !== page.bot.id) return current;
  const merge = <T extends { readonly id: string }>(existing: readonly T[], incoming: readonly T[]) => {
    const prior = new Map(existing.map(row => [row.id, row]));
    const fresh = incoming.map(row => { const old = prior.get(row.id); return old && JSON.stringify(old) === JSON.stringify(row) ? old : row; });
    const replacements = new Map(fresh.map(row => [row.id, row]));
    // An older-page reply can race a fresh status/reaction snapshot. It fills gaps only.
    const kept = older ? existing : existing.map(row => replacements.get(row.id) ?? row);
    const added = fresh.filter(row => !prior.has(row.id));
    return older ? [...added, ...kept] : [...kept, ...added];
  };
  const activeIds = new Set(page.turns.filter(turn => turn.finishedAt === null).map(turn => turn.id));
  const turns = merge(current.turns, older ? page.turns.filter(turn => turn.finishedAt !== null) : page.turns)
    .filter(turn => older || turn.finishedAt !== null || activeIds.has(turn.id));
  return { ...(older ? current : page), messages: merge(current.messages, page.messages), turns,
    history: { before: older ? page.history?.before ?? null : current.history?.before ?? null, total: Math.max(current.history?.total ?? 0, page.history?.total ?? 0) } };
}
