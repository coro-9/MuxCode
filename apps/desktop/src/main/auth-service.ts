// AuthService: drives the OFFICIAL Meta account device flow through the
// native Windows Muse runtime. No Model API, no API keys, no passwords,
// no cookies, no token storage.
//
// Mechanism (verified against the official CLI 1.3.0): the app spawns the
// official native `muse login` binary with piped stdio, parses its
// user-visible device challenge (verification URL + user code) from output,
// opens the official authorization page in the user's default browser, and
// observes the official process for completion. Success is reported ONLY
// when the official host process itself proves it (exit 0 + success cue).
//
// Auth state stays owned by the official Muse profile: the granted token is
// written by the official binary into its own profile
// (%USERPROFILE%\.config\muse\auth.json). The app persists exactly
// one boolean — lastProven — so a relaunch can skip the sign-in screen; the
// first real turn re-confirms it, and an auth-revoked turn bounces back.

import { spawn, type ChildProcess } from 'node:child_process';
import { JsonStore } from '@muse-code-desktop/persistence';
import {
  classifyLoginExit, diagnoseLoginFailure, isAllowedAuthUrl, parseLoginOutput,
  resolveLaunchAuthState, summarizeLoginOutput,
  type AuthFailureCode, type AuthState, type ProvenLoginOutcome,
} from '@muse-code-desktop/domain/auth';
import type {
  AuthChallenge, AuthEvent, AuthFailureDetail, AuthLoginTarget, AuthStatusReport,
} from '@muse-code-desktop/shared-contracts';
import {
  nativeInstallGuidance,
  resolveNativeMuseTarget,
  type NativeMuseTarget,
} from './muse-target.js';

export interface AuthServiceDeps {
  /** Directory for app-managed state (Electron userData). No secrets here. */
  readonly stateDir: string;
  /** Push a device-flow notification to the renderer. */
  readonly emit: (event: AuthEvent) => void;
  /** Open the allowlisted official URL in the default browser. */
  readonly openBrowser: (url: string) => Promise<void>;
  /** Spawn helper (injectable for tests; default is node:child_process). */
  readonly spawnFn?: typeof spawn;
}

interface AuthStateFile {
  readonly version: 1;
  readonly lastProven: boolean;
  readonly provenAt: string | null;
  readonly logoutUnconfirmed?: boolean;
}

/** Device-code validity ceiling; the flow is killed past this watchdog. */
const LOGIN_WATCHDOG_MS = 11 * 60 * 1000;

export class AuthService {
  private readonly store: JsonStore<AuthStateFile>;
  private readonly deps: AuthServiceDeps;
  private loginChild: ChildProcess | null = null;
  private loginOpening: Promise<{ started: boolean; code: string; message: string; challenge?: AuthChallenge; failure?: AuthFailureDetail }> | null = null;
  private authEpoch = 0;
  private logoutError = false;
  private lastOutcome: ProvenLoginOutcome | undefined;
  private lastFailure: AuthFailureDetail | undefined;
  private lastTarget: AuthLoginTarget | undefined;
  private lastProven = false;
  /**
   * State-change observers (MUX-04 connected-provider repair): the
   * provider-neutral connection snapshot derives Meta readiness from this
   * service, so every proven-ness/flow transition must fan out to the
   * provider layer. Observers are isolated; a throwing listener never
   * breaks the auth transition.
   */
  private readonly changeListeners = new Set<() => void>();

