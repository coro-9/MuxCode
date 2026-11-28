// MuxBot preload bridge (contract §08): one method per capability on a
// fixed channel allowlist. The renderer gets structured results and typed
// events — never a generic invoke, Electron object, or secret.

import { contextBridge, ipcRenderer } from 'electron';
import type { MuxBotApi, MuxBotEvent } from '../muxbot/contracts.js';

const api: MuxBotApi = {
  list: () => ipcRenderer.invoke('muxbot:list'),
  detail: (projectId) => ipcRenderer.invoke('muxbot:detail', projectId),
  createProject: (input) => ipcRenderer.invoke('muxbot:createProject', input),
  selectProject: (projectId) => ipcRenderer.invoke('muxbot:selectProject', projectId),
  updateProject: (input) => ipcRenderer.invoke('muxbot:updateProject', input),
  deleteProject: (input) => ipcRenderer.invoke('muxbot:deleteProject', input),
  createOffice: (input) => ipcRenderer.invoke('muxbot:createOffice', input),
  updateOffice: (input) => ipcRenderer.invoke('muxbot:updateOffice', input),
  moveOffice: (input) => ipcRenderer.invoke('muxbot:moveOffice', input),
  deleteOffice: (input) => ipcRenderer.invoke('muxbot:deleteOffice', input),
  assignBot: (input) => ipcRenderer.invoke('muxbot:assignBot', input),
  updateBot: (input) => ipcRenderer.invoke('muxbot:updateBot', input),
  moveBot: (input) => ipcRenderer.invoke('muxbot:moveBot', input),
  removeBot: (input) => ipcRenderer.invoke('muxbot:removeBot', input),
  catalog: () => ipcRenderer.invoke('muxbot:catalog'),
  taskPreview: (request) => ipcRenderer.invoke('muxbot:taskPreview', request),
  taskStart: (request) => ipcRenderer.invoke('muxbot:taskStart', request),
  taskControl: (input) => ipcRenderer.invoke('muxbot:taskControl', input),
  botControl: (input) => ipcRenderer.invoke('muxbot:botControl', input),
  officeControl: (input) => ipcRenderer.invoke('muxbot:officeControl', input),
  linkCreate: (input) => ipcRenderer.invoke('muxbot:linkCreate', input),
  linkUpdate: (input) => ipcRenderer.invoke('muxbot:linkUpdate', input),
  linkDelete: (input) => ipcRenderer.invoke('muxbot:linkDelete', input),
  artifactPut: (input) => ipcRenderer.invoke('muxbot:artifactPut', input),
  artifactDelete: (input) => ipcRenderer.invoke('muxbot:artifactDelete', input),
  taskResolve: (input) => ipcRenderer.invoke('muxbot:taskResolve', input),
  decide: (input) => ipcRenderer.invoke('muxbot:decide', input),
  jobDetail: (input) => ipcRenderer.invoke('muxbot:jobDetail', input),
  jobPin: (input) => ipcRenderer.invoke('muxbot:jobPin', input),
  activity: (input) => ipcRenderer.invoke('muxbot:activity', input),
  usage: (input) => ipcRenderer.invoke('muxbot:usage', input),
  tools: (projectId) => ipcRenderer.invoke('muxbot:tools', projectId),
  filesList: (input) => ipcRenderer.invoke('muxbot:filesList', input),
  filesRead: (input) => ipcRenderer.invoke('muxbot:filesRead', input),
  onEvent: (listener) => {
    const wrapped = (_e: unknown, event: MuxBotEvent) => listener(event);
    ipcRenderer.on('muxbot:event', wrapped);
    return () => ipcRenderer.removeListener('muxbot:event', wrapped);
  },
};

contextBridge.exposeInMainWorld('muxBot', api);

