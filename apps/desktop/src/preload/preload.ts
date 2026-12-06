// Zone B: minimal typed preload bridge (contextIsolation). One function per
// permitted capability; every argument validated; no generic invoke, no
// pass-through Electron objects, no arbitrary channels.

import { contextBridge, ipcRenderer, webFrame } from 'electron';
import { installWindowCaptionInset } from './window-caption.js';
import './muxboost.js';
import './jev.js';
import './muxbot.js';
import './muxPersonal.js';
import type {
  AppPreferences,
  AttachmentDescriptor,
  AttachmentRetention,
  AuthStatusReport,
  AvatarCropRequest,
  AvatarCropResult,
  BrandOverrideInfo,
  BridgeEventChannel,
  ConversationEntry,
  CloseResolve,
  ConversationUpdate,
  ConversationListEntry,
  HostStatusReport,
  IpcMethod,
  LocalProfile,
  LoginResult,
  MediaPublishRequest,
  MediaPublishResult,
  ModelCatalogReport,
  NativeStateReport,
  NewSessionResult,
  NotifyEmitRequest,
  NotifyEmitResult,
  PermissionReport,
  PreferencesPatch,
  PreloadApi,
  ProductPermission,
  ProfilePatch,
  ProjectEntry,
  ProjectUpdate,
  RegistrySnapshot,
  RuntimeStatusReport,
  SessionUsageReport,
  SetLoginItemResult,
  SkillDetail,
  SkillListReport,
  StagedAvatar,
  StagedMediaSource,
  WorkReport,
} from '@muse-code-desktop/shared-contracts';

const CHANNELS = [
  'app-update:open', 'app-update:status', 'app-update:action', 'app-update:close',
  'app-update:manual-status', 'app-update:download-installer',
  'conv:file',
  'conv:reasoning',
  'provider:list', 'provider:connect', 'provider:cancelConnect', 'provider:disconnect', 'provider:models', 'provider:usage',
  'provider:runtimePick', 'provider:loginOpen', 'provider:usageVisible', 'provider:conversationNew', 'provider:conversationOpen', 'provider:send', 'provider:stop', 'provider:decide',
  'provider:skills', 'provider:skillSet',
  'provider:setup', 'provider:signOut', 'provider:context',
  'plugin:states', 'plugin:vault', 'plugin:configure', 'plugin:storeToken',
  'plugin:openWorkspaceWeb', 'plugin:workspaceView', 'plugin:forget', 'plugin:connectStart', 'plugin:connectOpen', 'plugin:connectCancel',
  'plugin:proposeWrite', 'plugin:decide', 'plugin:pending', 'plugin:writeAudit',
  'plugin:localAction', 'plugin:localWrite', 'plugin:redetect',
  'plugin:setupInfo', 'plugin:install', 'plugin:installCancel', 'plugin:openDownload',
  'project:pickFolder',
  'project:listRecent',
  'project:add',
  'project:update',
  'project:remove',
  'project:probe',
  'session:new',
  'session:resume',
  'session:list',
  'session:usage',
  'conv:add',
  'conv:update',
  'conv:observeFile',
  'conv:stopFile',
  'conv:remove',
  'conv:bulkArchive',
  'attach:view',
  'attach:commitDraft',
  'terminal:tasks',
  'attach:stageText',
  'attach:stat',
  'attach:readText',
  'attach:remove',
  'attach:pickFiles',
  'attach:stageFile',
  'attach:stageBytes',
  'attach:previewText',
  'attach:previewImage',
  'attach:previewMedia',
  'attach:previewPdf',
  'terminal:task',
  'terminal:changed',
  'attach:cancelPdf',
  'attach:recordSent',
  'attach:budget',
  'attach:candidates',
  'attach:purge',
  'attach:sweep',
  'turn:send',
  'turn:stop',
  'approval:decide',
  'question:answer',
  'model:list',
  'model:select',
  'perms:get',
  'perms:set',
  'skills:list',
  'skills:inspect',
  'skills:set',
  'skills:import',
  'runtime:status',
  'runtime:repair',
  'auth:beginLogin',
  'auth:cancel',
  'auth:status',
  'auth:signOut',
  'muse:activity',
  'settings:get',
  'settings:set',
  'native:getState',
  'native:setLoginItem',
  'notify:emit',
  'work:report',
  'close:resolve',
  'persistence:flushed',
  'startup:mark',
  'profile:get',
  'profile:set',
  'avatar:pick',
  'avatar:crop',
  'avatar:cancel',
  'avatar:preview',
  'avatar:staged-url',
  'avatar:publish',
  'banner:preview',
  'shell:openExternal',
  'window:chrome',
  'brand-overrides:list',
] as const satisfies readonly IpcMethod[];

function assertChannel(c: string): asserts c is (typeof CHANNELS)[number] {
  if (!(CHANNELS as readonly string[]).includes(c)) {
    throw new Error(`IPC_DENIED: ${c}`);
  }
}

function assertString(
  v: unknown,
  name: string,
  max = 100_000,
): asserts v is string {
  if (typeof v !== 'string' || v.length > max)
    throw new Error(`IPC_ARG: ${name}`);
}

function assertId(v: unknown, name: string): asserts v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 256)
    throw new Error(`IPC_ARG: ${name}`);
}

function assertPatch(
  v: unknown,
  name: string,
): asserts v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v))
    throw new Error(`IPC_ARG: ${name}`);
}

