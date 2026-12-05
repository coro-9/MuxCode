// Direct-local transport. Credentials stay in Windows main and only reach
// Telegram's official HTTPS API. Every operation captures a credential lease.
import type { PersonalChannelConfig } from '../../../personal/contracts.js';
import type { PersonalStore } from '../store.js';
import type { PersonalAgentRuntime } from '../runtime.js';

const API = 'https://api.telegram.org';
const POLL_TIMEOUT = 25;
const MAX_MSG = 4096;
const SEEN_TTL = 48 * 60 * 60_000;
const SEEN_MAX = 10_000;
const consumers = new Map<string, object>();

export interface TelegramUpdate {
  update_id?: number;
  message?: {
    message_id?: number;
    date?: number;
    text?: string;
    from?: { id?: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
    chat?: { id?: number; type?: string };
  };
}

export interface TelegramChannelDeps {
  readonly store: PersonalStore;
  readonly runtime: PersonalAgentRuntime;
  /** Resolve the immutable vault key selected by the current config. */
  readonly token: () => Promise<string | null>;
  readonly cfg: () => PersonalChannelConfig;
  /** Must reject and roll back the mutation if persistence fails. */
  readonly saveCfg: (fn: (cfg: PersonalChannelConfig) => void) => Promise<unknown>;
  readonly setError: (msg: string | null) => Promise<unknown>;
  readonly fetchImpl?: typeof fetch;
  readonly onTurnSettled?: (botId: string) => void;
  readonly pollIntervalMs?: number;
  readonly onStateChanged?: () => void;
}

interface Session {
  epoch: number;
  generation: string;
  providerBotId: string;
  credentialKey: string;
  token: string;
}
interface Lease { session: Session; botId: string | null; peerId: string | null }
interface OwnedTurn { lease: Lease; botId: string; cancelled: boolean; cleanup?: () => void }
interface TgCall {
  ok?: boolean;
  result?: unknown;
  error_code?: number;
  parameters?: { retry_after?: number };
}
class TelegramFailure extends Error {
  constructor(readonly code: string, readonly retryMs = 4000) { super(code); }
}
function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function tokenValid(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 1024 && /^\d+:[A-Za-z0-9_-]+$/.test(value);
}
function usernameValid(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_]{5,32}$/.test(value);
}

export class TelegramChannel {
  private running = false;
  private healthy = false;
  private epoch = 0;
  private loop: Promise<void> | null = null;
  private session: Session | null = null;
  private readonly requests = new Set<AbortController>();
  private readonly waits = new Set<() => void>();
  private readonly owned = new Map<string, OwnedTurn>();
  private rate: { key: string; hits: number[]; notifiedAt: number } | null = null;
  botUsername: string | null = null;

  constructor(private readonly deps: TelegramChannelDeps) {}

  private sessionCurrent(s: Session): boolean {
    const c = this.deps.cfg();
    return this.running && this.epoch === s.epoch && c.enabled && c.transport === 'direct' &&
      c.local?.generation === s.generation && c.local.botId === s.providerBotId &&
      c.local.credentialKey === s.credentialKey && consumers.get(s.providerBotId) === s;
  }
  private lease(s: Session): Lease {
    const c = this.deps.cfg();
    return { session: s, botId: c.botId, peerId: c.paired?.id ?? null };
  }
  private current(l: Lease): boolean {
    const c = this.deps.cfg();
    return this.sessionCurrent(l.session) && c.botId === l.botId && (c.paired?.id ?? null) === l.peerId;
  }

