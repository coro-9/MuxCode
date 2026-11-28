import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalThread } from '../muxboost/contracts.js';

export interface PasteRecovery { chars: number; bytes: number; text: string; caret: number }
export interface StagedPaste extends PasteRecovery { id: string }
export interface OversizedPaste { chars: number; bytes: number; text: string }
interface IntakeState {
  pending: number;
  note: StagedPaste | null;
  failed: PasteRecovery | null;
  oversized: OversizedPaste | null;
}
const EMPTY: Readonly<IntakeState> = { pending: 0, note: null, failed: null, oversized: null };

/** Recovery buffers belong to the originating chat, including delayed replies. */
export function useAttachmentIntakeState(owner: string | null) {
  const [states, setStates] = useState<Readonly<Record<string, IntakeState>>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const update = useCallback((id: string, edit: (state: Readonly<IntakeState>) => IntakeState) => {
    setStates(previous => ({ ...previous, [id]: edit(previous[id] ?? EMPTY) }));
  }, []);
  useEffect(() => () => { for (const timer of timers.current.values()) clearTimeout(timer); timers.current.clear(); }, []);
  const begin = useCallback((id: string) => {
    update(id, state => ({ ...state, pending: state.pending + 1 }));
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      update(id, state => ({ ...state, pending: Math.max(0, state.pending - 1) }));
    };
  }, [update]);
  const setNote = useCallback((id: string, note: StagedPaste | null) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    update(id, state => ({ ...state, note }));
    if (note) timers.current.set(id, setTimeout(() => {
      timers.current.delete(id);
      update(id, state => state.note === note ? { ...state, note: null } : { ...state });
    }, 10_000));
  }, [update]);
  const setFailed = useCallback((id: string, failed: PasteRecovery | null, expected?: PasteRecovery) => update(id, state => expected && state.failed !== expected ? { ...state } : ({ ...state, failed })), [update]);
  const clearFileNote = useCallback((id: string, fileIds: readonly string[]) => update(id, state => state.note && fileIds.includes(state.note.id) ? { ...state, note: null } : { ...state }), [update]);
  const setOversized = useCallback((id: string, oversized: OversizedPaste | null) => update(id, state => ({ ...state, oversized })), [update]);
  return { ...(owner ? states[owner] ?? EMPTY : EMPTY), begin, setNote, setFailed, setOversized, clearFileNote };
}

/** A stale draft callback can only update the same still-present file object. */
export function ownsDraftFile<T>(draft: { intakeId: string; files: readonly T[] } | null, intakeId: string, file: T): boolean {
  return draft?.intakeId === intakeId && draft.files.includes(file);
}

/** Local chat currently acknowledges only through its durable returned thread.
 * A resolved call can contain a failed/stopped status, so resolution is not success. */
export function localSubmissionOutcome(thread: LocalThread, owner: string, priorIds: ReadonlySet<string>, submitted: string): 'completed' | 'failed' | 'unconfirmed' {
  if (thread.id !== owner) return 'unconfirmed';
  const added = thread.messages.filter(message => !priorIds.has(message.id));
  const users = added.filter(message => message.role === 'user');
  if (users.length !== 1 || users[0].text !== submitted) return 'unconfirmed';
  const after = added.slice(added.indexOf(users[0]) + 1);
  if (after.some(message => message.role === 'status')) return 'failed';
  return after.at(-1)?.role === 'assistant' ? 'completed' : 'unconfirmed';
}

export interface LocalOriginalRequest { id: string; attachmentIds: readonly string[]; authorityEpoch: string; generation?: string; sequence?: number }

/** Match MAIN's durable message, never a filename or a successful inference alone.
 * A current-authorized retry can return a receipt accepted in an earlier epoch. */
export function localOriginalAcceptance(thread: LocalThread, owner: string, projectId: string | null, submitted: string, request: LocalOriginalRequest): { messageId: string; acceptedIds: string[]; inference: 'completed' | 'failed' | 'unconfirmed' } | null {
  if (thread.id !== owner || thread.projectId !== projectId) return null;
  const matches = thread.messages.filter(message => message.role === 'user' && message.originalSubmission?.id === request.id);
  if (matches.length !== 1) return null;
  const message = matches[0], submission = message.originalSubmission!;
  if (message.text !== submitted || submission.owner !== owner || submission.projectId !== projectId || submission.messageId !== message.id || submission.generation !== request.generation || submission.sequence !== request.sequence ||
      typeof submission.authorityEpoch !== 'string' || !submission.authorityEpoch || !/^[a-f0-9]{64}$/i.test(submission.requestSha256) || typeof submission.acceptedAt !== 'string' || !Number.isFinite(Date.parse(submission.acceptedAt)) ||
      !Array.isArray(submission.attachmentIds) || submission.attachmentIds.length !== request.attachmentIds.length ||
      submission.attachmentIds.some((id, index) => id !== request.attachmentIds[index]) || new Set(submission.attachmentIds).size !== submission.attachmentIds.length) return null;
  const files = message.attachmentReceipts ?? [];
  if (!Array.isArray(files) || files.length > request.attachmentIds.length || files.some(file => !file || typeof file !== 'object') || new Set(files.map(file => file.id)).size !== files.length || files.some(file =>
    !/^[a-f0-9-]{36}$/i.test(file.id) || !request.attachmentIds.includes(file.id) || file.owner !== owner || file.conversationId !== owner || file.projectId !== projectId ||
    file.submissionId !== request.id || file.messageId !== message.id || file.authorityEpoch !== submission.authorityEpoch ||
    file.direction !== 'inbound' || file.extraction !== 'text-extracted' || !/^[a-f0-9-]{36}$/i.test(file.runId) ||
    !/^[a-f0-9]{64}$/i.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || typeof file.originalName !== 'string' || !file.originalName)) return null;
  const after = thread.messages.slice(thread.messages.indexOf(message) + 1);
  const nextUser = after.findIndex(row => row.role === 'user');
  const response = nextUser === -1 ? after : after.slice(0, nextUser);
  return { messageId: message.id, acceptedIds: files.map(file => file.id), inference: response.some(row => row.role === 'status') ? 'failed' : response.at(-1)?.role === 'assistant' ? 'completed' : 'unconfirmed' };
}
