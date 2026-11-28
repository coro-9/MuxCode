// Auth persistence lifecycle under test (UX4-04): normal close, quit,
// hide, and host shutdown must never log out or clear proven state.
// Only explicit Sign out (official `muse logout` + clearProven) and
// genuine turn-time revocation signals may do that. The close/quit/hide
// paths own no auth call at all — these tests lock the AuthService
// surface that makes that true, with a spawn recorder proving no
// `logout` subcommand escapes except through signOut().

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { spawn } from 'node:child_process';
import { AuthService, type AuthServiceDeps } from './auth-service.js';

function testDeps(spawnCalls: unknown[][]): AuthServiceDeps {
  return {
    stateDir: mkdtempSync(join(tmpdir(), 'auth-life-')),
    emit: () => undefined,
    openBrowser: async () => undefined,
    spawnFn: ((...args: unknown[]) => {
      spawnCalls.push(args);
      throw new Error('discovery spawn blocked in test');
    }) as unknown as typeof spawn,
  };
}

function logoutCalls(calls: unknown[][]): unknown[][] {
  return calls.filter(
    (args) =>
      Array.isArray(args[1]) && (args[1] as unknown[]).includes('logout'),
  );
}

describe('auth persistence lifecycle (UX4-04)', () => {
  it('restores proven state across restarts: quit is not sign-out', async () => {
    const calls: unknown[][] = [];
    const deps = testDeps(calls);
    writeFileSync(
      join(deps.stateDir, 'auth-state.json'),
      JSON.stringify({
        version: 1,
        lastProven: true,
        provenAt: '2026-09-07T00:00:00.000Z',
      }),
      'utf8',
    );
    // First launch after a real login.
    const first = new AuthService(deps);
    await first.init();
    assert.equal(first.status('ready').lastProven, true);
    // "Restart": a fresh service over the same userData. Nothing in the
    // quit path writes, so the proven bit survives untouched.
    const second = new AuthService(deps);
    await second.init();
    assert.equal(second.status('ready').lastProven, true);
    assert.deepEqual(logoutCalls(calls), []);
  });

  it('read paths never spawn anything, let alone logout', async () => {
    const calls: unknown[][] = [];
    const svc = new AuthService(testDeps(calls));
    await svc.init();
    svc.status('ready');
    svc.status('starting');
    svc.cancelLogin(); // no flow: pure no-op
    assert.deepEqual(calls, []);
  });

  it('failed login discovery fails staged without touching credentials', async () => {
    const calls: unknown[][] = [];
    const svc = new AuthService(testDeps(calls));
    await svc.init();
    const r = await svc.beginLogin();
    assert.equal(r.started, false);
    assert.deepEqual(logoutCalls(calls), []);
    assert.equal(svc.isFlowActive(), false);
  });

  it('failed signOut is reported and disables execution across restart without claiming official logout', async () => {
    const calls: unknown[][] = [];
    const deps = testDeps(calls);
    writeFileSync(
      join(deps.stateDir, 'auth-state.json'),
      JSON.stringify({
        version: 1,
        lastProven: true,
        provenAt: '2026-09-07T00:00:00.000Z',
      }),
      'utf8',
    );
    const svc = new AuthService(deps);
    await svc.init();
    // No native binary: report failure, retain official ownership, and fence execution.
    await assert.rejects(svc.signOut(), /not installed/);
    assert.equal(svc.isLogoutUnconfirmed(),true);
    assert.equal(svc.status('ready').lastProven, false);
    assert.deepEqual(logoutCalls(calls), []);
    const again = new AuthService(deps);
    await again.init();
    assert.equal(again.status('ready').lastProven, false);
    assert.equal(again.isLogoutUnconfirmed(),true);
  });
});
