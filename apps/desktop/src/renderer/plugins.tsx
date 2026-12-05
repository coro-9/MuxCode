// Plugins Settings page (beta.11): seven local connector adapters.
// Status-only display: tokens are write-only (password inputs cleared after
// save) and never rendered. Writes execute only after explicit approval.

import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import type { PreloadApi } from '@muse-code-desktop/shared-contracts';
import type { en } from './locales/en.js';
import { Dialog, Icon, type IconName } from './primitives.js';
import { brandOverride } from './brand-overrides.js';

/** Per-connector official brand mark (beta.12.6): bundled under
 * src/renderer/brand/ — official vendor assets, loaded locally, never
 * hotlinked. See evidence PLUGINS_UI_AND_BRAND_ASSETS.md for provenance. */
export const PLUGIN_LOGOS: Record<string, string> = {
  // beta.13.12 §02: github/sentry resolve through PLUGIN_LOGO_THEMES pairs;
  // these entries are the light-card fallback single asset.
  github: 'brand/github-light.svg',
  gitlab: 'brand/gitlab.svg',
  drive: 'brand/drive.png',
  onedrive: 'brand/onedrive.svg',
  dropbox: 'brand/dropbox.svg',
  linear: 'brand/linear.svg',
  sentry: 'brand/sentry-light.svg',
  excel: 'brand/excel.svg',
  outlook: 'brand/outlook.svg',
  gmail: 'brand/gmail.svg',
  vscode: 'brand/vscode.svg',
  godot: 'brand/godot.svg',
  // conda / swipl: vendor marks are not clearly licensed for functional
  // integration cards — polished neutral MuxCode local-tool glyphs instead
  // (documented fallback; no unofficial vendor mark is fabricated).
  conda: 'brand/conda.svg',
  // swipl: official SWI-Prolog owl (project icon, Simplified BSD —
  // defensible for a functional integration card; bundled locally).
  swipl: 'brand/swipl.png',
};

/** Status → supplemental Lucide glyph (beta.12.9). The chip text stays
 * authoritative; the icon only mirrors it. Semantics are fixed:
 * connected/ready → circle-check; needs-attention/registration →
 * circle-alert; not-installed → circle-minus; other → triangle-alert. */
export function statusIcon(status: string): IconName {
  if (status === 'connected' || status === 'ready') return 'circle-check';
  if (status === 'needs-app-registration' || status === 'not-configured' || status === 'setup-required') return 'circle-alert';
  if (status === 'not-installed' || status === 'deferred') return 'circle-minus';
  if (status === 'verifying') return 'circle-check';
  if (status === 'verification-pending' || status === 'needs-attention') return 'circle-alert';
  return 'triangle-alert';
}

export function pluginLogo(id: string): string | null {
  // Profile-scoped local review override (exact official asset under the
  // data root, outside the package) wins over the bundled asset/fallback.
  return brandOverride(id) ?? PLUGIN_LOGOS[id] ?? null;
}

/** Theme-aware official marks (beta.13.12 §02): GitHub ships the exact
 * Invertocat Black (light cards) / White (dark cards) pair from
 * brand.github.com; Sentry ships the official logo-generator Glyph output
 * (dark #181225 on light cards / white on dark cards, transparent,
 * required clear space retained in the viewBox). The CSS
 * .plugin-logo-theme rules paint only the matching variant. */
export const PLUGIN_LOGO_THEMES: Record<
  string,
  { readonly light: string; readonly dark: string }
> = {
  github: { light: 'brand/github-light.svg', dark: 'brand/github-dark.svg' },
  sentry: { light: 'brand/sentry-light.svg', dark: 'brand/sentry-dark.svg' },
};

/** Themed pair for a connector, or null when it has only a single mark
 * (or a local review override, which is itself the approved variant). */
export function pluginLogoThemes(
  id: string,
): { readonly light: string; readonly dark: string } | null {
  if (brandOverride(id) !== null) return null;
  return PLUGIN_LOGO_THEMES[id] ?? null;
}

/** Fallback Lucide name when no brand asset exists. */
export function pluginIcon(id: string): IconName {
  const map: Record<string, IconName> = {
    conda: 'terminal',
    swipl: 'terminal',
  };
  return map[id] ?? 'cable';
}

/** One-line human description per connector (localized). */
export function pluginDescription(t: typeof en, id: string): string {
  const map: Record<string, keyof typeof en> = {
    github: 'pluginDescGithub',
    gitlab: 'pluginDescGitlab',
    drive: 'pluginDescDrive',
    onedrive: 'pluginDescOnedrive',
    dropbox: 'pluginDescDropbox',
    linear: 'pluginDescLinear',
    sentry: 'pluginDescSentry',
    excel: 'pluginDescExcel',
    outlook: 'pluginDescOutlook',
    gmail: 'pluginDescGmail',
    vscode: 'pluginDescVscode',
    godot: 'pluginDescGodot',
    conda: 'pluginDescConda',
    swipl: 'pluginDescSwi',
  };
  const key = map[id];
  return key !== undefined ? String(t[key]) : '';
}

