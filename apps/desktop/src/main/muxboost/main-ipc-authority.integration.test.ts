import {RunIdentityStore} from '../../../../../packages/run-identity/src/index.mjs';
/**
 * Offline integration test for the actual MAIN IPC + legacy MuxBoost adapter.
 * Root-integrated author fixture; native decisions below are injected fixture callbacks.
 * This is not independent review or native user-origin proof.
 *
 * Only owned readiness/executable seams are stubbed:
 * - service init/snapshot model/artifact readiness, while checking the real compiled entitlement;
 * - LocalRuntime load/complete transport (no model process/network);
 * - RepoTools.rg executable seam (actual RepoTools list/search/read/scope code still runs).
 * Real registerMuxBoost handlers, conversationAuthorityIpc, TrustedConversationAuthority,
 * MainLocalChat, MuxBoostService chat/assist/preview/remember, LocalChats, LocalMemory,
 * and their filesystem stores remain in the call path.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blankRegistry, addProject, addConversation } from '@muse-code-desktop/domain/projects';
import { registerMuxBoost } from './ipc.js';
import { MuxBoostService } from './service.js';
import { LocalRuntime } from './runtime.js';
import { RepoTools } from './tools.js';
import { LocalChats, LocalMemory } from './memory.js';
import { TrustedConversationAuthority, type NativeAuthoritySurface } from '../trusted-conversation-authority.js';
import { conversationAuthorityIpc } from '../trusted-conversation-ipc.js';
import { secureIpc } from '../providers/secure-ipc.js';
import { reviewEntitlement, REVIEW_BUILD } from './review-entitlement.js';
import { registerReviewGithub } from './review-github.js';

function replaceMethod(target: object, key: string, value: unknown): () => void {
  const old = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  return () => old ? Object.defineProperty(target, key, old) : Reflect.deleteProperty(target, key);
}

test('registered legacy MuxBoost routes stay bound to selected local conversation A', { concurrency: false }, async (t) => {
  if (process.platform !== 'win32') return t.skip('registerMuxBoost uses the existing Windows assetRoot contract.');
  const entitlement = reviewEntitlement(false);
  if (!entitlement.entitled) return t.skip('Current compile-time DEV/review entitlement does not permit a local turn; never override the entitlement.');

  const appData = mkdtempSync(join(tmpdir(), 'muxboost-main-ipc-'));
  const root = join(appData, 'MuxCode', 'MuxBoost');
  const projectAPath = join(appData, 'workspace-A');
  const projectBPath = join(appData, 'workspace-B');
  mkdirSync(projectAPath, { recursive: true });
  mkdirSync(projectBPath, { recursive: true });
  writeFileSync(join(projectAPath, 'fixture.md'), 'A_LOCAL_FIXTURE_CANARY\n');
  writeFileSync(join(projectBPath, 'fixture.md'), 'B_LOCAL_FIXTURE_CANARY\n');
  const priorLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = appData;

  const restores: Array<() => void> = [];
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const sender: any = { id: 41, isDestroyed: () => false, once() {}, on() {}, mainFrame: undefined };
  const frame = {};
  sender.mainFrame = frame;
  const event = { sender, senderFrame: frame };
  const valid = (e: any) => e?.sender === sender && e?.senderFrame === sender.mainFrame;
  const rawIpc: any = {
    handle(channel: string, listener: (...args: any[]) => unknown) {
      assert.equal(handlers.has(channel), false, 'route registered only once: ' + channel);
      handlers.set(channel, listener);
    },
  };

  let registry = addProject(blankRegistry(), projectAPath, 'Synthetic A').registry;
  registry = addProject(registry, projectBPath, 'Synthetic B').registry;
  const projectA = registry.projects.find((p) => p.label === 'Synthetic A')!;
  const projectB = registry.projects.find((p) => p.label === 'Synthetic B')!;
  const addLocal = (projectId: string, title: string) => {
    const added = addConversation(registry, projectId==='muxboost-no-project'?'no-project':projectId, title);
    registry = added.registry;
    const row = { ...added.conversation, projectId, localBackend: { kind: 'muxboost-local', modelId: 'high', threadId: added.conversation.id } };
    registry = { ...registry, conversations: registry.conversations.map((c) => c.id === row.id ? row as any : c) };
    return row;
  };
  const conversationA = addLocal(projectA.id, 'Local A');
  const conversationB = addLocal(projectB.id, 'Local B');
  const conversationSameProjectB = addLocal(projectA.id, 'Foreign owner in A project');

  const registryApi = {
    async loadRegistry() { return registry; },
    async saveRegistry(next: typeof registry) { registry = next; },
  };
  let chosen: string | null = 'chat:' + conversationA.id;
  const confirmations: Array<{ message: string; detail: string }> = [];
  const confirmAnswers: boolean[] = [];
  const native: NativeAuthoritySurface = {
    async choose(options) {
      assert.ok(chosen === null || options.some((option) => option.key === chosen));
      return chosen;
    },
    async chooseMany() { return null; },
    async confirm(message, detail) {
      confirmations.push({ message, detail });
      return confirmAnswers.shift() ?? false;
    },
    async flush() {},
    resume() {},
  };
  const authority = new TrustedConversationAuthority(
    registryApi.loadRegistry,
    native,
    valid,
    undefined,
    new RunIdentityStore(join(appData, 'run-identity')),
  );
  const secure = secureIpc(rawIpc, valid);
  const guarded = conversationAuthorityIpc(secure, authority, {
    load: registryApi.loadRegistry,
    save: registryApi.saveRegistry,
  });
  const projectPaths = new Map([[projectA.id, projectAPath], [projectB.id, projectBPath]]);
  const api = registerMuxBoost(guarded, {
    registry: registryApi as any,
    isPackaged: false,
    async resolveProject(id) {
      const path = projectPaths.get(id);
      if (!path) throw Error('PROJECT_UNKNOWN');
      return path;
    },
    emit() {},
  });

  let completionCalls = 0;
  let rgCalls = 0;
  let memoryWrites = 0;
  try {
    // The fixture sets the service's ordinary user preference to ON but never
    // overwrites its compile-time entitlement getter.
    restores.push(replaceMethod(MuxBoostService.prototype, 'init', async function(this: any) {
      if (!this.entitlement.entitled) throw Error('MuxBoost production licensing is not configured.');
      this.preferences = { ...this.preferences, master: true };
      this.runtime.setAdmissionEnabled(true);
    }));
    restores.push(replaceMethod(MuxBoostService.prototype, 'snapshot', async function(this: any) {
      return {
        entitlement: this.entitlement,
        preferences: { ...this.preferences, master: true },
        models: { high: { state: 'READY', verifiedAt: 'synthetic-fixture' } },
        runtimes: { cpu: true, vulkan: false },
      } as any;
    }));
    restores.push(replaceMethod(LocalRuntime.prototype, 'load', async function(this: any, id: string) {
      this.activeId = id;
    }));
    restores.push(replaceMethod(LocalRuntime.prototype, 'complete', async function(this: any, _id: string, _gpu: boolean, _messages: unknown[], options: any = {}) {
      completionCalls++;
      const schema = options.schema as any;
      const properties = schema?.properties ?? {};
      let content = 'The synthetic local response is ready.';
      if (properties.indices) content = JSON.stringify({ indices: [0], reason: 'synthetic fixture ranking' });
      else if (properties.category) content = JSON.stringify({ category: 'NO_CHANGE' });
      else if (properties.status && properties.issues) content = JSON.stringify({ status: 'NO_ADDITIONAL_ISSUES', issues: [] });
      else options.onToken?.(content);
      return { choices: [{ finish_reason: 'stop', message: { content } }] };
    }));
    // RepoTools keeps all own path containment, filtering, and file reads.
    // Only process execution of the pinned ripgrep artifact is represented by
    // this deterministic fixture output.
    restores.push(replaceMethod(RepoTools.prototype, 'rg', async function(this: any, rootPath: string, args: string[]) {
      rgCalls++;
      return { output: args.includes('--files') ? 'fixture.md\0' : '', truncated: false, root: rootPath };
    }));
    // Instrument the true LocalMemory write while preserving its implementation.
    const originalAddEvidence = LocalMemory.prototype.addEvidence;
    restores.push(replaceMethod(LocalMemory.prototype, 'addEvidence', async function(this: any, input: any) {
      memoryWrites++;
      return originalAddEvidence.call(this, input);
    }));

    const call = async (channel: string, ...args: unknown[]) => {
      const handler = handlers.get(channel);
      assert.ok(handler, 'registered production route exists: ' + channel);
      return await handler(event, ...args);
    };
    await call('authority:pick');
    assert.equal(authority.snapshot(event)?.conversationId, conversationA.id);

    const initialThread = await new LocalChats(root).load(projectA.id, conversationA.id);
    assert.equal(initialThread.messages.length, 0);
    const opened = await call('muxboost:thread', projectA.id) as any;
    assert.equal(opened.id, conversationA.id);

    const sent = await call('muxboost:chat', projectA.id, 'A_LOCAL_USER_CANARY') as any;
    assert.equal(sent.id, conversationA.id);
    assert.ok(sent.messages.some((m: any) => m.role === 'assistant' && m.text.includes('synthetic local response')));
    const threadPath = join(root, 'conversations', 'threads', conversationA.id + '.json');
    assert.ok(existsSync(threadPath), 'MainLocalChat wrote the independent thread sidecar');
    const saved = JSON.parse(readFileSync(threadPath, 'utf8'));
    assert.ok(saved.messages.some((m: any) => m.role === 'user' && m.text === 'A_LOCAL_USER_CANARY'));
    assert.equal(saved.projectId, projectA.id);

    const assisted = await call('muxboost:assist', {
      projectId: projectA.id,
      conversationId: conversationA.id,
      task: 'list project files',
      preferredProfile: 'auto',
    }) as any;
    assert.ok(assisted && typeof assisted.contextPack === 'string');
    assert.ok(rgCalls > 0, 'actual RepoTools APIs reached their stubbed process boundary');

    const preview = await call('muxboost:preview', projectA.id, 'list project files') as string;
    assert.equal(typeof preview, 'string');
    assert.ok(preview.length > 0);

    const userMessage = sent.messages.find((m: any) => m.role === 'user' && m.text === 'A_LOCAL_USER_CANARY');
    assert.ok(userMessage, 'message selected for memory exists in LocalChats');
    confirmAnswers.push(false);
    await assert.rejects(
      () => call('muxboost:remember', projectA.id, userMessage.id, 'CURRENT_STATE'),
      /MEMORY_EFFECT_CANCELLED/,
    );
    assert.equal(memoryWrites, 0);
    assert.deepEqual(await new LocalMemory(root).items(), []);
    confirmAnswers.push(true);
    const memory = await call('muxboost:remember', projectA.id, userMessage.id, 'CURRENT_STATE') as any;
    assert.equal(memory.projectId, projectA.id);
    assert.equal(memory.conversationId, conversationA.id);
    assert.equal(memory.text, 'A_LOCAL_USER_CANARY');
    assert.equal(memoryWrites, 1);
    assert.ok(confirmations.some((x) => x.message.includes('durable project memory')));

    const beforeDenied = { completionCalls, rgCalls, memoryWrites, file: readFileSync(threadPath, 'utf8') };
    await assert.rejects(() => call('muxboost:thread', projectB.id), /PROJECT_NOT_AUTHORIZED/);
    await assert.rejects(() => call('muxboost:chat', projectB.id, 'B_FOREIGN_CANARY'), /PROJECT_NOT_AUTHORIZED/);
    await assert.rejects(() => call('muxboost:preview', projectB.id, 'list project files'), /PROJECT_NOT_AUTHORIZED/);
    await assert.rejects(() => call('muxboost:assist', {
      projectId: projectA.id,
      conversationId: conversationSameProjectB.id,
      task: 'list project files',
      preferredProfile: 'auto',
    }), /CONVERSATION_NOT_AUTHORIZED/);
    await assert.rejects(() => call('muxboost:remember', projectB.id, userMessage.id, 'CURRENT_STATE'), /PROJECT_NOT_AUTHORIZED/);
    assert.deepEqual({ completionCalls, rgCalls, memoryWrites, file: readFileSync(threadPath, 'utf8') }, beforeDenied,
      'foreign project/owner rejection happens before model, filesystem-tool, memory, or transcript effects');
    assert.equal((await registryApi.loadRegistry()).conversations.find((c) => c.id === conversationB.id)?.messages.length, 0,
      'local transcript remains only in LocalChats, not duplicated into registry rows');
    const projectless=addLocal('muxboost-no-project','Local projectless');chosen='chat:'+projectless.id;await call('authority:pick');
    const personal=await call('muxboost:thread',null) as any;assert.equal(personal.id,projectless.id);assert.equal(personal.projectId,null);
    const personalSent=await call('muxboost:chat',null,'PROJECTLESS_LOCAL_CANARY') as any;assert.equal(personalSent.id,projectless.id);assert.ok(personalSent.messages.some((m:any)=>m.role==='assistant'));
    await assert.rejects(()=>call('muxboost:thread',projectA.id),/PROJECT_NOT_AUTHORIZED/);
    assert.equal((await new LocalChats(root).load(projectA.id,conversationA.id)).messages.length,sent.messages.length,'projectless operation did not rewrite A');
  } finally {
    authority.close();
    try { await api.dispose(); }
    finally {
      for (const restore of restores.reverse()) restore();
      if (priorLocalAppData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = priorLocalAppData;
      rmSync(appData, { recursive: true, force: true });
    }
  }
});

test('GitHub diagnostic route never bypasses its compile-time and dated review entitlement gates', async (t) => {
  const entitlement = reviewEntitlement(true);
  if (REVIEW_BUILD && entitlement.entitled) return t.skip('Entitled provider-turn integration is intentionally not executed in this offline fixture.');
  const handlers = new Map<string, (...args: any[]) => unknown>();
  registerReviewGithub({ handle: (name: string, fn: (...args: any[]) => unknown) => { handlers.set(name, fn); } } as any, {
    provider: { connection: () => ({ state: 'connected' }) } as any,
    normalBridge: {} as any,
    tools: () => { throw Error('must not reach tools under expired/unavailable gate'); },
    enabled: async () => true,
    busy: () => false,
  });
  const prepare = handlers.get('muxboost:githubReviewPrepare');
  assert.ok(prepare);
  await assert.rejects(
    async () => prepare({}, 'synthetic-project', undefined),
    /REVIEW_BRIDGE_UNAVAILABLE/,
    'no fake provider, test flag, or environment value grants the diagnostic turn',
  );
});







