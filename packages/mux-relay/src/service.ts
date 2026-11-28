/**
 * MuxRelayService — link transactions, device auth, bindings, update intake
 * and outbound delivery for the shared Telegram product path.
 *
 * Security posture:
 *  - every device call is scoped to the authenticating device; another
 *    device cannot read/confirm/ack/revoke someone else's transaction or
 *    binding (404 semantics — existence is not disclosed)
 *  - link tx state machine: waiting → confirm → start-chat → active,
 *    plus terminal denied/expired/cancelled/failed; a late callback for a
 *    superseded attempt can never resurrect a binding (tx ids are one-shot
 *    and each new beginLink creates a fresh state/nonce/payload)
 *  - OIDC callback binds state→tx, nonce→token claims, and the numeric `id`
 *    claim is cross-checked against the Bot API sender on /start
 *  - pending queue is append-only until the desktop acks after durable intake
 *  - bot token never leaves this module; webhook secret is a separate opaque
 *    token (never derived from the bot token)
 */

import {
  RELAY_LIMITS,
  ok,
  parseDeviceAuth,
  randId,
  relayError,
  sha256,
  startPayload,
  type BindingId,
  type DeliveryOutcome,
  type LinkStatusResponse,
  type PendingDelivery,
  type RelayBinding,
  type RelayDevice,
  type TxId,
} from './protocol.js';
import type { RelayStore } from './store.js';
import { OidcError, type OidcClient } from './oidc.js';
import {
  tgChatAction,
  tgGetMe,
  tgSendMessage,
  tgSetReaction,
  type TelegramApiDeps,
  type TgUpdate,
} from './telegram.js';

export interface RelayServiceDeps {
  store: RelayStore;
  oidc: OidcClient;
  telegram: TelegramApiDeps;
  /** This relay's public https base, e.g. https://relay.example.com */
  publicUrl: string;
  /** Product bot username; auto-resolved via getMe when null. */
  botUsername?: string | null;
  /** Opaque path secret for webhook mode. Distinct from the bot token. */
  webhookSecret?: string | null;
  now?: () => number;
}

export interface DispatchResult {
  status: number;
  json?: unknown;
  html?: string;
  redirect?: string;
}

