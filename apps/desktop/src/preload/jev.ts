import { contextBridge, ipcRenderer } from 'electron';
import type { JevSettingsApi } from '../jev/contracts.js';

/** Fixed capabilities only; there is deliberately no retrieve-key operation. */
const api: JevSettingsApi = {
  status: () => ipcRenderer.invoke('jev:status'),
  save: request => ipcRenderer.invoke('jev:save', request),
  remove: request => ipcRenderer.invoke('jev:remove', request),
  test: request => ipcRenderer.invoke('jev:test', request),
  cancel: request => ipcRenderer.invoke('jev:cancel', request),
};

contextBridge.exposeInMainWorld('muxJev', api);