export interface PluginViewState {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly kind: 'cloud' | 'local';
  readonly status: string;
  readonly workspaceWeb?: true;
  readonly accountLabel?: string;
  readonly clientIdConfigured: boolean;
  /** Host-reported DEV affordance: false hides the Client ID form (github —
   *  its client id is product-level via MUXCODE_GITHUB_CLIENT_ID). */
  readonly clientIdConfigurable?: boolean;
  /** Host-reported DEV affordance: true only where a client secret is
   *  accepted (browser flows declaring clientSecretEnv). */
  readonly clientSecretConfigurable?: boolean;
  readonly hasToken: boolean;
  readonly registrationUrl: string;
  readonly setupSteps: readonly string[];
  readonly writeTools: readonly string[];
  readonly localTools: readonly string[];
  readonly oauth: boolean;
  readonly authMethod?: 'device' | 'browser' | 'none';
  readonly provider?: string;
  readonly localDesktop?: {
    readonly installed: boolean;
    readonly exe?: string;
    readonly version?: string;
  };
  /** needs-attention detail: 'auth' = grant rejected (reconnect required);
   * 'probe' = transient check failure (recoverable without user action). */
  readonly attention?: 'auth' | 'probe';
  /** Provider-reported failure reason (sanitized, bounded). */
  readonly attentionReason?: string;
  readonly connect: {
    readonly state: string;
    readonly mode?: string;
    readonly userCode?: string;
    readonly verificationUri?: string;
    readonly authorizeUrl?: string;
    readonly expiresAt?: number;
    readonly error?: string;
  };
}

export interface PluginSetupView {
  readonly mode: string;
  readonly displayName: string;
  readonly officialDownloadUrl: string;
  readonly installed: boolean;
  readonly exe?: string;
  readonly version?: string;
  readonly winget?: {
    readonly available: boolean;
    readonly packageId?: string;
    readonly publisher?: string;
    readonly packageVersion?: string;
    readonly source?: string;
    readonly scope?: string;
    readonly agreementRequired?: boolean;
    readonly error?: string;
  };
}

export interface PluginWriteView {
  readonly approvalId: string;
  readonly connectorId: string;
  readonly tool: string;
  readonly method: string;
  readonly url: string;
  readonly summary: string;
  readonly args: Record<string, string | number>;
  readonly createdAt: number;
  /** Second-stage card for an irreversible tool — a separate explicit
   * confirmation, never auto-merged with the first approval. */
  readonly confirm?: boolean;
}

/** Present only known OAuth failure categories. Upstream error bodies can contain account data. */
export function pluginError(t: typeof en, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = message.match(/\bPLUGIN_[A-Z0-9_]+/)?.[0];
  if (!code) return message;
  if (code === 'PLUGIN_WORKSPACE_WEB_ONLY') return t.pluginWorkspaceWebAccess;
  if (code === 'PLUGIN_WORKSPACE_WEB_FAILED') return t.pluginWorkspaceWebFailed;
  if (code === 'PLUGIN_VIEW_QUERY') return t.pluginViewInvalidQuery;
  if (code === 'PLUGIN_VIEW_CONNECTION') return t.pluginViewConnection;
  if (code === 'PLUGIN_VIEW_FORMAT') return t.pluginViewFormat;
  if (code === 'PLUGIN_VIEW_UNAVAILABLE' || code === 'PLUGIN_VIEW_FAILED') return t.pluginViewFailed;
  if (/DEVICE_FLOW_DISABLED|INCORRECT_CLIENT_CREDENTIALS/.test(code)) return t.pluginPublisherRejected;
  if (/BROWSER_INVALID_CLIENT|BROWSER_UNAUTHORIZED_CLIENT/.test(code) || message.includes('client_secret is missing.')) return t.pluginPublisherRejected;
  if (/ACCESS_DENIED|AUTHORIZATION_DECLINED/.test(code)) return t.pluginConsentDenied;
  if (/EXPIRED|INVALID_GRANT/.test(code)) return t.pluginConsentExpired;
  if (/PORTS_BUSY/.test(code)) return t.pluginPortBusy;
  if (/BROWSER_|DEVICE_/.test(code)) return t.pluginSigninFailure;
  return message;
}

export function statusLabel(t: typeof en, status: string, dev = false): string {
  if (status === 'web-access') return t.pluginWorkspaceWebStatus;
  if (status === 'connected') return t.connected;
  if (status === 'verification-pending') return t.pluginVerifyPending;
  if (status === 'verifying') return t.pluginVerifying;
  if (status === 'needs-attention') return t.pluginNeedsAttention;
  if (status === 'setup-required' || status === 'not-configured') return t.pluginNotConnected;
  if (status === 'needs-app-registration')
    return dev ? t.pluginDevMissing : t.pluginUnavailableShort;
  if (status === 'deferred') return t.pluginComingSoon;
  if (status === 'ready') return t.pluginReady;
  if (status === 'not-installed') return t.pluginNotInstalled;
  return t.diagNotConnected;
}

/** Supported cloud accounts use browser consent. The separate developer-only
 * inputs remain gated by the main process. */
