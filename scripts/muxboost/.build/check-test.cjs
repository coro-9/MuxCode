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

// apps/desktop/src/main/approval-lifecycle.test.ts
var import_node_test = require("node:test");
var import_strict = __toESM(require("node:assert/strict"), 1);

// apps/desktop/src/main/host-service.ts
var import_node_crypto = require("node:crypto");

// apps/desktop/src/main/meta-resume.ts
var import_projects = require("@muse-code-desktop/domain/projects");
var MetaReplayIncompatible = class extends Error {
  constructor(message, turnId) {
    super(message);
    this.turnId = turnId;
  }
};
function isMetaReplayIncompatible(kind, message) {
  return kind === "projectionError" && /^provider-private history is incompatible with the active route: reasoning replay `rs_[^`]+` has no provider attribution after a provider switch; start a fresh turn without opaque reasoning history$/.test(message);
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
var import_shared_contracts = require("@muse-code-desktop/shared-contracts");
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
    return (0, import_shared_contracts.sanitizeToolActivity)({ ...next, output, appendOutput: false });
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
var import_shared_contracts2 = require("@muse-code-desktop/shared-contracts");
var labels = { none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max", ultra: "Ultra" };
function museReasoning(modelId, runtimeVersion) {
  const known = /^muse-spark-1\.[123](?:-contributor)?$/.test(modelId);
  return { status: known ? "supported" : "unknown", kind: known ? "effort" : void 0, options: known ? ["minimal", "low", "medium", "high", "xhigh"].map((nativeValue) => ({ nativeValue, label: labels[nativeValue] })) : [], defaultNativeValue: null, appliesTo: "nextTurn", source: "installedSchemaAndOfficialModelDocs", runtimeVersion, reset: known ? "perTurnOmission" : "unavailable", reason: known ? "Per-turn MSP override. Provider default omits the override; effective compute is not reported." : "Exact Muse model/profile restrictions have not been established." };
}

// apps/desktop/src/main/host-service.ts
var import_shared_contracts3 = require("@muse-code-desktop/shared-contracts");
var import_sdk = require("@muse-code/sdk");
var import_msp_client = require("@muse-code-desktop/msp-client");
var import_runtime_manager = require("@muse-code-desktop/runtime-manager");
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
    if (this.sessions.size && (0, import_sdk.readSessionDurability)(this.spawned.initializeResult).kind !== "durable") throw new Error("HOST_EPHEMERAL: Close memory-only sessions before changing Meta Skills.");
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
    const handshake = (0, import_sdk.spawnMspConnection)({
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
        exitKind: (0, import_runtime_manager.classifyHostExit)(1, null),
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
      const compat = (0, import_msp_client.checkSchemaCompat)(r.schema?.fingerprint, r.schema?.version, true);
      const durability = (0, import_sdk.readSessionDurability)(r);
      this.spawned = spawned;
      this.connection = spawned.connection;
      this.connection.onServerRequest((request) => this.onHostServerRequest(request));
      this.client = new import_sdk.MuseClient(spawned.connection, { durability, host: spawned });
      this.setStatus({
        state: compat.kind === "blocked" ? "failed" : "ready",
        museVersion: r.serverInfo?.version,
        fingerprint: r.schema?.fingerprint,
        compat,
        diagnosticsCode: compat.kind === "blocked" ? "COMPAT_BLOCKED" : void 0
      });
      void new import_msp_client.CapabilityMap(r.grantedCapabilities ?? []);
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
        exitKind: (0, import_runtime_manager.classifyHostExit)(1, null),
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
      target.apply = (event) => {
        const entry = this.sessions.get(localId);
        if (entry !== void 0 && entry.session === session && isRecord(event)) {
          if (event.method === "approval/requested") this.onApprovalStage(localId, event.params, false);
          else if (event.method === "approval/updated") this.onApprovalStage(localId, event.params, true);
          else if (event.method === "approval/resolved") this.onApprovalResolved(event.params);
        }
        return inner(event);
      };
    }
    session.onApprovalError((failure) => {
      console.error(`[host] approval failure session=${localId} kind=${failure.kind}`);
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
    throw new import_sdk.MspError({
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
      if (choices.length > 0) existing.prompt = { ...existing.prompt, choices };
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
    const effort = reasoning ? (0, import_shared_contracts3.resolveReasoning)(museReasoning(modelId, this.getStatus().museVersion ?? "unknown"), reasoning) : void 0;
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
      if ((0, import_sdk.isLaunchFailure)(outcome)) throw new Error(`HOST_TURN_LAUNCH:${staged}`);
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

// apps/desktop/src/main/approval-lifecycle.test.ts
var CHOICES = [
  { choiceId: "allow_once", label: "Allow once", decision: "approved", scope: "once" },
  { choiceId: "deny", label: "Deny", decision: "denied", scope: "once" }
];
function stageParams(durableId, approvalId, sourceIndex, choices = CHOICES) {
  return {
    sessionId: durableId,
    approvalId,
    currentRequirementId: { approvalId, sourceIndex },
    availableChoices: choices,
    toolName: "powershell",
    turnId: "turn-1",
    itemId: "item-1",
    taskId: approvalId,
    toolCallId: "call-1",
    subject: { kind: "shell_command", command: "Get-ChildItem fixtures" },
    protectedWrite: false,
    judgeEscalated: false,
    rawArgs: "{}",
    sourceRange: {},
    viewCursor: "c" + sourceIndex
  };
}
function notification(method, params) {
  return { jsonrpc: "2.0", method, params };
}
function makeSession(durableId, pendingRequests = []) {
  return {
    sessionId: durableId,
    applied: [],
    opening: { result: { pendingRequests } },
    apply(event) {
      this.applied.push(event);
    },
    onApprovalError() {
    }
  };
}
function setup(opts) {
  const host = new HostService();
  const raw = host;
  raw.status = { state: "ready", museVersion: "1.3.0" };
  const sessionsById = /* @__PURE__ */ new Map();
  const decideCalls = [];
  const receipts = [...opts?.decideScript ?? [{ terminal: true }]];
  let receiptIndex = 0;
  raw.connection = {
    command: async (method, params) => {
      if (method === "approval/decide") {
        decideCalls.push({
          approvalId: params.approvalId ?? "",
          choiceId: params.choiceId ?? "",
          requirementId: params.requirementId
        });
        const next = receipts[Math.min(receiptIndex++, receipts.length - 1)];
        if ("error" in next) {
          const err = new Error("stale requirement");
          err.code = next.error.code;
          err.data = { kind: "approvalRequirementStale" };
          throw err;
        }
        return { commandId: "cmd", status: "accepted", approvalId: params.approvalId, terminal: next.terminal };
      }
      throw new Error("unexpected command " + method);
    },
    request: async (method) => {
      if (method === "approval/listPending") return opts?.listPending?.() ?? { approvals: [], userInputs: [] };
      throw new Error("unexpected request " + method);
    },
    onServerRequest() {
    }
  };
  raw.client = {
    resumeSession: async ({ sessionId }) => {
      const list = sessionsById.get(sessionId) ?? [];
      const pending = list._pending;
      const s = makeSession(sessionId, pending ?? []);
      list.push(s);
      sessionsById.set(sessionId, list);
      return s;
    }
  };
  const events = { requested: [], resolved: [] };
  host.setApprovalSink({
    requested: (sessionId, approval) => events.requested.push({ sessionId, approval }),
    resolved: (sessionId, approvalId, choiceId) => events.resolved.push({ sessionId, approvalId, choiceId })
  });
  return { host, raw, events, decideCalls, sessionsById };
}
var tick = () => new Promise((r) => setImmediate(r));
(0, import_node_test.describe)("multi-stage approval lifecycle", () => {
  (0, import_node_test.it)("A/B: terminal:false retains the entry; the next stage resolves and only then fires resolved once", async () => {
    const { host, events, decideCalls } = setup({ decideScript: [{ terminal: false }, { terminal: true }] });
    const opened = await host.resumeSession("durable-1");
    const session = host.sessions.get(opened.id).session;
    session.apply(notification("approval/requested", stageParams("durable-1", "a1", 0)));
    import_strict.default.equal(events.requested.length, 1);
    import_strict.default.equal(events.requested[0].approval.approvalId, "a1");
    const first = await host.decideApproval("a1", "allow_once");
    import_strict.default.equal(first.terminal, false);
    import_strict.default.equal(decideCalls[0].requirementId.sourceIndex, 0);
    import_strict.default.equal(events.resolved.length, 0, "nonterminal receipt must not emit resolved");
    import_strict.default.equal(host.pendingApprovals.size, 1, "nonterminal receipt must retain the pending entry");
    session.apply(notification("approval/requested", stageParams("durable-1", "a1", 1)));
    import_strict.default.equal(events.requested.length, 2, "stage advance re-projects the card");
    const second = await host.decideApproval("a1", "allow_once");
    import_strict.default.equal(second.terminal, true);
    import_strict.default.equal(decideCalls[1].requirementId.sourceIndex, 1);
    import_strict.default.equal(events.resolved.length, 1);
    import_strict.default.equal(events.resolved[0].choiceId, "allow_once");
    import_strict.default.equal(host.pendingApprovals.size, 0);
    await import_strict.default.rejects(() => host.decideApproval("a1", "allow_once"), /APPROVAL_UNKNOWN/);
  });
  (0, import_node_test.it)("C: re-resuming one durable session rebinds one handle; a superseded session cannot project or clear approvals", async () => {
    const { host, events, sessionsById } = setup();
    const first = await host.resumeSession("durable-1");
    const second = await host.resumeSession("durable-1");
    import_strict.default.equal(second.id, first.id, "canonical handle law: one durable session owns one local handle");
    import_strict.default.equal(host.sessions.size, 1);
    const [stale, live] = sessionsById.get("durable-1");
    stale.apply(notification("approval/requested", stageParams("durable-1", "a1", 0)));
    import_strict.default.equal(events.requested.length, 0, "stale handle projection is dropped");
    live.apply(notification("approval/requested", stageParams("durable-1", "a1", 0)));
    live.apply(notification("approval/requested", stageParams("durable-1", "a1", 0)));
    import_strict.default.equal(events.requested.length, 1, "one logical projection for one durable approval");
    await host.decideApproval("a1", "allow_once");
    import_strict.default.equal(events.resolved.length, 1);
  });
  (0, import_node_test.it)("D: single-stage approval regression \u2014 terminal decide clears once and resolves once", async () => {
    const { host, events } = setup({ decideScript: [{ terminal: true }] });
    const opened = await host.resumeSession("durable-1");
    const session = host.sessions.get(opened.id).session;
    session.apply(notification("approval/requested", stageParams("durable-1", "a1", 0)));
    const r = await host.decideApproval("a1", "allow_once");
    import_strict.default.equal(r.terminal, true);
    import_strict.default.equal(events.resolved.length, 1);
    import_strict.default.equal(host.pendingApprovals.size, 0);
  });
  (0, import_node_test.it)("E: unknown ids reject; a stale requirement reconciles the stage from listPending", async () => {
    const { host, decideCalls } = setup({
      decideScript: [{ error: { code: -32053 } }, { terminal: true }],
      listPending: () => ({ approvals: [stageParams("durable-1", "a1", 1)], userInputs: [] })
    });
    const opened = await host.resumeSession("durable-1");
    const session = host.sessions.get(opened.id).session;
    await import_strict.default.rejects(() => host.decideApproval("nope", "allow_once"), /APPROVAL_UNKNOWN/);
    session.apply(notification("approval/requested", stageParams("durable-1", "a1", 0)));
    await import_strict.default.rejects(() => host.decideApproval("a1", "allow_once"), /stale requirement/);
    const pending = host.pendingApprovals.get("a1");
    import_strict.default.equal(pending.requirementId.sourceIndex, 1, "stale rejection reconciled to the host-current stage");
    const r = await host.decideApproval("a1", "allow_once");
    import_strict.default.equal(r.terminal, true);
    import_strict.default.equal(decideCalls[1].requirementId.sourceIndex, 1);
  });
  (0, import_node_test.it)("F: deny resolves terminally through the same path", async () => {
    const { host, events } = setup({ decideScript: [{ terminal: true }] });
    const opened = await host.resumeSession("durable-1");
    const session = host.sessions.get(opened.id).session;
    session.apply(notification("approval/requested", stageParams("durable-1", "a1", 0)));
    const r = await host.decideApproval("a1", "deny");
    import_strict.default.equal(r.terminal, true);
    import_strict.default.equal(events.resolved[0].choiceId, "deny");
  });
  (0, import_node_test.it)("G: approvals on different durable sessions stay isolated", async () => {
    const { host, events } = setup();
    const a = await host.resumeSession("durable-A");
    const b = await host.resumeSession("durable-B");
    const sA = host.sessions.get(a.id).session;
    const sB = host.sessions.get(b.id).session;
    sA.apply(notification("approval/requested", stageParams("durable-A", "a1", 0)));
    sB.apply(notification("approval/requested", stageParams("durable-B", "a2", 0)));
    import_strict.default.equal(host.pendingApprovals.size, 2);
    await host.decideApproval("a1", "allow_once");
    import_strict.default.equal(host.pendingApprovals.size, 1);
    import_strict.default.ok(host.pendingApprovals.has("a2"));
    import_strict.default.equal(events.resolved[0].sessionId, a.id);
  });
  (0, import_node_test.it)("H: re-resume (mounted-shell rebind) keeps the pending approval actionable", async () => {
    const { host, sessionsById } = setup({ decideScript: [{ terminal: true }] });
    const first = await host.resumeSession("durable-1");
    const s1 = sessionsById.get("durable-1")[0];
    s1.apply(notification("approval/requested", stageParams("durable-1", "a1", 0)));
    const second = await host.resumeSession("durable-1");
    import_strict.default.equal(second.id, first.id);
    const r = await host.decideApproval("a1", "allow_once");
    import_strict.default.equal(r.terminal, true);
  });
  (0, import_node_test.it)("approval/updated advances the stage without a new entry or resolved event", async () => {
    const { host, events } = setup({ decideScript: [{ terminal: false }, { terminal: true }] });
    const opened = await host.resumeSession("durable-1");
    const session = host.sessions.get(opened.id).session;
    session.apply(notification("approval/requested", stageParams("durable-1", "a1", 0)));
    await host.decideApproval("a1", "allow_once");
    session.apply(notification("approval/updated", stageParams("durable-1", "a1", 1)));
    import_strict.default.equal(events.requested.length, 2);
    import_strict.default.equal(events.resolved.length, 0);
    const r = await host.decideApproval("a1", "allow_once");
    import_strict.default.equal(r.terminal, true);
    import_strict.default.equal(events.resolved.length, 1);
  });
  (0, import_node_test.it)("approval/resolved notification finalizes the entry", async () => {
    const { host, events } = setup();
    const opened = await host.resumeSession("durable-1");
    const session = host.sessions.get(opened.id).session;
    session.apply(notification("approval/requested", stageParams("durable-1", "a1", 0)));
    session.apply(notification("approval/resolved", { sessionId: "durable-1", approvalId: "a1" }));
    import_strict.default.equal(host.pendingApprovals.size, 0);
    import_strict.default.equal(events.resolved.length, 1);
    await import_strict.default.rejects(() => host.decideApproval("a1", "allow_once"), /APPROVAL_UNKNOWN/);
  });
  (0, import_node_test.it)("a retry while awaitingAdvance pulls the next stage and decides it", async () => {
    const { host, events, decideCalls } = setup({
      decideScript: [{ terminal: false }, { terminal: true }],
      listPending: () => ({ approvals: [stageParams("durable-1", "a1", 1)], userInputs: [] })
    });
    const opened = await host.resumeSession("durable-1");
    const session = host.sessions.get(opened.id).session;
    session.apply(notification("approval/requested", stageParams("durable-1", "a1", 0)));
    const first = await host.decideApproval("a1", "allow_once");
    import_strict.default.equal(first.terminal, false);
    const second = await host.decideApproval("a1", "allow_once");
    import_strict.default.equal(second.terminal, true);
    import_strict.default.equal(decideCalls[1].requirementId.sourceIndex, 1);
    import_strict.default.equal(events.requested.length, 2, "advanced stage re-projected");
    import_strict.default.equal(events.resolved.length, 1);
  });
  (0, import_node_test.it)("resume surfaces pendingRequests via listPending", async () => {
    const { host, sessionsById } = setup({
      listPending: () => ({ approvals: [stageParams("durable-9", "a9", 2)], userInputs: [] })
    });
    const pending = [{ kind: "approval", approvalId: "a9", viewCursor: "c" }];
    const orig = host.client.resumeSession.bind(host.client);
    host.client.resumeSession = async ({ sessionId }) => {
      let list = sessionsById.get(sessionId);
      if (list === void 0) {
        list = [];
        sessionsById.set(sessionId, list);
      }
      list._pending = pending;
      return orig({ sessionId });
    };
    const opened = await host.resumeSession("durable-9");
    await tick();
    await tick();
    import_strict.default.ok(host.pendingApprovals.has("a9"));
    const r = await host.decideApproval("a9", "allow_once");
    import_strict.default.equal(r.terminal, true);
    import_strict.default.equal(host.sessions.get(opened.id).hostSessionId, "durable-9");
  });
});
