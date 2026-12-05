// Shared-mode Telegram channel (MODE P): instead of owning a bot token and
// polling api.telegram.org, this adapter polls the owner-operated Mux relay
// for queued deliveries on THIS device's binding, feeds each through the
// same store.beginTurn + runtime.run boundary, and sends results back via
// the relay. The pending queue is append-only until acked, so:
//   - poll → beginTurn (durable) → ack: a crash between intake and ack just
//     redelivers on the next poll; requestId dedupe prevents double runs.
//   - 'busy' keeps the delivery pending and tells the sender honestly.
//   - sendOutcome 'uncertain' is persisted — the user sees it and can retry.

import type { PersonalChannelConfig } from '../../../personal/contracts.js';
import type { PersonalStore } from '../store.js';
import type { PersonalAgentRuntime } from '../runtime.js';
import type { DeviceProof } from './relay-client.js';
import { RelayClient } from './relay-client.js';

const POLL_MS = 2_800;
const MAX_MSG = 4096;
// Owner-typed stop: explicit commands only — "stop this task", "cancel the
// research", "وقف المهمة", "خلاص وقف". Quoted content, questions like
// "كيف أوقف مهمة؟" and non-command objects ("stop the presses") never match —
// the object slot accepts only work nouns.
const TELEGRAM_STOP_RE =
  /^(?:(?:\/stop(?:@\w+)?|stop|cancel)(?:\s+(?:this|the|my|that|current)\s+(?:task|work|research|search|run|job|thing))?|توقف|أوقف|اوقف|إيقاف|وقف|خلاص\s+وقف|بس\s+وقف)(?:\s+(?:المهمة|البحث|العمل|التجربة|هذا|دي))?\s*[!.؟?]*$/iu;
// Owner decision replies for a pending approval — explicit words only.
const TELEGRAM_DECIDE_RE = /^(?:\/(approve|deny)(?:@\w+)?|approve|deny|ok|yes|no|وافق|ارفض|نعم|لا)\s*[!.؟?]*$/iu;

export interface TelegramRelayDeps {
  readonly store: PersonalStore;
  readonly runtime: PersonalAgentRuntime;
  readonly cfg: () => PersonalChannelConfig;
  readonly saveCfg: (fn: (cfg: PersonalChannelConfig) => void) => Promise<unknown>;
  readonly setError: (msg: string | null) => Promise<unknown>;
  readonly relayUrl: () => string | null;
  readonly deviceProof: () => Promise<DeviceProof>;
  readonly fetchImpl?: typeof fetch;
  readonly onTurnSettled?: (botId: string) => void;
  /** Poll interval override (tests). */
  readonly pollIntervalMs?: number;
}

interface RelayDelivery {
  deliveryId: string;
  updateId: number;
  messageId: number;
  chatId: string;
  senderId: string;
  text: string;
  at: string;
}

export class TelegramRelayChannel {
  private running = false;
  private updateLoops = 0;
  private updateDeliveries = 0;
  hasUpdateWork(): boolean { return this.running || this.updateLoops > 0 || this.updateDeliveries > 0; }
  private runGeneration = 0;
  private client: RelayClient | null = null;
  private device: DeviceProof | null = null;
  private readonly busyNotified = new Set<string>();

  constructor(private readonly deps: TelegramRelayDeps) {}

  private binding(): { bindingId: string; telegramUserId: string; generation: number } | null {
    const s = this.deps.cfg().shared;
    if (s === null || s === undefined || s.bindingId === '') return null;
    return { bindingId: s.bindingId, telegramUserId: s.telegramUserId, generation: s.generation };
  }

  private async getClient(): Promise<RelayClient | null> {
    const base = this.deps.relayUrl();
    if (base === null) return null;
    if (this.client === null || this.device === null) {
      this.device = await this.deps.deviceProof();
      this.client = new RelayClient(base, this.device, this.deps.fetchImpl);
      await this.client.ensureRegistered();
    }
    return this.client;
  }

  /** Relink/revoke invalidates the cached client binding pair. */
  invalidate(): void {
    this.client = null;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const generation = ++this.runGeneration;
    this.updateLoops++;
    void this.loop(generation).catch(() => undefined).finally(() => { this.updateLoops--; });
  }

  async stop(): Promise<void> {
    this.running = false;
    this.runGeneration++;
  }

  isRunning(): boolean {
    return this.running;
  }

  /** Pending-poll loop — survives the window being hidden; bounded backoff. */
  private current(generation: number, bindingId: string, bindingGeneration: number): boolean {
    const cfg = this.deps.cfg();
    const b = this.binding();
    return this.running && generation === this.runGeneration && cfg.enabled && cfg.transport === 'shared' && b?.bindingId === bindingId && b.generation === bindingGeneration;
  }

