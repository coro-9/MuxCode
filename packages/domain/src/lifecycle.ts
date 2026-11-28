// Application lifecycle decisions (campaign bootstrap/single-instance rules).
// Pure functions so the required behaviors are unit-provable:
//   - a healthy launch opens the main window directly (no bootstrap window);
//   - preparation UI appears only when preparation is genuinely required;
//   - closing the app during preparation never relaunches it afterwards;
//   - a second launch focuses the running instance instead of bootstrapping;
//   - resume-after-restart checkpoints run at most once per restart.

export type BootAction = 'open-main' | 'prepare-once';

export interface BootHealth {
  /** All prerequisites already healthy (WSL, distro, muse, auth probe). */
  readonly healthy: boolean;
  /** Genuine preparation work is still required. */
  readonly preparationNeeded: boolean;
  /** OS restart was required and has now happened; resume checkpoints once. */
  readonly restartResumePending: boolean;
}

/**
 * Decide what a launch does. Healthy launches open the main application
 * directly — no bootstrap/splash window, no delay. Preparation UI is shown
 * at most once per launch and only when work is actually required.
 */
export function decideBootAction(health: BootHealth): BootAction {
  if (health.preparationNeeded || health.restartResumePending) return 'prepare-once';
  return 'open-main';
}

export interface CloseDuringPreparation {
  /** The user closed the window or explicitly cancelled startup. */
  readonly userClosed: boolean;
  /** The user explicitly chose a restart/resume operation. */
  readonly explicitRestart: boolean;
}

/**
 * Background preparation must NOT reopen the application after the user
 * closed it, unless the user explicitly chose restart/resume.
 */
export function shouldRelaunchAfterClose(input: CloseDuringPreparation): boolean {
  return !input.userClosed || input.explicitRestart;
}

/** Duplicate launch behavior: there is exactly one sane outcome. */
export function resolveSecondInstance(): 'focus-existing' {
  return 'focus-existing';
}

/**
 * Restart-resume guard: after a required Windows restart the provisioning
 * checkpoint resumes exactly once; further launches are normal launches so
 * no relaunch loop can form.
 */
export function consumeRestartResume(resumePending: boolean): {
  readonly resumeNow: boolean;
  readonly stillPending: boolean;
} {
  if (!resumePending) return { resumeNow: false, stillPending: false };
  return { resumeNow: true, stillPending: false };
}
