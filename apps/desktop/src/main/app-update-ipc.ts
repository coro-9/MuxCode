import { randomUUID } from 'node:crypto';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { AppUpdateController } from './app-updates.js';
import { createPublisherInstalledUpdateController } from './installed-update-runtime.js';
import type { AutomaticUpdateDriver } from './update-auto.js';

/** Production UI observes the one MAIN-owned launch pass. Opening, navigation,
 * status and renderer input cannot create a controller or start discovery. */
export function registerAutomaticUpdateIpc(ipc: Pick<IpcMain, 'handle'>, validSender: (event: IpcMainInvokeEvent) => boolean,
  driver: Pick<AutomaticUpdateDriver, 'presentation' | 'subscribe'>): void {
  let active: { id: string; event: IpcMainInvokeEvent; dispose(): void } | undefined;
  const close = () => { const old = active; active = undefined; old?.dispose(); };
  const current = (s: NonNullable<typeof active>) => active === s && validSender(s.event) &&
    !s.event.sender.isDestroyed() && s.event.senderFrame === s.event.sender.mainFrame;
  const get = (e: IpcMainInvokeEvent, lease: unknown) => {
    if (!active || typeof lease !== 'string' || lease !== active.id || e.sender !== active.event.sender ||
        e.senderFrame !== active.event.senderFrame || !current(active)) throw Error('UPDATE_SESSION');
    return active;
  };
  ipc.handle('app-update:open', (event, ...args: unknown[]) => {
    if (args.length || !validSender(event) || event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame) throw Error('UPDATE_REQUEST');
    close(); let sequence = 0;
    const invalidate = () => close();
    let unsubscribe = () => {};
    const session = { id: randomUUID(), event, dispose: () => {
      unsubscribe(); event.sender.removeListener('did-start-navigation', invalidate); event.sender.removeListener('destroyed', invalidate);
    } };
    active = session;
    event.sender.on('did-start-navigation', invalidate); event.sender.on('destroyed', invalidate);
    unsubscribe = driver.subscribe(state => { if (current(session)) {
      try { event.sender.mainFrame.send('app-update:changed', { lease: session.id, sequence: ++sequence, state }); } catch { close(); }
    } });
    return { lease: session.id, sequence, state: driver.presentation() };
  });
  ipc.handle('app-update:status', (event, lease, ...extra) => {
    if (extra.length) throw Error('UPDATE_REQUEST'); get(event, lease); return driver.presentation();
  });
  ipc.handle('app-update:action', (event, lease) => { get(event, lease); throw Error('UPDATE_AUTOMATIC_ONLY'); });
  ipc.handle('app-update:close', (event, lease, ...extra) => { if (extra.length) throw Error('UPDATE_REQUEST'); get(event, lease); close(); });
}

/** Called with the existing secureIpc/conversationAuthorityIpc wrapper. No
 * alternate sender authority; leases additionally bind one MAIN frame/lifetime. */
export function registerAppUpdateIpc(ipc: Pick<IpcMain, 'handle'>, validSender: (event: IpcMainInvokeEvent) => boolean,
  factory: () => AppUpdateController | Promise<AppUpdateController> = () => createPublisherInstalledUpdateController(),
): void {
  let active: { id: string; event: IpcMainInvokeEvent; controller: AppUpdateController; dispose: () => void } | undefined;
  let generation = 0;
  const close = () => { generation++; const old = active; active = undefined; old?.controller.invalidate(); old?.dispose(); };
  const current = (session: NonNullable<typeof active>) => active === session && validSender(session.event) &&
    !session.event.sender.isDestroyed() && session.event.senderFrame === session.event.sender.mainFrame;
  const get = (e: IpcMainInvokeEvent, lease: unknown) => {
    if (!active || typeof lease !== 'string' || lease !== active.id || e.sender !== active.event.sender || e.senderFrame !== active.event.senderFrame || !current(active)) throw Error('UPDATE_SESSION');
    return active;
  };
  ipc.handle('app-update:open', async (event, ...args: unknown[]) => {
    if (args.length || !validSender(event)) throw Error('UPDATE_REQUEST'); close();
    const at=generation;
    let navigated=false;
    const pendingInvalidation=()=>{navigated=true;};
    event.sender.on('did-start-navigation',pendingInvalidation);event.sender.on('destroyed',pendingInvalidation);
    let controller: AppUpdateController;
    try { controller=await factory(); }
    finally { event.sender.removeListener('did-start-navigation',pendingInvalidation);event.sender.removeListener('destroyed',pendingInvalidation); }
    if(navigated||at!==generation||!validSender(event)||event.sender.isDestroyed()||event.senderFrame!==event.sender.mainFrame) {controller.invalidate();throw Error('UPDATE_SESSION');}
    const invalidate = () => close();
    const session = { id: randomUUID(), event, controller, dispose: () => {
      event.sender.removeListener('did-start-navigation', invalidate); event.sender.removeListener('destroyed', invalidate);
    } };
    active = session;
    event.sender.on('did-start-navigation', invalidate); event.sender.on('destroyed', invalidate);
    // No production capability => zero network and zero file access. Rejection is
    // consumed; only bounded sanitized controller state ever leaves MAIN.
    void session.controller.check(() => current(session)).catch(() => session.controller.invalidate('update-check-rejected'));
    const state=await session.controller.snapshotAsync();
    if(!current(session)) throw Error('UPDATE_SESSION');
    return { lease: session.id, state };
  });
  ipc.handle('app-update:status', async (event, lease, ...extra) => {
    if(extra.length)throw Error('UPDATE_REQUEST');const session=get(event,lease),state=await session.controller.snapshotAsync();
    if(!current(session))throw Error('UPDATE_SESSION');return state;
  });
  ipc.handle('app-update:action', async (event, lease, action, ...extra) => {
    if (extra.length) throw Error('UPDATE_REQUEST'); const session = get(event, lease);
    const result = await session.controller.action(action, () => current(session));
    if (!current(session)) throw Error('UPDATE_SESSION'); return result;
  });
  ipc.handle('app-update:close', (event, lease, ...extra) => { if (extra.length) throw Error('UPDATE_REQUEST'); get(event, lease); close(); });
}
