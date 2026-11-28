"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// apps/desktop/src/main/providers/core.test.ts
var import_node_test = require("node:test");
var import_strict = __toESM(require("node:assert/strict"), 1);

// apps/desktop/src/main/providers/core.ts
var import_node_crypto = require("node:crypto");

// apps/desktop/src/main/rich-output-hint.ts
var RICH_OUTPUT_HINT = "MuxCode display format: when a chart is requested, use a mux-chart JSON fence with version:1, type:bar|line|area, xKey, series:[{key,label}], data:[rows], and optional title/xLabel/yLabel. Use finite numeric values or null for gaps, at most 6 series and 200 rows; no code, HTML, or styling. Markdown tables and Mermaid flowchart/sequenceDiagram fences are also supported. Do not invent measurements.";
function richOutputInput(text) {
  return /\b(chart|graph|plot|diagram)\b/i.test(text) && !text.includes(RICH_OUTPUT_HINT) ? `${text}

[Display guidance]
${RICH_OUTPUT_HINT}` : text;
}

// packages/shared-contracts/dist/providers.js
function sameProviderScope(a, b) {
  return a.providerId === b.providerId && a.connectionId === b.connectionId && a.generation === b.generation && a.runtimeId === b.runtimeId && a.accountId === b.accountId;
}
function modelIdentity(m) {
  return JSON.stringify([
    m.providerId,
    m.connectionId,
    m.accountId,
    m.generation,
    m.runtimeId,
    m.modelId
  ]);
}

