import { it } from "node:test";
import assert from "node:assert/strict";
import { secureIpc } from "./secure-ipc.js";
it("settings/registry writes and reads share a close acknowledgement barrier; rejected sender executes nothing", async () => {
  const handlers = new Map<string, Function>(),
    ipc = secureIpc(
      { handle: (n: string, f: Function) => handlers.set(n, f) } as any,
      (e) => !!e.senderFrame,
    );
  const events: string[] = [],
    event = { senderFrame: {} };
  let release!: () => void;
  const held = new Promise<void>((r) => {
    release = r;
  });
  ipc.handle("settings:set", async () => {
    events.push("write-start");
    await held;
    events.push("write-end");
  });
  ipc.handle("project:listRecent", async () => {
    events.push("snapshot");
  });
  ipc.handle("persistence:flushed", () => {
    events.push("ack");
  });
  const work = [
    handlers.get("settings:set")!(event),
    handlers.get("project:listRecent")!(event),
    handlers.get("persistence:flushed")!(event),
  ];
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(events, ["write-start"]);
  release();
  await Promise.all(work);
  assert.deepEqual(events, ["write-start", "write-end", "snapshot", "ack"]);
  await assert.rejects(handlers.get("settings:set")!({}), /IPC_SENDER/);
  assert.equal(events.length, 4);
});
it("startup gate defers provider work but shell reads stay immediately available", async () => {
  const handlers = new Map<string, Function>();
  let release!: () => void;
  const ready = new Promise<void>((r) => {
    release = r;
  });
  const ipc = secureIpc(
    { handle: (n: string, f: Function) => handlers.set(n, f) } as any,
    () => true,
    (n) => (n.startsWith("provider:") ? ready : undefined),
  );
  let started = false;
  ipc.handle("provider:models", () => {
    started = true;
  });
  ipc.handle("settings:get", () => 42);
  const pending = handlers.get("provider:models")!({});
  assert.equal(await handlers.get("settings:get")!({}), 42);
  assert.equal(started, false);
  release();
  await pending;
  assert.equal(started, true);
});
it("a deferred provider request released during shutdown cannot begin execution", async () => {
  const handlers = new Map<string, Function>();
  let release!: () => void,
    closing = false,
    started = false;
  const ready = new Promise<void>((r) => {
    release = r;
  });
  const ipc = secureIpc(
    { handle: (n: string, f: Function) => handlers.set(n, f) } as any,
    () => true,
    async () => {
      await ready;
      if (closing) throw Error("closing");
    },
  );
  ipc.handle("provider:models", () => {
    started = true;
  });
  const pending = handlers.get("provider:models")!({});
  closing = true;
  release();
  await assert.rejects(pending, /closing/);
  assert.equal(started, false);
});


// The same sender/frame equality predicate as MAIN index.ts, with synthetic
// identities only. No Electron instance, profile, clipboard or provider is used.
function fixture(before?: (channel: string) => Promise<void>) {
  const handlers = new Map<string, Function>();
  const mainWindow = { isDestroyed: () => false, webContents: { mainFrame: {} } };
  const event = { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame };
  const valid = (value: any) => !mainWindow.isDestroyed() && value.sender === mainWindow.webContents && value.senderFrame === mainWindow.webContents.mainFrame;
  const ipc = secureIpc({ handle: (name: string, handler: Function) => handlers.set(name, handler) } as any, valid, before);
  return { ipc, event, handlers, mainWindow };
}

it('a still-valid queued settings write executes after the preceding save', async () => {
  const f = fixture();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  f.ipc.handle('settings:set', async (_event, label: string) => {
    calls.push(label);
    if (label === 'first') await hold;
  });
  const first = f.handlers.get('settings:set')!(f.event, 'first');
  await new Promise<void>(resolve => setImmediate(resolve));
  const second = f.handlers.get('settings:set')!(f.event, 'second');
  assert.deepEqual(calls, ['first']);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(calls, ['first', 'second']);
});

it('a replaced MAIN frame cannot execute a previously queued settings write', async () => {
  const f = fixture();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  f.ipc.handle('settings:set', async () => { writes++; if (writes === 1) await hold; });
  const first = f.handlers.get('settings:set')!(f.event);
  await new Promise<void>(resolve => setImmediate(resolve));
  const queued = f.handlers.get('settings:set')!(f.event).then(() => 'resolved', (error: Error) => error.message);
  f.mainWindow.webContents.mainFrame = {};
  release();
  await first;
  assert.equal(await queued, 'IPC_SENDER');
  assert.equal(writes, 1);
});

it('a replaced MAIN frame cannot dispatch provider work after startup gating', async () => {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const f = fixture(async channel => { if (channel.startsWith('provider:')) await ready; });
  let dispatches = 0;
  f.ipc.handle('provider:models', () => { dispatches++; return 'synthetic-result'; });
  const pending = f.handlers.get('provider:models')!(f.event).then(() => 'resolved', (error: Error) => error.message);
  await new Promise<void>(resolve => setImmediate(resolve));
  f.mainWindow.webContents.mainFrame = {};
  release();
  assert.equal(await pending, 'IPC_SENDER');
  assert.equal(dispatches, 0);
});

it('invalid queued senders never enter the before hook and cannot poison later valid work', async () => {
  const gateCalls: string[] = [];
  const f = fixture(async channel => { gateCalls.push(channel); });
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  f.ipc.handle('settings:set', async () => { writes++; if (writes === 1) await hold; });
  const first = f.handlers.get('settings:set')!(f.event);
  await new Promise<void>(resolve => setImmediate(resolve));
  const stale = f.handlers.get('settings:set')!(f.event).then(() => 'resolved', (error: Error) => error.message);
  f.mainWindow.webContents.mainFrame = {};
  const fresh = { sender: f.mainWindow.webContents, senderFrame: f.mainWindow.webContents.mainFrame };
  const next = f.handlers.get('settings:set')!(fresh);
  release();
  await first;
  assert.equal(await stale, 'IPC_SENDER');
  await next;
  assert.equal(writes, 2);
  assert.deepEqual(gateCalls, ['settings:set', 'settings:set']);
});