  onChange(fn: () => void): () => void {
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  private notifyChanged(): void {
    for (const fn of this.changeListeners) {
      try {
        fn();
      } catch {
        /* Observer isolation. */
      }
    }
  }

  constructor(deps: AuthServiceDeps) {
    this.deps = deps;
    this.store = new JsonStore<AuthStateFile>(
      // stateDir is Electron userData (Windows path); forward slashes are
      // accepted by Win32 APIs, keeping this free of path-module coupling.
      `${deps.stateDir}/auth-state.json`,
      { version: 1, lastProven: false, provenAt: null },
    );
  }

  async init(): Promise<void> {
    const loaded = await this.store.load();
    this.lastProven = loaded.data.lastProven === true;
    this.logoutError = loaded.data.logoutUnconfirmed === true;
    if (loaded.recovered) this.lastProven = false;
  }

  isFlowActive(): boolean {
    return this.loginChild !== null || this.loginOpening !== null;
  }
  isLogoutUnconfirmed():boolean{return this.logoutError;}

  /** Diagnostics auth state for runtime/signin screens. */
  status(hostState: string): AuthStatusReport {
    const state: AuthState = resolveLaunchAuthState({
      hostState,
      lastProven: this.lastProven && !this.logoutError,
      flowActive: this.isFlowActive(),
      lastOutcome: this.lastOutcome,
    });
    return {
      state,
      lastProven: this.lastProven && !this.logoutError,
      detail: describeState(state, this.lastOutcome),
      failure: this.lastFailure,
      target: this.lastTarget,
    };
  }

  /** Forget host-proven auth (called on sign-out and auth-revoked turns). */
  async clearProven(): Promise<void> {
    this.lastProven = false;
    this.lastOutcome = undefined;
    this.lastFailure = undefined;
    await this.store.save({ version: 1, lastProven: false, provenAt: null });
    this.notifyChanged();
  }

  /**
   * Start the official device flow. Returns the user-visible challenge as
   * soon as the official binary prints it; completion arrives later over
   * 'auth:event' (success/failure) so the UI can show code + progress.
   */
  async beginLogin(): Promise<{ started: boolean; code: string; message: string; challenge?: AuthChallenge; failure?: AuthFailureDetail }> {
    if (this.loginOpening) return this.loginOpening;
    if(this.loginChild)return {started:false,code:'AUTH_ALREADY_PENDING',message:'A sign-in attempt is already running.'};
    const epoch = ++this.authEpoch;
    const work = this.openLogin(epoch);
    this.loginOpening = work;
    try { return await work; }
    finally { if (this.loginOpening === work) this.loginOpening = null; }
  }
  private async openLogin(epoch: number): Promise<{ started: boolean; code: string; message: string; challenge?: AuthChallenge; failure?: AuthFailureDetail }> {
    if (this.loginChild) {
      return { started: false, code: 'AUTH_ALREADY_PENDING', message: 'A sign-in attempt is already running.' };
    }
    // Native target only: resolve + version-probe the official Windows
    // binary. A missing install fails HERE with install guidance — the
    // login child always spawns an absolute, probe-proven native binary,
    // never WSL.
    const native = await resolveNativeMuseTarget({ spawnFn: this.deps.spawnFn });
    if (epoch !== this.authEpoch) return { started: false, code: 'AUTH_CANCELLED', message: 'Sign-in cancelled.' };
    if (!native) {
      const detail: AuthFailureDetail = { code: 'NATIVE_NOT_INSTALLED', stage: 'idle', challengeDetected: false };
      this.lastOutcome = undefined;
      this.lastFailure = detail;
      return { started: false, code: detail.code, message: nativeInstallGuidance(), failure: detail };
    }
    const target: NativeMuseTarget = native;
    this.lastTarget = { distro: 'native', museBin: target.museExe, mode: 'native' };
    this.lastFailure = undefined;
    const exe = target.museExe;
    const args = ['login'];
    const spawnFn = this.deps.spawnFn ?? spawn;
    let child: ChildProcess;
    try {
      child = spawnFn(exe, [...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        timeout: LOGIN_WATCHDOG_MS,
      });
    } catch {
      const detail = this.flowFailure(
        'LOGIN_SPAWN_FAILED', target, null, false, false, '',
      );
      this.lastFailure = detail;
      return { started: false, code: detail.code, message: loginFailureMessage(detail), failure: detail };
    }
    this.loginChild = child;
    let output = '';
    let challengeDetected = false;
    let challengeSent = false;
    let browserOpened = false;
    const onData = (chunk: unknown): void => {
      if (this.loginChild !== child || epoch !== this.authEpoch) return;
      output = (output + String(chunk)).slice(-32768);
      const parsed = parseLoginOutput(output);
      if (!challengeSent && parsed.url !== null && parsed.userCode !== null) {
        challengeSent = true;
        challengeDetected = true;
        const challenge: AuthChallenge = { url: parsed.url, userCode: parsed.userCode };
        this.deps.emit({ type: 'challenge', challenge });
        // Match the official CLI's own behavior (it offers to open the
        // page): open the allowlisted official page once per flow. The UI
        // additionally offers Open Browser / Copy Code actions. A failed
        // auto-open never fails the flow — it is recorded in diagnostics.
        if (!browserOpened && isAllowedAuthUrl(parsed.url)) {
          browserOpened = true;
          this.deps.openBrowser(parsed.url).then(
            () => undefined,
            () => { browserOpened = false; },
          );
        }
      } else if (parsed.url !== null && parsed.userCode !== null) {
        challengeDetected = true;
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (err: unknown) => {
      if (this.loginChild !== child || epoch !== this.authEpoch) return;
      void err;
      const detail = this.flowFailure('LOGIN_SPAWN_FAILED', target, null, challengeDetected, browserOpened, output);
      this.finishFlow('login-failed', detail.code, loginFailureMessage(detail), detail);
    });
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.loginChild !== child || epoch !== this.authEpoch) return;
      // Node delivers SIGTERM when the spawn watchdog fires (11 min, past
      // any official device-code lifetime): report expiry, not generic failure.
      const outcome = signal === 'SIGTERM' && code === null
        ? 'login-expired' as const
        : classifyLoginExit(code, output);
      if (outcome === 'authenticated') {
        this.markProven(epoch).then(
          () => {
            if(epoch!==this.authEpoch)return;
            this.loginChild = null;
            this.lastOutcome = 'authenticated';
            this.lastFailure = undefined;
            this.deps.emit({ type: 'succeeded' });
          },
          () => {
            this.finishFlow('login-failed', 'AUTH_STATE_SAVE_FAILED', 'Signed in, but the app could not remember it. Sign in again.');
          },
        );
      } else if (outcome === 'login-expired') {
        this.finishFlow(outcome, 'AUTH_EXPIRED', 'The sign-in request expired before it was approved. Start again for a fresh code.');
      } else if (outcome === 'login-denied') {
        this.finishFlow(outcome, 'AUTH_DENIED', 'The sign-in request was denied in the browser. Retry if that was a mistake.');
      } else {
        // Never collapse: the specific stage (early exit, parse failure,
        // non-zero exit) keeps its own code plus safe diagnostics.
        const failureCode = diagnoseLoginFailure({
          exitCode: code, output, challengeDetected, spawnError: false,
        });
        const detail = this.flowFailure(failureCode, target, code, challengeDetected, browserOpened, output);
        this.finishFlow(outcome, detail.code, loginFailureMessage(detail), detail);
      }
    });
    // Return immediately: the challenge (if the binary prints one) follows
    // over auth:event within seconds; the UI shows progress meanwhile.
    // The flow is active now, so provider readiness must re-evaluate too.
    this.notifyChanged();
    return { started: true, code: 'AUTH_FLOW_STARTED', message: 'Official Meta sign-in started. Approve it in your browser.' };
  }

  /** Cancel a running flow: kill the official child, settle as cancelled. */
  cancelLogin(): void {
    this.authEpoch++;
    const child = this.loginChild;
    if (!child) return;
    this.loginChild = null;
    this.lastOutcome = undefined;
    this.lastFailure = undefined;
    try {
      if (!child.kill('SIGTERM')) child.kill('SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone — the exit handler (guarded by loginChild) stays silent.
      }
    }
    // If the child was already exiting, its handler sees loginChild !== child
    // and stays silent; emit cancellation exactly once here.
    this.deps.emit({ type: 'cancelled' });
    this.notifyChanged();
  }

  /** Official sign-out: runs native `muse logout`. */
  async signOut(): Promise<void> {
    this.cancelLogin();
    const native = await resolveNativeMuseTarget({ spawnFn: this.deps.spawnFn });
    try {
      if (!native) throw new Error(nativeInstallGuidance());
      const spawnFn = this.deps.spawnFn ?? spawn;
      const exe = native.museExe;
      await new Promise<void>((resolve, reject) => {
        let child: ChildProcess;
        try {
          child = spawnFn(exe, ['logout'], { stdio: 'ignore', windowsHide: true, timeout: 30_000 });
        } catch {
          reject(new Error('Official Meta sign-out could not start.'));
          return;
        }
        child.once('error', () => reject(new Error('Official Meta sign-out failed.')));
        child.once('exit', (code) => code === 0 ? resolve() : reject(new Error('Official Meta sign-out did not succeed.')));
      });
      await this.clearProven();
      this.logoutError = false;
    } catch (error) {
      this.logoutError = true;
      await this.store.save({version:1,lastProven:this.lastProven,provenAt:null,logoutUnconfirmed:true});
      this.notifyChanged();
      throw error;
    }
  }

  private finishFlow(outcome: ProvenLoginOutcome, code: string, message: string, detail?: AuthFailureDetail): void {
    this.loginChild = null;
    this.lastOutcome = outcome;
    if (detail) this.lastFailure = detail;
    this.deps.emit({ type: 'failed', code, message, failure: detail });
    this.notifyChanged();
  }

  private async markProven(epoch=this.authEpoch): Promise<void> {
    if(epoch!==this.authEpoch)return;
    this.logoutError = false;
    this.lastProven = true;
    await this.store.save({ version: 1, lastProven: true, provenAt: new Date().toISOString() });
    if(epoch!==this.authEpoch){await this.clearProven();return;}
    this.notifyChanged();
  }

  /** Build a staged failure detail for a settled login flow (no collapsing). */
  private flowFailure(
    code: AuthFailureCode,
    target: { museExe: string },
    exitCode: number | null,
    challengeDetected: boolean,
    browserOpened: boolean,
    output: string,
  ): AuthFailureDetail {
    return {
      code,
      stage: parseLoginOutput(output).stage,
      museBin: target.museExe,
      exitCode,
      challengeDetected,
      browserOpened,
      stderrSummary: output === '' ? undefined : summarizeLoginOutput(output),
    };
  }

}

