// Mounted usePersonalMuxBot seam test. Run with NODE_PATH pointed at the
// remediation campaign's isolated test-tools/node_modules (jsdom).
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';
import type { PersonalApi, PersonalDetail, PersonalResult } from '../../personal/contracts.js';
import type { StudioReportContextRef } from '../../personal/notices.js';
import { usePersonalMuxBot } from './state.js';
import { reportContextForRetry } from './report-context-selection.js';

type SendInput = Parameters<PersonalApi['send']>[0];
type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function ok<T>(value: T): PersonalResult<T> { return { ok: true, value }; }
function fail(code: string, message: string): PersonalResult<never> { return { ok: false, error: { code, message } }; }

const REF_A: StudioReportContextRef = { messageId: 'notice-a', projectId: 'project-a', officeId: 'office-a', jobId: 'job-a', reportVersion: 'v1', routeId: 'route-a', sourceHash: 'hash-a' };
const REF_B: StudioReportContextRef = { messageId: 'notice-b', projectId: 'project-b', officeId: 'office-b', jobId: 'job-b', reportVersion: 'v2', routeId: 'route-b', sourceHash: 'hash-b' };
const FILE_A = { id: 'attachment-a', ownerId: 'bot:bot-a', displayName: 'a.txt', byteCount: 12, charCount: 12, sha256: 'a'.repeat(64), createdAt: '2026-10-10T00:00:00.000Z', kind: 'text', mediaType: 'text/plain' } as AttachmentDescriptor;
const FILE_B = { ...FILE_A, id: 'attachment-b', ownerId: 'bot:bot-b', displayName: 'b.txt' } as AttachmentDescriptor;

function emptyDetail(botId: string): PersonalDetail {
  return { bot: { id: botId }, messages: [], turns: [] } as unknown as PersonalDetail;
}

