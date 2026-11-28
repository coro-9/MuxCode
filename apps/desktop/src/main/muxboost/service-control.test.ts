import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MuxBoostService } from "./service.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function set(service: MuxBoostService, key: string, value: unknown): void {
  Object.defineProperty(service, key, { configurable: true, writable: true, value });
}

function fixture(master: boolean, controlTail: Promise<unknown> = Promise.resolve()) {
  let admission = master;
  let unloads = 0;
  let starts = 0;
  const service = Object.create(MuxBoostService.prototype) as MuxBoostService;
  const runtime = {
    model: null as string | null,
    setAdmissionEnabled: (enabled: boolean) => { admission = enabled; },
    unload: async () => { unloads++; },
  };
  set(service, "root", "");
  set(service, "preferences", {
    master,
    assist: { enabled: false, mode: "balanced" },
    eco: { enabled: true, gpu: false, adaptiveSavings: false },
    high: { enabled: true, gpu: false },
    localChat: { high: { gpu: false }, ecoReviewer: { enabled: false, gpu: false, gate: "always" } },
  });
  set(service, "runtime", runtime);
  set(service, "runtimeDesiredModel", "high");
  set(service, "downloads", {
    states: {
      eco: { runtime: "Stopped" },
      high: { runtime: master ? "Running" : "Stopped" },
    },
  });
  set(service, "artifacts", { status: async () => true });
  set(service, "memory", { items: async () => [] });
  set(service, "actions", { approvals: () => [], policiesSnapshot: () => [] });
  set(service, "controlTail", controlTail);
  set(service, "runtimeOffRequested", false);
  set(service, "runtimeMasterRequestGeneration", 0);
  set(service, "runtimeControlState", master ? "READY" : "OFF");
  set(service, "runtimeControlError", undefined);
  set(service, "runtimeStartFlight", undefined);
  set(service, "localGeneration", 4);
  set(service, "pendingAssist", undefined);
  set(service, "workerActive", undefined);
  set(service, "active", undefined);
  set(service, "closed", false);
  set(service, "computePurpose", undefined);
  set(service, "emit", () => undefined);
  Object.defineProperty(service, "entitlement", { configurable: true, get: () => ({ entitled: true, expiresAt: null }) });
  set(service, "init", async () => undefined);
  set(service, "stop", async () => { await runtime.unload(); });
  set(service, "ensureRuntimeStarted", async () => {
    starts++;
    if (admission) set(service, "runtimeControlState", "READY");
  });
  return {
    service,
    runtime,
    admission: () => admission,
    unloads: () => unloads,
    starts: () => starts,
  };
}

test('external Eco live admission checks access, master, Eco, shutdown and immediate OFF intent', () => {
  const {service}=fixture(true);
  assert.equal(service.ecoToolsEnabled(),true);
  for(const key of ['closed','runtimeOffRequested']){
    set(service,key,true);assert.equal(service.ecoToolsEnabled(),false);set(service,key,false);
  }
  service.preferences.eco.enabled=false;assert.equal(service.ecoToolsEnabled(),false);
  service.preferences.eco.enabled=true;service.preferences.master=false;assert.equal(service.ecoToolsEnabled(),false);
  service.preferences.master=true;
  Object.defineProperty(service,'entitlement',{get:()=>({entitled:false}),configurable:true});
  assert.equal(service.ecoToolsEnabled(),false);
});
test("master OFF fences runtime admission synchronously while settings are queued", async () => {
  const controller = new AbortController();
  const subject = fixture(true, new Promise<void>(() => undefined));
  set(subject.service, "active", { id: "high", purpose: "assist", controller, promise: Promise.resolve() });

  const queued = subject.service.configure({ master: false });

  assert.equal(subject.admission(), false);
  assert.equal(controller.signal.aborted, true);
  assert.equal((subject.service as unknown as { localGeneration: number }).localGeneration, 5);
  assert.equal((subject.service as unknown as { runtimeControlState: string }).runtimeControlState, "STOPPING");
  assert.equal(subject.unloads(), 1);
  // The later persistence operation intentionally remains behind controlTail.
  void queued;
});

