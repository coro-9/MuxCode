import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, generateKeyPairSync } from 'node:crypto';
import { AccountConnectionService, AccountFault, CONNECTIONS_BLANK, OFFICIAL_SETUP_LINKS, makeBinanceLiveVerifier, makeCoinbaseVerifier, makeKrakenVerifier, makeOandaVerifier, validateCredential, type ConnectionsFile } from './account-connections.js';
import { registerTradingConnectors } from './connectors-ipc.js';
import { TradingVenueRegistry } from './venue.js';
import type { PluginVault } from '../plugins/vault.js';

// Synthetic credentials only — every fetch/provider is a stub. These tests
// prove the state machine, the vault boundary and the exact read-only signing
// construction; they never claim a real vendor session.
const okJson = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function fakeVault(): PluginVault & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    async store(key, secret) { map.set(key, secret); },
    async retrieve(key) { return map.get(key) ?? null; },
    async remove(key) { map.delete(key); },
  };
}
function fakeStore(seed?: ConnectionsFile) {
  const data = seed ?? structuredClone(CONNECTIONS_BLANK);
  return { saved: [] as ConnectionsFile[], data, async load() { return { data: this.data, recovered: false }; }, async save(d: ConnectionsFile) { this.saved.push(d); this.data.records = d.records; } };
}
function stubFetch(routes: Record<string, (url: string, init?: RequestInit) => Response | Promise<Response>>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchStub = (async (input: any, init?: RequestInit) => {
    const url = String(input?.url ?? input);
    calls.push({ url, init });
    for (const [marker, handler] of Object.entries(routes)) if (url.includes(marker)) return handler(url, init);
    throw Error(`UNSTUBBED_URL_${url}`);
  }) as typeof fetch;
  return { fetchStub, calls };
}

// ── Credential validation ───────────────────────────────────────────────────
test('credential validation rejects malformed input before any vault write', () => {
  assert.throws(() => validateCredential('binance', { apiKey: 'short', secret: 'x'.repeat(40) }), /INVALID_API_KEY_FORMAT/);
  assert.throws(() => validateCredential('kraken', { apiKey: 'A'.repeat(20), secret: 'has space!!' }), /INVALID_API_SECRET_FORMAT/);
  assert.throws(() => validateCredential('coinbase', { keyName: 'organizations/o/apiKeys/k1', privateKey: 'not a pem' }), /INVALID_PRIVATE_KEY_FORMAT/);
  assert.throws(() => validateCredential('oanda', { token: 'too-short', environment: 'practice' }), /INVALID_TOKEN_FORMAT/);
  assert.throws(() => validateCredential('metamask', {}), /PROVIDER_UNSUPPORTED/);
  const ok = validateCredential('oanda', { token: 'a'.repeat(40), environment: 'live' });
  assert.equal(ok.environment, 'live');
  const defaulted = validateCredential('oanda', { token: 'a'.repeat(40), environment: 'bogus' });
  assert.equal(defaulted.environment, 'practice', 'unknown env degrades to practice, never live');
});

// ── Binance live read-only verifier ─────────────────────────────────────────
const BIN_KEY = 'AbCdEfGhIjKlMnOp0123456789';
const BIN_SECRET = 'sEcReT0123456789abcdefXYZ';
test('binance live verifier signs apiRestrictions read-only and maps permissions', async () => {
  const { fetchStub, calls } = stubFetch({
    '/api/v3/time': () => okJson({ serverTime: 1_800_000_000_000 }),
    '/sapi/v1/account/apiRestrictions': () => okJson({ ipRestrict: true, createTime: 1_700_000_000_000, enableReading: true, enableSpotAndMarginTrading: false, enableWithdrawals: false, enableInternalTransfer: false, enableMargin: false, enableFutures: false }),
  });
  const v = await makeBinanceLiveVerifier(fetchStub)({ apiKey: BIN_KEY, secret: BIN_SECRET });
  assert.equal(v.accountLabel.includes(BIN_KEY), false, 'label masks the key');
  assert.deepEqual(v.permissions, ['read', 'ip-restricted']);
  const signed = calls.find(c => c.url.includes('apiRestrictions'))!;
  const q = new URL(signed.url).searchParams;
  const expected = createHmac('sha256', BIN_SECRET).update(`timestamp=1800000000000&recvWindow=5000`).digest('hex');
  assert.equal(q.get('signature'), expected, 'signature is exact HMAC-SHA256 of the query');
  assert.equal((signed.init?.headers as Record<string, string>)['X-MBX-APIKEY'], BIN_KEY);
  assert.equal(signed.init?.method ?? 'GET', 'GET', 'read-only request only');
  assert.ok(!calls.some(c => /order|withdraw|transfer/i.test(c.url)), 'no mutation endpoint is reachable');
});

