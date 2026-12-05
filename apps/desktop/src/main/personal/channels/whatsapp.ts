// WhatsApp channel adapter — OFFICIAL Meta WhatsApp Business Platform /
// Cloud API ONLY. No WhatsApp Web scraping, no QR session hacks, no
// unofficial libraries — by construction there is no other code path.
//
// Outbound: POST /{phone-number-id}/messages on graph.facebook.com with a
// vault-stored access token — testable end-to-end whenever credentials are
// supplied.
// Inbound: Meta delivers messages to a PUBLIC webhook URL. A desktop app
// behind NAT cannot be that endpoint, so this module implements the exact
// official contract (GET verification + POST payload parsing + app-secret
// signature validation) as host-callable functions a relay/edge function
// forwards into. Without a reachable relay this reports SETUP_REQUIRED —
// honestly, never faked, never replaced by an unofficial path.
//
// Same boundary: inbound routes through store.beginTurn + runtime.run on
// the ONE Personal runtime, gated by the same owner-pairing model.

import { updateWorkAdmission } from '../../update-work-admission.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PersonalStore } from '../store.js';
import type { PersonalAgentRuntime } from '../runtime.js';
import type { PersonalWhatsAppConfig } from '../../../personal/contracts.js';

const GRAPH = 'https://graph.facebook.com/v21.0';
const MAX_TEXT = 4000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 12;
const DENY_COOLDOWN_MS = 300_000;

export interface WhatsAppInboundMessage {
  readonly waId: string;
  readonly messageId: string;
  readonly senderLabel: string;
  readonly text: string;
}

export interface WhatsAppChannelDeps {
  readonly store: PersonalStore;
  readonly runtime: PersonalAgentRuntime;
  /** Vault access token (EAAG…) — never leaves the host, never logged. */
  readonly accessToken: () => Promise<string | null>;
  /** Vault app secret for X-Hub-Signature-256 validation. */
  readonly appSecret: () => Promise<string | null>;
  /** Vault webhook verify token (operator-chosen). */
  readonly verifyToken: () => Promise<string | null>;
  readonly cfg: () => PersonalWhatsAppConfig;
  readonly saveCfg: (fn: (cfg: PersonalWhatsAppConfig) => void) => Promise<unknown>;
  readonly setError: (msg: string | null) => Promise<unknown>;
  readonly fetchImpl?: typeof fetch;
  readonly onTurnSettled?: (botId: string) => void;
}

export class WhatsAppChannel {
  private updateInbound = 0;
  hasUpdateWork(): boolean { return this.running || this.updateInbound > 0; }
  private readonly rate = new Map<string, number[]>();
  private readonly deniedAt = new Map<string, number>();
  private readonly seen = new Set<string>();
  running = false;

  constructor(private readonly deps: WhatsAppChannelDeps) {}

  private get fetchImpl(): typeof fetch {
    return this.deps.fetchImpl ?? fetch;
  }

