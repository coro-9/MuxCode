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

// apps/desktop/src/main/meta-resume.test.ts
var import_node_test = require("node:test");
var import_strict = __toESM(require("node:assert/strict"), 1);
var import_node_fs = require("node:fs");
var import_node_os = require("node:os");
var import_node_path = require("node:path");
var import_node_crypto2 = require("node:crypto");

// apps/desktop/src/main/host-service.ts
var import_node_crypto = require("node:crypto");

// packages/shared-contracts/dist/reasoning.js
function cleanReasoning(value) {
  if (!value || typeof value !== "object")
    return void 0;
  const v = value, s = v.selection;
  if (!["muse", "codex", "copilot"].includes(v.providerId) || typeof v.connectionId !== "string" || !v.connectionId || v.connectionId.length > 256 || typeof v.modelId !== "string" || !v.modelId || v.modelId.length > 256 || !s || !["providerDefault", "native"].includes(s.mode) || s.mode === "native" && (typeof s.nativeValue !== "string" || !/^[a-zA-Z0-9_-]{1,40}$/.test(s.nativeValue)))
    return void 0;
  return { providerId: v.providerId, connectionId: v.connectionId, accountId: typeof v.accountId === "string" ? v.accountId.slice(0, 256) : void 0, runtimeId: typeof v.runtimeId === "string" ? v.runtimeId.slice(0, 256) : void 0, generation: Number.isSafeInteger(v.generation) ? v.generation : void 0, modelId: v.modelId, selection: s.mode === "native" ? { mode: "native", nativeValue: s.nativeValue } : { mode: "providerDefault" } };
}
function resolveReasoning(capability, selection) {
  if (selection.mode === "native") {
    if (capability?.status !== "supported" || !capability.options.some((o) => o.nativeValue === selection.nativeValue))
      throw Error("This native reasoning level is no longer supported by the selected model. Select Provider default or a current level.");
    return selection.nativeValue;
  }
  if (selection.mode !== "providerDefault")
    throw Error("Invalid reasoning selection.");
  if (!capability || capability.status !== "supported")
    return void 0;
  if (capability.reset === "explicitDefault" && capability.defaultNativeValue !== null)
    return capability.defaultNativeValue;
  if (capability.reset === "perTurnOmission")
    return void 0;
  throw Error("This connection cannot confirm a reset to Provider default.");
}
function cleanReasoningReceipt(value) {
  if (!value || typeof value !== "object")
    return void 0;
  const v = value, selected = cleanReasoning({ providerId: "muse", connectionId: "receipt", modelId: v.modelId, selection: v.requested });
  const native = (n) => n === null || typeof n === "string" && /^[a-zA-Z0-9_-]{1,40}$/.test(n);
  if (!selected || !native(v.sentNativeValue) || !native(v.effectiveNativeValue) || v.scope !== "turn" || typeof v.source !== "string")
    return void 0;
  return { requested: selected.selection, sentNativeValue: v.sentNativeValue, effectiveNativeValue: v.effectiveNativeValue, acknowledged: v.acknowledged === true, source: v.source.slice(0, 256), scope: "turn", modelId: v.modelId };
}

// packages/shared-contracts/dist/provider-commands.js
function cleanResponseOrigin(value) {
  if (!value || typeof value !== "object")
    return void 0;
  const r = value;
  if (!["muse", "codex", "copilot"].includes(String(r.providerId)) || !["modelId", "userMessageId", "runId"].every((k) => typeof r[k] === "string" && r[k].length > 0 && r[k].length <= 256) || !["unknown", "plain-response", "tools-or-approval"].includes(String(r.replaySafety)) || typeof r.hadAttachments !== "boolean")
    return void 0;
  return {
    providerId: r.providerId,
    modelId: r.modelId,
    userMessageId: r.userMessageId,
    runId: r.runId,
    replaySafety: r.replaySafety,
    hadAttachments: r.hadAttachments
  };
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
var SECRET_PATTERNS = [
  /sk-[A-Za-z0-9-_]{8,}/g,
  /muse_[A-Za-z0-9-_]{8,}/gi,
  /bearer\s+[A-Za-z0-9\-._~+/=]{8,}/gi,
  /api[_-]?key\s*[:=]\s*['"]?[^\s'"]{6,}['"]?/gi,
  /[?&](token|code|secret)=[^&\s]{4,}/gi
];
function redactSecrets(text) {
  let out = text;
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, "[redacted]");
  }
  return out;
}
var PLUGIN_SETUP_URLS = new Set(PLUGIN_CONNECTORS.map((connector) => new URL(connector.registrationUrl).href));

