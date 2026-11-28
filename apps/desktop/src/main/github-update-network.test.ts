import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createGitHubHttpsTransport, type GitHubHttpsRequest } from './github-update-https.js';
import type { GitHubHop } from './github-update-discovery.js';

const api = 'https://api.github.com/repos/TEST-ONLY/offline-fixture/releases/latest';
const metadata = 'https://github.com/TEST-ONLY/offline-fixture/releases/download/v1.0.1/muxcode-update.json';
const artifact = 'https://github.com/TEST-ONLY/offline-fixture/releases/download/v1.0.1/muse_code_desktop_windows-1.0.1-full.nupkg';
const cdn = 'https://release-assets.githubusercontent.com/github-production-release-asset/123/opaque?sig=test';
function fixture(respond = true, length = 3) {
  const response: any = new PassThrough();
  response.statusCode = 200; response.headers = {'content-length': String(length)}; response.complete = false;
  const request: any = new EventEmitter(); const calls: any[] = [];
  request.destroyed = false;
  request.destroy = (error?: Error) => {
    if (!request.destroyed) { request.destroyed = true; if (error) queueMicrotask(() => request.emit('error', error)); }
    return request;
  };
  request.end = () => { if (respond) queueMicrotask(() => request.emit('response', response)); };
  const send: GitHubHttpsRequest = (url, options) => { calls.push({url: url.href, options}); return request; };
  const finish = (value = 'abc', complete = true) => { response.complete = complete; response.end(Buffer.from(value)); };
  return {request, response, send, finish, calls};
}
async function consume(hop: GitHubHop) { const chunks: Uint8Array[] = []; for await (const chunk of hop.body) chunks.push(chunk); return Buffer.concat(chunks).toString(); }
async function withWatchdog(work: () => Promise<void>) { const timer = setTimeout(() => {}, 2000); try { await work(); } finally { clearTimeout(timer); } }

for (const [name, url, cap] of [['direct artifact', artifact, 3], ['opaque CDN artifact', cdn, 128 * 1024 + 1]] as const) {
  test(name + ' completes beyond the metadata budget within its artifact budget', async () => {
    const f = fixture(), hop = await createGitHubHttpsTransport(f.send, 15, 150)(url, cap, new AbortController().signal);
    const finish = setTimeout(() => f.finish(), 50);
    try { assert.equal(await consume(hop), 'abc'); } finally { clearTimeout(finish); hop.close(); }
    assert.equal(f.calls.length, 1); assert.equal(f.calls[0].options.rejectUnauthorized, true); assert.equal(f.calls[0].options.agent, false);
    assert.equal(f.request.destroyed, true); assert.equal(f.response.destroyed, true);
  });
}
for (const [name, url, cap] of [['API', api, 512 * 1024], ['signed metadata', metadata, 128 * 1024], ['CDN metadata', cdn, 128 * 1024], ['ambiguous small CDN body', cdn, 3]] as const) {
  test(name + ' retains the short absolute budget', () => withWatchdog(async () => {
    const f = fixture(), hop = await createGitHubHttpsTransport(f.send, 15, 150)(url, cap, new AbortController().signal);
    await assert.rejects(consume(hop), /^Error: update-deadline$/);
    assert.equal(f.request.destroyed, true); assert.equal(f.response.destroyed, true); assert.equal(f.calls.length, 1);
  }));
}
test('two-argument callers retain their short artifact deadline', () => withWatchdog(async () => {
  const f = fixture(false);
  await assert.rejects(createGitHubHttpsTransport(f.send, 15)(artifact, 3, new AbortController().signal), /^Error: update-deadline$/);
  assert.equal(f.request.destroyed, true); assert.equal(f.calls.length, 1);
}));
test('artifact budget includes headers', () => withWatchdog(async () => {
  const f = fixture(false);
  await assert.rejects(createGitHubHttpsTransport(f.send, 15, 40)(artifact, 3, new AbortController().signal), /^Error: update-deadline$/);
  assert.equal(f.request.destroyed, true);
}));
test('progress does not renew the absolute artifact body deadline', () => withWatchdog(async () => {
  const f = fixture(true, 100), hop = await createGitHubHttpsTransport(f.send, 15, 50)(artifact, 100, new AbortController().signal);
  const progress = setInterval(() => f.response.write(Buffer.from('x')), 10);
  try { await assert.rejects(consume(hop), /^Error: update-deadline$/); } finally { clearInterval(progress); hop.close(); }
  assert.equal(f.request.destroyed, true); assert.equal(f.calls.length, 1);
}));
test('abort still ends an extended artifact request immediately', async () => {
  const f = fixture(), abort = new AbortController(), hop = await createGitHubHttpsTransport(f.send, 15, 150)(artifact, 3, abort.signal);
  const consuming = consume(hop); abort.abort();
  await assert.rejects(consuming, /^Error: update-aborted$/);
  assert.equal(f.request.destroyed, true); assert.equal(f.response.destroyed, true);
});
for (const value of [0, -1, 1.5, NaN, Infinity, 600_001]) test('invalid artifact deadline rejected before request: ' + value, () => {
  const f = fixture();
  assert.throws(() => createGitHubHttpsTransport(f.send, 60_000, value), /^Error: update-deadline-invalid$/);
  assert.equal(f.calls.length, 0);
});
test('metadata maximum remains 60 seconds even with an extended artifact budget', () => {
  const f = fixture();
  assert.throws(() => createGitHubHttpsTransport(f.send, 60_001, 600_000), /^Error: update-deadline-invalid$/);
  assert.equal(f.calls.length, 0);
});
for (const [value, complete] of [['ab', true], ['abcd', true], ['abc', false]] as const) test('extended budget preserves length/completion refusal: ' + value + '/' + complete, async () => {
  const f = fixture(), hop = await createGitHubHttpsTransport(f.send, 15, 150)(artifact, 3, new AbortController().signal);
  f.finish(value, complete); await assert.rejects(consume(hop)); assert.equal(f.request.destroyed, true); assert.equal(f.calls.length, 1);
});

