import { contextBridge, ipcRenderer } from "electron";
import type { MuxBoostApi, LocalEvent } from "../muxboost/contracts.js";
/** Separate fixed capabilities. The renderer receives no URL, port, executable, or filesystem authority. */
const api: MuxBoostApi = {
  importLocalChats: () => ipcRenderer.invoke('muxboost:importLocalChats'),
  newLocalConversation: (id, draft) => ipcRenderer.invoke('muxboost:newLocalConversation', id, draft),
  conversationMeta: ids => ipcRenderer.invoke('muxboost:conversationMeta', ids),
  openLocalConversation: id => ipcRenderer.invoke('muxboost:openLocalConversation', id),
  sendLocalConversation: (id, text, skills, submission) => ipcRenderer.invoke('muxboost:sendLocalConversation', id, text, skills, submission),
  stopLocalConversation: id => ipcRenderer.invoke('muxboost:stopLocalConversation', id),
  githubReviewPrepare: (projectId,modelId)=>ipcRenderer.invoke("muxboost:githubReviewPrepare",projectId,modelId),
  githubReviewRun: (consentId,consent)=>ipcRenderer.invoke("muxboost:githubReviewRun",{consentId,consent}),
  inspectAvailability: request => ipcRenderer.invoke('muxboost:inspectAvailability',request),
  inspectPrepare: request => ipcRenderer.invoke("muxboost:inspectPrepare", request),
  inspectRun: request => ipcRenderer.invoke("muxboost:inspectRun", request),
  inspectCancel: request => ipcRenderer.invoke("muxboost:inspectCancel", request),
  inspectMessages: id => ipcRenderer.invoke("muxboost:inspectMessages", id),
  decideLocalAction: (binding, choice) => ipcRenderer.invoke("muxboost:decideLocalAction", binding, choice),
  localApprovalPolicy: id => ipcRenderer.invoke("muxboost:localApprovalPolicy", id),
  setLocalApprovalPolicy: (id, policy) => ipcRenderer.invoke("muxboost:setLocalApprovalPolicy", id, policy),
  localSkills: () => ipcRenderer.invoke("muxboost:localSkills"),
  setLocalSkill: (slug, enabled) => ipcRenderer.invoke("muxboost:setLocalSkill", slug, enabled),
  prepareTurn: (request) => ipcRenderer.invoke("muxboost:prepareTurn", request),
  cancelAssist: (generation) =>
    ipcRenderer.invoke("muxboost:cancelAssist", generation),
  refreshVisibleTurn: (request) =>
    ipcRenderer.invoke("muxboost:refreshVisibleTurn", request),
  snapshot: () => ipcRenderer.invoke("muxboost:snapshot"),
  configure: (patch) => ipcRenderer.invoke("muxboost:configure", patch),
  download: (id) => ipcRenderer.invoke("muxboost:download", id),
  cancelDownload: (id) => ipcRenderer.invoke("muxboost:cancelDownload", id),
  remove: (id) => ipcRenderer.invoke("muxboost:remove", id),
  setupTools: () => ipcRenderer.invoke("muxboost:setupTools"),
  load: (id) => ipcRenderer.invoke("muxboost:load", id),
  unload: (id) => ipcRenderer.invoke("muxboost:unload", id),
  benchmark: (id) => ipcRenderer.invoke("muxboost:benchmark", id),
  stop: () => ipcRenderer.invoke("muxboost:stop"),
  thread: (id) => ipcRenderer.invoke("muxboost:thread", id),
  chat: (id, text) => ipcRenderer.invoke("muxboost:chat", id, text),
  assist: (request) => ipcRenderer.invoke("muxboost:assist", request),
  preview: (id, task) => ipcRenderer.invoke("muxboost:preview", id, task),
  remember: (id, message, category) =>
    ipcRenderer.invoke("muxboost:remember", id, message, category),
  clearCache: () => ipcRenderer.invoke("muxboost:clearCache"),
  clearMemory: () => ipcRenderer.invoke("muxboost:clearMemory"),
  onEvent: (listener) => {
    const wrapped = (_e: unknown, event: LocalEvent) => listener(event);
    ipcRenderer.on("muxboost:event", wrapped);
    return () => ipcRenderer.removeListener("muxboost:event", wrapped);
  },
};
contextBridge.exposeInMainWorld("muxBoost", api);