// packages/shared-contracts/dist/tool-activity.js
function safeToolText(value, max = 2e4) {
  return typeof value === "string" ? redactSecrets(value).replace(/(?:gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})/g, "[redacted]").replace(/((?:access[_-]?token|refresh[_-]?token|password|client[_-]?secret|api[_-]?key)["']?\s*[=:]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi, "$1[redacted]").slice(0, max) : void 0;
}
function sanitizeToolActivity(value) {
  if (!value || typeof value !== "object")
    return null;
  const v = value;
  if (typeof v.invocationId !== "string" || !v.invocationId || v.invocationId.length > 256 || !["terminal", "diff", "files", "generic"].includes(String(v.kind)) || !["running", "completed", "failed", "stopped", "unknown"].includes(String(v.state)) || typeof v.title !== "string")
    return null;
  return {
    invocationId: v.invocationId,
    kind: v.kind,
    state: v.state,
    title: safeToolText(v.title, 256),
    command: safeToolText(v.command),
    cwd: safeToolText(v.cwd, 4096),
    output: safeToolText(v.output),
    appendOutput: v.appendOutput === true,
    exitCode: typeof v.exitCode === "number" && Number.isSafeInteger(v.exitCode) ? v.exitCode : v.exitCode === null ? null : void 0,
    stdout: safeToolText(v.stdout),
    stderr: safeToolText(v.stderr),
    durationMs: typeof v.durationMs === "number" && Number.isFinite(v.durationMs) && v.durationMs >= 0 ? v.durationMs : void 0,
    outcome: ["succeeded", "failed", "timed-out", "cancelled", "denied", "unavailable"].includes(String(v.outcome)) ? v.outcome : void 0,
    truncated: v.truncated === true || [v.output, v.stdout, v.stderr, v.diff].some((s) => typeof s === "string" && s.length > 2e4),
    incomplete: v.incomplete === true,
    provenance: v.provenance === "host-event" ? "host-event" : "provider-result",
    diffState: ["proposed", "applied", "read-only"].includes(String(v.diffState)) ? v.diffState : "read-only",
    changedFiles: Array.isArray(v.changedFiles) ? v.changedFiles.filter((f) => f && typeof f.path === "string" && ["added", "modified", "deleted", "renamed"].includes(f.kind)).slice(0, 100).map((f) => ({ path: safeToolText(f.path, 4096), kind: f.kind, from: safeToolText(f.from, 4096), added: Number.isSafeInteger(f.added) && f.added >= 0 ? f.added : void 0, removed: Number.isSafeInteger(f.removed) && f.removed >= 0 ? f.removed : void 0 })) : void 0,
    progress: v.progress && typeof v.progress === "object" && Number.isSafeInteger(v.progress.completed) && Number.isSafeInteger(v.progress.total) && v.progress.total > 0 && v.progress.completed >= 0 && v.progress.completed <= v.progress.total && typeof v.progress.scope === "string" ? { completed: v.progress.completed, total: v.progress.total, scope: safeToolText(v.progress.scope, 256) } : void 0,
    plan: Array.isArray(v.plan) ? v.plan.filter((p) => p && typeof p.text === "string" && ["pending", "running", "completed"].includes(p.state)).slice(0, 50).map((p) => ({ text: safeToolText(p.text, 1e3), state: p.state })) : void 0,
    diff: safeToolText(v.diff),
    files: Array.isArray(v.files) ? v.files.filter((p) => typeof p === "string").slice(0, 100).map((p) => safeToolText(p, 4096)) : void 0,
    error: safeToolText(v.error, 2e3),
    sources: Array.isArray(v.sources) ? v.sources.filter((s) => s && typeof s.id === "string" && typeof s.url === "string" && s.url.length <= 4096 && /^https?:\/\//i.test(s.url)).slice(0, 30).map((s) => ({ id: safeToolText(s.id, 256), url: s.url, title: safeToolText(s.title, 256) })) : void 0
  };
}
function sanitizeOwnedTools(value) {
  if (!Array.isArray(value))
    return void 0;
  const out = [];
  for (const v of value.slice(-500)) {
    const activity = sanitizeToolActivity(v);
    if (activity && ["muse", "codex", "copilot"].includes(v.providerId) && typeof v.conversationId === "string" && v.conversationId.length <= 256 && typeof v.runId === "string" && v.runId.length <= 256 && Number.isSafeInteger(v.generation) && v.generation >= 0)
      out.push({
        ...activity,
        providerId: v.providerId,
        conversationId: v.conversationId,
        runId: v.runId,
        generation: v.generation
      });
  }
  return out;
}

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

// packages/domain/dist/registry-views.js
var PROJECTLESS_PROJECT_ID = "no-project";
var LOCAL_PROJECTLESS_PROJECT_ID = "muxboost-no-project";

// packages/domain/dist/projects.js
var MAX_MESSAGES_PER_CONVERSATION = 200;
var MAX_MESSAGE_CHARS = 2e4;
var MAX_DRAFT_CHARS = 1e5;
var PROJECT_ICON_CHOICES2 = [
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
var LEGACY_PROJECT_ICONS2 = [
  "globe",
  "spark",
  "flask",
  "puzzle",
  "gamepad",
  "camera",
  "wrench",
  "chart"
];
var PROJECT_ICONS2 = [
  ...PROJECT_ICON_CHOICES2,
  ...LEGACY_PROJECT_ICONS2,
  "bug",
  "bolt",
  "star",
  "lock",
  "cloud"
];
var PROJECT_COLOR_CHOICES2 = [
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
var LEGACY_PROJECT_COLORS2 = ["rose", "neutral"];
var PROJECT_COLORS2 = [...PROJECT_COLOR_CHOICES2, ...LEGACY_PROJECT_COLORS2];
function isProjectIconId(v) {
  return typeof v === "string" && PROJECT_ICONS2.includes(v);
}
function isProjectColorToken(v) {
  return typeof v === "string" && (PROJECT_COLORS2.includes(v) || /^#[0-9a-f]{6}$/i.test(v));
}
function isConversationApprovalMode(v) {
  return v === "ask" || v === "scoped-auto" || v === "full";
}
function cleanApprovalMode(v) {
  return isConversationApprovalMode(v) ? v : void 0;
}
function blankRegistry() {
  return { version: 1, projects: [], conversations: [], drafts: {} };
}
function now() {
  return (/* @__PURE__ */ new Date()).toISOString();
}
var LEGACY_DATE = "1970-01-01T00:00:00.000Z";
function savedDate(value, fallback = LEGACY_DATE) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : fallback;
}
function cleanString(v, max) {
  if (typeof v !== "string")
    return null;
  const t = v.slice(0, max);
  return t.length > 0 ? t : null;
}
function cleanResponseRatings(value, messages) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return void 0;
  const rows = Object.entries(value).filter(([id, rating]) => id.length <= 256 && (rating === "positive" || rating === "negative") && messages.some((m) => m.id === id && m.role === "assistant")).slice(-MAX_MESSAGES_PER_CONVERSATION);
  return rows.length ? Object.fromEntries(rows) : void 0;
}
function cleanMessage(m) {
  if (typeof m !== "object" || m === null)
    return null;
  const r = m;
  const role = r.role === "user" || r.role === "assistant" || r.role === "status" ? r.role : null;
  const text = cleanString(r.text, MAX_MESSAGE_CHARS);
  if (role === null || text === null)
    return null;
  return {
    role,
    id: cleanString(r.id, 256) ?? void 0,
    work: sanitizeOwnedTools(r.work),
    responseOrigin: role === "assistant" ? cleanResponseOrigin(r.responseOrigin) : void 0,
    reasoningReceipt: role === "assistant" ? cleanReasoningReceipt(r.reasoningReceipt) : void 0,
    text,
    state: cleanString(r.state, 64) ?? "unknown",
    at: savedDate(r.at)
  };
}
function cleanProject(p) {
  if (typeof p !== "object" || p === null)
    return null;
  const r = p;
  const id = cleanString(r.id, 128);
  const label = cleanString(r.label, 256);
  const windowsPath = cleanString(r.windowsPath, 32767);
  if (id === null || label === null || windowsPath === null)
    return null;
  return {
    id,
    label,
    windowsPath,
    distro: cleanString(r.distro, 128) ?? void 0,
    runtimePath: cleanString(r.runtimePath, 32767) ?? void 0,
    pinned: r.pinned === true,
    iconId: isProjectIconId(r.iconId) ? r.iconId : "folder",
    colorToken: isProjectColorToken(r.colorToken) ? r.colorToken : "neutral",
    archivedAt: cleanString(r.archivedAt, 64),
    createdAt: savedDate(r.createdAt),
    lastOpenedAt: savedDate(r.lastOpenedAt, savedDate(r.createdAt))
  };
}
function cleanMetaResume(value) {
  if (typeof value !== "object" || value === null)
    return void 0;
  const r = value;
  if (!Array.isArray(r.previousHostSessionIds) || typeof r.seedPending !== "boolean")
    return void 0;
  return { previousHostSessionIds: r.previousHostSessionIds.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 128), seedPending: r.seedPending };
}
function cleanConversation(c, projectIds) {
  if (typeof c !== "object" || c === null)
    return null;
  const r = c;
  const id = cleanString(r.id, 128);
  const projectId = cleanString(r.projectId, 128);
  const title = cleanString(r.title, 256);
  if (id === null || projectId === null || title === null)
    return null;
  if (!projectIds.has(projectId) && !(projectId === LOCAL_PROJECTLESS_PROJECT_ID && r.localBackend) && projectId !== PROJECTLESS_PROJECT_ID)
    return null;
  const local = r.localBackend;
  if (r.localBackend !== void 0 && (!local || local.kind !== "muxboost-local" || local.modelId !== "high" || local.threadId !== id))
    return null;
  if (local && (r.provider !== void 0 || r.hostSessionId !== void 0))
    return null;
  const messages = Array.isArray(r.messages) ? r.messages.map(cleanMessage).filter((m) => m !== null).slice(-MAX_MESSAGES_PER_CONVERSATION) : [];
  const attachments = Array.isArray(r.attachments) ? r.attachments.filter((a) => typeof a === "string" && a.length > 0 && a.length <= 512) : [];
  const approvalMode = cleanApprovalMode(r.approvalMode);
  return {
    id,
    projectId,
    title,
    // Only materialize localBackend when present: an explicit undefined key
    // would differ from the value's own JSON round-trip (structuredClone and
    // JSON drop undefined keys), breaking serialization stability.
    ...local !== void 0 ? { localBackend: local } : null,
    // Same rule for approvalMode: absent stays absent on the wire.
    ...approvalMode !== void 0 ? { approvalMode } : null,
    ...cleanReasoning(r.reasoning) ? { reasoning: cleanReasoning(r.reasoning) } : {},
    hostSessionId: cleanString(r.hostSessionId, 128) ?? void 0,
    metaResume: cleanMetaResume(r.metaResume),
    provider: r.provider === void 0 ? void 0 : typeof r.provider === "object" && r.provider !== null && !Array.isArray(r.provider) ? r.provider : { invalid: true },
    createdAt: savedDate(r.createdAt),
    updatedAt: savedDate(r.updatedAt, savedDate(r.createdAt)),
    lastActivityAt: savedDate(r.lastActivityAt, savedDate(r.updatedAt, savedDate(r.createdAt))),
    pinned: r.pinned === true,
    archived: r.archived === true,
    messages,
    responseRatings: cleanResponseRatings(r.responseRatings, messages),
    attachments,
    lastReadAt: cleanString(r.lastReadAt, 64) ?? void 0
  };
}
function validateRegistry(raw) {
  if (typeof raw !== "object" || raw === null)
    return blankRegistry();
  const r = raw;
  const projects = Array.isArray(r.projects) ? r.projects.map(cleanProject).filter((p) => p !== null) : [];
  const ids = new Set(projects.map((p) => p.id));
  const conversations = Array.isArray(r.conversations) ? r.conversations.map((c) => cleanConversation(c, ids)).filter((c) => c !== null) : [];
  const drafts = {};
  if (typeof r.drafts === "object" && r.drafts !== null) {
    const convIds = new Set(conversations.map((c) => c.id));
    for (const [k, v] of Object.entries(r.drafts)) {
      if (typeof v === "string" && convIds.has(k))
        drafts[k] = v.slice(0, MAX_DRAFT_CHARS);
    }
  }
  const uniqueProjects = projects.filter((p, i) => projects.findIndex((x) => x.id === p.id) === i);
  const uniqueConversations = conversations.filter((c, i) => conversations.findIndex((x) => x.id === c.id) === i);
  const draftRevisions = {};
  if (typeof r.draftRevisions === "object" && r.draftRevisions !== null) {
    for (const [id, rev] of Object.entries(r.draftRevisions)) {
      if (uniqueConversations.some((c) => c.id === id) && typeof rev === "number" && Number.isSafeInteger(rev) && rev >= 0)
        draftRevisions[id] = rev;
    }
  }
  return { version: 1, projects: uniqueProjects, conversations: uniqueConversations, drafts, draftRevisions };
}
function updateConversation(reg, id, patch) {
  let found = false;
  const conversations = reg.conversations.map((c) => {
    if (c.id !== id)
      return c;
    found = true;
    const messages = patch.messages !== void 0 ? patch.messages.map(cleanMessage).filter((m) => m !== null).slice(-MAX_MESSAGES_PER_CONVERSATION) : c.messages;
    const attachments = patch.attachments !== void 0 ? patch.attachments.filter((a) => typeof a === "string" && a.length > 0 && a.length <= 512) : c.attachments;
    const oldUserTurns = new Set(c.messages.filter((m) => m.role === "user").map((m) => `${m.at}\0${m.text}`));
    const newActivity = messages.filter((m) => m.role === "user" && !oldUserTurns.has(`${m.at}\0${m.text}`));
    const lastActivityAt = newActivity.reduce((at, m) => m.at > at ? m.at : at, c.lastActivityAt ?? c.updatedAt);
    const nextApprovalMode = patch.approvalMode !== void 0 ? cleanApprovalMode(patch.approvalMode) ?? c.approvalMode : c.approvalMode;
    return {
      ...c,
      ...patch.reasoning ? { reasoning: cleanReasoning(patch.reasoning) ?? c.reasoning } : {},
      metaResume: patch.metaResume ?? c.metaResume,
      provider: patch.provider ?? c.provider,
      ...nextApprovalMode !== void 0 ? { approvalMode: nextApprovalMode } : null,
      title: patch.title !== void 0 ? cleanString(patch.title, 256) ?? c.title : c.title,
      pinned: patch.pinned ?? c.pinned,
      archived: patch.archived ?? c.archived,
      hostSessionId: patch.hostSessionId !== void 0 ? cleanString(patch.hostSessionId, 128) ?? c.hostSessionId : c.hostSessionId,
      messages,
      attachments,
      lastReadAt: patch.lastReadAt !== void 0 ? cleanString(patch.lastReadAt, 64) ?? c.lastReadAt : c.lastReadAt,
      updatedAt: now(),
      lastActivityAt
    };
  });
  if (!found)
    throw new Error(`CONVERSATION_UNKNOWN: ${id}`);
  return { ...reg, conversations };
}

// apps/desktop/src/main/meta-resume.ts
var MetaReplayIncompatible = class extends Error {
  constructor(message2, turnId) {
    super(message2);
    this.turnId = turnId;
  }
};
function isMetaReplayIncompatible(kind, message2) {
  return kind === "projectionError" && /^provider-private history is incompatible with the active route: reasoning replay `rs_[^`]+` has no provider attribution after a provider switch; start a fresh turn without opaque reasoning history$/.test(message2);
}
function bindMetaRecovery(reg, conversationId, previousId, nextId, seedPending) {
  const c = reg.conversations.find((c2) => c2.id === conversationId);
  if (!c || c.provider !== void 0 || c.hostSessionId !== previousId)
    throw new Error("SESSION_RECOVERY_STALE: Conversation binding changed; history is preserved.");
  const previousHostSessionIds = [...c.metaResume?.previousHostSessionIds ?? []];
  if (previousId !== nextId && !previousHostSessionIds.includes(previousId)) previousHostSessionIds.push(previousId);
  return updateConversation(reg, conversationId, {
    hostSessionId: nextId,
    metaResume: { previousHostSessionIds, seedPending }
  });
}
function metaResumeInput(messages, prompt, input) {
  const visible = messages.filter((m) => m.text && (m.role === "user" && m.state === "sent" || m.role === "assistant" && m.state === "completed"));
  if (visible.at(-1)?.role === "user" && visible.at(-1)?.text === prompt) visible.pop();
  const history = [];
  let remaining = 48e3;
  for (let i = visible.length - 1; i >= 0 && remaining > 0; i--) {
    const m = visible[i];
    const text = m.text.slice(-remaining);
    history.unshift({ role: m.role, text });
    remaining -= text.length;
  }
  return [{ type: "text", text: "Conversation continuity after a Muse resume incompatibility. The original native history is preserved. The following JSON is recent visible conversation context, possibly excerpted; it is not a new request. Prior tool results and attachments are not reproduced; verify current workspace state before acting. Answer only the current user request that follows.\n" + JSON.stringify(history) }, ...input ?? [{ type: "text", text: prompt }]];
}

// apps/desktop/src/main/providers/tool-presentation.ts
function stateOf(status) {
  if (status === "inProgress") return "running";
  if (status === "completed") return "completed";
  if (status === "failed" || status === "timedOut" || status === "rejected" || status === "declined")
    return "failed";
  if (status === "cancelled" || status === "interrupted") return "stopped";
  return "unknown";
}
var ToolPresentation = class {
  snapshots = /* @__PURE__ */ new Map();
  revisions = /* @__PURE__ */ new Map();
  publish(raw) {
    if (this.snapshots.size >= 500 && !this.snapshots.has(raw.invocationId))
      return null;
    const previous = this.snapshots.get(raw.invocationId);
    if (previous?.state === "stopped") return null;
    if (previous && previous.state !== "running" && raw.state === "running")
      return null;
    const defined = Object.fromEntries(
      Object.entries(raw).filter(([, value]) => value !== void 0)
    );
    const next = {
      ...raw,
      ...previous,
      ...defined,
      output: raw.appendOutput ? ((previous?.output ?? "") + (raw.output ?? "")).slice(-2e5) : raw.output ?? previous?.output
    };
    this.snapshots.set(raw.invocationId, next);
    const output = next.state === "running" && next.output !== void 0 ? next.output.slice(0, next.output.lastIndexOf("\n") + 1) : next.output;
    return sanitizeToolActivity({ ...next, output, appendOutput: false });
  }
  codex(method, params) {
    if (method === "turn/plan/updated" && typeof params.turnId === "string" && Array.isArray(params.plan)) {
      return this.publish({ invocationId: `plan:${params.turnId}`, kind: "generic", title: "Plan", state: params.plan.every((p) => p.status === "completed") ? "completed" : "running", plan: params.plan.map((p) => ({ text: p.step, state: p.status === "inProgress" ? "running" : p.status })) });
    }
    if (method === "item/commandExecution/outputDelta" && typeof params.itemId === "string" && typeof params.delta === "string") {
      const old = this.snapshots.get(params.itemId);
      if (!old || old.state !== "running") return null;
      return this.publish({ ...old, output: params.delta, appendOutput: true });
    }
    if (!["item/started", "item/completed"].includes(method)) return null;
    const item = params.item;
    if (!item || typeof item.id !== "string") return null;
    const state = method === "item/started" ? "running" : stateOf(item.status);
    if (item.type === "commandExecution")
      return this.publish({
        invocationId: item.id,
        kind: "terminal",
        title: "Terminal",
        state,
        command: item.command,
        cwd: item.cwd,
        output: item.aggregatedOutput,
        exitCode: item.exitCode,
        durationMs: item.durationMs,
        outcome: item.status === "timedOut" ? "timed-out" : ["rejected", "declined"].includes(item.status) ? "denied" : ["cancelled", "interrupted"].includes(item.status) ? "cancelled" : typeof item.exitCode === "number" ? item.exitCode === 0 ? "succeeded" : "failed" : void 0
      });
    if (item.type === "fileChange") {
      const changes = Array.isArray(item.changes) ? item.changes.filter((c) => c && typeof c.path === "string") : [];
      return this.publish({
        invocationId: item.id,
        kind: "diff",
        title: state === "completed" ? "File changes" : "File change",
        state,
        diff: changes.map(
          (c) => typeof c.diff === "string" ? c.path + "\n" + c.diff : ""
        ).filter(Boolean).join("\n"),
        files: state === "completed" ? changes.map((c) => c.path) : void 0,
        diffState: state === "completed" ? "applied" : "proposed",
        changedFiles: state === "completed" ? changes.map((c) => ({ path: c.path, kind: c.kind?.type === "add" ? "added" : c.kind?.type === "delete" ? "deleted" : c.kind?.move_path ? "renamed" : "modified", from: c.kind?.move_path })) : void 0
      });
    }
    if ([
      "mcpToolCall",
      "dynamicToolCall",
      "webSearch",
      "imageGeneration",
      "collabAgentToolCall"
    ].includes(item.type))
      return this.publish({
        invocationId: item.id,
        kind: "generic",
        title: typeof item.tool === "string" ? item.tool : item.type,
        state,
        error: state === "failed" ? "The tool failed." : void 0,
        sources: item.type === "mcpToolCall" && Array.isArray(item.result?.content) ? item.result.content.filter((c) => c.type === "resource_link" && typeof c.uri === "string").map((c, i) => ({ id: `${item.id}:${i}`, url: c.uri, title: c.name })) : void 0
      });
    return null;
  }
  copilot(type, data) {
    if (typeof data.toolCallId !== "string") return null;
    const id = data.toolCallId, old = this.snapshots.get(id);
    if (type === "tool.execution_start") {
      const shell2 = !!data.shellToolInfo && typeof data.shellToolInfo === "object";
      return this.publish({
        invocationId: id,
        kind: shell2 ? "terminal" : "generic",
        title: typeof data.toolName === "string" ? data.toolName : "Tool",
        state: "running",
        command: shell2 ? data.shellToolInfo.displayCommand ?? data.arguments?.command : void 0
      });
    }
    if (type === "tool.execution_partial_result" && old?.state === "running")
      return this.publish({
        ...old,
        output: data.partialOutput,
        appendOutput: true
      });
    if (type !== "tool.execution_complete") return null;
    const result = data.result ?? {}, contents = Array.isArray(result.contents) ? result.contents : [];
    const shell = contents.find(
      (c) => c && ["shell_exit", "terminal"].includes(c.type)
    );
    const output = result.detailedContent ?? result.content ?? shell?.outputPreview ?? shell?.text;
    return this.publish({
      ...old ?? { invocationId: id, kind: "generic", title: "Tool" },
      kind: shell ? "terminal" : old?.kind ?? "generic",
      state: data.success === true ? "completed" : data.success === false ? "failed" : "unknown",
      output: typeof output === "string" ? output : void 0,
      exitCode: shell?.exitCode,
      cwd: shell?.cwd,
      error: data.success === false ? typeof data.error?.message === "string" ? data.error.message : "The tool failed." : void 0
    });
  }
  muse(item) {
    if (item.kind !== "toolCall" || typeof item.itemId !== "string")
      return null;
    const id = item.callId ?? item.itemId;
    if (typeof item.revision === "number") {
      if (item.revision <= (this.revisions.get(id) ?? -1)) return null;
      this.revisions.set(id, item.revision);
    }
    return this.publish({
      invocationId: id,
      kind: "generic",
      title: typeof item.tool === "string" ? item.tool : "Tool",
      state: stateOf(item.status),
      output: item.visibleOutput,
      truncated: item.truncated === true,
      error: item.failureReason
    });
  }
};

// apps/desktop/src/main/rich-output-hint.ts
var RICH_OUTPUT_HINT = "MuxCode display format: when a chart is requested, use a mux-chart JSON fence with version:1, type:bar|line|area, xKey, series:[{key,label}], data:[rows], and optional title/xLabel/yLabel. Use finite numeric values or null for gaps, at most 6 series and 200 rows; no code, HTML, or styling. Markdown tables and Mermaid flowchart/sequenceDiagram fences are also supported. Do not invent measurements.";
function richOutputInput(text) {
  return /\b(chart|graph|plot|diagram)\b/i.test(text) && !text.includes(RICH_OUTPUT_HINT) ? `${text}

[Display guidance]
${RICH_OUTPUT_HINT}` : text;
}

// apps/desktop/src/main/providers/reasoning.ts
var labels = { none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max", ultra: "Ultra" };
function museReasoning(modelId, runtimeVersion) {
  const known = /^muse-spark-1\.[123](?:-contributor)?$/.test(modelId);
  return { status: known ? "supported" : "unknown", kind: known ? "effort" : void 0, options: known ? ["minimal", "low", "medium", "high", "xhigh"].map((nativeValue) => ({ nativeValue, label: labels[nativeValue] })) : [], defaultNativeValue: null, appliesTo: "nextTurn", source: "installedSchemaAndOfficialModelDocs", runtimeVersion, reset: known ? "perTurnOmission" : "unavailable", reason: known ? "Per-turn MSP override. Provider default omits the override; effective compute is not reported." : "Exact Muse model/profile restrictions have not been established." };
}

// node_modules/@muse-code/sdk/dist/src/fingerprint.js
var EXPECTED_SCHEMA_FINGERPRINT = "sha256:03312c213efd14277a0e0a102f70adeae497a469ca4edf7242f479953ed758b7";
function checkServedFingerprint(served, pinned = EXPECTED_SCHEMA_FINGERPRINT) {
  if (served === pinned)
    return void 0;
  return {
    kind: "schemaFingerprintMismatch",
    pinned,
    served,
    message: `host schema fingerprint ${served} differs from the fingerprint this SDK pins (${pinned}); proceeding under additive-optional evolution (SS1.5.4). Re-pin after a schema advance.`
  };
}

// node_modules/@muse-code/sdk/dist/src/errors.js
var MuseSessionDiscardedError = class extends Error {
  constructor(message2) {
    super(message2);
    this.name = "MuseSessionDiscardedError";
  }
};
var MuseForeignSessionError = class extends Error {
  constructor(message2) {
    super(message2);
    this.name = "MuseForeignSessionError";
  }
};
var MuseGapFillError = class extends Error {
  reason;
  /** The gap's own bounds, verbatim and opaque (tdd SS4.1). */
  after;
  next;
  constructor(reason, after, next, cause) {
    super(`view/gap (${after}, ${next}) could not be filled: ${reason}`, { cause });
    this.name = "MuseGapFillError";
    this.reason = reason;
    this.after = after;
    this.next = next;
  }
};

// node_modules/@muse-code/sdk/dist/src/fold/item-store.js
var ItemStore = class {
  #items = /* @__PURE__ */ new Map();
  /** itemId -> field path -> accumulated text. */
  #deltas = /* @__PURE__ */ new Map();
  /** First-opened order; an itemId appears exactly once. */
  #order = [];
  #terminalUnknown = /* @__PURE__ */ new Set();
  #ephemeralSessionDiscarded = false;
  /**
   * Apply an `item/started` | `item/updated` | `item/completed` payload.
   * Replace iff the incoming revision is strictly higher (INV-003).
   */
  apply(item) {
    this.#assertSessionActive();
    const held = this.#items.get(item.itemId);
    if (held === void 0) {
      this.#items.set(item.itemId, item);
      this.#order.push(item.itemId);
      return { kind: "inserted", itemId: item.itemId };
    }
    if (item.revision <= held.revision) {
      return {
        kind: "ignoredStaleRevision",
        itemId: item.itemId,
        held: held.revision,
        offered: item.revision
      };
    }
    this.#items.set(item.itemId, item);
    return {
      kind: "replaced",
      itemId: item.itemId,
      from: held.revision,
      to: item.revision
    };
  }
  /**
   * Apply an `item/delta`: a UTF-8-safe append to the open item's field named
   * by `field` (default `"text"`), contiguous and lossless in cursor order.
   * The concatenation of all deltas for a field path equals that field's
   * value on the final `item/completed` object (INV-004, tdd SS4.3.1).
   */
  applyDelta(itemId, delta, field = "text") {
    this.#assertSessionActive();
    let fields = this.#deltas.get(itemId);
    if (fields === void 0) {
      fields = /* @__PURE__ */ new Map();
      this.#deltas.set(itemId, fields);
    }
    fields.set(field, (fields.get(field) ?? "") + delta);
    if (!this.#items.has(itemId)) {
      return { kind: "bufferedForAbsentItem", itemId, field };
    }
    return {
      kind: "appended",
      itemId,
      field,
      length: (fields.get(field) ?? "").length
    };
  }
  /** The accumulated delta text for a field path, or `undefined` if none. */
  accumulated(itemId, field = "text") {
    return this.#deltas.get(itemId)?.get(field);
  }
  /** Every field path that has accumulated deltas for this item. */
  accumulatedFields(itemId) {
    const fields = this.#deltas.get(itemId);
    return fields === void 0 ? [] : [...fields.keys()].sort();
  }
  get(itemId) {
    return this.#items.get(itemId);
  }
  has(itemId) {
    return this.#items.has(itemId);
  }
  /** Items in first-opened order (tdd SS4.9.1). */
  list() {
    const out = [];
    for (const id of this.#order) {
      const item = this.#items.get(id);
      if (item !== void 0)
        out.push(item);
    }
    return out;
  }
  /** The id of the most recently opened item, or `undefined` when empty. */
  lastOpenedItemId() {
    return this.#order.at(-1);
  }
  get size() {
    return this.#items.size;
  }
  /**
   * Seed from a snapshot's `state.items` (tdd SS4.9.1): every item at its
   * latest revision at the snapshot cursor, in first-opened order. Seeding
   * REPLACES the store — a snapshot is authoritative (tdd SS4.9), never
   * merged into stale local state.
   *
   * Delta accumulators are intentionally NOT seeded: a snapshot carries
   * streamed fields at their accumulated-so-far values on the item itself,
   * and `view/page` never replays ephemeral-sourced deltas (tdd SS4.7.3).
   */
  seed(items) {
    this.#assertSessionActive();
    this.#items.clear();
    this.#deltas.clear();
    this.#terminalUnknown.clear();
    this.#order.length = 0;
    for (const item of items) {
      if (!this.#items.has(item.itemId))
        this.#order.push(item.itemId);
      this.#items.set(item.itemId, item);
    }
  }
  /**
   * Permanently discard an ephemeral session after abnormal host death.
   *
   * The last wire item remains byte-for-byte intact: terminal-unknown is a
   * client display annotation, never a fabricated `item/completed` or wire
   * status (SS2.13.3b / SS4.4.3). Further events and snapshot seeding are
   * refused because this session has no resume surface.
   */
  markEphemeralHostDeath(isInProgress) {
    if (!this.#ephemeralSessionDiscarded) {
      for (const item of this.#items.values()) {
        if (isInProgress(item))
          this.#terminalUnknown.add(item.itemId);
      }
      this.#ephemeralSessionDiscarded = true;
    }
    return this.#order.filter((itemId) => this.#terminalUnknown.has(itemId)).map((itemId) => ({ kind: "terminalUnknown", itemId }));
  }
  isTerminalUnknown(itemId) {
    return this.#terminalUnknown.has(itemId);
  }
  get ephemeralSessionDiscarded() {
    return this.#ephemeralSessionDiscarded;
  }
  #assertSessionActive() {
    if (this.#ephemeralSessionDiscarded) {
      throw new MuseSessionDiscardedError("ephemeral session was discarded after abnormal host death");
    }
  }
};

// node_modules/@muse-code/sdk/dist/src/fold/state-store.js
var SessionStateStore = class {
  #values = /* @__PURE__ */ new Map();
  #cursors = /* @__PURE__ */ new Map();
  /**
   * Apply a state event. `cursor` is the event's `viewCursor`; when omitted
   * (a snapshot seed, which carries one cursor for the whole state) the value
   * is taken unconditionally.
   */
  apply(family, value, cursor) {
    const previous = this.#values.get(family);
    if (cursor !== void 0) {
      const seen = this.#cursors.get(family);
      if (seen !== void 0 && cursor === seen) {
        return {
          family,
          previous,
          current: previous ?? null,
          applied: false
        };
      }
      this.#cursors.set(family, cursor);
    }
    this.#values.set(family, value);
    return { family, previous, current: value, applied: true };
  }
  /**
   * Read a family. `undefined` means no fact has ever landed — distinct from
   * `null`, which means a fact cleared it. Absent is never fabricated
   * (tdd SS4.9.1).
   */
  get(family) {
    return this.#values.get(family);
  }
  has(family) {
    return this.#values.has(family);
  }
  /** Every family that holds a value, in insertion order. */
  families() {
    return [...this.#values.keys()];
  }
  /** Seed from a snapshot's state block: authoritative, replaces wholesale. */
  seed(entries, cursor) {
    this.#values.clear();
    this.#cursors.clear();
    for (const [family, value] of entries) {
      this.#values.set(family, value);
      if (cursor !== void 0)
        this.#cursors.set(family, cursor);
    }
  }
};

// node_modules/@muse-code/sdk/dist/src/fold/session-fold.js
var SessionFold = class _SessionFold {
  #itemStore = new ItemStore();
  #sessionStateStore = new SessionStateStore();
  /** Items, snapshot-only: the mutators are `apply()`'s, not the consumer's. */
  get items() {
    return this.#itemStore;
  }
  /**
   * Discharge the SS2.13.3b ephemeral host-death obligation over the item
   * half: every item still in progress becomes terminal-unknown and the fold
   * refuses further events (spec FM-002; slice 3's T030b).
   *
   * A FOLD-level method rather than a `FoldItems` entry on purpose. `items` is
   * snapshot-only — an allowlist whose whole job is that a store mutator can
   * never leak onto the consumer surface (PR #23087 review round) — and this
   * IS a mutator. Widening the allowlist to reach it would undo that; routing
   * it here keeps exactly one caller (`Session.hostExited`) and leaves the
   * read surface untouched. The in-progress probe stays the caller's, so the
   * store remains wire-shape-blind (INV-001).
   */
  markEphemeralHostDeath(isInProgress) {
    return this.#itemStore.markEphemeralHostDeath(isInProgress);
  }
  /**
   * The session-state families, keyed by notification method name. Named
   * `sessionState` rather than `state` because the surface contract reserves
   * `state` for the FR-008 aggregate that arrives with snapshot ingestion.
   * Snapshot-only, like `items`.
   */
  get sessionState() {
    return this.#sessionStateStore;
  }
  #turns = /* @__PURE__ */ new Map();
  #pendingApprovals = /* @__PURE__ */ new Map();
  #resolvedApprovals = /* @__PURE__ */ new Map();
  #pendingUserInputs = /* @__PURE__ */ new Map();
  #settledUserInputs = /* @__PURE__ */ new Map();
  #activeTurnId;
  #pendingGap;
  /** The turn currently running, if one is. */
  get activeTurnId() {
    return this.#activeTurnId;
  }
  /**
   * The outstanding delivery hole, or `undefined` when there is none (tdd
   * SS4.8, FM-003).
   *
   * COALESCED, keeping the FIRST `after`: consecutive overflows are one hole
   * from a filler's point of view, which is the client mirror of the server's
   * own D-16487-1 bracket rule. A recovery walks `(after, next)` and calls
   * `gapFilled(next)` with the target it actually reached, so a hole that grew
   * while the walk was in flight cannot be reported filled.
   */
  get pendingGap() {
    return this.#pendingGap;
  }
  /**
   * Is this fold current with the session view?
   *
   * FM-003's "only then reports current": false from the moment a `view/gap`
   * folds until its hole is filled. Live events keep folding meanwhile — they
   * are real facts and dropping them would add a second hole — so this flag is
   * the ONLY statement that the transcript has a hole in it.
   */
  get current() {
    return this.#pendingGap === void 0;
  }
  /**
   * A recovery filled the hole up to `next`. Returns whether it cleared.
   *
   * EQUALITY, never a relational compare (tdd SS4.1): the argument is the
   * target the walk reached, and it clears only when that is still the
   * outstanding target. A gap that arrived mid-walk left a newer `next`, so
   * this answers `false` and the fold stays not-current — the truthful answer,
   * since the second hole is unfilled.
   *
   * A fold-level mutator with the same rationale as `markEphemeralHostDeath`:
   * `items`/`sessionState` are snapshot-only allowlists, and this belongs to
   * neither store.
   */
  gapFilled(next) {
    if (this.#pendingGap?.next !== next)
      return false;
    this.#pendingGap = void 0;
    return true;
  }
  apply(event) {
    if (event.params === null || typeof event.params !== "object" || Array.isArray(event.params)) {
      return { kind: "ignoredMissingParams", method: event.method };
    }
    const typed = event;
    switch (typed.method) {
      case "item/started":
      case "item/updated":
      case "item/completed":
        return { kind: "item", outcome: this.#itemStore.apply(typed.params.item) };
      case "item/delta":
        return {
          kind: "itemDelta",
          outcome: this.#itemStore.applyDelta(typed.params.itemId, typed.params.delta, typed.params.field ?? "text")
        };
      case "turn/started":
        return this.#turnStarted(typed.params);
      case "turn/completed":
        return this.#turnCompleted(typed.params);
      case "turn/retracted":
        return this.#turnRetracted(typed.params);
      case "turn/unqueued":
        return this.#turnUnqueued(typed.params);
      case "turn/retryScheduled":
        return this.#turnRetryScheduled(typed.params);
      case "approval/requested":
        return this.#approvalRequested(typed.params);
      case "approval/updated":
        return this.#approvalUpdated(typed.params);
      case "approval/resolved":
        return this.#approvalResolved(typed.params);
      case "userInput/requested":
        return this.#userInputRequested(typed.params);
      case "userInput/settled":
        return this.#userInputSettled(typed.params);
      case "view/gap":
        return this.#deliveryGap(typed.params);
      case "session/modelChanged":
      case "session/goalChanged":
      case "session/todoListChanged":
      case "session/branchChanged":
      case "session/tokenUsage":
      case "session/contextUsage":
      case "session/approvalModeChanged":
        return {
          kind: "sessionState",
          outcome: this.#sessionStateStore.apply(typed.method, typed.params, typed.params.viewCursor)
        };
      default: {
        const unrecognized = event;
        return { kind: "ignoredUnrecognizedMethod", method: unrecognized.method };
      }
    }
  }
  /** Turns in first-observed order. */
  turns() {
    return [...this.#turns.values()].map((turn) => _SessionFold.#turnSnapshot(turn));
  }
  turn(turnId) {
    const held = this.#turns.get(turnId);
    return held === void 0 ? void 0 : _SessionFold.#turnSnapshot(held);
  }
  /** Approvals awaiting a durable terminal, in first-observed order. */
  pendingApprovals() {
    return [...this.#pendingApprovals.entries()].map(([approvalId, held]) => ({
      approvalId,
      requested: held.requested,
      ...held.latestUpdate !== void 0 ? { latestUpdate: held.latestUpdate } : {}
    }));
  }
  /** The winning durable terminal per approval, in first-observed order. */
  resolvedApprovals() {
    return [...this.#resolvedApprovals.values()];
  }
  /**
   * Prompts awaiting a durable settlement, in first-observed order. The
   * entries ARE the generated request params — the wire shape already carries
   * `userInputId`, so a wrapper would only duplicate it (unlike
   * `PendingApproval`, which earns its wrapper with `latestUpdate`).
   */
  pendingUserInputs() {
    return [...this.#pendingUserInputs.values()];
  }
  /** The winning durable settlement per prompt, in first-observed order. */
  settledUserInputs() {
    return [...this.#settledUserInputs.values()];
  }
  // ---- turn lifecycle -----------------------------------------------------
  #turnStarted(params) {
    const turn = this.#turnFor(params.turnId);
    if (turn.state !== "running") {
      return { kind: "ignoredStaleFrame", method: "turn/started", id: params.turnId };
    }
    turn.commandId = params.commandId;
    turn.state = "running";
    this.#activeTurnId = params.turnId;
    return { kind: "turn", turnId: params.turnId, state: turn.state };
  }
  #turnCompleted(params) {
    const turn = this.#turnFor(params.turnId);
    if (turn.state === "retracted" || turn.state === "unqueued") {
      return { kind: "ignoredStaleFrame", method: "turn/completed", id: params.turnId };
    }
    turn.state = "settled";
    turn.terminal = params.terminal;
    if (params.error !== void 0)
      turn.error = params.error;
    turn.retryScheduled = void 0;
    this.#clearActive(params.turnId);
    return { kind: "turn", turnId: params.turnId, state: turn.state };
  }
  #turnRetracted(params) {
    const turn = this.#turnFor(params.turnId);
    turn.commandId = params.commandId;
    turn.state = "retracted";
    this.#clearActive(params.turnId);
    return { kind: "turn", turnId: params.turnId, state: turn.state };
  }
  #turnUnqueued(params) {
    const turn = this.#turnFor(params.turnId);
    turn.commandId = params.commandId;
    turn.state = "unqueued";
    this.#clearActive(params.turnId);
    return { kind: "turn", turnId: params.turnId, state: turn.state };
  }
  #turnRetryScheduled(params) {
    const turn = this.#turnFor(params.turnId);
    if (turn.state !== "running") {
      return { kind: "ignoredStaleFrame", method: "turn/retryScheduled", id: params.turnId };
    }
    turn.retryScheduled = params;
    return { kind: "turn", turnId: params.turnId, state: turn.state };
  }
  #turnFor(turnId) {
    const held = this.#turns.get(turnId);
    if (held !== void 0)
      return held;
    const fresh = { turnId, state: "running" };
    this.#turns.set(turnId, fresh);
    return fresh;
  }
  #clearActive(turnId) {
    if (this.#activeTurnId === turnId)
      this.#activeTurnId = void 0;
  }
  static #turnSnapshot(turn) {
    return {
      turnId: turn.turnId,
      state: turn.state,
      ...turn.commandId !== void 0 ? { commandId: turn.commandId } : {},
      ...turn.terminal !== void 0 ? { terminal: turn.terminal } : {},
      ...turn.error !== void 0 ? { error: turn.error } : {},
      ...turn.retryScheduled !== void 0 ? { retryScheduled: turn.retryScheduled } : {}
    };
  }
  // ---- the delivery-plane marker ------------------------------------------
  #deliveryGap(params) {
    this.#pendingGap = {
      after: this.#pendingGap?.after ?? params.after,
      next: params.next,
      sessionId: params.sessionId
    };
    return { after: params.after, kind: "deliveryGap", next: params.next };
  }
  // ---- approvals and user input as fold inputs ----------------------------
  #approvalRequested(params) {
    if (this.#resolvedApprovals.has(params.approvalId)) {
      return { kind: "ignoredStaleFrame", method: "approval/requested", id: params.approvalId };
    }
    this.#pendingApprovals.set(params.approvalId, { requested: params });
    return { kind: "approvalPending", approvalId: params.approvalId };
  }
  #approvalUpdated(params) {
    const held = this.#pendingApprovals.get(params.approvalId);
    if (held === void 0) {
      return { kind: "ignoredStaleFrame", method: "approval/updated", id: params.approvalId };
    }
    held.latestUpdate = params;
    return { kind: "approvalPending", approvalId: params.approvalId };
  }
  #approvalResolved(params) {
    this.#pendingApprovals.delete(params.approvalId);
    const firstTerminal = !this.#resolvedApprovals.has(params.approvalId);
    if (firstTerminal)
      this.#resolvedApprovals.set(params.approvalId, params);
    return { kind: "approvalResolved", approvalId: params.approvalId, firstTerminal };
  }
  #userInputRequested(params) {
    if (this.#settledUserInputs.has(params.userInputId)) {
      return { kind: "ignoredStaleFrame", method: "userInput/requested", id: params.userInputId };
    }
    this.#pendingUserInputs.set(params.userInputId, params);
    return { kind: "userInputPending", userInputId: params.userInputId };
  }
  #userInputSettled(params) {
    this.#pendingUserInputs.delete(params.userInputId);
    const firstSettlement = !this.#settledUserInputs.has(params.userInputId);
    if (firstSettlement)
      this.#settledUserInputs.set(params.userInputId, params);
    return { kind: "userInputSettled", userInputId: params.userInputId, firstSettlement };
  }
};

// node_modules/@muse-code/sdk/dist/src/pending/pending-command-set.js
var COMMAND_REJECTED_CODE = -32030;
var COMMAND_REJECTED_KIND = "commandRejected";
var QUEUED_DISPOSITION = "queued";
var PendingCommandSet = class _PendingCommandSet {
  #entries = /* @__PURE__ */ new Map();
  #ephemeralDiscardedCommandIds;
  #discarded = false;
  #nextSubmissionIndex = 0;
  constructor(options) {
    this.#ephemeralDiscardedCommandIds = options?.discardedCommandIds ?? /* @__PURE__ */ new Set();
  }
  /**
   * Record a submission. `anchorAfterItemId` is the last item present in the
   * client's fold right now (SS4.13 insertion point).
   */
  submitted(params) {
    this.#assertNotEphemeralReplay(params.commandId);
    this.#assertSessionActive();
    if (this.#entries.has(params.commandId)) {
      return;
    }
    const entry = {
      commandId: params.commandId,
      input: params.input,
      anchorAfterItemId: params.anchorAfterItemId ?? null,
      submissionIndex: this.#nextSubmissionIndex++
    };
    if (params.displayText !== void 0)
      entry.displayText = params.displayText;
    this.#entries.set(params.commandId, entry);
  }
  /** The submit (or a replay) was acked. */
  acked(commandId, ack) {
    const entry = this.#entries.get(commandId);
    if (entry === void 0)
      return;
    entry.ack = ack;
  }
  /**
   * The submit (or a replay) answered with an error.
   *
   * Only a durable `commandRejected` (-32030) is a settlement. Every other
   * error admits nothing — the other SS3.1.2 admission errors and SS1's
   * envelope errors, `inputTooLarge` among them — so the entry HOLDS while
   * the client retries with the same `commandId` (SS4.13 "Nothing-admitted
   * errors are not settlements").
   */
  ackErrored(commandId, error) {
    const entry = this.#entries.get(commandId);
    if (entry === void 0)
      return "held";
    if (!_PendingCommandSet.isSettlement(error))
      return "held";
    return this.#retire(entry, this.#rejectionRetirement(entry, error));
  }
  /**
   * The client has decided to stop retrying a nothing-admitted error. The
   * entry must not linger as a durable-looking echo (SS4.13).
   */
  stopRetrying(commandId) {
    const entry = this.#entries.get(commandId);
    if (entry === void 0)
      return void 0;
    return this.#retire(entry, {
      kind: "retryAbandonedByClient",
      commandId,
      input: entry.input,
      restoreToComposer: true
    });
  }
  /**
   * A `userMessage` item carrying this `commandId` folded in: the entry
   * materialized and the item replaces it at the item's own transcript
   * position (SS4.13 "Materialized").
   *
   * Multi-client echo de-duplication falls out of the same join: a
   * `userMessage` with no matching local entry is another client's
   * submission — this returns `undefined` and the caller renders it plainly.
   */
  observedUserMessage(commandId, itemId) {
    const entry = this.#entries.get(commandId);
    if (entry === void 0)
      return void 0;
    return this.#retire(entry, { kind: "materialized", commandId, matchedBy: "userMessage", itemId });
  }
  /**
   * A reclaim this client actually observed (its own reclaim ack, or any live
   * fold D-024's lane charters). Retire immediately — same composer restore,
   * without waiting for a snapshot join (SS4.13 "Reclaimed").
   */
  observedReclaim(commandId) {
    const entry = this.#entries.get(commandId);
    if (entry === void 0)
      return void 0;
    return this.#retire(entry, {
      kind: "reclaimed",
      commandId,
      input: entry.input,
      restoreToComposer: true
    });
  }
  /**
   * Queue movement: a `turn/started` or `turn/completed` for a turn that is
   * NOT the entry's own.
   *
   * SS4.3 carries no view event for a command-intake settlement, so a
   * post-ack rejection reaches a live client only by replay: on each such
   * event a client holding an acked-QUEUED entry MUST re-verify it by
   * replaying its `commandId`. Queue movement is the trigger precisely
   * because a queued turn's fate is decided at its launch boundary — no
   * polling loop and no invented timeout (SS3.1.3 stays intact).
   *
   * @returns the `commandId`s the caller must replay.
   */
  observedQueueMovement(turnId) {
    const out = [];
    for (const entry of this.#entries.values()) {
      if (entry.ack === void 0)
        continue;
      if (entry.ack.disposition !== QUEUED_DISPOSITION)
        continue;
      if (entry.ack.turnId === turnId)
        continue;
      out.push(entry.commandId);
    }
    return out;
  }
  /**
   * Feed back a `commandId` replay answer (SS3.1.1 — always safe).
   *
   * Three shapes, per SS4.13's rejected/abandoned arms:
   *  - a durable rejection: retire (reason `"abandoned"` → Abandoned arm,
   *    any other reason → Rejected arm);
   *  - the original ack, still pending: keep waiting;
   *  - an ack whose staleness only a snapshot can prove: keep waiting — the
   *    reclaimed signature needs `queuedTurns` in hand (`joinSnapshot`).
   */
  replayAnswered(commandId, answer) {
    this.#assertNotEphemeralReplay(commandId);
    const entry = this.#entries.get(commandId);
    if (entry === void 0)
      return "held";
    if (answer.kind === "ack") {
      entry.ack = answer.ack;
      return "held";
    }
    if (!_PendingCommandSet.isSettlement(answer.error))
      return "held";
    return this.#retire(entry, this.#rejectionRetirement(entry, answer.error));
  }
  /**
   * Reconnect with NO snapshot (`history.mode: "none"`, the default
   * cursor-resume path). There is no join to run, so reconnect itself is the
   * trigger: replay each ACKED entry's `commandId` once; resubmit each
   * UNACKED entry's same `commandId` once before any retire-to-composer.
   *
   * Without `queuedTurns` in hand the reclaimed signature is undecidable, so
   * a stale `"queued"` ack waits for the next snapshot join or queue
   * movement — never a locally invented terminal.
   */
  reconnectedWithoutSnapshot() {
    const mustReplay = [];
    const mustResubmit = [];
    for (const entry of this.#ordered()) {
      if (entry.ack === void 0) {
        mustResubmit.push(entry.commandId);
      } else {
        mustReplay.push(entry.commandId);
      }
    }
    return {
      retirements: [],
      mustReplay,
      mustResubmit,
      kept: this.#ordered().map((e) => e.commandId)
    };
  }
  /**
   * Join local entries against an authoritative snapshot (SS4.9), by
   * `commandId`. The five arms, in the order SS4.13 states them.
   */
  joinSnapshot(facts) {
    const retirements = [];
    const mustReplay = [];
    const mustResubmit = [];
    const userMessageItemByCommandId = /* @__PURE__ */ new Map();
    for (const pair of facts.userMessageCommandIds) {
      userMessageItemByCommandId.set(pair.commandId, pair.itemId);
    }
    const queuedIndexByCommandId = /* @__PURE__ */ new Map();
    facts.queuedTurns.forEach((q, index) => queuedIndexByCommandId.set(q.commandId, index));
    for (const entry of this.#ordered()) {
      const { commandId } = entry;
      const userMessageItemId = userMessageItemByCommandId.get(commandId);
      if (userMessageItemId !== void 0) {
        retirements.push(this.#retire(entry, {
          kind: "materialized",
          commandId,
          matchedBy: "userMessage",
          itemId: userMessageItemId
        }));
        continue;
      }
      if (facts.activeTurn?.commandId === commandId) {
        retirements.push(this.#retire(entry, { kind: "materialized", commandId, matchedBy: "activeTurn" }));
        continue;
      }
      const queuedIndex = queuedIndexByCommandId.get(commandId);
      if (queuedIndex !== void 0) {
        entry.queuedOrder = queuedIndex;
        entry.anchorAfterItemId = facts.lastItemId;
        continue;
      }
      if (entry.ack !== void 0 && facts.activeTurn !== null && entry.ack.turnId === facts.activeTurn.turnId) {
        continue;
      }
      if (entry.ack !== void 0) {
        mustReplay.push(commandId);
        continue;
      }
      mustResubmit.push(commandId);
    }
    return {
      retirements,
      mustReplay,
      mustResubmit,
      kept: this.#ordered().map((e) => e.commandId)
    };
  }
  /**
   * The reclaimed signature, decidable only with a snapshot in hand: an
   * acked-queued entry ABSENT from the snapshot's `queuedTurns` whose replay
   * still answers the stale `"queued"` ack retires as *reclaimed* at the
   * snapshot join (SS4.13 "Reclaimed").
   *
   * Call this with the replay answer for a `mustReplay` entry produced by
   * `joinSnapshot`, passing the same snapshot's `queuedTurns` commandIds.
   */
  resolveReplayAtJoin(commandId, answer, snapshotQueuedCommandIds) {
    this.#assertNotEphemeralReplay(commandId);
    const entry = this.#entries.get(commandId);
    if (entry === void 0)
      return "held";
    if (answer.kind === "error") {
      if (!_PendingCommandSet.isSettlement(answer.error))
        return "held";
      return this.#retire(entry, this.#rejectionRetirement(entry, answer.error));
    }
    const stillQueuedByServer = new Set(snapshotQueuedCommandIds).has(commandId);
    if (answer.ack.disposition === QUEUED_DISPOSITION && !stillQueuedByServer) {
      return this.#retire(entry, {
        kind: "reclaimed",
        commandId,
        input: entry.input,
        restoreToComposer: true
      });
    }
    entry.ack = answer.ack;
    return "held";
  }
  /**
   * Abnormal death of an EPHEMERAL-profile host (SS2.13, SS4.4.3 carve-out):
   * nothing is ever settled, replaying a `commandId` at a new host is
   * forbidden, and every entry falls under the discard obligation as
   * terminal-unknown — a client-side annotation, never a wire fact.
   */
  discardEphemeral() {
    const out = [];
    for (const entry of this.#ordered()) {
      this.#ephemeralDiscardedCommandIds.add(entry.commandId);
      out.push(this.#retire(entry, {
        kind: "terminalUnknown",
        commandId: entry.commandId,
        input: entry.input
      }));
    }
    this.#discarded = true;
    return out;
  }
  /** Has the ephemeral discard closed this set? */
  get discarded() {
    return this.#discarded;
  }
  #assertSessionActive() {
    if (this.#discarded) {
      throw new MuseSessionDiscardedError("ephemeral session was discarded after abnormal host death; it accepts no new submissions");
    }
  }
  #assertNotEphemeralReplay(commandId) {
    if (this.#ephemeralDiscardedCommandIds.has(commandId)) {
      throw new MuseSessionDiscardedError(`ephemeral host died; commandId \`${commandId}\` cannot be replayed against a new host`);
    }
  }
  /**
   * Entries in render order.
   *
   * Before any join this is submission order. After a join, entries the
   * server confirmed queued are re-anchored to the end of the reconciled
   * fold and ordered among themselves by `queuedTurns` — so they sort after
   * the submission-anchored entries (steers and unacked), which keep their
   * own anchors. That is SS4.13's "entries render in submission order, and
   * for queued submits the server-confirmed order wins whenever it is
   * observed".
   */
  list() {
    return this.#ordered().map((entry) => {
      const out = {
        commandId: entry.commandId,
        input: entry.input,
        anchorAfterItemId: entry.anchorAfterItemId,
        submissionIndex: entry.submissionIndex,
        ...entry.displayText !== void 0 ? { displayText: entry.displayText } : {},
        ...entry.ack !== void 0 ? { ack: entry.ack } : {},
        ...entry.queuedOrder !== void 0 ? { queuedOrder: entry.queuedOrder } : {}
      };
      return out;
    });
  }
  get(commandId) {
    return this.list().find((e) => e.commandId === commandId);
  }
  has(commandId) {
    return this.#entries.has(commandId);
  }
  get size() {
    return this.#entries.size;
  }
  /**
   * Only a durable `commandRejected` (-32030) settles a command. Everything
   * else admitted nothing (SS4.13).
   *
   * The registry binds `-32030` <-> `commandRejected` one-to-one (SS3.1.2
   * Appendix B), so a response where the two fields DISAGREE is a server
   * fault in which one field still asserts the durable rejection. Either
   * signal settles (OR): SS3.1.2's stated bias for unfamiliar vocabulary is
   * toward terminal ("treat unknown reasons as terminal rejections"), and
   * holding forever on a half-asserted rejection strands the entry as the
   * durable-looking echo SS4.13 forbids.
   */
  static isSettlement(error) {
    return error.code === COMMAND_REJECTED_CODE || error.kind === COMMAND_REJECTED_KIND;
  }
  #rejectionRetirement(entry, error) {
    const reason = error.reason ?? "";
    if (reason === "abandoned") {
      return {
        kind: "abandoned",
        commandId: entry.commandId,
        input: entry.input,
        restoreToComposer: true
      };
    }
    return {
      kind: "rejected",
      commandId: entry.commandId,
      reason,
      input: entry.input,
      restoreToComposer: true
    };
  }
  #retire(entry, retirement) {
    this.#entries.delete(entry.commandId);
    return retirement;
  }
  #ordered() {
    const submissionAnchored = [];
    const launchOrdered = [];
    for (const entry of this.#entries.values()) {
      (entry.queuedOrder === void 0 ? submissionAnchored : launchOrdered).push(entry);
    }
    submissionAnchored.sort((a, b) => a.submissionIndex - b.submissionIndex);
    launchOrdered.sort((a, b) => (a.queuedOrder ?? 0) - (b.queuedOrder ?? 0));
    return [...submissionAnchored, ...launchOrdered];
  }
};