  /** The explicit abort race drains even a fixture fetch ignoring AbortSignal. */
  private async api<T>(token: string, method: string, body: Record<string, unknown> | null,
    current: () => boolean = () => true, timeoutMs = 15_000): Promise<T> {
    if (!tokenValid(token)) throw new TelegramFailure('telegram-invalid-token');
    if (!current()) throw new TelegramFailure('telegram-state-changed');
    const controller = new AbortController();
    this.requests.add(controller);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    let abort!: () => void;
    const aborted = new Promise<never>((_, reject) => {
      abort = () => reject(new TelegramFailure(timedOut ? 'telegram-timeout' : 'telegram-cancelled'));
      controller.signal.addEventListener('abort', abort, { once: true });
    });
    try {
      const work = async (): Promise<T> => {
        const response = await (this.deps.fetchImpl ?? fetch)(`${API}/bot${token}/${method}`, {
          method: body === null ? 'GET' : 'POST',
          headers: body === null ? {} : { 'Content-Type': 'application/json' },
          body: body === null ? undefined : JSON.stringify(body),
          credentials: 'omit', redirect: 'error', signal: controller.signal,
        });
        if (!current() || controller.signal.aborted) throw new TelegramFailure('telegram-state-changed');
        const json = await response.json().catch(() => null) as TgCall | null;
        if (!current() || controller.signal.aborted) throw new TelegramFailure('telegram-state-changed');
        if (!response.ok || json?.ok !== true) {
          const status = json?.error_code ?? response.status;
          if (status === 401) throw new TelegramFailure('credential-revoked');
          if (status === 409) throw new TelegramFailure('polling-conflict');
          if (status === 429) {
            const seconds = json?.parameters?.retry_after;
            throw new TelegramFailure('telegram-rate-limited', typeof seconds === 'number' && Number.isFinite(seconds)
              ? Math.max(1000, Math.min(60_000, seconds * 1000)) : 4000);
          }
          throw new TelegramFailure(status >= 500 ? 'telegram-unavailable' : 'telegram-request-failed');
        }
        return json.result as T;
      };
      return await Promise.race([work(), aborted]);
    } catch (error) {
      // No fetch URL, token, or remote description may reach diagnostics.
      throw error instanceof TelegramFailure ? error : new TelegramFailure('telegram-unavailable');
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', abort);
      this.requests.delete(controller);
    }
  }

  private async identify(token: string, current: () => boolean = () => true): Promise<{ id: string; username: string }> {
    const me = await this.api<{ id?: unknown; is_bot?: unknown; username?: unknown }>(token, 'getMe', null, current);
    if (!positiveId(me?.id) || me.is_bot !== true || !usernameValid(me.username))
      throw new TelegramFailure('telegram-invalid-bot');
    const hook = await this.api<{ url?: unknown }>(token, 'getWebhookInfo', null, current);
    if (typeof hook?.url !== 'string') throw new TelegramFailure('telegram-invalid-response');
    if (hook.url !== '') throw new TelegramFailure('webhook-existing');
    return { id: String(me.id), username: me.username };
  }

  /** Explicit candidate validation never changes the attached bot's label. */
  async verify(token?: string): Promise<{ id: string; username: string }> {
    const credential = token ?? await this.deps.token();
    if (!tokenValid(credential)) throw new TelegramFailure('telegram-invalid-token');
    const me = await this.identify(credential);
    if (token === undefined) this.botUsername = me.username;
    return me;
  }

  start(): void {
    if (this.running || this.loop !== null) return;
    const c = this.deps.cfg();
    if (!c.enabled || c.transport !== 'direct' || !c.local) return;
    const s: Session = { epoch: ++this.epoch, generation: c.local.generation, providerBotId: c.local.botId,
      credentialKey: c.local.credentialKey, token: '' };
    this.running = true;
    this.session = s;
    const work = this.pollLoop(s).catch(() => undefined).finally(() => {
      this.cancelOwned(s);
      if (consumers.get(s.providerBotId) === s) consumers.delete(s.providerBotId);
      if (this.session === s) { this.running = false; this.session = null; }
      if (this.loop === work) this.loop = null;
    });
    this.loop = work;
  }

