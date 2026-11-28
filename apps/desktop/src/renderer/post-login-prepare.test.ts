// AUTH_C regression: after a proven official login success the app must
// trigger the EXISTING runtime preparation exactly once — and never for
// failed/cancelled logins, never over a live/preparing host, never by
// weakening the host-readiness gate. Behavioral tests below drive the real
// orchestration module with stubbed boundaries; static guards pin the
// renderer wiring and the auth-state gate the fix must not touch.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  runPostLoginPrepare,
  shouldPrepareHostAfterLogin,
  type PostLoginPrepareDeps,
} from './post-login-prepare.js';

const RENDERER_SRC = resolve('apps/desktop/src/renderer');
const APP_SRC = readFileSync(join(RENDERER_SRC, 'app.tsx'), 'utf8').replace(/\s+/g,' ');

interface Script {
  repairCalls: number;
  stateCalls: number;
  readyCalls: number;
  failedDetails: string[];
  repairBehavior: () => { state: string; detail: string } | Promise<{ state: string; detail: string }>;
  hostState: string | null | undefined;
  stateThrows: boolean;
  repairThrows: boolean;
  cancelled: boolean;
}

function makeScript(overrides: Partial<Script> = {}): { script: Script; deps: PostLoginPrepareDeps } {
  const script: Script = {
    repairCalls: 0,
    stateCalls: 0,
    readyCalls: 0,
    failedDetails: [],
    repairBehavior: () => ({ state: 'ready', detail: 'Official Muse engine ready (handshake + schema check passed).' }),
    hostState: 'stopped',
    stateThrows: false,
    repairThrows: false,
    cancelled: false,
    ...overrides,
  };
  const deps: PostLoginPrepareDeps = {
    terminal: 'succeeded',
    getHostState: () => {
      script.stateCalls += 1;
      if (script.stateThrows) throw new Error('STATUS_UNREADABLE');
      return script.hostState;
    },
    repairHost: () => {
      script.repairCalls += 1;
      if (script.repairThrows) throw new Error('REPAIR_IPC_FAILED');
      return Promise.resolve(script.repairBehavior());
    },
    isCancelled: () => script.cancelled,
    onHostReady: () => {
      script.readyCalls += 1;
    },
    onPrepareFailed: (detail: string) => {
      script.failedDetails.push(detail);
    },
    repairFailedDetail: 'The Muse host is unreachable. See Diagnostics and retry.',
  };
  return { script, deps };
}

describe('post-login preparation decision', () => {
  it('prepares only when no live host exists to protect', () => {
    for (const live of ['ready', 'starting', 'degraded']) {
      assert.equal(shouldPrepareHostAfterLogin(live), false, `host ${live} must not be recycled`);
    }
    const absent: Array<string | null | undefined> = ['stopped', 'failed', 'unknown', '', null, undefined];
    for (const state of absent) {
      assert.equal(shouldPrepareHostAfterLogin(state), true, `host ${String(state)} needs preparation`);
    }
  });
});

describe('successful login triggers existing preparation exactly once', () => {
  it('repairs once and advances when the host was stopped', async () => {
    const { script, deps } = makeScript({ hostState: 'stopped' });
    const outcome = await runPostLoginPrepare(deps);
    assert.equal(outcome, 'advanced-ready');
    assert.equal(script.repairCalls, 1, 'existing repair path triggered exactly once');
    assert.equal(script.readyCalls, 1, 'onboarding advances after host readiness');
    assert.deepEqual(script.failedDetails, []);
  });

  it('repairs once and advances when a previous host run failed', async () => {
    const { script, deps } = makeScript({ hostState: 'failed' });
    const outcome = await runPostLoginPrepare(deps);
    assert.equal(outcome, 'advanced-ready');
    assert.equal(script.repairCalls, 1);
    assert.equal(script.readyCalls, 1);
  });

  it('still attempts repair when host status is unreadable', async () => {
    const { script, deps } = makeScript({ stateThrows: true });
    const outcome = await runPostLoginPrepare(deps);
    assert.equal(outcome, 'advanced-ready');
    assert.equal(script.repairCalls, 1, 'unreadable status must not strand a proven login');
  });
});

describe('failed and cancelled logins never trigger preparation', () => {
  it('failed login triggers nothing', async () => {
    const { script, deps } = makeScript({ hostState: 'stopped' });
    const outcome = await runPostLoginPrepare({ ...deps, terminal: 'failed' });
    assert.equal(outcome, 'not-success');
    assert.equal(script.repairCalls, 0);
    assert.equal(script.stateCalls, 0, 'no host probing after a failed login');
    assert.equal(script.readyCalls, 0);
    assert.deepEqual(script.failedDetails, []);
  });

  it('cancelled login triggers nothing', async () => {
    const { script, deps } = makeScript({ hostState: 'stopped' });
    const outcome = await runPostLoginPrepare({ ...deps, terminal: 'cancelled' });
    assert.equal(outcome, 'not-success');
    assert.equal(script.repairCalls, 0);
    assert.equal(script.stateCalls, 0);
    assert.equal(script.readyCalls, 0);
    assert.deepEqual(script.failedDetails, []);
  });
});

