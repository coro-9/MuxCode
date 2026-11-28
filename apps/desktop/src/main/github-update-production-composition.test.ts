// Real installed-controller composition with the transport capability omitted.
// Synthetic signed feed and HTTPS/timer interception only: no socket, native
// operation, installed application or minute-long wait.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { createInstalledUpdateController, type InstalledUpdateCapabilities } from './installed-update-runtime.js';
import { updateFixture } from './app-updates.fixture.js';

test('installed runtime zero-argument transport uses 60-second metadata and 600-second artifact budgets', async () => {
  const f = updateFixture(), before = f.ledger.read();
  const nativeHttps: typeof import('node:https') = createRequire(join(process.cwd(), 'package.json'))('node:https');
  const originalRequest = nativeHttps.request, originalTimer = globalThis.setTimeout;
  const durations: number[] = [], requests: string[] = [], timers: ReturnType<typeof setTimeout>[] = [];
  const caps: InstalledUpdateCapabilities = {
    identity: f.adapter.identity, directory: 'TEST-ONLY-NOT-USED',
    maxArtifactBytes: f.source.publisher.maxArtifactBytes, adapter: f.adapter,
    ledger: f.ledger, clock: () => f.now, authorize: () => true,
    // Deliberately no transport property. The unchanged installed runtime must
    // construct the actual production default factory with zero arguments.
  };
  try {
    globalThis.setTimeout = ((callback: (...args: any[]) => void, delay?: number, ...args: any[]) => {
      if (delay === 60_000 || delay === 600_000) durations.push(delay);
      const timer = originalTimer(callback, delay, ...args); timers.push(timer); return timer;
    }) as typeof setTimeout;
    nativeHttps.request = ((url: URL, options: import('node:https').RequestOptions) => {
      requests.push(url.href);
      assert.equal(options.method, 'GET'); assert.equal(options.agent, false);
      assert.equal(options.rejectUnauthorized, true); assert.equal((options.headers as Record<string, unknown>)?.['Accept-Encoding'], 'identity');
      let bytes: Buffer;
      if (url.hostname === 'api.github.com') bytes = Buffer.from(JSON.stringify(f.release()));
      else if (url.hostname === 'github.com' && url.pathname.endsWith('/muxcode-update.json')) bytes = f.encode(f.metadata);
      else if (url.href === f.metadata.artifactUrl) { bytes = Buffer.from(f.payload); bytes[0] ^= 1; }
      else throw Error('unexpected-synthetic-route');
      const response: any = new PassThrough();
      response.statusCode = 200; response.headers = {'content-length': String(bytes.length)}; response.complete = false;
      const request: any = new EventEmitter(); request.destroyed = false;
      request.destroy = (error?: Error) => {
        if (!request.destroyed) { request.destroyed = true; if (error) queueMicrotask(() => request.emit('error', error)); }
        return request;
      };
      request.end = () => queueMicrotask(() => {
        request.emit('response', response); response.complete = true; response.end(bytes);
      });
      return request;
    }) as typeof nativeHttps.request;
    syncBuiltinESMExports();
    const controller = createInstalledUpdateController(f.source, caps);
    const offered = await controller.check(() => true);
    assert.equal(offered.state, 'verified-available'); if (offered.state !== 'verified-available') throw Error('fixture');
    const result = await controller.action({kind: 'download-install', token: offered.offerId, approved: true}, () => true);
    assert.deepEqual(result, {state: 'blocked', reason: 'update-artifact-integrity-invalid'});
    assert.equal(requests.length, 3); assert.deepEqual(durations, [60_000, 60_000, 600_000]);
    assert.deepEqual(f.ledger.read(), before); assert.ok(f.effects.includes('discard'));
    assert.ok(!f.effects.includes('qualify')); assert.ok(!f.effects.includes('fake-prepare-install'));
  } finally {
    nativeHttps.request = originalRequest; syncBuiltinESMExports(); globalThis.setTimeout = originalTimer;
    for (const timer of timers) clearTimeout(timer);
  }
});