describe('usePersonalMuxBot report-context send admission', () => {
  it('captures synchronously, fences retry identity, survives remount, and preserves stop races', async () => {
    const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (url: string, options: object) => { window: Window & typeof globalThis; close(): void } };
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' });
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: dom.window }, document: { configurable: true, value: dom.window.document },
      navigator: { configurable: true, value: dom.window.navigator }, HTMLElement: { configurable: true, value: dom.window.HTMLElement },
      HTMLInputElement: { configurable: true, value: dom.window.HTMLInputElement }, Event: { configurable: true, value: dom.window.Event },
      MouseEvent: { configurable: true, value: dom.window.MouseEvent }, Node: { configurable: true, value: dom.window.Node },
      sessionStorage: { configurable: true, value: dom.window.sessionStorage },
    });

    const sent: Array<{ input: SendInput; deferred: Deferred<PersonalResult<{ turnId: string }>> }> = [];
    const cancellations: Parameters<PersonalApi['cancel']>[0][] = [];
    const details = new Map<string, PersonalDetail>([['bot-a', emptyDetail('bot-a')], ['bot-b', emptyDetail('bot-b')]]);
    const api = {
      list: async () => ok({ selectedBotId: 'bot-a', bots: [] }),
      catalog: async () => ok({}),
      detail: async (botId: string) => ok(details.get(botId) ?? emptyDetail(botId)),
      send: (input: SendInput) => {
        const pending = deferred<PersonalResult<{ turnId: string }>>();
        sent.push({ input, deferred: pending });
        return pending.promise;
      },
      cancel: async (input: Parameters<PersonalApi['cancel']>[0]) => { cancellations.push(input); return ok({ cancelled: true }); },
      onEvent: () => () => {},
    } as unknown as PersonalApi;
    Object.defineProperty(dom.window, 'muxPersonal', { configurable: true, value: api });

    const [{ createRoot }, { flushSync }] = await Promise.all([import('react-dom/client'), import('react-dom')]);
    type HookState = ReturnType<typeof usePersonalMuxBot>;
    const holder: { current: HookState | null } = { current: null };
    const state = (): HookState => {
      if (holder.current === null) throw new Error('hook has not rendered');
      return holder.current;
    };
    function Harness(): null { holder.current = usePersonalMuxBot(); return null; }
    const host = document.createElement('main');
    document.body.append(host);
    let root = createRoot(host);
    const tick = async (fn?: () => void): Promise<void> => {
      if (fn) flushSync(fn);
      await new Promise(resolve => setTimeout(resolve, 0));
      await new Promise(resolve => setTimeout(resolve, 0));
    };
    const mount = async (): Promise<void> => { flushSync(() => root.render(<Harness />)); await tick(); };
    try {
      await mount();
      assert.ok(state().send, 'production hook exposes synchronous send seam');

      const admitted = state().send!('bot-a', 'Original question', undefined, [FILE_A], REF_A);
      assert.equal(admitted, true, 'initial send reports admission after pending capture');
      assert.equal(state().send!('bot-a', 'duplicate', undefined, [], REF_B), false, 'same-bot duplicate admission is rejected synchronously');
      assert.equal(state().send!('bot-b', 'Independent bot question', undefined, [FILE_B], REF_B), true, 'another bot has an independent admission slot');
      assert.equal(sent.length, 2, 'only accepted requests reached the API');
      assert.equal(sent[0].input.reportContext?.jobId, REF_A.jobId, 'first host call has source A');
      assert.deepEqual(sent[0].input.attachmentIds, [FILE_A.id], 'first host call has attachment A');
      assert.equal(sent[1].input.reportContext?.jobId, REF_B.jobId, 'second bot carries only source B');
      assert.deepEqual(sent[1].input.attachmentIds, [FILE_B.id], 'second bot carries only attachment B');
      const requestIdA = sent[0].input.clientRequestId;
      assert.equal(state().send!('bot-a', 'foreign retry', requestIdA, undefined, REF_A), false, 'a live request cannot be retried');
      assert.equal(state().send!('bot-b', 'foreign retry', requestIdA, undefined, REF_A), false, 'a retry id cannot cross bots');
      assert.equal(state().send!('bot-a', 'unknown retry', 'unknown-request', undefined, REF_A), false, 'unknown retry ids are rejected');

      sent[0].deferred.resolve(fail('offline', 'Provider admission failed.'));
      await tick();
      const failedA = state().pending!.find(row => row.clientRequestId === requestIdA)!;
      assert.equal(failedA.status, 'failed');
      assert.equal(failedA.reportContext?.jobId, REF_A.jobId, 'failed pending row retains source A');

      // Simulate the composer selecting report B while the user retries row A.
      // Retry identity must win over all newly supplied text/source/files.
      const retryRef = reportContextForRetry(failedA.reportContext);
      assert.equal(state().send!('bot-a', 'changed composer draft', requestIdA, [FILE_B], REF_B), true, 'failed request is retryable');
      assert.equal(sent[2].input.text, 'Original question', 'retry text remains bound to original request');
      assert.equal(sent[2].input.reportContext?.jobId, REF_A.jobId, 'retry ignores newly selected source B');
      assert.deepEqual(sent[2].input.attachmentIds, [FILE_A.id], 'retry retains original attachment ids');
      assert.equal(retryRef?.jobId, REF_A.jobId, 'renderer retry helper returns original ref');
      sent[1].deferred.resolve(fail('offline', 'Bot B provider admission failed.'));
      sent[2].deferred.resolve(fail('offline', 'Retry acknowledgement failed.'));
      await tick();

      // sessionStorage hydration maps pending rows to failed without dropping identity.
      flushSync(() => root.unmount());
      root = createRoot(host);
      holder.current = null;
      await mount();
      const restoredA = state().pending!.find(row => row.clientRequestId === requestIdA)!;
      assert.equal(restoredA.status, 'failed', 'pending request restores in a recoverable state');
      assert.equal(restoredA.reportContext?.jobId, REF_A.jobId, 'remount preserves report ref');
      assert.deepEqual(restoredA.attachments?.map(file => file.id), [FILE_A.id], 'remount preserves attachment identity');
      assert.equal(state().pending!.find(row => row.botId === 'bot-b')?.reportContext?.jobId, REF_B.jobId, 'bot B pending state remains isolated');

      // Re-admit A after restore, stop while its API promise is pending, then
      // deliver a late ACK. The stop state must win and keep the same identity.
      assert.equal(state().send!('bot-a', 'retry after refresh', requestIdA), true);
      state().stop!('bot-a');
      await tick();
      assert.ok(cancellations.some(input => input.botId === 'bot-a' && input.clientRequestId === requestIdA), 'Stop targets the captured request id');
      assert.equal(state().pending!.find(row => row.clientRequestId === requestIdA)?.status, 'stopping');
      sent[3].deferred.resolve(ok({ turnId: 'turn-a-late' }));
      await tick();
      const stopped = state().pending!.find(row => row.clientRequestId === requestIdA)!;
      assert.equal(stopped.status, 'stopping', 'late provider ACK cannot undo Stop');
      assert.equal(stopped.reportContext?.jobId, REF_A.jobId, 'late ACK retains source identity');

      // The other bot can send while A is stopping, with no inherited context.
      assert.equal(state().send!('bot-b', 'new unrelated question'), true);
      assert.equal(sent[4].input.reportContext, undefined, 'next unrelated send does not inherit A or B context');
      assert.equal(sent[4].input.attachmentIds, undefined, 'next unrelated send does not inherit old attachments');

      // Mark A's stopped turn terminal and refresh; after settlement a new A
      // send is also context-free.
      details.set('bot-a', {
        ...emptyDetail('bot-a'),
        messages: [{ id: 'user-a', botId: 'bot-a', role: 'user', text: 'Original question', at: 'x', clientRequestId: requestIdA }],
        turns: [{ id: 'turn-a-late', botId: 'bot-a', userMessageId: 'user-a', finishedAt: 'y' }],
      } as unknown as PersonalDetail);
      await state().refreshDetail('bot-a');
      await tick();
      assert.equal(state().pending!.some(row => row.clientRequestId === requestIdA), false, 'settled stopped request leaves pending state');
      assert.equal(state().send!('bot-a', 'following question'), true);
      assert.equal(sent[5].input.reportContext, undefined, 'post-stop next send has no stale report context');
    } finally {
      flushSync(() => root.unmount());
      host.remove();
      dom.window.sessionStorage.clear();
      Reflect.deleteProperty(globalThis, 'sessionStorage');
      dom.window.close();
    }
  });
});