for (const [name, duration, expected] of [
  ['injected request only', undefined, 600_000],
  ['explicit sixty seconds', 60_000, 60_000],
] as const) test(name + ' resolves the artifact default without waiting for it', async () => {
  const f = fixture(), originalTimer = globalThis.setTimeout, durations: number[] = [];
  try {
    globalThis.setTimeout = ((callback: (...args: any[]) => void, delay?: number, ...args: any[]) => {
      durations.push(delay!); return originalTimer(callback, delay, ...args);
    }) as typeof setTimeout;
    const transport = duration === undefined ? createGitHubHttpsTransport(f.send) : createGitHubHttpsTransport(f.send, duration);
    const hop = await transport(artifact, 3, new AbortController().signal);
    f.finish(); assert.equal(await consume(hop), 'abc'); assert.deepEqual(durations, [expected]);
  } finally { globalThis.setTimeout = originalTimer; }
});
test('explicit undefined metadata duration uses production defaults', async () => {
  const f = fixture(), originalTimer = globalThis.setTimeout, durations: number[] = [];
  try {
    globalThis.setTimeout = ((callback: (...args: any[]) => void, delay?: number, ...args: any[]) => {
      durations.push(delay!); return originalTimer(callback, delay, ...args);
    }) as typeof setTimeout;
    const hop = await createGitHubHttpsTransport(f.send, undefined)(artifact, 3, new AbortController().signal);
    f.finish(); assert.equal(await consume(hop), 'abc'); assert.deepEqual(durations, [600_000]);
  } finally { globalThis.setTimeout = originalTimer; }
});
for (const value of [null, NaN, 0, 60_001]) test('invalid explicit metadata duration cannot select production defaults: ' + value, () => {
  const f = fixture();
  assert.throws(() => createGitHubHttpsTransport(f.send, value as number), /^Error: update-deadline-invalid$/);
  assert.equal(f.calls.length, 0);
});