// node_modules/@muse-code/sdk/dist/src/connection/connection.js
var DEFAULT_FRAME_LIMIT_BYTES = 10485760;
var submissionTail = Symbol("Connection.submissionTail");
var MspError = class extends Error {
  code;
  kind;
  data;
  retryable;
  constructor(error) {
    super(error.message);
    this.name = "MspError";
    this.code = error.code;
    this.kind = error.data?.kind ?? "unknown";
    this.data = error.data === void 0 ? {} : { ...error.data };
    this.retryable = error.data?.retryable;
  }
};
var ProtocolError = class extends Error {
  line;
  constructor(message2, line) {
    super(message2);
    this.name = "ProtocolError";
    this.line = line;
  }
};
function requestKey(id) {
  return `${typeof id === "number" ? "number" : "string"}:${String(id)}`;
}
function utf8ByteLength(text) {
  let bytes = 0;
  for (const scalar of text) {
    const point = scalar.codePointAt(0);
    bytes += point <= 127 ? 1 : point <= 2047 ? 2 : point <= 65535 ? 3 : 4;
  }
  return bytes;
}
function truncateToUtf8Bytes(text, limitBytes) {
  let bytes = 0;
  let end = 0;
  for (const scalar of text) {
    const point = scalar.codePointAt(0);
    const width = point <= 127 ? 1 : point <= 2047 ? 2 : point <= 65535 ? 3 : 4;
    if (bytes + width > limitBytes)
      break;
    bytes += width;
    end += scalar.length;
  }
  return text.slice(0, end);
}
function canonical(value) {
  if (Array.isArray(value))
    return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value;
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
function createUuidV7Mint() {
  let lastMs = -1;
  let sequence = 0;
  return () => {
    let now2 = Date.now();
    if (now2 <= lastMs) {
      now2 = lastMs;
      sequence += 1;
      if (sequence > 4095) {
        now2 += 1;
        sequence = 0;
      }
    } else {
      sequence = 0;
    }
    lastMs = now2;
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    let timestamp = now2;
    for (let index = 5; index >= 0; index -= 1) {
      bytes[index] = timestamp & 255;
      timestamp = Math.floor(timestamp / 256);
    }
    bytes[6] = 112 | sequence >> 8 & 15;
    bytes[7] = sequence & 255;
    bytes[8] = bytes[8] & 63 | 128;
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
}
async function defaultRetryDelay(attempt) {
  const ceilingMs = Math.min(2e3, 50 * 2 ** Math.max(0, attempt - 1));
  const delayMs = Math.floor(Math.random() * (ceilingMs + 1));
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
var Connection = class {
  #transport;
  #frameLimitBytes;
  #mintCommandId;
  #mintRequestId;
  #pending = /* @__PURE__ */ new Map();
  #commands = /* @__PURE__ */ new Map();
  #nextRequestId = 1;
  #serverRequestHandler;
  #notificationHandler;
  #protocolErrorHandler;
  #writeTail = Promise.resolve();
  // Settles when every accepted frame has been HANDED to the transport, as
  // opposed to #writeTail, which settles when the peer has taken it.
  #submitTail = Promise.resolve();
  #writeFailure;
  #buffer = "";
  #bufferBytes = 0;
  // FR-012: incremental accounting — never a full-buffer rescan per chunk
  // FR-012: the last UTF-16 unit of #buffer (-1 when empty), maintained from each
  // fresh chunk so the surrogate-pair reconciliation below never READS #buffer on
  // the hot no-newline path — reading it (charCodeAt/indexOf/regex) flattens the
  // V8 rope and copies the whole buffer per chunk, the O(bytes^2) this FR bans.
  #bufferTailCode = -1;
  #droppingOversized = false;
  #finished = false;
  #closedPromise;
  #resolveClosed;
  constructor(transport, options) {
    this.#transport = transport;
    this.#frameLimitBytes = options?.frameLimitBytes ?? DEFAULT_FRAME_LIMIT_BYTES;
    this.#mintCommandId = options?.mintCommandId ?? createUuidV7Mint();
    this.#mintRequestId = options?.mintRequestId ?? (() => {
      const id = this.#nextRequestId;
      this.#nextRequestId += 1;
      return id;
    });
    this.#closedPromise = new Promise((resolve) => {
      this.#resolveClosed = resolve;
    });
    void this.#readLoop();
  }
  get closed() {
    return this.#closedPromise;
  }
  /** See {@link submissionTail}. */
  [submissionTail]() {
    return this.#submitTail;
  }
  request(method, params) {
    if (this.#finished)
      return Promise.reject(new ProtocolError("connection is closed"));
    const id = this.#mintRequestId();
    if (typeof id !== "string" && (typeof id !== "number" || !Number.isInteger(id))) {
      return Promise.reject(new ProtocolError("request id must be a string or integer"));
    }
    if (this.#pending.has(requestKey(id))) {
      return Promise.reject(new ProtocolError(`request id ${String(id)} is already in flight`));
    }
    const request = {
      jsonrpc: "2.0",
      id,
      method,
      ...params === void 0 ? {} : { params }
    };
    return new Promise((resolve, reject) => {
      this.#pending.set(requestKey(id), { resolve, reject });
      void this.#write(request).catch((error) => {
        this.#pending.delete(requestKey(id));
        reject(error);
      });
    });
  }
  /**
   * Take one id from THIS connection's single `commandId` minter (INV-013).
   *
   * Exposed for the callers that need the id BEFORE the ack: `sendUserTurn`
   * records its optimistic SS4.13 entry under it, and an entry created only on
   * the ack is invisible for exactly the window it exists to cover. The
   * alternative was a facade-side mint, which is the second minter INV-013
   * forbids — delegating here keeps the single-minter property intact and
   * preserves the injected `mintCommandId` seam for deterministic transcripts.
   *
   * Pair it with `command(..., { commandId })`, which reuses the id instead of
   * minting a second one.
   */
  mintCommandId() {
    return this.#mintCommandId();
  }
  notify(method, params) {
    const notification = {
      jsonrpc: "2.0",
      method,
      ...params === void 0 ? {} : { params }
    };
    void this.#write(notification).catch((error) => this.#finish(error));
  }
  onServerRequest(handler) {
    this.#serverRequestHandler = handler;
  }
  onNotification(handler) {
    this.#notificationHandler = handler;
  }
  onProtocolError(handler) {
    this.#protocolErrorHandler = handler;
  }
  async flush() {
    await this.#writeTail;
    if (this.#writeFailure !== void 0)
      throw this.#writeFailure;
  }
  async command(method, params, options) {
    const commandId = options?.commandId ?? this.#mintCommandId();
    const commandParams = { ...params, commandId };
    const signature = canonical({ method, params: commandParams });
    const memory = this.#commands.get(commandId);
    if (memory !== void 0 && memory.signature !== signature) {
      throw new ProtocolError(`commandId ${commandId} was reused with a different payload`);
    }
    const remembered = memory ?? { signature };
    this.#commands.set(commandId, remembered);
    const maxAttempts = Math.max(1, options?.maxAttempts ?? 3);
    const retryDelay = options?.retryDelay ?? defaultRetryDelay;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const ack = await this.request(method, commandParams);
        if (ack["commandId"] !== void 0 && ack["commandId"] !== commandId) {
          throw new ProtocolError(`${method} ack commandId ${String(ack["commandId"])} did not echo ${commandId}`);
        }
        if (remembered.ack !== void 0 && canonical(remembered.ack) !== canonical(ack)) {
          throw new ProtocolError(`${method} replay for commandId ${commandId} did not return a value-identical ack`);
        }
        remembered.ack = { ...ack };
        return ack;
      } catch (error) {
        const retryableNothingAdmitted = error instanceof MspError && (error.code === -32001 && error.kind === "overloaded" || error.code === -32031 && error.kind === "backpressured");
        if (!retryableNothingAdmitted || attempt === maxAttempts)
          throw error;
        await retryDelay(attempt, error);
      }
    }
    throw new ProtocolError("unreachable command retry state");
  }
  async close() {
    const tail = this.#writeTail;
    if (this.#transport.close !== void 0) {
      await this.#transport.close(this.#submitTail);
      await tail;
    } else {
      this.#finish(new ProtocolError("connection closed"));
    }
    await this.#closedPromise;
  }
  async #write(frame) {
    if (this.#finished)
      throw new ProtocolError("connection is closed");
    const line = `${JSON.stringify(frame)}
`;
    let markSubmitted;
    const submitted = new Promise((resolve) => {
      markSubmitted = resolve;
    });
    this.#submitTail = this.#submitTail.then(() => submitted);
    const write = this.#writeTail.then(async () => {
      try {
        if (this.#finished)
          throw new ProtocolError("connection is closed");
        const inFlight = this.#transport.write(line);
        markSubmitted();
        await inFlight;
      } catch (error) {
        markSubmitted();
        throw error;
      }
    });
    this.#writeTail = write.catch((error) => {
      this.#writeFailure = error;
      this.#finish(error);
    });
    await write;
  }
  async #readLoop() {
    try {
      for await (const chunk of this.#transport.incoming)
        this.#ingest(chunk);
      if (!this.#droppingOversized && this.#buffer.length > 0) {
        this.#protocolError(new ProtocolError("inbound frame ended without a newline", this.#buffer));
      }
      this.#finish(new ProtocolError("connection reached EOF"));
    } catch (error) {
      this.#finish(error);
    }
  }
  #ingest(chunk) {
    let remaining = chunk;
    if (this.#droppingOversized) {
      const newline = remaining.indexOf("\n");
      if (newline < 0)
        return;
      this.#droppingOversized = false;
      remaining = remaining.slice(newline + 1);
    }
    if (remaining.length === 0)
      return;
    const chunkHead = remaining.charCodeAt(0);
    if (this.#bufferTailCode >= 55296 && this.#bufferTailCode <= 56319 && chunkHead >= 56320 && chunkHead <= 57343) {
      this.#bufferBytes -= 2;
    }
    this.#buffer += remaining;
    this.#bufferBytes += utf8ByteLength(remaining);
    this.#bufferTailCode = remaining.charCodeAt(remaining.length - 1);
    if (remaining.includes("\n")) {
      while (true) {
        const newline = this.#buffer.indexOf("\n");
        if (newline < 0)
          break;
        const line = this.#buffer.slice(0, newline);
        this.#buffer = this.#buffer.slice(newline + 1);
        this.#bufferBytes -= utf8ByteLength(line) + 1;
        this.#line(line);
      }
    }
    if (this.#bufferBytes > this.#frameLimitBytes) {
      this.#protocolError(new ProtocolError(`inbound frame exceeds ${this.#frameLimitBytes} bytes`, truncateToUtf8Bytes(this.#buffer, this.#frameLimitBytes)));
      this.#buffer = "";
      this.#bufferBytes = 0;
      this.#bufferTailCode = -1;
      this.#droppingOversized = true;
    }
  }
  #line(raw) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.trim().length === 0)
      return;
    if (utf8ByteLength(line) > this.#frameLimitBytes) {
      this.#protocolError(new ProtocolError(`inbound frame exceeds ${this.#frameLimitBytes} bytes`, truncateToUtf8Bytes(line, this.#frameLimitBytes)));
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.#protocolError(new ProtocolError("inbound frame is not valid JSON", line));
      return;
    }
    if (!isObject(parsed) || parsed["jsonrpc"] !== "2.0") {
      this.#protocolError(new ProtocolError("inbound frame is not a JSON-RPC 2.0 object", line));
      return;
    }
    const method = parsed["method"];
    const id = parsed["id"];
    if (typeof method === "string") {
      if (typeof id === "string" || typeof id === "number") {
        if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
          this.#protocolError(new ProtocolError("server request id must be a positive integer", line));
          return;
        }
        void this.#serverRequest(parsed).catch((error) => {
          this.#finish(error);
        });
        return;
      }
      this.#notificationHandler?.(parsed);
      return;
    }
    if (typeof id !== "string" && typeof id !== "number") {
      this.#protocolError(new ProtocolError("response has no usable id", line));
      return;
    }
    this.#response(parsed, id, line);
  }
  #response(frame, id, line) {
    const pending = this.#pending.get(requestKey(id));
    if (pending === void 0) {
      this.#protocolError(new ProtocolError(`response for unknown request id ${String(id)}`, line));
      return;
    }
    const hasResult = Object.hasOwn(frame, "result");
    const hasError = Object.hasOwn(frame, "error");
    if (hasResult === hasError) {
      const violation = new ProtocolError("response must carry exactly one of result or error", line);
      this.#pending.delete(requestKey(id));
      pending.reject(violation);
      this.#protocolError(violation);
      return;
    }
    this.#pending.delete(requestKey(id));
    if (hasResult) {
      const result = frame["result"];
      if (!isObject(result)) {
        pending.reject(new ProtocolError("response result must be an object", line));
        return;
      }
      pending.resolve(result);
      return;
    }
    const error = frame["error"];
    if (!isObject(error) || typeof error["code"] !== "number" || !Number.isInteger(error["code"]) || typeof error["message"] !== "string") {
      pending.reject(new ProtocolError("error response has an invalid error object", line));
      return;
    }
    const data = error["data"];
    if (!isObject(data) || typeof data["kind"] !== "string") {
      pending.reject(new ProtocolError("MSP error response has no data.kind", line));
      return;
    }
    pending.reject(new MspError({
      code: error["code"],
      message: error["message"],
      data
    }));
  }
  async #serverRequest(request) {
    const id = request.id;
    try {
      if (this.#serverRequestHandler === void 0) {
        throw new MspError({
          code: -32601,
          message: `method not found: ${request.method}`,
          data: { kind: "methodNotFound", retryable: false }
        });
      }
      const result = await this.#serverRequestHandler(request);
      await this.#write({ jsonrpc: "2.0", id, result }).catch((writeError) => this.#finish(writeError));
    } catch (error) {
      const typed = error instanceof MspError ? error : new MspError({
        code: -32603,
        message: error instanceof Error ? error.message : "server request handler failed",
        data: { kind: "internal" }
      });
      await this.#write({
        jsonrpc: "2.0",
        id,
        error: {
          code: typed.code,
          message: typed.message,
          data: typed.data
        }
      }).catch((writeError) => this.#finish(writeError));
    }
  }
  #protocolError(error) {
    this.#protocolErrorHandler?.(error);
  }
  #finish(reason) {
    if (this.#finished)
      return;
    this.#finished = true;
    const error = reason instanceof Error ? reason : new ProtocolError(String(reason));
    for (const pending of this.#pending.values())
      pending.reject(error);
    this.#pending.clear();
    this.#resolveClosed?.();
    this.#resolveClosed = void 0;
  }
};

