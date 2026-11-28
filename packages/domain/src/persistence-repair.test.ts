import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  validateRegistry,
  updateConversation,
  setDraft,
  addConversation,
  type ProjectRegistry,
} from "./projects.js";
import { visibleConversations, orderedProjects } from "./registry-views.js";
function seed(): ProjectRegistry {
  return validateRegistry({
    version: 1,
    projects: ["p", "q"].map((id) => ({
      id,
      label: id,
      windowsPath: "C:/" + id,
      createdAt: "2026-01-01",
      lastOpenedAt: "2026-01-01",
    })),
    conversations: ["a", "b", "c"].map((id, i) => ({
      id,
      title: id,
      projectId: "p",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-0" + (i + 1),
      messages: [],
    })),
    drafts: { a: "saved" },
  });
}
const order = (r: ProjectRegistry) =>
  visibleConversations(r, "p").map((c) => c.id);
const restart = (r: ProjectRegistry) =>
  validateRegistry(JSON.parse(JSON.stringify(r)));
describe("beta.4 stable conversation recency", () => {
  it("ORDER-01 same saved data restores same order repeatedly", () => {
    const r = seed();
    for (let i = 0; i < 12; i++)
      assert.deepEqual(order(restart(r)), ["c", "b", "a"]);
  });
  it("ORDER-02 every hydration completion permutation preserves order", () => {
    for (const ids of [
      ["a", "b", "c"],
      ["c", "a", "b"],
      ["b", "c", "a"],
      ["c", "b", "a"],
    ]) {
      let r = seed();
      for (const id of ids)
        r = updateConversation(r, id, {
          hostSessionId: "native-" + id,
          provider: { generation: 2 },
        });
      assert.deepEqual(order(restart(r)), ["c", "b", "a"]);
    }
  });
  it("ORDER-03 metadata, read cursor, quota/catalog/Skills refresh cannot advance activity", () => {
    let r = seed();
    for (const id of ["a", "b", "c"])
      r = updateConversation(r, id, {
        lastReadAt: "2026-09-11",
        attachments: [],
      });
    assert.deepEqual(order(r), ["c", "b", "a"]);
  });
  it("ORDER-04 same-provider model switch preserves recency", () => {
    assert.deepEqual(
      order(updateConversation(seed(), "a", { provider: { modelId: "B" } })),
      ["c", "b", "a"],
    );
  });
  it("ORDER-05 cross-provider new chat has exactly one expected new position", () => {
    const { registry, conversation } = addConversation(seed(), "p");
    assert.deepEqual(order(registry), [conversation.id, "c", "b", "a"]);
  });
  it("ORDER-06 one new user turn advances only its conversation", () => {
    const r = seed(),
      next = updateConversation(r, "a", {
        messages: [
          {
            role: "user",
            text: "Synthetic turn",
            state: "sent",
            at: "2026-09-11T00:00:00.000Z",
          },
        ],
      });
    assert.deepEqual(order(next), ["a", "c", "b"]);
    assert.equal(
      next.conversations[1]!.lastActivityAt,
      r.conversations[1]!.lastActivityAt,
    );
    assert.equal(
      updateConversation(next, "a", {
        messages: [
          ...next.conversations[0]!.messages,
          {
            role: "assistant",
            text: "Done",
            state: "completed",
            at: "2026-09-12",
          },
        ],
      }).conversations[0]!.lastActivityAt,
      "2026-09-11T00:00:00.000Z",
    );
  });
  it("ORDER-07 equal timestamps use stable IDs, including incomplete legacy timestamps", () => {
    const r = seed();
    const next = validateRegistry({
      ...r,
      conversations: [...r.conversations]
        .reverse()
        .map((c) => ({
          ...c,
          createdAt: undefined,
          updatedAt: undefined,
          lastActivityAt: undefined,
        })),
    });
    assert.deepEqual(order(next), ["a", "b", "c"]);
    assert.deepEqual(order(restart(next)), ["a", "b", "c"]);
  });
  it("ORDER-08 repeated restart serialization is byte stable", () => {
    let r = seed();
    const text = JSON.stringify(r);
    for (let i = 0; i < 20; i++) {
      r = restart(r);
      assert.equal(JSON.stringify(r), text);
    }
  });
  it("ORDER-09 project restore uses timestamp and ID tie-break", () => {
    const r = seed();
    assert.deepEqual(
      orderedProjects(
        restart({ ...r, projects: [...r.projects].reverse() }),
      ).map((p) => p.id),
      ["p", "q"],
    );
  });
  it("ORDER-10 duplicate registry rows cannot create duplicate sidebar rows", () => {
    const r = seed();
    assert.equal(
      validateRegistry({
        ...r,
        conversations: [...r.conversations, ...r.conversations],
      }).conversations.length,
      3,
    );
  });
});
describe("beta.4 canonical draft revisions", () => {
  it("DRAFT-01 typed text survives restart", () =>
    assert.equal(restart(setDraft(seed(), "a", "Typed", 1)).drafts.a, "Typed"));
  it("DRAFT-02 clear survives restart as explicit empty", () => {
    const r = restart(setDraft(seed(), "a", "", 1));
    assert.equal(r.drafts.a, "");
    assert(Object.hasOwn(r.drafts, "a"));
  });
  it("DRAFT-03 clear and immediate serialization preserves empty", () =>
    assert.equal(
      restart(setDraft(setDraft(seed(), "a", "Typed", 1), "a", "", 2)).drafts.a,
      "",
    ));
  it("DRAFT-04 old debounce after clear cannot resurrect", () =>
    assert.equal(
      setDraft(setDraft(seed(), "a", "", 2), "a", "Old", 1).drafts.a,
      "",
    ));
  it("DRAFT-05 out of order writes keep highest revision", () => {
    let r = seed();
    for (const rev of [4, 2, 1, 3, 4])
      r = setDraft(r, "a", "revision " + rev, rev);
    assert.equal(r.drafts.a, "revision 4");
  });
  it("DRAFT-06 model metadata preserves draft", () =>
    assert.equal(
      updateConversation(seed(), "a", { provider: { modelId: "B" } }).drafts.a,
      "saved",
    ));
  it("DRAFT-07 cross-provider new conversation cannot inherit draft", () => {
    const { registry, conversation } = addConversation(seed(), "p");
    assert.equal(registry.drafts[conversation.id], undefined);
    assert.equal(registry.drafts.a, "saved");
  });
  it("DRAFT-08 send clear is durable", () =>
    assert.equal(restart(setDraft(seed(), "a", "", 1)).drafts.a, ""));
  it("DRAFT-09 independent conversation revisions cannot cross-write", () => {
    const r = setDraft(setDraft(seed(), "a", "A", 7), "b", "B", 1);
    assert.deepEqual([r.drafts.a, r.drafts.b], ["A", "B"]);
  });
  it("DRAFT-10 empty differs from absent", () => {
    const r = restart(setDraft(seed(), "a", "", 1));
    assert(Object.hasOwn(r.drafts, "a"));
    assert(!Object.hasOwn(r.drafts, "c"));
  });
  it("DRAFT-11 legacy nonempty value cannot overwrite a saved clear revision", () => {
    const r = restart(setDraft(seed(), "a", "", 3));
    assert.equal(setDraft(r, "a", "legacy value", 1).drafts.a, "");
    assert.equal(r.draftRevisions?.a, 3);
  });
});
