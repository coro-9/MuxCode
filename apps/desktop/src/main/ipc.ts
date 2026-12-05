import {conversationCommit,conversationOperation} from './conversation-operation.js';
import {TASK_STOP_REQUESTED,type TrustedConversationAuthority} from './trusted-conversation-authority.js';
import {conversationListMetadata,assertRendererConversationPatch} from './conversation-api-minimization.js';
import {AttachmentScopes,validateAttachmentPatch} from './attachment-ownership.js';
import {registerScopedAttachmentIpc} from './scoped-attachment-ipc.js';
import {pdfService} from './pdf-service.js';
import {terminalTasks} from './terminal-tasks.js';
import {registerPdfIpc} from './pdf-ipc.js';
import { pickAttachmentFiles } from './attachment-picker.js';
import type { ReleaseFacts } from './release-facts.js';
// Zone C IPC handlers: file picker, host lifecycle, sessions, turns,
// projects, conversations, models, permissions, skills, runtime
// preparation, device-flow auth, settings. Sender/frame validated; model
// output never becomes a method name.

import type { Dialog, IpcMain, NativeImage, Shell } from 'electron';
import { nativeImage } from 'electron';
import { randomUUID } from 'node:crypto';
import {ConversationFileWatch} from './conversation-file-watch.js';
import { conversationFile } from './conversation-files.js';
import {cleanReasoning,isProviderId,reasoningFor,resolveReasoning,sameProviderScope} from '@muse-code-desktop/shared-contracts';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { arch, platform, release } from 'node:os';
import { join } from 'node:path';
import { ProviderCoordinator, ProviderFault, validateSkillSelections } from './providers/core.js';
import {commandsFor} from './providers/commands.js';
import { bindMetaRecovery } from './meta-resume.js';
import {
  ProviderConversations,
  registerProviderConversationIpc,
  canonicalWorkspace,
} from './providers/conversations.js';
import {
  isAllowedIpcMethod,
  sessionErrorInfo,
  type ApprovalPrompt,
  type AppPreferences,
  type AttachmentDescriptor,
  type AttachmentRetention,
  type AuthEvent,
  type AuthStatusReport,
  type AvatarCropRequest,
  type AvatarCropResult,
  type BrandOverrideInfo,
  type ChatMessage,
  type ConversationEntry,
  type ConversationUpdate,
  type HostStatusReport,
  type LocalProfile,
  type LoginResult,
  type MediaPublishRequest,
  type MediaPublishResult,
  type ModelCatalogReport,
  type NewSessionResult,
  type PermissionReport,
  type PreferencesPatch,
  type ProductPermission,
  type ProjectEntry,
  type ProjectUpdate,
  type RegistrySnapshot,
  type RuntimeStatusReport,
  type SessionUsageReport,
  type SkillDetail,
  type SkillListReport,
  type StagedAvatar,
  type StagedMediaSource,
  type SystemCheckItem,
  type TurnEvent,
} from '@muse-code-desktop/shared-contracts';
import {
  isAllowedExternalUrl,
  isAllowedWebUrl,
  redactSecrets,
} from '@muse-code-desktop/shared-contracts/safety';
import { AttachmentStore } from './attachments.js';
import {
  buildTurnInput,
  checkTurnBudget,
  type ImageAttachmentContent,
  type TextAttachmentContent,
} from './turn-input.js';
import { looksLikeAuthRevocation } from '@muse-code-desktop/domain/auth';
import {
  defaultPreferences,
  patchPreferences,
  validatePreferences,
} from '@muse-code-desktop/domain/preferences';
import {
  PROJECTLESS_PROJECT_ID,
  addConversation,
  addProject,
  blankRegistry,
  bulkSetConversationArchived,
  deleteConversation,
  isProjectColorToken,
  isProjectIconId,
  removeProject,
  setDraft,
  touchProject,
  updateConversation,
  rateResponse,
  updateProject,
  validateRegistry,
  visibleConversations,
  type ConversationPatch,
  type ProjectRegistry,
} from '@muse-code-desktop/domain/projects';
import {
  defaultProfile,
  isAvatarAssetId,
  migrateProfile,
  patchProfile,
  type LocalProfile as DomainProfile,
} from '@muse-code-desktop/domain/profile';
import {
  AVATAR_MAX_BYTES,
  AVATAR_PUBLISH_EDGE,
  BANNER_PUBLISH_HEIGHT,
  BANNER_PUBLISH_WIDTH,
  AvatarError,
  MEDIA_PUBLISH_MAX_BYTES,
  STAGED_SOURCE_MAX_EDGE,
  avatarAssetPath,
  dropStagedAvatar,
  isOwnedAvatarPath,
  mintAvatarAssetId,
  publishAvatarAsset,
  publishRasterAsset,
  readStagedAvatar,
  removeAvatarAsset,
  stageAvatarBytes,
  validateAvatarBytes,
  validateCropRect,
} from './avatar-assets.js';
import { listBrandOverrides } from './brand-overrides.js';
import { classifyWindowsPath, canonicalizeWindowsPath } from '@muse-code-desktop/path-mapper';
import {
  checkWindowsSandbox,
  nativeMuseSkillsArgs,
  nativeServeSandboxArgs,
  parseSkillsInspect,
  parseSkillsList,
} from '@muse-code-desktop/runtime-manager';
import type { AuthService } from './auth-service.js';
import {
  nativeInstallGuidance,
  resolveNativeMuseTarget,
  runCapture,
  type NativeMuseTarget,
} from './muse-target.js';
import type { HostService, HostStatus } from './host-service.js';
import {
  antiSuspendEffective,
  applyLoginItem,
  cleanNotifyConversationId,
  isLoginItemSupported,
  notifyContent,
  readLoginItem,
  routeNotify,
  wantedAntiSuspend,
  type AntiSuspendEffective,
  type LoginItemApp,
  type NotifyCategory,
  type WorkSnapshot,
} from './native-settings.js';

const ALLOWED = new Set<string>([
  'provider:commands', 'provider:commandResolve', 'conv:responseRating',
  'project:pickFolder',
  'project:listRecent',
  'project:add',
  'project:update',
  'project:remove',
  'session:new',
  'session:resume',
  'session:list',
  'session:usage',
  'conv:add',
  'conv:update',
  'turn:send',
  'turn:stop',
  'turn:retry',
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
  'profile:get',
  'profile:set',
  'avatar:pick',
  'avatar:crop',
  'avatar:cancel',
  'avatar:preview',
  'avatar:staged-url',
  'avatar:publish',
  'banner:preview',
  'diagnostics:exportBundle',
  'shell:openPath',
  'shell:openExternal',
  'conv:file',
  'conv:reasoning',
  'brand-overrides:list',
]);

export type MainEmit = (
  channel: 'turn:event' | 'auth:event' | 'terminal:changed',
  payload: TurnEvent | AuthEvent | {conversationId:string},
) => void;

export interface RepairDeps {
  /** Neutral working directory for the host child (Electron userData). */
  readonly stateDir: string;
}

export interface SettingsDeps {
  readonly loadPrefs: () => Promise<AppPreferences>;
  readonly savePrefs: (prefs: AppPreferences) => Promise<void>;
}

export interface RegistryDeps {
  readonly loadRegistry: () => Promise<ProjectRegistry>;
  readonly saveRegistry: (reg: ProjectRegistry) => Promise<void>;
}

export interface ProfileDeps {
  readonly loadProfile: () => Promise<DomainProfile>;
  readonly saveProfile: (profile: DomainProfile) => Promise<void>;
  /** App-owned avatar asset directory under userData. */
  readonly avatarDir: string;
  /** App-owned banner asset directory under userData. */
  readonly bannerDir: string;
}

/** Native capability bindings (UX3-09). Injected so portable tests and
 * reviewer harnesses can stub the OS surface; production passes the real
 * Electron app/Notification/power primitives from index.ts. */
export interface NativeDeps {
  readonly platform: string;
  readonly app: LoginItemApp;
  /** Show one OS banner; click focuses the existing window (safe fallback). */
  readonly showNotification: (
    title: string,
    body: string,
    silent: boolean,
  ) => void;
  readonly powerSupported: boolean;
  /** Current AC state; null when unknown (never assumed). */
  readonly readAcPower: () => boolean | null;
  /** Apply the wanted block state; owns exactly one blocker id. */
  readonly setAntiSuspend: (want: boolean) => void;
}

/** Latest renderer work snapshot (close guard + power owner). */
export interface WorkState extends WorkSnapshot {
  readonly visibleConversationId: string | null;
}

export function emptyWorkState(): WorkState {
  return {
    running: false,
    approvalPending: false,
    pendingSend: false,
    visibleConversationId: null,
  };
}

/** Ceiling for one official `muse skills` CLI invocation. */
const SKILLS_COMMAND_TIMEOUT_MS = 30_000;

