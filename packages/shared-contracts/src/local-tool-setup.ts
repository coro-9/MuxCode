import type { PluginConnectorId } from './plugin-connectors.js';

/**
 * Local tool onboarding contract. Every local connector owns ONE setup
 * descriptor compiled into the product — no model text ever supplies a
 * package id, download URL, or installer command.
 *
 * ALLOWLISTED_WINGET   — a hardcoded, verified winget package id may be
 *                        installed in-app only after explicit human consent
 *                        (including agreement-acceptance flags when the
 *                        package manager requires them).
 * OFFICIAL_DOWNLOAD_PAGE — the card opens the connector's official download
 *                        page; the human installs, then Recheck re-detects.
 * ALREADY_MANAGED      — another surface owns install (reserved).
 */
export type LocalToolSetupMode =
  | 'ALLOWLISTED_WINGET'
  | 'OFFICIAL_DOWNLOAD_PAGE'
  | 'ALREADY_MANAGED';

export interface LocalToolSetupDescriptor {
  readonly toolId: PluginConnectorId;
  readonly displayName: string;
  readonly setupMode: LocalToolSetupMode;
  /** Exact official download page; must pass the external-URL allowlist. */
  readonly officialDownloadUrl: string;
  /** Hardcoded allowlisted package id — never supplied by a model. */
  readonly wingetPackageId?: string;
  /** Publisher the winget metadata must report before install is offered. */
  readonly expectedPublisher?: string;
  /** Preferred install scope ('user' avoids silent elevation). */
  readonly installScope?: 'user' | 'machine';
}

export const LOCAL_TOOL_SETUP: Readonly<
  Partial<Record<PluginConnectorId, LocalToolSetupDescriptor>>
> = Object.freeze({
  vscode: {
    toolId: 'vscode',
    displayName: 'Visual Studio Code',
    setupMode: 'ALLOWLISTED_WINGET',
    officialDownloadUrl: 'https://code.visualstudio.com/download',
    wingetPackageId: 'Microsoft.VisualStudioCode',
    expectedPublisher: 'Microsoft Corporation',
    installScope: 'user',
  },
  godot: {
    toolId: 'godot',
    displayName: 'Godot Engine',
    setupMode: 'OFFICIAL_DOWNLOAD_PAGE',
    officialDownloadUrl: 'https://godotengine.org/download/windows/',
  },
  conda: {
    toolId: 'conda',
    displayName: 'Conda / Anaconda',
    setupMode: 'OFFICIAL_DOWNLOAD_PAGE',
    officialDownloadUrl: 'https://docs.conda.io/en/latest/miniconda.html',
  },
  swipl: {
    toolId: 'swipl',
    displayName: 'SWI-Prolog',
    setupMode: 'OFFICIAL_DOWNLOAD_PAGE',
    officialDownloadUrl: 'https://www.swi-prolog.org/Download.html',
  },
});

/**
 * Device-authorization (RFC 8628-style) connect specs. Endpoints are
 * compile-time constants for connectors whose official desktop OAuth path
 * supports device flow; the client id is operator-supplied (app
 * registration), never embedded in the product.
 */
export interface PluginDeviceFlowSpec {
  readonly deviceCodeUrl: string;
  readonly tokenUrl: string;
  readonly scope: string;
  /** Expected host of the verification URI the endpoint returns. */
  readonly verificationHosts: readonly string[];
  /**
   * Env vars resolving the product OAuth client id, in order (provider-level
   * var first so one Entra/GitLab/… registration serves sibling connectors).
   * Falls back to the DEV-configured client id when none is set.
   */
  readonly clientIdEnvs: readonly string[];
}

export const PLUGIN_DEVICE_FLOWS: Readonly<
  Partial<Record<PluginConnectorId, PluginDeviceFlowSpec>>
