// Personal MuxBot preload bridge: one method per capability on a fixed
// channel allowlist (personal:*). The renderer gets structured results and
// typed events — never a generic invoke, Electron object, or secret.

import { contextBridge, ipcRenderer } from 'electron';
import type { PersonalApi, PersonalEvent } from '../personal/contracts.js';

const api: PersonalApi = {
  codingRouteView: input => ipcRenderer.invoke('personal:codingRouteView', input),
  codingRoute: input => ipcRenderer.invoke('personal:codingRoute', input),
  codingNoticeOpen: input => ipcRenderer.invoke('personal:codingNoticeOpen', input),
  watchCreate: input => ipcRenderer.invoke('personal:watchCreate', input),
  watchRevoke: input => ipcRenderer.invoke('personal:watchRevoke', input),
  studioRoute: input => ipcRenderer.invoke('personal:studioRoute', input),
  studioRouteView: input => ipcRenderer.invoke('personal:studioRouteView', input),
  studioReportOpen: input => ipcRenderer.invoke('personal:studioReportOpen', input),
  studioReportFetch: input => ipcRenderer.invoke('personal:studioReportFetch', input),
  studioReportContext: input => ipcRenderer.invoke('personal:studioReportContext', input),
  studioDeliveryState: input => ipcRenderer.invoke('personal:studioDeliveryState', input),
  list: () => ipcRenderer.invoke('personal:list'),
  detail: (botId) => ipcRenderer.invoke('personal:detail', botId),
  historyPage: (botId, before) => ipcRenderer.invoke('personal:historyPage', botId, before),
  catalog: () => ipcRenderer.invoke('personal:catalog'),
  select: (botId) => ipcRenderer.invoke('personal:select', botId),
  create: (input) => ipcRenderer.invoke('personal:create', input),
  update: (input) => ipcRenderer.invoke('personal:update', input),
  archive: (input) => ipcRenderer.invoke('personal:archive', input),
  remove: (input) => ipcRenderer.invoke('personal:remove', input),
  attachPick: input => ipcRenderer.invoke('personal:attachPick', input),
  attachBytes: input => ipcRenderer.invoke('personal:attachBytes', input),
  attachCancel: input => ipcRenderer.invoke('personal:attachCancel', input),
  attachStatus: input => ipcRenderer.invoke('personal:attachStatus', input),
  attachPreview: input => ipcRenderer.invoke('personal:attachPreview', input),
  attachRemove: input => ipcRenderer.invoke('personal:attachRemove', input),
  send: (input) => ipcRenderer.invoke('personal:send', input),
  cancel: (input) => ipcRenderer.invoke('personal:cancel', input),
  decide: (input) => ipcRenderer.invoke('personal:decide', input),
  taskCreate: (input) => ipcRenderer.invoke('personal:taskCreate', input),
  taskUpdate: (input) => ipcRenderer.invoke('personal:taskUpdate', input),
  taskDelete: (input) => ipcRenderer.invoke('personal:taskDelete', input),
  taskRun: (input) => ipcRenderer.invoke('personal:taskRun', input),
  usage: (botId) => ipcRenderer.invoke('personal:usage', botId),
  react: (input) => ipcRenderer.invoke('personal:react', input),
  connectivity: () => ipcRenderer.invoke('personal:connectivity'),
  setCapability: (input) => ipcRenderer.invoke('personal:setCapability', input),
  fileRootAdd: (input) => ipcRenderer.invoke('personal:fileRootAdd', input),
  fileRootRemove: (input) => ipcRenderer.invoke('personal:fileRootRemove', input),
  channelConnect: (input) => ipcRenderer.invoke('personal:channelConnect', input),
  channelDisconnect: (input) => ipcRenderer.invoke('personal:channelDisconnect', input),
  channelEnable: (input) => ipcRenderer.invoke('personal:channelEnable', input),
  channelUnpair: (input) => ipcRenderer.invoke('personal:channelUnpair', input),
  channelPair: (input) => ipcRenderer.invoke('personal:channelPair', input),
  channelBot: (input) => ipcRenderer.invoke('personal:channelBot', input),
  channelTest: (input) => ipcRenderer.invoke('personal:channelTest', input),
  channelLinkBegin: (input) => ipcRenderer.invoke('personal:channelLinkBegin', input),
  channelLinkCancel: (input) => ipcRenderer.invoke('personal:channelLinkCancel', input),
  channelLinkConfirm: (input) => ipcRenderer.invoke('personal:channelLinkConfirm', input),
  channelPairConfirm: (input) => ipcRenderer.invoke('personal:channelPairConfirm', input),
  channelPairDismiss: (input) => ipcRenderer.invoke('personal:channelPairDismiss', input),
  channelDeepLink: (input) => ipcRenderer.invoke('personal:channelDeepLink', input),
  channelOpenChat: (input) => ipcRenderer.invoke('personal:channelOpenChat', input),
  deliver: (input) => ipcRenderer.invoke('personal:deliver', input),
  onEvent: (listener) => {
    const wrapped = (_e: unknown, event: PersonalEvent) => listener(event);
    ipcRenderer.on('personal:event', wrapped);
    return () => ipcRenderer.removeListener('personal:event', wrapped);
  },
};

contextBridge.exposeInMainWorld('muxPersonal', api);
