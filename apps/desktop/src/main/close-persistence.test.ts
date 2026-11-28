import { it } from "node:test";
import assert from "node:assert/strict";
import { ClosePersistence } from "./close-persistence.js";
it("close waits for matching persistence acknowledgement and coalesces repeated quit", async () => {
  let token = "";
  const p = new ClosePersistence((t) => {
    token = t;
  });
  const one = p.flush(),
    two = p.flush();
  assert.equal(one, two);
  p.resolve("stale", true);
  p.resolve(token, true);
  await one;
});
it("failed/timed-out flush never authorizes quit", async () => {
  const p = new ClosePersistence(() => {}, 5);
  await assert.rejects(p.flush(), /PERSISTENCE/);
});