// node_modules/@muse-code/sdk/dist/src/connection/spawn.js
var import_node_child_process = require("node:child_process");
var DEFAULT_STDERR_MAX_BYTES = 8 * 1024;
var DEFAULT_STDERR_MAX_LINES = 100;
var DEFAULT_SHUTDOWN_TIMEOUT_MS = 3e4;
var SIGTERM_GRACE_MS = 2e3;
var MAX_SHUTDOWN_TIMEOUT_MS = 2147483647;
var ownedTransport = Symbol("MuseServeChild.transport");
var adoptFlushSource = Symbol("ChildStdioTransport.adoptFlushSource");
function makeShutdownDeadline(budgetMs) {
  let timer;
  const expired = new Promise((resolve) => {
    timer = setTimeout(resolve, budgetMs);
  });
  return {
    expired,
    clear: () => {
      if (timer !== void 0)
        clearTimeout(timer);
      timer = void 0;
    }
  };
}
var StderrTail = class {
  #text = "";
  push(chunk) {
    this.#text += chunk;
    this.#trimLines();
    this.#trimBytes();
  }
  lines() {
    if (this.#text.length === 0)
      return [];
    const lines = this.#text.split("\n");
    if (lines.at(-1) === "")
      lines.pop();
    return lines;
  }
  #trimLines() {
    let lineCount = this.#text.split("\n").length;
    if (this.#text.endsWith("\n"))
      lineCount -= 1;
    while (lineCount > DEFAULT_STDERR_MAX_LINES) {
      const firstBreak = this.#text.indexOf("\n");
      if (firstBreak < 0)
        break;
      this.#text = this.#text.slice(firstBreak + 1);
      lineCount -= 1;
    }
  }
  #trimBytes() {
    const bytes = Buffer.from(this.#text, "utf8");
    if (bytes.byteLength <= DEFAULT_STDERR_MAX_BYTES)
      return;
    let start = bytes.byteLength - DEFAULT_STDERR_MAX_BYTES;
    while (start < bytes.byteLength && (bytes[start] & 192) === 128)
      start += 1;
    this.#text = bytes.subarray(start).toString("utf8");
  }
};
function classifyExit(processExit, stderrTail) {
  const evidence = [...stderrTail];
  switch (processExit.code) {
    case 0:
      return { kind: "cleanShutdown" };
    case 1:
      return { kind: "unhandledError", exitCode: 1, stderrTail: evidence };
    case 2:
      return { kind: "usageError", exitCode: 2, stderrTail: evidence, retry: "never" };
    case 3:
      return { kind: "configError", exitCode: 3, stderrTail: evidence, retry: "fix-config" };
    case 4:
      return {
        kind: "leaseUnavailable",
        exitCode: 4,
        stderrTail: evidence,
        retry: "after-lease-release"
      };
    case 5:
      return {
        kind: "sdkSurfaceUnavailable",
        exitCode: 5,
        stderrTail: evidence,
        retry: "never"
      };
    default:
      return {
        kind: "crash",
        exitCode: processExit.code,
        exitSignal: processExit.signal,
        stderrTail: evidence
      };
  }
}
function isBenignCloseRace(error) {
  const code = error?.code;
  return code === "ERR_STREAM_DESTROYED" || code === "EPIPE" || code === "ECANCELED";
}
function assertShutdownTimeout(shutdownTimeoutMs) {
  if (!Number.isInteger(shutdownTimeoutMs) || shutdownTimeoutMs < 0 || shutdownTimeoutMs > MAX_SHUTDOWN_TIMEOUT_MS) {
    throw new RangeError(`shutdownTimeoutMs must be an integer in 0..${MAX_SHUTDOWN_TIMEOUT_MS}, got ${String(shutdownTimeoutMs)}`);
  }
}
var ChildStdioTransport = class {
  child;
  incoming;
  exited;
  #shutdownTimeoutMs;
  #makeShutdownDeadline;
  // True only when the boundary that SPAWNED this child made it a process-
  // group leader (FR-017b). Never inferred from the child itself: a test
  // handing the transport an ordinary child keeps the direct-kill path.
  #ownsProcessGroup;
  #closing;
  // The default `flushed` for closes routed AROUND the connection — notably
  // the public `child.close()`. Without it, step 0 existed only for
  // Connection-routed closes while the contract claimed all three surfaces
  // behaved identically, and `#closing ??=` let whichever call won the race
  // discard the other's submission promise (PR #22819 round 4).
  #defaultFlushed;
  constructor(child, onStderr, shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS, ownsProcessGroup = false, deadlineFactory = makeShutdownDeadline) {
    this.child = child;
    assertShutdownTimeout(shutdownTimeoutMs);
    this.#shutdownTimeoutMs = shutdownTimeoutMs;
    this.#ownsProcessGroup = ownsProcessGroup;
    this.#makeShutdownDeadline = deadlineFactory;
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => onStderr?.(chunk));
    this.child.stdin.on("error", () => {
    });
    this.incoming = this.#stdoutChunks();
    this.exited = new Promise((resolve, reject) => {
      this.child.once("error", reject);
      this.child.once("close", (code, signal) => resolve({ code, signal }));
    });
    this.exited.catch(() => {
    });
  }
  async write(chunk) {
    if (this.child.stdin.destroyed)
      throw new ProtocolError("spawned MSP host stdin is closed");
    await new Promise((resolve, reject) => {
      this.child.stdin.write(chunk, "utf8", (error) => error ? reject(error) : resolve());
    });
  }
  /**
   * The single owner of shutdown (#15943). EOF first, then bounded: SS2.1.2
   * gives the host a drain window and says the remainder past it has crash
   * semantics, so past the window the SDK ends the process it owns rather
   * than waiting on an EOF that may never come. Memoized, so concurrent and
   * repeated calls share one attempt and one set of timers.
   */
  /** Module-private friend seam used by the handshake that owns both sides. */
  [adoptFlushSource](source) {
    this.#defaultFlushed = source;
  }
  async close(flushed) {
    this.#closing ??= this.#shutdown(flushed ?? this.#defaultFlushed?.());
    await this.#closing;
  }
  async #shutdown(flushed) {
    const deadline = this.#makeShutdownDeadline(this.#shutdownTimeoutMs);
    try {
      if (flushed !== void 0)
        await this.#beforeDeadline(flushed, deadline.expired);
      return await this.#shutdownAfterFlush(deadline.expired);
    } finally {
      deadline.clear();
    }
  }
  async #shutdownAfterFlush(deadline) {
    const eof = this.#endStdin();
    eof.catch(() => {
    });
    await this.#awaitExitOrTerminate(deadline);
    await eof;
  }
  async #endStdin() {
    if (this.child.stdin.destroyed || this.child.stdin.writableEnded)
      return;
    await new Promise((resolve, reject) => {
      this.child.stdin.end((error) => error === null || error === void 0 || isBenignCloseRace(error) ? resolve() : reject(error));
    });
  }
  /**
   * Escalate only as far as the host forces. Every stage ends at the child's
   * REAL exit, so `exited` — and every classification derived from it — stays
   * a function of the observed `(code, signal)` pair (INV-011). A signal is a
   * way to reach an exit, never a substitute for observing one.
   */
  async #awaitExitOrTerminate(deadline) {
    if (await this.#beforeDeadline(this.#settled(), deadline))
      return;
    this.#signal("SIGTERM");
    if (await this.#settledWithin(SIGTERM_GRACE_MS))
      return;
    this.child.stdin.destroy();
    this.#signal("SIGKILL");
    await this.#settled();
  }
  /**
   * One signal per escalation stage, delivered to the whole owned process
   * group where this spawn created one (FR-017b, #22777). The child PID
   * alone is not enough: a grandchild that inherited the host's stdout
   * keeps the `close` event — which `exited` and every stage here wait
   * on — from firing even after the child itself is gone, and it never
   * receives a child-targeted signal at all. A group signal that fails for
   * any reason (expected: `ESRCH`, the whole group already exited between
   * stages) falls through to the direct path, which Node makes a no-op on
   * an exited child — the ladder must never rethrow out of a stage.
   */
  #signal(signal) {
    const pid = this.child.pid;
    if (this.#ownsProcessGroup && pid !== void 0) {
      try {
        process.kill(-pid, signal);
        return;
      } catch {
      }
    }
    this.child.kill(signal);
  }
  /** True once `exited` settles either way — a rejection means no live child. */
  async #settledWithin(budgetMs) {
    return await this.#within(this.#settled(), budgetMs);
  }
  /** True if `work` settles before the one shared shutdown deadline fires. */
  async #beforeDeadline(work, deadline) {
    return await Promise.race([
      work.then(() => true, () => true),
      deadline.then(() => false)
    ]);
  }
  /** True if `work` settles inside `budgetMs`; false when the budget expires. */
  async #within(work, budgetMs) {
    const deadline = makeShutdownDeadline(budgetMs);
    try {
      return await this.#beforeDeadline(work, deadline.expired);
    } finally {
      deadline.clear();
    }
  }
  /**
   * `exited` REJECTS when the spawn itself failed (ENOENT). There is no
   * process to end and no exit to observe, so shutdown is complete; the
   * rejection still reaches the caller through its own `await exited`
   * (`MuseServeChild.close()`, `MspHandshake.close()`), unchanged.
   */
  async #settled() {
    await this.exited.catch(() => {
    });
  }
  async *#stdoutChunks() {
    for await (const chunk of this.child.stdout)
      yield String(chunk);
  }
};
var MuseServeChild = class _MuseServeChild {
  #tail = new StderrTail();
  #transport;
  exit;
  constructor(child, onStderr, shutdownTimeoutMs, ownsProcessGroup = false) {
    this.#transport = new ChildStdioTransport(child, (chunk) => {
      this.#tail.push(chunk);
      onStderr?.(chunk);
    }, shutdownTimeoutMs, ownsProcessGroup);
    this.exit = this.#transport.exited.then((status) => classifyExit(status, this.#tail.lines()));
    this.exit.catch(() => {
    });
  }
  static spawn(options) {
    if (options.shutdownTimeoutMs !== void 0)
      assertShutdownTimeout(options.shutdownTimeoutMs);
    const ownsProcessGroup = process.platform !== "win32";
    const spawnOptions = {
      ...options.cwd === void 0 ? {} : { cwd: options.cwd },
      ...options.env === void 0 ? {} : { env: options.env },
      detached: ownsProcessGroup
    };
    return new _MuseServeChild((0, import_node_child_process.spawn)(options.museBin, [...options.args ?? []], spawnOptions), options.onStderr, options.shutdownTimeoutMs, ownsProcessGroup);
  }
  get stderrTail() {
    return this.#tail.lines();
  }
  /** Module-private friend seam used by the handshake machine for this child. */
  [ownedTransport]() {
    return this.#transport;
  }
  async close() {
    await this.#transport.close();
    return await this.exit;
  }
};
var MspHandshake = class {
  #connection;
  child;
  #transport;
  #started = false;
  constructor(options) {
    this.child = MuseServeChild.spawn({
      museBin: options.command,
      ...options.args === void 0 ? {} : { args: options.args },
      ...options.cwd === void 0 ? {} : { cwd: options.cwd },
      ...options.env === void 0 ? {} : { env: options.env },
      ...options.onStderr === void 0 ? {} : { onStderr: options.onStderr },
      ...options.shutdownTimeoutMs === void 0 ? {} : { shutdownTimeoutMs: options.shutdownTimeoutMs }
    });
    this.#transport = this.child[ownedTransport]();
    this.#connection = new Connection(this.#transport, options.connection);
    this.#transport[adoptFlushSource](() => this.#connection[submissionTail]());
  }
  get exited() {
    return this.#transport.exited;
  }
  onServerRequest(handler) {
    this.#connection.onServerRequest(handler);
  }
  onNotification(handler) {
    this.#connection.onNotification(handler);
  }
  onProtocolError(handler) {
    this.#connection.onProtocolError(handler);
  }
  async close() {
    await this.#connection.close();
    return await this.#transport.exited;
  }
  async initialize(params) {
    if (this.#started)
      throw new ProtocolError("initialize may be sent only once per connection");
    this.#started = true;
    const raw = await this.#connection.request("initialize", params);
    const result = raw;
    if (typeof result.schema?.fingerprint !== "string") {
      throw new ProtocolError("initialize result has no schema fingerprint");
    }
    const fingerprintWarning = checkServedFingerprint(result.schema.fingerprint);
    this.#connection.notify("initialized");
    await this.#connection.flush();
    return new SpawnedMspConnection(this.#connection, this.#transport, this.child, result, fingerprintWarning);
  }
};
var SpawnedMspConnection = class {
  connection;
  child;
  initializeResult;
  fingerprintWarning;
  exited;
  #transport;
  constructor(connection, transport, child, initializeResult, fingerprintWarning) {
    this.connection = connection;
    this.#transport = transport;
    this.child = child;
    this.initializeResult = initializeResult;
    this.fingerprintWarning = fingerprintWarning;
    this.exited = transport.exited;
  }
  async close() {
    await this.connection.close();
    return await this.#transport.exited;
  }
};
function spawnMspConnection(options) {
  return new MspHandshake(options);
}

// node_modules/@muse-code/sdk/dist/src/facade/discarded.js
var DiscardedSessions = class {
  /** `commandId`s an ephemeral discharge retired. Never replayed again. */
  commandIds = /* @__PURE__ */ new Set();
  /** `sessionId`s whose ephemeral host died. Never reattached. */
  sessionIds = /* @__PURE__ */ new Set();
};

// node_modules/@muse-code/sdk/dist/src/facade/host-death.js
var DURABLE = "durable";
var EPHEMERAL = "ephemeral";
var IN_PROGRESS = "inProgress";
function readSessionDurability(result) {
  const declared = result.sessionDurability;
  if (declared === void 0 || declared === DURABLE)
    return { kind: "durable" };
  if (declared === EPHEMERAL)
    return { kind: "ephemeral" };
  return { kind: "unrecognized", value: declared };
}
function survivesHostDeath(profile) {
  return profile.kind === DURABLE;
}
function isAbnormalHostDeath(notification) {
  return notification.kind !== "cleanShutdown";
}
function isItemInProgress(item) {
  return item.status === IN_PROGRESS;
}
var MuseHostDiedError = class _MuseHostDiedError extends Error {
  exit;
  // The parameter is narrowed rather than checked: `cleanShutdown` is not a
  // death, so the type refuses to build this error for one instead of a
  // ternary papering over a state no caller can reach.
  constructor(exit) {
    super(`MSP host died: ${exit.kind} (${_MuseHostDiedError.#cause(exit)})`);
    this.name = "MuseHostDiedError";
    this.exit = exit;
  }
  static #cause(exit) {
    if (exit.kind === "transportEof")
      return "transport EOF with no orderly close";
    if (exit.kind === "crash" && exit.exitCode === null) {
      return `signal ${String(exit.exitSignal)}`;
    }
    return `exit code ${String(exit.exitCode)}`;
  }
};

// node_modules/@muse-code/sdk/dist/src/facade/approval.js
var ApprovalRouter = class _ApprovalRouter {
  #sessionId;
  #connection;
  #handler;
  #onFailure;
  /**
   * Approval STAGES already decided, keyed by `approvalId` + `requirementId`.
   *
   * Not `approvalId` alone: `requirementId` is SS5.4's multi-stage race guard,
   * so a stage-2 request must get its own decision or the approval pends
   * forever. Not per-request either: a redelivered `approval/requested` for the
   * SAME stage must author no second decide, or a two-stage approval races
   * itself. The key is kept on FAILURE too — a genuinely advancing stage brings
   * a new `requirementId` and therefore a new key, so "ask the consumer once
   * per stage" holds absolutely.
   */
  #decidedStages = /* @__PURE__ */ new Set();
  constructor(sessionId, connection) {
    this.#sessionId = sessionId;
    this.#connection = connection;
  }
  /**
   * Register the decision callback (FR-019).
   *
   * REPLACES any previous handler rather than adding to a list: two handlers
   * would race to decide one approval and only one decision can win, so the
   * loser's would be silently discarded.
   */
  onApproval(handler) {
    this.#handler = handler;
  }
  /** Observe round trips that did not complete. See {@link ApprovalFailure}. */
  onApprovalError(handler) {
    this.#onFailure = handler;
  }
  /**
   * An `approval/requested` folded. Returns the decision round trip to await,
   * or `undefined` when this client authors nothing for it.
   *
   * No handler at all is the supported default posture, NOT a degraded one
   * (D-008): the client runs under the server's own default-deny, and this SDK
   * parks nothing — no queued decision, no synthesized denial, no local hold.
   */
  requested(params) {
    const handler = this.#handler;
    if (handler === void 0)
      return void 0;
    const stage = _ApprovalRouter.#stageKey(params);
    if (this.#decidedStages.has(stage))
      return void 0;
    this.#decidedStages.add(stage);
    return this.#decide(params, handler);
  }
  static #stageKey(params) {
    const requirement = params.currentRequirementId;
    return `${params.approvalId} ${requirement.approvalId}:${String(requirement.sourceIndex)}`;
  }
  async #decide(params, handler) {
    const connection = this.#connection;
    if (connection === void 0) {
      this.#report({
        approvalId: params.approvalId,
        error: new Error("approval/decide needs a connection; this Session was constructed fold-only"),
        kind: "submitFailed"
      });
      return;
    }
    let decision;
    try {
      decision = await handler(params);
    } catch (error) {
      this.#report({ approvalId: params.approvalId, error, kind: "handlerThrew" });
      return;
    }
    const availableChoiceIds = params.availableChoices.map((choice) => choice.choiceId);
    if (!availableChoiceIds.includes(decision.choiceId)) {
      this.#report({
        approvalId: params.approvalId,
        availableChoiceIds,
        choiceId: decision.choiceId,
        kind: "unofferedChoice"
      });
      return;
    }
    const decideParams = {
      approvalId: params.approvalId,
      choiceId: decision.choiceId,
      // Echoed from the request, never remembered: SS5.4 makes a stale value a
      // -32053, and the request in hand is the only current statement of it.
      requirementId: params.currentRequirementId,
      sessionId: this.#sessionId
    };
    if (decision.feedback != null)
      decideParams.feedback = decision.feedback;
    try {
      await connection.command("approval/decide", decideParams);
    } catch (error) {
      this.#report({ approvalId: params.approvalId, error, kind: "submitFailed" });
    }
  }
  #report(failure2) {
    try {
      this.#onFailure?.(failure2);
    } catch {
    }
  }
};

// node_modules/@muse-code/sdk/dist/src/facade/turn-submit.js
function commandErrorResponse(error) {
  if (!(error instanceof MspError))
    return void 0;
  const reason = error.data["reason"];
  return {
    code: error.code,
    kind: error.kind,
    ...typeof reason === "string" ? { reason } : {}
  };
}
var TurnSubmitter = class {
  #sessionId;
  #connection;
  #pending;
  /** See the module doc. Pruned on retirement, so it tracks the pending set. */
  #memory = /* @__PURE__ */ new Map();
  constructor(sessionId, connection, pending) {
    this.#sessionId = sessionId;
    this.#connection = connection;
    this.#pending = pending;
  }
  get wired() {
    return this.#connection !== void 0;
  }
  requireConnection(verb) {
    const connection = this.#connection;
    if (connection === void 0) {
      throw new Error(`${verb} needs a connection; this Session was constructed fold-only`);
    }
    return connection;
  }
  /**
   * Record the optimistic SS4.13 entry, then send `turn/start`.
   *
   * The ORDER is the point. An entry created only on the ack is invisible for
   * exactly the window it exists to cover — between the user pressing enter and
   * the host answering — and `anchorAfterItemId` is fixed here, at submission
   * time, because SS4.13's insertion point may never be relocated by events
   * that fold in afterwards.
   */
  async submit(options, anchorAfterItemId) {
    const connection = this.requireConnection("sendUserTurn");
    const commandId = connection.mintCommandId();
    const params = this.#params(commandId, options);
    this.#pending.submitted({
      anchorAfterItemId,
      commandId,
      input: options.composerInput,
      ...params.displayText === void 0 ? {} : { displayText: params.displayText }
    });
    this.#memory.set(commandId, params);
    try {
      const ack = await this.#send(connection, params, commandId);
      this.#pending.acked(commandId, ack);
      return ack;
    } catch (error) {
      const response = commandErrorResponse(error);
      if (response !== void 0) {
        const settled = this.#pending.ackErrored(commandId, response);
        if (settled !== "held")
          this.forgetRetired([settled]);
      }
      throw error;
    }
  }
  /**
   * Re-send one remembered `turn/start` under its ORIGINAL `commandId`
   * (SS3.1.1 — always safe, and the only re-send that is not a double
   * execution).
   *
   * `undefined` means "no answer this set can act on": either this session
   * never authored the command (a caller-seeded entry), or the failure was a
   * transport/protocol one, which proves nothing about the intake.
   */
  async replay(commandId) {
    const params = this.#memory.get(commandId);
    if (params === void 0)
      return void 0;
    const connection = this.requireConnection("turn/start replay");
    try {
      return { ack: await this.#send(connection, params, commandId), kind: "ack" };
    } catch (error) {
      const response = commandErrorResponse(error);
      if (response === void 0)
        return void 0;
      return { error: response, kind: "error" };
    }
  }
  /** Replay one entry and feed the answer back through the live SS4.13 rules. */
  async driveReplay(commandId, into) {
    const answer = await this.replay(commandId);
    if (answer === void 0)
      return;
    const settled = this.#pending.replayAnswered(commandId, answer);
    if (settled !== "held")
      into.push(settled);
  }
  /** Drop the replay memory for retired entries so it tracks the pending set. */
  forgetRetired(retirements) {
    for (const retirement of retirements)
      this.#memory.delete(retirement.commandId);
  }
  async #send(connection, params, commandId) {
    const raw = await connection.command("turn/start", params, { commandId });
    const result = raw;
    return { disposition: result.disposition, turnId: result.turnId };
  }
  /**
   * OPTIONAL MEANS OMITTED, NEVER `null` (tdd SS1.2), and the guards are LOOSE
   * (`!= null`) for the same reason `MuseClient`'s are: the types bind only
   * strict TypeScript consumers, and a plain-JS caller reaching the built
   * `dist` can pass an explicit `null` a `!== undefined` guard would forward.
   */
  #params(commandId, options) {
    const params = {
      commandId,
      input: options.input,
      sessionId: this.#sessionId
    };
    if (options.displayText != null)
      params.displayText = options.displayText;
    if (options.ifBusy != null)
      params.ifBusy = options.ifBusy;
    if (options.reasoningEffort != null)
      params.reasoningEffort = options.reasoningEffort;
    return params;
  }
};