> = Object.freeze({
  github: {
    deviceCodeUrl: 'https://github.com/login/device/code',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scope: 'public_repo',
    verificationHosts: ['github.com'],
    clientIdEnvs: ['MUXCODE_GITHUB_CLIENT_ID'],
  },
  outlook: {
    deviceCodeUrl:
      'https://login.microsoftonline.com/common/oauth2/v2.0/devicecode',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'offline_access User.Read Mail.Read Mail.ReadWrite Mail.Send',
    verificationHosts: ['microsoft.com', 'login.microsoftonline.com'],
    clientIdEnvs: ['MUXCODE_MICROSOFT_CLIENT_ID', 'MUXCODE_OUTLOOK_CLIENT_ID'],
  },
  onedrive: {
    deviceCodeUrl:
      'https://login.microsoftonline.com/common/oauth2/v2.0/devicecode',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'offline_access User.Read Files.Read',
    verificationHosts: ['microsoft.com', 'login.microsoftonline.com'],
    clientIdEnvs: ['MUXCODE_MICROSOFT_CLIENT_ID', 'MUXCODE_ONEDRIVE_CLIENT_ID'],
  },
  excel: {
    deviceCodeUrl:
      'https://login.microsoftonline.com/common/oauth2/v2.0/devicecode',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'offline_access User.Read Files.Read Files.ReadWrite',
    verificationHosts: ['microsoft.com', 'login.microsoftonline.com'],
    clientIdEnvs: ['MUXCODE_MICROSOFT_CLIENT_ID', 'MUXCODE_EXCEL_CLIENT_ID'],
  },
  gitlab: {
    // Device Authorization Grant (RFC 8628) — gitlab.com 17.1+.
    deviceCodeUrl: 'https://gitlab.com/oauth/authorize_device',
    tokenUrl: 'https://gitlab.com/oauth/token',
    scope: 'api',
    verificationHosts: ['gitlab.com'],
    clientIdEnvs: ['MUXCODE_GITLAB_CLIENT_ID'],
  },
  sentry: {
    // RFC 8628 device grant used by the official Sentry CLI (public OAuth
    // application — client id only, never a secret).
    deviceCodeUrl: 'https://sentry.io/oauth/device/code/',
    tokenUrl: 'https://sentry.io/oauth/token/',
    scope: 'org:read project:read event:read',
    verificationHosts: ['sentry.io'],
    clientIdEnvs: ['MUXCODE_SENTRY_CLIENT_ID'],
  },
});

/**
 * Authorization-code + PKCE loopback connect specs (RFC 8252 / RFC 7636).
 * Official desktop path for providers without a device grant: the system
 * browser opens the provider's authorization page; a temporary 127.0.0.1 /
 * localhost listener receives the one-time code. Client ids come from
 * product-owner env configuration — never from customer UI.
 */
export interface PluginBrowserFlowSpec {
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly scope: string;
  /** Hosts the constructed authorize URL may live on (asserted pre-open). */
  readonly authorizeHosts: readonly string[];
  /** Env vars resolving the product OAuth client id, in order. */
  readonly clientIdEnvs: readonly string[];
  /**
   * Optional env var for the provider-issued "client secret". Only for
   * providers that treat desktop clients as public-but-secret-bearing
   * (Google Desktop app client). Never confidential, never customer-visible.
   */
  readonly clientSecretEnv?: string;
  /** Redirect host used in redirect_uri; listener always binds loopback. */
  readonly redirectHost: 'localhost' | '127.0.0.1';
  /** Callback path on the loopback listener. */
  readonly callbackPath: string;
  /**
   * Providers requiring exact registered redirect URIs get a fixed candidate
   * port list (product owner registers each); absent = dynamic free port.
   */
  readonly redirectPorts?: readonly number[];
  /** Extra query params on the authorize request (e.g. access_type). */
  readonly extraAuthorize?: Readonly<Record<string, string>>;
  /** Extra form fields on the token exchange (beyond the standard set). */
  readonly extraToken?: Readonly<Record<string, string>>;
}

export const PLUGIN_BROWSER_FLOWS: Readonly<
  Partial<Record<PluginConnectorId, PluginBrowserFlowSpec>>
