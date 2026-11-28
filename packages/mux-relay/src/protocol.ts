/**
 * Mux Relay — wire protocol + limits for the MuxCode Personal Telegram channel.
 *
 * The relay is an OWNER-OPERATED companion service: it holds the product bot
 * token + OIDC client secret, runs the sole Telegram consumer for shared-mode
 * customers, and brokers link transactions between a customer desktop and the
 * official Telegram Login/OIDC consent flow. Customers never see tokens.
 *
 * Device authentication: a device registers once (POST /v1/device/register)
 * with a locally generated secret; every subsequent request carries
 * `x-mux-device-id` + `x-mux-device-proof`. The relay stores only the secret
 * hash. Bearer-style proof over TLS is the V1 contract; do not downgrade to
 * plain HTTP outside localhost fixtures.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const RELAY_LIMITS = {
  MAX_BODY_BYTES: 128 * 1024,
  MAX_MESSAGE_BYTES: 64 * 1024,
  MAX_PENDING_PER_BINDING: 64,
  MAX_PENDING_BYTES_PER_BINDING: 512 * 1024,
  MAX_BINDINGS: 10_000,
  MAX_DEVICES: 50_000,
  MAX_LIVE_TRANSACTIONS: 2_000,
  MAX_SEEN_UPDATES: 100_000,
  // Telegram retains undelivered updates for 24 hours. Keep receipt IDs (no
  // content) for twice that interval; never evict an unexpired ID for space.
  SEEN_UPDATE_TTL_MS: 48 * 60 * 60_000,
  MAX_CHAT_ACTIONS_MIN: 60,
  MAX_SEND_MIN: 30,
  LINK_TTL_MS: 15 * 60_000,
  PENDING_TTL_MS: 24 * 60 * 60_000,
  BINDING_IDLE_TTL_MS: 0, // bindings are durable until revoked
  STATE_BYTES: 64,
  NONCE_BYTES: 24,
  PAYLOAD_BYTES: 20, // ≤64 chars base64url for Telegram deep-link start
  DEVICE_SECRET_BYTES: 32,
  MAX_LABEL_CHARS: 80,
} as const;

export type RelayErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'gone'
  | 'rate_limited'
  | 'upstream_unavailable'
  | 'internal';

export interface RelayError {
  error: { code: RelayErrorCode; message?: string; retryAfterMs?: number };
}

export const relayError = (
  code: RelayErrorCode,
  message?: string,
  retryAfterMs?: number,
): RelayError => ({ error: { code, message, retryAfterMs } });

export const ok = <T>(value: T): { ok: true } & T => ({ ok: true, ...value });

// ---------- ids / secrets ----------

export const randId = (prefix: string, bytes = 12): string =>
  `${prefix}_${randomBytes(bytes).toString('base64url')}`;

export const startPayload = (): string =>
  `ml_${randomBytes(RELAY_LIMITS.PAYLOAD_BYTES).toString('base64url')}`;

export const sha256 = (s: string): string =>
  createHash('sha256').update(s, 'utf8').digest('hex');

export const safeEqual = (a: string, b: string): boolean => {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};

// ---------- entities ----------

export type DeviceId = string;
export type BindingId = string;
export type TxId = string;

export interface RelayDevice {
  deviceId: DeviceId;
  secretHash: string;
  label: string | null;
  createdAt: string;
  lastSeenAt: string;
}

export type LinkTxStatus =
  | 'waiting' // authorize URL issued; awaiting OIDC callback
  | 'confirm' // OIDC identity obtained; awaiting desktop confirmation
  | 'start-chat' // desktop confirmed; awaiting Telegram /start payload
  | 'active' // bound
  | 'denied' // OIDC returned error
  | 'expired'
  | 'cancelled'
  | 'failed'; // upstream/validation failure

export interface LinkTransaction {
  txId: TxId;
  deviceId: DeviceId;
  /** Opaque caller-supplied bot reference (not a Telegram id). */
  botRef: string;
  state: string;
  nonce: string;
  pkceVerifier: string;
  startPayloadHash: string;
  startPayload: string; // cleared once binding activates
  status: LinkTxStatus;
  /** Telegram numeric user id after OIDC consent. */
  telegramUserId: string | null;
  telegramUsername: string | null;
  telegramName: string | null;
  bindingId: BindingId | null;
  denyReason: string | null;
  failCode: string | null;
  createdAt: number;
  expiresAt: number;
}

export type BindingState = 'pending-start' | 'active' | 'revoked';

export interface RelayBinding {
  bindingId: BindingId;
  deviceId: DeviceId;
  botRef: string;
  telegramUserId: string;
  telegramUsername: string | null;
  telegramName: string | null;
  chatId: string | null;
  startPayloadHash: string;
  /** Monotonic generation — bump on relink to invalidate stale sends. */
  generation: number;
  state: BindingState;
  createdAt: string;
  lastActivityAt: string;
  /** One-step flow: set once the welcome DM is confirmed sent (idempotency). */
  welcomeSentAt?: string | null;
}

export interface PendingDelivery {
  deliveryId: string;
  updateId: number;
  messageId: number;
  chatId: string;
  senderId: string;
  text: string;
  at: string;
}

export interface PendingQueue {
  records: PendingDelivery[];
  dropped: number; // honest overflow counter, never silent
}

// ---------- API payloads ----------

export interface LinkBeginRequest {
  botRef?: string;
  deviceLabel?: string;
}

export interface LinkBeginResponse {
  txId: TxId;
  /** Relay-local redirect hop — customer browser never sees device auth. */
  goUrl: string;
  expiresAt: string;
}

export type LinkStatusValue =
  | 'waiting'
  | 'confirm'
  | 'start-chat'
  | 'active'
  | 'denied'
  | 'expired'
  | 'cancelled'
  | 'failed';

export interface LinkStatusResponse {
  status: LinkStatusValue;
  expiresAt: string;
  identity?: { telegramUserId: string; name: string | null; username: string | null };
  /** Present once status === 'start-chat' — host opens it, not the renderer. */
  chatUrl?: string;
  botUsername?: string;
  bindingId?: string;
  reason?: string;
}

export interface PendingResponse {
  deliveries: PendingDelivery[];
  dropped: number;
}

export interface DeliveryOutcome {
  state: 'sent' | 'uncertain' | 'failed';
  messageId?: number;
  code?: string;
  retryAfterMs?: number;
}

export interface BindingStateResponse {
  state: BindingState;
  bindingId: BindingId;
  telegramUserId: string;
  telegramUsername: string | null;
  telegramName: string | null;
  botUsername: string | null;
  generation: number;
}

// ---------- validation helpers ----------

export const isNonEmptyStr = (v: unknown, max = RELAY_LIMITS.MAX_BODY_BYTES): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;

export const asBoundedLabel = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0
    ? v.slice(0, RELAY_LIMITS.MAX_LABEL_CHARS)
    : null;

export const parseDeviceAuth = (
  headers: Record<string, string | string[] | undefined>,
): { deviceId: string; proof: string } | null => {
  const id = headers['x-mux-device-id'];
  const proof = headers['x-mux-device-proof'];
  const ids = Array.isArray(id) ? id[0] : id;
  const ps = Array.isArray(proof) ? proof[0] : proof;
  if (!isNonEmptyStr(ids, 128) || !isNonEmptyStr(ps, 256)) return null;
  return { deviceId: ids, proof: ps };
};
