import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  blankRegistry,
  addProject,
  updateConversation,
  validateRegistry,
  type ConversationEntry,
  type ProjectRegistry,
} from '@muse-code-desktop/domain/projects';
import type {
  ProductPermission,
  ProviderConnection,
  ProviderId,
  ProviderModel,
} from '@muse-code-desktop/shared-contracts';
import { ProviderCoordinator, type ProviderAdapter } from '../providers/core.js';
import { ProviderConversations } from '../providers/conversations.js';
import {
  normalizeApprovalMode,
  productToLocalPolicy,
  localPolicyToProduct,
} from '../providers/approval-modes.js';
import { AttachmentStore } from '../attachments.js';
import { MuxBoostLocalActionAuthority } from './local-action-authority.js';
import { MainLocalChat } from './main-chat.js';
import { persistLocalApprovalMode } from './ipc.js';

// beta.12.1 approval persistence: the conversation registry's approvalMode
// is the ONE canonical source. Adapter in-memory maps and renderer state
// are runtime caches. 3 providers (OpenAI, GitHub, MU-1) x 3 modes must
// survive a simulated app restart (fresh coordinator + fresh adapter with
// empty maps over the same persisted registry bytes).

const yes = { state: 'supported' as const };
const MODES: readonly ProductPermission[] = ['full', 'ask', 'scoped-auto'];

function fixtureAdapter(
  providerId: ProviderId,
  scope: ProviderConnection,
  model: () => ProviderModel,
  nativeId: { current: string },
  modes: Map<string, ProductPermission>,
): ProviderAdapter {
  return {
    descriptor: {
      id: providerId,
      name: 'Fixture',
      runtime: 'Fixture',
      capabilities: {
        resume: yes,
        modelChange: yes,
        cancellation: yes,
        approvals: yes,
        usage: yes,
        images: yes,
        files: yes,
        commands: yes,
      },
    },
    connection: () => scope,
    inspect: async () => scope,
    connect: async () => scope,
    disconnect: async () => {},
    models: async () => [model()],
    create: async () => ({ id: nativeId.current, modelId: 'fixture-model' }),
    resume: async () => ({ id: nativeId.current, modelId: 'fixture-model' }),
    send: async () => ({ text: 'fixture', stopped: false }),
    subscribe: () => () => {},
    dispose: async () => {},
    approvalModeOf: (runtimeSessionId) => modes.get(runtimeSessionId) ?? 'ask',
    setApprovalMode: async (runtimeSessionId, mode) => {
      modes.set(runtimeSessionId, mode);
      return mode;
    },
  };
}

/** One persisted-registry "disk": save always round-trips validation. */
function diskBackedRegistry(initial: ProjectRegistry) {
  let bytes = JSON.stringify(initial);
  return {
    load: async (): Promise<ProjectRegistry> => validateRegistry(JSON.parse(bytes)),
    save: async (next: ProjectRegistry): Promise<void> => {
      bytes = JSON.stringify(validateRegistry(next));
    },
    raw: () => bytes,
    writeRaw: (next: unknown): void => {
      bytes = JSON.stringify(next);
    },
  };
}

