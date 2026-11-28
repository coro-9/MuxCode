// App composition: durable boot (prefs + registry + status), first-run
// onboarding shown EXACTLY once, then the chat shell. Subsequent launches
// open the shell immediately with saved theme/language while runtime and
// auth reconnect in the background. Only pure domain modules here
// (preferences has no node: imports); domain/projects pulls node:crypto
// and must stay out of the browser bundle.

import * as React from 'react';
import { useEffect, useReducer, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  resolveLanguage,
  routeStartup,
} from '@muse-code-desktop/domain/preferences';
import type {
  AppPreferences,
  AuthChallenge,
  AuthEvent,
  AuthFailureDetail,
  AuthStatusReport,
  PreloadApi,
  RegistrySnapshot,
  RuntimeStatusReport,
  TurnEvent,
} from '@muse-code-desktop/shared-contracts';
import {
  onboardingReduce,
  startOnboarding,
  startOnboardingAt,
  type OnboardingEvent,
  type OnboardingState,
} from '@muse-code-desktop/domain/onboarding';
import { runPostLoginPrepare } from './post-login-prepare.js';
import { Shell, type AppMode } from './shell.js';
import { flushDraftWriters } from './draft-writer.js';
import { observeMuseConnection } from './muse-connection-controller.js';
import { Connections } from './connections.js';
import { Dialog } from './primitives.js';
import { setBrandOverrides } from './brand-overrides.js';
import { primeLiveProgressFlag } from './live-progress.js';
import { en } from './locales/en.js';
import { ar } from './locales/ar.js';

declare global {
  interface Window {
    readonly museCode: PreloadApi;
    readonly muxBot?: import('../muxbot/contracts.js').MuxBotApi;
    readonly muxPersonal?: import('../personal/contracts.js').PersonalApi;
  }
}

const api = (): PreloadApi => window.museCode;

// Display-only live-progress switch: one native readback at boot; the flag
// only removes the status projection (never execution or receipts).
primeLiveProgressFlag(() => api().getNativeState());

function useStrings(lang: 'en' | 'ar'): { t: typeof en; dir: 'ltr' | 'rtl' } {
  return lang === 'en'
    ? { t: en, dir: 'ltr' }
    : { t: ar as unknown as typeof en, dir: 'rtl' };
}

const DEFAULT_PREFS: AppPreferences = {
  version: 3,
  introCompleted: false,
  theme: 'system',
  language: 'system',
  lastProjectId: null,
  lastConversationId: null,
  sendKey: 'enter',
  sendKeyExplicit: false,
  sendKeyLegacyReview: false,
  textSize: 'm',
  density: 'comfortable',
  reducedMotion: false,
  pasteThreshold: 8000,
  attachmentRetentionDays: 30,
  startupDestination: 'last-conversation',
  launchAtLogin: false,
  restoreWindowLayout: true,
  closeToTray: false,
  notifications: { approval: true, completed: true, failure: true },
  notifySuppressWhenFocused: true,
  notifySound: false,
  notifyPrivate: true,
  antiSuspend: 'off',
  timeFormat: 'system',
  windowCloseBehavior: 'ask',
  defaultPermission: 'ask',
  uiScale: 1,
  contrastScrollbars: false,
  chatWidth: 'comfortable',
};

const EMPTY_SNAP: RegistrySnapshot = {
  projects: [],
  conversations: [],
  drafts: {},
};

interface Boot {
  readonly prefs: AppPreferences;
  readonly snap: RegistrySnapshot;
  readonly runtime: RuntimeStatusReport | null;
  readonly auth: AuthStatusReport | null;
}

