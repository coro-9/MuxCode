import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secureIpc } from './providers/secure-ipc.js';
import { conversationAuthorityIpc } from './trusted-conversation-ipc.js';
import { TrustedConversationAuthority } from './trusted-conversation-authority.js';

// Exact production wrapper composition; only the native surface and the final
// settings persistence listener are replaced by in-memory synthetic controls.
async function exercise(replaceFrame: boolean) {
  const sender = { id: 42, mainFrame: {}, isDestroyed: () => false };
  const event = { sender, senderFrame: sender.mainFrame };
  const valid = (e: any) => e.sender === sender && e.senderFrame === sender.mainFrame;
  const handlers = new Map<string, Function>();
  const reg: any = { version: 1, projects: [], conversations: [], drafts: {} };
  const unexpected = async (): Promise<never> => { throw Error('No native interaction is permitted'); };
  const authority = new TrustedConversationAuthority(async () => reg,
    { choose: unexpected, chooseMany: unexpected, confirm: unexpected, flush: unexpected, resume() {} }, valid);
  const ipc = conversationAuthorityIpc(secureIpc({ handle: (name: string, fn: Function) => handlers.set(name, fn) } as any, valid), authority,
    { load: async () => reg, save: unexpected });
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const writes: string[] = [];
  ipc.handle('settings:set', async (e, label: string) => {
    // Mirrors the actual listener's presence-only senderFrame check.
    if (!e.senderFrame) throw Error('IPC_SENDER');
    writes.push(label);
    if (label === 'first') await hold;
    return label;
  });
  const first = handlers.get('settings:set')!(event, 'first');
  await new Promise<void>(resolve => setImmediate(resolve));
  const pending = handlers.get('settings:set')!(event, 'second').then(() => 'resolved', (error: Error) => error.message);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(writes, ['first']);
  if (replaceFrame) sender.mainFrame = {};
  release();
  await first;
  const outcome = await pending;
  authority.close();
  return { outcome, writes };
}

test('positive: current valid frame retains both queued writes through production composition', async () => {
  assert.deepEqual(await exercise(false), { outcome: 'resolved', writes: ['first', 'second'] });
});
test('negative: replacement frame fences deferred production settings queue before the second listener', async () => {
  assert.deepEqual(await exercise(true), { outcome: 'IPC_SENDER', writes: ['first'] });
});

test('queued project metadata reads reject replaced frames before loading any registry data', async () => {
  const sender = { id: 43, mainFrame: {}, isDestroyed: () => false };
  const event = { sender, senderFrame: sender.mainFrame };
  const valid = (e: any) => e.sender === sender && e.senderFrame === sender.mainFrame;
  const handlers = new Map<string, Function>();
  const reg: any = { version: 1, projects: [], conversations: [], drafts: {} };
  const unexpected = async (): Promise<never> => { throw Error('No native interaction is permitted'); };
  let loads = 0;
  const load = async () => { loads++; return reg; };
  const authority = new TrustedConversationAuthority(load,
    { choose: unexpected, chooseMany: unexpected, confirm: unexpected, flush: unexpected, resume() {} }, valid);
  const ipc = conversationAuthorityIpc(secureIpc({ handle: (name: string, fn: Function) => handlers.set(name, fn) } as any, valid), authority,
    { load, save: unexpected });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  ipc.handle('settings:set', async () => { await held; });
  ipc.handle('project:listRecent', unexpected);
  const first = handlers.get('settings:set')!(event);
  await new Promise<void>(resolve => setImmediate(resolve));
  const queued = handlers.get('project:listRecent')!(event).then(() => 'resolved', (error: Error) => error.message);
  await new Promise<void>(resolve => setImmediate(resolve));
  sender.mainFrame = {};
  release();
  await first;
  assert.equal(await queued, 'IPC_SENDER');
  assert.equal(loads, 0);
  const current = { sender, senderFrame: sender.mainFrame };
  assert.deepEqual(await handlers.get('project:listRecent')!(current), { projects: [], conversations: [], drafts: {}, draftRevisions: {} });
  assert.equal(loads, 1);
  authority.close();
});

test('project metadata is withheld if the MAIN frame changes during an asynchronous load', async () => {
  const sender = { id: 44, mainFrame: {}, isDestroyed: () => false };
  const event = { sender, senderFrame: sender.mainFrame };
  const valid = (e: any) => e.sender === sender && e.senderFrame === sender.mainFrame;
  const handlers = new Map<string, Function>();
  const unexpected = async (): Promise<never> => { throw Error('No native interaction is permitted'); };
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const load = async () => { await held; return { version: 1, projects: [], conversations: [], drafts: {} } as any; };
  const authority = new TrustedConversationAuthority(load,
    { choose: unexpected, chooseMany: unexpected, confirm: unexpected, flush: unexpected, resume() {} }, valid);
  const ipc = conversationAuthorityIpc(secureIpc({ handle: (name: string, fn: Function) => handlers.set(name, fn) } as any, valid), authority,
    { load, save: unexpected });
  ipc.handle('project:listRecent', unexpected);
  const pending = handlers.get('project:listRecent')!(event).then(() => 'resolved', (error: Error) => error.message);
  await new Promise<void>(resolve => setImmediate(resolve));
  sender.mainFrame = {};
  release();
  assert.equal(await pending, 'IPC_SENDER');
  authority.close();
});
