import { updateWorkAdmission } from '../../update-work-admission.js';
// PersonalChannels — ONE owner for both external channel adapters. Lives in
// the main process, works with the window closed (same lifecycle as the
// Personal scheduler — stops on the existing clean-shutdown path, never a
// second process). Secrets live only in the OS vault under dedicated keys;
// the store sees paired identity + config, never a token.

import { randomInt, randomBytes } from 'node:crypto';
import type { PluginVault } from '../../plugins/vault.js';
import type { PersonalConfig, PersonalConnectivityView } from '../../../personal/contracts.js';
import type { PersonalStore } from '../store.js';
import type { PersonalAgentRuntime } from '../runtime.js';
import { TelegramChannel } from './telegram.js';
import { TelegramRelayChannel } from './telegram-relay.js';
import { TelegramLinkFlow } from './telegram-link.js';
import { ensureDeviceProof, type DeviceProof } from './relay-client.js';
import { WhatsAppChannel } from './whatsapp.js';
import { PersonalValidationError } from '../../../personal/contracts.js';

const KEY_TELEGRAM = 'telegrambot';
const KEY_WA_TOKEN = 'whatsapptoken';
const KEY_WA_APP = 'whatsappapp';
const KEY_WA_VERIFY = 'whatsappverify';
const PAIRING_TTL_MS = 10 * 60_000;
const DEEPLINK_TTL_MS = 10 * 60_000;

function localTelegramError(code: string): string {
  const messages: Record<string, string> = {
    'credential-revoked': 'Telegram rejected this bot token. Use Change Telegram bot to enter a valid token.',
    'polling-conflict': 'Another program is receiving this bot’s updates. Pause it before enabling Telegram here.',
    'webhook-existing': 'This bot has an active webhook. It was left unchanged; use a separate bot or ask its operator to remove it.',
    'telegram-unavailable': 'Telegram is temporarily unavailable. MuxCode will retry while this PC is awake.',
    'telegram-timeout': 'Telegram did not respond in time. MuxCode will retry.',
    'telegram-rate-limited': 'Telegram asked MuxCode to wait. It will retry shortly.',
    'telegram-pairing-expired': 'Pairing expired. Open a new pairing link to continue.',
    'telegram-bot-mismatch': 'The saved bot identity does not match its token. Set up the bot again.',
    'telegram-invalid-token': 'The saved token is unavailable. Set up the bot again.',
    'telegram-replay-capacity': 'Telegram is paused because its local receipt limit was reached. Try again after old receipts expire.',
    'telegram-persistence': 'Telegram is paused because local data could not be saved. Resolve storage and restart MuxCode.',
  };
  return messages[code] ?? 'Telegram needs attention. Check the connection or set up the bot again.';
}

export interface PersonalChannelsDeps {
  readonly store: PersonalStore;
  readonly runtime: PersonalAgentRuntime;
  readonly vault: PluginVault;
  /** Resolve the persistent vault before any restored channel uses credentials. */
  readonly prepareVault?: () => Promise<void>;
  readonly fetchImpl?: typeof fetch;
  readonly onEvent?: () => void;
  /** Product relay base URL for shared-mode Telegram. null → MODE P is
   * unavailable in this build (Advanced/dev path still works). */
  readonly relayUrl?: () => string | null;
  /** Host-side external open for link/chat URLs (validated upstream). */
  readonly openExternal?: (url: string) => Promise<unknown> | void;
  /** Poll interval override (tests). */
  readonly relayPollIntervalMs?: number;
}

export class PersonalChannels {
  private updateWorkCount = 0;
  /** Synchronous updater snapshot; pending approvals and stop settlement remain busy. */
  hasUpdateWork(): boolean { const c = this.deps.store.config().channels; return this.updateWorkCount > 0 || c.telegram.enabled || c.whatsapp.enabled || this.telegram.hasUpdateWork() || this.telegramRelay.hasUpdateWork() || this.whatsapp.hasUpdateWork() || this.telegramLink.hasUpdateWork(); }

  readonly telegram: TelegramChannel;
  readonly telegramRelay: TelegramRelayChannel;
  readonly telegramLink: TelegramLinkFlow;
  readonly whatsapp: WhatsAppChannel;
  private telegramVerified = false;
  private whatsappVerified = false;
  private disposed = false;
  private deviceProofCache: DeviceProof | null = null;
  private controlTail: Promise<unknown> = Promise.resolve();
  private localEpoch = 0;
  private localFault = false;

