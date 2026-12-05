// Local plugin connectors (beta.11): seven first-party connector adapters.
// Secure/local-first standard:
// - No secrets embedded: descriptors carry only public metadata (names,
//   official registration/API origins, bounded tool definitions).
// - User credentials live only in the OS credential vault (main); tokens
//   never appear in descriptors, logs, approval cards, or snapshots.
// - Model-facing tools are bounded per tool (methods, paths, args, limits).
// - Every write tool requires an explicit per-request approval decision.
// Every connector reports needs-app-registration until the operator
// creates a token on the provider site and saves it into the OS vault.
// GitHub Workspace reads fall back to the unauthenticated public API only
// for public resources; a saved personal access token is what marks the
// plugin Connected — provider (Copilot) sign-in is never reused here.

/** OAuth scopes (full URIs) that may authorize a Drive write tool: the full
 * `drive` scope manages arbitrary files; `drive.file` covers files this app
 * created. Envelope scope is checked by the store before staging a write. */
export const DRIVE_WRITE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.file',
] as const;

export const PLUGIN_CONNECTOR_IDS = [
  'github',
  'gitlab',
  'drive',
  'onedrive',
  'dropbox',
  'linear',
  'sentry',
  'excel',
  'outlook',
  'gmail',
  'vscode',
  'godot',
  'conda',
  'swipl',
] as const;

export type PluginConnectorId = (typeof PLUGIN_CONNECTOR_IDS)[number];

export function isPluginConnectorId(value: unknown): value is PluginConnectorId {
  return typeof value === 'string' && (PLUGIN_CONNECTOR_IDS as readonly string[]).includes(value);
}

export type PluginCategory = 'code' | 'storage' | 'tracking' | 'monitoring' | 'productivity' | 'local-tools';
export type PluginAuthKind = 'bridged' | 'app-registration-oauth' | 'api-token' | 'local-runtime';
export type PluginConnectorKind = 'cloud' | 'local';

/**
 * Local developer-tool connector (beta.12.7): no OAuth, no vault token.
 * Detection runs the official CLI with bounded version args; actions are
 * fixed argv templates — never raw shell strings. Execution-class tools
 * route through the existing write-approval law.
 */
/**
 * Candidate readiness contract for a local connector (beta.13.10).
 * - 'version_probe' (default): spawn the candidate with versionArgs and
 *   judge exit/output. Correct for ordinary CLI tools.
 * - 'path_exists': validate a connector-owned candidate as an existing
 *   regular executable file with NO candidate spawn. Correct for trusted
 *   GUI/Electron executables (e.g. direct Code.exe) whose `--version`
 *   boots the full app past any probe budget. Declared on the connector,
 *   never inferred. Detection and execution stay separate contracts.
 */
export type PluginLocalDetectMode = 'version_probe' | 'path_exists';

export interface PluginLocalSpec {
  /** Executable names searched on PATH (e.g. 'code', 'code.cmd'). */
  readonly executables: readonly string[];
  /**
   * Readiness strategy. Absent means 'version_probe' — existing CLI
   * connectors keep byte-identical behavior.
   */
  readonly detectMode?: PluginLocalDetectMode;
  /** Absolute-path candidates checked when PATH lookup misses. Environment
   * markers like {LOCALAPPDATA} / {USERPROFILE} / {ProgramFiles} /
   * {ProgramFiles(x86)} / {ProgramData} are expanded by the Host. */
  readonly candidatePaths: readonly string[];
  /** Optional environment variable holding an operator-configured absolute
   * executable path — checked before PATH (beta.12.8 §8 discovery order). */
  readonly envPath?: string;
  /** Optional Windows App Paths registry value names (e.g. 'Code.exe').
   * The Host queries HKLM/HKCU App Paths only for these exact keys —
   * bounded metadata lookup, never a registry scan (beta.12.8 §8). */
  readonly appPaths?: readonly string[];
  /** Args that print the version (e.g. ['--version']). */
  readonly versionArgs: readonly string[];
  /** Optional RegExp source extracting the version from stdout/stderr. */
  readonly versionPattern?: string;
}

/** A bounded local action: fixed executable + argv template with {arg}
 * slots filled from validated args only. readOnly=false requires approval. */
export interface PluginLocalTool {
  readonly name: string;
  readonly description: string;
  readonly readOnly: boolean;
  /** argv slots: {arg-name} = validated arg, {exe} = resolved executable. */
  readonly argv: readonly string[];
  readonly args: readonly PluginToolArg[];
  readonly timeoutMs: number;
  /** Captured-output byte cap for stdout+stderr. */
  readonly outputLimit?: number;
  /**
   * Launch contract (beta.13.9). Absent means 'wait_for_exit' (CLI tools:
   * success requires exit 0 within timeoutMs). GUI openers declare
   * 'gui_fire_and_forget': success is spawn-ok + survival of a bounded
   * startup grace window (or a clean handoff exit 0), never a demand that
   * a stay-alive GUI process exit. Declared on the connector, never
   * inferred from filenames.
   */
  readonly launchMode?: PluginToolLaunchMode;
}

/**
 * Process wait contract for a local tool launch.
 * - 'wait_for_exit': CLI semantics (exit code judged within timeoutMs).
 * - 'gui_fire_and_forget': GUI opener semantics (fire, observe startup,
 *   never kill a healthy launched app, never demand exit 0 from a process
 *   intended to remain alive).
 */
export type PluginToolLaunchMode = 'wait_for_exit' | 'gui_fire_and_forget';

export interface PluginToolArg {
  readonly name: string;
  /** 'string' | 'integer' | 'enum' */
  readonly kind: 'string' | 'integer' | 'enum';
  readonly required: boolean;
  readonly maxLength?: number;
  /** Allowed pattern for strings (RegExp source, anchored by the Host). */
  readonly pattern?: string;
  readonly min?: number;
  readonly max?: number;
  readonly options?: readonly string[];
  /** Host-side encoding applied before body-template substitution:
   * 'base64url' embeds the string base64url-encoded (Gmail raw message);
   * 'json' parses the string as JSON and embeds the parsed value verbatim
   * (Excel range matrices). Encoded values are never logged. */
  readonly encode?: 'base64url' | 'json';
}

/** Standardized operation category for a WRITE tool — the shared
 * capability contract across every connector. Surfaces that authorize by
 * operation class (per-bot permission tiers, approval-preview grouping,
 * audit) classify on this field instead of per-connector name tables.
 * A `readOnly:false` tool without `op` still stages/executes through the
 * host normally, but any surface requiring operation classification
 * refuses it — fail closed. */
export type PluginToolOperation = 'create' | 'edit' | 'trash' | 'delete' | 'execute';