export function registerIpcHandlers(
  ipcMain: IpcMain,
  dialog: Dialog,
  shell: Shell,
  host: HostService,
  auth: AuthService,
  appVersion: string,
  releaseFacts: ReleaseFacts,
  emit: MainEmit,
  repair: RepairDeps,
  settings: SettingsDeps,
  registry: RegistryDeps,
  profile: ProfileDeps,
  chrome?: { onPrefsSaved?: (prefs: AppPreferences) => void },
  native?: NativeDeps,
  providers?: ProviderCoordinator,
  /**
   * Session-scoped Eco MCP binding for NEW native Muse sessions (both the
   * legacy session:new path and any other direct host.openSession caller).
   * Resolves the official `config.mcpServers` value for a canonical
   * Windows project root, or null when Eco is OFF/unavailable (plain
   * sessions). Absent means Eco is unwired, never broken.
   */
  ecoMcp?: {
    serversFor(
      projectRoot: string,
      signal?: { initialRequest?: string },
    ): Promise<Record<string, import('./host-service.js').SessionMcpServerConfig> | null>;
  },
  conversationAuthority?: TrustedConversationAuthority,
): { prepareMuseRuntime:()=>Promise<HostStatusReport>;getWork: () => { known: boolean; work: WorkState }; getProviderConversations: () => ProviderConversations | null;getLegacyBinding:(owner:string,session:string)=>Promise<import('./trusted-cross-files.js').CrossDestination> } {
  // Latest renderer work snapshot for the close guard/power owner (UX3-09).
  // Never reported means unknown — close asks rather than assuming idle.
  let work: WorkState = emptyWorkState();
  let workReported = false;
  let providerConversations: ProviderConversations | null = null;
  const attachmentScopes=new AttachmentScopes(loadReg,e=>!!e.senderFrame&&e.senderFrame===e.sender?.mainFrame,sender=>fileWatches.stopOwner(sender),conversationAuthority ? (e,kind,id,project) => {
    return kind==='conversation'?conversationAuthority.assert(e,id):conversationAuthority.draftAttachment(e,project);
  } : undefined);

  // Approval waits observed main-side with their request times so the
  // power owner can apply the §26 idle grace without renderer polling.
  const pendingApprovals = new Map<string, number>();
  const legacyApprovalSessions=new Map<string,string>();
  const seenNotifyIds = new Set<string>();
  terminalTasks.subscribe(conversationId=>{if(attachmentScopes.visibleOwner()===conversationId)emit('terminal:changed',{conversationId});});
  ipcMain.handle('terminal:task',async(event,conversationId:unknown,token:unknown)=>{await attachmentScopes.capture(event,token,conversationId);return terminalTasks.latest(conversationId as string);});
  ipcMain.handle('terminal:tasks',async(event,conversationId:unknown,token:unknown,versions:unknown)=>{await attachmentScopes.capture(event,token,conversationId);if(versions!==undefined&&(!versions||typeof versions!=='object'||Object.entries(versions).length>6||Object.values(versions).some(v=>!Number.isSafeInteger(v))))throw Error('IPC_ARG');return terminalTasks.list(conversationId as string,versions as Record<string,number>|undefined);});
  const legacyProjects = new Map<string, string>();
  const legacyOwners = new Map<string, string>();
  const skillPreparationStops=new Map<string,{cancelled:boolean}>();
  providers?.subscribe((e) => {
    if (e.type === 'approval') pendingApprovals.set(e.approval.id, Date.now());
    else if (e.type === 'approval-resolved')
      pendingApprovals.delete(e.approvalId);
    void refreshPowerOwner();
  });

  async function currentPrefs(): Promise<AppPreferences> {
    try {
      return validatePreferences(await settings.loadPrefs());
    } catch {
      return defaultPreferences();
    }
  }

  function powerActivity(now: number): {
    running: boolean;
    approvalWaiting: boolean;
    approvalIdleMs: number;
  } {
    const rendererWait = workReported && work.approvalPending;
    const mainWait = pendingApprovals.size > 0;
    const oldest =
      pendingApprovals.size === 0 ? 0 : Math.min(...pendingApprovals.values());
    return {
      running:
        (workReported && work.running) || (providers?.hasWork() ?? false),
      approvalWaiting: rendererWait || mainWait,
      approvalIdleMs: mainWait ? Math.max(0, now - oldest) : 0,
    };
  }

  async function refreshPowerOwner(): Promise<void> {
    if (!native) {
      return;
    }
    try {
      const prefs = await currentPrefs();
      let ac: boolean | null = null;
      try {
        ac = native.readAcPower();
      } catch {
        ac = null;
      }
      native.setAntiSuspend(
        wantedAntiSuspend(
          prefs.antiSuspend === 'ac-only',
          { supported: native.powerSupported, acPower: ac },
          powerActivity(Date.now()),
        ),
      );
    } catch {
      // Power ownership must never break settings or turns.
    }
  }

  // Approval prompts own a typed lane on turn:event for their whole life:
  // requested when the host asks, resolved when anybody answers.
  host.setApprovalSink({
    requested: (sessionId, approval: ApprovalPrompt) => {
      pendingApprovals.set(approval.approvalId, Date.now());
      legacyApprovalSessions.set(approval.approvalId,sessionId);
      const observedTask=terminalTasks.taskForSession(sessionId);if(observedTask)terminalTasks.approval(observedTask,sessionId,false,approval.approvalId);
      void refreshPowerOwner();
      emit('turn:event', { type: 'approval:requested', sessionId, approval });
      // MuxBot-owned Muse sessions have no conversation row, so the legacy
      // lane cannot surface their approvals. Forward into the provider
      // adapter's live turn sink — ProviderCoordinator re-mints the request
      // as a run-scoped event the owning invocation can action. Internal-only
      // keeps conversation-bound sessions on the one legacy lane.
      if (providers?.isInternalRuntimeSession(sessionId))
        providers.adapter('muse').approvalRequested?.(sessionId, approval);
    },
    resolved: (sessionId, approvalId, choiceId) => {
      pendingApprovals.delete(approvalId);
      legacyApprovalSessions.delete(approvalId);
      const observedTask=terminalTasks.taskForSession(sessionId);if(observedTask)terminalTasks.approval(observedTask,sessionId,true,approvalId);
      void refreshPowerOwner();
      emit('turn:event', {
        type: 'approval:resolved',
        sessionId,
        approvalId,
        choiceId,
      });
      if (providers?.isInternalRuntimeSession(sessionId))
        providers.adapter('muse').approvalResolved?.(sessionId, approvalId);
    },
  });

  ipcMain.handle('project:pickFolder', async (event) => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (r.canceled || r.filePaths.length === 0) return null;
    return r.filePaths[0] ?? null;
  });

  // ── Settings (durable startup) ────────────────────────────────────────────
  ipcMain.handle('settings:get', async (event): Promise<AppPreferences> => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    try {
      return validatePreferences(await settings.loadPrefs());
    } catch {
      return defaultPreferences();
    }
  });

  ipcMain.handle(
    'settings:set',
    async (event, patch: unknown): Promise<AppPreferences> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
        throw new Error('IPC_ARG: patch');
      }
      let current: AppPreferences;
      try {
        current = validatePreferences(await settings.loadPrefs());
      } catch {
        current = defaultPreferences();
      }
      const next = patchPreferences(current, patch as PreferencesPatch);
      await settings.savePrefs(next);
      // Window-chrome presentation sync (V2 §12): same channel, same payload,
      // no new IPC — the existing theme-change path repaints overlay colors.
      try {
        chrome?.onPrefsSaved?.(next);
      } catch {
        // Presentation-only; the saved prefs stand regardless.
      }
      void refreshPowerOwner();
      return next;
    },
  );

  // ── Native settings (UX3-09: genuine capability + readback) ─────────────────
  ipcMain.handle('native:getState', async (event) => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    const platform = native?.platform ?? process.platform;
    const login = native
      ? readLoginItem(native.app, platform)
      : {
          supported: isLoginItemSupported(platform),
          effective: null as boolean | null,
        };
    const prefs = await currentPrefs();
    let effective: AntiSuspendEffective = 'inactive';
    let powerSupported = false;
    if (native) {
      powerSupported = native.powerSupported;
      let ac: boolean | null = null;
      try {
        ac = native.readAcPower();
      } catch {
        ac = null;
      }
      effective = antiSuspendEffective(
        prefs.antiSuspend === 'ac-only',
        { supported: native.powerSupported, acPower: ac },
        powerActivity(Date.now()),
      );
    }
    return {
      loginItemSupported: login.supported,
      loginItemEffective: login.effective,
      antiSuspendEffective: effective,
      powerSupported,
      traySupported: (native?.platform ?? process.platform) === 'win32',
      // Display-only switch readback (MUXCODE_LIVE_PROGRESS=0 disables ONLY
      // the live-progress projection — never execution or receipts).
      liveProgress: process.env.MUXCODE_LIVE_PROGRESS !== '0',
    };
  });

  ipcMain.handle('native:setLoginItem', async (event, want: unknown) => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    if (typeof want !== 'boolean') throw new Error('IPC_ARG: want');
    if (!native) {
      return { ok: false, effective: null as boolean | null };
    }
    const applied = applyLoginItem(native.app, native.platform, want);
    // Success is the OS readback matching the request — never the
    // preference write. The stored pref follows confirmed reality.
    const ok = applied.ok && applied.effective === want;
    if (ok) {
      try {
        const current = await currentPrefs();
        await settings.savePrefs({ ...current, launchAtLogin: want });
      } catch {
        return { ok: false, effective: applied.effective };
      }
      void refreshPowerOwner();
    }
    return { ok, effective: applied.effective };
  });

  ipcMain.handle('notify:emit', async (event, req: unknown) => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    if (!native) {
      return { shown: false, reason: 'unsupported' as const };
    }
    const r = (typeof req === 'object' && req !== null ? req : {}) as Record<
      string,
      unknown
    >;
    const category: NotifyCategory | null =
      r.category === 'approval' ||
      r.category === 'completed' ||
      r.category === 'failure'
        ? r.category
        : null;
    const conversationId = cleanNotifyConversationId(r.conversationId);
    const eventId =
      typeof r.eventId === 'string' &&
      r.eventId !== '' &&
      r.eventId.length <= 256
        ? r.eventId
        : null;
    if (
      category === null ||
      conversationId === null ||
      eventId === null ||
      typeof r.focusedSameView !== 'boolean'
    ) {
      throw new Error('IPC_ARG: req');
    }
    const scope =
      typeof r.scopeLabel === 'string' && r.scopeLabel.trim() !== ''
        ? r.scopeLabel.trim().slice(0, 120)
        : null;
    const prefs = await currentPrefs();
    const verdict = routeNotify(
      { category, conversationId, focusedSameView: r.focusedSameView },
      {
        approval: prefs.notifications.approval,
        completed: prefs.notifications.completed,
        failure: prefs.notifications.failure,
        suppressWhenFocused: prefs.notifySuppressWhenFocused,
        sound: prefs.notifySound,
        privat: prefs.notifyPrivate,
      },
      seenNotifyIds,
      eventId,
    );
    if (verdict.kind === 'drop') {
      return { shown: false, reason: verdict.reason };
    }
    seenNotifyIds.add(eventId);
    if (seenNotifyIds.size > 500) {
      const oldest = seenNotifyIds.values().next();
      if (!oldest.done) {
        seenNotifyIds.delete(oldest.value);
      }
    }
    const content = notifyContent(category, prefs.notifyPrivate, scope);
    try {
      native.showNotification(content.title, content.body, !prefs.notifySound);
    } catch {
      return { shown: false, reason: 'unsupported' as const };
    }
    return { shown: true };
  });

  ipcMain.handle('work:report', async (event, state: unknown) => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    const s = (
      typeof state === 'object' && state !== null ? state : {}
    ) as Record<string, unknown>;
    const bool = (v: unknown): boolean => v === true;
    const visible =
      s.visibleConversationId === null ||
      typeof s.visibleConversationId === 'string'
        ? (s.visibleConversationId as string | null)
        : null;
    const previousVisible=work.visibleConversationId;
    work = {
      running: bool(s.running),
      approvalPending: bool(s.approvalPending),
      pendingSend: bool(s.pendingSend),
      visibleConversationId: visible,
    };
    workReported = true;
    if(visible&&visible!==previousVisible)emit('terminal:changed',{conversationId:visible});
    void refreshPowerOwner();
  });

  // ── Local profile + avatar assets (UX3 §§08-09) ───────────────────────────
  // Non-secret per-device personalization. Main re-validates every field;
  // renderer drafts are never trusted. Auth/session owners untouched.
  async function loadProfileSafe(): Promise<DomainProfile> {
    try {
      return migrateProfile(await profile.loadProfile());
    } catch {
      return defaultProfile();
    }
  }

  ipcMain.handle('profile:get', async (event): Promise<LocalProfile> => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    return loadProfileSafe();
  });

  // ── Local review brand overrides (beta.13.0 final) ──────────────────────
  // Exact official marks pending vendor approval live under the profile data
  // root — outside app.asar — and cross the bridge as data: URLs only.
  ipcMain.handle(
    'brand-overrides:list',
    async (event): Promise<Record<string, BrandOverrideInfo>> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      return listBrandOverrides(repair.stateDir);
    },
  );

  ipcMain.handle(
    'profile:set',
    async (event, patch: unknown): Promise<LocalProfile> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
        throw new Error('IPC_ARG: patch');
      }
      const current = await loadProfileSafe();
      const next = patchProfile(current, patch);
      const oldAsset =
        current.avatar.kind === 'asset' ? current.avatar.assetId : null;
      const newAsset =
        next.avatar.kind === 'asset' ? next.avatar.assetId : null;
      const oldBanner = current.bannerAssetId;
      const newBanner = next.bannerAssetId;
      await profile.saveProfile(next);
      // Atomic replacement: the old unreferenced APP-OWNED avatar goes;
      // the user's original file is never touched (it was only read).
      if (oldAsset !== null && oldAsset !== newAsset) {
        try {
          removeAvatarAsset(profile.avatarDir, oldAsset);
        } catch {
          // Best-effort cleanup; the profile save stands regardless.
        }
      }
      if (oldBanner !== null && oldBanner !== newBanner) {
        try {
          removeAvatarAsset(profile.bannerDir, oldBanner);
        } catch {
          // Best-effort cleanup; the profile save stands regardless.
        }
      }
      return next;
    },
  );

  /** Decode guard: headers first, decoded size must match the probe. */
  function decodeChecked(
    bytes: Uint8Array,
    width: number,
    height: number,
  ): NativeImage {
    const img = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (img.isEmpty())
      throw new AvatarError(
        'AVATAR_TRUNCATED',
        'the image could not be decoded',
      );
    const decoded = img.getSize();
    if (decoded.width !== width || decoded.height !== height) {
      throw new AvatarError(
        'AVATAR_TRUNCATED',
        'decoded size differs from image headers',
      );
    }
    return img;
  }

  function boundedPreviewUrl(img: NativeImage): string {
    const size = img.getSize();
    const scale = Math.min(1, 512 / Math.max(size.width, size.height));
    const preview =
      scale < 1
        ? img.resize({
            width: Math.max(1, Math.floor(size.width * scale)),
            height: Math.max(1, Math.floor(size.height * scale)),
          })
        : img;
    return preview.toDataURL();
  }

  ipcMain.handle(
    'avatar:pick',
    async (event): Promise<StagedAvatar | { cancelled: true }> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      const picked = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: [
          { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
        ],
      });
      const chosen = picked.canceled ? null : (picked.filePaths[0] ?? null);
      if (chosen === null) return { cancelled: true };
      let size = 0;
      try {
        size = statSync(chosen).size;
      } catch {
        throw new AvatarError(
          'AVATAR_TYPE',
          'the chosen file could not be read',
        );
      }
      if (size <= 0 || size > AVATAR_MAX_BYTES) {
        throw new AvatarError(
          'AVATAR_TOO_LARGE',
          'images are limited to 5 MiB',
        );
      }
      const bytes = new Uint8Array(
        readFileSync(chosen).subarray(0, AVATAR_MAX_BYTES + 1),
      );
      const validation = validateAvatarBytes(bytes);
      const stagedId = stageAvatarBytes(profile.avatarDir, bytes);
      const previewUrl = boundedPreviewUrl(
        decodeChecked(bytes, validation.width, validation.height),
      );
      return {
        stagedId,
        previewUrl,
        width: validation.width,
        height: validation.height,
      };
    },
  );

  function readCropRequest(req: unknown): {
    stagedId: string;
    rect: { x: number; y: number; size: number };
  } {
    if (typeof req !== 'object' || req === null || Array.isArray(req)) {
      throw new Error('IPC_ARG: request');
    }
    const r = req as Record<string, unknown>;
    if (
      typeof r.stagedId !== 'string' ||
      r.stagedId.length === 0 ||
      r.stagedId.length > 64
    ) {
      throw new Error('IPC_ARG: stagedId');
    }
    if (typeof r.rect !== 'object' || r.rect === null)
      throw new Error('IPC_ARG: rect');
    const q = r.rect as Record<string, unknown>;
    for (const k of ['x', 'y', 'size'] as const) {
      if (typeof q[k] !== 'number' || !Number.isFinite(q[k] as number)) {
        throw new Error(`IPC_ARG: rect.${k}`);
      }
    }
    return {
      stagedId: r.stagedId,
      rect: { x: q.x as number, y: q.y as number, size: q.size as number },
    };
  }

  ipcMain.handle(
    'avatar:crop',
    async (event, req: unknown): Promise<AvatarCropResult> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      const { stagedId, rect } = readCropRequest(req);
      const bytes = readStagedAvatar(profile.avatarDir, stagedId);
      if (bytes === null) {
        throw new AvatarError(
          'AVATAR_TYPE',
          'the staged image expired; pick the image again',
        );
      }
      const validation = validateAvatarBytes(bytes);
      const crop = validateCropRect(rect, validation.width, validation.height);
      const out = decodeChecked(bytes, validation.width, validation.height)
        .crop({ x: crop.x, y: crop.y, width: crop.size, height: crop.size })
        .resize({ width: AVATAR_PUBLISH_EDGE, height: AVATAR_PUBLISH_EDGE });
      const pngBytes = new Uint8Array(out.toPNG());
      const assetId = mintAvatarAssetId();
      publishAvatarAsset(profile.avatarDir, assetId, pngBytes);
      dropStagedAvatar(profile.avatarDir, stagedId);
      return { assetId, previewUrl: out.toDataURL() };
    },
  );

  ipcMain.handle(
    'avatar:cancel',
    async (event, req: unknown): Promise<void> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      if (typeof req !== 'object' || req === null)
        throw new Error('IPC_ARG: request');
      const stagedId = (req as Record<string, unknown>).stagedId;
      if (typeof stagedId !== 'string' || stagedId.length > 64)
        throw new Error('IPC_ARG: stagedId');
      dropStagedAvatar(profile.avatarDir, stagedId);
    },
  );

  /** Full-resolution staged source for the canvas crop editor: re-validates
   * the staged file, then hands back a bounded (≤2048px) data URL. */
  ipcMain.handle(
    'avatar:staged-url',
    async (event, req: unknown): Promise<StagedMediaSource> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      if (typeof req !== 'object' || req === null)
        throw new Error('IPC_ARG: request');
      const stagedId = (req as Record<string, unknown>).stagedId;
      if (typeof stagedId !== 'string' || stagedId.length > 64)
        throw new Error('IPC_ARG: stagedId');
      const bytes = readStagedAvatar(profile.avatarDir, stagedId);
      if (bytes === null) {
        throw new AvatarError(
          'AVATAR_TYPE',
          'the staged image expired; pick the image again',
        );
      }
      const validation = validateAvatarBytes(bytes);
      const img = decodeChecked(bytes, validation.width, validation.height);
      const size = img.getSize();
      const scale = Math.min(
        1,
        STAGED_SOURCE_MAX_EDGE / Math.max(size.width, size.height),
      );
      const out =
        scale < 1
          ? img.resize({
              width: Math.max(1, Math.round(size.width * scale)),
              height: Math.max(1, Math.round(size.height * scale)),
            })
          : img;
      const dims = out.getSize();
      return {
        stagedId,
        dataUrl: out.toDataURL(),
        width: dims.width,
        height: dims.height,
      };
    },
  );

  function readPublishRequest(req: unknown): MediaPublishRequest {
    if (typeof req !== 'object' || req === null || Array.isArray(req)) {
      throw new Error('IPC_ARG: request');
    }
    const r = req as Record<string, unknown>;
    if (
      typeof r.stagedId !== 'string' ||
      r.stagedId.length === 0 ||
      r.stagedId.length > 64
    ) {
      throw new Error('IPC_ARG: stagedId');
    }
    if (r.target !== 'avatar' && r.target !== 'banner') {
      throw new Error('IPC_ARG: target');
    }
    const png =
      r.png instanceof Uint8Array
        ? r.png
        : Array.isArray(r.png)
          ? new Uint8Array(r.png as number[])
          : null;
    if (png === null || png.byteLength === 0) throw new Error('IPC_ARG: png');
    if (png.byteLength > MEDIA_PUBLISH_MAX_BYTES) {
      throw new AvatarError('AVATAR_TOO_LARGE', 'composited output too large');
    }
    for (const k of ['outWidth', 'outHeight'] as const) {
      if (typeof r[k] !== 'number' || !Number.isInteger(r[k]) || (r[k] as number) <= 0) {
        throw new Error(`IPC_ARG: ${k}`);
      }
    }
    return {
      stagedId: r.stagedId,
      png,
      outWidth: r.outWidth as number,
      outHeight: r.outHeight as number,
      target: r.target,
    };
  }

  /** Publish a renderer-composited crop (pan/zoom/rotate already applied in
   * the canvas bytes). Main re-validates the staged source still exists,
   * verifies the PNG actually decodes to the DECLARED contract size, then
   * publishes atomically into the target-owned asset dir. */
  ipcMain.handle(
    'avatar:publish',
    async (event, req: unknown): Promise<MediaPublishResult> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      const { stagedId, png, outWidth, outHeight, target } =
        readPublishRequest(req);
      const expectW =
        target === 'avatar' ? AVATAR_PUBLISH_EDGE : BANNER_PUBLISH_WIDTH;
      const expectH =
        target === 'avatar' ? AVATAR_PUBLISH_EDGE : BANNER_PUBLISH_HEIGHT;
      if (outWidth !== expectW || outHeight !== expectH) {
        throw new AvatarError(
          'AVATAR_DIMENSIONS',
          `declared ${outWidth}x${outHeight} does not match the ${target} contract`,
        );
      }
      if (readStagedAvatar(profile.avatarDir, stagedId) === null) {
        throw new AvatarError(
          'AVATAR_TYPE',
          'the staged image expired; pick the image again',
        );
      }
      // Decode-guard the composited PNG before publish (dimension probe is
      // enforced inside publishRasterAsset; native decode catches truncation).
      const img = nativeImage.createFromBuffer(Buffer.from(png));
      if (img.isEmpty()) {
        throw new AvatarError(
          'AVATAR_TRUNCATED',
          'composited output could not be decoded',
        );
      }
      const dir = target === 'avatar' ? profile.avatarDir : profile.bannerDir;
      const assetId = mintAvatarAssetId();
      publishRasterAsset(dir, assetId, png, expectW, expectH);
      dropStagedAvatar(profile.avatarDir, stagedId);
      const preview = img.resize({
        width: Math.min(expectW, 512),
        height: Math.round(expectH * (Math.min(expectW, 512) / expectW)),
      });
      return { assetId, previewUrl: preview.toDataURL() };
    },
  );

  ipcMain.handle(
    'banner:preview',
    async (event, assetId: unknown): Promise<string> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      if (!isAvatarAssetId(assetId)) throw new Error('IPC_ARG: assetId');
      const path = avatarAssetPath(profile.bannerDir, assetId);
      if (!isOwnedAvatarPath(profile.bannerDir, path))
        throw new Error('IPC_ARG: assetId');
      const img = nativeImage.createFromPath(path);
      if (img.isEmpty())
        throw new AvatarError('AVATAR_TYPE', 'the banner asset is missing');
      return img.resize({ width: 512, height: 128 }).toDataURL();
    },
  );

  ipcMain.handle(
    'avatar:preview',
    async (event, assetId: unknown): Promise<string> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      if (!isAvatarAssetId(assetId)) throw new Error('IPC_ARG: assetId');
      const path = avatarAssetPath(profile.avatarDir, assetId);
      if (!isOwnedAvatarPath(profile.avatarDir, path))
        throw new Error('IPC_ARG: assetId');
      const img = nativeImage.createFromPath(path);
      if (img.isEmpty())
        throw new AvatarError('AVATAR_TYPE', 'the avatar asset is missing');
      return img
        .resize({ width: AVATAR_PUBLISH_EDGE, height: AVATAR_PUBLISH_EDGE })
        .toDataURL();
    },
  );

  // ── Projects & conversations ──────────────────────────────────────────────
  async function loadReg(): Promise<ProjectRegistry> {
    try {
      return validateRegistry(await registry.loadRegistry());
    } catch {
      return blankRegistry();
    }
  }
  const fileWatches=new ConversationFileWatch(loadReg,(owner,id)=>attachmentScopes.visibleOwner(owner)===id,undefined,[repair.stateDir]);const watchedOwners=new Set<number>();
  ipcMain.handle('conv:observeFile',async(event,id:unknown,path:unknown,token:unknown)=>{const view=await attachmentScopes.capture(event,token,id);if(!event.senderFrame)throw Error('IPC_SENDER');assertId(id,'conversationId');assertString(path,'path',4096);const sender=event.sender;
    if(!watchedOwners.has(sender.id)){watchedOwners.add(sender.id);sender.once('destroyed',()=>{fileWatches.stopOwner(sender.id);watchedOwners.delete(sender.id);});sender.on('did-start-navigation',()=>fileWatches.stopOwner(sender.id));}
    const current=()=>{try{attachmentScopes.current(view.context);return true;}catch{return false;}};return fileWatches.start(sender.id,id,path,v=>{if(current()&&!sender.isDestroyed())sender.send('conv:fileChanged',v);},current);});
  ipcMain.handle('conv:stopFile',(event,id:unknown)=>{if(!event.senderFrame)throw Error('IPC_SENDER');assertId(id,'subscriptionId');fileWatches.stop(event.sender.id,id);});
  ipcMain.handle('conv:file',async(event,id:unknown,path:unknown,action:unknown,token:unknown)=>{
    const fileScope=await attachmentScopes.capture(event,token,id);
    if(!event.senderFrame)throw Error('IPC_SENDER');assertId(id,'conversationId');attachmentScopes.current(fileScope.context);
    if(typeof path!=='string'||!path||path.length>4096||!['stat','preview','reveal'].includes(String(action)))throw Error('IPC_ARG');
    const result=await conversationFile(await loadReg(),id,path,action as 'stat'|'preview'|'reveal',target=>{attachmentScopes.current(fileScope.context);shell.showItemInFolder(target);},[repair.stateDir],()=>{attachmentScopes.current(fileScope.context);});attachmentScopes.current(fileScope.context);return result;
  });
  ipcMain.handle('conv:reasoning',async(event,id:unknown,target:import('@muse-code-desktop/shared-contracts').ProviderModel,selection:unknown)=>{
    if(!event.senderFrame||!providers)throw Error('IPC_SENDER');assertId(id,'conversationId');
    if(!target||!isProviderId(target.providerId))throw Error('REASONING_OWNER');
    const selected=cleanReasoning({...target,selection});if(!selected)throw Error('REASONING_VALUE');
    const adapter=providers.adapter(target.providerId),scope=adapter.connection();
    if(scope.state!=='connected'||!sameProviderScope(scope,target))throw Error('REASONING_STALE');
    const models=await adapter.models(),model=models.find(m=>m.modelId===target.modelId&&sameProviderScope(m,target));
    if(!model||!sameProviderScope(adapter.connection(),target))throw Error('REASONING_STALE');resolveReasoning(model.reasoning,selected.selection);
    const reg=await loadReg(),conv=reg.conversations.find(c=>c.id===id);
    if(!conv||conv.localBackend||(conv.provider?conv.provider.providerId!==target.providerId||conv.provider.connectionId!==target.connectionId||conv.provider.accountId!==target.accountId||conv.provider.modelId!==target.modelId:target.providerId!=='muse'))throw Error('REASONING_OWNER');
    if(!conv.provider){const session=[...legacyOwners.entries()].find(([,owner])=>owner===id)?.[0];if(!session||(await host.modelCatalog(session)).effectiveModelId!==target.modelId)throw Error('REASONING_STALE');}
    const next=updateConversation(reg,id,{reasoning:selected});await registry.saveRegistry(next);return next.conversations.find(c=>c.id===id)!;
  });

  ipcMain.handle(
    'project:listRecent',
    async (event): Promise<RegistrySnapshot> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      const reg = await loadReg();
      return {
        projects: reg.projects,
        conversations: reg.conversations,
        drafts: reg.drafts,
        draftRevisions: reg.draftRevisions,
      };
    },
  );

  ipcMain.handle(
    'project:add',
    async (
      event,
      windowsPath: unknown,
      label: unknown,
    ): Promise<ProjectEntry> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertString(windowsPath, 'windowsPath', 32_767);
      if (label !== undefined && label !== null)
        assertString(label, 'label', 256);
      // Only local drive folders can become chat projects: UNC/relative/URL
      // inputs fail here, before any host contact.
      if (classifyWindowsPath(windowsPath) !== 'drive') {
        throw new Error(
          'PROJECT_ADD_UNSUPPORTED: only local drive folders are supported',
        );
      }
      const reg = await loadReg();
      const { registry: next, project } = addProject(
        reg,
        windowsPath,
        typeof label === 'string' ? label : undefined,
      );
      await registry.saveRegistry(next);
      return project;
    },
  );

  ipcMain.handle(
    'project:update',
    async (event, id: unknown, patch: unknown): Promise<ProjectEntry> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(id, 'id');
      const update = readProjectUpdate(patch);
      const reg = await loadReg();
      const next = updateProject(reg, id, update);
      await registry.saveRegistry(next);
      const entry = next.projects.find((p) => p.id === id);
      if (!entry) throw new Error(`PROJECT_UNKNOWN: ${id}`);
      return entry;
    },
  );

  ipcMain.handle(
    'project:remove',
    async (event, id: unknown): Promise<void> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(id, 'id');
      const reg = await loadReg();
      const { registry: next } = removeProject(reg, id);
      await registry.saveRegistry(next);
    },
  );

  ipcMain.handle(
    'project:probe',
    async (event, id: unknown): Promise<{ exists: boolean }> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(id, 'id');
      const reg = await loadReg();
      const entry = reg.projects.find((p) => p.id === id);
      if (!entry) throw new Error(`PROJECT_UNKNOWN: ${id}`);
      // Windows-side existence only: engine openability is proven separately
      // at session open, so this verdict distinguishes "folder deleted" (locate
      // or keep offline) from "engine cannot open it" (retry/repair).
      return { exists: existsSync(entry.windowsPath) };
    },
  );

  ipcMain.handle(
    'session:list',
    async (
      event,
      projectId: unknown,
    ): Promise<readonly import('@muse-code-desktop/shared-contracts').ConversationListEntry[]> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(projectId, 'projectId');
      const reg = await loadReg();
      return conversationListMetadata(visibleConversations(reg, projectId, true));
    },
  );

  ipcMain.handle(
    'conv:add',
    async (
      event,
      projectId: unknown,
      title: unknown,
      draft?: unknown,
    ): Promise<ConversationEntry> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(projectId, 'projectId');
      if (title !== undefined && title !== null)
        assertString(title, 'title', 256);
      // beta.13.1 (F01): first-send durability — the accepted user text is
      // persisted as the conversation's draft in the SAME registry write, so
      // the row is never a UI-only/empty ghost between creation and binding.
      // Attachment-only first sends legitimately have no text draft.
      if (draft !== undefined && draft !== null && (typeof draft !== 'string' || draft.length > 100_000))
        throw new Error('IPC_ARG: draft');
      const reg = await loadReg();
      const { registry: created, conversation } = addConversation(
        reg,
        projectId,
        typeof title === 'string' ? title : undefined,
      );
      const next =
        typeof draft === 'string' && draft !== ''
          ? setDraft(created, conversation.id, draft)
          : created;
      await registry.saveRegistry(next);
      return conversation;
    },
  );

  ipcMain.handle(
    'conv:update',
    async (event, id: unknown, patch: unknown): Promise<ConversationEntry> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(id, 'id');
      assertRendererConversationPatch(patch);
      const update = readConversationUpdate(patch);
      let reg = await loadReg();
      if (update.messages && reg.conversations.find(c => c.id === id)?.messages.some(m => m.localOnlyHistory)) {
        throw new Error('Use the current turn to save messages in this chat. Earlier history stays on this device.');
      }
      if (update.attachments) {
        const current = reg.conversations.find(c => c.id === id);
        validateAttachmentPatch(id, current?.attachments ?? [], update.attachments, attachments());
      }
      if (update.draft !== undefined) {
        reg = setDraft(reg, id, update.draft, update.draftRevision);
      }
      const convPatch: ConversationPatch = {
        title: update.title,
        pinned: update.pinned,
        archived: update.archived,
        messages: update.messages,
        attachments: update.attachments,
        lastReadAt: update.lastReadAt,
      };
      reg = updateConversation(reg, id, convPatch);
      await registry.saveRegistry(reg);
      const entry = reg.conversations.find((c) => c.id === id);
      if (!entry) throw new Error(`CONVERSATION_UNKNOWN: ${id}`);
      return entry;
    },
  );

  ipcMain.handle('conv:remove', async (event, id: unknown): Promise<void> => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    assertId(id, 'id');
    const reg = await loadReg();
    const { registry: next } = deleteConversation(reg, id);
    await registry.saveRegistry(next);
  });

  ipcMain.handle(
    'conv:bulkArchive',
    async (
      event,
      ids: unknown,
      archived: unknown,
    ): Promise<{ count: number }> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      if (
        !Array.isArray(ids) ||
        ids.length === 0 ||
        ids.length > 5000 ||
        ids.some(
          (v) => typeof v !== 'string' || v.length === 0 || v.length > 256,
        )
      ) {
        throw new Error('IPC_ARG: ids');
      }
      if (typeof archived !== 'boolean') throw new Error('IPC_ARG: archived');
      const reg = await loadReg();
      const { registry: next, count } = bulkSetConversationArchived(
        reg,
        ids,
        archived,
      );
      await registry.saveRegistry(next);
      return { count };
    },
  );

  // ── Projectless general chat (neutral sandbox under userData) ──────────
  // New Chat creates conversations with no Project entry. Cloud provider
  // sessions still need a working directory, so they bind to this neutral
  // directory: no project content is exposed and no project is created.
  async function generalChatDir(): Promise<string> {
    const dir = join(repair.stateDir, 'general-chat');
    await mkdir(dir, { recursive: true });
    return dir;
  }
  // ── Text attachments (app-owned store under userData, never /tmp) ────────
  let attachStore: AttachmentStore | null = null;
  const attachments = (): AttachmentStore => {
    if (!attachStore) {
      attachStore = new AttachmentStore(bytes => !nativeImage.createFromBuffer(Buffer.from(bytes)).isEmpty(),pdfService.read);
      attachStore.init(join(repair.stateDir, 'attachments'));
    }
    return attachStore;
  };
  ipcMain.handle('conv:responseRating',async(_event,id:unknown,messageId:unknown,rating:unknown)=>{
    assertString(id,'conversationId',256);assertString(messageId,'messageId',256);
    if(rating!==null&&rating!=='positive'&&rating!=='negative')throw Error('Invalid response rating');
    const next=rateResponse(await loadReg(),id,messageId,rating);await registry.saveRegistry(next);return next.conversations.find(c=>c.id===id)!;
  });
  if (providers) {
    const conversations=new ProviderConversations(providers,loadReg,registry.saveRegistry,attachments,generalChatDir);
    providerConversations = conversations;
    registerProviderConversationIpc(ipcMain,conversations);
    const commands=commandsFor(providers);
    const commandContext=async(id:unknown,sessionId:unknown):Promise<import('@muse-code-desktop/shared-contracts').CommandContext>=>{
      assertString(id,'conversationId',256);assertString(sessionId,'sessionId',256);
      const c=(await loadReg()).conversations.find(c=>c.id===id);if(!c || c.localBackend)throw new ProviderFault('stale-binding');
      if(c.provider){const b=conversations.binding(id,sessionId);return {...b,conversationId:id};}
      if(legacyOwners.get(sessionId)!==id)throw new ProviderFault('stale-binding');
      const scope=providers.adapter('muse').connection(),catalog=await host.modelCatalog(sessionId);
      if(!catalog.effectiveModelId)throw new ProviderFault('unavailable');
      return {...scope,conversationId:id,sessionId,modelId:catalog.effectiveModelId};
    };
    ipcMain.handle('provider:commands',async(_e,id:unknown,sessionId:unknown)=>commands.snapshot(await commandContext(id,sessionId)));
    ipcMain.handle('provider:commandResolve',async(_e,request:import('@muse-code-desktop/shared-contracts').CommandRequest)=>{
      if(!request?.context)throw new ProviderFault('invalid-input');
      const current=await commandContext(request.context.conversationId,request.context.sessionId);
      // Check the received snapshot before refresh, then re-resolve against the
      // official canonical Skills reader. No arbitrary command text is executed.
      commands.resolve(request,current);
      if(request.commandId.includes(':skill:'))await commands.refresh(current.providerId);
      return commands.resolve(request,await commandContext(current.conversationId,current.sessionId));
    });
  }

  registerScopedAttachmentIpc(ipcMain,attachments,attachmentScopes,dialog,registry.saveRegistry,repair.stateDir);

  ipcMain.handle(
    'runtime:status',
    async (event): Promise<RuntimeStatusReport> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      return buildRuntimeReport(host, auth, appVersion, releaseFacts);
    },
  );

  // Prepare (or repair) the official engine: native Windows Muse is the
  // ONLY Meta backend. No WSL fallback: a missing install surfaces
  // truthful install guidance (NATIVE_NOT_INSTALLED) instead.
  let preparingMuse: Promise<HostStatusReport> | null = null;
  async function prepareMuse(): Promise<HostStatusReport> {
    const epoch=host.startEpoch();
    const native = await resolveNativeMuseTarget().catch(() => null);
    if (!native) {
      return {
        state: 'failed',
        diagnosticsCode: 'NATIVE_NOT_INSTALLED',
        detail: nativeInstallGuidance(),
      };
    }
    let serve: { exe: string; args: readonly string[] };
    let sandboxNote = '';
    try {
      // ME-01 (beta.13.17): sandbox-aware posture. Ready sandbox keeps the
      // default; setup_required (sandbox users not ready) falls back to the
      // documented --disable-sandbox flag. Never runs setup, never elevates,
      // never touches approvals/cwd/ownership (all enforced elsewhere).
      const sandbox = checkWindowsSandbox(native.museExe);
      serve = nativeServeSandboxArgs(native.museExe, sandbox);
      sandboxNote = sandbox.ready
        ? ' (windows sandbox ready; default posture)'
        : ` (windows sandbox unavailable [${sandbox.reason}]; serve --disable-sandbox; approvals unchanged; no setup performed)`;
    } catch {
      return {
        state: 'failed',
        diagnosticsCode: 'RUNTIME_BAD_ENDPOINT',
        detail: 'Resolved native Muse target is invalid; reinstall the official Muse CLI.',
      };
    }
    const status = await host.start({
      exe: serve.exe,
      args: serve.args,
      // Inherit HOME so the host uses the official `muse login` identity
      // (a redirected HOME would lose the login).
      museHome: '',
      workspace: repair.stateDir,
      // No distro: sessions receive canonical Windows paths directly.
      distro: undefined,
    },false,epoch);
    if (status.state !== 'ready') {
      const base = toHostReport(status);
      return {
        ...base,
        detail: `${base.detail} (native transport, muse ${native.museExe}; version probe passed)`,
      };
    }
    const ready = toHostReport(status);
    return {
      ...ready,
      detail: `${ready.detail} (native transport, muse ${native.museExe}; version probe passed)${sandboxNote}`,
    };
  }
  ipcMain.handle('muse:activity', async (event, ...args: unknown[]) => {
    if(!event.senderFrame)throw Error('IPC_SENDER');
    if(args.length)throw Error('IPC_ARG');
    (providers?.adapter('muse') as import('./providers/muse.js').MuseProvider|undefined)?.composerActivity();
  });
  async function prepareMuseRuntime():Promise<HostStatusReport>{
    if(host.transportState()!=='active'){await host.awake();return toHostReport(host.getStatus());}
    if (preparingMuse) return preparingMuse;
    if (['ready', 'starting', 'degraded'].includes(host.getStatus().state))
      return toHostReport(host.getStatus());
    preparingMuse = prepareMuse();
    try {
      return await preparingMuse;
    } finally {
      preparingMuse = null;
    }
  }
  ipcMain.handle('runtime:repair', async (event): Promise<HostStatusReport> => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    return prepareMuseRuntime();
  });

  // Open an official session rooted at the chosen project folder. The
  // native Windows backend takes the canonical Windows path directly (no
  // mapping). Every failure is staged with a correlation ID; nothing
  // throws a bare string the renderer must guess at.
  ipcMain.handle(
    'session:new',
    async (event, projectPath: unknown): Promise<NewSessionResult> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertString(projectPath, 'projectPath', 32_767);
      const correlationId = randomUUID();
      await host.awake();
      if (host.getStatus().state !== 'ready')
        return failNew(correlationId, 'HOST_NOT_READY');
      // Native transport: canonical Windows path, drive-absolute only.
      let canon: string;
      try {
        if (classifyWindowsPath(projectPath) !== 'drive') {
          return failNew(correlationId, 'SESSION_PROJECT_UNSUPPORTED');
        }
        canon = canonicalizeWindowsPath(projectPath);
      } catch {
        return failNew(correlationId, 'SESSION_PROJECT_UNSUPPORTED');
      }
      try {
        // Eco MCP binds at session creation when ON (official session-scoped
        // path); otherwise a plain official session. Resumed pre-existing
        // sessions keep their original binding.
        const eco = await ecoMcp?.serversFor(canon).catch(() => null);
        const opened = eco
          ? await host.openSessionWithMcp(canon, eco)
          : await host.openSession(canon);
        if (providers)
          legacyProjects.set(opened.id, canonicalWorkspace(canon));
        await touchProjectByPath(canon, 'native', canon);
        return {
          ok: true,
          sessionId: opened.id,
          hostSessionId: opened.hostSessionId,
          windowsPath: canon,
          runtimePath: canon,
          distro: 'native',
        };
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        if (raw.startsWith('HOST_NOT_READY'))
          return failNew(correlationId, 'HOST_NOT_READY');
        return failNew(correlationId, 'SESSION_OPEN_FAILED');
      }
    },
  );

  // Resume (or lazily open) the host session behind a conversation, then
  // rebind the conversation to the live session. Project mapping is
  // re-resolved every time so a moved folder fails with a staged code
  // instead of attaching another project's events.
  ipcMain.handle(
    'session:resume',
    async (event, conversationId: unknown): Promise<NewSessionResult> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(conversationId, 'conversationId');
      const correlationId = randomUUID();
      await host.awake();
      if (host.getStatus().state !== 'ready')
        return failNew(correlationId, 'HOST_NOT_READY');
      const distroLabel = 'native';
      const reg = await loadReg();
      const conv = reg.conversations.find((c) => c.id === conversationId);
      if (!conv) {
        return failNew(correlationId, 'SESSION_OPEN_FAILED', {
          distro: distroLabel,
          cause: 'conversation is unknown; open a new chat',
        });
      }
      if (conv.localBackend || conv.provider !== undefined)
        throw new Error(
          'PROVIDER_OWNERSHIP: Use the owning provider connection.',
        );
      const project = reg.projects.find((p) => p.id === conv.projectId);
      // Projectless conversations (New Chat) resume against the neutral
      // sandbox directory instead of a registry project. No project is
      // created or touched; project tools stay unavailable for that turn.
      const projectless = conv.projectId === PROJECTLESS_PROJECT_ID;
      const windowsPath =
        project?.windowsPath ?? (projectless ? await generalChatDir() : undefined);
      if (!windowsPath) {
        return failNew(correlationId, 'SESSION_PROJECT_NOT_FOUND', {
          distro: distroLabel,
          cause: 'its project was removed from the app list',
        });
      }
      // Native transport: canonical Windows path goes to the host directly.
      let runtimePath: string;
      let canonWindows: string;
      try {
        if (classifyWindowsPath(windowsPath) !== 'drive') {
          return failNew(correlationId, 'SESSION_PROJECT_UNSUPPORTED');
        }
        canonWindows = canonicalizeWindowsPath(windowsPath);
      } catch {
        return failNew(correlationId, 'SESSION_PROJECT_UNSUPPORTED');
      }
      runtimePath = canonWindows;
      try {
        const opened = conv.hostSessionId
          ? await host.resumeSession(conv.hostSessionId, {
              workspaceRoot: runtimePath,
              messages: conv.messages,
              seedPending: conv.metaResume?.seedPending ?? false,
              persist: async (previousId, nextId, seedPending) => {
                const latest = await loadReg();
                await registry.saveRegistry(bindMetaRecovery(latest, conv.id, previousId, nextId, seedPending));
              },
            })
          : await (async () => {
              // Adaptive Savings (V0): the persisted first-send draft is
              // the initial user request — durable since conv:add (F01) and
              // present BEFORE any host session exists, so the pre-session
              // decision needs no extra primary-model round.
              const eco = await ecoMcp?.serversFor(canonWindows, {
                initialRequest: conv.legacyContext ? undefined : reg.drafts[conv.id],
              });
              return eco
                ? host.openSessionWithMcp(runtimePath, eco)
                : host.openSession(runtimePath);
            })();
        await conversationCommit(async()=>{
          const latest=await loadReg();conversationOperation()?.check();
          const live=latest.conversations.find(c=>c.id===conv.id);
          if(!live||live.hostSessionId!==conv.hostSessionId||live.projectId!==conv.projectId)throw Error('SESSION_OWNER_CHANGED');
          const next=updateConversation(project?touchProject(latest,project.id,distroLabel,runtimePath):latest,conv.id,{hostSessionId:opened.hostSessionId});
          await registry.saveRegistry(next);
        });
        if (providers) {
          legacyProjects.set(
            opened.id,
            canonicalWorkspace(canonWindows),
          );
          legacyOwners.set(opened.id, conv.id);
        }
        return {
          ok: true,
          sessionId: opened.id,
          hostSessionId: opened.hostSessionId,
          windowsPath: canonWindows,
          runtimePath,
          distro: distroLabel,
        };
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        const code = raw.startsWith('SESSION_RESUME_FAILED')
          ? 'SESSION_RESUME_FAILED'
          : 'SESSION_OPEN_FAILED';
        const cause = raw.includes(':')
          ? raw.slice(raw.indexOf(':') + 1).trim()
          : 'host refused the session';
        return failNew(correlationId, code, {
          distro: distroLabel,
          runtimePath,
          cause: cause || 'host refused the session',
        });
      }
    },
  );

  async function touchProjectByPath(
    windowsPath: string,
    distro: string,
    runtimePath: string,
  ): Promise<void> {
    try {
      const reg = await loadReg();
      const match = reg.projects.find((p) => p.windowsPath === windowsPath);
      if (!match) return;
      await registry.saveRegistry(
        touchProject(reg, match.id, distro, runtimePath),
      );
    } catch {
      // Best-effort bookkeeping; the open session stays valid regardless.
    }
  }

  // Live usage/ﬁmodel reads (official fold + wire queries, never derived).
  ipcMain.handle(
    'session:usage',
    async (event, sessionId: unknown): Promise<SessionUsageReport> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(sessionId, 'sessionId');
      return host.sessionUsage(sessionId);
    },
  );

  ipcMain.handle(
    'approval:decide',
    async (event, approvalId: unknown, choiceId: unknown): Promise<{ terminal: boolean }> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(approvalId, 'approvalId');
      assertId(choiceId, 'choiceId');
      // terminal:false keeps the logical approval open — the card stays up
      // until the host's next stage frame or the final resolve.
      if(conversationAuthority)conversationAuthority.taskControl(event,undefined,legacyApprovalSessions.get(approvalId));
      return host.decideApproval(approvalId, choiceId);
    },
  );

  ipcMain.handle(
    'model:list',
    async (event, sessionId: unknown): Promise<ModelCatalogReport> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(sessionId, 'sessionId');
      return host.modelCatalog(sessionId);
    },
  );

  ipcMain.handle(
    'model:select',
    async (
      event,
      sessionId: unknown,
      modelId: unknown,
    ): Promise<{
      readonly applied: boolean;
      readonly effectiveModelId: string | null;
      readonly note: string;
    }> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(sessionId, 'sessionId');
      assertString(modelId, 'modelId', 256);
      return host.selectModel(sessionId, modelId);
    },
  );

  ipcMain.handle(
    'perms:get',
    async (event, sessionId: unknown): Promise<PermissionReport> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      if (sessionId !== null && sessionId !== undefined)
        assertId(sessionId, 'sessionId');
      return host.permissionState(
        typeof sessionId === 'string' ? sessionId : null,
      );
    },
  );

  ipcMain.handle(
    'perms:set',
    async (
      event,
      sessionId: unknown,
      permission: unknown,
    ): Promise<PermissionReport> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertId(sessionId, 'sessionId');
      if (
        permission !== 'ask' &&
        permission !== 'scoped-auto' &&
        permission !== 'full'
      ) {
        throw new Error('IPC_ARG: permission');
      }
      return host.setPermission(sessionId, permission as ProductPermission);
    },
  );

  // Skills go through the documented official native CLI (same user
  // identity as the host). Exit codes are untrusted: every
  // result is parsed from `--json` stdout, and non-JSON output stages a
  // SKILLS_* failure with a bounded head instead of an invented list.
  async function skillsTarget(): Promise<NativeMuseTarget> {
    const native = await resolveNativeMuseTarget();
    if (!native) throw new Error(`SKILLS_TARGET: NATIVE_NOT_INSTALLED`);
    return native;
  }

  async function readMuseSkills():Promise<SkillListReport> {
    // Clear before any awaited read: a failure must never retain an old authority.
    const skillsEpoch=providers?commandsFor(providers).invalidateMuseRuntime():undefined;
    const scope=providers?.adapter('muse').connection();
    const target = await skillsTarget();
    const cmd = nativeMuseSkillsArgs(target.museExe, 'list');
    const run = await runCapture(cmd.exe, [...cmd.args], SKILLS_COMMAND_TIMEOUT_MS);
    if (run.spawnError) {
      return unavailableSkills(
        `the native skills command could not start`,
      );
    }
    const skills = parseSkillsList(run.output);
    if (skills.length === 0 && !looksLikeJson(run.output)) {
      return unavailableSkills(
        `the native skills command did not return JSON: ${head(run.output)}`,
      );
    }
    const report:SkillListReport={
      skills: skills.filter(s=>!providers?.adapter('muse').isBundledRuntimeSkill?.(s.id,s.origin)).map((s) => ({
        id: s.id,
        description: s.description,
        source: s.source,
        scope: s.scope,
        enabled: s.enabled,
        origin: s.origin,
        version: s.version,
      })),
      source: `muse skills (native)`,
      fetchedAt: new Date().toISOString(),
      unavailable: null,
    };
    if(providers&&scope)commandsFor(providers).learnMuse(report,scope,skillsEpoch);
    return report;
  }
  if(providers)commandsFor(providers).setRefresh('muse-runtime',readMuseSkills);
  ipcMain.handle('skills:list', async (event): Promise<SkillListReport> => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    return readMuseSkills();
  });

  ipcMain.handle(
    'skills:inspect',
    async (event, skillId: unknown): Promise<SkillDetail> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertString(skillId, 'skillId', 256);
      const target = await skillsTarget();
      const cmd = nativeMuseSkillsArgs(target.museExe, 'inspect', [
        skillId,
      ]);
      const run = await runCapture(
        cmd.exe,
        [...cmd.args],
        SKILLS_COMMAND_TIMEOUT_MS,
      );
      if (run.spawnError)
        throw new Error(
          'SKILLS_INSPECT_FAILED: skills command could not start',
        );
      const parsed = parseSkillsInspect(run.output);
      if (!parsed)
        throw new Error(
          `SKILLS_INSPECT_FAILED: no readable skill: ${head(run.output)}`,
        );
      return {
        id: parsed.id,
        text: parsed.text,
        source: `muse skills (native)`,
      };
    },
  );

  ipcMain.handle(
    'skills:set',
    async (
      event,
      skillId: unknown,
      scope: unknown,
      enabled: unknown,
    ): Promise<void> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertString(skillId, 'skillId', 256);
      assertString(scope, 'scope', 64);
      if (typeof enabled !== 'boolean') throw new Error('IPC_ARG: enabled');
      if(providers)commandsFor(providers).invalidateMuseRuntime();
      if(providers?.adapter('muse').reservesBundledIdentity?.(skillId))throw new Error('SKILLS_SCOPE: Use the MuxCode bundled Skill toggle for this owned identity.');
      if (!['user', 'project', 'built-in', 'plugin'].includes(scope)) {
        throw new Error(
          'SKILLS_SCOPE: scope must be user, project, built-in, or plugin',
        );
      }
      const target = await skillsTarget();
      const cmd = nativeMuseSkillsArgs(
        target.museExe,
        enabled ? 'enable' : 'disable',
        [skillId, '--scope', scope],
      );
      const endCommandMutation=providers?commandsFor(providers).beginMuseMutation():undefined;
      try{await host.changeSkills(async()=>{
        const run=await runCapture(cmd.exe,[...cmd.args],SKILLS_COMMAND_TIMEOUT_MS);
        if(run.spawnError||run.exitCode!==0)throw new Error(`SKILLS_SET_FAILED: ${head(run.output)}`);
      });}finally{endCommandMutation?.();}
    },
  );

  ipcMain.handle(
    'skills:import',
    async (
      event,
      path: unknown,
      name: unknown,
    ): Promise<{ readonly id: string }> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertString(path, 'path', 32_767);
      if (name !== undefined && name !== null) {
        assertString(name, 'name', 128);
        if (!/^[A-Za-z0-9_-]+$/.test(name))
          throw new Error('SKILLS_NAME: letters, digits, _ and - only');
      }
      // Windows-side guards: local drive path, must exist, never an archive
      // (archives are refused — their contents cannot be previewed safely).
      if (classifyWindowsPath(path) !== 'drive') {
        throw new Error(
          'SKILLS_IMPORT_UNSUPPORTED: only local drive paths can be imported',
        );
      }
      if (!existsSync(path))
        throw new Error(
          'SKILLS_IMPORT_MISSING: the picked path does not exist',
        );
      if (/\.(zip|tar|tgz|tar\.gz|7z|rar|exe|bat|ps1|msi)$/i.test(path)) {
        throw new Error(
          'SKILLS_IMPORT_ARCHIVE: archives and executables cannot be imported as skills',
        );
      }
      const target = await skillsTarget();
      // Native CLI takes the Windows path directly — validate + install
      // through the official CLI, never a manual copy.
      const validate = nativeMuseSkillsArgs(
        target.museExe,
        'validate',
        [path],
      );
      const validated = await runCapture(
        validate.exe,
        [...validate.args],
        SKILLS_COMMAND_TIMEOUT_MS,
      );
      if (validated.spawnError || validated.exitCode !== 0) {
        throw new Error(`SKILLS_IMPORT_INVALID: ${head(validated.output)}`);
      }
      const extra = [path, '--scope', 'user'];
      if (typeof name === 'string') extra.push('--name', name);
      const install = nativeMuseSkillsArgs(
        target.museExe,
        'install',
        extra,
      );
      const endCommandMutation=providers?commandsFor(providers).beginMuseMutation():undefined;
      try{await host.changeSkills(async()=>{
        const installed=await runCapture(install.exe,[...install.args],SKILLS_COMMAND_TIMEOUT_MS);
        if(installed.spawnError||installed.exitCode!==0)throw new Error(`SKILLS_IMPORT_FAILED: ${head(installed.output)}`);
      });}finally{endCommandMutation?.();}
      // Import must not execute package hooks, scripts, or commands: the
      // official installer ran, and this app runs nothing further.
      return { id: typeof name === 'string' ? name : baseName(path) };
    },
  );

  // One real turn through the official authenticated host. Deltas stream to
  // the renderer as turn:event; the promise resolves on host settlement.
  ipcMain.handle(
    'turn:send',
    async (
      event,
      sessionId: unknown,
      prompt: unknown,
      attachmentIds: unknown,
      skillSelections: unknown = [],
      observationRunId:unknown,
      trustedDisclosure?:import('./trusted-cross-files.js').CrossFileDispatch,
    ): Promise<void> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertString(sessionId, 'sessionId', 128);
      // An empty draft is legal with staged attachments (chips-only send);
      // without attachments the renderer never sends, so empty is rejected.
      if (typeof prompt !== 'string' || prompt.length > 100_000) {
        throw new Error('IPC_ARG: prompt');
      }
      if (
        prompt === '' &&
        (attachmentIds === undefined ||
          (Array.isArray(attachmentIds) && attachmentIds.length === 0))
      ) {
        throw new Error('IPC_ARG: prompt');
      }
      // Attachment IDs resolve main-side through the store: the renderer
      // never sends bytes, and staged state is re-checked at send time.
      const descriptors: AttachmentDescriptor[] = [];
      const reg = providers ? await loadReg() : undefined;
      const owningConversation = reg?.conversations.find(
        (c) => c.id === legacyOwners.get(sessionId),
      );
      if (attachmentIds !== undefined) {
        if (!Array.isArray(attachmentIds) || attachmentIds.length > 5000) {
          throw new Error('IPC_ARG: attachmentIds');
        }
        for (const id of attachmentIds) {
          assertId(id, 'id');
          const descriptor = attachments().stat(id);
          if (
            providers &&
            (!owningConversation ||
              descriptor.ownerId !== owningConversation.id ||
              !owningConversation.attachments.includes(id))
          )
            throw new Error('ATTACHMENT_OWNER');
          descriptors.push(descriptor);
        }
      }
      if(descriptors.some(d=>d.warning))throw Error('Sensitive attachment transmission needs explicit consent; remove it before sending.');
      const releaseAttachments=attachments().hold(descriptors.map(d=>d.id),owningConversation?.id??descriptors[0]?.ownerId??'');
      try {
      const texts: TextAttachmentContent[] = trustedDisclosure?[{displayName:'Explicitly shared read-only files',text:trustedDisclosure.text}]:[];
      const images: ImageAttachmentContent[] = [];
      if (descriptors.length > 0) {
        const budget = checkTurnBudget(descriptors);
        if (budget.over) throw new Error(`TURN_BUDGET: ${budget.over}`);
        for (const d of descriptors) {
          // Legacy sidecars (pre-SLICE-06) carry no status: absent status on
          // a text chip means ready; anything explicitly non-ready blocks.
          if (d.status !== undefined && d.status !== 'ready') {
            throw new Error(
              `TURN_ATTACHMENT_BLOCKED: "${d.displayName}": ${d.reason ?? 'not sendable'}`,
            );
          }
          if (d.kind === 'image') {
            const raw = attachments().dispatchBytes(d.id);
            images.push({
              displayName: d.displayName,
              mediaType: d.mediaType ?? 'image/png',
              base64Data: Buffer.from(raw).toString('base64'),
              ...(d.width !== undefined && d.height !== undefined
                ? { width: d.width, height: d.height }
                : {}),
            });
          } else {
            texts.push({
              displayName: d.displayName,
              text: await attachments().dispatchText(d.id),
            });
          }
        }
      }
      const legacyPath = legacyProjects.get(sessionId);
      if (providers && !legacyPath)
        throw new Error('PROVIDER_OWNERSHIP: Open a conversation first.');
      const release =
        providers && legacyPath
          ? providers.reserveProject(canonicalWorkspace(legacyPath))
          : () => {};
      const preparation={cancelled:false};skillPreparationStops.set(sessionId,preparation);
      if(observationRunId!==undefined)assertId(observationRunId,'runId');
      const taskId=typeof observationRunId==='string'?observationRunId:randomUUID();let taskAdmitted=false;
      try {
        // Eco reaches Muse exclusively through the official session-scoped
        // MCP path (bound at session creation when Eco is ON). The prompt
        // goes to the host untouched: no injected instructions.
        const built =
          descriptors.length > 0||texts.length>0
            ? buildTurnInput(prompt, texts, images)
            : { displayText: prompt, input: undefined };
        const sendDisplayText = descriptors.length > 0 ? prompt : built.displayText;
        if(providers){
          const muse=providers.adapter('muse');
          validateSkillSelections(skillSelections,muse.connection());
          await muse.prepareSkillInput?.([prompt,...texts.map(t=>t.text)].join('\n'),skillSelections,legacyPath);
        }
        if(preparation.cancelled)throw new Error('TURN_CANCELLED_DURING_SKILL_PREPARATION');
        if(owningConversation&&legacyPath){taskAdmitted=true;const scope={conversationId:owningConversation.id,taskId,sessionId,providerId:'muse',generation:providers?.adapter('muse').connection().generation??0,projectPath:legacyPath};try{await terminalTasks.start(scope);}catch{terminalTasks.degraded(scope);}}
        if(preparation.cancelled)throw Error('TURN_CANCELLED_DURING_TASK_ADMISSION');
        const taskReasoning=providers && owningConversation?.reasoning ? reasoningFor(owningConversation.reasoning,providers.adapter('muse').connection(),(await host.modelCatalog(sessionId)).effectiveModelId??'') : undefined;
        if(preparation.cancelled)throw Error('TURN_CANCELLED_DURING_TASK_ADMISSION');
        skillPreparationStops.delete(sessionId);
        const result = await host.sendTurn(
          sessionId,
          sendDisplayText,
          (text) => {
            if(taskAdmitted)terminalTasks.publicText(taskId,sessionId,text);
            emit('turn:event', { type: 'delta', sessionId, text });
          },
          built.input,
          activity => {if(taskAdmitted)terminalTasks.activity(taskId,sessionId,activity);emit('turn:event', { type: 'tool', sessionId, activity });},
          taskReasoning,
          receipt => emit('turn:event',{type:'reasoning',sessionId,receipt}),
        );
        if(taskAdmitted){terminalTasks.finalText(taskId,sessionId,result.text);}
        if(taskAdmitted)await terminalTasks.finish(taskId,sessionId,result.stopped?'stopped':'completed').catch(()=>{});
        for (const d of descriptors) {
          try {
            attachments().recordSent(d.id, result.turnId);
          } catch {
            /* retention bookkeeping must not fail a completed turn */
          }
        }
        if (result.stopped) {
          emit('turn:event', {
            type: 'stopped',
            sessionId,
            turnId: result.turnId,
          });
        } else {
          emit('turn:event', {
            type: 'done',
            sessionId,
            turnId: result.turnId,
            text: result.text,
          });
        }
      } catch (err) {
        if(err!==TASK_STOP_REQUESTED&&!preparation.cancelled)await conversationOperation()?.recoverFiles?.().catch(()=>console.warn('FILE_DRAFT_RECOVERY_UNCONFIRMED'));
        // Only the MAIN-native decision carries this identity. The dispatch
        // fence has already revoked this run and invoked its original Stop.
        // This listener owns the legacy terminal once it has been entered.
        if(err===TASK_STOP_REQUESTED||preparation.cancelled){
          if(taskAdmitted)await terminalTasks.finish(taskId,sessionId,'stopped').catch(()=>{});
          emit('turn:event',{type:'stopped',sessionId,turnId:taskId});
          return;
        }
        if(taskAdmitted)await terminalTasks.finish(taskId,sessionId,preparation.cancelled?'stopped':'failed').catch(()=>{});
        const message = redactSecrets(
          err instanceof Error ? err.message : String(err),
        );
        // Credential failures surface here (embedded turn errors included):
        // forget proven state so the next launch shows sign-in, and tag the
        // failure so the UI bounces to sign-in with the honest reason.
        // "Not logged in" (never signed in) is distinct from revocation.
        if (looksLikeAuthRevocation(message)) {
          await auth.clearProven().catch(() => undefined);
          emit('turn:event', {
            type: 'failed',
            sessionId,
            code: 'AUTH_SESSION_EXPIRED',
            message,
          });
        } else if (/not logged in|no api key/i.test(message)) {
          await auth.clearProven().catch(() => undefined);
          emit('turn:event', {
            type: 'failed',
            sessionId,
            code: 'AUTH_SIGNIN_REQUIRED',
            message,
          });
        } else {
          const code = message.startsWith('HOST_')
            ? (message.split(':')[0] ?? 'HOST_TURN_FAILED')
            : 'HOST_TURN_FAILED';
          emit('turn:event', { type: 'failed', sessionId, code, message });
        }
        throw new Error(message);
      } finally {
        if(skillPreparationStops.get(sessionId)===preparation)skillPreparationStops.delete(sessionId);
        release();
      }
      } finally {releaseAttachments();}
    },
  );

  ipcMain.handle(
    'turn:stop',
    async (event, sessionId: unknown): Promise<void> => {
      if (!event.senderFrame) throw new Error('IPC_SENDER');
      assertString(sessionId, 'sessionId', 128);
      host.stopTurn(sessionId);
      const pending=skillPreparationStops.get(sessionId);if(pending)pending.cancelled=true;
    },
  );

  // Real device flow through the hidden official login process.
  ipcMain.handle('auth:beginLogin', async (event): Promise<LoginResult> => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    return auth.beginLogin();
  });

  ipcMain.handle('auth:cancel', async (event): Promise<void> => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    auth.cancelLogin();
  });

  ipcMain.handle('auth:status', async (event): Promise<AuthStatusReport> => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    return auth.status(host.getStatus().state);
  });

  ipcMain.handle('auth:signOut', async (event): Promise<void> => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    if(work.running||work.approvalPending||pendingApprovals.size)throw new Error('Finish or explicitly stop active work before signing out.');
    if(providers){await providers.signOut('muse');return;}
    await auth.signOut();
    await host.stop().catch(() => undefined);
  });

  ipcMain.handle('shell:openExternal', async (event, url: unknown) => {
    if (!event.senderFrame) throw new Error('IPC_SENDER');
    // User-initiated link opens accept any well-formed public web page; the
    // auth/account allowlist stays as an explicit superset. Auth, plugin and
    // deep-link flows keep their own dedicated paths — never this channel.
    if (typeof url !== 'string' || (!isAllowedWebUrl(url) && !isAllowedExternalUrl(url))) {
      throw new Error('IPC_URL_DENIED');
    }
    await shell.openExternal(url);
  });

  // Anything not in ALLOWED is never handled. `turn:retry` (renderer
  // re-sends through turn:send), `question:answer` (no pending-question
  // host surface wired yet), `shell:openPath`, and
  // `diagnostics:exportBundle` belong to future milestones and
  // intentionally have no handler yet: invoking one fails closed.
  void ALLOWED;
  void isAllowedIpcMethod;
  // Main-owned close guard reads the latest reported snapshot. Unknown
  // (never reported) is NOT idle — index.ts asks rather than assuming.
  return {
    getWork: (): { known: boolean; work: WorkState } => ({
      known: workReported,
      work,
    }),
    prepareMuseRuntime,
    getProviderConversations: (): ProviderConversations | null => providerConversations,
    getLegacyBinding:async(owner,session)=>{
      if(legacyOwners.get(session)!==owner||!providers)throw Error('SESSION_NOT_AUTHORIZED');
      const connection=providers.adapter('muse').connection(),catalog=await host.modelCatalog(session);
      if(!catalog.effectiveModelId||legacyOwners.get(session)!==owner)throw Error('SESSION_MODEL_UNAVAILABLE');
      return{...connection,...host.nativeSessionIdentity(session),providerId:'muse',sessionId:session,modelId:catalog.effectiveModelId};
    },
  };
}

