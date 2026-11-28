/**
 * Deterministic fixture fakes for the relay: an in-memory Telegram Bot API
 * (getMe/getUpdates/sendMessage/sendChatAction/setMessageReaction), an OIDC
 * token endpoint, and a real RSA-signed JWKS so signature validation is
 * exercised end-to-end — no network, no real Telegram traffic.
 */

import { generateKeyPairSync, createPublicKey, createSign } from 'node:crypto';
import type { JwkKey } from './oidc.js';
import type { TgUpdate } from './telegram.js';

export interface FixtureKey {
  kid: string;
  privateKey: string;
  jwk: JwkKey;
}

export const fixtureKey = (kid = 'fixture-1'): FixtureKey => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const jwk = {
    ...createPublicKey(publicKey).export({ format: 'jwk' }),
    kid,
    alg: 'RS256',
    use: 'sig',
  } as JwkKey;
  return { kid, privateKey, jwk };
};

export const signFixtureJwt = (
  key: FixtureKey,
  claims: Record<string, unknown>,
): string => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: key.kid, typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const s = createSign('RSA-SHA256').update(`${h}.${p}`).sign(key.privateKey).toString('base64url');
  return `${h}.${p}.${s}`;
};

export const fixtureJwks = (key: FixtureKey) => ({ keys: [key.jwk] });

export class FakeTelegramApi {
  sent: { chatId: string; text: string; replyTo?: number }[] = [];
  chatActions: string[] = [];
  reactions: { chatId: string; messageId: number; emoji: string }[] = [];
  updates: TgUpdate[] = [];
  updateSeq = 1;
  messageSeq = 100;
  failSend: 'uncertain' | 'error' | '429' | null = null;
  botId = 999000111;
  botUsername = 'mux_fixture_bot';

  userMessage(chatId: number, userId: number, text: string, username = 'fixtureuser'): void {
    this.updates.push({
      update_id: this.updateSeq++,
      message: {
        message_id: this.messageSeq++,
        chat: { id: chatId, type: 'private' },
        from: { id: userId, username, first_name: 'Fixture' },
        text,
      },
    });
  }

  /** fetch-compatible handler for both Bot API and OIDC endpoints. */
  handler(key: FixtureKey, oidc: { clientId: string; codes: Map<string, Record<string, unknown>> }) {
    return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const json = (v: unknown, status = 200) =>
        new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/.well-known/jwks.json')) return json(fixtureJwks(key));
      if (url.endsWith('/token')) {
        const params = new URLSearchParams(String(init?.body ?? ''));
        const code = params.get('code') ?? '';
        const claims = oidc.codes.get(code);
        if (!claims) return json({ error: 'invalid_grant' }, 400);
        return json({ id_token: signFixtureJwt(key, claims), access_token: 'fixture', token_type: 'Bearer' });
      }
      const m = /\/bot[^/]+\/(\w+)$/.exec(url);
      const method = m?.[1] ?? '';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      switch (method) {
        case 'getMe':
          return json({ ok: true, result: { id: this.botId, username: this.botUsername, is_bot: true } });
        case 'getUpdates': {
          const offset = Number(body.offset ?? 0);
          const out = this.updates.filter(u => u.update_id >= offset);
          return json({ ok: true, result: out });
        }
        case 'sendMessage': {
          if (this.failSend === 'uncertain') throw new Error('fixture transport drop');
          if (this.failSend === '429')
            return json({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 2 } }, 429);
          if (this.failSend === 'error') return json({ ok: false, error_code: 403, description: 'blocked' }, 403);
          this.sent.push({
            chatId: String(body.chat_id ?? ''),
            text: String(body.text ?? ''),
            replyTo: (body.reply_parameters as { message_id?: number } | undefined)?.message_id,
          });
          return json({ ok: true, result: { message_id: this.messageSeq++ } });
        }
        case 'sendChatAction':
          this.chatActions.push(String(body.chat_id ?? ''));
          return json({ ok: true, result: true });
        case 'setMessageReaction': {
          const r = (body.reaction as { emoji?: string }[] | undefined)?.[0];
          this.reactions.push({
            chatId: String(body.chat_id ?? ''),
            messageId: Number(body.message_id ?? 0),
            emoji: String(r?.emoji ?? ''),
          });
          return json({ ok: true, result: true });
        }
      }
      return json({ ok: false, error_code: 404, description: `fake: no ${method}` }, 404);
    };
  }
}

/** Convenience fetch impl bound to a fake. */
export const fakeFetch = (
  tg: FakeTelegramApi,
  key: FixtureKey,
  codes: Map<string, Record<string, unknown>>,
) => tg.handler(key, { clientId: 'fixture', codes });
