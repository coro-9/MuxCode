import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';
import { historyPage } from '../../personal/history-page.js';
import { restrictLegacyGoogleHistory } from './legacy-google-history.js';
// PersonalStore — the single owner of Personal MuxBot state.
// One JsonStore file (personal-muxbot.json) under the app data root; every
// write is validated, serialized through a mutation queue, and
// revision-checked — the same hardened pattern as MuxBotStore. Personal
// bots never write to projects.json (normal chats) or muxbot.json
// (Studio). Credentials never appear here: providers/connections/
// workspaces persist as opaque references only.

import { randomUUID } from 'node:crypto';
import { isPluginConnectorId } from '@muse-code-desktop/shared-contracts';
import { validateChoiceDraft } from '../../shared/genui-choice.js';
import { isPersistenceError, type JsonStore } from '@muse-code-desktop/persistence';
import {
  PERSONAL_SCHEMA_VERSION,
  PERSONAL_LIMITS,
  PERSONAL_BOT_COLORS,
  PERSONAL_CONFIG_BLANK,
  PERSONAL_REACTIONS,
  PERSONAL_CONNECTOR_ACCESS,
  PersonalValidationError,
  isPersonalBotColor,
  isPersonalChannelId,
  isPersonalPermission,
  isPersonalProviderId,
  isPersonalReactionEmoji,
  pmId,
  pmName,
  pmObject,
  pmText,
  pmSchedule,
  type PersonalBot,
  type PersonalChannelConfig,
  type PersonalConnectorAccess,
  type PersonalChannelTag,
  type PersonalConfig,
  type PersonalConversation,
  type PersonalDelivery,
  type PersonalEngine,
  type PersonalMessage,
  type PersonalReaction,
  type PersonalSessionHandle,
  type PersonalTask,
  type PersonalWatchGrant,
  type PersonalTaskSchedule,
  type PersonalTaskType,
  type PersonalTurn,
  type PersonalUsageRecord,
  type PersonalWhatsAppConfig,
  type PersonalWorkspaceRef,
} from '../../personal/contracts.js';
import type { MuxBotProviderFacts } from '../muxbot/catalog.js';
import type { CodingApprovalNotice, CodingNoticeDraft, CodingRouteLease, StudioReportNotice } from '../../personal/notices.js';

/** Live provider facts for personal binding: the canonical signed-in
 * subscription facts plus the label/model list the adapter reports. */
export interface PersonalProviderFacts extends MuxBotProviderFacts {
  readonly providerLabel: string;
  readonly models: readonly { readonly modelId: string; readonly displayName: string }[];
}

export interface PersonalData {
  legacyGoogleHistoryReviewed?: true;
  readonly schemaVersion: number;
  /** Global monotonic revision — optimistic concurrency for every row. */
  revision: number;
  selectedBotId: string | null;
  bots: PersonalBot[];
  conversations: PersonalConversation[];
  turns: PersonalTurn[];
  tasks: PersonalTask[];
  /** Personal-usage ledger (surface:'personal-agent'); deduped records. */
  usage: PersonalUsageRecord[];
  /** clientRequestId → {turnId} dedupe for send; createRequestId → botId. */
  requestIndex: Record<string, { turnId?: string; botId?: string; at: string }>;
  /** Explicit Studio office recipients; absence defaults to no routing. */
  studioRoutes: { projectId: string; officeId: string; botId: string | null; routeId: string; updatedAt: string }[];
  /** Durable report delivery dedupe receipts, kept separately from trimmed chat history. */
  studioReportReceipts: Record<string, string>;
  /** Explicit per-Coding-conversation recipient. No route is implied. */
  codingRoutes: { conversationId: string; projectId: string; botId: string | null; routeId: string; updatedAt: string }[];
  /** Durable Coding notice idempotency; does not depend on trimmed message history. */
  codingNoticeReceipts: Record<string, { botId: string; messageId: string; at: string }>;
  /** Connectivity config: capability toggles, approved file roots, channel
   * bindings. Secrets never live here — tokens stay in the OS vault. */
  config: PersonalConfig;
}

export const PERSONAL_BLANK: PersonalData = {
  legacyGoogleHistoryReviewed: true,
  schemaVersion: PERSONAL_SCHEMA_VERSION,
  revision: 0,
  selectedBotId: null,
  bots: [],
  conversations: [],
  turns: [],
  tasks: [],
  usage: [],
  requestIndex: {},
  studioRoutes: [],
  studioReportReceipts: {},
  codingRoutes: [],
  codingNoticeReceipts: {},
  config: PERSONAL_CONFIG_BLANK,
};

export interface PersonalStoreDeps {
  readonly now?: () => number;
  readonly id?: () => string;
  /** Workspace references must resolve to an authorized registry project. */
  readonly workspaceExists?: (projectId: string) => Promise<boolean>;
  /** Live normalized provider facts — the only auth source for provider
   * engine binding (never tokens). When absent, provider engines fail. */
  readonly providerFacts?: (providerId: string) => Promise<PersonalProviderFacts | null>;
  readonly deferScheduleMs?: readonly number[];
}

/** Bounded deferred re-commit tiers — same shape as MuxBotStore. */
const DEFER_SCHEDULE_MS: readonly number[] = [1500, 3000, 6000, 12000, 30000, 60000];

