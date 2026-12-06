import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { generateKeyPairSync } from 'node:crypto';
import { GitHubRateLimitError, readGitHubBytes, type GitHubHop, type GitHubUpdateSource } from './github-update-discovery.js';
import { createGitHubHttpsTransport, type GitHubHttpsRequest } from './github-update-https.js';

const api = 'https://api.github.com/repos/TEST-ONLY/offline-fixture/releases/latest';
const cdn = 'https://release-assets.githubusercontent.com/github-production-release-asset/123/file?sig=synthetic%2Bsignature';
function fixture(options: { status?: number; headers?: Record<string, unknown>; respond?: boolean; onEnd?: (response: any) => void } = {}) {
  const calls: { url: string; options: any }[] = [];
  const response: any = new PassThrough();
  response.statusCode = options.status ?? 200;
  response.headers = options.headers ?? { 'content-length': '3' };
  response.complete = false;
  const req: any = new EventEmitter();
  req.destroyed = false;
  req.destroy = (error?: Error) => {
    if (req.destroyed) return req;
    req.destroyed = true;
    if (error) queueMicrotask(() => req.emit('error', error));
    return req;
  };
  req.end = () => {
    if (options.respond !== false) queueMicrotask(() => {
      req.emit('response', response);
      options.onEnd?.(response);
    });
  };
  const requestHop: GitHubHttpsRequest = (url, requestOptions) => { calls.push({ url: url.href, options: requestOptions }); return req; };
  const transport = createGitHubHttpsTransport(requestHop);
  const finish = (bytes = 'abc', complete = true) => { response.complete = complete; response.end(Buffer.from(bytes)); };
  return { calls, response, req, requestHop, transport, finish };
}
async function bytes(hop: GitHubHop): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of hop.body) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

test('recognizes an exhausted API quota without accepting the response as release data', async () => {
  for (const [status, headers, url, reason] of [
    [403, { 'x-ratelimit-remaining': '0' }, api, 'github-rate-limited'],
    [429, {}, api, 'github-rate-limited'],
    [403, {}, api, 'update-response-bounds'],
    [403, { 'x-ratelimit-remaining': '0' }, cdn, 'update-response-bounds'],
  ] as const) {
    const f = fixture({ status, headers });
    await assert.rejects(f.transport(url, 512, new AbortController().signal), { message: reason });
    assert.equal(f.calls.length, 1);
  }
});

test('rate limit waits use the later server deadline and leave unbounded delays to the next launch', async () => {
  const date = 'Sun, 06 Dec 2026 00:00:00 GMT', time = Date.parse(date) / 1000;
  for (const [headers, expected] of [
    [{ date, 'x-ratelimit-reset': String(time + 25), 'retry-after': '12' }, 26_000],
    [{ 'retry-after': '45' }, 46_000],
    [{ 'retry-after': '7000' }, undefined],
    [{ 'x-ratelimit-reset': 'invalid' }, undefined],
  ] as const) {
    const f = fixture({ status: 429, headers });
    await assert.rejects(f.transport(api, 512, new AbortController().signal), (e: unknown) =>
      e instanceof GitHubRateLimitError && e.retryDelayMs === expected);
  }
});

test('raw TLS request options and bounded body use one injected request', async () => {
  const f = fixture(), signal = new AbortController().signal;
  const hop = await f.transport(api, 3, signal);
  f.finish();
  assert.equal(await bytes(hop), 'abc');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, api);
  assert.deepEqual(f.calls[0].options, { method: 'GET', agent: false, rejectUnauthorized: true, signal,
    headers: { 'User-Agent': 'MuxCode-Updater', Accept: 'application/vnd.github+json', 'Accept-Encoding': 'identity' } });
  assert.equal(hop.url, api); assert.equal(hop.length, 3); assert.equal(hop.encoding, 'identity');
  assert.equal(f.req.destroyed, true); assert.equal(f.response.destroyed, true);
});

test('CDN signed query is preserved without forwarding credentials', async () => {
  const f = fixture(); const hop = await f.transport(cdn, 3, new AbortController().signal);
  f.finish(); assert.equal(await bytes(hop), 'abc'); assert.equal(f.calls[0].url, cdn);
  assert.equal(f.calls[0].options.headers.Authorization, undefined);
  assert.equal(f.calls[0].options.headers.Cookie, undefined);
  assert.equal(f.calls[0].options.headers.Accept, 'application/octet-stream');
});