test('binance live verifier fails closed on auth rejection and clock errors', async () => {
  const denied = stubFetch({
    '/api/v3/time': () => okJson({ serverTime: 1_800_000_000_000 }),
    'apiRestrictions': () => okJson({ code: -2015, msg: 'Invalid API-key' }, 401),
  });
  await assert.rejects(makeBinanceLiveVerifier(denied.fetchStub)({ apiKey: BIN_KEY, secret: BIN_SECRET }), /BINANCE_AUTH_REJECTED/);
  const noClock = stubFetch({ '/api/v3/time': () => okJson({ nonsense: true }) });
  await assert.rejects(makeBinanceLiveVerifier(noClock.fetchStub)({ apiKey: BIN_KEY, secret: BIN_SECRET }), /BINANCE_CLOCK_UNAVAILABLE/);
});

// ── Kraken GetApiKeyInfo verifier ───────────────────────────────────────────
const KR_KEY = 'CJbfPw4tnbf9enZmpewCTKEwmmzO18LXZcHQcu7HPLWre4l8V9I3yAAAAA';
const KR_SECRET = Buffer.from('kraken-test-secret-material').toString('base64');
test('kraken verifier produces the documented API-Sign and extracts permissions', async () => {
  const fixedNow = () => 1_800_000_000_000;
  let observed: { url: string; init?: RequestInit } | undefined;
  const { fetchStub, calls } = stubFetch({
    '/0/private/GetApiKeyInfo': (url, init) => { observed = { url, init }; return okJson({ error: [], result: { name: 'MuxRead', permissions: { query: true, trade: false } } }); },
  });
  const v = await makeKrakenVerifier(fetchStub, fixedNow)({ apiKey: KR_KEY, secret: KR_SECRET });
  assert.match(v.accountLabel, /Kraken key/);
  assert.equal(v.accountLabel.includes(KR_KEY), false, 'raw key never in label');
  assert.deepEqual(v.permissions, ['query']);
  const init = observed!.init!;
  const headers = init.headers as Record<string, string>;
  assert.equal(headers['API-Key'], KR_KEY);
  const body = init.body as string;
  const digest = createHash('sha256').update('1800000000000' + body).digest();
  const expected = createHmac('sha512', Buffer.from(KR_SECRET, 'base64')).update(Buffer.concat([Buffer.from('/0/private/GetApiKeyInfo'), digest])).digest('base64');
  assert.equal(headers['API-Sign'], expected, 'signature matches the official construction');
  assert.equal(init.method, 'POST');
  assert.ok(!calls.some(c => /AddOrder|CancelOrder|Withdraw|Trade/i.test(c.url)));
});

test('kraken verifier maps vendor auth errors to the rejected fault', async () => {
  const bad = stubFetch({ 'GetApiKeyInfo': () => okJson({ error: ['EAPI:Invalid key'], result: {} }) });
  await assert.rejects(makeKrakenVerifier(bad.fetchStub)({ apiKey: KR_KEY, secret: KR_SECRET }), /KRAKEN_AUTH_REJECTED/);
  const other = stubFetch({ 'GetApiKeyInfo': () => okJson({ error: ['EGeneral:Internal error'], result: {} }) });
  await assert.rejects(makeKrakenVerifier(other.fetchStub)({ apiKey: KR_KEY, secret: KR_SECRET }), /KRAKEN_EGENERAL/);
});