test("snapshot reports OFF while master remains ON and idle unload removed the worker", async () => {
  const subject = fixture(true);
  set(subject.service, "runtimeControlState", "READY");
  subject.runtime.model = null;
  (subject.service as unknown as { downloads: { states: { high: { runtime: string } } } }).downloads.states.high.runtime = "Stopped";

  const idle = await subject.service.snapshot();
  assert.ok(idle.runtimeControl);
  assert.equal(idle.preferences.master, true);
  assert.equal(idle.runtimeControl.desired, "ON");
  assert.equal(idle.runtimeControl.state, "OFF");

  subject.runtime.model = "high";
  (subject.service as unknown as { downloads: { states: { high: { runtime: string } } } }).downloads.states.high.runtime = "Running";
  const ready = await subject.service.snapshot();
  assert.ok(ready.runtimeControl);
  assert.equal(ready.runtimeControl.desired, "ON");
  assert.equal(ready.runtimeControl.state, "READY");
});

test("malformed OFF patch is rejected before it closes admission", async () => {
  const subject = fixture(true);
  const controller = new AbortController();
  set(subject.service, "active", { id: "high", purpose: "assist", controller, promise: Promise.resolve() });

  await assert.rejects(subject.service.configure({ master: false, badKey: true }), /UNKNOWN_ARGUMENT/);
  assert.equal(subject.admission(), true);
  assert.equal(controller.signal.aborted, false);
  assert.equal(subject.unloads(), 0);
  assert.equal((subject.service as unknown as { preferences: { master: boolean } }).preferences.master, true);
});

test("rapid OFF then ON leaves the latest master intent admitted", async () => {
  const unloadGate = deferred<void>();
  const root = await mkdtemp(join(tmpdir(), "muxboost-control-"));
  const subject = fixture(true);
  set(subject.service, "root", root);
  subject.runtime.unload = async () => unloadGate.promise;
  try {
    const off = subject.service.configure({ master: false });
    const on = subject.service.configure({ master: true });
    assert.equal(subject.admission(), false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(subject.admission(), false, "ON must wait for the OFF unload to finish");
    unloadGate.resolve();
    await Promise.all([off, on]);
    assert.equal(subject.admission(), true);
    assert.equal((subject.service as unknown as { preferences: { master: boolean } }).preferences.master, true);
    assert.equal(subject.starts(), 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("queued earlier ON cannot reopen admission after a later OFF request", async () => {
  const gate = deferred<void>();
  const root = await mkdtemp(join(tmpdir(), "muxboost-control-"));
  const subject = fixture(false, gate.promise);
  set(subject.service, "root", root);
  try {
    const on = subject.service.configure({ master: true });
    const off = subject.service.configure({ master: false });
    assert.equal(subject.admission(), false);
    gate.resolve();
    await Promise.all([on, off]);
    assert.equal(subject.admission(), false);
    assert.equal((subject.service as unknown as { preferences: { master: boolean } }).preferences.master, false);
    assert.equal(subject.starts(), 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("OFF arriving while ON awaits shutdown completion cannot be overwritten", async () => {
  const unloadGate = deferred<void>();
  const root = await mkdtemp(join(tmpdir(), "muxboost-control-"));
  const subject = fixture(true);
  set(subject.service, "root", root);
  let unloadCalls = 0;
  subject.runtime.unload = async () => {
    unloadCalls++;
    if (unloadCalls === 1) await unloadGate.promise;
  };
  try {
    const firstOff = subject.service.configure({ master: false });
    const on = subject.service.configure({ master: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const lastOff = subject.service.configure({ master: false });
    assert.equal(subject.admission(), false);
    unloadGate.resolve();
    await Promise.all([firstOff, on, lastOff]);
    assert.equal(subject.admission(), false);
    assert.equal((subject.service as unknown as { preferences: { master: boolean } }).preferences.master, false);
    assert.equal(subject.starts(), 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("service stop failure remains ERROR instead of reporting OFF", async () => {
  const subject = fixture(true);
  subject.runtime.unload = async () => { throw new Error("LOCAL_RUNTIME_SHUTDOWN_TIMEOUT"); };
  set(subject.service, "stop", MuxBoostService.prototype.stop);

  await assert.rejects(subject.service.stop(), /LOCAL_RUNTIME_SHUTDOWN_TIMEOUT/);
  assert.equal((subject.service as unknown as { runtimeControlState: string }).runtimeControlState, "ERROR");
  assert.match((subject.service as unknown as { runtimeControlError: string }).runtimeControlError, /may still be running; retry Stop/);
});