export function PluginDetail(props: {
  t: typeof en;
  state: PluginViewState;
  onDraftChange?: (dirty: boolean) => void;
  /** Host-reported DEV mode — gates the developer provider-setup surface. */
  dev?: boolean;
  act: (fn: () => Promise<unknown>, done?: string) => void;
  onConfigure: (id: string, clientId: string, clientSecret?: string) => void;
  onStoreToken: (id: string, token: string) => void;
  onForget: (id: string) => void;
  onOpenExternal: (url: string) => void;
  onConnectStart: (id: string) => Promise<unknown>;
  onConnectOpen: (id: string) => Promise<unknown>;
  onConnectCancel: (id: string) => Promise<unknown>;
  onWorkspaceWeb?: (id: 'drive' | 'gmail') => Promise<void>;
  onWorkspaceView?: (id: 'drive' | 'gmail', query: string, language: 'en' | 'ar') => Promise<void>;
  /** Hybrid connectors (excel): re-probe the local desktop side. */
  onRedetect?: (id: string) => Promise<unknown>;
}): React.ReactElement {
  const { t, state: s } = props;
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [token, setToken] = useState('');
  const [query, setQuery] = useState('');
  const workspace = s.id === 'drive' || s.id === 'gmail';
  useEffect(() => setQuery(''), [s.id, s.accountLabel]);
  useEffect(() => { props.onDraftChange?.(Boolean(clientId || clientSecret || token)); }, [clientId, clientSecret, token, props.onDraftChange]);
  const provider = s.provider ?? s.name;
  const connecting = s.oauth && s.connect.state === 'awaiting-user';
  const connectLabel = t.pluginConnectWith.replace('{provider}', provider);
  return (
    <div className="plugin-detail">
      {/* Hybrid local sub-state (excel): desktop presence is independent of
         the cloud grant and never requires OAuth. */}
      {s.localDesktop !== undefined && (
        <div className="plugin-sub" data-local-sub={s.id}>
          <p className="muted small">
            {t.pluginExcelDesktop}:{' '}
            {s.localDesktop.installed ? t.pluginReady : t.pluginNotInstalled}
          </p>
          {props.onRedetect !== undefined && (
            <div className="row">
              <button
                type="button"
                onClick={() => props.act(() => props.onRedetect!(s.id))}
              >
                {t.pluginRecheck}
              </button>
            </div>
          )}
        </div>
      )}
      {workspace && s.workspaceWeb && <div className="plugin-workspace-web">
        <p>{t.pluginWorkspaceWebAccess}</p>
        <button type="button" onClick={() => props.act(() => props.onWorkspaceWeb!(s.id === 'gmail' ? 'gmail' : 'drive'))} disabled={!props.onWorkspaceWeb}>
          {s.id === 'gmail' ? t.pluginWorkspaceOpenGmail : t.pluginWorkspaceOpenDrive}
        </button>
        <p className="muted small">{s.id === 'gmail' ? t.pluginWorkspaceMailExport : t.pluginWorkspaceDriveExport}</p>
        <p className="muted small">{t.pluginWorkspaceAttachDisclosure}</p>
      </div>}
      {s.oauth && (!s.workspaceWeb || s.hasToken) && s.status !== 'deferred' && <p className="muted small">{workspace ? t.pluginWorkspacePrivacy : t.pluginDataDisclosure}</p>}
      {/* CONNECTING — system browser opened the official provider page. */}
      {connecting && (
        <div className="plugin-connect" data-connect={s.id}>
          <p>
            {s.connect.userCode !== undefined
              ? t.pluginConnectWaiting
              : t.pluginConnectOpening.replace('{provider}', provider)}
          </p>
          {s.connect.userCode !== undefined && (
            <p className="mono" data-connect-code={s.id}>
              {t.pluginConnectCode}: <strong>{s.connect.userCode}</strong>
            </p>
          )}
          <div className="row">
            <button onClick={() => props.act(() => props.onConnectOpen(s.id))}>
              {t.pluginConnectOpen}
            </button>
            <button onClick={() => props.act(() => props.onConnectCancel(s.id))}>
              {t.pluginConnectCancel}
            </button>
          </div>
        </div>
      )}
      {/* CONNECTED — verified account identity + Disconnect. */}
      {!connecting && s.status === 'connected' && (
        <>
          {workspace && props.onWorkspaceView && <form onSubmit={event => {
            event.preventDefault();
            const id = s.id;
            if (id !== 'drive' && id !== 'gmail') return;
            props.act(() => props.onWorkspaceView!(id, query, document.documentElement.lang === 'ar' ? 'ar' : 'en'));
          }}>
            <label>{s.id === 'drive' ? t.pluginViewDriveQuery : t.pluginViewGmailQuery}
              <input type="text" autoComplete="off" spellCheck={false} value={query} maxLength={s.id === 'drive' ? 120 : 2048}
                onChange={event => setQuery(event.target.value)} />
            </label>
            <button type="submit" disabled={!query.trim()}>{t.pluginWorkspaceView}</button>
          </form>}
          <p className="muted small">{t.pluginDisconnectDetail}</p>
          {s.accountLabel !== undefined && s.accountLabel !== '' && (
            <p className="muted small">
              {t.pluginConnectedAs.replace('{account}', s.accountLabel)}
            </p>
          )}
          {s.writeTools.length > 0 && (
            <p className="muted small">
              {t.pluginWriteTools}: {s.writeTools.join(', ')}
            </p>
          )}
          <div className="row">
            <button onClick={() => props.act(() => Promise.resolve(props.onForget(s.id)))}>
              {t.pluginDisconnect}
            </button>
          </div>
        </>
      )}
      {/* NEEDS ATTENTION — the stored grant failed verification. 'auth'
         * failures need a reconnect; 'probe' failures are retried
         * automatically, so the card says so instead of demanding action. */}
      {!connecting && s.status === 'needs-attention' && (
        <>
          <p className="muted small">
            {s.attention === 'probe' ? t.pluginConnectionRetrying : s.workspaceWeb ? t.pluginWorkspaceGrantExpired : t.pluginConnectionAttention}
          </p>
          {s.attentionReason !== undefined && (
            <p className="muted small">{s.attentionReason}</p>
          )}
          {s.connect.state === 'failed' && s.connect.error !== undefined && (
            <p className="muted small">{pluginError(t, s.connect.error)}</p>
          )}
          <div className="row">
            {!s.workspaceWeb && s.oauth && s.clientIdConfigured && s.attention !== 'probe' && (
              <button onClick={() => props.act(() => props.onConnectStart(s.id))}>
                {t.pluginReconnect}
              </button>
            )}
            <button onClick={() => props.act(() => Promise.resolve(props.onForget(s.id)))}>
              {t.pluginDisconnect}
            </button>
          </div>
        </>
      )}
      {/* NOT CONNECTED — the product registration is ready; Connect is the
         only customer action. */}
      {!connecting &&
        !s.workspaceWeb && s.oauth &&
        (s.status === 'setup-required' ||
          s.status === 'not-configured' ||
          s.status === 'verification-pending' ||
          s.status === 'verifying') && (
          <div className="row">
            <button
              onClick={() => props.act(() => props.onConnectStart(s.id))}
            >
              {connectLabel}
            </button>
            {s.connect.state === 'failed' && s.connect.error !== undefined && (
              <span className="muted small">{pluginError(t, s.connect.error)}</span>
            )}
          </div>
        )}
      {s.status === 'needs-app-registration' && props.dev !== true && (
        <p role="status">{t.pluginUnavailable}</p>
      )}
      {/* DEFERRED — product freeze: "Coming soon", no Connect/Set-up
         affordances. A preserved grant stays disconnectable. */}
      {!connecting && s.status === 'deferred' && (
        <>
          <p className="muted small">{t.pluginComingSoonDetail}</p>
          {s.hasToken && (
            <div className="row">
              <button onClick={() => props.act(() => Promise.resolve(props.onForget(s.id)))}>
                {t.pluginDisconnect}
              </button>
            </div>
          )}
        </>
      )}
      {/* DEV-only developer surface: provider registration + manual token.
         Never rendered in customer builds. */}
      {props.dev === true && (
        <details className="plugin-dev" data-dev={s.id}>
          <summary className="muted small">{t.pluginDevTitle}</summary>
          <ol className="muted small">
            {s.setupSteps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
          <div className="row">
            <button onClick={() => props.onOpenExternal(s.registrationUrl)}>
              {t.pluginOpenSetup}
            </button>
          </div>
          <div className="plugin-form">
            {/* Client ID / secret inputs render only where plugin:configure
                accepts them — github's client id is product-level
                (MUXCODE_GITHUB_CLIENT_ID) and only flows declaring
                clientSecretEnv take a secret. Steps above name the env var. */}
            {s.clientIdConfigurable !== false && (
              <>
                <label>
                  {t.pluginClientId}
                  <input
                    type="text"
                    autoComplete="off"
                    maxLength={256}
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                  />
                </label>
                {s.clientSecretConfigurable === true && (
                  <label>
                    {t.pluginClientSecret}
                    <input
                      type="password"
                      autoComplete="off"
                      maxLength={512}
                      value={clientSecret}
                      onChange={(e) => setClientSecret(e.target.value)}
                    />
                  </label>
                )}
                <div className="row">
                  <button
                    disabled={!clientId.trim()}
                    onClick={() => {
                      const v = clientId.trim();
                      const sec = clientSecret;
                      setClientSecret('');
                      setClientId('');
                      props.act(() =>
                        Promise.resolve(
                          props.onConfigure(s.id, v, sec.trim() !== '' ? sec : undefined),
                        ),
                      );
                    }}
                  >
                    {t.save}
                  </button>
                </div>
              </>
            )}
            <label>
              {t.pluginToken}
              <input
                type="password"
                autoComplete="off"
                maxLength={8192}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
            <div className="row">
              <button
                disabled={!token.trim()}
                onClick={() => {
                  const v = token;
                  setToken('');
                  props.act(() => Promise.resolve(props.onStoreToken(s.id, v)));
                }}
              >
                {t.pluginSaveToken}
              </button>
              {(s.hasToken || s.clientIdConfigured) && (
                <button onClick={() => props.act(() => Promise.resolve(props.onForget(s.id)))}>
                  {t.pluginForget}
                </button>
              )}
            </div>
          </div>
        </details>
      )}
    </div>
  );
}

/** Detail surface for local developer tools (beta.12.7): detected version
 * (or Not installed), bounded tool names, install/setup steps, and a real
 * Re-check action that re-probes the executable. No credential fields —
 * local connectors never touch the OS vault. */
export function verifyInstallResult(t: typeof en, value: unknown): void {
  const result = value as { state?: string; installed?: boolean; error?: string } | null;
  if (result?.state === 'installed' && result.installed === true) return;
  if (result?.state === 'installed') throw Error(t.pluginInstallUndetected);
  if (result?.state === 'cancelled') throw Error(t.pluginInstallCancelled);
  if (result?.state === 'busy') throw Error(t.pluginInstallBusy);
  if (result?.state === 'agreement-required') throw Error(t.pluginInstallAgreementRequired);
  if (result?.error === 'WINGET_NOT_FOUND') throw Error(t.pluginSetupWingetMissing);
  if (result?.error === 'PUBLISHER_MISMATCH') throw Error(t.pluginPublisherMismatch);
  throw Error(t.pluginPackageLookupFailed);
}

export function LocalPluginDetail(props: {
  t: typeof en;
  state: PluginViewState;
  act: (fn: () => Promise<unknown>, done?: string) => void;
  onRedetect: (id: string) => Promise<unknown>;
  onSetupInfo: (id: string) => Promise<PluginSetupView>;
  onInstall: (id: string, consent: boolean) => Promise<unknown>;
  onInstallCancel: (id: string) => Promise<unknown>;
  onOpenDownload: (id: string) => Promise<unknown>;
  onPendingChange?: (pending: boolean) => void;
}): React.ReactElement {
  const { t, state: s } = props;
  const [setup, setSetup] = useState<PluginSetupView | null>(null);
  const [setupFailed, setSetupFailed] = useState(false);
  const [consent, setConsent] = useState(false);
  const [installing, setInstalling] = useState(false);
  const cancelling = useRef(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  useEffect(() => { props.onPendingChange?.(installing || cancelPending); }, [installing, cancelPending, props.onPendingChange]);
  useEffect(() => {
    let live = true;
    props
      .onSetupInfo(s.id)
      .then((info) => {
        if (live) { setSetup(info); setSetupFailed(false); }
      })
      .catch(() => {
        if (live) { setSetup(null); setSetupFailed(true); }
      });
    return () => {
      live = false;
    };
    // Re-resolve after every status change (post-install recheck updates it).
  }, [s.id, s.status]);
  const winget = setup?.winget;
  const canInstall =
    setup !== null &&
    !setup.installed &&
    setup.mode === 'ALLOWLISTED_WINGET' &&
    winget?.available === true &&
    winget.packageId !== undefined &&
    winget.error === undefined;
  const downloadPage = setupFailed || (
    setup !== null &&
    !setup.installed &&
    (setup.mode === 'OFFICIAL_DOWNLOAD_PAGE' || setup.mode === 'ALLOWLISTED_WINGET'));
  return (
    <div className="plugin-detail" data-local-detail={s.id}>
      <ol className="muted small">
        {s.setupSteps.map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
      {s.accountLabel !== undefined && s.accountLabel !== '' && (
        <p className="muted small mono">{s.accountLabel}</p>
      )}
      {s.localTools.length > 0 && (
        <p className="muted small">
          {t.pluginLocalTools}: {s.localTools.join(', ')}
        </p>
      )}
      {!s.status.startsWith('ready') && canInstall && winget !== undefined && (
        <div className="plugin-setup" data-setup={s.id}>
          <p className="muted small">
            {winget.packageId}
            {winget.publisher !== undefined && ` · ${t.pluginSetupPublisher}: ${winget.publisher}`}
            {winget.packageVersion !== undefined && ` · ${t.pluginSetupVersion}: ${winget.packageVersion}`}
            {winget.source !== undefined && ` · ${t.pluginSetupSource}: ${winget.source}`}
            {winget.scope !== undefined && ` · ${t.pluginSetupScope}: ${winget.scope}`}
          </p>
          {winget.agreementRequired === true && (
            <p className="muted small">{t.pluginInstallAgreementRequired}</p>
          )}
          <label className="small">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />{' '}
            {t.pluginInstallConsent}
          </label>
          <div className="row">
            <button
              type="button"
              disabled={!consent || installing || cancelPending}
              onClick={() => {
                setInstalling(true);
                props.act(
                  () => props.onInstall(s.id, consent).then(result => {
                    verifyInstallResult(t, result);
                  }).finally(() => setInstalling(false)),
                  t.pluginInstallDone,
                );
              }}
            >
              {installing ? t.pluginInstalling : t.pluginInstall}
            </button>
            {installing && (
              <button type="button" data-plugin-install-cancel disabled={cancelPending} onClick={() => {
                if (cancelling.current) return;
                cancelling.current = true; setCancelPending(true); setCancelError(null);
                void Promise.resolve().then(() => props.onInstallCancel(s.id)).catch(error => {
                  setCancelError(error instanceof Error ? error.message : 'Cancellation failed');
                }).finally(() => { cancelling.current = false; setCancelPending(false); });
              }}>
                {t.cancel}
              </button>
            )}
          </div>
          {cancelError && <p role="alert">{cancelError}</p>}
        </div>
      )}
      {!s.status.startsWith('ready') && (setupFailed || (winget?.available && winget.error)) &&
        <p role="status">{t.pluginPackageLookupFailed}</p>}
      {!s.status.startsWith('ready') && winget?.available === false && (
        <p className="muted small">{t.pluginSetupWingetMissing}</p>
      )}
      <div className="row">
        {downloadPage && (
          <button type="button" onClick={() => props.act(() => props.onOpenDownload(s.id))}>
            {t.pluginDownloadPage}
          </button>
        )}
        <button
          type="button"
          onClick={() => props.act(() => props.onRedetect(s.id))}
        >
          {t.pluginRecheck}
        </button>
      </div>
    </div>
  );
}

export function PendingWriteList(props: {
  t: typeof en;
  pending: readonly PluginWriteView[];
  act: (fn: () => Promise<unknown>, done?: string) => void;
  onDecide: (approvalId: string, choice: 'approve' | 'deny') => void;
}): React.ReactElement {
  const { t, pending } = props;
  return (
    <>
      <h3>{t.pluginPendingWrites}</h3>
      {pending.length === 0 && <p className="muted">{t.pluginNoPending}</p>}
      <ul className="approval-list">
        {pending.map((p) => (
          <li key={p.approvalId} className="approval-card">
            {p.confirm === true && (
              <p><strong>{t.pluginFinalConfirm}</strong></p>
            )}
            <p>
              <strong>{p.connectorId}</strong> · {p.tool} · {p.method}
            </p>
            <p className="muted small mono">{p.url}</p>
            <p>{p.summary}</p>
            <pre className="muted small">{JSON.stringify(p.args, null, 2)}</pre>
            <div className="row">
              <button onClick={() => props.act(() => Promise.resolve(props.onDecide(p.approvalId, 'approve')))}>
                {t.pluginApprove}
              </button>
              <button onClick={() => props.act(() => Promise.resolve(props.onDecide(p.approvalId, 'deny')))}>
                {t.deny}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

export function PluginsView(props: {
  t: typeof en;
  states: readonly PluginViewState[];
  pending: readonly PluginWriteView[];
  vaultPersistent: boolean;
  /** Host-reported DEV mode: shows the developer provider-setup surface. */
  dev?: boolean;
  onConfigure: (id: string, clientId: string, clientSecret?: string) => void;
  onStoreToken: (id: string, token: string) => void;
  onForget: (id: string) => void;
  onDecide: (approvalId: string, choice: 'approve' | 'deny') => void;
  onOpenExternal: (url: string) => void;
  onRedetect: (id: string) => Promise<unknown>;
  onConnectStart: (id: string) => Promise<unknown>;
  onConnectOpen: (id: string) => Promise<unknown>;
  onConnectCancel: (id: string) => Promise<unknown>;
  onWorkspaceWeb?: (id: 'drive' | 'gmail') => Promise<void>;
  onWorkspaceView?: (id: 'drive' | 'gmail', query: string, language: 'en' | 'ar') => Promise<void>;
  onSetupInfo: (id: string) => Promise<PluginSetupView>;
  onInstall: (id: string, consent: boolean) => Promise<unknown>;
  onInstallCancel: (id: string) => Promise<unknown>;
  onOpenDownload: (id: string) => Promise<unknown>;
}): React.ReactElement {
  return <PluginsGalleryView {...props} />;
}

// ── Main-screen gallery (beta.12.6) ─────────────────────────────────────
// Two-column card grid with official service logos, exact connector names,
// human descriptions, and All/Connected/Setup-required filters. Selecting
// a card opens the same credential-safe PluginDetail in a dialog. The pending-writes section renders only while writes are pending.

export type PluginFilter = 'all' | 'connected' | 'setup' | 'local';

export function filterPlugins(
  states: readonly PluginViewState[],
  query: string,
  filter: PluginFilter,
): readonly PluginViewState[] {
  const q = query.trim().toLowerCase();
  return states.filter((s) => {
    if (filter === 'local' && s.kind !== 'local') return false;
    if (filter === 'connected' && s.status !== 'connected' && s.status !== 'ready') return false;
    if (filter === 'setup' && (s.status === 'connected' || s.status === 'ready')) return false;
    if (q === '') return true;
    return (
      s.name.toLowerCase().includes(q) ||
      s.id.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q)
    );
  });
}

export function PluginsGalleryView(props: {
  t: typeof en;
  states: readonly PluginViewState[];
  pending: readonly PluginWriteView[];
  vaultPersistent: boolean;
  /** Host-reported DEV mode: shows the developer provider-setup surface. */
  dev?: boolean;
  onConfigure: (id: string, clientId: string, clientSecret?: string) => void;
  onStoreToken: (id: string, token: string) => void;
  onForget: (id: string) => void;
  onDecide: (approvalId: string, choice: 'approve' | 'deny') => void;
  onOpenExternal: (url: string) => void;
  onRedetect: (id: string) => Promise<unknown>;
  onConnectStart: (id: string) => Promise<unknown>;
  onConnectOpen: (id: string) => Promise<unknown>;
  onConnectCancel: (id: string) => Promise<unknown>;
  onWorkspaceWeb?: (id: 'drive' | 'gmail') => Promise<void>;
  onWorkspaceView?: (id: 'drive' | 'gmail', query: string, language: 'en' | 'ar') => Promise<void>;
  onSetupInfo: (id: string) => Promise<PluginSetupView>;
  onInstall: (id: string, consent: boolean) => Promise<unknown>;
  onInstallCancel: (id: string) => Promise<unknown>;
  onOpenDownload: (id: string) => Promise<unknown>;
}): React.ReactElement {
  const { t, states, pending, vaultPersistent } = props;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<PluginFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const act = (fn: () => Promise<unknown>, done?: string): void => {
    setNotice(null);
    void fn().then(
      () => {
        if (done) setNotice(done);
      },
      (e) => setNotice(e instanceof Error ? e.message : 'Failed'),
    );
  };
  const shown = filterPlugins(states, query, filter);
  return (
    <section className="panel plugins-gallery" aria-label={t.plugins}>
      <header className="gallery-head">
        <div>
          <h2>{t.plugins}</h2>
          <p className="muted">{t.pluginSubtitle}</p>
        </div>
        <div className="gallery-toolbar">
          <input
            type="search"
            className="gallery-search"
            placeholder={t.pluginSearch}
            aria-label={t.pluginSearch}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="segmented" role="group" aria-label={t.plugins}>
            <button
              className={filter === 'all' ? 'seg active' : 'seg'}
              aria-pressed={filter === 'all'}
              onClick={() => setFilter('all')}
            >
              {t.pluginFilterAll}
            </button>
            <button
              className={filter === 'connected' ? 'seg active' : 'seg'}
              aria-pressed={filter === 'connected'}
              onClick={() => setFilter('connected')}
            >
              {t.connected}
            </button>
            <button
              className={filter === 'setup' ? 'seg active' : 'seg'}
              aria-pressed={filter === 'setup'}
              onClick={() => setFilter('setup')}
            >
              {t.pluginFilterSetup}
            </button>
            <button
              className={filter === 'local' ? 'seg active' : 'seg'}
              aria-pressed={filter === 'local'}
              onClick={() => setFilter('local')}
            >
              {t.pluginFilterLocal}
            </button>
          </div>
        </div>
      </header>
      {!vaultPersistent && (
        <p className="muted" role="note">
          {t.pluginVaultSession}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {pending.length > 0 && (
        <div className="plugin-pending-banner" role="status">
          <strong>{t.pluginPendingWrites}</strong>
        </div>
      )}
      <ul className="plugin-grid">
        {shown.map((s) => {
          const themes = pluginLogoThemes(s.id);
          const logo = pluginLogo(s.id);
          const desc = s.workspaceWeb && !s.hasToken ? t.pluginWorkspaceWebSummary : pluginDescription(t, s.id);
          return (
            <li
              key={s.id}
              className="plugin-tile"
              data-plugin={s.id}
            >
              <div className="plugin-tile-head">
                {themes !== null ? (
                  <>
                    <img
                      className="plugin-logo plugin-logo-theme plugin-logo-light"
                      src={themes.light}
                      alt=""
                      aria-hidden="true"
                      width={32}
                      height={32}
                    />
                    <img
                      className="plugin-logo plugin-logo-theme plugin-logo-dark"
                      src={themes.dark}
                      alt=""
                      aria-hidden="true"
                      width={32}
                      height={32}
                    />
                  </>
                ) : logo !== null ? (
                  <img
                    className="plugin-logo"
                    src={logo}
                    alt=""
                    aria-hidden="true"
                    width={32}
                    height={32}
                  />
                ) : (
                  <span className="plugin-icon" aria-hidden="true">
                    <Icon name={pluginIcon(s.id)} />
                  </span>
                )}
                <div className="plugin-id-block">
                  <span className="plugin-name">{s.name}</span>
                  <span className="muted small">{desc || s.category}</span>
                </div>
                <span
                  className={s.status === 'connected' || s.status === 'ready' ? 'status-chip ok' : 'status-chip'}
                  data-status={s.status}
                >
                  <Icon name={statusIcon(s.status)} size={12} />
                  {statusLabel(t, s.status, props.dev === true)}
                </span>
              </div>
              <div className="row plugin-tile-actions">
                <span className="plugin-tile-account muted small" title={s.accountLabel}>{s.accountLabel}</span>
                <button type="button" aria-haspopup="dialog" data-trigger-key={`plugin-details-${s.id}`}
                  aria-label={`${s.name} ${s.status === 'connected' || s.status === 'ready' || s.status === 'deferred' || s.workspaceWeb ? t.pluginManage : t.pluginSetUp}`}
                  onClick={() => setSelectedId(s.id)}>
                  {s.status === 'connected' || s.status === 'ready' || s.status === 'deferred' || s.workspaceWeb ? t.pluginManage : t.pluginSetUp}
                </button>
              </div>
            </li>
          );
        })}
        {shown.length === 0 && (
          <li className="plugin-tile empty">
            <p className="muted">{t.pluginNoMatch}</p>
          </li>
        )}
      </ul>
      {selectedId !== null && states.find(s => s.id === selectedId) && (
        <PluginDetailsDialog key={selectedId} {...props}
          state={states.find(s => s.id === selectedId)!} onClose={() => setSelectedId(null)} />
      )}
      {pending.length > 0 && (
        <PendingWriteList t={t} pending={pending} act={act} onDecide={props.onDecide} />
      )}
    </section>
  );
}

/** Details stay keyed by connector and receive live state from the existing subscription. */
export function PluginDetailsDialog(props: React.ComponentProps<typeof PluginsGalleryView> & {
  state: PluginViewState; onClose: () => void;
}): React.ReactElement {
  const {t, state} = props;
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const [localPending, setLocalPending] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [draftEpoch, setDraftEpoch] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const act = (fn: () => Promise<unknown>, done?: string): void => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setNotice(null);
    void Promise.resolve().then(fn).then(
      () => { if (mounted.current && done) setNotice(done); },
      error => { if (mounted.current) setNotice(pluginError(t, error)); },
    ).finally(() => { inFlight.current = false; if (mounted.current) setBusy(false); });
  };
  const close = (): void => { if (!inFlight.current && !localPending && !dirty) props.onClose(); };
  return <Dialog title={state.name} triggerKey={`plugin-details-${state.id}`} wide
    onCancel={close} hasUnsavedEdits={busy || localPending || dirty} onSaveDiscard={() => undefined}
    footer={<div className="row">
      {dirty && <button disabled={busy} onClick={() => { setDraftEpoch(v => v + 1); setDirty(false); }}>Discard unsaved entries</button>}
      <button disabled={busy || localPending || dirty} onClick={close}>{t.close}</button>
    </div>}>
    <p className="muted small">{statusLabel(t, state.status, props.dev === true)}</p>
    {(busy || localPending) && <p role="status">An action is in progress. Finish or cancel it before closing.</p>}
    {dirty && <p role="status">Save or discard unsaved entries before closing.</p>}
    {notice && <p role="status">{notice}</p>}
    <div aria-busy={busy} onClickCapture={e => {
      if (inFlight.current && !(e.target instanceof Element && e.target.closest('[data-plugin-install-cancel]'))) {
        e.preventDefault(); e.stopPropagation();
      }
    }}>
      {state.kind === 'local' ? <LocalPluginDetail key={state.id} {...props} act={act} onPendingChange={setLocalPending} /> :
        <PluginDetail key={`${state.id}-${draftEpoch}`} {...props} act={act} onDraftChange={setDirty} />}
    </div>
  </Dialog>;
}

function usePluginData(api: () => PreloadApi): {
  states: readonly PluginViewState[] | null;
  pending: readonly PluginWriteView[];
  vaultPersistent: boolean;
  dev: boolean;
  error: string | null;
} {
  const [states, setStates] = useState<readonly PluginViewState[] | null>(null);
  const [pending, setPending] = useState<readonly PluginWriteView[]>([]);
  const [vaultPersistent, setVaultPersistent] = useState(true);
  const [dev, setDev] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const refresh = (): void => {
      void Promise.all([api().pluginStates(), api().pluginPending(), api().pluginVault()]).then(
        ([s, p, v]) => {
          if (!live) return;
          setStates(s as readonly PluginViewState[]);
          setPending(p as readonly PluginWriteView[]);
          setVaultPersistent(v.persistent);
          setDev(v.dev === true);
          setError(null);
        },
        (e) => {
          if (live) setError(e instanceof Error ? e.message : 'Failed');
        },
      );
    };
    refresh();
    const off = api().onEvent('plugin:event', refresh);
    return () => {
      live = false;
      off();
    };
  }, [api]);
  return { states, pending, vaultPersistent, dev, error };
}

/** Main-screen Plugins destination (beta.12.4): the gallery replaces the
 * Settings section as the primary plugins surface. */
export function PluginsGallery(props: { api: () => PreloadApi; t: typeof en }): React.ReactElement {
  const { api, t } = props;
  const { states, pending, vaultPersistent, dev, error } = usePluginData(api);
  if (error) return <p role="alert">{error}</p>;
  if (!states) return <p role="status">…</p>;
  return (
    <PluginsGalleryView
      t={t}
      states={states}
      pending={pending}
      vaultPersistent={vaultPersistent}
      dev={dev}
      onConfigure={(id, clientId, clientSecret) => api().pluginConfigure(id, clientId, clientSecret)}
      onStoreToken={(id, token) => api().pluginStoreToken(id, token)}
      onForget={(id) => api().pluginForget(id)}
      onDecide={(approvalId, choice) => api().pluginDecide(approvalId, choice)}
      onOpenExternal={(url) => api().openExternal(url)}
      onRedetect={(id) => api().pluginRedetect(id)}
      onConnectStart={(id) => api().pluginConnectStart(id)}
      onConnectOpen={(id) => api().pluginConnectOpen(id)}
      onConnectCancel={(id) => api().pluginConnectCancel(id)}
      onWorkspaceWeb={(id) => api().pluginOpenWorkspaceWeb(id)}
      onWorkspaceView={(id, query, language) => api().pluginWorkspaceView(id, query, language)}
      onSetupInfo={(id) => api().pluginSetupInfo(id) as Promise<PluginSetupView>}
      onInstall={(id, consent) => api().pluginInstall(id, consent)}
      onInstallCancel={(id) => api().pluginInstallCancel(id)}
      onOpenDownload={(id) => api().pluginOpenDownload(id)}
    />
  );
}

export function PluginsPanel(props: { api: () => PreloadApi; t: typeof en }): React.ReactElement {
  const { api, t } = props;
  const { states, pending, vaultPersistent, dev, error } = usePluginData(api);
  if (error) return <p role="alert">{error}</p>;
  if (!states) return <p role="status">…</p>;
  return (
    <PluginsView
      t={t}
      states={states}
      pending={pending}
      vaultPersistent={vaultPersistent}
      dev={dev}
      onConfigure={(id, clientId, clientSecret) => api().pluginConfigure(id, clientId, clientSecret)}
      onStoreToken={(id, token) => api().pluginStoreToken(id, token)}
      onForget={(id) => api().pluginForget(id)}
      onDecide={(approvalId, choice) => api().pluginDecide(approvalId, choice)}
      onOpenExternal={(url) => api().openExternal(url)}
      onRedetect={(id) => api().pluginRedetect(id)}
      onConnectStart={(id) => api().pluginConnectStart(id)}
      onConnectOpen={(id) => api().pluginConnectOpen(id)}
      onConnectCancel={(id) => api().pluginConnectCancel(id)}
      onWorkspaceWeb={(id) => api().pluginOpenWorkspaceWeb(id)}
      onWorkspaceView={(id, query, language) => api().pluginWorkspaceView(id, query, language)}
      onSetupInfo={(id) => api().pluginSetupInfo(id) as Promise<PluginSetupView>}
      onInstall={(id, consent) => api().pluginInstall(id, consent)}
      onInstallCancel={(id) => api().pluginInstallCancel(id)}
      onOpenDownload={(id) => api().pluginOpenDownload(id)}
    />
  );
}