  /** Credentials present + phoneNumberId set + token verified against the
   * official Graph endpoint (GET /{phone-number-id}). Honest state only. */
  async verify(): Promise<{ phone: string | null }> {
    const token = await this.deps.accessToken();
    const phoneNumberId = this.deps.cfg().phoneNumberId;
    if (token === null || phoneNumberId === null) throw new Error('WHATSAPP_CREDENTIALS_MISSING');
    const res = await this.fetchImpl(`${GRAPH}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number`, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'omit',
    });
    const json = (await res.json().catch(() => null)) as { display_phone_number?: string; error?: { code?: number } } | null;
    if (!res.ok || json === null || json.error !== undefined) throw new Error(`WHATSAPP_AUTH_${json?.error?.code ?? res.status}`);
    return { phone: json.display_phone_number ?? null };
  }

  /** Official webhook GET verification contract:
   *   ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…
   * Returns the challenge string on a match, null otherwise. A relay must
   * forward these params verbatim. */
  async verifyWebhook(params: { mode?: string; token?: string; challenge?: string }): Promise<string | null> {
    if (params.mode !== 'subscribe' || typeof params.challenge !== 'string') return null;
    const expected = await this.deps.verifyToken();
    if (expected === null || params.token !== expected) return null;
    return params.challenge.slice(0, 2048);
  }

  /** Official X-Hub-Signature-256 contract — HMAC-SHA256 of the RAW body
   * with the app secret. Constant-time compare; absent secret → refused. */
  async validSignature(rawBody: string | Buffer, signatureHeader: string | null | undefined): Promise<boolean> {
    const secret = await this.deps.appSecret();
    if (secret === null || typeof signatureHeader !== 'string') return false;
    const m = /^sha256=([0-9a-f]{64})$/i.exec(signatureHeader.trim());
    if (m === null) return false;
    const expected = createHmac('sha256', secret).update(rawBody).digest();
    const given = Buffer.from(m[1]!, 'hex');
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  /** Extract inbound text messages from an official Cloud API webhook
   * payload (object=whatsapp_business_account → entry[].changes[].
   * value.messages[]). Non-text statuses (read receipts etc.) ignored. */
  parseWebhookMessages(body: unknown): WhatsAppInboundMessage[] {
    const out: WhatsAppInboundMessage[] = [];
    const root = body as { entry?: { changes?: { value?: { messages?: unknown[]; contacts?: { wa_id?: string; profile?: { name?: string } }[] } }[] }[] } | null;
    if (root?.entry === undefined || !Array.isArray(root.entry)) return out;
    for (const entry of root.entry) {
      for (const change of entry?.changes ?? []) {
        const value = change?.value;
        const contacts = new Map((value?.contacts ?? []).map((c) => [c?.wa_id ?? '', c?.profile?.name ?? '']));
        for (const raw of value?.messages ?? []) {
          const msg = raw as { id?: unknown; from?: unknown; type?: unknown; text?: { body?: unknown } } | null;
          if (msg === null || msg.type !== 'text' || typeof msg.from !== 'string' || typeof msg.id !== 'string') continue;
          const text = typeof msg.text?.body === 'string' ? msg.text.body.slice(0, MAX_TEXT) : '';
          if (text.trim().length === 0) continue;
          out.push({ waId: msg.from.slice(0, 32), messageId: msg.id.slice(0, 128), senderLabel: (contacts.get(msg.from) ?? msg.from).slice(0, 80), text });
        }
      }
    }
    return out;
  }

  /** One inbound message (from the relay or tests) — pairing gate first. */
  async handleInbound(m: WhatsAppInboundMessage): Promise<void> {
    const releaseUpdateWork = updateWorkAdmission.tryEnter();
    if (!releaseUpdateWork) return;
    this.updateInbound++;
    try {
    const cfg = this.deps.cfg();
    if (!cfg.enabled) return;
    // Dedupe: Meta may re-deliver webhook messages.
    if (this.seen.has(m.messageId)) return;
    this.seen.add(m.messageId);
    if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value!);

    if (cfg.paired === null || cfg.paired.id !== m.waId) {
      const code = cfg.pairingCode;
      if (code !== null && m.text.trim() === code.code && Date.parse(code.expiresAt) > Date.now()) {
        await this.deps.saveCfg((c) => {
          c.paired = { id: m.waId, label: m.senderLabel, pairedAt: new Date().toISOString() };
          c.pairingCode = null;
        });
        await this.send(m.waId, 'Paired. This WhatsApp chat now talks to your Personal MuxBot.').catch(() => undefined);
        return;
      }
      const last = this.deniedAt.get(m.waId) ?? 0;
      if (Date.now() - last > DENY_COOLDOWN_MS) {
        this.deniedAt.set(m.waId, Date.now());
        await this.send(m.waId, 'This MuxBot is not paired with you. Pair it from the MuxCode app first.').catch(() => undefined);
      }
      return;
    }

    const now = Date.now();
    const hits = (this.rate.get(m.waId) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
    if (hits.length >= RATE_MAX) return;
    hits.push(now);
    this.rate.set(m.waId, hits);

    const botId = cfg.botId ?? (await this.deps.store.snapshot()).bots.find((b) => b.archivedAt === null && b.enabled)?.id;
    if (botId === undefined) {
      await this.send(m.waId, 'No active MuxBot — create or enable one in MuxCode.').catch(() => undefined);
      return;
    }
    let begun;
    try {
      begun = await this.deps.store.beginTurn({
        botId,
        text: m.text,
        clientRequestId: `wa-${m.messageId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 70)}`,
        source: 'chat',
        channel: { channel: 'whatsapp', externalMessageId: m.messageId, senderLabel: m.senderLabel, replyTarget: m.waId },
      });
    } catch {
      await this.send(m.waId, 'MuxBot is busy — try again in a moment.').catch(() => undefined);
      return;
    }
    if (begun.duplicate) return;
    const turn = begun.turn;
    await this.deps.runtime.run(turn.id);
    this.deps.onTurnSettled?.(botId);
    await this.deliverResult(botId, turn.id, m.waId).catch(() => undefined);
    } finally { this.updateInbound--; releaseUpdateWork(); }
  }

  private async deliverResult(botId: string, turnId: string, waId: string): Promise<void> {
    const data = await this.deps.store.snapshot();
    const turn = data.turns.find((t) => t.id === turnId);
    const conv = data.conversations.find((c) => c.botId === botId);
    const assistant = conv?.messages.find((x) => x.turnId === turnId && x.role === 'assistant');
    if (turn?.localOnlyHistory || assistant?.localOnlyHistory) return;
    if (assistant !== undefined && assistant.text.trim().length > 0) {
      await this.deps.store.markDelivery(botId, assistant.id, { channel: 'whatsapp', target: waId, state: 'pending' });
      await this.send(waId, assistant.text);
      await this.deps.store.markDelivery(botId, assistant.id, { channel: 'whatsapp', target: waId, state: 'sent', at: new Date().toISOString() }).catch(() => undefined);
      return;
    }
    // Reaction-only: WhatsApp Cloud API supports reaction messages — send
    // one attached to the original message, not a text row.
    const userMsg = conv?.messages.find((x) => x.id === turn?.userMessageId);
    const reaction = userMsg?.reactions?.find((r) => r.actor === 'muxbot');
    const extId = turn?.channel?.externalMessageId;
    if (reaction !== undefined && extId !== undefined) {
      await this.sendReaction(waId, extId, reaction.emoji).catch(() => undefined);
      return;
    }
    if (turn?.status === 'failed' || turn?.status === 'cancelled') {
      await this.send(waId, `MuxBot could not finish that (${turn?.error?.code ?? 'stopped'}).`).catch(() => undefined);
    }
  }

  /** Cloud API send — text messages, chunked at the 4096-char limit. */
  async send(toWaId: string, text: string): Promise<void> {
    for (const chunk of chunks(text.slice(0, MAX_TEXT * 3), MAX_TEXT)) {
      await this.call('messages', {
        messaging_product: 'whatsapp',
        to: toWaId,
        type: 'text',
        text: { body: chunk, preview_url: false },
      });
    }
  }

  /** Cloud API reaction message — official `type: "reaction"` payload. */
  private async sendReaction(toWaId: string, messageId: string, emoji: string): Promise<void> {
    await this.call('messages', {
      messaging_product: 'whatsapp',
      to: toWaId,
      type: 'reaction',
      reaction: { message_id: messageId, emoji },
    });
  }

  private async call(path: string, body: Record<string, unknown>): Promise<unknown> {
    const token = await this.deps.accessToken();
    const phoneNumberId = this.deps.cfg().phoneNumberId;
    if (token === null || phoneNumberId === null) throw new Error('WHATSAPP_CREDENTIALS_MISSING');
    const res = await this.fetchImpl(`${GRAPH}/${encodeURIComponent(phoneNumberId)}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      credentials: 'omit',
    });
    const json = (await res.json().catch(() => null)) as { error?: { code?: number; message?: string } } | null;
    if (!res.ok || json?.error !== undefined) throw new Error(`WHATSAPP_API_${json?.error?.code ?? res.status}`);
    return json;
  }
}

function chunks(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length && out.length < 3; i += size) out.push(text.slice(i, i + size));
  return out;
}
