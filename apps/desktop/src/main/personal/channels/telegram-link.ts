// Shared-mode Telegram link flow (MODE P — the normal customer path).
// Begin → host opens official Telegram consent URL → relay OIDC callback →
// desktop identity confirmation → host opens the t.me deep link → customer
// presses Start → relay activates the binding → this flow observes 'active'
// and commits the pairing durably. The renderer only ever sees bounded
// status/identity fields — URLs, payloads and secrets stay host-side.

import type { PersonalChannelConfig, PersonalChannelLink } from '../../../personal/contracts.js';
import { PersonalValidationError } from '../../../personal/contracts.js';
import { RelayClient, type DeviceProof } from './relay-client.js';

export interface TelegramLinkDeps {
  readonly cfg: () => PersonalChannelConfig;
  readonly saveCfg: (fn: (cfg: PersonalChannelConfig) => void) => Promise<unknown>;
  /** Product relay URL; null when this build has none configured. */
  readonly relayUrl: () => string | null;
  /** Vault-backed device proof — created once, stable per installation. */
  readonly deviceProof: () => Promise<DeviceProof>;
  /** Host-side external open (validated at the window layer). */
  readonly openExternal: (url: string) => Promise<unknown> | void;
  readonly fetchImpl?: typeof fetch;
  readonly onEvent?: () => void;
  readonly onLinked?: (bindingId: string) => void;
  readonly pollIntervalMs?: number;
}

const POLL_MS = 2_500;
const GRACE_MS = 90_000; // keep polling briefly past expiry for a late callback

export class TelegramLinkFlow {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  hasUpdateWork(): boolean { return this.busy || this.timer !== null; }
  private stopped = true;
  private pollGeneration = 0;

  constructor(private readonly deps: TelegramLinkDeps) {}

  private async client(): Promise<RelayClient> {
    const base = this.deps.relayUrl();
    if (base === null)
      throw new PersonalValidationError('channel-setup-required', 'Managed Telegram connection is not available in this build. Use Advanced setup below.');
    const proof = await this.deps.deviceProof();
    const c = new RelayClient(base, proof, this.deps.fetchImpl ?? fetch);
    await c.ensureRegistered();
    return c;
  }

  /** Step 1 — begin a link transaction and open the consent URL host-side. */
  async begin(): Promise<{ expiresAt: string }> {
    const client = await this.client();
    const res = await client.post<{ txId: string; goUrl: string; expiresAt: string }>(
      '/v1/link/begin',
      { botRef: 'personal', deviceLabel: 'muxcode-desktop' },
    );
    await this.deps.saveCfg((c) => {
      c.link = {
        txId: res.txId,
        status: 'waiting',
        expiresAt: res.expiresAt,
        identity: null,
        chatUrl: null,
        failReason: null,
      };
      c.pendingPair = null;
    });
    this.deps.onEvent?.();
    // Host opens the relay hop → 302 → official oauth.telegram.org consent.
    await this.deps.openExternal(res.goUrl);
    this.poll();
    return { expiresAt: res.expiresAt };
  }

  /** Step 3 — desktop confirmed the OIDC'd identity → deep link + open chat. */
  async confirm(): Promise<void> {
    const link = this.deps.cfg().link;
    if (link === null || link === undefined) throw new PersonalValidationError('not-found', 'No link in progress.');
    if (link.status !== 'confirm' || link.identity === null)
      throw new PersonalValidationError('invalid-input', 'Link is not awaiting confirmation.');
    const generation = this.pollGeneration;
    const current = (cfg: PersonalChannelConfig): boolean => generation === this.pollGeneration && cfg.link?.txId === link.txId;
    const client = await this.client();
    if (!current(this.deps.cfg())) return;
    const res = await client.post<{ status: string; bindingId: string; chatUrl?: string; botUsername?: string }>(
      `/v1/link/${encodeURIComponent(link.txId)}/confirm`,
      { telegramUserId: link.identity.telegramUserId },
    );
    await this.deps.saveCfg((c) => {
      if (current(c) && c.link !== null && c.link !== undefined) {
        c.link.status = 'start-chat';
        c.link.chatUrl = typeof res.chatUrl === 'string' ? res.chatUrl : null;
      }
    });
    if (!current(this.deps.cfg())) return;
    this.deps.onEvent?.();
    // Host opens the deep link — the customer presses Start in Telegram.
    if (typeof res.chatUrl === 'string') await this.deps.openExternal(res.chatUrl);
    this.poll();
  }

  async cancel(): Promise<void> {
    const link = this.deps.cfg().link;
    if (link === null || link === undefined) return;
    this.stopPoll();
    try {
      const client = await this.client();
      await client.post(`/v1/link/${encodeURIComponent(link.txId)}/cancel`, {});
    } catch {
      // best-effort — local state clears regardless
    }
    await this.deps.saveCfg((c) => {
      c.link = null;
    });
    this.deps.onEvent?.();
  }

  /** Resume polling after an app restart mid-link (bounded by expiry). */
  resume(): void {
    const link = this.deps.cfg().link;
    if (link !== null && link !== undefined && link.status !== 'failed') this.poll();
  }

  private interval(): number {
    return this.deps.pollIntervalMs ?? POLL_MS;
  }

