import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { JevCredentials, type JevActor } from './jev-credentials.js';

function input(value: unknown, fields: readonly string[]): Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('JEV_REQUEST_DENIED');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== fields.length || fields.some(k => typeof row[k] !== 'string') || Object.keys(row).some(k => !fields.includes(k))) throw new Error('JEV_REQUEST_DENIED');
  return Object.fromEntries(fields.map(k => [k, row[k] as string]));
}
/** Register on guarded MAIN IPC; independently revalidate the same sender after awaits. */
export function registerJevIpc(ipc: IpcMain, deps: {
  credentials: JevCredentials;
  ownerId: string;
  validSender: (event: IpcMainInvokeEvent) => boolean;
}): void {
  const actor = (event: IpcMainInvokeEvent): JevActor => {
    if (!deps.validSender(event) || !event.senderFrame) throw new Error('JEV_PERMISSION_DENIED');
    const frame = event.senderFrame;
    return { ownerId: deps.ownerId, sender: frame, current: () => deps.validSender(event) && event.senderFrame === frame };
  };
  ipc.handle('jev:status', event => deps.credentials.status(actor(event)));
  ipc.handle('jev:save', (event, value: unknown) => {
    const owner = actor(event), v = input(value, ['requestId', 'revision', 'key']);
    return deps.credentials.save(owner, { requestId: v.requestId, revision: v.revision, key: v.key });
  });
  ipc.handle('jev:remove', (event, value: unknown) => {
    const owner = actor(event), v = input(value, ['requestId', 'revision']);
    return deps.credentials.remove(owner, { requestId: v.requestId, revision: v.revision });
  });
  ipc.handle('jev:test', (event, value: unknown) => {
    const owner = actor(event), v = input(value, ['requestId', 'revision']);
    return deps.credentials.test(owner, { requestId: v.requestId, revision: v.revision });
  });
  ipc.handle('jev:cancel', (event, value: unknown) => {
    const owner = actor(event), v = input(value, ['requestId']);
    return deps.credentials.cancel(owner, v.requestId);
  });
}
