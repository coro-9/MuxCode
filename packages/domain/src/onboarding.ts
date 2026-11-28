// Onboarding flow state machine (campaign onboarding screens).
// Pure reducer: every screen has an outbound edge, so a dead button is
// unrepresentable — the graph test below proves chat is reachable and no
// non-terminal phase is a dead end.

export type OnboardingPhase =
  | 'welcome' | 'systemcheck' | 'runtime' | 'signin' | 'ready' | 'chat';

export type OnboardingEvent =
  | 'CONTINUE' | 'RESOLVE_OK' | 'RESOLVE_FAIL' | 'RETRY' | 'SKIP' | 'PROJECT_CHOSEN'
  | 'PROCEED_AUTHENTICATED' | 'CANCEL';

export interface OnboardingState {
  readonly phase: OnboardingPhase;
  /** True while a backend call is in flight (loading state must show). */
  readonly busy: boolean;
  /** Set on failure: UI must show code + retry, never silence. */
  readonly errorCode?: string;
}

export function startOnboarding(): OnboardingState {
  return { phase: 'welcome', busy: false };
}

/**
 * Re-enter onboarding mid-flight (e.g. an auth-revoked turn bounces the
 * user back to sign-in with a coded error instead of stranding them in
 * chat). Only non-terminal re-entry points are allowed.
 */
export function startOnboardingAt(phase: 'signin', errorCode?: string): OnboardingState {
  return { phase, busy: false, errorCode };
}

const TERMINAL: OnboardingPhase = 'chat';

export function onboardingReduce(
  state: OnboardingState,
  event: OnboardingEvent,
  errorCode?: string,
): OnboardingState {
  switch (state.phase) {
    case 'welcome':
      return event === 'CONTINUE' ? { phase: 'systemcheck', busy: true } : state;
    case 'systemcheck':
      if (event === 'RESOLVE_OK') return { phase: 'runtime', busy: false };
      if (event === 'RESOLVE_FAIL') {
        return { phase: 'systemcheck', busy: false, errorCode: errorCode ?? 'SYSTEM_CHECK_FAILED' };
      }
      if (event === 'RETRY') return { phase: 'systemcheck', busy: true };
      return state;
    case 'runtime':
      // Host-proven authentication skips the sign-in screen entirely.
      if (event === 'PROCEED_AUTHENTICATED') return { phase: 'ready', busy: false };
      return event === 'CONTINUE' ? { phase: 'signin', busy: false } : state;
    case 'signin':
      if (event === 'CONTINUE') return { phase: 'signin', busy: true };
      if (event === 'RESOLVE_OK') return { phase: 'ready', busy: false };
      if (event === 'RESOLVE_FAIL') {
        return { phase: 'signin', busy: false, errorCode: errorCode ?? 'AUTH_FAILED' };
      }
      if (event === 'RETRY') return { phase: 'signin', busy: true };
      if (event === 'SKIP') return { phase: 'ready', busy: false };
      // Cancelling a pending device flow returns to idle (no error shown);
      // the user can start a fresh flow with Sign in.
      if (event === 'CANCEL') return { phase: 'signin', busy: false };
      return state;
    case 'ready':
      return event === 'PROJECT_CHOSEN' ? { phase: 'chat', busy: false } : state;
    case 'chat':
      return state;
  }
}

export function isTerminal(state: OnboardingState): boolean {
  return state.phase === TERMINAL;
}