  private poll(): void {
    this.stopped = false;
    if (this.timer !== null) return;
    const generation = this.pollGeneration;
    const tick = async (): Promise<void> => {
      this.timer = null;
      if (this.stopped || generation !== this.pollGeneration) return;
      const cfg = this.deps.cfg();
      const link = cfg.link;
      if (link === null || link === undefined) return;
      if (Date.parse(link.expiresAt) + GRACE_MS < Date.now()) {
        await this.deps.saveCfg((c) => {
          if (c.link) {
            c.link.status = 'failed';
            c.link.failReason = 'expired';
          }
        });
        this.deps.onEvent?.();
        return;
      }
      if (this.busy) {
        this.timer = setTimeout(() => void tick(), this.interval());
        return;
      }
      this.busy = true;
      try {
        const client = await this.client();
        const st = await client.post<{
          status: string;
          expiresAt: string;
          identity?: { telegramUserId: string; name: string | null; username: string | null };
          chatUrl?: string;
          bindingId?: string;
          botUsername?: string;
          reason?: string;
        }>(`/v1/link/${encodeURIComponent(link.txId)}/status`, {});
        if (this.stopped || generation !== this.pollGeneration || this.deps.cfg().link?.txId !== link.txId) return;
        await this.applyStatus(link, st, generation);
      } catch (e) {
        if (!this.stopped && generation === this.pollGeneration && this.deps.cfg().link?.txId === link.txId && e instanceof Error && 'status' in e && (e as { status: number }).status === 404) {
          // relay dropped/forgot the tx — mark failed honestly
          await this.deps.saveCfg((c) => {
            if (!this.stopped && generation === this.pollGeneration && c.link?.txId === link.txId) {
              c.link.status = 'failed';
              c.link.failReason = 'not-found';
            }
          });
          this.deps.onEvent?.();
          return;
        }
        // transient — keep polling within TTL
      } finally {
        this.busy = false;
      }
      const cur = this.deps.cfg().link;
      if (cur === null || cur === undefined || cur.status === 'failed' || this.stopped || generation !== this.pollGeneration) return;
      this.timer = setTimeout(() => void tick(), this.interval());
      (this.timer as { unref?: () => void }).unref?.();
    };
    this.timer = setTimeout(() => void tick(), this.interval());
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async applyStatus(
    link: PersonalChannelLink,
    st: {
      status: string;
      identity?: { telegramUserId: string; name: string | null; username: string | null };
      chatUrl?: string;
      bindingId?: string;
      botUsername?: string;
      reason?: string;
    },
    generation: number,
  ): Promise<void> {
    const current = (cfg: PersonalChannelConfig): boolean => !this.stopped && generation === this.pollGeneration && cfg.link?.txId === link.txId;
    if (!current(this.deps.cfg())) return;
    switch (st.status) {
      case 'confirm':
        // One-step primary: the Telegram consent page was the user's identity
        // confirmation — auto-advance (also keeps old-relay compat working
        // without the removed manual click).
        await this.deps.saveCfg((c) => {
          if (current(c) && c.link) {
            c.link.status = 'confirm';
            c.link.identity = st.identity ?? null;
          }
        });
        if (current(this.deps.cfg())) void this.confirm().catch(() => undefined);
        break;
      case 'start-chat':
        await this.deps.saveCfg((c) => {
          if (current(c) && c.link) {
            c.link.status = 'start-chat';
            if (typeof st.chatUrl === 'string') c.link.chatUrl = st.chatUrl;
          }
        });
        this.deps.onEvent?.();
        break;
      case 'active': {
        // Commit the durable binding: shared-mode pairing + binding record.
        // One-step relays skip 'confirm' — the identity arrives on 'active'.
        const identity = st.identity ?? link.identity;
        // §4.12 — an existing shared binding for a DIFFERENT Telegram account
        // is never silently replaced; the user must Disconnect first.
        const prior = this.deps.cfg().shared;
        if (
          prior !== null &&
          prior !== undefined &&
          prior.telegramUserId !== '' &&
          identity !== null &&
          identity !== undefined &&
          prior.telegramUserId !== identity.telegramUserId
        ) {
          await this.deps.saveCfg((c) => {
            if (current(c) && c.link) {
              c.link.status = 'failed';
              c.link.failReason = 'account_conflict';
            }
          });
          this.deps.onEvent?.();
          break;
        }
        let committed = false;
        await this.deps.saveCfg((c) => {
          if (!current(c)) return;
          c.link = null;
          c.pendingPair = null;
          c.transport = 'shared';
          c.shared = {
            bindingId: st.bindingId ?? '',
            telegramUserId: identity?.telegramUserId ?? '',
            telegramName: identity?.name ?? null,
            telegramUsername: identity?.username ?? null,
            botUsername: st.botUsername ?? null,
            generation: (c.shared?.generation ?? 0) + 1,
            linkedAt: new Date().toISOString(),
          };
          const peerId = `tg:${identity?.telegramUserId ?? ''}`;
          c.paired = {
            id: peerId,
            label: (identity?.name ?? identity?.username ?? 'Telegram user').slice(0, 80),
            pairedAt: new Date().toISOString(),
          };
          c.enabled = true; // linking IS the opt-in — start receiving now
          c.lastError = null;
          committed = true;
        });
        if (committed && !this.stopped && generation === this.pollGeneration) {
          this.deps.onEvent?.();
          this.deps.onLinked?.(st.bindingId ?? '');
        }
        break;
      }
      case 'denied':
      case 'expired':
      case 'cancelled':
      case 'failed':
        await this.deps.saveCfg((c) => {
          if (current(c) && c.link) {
            c.link.status = 'failed';
            c.link.failReason = st.reason ?? st.status;
          }
        });
        this.deps.onEvent?.();
        break;
      default:
        break; // 'waiting' — keep polling
    }
  }

  private stopPoll(): void {
    this.stopped = true;
    this.pollGeneration++;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  dispose(): void {
    this.stopPoll();
  }
}