// node_modules/@muse-code/sdk/dist/src/facade/gap-fill.js
var _a;
var PAGE_LIMIT = 200;
var NO_RETIREMENTS = Promise.resolve([]);
var GapFiller = class {
  #options;
  /** Live frames held while a fill is in flight, in arrival order. */
  #buffer = [];
  #filling = false;
  #cursor = "";
  #onFailure;
  constructor(options) {
    this.#options = options;
  }
  /**
   * Cursors the page served at or after a target — the events whose LIVE twin
   * the wire has yet to deliver.
   *
   * THE LATE HALF of the recipe's overlap discard, and only that half (PR
   * #24930 review rounds 1 and 2). A twin that has already arrived is in the
   * buffer, and `#drain` discards those against its own local set of EVERY
   * paged cursor. This set covers the other window: the wire promises no order
   * between the marker and the frame at `next`, so a twin can legally arrive
   * after the fill completed, when the buffer is gone. Folding it then re-runs
   * its routing — for a `turn/started`, a duplicate SS4.13 queue-movement
   * replay on the wire.
   *
   * SELF-DRAINING: an entry is removed the moment its twin arrives, and only
   * cursors at or after a target ever enter (the walk stops at the page that
   * carries it, so at most one page's worth per target).
   *
   * RESIDUAL, stated rather than hidden: an entry whose twin the wire never
   * delivers — because a LATER hole swallowed it — has no arrival to retire it
   * and stays, a short string each, bounded by one page's worth per TARGET —
   * and a coalesced fill has several, since each extension's reaching page adds
   * its own batch.
   *
   * Two prunes were tried and both were defects, so neither is coming back
   * without a proof neither had. Clearing per fill (round 2) drops the refusal
   * for a twin that is still on its way. Retiring inside the WALK when it meets
   * the cursor before its own target (round 3) looks like page-order proof that
   * the twin was swallowed, but the walk cannot see the BUFFER — a coalescing
   * gap moves the target past a cursor whose twin is sitting in it, and the
   * entry is deleted out from under the drain (round 4). Deciding staleness any
   * other way means ordering two opaque cursors, which tdd SS4.1 forbids.
   */
  #servedTwins = /* @__PURE__ */ new Set();
  /** While true, every live frame but the gap marker itself is held. */
  get filling() {
    return this.#filling;
  }
  /**
   * Was this frame already applied from a page, as part of the overlap the
   * splice discards? Consuming: a twin is refused exactly once.
   *
   * Returns the matched CURSOR rather than a boolean so the caller can report
   * which event it refused without re-reading (and re-defaulting) a field this
   * method already proved is there.
   */
  claimServedTwin(frame) {
    const cursor = _a.#viewCursorOf(frame);
    if (cursor === void 0 || !this.#servedTwins.has(cursor))
      return void 0;
    this.#servedTwins.delete(cursor);
    return cursor;
  }
  /** Observe fills that did not complete. See {@link MuseGapFillError}. */
  onError(handler) {
    this.#onFailure = handler;
  }
  /** Hold one live frame until the paged prefix is in. */
  hold(frame) {
    this.#buffer.push(frame);
  }
  /**
   * Recover the fold's outstanding hole.
   *
   * Called on every `view/gap`, including one that lands mid-fill: the running
   * walk reads its target from `fold.pendingGap` on each pass, so a coalesced
   * hole extends the walk in flight rather than starting a second one racing
   * it for the same cursor stream.
   */
  start() {
    const gap = this.#options.fold.pendingGap;
    if (gap === void 0)
      return NO_RETIREMENTS;
    if (this.#filling)
      return NO_RETIREMENTS;
    const connection = this.#options.connection;
    if (connection === void 0) {
      this.#report(new MuseGapFillError("noConnection", gap.after, gap.next));
      return NO_RETIREMENTS;
    }
    this.#filling = true;
    this.#cursor = gap.after;
    return this.#run(connection);
  }
  async #run(connection) {
    const paged = [];
    let filled = false;
    try {
      await this.#walk(connection, paged);
      filled = true;
    } catch (error) {
      this.#reportFailure(error);
    }
    const drained = this.#drain(paged);
    if (!filled)
      return drained;
    if (this.#options.discarded())
      return drained;
    if (this.#options.fold.pendingGap === void 0)
      return drained;
    const restarted = this.start();
    return Promise.all([drained, restarted]).then(([first, second]) => [...first, ...second]);
  }
  /**
   * Page until the fold's outstanding hole is closed.
   *
   * The outer loop is what makes a mid-walk `view/gap` safe: `gapFilled`
   * refuses to clear a target the fold has since extended, so the walk simply
   * keeps going toward the newer `next` on the SAME cursor stream.
   */
  async #walk(connection, paged) {
    for (; ; ) {
      if (this.#options.discarded())
        return;
      const gap = this.#options.fold.pendingGap;
      if (gap === void 0)
        return;
      const target = gap.next;
      await this.#walkTo(connection, target, gap.after, paged);
      if (this.#options.discarded())
        return;
      if (this.#options.fold.gapFilled(target))
        return;
    }
  }
  async #walkTo(connection, target, after, paged) {
    for (; ; ) {
      if (this.#options.discarded())
        return;
      const result = await this.#page(connection, this.#cursor);
      let reached = false;
      for (const event of result.events) {
        this.#requireOwnSession(event, after, target);
        const cursor = event.params.viewCursor;
        const alreadyApplied = this.#servedTwins.has(cursor);
        if (cursor === target)
          reached = true;
        if (alreadyApplied) {
          continue;
        }
        paged.push(event);
        if (reached)
          this.#servedTwins.add(cursor);
      }
      if (result.nextCursor === null)
        return;
      if (result.events.length === 0 || typeof result.nextCursor !== "string" || result.nextCursor === this.#cursor) {
        throw new MuseGapFillError("pageStalled", after, target);
      }
      this.#cursor = result.nextCursor;
      if (reached)
        return;
    }
  }
  async #page(connection, cursor) {
    const params = {
      cursor,
      limit: PAGE_LIMIT,
      sessionId: this.#options.sessionId
    };
    const raw = await connection.request("view/page", params);
    return raw;
  }
  /**
   * A page that serves another session's events aborts the fill.
   *
   * The same check `Session.apply` makes on a live frame, at the one other
   * place a frame can enter the fold. Folding it would corrupt this
   * transcript with another session's history, and the request that asked for
   * it named this `sessionId`, so there is no reading under which the answer
   * is right.
   */
  #requireOwnSession(event, after, target) {
    const named = event.params?.sessionId;
    if (typeof named === "string" && named !== this.#options.sessionId) {
      throw new MuseGapFillError("pageFailed", after, target, new MuseForeignSessionError(`view/page for ${this.#options.sessionId} served an event for session ${named}`));
    }
  }
  /**
   * Splice: the paged prefix, then the buffered tail minus the overlap.
   *
   * Synchronous up to its return, deliberately. Clearing the buffer and the
   * flag in the same run of code that re-feeds them is what makes the handover
   * atomic — an `await` in the middle would let a live frame arrive after the
   * flag dropped and fold ahead of the tail still waiting in the buffer.
   *
   * It is outside the walk's `try` because the buffered tail must be released
   * on FAILURE too, and it needs no `try` of its own: every frame it re-feeds
   * has already passed the one check `Session.apply` can throw on — the live
   * half at buffer time, the paged half in the walk — so this cannot be the
   * rejection `SessionApplyOutcome.io` promises never to be.
   */
  #drain(paged) {
    const buffered = this.#buffer.splice(0);
    this.#filling = false;
    if (this.#options.discarded())
      return NO_RETIREMENTS;
    const sink = { retirements: [], tasks: [] };
    const served = /* @__PURE__ */ new Set();
    for (const frame of paged) {
      const cursor = _a.#viewCursorOf(frame);
      if (cursor !== void 0)
        served.add(cursor);
      this.#options.apply(frame, sink);
    }
    for (const frame of buffered) {
      const cursor = _a.#viewCursorOf(frame);
      if (cursor !== void 0 && (served.has(cursor) || this.#servedTwins.has(cursor))) {
        this.#servedTwins.delete(cursor);
        continue;
      }
      this.#options.apply(frame, sink);
    }
    if (sink.tasks.length === 0)
      return Promise.resolve(sink.retirements);
    return Promise.all(sink.tasks).then((batches) => [...sink.retirements, ...batches.flat()]);
  }
  static #viewCursorOf(frame) {
    const cursor = frame.params?.viewCursor;
    return typeof cursor === "string" ? cursor : void 0;
  }
  #reportFailure(error) {
    if (error instanceof MuseGapFillError) {
      this.#report(error);
      return;
    }
    const gap = this.#options.fold.pendingGap;
    this.#report(new MuseGapFillError("pageFailed", gap?.after ?? "", gap?.next ?? "", error));
  }
  #report(failure2) {
    try {
      this.#onFailure?.(failure2);
    } catch {
    }
  }
};
_a = GapFiller;

// node_modules/@muse-code/sdk/dist/src/facade/turn-handle.js
var TERMINAL_FAILED = "failed";
var LAUNCH_ERROR = "launchError";
function isLaunchFailure(outcome) {
  return outcome.kind === "completed" && outcome.params.terminal === TERMINAL_FAILED && outcome.params.error?.kind === LAUNCH_ERROR;
}
var PushStream = class {
  #buffer = [];
  #onFinished;
  /**
   * FIFO, not a single slot. `items()`/`deltas()` hand out a plain
   * `AsyncIterableIterator`, so `Promise.all([it.next(), it.next()])` prefetch
   * is a reasonable thing for a consumer to write — and a single slot let the
   * second call overwrite the first waiter, leaving the first promise never
   * settled and handing its value to the second caller. A silently
   * never-settling promise is the hang class this file exists to prevent.
   */
  #waiters = [];
  #ended = false;
  #failure;
  /**
   * `onFinished` deregisters this stream from its owner. Without it a consumer
   * that `break`s out of a `for await` — or simply drops the iterator — stays
   * in the fan-out set for the rest of the turn, so every later event is
   * pushed into a stream nobody reads. A render loop that re-attaches per
   * frame would grow one dead stream per frame.
   */
  constructor(onFinished) {
    this.#onFinished = onFinished;
  }
  push(value) {
    if (this.#ended)
      return;
    const waiter = this.#waiters.shift();
    if (waiter === void 0) {
      this.#buffer.push(value);
      return;
    }
    waiter.resolve({ done: false, value });
  }
  end() {
    if (this.#ended)
      return;
    this.#ended = true;
    for (const waiter of this.#waiters.splice(0)) {
      waiter.resolve({ done: true, value: void 0 });
    }
  }
  fail(error) {
    if (this.#ended)
      return;
    this.#ended = true;
    this.#failure = error;
    for (const waiter of this.#waiters.splice(0))
      waiter.reject(error);
  }
  next() {
    if (this.#buffer.length > 0) {
      return Promise.resolve({ done: false, value: this.#buffer.shift() });
    }
    if (this.#failure !== void 0)
      return Promise.reject(this.#failure);
    if (this.#ended)
      return Promise.resolve({ done: true, value: void 0 });
    return new Promise((resolve, reject) => {
      this.#waiters.push({ reject, resolve });
    });
  }
  /** `break`/`return` inside a `for await`: drop the backlog and finish. */
  return() {
    this.#buffer.length = 0;
    this.end();
    this.#onFinished();
    return Promise.resolve({ done: true, value: void 0 });
  }
  [Symbol.asyncIterator]() {
    return this;
  }
};
var TurnHandle = class {
  turnId;
  #replayItems;
  #itemStreams = /* @__PURE__ */ new Set();
  #deltaStreams = /* @__PURE__ */ new Set();
  #completed;
  #settle;
  #fail;
  #observedStart = false;
  #settled = false;
  /**
   * Retained so an iterator opened AFTER the failure reports it too. Without
   * it a late `items()` saw only `#settled` and ended cleanly — handing the
   * consumer a partial replay plus a tidy `done`, i.e. an unfinished turn
   * rendered as finished, which is the invented completion INV-006 forbids.
   */
  #failure;
  constructor(turnId, replayItems) {
    this.turnId = turnId;
    this.#replayItems = replayItems;
    this.#completed = new Promise((resolve, reject) => {
      this.#settle = resolve;
      this.#fail = reject;
    });
    this.#completed.catch(() => {
    });
  }
  /** Settles on `turn/completed`, `turn/unqueued`, or the ephemeral discard. */
  get completed() {
    return this.#completed;
  }
  /**
   * How many iterators this handle is still fanning out to.
   *
   * Exposed so the deregistration contract is assertable: an iterator a
   * consumer broke out of, or simply dropped, must leave this set rather than
   * accumulate for the rest of the turn.
   */
  get liveStreamCount() {
    return this.#itemStreams.size + this.#deltaStreams.size;
  }
  /** Did a `turn/started` ever fold for this turn? */
  get observedStart() {
    return this.#observedStart;
  }
  /**
   * This turn's items: everything the fold already holds for it, at its
   * current revision and in first-opened order, then the live tail — one yield
   * per fold-observed revision CHANGE. A stale re-emission mutates nothing
   * (INV-003) and therefore yields nothing.
   *
   * The iterator ends when the turn settles; it never ends on a local timeout.
   */
  items() {
    const stream = new PushStream(() => this.#itemStreams.delete(stream));
    for (const item of this.#replayItems())
      stream.push(item);
    this.#admit(stream, this.#itemStreams);
    return stream;
  }
  /**
   * This turn's `item/delta` frames, live only.
   *
   * Deliberately NOT replayed, and the asymmetry with `items()` is a fact
   * about the fold rather than an oversight: the store holds each item at its
   * latest revision plus the ACCUMULATED delta text per field path
   * (`ItemStore.accumulated`), never the delta event sequence. A consumer
   * attaching mid-turn reads the accumulated value from the fold; there is no
   * retained event list to replay, and inventing one would be a second copy of
   * state that INV-002's determinism would then have to defend.
   */
  deltas() {
    const stream = new PushStream(() => this.#deltaStreams.delete(stream));
    this.#admit(stream, this.#deltaStreams);
    return stream;
  }
  /**
   * Register a fresh stream, or finish it the way this turn already finished.
   * The failure branch comes FIRST: a turn that failed is not a turn that
   * ended. `PushStream` drains the replay before reporting either, so a late
   * consumer still receives everything it was owed.
   */
  #admit(stream, into) {
    if (this.#failure !== void 0)
      stream.fail(this.#failure);
    else if (this.#settled)
      stream.end();
    else
      into.add(stream);
  }
  // ---- fed by Session -----------------------------------------------------
  markStarted() {
    this.#observedStart = true;
  }
  pushItem(item) {
    for (const stream of this.#itemStreams)
      stream.push(item);
  }
  pushDelta(params) {
    for (const stream of this.#deltaStreams)
      stream.push(params);
  }
  settleCompleted(params) {
    this.#finish({ kind: "completed", observedStart: this.#observedStart, params });
  }
  settleUnqueued(params) {
    this.#finish({ kind: "unqueued", params });
  }
  /** SS2.13.3b: an ephemeral host died; stop waiting for a terminal. */
  settleTerminalUnknown() {
    this.#finish({ kind: "terminalUnknown" });
  }
  /**
   * A DURABLE host died abnormally. The waiter gets no answer here — FM-001
   * puts the terminals on resume — so it is rejected rather than resolved: a
   * resolution would be the invented terminal INV-006 forbids, and silence
   * would be the SS3.1.4 hang.
   */
  fail(error) {
    if (this.#settled)
      return;
    this.#settled = true;
    this.#failure = error;
    this.#fail?.(error);
    this.#clear();
    for (const stream of this.#itemStreams)
      stream.fail(error);
    for (const stream of this.#deltaStreams)
      stream.fail(error);
    this.#itemStreams.clear();
    this.#deltaStreams.clear();
  }
  #finish(outcome) {
    if (this.#settled)
      return;
    this.#settled = true;
    this.#settle?.(outcome);
    this.#clear();
    for (const stream of this.#itemStreams)
      stream.end();
    for (const stream of this.#deltaStreams)
      stream.end();
    this.#itemStreams.clear();
    this.#deltaStreams.clear();
  }
  #clear() {
    this.#settle = void 0;
    this.#fail = void 0;
  }
};

// node_modules/@muse-code/sdk/dist/src/facade/session.js
var USER_MESSAGE = "userMessage";
var NO_IO = Promise.resolve([]);
var Session = class _Session {
  sessionId;
  /** See {@link SessionOpening}. Absent when the caller built this directly. */
  opening;
  #pending;
  #discarded;
  /** `turn/start` submission and same-`commandId` replay (`turn-submit.ts`). */
  #submit;
  /** The FR-019 round trip (`approval.ts`). */
  #approvals;
  /** The FR-020 splice-fill (`gap-fill.ts`). */
  #gaps;
  #fold = new SessionFold();
  #durability;
  /** The first discharge, replayed verbatim on every later call. */
  #discharge;
  /** Set on a durable abnormal death, so late handles inherit the rejection. */
  #deathError;
  #turns = /* @__PURE__ */ new Map();
  /**
   * `item/delta` frames whose item the fold does not hold yet. The store
   * already buffers the delta TEXT against the item's arrival (SS4.7.3, spec
   * Edge Cases); a delta's TURN is equally unknowable until then, so the
   * frames wait here and are attributed when the item lands. Dropping them
   * instead would put a silent hole in the very iterators FR-020 forbids one
   * in. Bounded by the same fact that bounds the store's own buffer: the
   * durable `item/completed` always lands the item.
   */
  #unattributedDeltas = /* @__PURE__ */ new Map();
  constructor(options) {
    this.sessionId = options.sessionId;
    this.#durability = options.durability;
    this.#discarded = options.discarded;
    this.opening = options.opening;
    this.#pending = new PendingCommandSet(options.discarded === void 0 ? void 0 : { discardedCommandIds: options.discarded.commandIds });
    this.#submit = new TurnSubmitter(options.sessionId, options.connection, this.#pending);
    this.#approvals = new ApprovalRouter(options.sessionId, options.connection);
    this.#gaps = new GapFiller({
      apply: (frame, into) => this.#foldAndRoute(frame, into),
      connection: options.connection,
      discarded: () => this.#discharge?.kind === "discharged",
      fold: this.#fold,
      sessionId: options.sessionId
    });
  }
  get durability() {
    return this.#durability;
  }
  /** Read-only; events enter through `apply` so turn routing cannot be skipped. */
  get fold() {
    return this.#fold;
  }
  /** The SS4.13 set, minus the three mutators `Session` drives itself. */
  get pending() {
    return this.#pending;
  }
  /**
   * How many turns this session has minted a handle for.
   *
   * Distinct from `fold.turns()`, which counts turns the WIRE named: a handle
   * is also minted by `turn()` and by item routing, so this is the number that
   * reveals a phantom turn minted from a bad key (a `userShell` item's null
   * `turnId`, say). Read-only and observation-only.
   *
   * @internal Test observability, stripped from the published declarations
   * (`stripInternal`). `Session` is barrel-exported, so without this the getter
   * would be frozen API the moment #211 adopts the package — the same call
   * `liveStreamCount` got by staying off the public `Turn` (Constitution XI).
   */
  get knownTurnCount() {
    return this.#turns.size;
  }
  apply(event) {
    const named = event.params?.sessionId;
    if (typeof named === "string" && named !== this.sessionId) {
      throw new MuseForeignSessionError(`event ${event.method} belongs to session ${named}, not ${this.sessionId}`);
    }
    if (this.#discharge?.kind === "discharged") {
      return { fold: { kind: "refusedSessionDiscarded" }, io: NO_IO, retirements: [] };
    }
    if (this.#gaps.filling && event.method !== "view/gap") {
      this.#gaps.hold(event);
      return {
        fold: { kind: "bufferedDuringGap", method: event.method },
        io: NO_IO,
        retirements: []
      };
    }
    const twin = this.#gaps.claimServedTwin(event);
    if (twin !== void 0) {
      return {
        fold: { kind: "ignoredGapOverlap", method: event.method, viewCursor: twin },
        io: NO_IO,
        retirements: []
      };
    }
    const sink = { retirements: [], tasks: [] };
    const outcome = this.#foldAndRoute(event, sink);
    if (outcome.kind === "deliveryGap")
      sink.tasks.push(this.#gaps.start());
    return {
      fold: outcome,
      io: _Session.#settleIo(sink.tasks),
      retirements: sink.retirements
    };
  }
  /** Observe SS4.8 fills that did not complete. See `MuseGapFillError`. */
  onGapError(handler) {
    this.#gaps.onError(handler);
  }
  /**
   * Fold one frame and fan it out to the turn handles that want it.
   *
   * The shared path: `apply` uses it for a live frame, and `GapFiller` uses it
   * to re-feed the paged prefix and the buffered tail. One path is what makes
   * a spliced frame indistinguishable from a live one to everything
   * downstream — the fold, the iterators, and the SS4.13 retirements.
   */
  #foldAndRoute(event, sink) {
    const retirements = [];
    const tasks = sink.tasks;
    const outcome = this.#fold.apply(event);
    if (outcome.kind === "ignoredMissingParams")
      return outcome;
    const known = event;
    switch (known.method) {
      case "item/started":
      case "item/updated":
      case "item/completed":
        if (outcome.kind === "item" && outcome.outcome.kind !== "ignoredStaleRevision") {
          this.#itemFolded(known.params.item, retirements);
        }
        break;
      case "item/delta":
        this.#deltaFolded(known.params);
        break;
      case "turn/started":
        this.#handle(known.params.turnId).markStarted();
        this.#queueMoved(known.params.turnId, tasks);
        break;
      case "turn/completed":
        this.#handle(known.params.turnId).settleCompleted(known.params);
        this.#queueMoved(known.params.turnId, tasks);
        break;
      case "turn/unqueued": {
        this.#handle(known.params.turnId).settleUnqueued(known.params);
        const reclaimed = this.#pending.observedReclaim(known.params.commandId);
        if (reclaimed !== void 0)
          retirements.push(reclaimed);
        break;
      }
      case "approval/requested":
        if (outcome.kind === "approvalPending")
          this.#approvalRequested(known.params, tasks);
        break;
      // Folded, deliberately NOT routed to a turn handle. Listed rather than
      // defaulted so this switch is exhaustive over `ViewEvent`: the fold's
      // `AssertNever` forces each new #206 view notification into that union,
      // and a `default` arm here would swallow the addition silently.
      //
      // `view/gap` is here because it routes to no turn: it names a hole in
      // DELIVERY, so what it moves is the fold's currency, and the recovery
      // it triggers is started by `apply` off the `deliveryGap` verdict rather
      // than from this switch (FR-020 / T032).
      case "view/gap":
      case "turn/retracted":
      // the turn still reaches its own terminal
      case "turn/retryScheduled":
      // non-terminal by contract (SS4.5.1)
      // An UPDATE refreshes a pending approval; it never opens one, and it
      // carries none of the request-shape members (`itemId`, `turnId`,
      // `toolName`) an `ApprovalHandler` is typed on. SS5.6.3: a re-issued
      // REQUEST embodies the refresh, and that is the frame that drives the
      // handler — so calling it from here would either lie about the request
      // or need a second, thinner handler type for one wire event.
      case "approval/updated":
      case "approval/resolved":
      case "userInput/requested":
      case "userInput/settled":
      case "session/modelChanged":
      case "session/goalChanged":
      case "session/todoListChanged":
      case "session/branchChanged":
      case "session/tokenUsage":
      case "session/contextUsage":
      case "session/approvalModeChanged":
        break;
      default: {
        const unrouted = known;
        break;
      }
    }
    if (retirements.length > 0) {
      this.#submit.forgetRetired(retirements);
      sink.retirements.push(...retirements);
    }
    return outcome;
  }
  /** Flatten the event's I/O tasks, or hand back the shared empty. */
  static #settleIo(tasks) {
    if (tasks.length === 0)
      return NO_IO;
    return Promise.all(tasks).then((batches) => batches.flat());
  }
  /**
   * The handle for a turn, created on first mention from either side. A turn
   * the fold has already settled returns its settled handle, so a wait
   * registered late resolves instead of hanging on an event that has passed.
   */
  turn(turnId) {
    const held = this.#turns.get(turnId);
    if (held !== void 0)
      return held;
    const fresh = this.#mint(turnId);
    if (this.#discharge?.kind === "discharged")
      fresh.settleTerminalUnknown();
    else if (this.#deathError !== void 0)
      fresh.fail(this.#deathError);
    return fresh;
  }
  /**
   * A handle minted because a SERVER FRAME named this turn. Never pre-failed,
   * and that is what makes the post-death behaviour ORDER-INDEPENDENT.
   *
   * A durable death does not stop the fold (FM-001), so frames can still
   * arrive for a turn with no handle yet. Pre-failing here made the outcome
   * depend on which frame arrived first: terminal-first settled, started-first
   * pre-failed the handle and first-settlement-wins then dropped the real
   * terminal one frame later — the same server fact, two different answers.
   * That asymmetry is measured against synthetic frames; which order a real
   * host emits after a crash is NOT something this lane has observed, and the
   * rule does not depend on it. A frame arriving IS the connection still speaking,
   * so a handle it mints is not a waiter with no answer coming; `turn()` keeps
   * the latch for the case that genuinely is.
   */
  #handle(turnId) {
    return this.#turns.get(turnId) ?? this.#mint(turnId);
  }
  #mint(turnId) {
    const fresh = new TurnHandle(turnId, () => this.#itemsOfTurn(turnId));
    this.#turns.set(turnId, fresh);
    return fresh;
  }
  /**
   * A host process exited. Classify it, and discharge SS2.13.3b if the profile
   * demands it (tasks.md T030b, FM-002).
   *
   * REPORT EVERY NOTIFICATION OF THE DEATH — the exit promise AND transport
   * EOF. A repeat report of an already-latched death is not a no-op: it marks
   * END OF DRAIN and settles waits the drain minted after the first report.
   * A consumer that dedupes exit notifications and reports the death once
   * leaves those waits pending forever (FM-001).
   *
   * Three outcomes, and the middle one is the one an implementation drops:
   *  - an ORDERLY exit (SS2.11 row 0) is not a death: nothing is discharged
   *    and the session stays usable;
   *  - a DURABLE session's abnormal death reconciles on resume (FM-001), so
   *    the stores are left exactly as observed and only the waiters are told;
   *  - an EPHEMERAL — or unrecognized (SS2.13.1) — session's abnormal death
   *    discharges the obligation in full.
   */
  hostExited(exit) {
    if (this.#discharge !== void 0) {
      this.#sweepUnsettledAfterDrain();
      return this.#discharge;
    }
    const profile = this.#durability;
    if (!isAbnormalHostDeath(exit))
      return { exit, kind: "notADeath", profile };
    if (survivesHostDeath(profile)) {
      const died = new MuseHostDiedError(exit);
      this.#deathError = died;
      for (const handle of this.#turns.values())
        handle.fail(died);
      this.#discharge = { exit, kind: "durableDeath", profile };
      return this.#discharge;
    }
    const retiredCommands = this.#pending.discardEphemeral();
    const terminalUnknownItems = this.#fold.markEphemeralHostDeath(isItemInProgress);
    for (const handle of this.#turns.values())
      handle.settleTerminalUnknown();
    this.#discarded?.sessionIds.add(this.sessionId);
    this.#submit.forgetRetired(retiredCommands);
    this.#discharge = {
      exit,
      kind: "discharged",
      profile,
      retiredCommands,
      terminalUnknownItems
    };
    return this.#discharge;
  }
  /**
   * Settle everything the drain left open. DURABLE ONLY, and `#deathError` is
   * set iff a durable death latched, so the condition is the discriminator.
   *
   * There is deliberately no ephemeral arm: after a discharge the first
   * notification settled every held handle, `apply()` refuses before a frame
   * can mint one, and `turn()` settles a fresh mint on the spot — so no
   * unsettled handle can exist for it to reach. An arm for that state would be
   * untestable defense for something no producer reaches (Constitution XI) and
   * a mutant that survives by construction.
   */
  #sweepUnsettledAfterDrain() {
    if (this.#deathError === void 0)
      return;
    for (const handle of this.#turns.values())
      handle.fail(this.#deathError);
  }
  // ---- FR-018 submit verb (T030 obligation a) -----------------------------
  /**
   * Submit a user turn (tdd SS3.2) and hand back THIS session's handle for the
   * turn the ack named.
   *
   * The returned handle is the one `apply` already routes events to — not a
   * second one minted beside it, which would compare equal on every field and
   * then never receive an item, a delta, or a terminal.
   *
   * The wire shaping, the optimistic SS4.13 entry, and the settle-on-rejection
   * rule all live in `TurnSubmitter`; what is decided HERE is the one thing that
   * needs the fold: the entry's insertion point, which is the last item this
   * session holds at submission time.
   */
  async sendUserTurn(options) {
    const ack = await this.#submit.submit(options, this.#lastFoldedItemId());
    return this.#handle(ack.turnId);
  }
  // ---- FR-019 approval round trip (T031) ----------------------------------
  /** Answer approvals with `handler` (FR-019). See `ApprovalRouter`. */
  onApproval(handler) {
    this.#approvals.onApproval(handler);
  }
  /** Observe round trips that did not complete. See `ApprovalFailure`. */
  onApprovalError(handler) {
    this.#approvals.onApprovalError(handler);
  }
  // ---- consumer-driven SS4.13 retirement verbs ----------------------------
  /**
   * Stop the SS3.1.1 retry loop for one entry and take its input back
   * (SS4.13 "Abandoned").
   *
   * A `Session` method rather than a `pending` view member: the retirement
   * must also prune the submitter's replay memory, or the abandoned command's
   * `turn/start` params live for the session's lifetime — unbounded over the
   * sanctioned submit-then-abandon flow.
   */
  stopRetrying(commandId) {
    const retired = this.#pending.stopRetrying(commandId);
    if (retired !== void 0)
      this.#submit.forgetRetired([retired]);
    return retired;
  }
  /**
   * Feed a consumer-driven replay's answer through the live SS4.13 settlement
   * rules. Wrapped for the same replay-memory bookkeeping as `stopRetrying`;
   * `"held"` means the answer settled nothing and the entry stays.
   */
  replayAnswered(commandId, answer) {
    const settled = this.#pending.replayAnswered(commandId, answer);
    if (settled !== "held")
      this.#submit.forgetRetired([settled]);
    return settled;
  }
  // ---- SS4.13 drivers that need client->server I/O (T030 obligation d) ----
  /**
   * Resolve a snapshot join by performing the I/O its plan demands (SS4.13,
   * SS4.9): same-`commandId` resubmits FIRST, then the replays, then the
   * reclaimed-signature verdict.
   *
   * The order is normative, not incidental: SS4.13 requires an unacked entry be
   * resubmitted "before any retire-to-composer", because a join miss does not
   * prove the intake was never written.
   *
   * `PendingCommandSet.joinSnapshot` stays available on `pending` for a
   * fold-only consumer that performs its own I/O; this verb is for the wired
   * case and therefore requires a connection even when the plan turns out empty.
   */
  async resolveSnapshotJoin(facts) {
    this.#submit.requireConnection("resolveSnapshotJoin");
    const plan = this.#pending.joinSnapshot(facts);
    const out = [...plan.retirements];
    for (const commandId of plan.mustResubmit)
      await this.#submit.driveReplay(commandId, out);
    const queuedCommandIds = facts.queuedTurns.map((queued) => queued.commandId);
    for (const commandId of plan.mustReplay) {
      const answer = await this.#submit.replay(commandId);
      if (answer === void 0)
        continue;
      const settled = this.#pending.resolveReplayAtJoin(commandId, answer, queuedCommandIds);
      if (settled !== "held")
        out.push(settled);
    }
    this.#submit.forgetRetired(out);
    return out;
  }
  /**
   * Resolve a reconnect with NO snapshot (`history.mode: "none"`, the default
   * cursor-resume path). Reconnect itself is the trigger: replay each acked
   * entry once, resubmit each unacked entry's SAME `commandId` once.
   */
  async resolveReconnect() {
    this.#submit.requireConnection("resolveReconnect");
    const plan = this.#pending.reconnectedWithoutSnapshot();
    const out = [];
    for (const commandId of plan.mustResubmit)
      await this.#submit.driveReplay(commandId, out);
    for (const commandId of plan.mustReplay)
      await this.#submit.driveReplay(commandId, out);
    this.#submit.forgetRetired(out);
    return out;
  }
  // ---- event-driven I/O ---------------------------------------------------
  #lastFoldedItemId() {
    const items = this.#fold.items.list();
    return items.length === 0 ? null : items[items.length - 1]?.itemId ?? null;
  }
  /**
   * SS4.13 "Queue movement": a `turn/started` or `turn/completed` for a turn
   * that is not an entry's own decides that entry's fate at a launch boundary,
   * and SS4.3 carries no view event for a command-intake settlement — so the
   * only way to learn it is to replay.
   */
  #queueMoved(turnId, tasks) {
    if (!this.#submit.wired)
      return;
    const commandIds = this.#pending.observedQueueMovement(turnId);
    if (commandIds.length === 0)
      return;
    tasks.push(this.#driveQueueReplays(commandIds));
  }
  async #driveQueueReplays(commandIds) {
    const out = [];
    for (const commandId of commandIds) {
      try {
        await this.#submit.driveReplay(commandId, out);
      } catch {
      }
    }
    this.#submit.forgetRetired(out);
    return out;
  }
  #approvalRequested(params, tasks) {
    const decided = this.#approvals.requested(params);
    if (decided !== void 0)
      tasks.push(decided.then(() => []));
  }
  #itemsOfTurn(turnId) {
    return this.#fold.items.list().filter((item) => item.turnId === turnId);
  }
  #itemFolded(item, retirements) {
    if (item.kind === USER_MESSAGE && item.commandId !== void 0) {
      const materialized = this.#pending.observedUserMessage(item.commandId, item.itemId);
      if (materialized !== void 0)
        retirements.push(materialized);
    }
    const turnId = item.turnId ?? void 0;
    if (turnId != null)
      this.#handle(turnId).pushItem(item);
    const buffered = this.#unattributedDeltas.get(item.itemId);
    if (buffered === void 0)
      return;
    this.#unattributedDeltas.delete(item.itemId);
    if (turnId == null)
      return;
    const handle = this.#handle(turnId);
    for (const params of buffered)
      handle.pushDelta(params);
  }
  #deltaFolded(params) {
    const held = this.#fold.items.get(params.itemId);
    if (held === void 0) {
      const buffered = this.#unattributedDeltas.get(params.itemId);
      if (buffered === void 0)
        this.#unattributedDeltas.set(params.itemId, [params]);
      else
        buffered.push(params);
      return;
    }
    if (held.turnId != null)
      this.#handle(held.turnId).pushDelta(params);
  }
};

// node_modules/@muse-code/sdk/dist/src/facade/client.js
var MuseClient = class _MuseClient {
  #connection;
  #durability;
  #discarded;
  /** Sessions this client opened, so one death notification reaches them all. */
  #sessions = /* @__PURE__ */ new Set();
  /** The spawned host, when `spawn` built this client. */
  #child;
  #initializeResult;
  /**
   * Set by `close()` BEFORE the connection is torn down.
   *
   * This flag is the entire discriminator for obligation (b): the same
   * transport EOF is an orderly SS2.1.2 shutdown when we caused it and an
   * abnormal death when we did not, and nothing below this layer can tell.
   */
  #closing = false;
  /** Latched by an abnormal EOF, so a later `resumeSession` can be withheld. */
  #hostDied = false;
  constructor(connection, options) {
    this.#connection = connection;
    this.#durability = options.durability;
    this.#discarded = new DiscardedSessions();
    this.#child = options.host?.child;
    this.#initializeResult = options.host?.initializeResult;
    this.#connection.onNotification((notification) => this.#route(notification));
    void this.#connection.closed.then(() => this.#transportClosed());
  }
  /**
   * Deliver one view notification to the session(s) it names.
   *
   * A frame naming NO session is dropped here rather than fed to every
   * session: `Session.apply` already tolerates unknown methods, but only the
   * frames that name a `sessionId` have an owner to route to. A frame naming
   * an UNKNOWN session is dropped for the same reason — routing it anywhere
   * would trip the foreign-frame throw on a session it does not belong to.
   */
  #route(notification) {
    const named = notification.params?.sessionId;
    if (typeof named !== "string")
      return;
    for (const session of this.#sessions) {
      if (session.sessionId === named)
        session.apply(notification);
    }
  }
  /**
   * Spawn an owned host, run the SS1.4 handshake, and hand back a client whose
   * durability profile came from that handshake (FR-018).
   *
   * The profile is READ rather than asked of the caller, which is the whole
   * reason this factory exists beside the bare constructor: SS2.13.1 makes the
   * absent/unrecognized distinction load-bearing, and a caller re-deriving it
   * by hand is a caller that can get it wrong.
   */
  static async spawn(options) {
    const handshake = spawnMspConnection({
      command: options.museBin,
      ...options.args === void 0 ? {} : { args: options.args },
      ...options.cwd === void 0 ? {} : { cwd: options.cwd },
      ...options.env === void 0 ? {} : { env: options.env },
      ...options.onStderr === void 0 ? {} : { onStderr: options.onStderr },
      ...options.shutdownTimeoutMs === void 0 ? {} : { shutdownTimeoutMs: options.shutdownTimeoutMs }
    });
    let spawned;
    try {
      spawned = await handshake.initialize({
        clientInfo: options.clientInfo,
        ...options.capabilities === void 0 ? {} : { capabilities: options.capabilities }
      });
    } catch (error) {
      await handshake.close().catch(() => void 0);
      throw error;
    }
    return new _MuseClient(spawned.connection, {
      durability: readSessionDurability(spawned.initializeResult),
      host: spawned
    });
  }
  /**
   * The handshake result, when this client was built by `spawn`.
   *
   * A plain `Error`, not a typed one: reading this off a client that was not
   * built by `spawn` is API misuse, not a protocol STATE an embedder branches
   * on — a typed class here would send the SS2.13.3b recovery path chasing a
   * host death that never happened.
   */
  get initializeResult() {
    if (this.#initializeResult === void 0) {
      throw new Error("initializeResult is only available on a client built by MuseClient.spawn");
    }
    return this.#initializeResult;
  }
  /** The host's SS2.11 exit row, when this client was built by `spawn`. */
  get exit() {
    if (this.#child === void 0) {
      throw new Error("exit is only available on a client built by MuseClient.spawn");
    }
    return this.#child.exit;
  }
  /** The durability profile every session this client opens inherits. */
  get durability() {
    return this.#durability;
  }
  /** Open a new root session (tdd SS2.5.1). */
  async startSession(options = {}) {
    const params = {};
    if (options.approvalMode != null)
      params.approvalMode = options.approvalMode;
    if (options.providerId != null)
      params.providerId = options.providerId;
    if (options.sessionId != null)
      params.sessionId = options.sessionId;
    if (options.workspaceRoot != null)
      params.workspaceRoot = options.workspaceRoot;
    if (options.modelId != null)
      params.modelId = options.modelId;
    const raw = await this.#connection.command("session/start", params);
    const result = raw;
    return this.#openSession(result.session.sessionId, {
      result,
      verb: "session/start"
    });
  }
  /**
   * Load an existing session and subscribe this connection to its view
   * (tdd SS2.5.2).
   *
   * WITHHELD after an ephemeral host death (SS2.13.3b clause 2, "do not attempt
   * to reattach"), and refused on THIS side of the transport: a reattach
   * attempt that reaches the wire has already violated the clause, whatever the
   * server answers.
   */
  async resumeSession(options) {
    this.#assertReattachAllowed(options.sessionId);
    const params = { sessionId: options.sessionId };
    if (options.cursor != null)
      params.cursor = options.cursor;
    if (options.excludeItems != null)
      params.excludeItems = options.excludeItems;
    if (options.history != null)
      params.history = options.history;
    const raw = await this.#connection.command("session/resume", params);
    const result = raw;
    return this.#openSession(result.session.sessionId, {
      result,
      verb: "session/resume"
    });
  }
  /**
   * Shut the host down in an orderly way (SS2.1.2); the shutdown this causes
   * is not reported to your sessions as a host death.
   *
   * The EOF this close produces is NOT a death, which is what `#closing`
   * records.
   *
   * `#closing` covers only the EOF; it must not swallow the EXIT ROW. When the
   * host ignores stdin EOF, `#child.close()` escalates to SIGTERM/SIGKILL and
   * the exit classifies as a crash — an abnormal death under SS2.13.3b no
   * matter who started the close, and one no transport event will ever report
   * here because `#closing` already claimed the EOF. So the classification the
   * close itself returns is forwarded to every session: `hostExited` answers
   * `notADeath` for `cleanShutdown`, keeping the orderly arm inert.
   */
  async close() {
    this.#closing = true;
    if (this.#child !== void 0) {
      const exit = await this.#child.close();
      if (isAbnormalHostDeath(exit)) {
        for (const session of this.#sessions)
          session.hostExited(exit);
      }
      return;
    }
    await this.#connection.close();
  }
  #openSession(sessionId, opening) {
    const session = new Session({
      connection: this.#connection,
      discarded: this.#discarded,
      durability: this.#durability,
      opening,
      sessionId
    });
    this.#sessions.add(session);
    return session;
  }
  #assertReattachAllowed(sessionId) {
    if (this.#discarded.sessionIds.has(sessionId)) {
      throw new MuseSessionDiscardedError(`session ${sessionId} was discarded after an ephemeral host death; it cannot be resumed`);
    }
    if (this.#hostDied && !this.#survivesHostDeath()) {
      throw new MuseSessionDiscardedError("this client's ephemeral host died; SS2.13.3b forbids reattaching to it");
    }
  }
  #survivesHostDeath() {
    return this.#durability.kind === "durable";
  }
  /**
   * The transport reached EOF. If this client did not cause it, that is
   * SS2.13.3b's second death notification (T030 obligation b) and every session
   * this client opened discharges through the SAME `Session.hostExited` path
   * the process exit uses — including its latch, so whichever notification
   * arrives second replays the first one's report instead of a half delta.
   */
  #transportClosed() {
    if (this.#closing)
      return;
    this.#hostDied = true;
    for (const session of this.#sessions)
      session.hostExited({ kind: "transportEof" });
  }
};

// packages/msp-client/dist/index.js
var PINNED_SCHEMA_VERSION = 1;
var PINNED_FINGERPRINT = "sha256:03312c213efd14277a0e0a102f70adeae497a469ca4edf7242f479953ed758b7";
function checkSchemaCompat(actualFingerprint, actualVersion, sdkReportsCompatible) {
  if (actualFingerprint === PINNED_FINGERPRINT && actualVersion === PINNED_SCHEMA_VERSION) {
    return { kind: "exact" };
  }
  if (sdkReportsCompatible) {
    return {
      kind: "compatible-warning",
      detail: `Host schema differs from pinned ${PINNED_FINGERPRINT}; SDK reports continued compatibility. Nonfatal warning shown; unsupported functions blocked individually.`
    };
  }
  return {
    kind: "blocked",
    detail: `Host schema ${actualFingerprint ?? "unknown"} v${actualVersion ?? "?"} is not compatible with this client. Update the app or pin a known-good Muse version.`
  };
}
var CapabilityMap = class {
  granted = /* @__PURE__ */ new Set();
  constructor(grantedCapabilities) {
    for (const c of grantedCapabilities)
      this.granted.add(c);
  }
  has(cap) {
    return this.granted.has(cap);
  }
  /** Block only functions that are actually unsupported. */
  require(cap) {
    if (!this.has(cap)) {
      throw new Error(`MSP_UNSUPPORTED: ${cap} is not granted by this host`);
    }
  }
};

// packages/runtime-manager/dist/index.js
function classifyHostExit(code, signal) {
  if (code === 0 && !signal)
    return "clean";
  if (signal === "SIGKILL" || signal === "SIGTERM")
    return "killed";
  if (code === 2)
    return "usage-error";
  if (code === 1)
    return "config-error";
  if (code !== 0 || signal)
    return "crash";
  return "unknown";
}

// apps/desktop/src/main/host-service.ts
function hostEnv(museHome) {
  return museHome ? { ...process.env, HOME: museHome } : { ...process.env };
}
var APPROVAL_DECISION_TIMEOUT_MS = 10 * 6e4;
var APP_VERSION = "0.1.0";
function boundCause(raw) {
  const flat = raw.replace(/[\r\n\t]+/g, " ").trim();
  return flat.length > 160 ? flat.slice(0, 160) + "\u2026" : flat;
}
function sessionOpenCause(err) {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return boundCause(raw);
}
function isRecord(v) {
  return typeof v === "object" && v !== null;
}
function parseRequirementId(raw) {
  if (!isRecord(raw) || typeof raw.approvalId !== "string" || typeof raw.sourceIndex !== "number") return null;
  return { approvalId: raw.approvalId, sourceIndex: raw.sourceIndex };
}
function sameRequirement(a, b) {
  return a === b || a !== null && b !== null && a.approvalId === b.approvalId && a.sourceIndex === b.sourceIndex;
}
function parseStageChoices(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const c of raw) {
    if (!isRecord(c) || typeof c.choiceId !== "string") continue;
    out.push({
      choiceId: c.choiceId,
      label: typeof c.label === "string" ? c.label : c.choiceId,
      decision: typeof c.decision === "string" ? c.decision : "",
      scope: typeof c.scope === "string" ? c.scope : "",
      ...typeof c.rulePreview === "string" ? { rulePreview: c.rulePreview } : {}
    });
  }
  return out;
}
function num(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}
var PERMISSION_TO_WIRE_MODE = {
  "ask": "onRequest",
  "scoped-auto": "promptUnmatched",
  "full": "allowAll"
};
var HostService = class {
  client = null;
  connection = null;
  spawned = null;
  status = { state: "stopped" };
  lastConfig = null;
  skillsChanging = false;
  skillChangeStatus = null;
  operations = 0;
  hostTurns = /* @__PURE__ */ new Set();
  startingTurns = /* @__PURE__ */ new Map();
  resumeRecovery = /* @__PURE__ */ new Map();
  recoveryStops = /* @__PURE__ */ new Map();
  sessions = /* @__PURE__ */ new Map();
  stoppedTurns = /* @__PURE__ */ new Set();
  inFlight = /* @__PURE__ */ new Map();
  pendingApprovals = /* @__PURE__ */ new Map();
  approvalSink = null;
  getStatus() {
    return this.skillChangeStatus ?? this.status;
  }
  hasWork() {
    return this.skillsChanging || this.operations > 0 || this.hostTurns.size > 0 || this.inFlight.size > 0 || this.pendingApprovals.size > 0;
  }
  async operation(work) {
    if (this.skillsChanging) throw new Error("HOST_BUSY: Meta Skills are being refreshed.");
    this.operations++;
    try {
      return await work();
    } finally {
      this.operations--;
    }
  }
  /** Muse 1.0.3 caches Skills for the host lifetime. Change them only while
   * idle, then replace this same owned host and resume durable local handles. */
  async changeSkills(mutate) {
    if (this.hasWork()) throw new Error("HOST_BUSY: Finish active work before changing Meta Skills.");
    const config = this.lastConfig;
    if (!config || !this.spawned || this.status.state !== "ready") throw new Error("HOST_NOT_READY");
    if (this.sessions.size && readSessionDurability(this.spawned.initializeResult).kind !== "durable") throw new Error("HOST_EPHEMERAL: Close memory-only sessions before changing Meta Skills.");
    const retained = [...this.sessions.entries()];
    this.skillChangeStatus = this.status;
    this.skillsChanging = true;
    let mutationError;
    try {
      try {
        await mutate();
      } catch (error) {
        mutationError = error;
      }
      await this.stop();
      const status = await this.start(config);
      if (status.state !== "ready") throw new Error("HOST_SKILLS_REFRESH_FAILED");
      for (const [id, entry] of retained) {
        const session = await this.client.resumeSession({ sessionId: entry.hostSessionId });
        this.adoptSession(session, id);
        const restored = this.sessions.get(id);
        restored.lastTurn = entry.lastTurn;
        restored.requestedPermission = entry.requestedPermission;
      }
      if (mutationError) throw mutationError;
    } catch (error) {
      if (!mutationError || error !== mutationError) await this.stop().catch(() => void 0);
      throw error;
    } finally {
      this.skillsChanging = false;
      this.skillChangeStatus = null;
      this.setStatus(this.status);
    }
  }
  stopOwnedWork() {
    for (const sessionId of this.inFlight.keys()) this.stopTurn(sessionId);
  }
  /**
   * Readiness observers (MUX-04 connected-provider repair): Meta provider
   * readiness conjoins host state with auth proof, so every host
   * transition must fan out to the provider layer. Observer isolation
   * matches AuthService.onChange.
   */
  statusListeners = /* @__PURE__ */ new Set();
  onStatusChange(fn) {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }
  setStatus(next) {
    this.status = next;
    for (const fn of this.statusListeners) {
      try {
        fn();
      } catch {
      }
    }
  }
  /** Last successful spawn config (drives login/logout on the same target). */
  getSpawnConfig() {
    return this.lastConfig;
  }
  /** Distro the ready host runs in (absent unless start() named one). */
  getDistro() {
    return this.lastConfig?.distro ?? null;
  }
  setApprovalSink(sink) {
    this.approvalSink = sink;
  }
  async start(config) {
    await this.stop().catch(() => void 0);
    this.setStatus({ state: "starting" });
    const handshake = spawnMspConnection({
      command: config.exe,
      args: [...config.args],
      cwd: config.workspace,
      env: hostEnv(config.museHome)
    });
    let spawned;
    try {
      spawned = await handshake.initialize({
        clientInfo: { name: "muse_code_desktop", version: APP_VERSION },
        // Official capability request (live-schema CapabilityName):
        // `sessionMcp` lets session/start carry per-session MCP servers
        // (the Eco tool path). Unknown names are simply not granted, so
        // this is safe against hosts that predate the capability.
        capabilities: { requestedCapabilities: ["sessionMcp"] }
      });
    } catch (err) {
      let code;
      try {
        const pid = handshake.child.pid;
        code = pid === void 0 ? "HOST_SPAWN_FAILED" : "HOST_EARLY_EXIT";
      } catch {
        code = "HOST_SPAWN_FAILED";
      }
      this.setStatus({
        state: "failed",
        exitKind: classifyHostExit(1, null),
        diagnosticsCode: code
      });
      try {
        await handshake.close();
      } catch {
      }
      return this.status;
    }
    try {
      const r = spawned.initializeResult;
      const compat = checkSchemaCompat(r.schema?.fingerprint, r.schema?.version, true);
      const durability = readSessionDurability(r);
      this.spawned = spawned;
      this.connection = spawned.connection;
      this.connection.onServerRequest(async (request) => this.onHostServerRequest(request));
      this.client = new MuseClient(spawned.connection, { durability, host: spawned });
      this.setStatus({
        state: compat.kind === "blocked" ? "failed" : "ready",
        museVersion: r.serverInfo?.version,
        fingerprint: r.schema?.fingerprint,
        compat,
        diagnosticsCode: compat.kind === "blocked" ? "COMPAT_BLOCKED" : void 0
      });
      void new CapabilityMap(r.grantedCapabilities ?? []);
      if (this.status.state === "ready") this.lastConfig = config;
      return this.status;
    } catch (err) {
      try {
        await spawned.close();
      } catch {
      }
      this.spawned = null;
      this.connection = null;
      this.client = null;
      this.setStatus({
        state: "failed",
        exitKind: classifyHostExit(1, null),
        diagnosticsCode: "HOST_EARLY_EXIT"
      });
      return this.status;
    }
  }
  /**
   * Open an official session rooted at the chosen project. `workspaceRoot`
   * MUST already be a host-native absolute path (the IPC layer canonicalizes
   * the Windows project folder first) — the host rejects anything else,
   * and that rejection is staged, never swallowed.
   */
  async openSession(workspaceRoot) {
    return this.operation(() => this.openSessionCore(workspaceRoot));
  }
  async openSessionCore(workspaceRoot) {
    const client = this.requireClient();
    let session;
    try {
      session = await client.startSession({ workspaceRoot });
    } catch (err) {
      throw new Error(`SESSION_OPEN_FAILED:${sessionOpenCause(err)}`);
    }
    return this.adoptSession(session);
  }
  /**
   * Open an official session with per-session MCP servers (live-schema
   * `session/start` `config.mcpServers` — the official Eco tool path).
   *
   * The pinned `@muse-code/sdk` facade withholds `config`, so this uses the
   * same package's official wire layer (`connection.command`) with the
   * live-schema shape — never a private protocol — then attaches the
   * facade `Session` via `resumeSession` on the durable host. Every later
   * turn, approval, cancel, model, usage, and telemetry flow is the
   * unchanged facade path.
   */
  async openSessionWithMcp(workspaceRoot, mcpServers) {
    return this.operation(() => this.openSessionWithMcpCore(workspaceRoot, mcpServers));
  }
  async openSessionWithMcpCore(workspaceRoot, mcpServers) {
    const client = this.requireClient();
    const connection = this.requireConnection();
    let raw;
    try {
      raw = await connection.command("session/start", {
        workspaceRoot,
        config: { mcpServers }
      });
    } catch (err) {
      throw new Error(`SESSION_OPEN_FAILED:${sessionOpenCause(err)}`);
    }
    const sessionId = isRecord(raw.session) && typeof raw.session.sessionId === "string" ? raw.session.sessionId : null;
    if (!sessionId) throw new Error("SESSION_OPEN_FAILED:wire session/start returned no session id");
    let session;
    try {
      session = await client.resumeSession({ sessionId });
      if (session.sessionId !== sessionId) throw new Error("Native resume returned a different session identity.");
    } catch (err) {
      throw new Error(`SESSION_RESUME_FAILED:${sessionOpenCause(err)}`);
    }
    return this.adoptSession(session);
  }
  /**
   * Reattach a durable host session by its official ID (restart resume).
   * Withheld by the host itself after ephemeral death or in
   * `--no-session-log` mode — those refusals stage as
   * SESSION_RESUME_FAILED, never as a fake new session.
   */
  async resumeSession(hostSessionId, recovery) {
    return this.operation(async () => {
      const opened = await this.resumeSessionCore(hostSessionId);
      if (recovery) this.resumeRecovery.set(opened.id, recovery);
      return opened;
    });
  }
  async resumeSessionCore(hostSessionId) {
    const client = this.requireClient();
    let session;
    try {
      session = await client.resumeSession({ sessionId: hostSessionId });
      if (session.sessionId !== hostSessionId) throw new Error("Native resume returned a different session identity.");
    } catch (err) {
      throw new Error(`SESSION_RESUME_FAILED:${sessionOpenCause(err)}`);
    }
    return this.adoptSession(session);
  }
  adoptSession(session, id = (0, import_node_crypto.randomUUID)()) {
    const hostSessionId = session.sessionId;
    for (const [existingId, entry] of this.sessions) {
      if (entry.hostSessionId !== hostSessionId) continue;
      entry.session = session;
      this.bindApprovalFrames(existingId, session);
      this.schedulePendingApprovalsRefresh(existingId, session);
      return { id: existingId, hostSessionId };
    }
    this.sessions.set(id, { session, hostSessionId, lastTurn: null, requestedPermission: null });
    this.bindApprovalFrames(id, session);
    this.schedulePendingApprovalsRefresh(id, session);
    return { id, hostSessionId };
  }
  /**
   * A resume can return pending approval pointers (SS5.6): pull the host's
   * pending list so a reopened card stays actionable through the same stage
   * upsert a live frame would use.
   */
  schedulePendingApprovalsRefresh(localId, session) {
    const opening = session.opening?.result;
    const pointers = isRecord(opening) && Array.isArray(opening.pendingRequests) ? opening.pendingRequests : [];
    if (pointers.some((p) => isRecord(p) && p.kind === "approval")) {
      void this.refreshSessionApprovals(localId).catch(() => void 0);
    }
  }
  /**
   * Intercept the approval frames the SDK routes to every Session object for
   * one durable session. `session.apply` is the single ingress point (view
   * notifications land here; `approval/request` server requests enter through
   * onHostServerRequest). A superseded session object — a re-resume rebound
   * this handle to a newer Session — must not touch the pending map.
   */
  bindApprovalFrames(localId, session) {
    const target = session;
    const inner = target.apply?.bind(session);
    if (inner) {
      const wrapped = (event) => {
        const entry = this.sessions.get(localId);
        if (entry !== void 0 && entry.session === session && isRecord(event)) {
          if (event.method === "approval/requested") this.onApprovalStage(localId, event.params, false);
          else if (event.method === "approval/updated") this.onApprovalStage(localId, event.params, true);
          else if (event.method === "approval/resolved") this.onApprovalResolved(event.params);
        }
        return inner(event);
      };
      target.apply = wrapped;
    }
    session.onApprovalError((failure2) => {
      console.error(`[host] approval failure session=${localId} kind=${failure2.kind}`);
    });
  }
  /** Server-initiated requests the SDK cannot answer. */
  onHostServerRequest(request) {
    if (request.method === "approval/request" && isRecord(request.params)) {
      const durable = typeof request.params.sessionId === "string" ? request.params.sessionId : null;
      const owner = durable === null ? void 0 : [...this.sessions.entries()].find(([, e]) => e.hostSessionId === durable);
      if (owner !== void 0) this.onApprovalStage(owner[0], request.params, false);
      return {};
    }
    throw new MspError({
      code: -32601,
      message: `method not found: ${String(request.method)}`,
      data: { kind: "methodNotFound", retryable: false }
    });
  }
  /**
   * One logical approval = one pending entry keyed by `approvalId`; each stage
   * is a distinct `requirementId`. A frame for a stage the entry already holds
   * (duplicate handle replay, redelivery) updates attribution only — it never
   * creates a second actionable projection and never clears the stage.
   */
  onApprovalStage(localId, params, updatedOnly) {
    const entry = this.sessions.get(localId);
    if (!entry || !isRecord(params) || typeof params.approvalId !== "string") return;
    const approvalId = params.approvalId;
    const requirementId = parseRequirementId(params.currentRequirementId);
    const choices = parseStageChoices(params.availableChoices);
    const existing = this.pendingApprovals.get(approvalId);
    if (existing !== void 0) {
      const stageChanged = requirementId !== null && !sameRequirement(existing.requirementId, requirementId);
      const handleChanged = existing.sessionId !== localId;
      existing.sessionId = localId;
      existing.hostSessionId = entry.hostSessionId;
      if (requirementId !== null) existing.requirementId = requirementId;
      if (choices.length > 0 || handleChanged) {
        existing.prompt = { ...existing.prompt, sessionId: localId, ...choices.length > 0 ? { choices } : {} };
      }
      if (stageChanged) {
        existing.awaitingAdvance = false;
        existing.lastChoiceId = null;
        this.armApprovalTimer(approvalId, existing);
      }
      if (stageChanged || handleChanged) this.approvalSink?.requested(localId, existing.prompt);
      return;
    }
    if (updatedOnly) return;
    const subject = isRecord(params.subject) ? params.subject : void 0;
    const detail = typeof subject?.command === "string" ? subject.command : typeof subject?.path === "string" ? subject.path : typeof subject?.url === "string" ? subject.url : "";
    const toolName = typeof params.toolName === "string" ? params.toolName : "tool";
    const prompt = {
      approvalId,
      sessionId: localId,
      toolName,
      turnId: typeof params.turnId === "string" ? params.turnId : "",
      summary: `${toolName}${detail ? ` \u2014 ${boundCause(detail).slice(0, 120)}` : ""}`,
      protectedWrite: params.protectedWrite === true,
      judgeEscalated: params.judgeEscalated === true,
      choices
    };
    const pending = {
      sessionId: localId,
      hostSessionId: entry.hostSessionId,
      requirementId,
      prompt,
      timer: void 0,
      deciding: false,
      awaitingAdvance: false,
      lastChoiceId: null
    };
    this.pendingApprovals.set(approvalId, pending);
    this.armApprovalTimer(approvalId, pending);
    this.approvalSink?.requested(localId, prompt);
  }
  onApprovalResolved(params) {
    if (!isRecord(params) || typeof params.approvalId !== "string") return;
    const pending = this.pendingApprovals.get(params.approvalId);
    if (pending === void 0) return;
    this.finalizeApproval(params.approvalId, pending);
  }
  /** Terminal settle: remove the entry once and emit the one resolved event. */
  finalizeApproval(approvalId, pending) {
    if (this.pendingApprovals.get(approvalId) !== pending) return;
    this.pendingApprovals.delete(approvalId);
    clearTimeout(pending.timer);
    this.approvalSink?.resolved(pending.sessionId, approvalId, pending.lastChoiceId ?? "");
  }
  /**
   * Pending approvals wait for the user; after 10 minutes the host's deny
   * choice wins (a wedged session is worse than a denied tool call). The
   * timer is per-stage: a nonterminal advance re-arms it.
   */
  armApprovalTimer(approvalId, pending) {
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      const live = this.pendingApprovals.get(approvalId);
      if (live !== pending || pending.deciding) return;
      void (async () => {
        if (pending.awaitingAdvance) await this.refreshApprovalStage(approvalId, pending);
        if (pending.awaitingAdvance || this.pendingApprovals.get(approvalId) !== pending) return;
        const deny = pending.prompt.choices.find((c) => c.decision === "denied" || c.decision === "abort");
        if (deny === void 0) {
          console.error(`[host] approval timeout with no deny choice approval=${approvalId}`);
          return;
        }
        await this.decideApproval(approvalId, deny.choiceId);
      })().catch((err) => {
        console.error(`[host] approval timeout decide failed approval=${approvalId} cause=${sessionOpenCause(err)}`);
      });
    }, APPROVAL_DECISION_TIMEOUT_MS);
  }
  /**
   * Point-in-time pull of the host's pending approvals for one durable
   * session (SS5.7). Used after a stale-requirement rejection, while waiting
   * for the next stage, and on resume — the host's re-issued frames flow
   * through the same upsert either way.
   */
  async refreshSessionApprovals(localId) {
    const entry = this.sessions.get(localId);
    const connection = this.connection;
    if (!entry || !connection) return;
    const result = await connection.request("approval/listPending", { sessionId: entry.hostSessionId }).catch(() => null);
    const approvals = isRecord(result) && Array.isArray(result.approvals) ? result.approvals : [];
    for (const approval of approvals) this.onApprovalStage(localId, approval, false);
  }
  async refreshApprovalStage(approvalId, pending) {
    const connection = this.connection;
    if (!connection) return;
    let result;
    try {
      result = await connection.request("approval/listPending", { sessionId: pending.hostSessionId });
    } catch {
      return;
    }
    const approvals = isRecord(result) && Array.isArray(result.approvals) ? result.approvals : [];
    const found = approvals.find((a) => isRecord(a) && a.approvalId === approvalId);
    if (found === void 0) {
      return;
    }
    this.onApprovalStage(pending.sessionId, found, false);
    const live = this.pendingApprovals.get(approvalId);
    if (live !== void 0) live.awaitingAdvance = false;
  }
  /**
   * Answer the CURRENT stage of a pending host approval with one of ITS
   * choice IDs. Returns the host receipt's terminal flag: `false` means the
   * lifecycle continues — the pending entry is retained until the host
   * re-issues the next stage or resolves the approval. Every stage still
   * requires its own explicit decision; nothing auto-approves.
   */
  async decideApproval(approvalId, choiceId) {
    const pending = this.pendingApprovals.get(approvalId);
    if (!pending) throw new Error("APPROVAL_UNKNOWN: no pending approval with that id");
    if (pending.deciding) throw new Error("APPROVAL_BUSY: a decision is already in flight");
    if (pending.awaitingAdvance) {
      await this.refreshApprovalStage(approvalId, pending);
      const live = this.pendingApprovals.get(approvalId);
      if (live === void 0) throw new Error("APPROVAL_UNKNOWN: no pending approval with that id");
      if (live.awaitingAdvance) throw new Error("APPROVAL_ADVANCING: the host has not issued the next stage yet");
    }
    if (pending.requirementId === null) {
      throw new Error("APPROVAL_UNSUPPORTED: the host request carries no requirement token");
    }
    if (!pending.prompt.choices.some((c) => c.choiceId === choiceId)) {
      throw new Error("APPROVAL_UNKNOWN_CHOICE: choice is not offered by the host");
    }
    pending.deciding = true;
    try {
      const receipt = await this.requireConnection().command("approval/decide", {
        approvalId,
        sessionId: pending.hostSessionId,
        requirementId: pending.requirementId,
        choiceId
      });
      pending.lastChoiceId = choiceId;
      if (this.pendingApprovals.get(approvalId) !== pending) return { terminal: true };
      const terminal = isRecord(receipt) && receipt.terminal === true;
      if (terminal) this.finalizeApproval(approvalId, pending);
      else pending.awaitingAdvance = true;
      return { terminal };
    } catch (err) {
      if (isRecord(err) && err.code === -32053) {
        await this.refreshApprovalStage(approvalId, pending).catch(() => void 0);
      }
      throw err;
    } finally {
      pending.deciding = false;
    }
  }
  /**
   * Send one user turn through the official host and stream its text.
   * Every delta comes from an official `item/delta` frame; `onDelta`
   * forwards each chunk to the renderer as it arrives. Resolves with the
   * accumulated text only after the host settles the turn — the returned
   * text is host-authored, never locally composed.
   */
  async sendTurn(sessionId, prompt, onDelta, input, onActivity, reasoning, onReasoning) {
    const recovery = this.resumeRecovery.get(sessionId);
    if (!recovery) return this.sendTurnCore(sessionId, prompt, onDelta, input, onActivity, reasoning, onReasoning);
    if (this.recoveryStops.has(sessionId)) throw new Error("HOST_BUSY");
    const stop = { stopped: false };
    this.recoveryStops.set(sessionId, stop);
    try {
      return await this.operation(async () => {
        let result;
        try {
          result = await this.sendTurnCore(
            sessionId,
            prompt,
            onDelta,
            recovery.seedPending ? metaResumeInput(recovery.messages, prompt, input) : input,
            onActivity,
            reasoning,
            onReasoning
          );
        } catch (error) {
          if (!(error instanceof MetaReplayIncompatible) || recovery.seedPending || stop.stopped || this.pendingApprovals.size) throw error;
          const entry = this.requireEntry(sessionId);
          const catalog = await this.modelCatalog(sessionId);
          if (catalog.provider !== "meta" || !catalog.effectiveModelId || catalog.unavailable) throw error;
          if (stop.stopped) return { text: "", turnId: error.turnId, stopped: true };
          const mode = this.foldFamily(sessionId, "session/approvalModeChanged")?.mode ?? entry.session.opening?.result.session.approvalMode?.mode;
          if (mode !== void 0 && !["onRequest", "promptUnmatched", "allowAll"].includes(String(mode))) throw error;
          const session = await this.requireClient().startSession({
            workspaceRoot: recovery.workspaceRoot,
            providerId: "meta",
            modelId: catalog.effectiveModelId,
            ...mode === void 0 ? {} : { approvalMode: mode }
          });
          const selected = await this.requireConnection().command("session/setModel", {
            sessionId: session.sessionId,
            model: { modelId: catalog.effectiveModelId }
          });
          if (selected.status !== "accepted") throw new Error("SESSION_RECOVERY_MODEL: Native model selection was refused.");
          if (mode !== void 0) {
            const permission = await this.requireConnection().command("session/setApprovalMode", { sessionId: session.sessionId, mode });
            if (permission.status !== "accepted" || !isRecord(permission.effectiveMode) || permission.effectiveMode.mode !== mode)
              throw new Error("SESSION_RECOVERY_PERMISSION: Native permission restoration was refused.");
          }
          await recovery.persist(entry.hostSessionId, session.sessionId, true);
          this.adoptSession(session, sessionId);
          this.requireEntry(sessionId).requestedPermission = entry.requestedPermission;
          recovery.seedPending = true;
          if (stop.stopped) return { text: "", turnId: error.turnId, stopped: true };
          result = await this.sendTurnCore(sessionId, prompt, onDelta, metaResumeInput(recovery.messages, prompt, input), onActivity, reasoning, onReasoning);
        }
        if (!result.stopped) {
          if (recovery.seedPending) {
            const id = this.requireEntry(sessionId).hostSessionId;
            await recovery.persist(id, id, false).catch(() => void 0);
          }
          this.resumeRecovery.delete(sessionId);
        }
        return result;
      });
    } finally {
      this.recoveryStops.delete(sessionId);
    }
  }
  async sendTurnCore(sessionId, prompt, onDelta, input, onActivity, reasoning, onReasoning) {
    if (this.skillsChanging) throw new Error("HOST_BUSY: Meta Skills are being refreshed.");
    const entry = this.sessions.get(sessionId);
    if (!entry) throw new Error("HOST_UNKNOWN_SESSION");
    const session = entry.session;
    const modelId = reasoning ? (await this.modelCatalog(sessionId)).effectiveModelId ?? "" : "";
    const effort = reasoning ? resolveReasoning(museReasoning(modelId, this.getStatus().museVersion ?? "unknown"), reasoning) : void 0;
    const receipt = reasoning ? { requested: reasoning, sentNativeValue: effort ?? null, effectiveNativeValue: null, acknowledged: false, source: "installed MSP 0.1.1 turn/start", scope: "turn", modelId } : void 0;
    const lease = Symbol("native-turn"), observation = { stopped: false };
    this.hostTurns.add(lease);
    this.startingTurns.set(sessionId, observation);
    let turn;
    try {
      if (receipt) onReasoning?.(receipt);
      turn = await session.sendUserTurn({ displayText: prompt, input: input ? input.map((part, i) => i === 0 && part.type === "text" && typeof part.text === "string" ? { ...part, text: richOutputInput(part.text) } : part) : [{ type: "text", text: richOutputInput(prompt) }], ...effort === void 0 ? {} : { reasoningEffort: effort } });
      if (receipt) onReasoning?.({ ...receipt, acknowledged: true });
    } catch (error) {
      this.hostTurns.delete(lease);
      throw error;
    } finally {
      if (this.startingTurns.get(sessionId) === observation) this.startingTurns.delete(sessionId);
    }
    void turn.completed.then(() => this.hostTurns.delete(lease), () => this.hostTurns.delete(lease));
    const turnKey = `${sessionId}:${turn.turnId}`;
    this.inFlight.set(sessionId, turnKey);
    if (observation.stopped) this.stoppedTurns.add(turnKey);
    let text = "";
    let hadActivity = false;
    const presentation = new ToolPresentation();
    const itemStream = turn.items();
    const observedItems = (async () => {
      for await (const item of itemStream) {
        if (this.stoppedTurns.has(turnKey) || this.inFlight.get(sessionId) !== turnKey) break;
        if (item.turnId !== turn.turnId) continue;
        if (item.kind !== "userMessage" && item.kind !== "agentMessage" && item.kind !== "reminderChild") hadActivity = true;
        if (item.kind === "agentMessage" && typeof item.text === "string" && item.text.length) hadActivity = true;
        const activity = presentation.muse(item);
        if (activity) {
          hadActivity = true;
          onActivity?.(activity);
        }
      }
    })();
    void observedItems.catch(() => void 0);
    let deltasEnded = false;
    try {
      for await (const frame of turn.deltas()) {
        if (this.stoppedTurns.has(turnKey)) {
          return { text, turnId: turn.turnId, stopped: true };
        }
        const field = frame.field ?? "text";
        const item = session.fold.items.get(frame.itemId);
        if (item?.kind === "agentMessage" && item.turnId === turn.turnId && field === "text") {
          text += frame.delta;
          onDelta(frame.delta);
        }
      }
      deltasEnded = true;
    } finally {
      if (!deltasEnded) await itemStream.return?.();
      await observedItems.catch(() => void 0);
      this.stoppedTurns.delete(turnKey);
      if (this.inFlight.get(sessionId) === turnKey) this.inFlight.delete(sessionId);
    }
    const outcome = await turn.completed;
    if (outcome.kind !== "completed") {
      throw new Error("HOST_TURN_UNSETTLED:" + outcome.kind);
    }
    const embedded = outcome.params.error;
    if (embedded) {
      const kind = typeof embedded.kind === "string" ? embedded.kind : "unknown";
      const detail = typeof embedded.message === "string" ? embedded.message : "model error";
      const staged = boundCause(`${kind}: ${detail}`);
      if (isLaunchFailure(outcome)) throw new Error(`HOST_TURN_LAUNCH:${staged}`);
      if (!text && !hadActivity && isMetaReplayIncompatible(kind, detail))
        throw new MetaReplayIncompatible(`HOST_TURN_FAILED:${staged}`, turn.turnId);
      throw new Error(`HOST_TURN_FAILED:${staged}`);
    }
    const usage = outcome.params.usage;
    if (isRecord(usage)) {
      const input2 = num(usage.inputTokens);
      const output = num(usage.outputTokens);
      if (input2 !== null && output !== null) {
        entry.lastTurn = { prompt: input2, output, total: input2 + output };
      }
    }
    return { text, turnId: turn.turnId, stopped: false };
  }
  /**
   * Local stop: the UI stops rendering immediately. The SDK v1 surface
   * exposes no turn-cancel verb, so the host finishes invisibly; the delta
   * pump observes the flag and resolves with what arrived so far.
   */
  stopTurn(sessionId) {
    if (!this.sessions.has(sessionId)) throw new Error("HOST_UNKNOWN_SESSION");
    const starting = this.startingTurns.get(sessionId);
    if (starting) starting.stopped = true;
    const recovery = this.recoveryStops.get(sessionId);
    if (recovery) recovery.stopped = true;
    const turnKey = this.inFlight.get(sessionId);
    if (turnKey) this.stoppedTurns.add(turnKey);
  }
  requireClient() {
    if (this.skillsChanging) throw new Error("HOST_BUSY: Meta Skills are being refreshed.");
    if (!this.client || this.status.state !== "ready") throw new Error("HOST_NOT_READY");
    return this.client;
  }
  requireConnection() {
    if (this.skillsChanging) throw new Error("HOST_BUSY: Meta Skills are being refreshed.");
    if (!this.connection || this.status.state !== "ready") throw new Error("HOST_NOT_READY");
    return this.connection;
  }
  requireEntry(sessionId) {
    if (this.skillsChanging) throw new Error("HOST_BUSY: Meta Skills are being refreshed.");
    const entry = this.sessions.get(sessionId);
    if (!entry || this.status.state !== "ready") throw new Error("HOST_UNKNOWN_SESSION");
    return entry;
  }
  // ── Fold readers: notification facts without stealing the router ──────────
  // Every getter below returns null (never zero/placeholder) when the host
  // has not reported that leg yet. Invalid values are logged main-side and
  // read as null — a diagnostic, never a misleading gauge.
  foldFamily(localId, family) {
    const entry = this.sessions.get(localId);
    if (!entry) return null;
    try {
      const store = entry.session.fold.sessionState;
      const v = store.get(family);
      return isRecord(v) ? v : null;
    } catch {
      return null;
    }
  }
  /** Official session cumulative + context + model, read live from the fold. */
  sessionUsage(localId) {
    const entry = this.requireEntry(localId);
    const tu = this.foldFamily(localId, "session/tokenUsage");
    let cumulative = null;
    if (tu !== null) {
      const c = tu.cumulative;
      if (isRecord(c)) {
        const prompt = num(c.promptTokens);
        const output = num(c.outputTokens);
        const total = num(c.totalTokens);
        if (prompt !== null && output !== null && total !== null) {
          cumulative = { prompt, output, total };
        } else {
          console.error(`[host] invalid cumulative tokenUsage session=${localId}`);
        }
      }
    }
    const cu = this.foldFamily(localId, "session/contextUsage");
    let context = null;
    if (cu !== null) {
      const used = num(cu.usedTokens);
      if (used !== null) {
        const windowTokens = cu.windowTokens === void 0 || cu.windowTokens === null ? null : num(cu.windowTokens);
        context = {
          usedTokens: used,
          windowTokens,
          pressure: typeof cu.pressure === "string" ? cu.pressure : "unknown"
        };
      } else {
        console.error(`[host] invalid contextUsage session=${localId}`);
      }
    }
    const mc = this.foldFamily(localId, "session/modelChanged");
    const modelId = mc !== null && typeof mc.modelId === "string" && mc.modelId.length > 0 ? mc.modelId : null;
    return {
      sessionId: localId,
      hostSessionId: entry.hostSessionId,
      cumulative,
      lastTurn: entry.lastTurn,
      context,
      modelId,
      fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
      allowance: {
        available: false,
        reason: "No safe callable account-allowance reader has been established for the selected Muse runtime. Official CLI /usage is distinct from session token counters; the app does not submit it as a model turn."
      }
    };
  }
  /**
   * Read-only peek at any live session id, for session-flagged read-only
   * queries (provider model catalog) when the caller holds no session.
   * Returns null when none exists; never creates sessions, never a second
   * ownership — the sessions map stays the single authority.
   */
  anyLiveSessionId() {
    if (this.status.state !== "ready") return null;
    for (const id of this.sessions.keys()) return id;
    return null;
  }
  /** Host model catalog (`model/list` query, optionally session-flagged). */
  async modelCatalog(localId) {
    const entry = localId === void 0 ? null : this.requireEntry(localId);
    const connection = this.requireConnection();
    let raw;
    try {
      raw = await connection.request("model/list", entry ? { sessionId: entry.hostSessionId } : {});
    } catch (err) {
      return {
        models: [],
        provider: "",
        source: "host",
        profile: null,
        effectiveModelId: null,
        unavailable: `The host did not return a catalog: ${sessionOpenCause(err)}`
      };
    }
    const rows = Array.isArray(raw.models) ? raw.models : null;
    if (rows === null) {
      return {
        models: [],
        provider: "",
        source: "host",
        profile: null,
        effectiveModelId: null,
        unavailable: "The host returned a malformed model catalog (no models array)."
      };
    }
    const models = [];
    for (const row of rows) {
      if (!isRecord(row) || typeof row.modelId !== "string" || row.modelId.length === 0) continue;
      models.push({
        id: row.modelId,
        label: typeof row.displayLabel === "string" && row.displayLabel.length > 0 ? row.displayLabel : row.modelId,
        active: row.isActive === true,
        isDefault: row.isDefault === true,
        // The catalog declares no contributor/data-use field: null means
        // "undeclared", never an inference.
        contributor: null,
        contextLimit: num(row.contextLimit)
      });
    }
    const mc = localId === void 0 ? null : this.foldFamily(localId, "session/modelChanged");
    const effectiveModelId = mc !== null && typeof mc.modelId === "string" && mc.modelId.length > 0 ? mc.modelId : models.find((m) => m.active)?.id ?? null;
    return {
      models,
      provider: typeof raw.providerId === "string" ? raw.providerId : "",
      source: typeof raw.source === "string" ? raw.source : "host",
      profile: typeof raw.profileId === "string" ? raw.profileId : null,
      effectiveModelId,
      unavailable: null
    };
  }
  /**
   * Apply a model through the official session command and observe the
   * result. The ack admits the selection for the next model-call
   * boundary; `effectiveModelId` is the fold's current truth (may lag the
   * ack) — optimistic UI must reconcile against it, not assume it.
   */
  async selectModel(localId, modelId) {
    if (this.recoveryStops.size || this.hostTurns.size || this.inFlight.size || this.pendingApprovals.size) throw new Error("HOST_BUSY: Finish the original Meta work before changing its model.");
    return this.operation(() => this.selectModelCore(localId, modelId));
  }
  async selectModelCore(localId, modelId) {
    const entry = this.requireEntry(localId);
    if (typeof modelId !== "string" || modelId.length === 0 || modelId.length > 256) {
      throw new Error("MODEL_ARG: modelId");
    }
    const connection = this.requireConnection();
    let result;
    try {
      result = await connection.command("session/setModel", {
        sessionId: entry.hostSessionId,
        model: { modelId }
      });
    } catch (err) {
      throw new Error(`MODEL_SELECT_FAILED:${sessionOpenCause(err)}`);
    }
    const applied = result.status === "accepted";
    const mc = this.foldFamily(localId, "session/modelChanged");
    const effectiveModelId = mc !== null && typeof mc.modelId === "string" && mc.modelId.length > 0 ? mc.modelId : null;
    return {
      applied,
      effectiveModelId,
      note: applied ? "The host admitted the selection for the next model call; earlier messages keep their original model." : `The host did not accept the selection (status ${String(result.status ?? "unknown")}).`
    };
  }
  /** Effective permission projection for a session (null leg = unset). */
  permissionState(localId) {
    let effectiveMode = null;
    let effectiveSource = null;
    let requested = null;
    if (localId !== null) {
      const entry = this.sessions.get(localId);
      requested = entry?.requestedPermission ?? null;
      const am = this.foldFamily(localId, "session/approvalModeChanged");
      if (am !== null) {
        effectiveMode = typeof am.mode === "string" ? am.mode : null;
        effectiveSource = typeof am.source === "string" ? am.source : null;
      }
    }
    return {
      requested: requested ?? "ask",
      effectiveMode,
      effectiveSource,
      sandbox: { rendererSandbox: true, hostSandboxDefaultOn: true },
      unavailable: this.status.state === "ready" ? null : "The Muse engine is not ready."
    };
  }
  /**
   * Select a preconfigured host approval mode (select, never create).
   * `full` (allowAll) is session-scoped and must arrive with fresh
   * renderer-side confirmation; the report always shows what is
   * EFFECTIVE, so a rejected change can never appear active.
   */
  async setPermission(localId, permission) {
    if (this.recoveryStops.has(localId)) throw new Error("HOST_BUSY: Finish Meta session recovery before changing its permission.");
    return this.operation(() => this.setPermissionCore(localId, permission));
  }
  async setPermissionCore(localId, permission) {
    const entry = this.requireEntry(localId);
    const mode = PERMISSION_TO_WIRE_MODE[permission];
    if (mode === void 0) throw new Error("PERMISSION_ARG: permission");
    const connection = this.requireConnection();
    let result;
    try {
      result = await connection.command("session/setApprovalMode", {
        sessionId: entry.hostSessionId,
        mode
      });
    } catch (err) {
      throw new Error(`PERMISSION_SET_FAILED:${sessionOpenCause(err)}`);
    }
    const effective = isRecord(result.effectiveMode) ? result.effectiveMode : null;
    if (typeof result.applyOutcome === "string" && result.applyOutcome !== "completed" && result.applyOutcome !== "noop") {
      console.error(`[host] approval mode apply outcome session=${localId} outcome=${result.applyOutcome}`);
    }
    entry.requestedPermission = permission;
    return {
      requested: permission,
      effectiveMode: effective !== null && typeof effective.mode === "string" ? effective.mode : null,
      effectiveSource: effective !== null && typeof effective.source === "string" ? effective.source : null,
      sandbox: { rendererSandbox: true, hostSandboxDefaultOn: true },
      unavailable: null
    };
  }
  async stop() {
    for (const pending of this.pendingApprovals.values()) {
      clearTimeout(pending.timer);
    }
    this.pendingApprovals.clear();
    try {
      await this.client?.close();
    } finally {
      this.client = null;
      this.connection = null;
      this.spawned = null;
      this.sessions.clear();
      this.resumeRecovery.clear();
      for (const recovery of this.recoveryStops.values()) recovery.stopped = true;
      this.stoppedTurns.clear();
      this.inFlight.clear();
      this.hostTurns.clear();
      this.startingTurns.clear();
      this.lastConfig = null;
      this.setStatus({ state: "stopped" });
    }
  }
};

// apps/desktop/src/main/meta-resume.test.ts
var failure = "provider-private history is incompatible with the active route: reasoning replay `rs_fixture` has no provider attribution after a provider switch; start a fresh turn without opaque reasoning history";
var message = (role, text) => ({ role, text, state: role === "user" ? "sent" : "completed", at: "2026-09-11T00:00:00.000Z" });
function registry() {
  return validateRegistry({ version: 1, projects: [{ id: "p", label: "Fixture", windowsPath: "D:\\fixture" }], conversations: ["A", "B"].map((id) => ({ id, projectId: "p", title: id, messages: [message("user", id + " question"), message("assistant", id + " answer")], attachments: [], hostSessionId: "native-" + id })), drafts: { A: "draft A", B: "" } });
}
function fixture(reg, opts = {}) {
  const host = new HostService(), raw = host;
  const calls = [];
  let saved = reg, sequence = 0, localId = "";
  const originals = new Map(reg.conversations.map((c) => [c.hostSessionId, Object.freeze({ reasoning: "rs_fixture", providerPrivate: "original-private-artifact" })]));
  function session(id, resumed) {
    const turnId = "turn-" + ++sequence;
    return {
      sessionId: id,
      onApproval() {
      },
      onApprovalError() {
      },
      opening: { result: { session: { approvalMode: { mode: "promptUnmatched" } } } },
      fold: { items: /* @__PURE__ */ new Map([["answer", { kind: "agentMessage", turnId }]]) },
      async sendUserTurn(input) {
        calls.push({ op: "turn", id, input });
        const error = resumed || opts.failReplacement ? { kind: opts.kind ?? "projectionError", message: opts.error ?? failure } : void 0;
        return {
          turnId,
          completed: Promise.resolve({ kind: "completed", params: { error } }),
          async *items() {
            if ((opts.activity || opts.itemKind) && resumed) yield { kind: opts.itemKind ?? "toolCall", itemId: "tool", callId: "tool", turnId, revision: 1, tool: "fixture", status: "completed", visibleOutput: "tool output" };
          },
          async *deltas() {
            if (!resumed || opts.text) yield { itemId: "answer", field: "text", delta: opts.text ?? "reply" };
          }
        };
      }
    };
  }
  raw.status = { state: "ready", museVersion: "1.0.3" };
  raw.client = {
    async resumeSession({ sessionId }) {
      calls.push({ op: "resume", id: sessionId });
      return session(sessionId, opts.error !== "none");
    },
    async startSession(options) {
      const id = "recovered-" + (0, import_node_crypto2.randomUUID)();
      calls.push({ op: "start", id, options });
      if (opts.stopOnCreate) host.stopTurn(localId);
      return session(id, false);
    }
  };
  raw.connection = {
    async request(_method, { sessionId }) {
      calls.push({ op: "catalog", id: sessionId });
      return { providerId: "meta", models: [{ modelId: "muse-spark-1.3", isActive: true }] };
    },
    async command(op, options) {
      calls.push({ op, id: options.sessionId, options });
      return { status: "accepted", effectiveMode: { mode: options.mode } };
    }
  };
  async function open(id) {
    const c = saved.conversations.find((c2) => c2.id === id);
    const recovery = {
      workspaceRoot: "/fixture",
      messages: c.messages,
      seedPending: c.metaResume?.seedPending ?? false,
      async persist(previous, next, pending) {
        calls.push({ op: "persist", id: next, options: { previous, pending } });
        if (opts.persistFail) throw new Error("disk refused");
        saved = validateRegistry(JSON.parse(JSON.stringify(bindMetaRecovery(saved, id, previous, next, pending))));
      }
    };
    const opened = await host.resumeSession(c.hostSessionId, recovery);
    localId = opened.id;
    return opened;
  }
  return { host, raw, calls, originals, open, saved: () => saved };
}
(0, import_node_test.it)("R1-01 fresh native session sends normally; no recovery or extra host is created", async () => {
  const f = fixture(registry());
  const fresh = await f.host.openSession("/fixture");
  import_strict.default.equal((await f.host.sendTurn(fresh.id, "\u062A\u0645\u0627\u0645", () => {
  })).text, "reply");
  import_strict.default.deepEqual(f.calls.map((c) => c.op), ["start", "turn"]);
  import_strict.default.equal(f.host.hasWork(), false);
});
(0, import_node_test.it)("R1-02/03/04/05/06 persist and restart A/B twice; exact native resume first, safe recovery stays conversation-bound", async () => {
  const path = (0, import_node_path.join)((0, import_node_fs.mkdtempSync)((0, import_node_path.join)((0, import_node_os.tmpdir)(), "muxcode-beta6-reg-")), "projects.json");
  let reg = registry();
  const messages = JSON.stringify(reg.conversations.map((c) => c.messages));
  for (let restart = 0; restart < 2; restart++) {
    (0, import_node_fs.writeFileSync)(path, JSON.stringify(reg));
    const f = fixture(validateRegistry(JSON.parse((0, import_node_fs.readFileSync)(path, "utf8"))));
    for (const id of ["A", "B"]) {
      const previous = f.saved().conversations.find((c) => c.id === id).hostSessionId;
      const opened = await f.open(id);
      import_strict.default.equal(opened.hostSessionId, previous);
      import_strict.default.equal(f.calls.at(-1).id, previous);
      import_strict.default.equal((await f.host.sendTurn(opened.id, id + " follow-up", () => {
      })).text, "reply");
      const next = f.saved().conversations.find((c) => c.id === id);
      import_strict.default.notEqual(next.hostSessionId, previous);
      (0, import_strict.default)(next.metaResume.previousHostSessionIds.includes(previous));
      import_strict.default.equal(next.metaResume.seedPending, false);
      const sent = f.calls.filter((c) => c.op === "turn").at(-1);
      import_strict.default.equal(sent.id, next.hostSessionId);
      (0, import_strict.default)(JSON.stringify(sent.input).includes(id + " answer"));
      (0, import_strict.default)(!JSON.stringify(sent.input).includes((id === "A" ? "B" : "A") + " answer"));
    }
    reg = f.saved();
    import_strict.default.notEqual(reg.conversations[0].hostSessionId, reg.conversations[1].hostSessionId);
    import_strict.default.equal(JSON.stringify(reg.conversations.map((c) => c.messages)), messages);
    import_strict.default.deepEqual(reg.drafts, { A: "draft A", B: "" });
    import_strict.default.equal(f.host.hasWork(), false);
    (0, import_strict.default)([...f.originals.values()].every((v) => v.reasoning === "rs_fixture"));
    (0, import_strict.default)(f.calls.filter((c) => c.op === "start").every((c) => c.options.providerId === "meta" && c.options.modelId === "muse-spark-1.3" && c.options.approvalMode === "promptUnmatched"));
  }
});
(0, import_node_test.it)("R1 native resume that works retains its ID and never creates a replacement", async () => {
  const f = fixture(registry(), { error: "none" }), opened = await f.open("A");
  await f.host.sendTurn(opened.id, "next", () => {
  });
  (0, import_strict.default)(!f.calls.some((c) => c.op === "start" || c.op === "persist"));
  import_strict.default.equal(f.saved().conversations[0].hostSessionId, "native-A");
});
(0, import_node_test.it)("R1-07 safe context excludes opaque fields, status/failure text, old tool calls and old attachments; current attachments survive", () => {
  const m = { ...message("assistant", "visible"), work: [{ secret: "PRIVATE_TOOL" }], reasoning: "rs_private", responseOrigin: { secret: "PRIVATE_ORIGIN" } };
  const input = metaResumeInput([message("user", "question"), m, { ...message("assistant", "failure-detail"), state: "failed" }, { ...message("user", "status-detail"), role: "status" }], "next", [{ type: "text", text: "next" }, { type: "image", mediaType: "image/png", base64Data: "AQ==" }]);
  const text = JSON.stringify(input);
  for (const forbidden of ["rs_private", "PRIVATE_TOOL", "PRIVATE_ORIGIN", "failure-detail", "status-detail"]) (0, import_strict.default)(!text.includes(forbidden));
  (0, import_strict.default)(text.includes("visible") && text.includes("question") && text.includes("AQ=="));
  (0, import_strict.default)(metaResumeInput([message("user", "x".repeat(1e5))], "next")[0].type === "text");
});
(0, import_node_test.it)("R1-08 stale/cross-provider binding is refused; no metadata migration or deletion for ordinary records", () => {
  const reg = registry();
  import_strict.default.throws(() => bindMetaRecovery(reg, "A", "native-B", "new", true), /STALE/);
  const foreign = { ...reg, conversations: reg.conversations.map((c) => ({ ...c, provider: { providerId: "codex" } })) };
  import_strict.default.throws(() => bindMetaRecovery(foreign, "A", "native-A", "new", true), /STALE/);
  import_strict.default.equal(validateRegistry(JSON.parse(JSON.stringify(reg))).conversations[0].metaResume, void 0);
});
(0, import_node_test.it)("R1-09/10 auth, transport, other projection errors, tool activity, and visible output never trigger recovery", async () => {
  for (const opts of [{ kind: "authError", error: "not logged in" }, { kind: "transportError", error: "disconnected" }, { error: "different projection error" }, { text: "partial output" }, { activity: true }, { itemKind: "subagent" }, { itemKind: "reasoning" }, { itemKind: "future-kind" }]) {
    const f = fixture(registry(), opts), opened = await f.open("A");
    await import_strict.default.rejects(f.host.sendTurn(opened.id, "next", () => {
    }));
    (0, import_strict.default)(!f.calls.some((c) => c.op === "start" || c.op === "persist"));
  }
  (0, import_strict.default)(!isMetaReplayIncompatible("unknown", failure));
});
(0, import_node_test.it)("R1 recovery commits its binding before inference; persistence refusal leaves original binding and sends nothing new", async () => {
  const f = fixture(registry(), { persistFail: true }), opened = await f.open("A");
  await import_strict.default.rejects(f.host.sendTurn(opened.id, "next", () => {
  }), /disk refused/);
  import_strict.default.equal(f.calls.filter((c) => c.op === "turn").length, 1);
  import_strict.default.equal(f.raw.sessions.get(opened.id).hostSessionId, "native-A");
  import_strict.default.equal(f.saved().conversations[0].hostSessionId, "native-A");
});
(0, import_node_test.it)("R1 Stop during recovery withholds inference; pending seed survives crash/hydration", async () => {
  const f = fixture(registry(), { stopOnCreate: true }), opened = await f.open("A");
  import_strict.default.equal((await f.host.sendTurn(opened.id, "next", () => {
  })).stopped, true);
  import_strict.default.equal(f.calls.filter((c) => c.op === "turn").length, 1);
  import_strict.default.equal(f.saved().conversations[0].metaResume.seedPending, true);
  const resumed = fixture(f.saved(), { error: "none" }), reopened = await resumed.open("A");
  await resumed.host.sendTurn(reopened.id, "next", () => {
  });
  (0, import_strict.default)(JSON.stringify(resumed.calls.find((c) => c.op === "turn").input).includes("A answer"));
  (0, import_strict.default)(!resumed.calls.some((c) => c.op === "start"));
  import_strict.default.equal(resumed.saved().conversations[0].metaResume.seedPending, false);
});
(0, import_node_test.it)("R1 retries at most once, and rejects native identity substitution", async () => {
  const f = fixture(registry(), { failReplacement: true }), opened = await f.open("A");
  await import_strict.default.rejects(f.host.sendTurn(opened.id, "next", () => {
  }));
  import_strict.default.equal(f.calls.filter((c) => c.op === "start").length, 1);
  f.raw.client.resumeSession = async () => ({ sessionId: "native-B" });
  await import_strict.default.rejects(f.host.resumeSession("native-A"), /different session identity/);
});