describe('no duplicate host process', () => {
  it('already-ready host advances without repair', async () => {
    const { script, deps } = makeScript({ hostState: 'ready' });
    const outcome = await runPostLoginPrepare(deps);
    assert.equal(outcome, 'already-ready');
    assert.equal(script.repairCalls, 0, 'a ready host must not be restarted');
    assert.equal(script.readyCalls, 1, 'onboarding still advances');
  });

  it('already-preparing host advances without a parallel preparation', async () => {
    const { script, deps } = makeScript({ hostState: 'starting' });
    const outcome = await runPostLoginPrepare(deps);
    assert.equal(outcome, 'already-preparing');
    assert.equal(script.repairCalls, 0, 'no second preparation alongside the in-flight one');
    assert.equal(script.readyCalls, 1);
  });

  it('degraded host is left alone', async () => {
    const { script, deps } = makeScript({ hostState: 'degraded' });
    const outcome = await runPostLoginPrepare(deps);
    assert.equal(outcome, 'already-preparing');
    assert.equal(script.repairCalls, 0, 'a live host is never recycled from the login path');
  });
});

describe('preparation failure keeps proven credentials and stays repairable', () => {
  it('failed repair surfaces retry state without advancing or signing out', async () => {
    const { script, deps } = makeScript({
      hostState: 'stopped',
      repairBehavior: () => ({ state: 'failed', detail: 'Engine not ready: HOST_SPAWN_FAILED' }),
    });
    const outcome = await runPostLoginPrepare(deps);
    assert.equal(outcome, 'prepare-failed');
    assert.equal(script.repairCalls, 1);
    assert.equal(script.readyCalls, 0, 'never advance before host readiness is established');
    assert.deepEqual(script.failedDetails, ['Engine not ready: HOST_SPAWN_FAILED']);
  });

  it('a throwing repair call surfaces the fallback detail instead of rejecting', async () => {
    const { script, deps } = makeScript({ hostState: 'stopped', repairThrows: true });
    const outcome = await runPostLoginPrepare(deps);
    assert.equal(outcome, 'prepare-failed');
    assert.deepEqual(script.failedDetails, ['The Muse host is unreachable. See Diagnostics and retry.']);
    assert.equal(script.readyCalls, 0);
  });

  it('failure stays repairable: a later retry runs preparation again', async () => {
    let attempt = 0;
    const { script, deps } = makeScript({
      hostState: 'stopped',
      repairBehavior: () => {
        attempt += 1;
        return attempt === 1
          ? { state: 'failed', detail: 'Engine not ready: HOST_SPAWN_FAILED' }
          : { state: 'ready', detail: 'Official Muse engine ready (handshake + schema check passed).' };
      },
    });
    assert.equal(await runPostLoginPrepare(deps), 'prepare-failed');
    assert.equal(await runPostLoginPrepare(deps), 'advanced-ready', 'retry repairs without a new Meta login');
    assert.equal(script.repairCalls, 2);
    assert.equal(script.readyCalls, 1);
  });
});

describe('abandoned runs settle quietly', () => {
  it('cancellation before the status read triggers nothing', async () => {
    const { script, deps } = makeScript({ hostState: 'stopped', cancelled: true });
    const outcome = await runPostLoginPrepare(deps);
    assert.equal(outcome, 'cancelled');
    assert.equal(script.stateCalls, 0);
    assert.equal(script.repairCalls, 0);
    assert.equal(script.readyCalls, 0);
  });
});

describe('renderer wiring (static guards)', () => {
  it('routes login success through the post-login preparation', () => {
    assert.ok(APP_SRC.includes('runPostLoginPrepare'), 'app.tsx must invoke the post-login preparation');
    const succeededAt = APP_SRC.indexOf("payload.type === 'succeeded'");
    assert.ok(succeededAt !== -1, 'succeeded branch exists');
    const prepareAt = APP_SRC.indexOf('void prepareAfterLoginSuccess');
    assert.ok(prepareAt > succeededAt, 'succeeded branch triggers preparation after proven success');
  });

  it('failed/cancelled branches trigger no preparation', () => {
    const failedAt = APP_SRC.indexOf("payload.type === 'failed'");
    const tailAnchor = 'return () => { cancelled = true; unsubscribe(); };';
    const tailAt = APP_SRC.indexOf(tailAnchor);
    assert.ok(failedAt !== -1 && tailAt > failedAt, 'failed branch through effect cleanup found');
    const region = APP_SRC.slice(failedAt, tailAt);
    for (const trigger of ['repairRuntime', 'prepareAfterLoginSuccess', 'runPostLoginPrepare', 'prepareEngine']) {
      assert.ok(!region.includes(trigger), `failed/cancelled path must not reference ${trigger}`);
    }
  });

  it('failure box in the signin phase retries the engine only', () => {
    const signinPhase = APP_SRC.slice(APP_SRC.indexOf("{state.phase === 'signin'"));
    assert.ok(signinPhase.includes('ENGINE_PREPARE_FAILED'), 'signin phase surfaces the existing engine retry state');
    assert.ok(signinPhase.includes('prepareAfterLoginSuccess'),
      'signin engine retry re-runs preparation, never a new Meta login');
  });

  it('success is still proven only by the official process after persistence', () => {
    const authSrc = readFileSync(resolve('apps/desktop/src/main/auth-service.ts'), 'utf8');
    const succeededSites = authSrc.match(/type: 'succeeded'/g) ?? [];
    assert.equal(succeededSites.length, 1, 'exactly one success emission site');
    assert.ok(
      authSrc.indexOf('this.markProven()') < authSrc.indexOf("type: 'succeeded'"),
      'success emits only after lastProven persistence settles',
    );
  });

  it('the host-readiness gate is not weakened', () => {
    const domainAuth = readFileSync(resolve('packages/domain/src/auth.ts'), 'utf8');
    assert.ok(
      domainAuth.includes('if (input.lastProven && hostReady) return \'authenticated\''),
      'authenticated still requires lastProven AND a ready host',
    );
    assert.ok(
      !domainAuth.includes('lastProven === true') || domainAuth.includes('lastProven && hostReady'),
      'no lastProven-only shortcut may report authenticated',
    );
  });
});
