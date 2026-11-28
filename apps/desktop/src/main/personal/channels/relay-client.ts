// Thin client for the owner-operated Mux Telegram relay. The desktop holds a
// VAULT-STORED device proof (tgdevicekey) — the relay authenticates it via
// `x-mux-device-id` + `x-mux-device-proof` over HTTPS. No bot token, OIDC
// secret, or customer credential ever exists on this side of the wire; the
// relay owns the single Telegram consumer for shared mode.

import { randomBytes } from 'node:crypto';
import type { PluginVault } from '../../plugins/vault.js';

export const DEVICE_KEY = 'tgdevicekey';
const REQUEST_TIMEOUT_MS = 15_000;

export interface DeviceProof {
  readonly deviceId: string;
  readonly secret: string;
}

/** Reuse the stable installation identity. A read/decryption failure is never
 * evidence of absence. Creation requires explicit first-link admission. */
export async function ensureDeviceProof(vault: PluginVault, options: { allowCreate: boolean } = { allowCreate: false }): Promise<DeviceProof> {
  const existing = await vault.retrieve(DEVICE_KEY);
  if (existing !== null) {
    const sep = existing.indexOf(':');
    if (sep > 0 && existing.length - sep > 24)
      return { deviceId: existing.slice(0, sep), secret: existing.slice(sep + 1) };
    throw new Error('TELEGRAM_IDENTITY_INVALID');
  }
  if (!options.allowCreate) throw new Error('TELEGRAM_IDENTITY_MISSING');
  const proof: DeviceProof = {
    deviceId: `dev_${randomBytes(10).toString('base64url')}`,
    secret: randomBytes(32).toString('base64url'),
  };
  await vault.store(DEVICE_KEY, `${proof.deviceId}:${proof.secret}`);
  return proof;
}

export class RelayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'RelayError';
  }
}

export class RelayClient {
  private registered = false;
  constructor(
    private readonly baseUrl: string,
    private readonly device: DeviceProof,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    let url: URL;
    try { url = new URL(baseUrl); } catch { throw new RelayError(0, 'relay-invalid-url'); }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
        url.username || url.password || url.search || url.hash || url.pathname !== '/')
      throw new RelayError(0, 'relay-invalid-url');
  }

  /** Register the device once per process (idempotent server-side). */
  async ensureRegistered(label?: string): Promise<void> {
    if (this.registered) return;
    await this.raw('POST', '/v1/device/register', {
      deviceId: this.device.deviceId,
      deviceSecret: this.device.secret,
      deviceLabel: label,
    });
    this.registered = true;
  }

  async post<T = Record<string, unknown>>(path: string, body?: Record<string, unknown>): Promise<T> {
    return this.raw<T>('POST', path, body ?? {}, true);
  }

  private async raw<T>(method: string, path: string, body?: Record<string, unknown>, authed = false): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`${this.baseUrl.replace(/\/+$/, '')}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          ...(authed
            ? { 'x-mux-device-id': this.device.deviceId, 'x-mux-device-proof': this.device.secret }
            : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        credentials: 'omit',
      });
      const json = (await res.json().catch(() => null)) as
        | ({ ok?: boolean; error?: { code?: string; message?: string } } & Record<string, unknown>)
        | null;
      if (!res.ok || json?.ok !== true) {
        const code = typeof json?.error?.code === 'string' ? json.error.code : `http_${res.status}`;
        throw new RelayError(res.status, code, json?.error?.message);
      }
      return json as T;
    } finally {
      clearTimeout(timer);
    }
  }
}