function failNew(
  correlationId: string,
  code: string,
  opts?: { distro?: string; runtimePath?: string; cause?: string },
): NewSessionResult {
  const interrupted=opts?.cause?.includes('HOST_INTERRUPTED_WORK_PENDING')===true;
  if(interrupted)code='HOST_INTERRUPTED_WORK_PENDING';
  const info = sessionErrorInfo(code, opts?.distro);
  const message = interrupted?info.title:opts?.cause ? `${info.title} (${opts.cause})` : info.title;
  // Main log carries codes and labels only — never project paths.
  console.error(
    `[session] ${correlationId} ${code} distro=${opts?.distro ?? 'none'}` +
      `${opts?.runtimePath ? ' mapped=yes' : ''}`,
  );
  return {
    ok: false,
    code,
    message: redactSecrets(message),
    action: info.action,
    correlationId,
    distro: opts?.distro,
    runtimePath: opts?.runtimePath,
  };
}

function unavailableSkills(reason: string): SkillListReport {
  console.error(`[skills] list unavailable: ${reason}`.slice(0, 220));
  return {
    skills: [],
    source: 'muse skills',
    fetchedAt: new Date().toISOString(),
    unavailable: reason,
  };
}

function looksLikeJson(output: string): boolean {
  try {
    const v = JSON.parse(output) as unknown;
    return Array.isArray(v) || (typeof v === 'object' && v !== null);
  } catch {
    return false;
  }
}