export interface PluginModelTool {
  readonly name: string;
  readonly description: string;
  readonly readOnly: boolean;
  /** Operation category for write tools (readOnly:false). `execute` covers
   * irreversible non-resource actions (e.g. sending a message). Reads leave
   * this unset. */
  readonly op?: PluginToolOperation;
  readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** Path template with {arg} slots, resolved against validated args only.
   * Optional slot form {arg?clause}: when the arg is absent/empty the whole
   * slot renders ""; otherwise the literal clause renders with "$" replaced
   * by the encoded value — lets one tool express optional query fragments
   * ("{folder? and '$' in parents}") or optional JSON members
   * ("{parent?,"parents":["$"]}") without model-authored query strings. */
  readonly path: string;
  readonly args: readonly PluginToolArg[];
  readonly maxResults: number;
  /** Fixed JSON body template with {arg}/{arg?clause} slots for POST tools.
   * Also doubles as the metadata part for localFileArg multipart uploads. */
  readonly body?: string;
  /** Named string arg sent verbatim as the request body (media updates). */
  readonly bodyFromArg?: string;
  /** Fixed Content-Type for bodyFromArg bodies. */
  readonly bodyContentType?: string;
  /** Named enum arg supplying the Content-Type for bodyFromArg bodies. */
  readonly contentTypeArg?: string;
  /** Named string arg carrying an operator-chosen LOCAL file path; the host
   * reads the bounded file bytes as the request body (multipart when body
   * supplies the metadata part). Validated post-approval only — existence,
   * regular file, size cap, and outside the connector vault. */
  readonly localFileArg?: string;
  /** Granted OAuth scopes (full URIs) that authorize this tool; any match on
   * the stored envelope authorizes the request. Enveloped connectors only —
   * raw-token providers skip the check. */
  readonly scopes?: readonly string[];
  /** Irreversible tools (e.g. permanent delete): approving the staged card is
   * NOT enough — the host stages a second explicit confirmation card that
   * must itself be approved before the call executes. */
  readonly destructive?: boolean;
  /** Response body is binary — returned as bounded base64 text instead of
   * UTF-8 content (office/pdf downloads). */
  readonly bytes?: boolean;
  /** Alternate API origin for this tool only, when the provider mounts the
   * endpoint on a dedicated host instead of the connector's apiBaseUrl (e.g.
   * Google Docs/Sheets live on docs.googleapis.com / sheets.googleapis.com,
   * not under www.googleapis.com/docs/...). Catalog-declared and still
   * origin-allowlisted — model input can never change it. */
  readonly apiHost?: string;
}

export interface PluginConnectorDescriptor {
  readonly id: PluginConnectorId;
  readonly name: string;
  /** 'cloud' = HTTPS account integration; 'local' = detected developer tool. */
  readonly kind: PluginConnectorKind;
  readonly category: PluginCategory;
  readonly authKind: PluginAuthKind;
  /** True until the operator completes provider-side app/token setup. */
  readonly needsAppRegistration: boolean;
  /** Official provider page where the operator registers the app/creates
   * access — or the official download/docs page for local connectors. */
  readonly registrationUrl: string;
  /** Official API base used for calls (origin allowlist entry). Empty for
   * local connectors, which never perform HTTP plugin calls. */
  readonly apiBaseUrl: string;
  /** Human setup steps shown in Settings (no secrets, no tokens). */
  readonly setupSteps: readonly string[];
  readonly modelTools: readonly PluginModelTool[];
  /** Present only on local connectors: detection + bounded local actions. */
  readonly local?: PluginLocalSpec;
  readonly localTools?: readonly PluginLocalTool[];
  readonly writesRequireApproval: true;
}