  private cancelOwned(session?: Session): void {
    for (const [turnId, owned] of this.owned) {
      if (session && owned.lease.session !== session) continue;
      owned.cancelled = true;
      owned.cleanup?.();
      // Exact turn only; never stop an unrelated newer desktop turn.
      void this.deps.runtime.cancel(owned.botId, turnId).catch(() => undefined);
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    this.healthy = false;
    this.epoch++;
    for (const controller of this.requests) controller.abort();
    for (const wake of this.waits) wake();
    this.cancelOwned();
    await this.loop;
  }
  hasUpdateWork(): boolean { return this.running || this.loop !== null || this.requests.size > 0 || this.owned.size > 0; }
  isRunning(): boolean { return this.running; }
  isConnected(): boolean { return this.running && this.healthy; }

  private async pause(ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); this.waits.delete(done); resolve(); };
      const timer = setTimeout(done, ms);
      this.waits.add(done);
    });
  }

  private async setState(s: Session, error: string | null, disable = false): Promise<void> {
    await this.deps.saveCfg(c => {
      if (this.epoch !== s.epoch || c.local?.generation !== s.generation ||
        c.local.botId !== s.providerBotId || c.local.credentialKey !== s.credentialKey) return;
      c.lastError = error;
      if (disable) c.enabled = false;
    });
  }

  private async pollLoop(s: Session): Promise<void> {
    if (consumers.has(s.providerBotId)) {
      await this.setState(s, 'polling-conflict', true).catch(() => undefined);
      return;
    }
    consumers.set(s.providerBotId, s);
    try {
      const token = await this.deps.token();
      if (!this.sessionCurrent(s)) return;
      if (!tokenValid(token)) throw new TelegramFailure('telegram-invalid-token');
      s.token = token; // Once per generation; never re-read for old work.
    } catch {
      if (this.sessionCurrent(s)) await this.setState(s, 'telegram-invalid-token', true).catch(() => undefined);
      return;
    }
    let verified = false;
    while (this.sessionCurrent(s)) {
      try {
        if (!verified) {
          const me = await this.identify(s.token, () => this.sessionCurrent(s));
          if (!this.sessionCurrent(s)) return;
          if (me.id !== s.providerBotId) throw new TelegramFailure('telegram-bot-mismatch');
          this.botUsername = me.username;
          verified = true;
        }
        const l = this.lease(s);
        for (const [id, owned] of this.owned) {
          if (owned.lease.session !== s || this.current(owned.lease) || owned.cancelled) continue;
          owned.cancelled = true;
          owned.cleanup?.();
          void this.deps.runtime.cancel(owned.botId, id).catch(() => undefined);
        }
        let c = this.deps.cfg();
        if (l.peerId === null) {
          // Token installation precedes the explicit pairing-link action.
          if (c.local?.pairExpiresAt === null) {
            await this.pause(Math.max(1, this.deps.pollIntervalMs ?? 1000));
            continue;
          }
          const expires = Date.parse(c.local?.pairExpiresAt ?? '');
          if (!Number.isFinite(expires) || expires <= Date.now()) throw new TelegramFailure('telegram-pairing-expired');
        }
        await this.resetIdleCursor(l);
        if (!this.current(l)) continue;
        c = this.deps.cfg();
        const cursor = c.cursor === null ? null : Number(c.cursor);
        if (cursor !== null && (!Number.isSafeInteger(cursor) || cursor < 0))
          throw new TelegramFailure('telegram-invalid-cursor');
        const result = await this.api<unknown>(s.token, 'getUpdates', {
          timeout: POLL_TIMEOUT, limit: 20, allowed_updates: ['message'],
          ...(cursor === null ? {} : { offset: cursor }),
        }, () => this.current(l), (POLL_TIMEOUT + 10) * 1000);
        if (!this.current(l)) continue;
        if (!Array.isArray(result) || result.length > 100) throw new TelegramFailure('telegram-invalid-response');
        const updates = result as TelegramUpdate[];
        if (updates.some(u => !u || !Number.isSafeInteger(u.update_id) || u.update_id! < 0 || u.update_id! >= Number.MAX_SAFE_INTEGER))
          throw new TelegramFailure('telegram-invalid-response');
        updates.sort((a, b) => a.update_id! - b.update_id!);
        if (!this.healthy) { this.healthy = true; this.deps.onStateChanged?.(); }
        if (this.deps.cfg().lastError !== null) {
          await this.setState(s, null);
          if (!this.current(l)) continue;
        }
        for (const update of updates) {
          if (!this.current(l)) break;
          await this.handleUpdate(l, update);
        }
        if (this.sessionCurrent(s)) await this.pause(Math.max(1, this.deps.pollIntervalMs ?? 1000));
      } catch (error) {
        this.healthy = false;
        if (!this.sessionCurrent(s)) break;
        const failure = error instanceof TelegramFailure ? error : new TelegramFailure('telegram-persistence');
        if (failure.code === 'telegram-state-changed' || failure.code === 'telegram-cancelled') continue;
        const fatal = ['credential-revoked', 'polling-conflict', 'webhook-existing', 'telegram-invalid-token',
          'telegram-invalid-bot', 'telegram-bot-mismatch', 'telegram-pairing-expired', 'telegram-invalid-cursor',
          'telegram-persistence', 'telegram-replay-capacity'].includes(failure.code);
        await this.setState(s, failure.code, fatal).catch(() => undefined);
        if (fatal) break;
        if (this.sessionCurrent(s)) await this.pause(failure.retryMs);
      }
    }
  }

  /** Telegram may randomize update IDs after a week without updates. Only an
   * observed durable last receipt older than that permits forgetting offset;
   * never use negative offsets, deleteWebhook, or drop pending updates. */
  private async resetIdleCursor(l: Lease): Promise<void> {
    const c = this.deps.cfg();
    if (c.cursor === null || !c.local) return;
    const times = Object.values(c.local.seen).map(at => Date.parse(at)).filter(Number.isFinite);
    if (times.length === 0 || Math.max(...times) >= Date.now() - 7 * 86400_000) return;
    const cursor = c.cursor;
    await this.deps.saveCfg(next => {
      if (!this.current(l) || next.local?.generation !== l.session.generation)
        throw new TelegramFailure('telegram-state-changed');
      if (next.cursor !== cursor) return;
      for (const [id, at] of Object.entries(next.local.seen)) {
        if (Number.isFinite(Date.parse(at)) && Date.parse(at) < Date.now() - SEEN_TTL) delete next.local.seen[id];
      }
      next.cursor = null;
    });
  }

  /** Receipt+cursor commit after durable intake, or before a control action. */
  private async receipt(l: Lease, updateId: number, mutate?: (c: PersonalChannelConfig) => void): Promise<boolean> {
    let fresh = false;
    await this.deps.saveCfg(c => {
      if (!this.current(l) || c.local?.generation !== l.session.generation) throw new TelegramFailure('telegram-state-changed');
      const local = c.local;
      const now = Date.now();
      for (const [id, at] of Object.entries(local.seen)) {
        if (Number.isFinite(Date.parse(at)) && Date.parse(at) < now - SEEN_TTL) delete local.seen[id];
      }
      const key = String(updateId);
      fresh = !Object.hasOwn(local.seen, key);
      if (fresh) {
        if (Object.keys(local.seen).length >= SEEN_MAX) throw new TelegramFailure('telegram-replay-capacity');
        mutate?.(c);
        local.seen[key] = new Date(now).toISOString();
      }
      c.cursor = String(Math.max(Number(c.cursor ?? '0'), updateId + 1));
    });
    if (!this.current(l)) throw new TelegramFailure('telegram-state-changed');
    return fresh;
  }

  private async handleUpdate(l: Lease, update: TelegramUpdate): Promise<void> {
    const updateId = update.update_id!;
    if (Object.hasOwn(this.deps.cfg().local!.seen, String(updateId))) { await this.receipt(l, updateId); return; }
    const m = update.message;
    const now = Math.floor(Date.now() / 1000);
    if (!m || !positiveId(m.message_id) || !positiveId(m.chat?.id) || !positiveId(m.from?.id) ||
      m.chat.type !== 'private' || m.chat.id !== m.from.id || m.from.is_bot === true ||
      !positiveId(m.date) || m.date < now - 86400 || m.date > now + 60) {
      await this.receipt(l, updateId); return;
    }
    const chatId = String(m.chat.id);
    const peerId = `${chatId}:${m.from.id}`;
    const label = `${usernameValid(m.from.username) ? `@${m.from.username}` : 'Telegram user'} (${m.from.id})`;
    const text = typeof m.text === 'string' ? m.text.trim() : null;
    if (l.peerId !== peerId) {
      const link = this.deps.cfg().pairingLink;
      const match = text === null ? null : /^\/start(?:@([A-Za-z0-9_]+))?\s+([A-Za-z0-9_-]{1,64})$/.exec(text);
      const local = this.deps.cfg().local!;
      const accepts = l.peerId === null && match && link && match[2] === link.payload &&
        (!match[1] || match[1].toLowerCase() === local.botUsername.toLowerCase()) &&
        Date.parse(link.expiresAt) > Date.now() && local.pairExpiresAt !== null &&
        Date.parse(local.pairExpiresAt) > Date.now() &&
        (local.requiredOwnerId === null || local.requiredOwnerId === String(m.from.id));
      const fresh = await this.receipt(l, updateId, accepts ? c => {
        if (c.pairingLink?.payload !== link!.payload || Date.parse(c.pairingLink.expiresAt) <= Date.now() ||
          !c.local?.pairExpiresAt || Date.parse(c.local.pairExpiresAt) <= Date.now() ||
          (c.local.requiredOwnerId !== null && c.local.requiredOwnerId !== String(m.from!.id)))
          throw new TelegramFailure('telegram-state-changed');
        c.pendingPair = { candidateId: peerId, label, offeredAt: new Date().toISOString() };
        c.pairingLink = null;
        c.pairingCode = null;
      } : undefined);
      if (fresh && accepts && this.current(l) && this.deps.cfg().pendingPair?.candidateId === peerId)
        await this.sendCaptured(l, chatId, 'Confirm this Telegram account in MuxCode to finish connecting.', true);
      return;
    }
    if (m.date <= this.deps.cfg().local!.pairedAfter) {
      if (await this.receipt(l, updateId)) await this.sendCaptured(l, chatId, 'This message predates pairing. Please send it again.');
      return;
    }
    if (text === null || text.length > MAX_MSG) {
      if (await this.receipt(l, updateId)) await this.sendCaptured(l, chatId, 'Telegram Mobile Access supports brief text messages only (up to 4096 characters).');
      return;
    }
    if (text === '') { await this.receipt(l, updateId); return; }
    if (/^\/start(?:@[A-Za-z0-9_]+)?(?:\s+\S+)?$/.test(text)) {
      if (await this.receipt(l, updateId)) await this.sendCaptured(l, chatId, 'MuxCode is connected here. Your PC must be awake and MuxCode running.');
      return;
    }
    const control = /^\/(stop|approve|deny)(?:@([A-Za-z0-9_]+))?$/i.exec(text) ?? /^(stop|approve|deny)$/i.exec(text);
    if (control) {
      if (control[2] && control[2].toLowerCase() !== this.deps.cfg().local!.botUsername.toLowerCase()) {
        await this.receipt(l, updateId); return;
      }
      await this.control(l, updateId, chatId, control[1]!.toLowerCase());
      return;
    }
    if (!l.botId) {
      if (await this.receipt(l, updateId)) await this.sendCaptured(l, chatId, 'Select an enabled Personal MuxBot in MuxCode first.');
      return;
    }
    // Owner text is bounded too. Stop/approval controls above stay available.
    const rateKey = `${l.session.providerBotId}:${peerId}`;
    if (this.rate?.key !== rateKey) this.rate = { key: rateKey, hits: [], notifiedAt: 0 };
    const rate = this.rate;
    const at = Date.now();
    rate.hits = rate.hits.filter(hit => at - hit < 60_000);
    if (rate.hits.length >= 12) {
      if (await this.receipt(l, updateId) && at - rate.notifiedAt >= 60_000) {
        rate.notifiedAt = at;
        await this.sendCaptured(l, chatId, 'Too many requests — please try again in a minute. /stop remains available.');
      }
      return;
    }
    rate.hits.push(at);
    let begun: Awaited<ReturnType<PersonalStore['beginTurn']>>;
    try {
      begun = await this.deps.store.beginTurn({ botId: l.botId, text,
        clientRequestId: `tg-local-${l.session.providerBotId}-${updateId}`, source: 'chat',
        stillCurrent: () => this.current(l), channel: { channel: 'telegram', externalMessageId: String(m.message_id),
          senderLabel: label, replyTarget: chatId } });
    } catch (error) {
      if (!this.current(l)) return;
      if (this.deps.store.persistenceState() === 'failed' || (error as { code?: string })?.code === 'persistence')
        throw new TelegramFailure('telegram-persistence');
      if (await this.receipt(l, updateId)) await this.sendCaptured(l, chatId, 'MuxBot is busy or unavailable — try again from this chat in a moment.');
      return;
    }
    if (!this.current(l)) {
      if (!begun.duplicate) await this.cancelQueued(l.botId, begun.turn.id);
      return;
    }
    try {
      if (this.deps.store.persistenceState() === 'failed') throw new TelegramFailure('telegram-persistence');
      const committed = await this.deps.store.committedSnapshot();
      if (!this.current(l)) throw new TelegramFailure('telegram-state-changed');
      if (!committed.turns.some(t => t.id === begun.turn.id && t.botId === l.botId)) throw new TelegramFailure('telegram-persistence');
      await this.receipt(l, updateId);
    } catch (error) {
      if (!begun.duplicate) await this.cancelQueued(l.botId, begun.turn.id);
      throw error;
    }
    if (!this.current(l)) {
      if (!begun.duplicate) await this.cancelQueued(l.botId, begun.turn.id);
      return;
    }
    if (begun.duplicate || this.deps.store.turn(begun.turn.id)?.status !== 'queued') return;
    const owned: OwnedTurn = { lease: l, botId: l.botId, cancelled: false };
    this.owned.set(begun.turn.id, owned);
    this.runDetached(begun.turn.id, owned, chatId);
  }

  private async cancelQueued(botId: string, turnId: string): Promise<void> {
    await this.deps.store.patchTurn(turnId, t => {
      if (t.botId !== botId || t.status !== 'queued') return;
      t.status = 'cancelled'; t.finishedAt = new Date().toISOString(); t.pendingApproval = null;
    }).catch(() => undefined);
  }

  private async control(l: Lease, updateId: number, chatId: string, command: string): Promise<void> {
    // Freeze exact turn/approval BEFORE receipt persistence; never resolve a
    // newer target after an awaited write of an older control message.
    const runtimeId = l.botId ? this.deps.runtime.liveTurnId(l.botId) : null;
    // run() has an async prelude before liveTurnId is registered. A /stop in
    // this same polling batch must also capture that exact owned queued row.
    const queuedId = command === 'stop' && runtimeId === null && l.botId !== null
      ? [...this.owned].find(([id, item]) => item.botId === l.botId && !item.cancelled &&
        item.lease.session === l.session && item.lease.peerId === l.peerId &&
        this.deps.store.turn(id)?.status === 'queued')?.[0] ?? null
      : null;
    const liveId = runtimeId ?? queuedId;
    const owned = liveId ? this.owned.get(liveId) : undefined;
    const approval = liveId ? this.deps.store.turn(liveId)?.pendingApproval : null;
    const approvalId = approval?.approvalId;
    const allowed = command === 'approve' ? ['allow', 'approve', 'accept'] : ['deny', 'reject'];
    const choice = approval?.choices.find(c => allowed.includes(c.id))?.id;
    const targetCurrent = () => this.current(l) && !!liveId && !!owned && !owned.cancelled &&
      owned.lease.session === l.session && owned.lease.peerId === l.peerId && owned.botId === l.botId &&
      (this.deps.runtime.liveTurnId(owned.botId) === liveId || (command === 'stop' &&
        this.deps.runtime.liveTurnId(owned.botId) === null && this.deps.store.turn(liveId)?.status === 'queued'));
    if (!await this.receipt(l, updateId)) return;
    if (!targetCurrent()) { await this.sendCaptured(l, chatId, 'No Telegram task is active for this connection.'); return; }
    if (command === 'stop') {
      owned!.cancelled = true;
      owned!.cleanup?.();
      void this.deps.runtime.cancel(owned!.botId, liveId!).catch(() => undefined);
      await this.sendCaptured(l, chatId, 'Stop requested.');
      return;
    }
    if (!approvalId || !choice || this.deps.store.turn(liveId!)?.pendingApproval?.approvalId !== approvalId) {
      await this.sendCaptured(l, chatId, 'Review this approval in MuxCode on your PC.'); return;
    }
    void this.deps.runtime.decide(owned!.botId, approvalId, choice).then(async () => {
      if (this.current(l)) await this.sendCaptured(l, chatId, command === 'approve' ? 'Approved — continuing.' : 'Denied.');
    }, async () => {
      if (this.current(l)) await this.sendCaptured(l, chatId, 'That approval is no longer active.');
    }).catch(() => undefined);
  }

  private runDetached(turnId: string, owned: OwnedTurn, chatId: string): void {
    const current = () => this.current(owned.lease) && !owned.cancelled &&
      !['cancelled', 'stopping', 'interrupted'].includes(this.deps.store.turn(turnId)?.status ?? 'interrupted');
    let prompted: string | null = null;
    const watcher = setInterval(() => {
      if (!current()) return;
      const t = this.deps.store.turn(turnId);
      const approval = t?.pendingApproval;
      if (t?.status !== 'waiting-approval' || !approval || approval.approvalId === prompted) return;
      prompted = approval.approvalId;
      const simple = approval.choices.some(c => ['allow', 'approve', 'accept'].includes(c.id)) &&
        approval.choices.some(c => ['deny', 'reject'].includes(c.id));
      void this.sendCaptured(owned.lease, chatId, `MuxBot needs your approval: ${approval.title.slice(0, 300)}\n${
        simple ? 'Reply /approve or /deny.' : 'Review the choices in MuxCode on your PC.'}`, false, current);
    }, 1000);
    (watcher as { unref?: () => void }).unref?.();
    owned.cleanup = () => clearInterval(watcher);
    void this.deps.runtime.run(turnId).catch(() => undefined).finally(async () => {
      clearInterval(watcher);
      this.deps.onTurnSettled?.(owned.botId);
      try {
        if (!current()) return;
        const data = await this.deps.store.committedSnapshot();
        if (!current()) return;
        const turn = data.turns.find(t => t.id === turnId);
        if (turn?.localOnlyHistory) return;
        if (turn?.status !== 'completed') {
          if (turn?.status === 'failed') await this.sendCaptured(owned.lease, chatId, 'MuxBot could not finish this request. Check MuxCode on your PC.', false, current);
          return;
        }
        const message = data.conversations.find(c => c.botId === owned.botId)?.messages.find(m => m.turnId === turnId && m.role === 'assistant');
        if (!message?.text.trim() || message.localOnlyHistory) return;
        await this.deps.store.markDelivery(owned.botId, message.id, { channel: 'telegram', target: chatId, state: 'pending' });
        if (!current()) return;
        const sent = await this.sendCaptured(owned.lease, chatId, brief(message.text), false, current);
        if (!current()) return;
        await this.deps.store.markDelivery(owned.botId, message.id, { channel: 'telegram', target: chatId,
          state: sent.state, externalId: sent.messageId === undefined ? undefined : String(sent.messageId), at: new Date().toISOString() });
      } catch { /* Uncertain delivery/failed commit never triggers automatic resend. */ }
      finally { this.owned.delete(turnId); }
    }).catch(() => undefined);
  }

  private async sendCaptured(l: Lease, chatId: string, text: string, pairing = false, extra: () => boolean = () => true):
    Promise<{ state: 'sent' | 'uncertain' | 'failed'; messageId?: number }> {
    const current = () => this.current(l) && extra() && (pairing
      ? this.deps.cfg().pendingPair?.candidateId === `${chatId}:${chatId}`
      : l.peerId === `${chatId}:${chatId}`);
    if (!current() || !/^\d+$/.test(chatId)) return { state: 'failed' };
    try {
      const result = await this.api<{ message_id?: number }>(l.session.token, 'sendMessage', {
        chat_id: chatId, text: brief(text), disable_web_page_preview: true,
      }, current);
      if (!positiveId(result?.message_id)) return { state: 'uncertain' };
      return { state: 'sent', messageId: result.message_id };
    } catch (error) {
      const code = error instanceof TelegramFailure ? error.code : 'telegram-unavailable';
      if (['credential-revoked', 'polling-conflict'].includes(code) && this.sessionCurrent(l.session)) {
        await this.setState(l.session, code, true).catch(() => undefined);
        this.cancelOwned(l.session);
      }
      return { state: ['credential-revoked', 'polling-conflict', 'telegram-rate-limited', 'telegram-request-failed',
        'telegram-invalid-token'].includes(code) ? 'failed' : 'uncertain' };
    }
  }

  async send(chatId: string, text: string, current: () => boolean = () => true): Promise<void> {
    const outcome = await this.sendOutcome(chatId, text, current);
    if (outcome.state !== 'sent') throw new TelegramFailure(`telegram-delivery-${outcome.state}`);
  }
  async sendOutcome(chatId: string, text: string, current: () => boolean = () => true):
    Promise<{ state: 'sent' | 'uncertain' | 'failed'; messageId?: number }> {
    const s = this.session;
    if (!s || !s.token || !current()) return { state: 'failed' };
    return this.sendCaptured(this.lease(s), chatId, text, false, current);
  }
}

function brief(text: string): string {
  const suffix = '\n[Full result is available in MuxCode on your PC.]';
  return text.length <= MAX_MSG ? text : text.slice(0, MAX_MSG - suffix.length) + suffix;
}