/** Bounded single-line head of CLI output for staged errors (no dumps). */
function head(output: string): string {
  const flat = output.replace(/[\r\n\t]+/g, ' ').trim();
  return (flat.length > 160 ? flat.slice(0, 160) + '…' : flat) || 'no output';
}

function baseName(windowsPath: string): string {
  const segs = windowsPath.split(/[\\/]+/).filter((s) => s.length > 0);
  return (segs[segs.length - 1] ?? 'skill').slice(0, 128);
}

export function isMethodAllowed(name: string): boolean {
  return ALLOWED.has(name) && isAllowedIpcMethod(name);
}

function assertString(
  v: unknown,
  name: string,
  max: number,
): asserts v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) {
    throw new Error(`IPC_ARG: ${name}`);
  }
}

function assertId(v: unknown, name: string): asserts v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 256) {
    throw new Error(`IPC_ARG: ${name}`);
  }
}

function readProjectUpdate(patch: unknown): ProjectUpdate {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    throw new Error('IPC_ARG: patch');
  }
  const p = patch as Record<string, unknown>;
  let label: string | undefined;
  let pinned: boolean | undefined;
  if (p.label !== undefined) {
    if (
      typeof p.label !== 'string' ||
      p.label.length === 0 ||
      p.label.length > 256
    ) {
      throw new Error('IPC_ARG: patch.label');
    }
    label = p.label;
  }
  if (p.pinned !== undefined) {
    if (typeof p.pinned !== 'boolean') throw new Error('IPC_ARG: patch.pinned');
    pinned = p.pinned;
  }
  let iconId: ProjectUpdate['iconId'];
  let colorToken: ProjectUpdate['colorToken'];
  let archivedAt: string | null | undefined;
  if (p.iconId !== undefined) {
    if (!isProjectIconId(p.iconId)) throw new Error('IPC_ARG: patch.iconId');
    iconId = p.iconId;
  }
  if (p.colorToken !== undefined) {
    if (!isProjectColorToken(p.colorToken))
      throw new Error('IPC_ARG: patch.colorToken');
    colorToken = p.colorToken;
  }
  if (p.archivedAt !== undefined) {
    if (
      p.archivedAt !== null &&
      (typeof p.archivedAt !== 'string' || p.archivedAt.length === 0)
    ) {
      throw new Error('IPC_ARG: patch.archivedAt');
    }
    archivedAt = p.archivedAt;
  }
  let windowsPath: string | undefined;
  if (p.windowsPath !== undefined) {
    if (
      typeof p.windowsPath !== 'string' ||
      p.windowsPath.length === 0 ||
      p.windowsPath.length > 32_767
    ) {
      throw new Error('IPC_ARG: patch.windowsPath');
    }
    windowsPath = p.windowsPath;
  }
  return { label, pinned, iconId, colorToken, archivedAt, windowsPath };
}

