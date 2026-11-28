// Provider readiness fan-out under test (MUX-04 F01/§03): legacy auth
// and host transitions notify observers so the provider layer can
// re-publish one authoritative connection snapshot. Observer failures
// never break the underlying transition. Chromium-free.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { spawn } from 'node:child_process';
import { AuthService, type AuthServiceDeps } from '../auth-service.js';
import { HostService } from '../host-service.js';

function authDeps(): AuthServiceDeps {
  return {
    stateDir: mkdtempSync(join(tmpdir(), 'auth-notify-')),
    emit: () => undefined,
    openBrowser: async () => undefined,
    spawnFn: (() => {
      throw new Error('no spawn in test');
    }) as unknown as typeof spawn,
  };
}

describe('readiness fan-out', () => {
  it('auth proven-ness changes notify observers', async () => {
    const svc = new AuthService(authDeps());
    let calls = 0;
    const off = svc.onChange(() => {
      calls++;
    });
    await svc.clearProven();
    assert.equal(calls, 1, 'sign-out/revocation fans out');
    await svc.cancelLogin();
    assert.equal(calls, 1, 'no-op cancel stays silent');
    off();
    await svc.clearProven();
    assert.equal(calls, 1, 'unsubscribed');
  });

  it('observer failures never break auth transitions', async () => {
    const svc = new AuthService(authDeps());
    svc.onChange(() => {
      throw new Error('observer boom');
    });
    await svc.clearProven();
    assert.equal(svc.status('ready').lastProven, false, 'transition applied');
  });

  it('observers receive no payload and fire once per transition', async () => {
    const svc = new AuthService(authDeps());
    const arities: number[] = [];
    svc.onChange((...args: unknown[]) => {
      arities.push(args.length);
    });
    await svc.clearProven();
    await svc.clearProven();
    svc.cancelLogin();
    assert.deepEqual(
      arities,
      [0, 0],
      'one zero-arg notification per transition, silence on no-op cancel',
    );
  });

  it('host status transitions notify observers', async () => {
    const host = new HostService();
    const seen: string[] = [];
    host.onStatusChange(() => {
      seen.push(host.getStatus().state);
    });
    await host.stop();
    assert.ok(seen.includes('stopped'), `stop fans out (${seen})`);
  });

  it('host observer failures never break status writes', async () => {
    const host = new HostService();
    host.onStatusChange(() => {
      throw new Error('observer boom');
    });
    await host.stop();
    assert.equal(host.getStatus().state, 'stopped');
  });
});
