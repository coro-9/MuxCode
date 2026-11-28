#!/usr/bin/env node
/**
 * Deployable entrypoint — product-owner side only. Reads env, builds the
 * service, starts the HTTP listener (and the long poller when no webhook
 * secret is configured).
 *
 *   MUX_BOT_TOKEN         product bot token (@BotFather) — relay-side only
 *   MUX_OIDC_CLIENT_ID    Telegram Login/OIDC client id
 *   MUX_OIDC_CLIENT_SECRET Telegram OIDC client secret
 *   MUX_PUBLIC_URL        https base of this relay (e.g. https://relay.example.com)
 *   MUX_BOT_USERNAME      optional; auto-resolved via getMe when unset
 *   MUX_WEBHOOK_SECRET    optional; when set, Telegram webhook mode is used
 *                        (POST /v1/hook/<secret>), long polling stays off
 *   MUX_STORE_FILE        optional JSON persistence file (atomic writes)
 *   MUX_PORT / MUX_HOST   listener bind (default 8787 / 127.0.0.1 — put TLS
 *                        termination in front for production)
 */

import { RelayStore } from './store.js';
import { OidcClient } from './oidc.js';
import { startPoller } from './telegram.js';
import { MuxRelayService } from './service.js';
import { appendFileSync } from 'node:fs';
import { listen } from './server.js';

const env = (k: string): string | null => {
  const v = process.env[k];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
};

const required = (k: string): string => {
  const v = env(k);
  if (v === null) {
    console.error(`mux-relay: missing required env ${k}`);
    process.exit(2);
  }
  return v;
};

async function main(): Promise<void> {
  const botToken = required('MUX_BOT_TOKEN');
  const publicUrl = required('MUX_PUBLIC_URL');
  if (!/^https:\/\//.test(publicUrl)) {
    console.error('mux-relay: MUX_PUBLIC_URL must be https://');
    process.exit(2);
  }
  // Sanitized access/diagnostic log — appended file so post-mortems can prove
  // which routes were hit without ever recording secrets or query values.
  const accessLogPath = env('MUX_ACCESS_LOG');
  const log = accessLogPath
    ? (line: string) => {
        appendFileSync(accessLogPath, `${new Date().toISOString()} ${line}\n`);
      }
    : undefined;
  const store = new RelayStore(
    env('MUX_STORE_FILE'),
    log ? (e) => log(`store_flush_error=${String(e)}`) : null,
  );
  // OIDC creds arrive at the owner-setup step; until then the relay serves
  // every non-OIDC route and /go honestly 503s (see service guard below).
  const oidcConfigured = env('MUX_OIDC_CLIENT_ID') !== null && env('MUX_OIDC_CLIENT_SECRET') !== null;
  const oidc = new OidcClient({
    clientId: env('MUX_OIDC_CLIENT_ID') ?? 'pending-setup',
    clientSecret: env('MUX_OIDC_CLIENT_SECRET') ?? 'pending-setup',
    redirectUri: `${publicUrl.replace(/\/+$/, '')}/v1/oidc/callback`,
    enabled: oidcConfigured,
  });
  const service = new MuxRelayService({
    store,
    oidc,
    telegram: { token: botToken },
    publicUrl,
    botUsername: env('MUX_BOT_USERNAME'),
    webhookSecret: env('MUX_WEBHOOK_SECRET'),
  });
  const port = Number(env('MUX_PORT') ?? 8787);
  const host = env('MUX_HOST') ?? '127.0.0.1';
  const { url } = await listen(service, port, host, log ? { log } : undefined);
  let poller: { stop: () => void } | null = null;
  if (env('MUX_WEBHOOK_SECRET') === null) {
    poller = startPoller({
      token: botToken,
      loadCursor: () => store.updateCursor(),
      saveCursor: (c) => store.setUpdateCursor(c),
      onUpdate: (u) => service.ingestUpdate(u),
    });
  }
  console.log(`mux-relay listening on ${url} (public: ${publicUrl}, mode: ${poller ? 'poll' : 'webhook'}, oidc: ${oidcConfigured ? 'configured' : 'pending-owner-setup'})`);
  const shutdown = () => {
    poller?.stop();
    void store.flush();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if ((process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/main.js'))
  void main();