function readConversationUpdate(
  patch: unknown,
): ConversationUpdate & { draft?: string } {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    throw new Error('IPC_ARG: patch');
  }
  const p = patch as Record<string, unknown>;
  let title: string | undefined;
  let pinned: boolean | undefined;
  let archived: boolean | undefined;
  let messages: ConversationUpdate['messages'];
  let draft: string | undefined;
  let draftRevision: number | undefined;
  if (p.title !== undefined) {
    if (
      typeof p.title !== 'string' ||
      p.title.length === 0 ||
      p.title.length > 256
    ) {
      throw new Error('IPC_ARG: patch.title');
    }
    title = p.title;
  }
  if (p.pinned !== undefined) {
    if (typeof p.pinned !== 'boolean') throw new Error('IPC_ARG: patch.pinned');
    pinned = p.pinned;
  }
  if (p.archived !== undefined) {
    if (typeof p.archived !== 'boolean')
      throw new Error('IPC_ARG: patch.archived');
    archived = p.archived;
  }
  if (p.messages !== undefined) {
    if (!Array.isArray(p.messages)) throw new Error('IPC_ARG: patch.messages');
    messages = p.messages.filter(isChatMessage).slice(-200);
  }
  if (p.draft !== undefined) {
    if (typeof p.draft !== 'string' || p.draft.length > 100_000) {
      throw new Error('IPC_ARG: patch.draft');
    }
    draft = p.draft;
  }
  if (p.draftRevision !== undefined) {
    if (draft === undefined || typeof p.draftRevision !== 'number' || !Number.isSafeInteger(p.draftRevision) || p.draftRevision < 1) throw new Error('IPC_ARG: patch.draftRevision');
    draftRevision = p.draftRevision;
  }
  let attachments: string[] | undefined;
  let lastReadAt: string | undefined;
  if (p.attachments !== undefined) {
    if (
      !Array.isArray(p.attachments) ||
      p.attachments.some(
        (a) => typeof a !== 'string' || a.length === 0 || a.length > 512,
      )
    ) {
      throw new Error('IPC_ARG: patch.attachments');
    }
    attachments = p.attachments as string[];
  }
  if (p.lastReadAt !== undefined) {
    if (
      typeof p.lastReadAt !== 'string' ||
      p.lastReadAt.length === 0 ||
      p.lastReadAt.length > 64
    ) {
      throw new Error('IPC_ARG: patch.lastReadAt');
    }
    lastReadAt = p.lastReadAt;
  }
  return {
    title,
    pinned,
    archived,
    messages,
    draft,
    draftRevision,
    attachments,
    lastReadAt,
  };
}

