import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  blankRegistry,
  addProject,
  addConversation,
  updateConversation,
  rateResponse,
  validateRegistry,
  setDraft,
} from "./projects.js";
function fixture() {
  let reg = addProject(
    blankRegistry(),
    "C:\\synthetic-response",
    "Fixture",
  ).registry;
  const c = addConversation(reg, reg.projects[0]!.id);
  reg = c.registry;
  reg = updateConversation(reg, c.conversation.id, {
    messages: [
      {
        id: "user",
        role: "user",
        state: "sent",
        text: "Question",
        at: "2026-09-11T00:00:00Z",
      },
      {
        id: "answer",
        role: "assistant",
        state: "completed",
        text: "Visible answer",
        at: "2026-09-11T00:00:01Z",
        responseOrigin: {
          providerId: "codex",
          modelId: "model",
          userMessageId: "user",
          runId: "original-run",
          replaySafety: "unknown",
          hadAttachments: false,
        },
      },
    ],
  });
  return { reg, id: c.conversation.id };
}
describe("MUX06 local response ratings", () => {
  it("persists positive, negative and clearing across serialization without recency or draft changes", () => {
    let { reg, id } = fixture();
    reg = setDraft(reg, id, "preserved draft", 1);
    const original = structuredClone(reg);
    for (const rating of ["positive", "negative", null] as const) {
      reg = rateResponse(reg, id, "answer", rating);
      reg = validateRegistry(JSON.parse(JSON.stringify(reg)));
      assert.equal(
        reg.conversations[0]!.responseRatings?.answer,
        rating ?? undefined,
      );
      const { responseRatings, ...after } = reg.conversations[0]!;
      const { responseRatings: beforeRating, ...before } =
        original.conversations[0]!;
      assert.deepEqual(after, before);
      assert.deepEqual(reg.drafts, original.drafts);
    }
    assert.equal(
      reg.conversations[0]!.messages[1]!.responseOrigin?.runId,
      "original-run",
    );
  });
  it("serial transcript updates preserve separate rating metadata and reject non-response targets", () => {
    const { reg, id } = fixture();
    const rated = rateResponse(reg, id, "answer", "positive");
    const updated = updateConversation(rated, id, {
      messages: reg.conversations[0]!.messages,
    });
    assert.equal(updated.conversations[0]!.responseRatings?.answer, "positive");
    for (const target of ["user", "absent"])
      assert.throws(() => rateResponse(reg, id, target, "positive"));
    assert.throws(() => rateResponse(reg, "other", "answer", "positive"));
    assert.throws(() => rateResponse(reg, id, "answer", "invalid" as any));
  });
  it("loading strips arbitrary feedback content and hidden origin fields", () => {
    const { reg } = fixture(),
      raw = JSON.parse(JSON.stringify(reg));
    raw.conversations[0].responseRatings = {
      answer: "positive",
      user: "negative",
      unrelated: "positive",
      secret: "token",
    };
    raw.conversations[0].messages[1].responseOrigin.reasoning =
      "private reasoning";
    const loaded = validateRegistry(raw);
    assert.deepEqual(loaded.conversations[0]!.responseRatings, {
      answer: "positive",
    });
    assert.equal(
      (loaded.conversations[0]!.messages[1]!.responseOrigin as any).reasoning,
      undefined,
    );
  });
});