for (const url of ['http://api.github.com/x', 'https://user:pass@github.com/x', 'https://github.com:443/x',
  'https://github.com/x#fragment', 'https://github.com/x?query=1', 'https://api.github.com/x?query=1',
  'https://evil.test/x', 'https://127.0.0.1/x', 'https://GITHUB.com/x', 'https://github.com/a/../x',
  'https://github.com/%2e%2e/x', 'https://github.com/a\\b', cdn + '%0a', cdn + ' ']) {
  test('invalid request rejected before I/O: ' + url, async () => {
    const f = fixture(); await assert.rejects(f.transport(url, 3, new AbortController().signal)); assert.equal(f.calls.length, 0);
  });
}
for (const cap of [0, -1, 1.5, NaN, Infinity, 2 * 1024 ** 3 + 1]) test('invalid byte cap rejected before I/O: ' + cap, async () => {
  const f = fixture(); await assert.rejects(f.transport(api, cap, new AbortController().signal)); assert.equal(f.calls.length, 0);
});

test('302 is returned once for discovery authorization; response body destroyed and redirect never followed', async () => {
  const f = fixture({ status: 302, headers: { location: cdn, 'content-length': '99999999999999999' } });
  const hop = await f.transport(api, 3, new AbortController().signal);
  assert.equal(hop.status, 302); assert.equal(hop.location, cdn); assert.equal(await bytes(hop), '');
  assert.equal(f.calls.length, 1); assert.equal(f.req.destroyed, true); assert.equal(f.response.destroyed, true);
  hop.close(); hop.close();
});
for (const status of [301, 303, 307, 308, 401, 404, 500]) test('unsupported HTTP status rejected: ' + status, async () => {
  const f = fixture({ status }); await assert.rejects(f.transport(api, 3, new AbortController().signal)); assert.equal(f.req.destroyed, true);
});
for (const location of [undefined, '', ['first', 'second'], 'x'.repeat(4097)]) test('invalid redirect location rejected: ' + JSON.stringify(location)?.slice(0, 30), async () => {
  const f = fixture({ status: 302, headers: { location } }); await assert.rejects(f.transport(api, 3, new AbortController().signal)); assert.equal(f.req.destroyed, true);
});
for (const length of [undefined, '0', '-1', '1.5', '03', '4', '9007199254740992', ['3', '3']]) test('invalid content length rejected: ' + JSON.stringify(length), async () => {
  const f = fixture({ headers: { 'content-length': length } }); await assert.rejects(f.transport(api, 3, new AbortController().signal));
  assert.equal(f.req.destroyed, true); assert.equal(f.response.destroyed, true);
});
for (const encoding of ['gzip', 'br', 'Identity', ['identity', 'gzip']]) test('encoded response rejected: ' + JSON.stringify(encoding), async () => {
  const f = fixture({ headers: { 'content-length': '3', 'content-encoding': encoding } });
  await assert.rejects(f.transport(api, 3, new AbortController().signal));
});