  private control<T>(fn: () => Promise<T>): Promise<T> {
    const work = this.controlTail.then(fn);
    this.controlTail = work.catch(() => undefined);
    return work;
  }

  private async saveLocal(fn: (cfg: PersonalConfig['channels']['telegram']) => void): Promise<PersonalConfig> {
    try {
      const result = await this.deps.store.updateChannelStrict('telegram', fn);
      this.deps.onEvent?.();
      return result;
    }
    catch (error) {
      if (error instanceof PersonalValidationError && error.code !== 'persistence') throw error;
      this.localFault = true;
      // Invalidate immediately; do not await the poll loop from its own save.
      void this.telegram.stop();
      throw new PersonalValidationError('persistence', 'Telegram is paused because its local state could not be saved. Restart MuxCode after resolving storage.');
    }
  }

  constructor(private readonly deps: PersonalChannelsDeps) {
    const cfg = () => this.deps.store.config();
    this.telegram = new TelegramChannel({
      store: deps.store,
      runtime: deps.runtime,
      token: () => this.deps.vault.retrieve(cfg().channels.telegram.local?.credentialKey ?? KEY_TELEGRAM),
      cfg: () => cfg().channels.telegram,
      saveCfg: (fn) => this.saveLocal(fn),
      setError: (msg) => this.saveLocal((c) => {
        c.lastError = msg;
      }).then(() => this.deps.onEvent?.()),
      fetchImpl: deps.fetchImpl,
      pollIntervalMs: deps.relayPollIntervalMs,
      onStateChanged: () => this.deps.onEvent?.(),
      onTurnSettled: () => this.deps.onEvent?.(),
    });
    const deviceProof = (): Promise<DeviceProof> => {
      if (this.deviceProofCache !== null) return Promise.resolve(this.deviceProofCache);
      const telegram = cfg().channels.telegram;
      return ensureDeviceProof(deps.vault, { allowCreate: !telegram.shared && !telegram.link }).then((p) => {
        this.deviceProofCache = p;
        return p;
      });
    };
    this.telegramRelay = new TelegramRelayChannel({
      store: deps.store,
      runtime: deps.runtime,
      cfg: () => cfg().channels.telegram,
      saveCfg: (fn) => this.deps.store.updateChannel('telegram', fn),
      setError: (msg) => this.deps.store.updateChannel('telegram', (c) => {
        c.lastError = msg;
      }).then(() => this.deps.onEvent?.()),
      relayUrl: () => deps.relayUrl?.() ?? null,
      deviceProof,
      fetchImpl: deps.fetchImpl,
      onTurnSettled: () => this.deps.onEvent?.(),
      pollIntervalMs: deps.relayPollIntervalMs,
    });
    this.telegramLink = new TelegramLinkFlow({
      cfg: () => cfg().channels.telegram,
      saveCfg: (fn) => this.deps.store.updateChannel('telegram', fn),
      relayUrl: () => deps.relayUrl?.() ?? null,
      deviceProof,
      openExternal: (url) => deps.openExternal?.(url),
      fetchImpl: deps.fetchImpl,
      onEvent: () => this.deps.onEvent?.(),
      onLinked: () => {
        if (cfg().channels.telegram.enabled) this.telegramRelay.start();
      },
      pollIntervalMs: deps.relayPollIntervalMs,
    });
    this.whatsapp = new WhatsAppChannel({
      store: deps.store,
      runtime: deps.runtime,
      accessToken: () => this.deps.vault.retrieve(KEY_WA_TOKEN),
      appSecret: () => this.deps.vault.retrieve(KEY_WA_APP),
      verifyToken: () => this.deps.vault.retrieve(KEY_WA_VERIFY),
      cfg: () => cfg().channels.whatsapp as PersonalConfig['channels']['whatsapp'],
      saveCfg: (fn) => this.deps.store.updateChannel('whatsapp', (c) => fn(c as PersonalConfig['channels']['whatsapp'])),
      setError: (msg) => this.deps.store.updateChannel('whatsapp', (c) => {
        c.lastError = msg;
      }).then(() => this.deps.onEvent?.()),
      fetchImpl: deps.fetchImpl,
      onTurnSettled: () => this.deps.onEvent?.(),
    });
  }

