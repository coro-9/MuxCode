import { it } from "node:test";
import assert from "node:assert/strict";
import { ToolPresentation } from "./tool-presentation.js";
import { copilotCatalog } from "./copilot-catalog.js";
import { CopilotProvider } from "./copilot.js";
import { sanitizeOwnedTools } from "@muse-code-desktop/shared-contracts";
import { FixturePeer } from "./fixtures.js";
import { validateRegistry } from "@muse-code-desktop/domain/projects";
import { byPinnedRecent } from "@muse-code-desktop/domain/registry-views";
const scope = {
  providerId: "copilot" as const,
  connectionId: "fixture-connection",
  runtimeId: "fixture",
  generation: 1,
};
it("raw Auto-only, named entries, optional metadata, disabled policy, malformed and duplicate rows map truthfully", () => {
  const raw = {
    models: [
      { id: "auto", name: "Auto" },
      {
        id: "named",
        name: "Named",
        billing: { future: true },
        capabilities: { future: true },
      },
      { id: "blocked", name: "Blocked", policy: { state: "disabled" } },
      null,
      { id: "named", name: "Duplicate" },
    ],
  };
  const result = copilotCatalog(raw, scope);
  assert.deepEqual(
    result.models.map((m) => m.modelId),
    ["auto", "named"],
  );
  assert.deepEqual(
    result.diagnostics.rows.map((r) => r.decision),
    ["included", "included", "policy-disabled", "invalid-entry", "duplicate"],
  );
  assert.equal(
    copilotCatalog({ models: [raw.models[0]] }, scope).diagnostics
      .classification,
    "UPSTREAM_SINGLE_AVAILABLE_MODEL",
  );
  assert.deepEqual(copilotCatalog({ models: [] }, scope).models, []);
  assert.throws(
    () => copilotCatalog({ error: "temporary" }, scope),
    /transport/,
  );
});
for (const [i, chat] of [
  null,
  { providerId: "copilot", messages: [] },
  { providerId: "copilot", messages: [], selected: true },
  { providerId: "muse", messages: [], selected: true },
  {
    providerId: "copilot",
    messages: [{ role: "user", text: "fixture", at: "2026-01-01T00:00:00Z" }],
  },
  { providerId: "copilot", runtimeSessionId: undefined, messages: [] },
  { providerId: "copilot", generation: 0, messages: [] },
  { providerId: "copilot", messages: [] },
  { providerId: "copilot", messages: [] },
].entries()) {
  it(`GH-PERSIST-${String(i + 1).padStart(2, "0")} stored OAuth restore never depends on selected/empty/used chat`, async () => {
    const raw = {
      version: 1,
      projects: [
        {
          id: "p",
          windowsPath: "C:\\fixture",
          label: "Fixture",
          createdAt: "2026-01-01T00:00:00Z",
          lastOpenedAt: "2026-01-01T00:00:00Z",
        },
      ],
      conversations: chat
        ? [
            {
              id: "c",
              projectId: "p",
              title: "Fixture",
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
              ...chat,
              provider: {
                version: 1,
                providerId: chat.providerId,
                connectionId: "fixture",
                runtimeId: "fixture",
                generation: 1,
                modelId: "auto",
                projectPath: "C:\\fixture",
              },
            },
          ]
        : [],
      drafts: {},
    };
    const registry = validateRegistry(raw),
      before = JSON.stringify(registry),
      order = [...registry.conversations].sort(byPinnedRecent).map((c) => c.id);
    assert.equal(registry.conversations.length, chat ? 1 : 0);
    if (chat)
      assert.equal(
        registry.conversations[0]!.messages.length,
        chat.messages.length,
      );
    for (let restart = 0; restart < 2; restart++) {
      const peer = new FixturePeer();
      peer.handlers.set("connect", () => ({
        ok: true,
        protocolVersion: 3,
        version: "1.0.83",
      }));
      peer.handlers.set("auth.getStatus", () => ({
        isAuthenticated: true,
        authType: "user",
        login: "synthetic-oauth-user",
        host: "https://github.com",
      }));
      peer.handlers.set("models.list", () => ({
        models: [{ id: "auto", name: "Auto" }],
      }));
      const provider = new CopilotProvider(async () => peer, "fixture");
      try {
        assert.equal((await provider.inspect()).state, "connected");
        assert.deepEqual(
          peer.calls.map((c) => c.method),
          ["connect", "auth.getStatus", "models.list"],
        );
        assert.equal(JSON.stringify(registry), before);
        assert.deepEqual(
          [...registry.conversations].sort(byPinnedRecent).map((c) => c.id),
          order,
        );
      } finally {
        await provider.dispose();
      }
    }
  });
}
it("Codex terminal chunks are bounded/redacted and final output replaces them with real exit code only", () => {
  const p = new ToolPresentation();
  const start = p.codex("item/started", {
    item: {
      type: "commandExecution",
      id: "t",
      command: "echo fixture",
      cwd: "C:/fixture",
      status: "inProgress",
    },
  })!;
  assert.equal(start.exitCode, undefined);
  assert.equal(
    p.codex("item/commandExecution/outputDelta", {
      itemId: "t",
      delta: "access_token=fi",
    })!.output,
    "",
  );
  assert.equal(
    p.codex("item/commandExecution/outputDelta", {
      itemId: "t",
      delta: "xture-secret\n",
    })!.output,
    "access_token=[redacted]\n",
  );
  const end = p.codex("item/completed", {
    item: {
      type: "commandExecution",
      id: "t",
      status: "completed",
      aggregatedOutput: "done",
      exitCode: 7,
    },
  })!;
  assert.equal(end.output, "done");
  assert.equal(end.exitCode, 7);
  assert.equal(end.command, "echo fixture");
  assert.equal(
    p.codex("item/commandExecution/outputDelta", {
      itemId: "t",
      delta: "late",
    }),
    null,
  );
  assert.equal(
    p.codex("item/started", { item: { type: "commandExecution", id: "t" } }),
    null,
  );
});
it("only completed actual Codex changes produce touched files; reasoning never projects", () => {
  const p = new ToolPresentation(),
    item = {
      id: "d",
      type: "fileChange",
      status: "completed",
      changes: [{ path: "src/a.ts", diff: "-old\n+new" }],
    };
  assert.equal(p.codex("item/started", { item })!.files, undefined);
  assert.deepEqual(p.codex("item/completed", { item })!.files, ["src/a.ts"]);
  for (const type of ["reasoning", "rawResponse", "agentMessage"])
    assert.equal(
      p.codex("item/completed", {
        item: { id: type, type, text: "hidden", summary: ["hidden"] },
      }),
      null,
    );
});
it("Copilot shell requires actual shell metadata, predicted paths are never changed files", () => {
  const p = new ToolPresentation();
  assert.equal(
    p.copilot("command.execute", { toolCallId: "slash", command: "/help" }),
    null,
  );
  const generic = p.copilot("tool.execution_start", {
    toolCallId: "g",
    toolName: "unknown",
    arguments: { command: "not shell" },
    possiblePaths: { write: ["not-written"] },
  })!;
  assert.equal(generic.kind, "generic");
  assert.equal(generic.command, undefined);
  assert.equal(generic.files, undefined);
  const end = p.copilot("tool.execution_complete", {
    toolCallId: "g",
    success: true,
    result: {
      contents: [
        {
          type: "shell_exit",
          exitCode: 3,
          cwd: "C:/fixture",
          outputPreview: "actual",
        },
      ],
    },
  })!;
  assert.equal(end.kind, "terminal");
  assert.equal(end.exitCode, 3);
  assert.equal(end.output, "actual");
  assert.equal(
    p.copilot("tool.execution_partial_result", {
      toolCallId: "g",
      partialOutput: "late",
    }),
    null,
  );
  assert.equal(
    p.copilot("tool.execution_complete", { toolCallId: "unknown" })!.state,
    "unknown",
  );
});
it("Meta item revisions reject replay and cancelled/unknown status never invents successful completion", () => {
  const p = new ToolPresentation(),
    item = {
      kind: "toolCall",
      itemId: "m",
      callId: "m",
      tool: "fixture",
      revision: 1,
      status: "inProgress",
      visibleOutput: "ok\n",
    };
  assert.equal(p.muse(item)!.state, "running");
  assert.equal(p.muse(item), null);
  assert.equal(
    p.muse({ ...item, revision: 2, status: "cancelled" })!.state,
    "stopped",
  );
  assert.equal(
    p.muse({ ...item, callId: "u", status: "future" })!.state,
    "unknown",
  );
  for (const kind of ["reasoning", "agentMessage", "userShell"])
    assert.equal(p.muse({ ...item, kind }), null);
});
it("quoted JSON credentials are redacted in live output and persisted tool snapshots", () => {
  const p = new ToolPresentation(),
    output = JSON.stringify({
      access_token: "opaque-fixture-access",
      refresh_token: "opaque-fixture-refresh",
      password: "opaque-fixture-password",
      client_secret: "opaque-fixture-client",
      api_key: "opaque-fixture-key",
    });
  const activity = p.codex("item/completed", {
    item: {
      id: "json",
      type: "commandExecution",
      status: "completed",
      aggregatedOutput: output,
    },
  })!;
  assert(!activity.output!.includes("opaque-fixture"));
  const persisted = sanitizeOwnedTools([
    {
      ...activity,
      providerId: "codex",
      conversationId: "c",
      runId: "r",
      generation: 1,
      output,
    },
  ]);
  assert(!JSON.stringify(persisted).includes("opaque-fixture"));
});
