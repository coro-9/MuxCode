import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

// Candidate integration test. It bundles the actual preload.ts plus its real
// muxboost/muxbot sub-bridges to an OS temp file, replacing only Electron's
// native module with a deterministic IPC/contextBridge double. No product
// bundle, Electron process, provider, or app profile is involved.
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

test('actual exposed preload bridge keeps only current-epoch settled scope and recovers after failed opens', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mux-preload-bridge-'));
  const harness: any = { exposed: {}, calls: [], listeners: new Map(), epoch: 'epoch-A', openReply: null, stateReplies: [], readReached: null };
  (globalThis as any).__muxcodePreloadHarness = harness;
  try {
    const electronMock = `
      const h = globalThis.__muxcodePreloadHarness;
      export const webFrame = { getZoomFactor() { throw Error('Caption geometry is outside this IPC-only fixture'); } };
      export const contextBridge = { exposeInMainWorld(name, api) { h.exposed[name] = api; } };
      export const ipcRenderer = {
        invoke(channel, ...args) { h.calls.push({ channel, args }); return h.invoke(channel, ...args); },
        on(channel, listener) { const rows = h.listeners.get(channel) || new Set(); rows.add(listener); h.listeners.set(channel, rows); },
        removeListener(channel, listener) { h.listeners.get(channel)?.delete(listener); }
      };
    `;
    const entry = resolve('apps/desktop/src/preload/preload.ts');
    const result = await build({
      entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false,
      logLevel: 'silent',
      plugins: [{ name: 'electron-test-double', setup(b) {
        b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'electron-test' }));
        b.onLoad({ filter: /.*/, namespace: 'electron-test' }, () => ({ contents: electronMock, loader: 'js' }));
      } }],
    });
    const bundled = join(dir, 'actual-preload.mjs');
    writeFileSync(bundled, result.outputFiles[0].text, 'utf8');
    await import(pathToFileURL(bundled).href + '?case=' + randomUUID());
    const api = harness.exposed.museCode;
    assert.ok(api, 'actual contextBridge call exposes museCode');

    harness.invoke = async (channel: string, ...args: unknown[]) => {
      if (channel === 'authority:state') {
        const next = harness.stateReplies.shift();
        return next ? next() : { epoch: harness.epoch };
      }
      if (channel === 'attach:view') {
        return harness.openReply ? harness.openReply(...args) : {
          token: args[1] === 'a' ? 'token-A' : 'token-B', ownerId: args[1], generation: args[1] === 'a' ? 1 : 2,
          kind: args[0], projectId: args[2],
        };
      }
      if (channel === 'attach:readText') {
        harness.readReached?.resolve(args[1]);
        return 'text-via-' + String(args[1]);
      }
      throw Error('Unexpected IPC channel in focused fixture: ' + channel);
    };

    // A successful A readiness is held as the only settled scope.
    const a = await api.attachmentView('conversation', 'a', 'p', Number.MAX_SAFE_INTEGER);
    assert.equal(a.token, 'token-A');
    const openCalls = () => harness.calls.filter((x: any) => x.channel === 'attach:view');
    assert.deepEqual(openCalls().at(-1).args, ['conversation', 'a', 'p'], 'renderer sequence/counter is not sent to MAIN');
    assert.equal(await api.readTextAttachment('sample.txt'), 'text-via-token-A');

    // A failed request must not overwrite A readiness or poison later A reads.
    harness.openReply = async () => { throw Error('CONVERSATION_NOT_AUTHORIZED'); };
    await assert.rejects(api.attachmentView('conversation', 'b', 'p'), /CONVERSATION_NOT_AUTHORIZED/);
    harness.openReply = null;
    assert.equal(await api.readTextAttachment('sample.txt'), 'text-via-token-A');
    assert.equal(harness.calls.filter((x: any) => x.channel === 'attach:readText').at(-1).args[1], 'token-A');

    // A committed native B epoch invalidates A even before B attachment hydration.
    harness.epoch = 'epoch-B';
    const readCount = harness.calls.filter((x: any) => x.channel === 'attach:readText').length;
    await assert.rejects(api.readTextAttachment('sample.txt'), /ATTACH_OWNER/);
    assert.equal(harness.calls.filter((x: any) => x.channel === 'attach:readText').length, readCount,
      'stale A token is rejected in preload before a raw IPC attempt');
    const b = await api.attachmentView('conversation', 'b', 'p');
    assert.equal(b.token, 'token-B');
    assert.equal(await api.readTextAttachment('sample.txt'), 'text-via-token-B');

    // An older call delayed before authority:state must not replace or block B.
    const oldEpoch = deferred<any>();
    const oldStateEntered = deferred<void>();
    harness.stateReplies.push(() => { oldStateEntered.resolve(); return oldEpoch.promise; });
    const delayedOld = deferred<any>();
    harness.openReply = async (...args: unknown[]) => args[1] === 'a' ? delayedOld.promise : {
      token: 'token-B2', ownerId: 'b', generation: 3, kind: 'conversation', projectId: 'p',
    };
    const oldOpen = api.attachmentView('conversation', 'a', 'p'); void oldOpen.catch(()=>{});
    await oldStateEntered.promise;
    const newerB = await api.attachmentView('conversation', 'b', 'p');
    assert.equal(newerB.token, 'token-B2');
    oldEpoch.resolve({ epoch: 'epoch-B' });
    // Let the stale continuation reach its decision point without relying on a wall-clock sleep.
    await new Promise<void>(resolve => setImmediate(resolve));
    harness.readReached = deferred<string>();
    const readB = api.readTextAttachment('sample.txt');
    let readToken: string | undefined;
    let readError: unknown;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      readToken = await Promise.race([
        harness.readReached.promise,
        new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(Error('stale pending scope blocked current B readiness')), 100); }),
      ]);
    } catch (error) { readError = error; }
    finally { if (timeout) clearTimeout(timeout); }
    // The race may expose the current pending-pointer bug. Resolve the deliberate
    // old MAIN reply before asserting so the candidate itself never leaks a waiter.
    delayedOld.resolve({ token: 'token-A-old', ownerId: 'a', generation: 4, kind: 'conversation', projectId: 'p' });
    await assert.rejects(oldOpen, /ATTACH_SCOPE_STALE/);
    if (readError) throw readError;
    assert.equal(readToken, 'token-B2');
    assert.equal(await readB, 'text-via-token-B2');
    assert.equal(await api.readTextAttachment('sample.txt'), 'text-via-token-B2');

    // Creation advances MAIN's owner epoch. Only the one-time adoption route
    // carries the previous draft scope; it must never enable ordinary reads.
    harness.openReply = null;
    harness.epoch = 'draft-epoch';
    const draftScope = await api.attachmentView('draft', null, 'p');
    const previousInvoke = harness.invoke;
    harness.invoke = async (channel: string, ...args: unknown[]) => {
      if (channel === 'conv:add') { harness.epoch = 'created-epoch'; return { id: 'created-chat', projectId: 'p' }; }
      if (channel === 'attach:commitDraft') {
        assert.deepEqual(args, ['created-chat', draftScope.token, ['draft-file']]);
        return ['draft-file'];
      }
      return previousInvoke(channel, ...args);
    };
    await api.addConversation('p', undefined, '');
    await assert.rejects(api.readTextAttachment('draft-file'), /ATTACH_OWNER/);
    assert.deepEqual(await api.commitDraftAttachments('created-chat',['draft-file']), ['draft-file']);
    await assert.rejects(api.commitDraftAttachments('created-chat',['draft-file']), /ATTACH_OWNER/);
    await assert.rejects(api.readTextAttachment('draft-file'), /ATTACH_OWNER/);

  } finally {
    delete (globalThis as any).__muxcodePreloadHarness;
    rmSync(dir, { recursive: true, force: true });
  }
});