  /** Boot: restart adapters that were enabled when the app last ran. Called
   * once at startup — the unref'd poll keeps no process alive by itself.
   * Also resumes any in-flight link transaction bounded by its TTL. */
  async start(): Promise<void> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    await this.deps.store.snapshot();
    if (this.disposed) return;
    await this.deps.prepareVault?.();
    if (this.disposed) return;
    const cfg = this.deps.store.config();
    if (cfg.channels.telegram.enabled && (cfg.channels.telegram.local || this.deps.relayUrl?.()))
      await this.enableChannel('telegram', true).catch(() => undefined);
    if (cfg.channels.whatsapp.enabled) await this.enableChannel('whatsapp', true).catch(() => undefined);
    if (this.deps.relayUrl?.()) this.telegramLink.resume();
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.localEpoch++;
    this.telegramLink.dispose();
    await this.telegram.stop().catch(() => undefined);
    await this.telegramRelay.stop().catch(() => undefined);
    this.whatsapp.running = false;
  }

  private async setError(channel: 'telegram' | 'whatsapp', msg: string | null): Promise<void> {
    await this.deps.store.updateChannel(channel, (c) => {
      c.lastError = msg;
    });
    this.deps.onEvent?.();
  }

  /** Store a channel credential in the vault — the only place secrets go. */
  async setTelegramToken(token: string): Promise<{ username: string }> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    const clean = token.trim();
    if (!/^\d{5,16}:[A-Za-z0-9_-]{20,150}$/.test(clean)) throw new PersonalValidationError('invalid-input', 'That does not look like a Telegram bot token.');
    const epoch = ++this.localEpoch;
    return await (this.control(async () => {
      await this.deps.prepareVault?.();
      const me = await this.telegram.verify(clean).catch((e) => {
        const webhook = e instanceof Error && /webhook/i.test(e.message);
        throw new PersonalValidationError('channel-setup-required', webhook
          ? 'This bot has an active webhook. It was left unchanged. Use a new BotFather bot or ask its operator to remove the webhook first.'
          : 'The bot could not be verified. Check the token and Internet connection. Your current bot was not changed.');
      });
      if (this.disposed || epoch !== this.localEpoch) throw new PersonalValidationError('cancelled', 'Setup was cancelled.');
      const prior = this.deps.store.config().channels.telegram;
      const sameBot = prior.local?.botId === me.id;
      const key = 'tg' + [...randomBytes(10).toString('hex')].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
      // Fresh immutable slot: a rejected candidate can never overwrite A.
      await this.deps.vault.store(key, clean);
      if (await this.deps.vault.retrieve(key) !== clean) throw new PersonalValidationError('persistence', 'The encrypted bot token could not be verified.');
      if (this.disposed || epoch !== this.localEpoch) throw new PersonalValidationError('cancelled', 'Setup was cancelled.');
      await this.telegram.stop();
      await this.telegramRelay.stop();
      this.telegramLink.dispose();
      const generation = randomBytes(16).toString('hex');
      await this.saveLocal(c => {
        if (this.disposed || epoch !== this.localEpoch) throw new PersonalValidationError('cancelled', 'Setup was cancelled.');
        c.transport = 'direct';
        c.local = { botId: me.id, botUsername: me.username, credentialKey: key, generation,
          requiredOwnerId: prior.local?.requiredOwnerId ?? (prior.transport === 'shared' ? prior.shared?.telegramUserId : prior.paired?.id.split(':')[1]) ?? null,
          pairedAfter: sameBot ? prior.local!.pairedAfter : Math.floor(Date.now() / 1000),
          pairExpiresAt: null, seen: sameBot ? prior.local!.seen : {} };
        c.paired = sameBot ? prior.paired : null;
        c.cursor = sameBot ? prior.cursor : null;
        c.pairingCode = null; c.pairingLink = null; c.pendingPair = null;
        c.enabled = true; c.lastError = null;
      });
      this.localFault = false;
      this.telegramVerified = true;
      this.telegram.botUsername = me.username;
      this.telegram.start();
      this.deps.onEvent?.();
      return me;
    }));
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  async setWhatsAppCredentials(input: { phoneNumberId: string; accessToken: string; appSecret: string; verifyToken: string }): Promise<{ phone: string | null }> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    const phoneNumberId = input.phoneNumberId.trim();
    if (!/^\d{5,32}$/.test(phoneNumberId)) throw new PersonalValidationError('invalid-input', 'Phone number ID must be the numeric Meta phone_number_id.');
    const accessToken = input.accessToken.trim();
    const appSecret = input.appSecret.trim();
    const verifyToken = input.verifyToken.trim();
    if (accessToken.length < 20 || appSecret.length < 16 || verifyToken.length < 8)
      throw new PersonalValidationError('invalid-input', 'Credentials are too short to be valid.');
    await this.deps.vault.store(KEY_WA_TOKEN, accessToken);
    await this.deps.vault.store(KEY_WA_APP, appSecret);
    await this.deps.vault.store(KEY_WA_VERIFY, verifyToken);
    await this.deps.store.updateChannel('whatsapp', (c) => {
      (c as PersonalConfig['channels']['whatsapp']).phoneNumberId = phoneNumberId;
    });
    const status = await this.whatsapp.verify().catch((e) => {
      throw new PersonalValidationError('invalid-input', `Meta rejected the credentials (${e instanceof Error ? e.message : 'unknown'}).`);
    });
    this.whatsappVerified = true;
    return await (status);
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /** Mint a short-lived pairing code the owner sends to the bot (direct
   * mode fallback — advanced setup only). */
  async mintPairing(channel: 'telegram' | 'whatsapp'): Promise<{ code: string; expiresAt: string }> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (channel === 'telegram') throw new PersonalValidationError('unsupported', 'Use Open pairing link to pair your private Telegram account.');
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
    return await (this.deps.store.mintPairingCode(channel, code, expiresAt));
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /** MODE D deep link: mint a one-shot /start payload and open the bot
   * chat host-side. Binding still needs desktop pair-confirm — the link is
   * a bearer hint, not a grant. */
  async mintDeepLink(): Promise<{ expiresAt: string }> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (this.deps.openExternal === undefined)
      throw new PersonalValidationError('unsupported', 'Opening external links is not available in this build.');
    const epoch = this.localEpoch;
    return await (this.control(async () => {
    const local = this.deps.store.config().channels.telegram.local;
    if (!local || this.localFault) throw new PersonalValidationError('channel-setup-required', 'Set up your bot first.');
    const bot = local.botUsername;
    const payload = `ml_${randomBytes(20).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + DEEPLINK_TTL_MS).toISOString();
    await this.telegram.stop();
    await this.saveLocal((c) => {
      if (epoch !== this.localEpoch || c.local?.generation !== local.generation) throw new PersonalValidationError('cancelled', 'Bot changed.');
      c.pairingLink = { payload, expiresAt };
      c.local.pairExpiresAt = expiresAt;
      c.pendingPair = null;
      c.enabled = true;
      c.lastError = null;
    });
    this.telegram.start();
    if (epoch === this.localEpoch) await this.deps.openExternal!(`https://t.me/${encodeURIComponent(bot)}?start=${encodeURIComponent(payload)}`);
    this.deps.onEvent?.();
    return { expiresAt };
    }));
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /** Confirm the pending sender identity into a durable pairing. The device
   * that minted the link/code approves it — bearer material alone never
   * binds. */
  async pairConfirm(channel: 'telegram' | 'whatsapp'): Promise<PersonalConfig> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (channel === 'telegram' && this.deps.store.config().channels.telegram.local) {
      const epoch = this.localEpoch;
      return await (this.control(async () => {
        const current = this.deps.store.config().channels.telegram;
        const pending = current.pendingPair;
        const local = current.local!;
        if (this.localFault || !pending || !current.enabled || !local.pairExpiresAt || Date.parse(local.pairExpiresAt) <= Date.now())
          throw new PersonalValidationError('expired', 'Pairing expired. Open a new pairing link.');
        const ids = pending.candidateId.split(':');
        if (ids.length !== 2 || ids[0] !== ids[1] || !/^[1-9]\d{0,15}$/.test(ids[0]!) || (local.requiredOwnerId && local.requiredOwnerId !== ids[1]))
          throw new PersonalValidationError('invalid-input', 'That is not the paired owner account.');
        const result = await this.saveLocal(c => {
          if (epoch !== this.localEpoch || c.local?.generation !== local.generation || c.pendingPair?.candidateId !== pending.candidateId || !c.enabled)
            throw new PersonalValidationError('cancelled', 'Pairing changed.');
          c.paired = { id: pending.candidateId, label: pending.label, pairedAt: new Date().toISOString() };
          c.local.requiredOwnerId = ids[1]!; c.local.pairedAfter = Math.floor(Date.now() / 1000);
          c.local.pairExpiresAt = null; c.pendingPair = null; c.pairingCode = null; c.pairingLink = null;
        });
        this.deps.onEvent?.();
        return result;
      }));
    }
    const cfg = this.deps.store.config().channels[channel];
    const pending = cfg.pendingPair ?? null;
    if (pending === null) throw new PersonalValidationError('not-found', 'No pending identity to confirm.');
    const paired = await this.deps.store.updateChannel(channel, (c) => {
      c.paired = { id: pending.candidateId, label: pending.label, pairedAt: new Date().toISOString() };
      c.pendingPair = null;
      c.pairingCode = null;
      c.pairingLink = null;
    });
    this.deps.onEvent?.();
    if (channel === 'telegram') {
      const chatId = pending.candidateId.split(':')[0];
      if (chatId !== undefined && chatId !== '')
        await this.telegram.send(chatId, 'Paired. This Telegram chat now talks to your Personal MuxBot.').catch(() => undefined);
    }
    return await (paired);
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /** Cancel a pending sender identity without binding. */
  async pairDismiss(channel: 'telegram' | 'whatsapp'): Promise<PersonalConfig> {
    if (channel === 'telegram' && this.deps.store.config().channels.telegram.local) return this.linkCancel();
    const cfg = await this.deps.store.updateChannel(channel, (c) => {
      c.pendingPair = null;
    });
    this.deps.onEvent?.();
    return cfg;
  }

  // ── Shared-mode product link (MODE P) ───────────────────────────────────
  async linkBegin(): Promise<{ expiresAt: string }> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (!this.deps.relayUrl?.()) throw new PersonalValidationError('unsupported', 'Shared Telegram linking is not available in this build. Use Set up my bot for local Telegram access.');
    const res = await this.telegramLink.begin();
    return await (res);
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  async linkConfirm(): Promise<PersonalConfig> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    await this.telegramLink.confirm();
    return await (this.deps.store.config());
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  async linkCancel(): Promise<PersonalConfig> {
    if (!this.deps.relayUrl?.() && !this.deps.store.config().channels.telegram.local) {
      this.localEpoch++;
      return this.deps.store.config();
    }
    if (this.deps.store.config().channels.telegram.local) {
      this.localEpoch++;
      const stopped = this.telegram.stop();
      return this.control(async () => {
        await stopped;
        const result = await this.saveLocal(c => { c.pendingPair = null; c.pairingLink = null; c.pairingCode = null;
          if (c.local) c.local.pairExpiresAt = null;
          if (!c.paired) c.enabled = false;
        });
        if (result.channels.telegram.enabled && !this.localFault) this.telegram.start();
        this.deps.onEvent?.(); return result;
      });
    }
    await this.telegramLink.cancel();
    return this.deps.store.config();
  }

  /** Host opens the bound bot chat (or the pending deep link). */
  async openChat(channel: 'telegram' | 'whatsapp'): Promise<{ opened: true }> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (channel !== 'telegram') throw new PersonalValidationError('unsupported', 'Open chat is Telegram-only.');
    if (this.deps.openExternal === undefined)
      throw new PersonalValidationError('unsupported', 'Opening external links is not available in this build.');
    const cfg = this.deps.store.config().channels.telegram;
    const link = cfg.link;
    if (link !== null && link !== undefined && link.status === 'start-chat' && typeof link.chatUrl === 'string') {
      await this.deps.openExternal(link.chatUrl);
      return await ({ opened: true });
    }
    const bot = cfg.transport === 'direct' ? cfg.local?.botUsername ?? this.telegram.botUsername : cfg.shared?.botUsername;
    if (bot === null || bot === undefined) {
      if (cfg.transport !== 'shared' && (await this.deps.vault.retrieve(KEY_TELEGRAM)) !== null) {
        await this.telegram.verify().catch(() => undefined);
      }
      const u = this.telegram.botUsername;
      if (u === null) throw new PersonalValidationError('channel-setup-required', 'No bot chat is available yet — connect or link first.');
      await this.deps.openExternal(`https://t.me/${encodeURIComponent(u)}`);
      return await ({ opened: true });
    }
    await this.deps.openExternal(`https://t.me/${encodeURIComponent(bot)}`);
    return await ({ opened: true });
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  async bindBot(channel: 'telegram' | 'whatsapp', botId: string | null): Promise<PersonalConfig> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (channel === 'telegram' && this.deps.store.config().channels.telegram.local) {
      const stopped = this.telegram.stop();
      return await (this.control(async () => {
      await stopped;
      const result = await this.saveLocal(c => { c.botId = botId; });
      if (result.channels.telegram.enabled && !this.localFault) this.telegram.start();
      this.deps.onEvent?.(); return result;
      }));
    }
    return await (this.deps.store.updateChannel(channel, (c) => {
      c.botId = botId;
    }));
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  async enableChannel(channel: 'telegram' | 'whatsapp', on: boolean): Promise<PersonalConfig> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    const current = this.deps.store.config().channels[channel];
    if (channel === 'telegram' && current.local) {
      if (!on) this.localEpoch++;
      const stopped = this.telegram.stop();
      return await (this.control(async () => {
      if (on && this.localFault) throw new PersonalValidationError('persistence', 'Restart MuxCode after resolving storage.');
      await stopped;
      if (on) {
        await this.deps.prepareVault?.();
        // The adapter verifies identity and webhook state before polling.
        // Keeping this inside its loop lets startup recover from outages.
      }
      const result = await this.saveLocal(c => { c.enabled = on; c.lastError = null; });
      if (on) this.telegram.start();
      this.deps.onEvent?.(); return result;
      }));
    }
    const tgShared = channel === 'telegram' && (current.transport ?? 'direct') === 'shared';
    if (on && channel === 'telegram' && !tgShared) {
      const token = await this.deps.vault.retrieve(KEY_TELEGRAM);
      if (token === null) throw new PersonalValidationError('invalid-input', 'Connect a Telegram bot token first.');
    }
    if (on && tgShared && (current.shared === null || current.shared === undefined))
      throw new PersonalValidationError('channel-setup-required', 'Link Telegram first — press Connect Telegram.');
    if (on && channel === 'whatsapp') {
      const token = await this.deps.vault.retrieve(KEY_WA_TOKEN);
      const cfg = this.deps.store.config().channels.whatsapp;
      if (token === null || cfg.phoneNumberId === null) throw new PersonalValidationError('invalid-input', 'Connect Meta Cloud API credentials first.');
    }
    const cfg = await this.deps.store.updateChannel(channel, (c) => {
      c.enabled = on;
      c.lastError = null;
    });
    if (channel === 'telegram') {
      if (tgShared) {
        if (on) this.telegramRelay.start();
        else await this.telegramRelay.stop();
      } else if (on) this.telegram.start();
      else await this.telegram.stop();
    } else {
      this.whatsapp.running = on; // inbound lives behind the external relay
    }
    this.deps.onEvent?.();
    return await (cfg);
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /** Revoke everything: unpair, disable, drop the credential/binding. The
   * product bot token (relay-side) is NEVER touched — customer disconnect
   * revokes only this device's binding. */
  async disconnect(channel: 'telegram' | 'whatsapp'): Promise<PersonalConfig> {
    if (channel === 'telegram' && this.deps.store.config().channels.telegram.local) {
      this.localEpoch++;
      const stopped = this.telegram.stop();
      return this.control(async () => {
        await stopped;
        const key = this.deps.store.config().channels.telegram.local?.credentialKey;
        const result = await this.saveLocal(c => {
          c.enabled = false; c.paired = null; c.local = null; c.cursor = null;
          c.pairingCode = null; c.pairingLink = null; c.pendingPair = null; c.lastError = null; c.transport = 'direct';
        });
        if (key) await this.deps.vault.remove(key).catch(() => undefined);
        this.deps.onEvent?.(); return result;
      });
    }
    if (channel === 'telegram') {
      const t = this.deps.store.config().channels.telegram;
      if ((t.transport ?? 'direct') === 'shared') {
        await this.telegramRelay.stop().catch(() => undefined);
        await this.telegramRelay.revoke().catch(() => undefined);
        this.telegramRelay.invalidate();
        await this.telegramLink.dispose();
      } else {
        await this.telegram.stop().catch(() => undefined);
        await this.deps.vault.remove(KEY_TELEGRAM);
      }
      this.telegramVerified = false;
    } else {
      this.whatsapp.running = false;
      for (const k of [KEY_WA_TOKEN, KEY_WA_APP, KEY_WA_VERIFY]) await this.deps.vault.remove(k);
      this.whatsappVerified = false;
    }
    const cfg = await this.deps.store.updateChannel(channel, (c) => {
      c.enabled = false;
      c.paired = null;
      c.pairingCode = null;
      c.pendingPair = null;
      c.link = null;
      c.shared = null;
      c.pairingLink = null;
      c.cursor = null;
      c.lastError = null;
      if (channel === 'telegram') c.transport = 'shared';
      if (channel === 'whatsapp') (c as PersonalConfig['channels']['whatsapp']).phoneNumberId = null;
    });
    this.deps.onEvent?.();
    return cfg;
  }

  /** Unpair only — the credential/binding stays, access revoked. */
  async unpair(channel: 'telegram' | 'whatsapp'): Promise<PersonalConfig> {
    if (channel === 'telegram' && this.deps.store.config().channels.telegram.local) return this.disconnect(channel);
    if (channel === 'telegram' && (this.deps.store.config().channels.telegram.transport ?? 'direct') === 'shared')
      return this.disconnect('telegram'); // shared pairing IS the binding
    const cfg = await this.deps.store.updateChannel(channel, (c) => {
      c.paired = null;
      c.pairingCode = null;
      c.pendingPair = null;
      c.pairingLink = null;
    });
    this.deps.onEvent?.();
    return cfg;
  }

  /** Bounded test message to the paired peer only — never to arbitrary ids. */
  async sendTest(channel: 'telegram' | 'whatsapp'): Promise<{ sent: boolean }> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    const cfg = this.deps.store.config().channels[channel];
    if (cfg.paired === null) throw new PersonalValidationError('invalid-input', 'Pair an owner first.');
    if (channel === 'telegram' && (cfg.transport ?? 'direct') === 'shared') {
      const okSend = await this.telegramRelay.sendTest();
      if (!okSend) throw new PersonalValidationError('channel-setup-required', 'The relay did not accept the test message.');
      return await ({ sent: true });
    }
    const target = channel === 'telegram' ? cfg.paired.id.split(':')[0]! : cfg.paired.id;
    const text = `MuxCode · Personal MuxBot test — ${new Date().toISOString()}`;
    if (channel === 'telegram') await this.telegram.send(target, text);
    else await this.whatsapp.send(target, text);
    return await ({ sent: true });
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /**
   * Explicit desktop-initiated delivery: send an EXISTING conversation
   * message (a selected result/report) to the already-paired owner peer on
   * one channel. The renderer supplies only ids — the host resolves the
   * bounded message text itself, so no arbitrary payload can be smuggled
   * out and no internal file/data path is reachable. Every attempt is
   * audited on the message row (pending → sent/failed).
   */
  async deliverMessage(
    channel: 'telegram' | 'whatsapp',
    botId: string,
    messageId: string,
  ): Promise<{ sent: true }> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    const cfg = this.deps.store.config().channels[channel];
    const directCurrent = (): boolean => {
      const live = this.deps.store.config().channels.telegram;
      return !this.localFault && live.enabled && live.transport === 'direct' &&
        !!cfg.local && live.local?.generation === cfg.local.generation &&
        live.local.botId === cfg.local.botId &&
        live.local.credentialKey === cfg.local.credentialKey && live.paired?.id === cfg.paired?.id && live.botId === cfg.botId;
    };
    if (cfg.paired === null)
      throw new PersonalValidationError('channel-setup-required', 'Pair an owner first — set up the channel under Connections.');
    const tgShared = channel === 'telegram' && (cfg.transport ?? 'direct') === 'shared';
    if (channel === 'telegram' && !tgShared && (await this.deps.vault.retrieve(cfg.local?.credentialKey ?? KEY_TELEGRAM)) === null)
      throw new PersonalValidationError('channel-setup-required', 'Connect a Telegram bot token first.');
    if (tgShared && (cfg.shared === null || cfg.shared === undefined))
      throw new PersonalValidationError('channel-setup-required', 'Link Telegram first — press Connect Telegram.');
    if (channel === 'whatsapp') {
      const w = cfg as PersonalConfig['channels']['whatsapp'];
      if (w.phoneNumberId === null || (await this.deps.vault.retrieve(KEY_WA_TOKEN)) === null)
        throw new PersonalValidationError('channel-setup-required', 'Connect Meta Cloud API credentials first.');
    }
    const data = await this.deps.store.snapshot();
    if (channel === 'telegram' && !tgShared && !directCurrent())
      throw new PersonalValidationError('cancelled', 'The Telegram connection changed before delivery.');
    const message = data.conversations
      .find((c) => c.botId === botId)
      ?.messages.find((m) => m.id === messageId);
    if (message === undefined || (message.role !== 'assistant' && message.role !== 'user'))
      throw new PersonalValidationError('not-found', 'That message cannot be delivered.');
    if (message.localOnlyHistory) throw new PersonalValidationError('permission', 'This historical message is available only on this device because its data source cannot be verified.');
    const text = message.text.trim();
    if (text === '') throw new PersonalValidationError('invalid-input', 'Nothing to deliver.');
    const emit = () => this.deps.onEvent?.();
    // Shared mode: relay resolves the chat from the device-scoped binding —
    // no chat id needed on this side.
    const target = tgShared ? (cfg.shared?.bindingId ?? '') : channel === 'telegram' ? cfg.paired.id.split(':')[0]! : cfg.paired.id;
    await this.deps.store.markDelivery(botId, messageId, { channel, target, state: 'pending' }).catch(() => undefined);
    emit();
    if (tgShared) {
      const r = await this.telegramRelay.sendOutcome(cfg.shared?.bindingId ?? '', text);
      await this.deps.store.markDelivery(botId, messageId, { channel, target, state: r.state, at: new Date().toISOString() }).catch(() => undefined);
      emit();
      if (r.state !== 'sent')
        throw new PersonalValidationError(r.state === 'uncertain' ? 'delivery-uncertain' : 'send-failed',
          r.state === 'uncertain' ? 'Delivery is uncertain — Telegram may have received it. Check the chat before resending.' : 'Delivery failed.');
      return await ({ sent: true });
    }
    try {
      if (channel === 'telegram') {
        const r = await this.telegram.sendOutcome(target, text, directCurrent);
        if (r.state !== 'sent') {
          await this.deps.store.markDelivery(botId, messageId, { channel, target, state: r.state, at: new Date().toISOString() }).catch(() => undefined);
          emit();
          throw new PersonalValidationError(r.state === 'uncertain' ? 'delivery-uncertain' : 'send-failed',
            r.state === 'uncertain' ? 'Delivery is uncertain — Telegram may have received it. Check the chat before resending.' : 'Delivery failed.');
        }
      } else await this.whatsapp.send(target, text);
    } catch (e) {
      if (!(e instanceof PersonalValidationError)) {
        await this.deps.store.markDelivery(botId, messageId, { channel, target, state: 'failed', at: new Date().toISOString() }).catch(() => undefined);
        emit();
      }
      throw e;
    }
    await this.deps.store.markDelivery(botId, messageId, { channel, target, state: 'sent', at: new Date().toISOString() }).catch(() => undefined);
    emit();
    return await ({ sent: true });
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /** Renderer-facing honest status — secrets never cross this view. */
  async view(): Promise<PersonalConnectivityView> {
    const cfg = this.deps.store.config();
    const [tgToken, waToken] = await Promise.all([cfg.channels.telegram.local ? this.deps.vault.retrieve(cfg.channels.telegram.local.credentialKey) : Promise.resolve(null), this.deps.vault.retrieve(KEY_WA_TOKEN)]);
    const t = cfg.channels.telegram;
    const w = cfg.channels.whatsapp;
    const available = !!t.local || !!this.deps.relayUrl?.();
    return {
      web: { enabled: cfg.web.enabled },
      files: { enabled: cfg.files.enabled, roots: cfg.files.roots },
      channels: {
        telegram: {
          local: t.local ? { botId: t.local.botId, botUsername: t.local.botUsername } : null,
          enabled: t.enabled,
          credentialSet: available && ((t.transport ?? 'direct') === 'shared' ? (t.shared ?? null) !== null : tgToken !== null),
          connected:
            (t.transport ?? 'direct') === 'shared'
              ? this.telegramRelay.isRunning() && t.lastError === null
              : this.telegram.isConnected() && t.lastError === null,
          paired: available ? t.paired : null,
          botId: t.botId,
          pairingCode: t.pairingCode,
          lastError: this.localFault ? 'Telegram paused: local storage needs attention. Restart MuxCode after resolving storage.' : t.local && t.lastError ? localTelegramError(t.lastError) : t.lastError,
          runtime:
            (t.transport ?? 'direct') === 'shared'
              ? this.telegramRelay.isRunning() ? 'polling' : t.lastError !== null ? 'error' : 'idle'
              : this.telegram.isRunning() ? 'polling' : t.lastError !== null ? 'error' : 'idle',
          transport: t.transport ?? 'direct',
          relayConfigured: (this.deps.relayUrl?.() ?? null) !== null,
          link:
            t.link !== null && t.link !== undefined
              ? { txId: t.link.txId, status: t.link.status, expiresAt: t.link.expiresAt, identity: t.link.identity, failReason: t.link.failReason }
              : null,
          pendingPair: t.pendingPair ?? null,
          shared: t.shared ?? null,
          pairingLinkReady:
            t.pairingLink !== null && t.pairingLink !== undefined && Date.parse(t.pairingLink.expiresAt) > Date.now(),
        },
        whatsapp: {
          enabled: w.enabled,
          credentialSet: waToken !== null && w.phoneNumberId !== null,
          connected: this.whatsappVerified && w.phoneNumberId !== null,
          paired: w.paired,
          botId: w.botId,
          pairingCode: w.pairingCode,
          lastError: w.lastError,
          runtime: w.enabled && this.whatsapp.running ? 'webhook-listening' : w.lastError !== null ? 'error' : 'idle',
          phoneNumberId: w.phoneNumberId,
          webhookPath: w.webhookPath,
        },
      },
    };
  }
}
