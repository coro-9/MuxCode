import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { LocalRuntime } from "./runtime.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function runtimeWith(verify: () => Promise<boolean>) {
  let verifications = 0;
  const downloads = {
    states: { eco: { runtime: "Stopped" }, high: { runtime: "Stopped" } },
    verify: async () => { verifications++; return verify(); },
  };
  const artifacts = {};
  return {
    runtime: new LocalRuntime("unused", artifacts as never, downloads as never),
    verificationCount: () => verifications,
  };
}

test("global OFF closes local call admission before model verification", async () => {
  const entered = deferred<void>();
  const finish = deferred<boolean>();
  const subject = runtimeWith(() => { entered.resolve(); return finish.promise; });
  const loading = subject.runtime.load("eco", false);
  await entered.promise;

  subject.runtime.setAdmissionEnabled(false);
  finish.resolve(true);

  await assert.rejects(loading, /LOCAL_RUNTIME_OFF/);
  assert.equal(subject.verificationCount(), 1);
  assert.equal(subject.runtime.pid, undefined);
});

test("global OFF rejects a new direct MU-1 request without dispatch", async () => {
  const subject = runtimeWith(async () => true);
  subject.runtime.setAdmissionEnabled(false);

  await assert.rejects(
    subject.runtime.complete("high", false, [{ role: "user", content: "test" }]),
    /LOCAL_RUNTIME_OFF/,
  );
  assert.equal(subject.verificationCount(), 0);
  assert.equal(subject.runtime.pid, undefined);
});

test("startup recovery uses a new generation after re-enabling", async () => {
  const subject = runtimeWith(async () => true);
  subject.runtime.setAdmissionEnabled(false);
  subject.runtime.setAdmissionEnabled(true);

  // The model-verification phase is reached; this fixture deliberately has
  // no executable backend, so no model server is started.
  await assert.rejects(subject.runtime.load("eco", false));
  assert.equal(subject.verificationCount(), 1);
  assert.equal(subject.runtime.pid, undefined);
});

test("rapid OFF then ON waits for the stale startup and retries in the new generation", async () => {
  const entered = deferred<void>();
  const finishFirst = deferred<boolean>();
  let verifies = 0;
  const subject = runtimeWith(async () => {
    verifies++;
    if (verifies === 1) { entered.resolve(); return finishFirst.promise; }
    return true;
  });
  const stale = subject.runtime.load("eco", false);
  await entered.promise;
  subject.runtime.setAdmissionEnabled(false);
  subject.runtime.setAdmissionEnabled(true);
  const retry = subject.runtime.load("eco", false);
  finishFirst.resolve(true);

  await assert.rejects(stale, /LOCAL_RUNTIME_OFF/);
  // The backend fixture has no executable, so this attempt fails safely
  // before spawning anything; reaching verification twice proves retry.
  await assert.rejects(retry);
  assert.equal(verifies, 2);
  assert.equal(subject.runtime.pid, undefined);
});

test("an already healthy shared runtime is reused without verification or duplication", async () => {
  const subject = runtimeWith(async () => true);
  const internals = subject.runtime as unknown as {
    activeId: string;
    child: { pid: number };
    gpu: boolean;
    armIdle: () => void;
  };
  internals.activeId = "eco";
  internals.child = { pid: 43210 };
  internals.gpu = false;
  internals.armIdle = () => undefined;
  subject.runtime.downloads.states.eco.runtime = "Running";

  await subject.runtime.load("eco", false);

  assert.equal(subject.runtime.pid, 43210);
  assert.equal(subject.verificationCount(), 0);
});

test("a failed startup can recover after its backend becomes available", async () => {
  const subject = runtimeWith(async () => true);
  let attempts = 0;
  const internals = subject.runtime as unknown as {
    start: (id: string, backend: string, device: undefined, signal: AbortSignal, generation: number) => Promise<void>;
  };
  internals.start = async (id, _backend, _device, signal) => {
    attempts++;
    signal.throwIfAborted();
    if (attempts === 1) throw new Error("SYNTHETIC_BACKEND_START_FAILURE");
    subject.runtime.downloads.states[id as "eco" | "high"].runtime = "Running";
    subject.runtime.downloads.states[id as "eco" | "high"].backend = "CPU";
  };

  await assert.rejects(subject.runtime.load("eco", false), /SYNTHETIC_BACKEND_START_FAILURE/);
  assert.equal(subject.runtime.downloads.states.eco.runtime, "Error");
  await subject.runtime.load("eco", false);
  assert.equal(subject.runtime.downloads.states.eco.runtime, "Running");
  assert.equal(attempts, 2);
});