  private async loop(generation: number): Promise<void> {
    let backoff = this.deps.pollIntervalMs ?? POLL_MS;
    poll: while (this.running && generation === this.runGeneration) {
      const cfg = this.deps.cfg();
      const b = this.binding();
      if (!cfg.enabled || b === null || cfg.transport !== 'shared') {
        this.running = false;
        return;
      }
      try {
        const client = await this.getClient();
        if (!this.current(generation, b.bindingId, b.generation)) continue;
        if (client === null) {
          await this.deps.setError('relay-not-configured').catch(() => undefined);
          if (generation === this.runGeneration) this.running = false;
          return;
        }
        const st = await client.post<{ state: string }>(`/v1/bindings/${encodeURIComponent(b.bindingId)}/state`, {});
        if (!this.current(generation, b.bindingId, b.generation)) continue;
        if (st.state !== 'active') {
          await this.deps.setError(`binding-${st.state}`).catch(() => undefined);
          if (st.state === 'revoked') {
            // server-side revocation — clear the stale local binding honestly
            let revokedCurrent = false;
            await this.deps.saveCfg((c) => {
              if (!this.current(generation, b.bindingId, b.generation)) return;
              c.shared = null;
              c.paired = null;
              c.enabled = false;
              revokedCurrent = true;
            }).catch(() => undefined);
            if (revokedCurrent && generation === this.runGeneration && !this.deps.cfg().enabled && this.binding() === null) {
              this.running = false;
              return;
            }
            continue;
          }
          await sleep(5_000);
          continue;
        }
        const pend = await client.post<{ deliveries: RelayDelivery[]; dropped: number }>(
          `/v1/bindings/${encodeURIComponent(b.bindingId)}/pending`,
          {},
        );
        if (!this.current(generation, b.bindingId, b.generation)) continue;
        await this.deps.setError(null).catch(() => undefined);
        backoff = this.deps.pollIntervalMs ?? POLL_MS;
        for (const d of pend.deliveries) {
          if (!this.current(generation, b.bindingId, b.generation)) continue poll;
          await this.handleDelivery(b.bindingId, client, d, generation, b.generation);
        }
      } catch (e) {
        if (!this.current(generation, b.bindingId, b.generation)) continue;
        const msg = e instanceof Error ? e.message.slice(0, 120) : 'relay-error';
        await this.deps.setError(msg).catch(() => undefined);
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 30_000);
        continue;
      }
      await sleep(backoff);
    }
  }

  /** One relay delivery → durable turn → ack → run → deliver. */
  private async handleDelivery(bindingId: string, client: RelayClient, d: RelayDelivery, generation: number, bindingGeneration: number): Promise<void> {
    const cfg = this.deps.cfg();
    const current = (): boolean => this.current(generation, bindingId, bindingGeneration) && this.deps.cfg().botId === cfg.botId;
    const b = this.binding();
    if (b === null || !current()) return;
    if (d.senderId !== b.telegramUserId) {
      await client.post(`/v1/bindings/${encodeURIComponent(bindingId)}/ack`, { ids: [d.deliveryId] }).catch(() => undefined);
      return; // wrong sender — drop it relay-side, it was never ours to hold
    }
    const botId = cfg.botId ?? (await this.deps.store.snapshot()).bots.find((x) => x.archivedAt === null && x.enabled)?.id;
    if (!current()) return;
    if (botId === undefined) {
      await this.sendOutcome(bindingId, 'No active MuxBot — create or enable one in MuxCode.', current);
      await client.post(`/v1/bindings/${encodeURIComponent(bindingId)}/ack`, { ids: [d.deliveryId] }).catch(() => undefined);
      return;
    }
    // A stop command cancels the live turn instead of queueing behind it —
    // the busy gate would otherwise make "stop" unreachable from Telegram.
    if (TELEGRAM_STOP_RE.test(d.text.trim())) {
      const wasRunning = (await this.deps.store.snapshot()).turns.some(
        (t) => t.botId === botId && (t.status === 'queued' || t.status === 'running' || t.status === 'waiting-approval' || t.status === 'stopping'),
      );
      if (!current()) return;
      await this.deps.runtime.cancel(botId).catch(() => undefined);
      await client.post(`/v1/bindings/${encodeURIComponent(bindingId)}/ack`, { ids: [d.deliveryId] }).catch(() => undefined);
      await this.sendOutcome(bindingId, wasRunning ? 'Stopped.' : 'Nothing is running.', current);
      return;
    }
    // Approval replies: resolve the live turn's pending approval through the
    // SAME runtime.decide boundary as the desktop card — never a second path.
    const decideMatch = TELEGRAM_DECIDE_RE.exec(d.text.trim());
    if (decideMatch !== null) {
      const liveId = this.deps.runtime.liveTurnId(botId);
      const liveTurn = liveId !== null ? this.deps.store.turn(liveId) : undefined;
      const pending = liveTurn?.pendingApproval;
      if (pending === null || pending === undefined) {
        await client.post(`/v1/bindings/${encodeURIComponent(bindingId)}/ack`, { ids: [d.deliveryId] }).catch(() => undefined);
        await this.sendOutcome(bindingId, 'No pending approval — nothing to decide.', current);
        return;
      }
      const word = (decideMatch[1] ?? decideMatch[0]).toLowerCase();
      const approve = /^(?:approve|ok|yes|وافق|نعم)$/.test(word);
      // Local cards are approve/deny; provider cards name their own ids —
      // resolve the reply against THIS card's actual choices.
      const wants = approve ? ['approve', 'accept', 'allow', 'yes', 'ok', 'always'] : ['deny', 'decline', 'reject', 'no'];
      const hit = pending.choices.find((c) => wants.includes(c.id.toLowerCase()) || wants.includes(c.label.toLowerCase()));
      const fallback = approve
        ? (pending.choices[0]?.id ?? 'approve')
        : (pending.choices.find((c) => /deny|decline|reject/i.test(`${c.id} ${c.label}`))?.id ?? pending.choices[pending.choices.length - 1]?.id ?? 'deny');
      const choice = hit?.id ?? fallback;
      try {
        await this.deps.runtime.decide(botId, pending.approvalId, choice);
        await this.sendOutcome(bindingId, approve ? 'Approved — continuing.' : 'Denied.', current);
      } catch {
        await this.sendOutcome(bindingId, 'That approval is no longer active.', current);
      }
      await client.post(`/v1/bindings/${encodeURIComponent(bindingId)}/ack`, { ids: [d.deliveryId] }).catch(() => undefined);
      return;
    }
    const channel = {
      channel: 'telegram' as const,
      externalMessageId: String(d.messageId),
      senderLabel: 'Telegram',
      replyTarget: b.bindingId,
    };
    let begun;
    try {
      begun = await this.deps.store.beginTurn({
        botId,
        text: d.text,
        clientRequestId: `tgr-${d.deliveryId}`,
        source: 'chat',
        stillCurrent: current,
        channel,
      });
    } catch {
      if (!current()) return;
      // Busy gate — one live turn per bot. Tell the sender ONCE, keep the
      // delivery pending so it retries on the next poll (bounded by the
      // relay's own pending TTL) rather than silently dropping.
      if (!this.busyNotified.has(d.deliveryId)) {
        this.busyNotified.add(d.deliveryId);
        if (this.busyNotified.size > 200) this.busyNotified.clear();
        await this.sendOutcome(bindingId, 'MuxBot is busy — I will pick this up shortly.', current);
      }
      return; // not acked → stays pending
    }
    // Durable intake happened — now ack. A crash before this ack simply
    // redelivers; beginTurn dedupe makes the retry a no-op.
    await client
      .post(`/v1/bindings/${encodeURIComponent(bindingId)}/ack`, { ids: [d.deliveryId] })
      .catch(() => undefined);
    if (begun.duplicate) return;
    if (!current()) {
      await this.deps.store.patchTurn(begun.turn.id, (t) => {
        if (t.status === 'queued') {
          t.status = 'cancelled';
          t.finishedAt = new Date().toISOString();
          t.error = { code: 'cancelled', message: 'Telegram connection changed before dispatch.' };
        }
      });
      return;
    }
    this.busyNotified.delete(d.deliveryId);
    const turn = begun.turn;
    const typing = setInterval(() => {
      if (!current()) return;
      void client.post(`/v1/bindings/${encodeURIComponent(bindingId)}/typing`, {}).catch(() => undefined);
    }, 4500);
    (typing as { unref?: () => void }).unref?.();
    // Watch for approval gates: push a prompt the owner can answer with a
    // plain "approve"/"deny" reply (handled above, same runtime.decide).
    const approvalPrompted = new Set<string>();
    const watcher = setInterval(() => {
      void this.deps.store
        .snapshot()
        .then((data) => {
          if (!current()) return;
          const t = data.turns.find((x) => x.id === turn.id);
          const ap = t?.pendingApproval;
          if (t?.status === 'waiting-approval' && ap && !approvalPrompted.has(ap.approvalId)) {
            approvalPrompted.add(ap.approvalId);
            void this.sendOutcome(
              bindingId,
              `MuxBot needs your approval — ${ap.title.slice(0, 300)}\nReply "approve" or "deny".`,
              current,
            );
          }
        })
        .catch(() => undefined);
    }, 1500);
    (watcher as { unref?: () => void }).unref?.();
    // Run detached: the poll loop must stay live so owner replies
    // ("approve"/"deny"/"stop") keep reaching the runtime while this turn
    // is working or waiting on a decision.
    this.updateDeliveries++;
    void this.deps.runtime
      .run(turn.id)
      .catch(() => undefined)
      .finally(async () => {
        clearInterval(typing);
        clearInterval(watcher);
        this.deps.onTurnSettled?.(botId);
        if (current()) await this.deliverResult(botId, turn.id, bindingId, current).catch(() => undefined);
      }).finally(() => { this.updateDeliveries--; });
  }

  /** Deliver the settled result through the relay — honest outcomes only. */
  private async deliverResult(botId: string, turnId: string, bindingId: string, current: () => boolean): Promise<void> {
    const data = await this.deps.store.snapshot();
    if (!current()) return;
    const turn = data.turns.find((t) => t.id === turnId);
    const conv = data.conversations.find((c) => c.botId === botId);
    const assistant = conv?.messages.find((x) => x.turnId === turnId && x.role === 'assistant');
    if (turn?.localOnlyHistory || assistant?.localOnlyHistory) return;
    if (assistant !== undefined && assistant.text.trim().length > 0) {
      await this.deps.store.markDelivery(botId, assistant.id, { channel: 'telegram', target: bindingId, state: 'pending' });
      for (const chunk of chunkText(assistant.text, MAX_MSG)) {
        const r = await this.sendOutcome(bindingId, chunk, current);
        await this.deps.store
          .markDelivery(botId, assistant.id, {
            channel: 'telegram',
            target: bindingId,
            state: r.state,
            externalId: r.messageId !== undefined ? String(r.messageId) : undefined,
            at: new Date().toISOString(),
          })
          .catch(() => undefined);
        if (r.state !== 'sent') return;
      }
      return;
    }
    const userMsg = conv?.messages.find((x) => x.id === turn?.userMessageId);
    const reaction = userMsg?.reactions?.find((r) => r.actor === 'muxbot');
    if (reaction !== undefined) {
      const client = await this.getClient();
      if (client !== null && current()) {
        const num = Number(userMsg?.channel?.externalMessageId);
        if (Number.isFinite(num))
          await client.post(`/v1/bindings/${encodeURIComponent(bindingId)}/react`, {
            messageId: num,
            emoji: TELEGRAM_REACTION[reaction.emoji] ?? '👍',
          }).catch(() => undefined);
      }
      return;
    }
    if (turn?.status === 'failed' || turn?.status === 'cancelled') {
      await this.sendOutcome(bindingId, `MuxBot could not finish that (${turn?.error?.code ?? 'stopped'}).`, current);
    }
  }

  /** Outbound send via relay with tri-state outcome. */
  async sendOutcome(bindingId: string, text: string, current: () => boolean = () => true): Promise<{ state: 'sent' | 'uncertain' | 'failed'; messageId?: number }> {
    const binding = this.binding();
    const allowed = (): boolean => current() && binding?.bindingId === bindingId && this.binding()?.bindingId === bindingId && this.binding()?.generation === binding?.generation;
    if (!allowed()) return { state: 'failed' };
    const client = await this.getClient().catch(() => null);
    if (!allowed()) return { state: 'failed' };
    if (client === null) return { state: 'uncertain' };
    try {
      const r = await client.post<{ state: 'sent' | 'uncertain' | 'failed'; messageId?: number }>(
        `/v1/bindings/${encodeURIComponent(bindingId)}/send`,
        { text: text.slice(0, MAX_MSG) },
      );
      return r;
    } catch {
      return { state: 'uncertain' }; // transport failure — may have landed
    }
  }

  /** Bounded test message to the bound chat. */
  async sendTest(): Promise<boolean> {
    const b = this.binding();
    if (b === null) return false;
    const r = await this.sendOutcome(b.bindingId, `MuxCode · Personal MuxBot test — ${new Date().toISOString()}`);
    return r.state === 'sent';
  }

  /** Customer-side disconnect: revoke this device's binding at the relay. */
  async revoke(): Promise<void> {
    await this.stop();
    const b = this.binding();
    const client = await this.getClient().catch(() => null);
    if (b !== null && client !== null)
      await client.post(`/v1/bindings/${encodeURIComponent(b.bindingId)}/revoke`, {}).catch(() => undefined);
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => {
    const t = setTimeout(r, ms);
    (t as { unref?: () => void }).unref?.();
  });

/** Personal emoji → Telegram-supported reaction emoji (mirror of the direct
 * adapter's map — relay forwards the Telegram-legal emoji). */
const TELEGRAM_REACTION: Record<string, string> = {
  '👍': '👍',
  '❤️': '❤',
  '😂': '🤣',
  '😮': '😱',
  '👎': '👎',
  '✅': '👌',
};

function chunkText(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length && out.length < 3; i += size) out.push(text.slice(i, i + size));
  return out;
}