const PAGE = (title: string, body: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<style>body{font:16px system-ui;background:#0b0f14;color:#e6edf3;display:grid;` +
  `place-items:center;min-height:100vh;margin:0}div{max-width:34em;padding:2em}` +
  `h1{font-size:1.3em}p{color:#8b98a5}</style><div><h1>${title}</h1><p>${body}</p></div>`;

class DenyCooldown {
  private last = new Map<string, number>();
  constructor(private now: () => number) {}
  allow(chatId: string, cooldownMs = 5 * 60_000): boolean {
    const t = this.last.get(chatId) ?? 0;
    if (this.now() - t < cooldownMs) return false;
    this.last.set(chatId, this.now());
    if (this.last.size > 10_000) this.last.clear();
    return true;
  }
}

class RateBucket {
  private stamps = new Map<string, number[]>();
  constructor(private now: () => number) {}
  hit(key: string, max: number, windowMs = 60_000): boolean {
    const t = this.now();
    let arr = (this.stamps.get(key) ?? []).filter(s => t - s < windowMs);
    if (arr.length >= max) {
      this.stamps.set(key, arr);
      return false;
    }
    arr.push(t);
    this.stamps.set(key, arr);
    return true;
  }
}

export class MuxRelayService {
  private now: () => number;
  private botUsername: string | null;
  private denyCooldown: DenyCooldown;
  private sendRate: RateBucket;
  private actionRate: RateBucket;
  private callbacks = new Set<TxId>();

  constructor(private deps: RelayServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.botUsername = deps.botUsername ?? null;
    this.denyCooldown = new DenyCooldown(this.now);
    this.sendRate = new RateBucket(this.now);
    this.actionRate = new RateBucket(this.now);
  }

  get store(): RelayStore {
    return this.deps.store;
  }

  async resolveBotUsername(): Promise<string | null> {
    if (this.botUsername) return this.botUsername;
    const me = await tgGetMe(this.deps.telegram);
    if (me.ok && me.username) this.botUsername = me.username;
    return this.botUsername;
  }

  private chatUrl(binding: { startPayloadHash: string }, payload: string): string {
    const bot = this.botUsername ?? 'bot';
    return `https://t.me/${bot}?start=${payload}`;
  }

  // ==================== link lifecycle ====================

  private beginLink(device: RelayDevice, botRef: string, label: string | null) {
    for (const tx of this.deps.store.pendingTransactionsForDevice(device.deviceId))
      this.cancelLink(device, tx.txId);
    const state = randId('st', RELAY_LIMITS.STATE_BYTES / 2);
    const nonce = randId('nc', RELAY_LIMITS.NONCE_BYTES / 2);
    const verifier = randId('pk', 32);
    const payload = startPayload();
    const txId = randId('tx');
    const tx = {
      txId,
      deviceId: device.deviceId,
      botRef: botRef.slice(0, 128),
      state,
      nonce,
      pkceVerifier: verifier,
      startPayload: payload,
      startPayloadHash: sha256(payload),
      status: 'waiting' as const,
      telegramUserId: null,
      telegramUsername: null,
      telegramName: null,
      bindingId: null,
      denyReason: null,
      failCode: null,
      createdAt: this.now(),
      expiresAt: this.now() + RELAY_LIMITS.LINK_TTL_MS,
    };
    if (!this.deps.store.putTx(tx)) return relayError('rate_limited', 'link budget exhausted');
    if (label) device.label = label;
    return ok({
      txId,
      goUrl: `${this.deps.publicUrl.replace(/\/+$/, '')}/v1/link/${txId}/go`,
      expiresAt: new Date(tx.expiresAt).toISOString(),
    });
  }

  /** Browser-facing hop: tx → 302 to official Telegram authorize URL. */
  private linkGo(txId: TxId): DispatchResult {
    const tx = this.deps.store.tx(txId);
    if (!tx) return { status: 404, html: PAGE('MuxCode link', 'This link expired. Start again from MuxCode.') };
    if (tx.status !== 'waiting')
      return { status: 410, html: PAGE('MuxCode link', 'This link was already used or cancelled.') };
    if (tx.expiresAt < this.now())
      return { status: 410, html: PAGE('MuxCode link', 'This link expired. Start again from MuxCode.') };
    if (!this.deps.oidc.enabled)
      return { status: 503, html: PAGE('MuxCode link', 'Sign-in is being set up — try again in a moment.') };
    return {
      status: 302,
      redirect: this.deps.oidc.authorizeUrl({
        state: tx.state,
        nonce: tx.nonce,
        codeVerifier: tx.pkceVerifier,
      }),
    };
  }

  /** OIDC callback — binds state→tx, exchanges code, validates identity. */
  private async oidcCallback(query: Record<string, string>): Promise<DispatchResult> {
    const error = query.error;
    const state = query.state ?? '';
    const tx = this.deps.store.txByState(state);
    if (error) {
      if (tx && tx.status === 'waiting') {
        tx.status = 'denied';
        tx.denyReason = String(error).slice(0, 80);
        this.deps.store.putTx(tx);
      }
      return {
        status: 200,
        html: PAGE('Sign-in cancelled', 'Telegram sign-in was not completed. You can close this tab and try again in MuxCode.'),
      };
    }
    if (!tx) return { status: 400, html: PAGE('MuxCode link', 'Unknown or expired link. Start again from MuxCode.') };
    if (tx.status !== 'waiting')
      return { status: 410, html: PAGE('MuxCode link', 'This link was already used or cancelled.') };
    if (tx.expiresAt < this.now()) {
      tx.status = 'expired';
      this.deps.store.putTx(tx);
      return { status: 410, html: PAGE('MuxCode link', 'This link expired. Start again from MuxCode.') };
    }
    const code = query.code;
    if (!code) {
      tx.status = 'failed';
      tx.failCode = 'missing_code';
      this.deps.store.putTx(tx);
      return { status: 400, html: PAGE('MuxCode link', 'Sign-in response was incomplete.') };
    }
    if (this.callbacks.has(tx.txId))
      return { status: 409, html: PAGE('MuxCode link', 'This sign-in is already being processed.') };
    this.callbacks.add(tx.txId);
    const current = (): boolean => {
      if (this.deps.store.tx(tx.txId) !== tx || tx.status !== 'waiting') return false;
      if (tx.expiresAt < this.now()) {
        tx.status = 'expired';
        this.deps.store.putTx(tx);
        return false;
      }
      return true;
    };
    const stale = (): DispatchResult => ({ status: 410, html: PAGE('MuxCode link', 'This link expired or was cancelled. Start again from MuxCode.') });
    try {
      const identity = await this.deps.oidc.exchange(code, tx.pkceVerifier, tx.nonce);
      if (!current()) return stale();
      // §4.12 — never silently replace: an existing active binding owned by
      // this device for a DIFFERENT Telegram account blocks auto-commit.
      const existing = this.deps.store.activeBindingForDevice(tx.deviceId);
      if (existing && existing.telegramUserId !== identity.telegramUserId) {
        tx.status = 'failed';
        tx.failCode = 'account_conflict';
        this.deps.store.putTx(tx);
        return {
          status: 200,
          html: PAGE(
            'MuxCode link',
            'MuxCode is already connected to a different Telegram account. Disconnect it in MuxCode first, then try again.',
          ),
        };
      }
      tx.telegramUserId = identity.telegramUserId;
      tx.telegramName = identity.name;
      tx.telegramUsername = identity.username;
      // OIDC consent is the user's confirmation. Publish the association only
      // after the welcome outcome establishes DM capability or Start fallback.
      const bindingId = randId('bd');
      const binding: RelayBinding = {
        bindingId,
        deviceId: tx.deviceId,
        botRef: tx.botRef,
        telegramUserId: identity.telegramUserId,
        telegramUsername: identity.username,
        telegramName: identity.name,
        // private-chat DM id == the verified Telegram user id
        chatId: identity.telegramUserId,
        startPayloadHash: tx.startPayloadHash,
        generation: (existing?.generation ?? 0) + 1,
        state: 'active',
        createdAt: new Date(this.now()).toISOString(),
        lastActivityAt: new Date(this.now()).toISOString(),
        welcomeSentAt: null,
      };
      // One in-flight callback per tx; the final tx status rejects replays.
      let welcomeOk = false;
      try {
        const welcome = await tgSendMessage(
          this.deps.telegram,
          identity.telegramUserId,
          'MuxBot is connected to your MuxCode. You can message me here.',
        );
        welcomeOk = welcome.ok;
      } catch {
        welcomeOk = false; // transport failure → fallback, binding stays honest
      }
      // No active association is published before the welcome outcome. The
      // awaited send may finish after Cancel/expiry/new begin; never restore it.
      if (!current()) return stale();
      if (this.deps.store.activeBindingForDevice(tx.deviceId) !== existing) {
        tx.status = 'failed';
        tx.failCode = 'binding_changed';
        this.deps.store.putTx(tx);
        return stale();
      }
      binding.state = welcomeOk ? 'active' : 'pending-start';
      binding.chatId = welcomeOk ? identity.telegramUserId : null;
      if (!this.deps.store.putBinding(binding)) {
        tx.status = 'failed';
        tx.failCode = 'rate_limited';
        this.deps.store.putTx(tx);
        return { status: 200, html: PAGE('MuxCode link', 'Could not finish connecting. Try again in MuxCode.') };
      }
      if (existing) this.revoke(this.deps.store.device(tx.deviceId)!, existing.bindingId);
      tx.bindingId = bindingId;
      if (welcomeOk) {
        binding.welcomeSentAt = new Date(this.now()).toISOString();
        this.deps.store.putBinding(binding);
        this.deps.store.dropPayload(binding.startPayloadHash);
        this.deps.store.setDeviceBinding(tx.deviceId, bindingId);
        tx.status = 'active';
        this.deps.store.putTx(tx);
        return {
          status: 200,
          html: PAGE('Telegram connected to MuxCode.', 'You can close this tab.'),
        };
      }
      // bot_access denied/unavailable or uncertain send → honest fallback:
      // revert to pending-start and reuse the existing secure /start path.
      binding.state = 'pending-start';
      binding.chatId = null;
      this.deps.store.putBinding(binding);
      this.deps.store.setDeviceBinding(tx.deviceId, null);
      this.deps.store.indexPayload(binding.startPayloadHash, bindingId);
      tx.status = 'start-chat';
      this.deps.store.putTx(tx);
      return {
        status: 200,
        html: PAGE('Almost connected', 'Open Telegram and press Start in the MuxBot chat to finish.'),
      };
    } catch (e) {
      if (!current()) return stale();
      tx.status = 'failed';
      tx.failCode = e instanceof OidcError ? e.code : 'oidc_failed';
      this.deps.store.putTx(tx);
      return {
        status: 200,
        html: PAGE('Sign-in failed', 'Telegram sign-in could not be verified. You can close this tab and try again in MuxCode.'),
      };
    } finally {
      this.callbacks.delete(tx.txId);
    }
  }

  private linkStatus(device: RelayDevice, txId: TxId): DispatchResult {
    const tx = this.deps.store.tx(txId);
    if (!tx || tx.deviceId !== device.deviceId)
      return { status: 404, json: relayError('not_found', 'unknown transaction') };
    if (
      (tx.status === 'waiting' || tx.status === 'confirm' || tx.status === 'start-chat') &&
      tx.expiresAt < this.now()
    ) {
      tx.status = 'expired';
      this.deps.store.putTx(tx);
    }
    const body: LinkStatusResponse = {
      status: tx.status,
      expiresAt: new Date(tx.expiresAt).toISOString(),
    };
    if (tx.telegramUserId) {
      body.identity = {
        telegramUserId: tx.telegramUserId,
        name: tx.telegramName,
        username: tx.telegramUsername,
      };
    }
    if (tx.status === 'start-chat' && tx.bindingId) {
      const b = this.deps.store.binding(tx.bindingId);
      body.bindingId = tx.bindingId;
      body.botUsername = this.botUsername ?? undefined;
      if (b) body.chatUrl = this.chatUrl(b, tx.startPayload);
    }
    if (tx.status === 'active' && tx.bindingId) {
      body.bindingId = tx.bindingId;
      body.botUsername = this.botUsername ?? undefined;
    }
    if (tx.denyReason) body.reason = tx.denyReason;
    if (tx.failCode) body.reason = tx.failCode;
    return { status: 200, json: ok(body) };
  }

  /** Desktop identity confirmation → create pending binding + deep link. */
  private confirmLink(device: RelayDevice, txId: TxId, confirmUserId: string): DispatchResult {
    const tx = this.deps.store.tx(txId);
    if (!tx || tx.deviceId !== device.deviceId)
      return { status: 404, json: relayError('not_found', 'unknown transaction') };
    if (tx.status !== 'confirm')
      return { status: 409, json: relayError('conflict', `tx is ${tx.status}`) };
    if (!tx.telegramUserId || tx.telegramUserId !== confirmUserId)
      return { status: 403, json: relayError('forbidden', 'identity mismatch') };
    // relink: revoke a previous binding owned by this device
    const existing = this.deps.store.activeBindingForDevice(device.deviceId);
    if (existing) {
      existing.state = 'revoked';
      this.deps.store.dropPayload(existing.startPayloadHash);
      this.deps.store.putBinding(existing);
    }
    const bindingId = randId('bd');
    const binding: RelayBinding = {
      bindingId,
      deviceId: device.deviceId,
      botRef: tx.botRef,
      telegramUserId: tx.telegramUserId,
      telegramUsername: tx.telegramUsername,
      telegramName: tx.telegramName,
      chatId: null,
      startPayloadHash: tx.startPayloadHash,
      generation: (existing?.generation ?? 0) + 1,
      state: 'pending-start',
      createdAt: new Date(this.now()).toISOString(),
      lastActivityAt: new Date(this.now()).toISOString(),
    };
    if (!this.deps.store.putBinding(binding))
      return { status: 503, json: relayError('rate_limited', 'binding budget exhausted') };
    this.deps.store.indexPayload(binding.startPayloadHash, bindingId);
    tx.bindingId = bindingId;
    tx.status = 'start-chat';
    this.deps.store.putTx(tx);
    return {
      status: 200,
      json: ok({
        status: 'start-chat' as const,
        bindingId,
        chatUrl: this.chatUrl(binding, tx.startPayload),
        botUsername: this.botUsername ?? undefined,
        expiresAt: new Date(tx.expiresAt).toISOString(),
      }),
    };
  }

  private cancelLink(device: RelayDevice, txId: TxId): DispatchResult {
    const tx = this.deps.store.tx(txId);
    if (!tx || tx.deviceId !== device.deviceId)
      return { status: 404, json: relayError('not_found', 'unknown transaction') };
    if (tx.status === 'active') return { status: 409, json: relayError('conflict', 'already bound') };
    if (tx.bindingId) {
      const b = this.deps.store.binding(tx.bindingId);
      if (b?.state === 'pending-start') this.revoke(device, b.bindingId);
    }
    tx.status = 'cancelled';
    this.deps.store.putTx(tx);
    return { status: 200, json: ok({ status: 'cancelled' as const }) };
  }

  // ==================== telegram intake ====================

  private static readonly START_RE = /^\/start(?:@[\w_]+)?(?:\s+(\S+))?$/;

  /** Single Telegram update → durable pending enqueue or /start activation. */
  async ingestUpdate(u: TgUpdate): Promise<void> {
    if (!this.deps.store.healthy()) throw new Error('relay_store_unavailable');
    if (!Number.isSafeInteger(u.update_id) || u.update_id < 0) return;
    const msg = u.message;
    if (!msg || typeof msg.message_id !== 'number') return;
    const chatId = String(msg.chat?.id ?? '');
    const senderId = String(msg.from?.id ?? '');
    const text = typeof msg.text === 'string' ? msg.text : '';
    if (!chatId || msg.chat?.type !== 'private') return;
    if (text.length * 2 > RELAY_LIMITS.MAX_MESSAGE_BYTES) return;
    this.deps.store.sweepStaleStarts(this.now(), RELAY_LIMITS.LINK_TTL_MS);
    this.deps.store.sweepPending(this.now());

    const start = MuxRelayService.START_RE.exec(text);
    if (start) {
      const payload = start[1];
      if (payload) {
        const binding = this.deps.store.bindingByPayloadHash(sha256(payload));
        if (binding) {
          const linkedTx = this.deps.store.txForBinding(binding.bindingId);
          if (!linkedTx || linkedTx.status !== 'start-chat' || linkedTx.expiresAt < this.now()) return;
          if (binding.telegramUserId !== senderId) {
            // right link, wrong account — refuse without revealing the binding
            if (this.denyCooldown.allow(chatId))
              await tgSendMessage(
                this.deps.telegram,
                chatId,
                'This MuxCode link is for a different Telegram account. Start a new link from MuxCode.',
              );
            return;
          }
          binding.chatId = chatId;
          binding.state = 'active';
          binding.lastActivityAt = new Date(this.now()).toISOString();
          this.deps.store.putBinding(binding);
          this.deps.store.setDeviceBinding(binding.deviceId, binding.bindingId);
          this.deps.store.dropPayload(binding.startPayloadHash);
          if (linkedTx) {
            linkedTx.status = 'active';
            this.deps.store.putTx(linkedTx);
          }
          await tgSendMessage(
            this.deps.telegram,
            chatId,
            'MuxCode is connected. Messages you send here go to your MuxBot.',
          );
          return;
        }
      }
      // bare /start or unknown payload — existing binding?
      const bound = this.deps.store.bindingByChat(chatId);
      if (bound) {
        await tgSendMessage(this.deps.telegram, chatId, 'MuxCode is already connected.');
      }
      return;
    }

    const binding = this.deps.store.bindingByChat(chatId);
    if (!binding) {
      if (this.denyCooldown.allow(chatId))
        await tgSendMessage(
          this.deps.telegram,
          chatId,
          'This chat is not connected to MuxCode. Link your account from the MuxCode app.',
        );
      return;
    }
    if (binding.telegramUserId !== senderId) {
      if (this.denyCooldown.allow(chatId))
        await tgSendMessage(
          this.deps.telegram,
          chatId,
          'This chat is linked to a different Telegram account.',
        );
      return;
    }
    const delivery: PendingDelivery = {
      deliveryId: randId('dl', 8),
      updateId: u.update_id,
      messageId: msg.message_id,
      chatId,
      senderId,
      text,
      at: new Date(this.now()).toISOString(),
    };
    binding.lastActivityAt = delivery.at;
    this.deps.store.putBinding(binding);
    this.deps.store.enqueuePending(binding.bindingId, delivery);
  }

  // ==================== device-facing API ====================

  private ownedBinding(device: RelayDevice, bindingId: BindingId): RelayBinding | null {
    const b = this.deps.store.binding(bindingId);
    if (!b || b.deviceId !== device.deviceId) return null;
    return b;
  }

  private pending(device: RelayDevice, bindingId: BindingId): DispatchResult {
    const b = this.ownedBinding(device, bindingId);
    if (!b) return { status: 404, json: relayError('not_found', 'unknown binding') };
    if (b.state !== 'active') return { status: 409, json: relayError('conflict', 'binding inactive') };
    const q = this.deps.store.pendingFor(bindingId);
    return { status: 200, json: ok({ deliveries: q.records, dropped: q.dropped }) };
  }

  private ack(device: RelayDevice, bindingId: BindingId, ids: unknown): DispatchResult {
    const b = this.ownedBinding(device, bindingId);
    if (!b) return { status: 404, json: relayError('not_found', 'unknown binding') };
    if (!Array.isArray(ids) || ids.some(i => typeof i !== 'string'))
      return { status: 400, json: relayError('bad_request', 'ids must be strings') };
    const acked = this.deps.store.ackPending(bindingId, ids as string[]);
    return { status: 200, json: ok({ acked }) };
  }

  private async send(
    device: RelayDevice,
    bindingId: BindingId,
    body: Record<string, unknown>,
  ): Promise<DispatchResult> {
    const b = this.ownedBinding(device, bindingId);
    if (!b) return { status: 404, json: relayError('not_found', 'unknown binding') };
    if (b.state !== 'active' || !b.chatId)
      return { status: 409, json: relayError('conflict', `binding is ${b.state}`) };
    const text = typeof body.text === 'string' ? body.text : '';
    if (!text || text.length * 2 > RELAY_LIMITS.MAX_MESSAGE_BYTES)
      return { status: 400, json: relayError('bad_request', 'text required') };
    if (!this.sendRate.hit(bindingId, RELAY_LIMITS.MAX_SEND_MIN))
      return { status: 429, json: relayError('rate_limited', 'send budget', 15_000) };
    const replyTo =
      typeof body.replyToMessageId === 'number' ? body.replyToMessageId : undefined;
    const r = await tgSendMessage(this.deps.telegram, b.chatId, text, replyTo);
    if (r.ok) return { status: 200, json: ok<DeliveryOutcome>({ state: 'sent', messageId: r.messageId }) };
    if (r.uncertain)
      return { status: 200, json: ok<DeliveryOutcome>({ state: 'uncertain', code: 'transport' }) };
    const state = r.code === 'http_429' ? 'uncertain' : 'failed';
    return {
      status: 200,
      json: ok<DeliveryOutcome>({ state, code: r.code, retryAfterMs: r.retryAfterMs }),
    };
  }

  private async typing(device: RelayDevice, bindingId: BindingId): Promise<DispatchResult> {
    const b = this.ownedBinding(device, bindingId);
    if (!b || b.state !== 'active' || !b.chatId)
      return { status: 404, json: relayError('not_found', 'unknown binding') };
    if (!this.actionRate.hit(bindingId, RELAY_LIMITS.MAX_CHAT_ACTIONS_MIN))
      return { status: 429, json: relayError('rate_limited', 'typing budget') };
    await tgChatAction(this.deps.telegram, b.chatId);
    return { status: 200, json: ok({ ok: true }) };
  }

  private async react(
    device: RelayDevice,
    bindingId: BindingId,
    body: Record<string, unknown>,
  ): Promise<DispatchResult> {
    const b = this.ownedBinding(device, bindingId);
    if (!b || b.state !== 'active' || !b.chatId)
      return { status: 404, json: relayError('not_found', 'unknown binding') };
    if (typeof body.messageId !== 'number' || typeof body.emoji !== 'string')
      return { status: 400, json: relayError('bad_request', 'messageId+emoji required') };
    const r = await tgSetReaction(this.deps.telegram, b.chatId, body.messageId, body.emoji.slice(0, 8));
    if (r.ok) return { status: 200, json: ok({ state: 'sent' as const }) };
    return {
      status: 200,
      json: ok({ state: r.uncertain ? ('uncertain' as const) : ('failed' as const), code: r.code }),
    };
  }

  private bindingState(device: RelayDevice, bindingId: BindingId): DispatchResult {
    const b = this.ownedBinding(device, bindingId);
    if (!b) return { status: 404, json: relayError('not_found', 'unknown binding') };
    return {
      status: 200,
      json: ok({
        state: b.state,
        bindingId: b.bindingId,
        telegramUserId: b.telegramUserId,
        telegramUsername: b.telegramUsername,
        telegramName: b.telegramName,
        botUsername: this.botUsername,
        generation: b.generation,
      }),
    };
  }

  private revoke(device: RelayDevice, bindingId: BindingId): DispatchResult {
    const b = this.ownedBinding(device, bindingId);
    if (!b) return { status: 404, json: relayError('not_found', 'unknown binding') };
    const wasCurrent = this.deps.store.activeBindingForDevice(device.deviceId)?.bindingId === bindingId;
    b.state = 'revoked';
    this.deps.store.dropPayload(b.startPayloadHash);
    if (wasCurrent) this.deps.store.setDeviceBinding(device.deviceId, null);
    this.deps.store.putBinding(b);
    return { status: 200, json: ok({ revoked: true }) };
  }

  // ==================== dispatch ====================

  /**
   * Route table — transport-agnostic so tests drive the service without
   * sockets. server.ts is a thin adapter over this.
   */
  async dispatch(
    method: string,
    path: string,
    query: Record<string, string>,
    headers: Record<string, string | string[] | undefined>,
    body: Record<string, unknown> | null,
  ): Promise<DispatchResult> {
    const m = method.toUpperCase();
    try {
      if (!this.deps.store.healthy())
        return { status: 503, json: relayError('upstream_unavailable', 'relay storage unavailable') };
      // --- browser-facing (no device auth) ---
      if (m === 'GET' && /^\/v1\/link\/[A-Za-z0-9_-]+\/go$/.test(path))
        return this.linkGo(path.split('/')[3]!);
      if (m === 'GET' && path === '/v1/oidc/callback') return this.oidcCallback(query);
      if (m === 'GET' && path === '/v1/health') return { status: 200, json: ok({ service: 'mux-relay' }) };

      // --- webhook intake (path secret, no device auth) ---
      if (m === 'POST' && /^\/v1\/hook\/[A-Za-z0-9_-]+$/.test(path)) {
        const secret = path.split('/')[3]!;
        if (!this.deps.webhookSecret || secret !== this.deps.webhookSecret)
          return { status: 404, json: relayError('not_found') };
        if (body && typeof body.update_id === 'number') {
          await this.ingestUpdate(body as unknown as TgUpdate);
        }
        return { status: 200, json: ok({}) };
      }

      // --- device-authenticated routes ---
      const auth = parseDeviceAuth(headers);
      const device = auth ? await this.authenticate(auth.deviceId, auth.proof) : null;

      if (m === 'POST' && path === '/v1/device/register') {
        const deviceId = typeof body?.deviceId === 'string' ? body.deviceId : '';
        const secret = typeof body?.deviceSecret === 'string' ? body.deviceSecret : '';
        if (deviceId.length < 8 || deviceId.length > 128 || secret.length < 24 || secret.length > 256)
          return { status: 400, json: relayError('bad_request', 'deviceId/deviceSecret required') };
        const existing = this.deps.store.device(deviceId);
        if (existing) {
          if (existing.secretHash !== sha256(secret))
            return { status: 403, json: relayError('forbidden', 'device id taken') };
          return { status: 200, json: ok({ deviceId, registered: false }) };
        }
        const d: RelayDevice = {
          deviceId,
          secretHash: sha256(secret),
          label: typeof body?.deviceLabel === 'string' ? body.deviceLabel.slice(0, 80) : null,
          createdAt: new Date(this.now()).toISOString(),
          lastSeenAt: new Date(this.now()).toISOString(),
        };
        if (!this.deps.store.putDevice(d))
          return { status: 503, json: relayError('rate_limited', 'device budget') };
        return { status: 200, json: ok({ deviceId, registered: true }) };
      }

      if (!device) return { status: 401, json: relayError('unauthorized') };
      this.deps.store.touchDevice(device.deviceId, new Date(this.now()).toISOString());

      if (m === 'POST' && path === '/v1/link/begin') {
        if (!(await this.resolveBotUsername()))
          return { status: 503, json: relayError('upstream_unavailable', 'Telegram bot setup unavailable') };
        const r = this.beginLink(
          device,
          typeof body?.botRef === 'string' ? body.botRef : 'personal',
          typeof body?.deviceLabel === 'string' ? body.deviceLabel.slice(0, 80) : null,
        );
        return { status: 'error' in r ? 503 : 200, json: r };
      }
      const linkMatch = /^\/v1\/link\/([A-Za-z0-9_-]+)\/(status|confirm|cancel)$/.exec(path);
      if (m === 'POST' && linkMatch) {
        const [, txId, op] = linkMatch;
        if (op === 'status') {
          if (!(await this.resolveBotUsername()))
            return { status: 503, json: relayError('upstream_unavailable', 'Telegram bot setup unavailable') };
          return this.linkStatus(device, txId!);
        }
        if (op === 'confirm') {
          const uid = typeof body?.telegramUserId === 'string' ? body.telegramUserId : '';
          return this.confirmLink(device, txId!, uid);
        }
        return this.cancelLink(device, txId!);
      }
      const bMatch = /^\/v1\/bindings\/([A-Za-z0-9_-]+)\/(state|pending|ack|send|typing|react|revoke)$/.exec(
        path,
      );
      if (bMatch) {
        const [, bindingId, op] = bMatch;
        switch (op) {
          case 'state':
            return this.bindingState(device, bindingId!);
          case 'pending':
            return this.pending(device, bindingId!);
          case 'ack':
            return this.ack(device, bindingId!, body?.ids);
          case 'send':
            return this.send(device, bindingId!, body ?? {});
          case 'typing':
            return this.typing(device, bindingId!);
          case 'react':
            return this.react(device, bindingId!, body ?? {});
          case 'revoke':
            return this.revoke(device, bindingId!);
        }
      }
      return { status: 404, json: relayError('not_found') };
    } catch (e) {
      return {
        status: 500,
        json: relayError('internal', e instanceof Error ? e.name : 'error'),
      };
    }
  }

  private async authenticate(deviceId: string, proof: string): Promise<RelayDevice | null> {
    const d = this.deps.store.device(deviceId);
    if (!d || d.secretHash !== sha256(proof)) return null;
    return d;
  }
}
