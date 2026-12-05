import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ResponseActions, retryEligibility } from "./response-actions.js";
import { slashQuery, filterCommands } from "./slash-palette.js";
import type {
  ResponseOrigin,
  ProviderCommand,
} from "@muse-code-desktop/shared-contracts";
const origin: ResponseOrigin = {
  providerId: "codex",
  modelId: "model-a",
  userMessageId: "user-a",
  runId: "old-run",
  replaySafety: "unknown",
  hadAttachments: false,
};
it('a pre-update source user or response cannot be replayed by a saved retry action', () => {
  const saved = {...assistant, localOnlyHistory: 'legacy' as const};
  assert.equal(retryEligibility(saved, [user, saved], 'codex', origin.modelId, false).allowed, false);
  assert.equal(retryEligibility(assistant, [{...user, localOnlyHistory: 'legacy'}, assistant], 'codex', origin.modelId, false).allowed, false);
});
const user = {
    id: "user-a",
    role: "user",
    state: "sent",
    text: "Explain this idea.",
  },
  assistant = {
    id: "answer-a",
    role: "assistant",
    state: "completed",
    text: "Visible answer.",
    responseOrigin: origin,
  };
describe("MUX06 response safety and palette input", () => {
  it("offers a confirmation for plain completed text even when native tool observation is incomplete", () => {
    const r = retryEligibility(
      assistant,
      [user, assistant],
      "codex",
      "model-a",
      false,
    );
    assert.equal(r.allowed, true);
    assert.match(r.reason, /confirm/);
    assert.equal(r.prompt, user.text);
  });
  it("disables known file edits, shell calls, approvals, attachments and stale provenance", () => {
    for (const update of [
      { replaySafety: "tools-or-approval" },
      { hadAttachments: true },
      { providerId: "copilot" },
      { modelId: "model-b" },
      { userMessageId: "another" },
    ]) {
      const a = {
        ...assistant,
        responseOrigin: { ...origin, ...update } as ResponseOrigin,
      };
      assert.equal(
        retryEligibility(a, [user, a], "codex", "model-a", false).allowed,
        false,
      );
    }
    for (const state of ["failed", "stopped", "streaming"])
      assert.equal(
        retryEligibility(
          { ...assistant, state },
          [user, assistant],
          "codex",
          "model-a",
          false,
        ).allowed,
        false,
      );
    assert.equal(
      retryEligibility(
        { ...assistant, work: [{}] },
        [user, assistant],
        "codex",
        "model-a",
        false,
      ).allowed,
      false,
    );
    assert.equal(
      retryEligibility(
        { ...assistant, responseOrigin: undefined },
        [user, assistant],
        "codex",
        "model-a",
        false,
      ).allowed,
      false,
    );
  });
  it("will not replay old history or Skills outside a fresh canonical selection", () => {
    assert.equal(
      retryEligibility(
        assistant,
        [user, assistant, user],
        "codex",
        "model-a",
        false,
      ).allowed,
      false,
    );
    assert.equal(
      retryEligibility(
        assistant,
        [{ ...user, text: "/plan inspect" }, assistant],
        "codex",
        "model-a",
        false,
      ).allowed,
      false,
    );
    assert.equal(
      retryEligibility(assistant, [user, assistant], "codex", "model-a", true)
        .allowed,
      false,
    );
  });
  it("guards imported Skill names with leading digits, underscores and namespaces", () => {
    for (const text of [
      "/2_checks inspect",
      "/_review inspect",
      "/user:review_notes inspect",
      "$2_checks inspect",
    ])
      assert.equal(
        retryEligibility(
          assistant,
          [{ ...user, text }, assistant],
          "codex",
          "model-a",
          false,
        ).allowed,
        false,
      );
  });
  it("ratings render mutually exclusive accessible local labels and rendering invokes no action", () => {
    let calls = 0;
    const html = renderToStaticMarkup(
      <ResponseActions
        rating="negative"
        busy={false}
        onRate={() => calls++}
        onRegenerate={() => calls++}
        retryReason="Confirm first"
      />,
    );
    assert.equal(calls, 0);
    assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1);
    assert.match(html, /saved only in MuxCode/);
    assert.ok(!html.includes("Visible answer."));
    assert.match(html, /Retry response/);
  });
  it("recognizes only a leading slash token, preserving underscores and qualified identities", () => {
    for (const [value, query] of [
      ["/", ""],
      ["/PL", "pl"],
      ["/review_notes", "review_notes"],
      ["/user:2_checks", "user:2_checks"],
    ] as const)
      assert.equal(slashQuery(value), query);
    for (const value of [
      "hello /plan",
      "/plan task",
      "/x; touch",
      "/使用",
      "/$()",
    ])
      assert.equal(slashQuery(value), null);
    const commands = [
      { name: "plan", description: "Structure a task" },
      { name: "usage", description: "Account allowance" },
    ] as ProviderCommand[];
    assert.deepEqual(
      filterCommands(commands, "allowance").map((c) => c.name),
      ["usage"],
    );
    assert.deepEqual(filterCommands(commands, "unknown"), []);
  });
});
