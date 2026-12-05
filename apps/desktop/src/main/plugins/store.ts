// Plugin connector store (beta.11, main process).
// - Descriptors come from shared contracts (public metadata only).
// - Client IDs (public identifiers) persist in plugin-config.json.
// - Tokens live only in the OS vault; they never enter logs, cards, or snapshots.
// - Read tools run bounded allowlisted HTTPS calls; write tools execute only
//   after an explicit per-request approval decision.

import { createHash, randomUUID } from "node:crypto";
import {
  PLUGIN_BROWSER_FLOWS,
  PLUGIN_CONNECTORS,
  PLUGIN_CONNECT_PROVIDER,
  PLUGIN_DEVICE_FLOWS,
  isPluginConnectorDeferred,
  isPluginConnectorId,
  pluginConnector,
  pluginLocalTool,
  pluginModelTool,
  type PluginConnectInfo,
  type PluginConnectorId,
  type PluginLocalTool,
  type PluginModelTool,
  type PluginToolOperation,
  type PluginToolArg,
} from "@muse-code-desktop/shared-contracts";
import { atomicJson, readJson } from "../muxboost/owned-paths.js";
import { redactSecrets } from "../muxboost/safety.js";
import type { PluginVault } from "./vault.js";
import {
  describeLocalCall,
  detectLocalTool,
  fillArgv,
  runLocalTool,
  type LocalDetection,
  type LocalRunResult,
} from "./local.js";
import { googleProductionClient } from './desktop-native-approval.js';
import type { PublisherOAuth } from "./registration.js";
import { driveTextCopyBody } from "./drive-text-copy.js";
import { refreshFailureReason, storedRefreshReason } from "./oauth-errors.js";
import { DeviceFlowManager, type GrantTokenMeta } from "./oauth.js";
import { BrowserFlowManager } from "./oauth-browser.js";
import { spawn } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, extname, resolve as resolvePath, sep } from "node:path";

export type PluginStatus =
  | "connected"
  | "verification-pending"
  | "verifying"
  | "needs-attention"
  | "web-access"
  | "setup-required"
  | "needs-app-registration"
  | "not-configured"
  | "ready"
  | "not-installed"
  | "deferred";

/**
 * beta.13.2 (F10): verification records are bound to the exact credential
 * they proved. `credStamp` is a SHA-256 fingerprint of the vault token — a
 * derived, non-reversible identifier, never the token itself. Replacing the
 * credential changes the stamp, which instantly invalidates any prior
 * Connected state and any recorded failure for the previous credential.
 */
function credentialStamp(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 32);
}

/**
 * beta.13.1 (F10): Connected requires a verified authenticated API identity —
 * never token presence alone. Each cloud connector gets ONE bounded, read-only
 * identity probe against its declared apiBaseUrl. No probe path is added to
 * model-tool surfaces; tokens never leave the vault.
 */
const IDENTITY_PROBES: Partial<
  Record<
    PluginConnectorId,
    {
      method: "GET" | "POST";
      path: string;
      body?: string;
      pick: (data: unknown) => string | null;
    }
  >
> = {
  github: {
    method: "GET", path: "/user",
    pick: (d) => pickIdentity(d, "login"),
  },
  gitlab: {
    method: "GET", path: "/user",
    pick: (d) => pickIdentity(d, "username"),
  },
  drive: {
    method: "GET", path: "/drive/v3/about?fields=user",
    pick: (d) =>
      pickIdentity((d as { user?: unknown })?.user, "displayName") ??
      pickIdentity((d as { user?: unknown })?.user, "emailAddress"),
  },
  onedrive: {
    method: "GET", path: "/v1.0/me",
    pick: (d) =>
      pickIdentity(d, "displayName") ?? pickIdentity(d, "userPrincipalName"),
  },
  dropbox: {
    method: "POST", path: "/2/users/get_current_account",
    pick: (d) =>
      pickIdentity((d as { name?: unknown })?.name, "display_name") ??
      pickIdentity(d, "email"),
  },
  linear: {
    method: "POST", path: "/graphql",
    body: '{"query":"{ viewer { displayName email } }"}',
    pick: (d) =>
      pickIdentity((d as { data?: { viewer?: unknown } })?.data?.viewer, "displayName") ??
      pickIdentity((d as { data?: { viewer?: unknown } })?.data?.viewer, "email"),
  },
  sentry: {
    // Sentry OAuth grants are org-scoped; /api/0/ returns no identity body,
    // so the card shows the connected organization slug instead.
    method: "GET", path: "/organizations/",
    pick: (d) =>
      Array.isArray(d) && d.length > 0 ? pickIdentity(d[0], "slug") : null,
  },
  excel: {
    method: "GET", path: "/v1.0/me",
    pick: (d) =>
      pickIdentity(d, "displayName") ?? pickIdentity(d, "userPrincipalName"),
  },
  outlook: {
    method: "GET", path: "/v1.0/me",
    pick: (d) =>
      pickIdentity(d, "displayName") ?? pickIdentity(d, "userPrincipalName"),
  },
  gmail: {
    method: "GET", path: "/gmail/v1/users/me/profile",
    pick: (d) => pickIdentity(d, "emailAddress"),
  },
};

function pickIdentity(data: unknown, key: string): string | null {
  const v = (data as Record<string, unknown> | null | undefined)?.[key];
  return typeof v === "string" && v.trim() !== "" && v.length <= 200
    ? v.trim()
    : null;
}

/** Re-probe at most once per minute per connector; verified identity refreshes after 6h. */
const PROBE_RETRY_MS = 60_000;
const VERIFY_STALE_MS = 6 * 60 * 60 * 1000;

/** Internal marker carrying the failure class out of the probe try/catch —
 * 'auth' = grant rejected/expired (reconnect), 'probe' = transport failure. */
class ProbeFailure extends Error {
  constructor(
    readonly kind: "auth" | "probe",
    readonly detail?: string,
  ) {
    super(kind === "auth" ? "PLUGIN_AUTH_REJECTED" : "PLUGIN_PROBE_FAILED");
  }
}

export interface PluginState {
  readonly id: PluginConnectorId;
  readonly name: string;
  readonly category: string;
  readonly kind: "cloud" | "local";
  readonly status: PluginStatus;
  readonly workspaceWeb?: true;
  readonly accountLabel?: string;
  readonly clientIdConfigured: boolean;
  /** DEV surface affordance: plugin:configure accepts a client id for this
   * connector. False for github — its client id is product-level and only
   * resolves via MUXCODE_GITHUB_CLIENT_ID (configureApp guards it). */
  readonly clientIdConfigurable?: boolean;
  /** DEV surface affordance: plugin:configure accepts a client secret —
   * only browser flows that declare clientSecretEnv. */
  readonly clientSecretConfigurable?: boolean;
  readonly hasToken: boolean;
  readonly registrationUrl: string;
  readonly setupSteps: readonly string[];
  readonly writeTools: readonly string[];
  /** Bounded local action names (local + hybrid connectors). */
  readonly localTools: readonly string[];
  /** A device or browser OAuth connect flow is declared. */
  readonly oauth: boolean;
  /** 'device' | 'browser' when an OAuth flow exists; 'none' otherwise. */
  readonly authMethod: "device" | "browser" | "none";
  /** Provider display label for "Connect with {provider}". */
  readonly provider?: string;
  /** Hybrid connectors (excel): local desktop presence, independent of
   * cloud state. Never requires OAuth. */
  readonly localDesktop?: LocalDetection;
  /** Live connect-card state (user code + verification URI while waiting). */
  readonly connect: PluginConnectInfo;
  /** Why a needs-attention card failed: 'auth' = the stored grant itself was
   * rejected (reconnect required); 'probe' = transport/identity-check failure
   * that a later retry may clear on its own. */
  readonly attention?: 'auth' | 'probe';
  /** Provider-reported reason for the failure (sanitized, e.g.
   * "invalid_client: The provided client secret is invalid."). */
  readonly attentionReason?: string;
}

/**
 * Vault credential shapes. A raw string is a manual token (PAT or a token
 * saved through the DEV surface). An `oauth` envelope carries the grant:
 * access token plus optional refresh token / expiry — refresh tokens keep
 * Connected stable across access-token rotation without re-consent.
 */
interface GrantEnvelope {
  readonly v: 1;
  readonly kind: "oauth";
  readonly client_id?: string;
  readonly access_token: string;
  readonly refresh_token?: string;
  readonly expires_at?: number;
  readonly scope?: string;
}

function decodeCredential(raw: string): { token: string; envelope: GrantEnvelope | null } {
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as GrantEnvelope | null;
      if (
        parsed !== null &&
        parsed.v === 1 &&
        parsed.kind === "oauth" &&
        typeof parsed.access_token === "string" &&
        parsed.access_token !== ""
      )
        return { token: parsed.access_token, envelope: parsed };
    } catch {
      /* not an envelope — treat as raw token */
    }
  }
  return { token: raw, envelope: null };
}

function encodeGrant(accessToken: string, meta?: GrantTokenMeta): string {
  if (meta === undefined) return accessToken;
  const envelope: GrantEnvelope = {
    v: 1,
    kind: "oauth",
    access_token: accessToken,
    ...(meta.clientId !== undefined ? { client_id: meta.clientId } : {}),
    ...(meta.refreshToken !== undefined ? { refresh_token: meta.refreshToken } : {}),
    ...(meta.expiresAt !== undefined ? { expires_at: meta.expiresAt } : {}),
    ...(meta.scope !== undefined ? { scope: meta.scope } : {}),
  };
  return JSON.stringify(envelope);
}

export interface PluginWriteCard {
  readonly approvalId: string;
  readonly connectorId: PluginConnectorId;
  readonly tool: string;
  readonly method: string;
  readonly url: string;
  readonly summary: string;
  readonly args: Record<string, string | number>;
  readonly createdAt: number;
  /** Shared operation category from the tool contract (create/edit/trash/
   * delete/execute) — approval previews and audit classify on this. */
  readonly op?: PluginToolOperation;
  /** Stage-2 card: this approval is the SECOND, explicit confirmation for an
   * irreversible tool. Present only on destructive-tool confirmations. */
  readonly confirm?: boolean;
}

export interface PluginWriteReceipt {
  readonly approvalId: string;
  readonly status: "executed" | "denied" | "expired" | "failed" | "confirm";
  readonly result?: unknown;
  /** Destructive tools: the first approval staged this second card —
   * permanent deletion cannot run from a single approval. */
  readonly confirmCard?: PluginWriteCard;
}