/** User-facing message per staged failure code (no tokens, no raw output). */
function loginFailureMessage(detail: AuthFailureDetail): string {
  switch (detail.code) {
    case 'NATIVE_NOT_INSTALLED':
      return nativeInstallGuidance();
    case 'LOGIN_SPAWN_FAILED':
      return 'The official sign-in process could not start.';
    case 'LOGIN_EXITED_BEFORE_CHALLENGE':
      return `The official sign-in ended before showing a code (exit ${detail.exitCode ?? 'unknown'}). ` +
        'The usual cause is a missing or damaged native Muse installation — see diagnostics.';
    case 'CHALLENGE_PARSE_FAILED':
      return 'The sign-in output could not be verified as the official Meta page, so nothing was opened. ' +
        'Retry; if it persists, reinstall the official Muse CLI.';
    case 'LOGIN_NONZERO_EXIT':
      return `Official sign-in did not complete (exit ${detail.exitCode ?? 'unknown'}). ` +
        'Approve the code in the browser tab and retry.';
    default:
      return 'Official sign-in did not complete. Check the diagnostics and retry.';
  }
}

/** Typed exhaustiveness guard: reaching it means AuthState grew a new member. */
function assertUnreachableAuthState(value: never): never {
  throw new Error(`UNREACHABLE_AUTH_STATE: ${String(value)}`);
}

function describeState(state: AuthState, outcome: ProvenLoginOutcome | undefined): string {
  switch (state) {
    case 'authenticated': return 'Signed in with Meta (host-proven).';
    case 'login-pending': return 'Waiting for browser approval…';
    case 'login-expired': return 'The last sign-in request expired before approval.';
    case 'login-failed':
      return outcome === 'login-denied'
        ? 'The last sign-in request was denied.'
        : 'Official sign-in did not complete.';
    case 'runtime-preparing': return 'The Muse engine is still starting.';
    case 'runtime-unavailable': return 'The Muse engine failed to start.';
    case 'unauthenticated': return 'Not signed in yet.';
  }
  // Every AuthState member returns above; a new member fails compilation here
  // (state is not never) instead of silently falling through.
  return assertUnreachableAuthState(state);
}