// ── Coinbase CDP JWT verifier ───────────────────────────────────────────────
const EC_KEY = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const CB_KEYNAME = 'organizations/abc123/apiKeys/key-synthetic-01';
const CB_PEM = EC_KEY.privateKey.export({ format: 'pem', type: 'sec1' }).toString();
test('coinbase verifier builds a real ES256 CDP JWT and reads accounts', async () => {
  let auth = '';
  const { fetchStub, calls } = stubFetch({
    '/api/v3/brokerage/accounts': (url, init) => { auth = (init?.headers as Record<string, string>).Authorization; return okJson({ accounts: [{ uuid: 'u-1', currency: 'USDC' }, { uuid: 'u-2', currency: 'BTC' }] }); },
  });
  const v = await makeCoinbaseVerifier(fetchStub)({ keyName: CB_KEYNAME, privateKey: CB_PEM });
  assert.match(v.accountLabel, /Coinbase 2 account\(s\)/);
  assert.equal(v.accountLabel.includes(CB_KEYNAME), false);
  const jwt = auth.replace('Bearer ', '');
  const [h, p, s] = jwt.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
  assert.equal(header.alg, 'ES256');
  assert.equal(header.kid, CB_KEYNAME);
  assert.equal(claims.iss, 'cdp');
  assert.equal(claims.sub, CB_KEYNAME);
  assert.equal(claims.uri, 'GET api.coinbase.com/api/v3/brokerage/accounts');
  assert.equal(s.length > 40, true, 'raw R||S signature present');
  // Verify the JWT cryptographically — a real signature over the claims.
  const { createVerify } = await import('node:crypto');
  const verifier = createVerify('sha256');
  verifier.update(`${h}.${p}`);
  assert.equal(verifier.verify({ key: EC_KEY.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), true, 'JWT signature verifies against the EC public key');
  assert.ok(!calls.some(c => /orders|withdrawals|transfers/i.test(c.url)));
});

test('coinbase verifier rejects bad key material and 401 sessions', async () => {
  const { fetchStub } = stubFetch({ 'brokerage/accounts': () => okJson({ accounts: [] }) });
  await assert.rejects(makeCoinbaseVerifier(fetchStub)({ keyName: CB_KEYNAME, privateKey: '-----BEGIN EC PRIVATE KEY-----\nbad\n-----END EC PRIVATE KEY-----' }), /COINBASE_KEY_INVALID/);
  const denied = stubFetch({ 'brokerage/accounts': () => okJson({ message: 'Unauthorized' }, 401) });
  await assert.rejects(makeCoinbaseVerifier(denied.fetchStub)({ keyName: CB_KEYNAME, privateKey: CB_PEM }), /COINBASE_AUTH_REJECTED/);
});

// ── OANDA verifier ──────────────────────────────────────────────────────────
const OANDA_TOKEN = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2-xyztoken';
test('oanda verifier selects the environment origin and sends the bearer token', async () => {
  let seen = '';
  const { fetchStub } = stubFetch({
    'api-fxpractice.oanda.com/v3/accounts': (url, init) => { seen = url + '|' + (init?.headers as Record<string, string>).Authorization; return okJson({ accounts: [{ id: '001-011-1234567-001' }, { id: '001-011-1234567-002' }] }); },
  });
  const v = await makeOandaVerifier(fetchStub)({ token: OANDA_TOKEN, environment: 'practice' });
  assert.match(seen, /^https:\/\/api-fxpractice\.oanda\.com\/v3\/accounts\|Bearer a1b2/);
  assert.match(v.accountLabel, /practice · 2 account\(s\)/);
  assert.equal(v.accountLabel.includes('001-011-1234567-001'), false, 'full account id masked');
  const live = stubFetch({
    'api-fxtrade.oanda.com/v3/accounts': () => okJson({ accounts: [{ id: '001-011-9999999-001' }] }),
    'api-fxpractice.oanda.com': () => { throw Error('MUST_NOT_HIT_PRACTICE'); },
  });
  const lv = await makeOandaVerifier(live.fetchStub)({ token: OANDA_TOKEN, environment: 'live' });
  assert.match(lv.accountLabel, /live · 1 account/);
  const denied = stubFetch({ 'api-fxpractice.oanda.com': () => okJson({ errorMessage: 'denied' }, 401) });
  await assert.rejects(makeOandaVerifier(denied.fetchStub)({ token: OANDA_TOKEN, environment: 'practice' }), /OANDA_AUTH_REJECTED/);
});

// ── Service state machine ───────────────────────────────────────────────────
test('kraken connect stores credentials in vault, verifies, and reports verified-read-only', async () => {
  const vault = fakeVault();
  const svc2 = new AccountConnectionService({
    vault: () => vault, persistent: () => true, store: fakeStore(), now: () => 1_800_000_000_000,
    verifiers: { kraken: async () => ({ accountLabel: 'Kraken key ••1234', permissions: ['query'] }) },
  });
  const s = await svc2.connect('kraken', { apiKey: KR_KEY, secret: KR_SECRET });
  assert.equal(s.state, 'VERIFIED_READ_ONLY');
  assert.equal(s.accountLabel, 'Kraken key ••1234');
  assert.equal(s.verifiedAt, 1_800_000_000_000);
  assert.equal(vault.map.get('kraken') !== undefined, true, 'credential persisted under the kraken vault key');
  const raw = JSON.parse(vault.map.get('kraken')!);
  assert.equal(raw.apiKey, KR_KEY);
  assert.equal(raw.secret, KR_SECRET, 'vault holds the secret — status DTO never returns it');
  assert.equal(JSON.stringify(s).includes(KR_SECRET), false, 'secret never crosses the status DTO');
});

test('rejected first connect removes the credential and fails closed', async () => {
  const vault = fakeVault();
  const svc = new AccountConnectionService({
    vault: () => vault, persistent: () => true, store: fakeStore(), now: () => 1_800_000_000_000,
    verifiers: { binance: async () => { throw new AccountFault('BINANCE_AUTH_REJECTED'); } },
  });
  const s = await svc.connect('binance', { apiKey: BIN_KEY, secret: BIN_SECRET });
  assert.equal(s.state, 'SESSION_EXPIRED_OR_REVOKED');
  assert.equal(s.lastError, 'BINANCE_AUTH_REJECTED');
  assert.equal(vault.map.has('binancelive'), false, 'a rejected secret is removed at once');
});

test('stored credential that later fails verification degrades to configured-but-unverified or revoked', async () => {
  const vault = fakeVault();
  await vault.store('oanda', JSON.stringify({ token: OANDA_TOKEN, environment: 'practice' }));
  const store = fakeStore({ version: 1, records: { oanda: { state: 'VERIFIED_READ_ONLY', mode: 'practice', environment: 'practice', accountLabel: 'OANDA practice · 1', permissions: ['account-read'], configuredAt: 1, verifiedAt: 1, lastError: null } } });
  const revoked = new AccountConnectionService({
    vault: () => vault, persistent: () => true, store, now: () => 1_800_000_000_000,
    verifiers: { oanda: async () => { throw new AccountFault('OANDA_AUTH_REJECTED'); } },
  });
  const s = await revoked.verifyStatus('oanda');
  assert.equal(s.state, 'SESSION_EXPIRED_OR_REVOKED');
  const dead = new AccountConnectionService({
    vault: () => vault, persistent: () => true, store: fakeStore(store.data), now: () => 1_800_000_000_000,
    verifiers: { oanda: async () => { throw new AccountFault('PROVIDER_TIMEOUT'); } },
  });
  const s2 = await dead.verifyStatus('oanda');
  assert.equal(s2.state, 'CONFIGURED_BUT_UNVERIFIED');
});

test('disconnect removes the vault secret and resets the record; restart preserves state', async () => {
  const vault = fakeVault();
  const store = fakeStore();
  const svc = new AccountConnectionService({ vault: () => vault, persistent: () => true, store, now: () => 1_800_000_000_000, verifiers: { kraken: async () => ({ accountLabel: 'K', permissions: ['query'] }) } });
  await svc.connect('kraken', { apiKey: KR_KEY, secret: KR_SECRET });
  // Restart: a fresh service over the same store/vault still shows verified.
  const restarted = new AccountConnectionService({ vault: () => vault, persistent: () => true, store, now: () => 1_800_000_000_000 });
  assert.equal((await restarted.status('kraken')).state, 'VERIFIED_READ_ONLY');
  const off = await restarted.disconnect('kraken');
  assert.equal(off.state, 'NOT_CONFIGURED');
  assert.equal(vault.map.has('kraken'), false);
  assert.match(off.revokeHint ?? '', /Kraken Pro/, 'remote-revoke disclosure shown');
  const after = await restarted.status('kraken');
  assert.equal(after.state, 'NOT_CONFIGURED');
});

test('record without a vault secret never claims configured', async () => {
  const vault = fakeVault();
  const store = fakeStore({ version: 1, records: { coinbase: { state: 'VERIFIED_READ_ONLY', mode: 'live-readonly', accountLabel: 'CB', permissions: ['read'], configuredAt: 1, verifiedAt: 1, lastError: null } } });
  const svc = new AccountConnectionService({ vault: () => vault, persistent: () => true, store, now: () => 1_800_000_000_000 });
  const s = await svc.status('coinbase');
  assert.equal(s.state, 'SETUP_REQUIRED', 'vault is authoritative — orphaned record degrades honestly');
});

test('non-persistent vault blocks connect entirely', async () => {
  const svc = new AccountConnectionService({ vault: () => fakeVault(), persistent: () => false, store: fakeStore() });
  await assert.rejects(svc.connect('kraken', { apiKey: KR_KEY, secret: KR_SECRET }), /SECURE_VAULT_NOT_READY/);
});

test('ibkr reports gateway-derived states and refuses credential forms', async () => {
  const detected = new AccountConnectionService({ vault: () => fakeVault(), persistent: () => true, store: fakeStore(), ibkrDetected: async () => true });
  assert.equal((await detected.status('interactive-brokers')).state, 'AUTHORIZATION_REQUIRED');
  const absent = new AccountConnectionService({ vault: () => fakeVault(), persistent: () => true, store: fakeStore(), ibkrDetected: async () => false });
  const s = await absent.status('interactive-brokers');
  assert.equal(s.state, 'SETUP_REQUIRED');
  assert.ok(s.setupLinks.includes('ibkr-gateway-download'));
  await assert.rejects(absent.connect('interactive-brokers', {}), /IBKR_NO_CREDENTIAL_FORM/);
});

test('wallet approval records verified read-only; project id gates trust-wallet', async () => {
  const svc = new AccountConnectionService({ vault: () => fakeVault(), persistent: () => true, store: fakeStore(), now: () => 1_800_000_000_000 });
  const approved = await svc.connect('metamask', { approvedAccount: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e' });
  assert.equal(approved.state, 'VERIFIED_READ_ONLY');
  assert.match(approved.accountLabel ?? '', /Wallet 0x••••f44e/);
  assert.deepEqual(approved.permissions, ['account-read']);
  const bogus = await svc.connect('phantom', { approvedAccount: 'not-an-address' });
  assert.equal(bogus.state, 'SETUP_REQUIRED');
  const noProject = await svc.connect('trust-wallet', {});
  assert.equal(noProject.state, 'SETUP_REQUIRED');
  const withProject = await svc.connect('trust-wallet', { projectId: 'a'.repeat(32) });
  assert.equal(withProject.state, 'AUTHORIZATION_REQUIRED');
  assert.equal(withProject.config.projectId, 'a'.repeat(32));
  await assert.rejects(svc.connect('trust-wallet', { projectId: 'bad' }), /WALLETCONNECT_PROJECT_ID_INVALID/);
});

// ── IPC surface ─────────────────────────────────────────────────────────────
function fakeIpc() {
  const handlers = new Map<string, (event: unknown, input: unknown) => Promise<unknown>>();
  return { handlers, ipc: { handle: (name: string, fn: (event: unknown, input: unknown) => Promise<unknown>) => { handlers.set(name, fn); } } };
}

test('account IPC validates provider ids, forwards fields, and opens only fixed links', async () => {
  const { ipc, handlers } = fakeIpc();
  const opened: string[] = [];
  const vault = fakeVault();
  const svc = new AccountConnectionService({ vault: () => vault, persistent: () => true, store: fakeStore(), verifiers: { oanda: async () => ({ accountLabel: 'O', permissions: ['account-read'] }) } });
  registerTradingConnectors(ipc as never, new TradingVenueRegistry([]), { accounts: svc, openExternal: async u => { opened.push(u); } });
  const status = await handlers.get('tradingConnectors:accountStatus')!({}, { providerId: 'oanda' }) as any;
  assert.equal(status.state, 'NOT_CONFIGURED');
  assert.equal(status.setupLinks.includes('oanda-hub'), true);
  await assert.rejects(handlers.get('tradingConnectors:accountStatus')!({}, { providerId: 'evil-provider' }));
  const connected = await handlers.get('tradingConnectors:accountConnect')!({}, { providerId: 'oanda', fields: { token: OANDA_TOKEN, environment: 'practice' } }) as any;
  assert.equal(connected.state, 'VERIFIED_READ_ONLY');
  await handlers.get('tradingConnectors:openSetup')!({}, { linkId: 'oanda-hub' });
  assert.deepEqual(opened, [OFFICIAL_SETUP_LINKS['oanda-hub']], 'only the fixed allowlisted URL opens');
  await assert.rejects(handlers.get('tradingConnectors:openSetup')!({}, { linkId: 'javascript:alert(1)' }));
  await assert.rejects(handlers.get('tradingConnectors:openSetup')!({}, { linkId: 'https://evil.example.com' }));
});

test('missing account service fails the channels cleanly rather than hanging', async () => {
  const { ipc, handlers } = fakeIpc();
  registerTradingConnectors(ipc as never, new TradingVenueRegistry([]), {});
  await assert.rejects(handlers.get('tradingConnectors:accountStatus')!({}, { providerId: 'kraken' }), /ACCOUNT_CONNECTIONS_UNAVAILABLE/);
});