> = Object.freeze({
  gmail: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/gmail.readonly',
    authorizeHosts: ['accounts.google.com'],
    clientIdEnvs: ['MUXCODE_GOOGLE_CLIENT_ID', 'MUXCODE_GMAIL_CLIENT_ID'],
    clientSecretEnv: 'MUXCODE_GOOGLE_CLIENT_SECRET',
    redirectHost: '127.0.0.1',
    callbackPath: '/oauth2/callback',
    extraAuthorize: { access_type: 'offline', prompt: 'consent' },
  },
  drive: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    // Full Drive scope: the product manages arbitrary owner files (rename,
    // move, trash, permanent delete), which drive.file cannot reach for
    // pre-existing files and there is no Picker surface in this shell.
    // Reads keep working under an older drive.readonly grant; writes are
    // scope-gated per tool until the owner re-consents (DRIVE_WRITE_SCOPES).
    scope: 'https://www.googleapis.com/auth/drive',
    authorizeHosts: ['accounts.google.com'],
    clientIdEnvs: ['MUXCODE_GOOGLE_CLIENT_ID', 'MUXCODE_DRIVE_CLIENT_ID'],
    clientSecretEnv: 'MUXCODE_GOOGLE_CLIENT_SECRET',
    redirectHost: '127.0.0.1',
    callbackPath: '/oauth2/callback',
    extraAuthorize: { access_type: 'offline', prompt: 'consent' },
  },
  dropbox: {
    authorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
    tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
    scope: 'files.metadata.read',
    authorizeHosts: ['www.dropbox.com', 'dropbox.com'],
    clientIdEnvs: ['MUXCODE_DROPBOX_CLIENT_ID'],
    redirectHost: 'localhost',
    callbackPath: '/oauth2/callback',
    extraAuthorize: { token_access_type: 'offline' },
  },
  linear: {
    authorizeUrl: 'https://linear.app/oauth/authorize',
    tokenUrl: 'https://api.linear.app/oauth/token',
    scope: 'read comments:create',
    authorizeHosts: ['linear.app'],
    clientIdEnvs: ['MUXCODE_LINEAR_CLIENT_ID'],
    redirectHost: '127.0.0.1',
    callbackPath: '/oauth2/callback',
    // Linear requires an exact registered redirect URI; the product owner
    // registers these loopback ports on the MuxCode OAuth application.
    redirectPorts: [53134, 53135],
  },
});

/**
 * Provider display identity for connect buttons ("Connect with Google").
 * Product registrations are provider-level: Google covers gmail+drive,
 * Microsoft covers outlook+onedrive+excel — scopes stay per-connector.
 */
export const PLUGIN_CONNECT_PROVIDER: Readonly<
  Partial<Record<PluginConnectorId, string>>
> = Object.freeze({
  github: 'GitHub',
  gitlab: 'GitLab',
  gmail: 'Google',
  drive: 'Google',
  outlook: 'Microsoft',
  onedrive: 'Microsoft',
  excel: 'Microsoft',
  dropbox: 'Dropbox',
  linear: 'Linear',
  sentry: 'Sentry',
});

/** Official page where the product owner registers the OAuth application
 * (developer surface only — never a customer step). */
export const PLUGIN_PROVIDER_REGISTRATION: Readonly<
  Partial<Record<PluginConnectorId, string>>
> = Object.freeze({
  github: 'https://github.com/settings/developers',
  gitlab: 'https://gitlab.com/-/user_settings/applications',
  gmail: 'https://console.cloud.google.com/apis/credentials',
  drive: 'https://console.cloud.google.com/apis/credentials',
  outlook:
    'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
  onedrive:
    'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
  excel:
    'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
  dropbox: 'https://www.dropbox.com/developers/apps',
  linear: 'https://linear.app/settings/api/applications',
  sentry: 'https://sentry.io/settings/account/api/applications/',
});

export type PluginConnectState =
  | 'idle'
  | 'awaiting-user'
  | 'connected'
  | 'failed'
  | 'cancelled';

export interface PluginConnectInfo {
  readonly state: PluginConnectState;
  /** 'device' = user code shown; 'browser' = system browser + loopback. */
  readonly mode?: 'device' | 'browser';
  readonly userCode?: string;
  readonly verificationUri?: string;
  /** Browser flow: the constructed, host-validated authorize URL (re-open). */
  readonly authorizeUrl?: string;
  readonly expiresAt?: number;
  readonly error?: string;
}