function isChatMessage(v: unknown): v is ChatMessage {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    (r.role === 'user' || r.role === 'assistant' || r.role === 'status') &&
    typeof r.text === 'string' &&
    typeof r.state === 'string' &&
    typeof r.at === 'string'
  );
}

// Real, fs-only system checks: no child processes, no network, no secrets.
function buildRuntimeReport(
  host: HostService,
  auth: AuthService,
  appVersion: string,
  releaseFacts: ReleaseFacts,
): RuntimeStatusReport {
  const checks: SystemCheckItem[] = [];
  const plat = platform();
  const architecture = arch();
  checks.push({
    id: 'os',
    label: 'Windows ' + architecture,
    ok:
      plat === 'win32' && (architecture === 'x64' || architecture === 'arm64'),
    detail: plat + ' ' + release() + ' ' + architecture,
  });
  if (plat === 'win32') {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
    const system32 = join(systemRoot, 'System32');
    checks.push({
      id: 'system32',
      label: 'Windows system directory',
      ok: existsSync(system32),
      detail: existsSync(system32)
        ? 'System32 present'
        : 'System32 not found — Windows installation may be damaged',
    });
  }
  const hostState = host.getStatus().state;
  checks.push({
    id: 'host',
    label: 'Muse engine',
    ok: hostState === 'ready',
    detail: 'host state: ' + hostState,
  });
  const authReport = auth.status(hostState);
  checks.push({
    id: 'auth',
    label: 'Meta account',
    ok: authReport.state === 'authenticated',
    detail: authReport.detail,
  });
  const failing = checks.filter((c) => !c.ok);
  return {
    checks,
    hostState,
    museTransport: host.transportState(),
    auth: authReport,
    appVersion,
    supportContact: releaseFacts.supportContact,
    updateAvailability: releaseFacts.updateAvailability,
    diagnosticsCode:
      failing.length > 0
        ? 'SYSTEM_CHECK_' + (failing[0]?.id ?? 'UNKNOWN').toUpperCase()
        : undefined,
  };
}

function toHostReport(status: HostStatus): HostStatusReport {
  return {
    state: status.state,
    diagnosticsCode: status.diagnosticsCode,
    detail:
      status.state === 'ready'
        ? 'Official Muse engine ready (handshake + schema check passed).'
        : 'Engine not ready: ' + (status.diagnosticsCode ?? status.state),
  };
}