function resolveTheme(
  choice: AppPreferences['theme'],
): 'light' | 'dark' | 'hc-dark' | 'hc-light' {
  if (choice === 'light' || choice === 'hc-light') return choice;
  if (choice === 'dark' || choice === 'hc-dark') return choice;
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function Diagnostics({
  state,
  auth,
}: {
  state: OnboardingState;
  auth?: AuthStatusReport;
}): React.ReactElement {
  return (
    <details className="diagnostics">
      <summary>Diagnostics</summary>
      <p>
        phase: {state.phase} · busy: {state.busy ? 'yes' : 'no'}
      </p>
      {state.errorCode && <p>last error: {state.errorCode}</p>}
      {auth?.target && (
        <p>
          target: {auth.target.mode} ·{' '}
          {auth.target.museBin}
        </p>
      )}
      {auth?.failure && (
        <p>
          auth failure: {auth.failure.code} (stage {auth.failure.stage}
          {auth.failure.exitCode !== undefined &&
            auth.failure.exitCode !== null &&
            ` · exit ${auth.failure.exitCode}`}
          {` · challenge ${auth.failure.challengeDetected ? 'seen' : 'not seen'}`}
          )
        </p>
      )}
    </details>
  );
}

function AuthFailureDetails({
  detail,
}: {
  detail: AuthFailureDetail;
}): React.ReactElement {
  const rows: Array<[string, string]> = [['stage', detail.stage]];
  if (detail.distro) {
    rows.push([
      'Runtime',
      detail.targetMode
        ? `${detail.distro} (${detail.targetMode})`
        : detail.distro,
    ]);
  }
  if (detail.museBin) rows.push(['Muse command', detail.museBin]);
  if (detail.exitCode !== undefined && detail.exitCode !== null) {
    rows.push(['exit code', String(detail.exitCode)]);
  }
  rows.push(['challenge seen', detail.challengeDetected ? 'yes' : 'no']);
  if (detail.browserOpened !== undefined) {
    rows.push(['browser opened', detail.browserOpened ? 'yes' : 'no']);
  }
  if (detail.distroDiscovery) {
    const d = detail.distroDiscovery;
    rows.push([
      'distro list',
      `${d.encoding}, exit ${d.exitCode ?? 'unknown'}, ${d.distroCount} found${d.distros.length > 0 ? `: ${d.distros.join(', ')}` : ''}`,
    ]);
  }
  if (detail.stderrSummary) rows.push(['output', detail.stderrSummary]);
  return (
    <dl className="auth-failure-details">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ErrorBox({
  code,
  message,
  retryLabel,
  onRetry,
}: {
  code: string;
  message: string;
  retryLabel: string;
  onRetry: () => void;
}): React.ReactElement {
  return (
    <div className="error" role="alert">
      <p>
        <strong>{code}</strong>
      </p>
      <p>{message}</p>
      <button onClick={onRetry}>{retryLabel}</button>
    </div>
  );
}

function isAuthEvent(payload: unknown): payload is AuthEvent {
  if (typeof payload !== 'object' || payload === null) return false;
  const t = (payload as { type?: unknown }).type;
  return (
    t === 'challenge' ||
    t === 'succeeded' ||
    t === 'failed' ||
    t === 'cancelled'
  );
}

function isTurnEvent(payload: unknown): payload is TurnEvent {
  if (typeof payload !== 'object' || payload === null) return false;
  const t = (payload as { type?: unknown }).type;
  return (
    t === 'delta' ||
    t === 'done' ||
    t === 'failed' ||
    t === 'stopped' ||
    t === 'approval:requested' ||
    t === 'approval:resolved'
  );
}

function Onboarding({
  t,
  dir,
  onLang,
  onDone,
  resume,
}: {
  t: typeof en;
  dir: 'ltr' | 'rtl';
  onLang: () => void;
  onDone: (project: string | null) => void;
  resume?: OnboardingState;
}): React.ReactElement {
  const [state, rawDispatch] = useReducer(
    onboardingReduce,
    resume ?? startOnboarding(),
  );
  const [report, setReport] = useState<RuntimeStatusReport | null>(null);
  const [loginMessage, setLoginMessage] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<AuthChallenge | null>(null);
  const [copied, setCopied] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [failCode, setFailCode] = useState<string | null>(null);
  const [failDetail, setFailDetail] = useState<AuthFailureDetail | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);

  // Auth bounce: re-entering at signin must surface the honest reason
  // (expired/revoked credentials vs never signed in).
  useEffect(() => {
    if (
      resume?.phase === 'signin' &&
      resume.errorCode === 'AUTH_SESSION_EXPIRED'
    ) {
      setLoginMessage(t.sessionExpired);
      setFailCode('AUTH_SESSION_EXPIRED');
    } else if (
      resume?.phase === 'signin' &&
      resume.errorCode === 'AUTH_SIGNIN_REQUIRED'
    ) {
      setLoginMessage(t.sessionSignInRequired);
      setFailCode('AUTH_SIGNIN_REQUIRED');
    }
    // resume is mount-only by construction (remount on bounce).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // useReducer carries one action value, so backend-provided error codes ride
  // alongside in local state; every dispatch clears the previous code first.
  function dispatch(event: OnboardingEvent, code?: string): void {
    setFailCode(code ?? null);
    if (code === undefined) setFailDetail(null);
    rawDispatch(event);
  }

  async function refreshStatus(): Promise<RuntimeStatusReport> {
    const r = await api().runtimeStatus();
    setReport(r);
    return r;
  }

  async function prepareEngine(): Promise<void> {
    if (preparing) return;
    setPreparing(true);
    setPrepareError(null);
    try {
      const prepared = await api().repairRuntime();
      if (prepared.state !== 'ready') {
        setPrepareError(prepared.detail);
      }
      await refreshStatus();
    } catch {
      setPrepareError(t.hostFailed);
    } finally {
      setPreparing(false);
    }
  }

  // Post-login host trigger (AUTH_C repair): the official flow just proved
  // success and persisted lastProven (the 'succeeded' event fires only after
  // both). Run the EXISTING engine preparation exactly once unless a live or
  // preparing host already exists. Never re-runs login, never touches
  // credentials; readiness stays gated by the existing host-state check, and
  // a failed preparation surfaces the existing engine retry state below.
  async function prepareAfterLoginSuccess(
    isCancelled?: () => boolean,
  ): Promise<void> {
    setPrepareError(null);
    setPreparing(true);
    try {
      await runPostLoginPrepare({
        terminal: 'succeeded',
        getHostState: async () => (await refreshStatus()).hostState,
        repairHost: () => api().repairRuntime(),
        isCancelled: isCancelled ?? (() => false),
        onHostReady: () => {
          rawDispatch('RESOLVE_OK');
        },
        onPrepareFailed: (detail: string) => {
          setPrepareError(detail);
        },
        repairFailedDetail: t.hostFailed,
      });
    } finally {
      setPreparing(false);
    }
  }

  async function signOut(): Promise<void> {
    try {
      await api().signOut();
    } finally {
      setChallenge(null);
      setCopied(false);
      await refreshStatus().catch(() => undefined);
    }
  }

  // Real backend calls. Each phase that needs data fires exactly one call per
  // busy transition; every outcome visibly advances state or shows an error.
  useEffect(() => {
    if (state.busy && state.phase === 'systemcheck') {
      let cancelled = false;
      refreshStatus().then(
        () => {
          if (cancelled) return;
          setFailCode(null);
          rawDispatch('RESOLVE_OK');
        },
        () => {
          if (cancelled) return;
          setFailCode('SYSTEM_CHECK_CALL_FAILED');
          rawDispatch('RESOLVE_FAIL');
        },
      );
      return () => {
        cancelled = true;
      };
    }
    if (state.busy && state.phase === 'signin') {
      let cancelled = false;
      // Subscribe BEFORE starting the flow: the challenge event can arrive
      // within a second of the official process printing it.
      const unsubscribe = api().onEvent('auth:event', (payload: unknown) => {
        if (cancelled || !isAuthEvent(payload)) return;
        if (payload.type === 'challenge') {
          if (
            typeof payload.challenge.url === 'string' &&
            typeof payload.challenge.userCode === 'string'
          ) {
            setChallenge(payload.challenge);
            setCopied(false);
          }
        } else if (payload.type === 'succeeded') {
          setChallenge(null);
          setLoginMessage(null);
          setFailCode(null);
          setFailDetail(null);
          void prepareAfterLoginSuccess(() => cancelled);
        } else if (payload.type === 'failed') {
          setLoginMessage(payload.message);
          setFailCode(payload.code);
          setFailDetail(payload.failure ?? null);
          rawDispatch('RESOLVE_FAIL');
        } else {
          setChallenge(null);
          setFailDetail(null);
          rawDispatch('CANCEL');
        }
      });
      api()
        .beginLogin()
        .then(
          (r) => {
            if (cancelled) return;
            if (r.started) {
              setLoginMessage(r.message);
              if (r.challenge) setChallenge(r.challenge);
            } else {
              setChallenge(null);
              setLoginMessage(r.message);
              setFailCode(r.code);
              setFailDetail(r.failure ?? null);
              rawDispatch('RESOLVE_FAIL');
            }
          },
          () => {
            if (cancelled) return;
            setChallenge(null);
            setLoginMessage(null);
            setFailCode('AUTH_CALL_FAILED');
            setFailDetail(null);
            rawDispatch('RESOLVE_FAIL');
          },
        );
      return () => {
        cancelled = true;
        unsubscribe();
      };
    }
    return undefined;
  }, [state.phase, state.busy]);

  async function copyCode(): Promise<void> {
    if (!challenge) return;
    try {
      await navigator.clipboard.writeText(challenge.userCode);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function cancelSignIn(): Promise<void> {
    try {
      await api().cancelLogin();
    } catch {
      // The main-side flow owns the outcome; the cancelled event (or a later
      // terminal event) settles the UI. Never strand the user silently.
    }
  }

  async function chooseProject(): Promise<void> {
    setProjectError(null);
    try {
      const p = await api().pickFolder();
      if (p) {
        dispatch('PROJECT_CHOSEN');
        onDone(p);
      } else {
        setProjectError(t.cancelHint);
      }
    } catch {
      setProjectError(t.hostFailed);
    }
  }

  const authenticated = report?.auth.state === 'authenticated';

  return (
    <main className="onboarding" dir={dir}>
      <h1>{t.welcome}</h1>
      <p className="unofficial">{t.unofficial}</p>

      {state.phase === 'welcome' && (
        <>
          <p>{t.value}</p>
          <div className="row">
            <button onClick={() => dispatch('CONTINUE')}>{t.continue}</button>
            <button onClick={onLang}>العربية / English</button>
          </div>
        </>
      )}

      {state.phase === 'systemcheck' && (
        <>
          <h2>{t.systemCheckTitle}</h2>
          {state.busy && <p role="status">{t.checking}</p>}
          {state.errorCode && (
            <ErrorBox
              code={failCode ?? state.errorCode ?? 'UNKNOWN'}
              message={t.hostFailed}
              retryLabel={t.retry}
              onRetry={() => dispatch('RETRY')}
            />
          )}
          {report && (
            <ul className="checks">
              {report.checks.map((c) => (
                <li key={c.id}>
                  {c.ok ? '✓' : '✗'} {c.label} — {c.detail}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {state.phase === 'runtime' && (
        <>
          <h2>{t.runtimeTitle}</h2>
          <p>
            {t.hostLabel}: {report?.hostState ?? '…'}
          </p>
          {report && (
            <ul className="checks">
              {report.checks.map((c) => (
                <li key={c.id}>
                  {c.ok ? '✓' : '✗'} {c.label} — {c.detail}
                </li>
              ))}
            </ul>
          )}
          {authenticated && <p role="status">{t.resumedAuth}</p>}
          {preparing && <p role="status">{t.preparingEngine}</p>}
          {prepareError && (
            <ErrorBox
              code="ENGINE_PREPARE_FAILED"
              message={prepareError}
              retryLabel={t.retry}
              onRetry={() => {
                void prepareEngine();
              }}
            />
          )}
          <div className="row">
            {report?.hostState !== 'ready' && (
              <button
                disabled={preparing}
                onClick={() => {
                  void prepareEngine();
                }}
              >
                {t.prepareEngine}
              </button>
            )}
            <button
              onClick={() =>
                dispatch(authenticated ? 'PROCEED_AUTHENTICATED' : 'CONTINUE')
              }
            >
              {t.continue}
            </button>
            {authenticated && (
              <button
                onClick={() => {
                  void signOut();
                }}
              >
                {t.signOut}
              </button>
            )}
          </div>
        </>
      )}

      {state.phase === 'signin' && (
        <>
          <h2>{t.signInTitle}</h2>
          <p>{t.signInHint}</p>
          {state.busy && !challenge && <p role="status">{t.checking}</p>}
          {state.busy && challenge && (
            <>
              <p role="status">{t.deviceWaiting}</p>
              <p>{t.deviceCodeLabel}</p>
              <p className="device-code">
                <code>{challenge.userCode}</code>
              </p>
              <div className="row">
                <button
                  onClick={() => {
                    void copyCode();
                  }}
                >
                  {t.copyCode}
                </button>
                <button
                  onClick={() => {
                    void api()
                      .openExternal(challenge.url)
                      .catch(() => undefined);
                  }}
                >
                  {t.openBrowser}
                </button>
                <button
                  onClick={() => {
                    void cancelSignIn();
                  }}
                >
                  {t.cancelSignIn}
                </button>
              </div>
              {copied && <p role="status">{t.copied}</p>}
            </>
          )}
          {loginMessage && !challenge && <p>{loginMessage}</p>}
          {state.errorCode && (
            <ErrorBox
              code={failCode ?? state.errorCode ?? 'UNKNOWN'}
              message={loginMessage ?? t.hostFailed}
              retryLabel={t.retry}
              onRetry={() => {
                setChallenge(null);
                setCopied(false);
                setLoginMessage(null);
                setFailDetail(null);
                dispatch('RETRY');
              }}
            />
          )}
          {prepareError && (
            <ErrorBox
              code="ENGINE_PREPARE_FAILED"
              message={prepareError}
              retryLabel={t.retry}
              onRetry={() => {
                void prepareAfterLoginSuccess();
              }}
            />
          )}
          {state.errorCode && failDetail && (
            <AuthFailureDetails detail={failDetail} />
          )}
          {!state.busy && (
            <div className="row">
              <button onClick={() => dispatch('CONTINUE')}>{t.signIn}</button>
              <button onClick={() => dispatch('SKIP')}>{t.skipForNow}</button>
            </div>
          )}
          {state.busy && !challenge && (
            <div className="row">
              <button
                onClick={() => {
                  void cancelSignIn();
                }}
              >
                {t.cancelSignIn}
              </button>
            </div>
          )}
        </>
      )}

      {state.phase === 'ready' && (
        <>
          <h2>{t.readyTitle}</h2>
          <p>{t.readyHint}</p>
          {projectError && (
            <div role="alert">
              <p>{projectError}</p>
            </div>
          )}
          <div className="row">
            <button
              onClick={() => {
                void chooseProject();
              }}
            >
              {t.chooseProject}
            </button>
            <button
              onClick={() => {
                dispatch('PROJECT_CHOSEN');
                onDone(null);
              }}
            >
              {t.skipProject}
            </button>
          </div>
        </>
      )}

      <Diagnostics state={state} auth={report?.auth} />
    </main>
  );
}

function App(): React.ReactElement {
  useEffect(() => api().onEvent('persistence:flush', raw => {
    const token = (raw as { token?: unknown })?.token;
    if (typeof token !== 'string') return;
    document.documentElement.inert = true;
    void flushDraftWriters().then(() => api().resolvePersistenceFlush(token, true), () => {
      document.documentElement.inert = false;
      return api().resolvePersistenceFlush(token, false);
    }).catch(() => { document.documentElement.inert = false; });
  }), []);
  useEffect(() => api().onEvent('persistence:resume', () => { document.documentElement.inert = false; }), []);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  // Application mode (beta.13.12 §11): MuxCode workbench vs. the isolated
  // MuxBot scene. UI-only state — flipping it never sends, opens sessions,
  // or runs tools; Shell stays mounted either way.
  const [appMode, setAppMode] = useState<AppMode>(() =>
    typeof window !== 'undefined' && window.location.hash === '#mode=muxbot' ? 'muxbot' : 'muxcode',
  );
  const [boot, setBoot] = useState<Boot | null>(null);
  const [resumeOnboarding, setResumeOnboarding] = useState<
    OnboardingState | undefined
  >(undefined);
  const [shellKey, setShellKey] = useState(0);
  const [lang, setLang] = useState<'en' | 'ar'>('en');
  const { t, dir } = useStrings(lang);
  useEffect(() => {
    if (!boot) return;
    let cancelled = false;
    requestAnimationFrame(() => {
      if (cancelled) return;
      void api().startupMark('first-frame');
      requestAnimationFrame(() => { if (!cancelled) void api().startupMark('interactive'); });
    });
    return () => { cancelled = true; };
  }, [boot !== null]);

  async function refreshStatus(): Promise<void> {
    try {
      const [runtime, auth] = await Promise.all([
        api()
          .runtimeStatus()
          .catch(() => null),
        api()
          .authStatus()
          .catch(() => null),
      ]);
      setBoot((prev) => (prev === null ? prev : { ...prev, runtime, auth }));
    } catch {
      // Offline startup: cached prefs/registry stay, status shows unknown.
    }
  }

  useEffect(
    () =>
      observeMuseConnection(api(), () => {
        void refreshStatus();
      }),
    [],
  );

  // Durable boot: prefs + registry first (never blocked on network), then
  // status. A failed prefs read falls back to first-run defaults WITHOUT
  // deleting anything (main quarantines corrupt files).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [prefs, snap, overrides] = await Promise.all([
        api()
          .getSettings()
          .catch(() => DEFAULT_PREFS),
        api()
          .listRecent()
          .catch(() => EMPTY_SNAP),
        // Profile-scoped local review brand overrides (never packaged).
        api()
          .brandOverrides()
          .catch(() => ({})),
      ]);
      if (cancelled) return;
      setBrandOverrides(overrides);
      setBoot({ prefs, snap, runtime: null, auth: null });
      setLang(resolveLanguage(prefs.language, navigator.language));
      void refreshStatus();
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Background reconnect: cheap status polls (no model turns), plus refresh
  // on window focus. History and drafts are local and never depend on it.
  useEffect(() => {
    if (!boot) return;
    const timer = setInterval(() => {
      void refreshStatus();
    }, 30_000);
    const onFocus = (): void => {
      void refreshStatus();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boot !== null, boot?.prefs.introCompleted]);

  // Saved theme/language/density apply instantly and pre-paint (no flash:
  // classes land on first boot render). System theme follows OS changes.
  useEffect(() => {
    if (!boot) return;
    const root = document.documentElement;
    const applyTheme = (): void => {
      root.dataset.theme = resolveTheme(boot.prefs.theme);
    };
    applyTheme();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => {
      if (boot.prefs.theme === 'system') applyTheme();
    };
    mq.addEventListener('change', onChange);
    root.dataset.chatStyle = boot.prefs.chatStyle ?? '';
    root.dataset.textSize = boot.prefs.textSize;
    root.dataset.density = boot.prefs.density;
    root.dataset.chatWidth = boot.prefs.chatWidth;
    root.dataset.scrollbars = boot.prefs.contrastScrollbars ? 'contrast' : 'normal';
    root.classList.toggle('reduced-motion', boot.prefs.reducedMotion);
    // Language comes from resolved state (System never leaks into the DOM);
    // the [lang, dir] effect below owns documentElement.
    return () => mq.removeEventListener('change', onChange);
  }, [boot]);

  // Interface scale (beta.13.0): the preference writes the canonical
  // webContents zoom factor — the SAME underlying value View > Zoom
  // adjusts, so there is no second zoom system. Applies on boot and
  // whenever the saved preference changes.
  useEffect(() => {
    if (!boot) return;
    void api()
      .windowChrome('zoom-set', boot.prefs.uiScale)
      .catch(() => undefined);
  }, [boot?.prefs.uiScale]);

  async function savePrefs(patch: Partial<AppPreferences>): Promise<void> {
    const next = await api().setSettings(patch);
    setBoot((prev) => (prev === null ? prev : { ...prev, prefs: next }));
    if (patch.language)
      setLang(resolveLanguage(next.language, navigator.language));
  }

  // First-run completion: mark intro done (never auth state), register the
  // chosen project when one was picked, then enter the shell for good.
  async function completeOnboarding(projectPath: string | null): Promise<void> {
    let lastProjectId: string | null = null;
    if (projectPath) {
      try {
        const entry = await api().addProject(projectPath);
        lastProjectId = entry.id;
        const snap = await api()
          .listRecent()
          .catch(() => EMPTY_SNAP);
        setBoot((prev) => (prev === null ? prev : { ...prev, snap }));
      } catch {
        // Project registration failed: intro still completes; the shell's
        // empty home offers Add project again.
      }
    }
    await savePrefs({ introCompleted: true, lastProjectId });
    setResumeOnboarding(undefined);
    setShellKey((k) => k + 1);
  }

  async function signOutEverywhere(): Promise<void> {
    setConnectionsOpen(true);
  }

  function bounceToSignin(code: string): void {
    void code;
    setConnectionsOpen(true);
  }

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
  }, [lang, dir]);

  if (!boot) {
    return (
      <main className="boot" dir={dir}>
        <p role="status">{t.checking}</p>
      </main>
    );
  }

  // Startup destination with a no-send fallback chain (UX3 §22): last
  // conversation → last project → home. Restoring opens state only.
  const route = routeStartup(
    { ...boot.prefs, introCompleted: true },
    boot.snap.projects.map((p) => p.id),
    boot.snap.conversations.map((c) => ({ id: c.id, projectId: c.projectId })),
  );
  const initialProjectId = route.kind === 'shell' ? route.projectId : null;
  const initialConversationId =
    route.kind === 'shell' ? route.conversationId : null;

  return (
    <>
      <Shell
        key={shellKey}
        api={api}
        t={t}
        dir={dir}
        prefs={boot.prefs}
        savePrefs={savePrefs}
        initialSnap={boot.snap}
        initialProjectId={initialProjectId}
        initialConversationId={initialConversationId}
        runtime={boot.runtime}
        refreshStatus={refreshStatus}
        auth={boot.auth}
        appVersion={boot.runtime?.appVersion ?? '0.1.0'}
        onSignOut={signOutEverywhere}
        onBounceToSignin={bounceToSignin}
        onConnections={() => setConnectionsOpen(true)}
        appMode={appMode}
        onModeChange={setAppMode}
      />
      {connectionsOpen && (
        <Dialog
          wide
          title={dir === 'rtl' ? 'الاتصالات' : 'Connections'}
          triggerKey="profile-trigger"
          onCancel={() => setConnectionsOpen(false)}
        >
          <Connections api={api} rtl={dir === 'rtl'} />
        </Dialog>
      )}
    </>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<App />);