function slugArg(required = true): PluginToolArg {
  return { name: 'slug', kind: 'string', required, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' };
}

function boundedText(name: string, required: boolean, maxLength: number): PluginToolArg {
  return { name, kind: 'string', required, maxLength };
}

export const PLUGIN_CONNECTORS: readonly PluginConnectorDescriptor[] = [
  {
    id: 'github',
    kind: 'cloud',
    name: 'GitHub Workspace',
    category: 'code',
    authKind: 'app-registration-oauth',
    needsAppRegistration: true,
    registrationUrl: 'https://github.com/settings/developers',
    apiBaseUrl: 'https://api.github.com',
    setupSteps: [
      'Register a GitHub OAuth App (Settings > Developer settings > OAuth Apps), enable device flow, then configure its client ID via MUXCODE_GITHUB_CLIENT_ID.',
      'Connect signs you in through github.com in your system browser. The token lives only in the OS vault; public repository reads also work without it.',
    ],
    modelTools: [
      {
        name: 'repo_issues_list',
        description: 'List issues of a public repository (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/repos/{owner}/{repo}/issues?per_page={per_page}',
        args: [
          { name: 'owner', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'repo', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'per_page', kind: 'integer', required: false, min: 1, max: 50 },
        ],
        maxResults: 50,
      },
      {
        name: 'repo_pull_get',
        description: 'Get one pull request by number (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/repos/{owner}/{repo}/pulls/{number}',
        args: [
          { name: 'owner', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'repo', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'number', kind: 'integer', required: true, min: 1, max: 2147483647 },
        ],
        maxResults: 1,
      },
      {
        name: 'repo_readme_get',
        description: 'Read the repository README file (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/repos/{owner}/{repo}/readme',
        args: [
          { name: 'owner', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'repo', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
        ],
        maxResults: 1,
      },
      {
        name: 'repo_content_get',
        description: 'Read one repository file by path (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/repos/{owner}/{repo}/contents/{path}',
        args: [
          { name: 'owner', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'repo', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          // Every segment must contain at least one non-dot character:
          // percent-encoded ".." normalizes out of /contents/ during URL
          // parsing and would escape into other API routes.
          { name: 'path', kind: 'string', required: true, maxLength: 300, pattern: '[A-Za-z0-9_.-]*[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_.-]*[A-Za-z0-9_-][A-Za-z0-9_.-]*)*' },
        ],
        maxResults: 1,
      },
      {
        name: 'repo_get',
        description: 'Get repository metadata — description, visibility, default branch (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/repos/{owner}/{repo}',
        args: [
          { name: 'owner', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'repo', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
        ],
        maxResults: 1,
      },
      {
        name: 'repo_issue_get',
        description: 'Get one issue by number — title, body, state, author (bounded, read-only). Pull requests share the issues namespace; a pull_request key marks them.',
        readOnly: true,
        method: 'GET',
        path: '/repos/{owner}/{repo}/issues/{number}',
        args: [
          { name: 'owner', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'repo', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'number', kind: 'integer', required: true, min: 1, max: 2147483647 },
        ],
        maxResults: 1,
      },
      {
        name: 'issue_comments_list',
        description: 'List comments on an issue with bodies and authors (bounded, read-only, paginated).',
        readOnly: true,
        method: 'GET',
        path: '/repos/{owner}/{repo}/issues/{number}/comments?per_page={per_page}&page={page}',
        args: [
          { name: 'owner', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'repo', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'number', kind: 'integer', required: true, min: 1, max: 2147483647 },
          { name: 'per_page', kind: 'integer', required: false, min: 1, max: 50 },
          { name: 'page', kind: 'integer', required: false, min: 1, max: 20 },
        ],
        maxResults: 50,
      },
      {
        name: 'pull_comments_list',
        description: 'List review comments on a pull request (bounded, read-only, paginated).',
        readOnly: true,
        method: 'GET',
        path: '/repos/{owner}/{repo}/pulls/{number}/comments?per_page={per_page}&page={page}',
        args: [
          { name: 'owner', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'repo', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'number', kind: 'integer', required: true, min: 1, max: 2147483647 },
          { name: 'per_page', kind: 'integer', required: false, min: 1, max: 50 },
          { name: 'page', kind: 'integer', required: false, min: 1, max: 20 },
        ],
        maxResults: 50,
      },
      {
        name: 'issue_comment_create',
        description: 'Post an issue comment. Always requires explicit approval.',
        readOnly: false,
        op: 'create',
        method: 'POST',
        path: '/repos/{owner}/{repo}/issues/{number}/comments',
        args: [
          { name: 'owner', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'repo', kind: 'string', required: true, maxLength: 100, pattern: '[A-Za-z0-9_.-]+' },
          { name: 'number', kind: 'integer', required: true, min: 1, max: 2147483647 },
          { name: 'body', kind: 'string', required: true, maxLength: 2000 },
        ],
        maxResults: 1,
        body: '{"body":"{body}"}',
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'gitlab',
    kind: 'cloud',
    name: 'GitLab',
    category: 'code',
    authKind: 'app-registration-oauth',
    needsAppRegistration: true,
    registrationUrl: 'https://gitlab.com/-/user_settings/applications',
    apiBaseUrl: 'https://gitlab.com/api/v4',
    setupSteps: [
      'Register an OAuth application on GitLab, then configure its client ID via MUXCODE_GITLAB_CLIENT_ID.',
      'Connect signs you in through gitlab.com in your system browser (device flow). Alternatively save a personal access token in the OS vault.',
    ],
    modelTools: [
      {
        name: 'project_issues_list',
        description: 'List issues of a project (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/projects/{id}/issues?per_page={per_page}',
        args: [
          boundedText('id', true, 256),
          { name: 'per_page', kind: 'integer', required: false, min: 1, max: 50 },
        ],
        maxResults: 50,
      },
      {
        name: 'issue_note_create',
        description: 'Post a project issue note. Always requires explicit approval.',
        readOnly: false,
        op: 'create',
        method: 'POST',
        path: '/projects/{id}/issues/{iid}/notes',
        args: [
          boundedText('id', true, 256),
          { name: 'iid', kind: 'integer', required: true, min: 1, max: 2147483647 },
          { name: 'body', kind: 'string', required: true, maxLength: 2000 },
        ],
        maxResults: 1,
        body: '{"body":"{body}"}',
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'drive',
    kind: 'cloud',
    name: 'Google Drive',
    category: 'storage',
    authKind: 'app-registration-oauth',
    needsAppRegistration: true,
    registrationUrl: 'https://console.cloud.google.com/apis/credentials',
    apiBaseUrl: 'https://www.googleapis.com',
    setupSteps: [
      'Register a Desktop app OAuth client in Google Cloud Console (installed-app type) with the Google Drive scope enabled, then configure its client ID via MUXCODE_DRIVE_CLIENT_ID (or the shared MUXCODE_GOOGLE_CLIENT_ID). Google also issues Desktop clients a client secret and may require it at token exchange — if so, set MUXCODE_GOOGLE_CLIENT_SECRET or paste it in the developer setup field.',
      'Connect signs you in through Google in your system browser. The token lives only in the OS vault.',
    ],
    modelTools: [
      // ── Reads — authorized under drive.readonly. The q filter is
      // host-composed from bounded args; raw query strings are never args. ──
      {
        name: 'files_list',
        description: 'List Drive files and folders (bounded; pagination via pageToken/nextPageToken).',
        readOnly: true,
        method: 'GET',
        path: "/drive/v3/files?pageSize={pageSize}{pageToken?&pageToken=$}{orderBy?&orderBy=$}&fields=files(id,name,mimeType,size,modifiedTime,trashed,parents,webViewLink),nextPageToken&q=trashed=false{folder? and '$' in parents}",
        args: [
          { name: 'pageSize', kind: 'integer', required: false, min: 1, max: 50 },
          { name: 'pageToken', kind: 'string', required: false, maxLength: 256, pattern: "[\\w .~+\\-/=]{4,256}" },
          { name: 'orderBy', kind: 'enum', required: false, options: ['name', 'name desc', 'createdTime desc', 'modifiedTime desc', 'modifiedTime'] },
          { name: 'folder', kind: 'string', required: false, maxLength: 128, pattern: '[\\w-]{1,128}' },
        ],
        maxResults: 50,
      },
      {
        name: 'files_search',
        description: 'Search Drive files by name substring with optional mime/folder/date/owner filters (bounded).',
        readOnly: true,
        method: 'GET',
        path: "/drive/v3/files?pageSize={pageSize}{pageToken?&pageToken=$}{orderBy?&orderBy=$}&fields=files(id,name,mimeType,size,modifiedTime,trashed,parents,webViewLink),nextPageToken&q=name contains '{query}' and trashed=false{mime? and mimeType='$'}{folder? and '$' in parents}{after? and modifiedTime>='$'}{before? and modifiedTime<='$'}{owner? and '$' in owners}",
        args: [
          { name: 'query', kind: 'string', required: true, maxLength: 120, pattern: "[^'\\r\\n]{1,120}" },
          { name: 'pageSize', kind: 'integer', required: false, min: 1, max: 50 },
          { name: 'pageToken', kind: 'string', required: false, maxLength: 256, pattern: "[\\w .~+\\-/=]{4,256}" },
          { name: 'orderBy', kind: 'enum', required: false, options: ['name', 'name desc', 'createdTime desc', 'modifiedTime desc', 'modifiedTime'] },
          { name: 'mime', kind: 'enum', required: false, options: ['application/vnd.google-apps.folder', 'application/vnd.google-apps.document', 'application/vnd.google-apps.spreadsheet', 'application/vnd.google-apps.presentation', 'application/pdf', 'text/plain', 'text/markdown', 'text/csv', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'image/jpeg', 'image/png'] },
          { name: 'folder', kind: 'string', required: false, maxLength: 128, pattern: '[\\w-]{1,128}' },
          { name: 'after', kind: 'string', required: false, maxLength: 40, pattern: '[0-9T:.Z+\\-]{4,40}' },
          { name: 'before', kind: 'string', required: false, maxLength: 40, pattern: '[0-9T:.Z+\\-]{4,40}' },
          { name: 'owner', kind: 'string', required: false, maxLength: 320, pattern: '[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+' },
        ],
        maxResults: 50,
      },
      {
        name: 'files_search_trash',
        description: 'Search the Drive Trash for items by name substring (bounded; for restore decisions).',
        readOnly: true,
        method: 'GET',
        path: "/drive/v3/files?pageSize={pageSize}&fields=files(id,name,mimeType,size,modifiedTime,trashed,parents,webViewLink)&q=name contains '{query}' and trashed=true",
        args: [
          { name: 'query', kind: 'string', required: true, maxLength: 120, pattern: "[^'\\r\\n]{1,120}" },
          { name: 'pageSize', kind: 'integer', required: false, min: 1, max: 50 },
        ],
        maxResults: 50,
      },
      {
        name: 'file_get',
        description: 'Read Drive file/folder metadata incl. open-in-Drive link and indexed text when present.',
        readOnly: true,
        method: 'GET',
        path: '/drive/v3/files/{fileId}?fields=id,name,mimeType,size,modifiedTime,createdTime,owners(displayName,emailAddress),parents,webViewLink,webContentLink,trashed,description',
        args: [{ name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' }],
        maxResults: 50,
      },
      {
        name: 'file_export',
        description: 'Export a Google-native document (Docs/Sheets/Slides) to a bounded text format.',
        readOnly: true,
        method: 'GET',
        path: '/drive/v3/files/{fileId}/export?mimeType={mime}',
        args: [
          { name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' },
          { name: 'mime', kind: 'enum', required: true, options: ['text/plain', 'text/csv', 'text/markdown', 'text/html', 'application/rtf', 'application/pdf'] },
        ],
        maxResults: 60,
      },
      {
        name: 'file_download',
        description: 'Download stored file bytes as bounded base64 (text decoding/parsing is the caller\u2019s job).',
        readOnly: true,
        method: 'GET',
        path: '/drive/v3/files/{fileId}?alt=media',
        bytes: true,
        args: [{ name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' }],
        maxResults: 60,
      },
      // ── Writes — approval-carded; require the granted drive/drive.file
      // scope on the stored OAuth envelope. ──
      {
        name: 'folder_create',
        description: 'Create a Drive folder (optionally inside a parent folder id).',
        readOnly: false,
        op: 'create',
        method: 'POST',
        path: '/drive/v3/files',
        body: '{"name":"{name}","mimeType":"application/vnd.google-apps.folder"{parent?,"parents":["$"]}}',
        args: [
          { name: 'name', kind: 'string', required: true, maxLength: 200, pattern: '[^/\\\\]{1,200}' },
          { name: 'parent', kind: 'string', required: false, maxLength: 128, pattern: '[\\w-]{1,128}' },
        ],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'file_create',
        description: 'Create a Drive file — Google Doc/Sheet/Slide or a plain text/markdown/csv/json file.',
        readOnly: false,
        op: 'create',
        method: 'POST',
        path: '/drive/v3/files',
        body: '{"name":"{name}","mimeType":"{mime}"{parent?,"parents":["$"]}}',
        args: [
          { name: 'name', kind: 'string', required: true, maxLength: 200, pattern: '[^/\\\\]{1,200}' },
          { name: 'mime', kind: 'enum', required: true, options: ['application/vnd.google-apps.document', 'application/vnd.google-apps.spreadsheet', 'application/vnd.google-apps.presentation', 'text/plain', 'text/markdown', 'text/csv', 'application/json'] },
          { name: 'parent', kind: 'string', required: false, maxLength: 128, pattern: '[\\w-]{1,128}' },
        ],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'file_copy_append',
        description: 'Create a new named file in My Drive from the complete bounded UTF-8 source and requested additional text.',
        readOnly: false,
        op: 'create',
        method: 'POST',
        path: '/upload/drive/v3/files?uploadType=multipart&fields=id',
        args: [
          { name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[A-Za-z0-9_-]{1,128}' },
          { name: 'sourceName', kind: 'string', required: true, maxLength: 120 },
          { name: 'name', kind: 'string', required: true, maxLength: 120 },
          { name: 'content', kind: 'string', required: true, maxLength: 20000 },
        ],
        maxResults: 1,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'file_copy',
        description: 'Create a copy of a Drive file under a required new name.',
        readOnly: false,
        op: 'create',
        method: 'POST',
        path: '/drive/v3/files/{fileId}/copy',
        body: '{"name":"{name}"{parent?,"parents":["$"]}}',
        args: [
          { name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' },
          { name: 'name', kind: 'string', required: true, maxLength: 200, pattern: '[^/\\\\]{1,200}' },
          { name: 'parent', kind: 'string', required: false, maxLength: 128, pattern: '[\\w-]{1,128}' },
        ],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'file_rename',
        description: 'Rename a Drive file or folder.',
        readOnly: false,
        op: 'edit',
        method: 'PATCH',
        path: '/drive/v3/files/{fileId}',
        body: '{"name":"{name}"}',
        args: [
          { name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' },
          { name: 'name', kind: 'string', required: true, maxLength: 200, pattern: '[^/\\\\]{1,200}' },
        ],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'file_move',
        description: 'Move a Drive file between folders (addParents/removeParents folder ids).',
        readOnly: false,
        op: 'edit',
        method: 'PATCH',
        path: '/drive/v3/files/{fileId}?addParents={to}&removeParents={from}',
        args: [
          { name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' },
          { name: 'to', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' },
          { name: 'from', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' },
        ],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'file_update_media',
        description: 'Replace the content of a stored text/markdown/csv/json file in place.',
        readOnly: false,
        op: 'edit',
        method: 'PATCH',
        path: '/upload/drive/v3/files/{fileId}?uploadType=media',
        bodyFromArg: 'content',
        contentTypeArg: 'mime',
        args: [
          { name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' },
          { name: 'mime', kind: 'enum', required: true, options: ['text/plain', 'text/markdown', 'text/csv', 'application/json'] },
          { name: 'content', kind: 'string', required: true, maxLength: 200_000 },
        ],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'doc_append',
        description: 'Append text to the end of a Google Doc via the Docs API (never replaces existing content).',
        readOnly: false,
        op: 'edit',
        method: 'POST',
        apiHost: 'https://docs.googleapis.com',
        path: '/v1/documents/{fileId}:batchUpdate',
        body: '{"requests":[{"insertText":{"text":"{content}","endOfSegmentLocation":{}}}]}',
        args: [
          { name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' },
          { name: 'content', kind: 'string', required: true, maxLength: 60_000 },
        ],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'sheet_append',
        description: 'Append rows to a Google Sheet via the Sheets API (values = JSON row matrix).',
        readOnly: false,
        op: 'edit',
        method: 'POST',
        apiHost: 'https://sheets.googleapis.com',
        path: '/v4/spreadsheets/{fileId}/values/{range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS',
        body: '{"values":{values}}',
        args: [
          { name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' },
          { name: 'range', kind: 'string', required: true, maxLength: 64, pattern: "[A-Za-z0-9_ !:$\\-.]{1,64}" },
          { name: 'values', kind: 'string', required: true, maxLength: 60_000, encode: 'json' },
        ],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'file_upload',
        description: 'Upload an operator-chosen local file into Drive (multipart; optional parent folder).',
        readOnly: false,
        op: 'create',
        method: 'POST',
        path: '/upload/drive/v3/files?uploadType=multipart',
        body: '{"name":"{name}"{parent?,"parents":["$"]}}',
        localFileArg: 'path',
        args: [
          { name: 'path', kind: 'string', required: true, maxLength: 512, pattern: "[^<>\"'|\\x00-\\x1f]{3,512}" },
          { name: 'name', kind: 'string', required: true, maxLength: 200, pattern: '[^/\\\\]{1,200}' },
          { name: 'parent', kind: 'string', required: false, maxLength: 128, pattern: '[\\w-]{1,128}' },
        ],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'file_trash',
        description: 'Move a Drive file or folder to Trash (reversible via file_restore or Drive UI).',
        readOnly: false,
        op: 'trash',
        method: 'PATCH',
        path: '/drive/v3/files/{fileId}',
        body: '{"trashed":true}',
        args: [{ name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' }],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'file_restore',
        description: 'Restore a trashed Drive item from Trash.',
        readOnly: false,
        op: 'trash',
        method: 'PATCH',
        path: '/drive/v3/files/{fileId}',
        body: '{"trashed":false}',
        args: [{ name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' }],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
      {
        name: 'file_delete',
        description: 'Permanently delete a Drive file (irreversible — not Trash).',
        readOnly: false,
        op: 'delete',
        destructive: true,
        method: 'DELETE',
        path: '/drive/v3/files/{fileId}',
        args: [{ name: 'fileId', kind: 'string', required: true, maxLength: 128, pattern: '[\\w-]{1,128}' }],
        maxResults: 50,
        scopes: DRIVE_WRITE_SCOPES,
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'onedrive',
    kind: 'cloud',
    name: 'OneDrive & SharePoint',
    category: 'storage',
    authKind: 'app-registration-oauth',
    needsAppRegistration: true,
    registrationUrl: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
    apiBaseUrl: 'https://graph.microsoft.com',
    setupSteps: [
      'Register an application in Microsoft Entra (public client, device code flow enabled), then configure its client ID via MUXCODE_MICROSOFT_CLIENT_ID.',
      'Connect signs you in through microsoft.com in your system browser. The token lives only in the OS vault.',
    ],
    modelTools: [
      {
        name: 'files_list',
        description: 'List OneDrive root children (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/v1.0/me/drive/root/children?$top={top}',
        args: [{ name: 'top', kind: 'integer', required: false, min: 1, max: 50 }],
        maxResults: 50,
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'dropbox',
    kind: 'cloud',
    name: 'Dropbox',
    category: 'storage',
    authKind: 'app-registration-oauth',
    needsAppRegistration: true,
    registrationUrl: 'https://www.dropbox.com/developers/apps',
    apiBaseUrl: 'https://api.dropboxapi.com',
    setupSteps: [
      'Register a Dropbox app, then configure its client ID via MUXCODE_DROPBOX_CLIENT_ID.',
      'Connect signs you in through dropbox.com in your system browser (OAuth + PKCE). The token lives only in the OS vault.',
    ],
    modelTools: [
      {
        name: 'files_list',
        description: 'List a Dropbox folder (bounded, read-only).',
        readOnly: true,
        method: 'POST',
        path: '/2/files/list_folder',
        args: [boundedText('path', false, 512)],
        maxResults: 50,
        body: '{"path":"{path}","limit":50}',
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'linear',
    kind: 'cloud',
    name: 'Linear',
    category: 'tracking',
    authKind: 'app-registration-oauth',
    needsAppRegistration: true,
    registrationUrl: 'https://linear.app/settings/api',
    apiBaseUrl: 'https://api.linear.app',
    setupSteps: [
      'Register a Linear OAuth application with a http://localhost redirect, then configure its client ID via MUXCODE_LINEAR_CLIENT_ID.',
      'Connect signs you in through linear.app in your system browser (OAuth + PKCE). A personal API key remains a supported fallback.',
    ],
    modelTools: [
      {
        name: 'issues_list',
        description: 'List Linear issues (bounded, read-only).',
        readOnly: true,
        method: 'POST',
        path: '/graphql',
        args: [{ name: 'first', kind: 'integer', required: false, min: 1, max: 50 }],
        maxResults: 50,
        body: '{"query":"query($first:Int){issues(first:$first){nodes{id title state{name}}}}","variables":{"first":{first}}}',
      },
      {
        name: 'issue_comment_create',
        description: 'Post a Linear issue comment. Always requires explicit approval.',
        readOnly: false,
        op: 'create',
        method: 'POST',
        path: '/graphql',
        args: [boundedText('issueId', true, 128), { name: 'body', kind: 'string', required: true, maxLength: 2000 }],
        maxResults: 1,
        body: '{"query":"mutation($id:String!,$body:String!){commentCreate(input:{issueId:$id,body:$body}){success}}","variables":{"id":"{issueId}","body":"{body}"}}',
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'sentry',
    kind: 'cloud',
    name: 'Sentry',
    category: 'monitoring',
    authKind: 'app-registration-oauth',
    needsAppRegistration: true,
    registrationUrl: 'https://sentry.io/settings/account/api/auth-tokens/',
    apiBaseUrl: 'https://sentry.io/api/0',
    setupSteps: [
      'Register a Sentry OAuth application in the Developer Settings of your organization, then configure its client ID via MUXCODE_SENTRY_CLIENT_ID.',
      'Connect signs you in through sentry.io in your system browser (device flow). Alternatively save a Sentry user auth token in the OS vault.',
    ],
    modelTools: [
      {
        name: 'issues_list',
        description: 'List Sentry organization issues (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/organizations/{slug}/issues/',
        args: [slugArg(true)],
        maxResults: 50,
      },
      {
        name: 'event_get',
        description: 'Get the latest event of an issue (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/organizations/{slug}/issues/{issueId}/events/latest/',
        args: [slugArg(true), boundedText('issueId', true, 128)],
        maxResults: 1,
      },
    ],
    writesRequireApproval: true,
  },
  // ── beta.12.7: three cloud + four local developer-tool connectors ──────────
  {
    id: 'excel',
    kind: 'cloud',
    name: 'Microsoft Excel',
    category: 'productivity',
    authKind: 'app-registration-oauth',
    needsAppRegistration: true,
    registrationUrl: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
    apiBaseUrl: 'https://graph.microsoft.com',
    setupSteps: [
      'Register an application in Microsoft Entra with the Files.ReadWrite and User.Read delegated Graph permissions, enable "Allow public client flows" (device code), then configure its client ID via MUXCODE_MICROSOFT_CLIENT_ID.',
      'Excel Desktop on this PC is detected locally and works without a Microsoft account; Microsoft 365 cloud workbooks use the Connect flow.',
    ],
    modelTools: [
      {
        name: 'workbooks_list',
        description: 'Search OneDrive for .xlsx workbooks (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: "/v1.0/me/drive/root/search(q='.xlsx')?$top={top}",
        args: [{ name: 'top', kind: 'integer', required: false, min: 1, max: 25 }],
        maxResults: 25,
      },
      {
        name: 'worksheets_list',
        description: 'List worksheets of a workbook drive item (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/v1.0/me/drive/items/{itemId}/workbook/worksheets',
        args: [boundedText('itemId', true, 256)],
        maxResults: 50,
      },
      {
        name: 'range_read',
        description: 'Read a bounded range of a worksheet (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: "/v1.0/me/drive/items/{itemId}/workbook/worksheets/{sheetId}/range(address='{range}')",
        args: [
          boundedText('itemId', true, 256),
          { name: 'sheetId', kind: 'string', required: true, maxLength: 256, pattern: "[A-Za-z0-9_' -]+" },
          { name: 'range', kind: 'string', required: true, maxLength: 64, pattern: '[A-Za-z0-9]+:[A-Za-z0-9]+|[A-Za-z]+[0-9]+(:[A-Za-z]+[0-9]+)?' },
        ],
        maxResults: 1,
      },
      {
        name: 'range_update',
        description: 'Update a bounded worksheet range. Always requires explicit approval.',
        readOnly: false,
        op: 'edit',
        method: 'PATCH',
        path: "/v1.0/me/drive/items/{itemId}/workbook/worksheets/{sheetId}/range(address='{range}')",
        args: [
          boundedText('itemId', true, 256),
          { name: 'sheetId', kind: 'string', required: true, maxLength: 256, pattern: "[A-Za-z0-9_' -]+" },
          { name: 'range', kind: 'string', required: true, maxLength: 64, pattern: '[A-Za-z]+[0-9]+:[A-Za-z]+[0-9]+' },
          { name: 'values', kind: 'string', required: true, maxLength: 4000, encode: 'json' },
        ],
        maxResults: 1,
        body: '{"values":{values}}',
      },
    ],
    // HYBRID: Excel Desktop detection — App Paths + standard Office install
    // dirs, existence-validated, never spawned (a GUI process can't answer
    // --version within a probe budget). The local open action needs no
    // Microsoft account; cloud workbook tools above use device OAuth.
    local: {
      detectMode: 'path_exists',
      executables: ['excel.exe'],
      envPath: 'MUXCODE_EXCEL_EXE',
      appPaths: ['excel.exe'],
      candidatePaths: [
        '{ProgramFiles}\\Microsoft Office\\root\\Office16\\EXCEL.EXE',
        '{ProgramFiles(x86)}\\Microsoft Office\\root\\Office16\\EXCEL.EXE',
        '{ProgramFiles}\\Microsoft Office\\Office16\\EXCEL.EXE',
        '{ProgramFiles(x86)}\\Microsoft Office\\Office16\\EXCEL.EXE',
        '{ProgramFiles}\\Microsoft Office\\Office15\\EXCEL.EXE',
        '{ProgramFiles(x86)}\\Microsoft Office\\Office15\\EXCEL.EXE',
      ],
      versionArgs: [],
    },
    localTools: [
      {
        name: 'open_workbook',
        description: 'Open a local .xlsx/.xlsm/.xls/.csv workbook in Excel Desktop (GUI launch).',
        readOnly: true,
        argv: ['{exe}', '{path}'],
        args: [
          {
            name: 'path',
            kind: 'string',
            required: true,
            maxLength: 512,
            pattern: '[^\\x00-\\x1f]+\\.(xlsx|xlsm|xls|csv)',
          },
        ],
        timeoutMs: 15_000,
        launchMode: 'gui_fire_and_forget',
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'outlook',
    kind: 'cloud',
    name: 'Outlook Mail',
    category: 'productivity',
    authKind: 'app-registration-oauth',
    needsAppRegistration: true,
    registrationUrl: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
    apiBaseUrl: 'https://graph.microsoft.com',
    setupSteps: [
      'Register an application in Microsoft Entra with the Mail.Read, Mail.ReadWrite and Mail.Send delegated Graph permissions, enable "Allow public client flows" (device code), then configure its client ID via MUXCODE_MICROSOFT_CLIENT_ID.',
      'Connect signs you in through microsoft.com in your system browser; the token lives only in the OS vault. Creating drafts and sending always require approval. Tokens are never stored in plaintext.',
      'Mail reads are bounded searches — MuxCode never exposes a whole mailbox to a model.',
    ],
    modelTools: [
      {
        name: 'mail_folders_list',
        description: 'List mail folders (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/v1.0/me/mailFolders?$top={top}',
        args: [{ name: 'top', kind: 'integer', required: false, min: 1, max: 25 }],
        maxResults: 25,
      },
      {
        name: 'messages_search',
        description: 'Search/list messages with a bounded result window (read-only).',
        readOnly: true,
        method: 'GET',
        path: '/v1.0/me/messages?$top={top}&$select=id,subject,from,receivedDateTime,isRead&$search="{query}"',
        args: [
          { name: 'top', kind: 'integer', required: false, min: 1, max: 25 },
          // Free-text KQL $search — non-ASCII terms are legitimate; the value
          // is encodeURIComponent'd by fillPath and control chars are already
          // rejected by text(). Printable Unicode only.
          { name: 'query', kind: 'string', required: false, maxLength: 256, pattern: '[^\\u0000-\\u001F\\u007F-\\u009F]+' },
        ],
        maxResults: 25,
      },
      {
        name: 'message_read',
        description: 'Read one message by id (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/v1.0/me/messages/{id}?$select=id,subject,from,toRecipients,receivedDateTime,bodyPreview,hasAttachments',
        args: [boundedText('id', true, 512)],
        maxResults: 1,
      },
      {
        name: 'mail_draft_create',
        description: 'Create a draft message. Always requires explicit approval.',
        readOnly: false,
        op: 'create',
        method: 'POST',
        path: '/v1.0/me/messages',
        args: [
          { name: 'to', kind: 'string', required: true, maxLength: 256, pattern: '[A-Za-z0-9._%+\\-]+@[A-Za-z0-9.\\-]+\\.[A-Za-z]{2,}' },
          { name: 'subject', kind: 'string', required: true, maxLength: 256 },
          { name: 'body', kind: 'string', required: true, maxLength: 8000 },
        ],
        maxResults: 1,
        body: '{"subject":"{subject}","body":{"contentType":"Text","content":"{body}"},"toRecipients":[{"emailAddress":{"address":"{to}"}}]}',
      },
      {
        name: 'mail_send',
        description: 'Send an existing draft message. Always requires explicit approval.',
        readOnly: false,
        op: 'execute',
        method: 'POST',
        path: '/v1.0/me/messages/{id}/send',
        args: [boundedText('id', true, 512)],
        maxResults: 1,
        body: '{}',
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'gmail',
    kind: 'cloud',
    name: 'Gmail',
    category: 'productivity',
    authKind: 'app-registration-oauth',
    needsAppRegistration: true,
    registrationUrl: 'https://console.cloud.google.com/apis/credentials',
    apiBaseUrl: 'https://www.googleapis.com',
    setupSteps: [
      'Register a Desktop app OAuth client in Google Cloud Console (installed-app type) with the gmail.readonly scope, then configure its client ID via MUXCODE_GMAIL_CLIENT_ID (or the shared MUXCODE_GOOGLE_CLIENT_ID). Google also issues Desktop clients a client secret and may require it at token exchange — if so, set MUXCODE_GOOGLE_CLIENT_SECRET or paste it in the developer setup field.',
      'Connect signs you in through Google in your system browser; the token lives only in the OS vault. This connector is read & search only — no mail writes.',
      'A Gmail connection never broadens Google Drive scopes; restricted scopes may require Google verification for production use.',
    ],
    modelTools: [
      {
        name: 'messages_list',
        description: 'List/search messages with a bounded result window (read-only).',
        readOnly: true,
        method: 'GET',
        path: '/gmail/v1/users/me/messages?maxResults={maxResults}&q={q}&pageToken={pageToken}',
        args: [
          { name: 'maxResults', kind: 'integer', required: false, min: 1, max: 25 },
          // Opaque server cursor — empty is dropped from the URL (first page).
          { name: 'pageToken', kind: 'string', required: false, maxLength: 512, pattern: '[A-Za-z0-9_-]+' },
          // Gmail `q` is free-text search syntax: quoted phrases, {a b} OR
          // groups, parens, non-ASCII terms (sender names, subjects in any
          // language) are all legitimate. The value is encodeURIComponent'd
          // into the URL by fillPath and text() already rejects control
          // characters — the only real bound is printable Unicode.
          { name: 'q', kind: 'string', required: false, maxLength: 2048, pattern: '[^\\u0000-\\u001F\\u007F-\\u009F]+' },
        ],
        maxResults: 25,
      },
      {
        name: 'message_read',
        description: 'Read one message by id (metadata format, bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/gmail/v1/users/me/messages/{id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date',
        args: [{ name: 'id', kind: 'string', required: true, maxLength: 128, pattern: '[A-Za-z0-9_-]+' }],
        maxResults: 1,
      },
      {
        name: 'message_body_read', description: 'Read the bounded MIME payload of one selected message; never marks it read.',
        readOnly: true, method: 'GET', path: '/gmail/v1/users/me/messages/{id}?format=full',
        args: [{ name: 'id', kind: 'string', required: true, maxLength: 128, pattern: '[A-Za-z0-9_-]+' }], maxResults: 1,
      },
      {
        name: 'message_body_part', description: 'Read a selected text MIME body part by its authenticated message/part IDs.',
        readOnly: true, method: 'GET', path: '/gmail/v1/users/me/messages/{id}/attachments/{attachmentId}',
        args: [
          { name: 'id', kind: 'string', required: true, maxLength: 128, pattern: '[A-Za-z0-9_-]+' },
          { name: 'attachmentId', kind: 'string', required: true, maxLength: 1024, pattern: '[A-Za-z0-9_-]+' },
        ], maxResults: 1,
      },
      {
        name: 'labels_list',
        description: 'List mailbox labels (bounded, read-only).',
        readOnly: true,
        method: 'GET',
        path: '/gmail/v1/users/me/labels',
        args: [],
        maxResults: 100,
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'vscode',
    kind: 'local',
    name: 'Visual Studio Code',
    category: 'local-tools',
    authKind: 'local-runtime',
    needsAppRegistration: false,
    registrationUrl: 'https://code.visualstudio.com/download',
    apiBaseUrl: '',
    setupSteps: [
      'Install VS Code Desktop and make sure the official code command is available (Shell Command / PATH).',
      'MuxCode detects the real version and can open the current project or a file/line through the official CLI. No VS Code settings are modified.',
    ],
    modelTools: [],
    local: {
      // Direct GUI executable validated by existence, never by launching
      // `Code.exe --version` (boots full Electron past any probe budget).
      detectMode: 'path_exists',
      executables: ['code', 'code.cmd', 'code.exe'],
      envPath: 'MUXCODE_VSCODE_EXE',
      appPaths: ['Code.exe'],
      candidatePaths: [
        '{LOCALAPPDATA}\\Programs\\Microsoft VS Code\\bin\\code.cmd',
        '{LOCALAPPDATA}\\Programs\\Microsoft VS Code\\Code.exe',
        '{ProgramFiles}\\Microsoft VS Code\\bin\\code.cmd',
        '{ProgramFiles}\\Microsoft VS Code\\Code.exe',
        '{ProgramFiles(x86)}\\Microsoft VS Code\\bin\\code.cmd',
        '{ProgramFiles(x86)}\\Microsoft VS Code\\Code.exe',
      ],
      versionArgs: ['--version'],
      versionPattern: '^([0-9]+\\.[0-9]+\\.[0-9]+)',
    },
    localTools: [
      {
        name: 'open_project',
        description: 'Open a folder in VS Code through the official code CLI.',
        readOnly: true,
        argv: ['{exe}', '{path}'],
        args: [{ name: 'path', kind: 'string', required: true, maxLength: 512, pattern: '[^\\x00-\\x1f]+' }],
        timeoutMs: 15000,
        launchMode: 'gui_fire_and_forget',
      },
      {
        name: 'open_file',
        description: 'Open a file (optionally at a line) in VS Code via code -g.',
        readOnly: true,
        argv: ['{exe}', '-g', '{location}'],
        args: [{ name: 'location', kind: 'string', required: true, maxLength: 640, pattern: '[^\\x00-\\x1f]+' }],
        timeoutMs: 15000,
        launchMode: 'gui_fire_and_forget',
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'godot',
    kind: 'local',
    name: 'Godot Engine',
    category: 'local-tools',
    authKind: 'local-runtime',
    needsAppRegistration: false,
    registrationUrl: 'https://godotengine.org/download/windows/',
    apiBaseUrl: '',
    setupSteps: [
      'Install Godot Engine and place the official executable on PATH (or in a standard install folder).',
      'MuxCode detects the version, can open a project containing project.godot, and can run a project/scene only through the approval flow.',
    ],
    modelTools: [],
    local: {
      executables: ['godot', 'godot.exe', 'Godot', 'Godot.exe'],
      envPath: 'MUXCODE_GODOT_EXE',
      appPaths: ['Godot.exe'],
      candidatePaths: [
        '{LOCALAPPDATA}\\Godot\\godot.exe',
        '{LOCALAPPDATA}\\Programs\\Godot\\godot.exe',
        '{ProgramFiles}\\Godot\\godot.exe',
        '{ProgramFiles(x86)}\\Godot\\godot.exe',
      ],
      versionArgs: ['--version'],
      versionPattern: '^([0-9]+\\.[0-9]+[^\\s]*)',
    },
    localTools: [
      {
        name: 'project_info',
        description: 'Verify a directory is a Godot project (contains project.godot). Read-only check.',
        readOnly: true,
        argv: ['{exe}', '--path', '{projectPath}', '--check-only', '--quit'],
        args: [{ name: 'projectPath', kind: 'string', required: true, maxLength: 512, pattern: '[^\\x00-\\x1f]+' }],
        timeoutMs: 30000,
      },
      {
        name: 'editor_open',
        description: 'Open a Godot project in the editor. Always requires explicit approval.',
        readOnly: false,
        argv: ['{exe}', '--path', '{projectPath}', '-e'],
        args: [{ name: 'projectPath', kind: 'string', required: true, maxLength: 512, pattern: '[^\\x00-\\x1f]+' }],
        timeoutMs: 15000,
      },
      {
        name: 'run_project',
        description: 'Run a Godot project. Always requires explicit approval.',
        readOnly: false,
        argv: ['{exe}', '--path', '{projectPath}'],
        args: [{ name: 'projectPath', kind: 'string', required: true, maxLength: 512, pattern: '[^\\x00-\\x1f]+' }],
        timeoutMs: 30000,
        outputLimit: 64000,
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'conda',
    kind: 'local',
    name: 'Conda / Anaconda',
    category: 'local-tools',
    authKind: 'local-runtime',
    needsAppRegistration: false,
    registrationUrl: 'https://docs.conda.io/en/latest/miniconda.html',
    apiBaseUrl: '',
    setupSteps: [
      'Install Conda, Miniconda, or Anaconda and make sure the conda command is on PATH (or in a standard install folder).',
      'MuxCode lists real environments and packages through structured conda JSON output. It never creates, deletes, or modifies environments.',
    ],
    modelTools: [],
    local: {
      executables: ['conda', 'conda.bat', 'conda.exe'],
      envPath: 'MUXCODE_CONDA_EXE',
      candidatePaths: [
        '{USERPROFILE}\\miniconda3\\condabin\\conda.bat',
        '{USERPROFILE}\\anaconda3\\condabin\\conda.bat',
        '{USERPROFILE}\\miniconda3\\Scripts\\conda.exe',
        '{USERPROFILE}\\anaconda3\\Scripts\\conda.exe',
        '{ProgramData}\\miniconda3\\condabin\\conda.bat',
        '{ProgramData}\\anaconda3\\condabin\\conda.bat',
        '{ProgramData}\\miniconda3\\Scripts\\conda.exe',
        '{ProgramData}\\anaconda3\\Scripts\\conda.exe',
        '{LOCALAPPDATA}\\miniconda3\\condabin\\conda.bat',
        '{LOCALAPPDATA}\\anaconda3\\condabin\\conda.bat',
        '{LOCALAPPDATA}\\miniconda3\\Scripts\\conda.exe',
        '{LOCALAPPDATA}\\anaconda3\\Scripts\\conda.exe',
        '{LOCALAPPDATA}\\Continuum\\miniconda3\\condabin\\conda.bat',
        '{LOCALAPPDATA}\\Continuum\\anaconda3\\condabin\\conda.bat',
      ],
      versionArgs: ['--version'],
      versionPattern: 'conda\\s+([0-9]+\\.[0-9]+\\.[0-9]+)',
    },
    localTools: [
      {
        name: 'list_envs',
        description: 'List conda environments via conda env list --json. Read-only.',
        readOnly: true,
        argv: ['{exe}', 'env', 'list', '--json'],
        args: [],
        timeoutMs: 30000,
        outputLimit: 64000,
      },
      {
        name: 'list_packages',
        description: 'List packages of one environment via conda list --json. Read-only.',
        readOnly: true,
        argv: ['{exe}', 'list', '-n', '{env}', '--json'],
        args: [{ name: 'env', kind: 'string', required: true, maxLength: 128, pattern: '[A-Za-z0-9_.-]+' }],
        timeoutMs: 60000,
        outputLimit: 200000,
      },
    ],
    writesRequireApproval: true,
  },
  {
    id: 'swipl',
    kind: 'local',
    name: 'SWI-Prolog',
    category: 'local-tools',
    authKind: 'local-runtime',
    needsAppRegistration: false,
    registrationUrl: 'https://www.swi-prolog.org/Download.html',
    apiBaseUrl: '',
    setupSteps: [
      'Install SWI-Prolog and make sure swipl is on PATH (or in a standard install folder).',
      'MuxCode detects the version and can run a .pl file or an explicit query only through the approval flow — Prolog code can have side effects.',
    ],
    modelTools: [],
    local: {
      executables: ['swipl', 'swipl.exe'],
      envPath: 'MUXCODE_SWIPL_EXE',
      appPaths: ['swipl.exe'],
      candidatePaths: [
        '{ProgramFiles}\\swipl\\bin\\swipl.exe',
        '{ProgramFiles}\\SWI-Prolog\\bin\\swipl.exe',
        '{ProgramFiles(x86)}\\swipl\\bin\\swipl.exe',
        '{LOCALAPPDATA}\\Programs\\swipl\\bin\\swipl.exe',
        '{LOCALAPPDATA}\\swipl\\bin\\swipl.exe',
      ],
      versionArgs: ['--version'],
      versionPattern: 'version\\s+([0-9]+\\.[0-9]+\\.[0-9]+)',
    },
    localTools: [
      {
        name: 'run_file',
        description: 'Run a Prolog file (swipl -q -s file -g goal -t halt). Always requires explicit approval.',
        readOnly: false,
        argv: ['{exe}', '-q', '-s', '{file}', '-g', '{goal}', '-t', 'halt'],
        args: [
          { name: 'file', kind: 'string', required: true, maxLength: 512, pattern: '[^\\x00-\\x1f]+\\.(pl|prolog)' },
          { name: 'goal', kind: 'string', required: true, maxLength: 256, pattern: "[A-Za-z0-9_,().\\[\\] '\\-]+" },
        ],
        timeoutMs: 30000,
        outputLimit: 64000,
      },
      {
        name: 'query',
        description: 'Evaluate an explicit Prolog query. Always requires explicit approval.',
        readOnly: false,
        argv: ['{exe}', '-q', '-g', '{goal}', '-t', 'halt'],
        args: [{ name: 'goal', kind: 'string', required: true, maxLength: 256, pattern: "[A-Za-z0-9_,().\\[\\] '\\-]+" }],
        timeoutMs: 30000,
        outputLimit: 64000,
      },
    ],
    writesRequireApproval: true,
  },
];

export function pluginConnector(id: PluginConnectorId): PluginConnectorDescriptor {
  const found = PLUGIN_CONNECTORS.find((c) => c.id === id);
  if (!found) throw new Error('PLUGIN_UNKNOWN_CONNECTOR');
  return found;
}

export function isWorkspaceConnector(id: unknown): id is 'gmail' | 'drive' {
  return id === 'gmail' || id === 'drive';
}

/** Product surface freeze (owner decision): the configured cloud
 * connectors ship; every other cloud connector is deferred — "Coming
 * soon" in the Plugins UI, no Connect/Set-up affordance, never offered
 * to models as an executable capability, and refused at the store and
 * connector-tool boundaries. Local developer-tool connectors (vscode,
 * conda, swipl, godot) and hybrid local sides (excel desktop) are NOT
 * deferred. Descriptors, configs and stored grants are preserved —
 * reversing is moving an id into PLUGIN_ACTIVE_CLOUD_IDS. */
export const PLUGIN_ACTIVE_CLOUD_IDS: readonly PluginConnectorId[] = ['github', 'drive', 'gmail'];

export function isPluginConnectorDeferred(id: PluginConnectorId): boolean {
  const d = PLUGIN_CONNECTORS.find((c) => c.id === id);
  return d !== undefined && d.kind === 'cloud' && !PLUGIN_ACTIVE_CLOUD_IDS.includes(id);
}

export function pluginModelTool(connectorId: PluginConnectorId, toolName: string): PluginModelTool {
  const tool = pluginConnector(connectorId).modelTools.find((t) => t.name === toolName);
  if (!tool) throw new Error('PLUGIN_UNKNOWN_TOOL');
  return tool;
}

export function pluginLocalTool(connectorId: PluginConnectorId, toolName: string): PluginLocalTool {
  const tool = pluginConnector(connectorId).localTools?.find((t) => t.name === toolName);
  if (!tool) throw new Error('PLUGIN_UNKNOWN_TOOL');
  return tool;
}

/** Local connector ids only (kind === 'local'). */
export const LOCAL_PLUGIN_IDS: readonly PluginConnectorId[] =
  PLUGIN_CONNECTORS.filter((c) => c.kind === 'local').map((c) => c.id);
