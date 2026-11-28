import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtureKey, signFixtureJwt, fixtureJwks } from './fake-telegram.js';
import { OidcClient, OidcError } from './oidc.js';

const jwksFetch = (key: ReturnType<typeof fixtureKey>): typeof fetch =>
  (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('jwks.json'))
      return new Response(JSON.stringify(fixtureJwks(key)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

const makeClient = (key: ReturnType<typeof fixtureKey>, now = Date.now()) =>
  new OidcClient(
    { clientId: 'cid-123', clientSecret: 'sec', redirectUri: 'https://r.example/cb' },
    jwksFetch(key),
    () => now,
  );

const validClaims = (nonce: string, now = Date.now()) => ({
  iss: 'https://oauth.telegram.org',
  aud: 'cid-123',
  sub: 'opaque-sub',
  id: 12345678,
  name: 'User',
  preferred_username: 'u',
  nonce,
  iat: Math.floor(now / 1000),
  exp: Math.floor(now / 1000) + 300,
});

test('valid token validates and maps numeric id', async () => {
  const key = fixtureKey();
  const c = makeClient(key);
  const id = await c.validateIdToken(signFixtureJwt(key, validClaims('n1')), 'n1');
  assert.equal(id.telegramUserId, '12345678');
  assert.equal(id.username, 'u');
});

test('rejects bad signature / alg / iss / aud / exp / nonce / missing id', async () => {
  const key = fixtureKey();
  const other = fixtureKey('other');
  const c = makeClient(key);
  const tampered = signFixtureJwt(key, validClaims('n')) + 'x';
  await assert.rejects(() => c.validateIdToken(tampered, 'n'), OidcError);
  const wrongKey = signFixtureJwt(other, validClaims('n')); // unknown kid → refuse
  await assert.rejects(() => c.validateIdToken(wrongKey, 'n'), /kid/);
  const badIss = signFixtureJwt(key, { ...validClaims('n'), iss: 'https://evil.example' });
  await assert.rejects(() => c.validateIdToken(badIss, 'n'), /issuer/);
  const badAud = signFixtureJwt(key, { ...validClaims('n'), aud: 'other-client' });
  await assert.rejects(() => c.validateIdToken(badAud, 'n'), /audience/);
  const badExp = signFixtureJwt(key, { ...validClaims('n'), exp: 1 });
  await assert.rejects(() => c.validateIdToken(badExp, 'n'), /expired/);
  const badNonce = signFixtureJwt(key, { ...validClaims('n'), nonce: 'zzz' });
  await assert.rejects(() => c.validateIdToken(badNonce, 'n'), /nonce/);
  const noId = signFixtureJwt(key, { ...validClaims('n'), id: undefined });
  await assert.rejects(() => c.validateIdToken(noId, 'n'), /id claim/);
});

test('numeric-string aud and id both accepted per Telegram formats', async () => {
  const key = fixtureKey();
  const c = makeClient(key);
  const id = await c.validateIdToken(
    signFixtureJwt(key, { ...validClaims('n'), aud: 'cid-123', id: '99887766' }),
    'n',
  );
  assert.equal(id.telegramUserId, '99887766');
});

test('authorize URL carries client_id, redirect, scopes, state, nonce, PKCE', async () => {
  const c = makeClient(fixtureKey());
  const u = new URL(
    c.authorizeUrl({ state: 'st', nonce: 'nc', codeVerifier: 'v'.repeat(48) }),
  );
  assert.equal(u.origin + u.pathname, 'https://oauth.telegram.org/auth');
  assert.equal(u.searchParams.get('client_id'), 'cid-123');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://r.example/cb');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.ok(u.searchParams.get('scope')!.includes('openid'));
  assert.ok(u.searchParams.get('scope')!.includes('telegram:bot_access'));
  assert.equal(u.searchParams.get('state'), 'st');
  assert.equal(u.searchParams.get('nonce'), 'nc');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
});