// packages/shared-contracts/dist/plugin-connectors.js
function slugArg(required = true) {
  return { name: "slug", kind: "string", required, maxLength: 100, pattern: "[A-Za-z0-9_.-]+" };
}
function boundedText(name, required, maxLength) {
  return { name, kind: "string", required, maxLength };
}
var PLUGIN_CONNECTORS = [
  {
    id: "github",
    kind: "cloud",
    name: "GitHub Workspace",
    category: "code",
    authKind: "api-token",
    needsAppRegistration: true,
    registrationUrl: "https://github.com/settings/tokens",
    apiBaseUrl: "https://api.github.com",
    setupSteps: [
      "Create a personal access token on GitHub (Settings > Developer settings > Personal access tokens), then save it below.",
      "The token lives only in the OS vault. Public repository reads also work without a saved token."
    ],
    modelTools: [
      {
        name: "repo_issues_list",
        description: "List issues of a public repository (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/repos/{owner}/{repo}/issues?per_page={per_page}",
        args: [
          { name: "owner", kind: "string", required: true, maxLength: 100, pattern: "[A-Za-z0-9_.-]+" },
          { name: "repo", kind: "string", required: true, maxLength: 100, pattern: "[A-Za-z0-9_.-]+" },
          { name: "per_page", kind: "integer", required: false, min: 1, max: 50 }
        ],
        maxResults: 50
      },
      {
        name: "repo_pull_get",
        description: "Get one pull request by number (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/repos/{owner}/{repo}/pulls/{number}",
        args: [
          { name: "owner", kind: "string", required: true, maxLength: 100, pattern: "[A-Za-z0-9_.-]+" },
          { name: "repo", kind: "string", required: true, maxLength: 100, pattern: "[A-Za-z0-9_.-]+" },
          { name: "number", kind: "integer", required: true, min: 1, max: 2147483647 }
        ],
        maxResults: 1
      },
      {
        name: "issue_comment_create",
        description: "Post an issue comment. Always requires explicit approval.",
        readOnly: false,
        method: "POST",
        path: "/repos/{owner}/{repo}/issues/{number}/comments",
        args: [
          { name: "owner", kind: "string", required: true, maxLength: 100, pattern: "[A-Za-z0-9_.-]+" },
          { name: "repo", kind: "string", required: true, maxLength: 100, pattern: "[A-Za-z0-9_.-]+" },
          { name: "number", kind: "integer", required: true, min: 1, max: 2147483647 },
          { name: "body", kind: "string", required: true, maxLength: 2e3 }
        ],
        maxResults: 1,
        body: '{"body":"{body}"}'
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "gitlab",
    kind: "cloud",
    name: "GitLab",
    category: "code",
    authKind: "app-registration-oauth",
    needsAppRegistration: true,
    registrationUrl: "https://docs.gitlab.com/ee/integration/oauth_provider.html",
    apiBaseUrl: "https://gitlab.com/api/v4",
    setupSteps: [
      "Register an OAuth application on GitLab, then save its client ID here.",
      "Save a personal access token in the OS vault. Tokens are never stored in plaintext."
    ],
    modelTools: [
      {
        name: "project_issues_list",
        description: "List issues of a project (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/projects/{id}/issues?per_page={per_page}",
        args: [
          boundedText("id", true, 256),
          { name: "per_page", kind: "integer", required: false, min: 1, max: 50 }
        ],
        maxResults: 50
      },
      {
        name: "issue_note_create",
        description: "Post a project issue note. Always requires explicit approval.",
        readOnly: false,
        method: "POST",
        path: "/projects/{id}/issues/{iid}/notes",
        args: [
          boundedText("id", true, 256),
          { name: "iid", kind: "integer", required: true, min: 1, max: 2147483647 },
          { name: "body", kind: "string", required: true, maxLength: 2e3 }
        ],
        maxResults: 1,
        body: '{"body":"{body}"}'
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "drive",
    kind: "cloud",
    name: "Google Drive",
    category: "storage",
    authKind: "app-registration-oauth",
    needsAppRegistration: true,
    registrationUrl: "https://console.cloud.google.com/apis/credentials",
    apiBaseUrl: "https://www.googleapis.com",
    setupSteps: [
      "Register an OAuth client in Google Cloud Console, then save its client ID here.",
      "Save the access token in the OS vault. Tokens are never stored in plaintext."
    ],
    modelTools: [
      {
        name: "files_list",
        description: "List Drive files (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/drive/v3/files?pageSize={pageSize}&fields=files(id,name,mimeType)",
        args: [{ name: "pageSize", kind: "integer", required: false, min: 1, max: 50 }],
        maxResults: 50
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "onedrive",
    kind: "cloud",
    name: "OneDrive & SharePoint",
    category: "storage",
    authKind: "app-registration-oauth",
    needsAppRegistration: true,
    registrationUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
    apiBaseUrl: "https://graph.microsoft.com",
    setupSteps: [
      "Register an application in Microsoft Entra, then save its client ID here.",
      "Save the access token in the OS vault. Tokens are never stored in plaintext."
    ],
    modelTools: [
      {
        name: "files_list",
        description: "List OneDrive root children (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/v1.0/me/drive/root/children?$top={top}",
        args: [{ name: "top", kind: "integer", required: false, min: 1, max: 50 }],
        maxResults: 50
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "dropbox",
    kind: "cloud",
    name: "Dropbox",
    category: "storage",
    authKind: "app-registration-oauth",
    needsAppRegistration: true,
    registrationUrl: "https://www.dropbox.com/developers/apps",
    apiBaseUrl: "https://api.dropboxapi.com",
    setupSteps: [
      "Register a Dropbox app, then save its client ID here.",
      "Save the access token in the OS vault. Tokens are never stored in plaintext."
    ],
    modelTools: [
      {
        name: "files_list",
        description: "List a Dropbox folder (bounded, read-only).",
        readOnly: true,
        method: "POST",
        path: "/2/files/list_folder",
        args: [boundedText("path", false, 512)],
        maxResults: 50,
        body: '{"path":"{path}","limit":50}'
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "linear",
    kind: "cloud",
    name: "Linear",
    category: "tracking",
    authKind: "api-token",
    needsAppRegistration: true,
    registrationUrl: "https://linear.app/settings/api",
    apiBaseUrl: "https://api.linear.app",
    setupSteps: [
      "Create a Linear API key, then save it in the OS vault. Keys are never stored in plaintext."
    ],
    modelTools: [
      {
        name: "issues_list",
        description: "List Linear issues (bounded, read-only).",
        readOnly: true,
        method: "POST",
        path: "/graphql",
        args: [{ name: "first", kind: "integer", required: false, min: 1, max: 50 }],
        maxResults: 50,
        body: '{"query":"query($first:Int){issues(first:$first){nodes{id title state{name}}}}","variables":{"first":{first}}}'
      },
      {
        name: "issue_comment_create",
        description: "Post a Linear issue comment. Always requires explicit approval.",
        readOnly: false,
        method: "POST",
        path: "/graphql",
        args: [boundedText("issueId", true, 128), { name: "body", kind: "string", required: true, maxLength: 2e3 }],
        maxResults: 1,
        body: '{"query":"mutation($id:String!,$body:String!){commentCreate(input:{issueId:$id,body:$body}){success}}","variables":{"id":"{issueId}","body":"{body}"}}'
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "sentry",
    kind: "cloud",
    name: "Sentry",
    category: "monitoring",
    authKind: "api-token",
    needsAppRegistration: true,
    registrationUrl: "https://sentry.io/settings/account/api/auth-tokens/",
    apiBaseUrl: "https://sentry.io/api/0",
    setupSteps: [
      "Create a Sentry user auth token, then save it in the OS vault. Tokens are never stored in plaintext."
    ],
    modelTools: [
      {
        name: "issues_list",
        description: "List Sentry organization issues (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/organizations/{slug}/issues/",
        args: [slugArg(true)],
        maxResults: 50
      },
      {
        name: "event_get",
        description: "Get the latest event of an issue (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/organizations/{slug}/issues/{issueId}/events/latest/",
        args: [slugArg(true), boundedText("issueId", true, 128)],
        maxResults: 1
      }
    ],
    writesRequireApproval: true
  },
  // ── beta.12.7: three cloud + four local developer-tool connectors ──────────
  {
    id: "excel",
    kind: "cloud",
    name: "Microsoft Excel",
    category: "productivity",
    authKind: "app-registration-oauth",
    needsAppRegistration: true,
    registrationUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
    apiBaseUrl: "https://graph.microsoft.com",
    setupSteps: [
      "Register an application in Microsoft Entra with the Files.Read and Sites.Read.All Graph permissions, then save its client ID here.",
      "Save the access token in the OS vault. Workbook writes need Files.ReadWrite and always require approval. Tokens are never stored in plaintext.",
      "Only .xlsx workbooks stored in OneDrive or SharePoint are reachable through Microsoft Graph; local desktop Excel files are not automated."
    ],
    modelTools: [
      {
        name: "workbooks_list",
        description: "Search OneDrive for .xlsx workbooks (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/v1.0/me/drive/root/search(q='.xlsx')?$top={top}",
        args: [{ name: "top", kind: "integer", required: false, min: 1, max: 25 }],
        maxResults: 25
      },
      {
        name: "worksheets_list",
        description: "List worksheets of a workbook drive item (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/v1.0/me/drive/items/{itemId}/workbook/worksheets",
        args: [boundedText("itemId", true, 256)],
        maxResults: 50
      },
      {
        name: "range_read",
        description: "Read a bounded range of a worksheet (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/v1.0/me/drive/items/{itemId}/workbook/worksheets/{sheetId}/range(address='{range}')",
        args: [
          boundedText("itemId", true, 256),
          { name: "sheetId", kind: "string", required: true, maxLength: 256, pattern: "[A-Za-z0-9_' -]+" },
          { name: "range", kind: "string", required: true, maxLength: 64, pattern: "[A-Za-z0-9]+:[A-Za-z0-9]+|[A-Za-z]+[0-9]+(:[A-Za-z]+[0-9]+)?" }
        ],
        maxResults: 1
      },
      {
        name: "range_update",
        description: "Update a bounded worksheet range. Always requires explicit approval.",
        readOnly: false,
        method: "PATCH",
        path: "/v1.0/me/drive/items/{itemId}/workbook/worksheets/{sheetId}/range(address='{range}')",
        args: [
          boundedText("itemId", true, 256),
          { name: "sheetId", kind: "string", required: true, maxLength: 256, pattern: "[A-Za-z0-9_' -]+" },
          { name: "range", kind: "string", required: true, maxLength: 64, pattern: "[A-Za-z]+[0-9]+:[A-Za-z]+[0-9]+" },
          { name: "values", kind: "string", required: true, maxLength: 4e3, encode: "json" }
        ],
        maxResults: 1,
        body: '{"values":{values}}'
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "outlook",
    kind: "cloud",
    name: "Outlook Mail",
    category: "productivity",
    authKind: "app-registration-oauth",
    needsAppRegistration: true,
    registrationUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
    apiBaseUrl: "https://graph.microsoft.com",
    setupSteps: [
      "Register an application in Microsoft Entra with the Mail.Read Graph permission, then save its client ID here.",
      "Save the access token in the OS vault. Creating drafts needs Mail.ReadWrite; sending needs Mail.Send and always requires approval. Tokens are never stored in plaintext.",
      "Mail reads are bounded searches \u2014 MuxCode never exposes a whole mailbox to a model."
    ],
    modelTools: [
      {
        name: "mail_folders_list",
        description: "List mail folders (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/v1.0/me/mailFolders?$top={top}",
        args: [{ name: "top", kind: "integer", required: false, min: 1, max: 25 }],
        maxResults: 25
      },
      {
        name: "messages_search",
        description: "Search/list messages with a bounded result window (read-only).",
        readOnly: true,
        method: "GET",
        path: '/v1.0/me/messages?$top={top}&$select=id,subject,from,receivedDateTime,isRead&$search="{query}"',
        args: [
          { name: "top", kind: "integer", required: false, min: 1, max: 25 },
          { name: "query", kind: "string", required: false, maxLength: 256, pattern: "[A-Za-z0-9 .@_-]+" }
        ],
        maxResults: 25
      },
      {
        name: "message_read",
        description: "Read one message by id (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/v1.0/me/messages/{id}?$select=id,subject,from,toRecipients,receivedDateTime,bodyPreview,hasAttachments",
        args: [boundedText("id", true, 512)],
        maxResults: 1
      },
      {
        name: "mail_draft_create",
        description: "Create a draft message. Always requires explicit approval.",
        readOnly: false,
        method: "POST",
        path: "/v1.0/me/messages",
        args: [
          { name: "to", kind: "string", required: true, maxLength: 256, pattern: "[A-Za-z0-9._%+\\-]+@[A-Za-z0-9.\\-]+\\.[A-Za-z]{2,}" },
          { name: "subject", kind: "string", required: true, maxLength: 256 },
          { name: "body", kind: "string", required: true, maxLength: 8e3 }
        ],
        maxResults: 1,
        body: '{"subject":"{subject}","body":{"contentType":"Text","content":"{body}"},"toRecipients":[{"emailAddress":{"address":"{to}"}}]}'
      },
      {
        name: "mail_send",
        description: "Send an existing draft message. Always requires explicit approval.",
        readOnly: false,
        method: "POST",
        path: "/v1.0/me/messages/{id}/send",
        args: [boundedText("id", true, 512)],
        maxResults: 1,
        body: "{}"
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "gmail",
    kind: "cloud",
    name: "Gmail",
    category: "productivity",
    authKind: "app-registration-oauth",
    needsAppRegistration: true,
    registrationUrl: "https://console.cloud.google.com/apis/credentials",
    apiBaseUrl: "https://www.googleapis.com",
    setupSteps: [
      "Register a Desktop-app OAuth client in Google Cloud Console with the gmail.readonly scope, then save its client ID here.",
      "Save the access token in the OS vault. Drafts need gmail.compose; sending always requires approval. Tokens are never stored in plaintext.",
      "A Gmail connection never broadens Google Drive scopes; restricted scopes may require Google verification for production use."
    ],
    modelTools: [
      {
        name: "messages_list",
        description: "List/search messages with a bounded result window (read-only).",
        readOnly: true,
        method: "GET",
        path: "/gmail/v1/users/me/messages?maxResults={maxResults}&q={q}",
        args: [
          { name: "maxResults", kind: "integer", required: false, min: 1, max: 25 },
          { name: "q", kind: "string", required: false, maxLength: 256, pattern: "[A-Za-z0-9 .@:_/-]+" }
        ],
        maxResults: 25
      },
      {
        name: "message_read",
        description: "Read one message by id (metadata format, bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/gmail/v1/users/me/messages/{id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date",
        args: [{ name: "id", kind: "string", required: true, maxLength: 128, pattern: "[A-Za-z0-9_-]+" }],
        maxResults: 1
      },
      {
        name: "labels_list",
        description: "List mailbox labels (bounded, read-only).",
        readOnly: true,
        method: "GET",
        path: "/gmail/v1/users/me/labels",
        args: [],
        maxResults: 100
      },
      {
        name: "draft_create",
        description: "Create a draft from a caller-supplied RFC 822 message. Always requires explicit approval.",
        readOnly: false,
        method: "POST",
        path: "/gmail/v1/users/me/drafts",
        args: [
          { name: "raw", kind: "string", required: true, maxLength: 12e3, encode: "base64url" }
        ],
        maxResults: 1,
        body: '{"message":{"raw":"{raw}"}}'
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "vscode",
    kind: "local",
    name: "Visual Studio Code",
    category: "local-tools",
    authKind: "local-runtime",
    needsAppRegistration: false,
    registrationUrl: "https://code.visualstudio.com/download",
    apiBaseUrl: "",
    setupSteps: [
      "Install VS Code Desktop and make sure the official code command is available (Shell Command / PATH).",
      "MuxCode detects the real version and can open the current project or a file/line through the official CLI. No VS Code settings are modified."
    ],
    modelTools: [],
    local: {
      // Direct GUI executable validated by existence, never by launching
      // `Code.exe --version` (boots full Electron past any probe budget).
      detectMode: "path_exists",
      executables: ["code", "code.cmd", "code.exe"],
      envPath: "MUXCODE_VSCODE_EXE",
      appPaths: ["Code.exe"],
      candidatePaths: [
        "{LOCALAPPDATA}\\Programs\\Microsoft VS Code\\bin\\code.cmd",
        "{LOCALAPPDATA}\\Programs\\Microsoft VS Code\\Code.exe",
        "{ProgramFiles}\\Microsoft VS Code\\bin\\code.cmd",
        "{ProgramFiles}\\Microsoft VS Code\\Code.exe",
        "{ProgramFiles(x86)}\\Microsoft VS Code\\bin\\code.cmd",
        "{ProgramFiles(x86)}\\Microsoft VS Code\\Code.exe"
      ],
      versionArgs: ["--version"],
      versionPattern: "^([0-9]+\\.[0-9]+\\.[0-9]+)"
    },
    localTools: [
      {
        name: "open_project",
        description: "Open a folder in VS Code through the official code CLI.",
        readOnly: true,
        argv: ["{exe}", "{path}"],
        args: [{ name: "path", kind: "string", required: true, maxLength: 512, pattern: "[^\\x00-\\x1f]+" }],
        timeoutMs: 15e3,
        launchMode: "gui_fire_and_forget"
      },
      {
        name: "open_file",
        description: "Open a file (optionally at a line) in VS Code via code -g.",
        readOnly: true,
        argv: ["{exe}", "-g", "{location}"],
        args: [{ name: "location", kind: "string", required: true, maxLength: 640, pattern: "[^\\x00-\\x1f]+" }],
        timeoutMs: 15e3,
        launchMode: "gui_fire_and_forget"
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "godot",
    kind: "local",
    name: "Godot Engine",
    category: "local-tools",
    authKind: "local-runtime",
    needsAppRegistration: false,
    registrationUrl: "https://godotengine.org/download",
    apiBaseUrl: "",
    setupSteps: [
      "Install Godot Engine and place the official executable on PATH (or in a standard install folder).",
      "MuxCode detects the version, can open a project containing project.godot, and can run a project/scene only through the approval flow."
    ],
    modelTools: [],
    local: {
      executables: ["godot", "godot.exe", "Godot", "Godot.exe"],
      envPath: "MUXCODE_GODOT_EXE",
      appPaths: ["Godot.exe"],
      candidatePaths: [
        "{LOCALAPPDATA}\\Godot\\godot.exe",
        "{LOCALAPPDATA}\\Programs\\Godot\\godot.exe",
        "{ProgramFiles}\\Godot\\godot.exe",
        "{ProgramFiles(x86)}\\Godot\\godot.exe"
      ],
      versionArgs: ["--version"],
      versionPattern: "^([0-9]+\\.[0-9]+[^\\s]*)"
    },
    localTools: [
      {
        name: "project_info",
        description: "Verify a directory is a Godot project (contains project.godot). Read-only check.",
        readOnly: true,
        argv: ["{exe}", "--path", "{projectPath}", "--check-only", "--quit"],
        args: [{ name: "projectPath", kind: "string", required: true, maxLength: 512, pattern: "[^\\x00-\\x1f]+" }],
        timeoutMs: 3e4
      },
      {
        name: "editor_open",
        description: "Open a Godot project in the editor. Always requires explicit approval.",
        readOnly: false,
        argv: ["{exe}", "--path", "{projectPath}", "-e"],
        args: [{ name: "projectPath", kind: "string", required: true, maxLength: 512, pattern: "[^\\x00-\\x1f]+" }],
        timeoutMs: 15e3
      },
      {
        name: "run_project",
        description: "Run a Godot project. Always requires explicit approval.",
        readOnly: false,
        argv: ["{exe}", "--path", "{projectPath}"],
        args: [{ name: "projectPath", kind: "string", required: true, maxLength: 512, pattern: "[^\\x00-\\x1f]+" }],
        timeoutMs: 3e4,
        outputLimit: 64e3
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "conda",
    kind: "local",
    name: "Conda / Anaconda",
    category: "local-tools",
    authKind: "local-runtime",
    needsAppRegistration: false,
    registrationUrl: "https://docs.conda.io/projects/conda/en/latest/",
    apiBaseUrl: "",
    setupSteps: [
      "Install Conda, Miniconda, or Anaconda and make sure the conda command is on PATH (or in a standard install folder).",
      "MuxCode lists real environments and packages through structured conda JSON output. It never creates, deletes, or modifies environments."
    ],
    modelTools: [],
    local: {
      executables: ["conda", "conda.bat", "conda.exe"],
      envPath: "MUXCODE_CONDA_EXE",
      candidatePaths: [
        "{USERPROFILE}\\miniconda3\\condabin\\conda.bat",
        "{USERPROFILE}\\anaconda3\\condabin\\conda.bat",
        "{USERPROFILE}\\miniconda3\\Scripts\\conda.exe",
        "{USERPROFILE}\\anaconda3\\Scripts\\conda.exe",
        "{ProgramData}\\miniconda3\\condabin\\conda.bat",
        "{ProgramData}\\anaconda3\\condabin\\conda.bat",
        "{ProgramData}\\miniconda3\\Scripts\\conda.exe",
        "{ProgramData}\\anaconda3\\Scripts\\conda.exe",
        "{LOCALAPPDATA}\\miniconda3\\condabin\\conda.bat",
        "{LOCALAPPDATA}\\anaconda3\\condabin\\conda.bat",
        "{LOCALAPPDATA}\\miniconda3\\Scripts\\conda.exe",
        "{LOCALAPPDATA}\\anaconda3\\Scripts\\conda.exe",
        "{LOCALAPPDATA}\\Continuum\\miniconda3\\condabin\\conda.bat",
        "{LOCALAPPDATA}\\Continuum\\anaconda3\\condabin\\conda.bat"
      ],
      versionArgs: ["--version"],
      versionPattern: "conda\\s+([0-9]+\\.[0-9]+\\.[0-9]+)"
    },
    localTools: [
      {
        name: "list_envs",
        description: "List conda environments via conda env list --json. Read-only.",
        readOnly: true,
        argv: ["{exe}", "env", "list", "--json"],
        args: [],
        timeoutMs: 3e4,
        outputLimit: 64e3
      },
      {
        name: "list_packages",
        description: "List packages of one environment via conda list --json. Read-only.",
        readOnly: true,
        argv: ["{exe}", "list", "-n", "{env}", "--json"],
        args: [{ name: "env", kind: "string", required: true, maxLength: 128, pattern: "[A-Za-z0-9_.-]+" }],
        timeoutMs: 6e4,
        outputLimit: 2e5
      }
    ],
    writesRequireApproval: true
  },
  {
    id: "swipl",
    kind: "local",
    name: "SWI-Prolog",
    category: "local-tools",
    authKind: "local-runtime",
    needsAppRegistration: false,
    registrationUrl: "https://www.swi-prolog.org/Download.html",
    apiBaseUrl: "",
    setupSteps: [
      "Install SWI-Prolog and make sure swipl is on PATH (or in a standard install folder).",
      "MuxCode detects the version and can run a .pl file or an explicit query only through the approval flow \u2014 Prolog code can have side effects."
    ],
    modelTools: [],
    local: {
      executables: ["swipl", "swipl.exe"],
      envPath: "MUXCODE_SWIPL_EXE",
      appPaths: ["swipl.exe"],
      candidatePaths: [
        "{ProgramFiles}\\swipl\\bin\\swipl.exe",
        "{ProgramFiles}\\SWI-Prolog\\bin\\swipl.exe",
        "{ProgramFiles(x86)}\\swipl\\bin\\swipl.exe",
        "{LOCALAPPDATA}\\Programs\\swipl\\bin\\swipl.exe",
        "{LOCALAPPDATA}\\swipl\\bin\\swipl.exe"
      ],
      versionArgs: ["--version"],
      versionPattern: "version\\s+([0-9]+\\.[0-9]+\\.[0-9]+)"
    },
    localTools: [
      {
        name: "run_file",
        description: "Run a Prolog file (swipl -q -s file -g goal -t halt). Always requires explicit approval.",
        readOnly: false,
        argv: ["{exe}", "-q", "-s", "{file}", "-g", "{goal}", "-t", "halt"],
        args: [
          { name: "file", kind: "string", required: true, maxLength: 512, pattern: "[^\\x00-\\x1f]+\\.(pl|prolog)" },
          { name: "goal", kind: "string", required: true, maxLength: 256, pattern: "[A-Za-z0-9_,().\\[\\] '\\-]+" }
        ],
        timeoutMs: 3e4,
        outputLimit: 64e3
      },
      {
        name: "query",
        description: "Evaluate an explicit Prolog query. Always requires explicit approval.",
        readOnly: false,
        argv: ["{exe}", "-q", "-g", "{goal}", "-t", "halt"],
        args: [{ name: "goal", kind: "string", required: true, maxLength: 256, pattern: "[A-Za-z0-9_,().\\[\\] '\\-]+" }],
        timeoutMs: 3e4,
        outputLimit: 64e3
      }
    ],
    writesRequireApproval: true
  }
];
var LOCAL_PLUGIN_IDS = PLUGIN_CONNECTORS.filter((c) => c.kind === "local").map((c) => c.id);

// packages/shared-contracts/dist/safety.js
var PLUGIN_SETUP_URLS = new Set(PLUGIN_CONNECTORS.map((connector) => new URL(connector.registrationUrl).href));

// packages/shared-contracts/dist/bundled-skills.js
var MIT = "MIT (MuxCode)";
function def(id, provider, version, scope, sha256, skmd) {
  return { id, provider, version, source: "MuxCode bundled", license: MIT, scope, skmd, sha256 };
}
var BUNDLED_SKILLS = [
  def("muse-repo-map", "muse", "1.0.0", "All supported models", "2430ae7db0b0d810bb466e6bf2e1c41f2d12ea6e2a7d1b7634b12f1fbe36789a", "---\nname: muse-repo-map\ndescription: Map a repository and its execution boundaries before changing Muse-assisted code.\n---\n# Muse Repo Map\n\nBuild a read-only map of the code relevant to the request.\n\n1. Find the entrypoints and trace their callers, imports, and data contracts.\n2. Identify which modules own validation, persistence, error handling, and tests.\n3. Distinguish authored source from generated files, dependencies, and fixtures.\n4. Report paths, symbols, their roles, and unresolved questions with evidence.\n5. Keep this investigation read-only; do not change code or configuration.\n"),
  def("muse-test-triage", "muse", "1.0.0", "All supported models", "b296e586ebbbc8f529cc20b3a444069144f9347df7a4349c4fb9b8f457ef569b", "---\nname: muse-test-triage\ndescription: Turn test or build failures into a focused, evidence-backed investigation.\n---\n# Muse Test Triage\n\nNarrow the failure before proposing a fix.\n\n1. Record the exact failing command, exit result, and first meaningful error.\n2. Compare the expected and observed behavior using the smallest useful excerpt.\n3. Separate environment problems from product defects using concrete evidence.\n4. Trace the affected assertion and code path; list the cheapest next checks.\n5. Finish with the leading hypothesis and the check that would disprove it.\nDo not edit code as part of triage unless the user also requested a fix.\n"),
  def("muse-focused-review", "muse", "1.0.0", "All supported models", "18d7382345de247460adc610abc5eebb0c5920b685753a4e94edcaef8813d508", "---\nname: muse-focused-review\ndescription: Review a scoped diff for correctness, security, and missing regression coverage.\n---\n# Muse Focused Review\n\nReview the requested change within its stated scope.\n\n1. Read the diff and the callers needed to understand changed behavior.\n2. Check boundary inputs, ownership, error paths, and persisted contracts.\n3. Identify actionable correctness or security defects with file and line evidence.\n4. For each defect, give a concrete trigger and the resulting user impact.\n5. Name missing regression tests and distinguish findings from open questions.\nDo not modify the reviewed files or manufacture findings to fill a quota.\n"),
  def("muse-refactor-safety", "muse", "1.0.0", "All supported models", "c469cc5c3af115ac1822f35247e9b05d1072610142f1139462969881dc0e3e49", "---\nname: muse-refactor-safety\ndescription: Plan a refactor around preserved contracts, incremental changes, and verification.\n---\n# Muse Refactor Safety\n\nDefine a safe refactor before moving implementation.\n\n1. State the public behavior and stored formats that must remain stable.\n2. Map affected symbols, callers, tests, and lifecycle or permission boundaries.\n3. Split the change into small steps with independently verifiable outcomes.\n4. Specify the checks that demonstrate each invariant still holds.\n5. Identify rollback points and separate intentional behavior changes from cleanup.\nAvoid unrelated improvements and preserve existing user work.\n"),
  def("muse-release-readiness", "muse", "1.0.0", "All supported models", "5c7c17a69291e0cae03d42bf1c3e1f3a757ba0b5ee11e6e97b9585a717561346", "---\nname: muse-release-readiness\ndescription: Assess release readiness from actual build, test, package, and review evidence.\n---\n# Muse Release Readiness\n\nAssess the candidate using recorded results and the repository release contract.\n\n1. Identify the exact source revision or dirty-tree fingerprint under review.\n2. Run permitted required checks and record their actual outcomes.\n3. Confirm package contents and provenance against the tested source.\n4. Distinguish failed checks, missing evidence, and acceptance requiring a human.\n5. Report a clear readiness decision with concrete blockers and pending review.\nDo not publish, install, authenticate, or run provider inference without authorization.\n"),
  def("codex-repo-map", "codex", "1.0.0", "All supported models", "65c5b9dc5949c0b1c609652714152365772a63ea51d423d4bfea505d122837f5", `---
name: codex-repo-map
description: Map repository structure, entrypoints, and symbol relationships before changing Codex-driven code.
---
# Codex Repo Map

Build a read-only map of the relevant code before proposing any change.

1. Identify entrypoints: public functions, CLI commands, IPC handlers, and
   request/response boundaries touched by the task.
2. Follow imports and callers at most two levels out; record file paths and
   symbol names, not full file contents.
3. Note ownership: which module owns each contract, and where validation,
   errors, and persistence live.
4. Report: entrypoints, key files with one-line roles, and open questions.
5. Read-only: do not edit code, run migrations, or change configuration.
`),
  def("codex-test-triage", "codex", "1.0.0", "All supported models", "df2426d2aa558a74e3adb3e5089e7415750ecf69dc14d11bfddbab0db9331324", `---
name: codex-test-triage
description: Triage failing tests and errors with concise evidence excerpts and next checks.
---
# Codex Test Triage

Turn a failure into a short, evidence-backed triage note.

1. Quote the failing assertion or error plus the minimal surrounding log
   (roughly 10-20 lines); never paste entire logs.
2. State what was expected versus what was observed, with file and line.
3. List the smallest next checks that would confirm or rule out the cause
   (specific test, flag, or probe), ordered cheapest first.
4. Do not fix the code yet; end with a one-paragraph handoff summary.
`),
  def("codex-focused-review", "codex", "1.0.0", "All supported models", "4d016236c300f4e67bfcc3d8ae5c057617204dfb09aa594a32434ef51f6dd1b3", `---
name: codex-focused-review
description: Review a scoped diff for correctness, security, and regressions with file and line evidence.
---
# Codex Focused Review

Review only the diff in scope; cite file and line for every finding.

1. Correctness: does the change do what its description claims, including
   edge cases and error paths?
2. Security: untrusted input, injection, path traversal, secret handling,
   and permission checks on every new boundary.
3. Regressions: callers, stored formats, IPC shapes, and public contracts
   affected by the change.
4. Verdict per finding: blocker, suggestion, or nit \u2014 each with evidence.
`),
  def("codex-refactor-safety", "codex", "1.0.0", "All supported models", "6ce3488e1bcf2900dc2754edd4263af2176606242dfa7fb2d482f7e204e0a6bf", `---
name: codex-refactor-safety
description: Plan a safe refactor with invariants, affected callers, contracts, and a validation plan.
---
# Codex Refactor Safety

Make refactors boring: invariants first, moves second.

1. State the invariants that must hold before and after (public names,
   stored formats, IPC shapes, error codes).
2. Enumerate affected callers and contracts; mark each keep, update, or
   deprecate.
3. Sequence the work in small independently verifiable steps; no step may
   break the build or existing tests.
4. Define the validation plan: which tests, probes, or checks prove each
   step, and how to roll back.
`),
  def("codex-release-readiness", "codex", "1.0.0", "All supported models", "c54aa49cf5d602b911718d8f44bcbb53d350f75ba26dd042c15de58c6ef7fced", `---
name: codex-release-readiness
description: Check build and release readiness with evidence-backed blockers and missing checks.
---
# Codex Release Readiness

Answer one question with evidence: is this releasable?

1. Run or inspect the required gates: typecheck, focused tests, contracts,
   and packaging checks. Quote actual results, never assumptions.
2. List blockers with the exact failing check and its output excerpt.
3. List missing checks: gates the change needs but the repo does not run.
4. End with ship, ship-with-notes, or do-not-ship plus the reason.
`),
  def("copilot-repo-map", "copilot", "1.0.0", "All supported models", "ad1234d0401dcf467c8b1e946c25418339f2828a20eb08353c057b59feff1be6", `---
name: copilot-repo-map
description: Build a read-only repository and symbol map to ground Copilot-assisted work.
---
# Copilot Repo Map

Ground the work in the actual repository before suggesting changes.

1. Locate the modules, services, and configuration relevant to the task;
   record paths and one-line roles.
2. Map the key symbols (functions, classes, messages) and how they connect
   across files.
3. Flag generated files, vendored code, and test fixtures so they are not
   mistaken for hand-written sources.
4. Read-only: summarize, do not modify.
`),
  def("copilot-pr-review", "copilot", "1.0.0", "All supported models", "276c5b9680740962e4bc564955a6e9b291c5265de3ce9d0b63d5199cfa244493", `---
name: copilot-pr-review
description: Review a pull-request-sized diff with evidence and missing-test notes.
---
# Copilot PR Review

A short, fair review tied to evidence.

1. Summarize what the diff changes and why, in three sentences or fewer.
2. Findings first: correctness and safety issues, each with file, line,
   and a quoted excerpt.
3. Missing tests: name the exact test that should exist for each risky
   behavior, including inputs and expected outcome.
4. Close with approve, comment, or request-changes and the reason.
`),
  def("copilot-issue-to-plan", "copilot", "1.0.0", "All supported models", "01bc9d3915204c319543054a23e6d659c1ce73673df09fed0cb5f0a25678100e", `---
name: copilot-issue-to-plan
description: Turn an issue into a scoped implementation and validation plan without editing code.
---
# Copilot Issue to Plan

Plan the fix; do not apply it.

1. Restate the issue as observable behavior with reproduction steps.
2. Propose the smallest change that fixes the cause, with affected files
   and the reason each must change.
3. Define validation: tests or checks that fail before and pass after,
   plus any manual verification.
4. List what is explicitly out of scope.
`),
  def("copilot-test-failure-triage", "copilot", "1.0.0", "All supported models", "f3c7361c75d6741914c0c46dbbf8fc7dc9d7b1e7aece5dc9813b70377573386e", `---
name: copilot-test-failure-triage
description: Triage build and test failures into evidence and investigation targets.
---
# Copilot Test Failure Triage

Narrow the failure fast.

1. Capture the failing command, exit status, and the first failing
   assertion or error with its file and line.
2. Separate environment failures (missing tools, permissions, network)
   from product failures, with the evidence for each.
3. Name the investigation targets in order: the smallest check that
   confirms each hypothesis.
4. End with the single most likely cause and the check that proves it.
`),
  def("copilot-doc-sync", "copilot", "1.0.0", "All supported models", "b3394cf15bea47a2ac7c91639d2598527edc091ca9ce05fcd2ddce95dc46354c", `---
name: copilot-doc-sync
description: Assess documentation impact of a change and plan scoped doc updates.
---
# Copilot Doc Sync

Keep docs honest about the code.

1. List user-facing behaviors the change alters, adds, or removes.
2. For each, name the document that must change and the exact section.
3. Draft the scoped update as insertions and deletions, not a rewrite.
4. Flag versioned or translated content that needs separate handling.
`)
];

// packages/shared-contracts/dist/index.js
var PROJECT_ICON_CHOICES = [
  "folder",
  "code",
  "terminal",
  "web",
  "server",
  "database",
  "cube",
  "layers",
  "git",
  "package",
  "mobile",
  "desktop",
  "game",
  "robot",
  "intelligence",
  "lab",
  "book",
  "document",
  "design",
  "shield",
  "launch"
];
var LEGACY_PROJECT_ICONS = [
  "globe",
  "spark",
  "flask",
  "puzzle",
  "gamepad",
  "camera",
  "wrench",
  "chart"
];
var PROJECT_ICONS = [
  ...PROJECT_ICON_CHOICES,
  ...LEGACY_PROJECT_ICONS,
  "bug",
  "bolt",
  "star",
  "lock",
  "cloud"
];
var PROJECT_COLOR_CHOICES = [
  "slate",
  "blue",
  "indigo",
  "violet",
  "purple",
  "plum",
  "pink",
  "ruby",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "teal",
  "cyan"
];
var LEGACY_PROJECT_COLORS = ["rose", "neutral"];
var PROJECT_COLORS = [
  ...PROJECT_COLOR_CHOICES,
  ...LEGACY_PROJECT_COLORS
];

// apps/desktop/src/main/providers/core.ts
var ProviderFault = class extends Error {
  constructor(code, message = code) {
    super(message);
    this.code = code;
  }
};
function validateSkillSelections(value, scope) {
  if (!Array.isArray(value) || value.length > 20 || new Set(value.map((s) => s?.skillId)).size !== value.length || value.some((s) => !s || typeof s.skillId !== "string" || s.skillId.length > 256 || s.providerId !== scope.providerId || !s.scope || !sameProviderScope(s.scope, scope))) throw new ProviderFault("stale-binding", "The selected Skills belong to a different or expired provider context.");
}
function requireSupported(adapter, op) {
  const c = adapter.descriptor.capabilities[op];
  if (c.state !== "supported") throw new ProviderFault("unsupported", c.reason);
  const methods = {
    resume: "resume",
    modelChange: "selectModel",
    cancellation: "cancel",
    approvals: "decide",
    usage: "usage"
  };
  if (op in methods && typeof adapter[methods[op]] !== "function")
    throw new ProviderFault("unsupported");
}
var ProviderCoordinator = class {
  adapters = /* @__PURE__ */ new Map();
  sessions = /* @__PURE__ */ new Map();
  runs = /* @__PURE__ */ new Map();
  projects = /* @__PURE__ */ new Set();
  disconnecting = /* @__PURE__ */ new Set();
  connecting = /* @__PURE__ */ new Map();
  changingModel = /* @__PURE__ */ new Set();
  deciding = /* @__PURE__ */ new Set();
  pending = /* @__PURE__ */ new Map();
  listeners = /* @__PURE__ */ new Set();
  unsubscribe = [];
  /**
   * beta.13.3 Meta→Eco bridge (optional, off unless configured AND the
   * existing preferences.eco.enabled control is ON). The bridge never
   * changes run ownership: delegations execute inside the same runId with
   * the same current() fence as the primary turn.
   */
  ecoBridge;
  ecoSignals = /* @__PURE__ */ new Map();
  configureEcoBridge(bridge) {
    this.ecoBridge = bridge;
  }
  /**
   * Publish one Eco timeline event into the canonical provider stream.
   * The event is attached to its owning run only; an event whose parent
   * run already settled is dropped — never faked into a newer run.
   */
  emitEcoEvent(event) {
    for (const run of this.runs.values()) {
      if (run.id === event.parentRunId) {
        this.emit({ type: "eco", binding: run.binding, runId: run.id, event });
        return;
      }
    }
  }
  sequence = 0;
  usedRunIds = /* @__PURE__ */ new Set();
  quarantined = /* @__PURE__ */ new Map();
  register(adapter) {
    if (this.adapters.has(adapter.descriptor.id))
      throw new ProviderFault("duplicate-provider");
    this.adapters.set(adapter.descriptor.id, adapter);
    this.unsubscribe.push(
      adapter.subscribe((e) => {
        if (e.type === "skills-changed" && sameProviderScope(e.scope, adapter.connection())) this.emit(e);
        if (e.type === "connection" && sameProviderScope(e.connection, adapter.connection()))
          this.emit(e);
        if (e.type === "usage" && sameProviderScope(e.usage, adapter.connection()))
          this.emit(e);
        if (e.type === "context" && sameProviderScope(e.context, adapter.connection())) {
          for (const b of this.sessions.values()) if (b.runtimeSessionId === e.context.sessionId && sameProviderScope(b, e.context) && b.modelId === e.context.modelId) this.emit({ type: "context", context: { ...e.context, sessionId: b.sessionId } });
        }
      })
    );
  }
  adapter(id) {
    const a = this.adapters.get(id);
    if (!a) throw new ProviderFault("unavailable");
    return a;
  }
  list() {
    return [...this.adapters.values()].map((a) => ({
      descriptor: a.descriptor,
      connection: a.connection()
    }));
  }
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(e) {
    const event = { ...e, sequence: ++this.sequence };
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
      }
    }
  }
  reserveProject(canonicalPath) {
    const key = canonicalPath.replace(/\\/g, "/").toLowerCase();
    if (this.projects.has(key))
      throw new ProviderFault(
        "busy",
        "Project busy: a turn is already active in this project."
      );
    this.projects.add(key);
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.projects.delete(key);
      }
    };
  }
  binding(id) {
    const b = this.sessions.get(id);
    if (!b) throw new ProviderFault("stale-binding");
    const c = this.adapter(b.providerId).connection();
    if (c.state !== "connected" || this.disconnecting.has(b.providerId) || !sameProviderScope(c, b))
      throw new ProviderFault("stale-binding");
    return b;
  }
  async create(providerId, projectPath, modelId, resume) {
    const a = this.adapter(providerId), scope = { ...a.connection() };
    if (scope.state !== "connected" || this.disconnecting.has(providerId))
      throw new ProviderFault("auth-required");
    if (!projectPath) throw new ProviderFault("workspace-unavailable");
    if (resume && resume.accountId !== scope.accountId)
      throw new ProviderFault(
        "stale-binding",
        "This conversation belongs to another account."
      );
    if (resume) requireSupported(a, "resume");
    const idle = [...this.sessions.values()].filter(
      (b2) => b2.providerId === providerId && !this.runs.has(b2.sessionId)
    );
    for (const old of idle.slice(0, Math.max(0, idle.length - 23)))
      await this.release(old.sessionId);
    const opened = resume ? await a.resume(resume.runtimeSessionId, projectPath, modelId ?? "") : await a.create(projectPath, modelId);
    if (!sameProviderScope(scope, a.connection()) || a.connection().state !== "connected" || this.disconnecting.has(providerId)) {
      if (sameProviderScope(scope, a.connection()))
        await a.release?.(opened.id);
      throw new ProviderFault("stale-binding");
    }
    const b = {
      providerId,
      connectionId: scope.connectionId,
      generation: scope.generation,
      runtimeId: scope.runtimeId,
      ...scope.accountId ? { accountId: scope.accountId } : {},
      sessionId: (0, import_node_crypto.randomUUID)(),
      runtimeSessionId: opened.id,
      modelId: opened.modelId,
      projectPath
    };
    this.sessions.set(b.sessionId, b);
    return b;
  }
  async release(sessionId) {
    const b = this.sessions.get(sessionId);
    if (!b) return;
    if (this.runs.has(sessionId) || this.changingModel.has(sessionId)) throw new ProviderFault("busy");
    const a = this.adapter(b.providerId);
    if (sameProviderScope(b, a.connection()))
      await a.release?.(b.runtimeSessionId);
    this.sessions.delete(sessionId);
  }
  async send(sessionId, input, requestedRunId, ecoScope) {
    const b = this.binding(sessionId), a = this.adapter(b.providerId);
    validateSkillSelections(input.skillSelections ?? [], b);
    const key = b.projectPath.replace(/\\/g, "/").toLowerCase();
    if (this.runs.has(sessionId) || this.changingModel.has(sessionId))
      throw new ProviderFault("busy");
    if (!input.text.trim() && !input.images?.length)
      throw new ProviderFault("invalid-input");
    if (input.images?.length) requireSupported(a, "images");
    const runId = requestedRunId ?? (0, import_node_crypto.randomUUID)();
    if (this.usedRunIds.has(runId)) throw new ProviderFault("invalid-input");
    const release = this.reserveProject(key);
    this.usedRunIds.add(runId);
    if (this.usedRunIds.size > 1e5)
      this.usedRunIds.delete(this.usedRunIds.values().next().value);
    let unsafe = false;
    this.runs.set(sessionId, { id: runId, binding: b });
    const ecoController = new AbortController();
    this.ecoSignals.set(sessionId, ecoController);
    const current = () => this.runs.get(sessionId)?.id === runId && sameProviderScope(b, a.connection()) && a.connection().state === "connected";
    let effectiveInput = { ...input, text: richOutputInput(input.text) };
    let ecoParent;
    if (this.ecoBridge && ecoScope) {
      const instruction = await this.ecoBridge.instruction(b.providerId);
      if (instruction !== null) {
        effectiveInput = { ...effectiveInput, text: effectiveInput.text + "\n\n" + instruction };
        ecoParent = {
          conversationId: ecoScope.conversationId,
          projectId: ecoScope.projectId,
          providerId: b.providerId,
          generation: a.connection().generation,
          sessionId,
          runId
        };
      }
    }
    try {
      const sink = {
        activity: (activity) => {
          if (current()) this.emit({ type: "tool", binding: b, runId, activity });
        },
        reasoning: (receipt) => {
          if (current()) this.emit({ type: "reasoning", binding: b, runId, receipt });
        },
        delta: (text) => {
          if (current()) this.emit({ type: "delta", binding: b, runId, text });
        },
        approval: (id, title, detail, choices) => {
          if (!current()) return;
          const opaque = (0, import_node_crypto.randomUUID)();
          this.pending.set(opaque, {
            sessionId,
            runId,
            choices: choices.map((c) => c.id)
          });
          this.approvalIds.set(opaque, id);
          this.emit({
            type: "approval",
            binding: b,
            runId,
            approval: { id: opaque, title, detail, choices }
          });
        },
        resolved: (id) => {
          if (!current()) return;
          for (const [opaque, raw] of this.approvalIds) {
            if (raw === id && this.pending.get(opaque)?.sessionId === sessionId && this.pending.get(opaque)?.runId === runId) {
              this.pending.delete(opaque);
              this.approvalIds.delete(opaque);
              this.emit({
                type: "approval-resolved",
                binding: b,
                runId,
                approvalId: opaque
              });
            }
          }
        }
      };
      let result = await a.send(b.runtimeSessionId, effectiveInput, sink);
      if (!current()) throw new ProviderFault("stale-binding");
      if (this.ecoBridge && ecoParent) {
        const outcome = await this.ecoBridge.drive({
          scope: ecoParent,
          text: result.text,
          primaryStopped: result.stopped,
          current,
          signal: ecoController.signal,
          sendFollowUp: (text) => a.send(b.runtimeSessionId, { text }, sink)
        });
        result = { text: outcome.text, stopped: result.stopped || outcome.stopped };
      }
      if (!current()) throw new ProviderFault("stale-binding");
      this.emit({ type: "completed", binding: b, runId, ...result });
      return result;
    } catch (e) {
      unsafe = e instanceof ProviderFault && e.code === "runtime-stop-failed";
      if (current())
        this.emit({
          type: "failed",
          binding: b,
          runId,
          error: {
            code: e instanceof ProviderFault && e.code === "timeout" ? "timeout" : "transport",
            message: "The provider could not complete this turn.",
            retryable: false
          }
        });
      throw e;
    } finally {
      this.runs.delete(sessionId);
      this.ecoSignals.delete(sessionId);
      if (unsafe) {
        const held = this.quarantined.get(b.providerId) ?? /* @__PURE__ */ new Set();
        held.add(release);
        this.quarantined.set(b.providerId, held);
      } else release();
      for (const [id, p] of this.pending)
        if (p.sessionId === sessionId) {
          this.pending.delete(id);
          this.approvalIds.delete(id);
          this.emit({
            type: "approval-resolved",
            binding: b,
            runId,
            approvalId: id
          });
        }
      this.emit({ type: "connection", connection: a.connection() });
    }
  }
  approvalIds = /* @__PURE__ */ new Map();
  async cancel(sessionId) {
    this.ecoSignals.get(sessionId)?.abort();
    const run = this.runs.get(sessionId);
    if (!run) return;
    const a = this.adapter(run.binding.providerId);
    if (!sameProviderScope(run.binding, a.connection()))
      throw new ProviderFault("stale-binding");
    requireSupported(a, "cancellation");
    await a.cancel(run.binding.runtimeSessionId);
  }
  async decide(sessionId, approvalId, choice) {
    const b = this.binding(sessionId), p = this.pending.get(approvalId);
    if (!p || p.submitted || p.sessionId !== sessionId || p.runId !== this.runs.get(sessionId)?.id || !p.choices.includes(choice) || this.deciding.has(approvalId))
      throw new ProviderFault("stale-binding");
    const a = this.adapter(b.providerId);
    requireSupported(a, "approvals");
    this.deciding.add(approvalId);
    const raw = this.approvalIds.get(approvalId);
    try {
      const result = await a.decide(b.runtimeSessionId, raw, choice);
      if (result === "submitted") {
        p.submitted = true;
        return;
      }
      if (this.runs.get(sessionId)?.id === p.runId && sameProviderScope(b, a.connection()) && this.pending.has(approvalId)) {
        this.pending.delete(approvalId);
        this.approvalIds.delete(approvalId);
        this.emit({
          type: "approval-resolved",
          binding: b,
          runId: p.runId,
          approvalId
        });
      }
    } finally {
      this.deciding.delete(approvalId);
    }
  }
  /**
   * Unified approval mode routing (beta.12). The UI effective mode is the
   * adapter's reported mode for the native session — never a renderer
   * guess — so UI and runtime cannot disagree.
   */
  async approvalState(sessionId) {
    const b = this.binding(sessionId), a = this.adapter(b.providerId);
    if (typeof a.approvalModeOf !== "function" || typeof a.setApprovalMode !== "function")
      throw new ProviderFault("unsupported");
    const mode = a.approvalModeOf(b.runtimeSessionId);
    if (mode !== "ask" && mode !== "scoped-auto" && mode !== "full")
      throw new ProviderFault("transport");
    return { requested: mode, effectiveMode: mode };
  }
  async setApproval(sessionId, mode) {
    const b = this.binding(sessionId), a = this.adapter(b.providerId);
    if (typeof a.approvalModeOf !== "function" || typeof a.setApprovalMode !== "function")
      throw new ProviderFault("unsupported");
    if (mode !== "ask" && mode !== "scoped-auto" && mode !== "full")
      throw new ProviderFault("invalid-input");
    if (this.runs.has(sessionId))
      throw new ProviderFault("busy");
    const effective = await a.setApprovalMode(b.runtimeSessionId, mode);
    this.binding(sessionId);
    return { requested: effective, effectiveMode: effective };
  }
  async selectModel(sessionId, modelId, commit) {
    const b = this.binding(sessionId);
    if (this.runs.has(sessionId) || this.changingModel.has(sessionId))
      throw new ProviderFault("busy");
    const a = this.adapter(b.providerId);
    requireSupported(a, "modelChange");
    this.changingModel.add(sessionId);
    try {
      const effective = await a.selectModel(b.runtimeSessionId, modelId);
      this.binding(sessionId);
      const next = { ...b, modelId: effective };
      try {
        await commit?.(next);
        this.binding(sessionId);
      } catch (error) {
        try {
          await a.selectModel(b.runtimeSessionId, b.modelId);
        } catch {
          await a.release?.(b.runtimeSessionId).catch(() => void 0);
          this.sessions.delete(sessionId);
        }
        throw error;
      }
      this.sessions.set(sessionId, next);
      return next;
    } catch (error) {
      if (error instanceof ProviderFault && error.code === "model-state-uncertain") this.sessions.delete(sessionId);
      throw error;
    } finally {
      this.changingModel.delete(sessionId);
    }
  }
  hasWork(providerId) {
    return [...this.changingModel].some((id) => !providerId || this.sessions.get(id)?.providerId === providerId) || [...this.adapters.values()].some((a) => (!providerId || a.descriptor.id === providerId) && a.hasWork?.()) || [...this.runs.values()].some(
      (r) => !providerId || r.binding.providerId === providerId
    );
  }
  async stopAndDisconnect(id, signOut) {
    if (this.disconnecting.has(id) || this.connecting.has(id)) throw new ProviderFault("busy");
    this.disconnecting.add(id);
    try {
      const a = this.adapter(id), runs = [...this.runs.values()].filter((r) => r.binding.providerId === id);
      await Promise.all(runs.map((r) => this.cancel(r.binding.sessionId)));
      await a.stopOwnedWork?.();
      const deadline = Date.now() + 1e4;
      while (this.hasWork(id) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      if (this.hasWork(id)) throw new ProviderFault("busy", "The original work has not stopped yet. Wait for its result and retry.");
      if (signOut) {
        if (!a.signOut) throw new ProviderFault("unsupported");
        await a.signOut();
      } else await a.disconnect();
    } finally {
      this.disconnecting.delete(id);
    }
  }
  connect(id, mode) {
    const pending = this.connecting.get(id);
    if (pending) return pending;
    if (this.disconnecting.has(id)) return Promise.reject(new ProviderFault("busy"));
    if (this.hasWork(id)) return Promise.resolve(this.adapter(id).connection());
    const work = this.adapter(id).connect(mode).finally(() => {
      if (this.connecting.get(id) === work) this.connecting.delete(id);
    });
    this.connecting.set(id, work);
    return work;
  }
  async disconnect(id) {
    if (this.hasWork(id) || this.disconnecting.has(id) || this.connecting.has(id))
      throw new ProviderFault(
        "busy",
        "Stop the active turn before disconnecting."
      );
    this.disconnecting.add(id);
    try {
      await this.adapter(id).disconnect();
      for (const release of this.quarantined.get(id) ?? []) release();
      this.quarantined.delete(id);
    } finally {
      this.disconnecting.delete(id);
    }
  }
  async signOut(id) {
    if (this.hasWork(id) || this.disconnecting.has(id) || this.connecting.has(id))
      throw new ProviderFault("busy", "Finish or explicitly stop the active work before signing out.");
    const adapter = this.adapter(id);
    if (!adapter.signOut) throw new ProviderFault("unsupported", "Official sign-out is unavailable for this runtime.");
    this.disconnecting.add(id);
    try {
      await adapter.signOut();
    } finally {
      this.disconnecting.delete(id);
    }
  }
  async context(id, sessionId) {
    const a = this.adapter(id), scope = a.connection();
    if (scope.state !== "connected") return null;
    const b = id === "muse" ? void 0 : this.binding(sessionId);
    if (b && b.providerId !== id) throw new ProviderFault("stale-binding");
    const c = await a.context?.(b?.runtimeSessionId ?? sessionId);
    if (!c || !sameProviderScope(c, a.connection()) || !sameProviderScope(scope, a.connection()) || b && c.modelId !== b.modelId) return null;
    return { ...c, sessionId };
  }
  async dispose() {
    await Promise.allSettled(
      [...this.runs.values()].map(async (run) => {
        const a = this.adapter(run.binding.providerId);
        if (a.descriptor.stopBehavior !== "remote-cancel" || !a.cancel || !sameProviderScope(run.binding, a.connection()))
          return;
        let timer;
        try {
          await Promise.race([
            a.cancel(run.binding.runtimeSessionId),
            new Promise((resolve) => {
              timer = setTimeout(resolve, 2e3);
            })
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      })
    );
    const results = await Promise.allSettled(
      [...this.adapters.values()].map((a) => a.dispose())
    );
    if (results.some((r) => r.status === "rejected"))
      throw new ProviderFault(
        "timeout",
        "An owned provider runtime did not stop."
      );
    for (const off of this.unsubscribe) off();
    this.listeners.clear();
    for (const held of this.quarantined.values())
      for (const release of held) release();
    this.quarantined.clear();
  }
};

// apps/desktop/src/main/providers/core.test.ts
function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function fixture(id = "codex") {
  let connection = {
    providerId: id,
    connectionId: id + "-local",
    generation: 1,
    runtimeId: id + "-runtime",
    state: "connected",
    accountId: "account-a"
  };
  let sink;
  const done = deferred();
  const calls = [];
  const yes = { state: "supported" }, no = { state: "unsupported", reason: "No endpoint" };
  const a = {
    descriptor: {
      id,
      name: id,
      runtime: "fixture",
      capabilities: {
        resume: yes,
        modelChange: yes,
        cancellation: yes,
        approvals: yes,
        usage: no,
        images: no,
        files: no,
        commands: no
      }
    },
    connection: () => connection,
    inspect: async () => connection,
    connect: async () => connection,
    disconnect: async () => {
      connection = {
        ...connection,
        generation: connection.generation + 1,
        state: "disconnected"
      };
    },
    models: async () => [],
    create: async () => ({ id: "remote-" + id, modelId: "shared-name" }),
    resume: async (id2) => ({ id: id2, modelId: "shared-name" }),
    send: async (_id, _input, s) => {
      sink = s;
      calls.push("send");
      return done.promise;
    },
    cancel: async (id2) => {
      calls.push("cancel:" + id2);
    },
    decide: async (_s, id2, c) => {
      calls.push("decide:" + id2 + ":" + c);
    },
    selectModel: async (_s, m) => m,
    subscribe: () => () => {
    },
    dispose: async () => {
      calls.push("dispose");
    }
  };
  return {
    a,
    calls,
    done,
    sink: () => sink,
    invalidate: () => {
      connection = { ...connection, generation: 2, accountId: "account-b" };
    }
  };
}
(0, import_node_test.describe)("provider core", () => {
  (0, import_node_test.it)("sends remote cancellation before teardown and still tears down if cancel fails", async () => {
    for (const fails of [false, true]) {
      const c = new ProviderCoordinator(), f = fixture();
      f.a.descriptor.stopBehavior = "remote-cancel";
      f.a.cancel = async () => {
        f.calls.push("cancel");
        if (fails) throw Error("fixture");
      };
      c.register(f.a);
      const b = await c.create("codex", "D:/project");
      const work = c.send(b.sessionId, { text: "x" });
      await c.dispose();
      import_strict.default.deepEqual(f.calls, ["send", "cancel", "dispose"]);
      f.done.resolve({ text: "x", stopped: true });
      await work;
    }
  });
  (0, import_node_test.it)("preserves event observers after failed disposal until a successful retry", async () => {
    const c = new ProviderCoordinator(), f = fixture();
    let emit, off = false;
    f.a.subscribe = (fn) => {
      emit = fn;
      return () => {
        off = true;
      };
    };
    let attempts = 0;
    f.a.dispose = async () => {
      if (++attempts === 1) throw Error("fixture");
    };
    c.register(f.a);
    let observed = 0;
    c.subscribe(() => observed++);
    await import_strict.default.rejects(c.dispose());
    emit({ type: "connection", connection: f.a.connection() });
    import_strict.default.equal(observed, 1);
    import_strict.default.equal(off, false);
    await c.dispose();
    import_strict.default.equal(off, true);
  });
  (0, import_node_test.it)("rejects duplicate registration and separates equal model names by provider/account", () => {
    const c = new ProviderCoordinator(), f = fixture();
    c.register(f.a);
    import_strict.default.throws(() => c.register(f.a));
    import_strict.default.notEqual(
      modelIdentity({
        providerId: "codex",
        connectionId: "a",
        modelId: "same"
      }),
      modelIdentity({
        providerId: "copilot",
        connectionId: "a",
        modelId: "same"
      })
    );
  });
  (0, import_node_test.it)("does not fabricate missing capabilities", async () => {
    const c = new ProviderCoordinator(), f = fixture();
    c.register(f.a);
    const b = await c.create("codex", "D:/project");
    await import_strict.default.rejects(
      c.send(b.sessionId, { text: "image", images: ["owned-image"] }),
      /No endpoint/
    );
    import_strict.default.deepEqual(f.calls, []);
  });
  (0, import_node_test.it)("keeps stop on the originating runtime and reserves a project across providers", async () => {
    const c = new ProviderCoordinator(), a = fixture(), b = fixture("copilot");
    c.register(a.a);
    c.register(b.a);
    const sa = await c.create("codex", "D:/Project"), sb = await c.create("copilot", "d:\\project");
    const p = c.send(sa.sessionId, { text: "one" });
    await import_strict.default.rejects(c.send(sb.sessionId, { text: "two" }), /busy/);
    await c.cancel(sa.sessionId);
    import_strict.default.deepEqual(a.calls, ["send", "cancel:remote-codex"]);
    import_strict.default.deepEqual(b.calls, []);
    await import_strict.default.rejects(c.disconnect("codex"), /Stop the active/);
    a.done.resolve({ text: "one", stopped: true });
    await p;
  });
  (0, import_node_test.it)("rejects old generation deltas, completion, and approval results", async () => {
    const c = new ProviderCoordinator(), f = fixture();
    c.register(f.a);
    const events = [];
    c.subscribe((e) => events.push(e));
    const b = await c.create("codex", "D:/project");
    const p = c.send(b.sessionId, { text: "hello" });
    f.sink().delta("before");
    f.invalidate();
    f.sink().delta("after");
    f.sink().approval("raw", "tool", "scope", [
      { id: "allow", label: "Allow once" }
    ]);
    f.done.resolve({ text: "late", stopped: false });
    await import_strict.default.rejects(p, /stale-binding/);
    import_strict.default.deepEqual(
      events.filter((e) => e.type !== "connection").map((e) => e.type),
      ["delta"]
    );
  });
  (0, import_node_test.it)("requires offered choices and binds approvals to one session/run with single use", async () => {
    const c = new ProviderCoordinator(), f = fixture();
    c.register(f.a);
    let approvalId = "";
    c.subscribe((e) => {
      if (e.type === "approval") approvalId = e.approval.id;
    });
    const b = await c.create("codex", "D:/project");
    const p = c.send(b.sessionId, { text: "hello" });
    f.sink().approval("raw-1", "Tool", "Requested scope", [
      { id: "deny", label: "Deny" }
    ]);
    await import_strict.default.rejects(
      c.decide(b.sessionId, approvalId, "allow"),
      /stale-binding/
    );
    await c.decide(b.sessionId, approvalId, "deny");
    await import_strict.default.rejects(
      c.decide(b.sessionId, approvalId, "deny"),
      /stale-binding/
    );
    import_strict.default.ok(f.calls.includes("decide:raw-1:deny"));
    f.done.resolve({ text: "done", stopped: false });
    await p;
  });
  (0, import_node_test.it)("never resumes another account and creates sessions without sending context", async () => {
    const c = new ProviderCoordinator(), f = fixture();
    c.register(f.a);
    await import_strict.default.rejects(
      c.create("codex", "D:/project", "m", {
        runtimeSessionId: "old",
        accountId: "other"
      }),
      /another account/
    );
    await c.create("codex", "D:/project");
    import_strict.default.deepEqual(f.calls, []);
  });
  (0, import_node_test.it)("isolates provider disposal failures and reports incomplete teardown", async () => {
    const c = new ProviderCoordinator(), a = fixture(), b = fixture("copilot");
    a.a.dispose = async () => {
      throw Error("exit");
    };
    c.register(a.a);
    c.register(b.a);
    await import_strict.default.rejects(c.dispose(), /did not stop/);
    import_strict.default.deepEqual(b.calls, ["dispose"]);
  });
});