test('identity encoding is accepted and exact boundary completes', async () => {
  const f = fixture({ headers: { 'content-length': '3', 'content-encoding': 'identity' } });
  const hop = await f.transport(api, 3, new AbortController().signal); f.finish(); assert.equal(await bytes(hop), 'abc');
});
for (const [value, complete] of [['ab', true], ['abcd', true], ['abc', false]] as const) test('short, overflow or incomplete body rejected: ' + value + '/' + complete, async () => {
  const f = fixture(), hop = await f.transport(api, 3, new AbortController().signal); f.finish(value, complete);
  await assert.rejects(bytes(hop)); assert.equal(f.req.destroyed, true);
});
test('body error before first consumer is caught and still rejects iteration', async () => {
  const f = fixture(), hop = await f.transport(api, 3, new AbortController().signal);
  f.response.destroy(Error('synthetic-body-failure'));
  await assert.rejects(bytes(hop)); assert.equal(f.req.destroyed, true);
});
test('caller close before body read rejects and is idempotent', async () => {
  const f = fixture(), hop = await f.transport(api, 3, new AbortController().signal);
  hop.close(); hop.close(); await assert.rejects(bytes(hop)); assert.equal(f.req.destroyed, true);
});
test('early consumer return destroys the response and request', async () => {
  const f = fixture(), hop = await f.transport(api, 3, new AbortController().signal);
  f.response.write(Buffer.from('a'));
  for await (const chunk of hop.body) { assert.equal(chunk.byteLength, 1); break; }
  assert.equal(f.response.destroyed, true); assert.equal(f.req.destroyed, true);
});
test('already aborted signal performs no request', async () => {
  const f = fixture(), abort = new AbortController(); abort.abort();
  await assert.rejects(f.transport(api, 3, abort.signal)); assert.equal(f.calls.length, 0);
});
test('abort before response settles request', async () => {
  const f = fixture({ respond: false }), abort = new AbortController(), promise = f.transport(api, 3, abort.signal);
  abort.abort(); await assert.rejects(promise); assert.equal(f.req.destroyed, true);
});
test('abort during body consumption cannot produce a successful body', async () => {
  const f = fixture(), abort = new AbortController(), hop = await f.transport(api, 3, abort.signal);
  const result = bytes(hop); abort.abort(); await assert.rejects(result); assert.equal(f.req.destroyed, true);
});
test('synchronous network exception settles with cleanup', async () => {
  const transport = createGitHubHttpsTransport(() => { throw Error('synthetic-request-failure'); });
  await assert.rejects(transport(api, 3, new AbortController().signal), /synthetic-request-failure/);
});
test('socket failure before response rejects', async () => {
  const f = fixture({ respond: false }), promise = f.transport(api, 3, new AbortController().signal);
  f.req.emit('error', Error('synthetic-tls-failure')); await assert.rejects(promise, /synthetic-tls-failure/);
});
test('total deadline includes waiting for headers and waiting for a stalled body', async () => {
  // Refed watchdog keeps the test alive while the production deadline is unrefed.
  const watchdog = setTimeout(() => {}, 1000);
  try {
    const headers = fixture({ respond: false });
    await assert.rejects(createGitHubHttpsTransport(headers.requestHop, 10)(api, 3, new AbortController().signal), /update-deadline/);
    const body = fixture(), hop = await createGitHubHttpsTransport(body.requestHop, 10)(api, 3, new AbortController().signal);
    body.response.write(Buffer.from('a')); await assert.rejects(bytes(hop), /update-deadline/);
    assert.equal(headers.req.destroyed, true); assert.equal(body.req.destroyed, true);
  } finally { clearTimeout(watchdog); }
});

// Test-only pins generated in memory. These are not a release key or identity.
function discoveryFixture() {
  const source: GitHubUpdateSource = { owner: 'TEST-ONLY', repository: 'offline-fixture', publisher: {
    publicKeyPem: generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    issuer: 'test-only.publisher', keyId: 'TEST_ONLY', maxArtifactBytes: 4096,
  }, publisherCertificateSha256: 'c'.repeat(64), cdn: { host: 'release-assets.githubusercontent.com', pathPrefix: '/github-production-release-asset/123/' } };
  return { source, context: { signal: new AbortController().signal, current: () => true, now: () => 1_800_000_000_000, installedVersion: '1.0.0', lastAcceptedVersion: '1.0.0' } };
}
test('discovery composes one approved CDN redirect with exact bounded transport bytes', async () => {
  const { source, context } = discoveryFixture();
  const first = fixture({ status: 302, headers: { location: cdn } });
  const second = fixture({ onEnd: response => { response.complete = true; response.end(Buffer.from('abc')); } });
  let requests = 0;
  const transport = createGitHubHttpsTransport((url, options) => (++requests === 1 ? first : second).requestHop(url, options));
  const chunks: Uint8Array[] = [];
  for await (const chunk of readGitHubBytes(source, transport, 'https://github.com/TEST-ONLY/offline-fixture/releases/download/v1.0.1/muxcode-update.json', 3, true, context)) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), 'abc'); assert.equal(requests, 2);
  assert.equal(second.calls[0].url, cdn); assert.equal(first.req.destroyed, true); assert.equal(second.req.destroyed, true);
});
test('discovery refuses API redirect without making a second transport request', async () => {
  const { source, context } = discoveryFixture(), first = fixture({ status: 302, headers: { location: cdn } });
  await assert.rejects(async () => { for await (const _chunk of readGitHubBytes(source, first.transport, api, 3, false, context)) {} }, /redirect-blocked/);
  assert.equal(first.calls.length, 1); assert.equal(first.req.destroyed, true);
});
test('discovery refuses unapproved CDN path before any second transport request', async () => {
  const { source, context } = discoveryFixture(), first = fixture({ status: 302, headers: { location: cdn.replace('/123/', '/999/') } });
  await assert.rejects(async () => { for await (const _chunk of readGitHubBytes(source, first.transport, 'https://github.com/TEST-ONLY/offline-fixture/releases/download/v1.0.1/muxcode-update.json', 3, true, context)) {} }, /redirect-blocked/);
  assert.equal(first.calls.length, 1); assert.equal(first.req.destroyed, true);
});
