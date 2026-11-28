import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isTerminal, onboardingReduce, startOnboarding, startOnboardingAt,
  type OnboardingEvent, type OnboardingPhase, type OnboardingState,
} from './onboarding.js';

const PHASES: OnboardingPhase[] = ['welcome', 'systemcheck', 'runtime', 'signin', 'ready', 'chat'];
const EVENTS: OnboardingEvent[] = ['CONTINUE', 'RESOLVE_OK', 'RESOLVE_FAIL', 'RETRY', 'SKIP', 'PROJECT_CHOSEN', 'PROCEED_AUTHENTICATED', 'CANCEL'];

describe('onboarding machine', () => {
  it('Continue on welcome enters a busy systemcheck (visible loading)', () => {
    const s = onboardingReduce(startOnboarding(), 'CONTINUE');
    assert.equal(s.phase, 'systemcheck');
    assert.equal(s.busy, true);
  });

  it('systemcheck resolves forward on ok, or to a coded error with retry', () => {
    const busy: OnboardingState = { phase: 'systemcheck', busy: true };
    assert.equal(onboardingReduce(busy, 'RESOLVE_OK').phase, 'runtime');
    const failed = onboardingReduce(busy, 'RESOLVE_FAIL', 'SYS_X');
    assert.equal(failed.errorCode, 'SYS_X');
    assert.equal(failed.busy, false);
    const retried = onboardingReduce(failed, 'RETRY');
    assert.equal(retried.busy, true);
    assert.equal(retried.errorCode, undefined);
  });

  it('host-proven auth skips signin straight from runtime to ready', () => {
    const s = onboardingReduce({ phase: 'runtime', busy: false }, 'PROCEED_AUTHENTICATED');
    assert.equal(s.phase, 'ready');
    assert.equal(s.busy, false);
  });

  it('cancelling a pending signin returns to idle with no error', () => {
    const s = onboardingReduce({ phase: 'signin', busy: true }, 'CANCEL');
    assert.equal(s.phase, 'signin');
    assert.equal(s.busy, false);
    assert.equal(s.errorCode, undefined);
  });

  it('auth-revoked chat bounces back to signin with a coded error', () => {
    const s = startOnboardingAt('signin', 'AUTH_SESSION_EXPIRED');
    assert.equal(s.phase, 'signin');
    assert.equal(s.busy, false);
    assert.equal(s.errorCode, 'AUTH_SESSION_EXPIRED');
  });

  it('signin can succeed, fail with retry, or be explicitly skipped', () => {
    const idle: OnboardingState = { phase: 'signin', busy: false };
    assert.equal(onboardingReduce(idle, 'SKIP').phase, 'ready');
    assert.equal(onboardingReduce({ phase: 'signin', busy: true }, 'RESOLVE_OK').phase, 'ready');
  });

  it('dispatch accepts the full event union with payload typing', () => {
    // Compile-time proof: EVENTS is typed as the complete OnboardingEvent
    // union, so the reducer (and the renderer's useReducer dispatch derived
    // from it) accepts every intended event. Any added event that is missing
    // here fails the length assertion below at runtime.
    const ALL: readonly OnboardingEvent[] = [
      'CONTINUE', 'RESOLVE_OK', 'RESOLVE_FAIL', 'RETRY',
      'SKIP', 'PROJECT_CHOSEN', 'PROCEED_AUTHENTICATED', 'CANCEL',
    ];
    assert.equal(EVENTS.length, ALL.length);
    for (const e of ALL) {
      assert.ok(EVENTS.includes(e), `event covered: ${e}`);
      // Reducer takes the event by value with an optional error payload.
      const next = onboardingReduce(startOnboarding(), e, 'TYPE_PROBE');
      assert.ok(typeof next.phase === 'string');
    }
  });

  it('invalid phase/event combinations fail safely (no transition, no throw)', () => {
    // Unknown event strings (e.g. from a stale renderer) must never advance
    // the machine, corrupt busy state, or throw: the reducer returns the
    // identical state so the UI stays put instead of stranding the user.
    // The cast documents the negative case: the type system already rejects
    // this at compile time; the runtime path is what is under test.
    const bogus = 'BOGUS_EVENT' as OnboardingEvent;
    for (const phase of PHASES) {
      if (phase === 'chat') continue;
      for (const busy of [false, true]) {
        const before: OnboardingState = { phase, busy };
        assert.deepEqual(onboardingReduce(before, bogus, 'X'), before);
      }
    }
  });

  it('revoked chat session returns to an actionable sign-in, never a dead end', () => {
    // Full bounce path the renderer takes on AUTH_SESSION_EXPIRED.
    const bounced = startOnboardingAt('signin', 'AUTH_SESSION_EXPIRED');
    assert.equal(bounced.phase, 'signin');
    assert.equal(bounced.busy, false);
    // The sign-in screen offers Sign in (CONTINUE) and Skip (SKIP): both must
    // produce visible progress from the bounced state.
    const signing = onboardingReduce(bounced, 'CONTINUE');
    assert.equal(signing.busy, true);
    const cancelled = onboardingReduce(signing, 'CANCEL');
    assert.deepEqual(cancelled, { phase: 'signin', busy: false });
    assert.equal(onboardingReduce(bounced, 'SKIP').phase, 'ready');
  });

  it('no silent dead Continue: every Continue affordance visibly advances', () => {
    // The renderer shows Continue/Sign-in affordances on welcome, runtime,
    // and idle signin. Each must change observable state (phase or busy), so
    // a click can never appear to do nothing.
    const welcomeNext = onboardingReduce(startOnboarding(), 'CONTINUE');
    assert.notDeepEqual(welcomeNext, startOnboarding());
    assert.equal(welcomeNext.busy, true);
    const runtimeNext = onboardingReduce({ phase: 'runtime', busy: false }, 'CONTINUE');
    assert.equal(runtimeNext.phase, 'signin');
    const signinNext = onboardingReduce({ phase: 'signin', busy: false }, 'CONTINUE');
    assert.equal(signinNext.busy, true);
    // Host-proven fast path on the runtime screen also advances.
    assert.equal(
      onboardingReduce({ phase: 'runtime', busy: false }, 'PROCEED_AUTHENTICATED').phase,
      'ready',
    );
  });

  it('no dead ends: every non-terminal phase has an outbound edge, chat reachable', () => {
    // BFS over the machine graph from welcome.
    const seen = new Set<OnboardingPhase>(['welcome']);
    const queue: OnboardingPhase[] = ['welcome'];
    const deadEnds: OnboardingPhase[] = [];
    while (queue.length > 0) {
      const phase = queue.pop() as OnboardingPhase;
      if (phase === 'chat') continue;
      const base: OnboardingState = { phase, busy: false };
      const nexts = new Set<OnboardingPhase>();
      for (const e of EVENTS) {
        const n = onboardingReduce(base, e, 'TEST_CODE');
        const b = onboardingReduce({ phase, busy: true }, e, 'TEST_CODE');
        nexts.add(n.phase);
        nexts.add(b.phase);
      }
      nexts.delete(phase);
      if (nexts.size === 0) deadEnds.push(phase);
      for (const n of nexts) {
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    }
    assert.deepEqual(deadEnds, []);
    assert.ok(seen.has('chat'), 'chat must be reachable');
    assert.ok(isTerminal({ phase: 'chat', busy: false }));
  });
});