export class PersonalStore {
  private tail: Promise<unknown> = Promise.resolve();
  private data: PersonalData | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: JsonStore<{ version: 1; data: PersonalData }>,
    private readonly deps: PersonalStoreDeps = {},
  ) {}

  private id(): string {
    return this.deps.id?.() ?? `pm${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  }
  private now(): string {
    return new Date(this.deps.now?.() ?? Date.now()).toISOString();
  }
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private changed(): void {
    for (const fn of this.listeners)
      try {
        fn();
      } catch {
        /* observer isolation */
      }
  }

  /** Load once; live-looking turns/tasks settle as interrupted. */
  async load(): Promise<PersonalData> {
    if (this.data) return this.data;
    const loaded = await this.store.load();
    if (this.data) return this.data;
    const original = loaded.data.data;
    // Capture missing old settings before the compatibility validator supplies
    // defaults. A default grant list cannot establish the history of a grant.
    const missingSettings = new Set<string>();
    if (!original?.legacyGoogleHistoryReviewed && Array.isArray(original?.bots)) {
      for (const bot of original.bots) if (bot && (!Array.isArray(bot.connectorIds) ||
          typeof bot.useEco !== 'boolean' || !(bot.workspace === null || typeof bot.workspace === 'object'))) missingSettings.add(bot.id);
    }
    const data = validatePersonalData(original);
    let dirty = restrictLegacyGoogleHistory(data, () => `pmux-${this.id()}`, missingSettings);
    const now = this.now();
    for (const turn of data.turns) {
      if (turn.status === 'queued' || turn.status === 'running' || turn.status === 'waiting-approval' || turn.status === 'stopping') {
        turn.status = 'interrupted';
        turn.finishedAt = turn.finishedAt ?? now;
        turn.pendingApproval = null;
        turn.error = { code: 'interrupted', message: 'The app restarted while this turn was active.' };
        dirty = true;
      }
    }
    for (const task of data.tasks) {
      if (task.watchGrant?.followUp?.outcome === 'running') { task.watchGrant.followUp.outcome = 'unknown'; dirty = true; }
      if (task.activeRunToken !== null) {
        // A token surviving restart = the run died with the process; mark
        // the result honest and release the claim. The next schedule tick
        // computes a fresh nextRun — never an immediate duplicate replay.
        task.activeRunToken = null;
        task.status = 'missed';
        task.updatedAt = now;
        dirty = true;
      }
      if (task.enabled && task.nextRun === null && task.type !== 'once' && task.type !== 'watch') {
        task.nextRun = computeNextRun(task.schedule, Date.parse(now));
        dirty = true;
      }
    }
    this.data = data;
    if (dirty) await this.save();
    return data;
  }

  private lagging = false;
  private deferTier = 0;
  private deferTimer: ReturnType<typeof setTimeout> | null = null;
  private deferSave(fromDeferred: boolean): void {
    const schedule = this.deps.deferScheduleMs ?? DEFER_SCHEDULE_MS;
    if (fromDeferred) this.deferTier += 1;
    if (this.deferTimer !== null) clearTimeout(this.deferTimer);
    this.deferTimer = null;
    if (this.deferTier >= schedule.length) return;
    const t = setTimeout(() => {
      this.deferTimer = null;
      this.tail = this.tail.then(() => this.save(true)).catch(() => undefined);
    }, schedule[this.deferTier]);
    (t as unknown as { unref?: () => void }).unref?.();
    this.deferTimer = t;
  }

  private saving = false;
  persistenceState(): 'saved' | 'pending' | 'failed' { return this.lagging ? 'failed' : this.saving ? 'pending' : 'saved'; }
  private async save(fromDeferred = false): Promise<void> {
    if (!this.data) return;
    this.saving = true;
    try {
      await this.store.save({ version: 1, data: this.data });
    } catch (error) {
      if (isPersistenceError(error)) {
        this.lagging = true;
        this.deferSave(fromDeferred);
      }
      throw error;
    } finally { this.saving = false; }
    this.lagging = false;
    this.deferTier = 0;
    if (this.deferTimer !== null) clearTimeout(this.deferTimer);
    this.deferTimer = null;
    this.changed();
  }

  flushIfLagging(): Promise<boolean> {
    if (!this.lagging) return Promise.resolve(false);
    if (this.flushing !== null) return this.flushing;
    const work = this.tail.then(async () => {
      if (!this.lagging) return false;
      await this.save();
      return true;
    });
    this.tail = work.catch(() => undefined);
    const settled = work.catch(() => false).finally(() => {
      this.flushing = null;
    });
    this.flushing = settled;
    return settled;
  }
  private flushing: Promise<boolean> | null = null;

  /** Serialize mutations. Validation is atomic; failed saves retain memory for bounded recovery. */
  private mutate<T>(fn: (data: PersonalData) => Promise<T> | T): Promise<T> {
    const work = this.tail.then(async () => {
      const data = await this.load();
      const candidate = structuredClone(data);
      const out = await fn(candidate);
      candidate.revision = data.revision + 1;
      this.data = candidate;
      await this.save();
      return out;
    });
    this.tail = work.catch(() => undefined);
    return work;
  }

  private mutateIfChanged<T>(fn: (data: PersonalData) => { value: T; changed: boolean } | Promise<{ value: T; changed: boolean }>): Promise<T> {
    const work = this.tail.then(async () => {
      const data = await this.load();
      const candidate = structuredClone(data);
      const out = await fn(candidate);
      if (!out.changed) return out.value;
      candidate.revision = data.revision + 1;
      this.data = candidate;
      await this.save();
      return out.value;
    });
    this.tail = work.catch(() => undefined);
    return work;
  }

  bot(data: PersonalData, botId: string): PersonalBot {
    const b = data.bots.find((x) => x.id === botId);
    if (!b) throw new PersonalValidationError('not-found', 'MuxBot not found.');
    return b;
  }

  /** Read snapshot — cloned so callers never see live mutation state. */
  async snapshot(): Promise<PersonalData> {
    return structuredClone(await this.load());
  }

  /** State/list projection. Never copy transcript text to compute status chips. */
  async metadata(): Promise<PersonalData> {
    const data = await this.load();
    const latest = new Map<string, PersonalTurn>();
    for (const turn of data.turns) latest.set(turn.botId, turn);
    return structuredClone({ ...data, conversations: data.conversations.map(c => ({ ...c, messages: [] })),
      turns: data.turns.filter(t => t.finishedAt === null || latest.get(t.botId) === t), usage: [], requestIndex: {} });
  }

  async presentationPage(botId: string, before?: string) {
    const data = await this.load();
    const bot = this.bot(data, pmId(botId, 'botId'));
    const messages = data.conversations.find(c => c.botId === bot.id)?.messages ?? [];
    return structuredClone({ bot, ...historyPage(messages, data.turns.filter(t => t.botId === bot.id), before),
      tasks: data.tasks.filter(t => t.botId === bot.id) });
  }

  async committedSnapshot(): Promise<PersonalData> {
    const work = this.tail.then(async () => {
      const data = await this.load();
      if (this.lagging) throw new PersonalValidationError('persistence', 'Personal state is not durably committed.');
      return structuredClone(data);
    });
    this.tail = work.catch(() => undefined);
    return work;
  }

  /** Full detail for existing context, export and recovery callers. UI uses presentationPage. */
  detailOf(data: PersonalData, bot: PersonalBot): {
    bot: PersonalBot;
    messages: PersonalMessage[];
    turns: PersonalTurn[];
    tasks: PersonalTask[];
  } {
    const conv = data.conversations.find((c) => c.botId === bot.id);
    const turns = data.turns
      .filter((t) => t.botId === bot.id)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return structuredClone({
      bot,
      messages: conv?.messages ?? [],
      turns,
      tasks: data.tasks.filter((t) => t.botId === bot.id),
    });
  }

  async detail(botId: string) {
    const data = await this.load();
    return this.detailOf(data, this.bot(data, pmId(botId, 'botId')));
  }

  // ── Bots ────────────────────────────────────────────────────────────────
  async createBot(input: unknown): Promise<{ detail: ReturnType<PersonalStore['detailOf']> }> {
    const v = pmObject(input, 'create');
    const requestId = pmId(v.requestId, 'requestId');
    const name = pmName(v.name, 'name');
    if (!isPersonalBotColor(v.color)) throw new PersonalValidationError('invalid-input', 'color');
    const engine = await this.validateEngine(v.engine);
    if (!isPersonalPermission(v.permissionPolicy))
      throw new PersonalValidationError('invalid-input', 'permissionPolicy');
    const workspace = await this.validateWorkspace(v.workspace);
    const connectorIds = this.validateConnectorIds(v.connectorIds);
    const connectorPermissions = this.validateConnectorPermissions(v.connectorPermissions, connectorIds);
    const instructions = v.instructions === undefined ? '' : pmText(v.instructions, PERSONAL_LIMITS.instructions, 'instructions');
    return {
      detail: await this.mutate(async (data) => {
        const existing = data.requestIndex[requestId];
        if (existing?.botId !== undefined) {
          const prior = data.bots.find((x) => x.id === existing.botId);
          if (prior) return this.detailOf(data, prior);
        }
        if (data.bots.length >= PERSONAL_LIMITS.bots)
          throw new PersonalValidationError('limit', `At most ${PERSONAL_LIMITS.bots} MuxBots.`);
        const now = this.now();
        const bot: PersonalBot = {
          id: this.id(),
          revision: 1,
          name,
          color: v.color as PersonalBot['color'],
          engine,
          permissionPolicy: v.permissionPolicy as PersonalBot['permissionPolicy'],
          workspace,
          connectorIds,
          ...(connectorPermissions !== undefined ? { connectorPermissions } : {}),
          useEco: false,
          instructions,
          memoryNotes: [],
          enabled: true,
          archivedAt: null,
          session: engine.kind === 'local' ? { kind: 'local', threadId: `pmux-${this.id()}` } : null,
          createdAt: now,
          updatedAt: now,
        };
        data.bots.push(bot);
        data.conversations.push({ botId: bot.id, messages: [], seq: 0, lastActivityAt: null });
        data.requestIndex[requestId] = { botId: bot.id, at: now };
        data.selectedBotId = bot.id;
        return this.detailOf(data, bot);
      }),
    };
  }

  /** Provider engines bind ONLY against live signed-in subscription facts. */
  private async validateEngine(raw: unknown): Promise<PersonalEngine> {
    const e = pmObject(raw, 'engine');
    if (e.kind === 'local') return { kind: 'local', modelId: 'high' };
    if (e.kind !== 'provider') throw new PersonalValidationError('invalid-input', 'engine.kind');
    if (!isPersonalProviderId(e.providerId))
      throw new PersonalValidationError('invalid-input', 'engine.providerId');
    const facts = this.deps.providerFacts !== undefined ? await this.deps.providerFacts(e.providerId) : null;
    if (facts === null)
      throw new PersonalValidationError('provider-unavailable', 'That provider is not connected.');
    if (facts.provenance !== 'subscription')
      throw new PersonalValidationError(
        'auth-required',
        `${e.providerId} needs a signed-in subscription connection — connect it on the Providers page first.`,
      );
    const modelId = pmText(e.modelId, 128, 'engine.modelId');
    if (!facts.models.some((m) => m.modelId === modelId))
      throw new PersonalValidationError('invalid-input', 'engine.modelId is not offered by this connection.');
    return {
      kind: 'provider',
      providerId: e.providerId,
      connectionId: facts.connectionId,
      accountId: facts.accountId,
      modelId,
      providerLabel: facts.providerLabel,
      modelLabel: facts.models.find((m) => m.modelId === modelId)?.displayName ?? modelId,
    };
  }

  private async validateWorkspace(raw: unknown): Promise<PersonalWorkspaceRef | null> {
    if (raw === undefined || raw === null) return null;
    const w = pmObject(raw, 'workspace');
    if (w.kind !== 'registry') throw new PersonalValidationError('invalid-input', 'workspace.kind');
    const projectId = pmId(w.projectId, 'workspace.projectId');
    if (this.deps.workspaceExists && !(await this.deps.workspaceExists(projectId)))
      throw new PersonalValidationError('workspace-unavailable', 'The chosen workspace is not authorized.');
    return { kind: 'registry', projectId, label: pmName(w.label ?? projectId, 'workspace.label') };
  }

  private validateConnectorIds(raw: unknown): string[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.length > PERSONAL_LIMITS.connectorIds)
      throw new PersonalValidationError('invalid-input', 'connectorIds');
    const out = raw.map((x) => pmText(x, 64, 'connectorIds'));
    if (new Set(out).size !== out.length) throw new PersonalValidationError('invalid-input', 'connectorIds duplicates');
    return out;
  }

  /** Per-connector write tiers: keys must be real granted connector ids and
   * values must be declared access levels. Undefined = read-only for every
   * grant (the only level a grant implies on its own). */
  private validateConnectorPermissions(raw: unknown, connectorIds?: readonly string[]): Record<string, PersonalConnectorAccess> | undefined {
    if (raw === undefined || raw === null) return undefined;
    const o = pmObject(raw, 'connectorPermissions');
    const granted = new Set(connectorIds ?? []);
    const out: Record<string, PersonalConnectorAccess> = {};
    for (const [key, value] of Object.entries(o)) {
      if (!isPluginConnectorId(key) || (connectorIds !== undefined && !granted.has(key)))
        throw new PersonalValidationError('invalid-input', 'connectorPermissions');
      if (typeof value !== 'string' || !(PERSONAL_CONNECTOR_ACCESS as readonly string[]).includes(value))
        throw new PersonalValidationError('invalid-input', 'connectorPermissions.' + key);
      out[key] = value as PersonalConnectorAccess;
    }
    return out;
  }

  async updateBot(input: unknown): Promise<ReturnType<PersonalStore['detailOf']>> {
    const v = pmObject(input, 'update');
    const botId = pmId(v.botId, 'botId');
    const engine = v.engine === undefined ? undefined : await this.validateEngine(v.engine);
    const workspace = v.workspace === undefined ? undefined : await this.validateWorkspace(v.workspace);
    const connectorIds = v.connectorIds === undefined ? undefined : this.validateConnectorIds(v.connectorIds);
    const connectorPermissions = v.connectorPermissions === undefined ? undefined : this.validateConnectorPermissions(v.connectorPermissions);
    return this.mutate((data) => {
      const bot = this.bot(data, botId);
      const revision = typeof v.revision === 'number' ? v.revision : undefined;
      if (revision !== undefined && revision !== bot.revision)
        throw new PersonalValidationError('revision-conflict', 'MuxBot changed; reload and retry.');
      const now = this.now();
      if (v.name !== undefined) bot.name = pmName(v.name, 'name');
      if (v.color !== undefined) {
        if (!isPersonalBotColor(v.color)) throw new PersonalValidationError('invalid-input', 'color');
        bot.color = v.color;
      }
      if (engine !== undefined) {
        // Engine switch = a visible boundary in the conversation plus a new
        // session handle — provider context NEVER migrates silently.
        const changed = JSON.stringify(engine) !== JSON.stringify(bot.engine);
        if (changed) {
          this.appendMessage(data, bot.id, {
            role: 'boundary',
            text: `${bot.name} switched brain: ${engineLabel(bot.engine)} → ${engineLabel(engine)}.`,
          });
          bot.engine = engine;
          bot.session = engine.kind === 'local' ? { kind: 'local', threadId: `pmux-${this.id()}` } : null;
        }
      }
      if (v.permissionPolicy !== undefined) {
        if (!isPersonalPermission(v.permissionPolicy)) throw new PersonalValidationError('invalid-input', 'permissionPolicy');
        bot.permissionPolicy = v.permissionPolicy;
      }
      if (workspace !== undefined) bot.workspace = workspace;
      if (connectorIds !== undefined) bot.connectorIds = connectorIds;
      if (connectorPermissions !== undefined) bot.connectorPermissions = connectorPermissions;
      if (v.useEco !== undefined) {
        if (typeof v.useEco !== 'boolean') throw new PersonalValidationError('invalid-input', 'useEco');
        bot.useEco = v.useEco;
      }
      if (v.instructions !== undefined) bot.instructions = pmText(v.instructions, PERSONAL_LIMITS.instructions, 'instructions');
      if (v.memoryNotes !== undefined) {
        if (!Array.isArray(v.memoryNotes)) throw new PersonalValidationError('invalid-input', 'memoryNotes');
        bot.memoryNotes = v.memoryNotes.slice(0, PERSONAL_LIMITS.memoryNotes).map((n) => pmText(n, PERSONAL_LIMITS.memoryNoteChars, 'memoryNotes'));
      }
      if (v.enabled !== undefined) bot.enabled = v.enabled === true;
      bot.revision += 1;
      bot.updatedAt = now;
      return this.detailOf(data, bot);
    });
  }

  async setArchived(input: unknown): Promise<ReturnType<PersonalStore['detailOf']>> {
    const v = pmObject(input, 'archive');
    const botId = pmId(v.botId, 'botId');
    const archived = v.archived === true;
    return this.mutate((data) => {
      const bot = this.bot(data, botId);
      bot.archivedAt = archived ? this.now() : null;
      bot.revision += 1;
      bot.updatedAt = this.now();
      if (data.selectedBotId === botId && archived) {
        const next = data.bots.find((b) => b.archivedAt === null && b.id !== botId);
        data.selectedBotId = next?.id ?? null;
      }
      return this.detailOf(data, bot);
    });
  }

  /** Deletes the bot + its conversation/turns/tasks/usage/requestIndex rows.
   * Shared provider connections, plugins, normal chats and Studio data are
   * untouched — they never lived here. */
  async deleteBot(input: unknown): Promise<{ deleted: true; botId: string }> {
    const v = pmObject(input, 'delete');
    const botId = pmId(v.botId, 'botId');
    return this.mutate((data) => {
      this.bot(data, botId);
      data.bots = data.bots.filter((b) => b.id !== botId);
      data.conversations = data.conversations.filter((c) => c.botId !== botId);
      data.turns = data.turns.filter((t) => t.botId !== botId);
      data.tasks = data.tasks.filter((t) => t.botId !== botId);
      data.usage = data.usage.filter((u) => u.botId !== botId);
      data.studioRoutes = data.studioRoutes.filter(r => r.botId !== botId);
      data.codingRoutes = data.codingRoutes.filter(r => r.botId !== botId);
      for (const key of Object.keys(data.studioReportReceipts)) if (key.endsWith(`:${botId}`)) delete data.studioReportReceipts[key];
      for (const [key, receipt] of Object.entries(data.codingNoticeReceipts)) if (receipt.botId === botId) delete data.codingNoticeReceipts[key];
      for (const k of Object.keys(data.requestIndex)) if (data.requestIndex[k]?.botId === botId) delete data.requestIndex[k];
      if (data.selectedBotId === botId) {
        const next = data.bots.find((b) => b.archivedAt === null);
        data.selectedBotId = next?.id ?? null;
      }
      return { deleted: true as const, botId };
    });
  }

  async selectBot(botId: unknown): Promise<{ selectedBotId: string | null }> {
    const id = botId === null ? null : pmId(botId, 'botId');
    return this.mutate((data) => {
      if (id !== null) this.bot(data, id);
      data.selectedBotId = id;
      return { selectedBotId: data.selectedBotId };
    });
  }

  /** Persists the engine-session resume handle (ids only). */
  async setSessionHandle(botId: string, session: PersonalSessionHandle | null): Promise<void> {
    await this.mutate((data) => {
      const bot = this.bot(data, botId);
      bot.session = session;
      bot.updatedAt = this.now();
    });
  }

  // ── Conversation ────────────────────────────────────────────────────────
  appendMessage(
    data: PersonalData,
    botId: string,
    msg: { attachments?: readonly AttachmentDescriptor[]; clientRequestId?: string; role: PersonalMessage['role']; text: string; turnId?: string | null; taskId?: string | null; provenance?: PersonalMessage['provenance']; channel?: PersonalChannelTag; delivery?: PersonalDelivery; notice?: PersonalMessage['notice'] },
  ): PersonalMessage {
    const conv = data.conversations.find((c) => c.botId === botId);
    if (!conv) throw new PersonalValidationError('not-found', 'Conversation not found.');
    const message: PersonalMessage = {
      id: this.id(),
      botId,
      role: msg.role,
      ...(msg.clientRequestId ? {clientRequestId: msg.clientRequestId} : {}),
      text: msg.text.slice(0, PERSONAL_LIMITS.messageText),
      ...(msg.attachments?.length ? {attachments: msg.attachments} : {}),
      at: this.now(),
      ...(msg.turnId !== undefined ? { turnId: msg.turnId } : {}),
      ...(msg.taskId !== undefined && msg.taskId !== null ? { taskId: msg.taskId } : {}),
      ...(msg.provenance !== undefined && msg.provenance !== null ? { provenance: msg.provenance } : {}),
      ...(msg.channel !== undefined ? { channel: msg.channel } : {}),
      ...(msg.delivery !== undefined ? { delivery: msg.delivery } : {}),
      ...(msg.notice !== undefined && msg.role === 'system' ? { notice: msg.notice } : {}),
    };
    conv.messages.push(message);
    conv.seq += 1;
    conv.lastActivityAt = message.at;
    return message;
  }

  /** Set/remove a Studio recipient explicitly. Null is a durable opt-out. */
  async setStudioRoute(projectId: string, officeId: string, botId: string | null): Promise<void> {
    const p = pmId(projectId, 'projectId'); const o = pmId(officeId, 'officeId');
    const b = botId === null ? null : pmId(botId, 'botId');
    await this.mutateIfChanged((data) => {
      const i = data.studioRoutes.findIndex((r) => r.projectId === p && r.officeId === o);
      const current = i >= 0 ? data.studioRoutes[i] : undefined;
      if ((current?.botId ?? null) === b && current) return { value: undefined, changed: false };
      if (b === null && !current) return { value: undefined, changed: false };
      if (b !== null) {
        const bot = data.bots.find(x => x.id === b);
        if (!bot || !bot.enabled || bot.archivedAt !== null) throw new PersonalValidationError('not-found', 'Eligible Personal MuxBot not found.');
      }
      const next = { projectId: p, officeId: o, botId: b, routeId: randomUUID(), updatedAt: this.now() };
      if (i >= 0) data.studioRoutes[i] = next;
      else {
        if (data.studioRoutes.length >= 1000) throw new PersonalValidationError('limit', 'Studio report route capacity reached.');
        data.studioRoutes.push(next);
      }
      return { value: undefined, changed: true };
    });
  }

  /** One commit revalidates current route and bot eligibility while adding
   * the trusted system notice and its replay receipt. */
  async appendStudioReport(input: { botId: string; projectId: string; officeId: string; routeId: string; completionAt: string; deliveryKey: string; notice: Omit<StudioReportNotice, 'sentAt'>; text: string; validateSource: () => Promise<boolean> }): Promise<PersonalMessage | null> {
    const botId = pmId(input.botId, 'botId');
    return this.mutateIfChanged(async (data) => {
      if (this.lagging) return { value: null, changed: false };
      const route = data.studioRoutes.find((r) => r.projectId === input.projectId && r.officeId === input.officeId);
      const bot = data.bots.find((b) => b.id === botId);
      if (!route || route.botId !== botId || route.routeId !== input.routeId || route.updatedAt >= input.completionAt || !bot?.enabled || bot.archivedAt !== null) return { value: null, changed: false };
      if (data.studioReportReceipts[input.deliveryKey]) return { value: null, changed: false };
      if (Object.keys(data.studioReportReceipts).length >= 10000) throw new PersonalValidationError('limit', 'Studio report receipt capacity reached; delivery is paused safely.');
      // Cross-store commit is not transactional. Revalidate against the
      // latest durable Studio snapshot while Personal's consent gate is held.
      if (!(await input.validateSource())) return { value: null, changed: false };
      const sentAt = this.now();
      const message = this.appendMessage(data, botId, { role: 'system', text: input.text, notice: { ...input.notice, sentAt } });
      if (input.notice.workspaceReadPolicyVersion !== 1) message.localOnlyHistory = 'legacy-google';
      data.studioReportReceipts[input.deliveryKey] = sentAt;
      return { value: message, changed: true };
    });
  }

  /** Sync run-start lease. A caller never waits on Personal persistence before
   * provider dispatch; unsaved/in-flight route state fails closed. */
  captureCodingRoute(conversationId: string, projectId: string): CodingRouteLease | null {
    if (!this.data || this.saving || this.lagging) return null;
    const route = this.data.codingRoutes.find(r => r.conversationId === conversationId && r.projectId === projectId && r.botId !== null);
    const bot = route?.botId ? this.data.bots.find(b => b.id === route.botId) : undefined;
    if (!route?.botId || !bot?.enabled || bot.archivedAt !== null) return null;
    return { conversationId, projectId, botId: route.botId, routeId: route.routeId };
  }

  async setCodingRoute(input: { conversationId: string; projectId: string; botId: string | null; validateSource: () => Promise<boolean> }): Promise<void> {
    const conversationId = pmId(input.conversationId, 'conversationId');
    const projectId = pmId(input.projectId, 'projectId');
    const botId = input.botId === null ? null : pmId(input.botId, 'botId');
    await this.mutateIfChanged(async data => {
      if (this.lagging) throw new PersonalValidationError('persistence', 'Personal routing state is not durably committed.');
      if (!(await input.validateSource())) throw new PersonalValidationError('not-found', 'Coding conversation is unavailable.');
      const i = data.codingRoutes.findIndex(r => r.conversationId === conversationId);
      const current = i >= 0 ? data.codingRoutes[i] : undefined;
      if (current?.projectId === projectId && current.botId === botId) return { value: undefined, changed: false };
      if (botId !== null) {
        const bot = data.bots.find(b => b.id === botId);
        if (!bot?.enabled || bot.archivedAt !== null) throw new PersonalValidationError('not-found', 'Eligible Personal MuxBot not found.');
      }
      if (!current && botId === null) return { value: undefined, changed: false };
      if (i < 0 && data.codingRoutes.length >= 1000) throw new PersonalValidationError('limit', 'Coding route capacity reached.');
      const next = { conversationId, projectId, botId, routeId: randomUUID(), updatedAt: this.now() };
      if (i >= 0) data.codingRoutes[i] = next; else data.codingRoutes.push(next);
      return { value: undefined, changed: true };
    });
  }

  /** Route notice+receipt in one durable Personal commit. Source ownership is
   * rechecked while the recipient/grant generation is serialized. */
  async appendCodingNotice(input: { lease: CodingRouteLease; eventKey: string; notice: CodingNoticeDraft; text: string; validateSource: () => Promise<boolean> }): Promise<PersonalMessage | null> {
    const { lease } = input;
    return this.mutateIfChanged(async data => {
      if (this.lagging) return { value: null, changed: false };
      const route = data.codingRoutes.find(r => r.conversationId === lease.conversationId);
      const bot = data.bots.find(b => b.id === lease.botId);
      if (!route || route.projectId !== lease.projectId || route.botId !== lease.botId || route.routeId !== lease.routeId || !bot?.enabled || bot.archivedAt !== null)
        return { value: null, changed: false };
      if (data.codingNoticeReceipts[input.eventKey]) return { value: null, changed: false };
      if (Object.keys(data.codingNoticeReceipts).length >= 10000)
        throw new PersonalValidationError('limit', 'Coding notice receipt capacity reached; forwarding is paused safely.');
      if (!(await input.validateSource())) return { value: null, changed: false };
      const sentAt = this.now();
      const message = this.appendMessage(data, lease.botId, { role: 'system', text: input.text, notice: { ...input.notice, sentAt } });
      data.codingNoticeReceipts[input.eventKey] = { botId: lease.botId, messageId: message.id, at: sentAt };
      return { value: message, changed: true };
    });
  }

  async updateCodingApprovalNotice(eventKey: string, status: CodingApprovalNotice['status']): Promise<string | null> {
    return this.mutateIfChanged(data => {
      const receipt = data.codingNoticeReceipts[eventKey];
      const message = receipt && data.conversations.find(c => c.botId === receipt.botId)?.messages.find(m => m.id === receipt.messageId);
      const notice = message?.notice;
      if (!message || notice?.kind !== 'coding-approval' || notice.status !== 'pending' || status === 'pending') return { value: null, changed: false };
      (message as { notice: CodingApprovalNotice }).notice = { ...notice, status };
      return { value: receipt.botId, changed: true };
    });
  }

  async expireCodingApprovalsOnStartup(): Promise<string[]> {
    return this.mutateIfChanged(data => {
      const botIds = new Set<string>();
      for (const conv of data.conversations) for (const message of conv.messages) {
        if (message.notice?.kind === 'coding-approval' && message.notice.status === 'pending') {
          (message as { notice: CodingApprovalNotice }).notice = { ...message.notice, status: 'expired' };
          botIds.add(conv.botId);
        }
      }
      return { value: [...botIds], changed: botIds.size > 0 };
    });
  }

  async expireCodingApprovalsForRun(conversationId: string, runId: string): Promise<string[]> {
    return this.mutateIfChanged(data => {
      const botIds = new Set<string>();
      for (const conv of data.conversations) for (const message of conv.messages) {
        if (message.notice?.kind === 'coding-approval' && message.notice.conversationId === conversationId && message.notice.runId === runId && message.notice.status === 'pending') {
          (message as { notice: CodingApprovalNotice }).notice = { ...message.notice, status: 'expired' };
          botIds.add(conv.botId);
        }
      }
      return { value: [...botIds], changed: botIds.size > 0 };
    });
  }

  /** User message + queued turn in ONE commit (clientRequestId dedupes).
   * `channel` marks turns that arrived through a channel adapter — the
   * adapter's reply target is recorded, never a model-supplied value. */
  async beginTurn(input: {
    botId: string;
    text: string;
    clientRequestId: string;
    attachments?: readonly AttachmentDescriptor[];
    attachmentRevision?: number;
    reportContext?: import('../../personal/notices.js').StudioReportContextRef;
    choiceSource?: import('../../personal/contracts.js').PersonalChoiceSource;
    source: 'chat' | 'task';
    taskId?: string | null;
    watchSource?: import('../../personal/contracts.js').PersonalWatchSource;
    stillCurrent?: () => boolean;
    channel?: PersonalChannelTag;
  }): Promise<{ turn: PersonalTurn; duplicate: boolean }> {
    const botId = pmId(input.botId, 'botId');
    const text = pmText(input.text, PERSONAL_LIMITS.messageText, 'text');
    if (text.trim().length === 0) throw new PersonalValidationError('invalid-input', 'Empty message.');
    const requestId = pmId(input.clientRequestId, 'clientRequestId');
    return this.mutate((data) => {
      if (input.channel && input.stillCurrent?.() === false)
        throw new PersonalValidationError('permission', 'Channel connection changed before intake.');
      const prior = data.requestIndex[requestId];
      if (prior?.turnId !== undefined) {
        const turn = data.turns.find((t) => t.id === prior.turnId);
        if (turn) {
          if (JSON.stringify(turn.choiceSource??null)!==JSON.stringify(input.choiceSource??null) || JSON.stringify(turn.reportContext??null)!==JSON.stringify(input.reportContext??null) || turn.botId !== botId || data.conversations.find(c => c.botId === botId)?.messages.find(m => m.id === turn.userMessageId)?.text !== text || JSON.stringify(data.conversations.find(c => c.botId === botId)?.messages.find(m => m.id === turn.userMessageId)?.attachments?.map(d=>d.id) ?? []) !== JSON.stringify(input.attachments?.map(d=>d.id) ?? []))
            throw new PersonalValidationError('invalid-input', 'Request identity does not match this message.');
          return { turn, duplicate: true };
        }
      }
      const bot = this.bot(data, botId);
      if (!bot.enabled) throw new PersonalValidationError('disabled', 'This MuxBot is paused.');
      if (bot.archivedAt !== null) throw new PersonalValidationError('not-found', 'This MuxBot is archived.');
      if (input.choiceSource) {
        const ref = input.choiceSource;
        const history = data.conversations.find(c => c.botId === botId)?.messages ?? [];
        const latest = history.filter(m => m.role === 'assistant' || m.role === 'user' || m.role === 'boundary').at(-1);
        if (input.source !== 'chat' || input.channel || latest?.role !== 'assistant' || latest.localOnlyHistory || latest.id !== ref.messageId ||
          validateChoiceDraft(latest.text,ref,bot.revision) !== text || data.turns.some(t => t.botId === botId && t.choiceSource?.messageId === ref.messageId && t.choiceSource.blockId === ref.blockId))
          throw new PersonalValidationError('permission','This choice card is stale, changed, or already submitted.');
      }
      const live = data.turns.find(
        (t) => t.botId === botId && (t.status === 'queued' || t.status === 'running' || t.status === 'waiting-approval' || t.status === 'stopping'),
      );
      if (live) throw new PersonalValidationError('busy', `${bot.name} is already working on something.`);
      if (input.attachments?.length && bot.revision !== input.attachmentRevision) throw new PersonalValidationError('invalid-input', 'Bot configuration changed. Select the attachments again.');
      const taskId = input.taskId ?? null;
      if (input.source === 'task' && taskId !== null) this.task(data, botId, taskId);
      if (input.watchSource) {
        const ref = input.watchSource;
        const task = this.task(data, botId, ref.taskId);
        const follow = task.watchGrant?.followUp;
        if (input.source !== 'task' || taskId !== ref.taskId || input.channel || !this.watchAuthorized(data, botId, ref) || input.stillCurrent?.() === false ||
          !follow || follow.pending?.revision !== ref.revision || follow.calls >= follow.maxCalls || Date.parse(this.now()) < Date.parse(follow.notBefore) || follow.attemptedRevisions.includes(ref.revision))
          throw new PersonalValidationError('permission', 'Monitoring source or budget is no longer available.');
        follow.calls++; follow.attemptedRevisions.push(ref.revision); follow.pending = null; follow.outcome = 'running';
      }
      const userMessage = this.appendMessage(data, botId, { role: input.watchSource ? 'system' : 'user', text, clientRequestId: requestId, ...(input.watchSource ? {taskId} : {}), ...(input.attachments?.length ? {attachments: input.attachments} : {}), ...(input.channel !== undefined ? { channel: input.channel } : {}) });
      const turn: PersonalTurn = {
        id: this.id(),
        botId,
        userMessageId: userMessage.id,
        source: input.source,
        ...(input.watchSource ? {watchSource: structuredClone(input.watchSource)} : {}),
        ...(input.choiceSource ? {choiceSource: structuredClone(input.choiceSource)} : {}),
        ...(input.reportContext?{reportContext:structuredClone(input.reportContext)}:{}),
        taskId,
        ...(input.channel !== undefined ? { channel: input.channel } : {}),
        status: 'queued',
        startedAt: this.now(),
        finishedAt: null,
        progress: [],
        toolReceipts: [],
        pendingApproval: null,
        providerId: bot.engine.kind === 'provider' ? bot.engine.providerId : null,
        providerSessionId: null,
        providerRunId: null,
        error: null,
      };
      data.turns.push(turn);
      data.requestIndex[requestId] = { turnId: turn.id, at: this.now() };
      const keys = Object.keys(data.requestIndex);
      if (keys.length > 5000) for (const k of keys.sort((a, b) => data.requestIndex[a]!.at.localeCompare(data.requestIndex[b]!.at)).slice(0, keys.length - 5000)) delete data.requestIndex[k];
      return { turn, duplicate: false };
    });
  }

  /** Assistant message append (turn result / partial output). */
  async appendAssistant(
    botId: string,
    text: string,
    turnId: string | null,
    taskId: string | null,
    provenance: PersonalMessage['provenance'],
    stillCurrent: () => boolean = () => true,
  ): Promise<PersonalMessage> {
    return this.mutate((data) => {
      const turn = turnId ? data.turns.find(t => t.id === turnId) : undefined;
      if (turn?.watchSource) {
        if (!stillCurrent() || !this.watchAuthorized(data, botId, turn.watchSource)) throw new PersonalValidationError('permission', 'Monitoring was revoked or changed before delivery.');
        const follow = this.task(data, botId, turn.watchSource.taskId).watchGrant!.followUp!;
        if (follow.deliveredRevision === turn.watchSource.revision) throw new PersonalValidationError('invalid-input', 'Monitoring revision already delivered.');
        follow.deliveredRevision = turn.watchSource.revision; follow.outcome = 'delivered';
      }
      return this.appendMessage(data, botId, { role: 'assistant', text, turnId, taskId, provenance });
    });
  }

  private watchAuthorized(data: PersonalData, botId: string, ref: import('../../personal/contracts.js').PersonalWatchSource): boolean {
    const bot = data.bots.find(b => b.id === botId);
    const task = data.tasks.find(t => t.id === ref.taskId && t.botId === botId);
    const grant = task?.watchGrant, follow = grant?.followUp;
    return !this.lagging && !!bot?.enabled && bot.archivedAt === null && bot.revision === ref.botRevision && !!task?.enabled &&
      task.type === 'watch' && !task.localOnlyPrompt && grant?.grantId === ref.grantId && !!grant.path && grant.state !== 'revoked' && grant.state !== 'paused' &&
      !!follow && follow.botRevision === ref.botRevision && follow.conversationId === ref.conversationId && follow.observedRevision === ref.revision &&
      Date.parse(follow.expiresAt) > Date.parse(this.now()) && data.conversations.some(c => c.botId === botId && c.botId === ref.conversationId);
  }

  async validateWatchSource(botId: string, ref: import('../../personal/contracts.js').PersonalWatchSource): Promise<boolean> {
    return this.watchAuthorized(await this.committedSnapshot(), botId, ref);
  }

  async observeWatchContent(botId: string, taskId: string, grantId: string, revision: string, stillCurrent: () => boolean): Promise<void> {
    await this.mutateIfChanged(data => {
      const task = data.tasks.find(t => t.botId === botId && t.id === taskId), grant = task?.watchGrant, follow = grant?.followUp;
      const bot = data.bots.find(b => b.id === botId);
      if (!stillCurrent() || this.lagging || !task?.enabled || !grant?.path || grant.grantId !== grantId || grant.state === 'revoked' || !follow || !bot?.enabled || bot.archivedAt !== null || bot.revision !== follow.botRevision || Date.parse(follow.expiresAt) <= Date.parse(this.now()) || follow.observedRevision === revision) return {value:undefined,changed:false};
      follow.observedRevision = revision;
      follow.pending = follow.attemptedRevisions.includes(revision) || follow.calls >= follow.maxCalls ? null : {revision, observedAt:this.now()};
      if (follow.pending) follow.outcome = 'pending';
      return {value:undefined,changed:true};
    });
  }

  async settleWatchFollowUp(botId: string, taskId: string, grantId: string, outcome: 'failed' | 'unknown' | 'expired', turnId?: string): Promise<void> {
    await this.mutateIfChanged(data => {
      const task = data.tasks.find(t => t.id === taskId && t.botId === botId), grant = task?.watchGrant;
      const follow = grant?.followUp;
      if (!task || grant?.grantId !== grantId || !follow) return {value:undefined,changed:false};
      if (outcome === 'expired') {
        if (grant.state === 'revoked' || (follow.outcome === 'expired' && !task.enabled)) return {value:undefined,changed:false};
        task.enabled = false; follow.pending = null; grant.state = 'paused'; follow.outcome = outcome;
      } else {
        // Settlement records an existing attempt; it never grants authority.
        // A late callback cannot replace delivery, a newer revision or grant.
        const turn = data.turns.find(t => t.id === turnId && t.botId === botId && t.taskId === taskId);
        const ref = turn?.watchSource;
        if (follow.outcome !== 'running' || !ref || ref.taskId !== taskId || ref.grantId !== grantId ||
          ref.botRevision !== follow.botRevision || ref.conversationId !== follow.conversationId ||
          ref.revision !== follow.attemptedRevisions.at(-1) ||
          follow.deliveredRevision === ref.revision) return {value:undefined,changed:false};
        follow.outcome = grant.state === 'revoked' || !task.enabled ? 'unknown' : outcome;
      }
      return {value:undefined,changed:true};
    });
  }

  /** Patch a live turn; each patch is a serialized commit. */
  async patchTurn(turnId: string, fn: (turn: PersonalTurn) => void): Promise<PersonalTurn | null> {
    return this.mutate((data) => {
      const turn = data.turns.find((t) => t.id === turnId);
      if (!turn) return null;
      fn(turn);
      if (turn.progress.length > PERSONAL_LIMITS.progressPerTurn)
        turn.progress.splice(0, turn.progress.length - PERSONAL_LIMITS.progressPerTurn);
      if (turn.toolReceipts.length > PERSONAL_LIMITS.receiptsPerTurn)
        turn.toolReceipts.splice(0, turn.toolReceipts.length - PERSONAL_LIMITS.receiptsPerTurn);
      return turn;
    });
  }

  turn(turnId: string): PersonalTurn | null {
    return this.data?.turns.find((t) => t.id === turnId) ?? null;
  }

  /** Single message read (channel adapters resolve reaction targets). */
  message(botId: string, messageId: string): PersonalMessage | null {
    const m = this.data?.conversations.find((c) => c.botId === botId)?.messages.find((x) => x.id === messageId);
    return m ? structuredClone(m) : null;
  }

  // ── Reactions (attached to a message — never a chat row) ────────────────
  /** One reaction per actor per message: same emoji toggles off, a different
   * emoji replaces, null removes. The actor is caller-declared but bounded
   * to 'user' | 'muxbot' — the IPC layer only ever passes 'user'. */
  async reactToMessage(input: {
    botId: string;
    messageId: string;
    actor: 'user' | 'muxbot';
    emoji: string | null;
  }): Promise<PersonalMessage> {
    const botId = pmId(input.botId, 'botId');
    const messageId = pmId(input.messageId, 'messageId');
    const emoji = input.emoji === null ? null : isPersonalReactionEmoji(input.emoji) ? input.emoji : (() => { throw new PersonalValidationError('invalid-input', 'emoji'); })();
    return this.mutate((data) => {
      this.bot(data, botId);
      const conv = data.conversations.find((c) => c.botId === botId);
      const message = conv?.messages.find((m) => m.id === messageId);
      if (!message) throw new PersonalValidationError('not-found', 'Message not found.');
      if (message.role === 'boundary') throw new PersonalValidationError('invalid-input', 'Cannot react to a boundary.');
      const reactions = (message.reactions ??= []);
      const existing = reactions.findIndex((r) => r.actor === input.actor);
      if (emoji === null) {
        if (existing >= 0) reactions.splice(existing, 1);
      } else {
        const next: PersonalReaction = { actor: input.actor, emoji, at: this.now() };
        if (existing >= 0) {
          if (reactions[existing]!.emoji === emoji) reactions.splice(existing, 1);
          else reactions[existing] = next;
        } else reactions.push(next);
      }
      if (reactions.length === 0) delete message.reactions;
      return structuredClone(message);
    });
  }

  /** Channel delivery state on an assistant message (sent/failed/etc). */
  async markDelivery(botId: string, messageId: string, delivery: PersonalDelivery): Promise<void> {
    await this.mutate((data) => {
      const conv = data.conversations.find((c) => c.botId === botId);
      const message = conv?.messages.find((m) => m.id === messageId);
      if (message) message.delivery = delivery;
    });
  }

  // ── Connectivity config (same Personal store; secrets never live here) ──
  config(): PersonalConfig {
    return structuredClone(this.data?.config ?? PERSONAL_CONFIG_BLANK);
  }

  async setCapabilityEnabled(key: 'web' | 'files', enabled: boolean): Promise<PersonalConfig> {
    return this.mutate((data) => {
      data.config[key].enabled = enabled === true;
      if (key === 'files' && !enabled) { /* roots are kept — re-enable restores the same allowlist */ }
      return structuredClone(data.config);
    });
  }

  /** Adds an already-canonicalized host path as an approved file root. */
  async addFileRoot(input: { path: string; label: string }): Promise<PersonalConfig> {
    const path = pmText(input.path, 1024, 'root.path');
    const label = pmName(input.label, 'root.label').slice(0, PERSONAL_LIMITS.channelLabel);
    return this.mutate((data) => {
      if (data.config.files.roots.some((r) => r.path.toLowerCase() === path.toLowerCase())) return structuredClone(data.config);
      if (data.config.files.roots.length >= PERSONAL_LIMITS.fileRoots)
        throw new PersonalValidationError('limit', `At most ${PERSONAL_LIMITS.fileRoots} approved folders.`);
      data.config.files.roots.push({ id: this.id(), path, label, addedAt: this.now() });
      return structuredClone(data.config);
    });
  }

  async removeFileRoot(rootId: string): Promise<PersonalConfig> {
    const id = pmId(rootId, 'rootId');
    return this.mutate((data) => {
      data.config.files.roots = data.config.files.roots.filter((r) => r.id !== id);
      return structuredClone(data.config);
    });
  }

  /** Serialized channel-config mutation (pairing, enable, bot binding). */
  async updateChannel<K extends 'telegram' | 'whatsapp'>(channel: K, fn: (cfg: PersonalConfig['channels'][K]) => void): Promise<PersonalConfig> {
    return this.mutate((data) => {
      const cfg = data.config.channels[channel];
      fn(cfg);
      return structuredClone(data.config);
    });
  }

  /** Security-sensitive local channel commits publish only after durable save.
   * A failed switch must not become a deferred background adoption. Callers
   * quarantine transport on an ambiguous disk failure and retain vault slots. */
  async updateChannelStrict(channel: 'telegram', fn: (cfg: PersonalChannelConfig) => void): Promise<PersonalConfig> {
    const work = this.tail.then(async () => {
      const data = await this.load();
      if (this.lagging) throw new PersonalValidationError('persistence', 'Save Personal data before changing Telegram.');
      const candidate = structuredClone(data);
      fn(candidate.config.channels[channel]);
      candidate.revision = data.revision + 1;
      await this.store.save({ version: 1, data: candidate });
      this.data = candidate;
      this.changed();
      return structuredClone(candidate.config);
    });
    this.tail = work.catch(() => undefined);
    return work;
  }

  /** Host-minted pairing code — short-lived, expiring, replaced on re-mint. */
  async mintPairingCode(channel: 'telegram' | 'whatsapp', code: string, expiresAt: string): Promise<{ code: string; expiresAt: string }> {
    const clean = pmText(code, 32, 'pairingCode');
    return this.mutate((data) => {
      data.config.channels[channel].pairingCode = { code: clean, expiresAt };
      return { code: clean, expiresAt };
    });
  }

  conversationOf(botId: string): PersonalConversation | null {
    const c = this.data?.conversations.find((x) => x.botId === botId);
    return c ? structuredClone(c) : null;
  }

  // ── Tasks ───────────────────────────────────────────────────────────────
  private task(data: PersonalData, botId: string, taskId: string): PersonalTask {
    const t = data.tasks.find((x) => x.id === taskId && x.botId === botId);
    if (!t) throw new PersonalValidationError('not-found', 'Task not found.');
    return t;
  }

  async createTask(input: unknown): Promise<ReturnType<PersonalStore['detailOf']>> {
    return this.createTaskRecord(input);
  }

  /** Exact-file grants are minted only by the host picker/watch service. */
  async createWatchTask(botId: string, prompt: string, grant: PersonalWatchGrant): Promise<ReturnType<PersonalStore['detailOf']>> {
    return this.createTaskRecord({botId, prompt, type: 'watch', schedule: {kind: 'watch', path: grant.path, everyMinutes: 5}}, grant);
  }

  private async createTaskRecord(input: unknown, watchGrant?: PersonalWatchGrant): Promise<ReturnType<PersonalStore['detailOf']>> {
    const v = pmObject(input, 'task');
    const botId = pmId(v.botId, 'botId');
    const prompt = pmText(v.prompt, PERSONAL_LIMITS.promptTask, 'prompt');
    if (prompt.trim().length === 0) throw new PersonalValidationError('invalid-input', 'prompt');
    if (v.type !== 'once' && v.type !== 'interval' && v.type !== 'daily' && v.type !== 'watch')
      throw new PersonalValidationError('invalid-input', 'type');
    const type = v.type as PersonalTaskType;
    if (type === 'watch' && !watchGrant) throw new PersonalValidationError('permission', 'Choose the watched file through the native picker.');
    const schedule = pmSchedule(v.schedule);
    if (schedule.kind !== type) throw new PersonalValidationError('invalid-input', 'schedule.kind must match type');
    return this.mutate((data) => {
      const bot = this.bot(data, botId);
      if (watchGrant && (!bot.enabled || bot.archivedAt !== null)) throw new PersonalValidationError('not-found', 'This MuxBot is unavailable.');
      if (data.tasks.filter((t) => t.botId === botId).length >= PERSONAL_LIMITS.tasksPerBot)
        throw new PersonalValidationError('limit', `At most ${PERSONAL_LIMITS.tasksPerBot} tasks per MuxBot.`);
      const now = this.now();
      const task: PersonalTask = {
        id: this.id(),
        botId,
        prompt,
        type,
        schedule,
        enabled: true,
        lastRun: null,
        nextRun: type === 'watch' ? null : computeNextRun(schedule, Date.parse(now)),
        lastResult: null,
        status: 'idle',
        activeRunToken: null,
        runCount: 0,
        watchMtimeMs: null,
        watchMissing: false,
        ...(watchGrant ? {watchGrant: structuredClone(watchGrant)} : {}),
        createdAt: now,
        updatedAt: now,
      };
      data.tasks.push(task);
      return this.detailOf(data, this.bot(data, botId));
    });
  }

  async updateTask(input: unknown): Promise<ReturnType<PersonalStore['detailOf']>> {
    const v = pmObject(input, 'task');
    const botId = pmId(v.botId, 'botId');
    const taskId = pmId(v.taskId, 'taskId');
    const schedule = v.schedule === undefined ? undefined : pmSchedule(v.schedule);
    return this.mutate((data) => {
      const task = this.task(data, botId, taskId);
      if (task.type === 'watch' && schedule !== undefined) throw new PersonalValidationError('permission', 'Pick a new file to change a watch grant.');
      if (task.type === 'watch' && v.enabled === true && (!task.watchGrant?.path || task.watchGrant.state === 'revoked')) throw new PersonalValidationError('permission', 'This watch needs a new file permission.');
      if (task.status === 'running' && task.type !== 'watch') throw new PersonalValidationError('busy', 'Task is running.');
      if (v.prompt !== undefined) {
        const prompt = pmText(v.prompt, PERSONAL_LIMITS.promptTask, 'prompt');
        if (prompt !== task.prompt) delete task.localOnlyPrompt;
        task.prompt = prompt;
      }
      if (v.enabled !== undefined) task.enabled = v.enabled === true;
      if (schedule !== undefined) {
        if (schedule.kind !== task.type) throw new PersonalValidationError('invalid-input', 'schedule.kind');
        task.schedule = schedule;
        task.nextRun = task.enabled ? computeNextRun(schedule, Date.now()) : null;
      }
      if (v.enabled !== undefined && task.enabled) task.nextRun = computeNextRun(task.schedule, Date.now());
      if (v.enabled !== undefined && !task.enabled) task.nextRun = null;
      if (task.type === 'watch') {
        task.nextRun = null;
        if (!task.enabled && task.watchGrant && task.watchGrant.state !== 'revoked') task.watchGrant.state = 'paused';
        if (!task.enabled && task.watchGrant?.followUp?.outcome === 'running') task.watchGrant.followUp.outcome = 'unknown';
      }
      task.updatedAt = this.now();
      return this.detailOf(data, this.bot(data, botId));
    });
  }

  async deleteTask(input: unknown): Promise<ReturnType<PersonalStore['detailOf']>> {
    const v = pmObject(input, 'taskDelete');
    const botId = pmId(v.botId, 'botId');
    const taskId = pmId(v.taskId, 'taskId');
    return this.mutate((data) => {
      const task = this.task(data, botId, taskId);
      if (task.status === 'running') throw new PersonalValidationError('busy', 'Task is running.');
      data.tasks = data.tasks.filter((t) => t.id !== taskId);
      return this.detailOf(data, this.bot(data, botId));
    });
  }

  /** Persist the observed fingerprint and its notice together; an event that
   * lost permission while queued cannot commit a receipt. Metadata only. */
  async observeWatch(botId: string, taskId: string, grantId: string, observation: {fingerprint: string; size: number; modifiedAt: string; baseline?: boolean}, stillCurrent: () => boolean = () => true): Promise<PersonalMessage | null> {
    return this.mutateIfChanged((data) => {
      if (!stillCurrent()) return {value: null, changed: false};
      const task = data.tasks.find(t => t.id === taskId && t.botId === botId);
      const bot = data.bots.find(b => b.id === botId);
      const grant = task?.watchGrant;
      if (this.lagging || !task?.enabled || !bot?.enabled || bot.archivedAt !== null || !grant?.path || grant.grantId !== grantId || grant.state === 'revoked') return {value: null, changed: false};
      if (grant.fingerprint === observation.fingerprint) return {value: null, changed: false};
      const before = {size: grant.size, modifiedAt: grant.modifiedAt};
      grant.fingerprint = observation.fingerprint;
      grant.size = observation.size;
      grant.modifiedAt = observation.modifiedAt;
      grant.observedAt = this.now();
      grant.error = null;
      grant.state = observation.baseline ? 'watching' : 'changed';
      task.updatedAt = grant.observedAt;
      if (observation.baseline || grant.followUp) return {value: null, changed: true};
      const text = `${grant.displayName} changed. Size: ${before.size} to ${grant.size} bytes. Modified: ${grant.modifiedAt}. File contents were not read.`;
      const message = this.appendMessage(data, botId, {role: 'system', taskId, text,
        notice: {kind: 'file-watch', taskId, eventId: `${taskId}:${grantId}:${grant.fingerprint}`, displayName: grant.displayName,
          sentAt: grant.observedAt, before, after: {size: grant.size, modifiedAt: grant.modifiedAt}},
      });
      return {value: message, changed: true};
    });
  }

  async watchState(botId: string, taskId: string, grantId: string, state: PersonalWatchGrant['state'], error: string | null): Promise<void> {
    await this.mutateIfChanged(data => {
      const grant = data.tasks.find(t => t.id === taskId && t.botId === botId)?.watchGrant;
      if (!grant || grant.grantId !== grantId || grant.state === 'revoked' || (grant.state === state && grant.error === error)) return {value: undefined, changed: false};
      grant.state = state;
      grant.error = error?.slice(0, 200) ?? null;
      return {value: undefined, changed: true};
    });
  }

  async revokeWatch(botId: string, taskId: string): Promise<void> {
    await this.mutateIfChanged(data => {
      const task = this.task(data, pmId(botId, 'botId'), pmId(taskId, 'taskId'));
      if (task.type !== 'watch') throw new PersonalValidationError('invalid-input', 'This is not a file watch.');
      if (task.watchGrant?.state === 'revoked' && task.watchGrant.followUp?.outcome !== 'running') return {value: undefined, changed: false};
      task.enabled = false;
      task.nextRun = null;
      task.schedule = {kind: 'watch', path: '', everyMinutes: 5};
      if (task.watchGrant) Object.assign(task.watchGrant, {state: 'revoked', path: '', parentPath: '', parentIdentity: '', fingerprint: '', error: null});
      if (task.watchGrant?.followUp) {
        task.watchGrant.followUp.pending = null;
        // Same interrupted-attempt outcome as load healing, committed with revoke.
        if (task.watchGrant.followUp.outcome === 'running') task.watchGrant.followUp.outcome = 'unknown';
      }
      return {value: undefined, changed: true};
    });
  }

  /** Atomic run claim — restart-safe dedupe (§18). Returns null when the
   * task is not runnable (disabled, running, or another claim holds). */
  async claimTaskRun(botId: string, taskId: string, token: string): Promise<PersonalTask | null> {
    return this.mutate((data) => {
      const task = data.tasks.find((t) => t.id === taskId && t.botId === botId);
      if (!task || task.type === 'watch' || !task.enabled || task.activeRunToken !== null) return null;
      if (task.localOnlyPrompt) throw new PersonalValidationError('permission', 'This saved task has older data whose source cannot be verified. Enter new task instructions before running it.');
      const bot = this.bot(data, botId);
      if (bot.archivedAt !== null || !bot.enabled) return null;
      task.activeRunToken = token;
      task.status = 'running';
      task.updatedAt = this.now();
      return structuredClone(task);
    });
  }

  /** Settles the claim and schedules what happens next (never replays). */
  async settleTaskRun(
    botId: string,
    taskId: string,
    token: string,
    outcome: { status: 'done' | 'error' | 'missed'; turnId: string | null },
  ): Promise<void> {
    await this.mutate((data) => {
      const task = data.tasks.find((t) => t.id === taskId && t.botId === botId);
      if (!task || task.activeRunToken !== token) return;
      const now = this.now();
      task.activeRunToken = null;
      task.lastRun = now;
      task.runCount += 1;
      task.status = outcome.status;
      task.lastResult = outcome.turnId !== null ? { turnId: outcome.turnId, status: outcome.status, at: now } : task.lastResult;
      task.nextRun = task.type === 'once' ? null : task.enabled ? computeNextRun(task.schedule, Date.parse(now)) : null;
      task.updatedAt = now;
    });
  }

  /** Scheduler reads: all enabled tasks with a due nextRun. */
  dueTasks(nowMs: number): PersonalTask[] {
    const data = this.data;
    if (!data) return [];
    return data.tasks.filter(
      (t) => t.enabled && !t.localOnlyPrompt && t.activeRunToken === null && t.nextRun !== null && Date.parse(t.nextRun) <= nowMs,
    );
  }

  /** Once-type reminders that fired while the app was down surface once. */
  missedOnceTasks(nowMs: number): PersonalTask[] {
    const data = this.data;
    if (!data) return [];
    return data.tasks.filter(
      (t) =>
        t.enabled &&
        !t.localOnlyPrompt && t.type === 'once' &&
        t.activeRunToken === null &&
        t.nextRun !== null &&
        Date.parse(t.nextRun) <= nowMs &&
        t.status !== 'done',
    );
  }

  async patchTask(botId: string, taskId: string, fn: (task: PersonalTask) => void): Promise<void> {
    await this.mutate((data) => {
      const task = data.tasks.find((t) => t.id === taskId && t.botId === botId);
      if (task) fn(task);
    });
  }

  // ── Usage ledger ────────────────────────────────────────────────────────
  async appendUsage(record: Omit<PersonalUsageRecord, 'id' | 'timestamp' | 'surface'>): Promise<void> {
    await this.mutate((data) => {
      if (data.usage.some((u) => u.dedupeKey === record.dedupeKey)) return;
      data.usage.push({
        id: this.id(),
        timestamp: this.now(),
        surface: 'personal-agent',
        ...record,
      });
      if (data.usage.length > PERSONAL_LIMITS.usageRecords)
        data.usage.splice(0, data.usage.length - PERSONAL_LIMITS.usageRecords);
    });
  }

  usageOf(botId: string): PersonalUsageRecord[] {
    return (this.data?.usage ?? []).filter((u) => u.botId === botId);
  }

  /** Watch tasks need an mtime probe; store only the observation. */
  async recordWatch(botId: string, taskId: string, mtimeMs: number | null): Promise<void> {
    await this.mutate((data) => {
      const task = data.tasks.find((t) => t.id === taskId && t.botId === botId);
      if (!task || task.type !== 'watch') return;
      task.watchMissing = mtimeMs === null;
      task.watchMtimeMs = mtimeMs;
      task.updatedAt = this.now();
    });
  }
}

export function engineLabel(engine: PersonalEngine): string {
  if (engine.kind === 'local') return 'MU-1 (on-device)';
  return `${engine.providerLabel} · ${engine.modelLabel}`;
}

/** Next fire time for a schedule — recurring schedules land strictly in the
 * future (bounded catch-up: at most one make-up run, never a replay storm). */
export function computeNextRun(schedule: PersonalTaskSchedule, fromMs: number): string | null {
  switch (schedule.kind) {
    case 'once': {
      const at = Date.parse(schedule.at);
      return Number.isNaN(at) ? null : schedule.at;
    }
    case 'interval': {
      const next = fromMs + schedule.everyMinutes * 60_000;
      return new Date(next).toISOString();
    }
    case 'daily': {
      const [hh, mm] = schedule.hhmm.split(':').map((x) => parseInt(x, 10));
      const d = new Date(fromMs);
      d.setSeconds(0, 0);
      d.setHours(hh ?? 0, mm ?? 0);
      if (d.getTime() <= fromMs) d.setDate(d.getDate() + 1);
      return d.toISOString();
    }
    case 'watch': {
      return new Date(fromMs + schedule.everyMinutes * 60_000).toISOString();
    }
  }
}

/** Heal-on-load validator — unknown/extra rows are dropped, missing fields
 * healed to defaults, cross-bot references pruned. */
export function validatePersonalData(raw: unknown): PersonalData {
  const v = pmObject(raw, 'personal-muxbot');
  if (v.schemaVersion !== PERSONAL_SCHEMA_VERSION)
    throw new PersonalValidationError('unsupported', `schemaVersion ${String(v.schemaVersion)}`);
  const data: PersonalData = {
    ...(v.legacyGoogleHistoryReviewed === true ? { legacyGoogleHistoryReviewed: true as const } : {}),
    schemaVersion: PERSONAL_SCHEMA_VERSION,
    revision: typeof v.revision === 'number' ? v.revision : 0,
    selectedBotId: typeof v.selectedBotId === 'string' ? v.selectedBotId : null,
    bots: Array.isArray(v.bots) ? (v.bots as PersonalBot[]) : [],
    conversations: Array.isArray(v.conversations) ? (v.conversations as PersonalConversation[]) : [],
    turns: Array.isArray(v.turns) ? (v.turns as PersonalTurn[]) : [],
    tasks: Array.isArray(v.tasks) ? (v.tasks as PersonalTask[]) : [],
    usage: Array.isArray(v.usage) ? (v.usage as PersonalUsageRecord[]) : [],
    requestIndex:
      typeof v.requestIndex === 'object' && v.requestIndex !== null && !Array.isArray(v.requestIndex)
        ? { ...(v.requestIndex as Record<string, { turnId?: string; botId?: string; at: string }>) }
        : {},
    studioRoutes: Array.isArray(v.studioRoutes) ? (v.studioRoutes as PersonalData['studioRoutes']) : [],
    studioReportReceipts: typeof v.studioReportReceipts === 'object' && v.studioReportReceipts !== null && !Array.isArray(v.studioReportReceipts) ? { ...(v.studioReportReceipts as Record<string, string>) } : {},
    codingRoutes: Array.isArray(v.codingRoutes) ? (v.codingRoutes as PersonalData['codingRoutes']) : [],
    codingNoticeReceipts: typeof v.codingNoticeReceipts === 'object' && v.codingNoticeReceipts !== null && !Array.isArray(v.codingNoticeReceipts) ? { ...(v.codingNoticeReceipts as PersonalData['codingNoticeReceipts']) } : {},
    config: healPersonalConfig(v.config),
  };
  const botIds = new Set(data.bots.map((b) => b.id));
  data.conversations = data.conversations.filter((c) => botIds.has(c.botId));
  data.turns = data.turns.filter((t) => botIds.has(t.botId));
  data.tasks = data.tasks.filter((t) => botIds.has(t.botId));
  data.usage = data.usage.filter((u) => botIds.has(u.botId));
  // One conversation row per bot, healed if missing.
  const seen = new Set<string>();
  data.conversations = data.conversations.filter((c) => (seen.has(c.botId) ? false : (seen.add(c.botId), true)));
  for (const bot of data.bots) {
    if (!data.conversations.some((c) => c.botId === bot.id))
      data.conversations.push({ botId: bot.id, messages: [], seq: 0, lastActivityAt: null });
    if (!isPersonalBotColor(bot.color)) (bot as { color: string }).color = PERSONAL_BOT_COLORS[0];
    if (!Array.isArray(bot.connectorIds)) (bot as { connectorIds: string[] }).connectorIds = [];
    if (typeof bot.useEco !== 'boolean') (bot as { useEco: boolean }).useEco = false;
    if (typeof bot.instructions !== 'string') (bot as { instructions: string }).instructions = '';
    if (!Array.isArray(bot.memoryNotes)) (bot as { memoryNotes: string[] }).memoryNotes = [];
    else bot.memoryNotes = bot.memoryNotes.filter((n): n is string => typeof n === 'string').slice(0, PERSONAL_LIMITS.memoryNotes).map((n) => n.slice(0, PERSONAL_LIMITS.memoryNoteChars));
    if (typeof bot.enabled !== 'boolean') (bot as { enabled: boolean }).enabled = true;
    if (bot.archivedAt === undefined) (bot as { archivedAt: string | null }).archivedAt = null;
    if (bot.session === undefined) (bot as { session: PersonalSessionHandle | null }).session = null;
  }
  for (const conv of data.conversations) {
    if (!Array.isArray(conv.messages)) conv.messages = [];
    if (typeof conv.seq !== 'number') conv.seq = conv.messages.length;
    if (conv.lastActivityAt === undefined) conv.lastActivityAt = null;
    for (const m of conv.messages) {
      if (m.reactions !== undefined) {
        if (!Array.isArray(m.reactions)) delete m.reactions;
        else {
          m.reactions = m.reactions.filter(
            (r): r is PersonalReaction =>
              typeof r === 'object' && r !== null &&
              (r.actor === 'user' || r.actor === 'muxbot') &&
              isPersonalReactionEmoji(r.emoji) &&
              typeof r.at === 'string',
          ).slice(0, 2);
          if (m.reactions.length === 0) delete m.reactions;
        }
      }
      if (m.channel !== undefined && !isPersonalChannelId(m.channel.channel)) delete m.channel;
      if (m.delivery !== undefined && !isPersonalChannelId(m.delivery.channel)) delete m.delivery;
    }
  }
  for (const turn of data.turns)
    if (turn.channel !== undefined && !isPersonalChannelId(turn.channel.channel))
      delete (turn as unknown as Record<string, unknown>).channel;
  for (const task of data.tasks) {
    if (task.activeRunToken === undefined) task.activeRunToken = null;
    if (task.watchMtimeMs === undefined) task.watchMtimeMs = null;
    if (task.watchMissing === undefined) task.watchMissing = false;
    if (typeof task.runCount !== 'number') task.runCount = 0;
    if (task.type === 'watch') {
      task.nextRun = null;
      const g = task.watchGrant;
      if (g && !(typeof g.grantId === 'string' && g.grantId.length > 0 &&
        ['path','displayName','parentPath','parentIdentity','fingerprint','modifiedAt','observedAt'].every(k => typeof (g as unknown as Record<string, unknown>)[k] === 'string') &&
        Number.isFinite(g.size) && g.size >= 0 &&
        ['watching','paused','offline','changed','error','revoked'].includes(g.state))) {
        task.watchGrant = null;
        task.enabled = false;
      }
      const follow = g?.followUp;
      if (follow && !(follow.mode === 'content-summary' && Number.isInteger(follow.botRevision) && typeof follow.conversationId === 'string' &&
        Number.isFinite(Date.parse(follow.expiresAt)) && Number.isFinite(Date.parse(follow.notBefore)) &&
        Number.isInteger(follow.maxCalls) && follow.maxCalls >= 1 && follow.maxCalls <= 3 && Number.isInteger(follow.calls) && follow.calls >= 0 && follow.calls <= follow.maxCalls &&
        Array.isArray(follow.attemptedRevisions) && follow.attemptedRevisions.length <= 3 && follow.attemptedRevisions.every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)) &&
        [follow.observedRevision,follow.deliveredRevision].every(x => x === null || typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)) &&
        (follow.pending === null || typeof follow.pending?.revision === 'string' && /^[a-f0-9]{64}$/.test(follow.pending.revision) && Number.isFinite(Date.parse(follow.pending.observedAt))) &&
        ['pending','running','delivered','failed','unknown','expired'].includes(follow.outcome))) {
        // Malformed content authority must never become implicit metadata permission.
        task.enabled = false; if (g) {g.state = 'revoked';delete g.followUp;}
      }
    }
  }
  if (data.selectedBotId !== null && !botIds.has(data.selectedBotId)) data.selectedBotId = null;
  // Channel bindings that point at deleted bots fall back to the default.
  for (const ch of [data.config.channels.telegram, data.config.channels.whatsapp] as const)
    if (ch.botId !== null && !botIds.has(ch.botId)) ch.botId = null;
  return data;
}

/** Heal-on-load for the connectivity config — unknown keys dropped, missing
 * sections restored to safe defaults (files off, channels off). */
function healPersonalConfig(raw: unknown): PersonalConfig {
  const blank = structuredClone(PERSONAL_CONFIG_BLANK);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return blank;
  const v = raw as Record<string, unknown>;
  const out: PersonalConfig = {
    web: { enabled: typeof (v.web as { enabled?: unknown } | undefined)?.enabled === 'boolean' ? (v.web as { enabled: boolean }).enabled : true },
    files: {
      enabled: (v.files as { enabled?: unknown } | undefined)?.enabled === true,
      roots: Array.isArray((v.files as { roots?: unknown } | undefined)?.roots)
        ? ((v.files as { roots: unknown[] }).roots.filter(
            (r): r is PersonalConfig['files']['roots'][number] =>
              typeof r === 'object' && r !== null &&
              typeof (r as { id?: unknown }).id === 'string' &&
              typeof (r as { path?: unknown }).path === 'string' &&
              (r as { path: string }).path.length > 0 && (r as { path: string }).path.length <= 1024 &&
              typeof (r as { label?: unknown }).label === 'string' &&
              typeof (r as { addedAt?: unknown }).addedAt === 'string',
          )).slice(0, PERSONAL_LIMITS.fileRoots)
        : [],
    },
    channels: {
      telegram: healChannel(v, 'telegram') as PersonalChannelConfig,
      whatsapp: healChannel(v, 'whatsapp') as PersonalWhatsAppConfig,
    },
  };
  return out;
}

function healChannel(v: Record<string, unknown>, id: 'telegram' | 'whatsapp'): PersonalChannelConfig | PersonalWhatsAppConfig {
  const raw = ((v.channels as Record<string, unknown> | undefined)?.[id]) as Record<string, unknown> | undefined;
  const pairedRaw = raw?.paired as { id?: unknown; label?: unknown; pairedAt?: unknown } | null | undefined;
  const codeRaw = raw?.pairingCode as { code?: unknown; expiresAt?: unknown } | null | undefined;
  const linkRaw = raw?.link as Record<string, unknown> | null | undefined;
  const linkIdentity = linkRaw?.identity as { telegramUserId?: unknown; name?: unknown; username?: unknown } | null | undefined;
  const linkStatus = linkRaw?.status;
  const pendingRaw = raw?.pendingPair as { candidateId?: unknown; label?: unknown; offeredAt?: unknown } | null | undefined;
  const sharedRaw = raw?.shared as { bindingId?: unknown; telegramUserId?: unknown; telegramName?: unknown; telegramUsername?: unknown; botUsername?: unknown; generation?: unknown; linkedAt?: unknown } | null | undefined;
  const plinkRaw = raw?.pairingLink as { payload?: unknown; expiresAt?: unknown } | null | undefined;
  const strOrNull = (x: unknown, max: number): string | null =>
    typeof x === 'string' && x.length > 0 && x.length <= max ? x : null;
  const base: PersonalChannelConfig = {
    local: healLocalTelegram(raw?.local),
    enabled: raw?.enabled === true,
    paired:
      pairedRaw !== null && typeof pairedRaw === 'object' &&
      typeof pairedRaw.id === 'string' && typeof pairedRaw.label === 'string' && typeof pairedRaw.pairedAt === 'string'
        ? { id: pairedRaw.id.slice(0, 128), label: pairedRaw.label.slice(0, PERSONAL_LIMITS.channelLabel), pairedAt: pairedRaw.pairedAt }
        : null,
    botId: typeof raw?.botId === 'string' ? raw.botId : null,
    pairingCode:
      codeRaw !== null && typeof codeRaw === 'object' && typeof codeRaw.code === 'string' && typeof codeRaw.expiresAt === 'string'
        ? { code: codeRaw.code, expiresAt: codeRaw.expiresAt }
        : null,
    cursor: typeof raw?.cursor === 'string' ? raw.cursor.slice(0, 256) : null,
    lastError: typeof raw?.lastError === 'string' ? raw.lastError.slice(0, 500) : null,
    transport: raw?.transport === 'direct' || raw?.transport === 'shared' ? raw.transport : undefined,
    link:
      linkRaw !== null && typeof linkRaw === 'object' &&
      typeof linkRaw.txId === 'string' && linkRaw.txId.length <= 96 &&
      (linkStatus === 'waiting' || linkStatus === 'confirm' || linkStatus === 'start-chat' || linkStatus === 'failed') &&
      typeof linkRaw.expiresAt === 'string'
        ? {
            txId: linkRaw.txId,
            status: linkStatus,
            expiresAt: linkRaw.expiresAt,
            identity:
              linkIdentity !== null && typeof linkIdentity === 'object' && typeof linkIdentity.telegramUserId === 'string'
                ? {
                    telegramUserId: linkIdentity.telegramUserId.slice(0, 32),
                    name: strOrNull(linkIdentity.name, 120),
                    username: strOrNull(linkIdentity.username, 64),
                  }
                : null,
            chatUrl: strOrNull(linkRaw.chatUrl, 256),
            failReason: strOrNull(linkRaw.failReason, 200),
          }
        : null,
    pendingPair:
      pendingRaw !== null && typeof pendingRaw === 'object' &&
      typeof pendingRaw.candidateId === 'string' && pendingRaw.candidateId.length <= 160 &&
      typeof pendingRaw.offeredAt === 'string'
        ? { candidateId: pendingRaw.candidateId, label: strOrNull(pendingRaw.label, PERSONAL_LIMITS.channelLabel) ?? 'Telegram user', offeredAt: pendingRaw.offeredAt }
        : null,
    shared:
      sharedRaw !== null && typeof sharedRaw === 'object' &&
      typeof sharedRaw.bindingId === 'string' && sharedRaw.bindingId.length <= 96 &&
      typeof sharedRaw.telegramUserId === 'string' && sharedRaw.telegramUserId.length <= 32 &&
      typeof sharedRaw.generation === 'number'
        ? {
            bindingId: sharedRaw.bindingId,
            telegramUserId: sharedRaw.telegramUserId,
            telegramName: strOrNull(sharedRaw.telegramName, 120),
            telegramUsername: strOrNull(sharedRaw.telegramUsername, 64),
            botUsername: strOrNull(sharedRaw.botUsername, 64),
            generation: sharedRaw.generation,
            linkedAt: strOrNull(sharedRaw.linkedAt, 40) ?? new Date(0).toISOString(),
          }
        : null,
    pairingLink:
      plinkRaw !== null && typeof plinkRaw === 'object' &&
      typeof plinkRaw.payload === 'string' && plinkRaw.payload.length <= 80 &&
      typeof plinkRaw.expiresAt === 'string'
        ? { payload: plinkRaw.payload, expiresAt: plinkRaw.expiresAt }
        : null,
  };
  if (id === 'whatsapp') {
    const w = base as PersonalWhatsAppConfig;
    w.phoneNumberId = typeof raw?.phoneNumberId === 'string' ? raw.phoneNumberId.slice(0, 64) : null;
    w.webhookPath = typeof raw?.webhookPath === 'string' ? raw.webhookPath.slice(0, 256) : null;
    return w;
  }
  return base;
}

function healLocalTelegram(value: unknown): PersonalChannelConfig['local'] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.botId !== 'string' || !/^[1-9]\d{0,15}$/.test(v.botId) ||
      typeof v.botUsername !== 'string' || !/^[A-Za-z0-9_]{5,32}$/.test(v.botUsername) ||
      typeof v.credentialKey !== 'string' || !/^tg[a-p]{20}$/.test(v.credentialKey) ||
      typeof v.generation !== 'string' || !/^[a-f0-9]{32}$/.test(v.generation) ||
      typeof v.pairedAfter !== 'number' || !Number.isSafeInteger(v.pairedAfter) ||
      (v.requiredOwnerId !== null && (typeof v.requiredOwnerId !== 'string' || !/^[1-9]\d{0,15}$/.test(v.requiredOwnerId))) ||
      (v.pairExpiresAt !== null && (typeof v.pairExpiresAt !== 'string' || !Number.isFinite(Date.parse(v.pairExpiresAt)))) ||
      v.seen === null || typeof v.seen !== 'object' || Array.isArray(v.seen)) return null;
  const rows = Object.entries(v.seen);
  if (rows.length > 10000 || rows.some(([k, at]) => !/^\d{1,16}$/.test(k) || typeof at !== 'string' || !Number.isFinite(Date.parse(at)))) return null;
  return { botId: v.botId, botUsername: v.botUsername, credentialKey: v.credentialKey,
    generation: v.generation, requiredOwnerId: v.requiredOwnerId as string | null,
    pairedAfter: v.pairedAfter, pairExpiresAt: v.pairExpiresAt as string | null,
    seen: Object.fromEntries(rows) as Record<string, string> };
}