import {AttachmentReadiness} from './attachment-readiness.js';
let selectedAuthority: {conversationId:string|null;projectId:string|null;epoch:string;expiresAt:number}|null=null;
let authorityWriteRevision=0;
const runWriteRevisions=new Map<string,number>();
async function rememberAuthority(){const value=await ipcRenderer.invoke('authority:state');if(value?.epoch!==selectedAuthority?.epoch)authorityWriteRevision=0;selectedAuthority=value;return value;}
const attachmentReadiness=new AttachmentReadiness<NonNullable<Awaited<ReturnType<PreloadApi['attachmentView']>>>>(async()=> (await ipcRenderer.invoke('authority:state'))?.epoch??null);
const attachmentToken=()=>attachmentReadiness.token();
const api: PreloadApi = {
  async trustedConversation(id,allowNavigation=true){
    let selected=await rememberAuthority();
    if(selected?.conversationId!==id){if(!allowNavigation)return null;selected=await ipcRenderer.invoke('authority:navigate',id);if(!selected?.conversationId)return null;}
    const result=await ipcRenderer.invoke('authority:content',selected.conversationId);
    if(result.selection.epoch!==selectedAuthority?.epoch)authorityWriteRevision=0;
    selectedAuthority=result.selection;return result;
  },
  messageFile:(owner,messageId,id,action,page=1)=>{assertId(owner,'owner');assertId(messageId,'messageId');assertId(id,'id');if(!['stat','preview','save','reveal','open','copy'].includes(action)||!Number.isInteger(page)||page<1||page>20)throw Error('IPC_ARG');return ipcRenderer.invoke('authority:messageFile',{owner,messageId,id,action,page});},
  exportResponse:(owner,messageId)=>{assertId(owner,'owner');assertId(messageId,'messageId');return ipcRenderer.invoke('authority:exportResponse',owner,messageId);},
  attachmentAction:()=>ipcRenderer.invoke('authority:attachmentChoice'),
  selectCrossConversationFiles:sessionId=>ipcRenderer.invoke('authority:crossFiles',sessionId),
  revokeCrossConversationFiles:()=>ipcRenderer.invoke('authority:revokeFiles'),
  async trustedNewDraft(projectId=null){const selected=await ipcRenderer.invoke('authority:draft',projectId);if(selected){selectedAuthority=selected;authorityWriteRevision=0;}return selected;},
  conversationWriteEpoch:id=>selectedAuthority?.conversationId===id?selectedAuthority.epoch:undefined,
  async saveConversationRun(runId,messages){const revision=(runWriteRevisions.get(runId)??0)+1;runWriteRevisions.set(runId,revision);return ipcRenderer.invoke('authority:saveRun',runId,messages,revision);},
  async suspendConversationAuthority(){await ipcRenderer.invoke('authority:suspend');selectedAuthority=null;},
  searchConversationMetadata:query=>ipcRenderer.invoke('authority:search',query),
  attachmentView:(kind,ownerId,projectId)=>attachmentReadiness.open(()=>ipcRenderer.invoke('attach:view',kind,ownerId,projectId)),
  commitDraftAttachments:async (conversationId,selectedIds)=>ipcRenderer.invoke('attach:commitDraft',conversationId,await attachmentReadiness.draftAdoptionToken(),selectedIds),
  terminalTasks:async (conversationId,versions)=>ipcRenderer.invoke('terminal:tasks',conversationId,await attachmentToken(),versions),
  startupMark: async phase => {
    if (phase !== 'first-frame' && phase !== 'interactive') throw new Error('IPC_ARG: startup');
    await ipcRenderer.invoke('startup:mark', phase);
  },
  windowChrome: async (action, factor) => {
    assertChannel('window:chrome');
    if (!['zoom-in', 'zoom-out', 'zoom-reset', 'zoom-set', 'toggle-fullscreen', 'close', 'quit'].includes(action))
      throw new Error('IPC_ARG: action');
    if (action === 'zoom-set') {
      if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0.5 || factor > 2)
        throw new Error('IPC_ARG: factor');
      await ipcRenderer.invoke('window:chrome', action, factor);
      return;
    }
    await ipcRenderer.invoke('window:chrome', action);
  },
  resolvePersistenceFlush: async (token, saved) => {
    assertId(token, 'token');
    if (typeof saved !== 'boolean') throw new Error('IPC_ARG: saved');
    await ipcRenderer.invoke('persistence:flushed', token, saved);
  },
  providerList: () => ipcRenderer.invoke('provider:list'),
  providerRuntimePick:id=>ipcRenderer.invoke('provider:runtimePick',id),
  providerSetup:(id,action)=>ipcRenderer.invoke('provider:setup',id,action),
  providerSignOut:id=>ipcRenderer.invoke('provider:signOut',id),
  providerContext:(id,sessionId)=>ipcRenderer.invoke('provider:context',id,sessionId),
  providerLoginOpen:(id,attempt)=>ipcRenderer.invoke('provider:loginOpen',id,attempt),
  providerUsageVisible:(lease,visible)=>ipcRenderer.invoke('provider:usageVisible',lease,visible),
  providerConversationNew:(projectId,target,draft)=>ipcRenderer.invoke('provider:conversationNew',projectId,target,draft),
  providerConversationOpen:id=>ipcRenderer.invoke('provider:conversationOpen',id),
  providerConversationModel:(id,sessionId,target)=>ipcRenderer.invoke('provider:conversationModel',id,sessionId,target),
  providerSend:(id,sessionId,runId,prompt,ids,skillSelections)=>ipcRenderer.invoke('provider:send',id,sessionId,runId,prompt,ids,skillSelections),
  providerStop:(id,sessionId)=>ipcRenderer.invoke('provider:stop',id,sessionId),
  providerDecide:(id,sessionId,approvalId,choice)=>ipcRenderer.invoke('provider:decide',id,sessionId,approvalId,choice),
  providerApprovalGet:(id,sessionId)=>ipcRenderer.invoke('provider:approvalGet',id,sessionId),
  providerApprovalSet:(id,sessionId,mode)=>ipcRenderer.invoke('provider:approvalSet',id,sessionId,mode),
  providerConnect: (id, mode) => ipcRenderer.invoke('provider:connect', id, mode),
  providerCancelConnect: (id) => ipcRenderer.invoke('provider:cancelConnect', id),
  providerDisconnect: (id) => ipcRenderer.invoke('provider:disconnect', id),
  providerModels: (id, sessionId) => ipcRenderer.invoke('provider:models', id, sessionId),
  providerUsage: (id) => ipcRenderer.invoke('provider:usage', id),
  providerCommandSnapshot:(id,sessionId)=>ipcRenderer.invoke('provider:commands',id,sessionId),
  resolveProviderCommand:request=>ipcRenderer.invoke('provider:commandResolve',request),
  rateResponse:(id,messageId,rating)=>ipcRenderer.invoke('conv:responseRating',id,messageId,rating),
  providerSkills: (id) => ipcRenderer.invoke('provider:skills', id),
  setProviderSkillEnabled: (id, skillId, enabled) => ipcRenderer.invoke('provider:skillSet', id, skillId, enabled),
  pluginStates: () => {
    assertChannel('plugin:states');
    return ipcRenderer.invoke('plugin:states');
  },
  pluginVault: () => {
    assertChannel('plugin:vault');
    return ipcRenderer.invoke('plugin:vault');
  },
  pluginConfigure: (id, clientId, clientSecret) => {
    assertChannel('plugin:configure');
    assertId(id, 'id');
    assertString(clientId, 'clientId', 256);
    if (clientSecret !== undefined) assertString(clientSecret, 'clientSecret', 512);
    return ipcRenderer.invoke('plugin:configure', id, clientId, clientSecret);
  },
  pluginStoreToken: (id, token) => {
    assertChannel('plugin:storeToken');
    assertId(id, 'id');
    assertString(token, 'token', 8192);
    return ipcRenderer.invoke('plugin:storeToken', id, token);
  },
  pluginForget: (id) => {
    assertChannel('plugin:forget');
    assertId(id, 'id');
    return ipcRenderer.invoke('plugin:forget', id);
  },
  pluginOpenWorkspaceWeb: (id) => {
    assertChannel('plugin:openWorkspaceWeb');
    if (id !== 'gmail' && id !== 'drive') throw new Error('PLUGIN_WORKSPACE_WEB_ID');
    return ipcRenderer.invoke('plugin:openWorkspaceWeb', id);
  },
  pluginWorkspaceView: (id, query, language) => {
    assertChannel('plugin:workspaceView');
    if ((id !== 'drive' && id !== 'gmail') || typeof query !== 'string' || query.length > 2048 ||
        (language !== 'en' && language !== 'ar')) throw new Error('PLUGIN_VIEW_QUERY');
    return ipcRenderer.invoke('plugin:workspaceView', id, query, language);
  },
  pluginConnectStart: (id) => {
    assertChannel('plugin:connectStart');
    assertId(id, 'id');
    return ipcRenderer.invoke('plugin:connectStart', id);
  },
  pluginConnectOpen: (id) => {
    assertChannel('plugin:connectOpen');
    assertId(id, 'id');
    return ipcRenderer.invoke('plugin:connectOpen', id);
  },
  pluginConnectCancel: (id) => {
    assertChannel('plugin:connectCancel');
    assertId(id, 'id');
    return ipcRenderer.invoke('plugin:connectCancel', id);
  },
  pluginProposeWrite: (id, tool, summary, args) => {
    assertChannel('plugin:proposeWrite');
    assertId(id, 'id');
    assertId(tool, 'tool');
    assertString(summary, 'summary', 500);
    assertPatch(args as unknown as Record<string, unknown>, 'args');
    return ipcRenderer.invoke('plugin:proposeWrite', id, tool, summary, args);
  },
  pluginDecide: (approvalId, choice) => {
    assertChannel('plugin:decide');
    assertId(approvalId, 'approvalId');
    if (choice !== 'approve' && choice !== 'deny') throw new Error('IPC_ARG: choice');
    return ipcRenderer.invoke('plugin:decide', approvalId, choice);
  },
  pluginPending: () => {
    assertChannel('plugin:pending');
    return ipcRenderer.invoke('plugin:pending');
  },
  pluginWriteAudit: () => {
    assertChannel('plugin:writeAudit');
    return ipcRenderer.invoke('plugin:writeAudit');
  },
  pluginLocalAction: (id, tool, args) => {
    assertChannel('plugin:localAction');
    assertId(id, 'id');
    assertId(tool, 'tool');
    assertPatch(args as unknown as Record<string, unknown>, 'args');
    return ipcRenderer.invoke('plugin:localAction', id, tool, args);
  },
  pluginLocalWrite: (id, tool, summary, args) => {
    assertChannel('plugin:localWrite');
    assertId(id, 'id');
    assertId(tool, 'tool');
    assertString(summary, 'summary', 500);
    assertPatch(args as unknown as Record<string, unknown>, 'args');
    return ipcRenderer.invoke('plugin:localWrite', id, tool, summary, args);
  },
  pluginRedetect: (id) => {
    assertChannel('plugin:redetect');
    assertId(id, 'id');
    return ipcRenderer.invoke('plugin:redetect', id);
  },
  pluginSetupInfo: (id) => {
    assertChannel('plugin:setupInfo');
    assertId(id, 'id');
    return ipcRenderer.invoke('plugin:setupInfo', id);
  },
  pluginInstall: (id, consent) => {
    assertChannel('plugin:install');
    assertId(id, 'id');
    if (typeof consent !== 'boolean') throw new Error('IPC_ARG: consent');
    return ipcRenderer.invoke('plugin:install', id, consent);
  },
  pluginInstallCancel: (id) => {
    assertChannel('plugin:installCancel');
    assertId(id, 'id');
    return ipcRenderer.invoke('plugin:installCancel', id);
  },
  pluginOpenDownload: (id) => {
    assertChannel('plugin:openDownload');
    assertId(id, 'id');
    return ipcRenderer.invoke('plugin:openDownload', id);
  },
  async pickFolder(): Promise<string | null> {
    assertChannel('project:pickFolder');
    return ipcRenderer.invoke('project:pickFolder') as Promise<string | null>;
  },
  async newSession(projectPath: string): Promise<NewSessionResult> {
    assertString(projectPath, 'projectPath', 32_767);
    return ipcRenderer.invoke(
      'session:new',
      projectPath,
    ) as Promise<NewSessionResult>;
  },
  async resumeSession(conversationId: string): Promise<NewSessionResult> {
    assertId(conversationId, 'conversationId');
    return ipcRenderer.invoke(
      'session:resume',
      conversationId,
    ) as Promise<NewSessionResult>;
  },
  async listConversations(
    projectId: string,
  ): Promise<readonly ConversationListEntry[]> {
    assertId(projectId, 'projectId');
    return ipcRenderer.invoke('session:list', projectId) as Promise<
      readonly ConversationListEntry[]
    >;
  },
  async sessionUsage(sessionId: string): Promise<SessionUsageReport> {
    assertId(sessionId, 'sessionId');
    return ipcRenderer.invoke(
      'session:usage',
      sessionId,
    ) as Promise<SessionUsageReport>;
  },
  async addProject(windowsPath: string, label?: string): Promise<ProjectEntry> {
    assertString(windowsPath, 'windowsPath', 32_767);
    if (label !== undefined) assertString(label, 'label', 256);
    return ipcRenderer.invoke(
      'project:add',
      windowsPath,
      label,
    ) as Promise<ProjectEntry>;
  },
  async updateProject(id: string, patch: ProjectUpdate): Promise<ProjectEntry> {
    assertId(id, 'id');
    assertPatch(patch, 'patch');
    return ipcRenderer.invoke(
      'project:update',
      id,
      patch,
    ) as Promise<ProjectEntry>;
  },
  async removeProject(id: string): Promise<void> {
    assertId(id, 'id');
    await ipcRenderer.invoke('project:remove', id);
  },
  async probeProject(id: string): Promise<{ readonly exists: boolean }> {
    assertChannel('project:probe');
    assertId(id, 'id');
    return ipcRenderer.invoke('project:probe', id) as Promise<{
      readonly exists: boolean;
    }>;
  },
  async listRecent(): Promise<RegistrySnapshot> {
    assertChannel('project:listRecent');
    const metadata=await ipcRenderer.invoke('project:listRecent') as RegistrySnapshot;
    const selected=await rememberAuthority();
    if(!selected?.conversationId)return {...metadata,selectedConversationId:null};
    const content=await ipcRenderer.invoke('authority:content',selected.conversationId).catch(()=>null);
    return content?{...metadata,selectedConversationId:content.conversation.id,
      conversations:metadata.conversations.map(c=>c.id===content.conversation.id?content.conversation:c),
      drafts:{[content.conversation.id]:content.draft},draftRevisions:{[content.conversation.id]:content.draftRevision}}:metadata;
  },
  async addConversation(
    projectId: string,
    title?: string,
    draft?: string,
  ): Promise<ConversationEntry> {
    assertId(projectId, 'projectId');
    if (title !== undefined) assertString(title, 'title', 256);
    if (draft !== undefined) assertString(draft, 'draft', 100_000);
    return ipcRenderer.invoke(
      'conv:add',
      projectId,
      title,
      draft,
    ) as Promise<ConversationEntry>;
  },
  async updateConversation(
    id: string,
    patch: ConversationUpdate,
    epoch?:string,
  ): Promise<ConversationEntry> {
    assertId(id, 'id');
    assertPatch(patch, 'patch');
    return ipcRenderer.invoke(
      'conv:update',
      id,
      patch,
      {epoch:epoch??selectedAuthority?.epoch,revision:++authorityWriteRevision},
    ) as Promise<ConversationEntry>;
  },
  async deleteConversation(id: string): Promise<void> {
    assertChannel('conv:remove');
    assertId(id, 'id');
    await ipcRenderer.invoke('conv:remove', id);
  },
  async bulkArchiveConversations(
    ids: readonly string[],
    archived: boolean,
  ): Promise<{ count: number }> {
    assertChannel('conv:bulkArchive');
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 5000) {
      throw new Error('IPC_ARG: ids');
    }
    for (const id of ids) assertId(id, 'id');
    if (typeof archived !== 'boolean') throw new Error('IPC_ARG: archived');
    return ipcRenderer.invoke('conv:bulkArchive', ids, archived) as Promise<{
      count: number;
    }>;
  },
  async stageTextAttachment(
    ownerId: string,
    text: string,
    displayName: string,
  ): Promise<AttachmentDescriptor> {
    assertChannel('attach:stageText');
    assertId(ownerId, 'ownerId');
    assertString(text, 'text', 8 * 1024 * 1024);
    assertString(displayName, 'displayName', 256);
    return ipcRenderer.invoke('attach:stageText',
      ownerId,
      text,
      displayName,await attachmentToken()) as Promise<AttachmentDescriptor>;
  },
  async statTextAttachment(id: string): Promise<AttachmentDescriptor> {
    assertChannel('attach:stat');
    assertId(id, 'id');
    return ipcRenderer.invoke('attach:stat',
      id,await attachmentToken()) as Promise<AttachmentDescriptor>;
  },
  async readTextAttachment(id: string): Promise<string> {
    assertChannel('attach:readText');
    assertId(id, 'id');
    return ipcRenderer.invoke('attach:readText', id,await attachmentToken()) as Promise<string>;
  },
  async removeTextAttachment(id: string): Promise<void> {
    assertChannel('attach:remove');
    assertId(id, 'id');
    await ipcRenderer.invoke('attach:remove', id,await attachmentToken());
  },
  async pickFilesForAttachment(): Promise<readonly string[]> {
    assertChannel('attach:pickFiles');
    return ipcRenderer.invoke('attach:pickFiles') as Promise<readonly string[]>;
  },
  async stageFileAttachment(
    ownerId: string,
    sourcePath: string,
    displayName?: string,
  ): Promise<AttachmentDescriptor> {
    assertChannel('attach:stageFile');
    assertId(ownerId, 'ownerId');
    assertString(sourcePath, 'sourcePath', 32_767);
    if (displayName !== undefined)
      assertString(displayName, 'displayName', 256);
    return ipcRenderer.invoke('attach:stageFile',
      ownerId,
      sourcePath,
      displayName,await attachmentToken()) as Promise<AttachmentDescriptor>;
  },
  async stageBytesAttachment(
    ownerId: string,
    originalName: string,
    base64Data: string,
  ): Promise<AttachmentDescriptor> {
    assertChannel('attach:stageBytes');
    assertId(ownerId, 'ownerId');
    assertString(originalName, 'originalName', 256);
    assertString(base64Data, 'base64Data', 32 * 1024 * 1024);
    return ipcRenderer.invoke('attach:stageBytes',
      ownerId,
      originalName,
      base64Data,await attachmentToken()) as Promise<AttachmentDescriptor>;
  },
  async previewAttachmentText(
    id: string,
    ownerId: string,
    offset?: number,
    length?: number,
  ): Promise<{
    readonly text: string;
    readonly truncated: boolean;
    readonly totalBytes: number;
  }> {
    assertChannel('attach:previewText');
    assertId(id, 'id');assertId(ownerId,'ownerId');
    if (offset !== undefined && (!Number.isInteger(offset) || offset < 0))
      throw new Error('IPC_ARG: offset');
    if (length !== undefined && (!Number.isInteger(length) || length <= 0))
      throw new Error('IPC_ARG: length');
    return ipcRenderer.invoke('attach:previewText',
      id,ownerId,
      offset,
      length,await attachmentToken()) as Promise<{
      readonly text: string;
      readonly truncated: boolean;
      readonly totalBytes: number;
    }>;
  },
  async previewAttachmentImage(id: string, ownerId: string): Promise<{
    readonly dataUrl: string | null;
    readonly mediaType: string;
    readonly width: number;
    readonly height: number;
    readonly truncated: boolean;
  }> {
    assertChannel('attach:previewImage');
    assertId(id, 'id');assertId(ownerId,'ownerId');
    return ipcRenderer.invoke('attach:previewImage', id,ownerId,await attachmentToken()) as Promise<{
      readonly dataUrl: string | null;
      readonly mediaType: string;
      readonly width: number;
      readonly height: number;
      readonly truncated: boolean;
    }>;
  },
  async previewAttachmentPdf(id:string,ownerId:string,page:number,requestId:string){assertChannel('attach:previewPdf');assertId(id,'id');assertId(ownerId,'ownerId');assertId(requestId,'requestId');return ipcRenderer.invoke('attach:previewPdf',id,ownerId,page,requestId,await attachmentToken());},
  async terminalTask(conversationId:string){assertChannel('terminal:task');assertId(conversationId,'conversationId');return ipcRenderer.invoke('terminal:task',conversationId,await attachmentToken());},
  onMediaEscape(fn:(event:{at:number})=>void){const listener=(_event:unknown,value:{at:number})=>{if(Number.isSafeInteger(value?.at))fn({at:value.at});};ipcRenderer.on('ui:media-escape',listener);return()=>ipcRenderer.removeListener('ui:media-escape',listener);},
  onTerminalTaskChanged(fn:(event:{conversationId:string})=>void){const listener=(_e:unknown,v:{conversationId:string})=>{if(typeof v?.conversationId==='string')fn({conversationId:v.conversationId});};ipcRenderer.on('terminal:changed',listener);return()=>ipcRenderer.removeListener('terminal:changed',listener);},
  async cancelAttachmentPdf(requestId:string){assertChannel('attach:cancelPdf');assertId(requestId,'requestId');await ipcRenderer.invoke('attach:cancelPdf',requestId,await attachmentToken());},
  async previewAttachmentMedia(id:string,ownerId:string):Promise<{dataUrl:string;mediaType:string}>{assertChannel('attach:previewMedia');assertId(id,'id');assertId(ownerId,'ownerId');return ipcRenderer.invoke('attach:previewMedia',id,ownerId,await attachmentToken());},
  async recordAttachmentSent(
    id: string,
    turnId: string,
  ): Promise<AttachmentDescriptor> {
    assertChannel('attach:recordSent');
    assertId(id, 'id');
    assertString(turnId, 'turnId', 256);
    return ipcRenderer.invoke(
      'attach:recordSent',
      id,
      turnId,
    ) as Promise<AttachmentDescriptor>;
  },
  async attachmentBudget(ids: readonly string[]): Promise<{
    readonly files: number;
    readonly bytes: number;
    readonly over: string | null;
  }> {
    assertChannel('attach:budget');
    if (!Array.isArray(ids) || ids.length > 5000)
      throw new Error('IPC_ARG: ids');
    for (const id of ids) assertId(id, 'id');
    return ipcRenderer.invoke('attach:budget', ids,await attachmentToken()) as Promise<{
      readonly files: number;
      readonly bytes: number;
      readonly over: string | null;
    }>;
  },
  async attachmentCandidates(
    unreferencedOlderThanMs?: number,
  ): Promise<readonly AttachmentRetention[]> {
    assertChannel('attach:candidates');
    if (
      unreferencedOlderThanMs !== undefined &&
      (typeof unreferencedOlderThanMs !== 'number' ||
        !(unreferencedOlderThanMs >= 0))
    ) {
      throw new Error('IPC_ARG: unreferencedOlderThanMs');
    }
    return ipcRenderer.invoke('attach:candidates',
      unreferencedOlderThanMs,await attachmentToken()) as Promise<readonly AttachmentRetention[]>;
  },
  async purgeAttachments(
    ids: readonly string[],
  ): Promise<{ readonly purged: number; readonly refused: readonly string[] }> {
    assertChannel('attach:purge');
    if (!Array.isArray(ids) || ids.length > 5000)
      throw new Error('IPC_ARG: ids');
    for (const id of ids) assertId(id, 'id');
    return ipcRenderer.invoke('attach:purge', ids,await attachmentToken()) as Promise<{
      readonly purged: number;
      readonly refused: readonly string[];
    }>;
  },
  async sweepAttachmentOrphans(): Promise<{ readonly swept: number }> {
    assertChannel('attach:sweep');
    return ipcRenderer.invoke('attach:sweep') as Promise<{
      readonly swept: number;
    }>;
  },
  async sendTurn(
    sessionId: string,
    prompt: string,
    attachmentIds?: readonly string[],
    skillSelections?: readonly import('@muse-code-desktop/shared-contracts').SkillSelection[],
    observationRunId?:string,
  ): Promise<void> {
    assertString(sessionId, 'sessionId', 128);
    assertString(prompt, 'prompt');
    if (attachmentIds !== undefined) {
      if (!Array.isArray(attachmentIds) || attachmentIds.length > 5000)
        throw new Error('IPC_ARG: attachmentIds');
      for (const id of attachmentIds) assertId(id, 'id');
    }
    if(observationRunId!==undefined)assertId(observationRunId,'runId');
    await ipcRenderer.invoke('turn:send', sessionId, prompt, attachmentIds, skillSelections,observationRunId);
  },
  async stopTurn(sessionId: string): Promise<void> {
    assertString(sessionId, 'sessionId', 128);
    await ipcRenderer.invoke('turn:stop', sessionId);
  },
  async decideApproval(approvalId: string, choiceId: string): Promise<void> {
    assertId(approvalId, 'approvalId');
    assertId(choiceId, 'choiceId');
    await ipcRenderer.invoke('approval:decide', approvalId, choiceId);
  },
  async answerQuestion(id: string, answer: string): Promise<void> {
    assertString(id, 'id', 128);
    assertString(answer, 'answer');
    await ipcRenderer.invoke('question:answer', id, answer);
  },
  async modelCatalog(sessionId: string): Promise<ModelCatalogReport> {
    assertId(sessionId, 'sessionId');
    return ipcRenderer.invoke(
      'model:list',
      sessionId,
    ) as Promise<ModelCatalogReport>;
  },
  async selectModel(
    sessionId: string,
    modelId: string,
  ): Promise<{
    readonly applied: boolean;
    readonly effectiveModelId: string | null;
    readonly note: string;
  }> {
    assertId(sessionId, 'sessionId');
    assertString(modelId, 'modelId', 256);
    return ipcRenderer.invoke('model:select', sessionId, modelId) as Promise<{
      readonly applied: boolean;
      readonly effectiveModelId: string | null;
      readonly note: string;
    }>;
  },
  async permissionState(sessionId: string | null): Promise<PermissionReport> {
    if (sessionId !== null) assertId(sessionId, 'sessionId');
    return ipcRenderer.invoke(
      'perms:get',
      sessionId,
    ) as Promise<PermissionReport>;
  },
  async setPermission(
    sessionId: string,
    permission: ProductPermission,
  ): Promise<PermissionReport> {
    assertId(sessionId, 'sessionId');
    if (
      permission !== 'ask' &&
      permission !== 'scoped-auto' &&
      permission !== 'full'
    ) {
      throw new Error('IPC_ARG: permission');
    }
    return ipcRenderer.invoke(
      'perms:set',
      sessionId,
      permission,
    ) as Promise<PermissionReport>;
  },
  async skillList(): Promise<SkillListReport> {
    assertChannel('skills:list');
    return ipcRenderer.invoke('skills:list') as Promise<SkillListReport>;
  },
  async skillInspect(skillId: string): Promise<SkillDetail> {
    assertString(skillId, 'skillId', 256);
    return ipcRenderer.invoke(
      'skills:inspect',
      skillId,
    ) as Promise<SkillDetail>;
  },
  async setSkillEnabled(
    skillId: string,
    scope: string,
    enabled: boolean,
  ): Promise<void> {
    assertString(skillId, 'skillId', 256);
    assertString(scope, 'scope', 64);
    if (typeof enabled !== 'boolean') throw new Error('IPC_ARG: enabled');
    await ipcRenderer.invoke('skills:set', skillId, scope, enabled);
  },
  async importSkill(
    path: string,
    name?: string,
  ): Promise<{ readonly id: string }> {
    assertString(path, 'path', 32_767);
    if (name !== undefined) assertString(name, 'name', 128);
    return ipcRenderer.invoke('skills:import', path, name) as Promise<{
      readonly id: string;
    }>;
  },
  appUpdateOpen: () => { assertChannel('app-update:open'); return ipcRenderer.invoke('app-update:open'); },
  observeManualInstaller: listener=>{
    let live=true,sequence=-1;
    type Change={sequence:number;state:import('@muse-code-desktop/shared-contracts').ManualInstallerState};
    const apply=(v:Change)=>{if(live && v && Number.isSafeInteger(v.sequence) && v.sequence>sequence){sequence=v.sequence;listener(v.state);}};
    const changed=(_event:unknown,v:Change)=>apply(v);
    ipcRenderer.on('app-update:manual-changed',changed);
    void ipcRenderer.invoke('app-update:manual-status').then(apply,()=>{});
    return ()=>{live=false;ipcRenderer.removeListener('app-update:manual-changed',changed);};
  },
  downloadVerifiedInstaller:()=>{assertChannel('app-update:download-installer');return ipcRenderer.invoke('app-update:download-installer');},
  observeAppUpdate: listener => {
    let live = true, lease: string | undefined, sequence = -1;
    type Change = { lease: string; sequence: number; state: import('@muse-code-desktop/shared-contracts').AppUpdateState };
    const pending = new Map<string, Change>();
    const apply = (value: Change) => { if (live && value.lease === lease && Number.isSafeInteger(value.sequence) && value.sequence > sequence) {
      sequence = value.sequence; listener(value.state);
    } };
    const changed = (_event: unknown, value: Change) => {
      if (!live || !value || typeof value.lease !== 'string' || !Number.isSafeInteger(value.sequence) || value.sequence < 0) return;
      if (lease === undefined) { if (pending.has(value.lease) || pending.size < 16) {
        const prior = pending.get(value.lease); if (!prior || value.sequence > prior.sequence) pending.set(value.lease, value);
      } } else apply(value);
    };
    ipcRenderer.on('app-update:changed', changed);
    void ipcRenderer.invoke('app-update:open').then((value: Change) => {
      lease = value.lease;
      if (!live) { void ipcRenderer.invoke('app-update:close', lease).catch(() => {}); return; }
      const newer = pending.get(lease); pending.clear(); apply(newer && newer.sequence > value.sequence ? newer : value);
    }, () => { pending.clear(); if (live) listener({ state: 'error', reason: 'update-unavailable' }); });
    return () => { live = false; pending.clear(); ipcRenderer.removeListener('app-update:changed', changed);
      if (lease) void ipcRenderer.invoke('app-update:close', lease).catch(() => {});
    };
  },
  appUpdateStatus: (lease) => { assertChannel('app-update:status'); assertId(lease, 'update lease'); return ipcRenderer.invoke('app-update:status', lease); },
  appUpdateAction: (lease, action) => { assertChannel('app-update:action'); assertId(lease, 'update lease'); assertPatch(action, 'update action'); return ipcRenderer.invoke('app-update:action', lease, action); },
  appUpdateClose: (lease) => { assertChannel('app-update:close'); assertId(lease, 'update lease'); return ipcRenderer.invoke('app-update:close', lease); },
  async runtimeStatus(): Promise<RuntimeStatusReport> {
    assertChannel('runtime:status');
    return ipcRenderer.invoke('runtime:status') as Promise<RuntimeStatusReport>;
  },
  async repairRuntime(): Promise<HostStatusReport> {
    assertChannel('runtime:repair');
    return ipcRenderer.invoke('runtime:repair') as Promise<HostStatusReport>;
  },
  async beginLogin(): Promise<LoginResult> {
    assertChannel('auth:beginLogin');
    return ipcRenderer.invoke('auth:beginLogin') as Promise<LoginResult>;
  },
  async cancelLogin(): Promise<void> {
    assertChannel('auth:cancel');
    await ipcRenderer.invoke('auth:cancel');
  },
  async authStatus(): Promise<AuthStatusReport> {
    assertChannel('auth:status');
    return ipcRenderer.invoke('auth:status') as Promise<AuthStatusReport>;
  },
  async signOut(): Promise<void> {
    assertChannel('auth:signOut');
    await ipcRenderer.invoke('auth:signOut');
  },
  async brandOverrides(): Promise<Record<string, BrandOverrideInfo>> {
    assertChannel('brand-overrides:list');
    return ipcRenderer.invoke('brand-overrides:list') as Promise<
      Record<string, BrandOverrideInfo>
    >;
  },
  async museActivity(): Promise<void> { assertChannel('muse:activity'); await ipcRenderer.invoke('muse:activity'); },
  async getSettings(): Promise<AppPreferences> {
    assertChannel('settings:get');
    return ipcRenderer.invoke('settings:get') as Promise<AppPreferences>;
  },
  async setSettings(patch: PreferencesPatch): Promise<AppPreferences> {
    assertPatch(patch, 'patch');
    return ipcRenderer.invoke('settings:set', patch) as Promise<AppPreferences>;
  },
  async getNativeState(): Promise<NativeStateReport> {
    assertChannel('native:getState');
    return ipcRenderer.invoke('native:getState') as Promise<NativeStateReport>;
  },
  async setLoginItem(want: boolean): Promise<SetLoginItemResult> {
    assertChannel('native:setLoginItem');
    if (typeof want !== 'boolean') throw new Error('IPC_ARG: want');
    return ipcRenderer.invoke(
      'native:setLoginItem',
      want,
    ) as Promise<SetLoginItemResult>;
  },
  async emitNotification(req: NotifyEmitRequest): Promise<NotifyEmitResult> {
    assertChannel('notify:emit');
    assertPatch(req as unknown as Record<string, unknown>, 'req');
    return ipcRenderer.invoke('notify:emit', req) as Promise<NotifyEmitResult>;
  },
  async reportWork(state: WorkReport): Promise<void> {
    assertChannel('work:report');
    assertPatch(state as unknown as Record<string, unknown>, 'state');
    await ipcRenderer.invoke('work:report', state);
  },
  async resolveClose(res: CloseResolve): Promise<void> {
    assertChannel('close:resolve');
    if (
      typeof res !== 'object' ||
      res === null ||
      typeof res.quit !== 'boolean'
    ) {
      throw new Error('IPC_ARG: res');
    }
    await ipcRenderer.invoke('close:resolve', { quit: res.quit });
  },
  async getProfile(): Promise<LocalProfile> {
    assertChannel('profile:get');
    return ipcRenderer.invoke('profile:get') as Promise<LocalProfile>;
  },
  async setProfile(patch: ProfilePatch): Promise<LocalProfile> {
    assertPatch(patch, 'patch');
    return ipcRenderer.invoke('profile:set', patch) as Promise<LocalProfile>;
  },
  async pickAvatarFile(): Promise<StagedAvatar | { readonly cancelled: true }> {
    assertChannel('avatar:pick');
    return ipcRenderer.invoke('avatar:pick') as Promise<
      StagedAvatar | { readonly cancelled: true }
    >;
  },
  async cropAvatarImage(req: AvatarCropRequest): Promise<AvatarCropResult> {
    assertChannel('avatar:crop');
    assertPatch(req, 'crop');
    return ipcRenderer.invoke('avatar:crop', req) as Promise<AvatarCropResult>;
  },
  async cancelAvatarStaging(req: { readonly stagedId: string }): Promise<void> {
    assertChannel('avatar:cancel');
    assertPatch(req, 'staged');
    await ipcRenderer.invoke('avatar:cancel', req);
  },
  async previewAvatarAsset(assetId: string): Promise<string> {
    assertChannel('avatar:preview');
    assertId(assetId, 'assetId');
    return ipcRenderer.invoke('avatar:preview', assetId) as Promise<string>;
  },
  async stagedMediaSource(req: {
    readonly stagedId: string;
  }): Promise<StagedMediaSource> {
    assertChannel('avatar:staged-url');
    assertPatch(req, 'staged');
    return ipcRenderer.invoke('avatar:staged-url', req) as Promise<StagedMediaSource>;
  },
  async publishCroppedMedia(
    req: MediaPublishRequest,
  ): Promise<MediaPublishResult> {
    assertChannel('avatar:publish');
    assertPatch(req, 'publish');
    return ipcRenderer.invoke('avatar:publish', req) as Promise<MediaPublishResult>;
  },
  async previewBannerAsset(assetId: string): Promise<string> {
    assertChannel('banner:preview');
    assertId(assetId, 'assetId');
    return ipcRenderer.invoke('banner:preview', assetId) as Promise<string>;
  },
  async openExternal(url: string): Promise<void> {
    assertString(url, 'url', 2048);
    assertChannel('shell:openExternal');
    await ipcRenderer.invoke('shell:openExternal', url);
  },
  observeConversationFile(conversationId:string,path:string,onSnapshot:(info:Awaited<ReturnType<PreloadApi['conversationFile']>>)=>void):()=>void{
    assertChannel('conv:observeFile');assertId(conversationId,'conversationId');assertString(path,'path',4096);let live=true,id:string|null=null,sequence=-1;
    type Snapshot={id:string;sequence:number;info:Awaited<ReturnType<PreloadApi['conversationFile']>>};const pending=new Map<string,Snapshot>();
    const apply=(value:Snapshot)=>{if(live&&id===value.id&&Number.isSafeInteger(value.sequence)&&value.sequence>sequence){sequence=value.sequence;onSnapshot(value.info);}};
    const listener=(_event:unknown,value:Snapshot)=>{if(!live||!value||typeof value.id!=='string')return;if(id===null){if(pending.size<16||pending.has(value.id)){const prev=pending.get(value.id);if(!prev||value.sequence>prev.sequence)pending.set(value.id,value);}}else apply(value);};ipcRenderer.on('conv:fileChanged',listener);
    void attachmentToken().then(token=>ipcRenderer.invoke('conv:observeFile',conversationId,path,token)).then((value:{id:string;info:Snapshot['info']})=>{id=value.id;if(live){const newer=pending.get(id);pending.clear();apply(newer??{...value,sequence:0});}else void ipcRenderer.invoke('conv:stopFile',id);},()=>{if(live)onSnapshot({name:path,type:'file',available:false,reason:'File observation unavailable.'});});
    return ()=>{live=false;pending.clear();ipcRenderer.removeListener('conv:fileChanged',listener);if(id)void ipcRenderer.invoke('conv:stopFile',id);};
  },
  async conversationFile(conversationId:string,path:string,action:'stat'|'preview'|'reveal') {
    assertId(conversationId,'conversationId');assertString(path,'path',4096);assertChannel('conv:file');
    if(!['stat','preview','reveal'].includes(action))throw Error('IPC_ARG');
    return ipcRenderer.invoke('conv:file',conversationId,path,action,await attachmentToken());
  },
  async setConversationReasoning(conversationId:string,target:import('@muse-code-desktop/shared-contracts').ProviderModel,selection:import('@muse-code-desktop/shared-contracts').ReasoningSelection){
    assertId(conversationId,'conversationId');assertChannel('conv:reasoning');return ipcRenderer.invoke('conv:reasoning',conversationId,target,selection);
  },
  onEvent(
    channel: BridgeEventChannel,
    listener: (payload: unknown) => void,
  ): () => void {
    if (
      channel !== 'files:event' &&
      channel !== 'turn:event' &&
      channel !== 'provider:event' &&
      channel !== 'runtime:event' &&
      channel !== 'auth:event' &&
      channel !== 'close:confirm' &&
      channel !== 'persistence:flush' &&
      channel !== 'persistence:resume' &&
      channel !== 'plugin:event'
    ) {
      throw new Error(`IPC_DENIED: ${channel}`);
    }
    const wrapped = (_event: unknown, payload: unknown): void =>
      listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
};

export type MuseCodeApi = typeof api;

contextBridge.exposeInMainWorld('museCode', api);
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  installWindowCaptionInset(window, document, () => webFrame.getZoomFactor(), process.platform);
}
