import assert from "node:assert/strict";
import { test } from "node:test";
import type { VerificationInput } from "../../muxboost/verification-contracts.js";
import { MuxBoostDeterministicVerifier, trackedRequirements } from "./verifier.js";

const request =
  "FREE10_SYNTHETIC_052902. Answer only; do not use tools, read files, or change files. " +
  "Fix this TypeScript function: function clamp(n: number, min: number, max: number) " +
  "{ return Math.max(max, Math.min(min, n)); }. Return the corrected one-line function " +
  "and the results for clamp(5,0,10), clamp(-2,0,10), clamp(12,0,10). Keep the answer under 100 words.";
const draft =
  "```ts\nfunction clamp(n: number, min: number, max: number): number " +
  "{ return Math.max(min, Math.min(max, n)); }\n```\nResults: 5, 0, 10.";
const verifier = new MuxBoostDeterministicVerifier({
  readText: async () => { throw new Error("This answer-only fixture must not read files"); },
});
const input = (patch: Partial<VerificationInput> = {}): VerificationInput => ({
  userRequest: request,
  highDraft: draft,
  sourceRefs: [],
  toolEvents: [],
  explicitRequirements: [],
  projectId: "synthetic-project",
  conversationId: "synthetic-conversation",
  ...patch,
});

test("numbered task identifiers do not invent exact-error requirements", () => {
  for (const identifier of ["FREE10_SYNTHETIC_052902", "TASK-123", "BUILD_20261101", "DOCUMENT_002"]) {
    assert.deepEqual(trackedRequirements(`${identifier}. Explain a small function.`), [], identifier);
  }
});

test("a correct answer-only clamp response does not require a revision for its task label", async () => {
  const result = await verifier.verify(input());
  assert.equal(result.status, "PASS", JSON.stringify(result.issues));
  assert.deepEqual(result.issues, []);
});

test("recognizable error codes still require exact preservation", async () => {
  const codes = ["EACCES", "ENOENT", "ERR_42", "BUILD_FAILED", "ACCESS_DENIED", "PIPELINE_ERROR_42", "0x80070005"];
  const userRequest = `Explain ${codes.join(", ")}.`;
  assert.deepEqual(trackedRequirements(userRequest).map(r => r.alternatives?.[0]), codes);
  const omitted = await verifier.verify(input({ userRequest, highDraft: "The operation failed." }));
  assert.equal(omitted.issues.filter(i => i.code === "MISSING_EXACT_ERROR").length, codes.length);
  const preserved = await verifier.verify(input({ userRequest, highDraft: codes.join("; ") }));
  assert.equal(preserved.status, "PASS");
});

test("Host-supplied numeric exact-error requirements remain authoritative", async () => {
  const explicitRequirements: VerificationInput["explicitRequirements"] = [{
    id: "host-error", description: "Preserve the observed error", check: "exact-error", alternatives: ["HTTP_404"],
  }];
  const omitted = await verifier.verify(input({ userRequest: "Explain the result.", explicitRequirements }));
  assert.ok(omitted.issues.some(i => i.code === "MISSING_EXACT_ERROR"));
  const preserved = await verifier.verify(input({ userRequest: "Explain the result.", highDraft: "HTTP_404", explicitRequirements }));
  assert.equal(preserved.status, "PASS");
});

test("explicitly requested task labels still must appear in the answer", async () => {
  const userRequest = 'Return exactly "FREE10_SYNTHETIC_052902"';
  const omitted = await verifier.verify(input({ userRequest, highDraft: "A short answer." }));
  assert.ok(omitted.issues.some(i => i.code === "MISSING_EXPLICIT_REQUIREMENT"));
  const preserved = await verifier.verify(input({ userRequest, highDraft: "FREE10_SYNTHETIC_052902" }));
  assert.equal(preserved.status, "PASS");
});

test("observed tool errors keep exact text checks independent of the inference heuristic", async () => {
  const userRequest = "Explain the exact error from the synthetic command.";
  const toolEvents: VerificationInput["toolEvents"] = [{
    id: "synthetic-tool", operation: "run_command", status: "FAILED", error: "HTTP_404",
  }];
  const omitted = await verifier.verify(input({ userRequest, toolEvents, highDraft: "run_command failed." }));
  assert.ok(omitted.issues.some(i => i.code === "MISSING_EXACT_ERROR"));
  const preserved = await verifier.verify(input({ userRequest, toolEvents, highDraft: "run_command failed: HTTP_404." }));
  assert.equal(preserved.status, "PASS");
});
