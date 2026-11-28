import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

/** Exercise the production entrypoint's actual factory without booting
 * Electron or a provider. Only HostService and OS/runtime ports are fakes.
 * Loading index.ts normally would start the app before the test can bind
 * these seams, so extract this lexical factory and strip its TS types. */
function rig() {
  const source = readFileSync(resolve('apps/desktop/src/main/index.ts'), 'utf8');
  const start = source.indexOf('const ensureRestrictedMuseHost =');
  const end = source.indexOf('const museProvider =', start);
  assert.ok(start >= 0 && end > start, 'production restricted-host factory must exist');
  const esbuild = createRequire(resolve('package.json'))('esbuild') as { transformSync(source: string, options: unknown): { code: string } };
  const body = esbuild.transformSync(source.slice(start, end), { loader: 'ts', format: 'cjs' }).code;
  const homes: { home: string; nativeToolset: string[] }[] = [];
  const configs = new Map<string, string[]>();
  let fail = false;
  class Host {
    state = 'stopped';
    getStatus() { return { state: this.state }; }
    setApprovalSink() {}
    async start(config: { museHome: string }) {
      homes.push({ home: config.museHome, nativeToolset: configs.get(config.museHome)! });
      if (fail) throw Error('offline-start-failure');
      this.state = 'ready';
      return this.getStatus();
    }
  }
  const ensure = new Function('restrictedMuseLanes', 'HostService', 'providers', 'userData', 'join', 'materializeRestrictedMuseHome', 'resolveNativeMuseTarget', 'nativeRestrictedServeArgs', 'checkWindowsSandbox', `${body}\nreturn ensureRestrictedMuseHost;`)(
    new Map(), Host, { adapter: () => ({}) }, 'D:/offline-userdata', join,
    (home: string, tools: string[]) => configs.set(home, [...tools]), async () => ({ museExe: 'offline-never-spawned' }), () => ({ exe: 'offline', args: [] }), () => ({}),
  ) as (tools: readonly string[]) => Promise<Host>;
  return { ensure, homes, fail: (value: boolean) => { fail = value; } };
}

test('campaign: restricted Muse catalogs keep distinct immutable home ownership over restarts', async () => {
  const r = rig();
  const research = await r.ensure(['web_search']);
  const risk = await r.ensure([]);
  const initialResearch = r.homes[0]!.home, initialRisk = r.homes[1]!.home;
  assert.notEqual(initialResearch, initialRisk);
  research.state = 'stopped';
  await r.ensure(['web_search']);
  assert.equal(r.homes[2]!.home, initialResearch);
  assert.notEqual(r.homes[2]!.home, initialRisk);
  assert.deepEqual(r.homes[2]!.nativeToolset, ['web_search']);
  risk.state = 'stopped';
  await r.ensure([]);
  assert.equal(r.homes[3]!.home, initialRisk);
  assert.deepEqual(r.homes[3]!.nativeToolset, []);
});

test('campaign: shared restricted-host failure propagates once, cleans startup and retries without unhandled rejection', async () => {
  const r = rig();
  r.fail(true);
  const first = r.ensure(['web_search']), second = r.ensure(['web_search']);
  assert.equal(first, second, 'same catalog shares one in-progress start');
  await assert.rejects(first, /offline-start-failure/);
  await assert.rejects(second, /offline-start-failure/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(r.homes.length, 1);
  r.fail(false);
  const recovered = await r.ensure(['web_search']);
  assert.equal(recovered.state, 'ready');
  assert.equal(r.homes.length, 2);
  assert.equal(r.homes[0]!.home, r.homes[1]!.home);
});