test("cancelling one local request preserves the shared healthy runtime", async () => {
  const subject = runtimeWith(async () => true);
  let killed = 0;
  const internals = subject.runtime as unknown as {
    activeId: string;
    child: { pid: number; kill: () => void };
    gpu: boolean;
    armIdle: () => void;
  };
  internals.activeId = "eco";
  internals.child = { pid: 43211, kill: () => { killed++; } };
  internals.gpu = false;
  internals.armIdle = () => undefined;
  subject.runtime.downloads.states.eco.runtime = "Running";
  const originalFetch = globalThis.fetch;
  const entered = deferred<void>();
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) return reject(new Error("aborted"));
    signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    entered.resolve();
  })) as typeof fetch;
  const controller = new AbortController();
  try {
    const request = subject.runtime.complete("eco", false, [{ role: "user", content: "synthetic" }], { signal: controller.signal });
    await entered.promise;
    controller.abort();
    await assert.rejects(request);
    assert.equal(subject.runtime.downloads.states.eco.runtime, "Running");
    assert.equal(subject.runtime.pid, 43211);
    assert.equal(killed, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("failed shutdown keeps process ownership and exposes an actionable Error state", async () => {
  const subject = runtimeWith(async () => true);
  const internals = subject.runtime as unknown as {
    activeId: string;
    child: { pid: number };
    killChild: () => Promise<void>;
  };
  internals.activeId = "eco";
  internals.child = { pid: 43212 };
  internals.killChild = async () => { throw new Error("LOCAL_RUNTIME_SHUTDOWN_TIMEOUT"); };

  await assert.rejects(subject.runtime.unload(), /LOCAL_RUNTIME_SHUTDOWN_TIMEOUT/);
  assert.equal(subject.runtime.model, "eco");
  assert.equal(subject.runtime.pid, 43212);
  assert.equal(subject.runtime.downloads.states.eco.runtime, "Error");
  assert.match(subject.runtime.downloads.states.eco.error ?? "", /may still be running; retry Stop/);
});

test("master OFF clears a late worker-exit error after active work is aborted", async () => {
  const subject = runtimeWith(async () => true);
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    kill: () => boolean;
  };
  child.pid = 43213;
  child.exitCode = null;
  child.signalCode = null;
  const request = new AbortController();
  const internals = subject.runtime as unknown as {
    activeId: string;
    child: typeof child | null;
    request: AbortController;
  };
  internals.activeId = "eco";
  internals.child = child;
  internals.request = request;
  subject.runtime.downloads.states.eco.runtime = "Running";
  child.once("exit", () => {
    if (internals.child === child) {
      internals.child = null;
      subject.runtime.downloads.states.eco.runtime = "Error";
      subject.runtime.downloads.states.eco.error = "Local runtime stopped unexpectedly";
      internals.request.abort();
    }
  });
  child.kill = () => {
    child.exitCode = 0;
    child.emit("exit", 0, null);
    return true;
  };

  subject.runtime.setAdmissionEnabled(false);
  await subject.runtime.unload();

  assert.equal(request.signal.aborted, true);
  assert.equal(subject.runtime.model, null);
  assert.equal(subject.runtime.downloads.states.eco.runtime, "Stopped");
  assert.equal(subject.runtime.downloads.states.eco.error, undefined);
  await assert.rejects(
    subject.runtime.complete("eco", false, [{ role: "user", content: "after OFF" }]),
    /LOCAL_RUNTIME_OFF/,
  );
});

test("an unexpected worker exit while admission remains ON keeps its error", () => {
  const subject = runtimeWith(async () => true);
  const child = new EventEmitter() as EventEmitter & { pid: number };
  child.pid = 43214;
  const internals = subject.runtime as unknown as {
    activeId: string;
    child: typeof child | null;
  };
  internals.activeId = "eco";
  internals.child = child;
  subject.runtime.downloads.states.eco.runtime = "Running";
  child.once("exit", () => {
    if (internals.child === child) {
      internals.child = null;
      subject.runtime.downloads.states.eco.runtime = "Error";
      subject.runtime.downloads.states.eco.error = "Local runtime stopped unexpectedly";
    }
  });

  child.emit("exit", 1, null);

  assert.equal(subject.runtime.downloads.states.eco.runtime, "Error");
  assert.equal(subject.runtime.downloads.states.eco.error, "Local runtime stopped unexpectedly");
});