/** Shared write-execution receipt: every decided write across every surface
 * (Personal lane, Copilot dynamic tools, Codex Eco, plugin IPC) lands one
 * sanitized entry here — same fields, same file. No args bodies, no tokens,
 * no file content: connector/tool/op/status/code + the approval summary. */
export interface PluginWriteAuditEntry {
  readonly at: string;
  readonly approvalId: string;
  readonly connectorId: PluginConnectorId;
  readonly tool: string;
  readonly op?: PluginToolOperation;
  readonly method: string;
  readonly status: "executed" | "denied" | "failed" | "confirm-staged";
  /** Sanitized PLUGIN_* reason on failure; absent on success/denial. */
  readonly code?: string;
  readonly summary: string;
  /** Entry records a stage-2 FINAL CONFIRMATION card decision. */
  readonly confirm?: boolean;
}

interface PendingWrite extends PluginWriteCard {
  readonly toolDef?: PluginModelTool;
  readonly localDef?: PluginLocalTool;
  readonly localExe?: string;
  readonly localArgv?: readonly string[];
  readonly body?: string | Buffer;
  readonly contentType?: string;
  readonly token: string | null;
  /** Vault credential was an OAuth envelope → Authorization: Bearer. */
  readonly oauth?: boolean;
  /**
   * Authority snapshot captured when the card was staged. Rechecked at every
   * decide() stage — a credential rotation, OAuth refresh, account swap,
   * grant/scope change or revocation between staging and execution
   * invalidates the pending action (fail-closed, zero API calls).
   */
  readonly authority?: { readonly revision: number; readonly stamp: string | null; readonly scope: string };
  readonly timer: ReturnType<typeof setTimeout>;
}

const WRITE_TTL_MS = 10 * 60 * 1000;
const OUTPUT_LIMIT_BYTES = 100_000;

async function boundedResponseBytes(response: Response, limit: number): Promise<{ buffer: Buffer; truncated: boolean }> {
  if (!response.body) return { buffer: Buffer.alloc(0), truncated: false };
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) return { buffer: Buffer.concat(chunks, bytes), truncated: false };
      const remaining = limit - bytes;
      if (next.value.byteLength > remaining) {
        chunks.push(next.value.subarray(0, remaining)); bytes += remaining;
        await reader.cancel().catch(() => {});
        return { buffer: Buffer.concat(chunks, bytes), truncated: true };
      }
      chunks.push(next.value); bytes += next.value.byteLength;
    }
  } finally { reader.releaseLock(); }
}

async function boundedResponseText(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > OUTPUT_LIMIT_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error("PLUGIN_OUTPUT_LIMIT");
      }
      chunks.push(next.value);
    }
    return Buffer.concat(chunks, bytes).toString("utf8");
  } finally {
    reader.releaseLock();
  }
}

function text(value: unknown, max: number, what: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))
    throw new Error(what);
  return value;
}

/** Validate tool args; optional integers default to their max, optional strings to "". */
function validateArgs(tool: { readonly args: readonly PluginToolArg[] }, raw: unknown): Record<string, string | number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("PLUGIN_ARGS_DENIED");
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some((k) => !tool.args.some((a) => a.name === k)))
    throw new Error("PLUGIN_UNKNOWN_ARG");
  const out: Record<string, string | number> = {};
  for (const spec of tool.args) {
    const v = input[spec.name];
    if (v === undefined) {
      if (spec.required) throw new Error("PLUGIN_ARG_REQUIRED:" + spec.name);
      out[spec.name] = spec.kind === "integer" ? (spec.max ?? 50) : "";
      continue;
    }
    out[spec.name] = validateArg(spec, v);
  }
  return out;
}

function validateArg(spec: PluginToolArg, v: unknown): string | number {
  if (spec.kind === "integer") {
    if (!Number.isInteger(v) || Number(v) < (spec.min ?? 1) || Number(v) > (spec.max ?? 50))
      throw new Error("PLUGIN_ARG_RANGE:" + spec.name);
    return Number(v);
  }
  if (spec.kind === "enum") {
    if (typeof v !== "string" || !(spec.options ?? []).includes(v))
      throw new Error("PLUGIN_ARG_ENUM:" + spec.name);
    return v;
  }
  if (v === "" && !spec.required && !spec.pattern) return "";
  const s = text(v, spec.maxLength ?? 512, "PLUGIN_ARG_TEXT:" + spec.name);
  if (spec.pattern && !new RegExp("^(?:" + spec.pattern + ")$").test(s))
    throw new Error("PLUGIN_ARG_PATTERN:" + spec.name);
  return s;
}

/** {arg} → encoded value; {arg?clause} → clause with "$" replaced by the
 * encoded value, or "" when the arg is absent/empty. Declared-only clauses
 * keep optional query/JSON fragments out of model reach. */
const ARG_SLOT_RE = /\{([A-Za-z0-9_]+)(?:\?([^{}]*))?\}/g;

function fillPath(template: string, args: Record<string, string | number>): string {
  return template.replace(ARG_SLOT_RE, (_m, name: string, clause?: string) => {
    const v = args[name];
    if (v === undefined || v === "") {
      // Only optional slots may be empty; drop the pair (e.g. per_page=).
      return "";
    }
    const encoded = encodeURIComponent(String(v));
    return clause !== undefined ? clause.split("$").join(encoded) : encoded;
  });
}

function fillBody(tool: PluginModelTool, args: Record<string, string | number>): string {
  const specByName = new Map(tool.args.map((a) => [a.name, a]));
  const encodedValue = (spec: PluginToolArg | undefined, v: string | number | undefined): string => {
    if (spec?.encode === "json") {
      // Embed parsed JSON verbatim (e.g. Excel [[1,2],[3,4]] matrices).
      // Re-serialize so a non-JSON string can never break the envelope.
      try {
        return JSON.stringify(JSON.parse(String(v ?? "")));
      } catch {
        throw new Error("PLUGIN_ARG_JSON:" + spec.name);
      }
    }
    if (spec?.encode === "base64url") {
      return Buffer.from(String(v ?? ""), "utf8").toString("base64url");
    }
    if (typeof v === "number") return String(v);
    // Embed inside a JSON string context: escape without outer quotes.
    return JSON.stringify(String(v ?? "")).slice(1, -1);
  };
  const filled = tool.body!.replace(ARG_SLOT_RE, (_m, name: string, clause?: string) => {
    const spec = specByName.get(name);
    const v = args[name];
    if (clause !== undefined && (v === undefined || v === "")) return "";
    const enc = encodedValue(spec, v);
    return clause !== undefined ? clause.split("$").join(enc) : enc;
  });
  JSON.parse(filled);
  return filled;
}

/** Local file the operator chose for an upload tool: must resolve to a
 * regular file under the size cap and never inside the connector vault root
 * (credentials/grants can never become request bodies). */
const LOCAL_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
const UPLOAD_CONTENT_TYPES: Record<string, string> = {
  '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json',
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip', '.html': 'text/html', '.xml': 'application/xml',
};

async function readLocalFileBounded(rawPath: string, protectedRoot: string): Promise<Buffer> {
  const resolved = resolvePath(rawPath);
  const real = await realpath(resolved).catch(() => {
    throw new Error("PLUGIN_LOCAL_FILE_MISSING");
  });
  const info = await stat(real).catch(() => {
    throw new Error("PLUGIN_LOCAL_FILE_MISSING");
  });
  if (!info.isFile()) throw new Error("PLUGIN_LOCAL_FILE_DENIED");
  if (info.size > LOCAL_UPLOAD_MAX_BYTES) throw new Error("PLUGIN_LOCAL_FILE_TOO_LARGE");
  const rootReal = await realpath(protectedRoot).catch(() => protectedRoot);
  const inside = real.toLowerCase() === rootReal.toLowerCase() ||
    real.toLowerCase().startsWith(rootReal.toLowerCase() + sep);
  if (inside) throw new Error("PLUGIN_LOCAL_FILE_DENIED");
  return readFile(real);
}

/** Resolve the request body + content type for a write tool:
 * localFileArg → bounded operator file bytes (multipart when a JSON metadata
 * template is declared); bodyFromArg → the string arg verbatim; otherwise the
 * fixed JSON template. */