function providerWorld(providerId: ProviderId) {
  const root = mkdtempSync(join(tmpdir(), 'muxbeta121-approval-'));
  const project = join(root, 'project');
  mkdirSync(project);
  const initial = addProject(blankRegistry(), project).registry;
  const projectId = initial.projects[0].id;
  const disk = diskBackedRegistry(initial);
  const scope: ProviderConnection = {
    providerId,
    connectionId: 'fixture-connection',
    runtimeId: 'runtime1',
    generation: 1,
    accountId: 'account1',
    state: 'connected',
  };
  const model = (): ProviderModel => ({
    ...scope,
    modelId: 'fixture-model',
    displayName: 'Fixture model',
    isDefault: true,
    capabilities: { images: true },
  });
  const nativeId = { current: `native-${providerId}-1` };
  const store = new AttachmentStore();
  store.init(join(root, 'attachments'));
  /** Fresh process boot: new coordinator, new adapter (empty mode map). */
  const boot = () => {
    const modes = new Map<string, ProductPermission>();
    const coordinator = new ProviderCoordinator();
    coordinator.register(fixtureAdapter(providerId, scope, model, nativeId, modes));
    const service = new ProviderConversations(
      coordinator,
      () => disk.load(),
      (next) => disk.save(next),
      () => store,
    );
    return { coordinator, modes, service };
  };
  return {
    projectId,
    disk,
    scope,
    model,
    boot,
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

function localEntry(): ConversationEntry {
  const id = randomUUID();
  const at = new Date().toISOString();
  return {
    id,
    projectId: 'muxboost-no-project',
    localBackend: { kind: 'muxboost-local', modelId: 'high', threadId: id },
    title: 'MU-1',
    createdAt: at,
    updatedAt: at,
    pinned: false,
    archived: false,
    messages: [],
    attachments: [],
  };
}

describe('approval persistence matrix (beta.12.1)', () => {
  for (const providerId of ['codex', 'copilot'] as const) {
    for (const mode of MODES) {
      it(`${providerId} ${mode} survives simulated restart`, async () => {
        const world = providerWorld(providerId);
        try {
          // Boot 1: create committed conversation, set mode, persist.
          const first = world.boot();
          const target: ProviderModel = {
            ...world.scope,
            modelId: 'fixture-model',
            displayName: 'Fixture model',
            isDefault: true,
            capabilities: { images: true },
          };
          const created = await first.service.create(world.projectId, target);
          const opened = await first.service.open(created.id);
          const set = await first.service.setApproval(created.id, opened.sessionId, mode);
          assert.equal(set.requested, mode);
          assert.equal(set.effectiveMode, mode);
          const stored = (await world.disk.load()).conversations.find((c) => c.id === created.id);
          assert.equal(stored?.approvalMode, mode);
          const nativeBefore = opened.runtimeSessionId;

          // Simulated restart: fresh coordinator + adapter, same disk.
          const second = world.boot();
          assert.equal(second.modes.size, 0);
          const reopened = await second.service.open(created.id);
          assert.equal(reopened.runtimeSessionId, nativeBefore);
          const state = await second.service.approvalState(created.id, reopened.sessionId);
          assert.equal(state.requested, mode);
          assert.equal(state.effectiveMode, mode);
          // Backend adapter received the same product mode (an adapter
          // without an entry reads the default, which is also 'ask').
          assert.equal(second.modes.get(nativeBefore) ?? 'ask', mode);
        } finally {
          world.dispose();
        }
      });
    }
  }
  it('legacy conversation without the field defaults safely to ask', async () => {
    const world = providerWorld('codex');
    try {
      const first = world.boot();
      const target: ProviderModel = {
        ...world.scope,
        modelId: 'fixture-model',
        displayName: 'Fixture model',
        isDefault: true,
        capabilities: { images: true },
      };
      const created = await first.service.create(world.projectId, target);
      // Strip the field the way a pre-beta.12.1 row looks on disk.
      const raw = JSON.parse(world.disk.raw()) as ProjectRegistry;
      world.disk.writeRaw({
        ...raw,
        conversations: raw.conversations.map(({ approvalMode: _dropped, ...rest }) => rest),
      });
      const second = world.boot();
      const reopened = await second.service.open(created.id);
      const state = await second.service.approvalState(created.id, reopened.sessionId);
      assert.equal(state.requested, 'ask');
      assert.equal(state.effectiveMode, 'ask');
      // Unknown values also read as ask and are never written back.
      assert.equal(normalizeApprovalMode('readonly'), 'ask');
      assert.equal(normalizeApprovalMode(undefined), 'ask');
      assert.equal(normalizeApprovalMode('full'), 'full');
    } finally {
      world.dispose();
    }
  });
  it('changing one conversation does not modify another', async () => {
    const world = providerWorld('copilot');
    try {
      const first = world.boot();
      const target: ProviderModel = {
        ...world.scope,
        modelId: 'fixture-model',
        displayName: 'Fixture model',
        isDefault: true,
        capabilities: { images: true },
      };
      const a = await first.service.create(world.projectId, target);
      const b = await first.service.create(world.projectId, target);
      const openedA = await first.service.open(a.id);
      await first.service.setApproval(a.id, openedA.sessionId, 'full');
      const reg = await world.disk.load();
      assert.equal(reg.conversations.find((c) => c.id === a.id)?.approvalMode, 'full');
      assert.equal(reg.conversations.find((c) => c.id === b.id)?.approvalMode, undefined);
      const openedB = await first.service.open(b.id);
      assert.deepEqual(await first.service.approvalState(b.id, openedB.sessionId), {
        requested: 'ask',
        effectiveMode: 'ask',
      });
    } finally {
      world.dispose();
    }
  });
  it('draft selection persists exactly on first Send (no row created early)', async () => {
    const world = providerWorld('codex');
    try {
      const first = world.boot();
      // Ephemeral draft: no row exists before first Send.
      assert.equal((await world.disk.load()).conversations.length, 0);
      // First Send commits exactly one row, then the draft mode is applied
      // through the same setApproval path the composer uses.
      const created = await first.service.create(world.projectId, {
        ...world.scope,
        modelId: 'fixture-model',
        displayName: 'Fixture model',
        isDefault: true,
        capabilities: { images: true },
      });
      assert.equal((await world.disk.load()).conversations.length, 1);
      const opened = await first.service.open(created.id);
      await first.service.setApproval(created.id, opened.sessionId, 'scoped-auto');
      const second = world.boot();
      const reopened = await second.service.open(created.id);
      assert.deepEqual(await second.service.approvalState(created.id, reopened.sessionId), {
        requested: 'scoped-auto',
        effectiveMode: 'scoped-auto',
      });
    } finally {
      world.dispose();
    }
  });
});

describe('MU-1 approval persistence (beta.12.1)', () => {
  it('product/local mapping is exact and readonly never mutates storage', () => {
    assert.equal(productToLocalPolicy('ask'), 'ask');
    assert.equal(productToLocalPolicy('scoped-auto'), 'auto');
    assert.equal(productToLocalPolicy('full'), 'full');
    assert.equal(localPolicyToProduct('ask'), 'ask');
    assert.equal(localPolicyToProduct('auto'), 'scoped-auto');
    assert.equal(localPolicyToProduct('full'), 'full');
    assert.equal(localPolicyToProduct('readonly'), null);
    assert.equal(localPolicyToProduct('unknown'), null);
  });
  it('registry round-trips the mode; invalid values fall back without deletion', () => {
    const entry = localEntry();
    let reg = validateRegistry({
      ...blankRegistry(),
      conversations: [entry],
    });
    reg = updateConversation(reg, entry.id, { approvalMode: 'full' });
    const reloaded = validateRegistry(JSON.parse(JSON.stringify(reg)));
    assert.equal(reloaded.conversations[0].approvalMode, 'full');
    // Invalid patch values keep the previous mode (never silent Ask).
    reg = updateConversation(reg, entry.id, { approvalMode: 'bogus' as never });
    assert.equal(reg.conversations[0].approvalMode, 'full');
    // Unknown on-disk values load without the field → read as ask.
    const raw = JSON.parse(JSON.stringify(reg)) as ProjectRegistry;
    (raw.conversations[0] as { approvalMode: unknown }).approvalMode = 'bogus';
    assert.equal(validateRegistry(raw).conversations[0].approvalMode, undefined);
  });
  it('open() reseeds the in-memory authority from storage (restart)', async () => {
    const entry = localEntry();
    let reg = validateRegistry({ ...blankRegistry(), conversations: [entry] });
    reg = updateConversation(reg, entry.id, { approvalMode: 'full' });
    const authority = new MuxBoostLocalActionAuthority(async () => '/tmp', []);
    const serviceStub = {
      actions: authority,
      chats: { load: async () => ({ id: entry.id, projectId: null, messages: [] }) },
    };
    const chat = new MainLocalChat(serviceStub as never, {
      loadRegistry: async () => reg,
      saveRegistry: async (next) => {
        reg = next;
      },
    });
    assert.equal(authority.policyOf(entry.id), 'ask');
    await chat.open(entry.id);
    assert.equal(authority.policyOf(entry.id), 'full');
    // Legacy row without the field hydrates to ask, not a crash.
    const legacy = localEntry();
    let reg2 = validateRegistry({ ...blankRegistry(), conversations: [legacy] });
    const chat2 = new MainLocalChat(serviceStub as never, {
      loadRegistry: async () => reg2,
      saveRegistry: async (next) => {
        reg2 = next;
      },
    });
    await chat2.open(legacy.id);
    assert.equal(authority.policyOf(legacy.id), 'ask');
  });
  it('persistLocalApprovalMode writes; readonly leaves storage untouched', async () => {
    const entry = localEntry();
    let reg = validateRegistry({ ...blankRegistry(), conversations: [entry] });
    const registry = {
      loadRegistry: async () => reg,
      saveRegistry: async (next: ProjectRegistry) => {
        reg = next;
      },
    };
    assert.equal(await persistLocalApprovalMode(registry, entry.id, 'full'), true);
    assert.equal(reg.conversations[0].approvalMode, 'full');
    assert.equal(await persistLocalApprovalMode(registry, entry.id, 'auto'), true);
    assert.equal(reg.conversations[0].approvalMode, 'scoped-auto');
    // Same value again: no write.
    assert.equal(await persistLocalApprovalMode(registry, entry.id, 'auto'), false);
    // Legacy readonly keeps enforcement in memory but never rewrites storage.
    assert.equal(await persistLocalApprovalMode(registry, entry.id, 'readonly'), false);
    assert.equal(reg.conversations[0].approvalMode, 'scoped-auto');
    // Unknown rows and non-local rows are never created or rewritten.
    assert.equal(await persistLocalApprovalMode(registry, 'missing', 'full'), false);
  });
});