async function resolveToolBody(
  tool: PluginModelTool,
  args: Record<string, string | number>,
  protectedRoot: string,
): Promise<{ body?: string | Buffer; contentType?: string }> {
  if (tool.localFileArg !== undefined) {
    const raw = String(args[tool.localFileArg] ?? "");
    if (raw === "") throw new Error("PLUGIN_ARG_REQUIRED:" + tool.localFileArg);
    const bytes = await readLocalFileBounded(raw, protectedRoot);
    const fileType = UPLOAD_CONTENT_TYPES[extname(basename(raw)).toLowerCase()] ?? "application/octet-stream";
    if (tool.body !== undefined) {
      const boundary = "muxcode-" + randomUUID().replace(/-/g, "");
      const meta = fillBody(tool, args);
      return {
        body: Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`, "utf8"),
          Buffer.from(`--${boundary}\r\nContent-Type: ${fileType}\r\nContent-Transfer-Encoding: binary\r\n\r\n`, "utf8"),
          bytes,
          Buffer.from(`\r\n--${boundary}--`, "utf8"),
        ]),
        contentType: `multipart/related; boundary=${boundary}`,
      };
    }
    return { body: bytes, contentType: fileType };
  }
  if (tool.bodyFromArg !== undefined) {
    const raw = args[tool.bodyFromArg];
    const body = typeof raw === "number" ? String(raw) : String(raw ?? "");
    const contentType = tool.contentTypeArg !== undefined
      ? String(args[tool.contentTypeArg] ?? "")
      : tool.bodyContentType;
    return { body, ...(contentType !== undefined && contentType !== "" ? { contentType } : {}) };
  }
  return tool.body !== undefined ? { body: fillBody(tool, args) } : {};
}

function redactPluginText(value: string, token: string | null): string {
  return redactSecrets(token ? value.split(token).join("[redacted]") : value);
}

function redactJson(value: unknown, token: string | null, depth = 0, mime = false): unknown {
  if (depth > (mime ? 24 : 6)) return "[truncated]";
  if (typeof value === "string") return redactPluginText(value, token).slice(0, mime ? OUTPUT_LIMIT_BYTES : 2000);
  if (Array.isArray(value)) return value.map((v) => redactJson(v, token, depth + 1, mime));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [
      redactPluginText(k, token),
      /^(?:access[_-]?token|refresh[_-]?token|token|secret|client[_-]?secret|api[_-]?key|private[_-]?key|private[_-]?token|password|authorization|cookie|set-cookie)$/i.test(k)
        ? "[redacted]" : redactJson(v, token, depth + 1, mime),
    ]));
  return value;
}

/** Clamp the actual service envelope, not only top-level REST arrays. */
function boundedResult(connectorId: PluginConnectorId, tool: PluginModelTool, data: unknown): { data: unknown; truncated: boolean } {
  if (Array.isArray(data)) return { data: data.slice(0, tool.maxResults), truncated: data.length > tool.maxResults };
  const paths: Partial<Record<PluginConnectorId, readonly string[]>> = {
    drive: ["files"], onedrive: ["value"], dropbox: ["entries"], linear: ["data", "issues", "nodes"],
    excel: ["value"], outlook: ["value"], gmail: ["messages"],
  };
  const slots = paths[connectorId];
  if (!tool.readOnly || !slots) return { data, truncated: false };
  let parent: any = data;
  for (const key of slots.slice(0, -1)) parent = parent?.[key];
  const key = slots[slots.length - 1];
  const list = parent?.[key];
  if (Array.isArray(list) && list.length > tool.maxResults) {
    parent[key] = list.slice(0, tool.maxResults);
    return { data, truncated: true };
  }
  return { data, truncated: false };
}

export class PluginStore {
  private pending = new Map<string, PendingWrite>();
  private credentialRevision = new Map<PluginConnectorId, number>();
  private changingCredentials = new Set<PluginConnectorId>();
  // Serialize only vault/config commits, never network waits. Revocation can
  // invalidate an in-flight refresh immediately, then remove its write last.
  private credentialWrites = new Map<PluginConnectorId, Promise<unknown>>();
  private async commitCredential<T>(id: PluginConnectorId, work: () => Promise<T>): Promise<T> {
    const next = (this.credentialWrites.get(id) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.credentialWrites.set(id, next);
    try { return await next; }
    finally { if (this.credentialWrites.get(id) === next) this.credentialWrites.delete(id); }
  }
  private credentialCurrent(id: PluginConnectorId, revision: number): boolean {
    return !this.changingCredentials.has(id) && revision === (this.credentialRevision.get(id) ?? 0);
  }
  private detectionCache = new Map<PluginConnectorId, LocalDetection>();
  private refreshing = new Set<PluginConnectorId>();
  private activeVault: PluginVault;
  /** 'os' = encrypted at rest via safeStorage; 'session' = memory only. */
  vaultKind: "os" | "session" = "session";
  /**
   * DEV-mode flag: when true, card UIs may show the developer provider-setup
   * surface (client id / manual token fields). Customers never see it.
   * Derived only from MAIN's packaging state; environment overrides cannot
   * enable these controls in a packaged customer build.
   */
  readonly devMode: boolean;
  private readonly env: NodeJS.ProcessEnv;
  private readonly publisherClients: PublisherOAuth | null;
  private readonly desktopParameter: string | null;
  private readonly workspaceWebOnly: boolean;
  private readonly flows: DeviceFlowManager;
  private readonly browserFlows: BrowserFlowManager;
  private openBrowserFn?: (url: string) => void | Promise<void>;
  constructor(
    readonly root: string,
    vault: PluginVault,
    readonly emit: (event: { type: "plugin-changed" }) => void = () => {},
    readonly fetchImpl: typeof fetch = fetch,
    vaultKind: "os" | "session" = "session",
    /** Injectable for tests: real detection probes PATH + version. */
    private readonly detectImpl: typeof detectLocalTool = detectLocalTool,
    private readonly spawnImpl: typeof spawn = spawn,
    /** Opens an allowlisted verification URI in the system browser. */
    openBrowser?: (url: string) => void | Promise<void>,
    /** Test hook: env source for provider client ids/secrets. */
    env: NodeJS.ProcessEnv = process.env,
    /** MAIN-owned deployment state. Omission fails closed for developer IPC. */
    host?: { isPackaged: boolean; publisherClients?: PublisherOAuth; desktopParameter?: string | null; googleWorkspaceAccess?: unknown },
  ) {
    // MAIN owns disk migration. Secondary processes with no deployment context
    // retain read-time filtering and their isolated memory vault.
    this.errorMigration = host ? this.redactLegacyFailureReasons().catch(() => undefined) : Promise.resolve();
    this.configTail = this.errorMigration;
    this.devMode = host?.isPackaged === false;
    // Only an explicitly separate reviewer package can initiate restricted Google consent.
    this.workspaceWebOnly = !this.devMode && host?.googleWorkspaceAccess !== "reviewer-consent";
    this.publisherClients = this.devMode ? null : host?.publisherClients ?? {};
    this.desktopParameter = host?.isPackaged === true ? host.desktopParameter ?? null : null;
    this.env = this.devMode ? env : {};
    this.activeVault = vault;
    this.vaultKind = vaultKind;
    this.openBrowserFn = openBrowser;
    const clientIdOf = (id: PluginConnectorId) => this.clientIdFor(id);
    const onToken = async (
      id: PluginConnectorId,
      token: string,
      meta?: GrantTokenMeta,
    ) => {
      await this.storeGrant(id, token, meta);
    };
    this.flows = new DeviceFlowManager({
      fetchImpl,
      openBrowser,
      clientIdOf,
      onToken,
      emit: () => this.emit({ type: "plugin-changed" }),
      env: this.env,
    });
    this.browserFlows = new BrowserFlowManager({
      fetchImpl,
      openBrowser,
      clientIdOf,
      clientSecretOf: (id) => this.configuredSecret(id),
      onToken,
      emit: () => this.emit({ type: "plugin-changed" }),
      env: this.env,
    });
  }

  /** DEV-configured OAuth client secret — stored in the same DPAPI-encrypted
   * vault as tokens (key `<id>secret`), never in plugin-config.json or logs.
   * Desktop OAuth clients are issued a secret too and some providers demand
   * it at token exchange even alongside PKCE. */
  private async configuredSecret(id: PluginConnectorId): Promise<string | null> {
    if (this.publisherClients !== null) {
      // The fixed Google token endpoint is the only approved recipient. Other connectors
      // and secondary processes have no access to the packaged desktop parameter.
      if ((id !== "gmail" && id !== "drive") ||
          this.publisherClients.googleDesktopClientId !== googleProductionClient ||
          PLUGIN_BROWSER_FLOWS[id]?.tokenUrl !== "https://oauth2.googleapis.com/token") return null;
      return this.desktopParameter;
    }
    const spec = PLUGIN_BROWSER_FLOWS[id];
    if (spec === undefined || spec.clientSecretEnv === undefined) return null;
    const own = await this.vault.retrieve(id + "secret").catch(() => null);
    if (own !== null) return own;
    // The secret belongs to the OAuth CLIENT, not the connector — sibling
    // connectors resolving the SAME client id (one Google desktop app for
    // gmail+drive, one Microsoft app for outlook/onedrive/excel) share it.
    // Reuse the sibling's vault key instead of duplicating ciphertext.
    const config = await this.readConfig();
    const resolvedId = (
      cid: PluginConnectorId,
      s: (typeof PLUGIN_BROWSER_FLOWS)[PluginConnectorId],
    ): string | null => {
      if (s === undefined) return null;
      for (const envName of s.clientIdEnvs) {
        const v = this.env[envName];
        if (typeof v === "string" && v.trim() !== "") return v.trim();
      }
      const configured = config.clientIds[cid]?.clientId;
      return typeof configured === "string" && configured.trim() !== ""
        ? configured.trim()
        : null;
    };
    const mine = resolvedId(id, spec);
    if (mine === null) return null;
    for (const [sib, sibSpec] of Object.entries(PLUGIN_BROWSER_FLOWS)) {
      if (sib === id || sibSpec === undefined) continue;
      if (resolvedId(sib as PluginConnectorId, sibSpec) !== mine) continue;
      const shared = await this.vault
        .retrieve(sib + "secret")
        .catch(() => null);
      if (shared !== null) return shared;
    }
    return null;
  }
  /** Swap in the OS vault once safeStorage loads; drops nothing pending. */
  upgradeVault(vault: PluginVault, kind: "os" | "session"): void {
    this.activeVault = vault;
    this.vaultKind = kind;
    this.emit({ type: "plugin-changed" });
  }
  private get vault(): PluginVault {
    return this.activeVault;
  }

  // Run once before any config writer. Preserve all unrelated records, including
  // fields written by other versions; readConfig also filters a read-only profile.
  private readonly errorMigration: Promise<void>;

  private async redactLegacyFailureReasons(): Promise<void> {
    const config = await readJson(this.root, "plugin-config.json") as { probeFailedAt?: unknown } | null;
    const failures = config?.probeFailedAt;
    if (!failures || typeof failures !== "object") return;
    let changed = false;
    for (const entry of Object.values(failures)) {
      if (!entry || typeof entry !== "object" || typeof entry.reason !== "string") continue;
      const reason = storedRefreshReason(entry.reason);
      if (reason !== entry.reason) {
        entry.reason = reason;
        changed = true;
      }
    }
    if (changed) await atomicJson(this.root, "plugin-config.json", config);
  }

  private async readConfig(): Promise<{
    clientIds: Record<string, { clientId: string; savedAt: string }>;
    verified: Record<string, { account: string; verifiedAt: string; credStamp?: string }>;
    probeFailedAt: Record<
      string,
      { at: string; credStamp?: string; kind?: "auth" | "probe"; reason?: string }
    >;
  }> {
    await this.errorMigration;
    const empty = { clientIds: {}, verified: {}, probeFailedAt: {} };
    try {
      const raw = (await readJson(this.root, "plugin-config.json")) as {
        clientIds?: Record<string, { clientId: string; savedAt: string }>;
        verified?: Record<
          string,
          { account?: unknown; verifiedAt?: unknown; credStamp?: unknown }
        >;
        probeFailedAt?: Record<string, unknown>;
      };
      if (!raw || typeof raw !== "object") return empty;
      const verified: Record<
        string,
        { account: string; verifiedAt: string; credStamp?: string }
      > = {};
      if (raw.verified && typeof raw.verified === "object")
        for (const [id, v] of Object.entries(raw.verified))
          if (typeof v?.account === "string" && typeof v?.verifiedAt === "string")
            verified[id] = {
              account: v.account.slice(0, 200),
              verifiedAt: v.verifiedAt,
              // Legacy records (pre-credStamp) carry no stamp: they never
              // match a live credential, so they degrade to a fresh probe
              // rather than a stale Connected.
              ...(typeof v.credStamp === "string" ? { credStamp: v.credStamp } : {}),
            };
      const probeFailedAt: Record<
        string,
        { at: string; credStamp?: string; kind?: "auth" | "probe"; reason?: string }
      > = {};
      if (raw.probeFailedAt && typeof raw.probeFailedAt === "object")
        for (const [id, v] of Object.entries(raw.probeFailedAt)) {
          if (typeof v === "string") probeFailedAt[id] = { at: v };
          else if (
            v !== null &&
            typeof v === "object" &&
            typeof (v as { at?: unknown }).at === "string"
          ) {
            const rec = v as {
              at: string;
              credStamp?: unknown;
              kind?: unknown;
              reason?: unknown;
            };
            probeFailedAt[id] = {
              at: rec.at,
              ...(typeof rec.credStamp === "string" ? { credStamp: rec.credStamp } : {}),
              ...(rec.kind === "auth" || rec.kind === "probe"
                ? { kind: rec.kind }
                : {}),
              ...(typeof rec.reason === "string"
                ? { reason: storedRefreshReason(rec.reason) }
                : {}),
            };
          }
        }
      return {
        clientIds:
          raw.clientIds && typeof raw.clientIds === "object" ? raw.clientIds : {},
        verified,
        probeFailedAt,
      };
    } catch {
      return empty;
    }
  }

  /** Detection is cached per process; localDetection(id, true) re-probes.
   * Hybrid cloud connectors (excel) also resolve their local side. */
  private detect(d: (typeof PLUGIN_CONNECTORS)[number]): LocalDetection {
    if (d.local === undefined) return { installed: false };
    const cached = this.detectionCache.get(d.id);
    if (cached !== undefined) return cached;
    const found = this.detectImpl(d.local);
    this.detectionCache.set(d.id, found);
    return found;
  }

  /** In-flight/lazy identity probes (F10). Never blocks list() or startup. */
  private readonly probing = new Set<PluginConnectorId>();
  private readonly lastProbeAt = new Map<PluginConnectorId, number>();
  /** Serialized config writes so probe results never clobber each other. */
  private configTail: Promise<void> = Promise.resolve();

  private probeSoon(connectorId: PluginConnectorId, force = false): void {
    // A vault write can become visible before its config commit finishes. The
    // credential writer schedules a probe once both are committed.
    if (this.probing.has(connectorId) || this.changingCredentials.has(connectorId)) return;
    const last = this.lastProbeAt.get(connectorId);
    if (!force && last !== undefined && Date.now() - last < PROBE_RETRY_MS)
      return;
    this.lastProbeAt.set(connectorId, Date.now());
    void this.probeIdentity(connectorId);
  }

  /**
   * One bounded authenticated identity probe against the connector's own
   * apiBaseUrl. Success records {account, verifiedAt, credStamp}; failure
   * records a credStamp-bound probeFailedAt so the card reports Needs
   * attention instead of silently staying Connected. The probed credential
   * generation (credentialRevision) is captured up front; both writes are
   * committed only if the same credential is still in the vault, so a probe
   * started against a replaced credential can never stamp the new one —
   * and a generation change triggers an immediate re-probe. Tokens never
   * appear in logs or the persisted record.
   */
  private async probeIdentity(connectorId: PluginConnectorId): Promise<void> {
    if (isPluginConnectorDeferred(connectorId)) return;
    const spec = IDENTITY_PROBES[connectorId];
    if (spec === undefined) return;
    this.probing.add(connectorId);
    this.emit({ type: "plugin-changed" });
    const generation = this.credentialRevision.get(connectorId) ?? 0;
    let probedToken: string | null = null;
    let outcome:
      | { ok: true; account: string }
      | { ok: false; kind: "auth" | "probe"; detail?: string }
      | null = null;
    try {
      try {
        // Resolve via accessToken() so an expired OAuth envelope refreshes
        // before the probe runs; probedToken tracks the CURRENT vault value
        // (post-refresh) so the generation check still guards correctly.
        const diag: { reason?: "auth" | "probe"; detail?: string } = {};
        const token = await this.accessToken(connectorId, diag);
        const raw = await this.vault.retrieve(connectorId).catch(() => null);
        if (raw === null) return;
        probedToken = raw;
        if (token === null)
          throw new ProbeFailure(diag.reason ?? "auth", diag.detail);
        const { envelope } = decodeCredential(raw);
        const d = pluginConnector(connectorId);
        const url = d.apiBaseUrl.replace(/\/$/, "") + spec.path;
        const parsed = new URL(url);
        if (
          parsed.protocol !== "https:" ||
          parsed.origin !== new URL(d.apiBaseUrl).origin ||
          parsed.username ||
          parsed.password
        )
          throw new Error("PLUGIN_ORIGIN_DENIED");
        const headers: Record<string, string> = { Accept: "application/json" };
        if (envelope !== null || (connectorId !== "gitlab" && connectorId !== "linear"))
          headers.Authorization = "Bearer " + token;
        else if (connectorId === "gitlab") headers["PRIVATE-TOKEN"] = token;
        else headers.Authorization = token; // linear personal API key

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        let response: Response;
        try {
          if (!this.credentialCurrent(connectorId, generation)) throw new ProbeFailure('probe');
          response = await this.fetchImpl(url, {
            method: spec.method,
            headers: spec.body !== undefined ? { ...headers, "Content-Type": "application/json" } : headers,
            body: spec.method === "POST" ? (spec.body ?? "null") : null,
            redirect: "manual",
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }
        if (!response.ok) throw new ProbeFailure("probe");
        const account = spec.pick(await response.json().catch(() => null));
        if (account === null) throw new ProbeFailure("probe");
        outcome = { ok: true, account };
      } catch (e) {
        outcome = {
          ok: false,
          kind: e instanceof ProbeFailure ? e.kind : "probe",
          ...(e instanceof ProbeFailure && e.detail !== undefined
            ? { detail: e.detail }
            : {}),
        };
      }
    // beta.13.14 (ER-04): the commit is OUTSIDE the probe try/catch. A
    // persistence-layer failure must never be misreported as a probe outcome
    // — a failed verified-write would otherwise stamp a false probeFailedAt
    // (verified credential shown as Needs attention), and a failed
    // failure-write would strand the card in verification-pending. On a
    // commit error nothing is recorded and the retry throttle is cleared so
    // the next lazy probe can retry the same outcome instead of parking.
    if (outcome !== null && probedToken !== null) {
      const result = outcome;
      const token = probedToken;
      try {
        await this.withConfig(async (config) => {
          const currentRaw = await this.vault.retrieve(connectorId).catch(() => null);
          if (
            !this.credentialCurrent(connectorId, generation) || currentRaw !== token
          )
            return;
          if (result.ok) {
            config.verified[connectorId] = {
              account: result.account,
              verifiedAt: new Date().toISOString(),
              credStamp: credentialStamp(token),
            };
            delete config.probeFailedAt[connectorId];
          } else {
            config.probeFailedAt[connectorId] = {
              at: new Date().toISOString(),
              credStamp: credentialStamp(token),
              kind: result.kind,
              ...(result.detail !== undefined
                ? { reason: result.detail }
                : {}),
            };
          }
        });
      } catch {
        this.lastProbeAt.delete(connectorId);
      }
    }
    } finally {
      this.probing.delete(connectorId);
      this.emit({ type: "plugin-changed" });
      // Credential replaced while this probe was in flight: the new
      // credential is unverified — probe it immediately rather than leaving
      // the card in a limbo state until the next list()/retry window.
      if ((this.credentialRevision.get(connectorId) ?? 0) !== generation)
        this.probeSoon(connectorId, true);
    }
  }

  private async withConfig(
    update: (config: {
      clientIds: Record<string, { clientId: string; savedAt: string }>;
      verified: Record<string, { account: string; verifiedAt: string; credStamp?: string }>;
      probeFailedAt: Record<
        string,
        { at: string; credStamp?: string; kind?: "auth" | "probe" }
      >;
    }) => void | Promise<void>,
  ): Promise<void> {
    const work = this.configTail.then(async () => {
      const config = await this.readConfig();
      await update(config);
      await atomicJson(this.root, "plugin-config.json", config);
    });
    this.configTail = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  /** Serialized audit appends — a failed audit write never blocks a decided
   * write, but every decide() records its outcome here. */
  private auditTail: Promise<void> = Promise.resolve();

  private recordAudit(entry: PluginWriteAuditEntry): Promise<void> {
    const work = this.auditTail.then(async () => {
      const existing = (await readJson(this.root, "plugin-write-audit.json").catch(() => null)) as
        { entries?: PluginWriteAuditEntry[] } | null;
      const entries = [...(existing?.entries ?? []), entry].slice(-200);
      await atomicJson(this.root, "plugin-write-audit.json", { v: 1, entries });
    });
    this.auditTail = work.then(
      () => undefined,
      () => undefined,
    );
    return work.catch(() => undefined);
  }

  /** Bounded shared write-execution receipt ring (newest last, max 200). */
  async writeAudit(): Promise<readonly PluginWriteAuditEntry[]> {
    const existing = (await readJson(this.root, "plugin-write-audit.json").catch(() => null)) as
      { entries?: PluginWriteAuditEntry[] } | null;
    return existing?.entries ?? [];
  }

  /** Re-probe one local/hybrid connector (user-driven re-check). */
  async localDetection(connectorId: unknown, refresh = false): Promise<LocalDetection> {
    if (!isPluginConnectorId(connectorId)) throw new Error("PLUGIN_UNKNOWN_CONNECTOR");
    const d = pluginConnector(connectorId);
    if (d.local === undefined) throw new Error("PLUGIN_NOT_LOCAL");
    if (refresh) this.detectionCache.delete(connectorId);
    const found = this.detect(d);
    this.emit({ type: "plugin-changed" });
    return found;
  }

  /** Installed apps always use the reviewed publisher identity for login
   * and renewal, regardless of developer variables or old profile settings. */
  private async clientIdFor(id: PluginConnectorId): Promise<string | null> {
    if (this.publisherClients !== null) {
      if (id === "github") return this.publisherClients.githubClientId ?? null;
      if (id === "drive" || id === "gmail") return this.publisherClients.googleDesktopClientId ?? null;
      return null;
    }
    const envs = PLUGIN_BROWSER_FLOWS[id]?.clientIdEnvs ?? PLUGIN_DEVICE_FLOWS[id]?.clientIdEnvs ?? [];
    const configured = envs.map(name => this.env[name]?.trim()).find(Boolean)
      ?? (await this.readConfig()).clientIds[id]?.clientId;
    return typeof configured === "string" && configured.trim() ? configured.trim() : null;
  }

  private offersWorkspaceWeb(id: PluginConnectorId): boolean {
    return this.workspaceWebOnly && (id === "gmail" || id === "drive");
  }

  async list(): Promise<PluginState[]> {
    const config = await this.readConfig();
    return Promise.all(
      PLUGIN_CONNECTORS.map(async (d) => {
        if (d.kind === "local") {
          const det = this.detect(d);
          return {
            id: d.id,
            name: d.name,
            category: d.category,
            kind: "local" as const,
            status: (det.installed ? "ready" : "not-installed") as PluginStatus,
            accountLabel: det.version,
            clientIdConfigured: false,
            clientIdConfigurable: false,
            clientSecretConfigurable: false,
            hasToken: false,
            registrationUrl: d.registrationUrl,
            setupSteps: d.setupSteps,
            writeTools: (d.localTools ?? []).filter((t) => !t.readOnly).map((t) => t.name),
            localTools: (d.localTools ?? []).map((t) => t.name),
            oauth: false,
            authMethod: "none" as const,
            connect: { state: "idle" as const },
          };
        }
        const token = await this.vault.retrieve(d.id).catch(() => null);
        const hasToken = token !== null;
        // Every connector — GitHub Workspace included — reports Connected
        // only when its own plugin credential exists in the OS vault AND an
        // authenticated identity probe verified THAT credential (F10). The
        // verification record carries the credential's fingerprint, so a
        // replaced token can never inherit the old credential's Connected
        // state or its recorded failure. Provider sign-in state (e.g.
        // GitHub Copilot) is never reused.
        const stamp = token !== null ? credentialStamp(token) : null;
        const workspaceWeb = this.offersWorkspaceWeb(d.id);
        const expiresAt = workspaceWeb && token !== null ? decodeCredential(token).envelope?.expires_at : undefined;
        const verified = config.verified[d.id];
        const verifiedCurrent =
          (expiresAt === undefined || expiresAt > Date.now()) &&
          verified !== undefined &&
          stamp !== null &&
          verified.credStamp === stamp;
        const failed = config.probeFailedAt[d.id];
        const failedCurrent =
          failed !== undefined && stamp !== null && failed.credStamp === stamp;
        const configured = (await this.clientIdFor(d.id)) !== null;
        let status: PluginStatus;
        let accountLabel: string | undefined;
        let attention: "auth" | "probe" | undefined;
        let attentionReason: string | undefined;
        if (isPluginConnectorDeferred(d.id)) {
          // Product freeze: the card reports "deferred" (Coming Soon) and
          // no identity probe is scheduled — stored grants are preserved
          // but the connector surface is inactive.
          status = "deferred";
          accountLabel = verifiedCurrent ? verified.account : undefined;
        } else if (!hasToken) {
          // setup-required = the product registration is resolvable and the
          // user just needs to Connect; needs-app-registration = no product
          // OAuth registration in this build (developer/build condition —
          // never a customer setup step).
          status = workspaceWeb ? "web-access" : configured ? "setup-required" : "needs-app-registration";
        } else {
          if (this.probing.has(d.id)) {
            status = "verifying";
            accountLabel = verifiedCurrent ? verified.account : undefined;
          } else if (failedCurrent) {
            status = "needs-attention";
            accountLabel = verifiedCurrent ? verified.account : undefined;
            // Records written before failure-kinds existed carry no kind —
            // a persistent failure is conservatively treated as auth (a
            // transient one self-corrects on the next probe anyway).
            attention = failed.kind ?? "auth";
            attentionReason = failed.reason;
          } else if (verifiedCurrent) {
            status = "connected";
            accountLabel = verified.account;
          } else status = "verification-pending";
          // Lazy, bounded verification: token present but unverified, a stale
          // success (>6h), or a recorded failure all schedule ONE probe —
          // list() itself never awaits network I/O.
          const stale =
            verifiedCurrent &&
            Date.now() - Date.parse(verified.verifiedAt) > VERIFY_STALE_MS;
          if (
            !this.probing.has(d.id) &&
            (!verifiedCurrent || failedCurrent || stale)
          )
            this.probeSoon(d.id);
        }
        const browser = PLUGIN_BROWSER_FLOWS[d.id] !== undefined;
        const device = PLUGIN_DEVICE_FLOWS[d.id] !== undefined;
        return {
          id: d.id,
          name: d.name,
          category: d.category,
          kind: "cloud" as const,
          status,
          accountLabel,
          clientIdConfigured: configured,
          ...(workspaceWeb ? { workspaceWeb: true as const } : {}),
          // Mirrors configureApp's own guards so the DEV surface never
          // offers a Save that must fail: github resolves its client id
          // only via the product env (MUXCODE_GITHUB_CLIENT_ID), and a
          // client secret is accepted only where a clientSecretEnv exists.
          clientIdConfigurable: d.id !== "github",
          clientSecretConfigurable: PLUGIN_BROWSER_FLOWS[d.id]?.clientSecretEnv !== undefined,
          hasToken,
          registrationUrl: d.registrationUrl,
          setupSteps: d.setupSteps,
          writeTools: d.modelTools.filter((t) => !t.readOnly).map((t) => t.name),
          localTools: (d.localTools ?? []).map((t) => t.name),
          oauth: device || browser,
          authMethod: browser ? ("browser" as const) : device ? ("device" as const) : ("none" as const),
          ...(attention !== undefined ? { attention } : {}),
          ...(attentionReason !== undefined
            ? { attentionReason }
            : {}),
          ...(PLUGIN_CONNECT_PROVIDER[d.id] !== undefined
            ? { provider: PLUGIN_CONNECT_PROVIDER[d.id] }
            : {}),
          // Hybrid: the card carries local desktop presence next to the
          // cloud state (excel). Never requires OAuth.
          ...(d.local !== undefined ? { localDesktop: this.detect(d) } : {}),
          connect: browser ? this.browserFlows.info(d.id) : this.flows.info(d.id),
        };
      }),
    );
  }

  pendingApprovals(): PluginWriteCard[] {
    return [...this.pending.values()].map(
      ({ toolDef: _t, localDef: _l, localExe: _x, localArgv: _a, body: _b, contentType: _ct, token: _k, oauth: _o, timer: _r, ...card }) => card,
    );
  }

  /**
   * Official provider connect: authorization-code+PKCE loopback
   * (PLUGIN_BROWSER_FLOWS) or device-authorization (PLUGIN_DEVICE_FLOWS).
   * A packaged app uses the publisher client for its selected service. The acquired
   * grant lands through storeGrant, so Connected still requires the
   * verified identity probe — never token presence alone.
   */
  async connectStart(connectorId: unknown): Promise<PluginConnectInfo> {
    if (!isPluginConnectorId(connectorId)) throw new Error("PLUGIN_UNKNOWN_CONNECTOR");
    if (pluginConnector(connectorId).kind === "local") throw new Error("PLUGIN_LOCAL_CONNECTOR");
    if (isPluginConnectorDeferred(connectorId)) throw new Error("PLUGIN_DEFERRED");
    if (this.offersWorkspaceWeb(connectorId)) throw new Error("PLUGIN_WORKSPACE_WEB_ONLY");
    if (PLUGIN_BROWSER_FLOWS[connectorId] !== undefined)
      return this.browserFlows.start(connectorId);
    if (PLUGIN_DEVICE_FLOWS[connectorId] !== undefined)
      return this.flows.start(connectorId);
    throw new Error("PLUGIN_NO_CONNECT_FLOW");
  }

  async connectCancel(connectorId: unknown): Promise<void> {
    if (!isPluginConnectorId(connectorId)) throw new Error("PLUGIN_UNKNOWN_CONNECTOR");
    if (pluginConnector(connectorId).kind === "local") throw new Error("PLUGIN_LOCAL_CONNECTOR");
    await this.browserFlows.cancel(connectorId);
    await this.flows.cancel(connectorId);
  }

  /**
   * Re-open the in-flight connect page (device verification URI or browser
   * authorize URL) in the system browser. Host-side: the URI was already
   * host-validated by the owning flow manager — never caller-supplied.
   */
  async connectOpen(connectorId: unknown): Promise<void> {
    if (!isPluginConnectorId(connectorId)) throw new Error("PLUGIN_UNKNOWN_CONNECTOR");
    if (pluginConnector(connectorId).kind === "local") throw new Error("PLUGIN_LOCAL_CONNECTOR");
    if (this.offersWorkspaceWeb(connectorId)) throw new Error("PLUGIN_WORKSPACE_WEB_ONLY");
    const info =
      PLUGIN_BROWSER_FLOWS[connectorId] !== undefined
        ? this.browserFlows.info(connectorId)
        : this.flows.info(connectorId);
    const url = info.authorizeUrl ?? info.verificationUri;
    if (url === undefined) throw new Error("PLUGIN_NO_CONNECT_SESSION");
    await this.openBrowserFn?.(url);
  }

  async configureApp(
    connectorId: unknown,
    clientId: unknown,
    clientSecret?: unknown,
  ): Promise<void> {
    if (!isPluginConnectorId(connectorId)) throw new Error("PLUGIN_UNKNOWN_CONNECTOR");
    if (pluginConnector(connectorId).kind === "local") throw new Error("PLUGIN_LOCAL_CONNECTOR");
    if (connectorId === "github") throw new Error("PLUGIN_BRIDGED_CONNECTOR");
    const id = text(
      typeof clientId === "string" ? clientId.trim() : clientId,
      256,
      "PLUGIN_CLIENT_ID_DENIED",
    );
    // Optional DEV-configured secret: only connectors that declare a secret
    // env may carry one; encrypted via the vault, never persisted plaintext.
    let secret: string | null | undefined;
    if (clientSecret !== undefined) {
      if (PLUGIN_BROWSER_FLOWS[connectorId]?.clientSecretEnv === undefined)
        throw new Error("PLUGIN_SECRET_DENIED");
      secret =
        typeof clientSecret === "string" && clientSecret.trim() !== ""
          ? text(clientSecret.trim(), 512, "PLUGIN_SECRET_DENIED")
          : null; // empty → remove the configured secret
    }
    if (secret !== undefined) {
      if (secret === null) await this.vault.remove(connectorId + "secret");
      else await this.vault.store(connectorId + "secret", secret);
    }
    await this.withConfig((config) => {
      config.clientIds[connectorId] = { clientId: id, savedAt: new Date().toISOString() };
    });
    this.emit({ type: "plugin-changed" });
  }

  // Shared MAIN credential primitive, also used by normal OAuth storeGrant.
  // Only the manual renderer entry point is developer-gated in plugins/ipc.ts.
  async storeToken(connectorId: unknown, token: unknown): Promise<void> {
    if (!isPluginConnectorId(connectorId)) throw new Error("PLUGIN_UNKNOWN_CONNECTOR");
    if (pluginConnector(connectorId).kind === "local") throw new Error("PLUGIN_LOCAL_CONNECTOR");
    if (typeof token !== "string" || token.length < 1 || token.length > 8192 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(token))
      throw new Error("PLUGIN_SECRET_DENIED");
    if (this.changingCredentials.has(connectorId)) throw new Error("PLUGIN_CREDENTIAL_CHANGED");
    this.changingCredentials.add(connectorId);
    this.invalidateWrites(connectorId);
    try {
      await this.commitCredential(connectorId, async () => {
      await this.vault.store(connectorId, token);
      // F10: credential replacement immediately invalidates the previous
      // credential's verification and failure records — the new token must
      // earn its own Connected state.
      await this.withConfig((config) => {
        delete config.verified[connectorId];
        delete config.probeFailedAt[connectorId];
      });
      });
    } finally {
      this.changingCredentials.delete(connectorId);
      this.emit({ type: "plugin-changed" });
    }
    // F10: a stored credential is "verification pending" until the identity
    // probe proves it — Connected is never assumed from token presence.
    // Forced: a fresh credential bypasses the retry throttle.
    this.probeSoon(connectorId, true);
  }

  /**
   * Store an OAuth grant (access token + optional refresh metadata) from a
   * connect flow. Same invalidation semantics as storeToken: a new grant is
   * unverified → probe → Connected only after identity verification.
   */
  async storeGrant(
    connectorId: PluginConnectorId,
    accessToken: string,
    meta?: GrantTokenMeta,
  ): Promise<void> {
    await this.storeToken(connectorId, encodeGrant(accessToken, meta));
  }

  /**
   * Resolve the current usable access token. Raw tokens return as-is; OAuth
   * envelopes past expiry with a refresh token are renewed against the
   * declared token endpoint and re-vaulted — the same grant keeps its
   * verified record (the verified stamp tracks the vault envelope). When
   * `diag` is supplied the failure class is reported: 'auth' = the grant
   * itself is unusable (reconnect required), 'probe' = transient transport.
   */
  private async accessToken(
    id: PluginConnectorId,
    diag?: { reason?: "auth" | "probe"; detail?: string },
  ): Promise<string | null> {
    const revision = this.credentialRevision.get(id) ?? 0;
    if (!this.credentialCurrent(id, revision)) return null;
    const raw = await this.vault.retrieve(id).catch(() => null);
    if (!this.credentialCurrent(id, revision)) return null;
    if (raw === null) {
      if (diag !== undefined) diag.reason = "auth";
      return null;
    }
    const { token, envelope } = decodeCredential(raw);
    // Legacy access remains usable to its actual expiry. Only a renewable
    // credential needs an early refresh window.
    const useUntilExpiry = this.offersWorkspaceWeb(id) && (!envelope?.refresh_token ||
      !envelope.client_id || envelope.client_id !== this.publisherClients?.googleDesktopClientId);
    if (
      envelope === null ||
      envelope.expires_at === undefined ||
      envelope.expires_at > Date.now() + (useUntilExpiry ? 0 : 120_000)
    )
      return token;
    // Expired envelope with no refresh token can never mint a new access
    // token — the grant is dead, not temporarily unreachable.
    if (envelope.refresh_token === undefined) {
      if (diag !== undefined) diag.reason = "auth";
      return null;
    }
    const refreshed = await this.refreshGrant(id, envelope, raw, revision, diag);
    return this.credentialCurrent(id, revision) ? refreshed : null;
  }

  /** Bounded refresh-token exchange; one in-flight per connector. A failed
   * or rejected refresh returns null so the probe path records the grant
   * as needing attention — no silent Connected on a dead grant. `diag`
   * receives 'auth' when the provider rejected the grant (4xx, missing
   * token, no registration) and 'probe' when only transport/persistence
   * failed (a later retry may succeed without user action). */
  private async refreshGrant(
    id: PluginConnectorId,
    envelope: GrantEnvelope,
    expectedRaw: string,
    revision: number,
    diag?: { reason?: "auth" | "probe"; detail?: string },
  ): Promise<string | null> {
    const fail = (reason: "auth" | "probe", detail?: string): null => {
      if (diag !== undefined) {
        diag.reason = reason;
        if (detail !== undefined) diag.detail = detail;
      }
      return null;
    };
    if (!this.credentialCurrent(id, revision) || this.refreshing.has(id)) return fail("probe");
    const device = PLUGIN_DEVICE_FLOWS[id];
    const browser = PLUGIN_BROWSER_FLOWS[id];
    const tokenUrl = browser?.tokenUrl ?? device?.tokenUrl;
    if (tokenUrl === undefined || envelope.refresh_token === undefined) return fail("auth");
    const clientId = await this.clientIdFor(id);
    if (clientId === null) return fail("auth");
    // 1.0.2 did not record which desktop client received a refresh grant. Its
    // current access token remains usable, but cannot authorize another client to renew it.
    if ((id === "gmail" || id === "drive") &&
        (envelope.client_id !== undefined || !this.devMode) && envelope.client_id !== clientId) return fail("auth");
    const fields: Record<string, string> = {
      grant_type: "refresh_token",
      refresh_token: envelope.refresh_token,
      client_id: clientId,
    };
    const secretEnv = browser?.clientSecretEnv;
    if (secretEnv !== undefined) {
      const secret = this.env[secretEnv];
      if (typeof secret === "string" && secret.trim() !== "")
        fields.client_secret = secret.trim();
      else {
        // Fall back to the DEV-configured secret in the encrypted vault —
        // Google also demands it for some Desktop clients at refresh time.
        const configured = await this.configuredSecret(id);
        if (configured !== null && configured.trim() !== "")
          fields.client_secret = configured.trim();
      }
    }
    const parsed = new URL(tokenUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password)
      return fail("auth");
    if (!this.credentialCurrent(id, revision)) return fail("auth");
    this.refreshing.add(id);
    try {
      const response = await this.fetchImpl(tokenUrl, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(fields).toString(),
        redirect: "manual",
        credentials: "omit",
      });
      const payload = (await response.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      if (response.status >= 400) {
        return fail("auth", refreshFailureReason(payload?.error, payload?.error_description));
      }
      const accessToken =
        typeof payload?.access_token === "string" && payload.access_token !== ""
          ? payload.access_token
          : null;
      if (accessToken === null) return fail("auth");
      const next: GrantEnvelope = {
        v: 1,
        kind: "oauth",
        access_token: accessToken,
        ...(envelope.client_id !== undefined ? { client_id: envelope.client_id } : {}),
        // Providers may rotate the refresh token; keep the old one if not.
        ...(typeof payload?.refresh_token === "string" &&
        payload.refresh_token !== ""
          ? { refresh_token: payload.refresh_token }
          : envelope.refresh_token !== undefined
            ? { refresh_token: envelope.refresh_token }
            : {}),
        ...(typeof payload?.expires_in === "number" && payload.expires_in > 0
          ? { expires_at: Date.now() + payload.expires_in * 1000 }
          : {}),
        ...(typeof payload?.scope === "string" && payload.scope !== ""
          ? { scope: payload.scope }
          : envelope.scope !== undefined
            ? { scope: envelope.scope }
            : {}),
      };
      const raw = JSON.stringify(next);
      return await this.commitCredential(id, async () => {
      const currentRaw = await this.vault.retrieve(id).catch(() => null);
      if (!this.credentialCurrent(id, revision) || currentRaw !== expectedRaw) return fail("auth");
      await this.vault.store(id, raw);
      // Same grant, refreshed: keep Connected (update the verified stamp);
      // a recorded failure on the old stamp clears so the next probe can
      // re-verify against the refreshed envelope.
      await this.withConfig((config) => {
        if (!this.credentialCurrent(id, revision)) return;
        const verified = config.verified[id];
        if (verified !== undefined) verified.credStamp = credentialStamp(raw);
        delete config.probeFailedAt[id];
      });
      return this.credentialCurrent(id, revision) ? accessToken : fail("auth");
      });
    } catch {
      // Fetch/persistence threw — transport-level, a retry may clear it.
      return fail("probe");
    } finally {
      this.refreshing.delete(id);
    }
  }

  async forget(connectorId: unknown): Promise<void> {
    if (!isPluginConnectorId(connectorId)) throw new Error("PLUGIN_UNKNOWN_CONNECTOR");
    if (pluginConnector(connectorId).kind === "local") throw new Error("PLUGIN_LOCAL_CONNECTOR");
    if (this.changingCredentials.has(connectorId)) throw new Error("PLUGIN_CREDENTIAL_CHANGED");
    this.changingCredentials.add(connectorId);
    this.invalidateWrites(connectorId);
    try {
      await this.flows.cancel(connectorId);
      await this.browserFlows.cancel(connectorId);
      await this.commitCredential(connectorId, async () => {
      await this.vault.remove(connectorId);
      await this.withConfig((config) => {
        // Disconnect clears the credential and its verification/failure
        // records only — the app registration (clientIds) is product-level
        // config, not a credential. Erasing it silently dropped the card to
        // needs-app-registration after a successful OAuth + disconnect.
        delete config.verified[connectorId];
        delete config.probeFailedAt[connectorId];
      });
      });
    } finally {
      this.changingCredentials.delete(connectorId);
      this.emit({ type: "plugin-changed" });
    }
  }

  private invalidateWrites(connectorId: PluginConnectorId): void {
    this.credentialRevision.set(connectorId, (this.credentialRevision.get(connectorId) ?? 0) + 1);
    for (const [approvalId, p] of this.pending) {
      if (p.connectorId === connectorId) {
        clearTimeout(p.timer);
        this.pending.delete(approvalId);
      }
    }
  }

  private async authedFetch(
    connectorId: PluginConnectorId,
    tool: PluginModelTool,
    args: Record<string, string | number>,
    body: string | Buffer | undefined,
    token: string | null,
    oauth = false,
    contentType?: string,
    finalFence?: () => boolean,
  ): Promise<{ data: unknown; truncated: boolean }> {
    const d = pluginConnector(connectorId);
    const base = (tool.apiHost ?? d.apiBaseUrl).replace(/\/$/, "");
    const url = base + fillPath(tool.path, args);
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.origin !== new URL(tool.apiHost ?? d.apiBaseUrl).origin || parsed.username || parsed.password)
      throw new Error("PLUGIN_ORIGIN_DENIED");
    const headers: Record<string, string> = { Accept: "application/json" };
    if (token) {
      // OAuth envelope → Bearer everywhere. Raw credentials keep their
      // provider form: GitLab PRIVATE-TOKEN, Linear bare API key.
      if (oauth || (connectorId !== "gitlab" && connectorId !== "linear"))
        headers.Authorization = "Bearer " + token;
      else if (connectorId === "gitlab") headers["PRIVATE-TOKEN"] = token;
      else headers.Authorization = token;
    } else if (connectorId !== "github") {
      throw new Error("PLUGIN_NOT_CONFIGURED");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      if (finalFence && !finalFence()) throw new Error("PLUGIN_STALE_AUTHORITY");
      const response = await this.fetchImpl(url, {
        method: tool.method,
        headers: body !== undefined ? { ...headers, "Content-Type": contentType ?? "application/json" } : headers,
        body: body as string | undefined,
        redirect: "manual",
        credentials: "omit" as RequestCredentials,
        signal: controller.signal,
      });
      if (tool.readOnly && finalFence && !finalFence()) throw new Error('PLUGIN_STALE_AUTHORITY');
      if (response.status >= 300 && response.status < 400) throw new Error("PLUGIN_REDIRECT_DENIED");
      if (response.status === 401 || response.status === 403) throw new Error("PLUGIN_AUTH_REJECTED");
      if (response.status === 404) throw new Error("PLUGIN_NOT_FOUND");
      if (response.status < 200 || response.status >= 300)
        throw new Error("PLUGIN_HTTP_" + response.status);
      if (tool.bytes === true) {
        // Binary path: bounded raw bytes → base64. Truncated payloads are
        // flagged — a partial zip/pdf is unreadable and the caller errors
        // honestly rather than parsing garbage.
        const BYTES_CAP = 4 * 1024 * 1024;
        const { buffer: buf, truncated } = await boundedResponseBytes(response, BYTES_CAP);
        if (tool.readOnly && finalFence && !finalFence()) throw new Error('PLUGIN_STALE_AUTHORITY');
        return { data: buf.slice(0, BYTES_CAP).toString("base64"), truncated };
      }
      const text = await boundedResponseText(response);
      if (tool.readOnly && finalFence && !finalFence()) throw new Error('PLUGIN_STALE_AUTHORITY');
      if (connectorId === "drive" && tool.name === "file_export") {
        const content = redactPluginText(text, token);
        return { data: content.slice(0, 60000), truncated: content.length > 60000 };
      }
      // DELETEs and some writes return an empty body — that is a real
      // successful response, not truncated data.
      if (text.trim() === "") return { data: null, truncated: false };
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        if (connectorId === "linear") throw new Error("PLUGIN_API_REJECTED");
        data = redactPluginText(text, token).slice(0, connectorId === "drive" ? 60000 : 8000);
        return { data, truncated: true };
      }
      if (connectorId === "linear") {
        const payload = data as { errors?: unknown[]; data?: { commentCreate?: { success?: boolean } } } | null;
        if ((Array.isArray(payload?.errors) && payload.errors.length > 0) ||
          (!tool.readOnly && payload?.data?.commentCreate?.success !== true))
          throw new Error("PLUGIN_API_REJECTED");
      }
      const mime = connectorId === 'gmail' && (tool.name === 'message_body_read' || tool.name === 'message_body_part');
      return boundedResult(connectorId, tool, redactJson(data, token, 0, mime));
    } catch (e) {
      if (e instanceof Error && /^PLUGIN_[A-Z_0-9]+$/.test(e.message)) throw e;
      throw new Error("PLUGIN_REQUEST_FAILED");
    } finally {
      clearTimeout(timer);
    }
  }

  /** Execute a bounded read-only connector tool. Writes always go through requestWrite/decide. */
  /** Cached authenticated identity only. Unlike list(), this never starts a
   * connector probe, local discovery, or a request for a different account. */
  async readIdentity(connectorId: 'gmail' | 'outlook' | 'drive'): Promise<{ connected: boolean; account: string | null; generation: number; connectionId?: string }> {
    const generation = this.credentialRevision.get(connectorId) ?? 0;
    if (isPluginConnectorDeferred(connectorId))
      return { connected: false, account: null, generation };
    const raw = await this.vault.retrieve(connectorId).catch(() => null);
    const config = await this.readConfig();
    const verified = config.verified[connectorId];
    const stamp = raw === null ? null : credentialStamp(raw);
    const connected = !this.changingCredentials.has(connectorId) &&
      generation === (this.credentialRevision.get(connectorId) ?? 0) &&
      stamp !== null && verified?.credStamp === stamp &&
      config.probeFailedAt[connectorId]?.credStamp !== stamp;
    return { connected, account: connected ? verified!.account : null, generation,
      ...(connected ? { connectionId: `host:${connectorId}:${createHash('sha256').update(verified!.credStamp!).digest('hex').slice(0, 24)}:${generation}` } : {}) };
  }

  /** An operation-scoped closure keeps credentials inside the store. Neither
   * renderer nor model can manufacture this binding or select a raw token.
   * An already-dispatched request cannot be undone; late results are fenced. */
  async bindMailRead(connectorId: 'gmail' | 'outlook', expectedAccount: string | undefined, check: () => Promise<void>) {
    if (isPluginConnectorDeferred(connectorId)) throw new Error('PLUGIN_DEFERRED');
    await check();
    const identity = await this.readIdentity(connectorId);
    if (!identity.connected || identity.account === null) throw new Error('MAIL_IDENTITY_UNVERIFIED');
    if (expectedAccount !== undefined && expectedAccount.toLowerCase() !== identity.account.toLowerCase())
      throw new Error('MAIL_ACCOUNT_MISMATCH');
    const token = await this.accessToken(connectorId);
    const raw = await this.vault.retrieve(connectorId);
    const current = await this.readIdentity(connectorId);
    if (!token || raw === null || !current.connected || current.generation !== identity.generation || current.account !== identity.account)
      throw new Error('MAIL_BINDING_CHANGED');
    const { envelope } = decodeCredential(raw);
    if (connectorId === 'gmail' && envelope?.scope && !envelope.scope.split(/\s+/).some(s => ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/'].includes(s)))
      throw new Error('MAIL_SCOPE_DENIED');
    const fence = async () => {
      await check();
      const currentRaw = await this.vault.retrieve(connectorId);
      if (!this.credentialCurrent(connectorId, identity.generation) || currentRaw !== raw)
        throw new Error('MAIL_BINDING_CHANGED');
    };
    await fence();
    return {
      account: identity.account, generation: identity.generation,
      connectionId: current.connectionId!,
      read: async (toolName: string, args: unknown) => {
        const allowed = connectorId === 'gmail' ? ['messages_list', 'message_read', 'message_body_read', 'message_body_part'] : ['messages_search', 'message_read'];
        if (!allowed.includes(toolName)) throw new Error('MAIL_OPERATION_DENIED');
        const tool = pluginModelTool(connectorId, toolName);
        if (!tool.readOnly || tool.method !== 'GET') throw new Error('MAIL_OPERATION_DENIED');
        const validated = validateArgs(tool, args);
        await fence();
        const result = await this.authedFetch(connectorId, tool, validated, undefined, token, envelope !== null, undefined,
          () => this.credentialCurrent(connectorId, identity.generation));
        await fence();
        return result;
      },
    };
  }

  async readTool(connectorId: unknown, toolName: unknown, args: unknown): Promise<{ data: unknown; truncated: boolean }> {
    if (!isPluginConnectorId(connectorId)) throw new Error("PLUGIN_UNKNOWN_CONNECTOR");
    if (pluginConnector(connectorId).kind === "local") throw new Error("PLUGIN_LOCAL_CONNECTOR");
    if (isPluginConnectorDeferred(connectorId)) throw new Error("PLUGIN_DEFERRED");
    const tool = pluginModelTool(connectorId, String(toolName));
    if (!tool.readOnly) throw new Error("PLUGIN_WRITE_REQUIRES_APPROVAL");
    const validated = validateArgs(tool, args);
    const revision = this.credentialRevision.get(connectorId) ?? 0;
    const raw = await this.vault.retrieve(connectorId).catch(() => null);
    const { envelope } = raw !== null ? decodeCredential(raw) : { envelope: null };
    const token = await this.accessToken(connectorId);
    const body = tool.method !== "GET" && tool.body ? fillBody(tool, validated) : undefined;
    return this.authedFetch(connectorId, tool, validated, body, token, envelope !== null, undefined, () => this.credentialCurrent(connectorId, revision));
  }

  /** Run a bounded read-only local tool against the detected executable. */
  async localAction(connectorId: unknown, toolName: unknown, args: unknown): Promise<LocalRunResult> {
    if (!isPluginConnectorId(connectorId)) throw new Error("PLUGIN_UNKNOWN_CONNECTOR");
    const d = pluginConnector(connectorId);
    if (d.local === undefined) throw new Error("PLUGIN_NOT_LOCAL");
    const tool = pluginLocalTool(connectorId, String(toolName));
    if (!tool.readOnly) throw new Error("PLUGIN_WRITE_REQUIRES_APPROVAL");
    const validated = validateArgs(tool, args);
    const det = this.detect(d);
    if (!det.installed || det.exe === undefined) throw new Error("PLUGIN_NOT_INSTALLED");
    const argv = fillArgv(tool, det.exe, validated);
    // beta.13.14 (ER-03): same contract as the Eco opener — argv[0] is the
    // {exe} slot and must be passed as the executable ONCE, never repeated
    // as the first positional argument (Code.exe would open itself).
    return runLocalTool(argv[0] as string, argv.slice(1), tool, this.spawnImpl);
  }

  /** Stage a local execution request (godot run, swipl query, …): validates
   * bounds and raises the same approval card law as HTTP writes. */
  async requestLocalWrite(connectorId: unknown, toolName: unknown, summary: unknown, args: unknown): Promise<PluginWriteCard> {
    if (!isPluginConnectorId(connectorId)) throw new Error("PLUGIN_UNKNOWN_CONNECTOR");
    const d = pluginConnector(connectorId);
    if (d.local === undefined) throw new Error("PLUGIN_NOT_LOCAL");
    const tool = pluginLocalTool(connectorId, String(toolName));
    if (tool.readOnly) throw new Error("PLUGIN_READ_TOOL");
    const validated = validateArgs(tool, args);
    const brief = text(summary, 500, "PLUGIN_SUMMARY_DENIED");
    const det = this.detect(d);
    if (!det.installed || det.exe === undefined) throw new Error("PLUGIN_NOT_INSTALLED");
    const argv = fillArgv(tool, det.exe, validated);
    const approvalId = randomUUID();
    const card: PluginWriteCard = {
      approvalId,
      connectorId,
      tool: tool.name,
      method: "EXEC",
      url: describeLocalCall(d, tool, argv),
      summary: brief,
      args: validated,
      createdAt: Date.now(),
    };
    const timer = setTimeout(() => {
      this.pending.delete(approvalId);
      this.emit({ type: "plugin-changed" });
    }, WRITE_TTL_MS);
    this.pending.set(approvalId, { ...card, localDef: tool, localExe: det.exe, localArgv: argv, token: null, timer });
    this.emit({ type: "plugin-changed" });
    return card;
  }

  /** Stage a write request: validates bounds and raises an approval card. Never executes here. */
  async requestWrite(connectorId: unknown, toolName: unknown, summary: unknown, args: unknown): Promise<PluginWriteCard> {
    if (!isPluginConnectorId(connectorId)) throw new Error("PLUGIN_UNKNOWN_CONNECTOR");
    if (pluginConnector(connectorId).kind === "local") throw new Error("PLUGIN_LOCAL_CONNECTOR");
    if (isPluginConnectorDeferred(connectorId)) throw new Error("PLUGIN_DEFERRED");
    if (this.changingCredentials.has(connectorId)) throw new Error("PLUGIN_CREDENTIAL_CHANGED");
    const revision = this.credentialRevision.get(connectorId) ?? 0;
    const tool = pluginModelTool(connectorId, String(toolName));
    if (tool.readOnly) throw new Error("PLUGIN_READ_TOOL");
    const validated = validateArgs(tool, args);
    const brief = text(summary, 500, "PLUGIN_SUMMARY_DENIED");
    // Resolve the token before snapshotting authority: an expired grant
    // silently refreshes here and rewrites the vault envelope — stamping the
    // card with the pre-refresh blob would make every approval born stale.
    const token = await this.accessToken(connectorId);
    const raw = await this.vault.retrieve(connectorId).catch(() => null);
    const { envelope } = raw !== null ? decodeCredential(raw) : { envelope: null };
    if (this.changingCredentials.has(connectorId) || revision !== (this.credentialRevision.get(connectorId) ?? 0))
      throw new Error("PLUGIN_CREDENTIAL_CHANGED");
    if (!token && connectorId !== "github") throw new Error("PLUGIN_NOT_CONFIGURED");
    // OAuth-scope gate: the tool declares which granted scope(s) authorize it;
    // a read-only grant (drive.readonly) truthfully refuses before staging.
    if (tool.scopes !== undefined && envelope !== null) {
      const granted = new Set((envelope.scope ?? "").split(/\s+/).filter((s) => s !== ""));
      if (!tool.scopes.some((s) => granted.has(s))) throw new Error("PLUGIN_SCOPE_INSUFFICIENT");
    }
    const d = pluginConnector(connectorId);
    const approvalId = randomUUID();
    const card: PluginWriteCard = {
      approvalId,
      connectorId,
      tool: tool.name,
      method: tool.method,
      url: (tool.apiHost ?? d.apiBaseUrl).replace(/\/$/, "") + fillPath(tool.path, validated),
      summary: brief,
      args: validated,
      createdAt: Date.now(),
      ...(tool.op !== undefined ? { op: tool.op } : {}),
    };
    const resolved = await resolveToolBody(tool, validated, this.root);
    const timer = setTimeout(() => {
      this.pending.delete(approvalId);
      this.emit({ type: "plugin-changed" });
    }, WRITE_TTL_MS);
    this.pending.set(approvalId, {
      ...card,
      toolDef: tool,
      body: resolved.body,
      contentType: resolved.contentType,
      token,
      oauth: envelope !== null,
      authority: {
        revision,
        stamp: raw !== null ? credentialStamp(raw) : null,
        scope: envelope?.scope ?? "",
      },
      timer,
    });
    this.emit({ type: "plugin-changed" });
    return card;
  }

  /**
   * Re-verify the credential state a pending write was staged under. Any
   * change — rotation, OAuth refresh, different account, narrowed grant —
   * falsifies the approval and the card must never reach the provider.
   */
  private async authorityIntact(pending: PendingWrite): Promise<boolean> {
    const a = pending.authority;
    if (a === undefined) return true;
    if (this.changingCredentials.has(pending.connectorId)) return false;
    if ((this.credentialRevision.get(pending.connectorId) ?? 0) !== a.revision) return false;
    const raw = await this.vault.retrieve(pending.connectorId).catch(() => null);
    if (!this.credentialCurrent(pending.connectorId, a.revision)) return false;
    if ((raw !== null ? credentialStamp(raw) : null) !== a.stamp) return false;
    const { envelope } = raw !== null ? decodeCredential(raw) : { envelope: null };
    if ((envelope?.scope ?? "") !== a.scope) return false;
    if (pending.toolDef?.scopes !== undefined) {
      if (envelope === null) return false;
      const granted = new Set((envelope.scope ?? "").split(/\s+/).filter((s) => s !== ""));
      if (!pending.toolDef.scopes.some((s) => granted.has(s))) return false;
    }
    return true;
  }

  /** Resolve a pending write approval. Approve executes the bounded POST once. */
  async decide(approvalId: unknown, choice: unknown): Promise<PluginWriteReceipt> {
    if (typeof approvalId !== "string" || !approvalId) throw new Error("PLUGIN_UNKNOWN_APPROVAL");
    const pending = this.pending.get(approvalId);
    if (!pending) throw new Error("PLUGIN_UNKNOWN_APPROVAL");
    if (choice !== "approve" && choice !== "deny") throw new Error("PLUGIN_CHOICE_DENIED");
    clearTimeout(pending.timer);
    this.pending.delete(approvalId);
    const audit = (status: PluginWriteAuditEntry["status"], code?: string) =>
      this.recordAudit({
        at: new Date().toISOString(),
        approvalId,
        connectorId: pending.connectorId,
        tool: pending.tool,
        ...(pending.op !== undefined ? { op: pending.op } : {}),
        method: pending.method,
        status,
        ...(code !== undefined ? { code } : {}),
        summary: pending.summary,
        ...(pending.confirm === true ? { confirm: true } : {}),
      });
    if (choice === "deny") {
      this.emit({ type: "plugin-changed" });
      await audit("denied");
      return { approvalId, status: "denied" };
    }
    // Stale-authority gate: a staged approval is only as good as the
    // credential/account/scope it was granted under. Re-checked before the
    // second destructive confirmation AND before any network execution.
    if (!(await this.authorityIntact(pending))) {
      this.emit({ type: "plugin-changed" });
      await audit("failed", "PLUGIN_STALE_AUTHORITY");
      return { approvalId, status: "failed", result: "PLUGIN_STALE_AUTHORITY" };
    }
    // Destructive tools never execute on a single approval: approving the
    // first card stages a second, explicitly-marked confirmation card that
    // must itself be approved before any bytes are sent.
    if (pending.toolDef?.destructive === true && pending.confirm !== true) {
      const confirmCard: PluginWriteCard = {
        ...pending,
        approvalId: randomUUID(),
        summary: `FINAL CONFIRMATION — irreversible: ${pending.summary}`,
        createdAt: Date.now(),
        confirm: true,
      };
      const timer = setTimeout(() => {
        this.pending.delete(confirmCard.approvalId);
        this.emit({ type: "plugin-changed" });
      }, WRITE_TTL_MS);
      this.pending.set(confirmCard.approvalId, { ...pending, ...confirmCard, timer });
      this.emit({ type: "plugin-changed" });
      await audit("confirm-staged");
      return { approvalId, status: "confirm", confirmCard };
    }
    try {
      if (pending.localDef !== undefined && pending.localExe !== undefined && pending.localArgv !== undefined) {
        const result = await runLocalTool(
          pending.localArgv[0] as string,
          pending.localArgv.slice(1),
          pending.localDef,
          this.spawnImpl,
        );
        this.emit({ type: "plugin-changed" });
        await audit(result.timedOut ? "failed" : "executed", result.timedOut ? "PLUGIN_LOCAL_TIMEOUT" : undefined);
        return {
          approvalId,
          status: result.timedOut ? "failed" : "executed",
          result: redactPluginText(
            `${result.stdout}${result.stderr ? `\n[stderr] ${result.stderr}` : ""}${result.truncated ? "\n[truncated]" : ""}`,
            null,
          ).slice(0, OUTPUT_LIMIT_BYTES),
        };
      }
      if (pending.toolDef === undefined) {
        this.emit({ type: "plugin-changed" });
        await audit("failed", "PLUGIN_TOOL_UNRESOLVED");
        return { approvalId, status: "failed", result: "PLUGIN_TOOL_UNRESOLVED" };
      }
      // Re-resolve the access token at execution: an OAuth envelope may
      // have refreshed while the approval card waited.
      const token = await this.accessToken(pending.connectorId);
      if (!(await this.authorityIntact(pending))) throw new Error("PLUGIN_STALE_AUTHORITY");
      const current = () => pending.authority === undefined || this.credentialCurrent(pending.connectorId, pending.authority.revision);
      let {body, contentType} = pending;
      if (pending.connectorId === 'drive' && pending.tool === 'file_copy_append') {
        const copy = await driveTextCopyBody(pending.args, async (kind) => {
          const sourceTool = kind === 'bytes' ? pluginModelTool('drive','file_download') : {
            ...pluginModelTool('drive','file_get'),
            path: '/drive/v3/files/{fileId}?fields=id,name,mimeType,version,size,sha256Checksum,trashed,capabilities(canCopy,canDownload)',
          };
          return this.authedFetch('drive', sourceTool, {fileId:pending.args.fileId!}, undefined, token, true, undefined, current);
        });
        body = copy.body;
        contentType = copy.contentType;
        if (!(await this.authorityIntact(pending))) throw new Error('PLUGIN_STALE_AUTHORITY');
      }
      const result = await this.authedFetch(pending.connectorId, pending.toolDef, pending.args, body, token, pending.oauth === true, contentType, current);
      this.emit({ type: "plugin-changed" });
      await audit("executed");
      return { approvalId, status: "executed", result: result.data };
    } catch (error) {
      this.emit({ type: "plugin-changed" });
      // Surface the sanitized PLUGIN_* reason so callers can report the real
      // failure stage instead of a generic "failed".
      const code =
        error instanceof Error && /^PLUGIN_[A-Z_0-9]+$/.test(error.message)
          ? error.message
          : "PLUGIN_REQUEST_FAILED";
      await audit("failed", code);
      return { approvalId, status: "failed", result: code };
    }
  }
}
