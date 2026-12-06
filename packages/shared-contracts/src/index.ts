export type { AppUpdateState, AppUpdateAction, AppUpdateSession, ManualInstallerState } from "./app-updates.js";
import type { AppUpdateState, AppUpdateAction, AppUpdateSession } from "./app-updates.js";
export * from './providers.js';
export * from './reasoning.js';
export * from './provider-commands.js';
export * from './tool-activity.js';
export * from './terminal-task.js';
export * from './bundled-skills.js';
import type { ProviderId, ProviderConnection, ProviderDescriptor, ProviderModel, ProviderUsageSnapshot, ProviderSessionBinding, ContextSnapshot } from './providers.js';
import type { ProviderSkillsReport } from './bundled-skills.js';
export * from './provider-skills.js';
export * from './plugin-connectors.js';
export * from './local-tool-setup.js';
export * from './safety.js';

// Shared error taxonomy (campaign section 40). Every user-visible error maps
// to one of these categories; each carries a stable diagnostics code.

export type ErrorCategory =
  | 'setup'
  | 'windows-component'
  | 'runtime-download'
  | 'integrity'
  | 'distro'
  | 'muse-binary'
  | 'authentication'
  | 'host-spawn'
  | 'handshake'
  | 'compatibility'
  | 'session'
  | 'turn'
  | 'approval'
  | 'user-input'
  | 'path-mapping'
  | 'file-access'
  | 'update'
  | 'persistence'
  | 'renderer'
  | 'unknown';

export interface ProductError {
  readonly category: ErrorCategory;
  /** Stable code, e.g. "HOST_SPAWN_TIMEOUT". Shown in diagnostics + Copy button. */
  readonly code: string;
  /** Plain-language title safe for display. */
  readonly title: string;
  /** What the user can do next. */
  readonly action: string;
  /** Whether an automatic retry is safe. */
  readonly retryable: boolean;
}

export function productError(
  category: ErrorCategory,
  code: string,
  title: string,
  action: string,
  retryable: boolean,
): ProductError {
  return { category, code, title, action, retryable };
}

// ── IPC allowlist (Zone B contract; campaign section 9) ─────────────────────
// The preload bridge exposes exactly these methods — no generic invoke.

export const IPC_METHODS = [
  'app-update:open', 'app-update:status', 'app-update:action', 'app-update:close',
  'app-update:manual-status', 'app-update:download-installer',
  'conv:file',
  'conv:reasoning',
  'provider:commands', 'provider:commandResolve', 'conv:responseRating',
  'provider:list', 'provider:connect', 'provider:cancelConnect', 'provider:disconnect', 'provider:models', 'provider:usage',
  'provider:runtimePick', 'provider:loginOpen', 'provider:usageVisible', 'provider:conversationNew', 'provider:conversationOpen', 'provider:send', 'provider:stop', 'provider:decide',
  'provider:skills', 'provider:skillSet',
  'provider:setup', 'provider:signOut', 'provider:context',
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
  'diagnostics:exportBundle',
  'shell:openPath',
  'shell:openExternal',
  'plugin:states',
  'plugin:vault',
  'plugin:configure',
  'plugin:storeToken',
  'plugin:forget',
  'plugin:proposeWrite',
  'plugin:decide',
  'plugin:pending',
  'plugin:writeAudit',
  'plugin:localAction',
  'plugin:localWrite',
  'plugin:redetect',
  'plugin:openWorkspaceWeb',
  'plugin:workspaceView',
  'plugin:connectStart',
  'plugin:connectOpen',
  'plugin:connectCancel',
  'plugin:setupInfo',
  'plugin:install',
  'plugin:installCancel',
  'plugin:openDownload',
  'window:chrome',
  'brand-overrides:list',
] as const;

/** Bounded window-chrome commands for the app menu (View/File). The
 * renderer can only pick from this closed set — no arbitrary window
 * authority crosses the bridge. */
export type WindowChromeAction =
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  /** Set the canonical zoom factor (Appearance > Interface scale). */
  | 'zoom-set'
  | 'toggle-fullscreen'
  | 'quit'
  | 'close';

export type IpcMethod = (typeof IPC_METHODS)[number];

/** One profile-scoped local-review brand override resolved by main. */
export interface BrandOverrideInfo {
  readonly id: string;
  readonly fileName: string;
  /** `data:` URL — CSP img-src already allows it; no file path crosses. */
  readonly dataUrl: string;
  readonly sha256: string;
  readonly bytes: number;
}

export function isAllowedIpcMethod(name: string): name is IpcMethod {
  return (IPC_METHODS as readonly string[]).includes(name);
}

// ── Preload bridge surface (Zone B contract) ─────────────────────────────────
// Declared once here: implemented by apps/desktop preload, consumed by the
// renderer via `window.museCode`. Keeps both sides structurally identical
// without letting the renderer import Electron or the preload import React.

export type BridgeEventChannel =
  | 'files:event'
  | 'terminal:changed'
  | 'provider:event'
  | 'turn:event'
  | 'runtime:event'
  | 'auth:event'
  | 'close:confirm'
  | 'persistence:flush'
  | 'persistence:resume'
  | 'plugin:event';

/**
 * Structured `session:new` outcome. Failures carry a stable staged code
 * (never a collapsed generic failure), a correlation ID for support, and
 * the resolved host path when mapping succeeded but the host refused.
 * Success carries BOTH identities: the Windows display path stays in the
 * UI while ONLY `runtimePath` is handed to the WSL host.
 */
export type NewSessionResult =
  | {
      readonly ok: true;
      /** Renderer-side handle for subsequent turn:send/stop calls. */
      readonly sessionId: string;
      /** Official host session ID (proves a real session was created). */
      readonly hostSessionId: string;
      /** Canonical Windows project path (display authority). */
      readonly windowsPath: string;
      /** Absolute Linux path actually sent as workspaceRoot. */
      readonly runtimePath: string;
      readonly distro: string;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      /** Concrete next step (button label semantics, not prose). */
      readonly action: string;
      readonly correlationId: string;
      readonly distro?: string;
      readonly runtimePath?: string;
    };

/** Structural guard for the main→renderer session payload. */
export function isNewSessionResult(v: unknown): v is NewSessionResult {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  if (r.ok === true) {
    return (
      typeof r.sessionId === 'string' &&
      r.sessionId.length > 0 &&
      typeof r.hostSessionId === 'string' &&
      r.hostSessionId.length > 0 &&
      typeof r.windowsPath === 'string' &&
      r.windowsPath.length > 0 &&
      typeof r.runtimePath === 'string' &&
      r.runtimePath.length > 0 &&
      typeof r.distro === 'string' &&
      r.distro.length > 0
    );
  }
  if (r.ok === false) {
    return (
      typeof r.code === 'string' &&
      r.code.length > 0 &&
      typeof r.message === 'string' &&
      r.message.length > 0 &&
      typeof r.action === 'string' &&
      r.action.length > 0 &&
      typeof r.correlationId === 'string' &&
      r.correlationId.length > 0
    );
  }
  return false;
}

/**
 * User-visible catalog for every `session:new` failure code. Main builds
 * the failure payload from this table so wording and retry safety stay in
 * one reviewed place; the renderer renders code/message/action verbatim.
 */
export function sessionErrorInfo(code: string, distro?: string): ProductError {
  switch (code) {
    case 'NATIVE_NOT_INSTALLED':
      return productError(
        'session',
        code,
        'Meta Muse Code is not installed.',
        'Install it with the official Windows installer (see https://dev.meta.ai/docs/muse-code), make sure `muse --version` works in a new terminal, then repair the engine.',
        true,
      );
    case 'HOST_NOT_READY':
      return productError(
        'session',
        code,
        'The Muse engine is not ready.',
        'Prepare the engine, then open the chat again.',
        true,
      );
    case 'SESSION_PROJECT_UNSUPPORTED':
      return productError(
        'path-mapping',
        code,
        'This folder type cannot be opened as a chat project.',
        'Choose a folder on a local Windows drive (for example C:\\Projects). Network paths and relative paths are not supported.',
        false,
      );
    case 'SESSION_PROJECT_UNREACHABLE':
      return productError(
        'distro',
        code,
        `The WSL distro${distro ? ` "${distro}"` : ''} could not be reached.`,
        'Start the distro (or finish runtime preparation), then retry.',
        true,
      );
    case 'SESSION_PROJECT_NOT_FOUND':
      return productError(
        'path-mapping',
        code,
        'The project folder for this chat could not be found.',
        'Check that the folder still exists at its original path on this PC, then retry.',
        true,
      );
    case 'SESSION_OPEN_FAILED':
      return productError(
        'session',
        code,
        'The Muse host refused to open the chat session.',
        'Retry. If it persists, re-prepare the engine from Runtime status.',
        true,
      );
    case 'HOST_INTERRUPTED_WORK_PENDING':
      return productError('session',code,'Muse has interrupted work awaiting cleanup.',
        'Open Connections, choose Stop and disconnect, then Reconnect. History and draft are retained.',false);
    case 'SESSION_RESUME_FAILED':
      return productError(
        'session',
        code,
        'The Muse host refused to resume the chat session.',
        'Open a new chat in the same project; the old history stays below.',
        true,
      );
    default:
      return productError(
        'unknown',
        'SESSION_UNKNOWN',
        'The chat session could not be opened.',
        'Retry. If it persists, export diagnostics from Runtime status.',
        true,
      );
  }
}

/**
 * Failure codes whose next step is folder-scoped (locate / retry /
 * keep-offline) rather than engine-scoped. The renderer shows the
 * missing-folder flow only for these; every other code keeps the
 * engine-oriented failure panel.
 */
export function isPathFailureCode(code: string): boolean {
  return (
    code === 'SESSION_PROJECT_UNSUPPORTED' ||
    code === 'SESSION_PROJECT_UNREACHABLE' ||
    code === 'SESSION_PROJECT_NOT_FOUND'
  );
}

// ── Preferences (wire shape mirrors domain/preferences, duplicated here
// so contracts gains no new dependency — the same trade as the auth
// machine above) ───────────────────────────────────────────────────────────

export type ThemeChoice = 'light' | 'dark' | 'system' | 'hc-dark' | 'hc-light';
export type LanguageChoice = 'en' | 'ar' | 'system';
export type EffectiveLanguage = 'en' | 'ar';
export type SendKeyChoice = 'ctrl-enter' | 'enter';
export type TextSizeChoice = 's' | 'm' | 'l';
export type DensityChoice = 'comfortable' | 'compact' | 'spacious';
/** IDE-wide interface scale (canonical Chromium zoom factor). */
export type UiScaleChoice = 0.9 | 1 | 1.1 | 1.25;
/** Chat content max width on large monitors. */
export type ChatWidthChoice = 'comfortable' | 'wide' | 'full';
export type StartupDestination = 'last-conversation' | 'last-project' | 'home';
export type TimeFormatChoice = 'system' | '12' | '24';
export type AntiSuspendChoice = 'off' | 'ac-only';

export type PasteThreshold = number | 'off';

/** Unreferenced-attachment retention in days; 'keep' never offers cleanup. */
export type AttachmentRetentionDays = number | 'keep';

/** In-app announcement scope for approvals and completions. */
export type NotificationPreference = 'all' | 'important' | 'none';

/** Per-category notification switches (single notification preference). */
export interface NotificationCategories {
  readonly approval: boolean;
  readonly completed: boolean;
  readonly failure: boolean;
}

/** Explicit window-close behavior. No hidden tray modes. */
export type WindowCloseBehavior = 'ask' | 'quit';

export interface AppPreferences {
  readonly museAutoSleepMinutes?: 1 | 5 | 15 | 'never';
  readonly version: 3;
  readonly introCompleted: boolean;
  readonly theme: ThemeChoice;
  readonly language: LanguageChoice;
  readonly lastProjectId: string | null;
  readonly lastConversationId: string | null;
  /** UX3 C06: Enter default with explicit-source tracking (see domain). */
  readonly sendKey: SendKeyChoice;
  readonly sendKeyExplicit: boolean;
  readonly sendKeyLegacyReview: boolean;
  readonly chatStyle?: 'modern' | 'geometric' | 'friendly' | 'classic' | 'reading' | 'editorial' | 'terminal';
  /** Presentation only; legacy terminal font migrates ON when this field is absent. */
  readonly liveCodingEnabled?: boolean;
  readonly textSize: TextSizeChoice;
  readonly density: DensityChoice;
  readonly reducedMotion: boolean;
  readonly pasteThreshold: PasteThreshold;
  readonly attachmentRetentionDays: AttachmentRetentionDays;
  readonly startupDestination: StartupDestination;
  readonly launchAtLogin: boolean;
  readonly restoreWindowLayout: boolean;
  readonly closeToTray: boolean;
  readonly notifications: NotificationCategories;
  readonly notifySuppressWhenFocused: boolean;
  readonly notifySound: boolean;
  readonly notifyPrivate: boolean;
  readonly antiSuspend: AntiSuspendChoice;
  readonly timeFormat: TimeFormatChoice;
  readonly windowCloseBehavior: WindowCloseBehavior;
  /** Global default permission mode for NEW conversations (beta.12.9). */
  readonly defaultPermission: ProductPermission;
  /** Preferred UI scale → canonical zoom factor (beta.13.0). */
  readonly uiScale: UiScaleChoice;
  /** Higher-visibility scrollbar thumbs (beta.13.0). */
  readonly contrastScrollbars: boolean;
  /** Chat thread/composer max width (beta.13.0). */
  readonly chatWidth: ChatWidthChoice;
}

export interface PreferencesPatch {
  readonly museAutoSleepMinutes?: 1 | 5 | 15 | 'never';
  readonly introCompleted?: boolean;
  readonly theme?: ThemeChoice;
  readonly language?: LanguageChoice;
  readonly lastProjectId?: string | null;
  readonly lastConversationId?: string | null;
  readonly sendKey?: SendKeyChoice;
  readonly sendKeyExplicit?: boolean;
  readonly sendKeyLegacyReview?: boolean;
  readonly chatStyle?: 'modern' | 'geometric' | 'friendly' | 'classic' | 'reading' | 'editorial' | 'terminal';
  /** Presentation only; legacy terminal font migrates ON when this field is absent. */
  readonly liveCodingEnabled?: boolean;
  readonly textSize?: TextSizeChoice;
  readonly density?: DensityChoice;
  readonly reducedMotion?: boolean;
  readonly pasteThreshold?: PasteThreshold;
  readonly attachmentRetentionDays?: AttachmentRetentionDays;
  readonly startupDestination?: StartupDestination;
  readonly launchAtLogin?: boolean;
  readonly restoreWindowLayout?: boolean;
  readonly closeToTray?: boolean;
  readonly notifications?: NotificationCategories;
  readonly notifySuppressWhenFocused?: boolean;
  readonly notifySound?: boolean;
  readonly notifyPrivate?: boolean;
  readonly antiSuspend?: AntiSuspendChoice;
  readonly timeFormat?: TimeFormatChoice;
  readonly windowCloseBehavior?: WindowCloseBehavior;
  readonly defaultPermission?: ProductPermission;
  readonly uiScale?: UiScaleChoice;
  readonly contrastScrollbars?: boolean;
  readonly chatWidth?: ChatWidthChoice;
}

// ── Projects & conversations (wire shapes mirror domain/projects) ──────────

export {cleanMessageAttachments,type MessageAttachmentReceipt} from './message-attachments.js';
export interface MessageFileResult {state?:'available'|'changed'|'unavailable';descriptor?:AttachmentDescriptor;text?:string;truncated?:boolean;dataUrl?:string|null;pdf?:PdfAttachmentPreview;zip?:readonly {name:string;bytes:number}[];unsupported?:boolean;previewReason?:string;opened?:boolean;copied?:boolean;cancelled?:boolean;saved?:boolean;sha256?:string;retained?:boolean;}
export interface ChatMessage {
  readonly localOnlyHistory?: 'legacy';
  readonly attachmentReceipts?:readonly import('./message-attachments.js').MessageAttachmentReceipt[];
  readonly reasoningReceipt?:import('./reasoning.js').ReasoningReceipt;
  readonly responseOrigin?: import('./provider-commands.js').ResponseOrigin;
  readonly id?: string;
  readonly work?: readonly import('./tool-activity.js').OwnedToolActivity[];
  readonly role: 'user' | 'assistant' | 'status';
  readonly text: string;
  readonly state: string;
  readonly at: string;
}

/**
 * Curated project icon catalog, UX3 5A (21 choices + legacy V2 IDs).
 * Mirrored in domain validation — check-public-contracts pins them equal.
 */
export const PROJECT_ICON_CHOICES = [
  'folder',
  'code',
  'terminal',
  'web',
  'server',
  'database',
  'cube',
  'layers',
  'git',
  'package',
  'mobile',
  'desktop',
  'game',
  'robot',
  'intelligence',
  'lab',
  'book',
  'document',
  'design',
  'shield',
  'launch',
] as const;

export const LEGACY_PROJECT_ICONS = [
  'globe',
  'spark',
  'flask',
  'puzzle',
  'gamepad',
  'camera',
  'wrench',
  'chart',
] as const;

export const PROJECT_ICONS = [
  ...PROJECT_ICON_CHOICES,
  ...LEGACY_PROJECT_ICONS,
  'bug', 'bolt', 'star', 'lock', 'cloud',
] as const;

export type ProjectIconId = (typeof PROJECT_ICONS)[number];

export type ProjectIconChoice = (typeof PROJECT_ICON_CHOICES)[number];

/** Curated project color families, UX3 5A (16 choices + legacy V2 tokens). */
export const PROJECT_COLOR_CHOICES = [
  'slate',
  'blue',
  'indigo',
  'violet',
  'purple',
  'plum',
  'pink',
  'ruby',
  'red',
  'orange',
  'amber',
  'yellow',
  'lime',
  'green',
  'teal',
  'cyan',
] as const;

export const LEGACY_PROJECT_COLORS = ['rose', 'neutral'] as const;

export const PROJECT_COLORS = [
  ...PROJECT_COLOR_CHOICES,
  ...LEGACY_PROJECT_COLORS,
] as const;

export type ProjectColorToken = (typeof PROJECT_COLORS)[number] | `#${string}`;

export type ProjectColorChoice = (typeof PROJECT_COLOR_CHOICES)[number];

export interface ProjectEntry {
  readonly id: string;
  readonly label: string;
  readonly windowsPath: string;
  readonly distro?: string;
  readonly runtimePath?: string;
  readonly pinned: boolean;
  readonly iconId: ProjectIconId;
  readonly colorToken: ProjectColorToken;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly lastOpenedAt: string;
}

// ── Local profile (UX3 §§08-09: per-device, non-secret, never auth) ─────────
// Wire mirror of domain/profile validation. Main re-validates every field;
// the renderer must never trust its own draft.

export type ProfileAvatarRef =
  | { readonly kind: 'initials' }
  | { readonly kind: 'preset'; readonly presetId: string }
  | { readonly kind: 'asset'; readonly assetId: string };

export interface LocalProfile {
  readonly version: 1;
  /** Null means the default fallback ('Meta account' / 'Account'). */
  readonly displayName: string | null;
  readonly avatar: ProfileAvatarRef;
  readonly accentId: string;
  readonly frameStyle: string;
  readonly bannerPresetId: string;
  /** App-owned uploaded banner raster; null renders bannerPresetId art. */
  readonly bannerAssetId: string | null;
}

export interface ProfilePatch {
  readonly displayName?: string | null;
  readonly avatar?: ProfileAvatarRef;
  readonly accentId?: string;
  readonly frameStyle?: string;
  readonly bannerPresetId?: string;
  readonly bannerAssetId?: string | null;
}

/** Staged avatar awaiting crop: preview only, never a file path. */
export interface StagedAvatar {
  readonly stagedId: string;
  readonly previewUrl: string;
  readonly width: number;
  readonly height: number;
}

/** Full-resolution staged source for the canvas crop editor (bounded). */
export interface StagedMediaSource {
  readonly stagedId: string;
  /** Data URL at crop-edit resolution (≤ 2048px per side). */
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
}

export interface AvatarCropRequest {
  readonly stagedId: string;
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly size: number;
  };
}

export interface AvatarCropResult {
  readonly assetId: string;
  readonly previewUrl: string;
}

/** Canvas-composited crop output published by main after validation. */
export interface MediaPublishRequest {
  readonly stagedId: string;
  /** PNG bytes produced by the renderer crop canvas (pan/zoom/rotate). */
  readonly png: Uint8Array;
  /** Declared output edge count; main re-decodes and enforces it. */
  readonly outWidth: number;
  readonly outHeight: number;
  /** 'avatar' publishes 256×256 to avatars/; 'banner' to banners/. */
  readonly target: 'avatar' | 'banner';
}

export interface MediaPublishResult {
  readonly assetId: string;
  readonly previewUrl: string;
}

/**
 * Canonical persisted product approval mode (beta.12.1 wire mirror of
 * domain/projects). Absent (legacy rows) reads as 'ask'.
 */
export type ConversationApprovalMode = 'ask' | 'scoped-auto' | 'full';

export function isConversationApprovalMode(
  v: unknown,
): v is ConversationApprovalMode {
  return v === 'ask' || v === 'scoped-auto' || v === 'full';
}

export interface ConversationEntry {
  readonly reasoning?:import('./reasoning.js').ScopedReasoningSelection;
  readonly localBackend?: { readonly kind: 'muxboost-local'; readonly modelId: 'high'; readonly threadId: string };
  readonly responseRatings?: Readonly<Record<string,import('./provider-commands.js').ResponseRating>>;
  readonly id: string;
  readonly projectId: string;
  /** Persisted unified approval mode; absent means legacy row → 'ask'. */
  readonly approvalMode?: ConversationApprovalMode;
  readonly title: string;
  readonly hostSessionId?: string;
  readonly provider?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastActivityAt?: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly messages: readonly ChatMessage[];
  readonly attachments: readonly string[];
  readonly lastReadAt?: string;
}

export interface TrustedConversationContent {
 readonly selection:{conversationId:string|null;projectId:string|null;epoch:string;expiresAt:number};
 readonly conversation:ConversationEntry;readonly draft:string;readonly draftRevision:number;
}
export interface RegistrySnapshot {
  readonly selectedConversationId?:string|null;
  readonly projects: readonly ProjectEntry[];
  readonly conversations: readonly ConversationEntry[];
  readonly drafts: Readonly<Record<string, string>>;
  readonly draftRevisions?: Readonly<Record<string, number>>;
}

export interface ProjectUpdate {
  readonly label?: string;
  readonly pinned?: boolean;
  readonly iconId?: ProjectIconId;
  readonly colorToken?: ProjectColorToken;
  readonly archivedAt?: string | null;
  /** Relocate the entry to a new folder (missing-folder Locate flow). */
  readonly windowsPath?: string;
}

/**
 * Staged attachment descriptor (§11/§12). The physical file is an opaque ID
 * under the app-owned store; `displayName` is a label only. Fields added
 * after SLICE 05 are optional so legacy text chips keep working: absent
 * kind/status/delivery means a ready text-inline chip.
 */
export type AttachmentKind =
  | 'text'
  | 'code'
  | 'image'
  | 'document'
  | 'audio'
  | 'video'
  | 'archive'
  | 'binary';

export type AttachmentStatus = 'ready' | 'unsupported' | 'failed';

export type AttachmentDelivery = 'text-inline' | 'image-native' | 'blocked';

export interface PdfAttachmentPreview {pages:number;page:number;text:string;pageText:string;unreadablePages:number[];pageDataUrl?:string;width?:number;height?:number;sourceSha256:string;}
export interface AttachmentDescriptor {
  readonly id: string;
  readonly ownerId: string;
  readonly displayName: string;
  readonly byteCount: number;
  readonly charCount: number;
  readonly sha256: string;
  readonly createdAt: string;
  readonly kind?: AttachmentKind;
  readonly mediaType?: string;
  readonly width?: number;
  readonly height?: number;
  readonly status?: AttachmentStatus;
  readonly reason?: string;
  readonly delivery?: AttachmentDelivery;
  readonly originalName?: string;
  readonly credentialContext?: 'private-key-directory';
  /** Current credential policy blocks outbound delivery; local preview grants no consent. */
  readonly warning?: string;
  /** Turn IDs this snapshot was sent with (retention lifecycle). */
  readonly sentTurnIds?: readonly string[];
}

/**
 * One retention row (§08 storage): what a staged attachment costs and
 * whether it may be deleted. `purgeable` is false for anything ever sent
 * with a turn (history references it) and for fresh unstaged work; the
 * settings surface previews these rows before any deletion.
 */
export interface AttachmentRetention {
  readonly id: string;
  readonly displayName: string;
  readonly byteCount: number;
  /** Milliseconds since staging (from the sidecar clock, never wall-guessed). */
  readonly ageMs: number;
  /** True only when no turn references this snapshot and it is old enough. */
  readonly purgeable: boolean;
  /** Human reason for the verdict (kept vs candidate, orphan detail). */
  readonly reason: string;
}

/** Bounded sidebar metadata. No message text, file IDs, provider credentials or runtime binding. */
export interface ConversationListEntry {
 readonly id:string;readonly projectId:string;readonly title:string;readonly createdAt:string;readonly updatedAt:string;readonly lastActivityAt?:string;readonly pinned:boolean;readonly archived:boolean;readonly messageCount:number;readonly attachmentCount:number;
}
export interface ConversationUpdate {
  readonly title?: string;
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly messages?: readonly ChatMessage[];
  readonly draft?: string;
  readonly draftRevision?: number;
  readonly attachments?: readonly string[];
  readonly lastReadAt?: string;
}

// ── Session usage: three visibly distinct concepts ─────────────────────────
// A. account allowance — NOT exposed by this host (see `allowance` below).
// B. session tokens — official cumulative counters, never re-derived.
// C. context occupancy — official pressure reading, not depletion.

export interface TokenTotals {
  readonly prompt: number;
  readonly output: number;
  readonly total: number;
}

export interface ContextReading {
  readonly usedTokens: number;
  readonly windowTokens: number | null;
  readonly pressure: string;
}

export interface SessionUsageReport {
  readonly sessionId: string;
  readonly hostSessionId: string;
  /** Official session cumulative (null = not yet reported, never zero-filled). */
  readonly cumulative: TokenTotals | null;
  /** Last settled turn aggregate (null = no settled turn yet). */
  readonly lastTurn: TokenTotals | null;
  /** Last-turn exact token counters from the runtime fold (F06):
   * tokenUsage.usage — input/output/cacheRead/cacheWrite/reasoning +
   * counted-once total. null = the runtime has not reported them. */
  readonly usage: import('./providers.js').TurnUsageCounters | null;
  /** Official context occupancy (null = not yet reported). */
  readonly context: ContextReading | null;
  readonly modelId: string | null;
  readonly fetchedAt: string;
  /** Account allowance: always unavailable until a supported source exists. */
  readonly allowance: { readonly available: false; readonly reason: string };
}

// ── Models: host-sourced catalog, host-confirmed selection ─────────────────

export interface ModelView {
  /** Exact runtime/model/profile capability; absent on older hosts. */
  readonly reasoning?: import('./reasoning.js').ReasoningCapability;
  readonly profileId?: string | null;
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
  readonly isDefault: boolean;
  /** Contributor/data-use marking: null when the catalog declares nothing. */
  readonly contributor: boolean | null;
  readonly contextLimit: number | null;
  /** Presence only; pricing metadata does not establish account entitlement. */
  readonly billingPresent?: boolean;
}

export interface ModelCatalogReport {
  readonly models: readonly ModelView[];
  readonly provider: string;
  readonly source: string;
  readonly profile: string | null;
  /** Effective model from the session fold (null = unknown, not defaulted). */
  readonly effectiveModelId: string | null;
  readonly unavailable: string | null;
}

// ── Permissions: product labels mapped onto verified wire modes ────────────

export type ProductPermission = 'ask' | 'scoped-auto' | 'full';

export interface PermissionReport {
  readonly requested: ProductPermission;
  /** Effective wire mode from the host (null = never set this session). */
  readonly effectiveMode: string | null;
  readonly effectiveSource: string | null;
  /** Sandbox facts that no approval mode changes. */
  readonly sandbox: {
    readonly rendererSandbox: true;
    readonly hostSandboxDefaultOn: boolean;
  };
  readonly unavailable: string | null;
}

// ── Skills: CLI-sourced inventory, host-executed semantics ─────────────────

export interface SkillView {
  readonly id: string;
  readonly description: string | null;
  readonly source: string;
  readonly scope: string | null;
  /** Enabled state: null when the source declares nothing. */
  readonly enabled: boolean | null;
  readonly origin: string | null;
  readonly version: string | null;
}

export interface SkillListReport {
  readonly skills: readonly SkillView[];
  readonly source: string;
  readonly fetchedAt: string;
  readonly unavailable: string | null;
}

export interface SkillDetail {
  readonly id: string;
  readonly text: string;
  readonly source: string;
}

export interface PreloadApi {
  appUpdateOpen?(): Promise<AppUpdateSession>;
  /** MAIN-owned automatic pass; display only, no polling or action authority. */
  observeAppUpdate?(listener: (state: AppUpdateState) => void): () => void;
  observeManualInstaller?(listener: (state: import('./app-updates.js').ManualInstallerState) => void): () => void;
  downloadVerifiedInstaller?(): Promise<void>;
  appUpdateStatus?(lease: string): Promise<AppUpdateState>;
  appUpdateAction?(lease: string, action: AppUpdateAction): Promise<AppUpdateState>;
  appUpdateClose?(lease: string): Promise<void>;
  providerList(): Promise<readonly {descriptor:ProviderDescriptor;connection:ProviderConnection}[]>;
  providerRuntimePick(id:ProviderId):Promise<void>;
  providerSetup(id:ProviderId,action:'inspect'|'consent'|'cancel'):Promise<void>;
  providerSignOut(id:ProviderId):Promise<void>;
  providerContext(id:ProviderId,sessionId:string):Promise<ContextSnapshot|null>;
  providerLoginOpen(id:ProviderId,attemptId:string):Promise<void>;
  providerUsageVisible(lease:string,visible:boolean):Promise<void>;
  providerConversationNew(projectId:string,target:ProviderModel,draft?:string):Promise<ConversationEntry>;
  providerConversationOpen(conversationId:string):Promise<ProviderSessionBinding>;
  providerConversationModel(conversationId:string,sessionId:string,target:ProviderModel):Promise<{conversation:ConversationEntry;binding:ProviderSessionBinding}>;
  providerCommandSnapshot(conversationId:string,sessionId:string):Promise<import('./provider-commands.js').CommandSnapshot>;
  resolveProviderCommand(request:import('./provider-commands.js').CommandRequest):Promise<import('./provider-commands.js').CommandResolution>;
  rateResponse(conversationId:string,messageId:string,rating:import('./provider-commands.js').ResponseRating|null):Promise<ConversationEntry>;
  providerSend(conversationId:string,sessionId:string,runId:string,prompt:string,attachmentIds?:readonly string[],skillSelections?:readonly import('./provider-skills.js').SkillSelection[]):Promise<void>;
  providerStop(conversationId:string,sessionId:string):Promise<void>;
  providerDecide(conversationId:string,sessionId:string,approvalId:string,choice:string):Promise<void>;
  /**
   * Unified approval mode per provider conversation (beta.12). Reported
   * straight from the adapter's native session: requested ==
   * effectiveMode == the runtime's enforced policy.
   */
  providerApprovalGet(conversationId:string,sessionId:string):Promise<{readonly requested:ProductPermission;readonly effectiveMode:ProductPermission|'unknown'}>;
  providerApprovalSet(conversationId:string,sessionId:string,mode:ProductPermission):Promise<{readonly requested:ProductPermission;readonly effectiveMode:ProductPermission|'unknown'}>;
  providerConnect(id:ProviderId, mode?:'browser'|'device'): Promise<ProviderConnection>;
  providerCancelConnect(id:ProviderId): Promise<void>;
  providerDisconnect(id:ProviderId): Promise<void>;
  providerModels(id:ProviderId, sessionId?:string): Promise<readonly ProviderModel[]>;
  providerUsage(id:ProviderId): Promise<ProviderUsageSnapshot>;
  /**
   * Provider-scoped skills for codex/copilot (MuxCode bundled inventory +
   * managed-dir enablement). Muse keeps its existing skills:list path.
   */
  providerSkills(id:ProviderId): Promise<ProviderSkillsReport>;
  setProviderSkillEnabled(id:ProviderId, skillId:string, enabled:boolean): Promise<ProviderSkillsReport>;
  /**
   * Local plugin connectors (beta.11). Tokens never cross as values except
   * the one-way pluginStoreToken call; statuses expose presence only.
   */
  /** Show a local, native Google results window. No account content crosses IPC. */
  pluginOpenWorkspaceWeb(id: 'drive' | 'gmail'): Promise<void>;
  pluginWorkspaceView(id: 'drive' | 'gmail', query: string, language: 'en' | 'ar'): Promise<void>;
  pluginStates(): Promise<readonly { id: string; name: string; category: string; kind: 'cloud' | 'local'; status: string; accountLabel?: string; clientIdConfigured: boolean; clientIdConfigurable?: boolean; clientSecretConfigurable?: boolean; hasToken: boolean; registrationUrl: string; setupSteps: readonly string[]; writeTools: readonly string[]; localTools: readonly string[]; oauth: boolean; authMethod?: 'device' | 'browser' | 'none'; provider?: string; localDesktop?: { installed: boolean; exe?: string; version?: string }; connect: { state: string; mode?: string; userCode?: string; verificationUri?: string; authorizeUrl?: string; expiresAt?: number; error?: string } }[]>;
  pluginVault(): Promise<{ persistent: boolean; dev?: boolean }>;
  pluginConfigure(id: string, clientId: string, clientSecret?: string): Promise<void>;
  pluginStoreToken(id: string, token: string): Promise<void>;
  pluginForget(id: string): Promise<void>;
  pluginProposeWrite(id: string, tool: string, summary: string, args: Record<string, unknown>): Promise<{ approvalId: string; connectorId: string; tool: string; method: string; url: string; summary: string; args: Record<string, string | number>; createdAt: number; op?: string; confirm?: boolean }>;
  pluginDecide(approvalId: string, choice: 'approve' | 'deny'): Promise<{ approvalId: string; status: string; result?: unknown }>;
  pluginPending(): Promise<readonly { approvalId: string; connectorId: string; tool: string; method: string; url: string; summary: string; args: Record<string, string | number>; createdAt: number; op?: string; confirm?: boolean }[]>;
  /** Shared write-execution receipt ring (bounded, sanitized) — the same
   * record regardless of which surface staged the write. */
  pluginWriteAudit(): Promise<readonly { at: string; approvalId: string; connectorId: string; tool: string; op?: string; method: string; status: string; code?: string; summary: string; confirm?: boolean }[]>;
  /**
   * Local developer tools (beta.12.7): bounded read action, staged write
   * (same approval card law as HTTP writes), and user-driven re-probe.
   */
  pluginLocalAction(id: string, tool: string, args: Record<string, unknown>): Promise<{ stdout: string; stderr: string; exitCode: number; timedOut: boolean; truncated: boolean }>;
  pluginLocalWrite(id: string, tool: string, summary: string, args: Record<string, unknown>): Promise<{ approvalId: string; connectorId: string; tool: string; method: string; url: string; summary: string; args: Record<string, string | number>; createdAt: number }>;
  pluginRedetect(id: string): Promise<{ installed: boolean; exe?: string; version?: string }>;
  /**
   * Provider connect: starts the official system-browser flow —
   * authorization-code + PKCE loopback (PLUGIN_BROWSER_FLOWS) or device
   * authorization (PLUGIN_DEVICE_FLOWS). Returns the connect card state;
   * completion arrives through plugin:states/connect + plugin:event.
   */
  pluginConnectStart(id: string): Promise<{ state: string; mode?: string; userCode?: string; verificationUri?: string; authorizeUrl?: string; expiresAt?: number; error?: string }>;
  /** Re-opens the in-flight connect page in the system browser (host-side). */
  pluginConnectOpen(id: string): Promise<void>;
  pluginConnectCancel(id: string): Promise<void>;
  /**
   * Local tool setup: descriptor + detection + winget metadata lookup for
   * the connector's own allowlisted package (never caller-chosen ids).
   */
  pluginSetupInfo(id: string): Promise<{ mode: string; displayName: string; officialDownloadUrl: string; installed: boolean; exe?: string; version?: string; winget?: { available: boolean; packageId?: string; publisher?: string; packageVersion?: string; source?: string; scope?: string; agreementRequired?: boolean; error?: string } }>;
  /** Allowlisted in-app install. consent=true is the human's explicit
   * agreement acceptance; without it no agreement flags are ever passed. */
  pluginInstall(id: string, consent: boolean): Promise<{ state: string; installed?: boolean; version?: string; output?: string; error?: string }>;
  pluginInstallCancel(id: string): Promise<void>;
  /** Opens the connector's own allowlisted official download page. */
  pluginOpenDownload(id: string): Promise<void>;
  pickFolder(): Promise<string | null>;
  newSession(projectPath: string): Promise<NewSessionResult>;
  resumeSession(conversationId: string): Promise<NewSessionResult>;
  listConversations(projectId: string): Promise<readonly ConversationListEntry[]>;
  sessionUsage(sessionId: string): Promise<SessionUsageReport>;
  addProject(windowsPath: string, label?: string): Promise<ProjectEntry>;
  updateProject(id: string, patch: ProjectUpdate): Promise<ProjectEntry>;
  removeProject(id: string): Promise<void>;
  trustedConversation(id:string,allowNavigation?:boolean):Promise<TrustedConversationContent|null>;
  attachmentAction():Promise<'local'|'cross'|'revoke'|null>;
  selectCrossConversationFiles(sessionId:string):Promise<{taskId:string;files:readonly {name:string;sha256:string;bytes:number}[];expiresAt:number;modelShared:false}|null>;
  revokeCrossConversationFiles():Promise<void>;
  trustedNewDraft(projectId?:string|null):Promise<{conversationId:string|null;projectId:string|null;epoch:string;expiresAt:number}|null>;
  conversationWriteEpoch(id:string):string|undefined;
  messageFile(owner:string,messageId:string,id:string,action:'stat'|'preview'|'save'|'reveal'|'open'|'copy',page?:number):Promise<MessageFileResult>;
  exportResponse(owner:string,messageId:string):Promise<{saved?:boolean;cancelled?:boolean;sha256?:string}>;
  saveConversationRun(runId:string,messages:readonly ChatMessage[]):Promise<{saved:boolean;conversationId:string}>;
  suspendConversationAuthority():Promise<void>;
  searchConversationMetadata(query:string):Promise<readonly ConversationListEntry[]>;
  listRecent(): Promise<RegistrySnapshot>;
  addConversation(
    projectId: string,
    title?: string,
    draft?: string,
  ): Promise<ConversationEntry>;
  updateConversation(
    id: string,
    patch: ConversationUpdate,
    epoch?:string,
  ): Promise<ConversationEntry>;
  /** Delete a LOCAL conversation (transcript + draft). Host copy remains. */
  deleteConversation(id: string): Promise<void>;
  /** Probe whether the project's Windows folder still exists on disk. */
  probeProject(id: string): Promise<{ readonly exists: boolean }>;
  /** Archive/unarchive an explicit ID set. Active runs must be excluded. */
  bulkArchiveConversations(
    ids: readonly string[],
    archived: boolean,
  ): Promise<{ count: number }>;
  /** Stage pasted text durably; rejects oversized/failed writes explicitly. */
  stageTextAttachment(
    ownerId: string,
    text: string,
    displayName: string,
  ): Promise<AttachmentDescriptor>;
  /** Re-read a staged descriptor (missing files surface, never implied). */
  statTextAttachment(id: string): Promise<AttachmentDescriptor>;
  /** Read staged bytes back (bounded; used for preview/undo/copy). */
  readTextAttachment(id: string): Promise<string>;
  /** Drop a staged attachment and its bytes. */
  removeTextAttachment(id: string): Promise<void>;
  /** Open-file picker; returns the paths the user chose (selection is consent). */
  pickFilesForAttachment(): Promise<readonly string[]>;
  /** Stage a real file from disk (picker/drop path). */
  stageFileAttachment(
    ownerId: string,
    sourcePath: string,
    displayName?: string,
  ): Promise<AttachmentDescriptor>;
  /** Stage clipboard/dropped bytes under an explicit name. */
  stageBytesAttachment(
    ownerId: string,
    originalName: string,
    base64Data: string,
  ): Promise<AttachmentDescriptor>;
  /** Bounded text preview of a staged text/code attachment. */
  previewAttachmentText(
    id: string,
    ownerId: string,
    offset?: number,
    length?: number,
  ): Promise<{
    readonly text: string;
    readonly truncated: boolean;
    readonly totalBytes: number;
  }>;
  /** Image preview: data URL under the ceiling, metadata only above it. */
  previewAttachmentImage(id: string, ownerId: string): Promise<{
    readonly dataUrl: string | null;
    readonly mediaType: string;
    readonly width: number;
    readonly height: number;
    readonly truncated: boolean;
  }>;
  previewAttachmentMedia(id:string,ownerId:string):Promise<{dataUrl:string;mediaType:string}>;
  previewAttachmentPdf(id:string,ownerId:string,page:number,requestId:string):Promise<PdfAttachmentPreview>;
  cancelAttachmentPdf(requestId:string):Promise<void>;
  attachmentView(kind:'conversation'|'draft'|'closed',ownerId?:string|null,projectId?:string|null):Promise<{token:string;ownerId:string;generation:number;kind:'conversation'|'draft';projectId:string|null}|null>;
  commitDraftAttachments(conversationId:string, selectedIds:readonly string[]):Promise<readonly string[]>;
  terminalTasks(conversationId:string,versions?:Readonly<Record<string,number>>):Promise<import('./terminal-task.js').TerminalTask[]>;
  terminalTask(conversationId:string):Promise<import('./terminal-task.js').TerminalTask|null>;
  /** Actual main-window key observation; only a topmost media modal may dismiss itself. */
  onMediaEscape?(fn:(event:{at:number})=>void):()=>void;
  onTerminalTaskChanged(fn:(event:{conversationId:string})=>void):()=>void;
  /** Record that a snapshot was sent with a turn (retention lifecycle). */
  recordAttachmentSent(
    id: string,
    turnId: string,
  ): Promise<AttachmentDescriptor>;
  /** Pre-send budget over staged descriptor IDs (files + wire bytes). */
  attachmentBudget(ids: readonly string[]): Promise<{
    readonly files: number;
    readonly bytes: number;
    readonly over: string | null;
  }>;
  /** Retention preview: every staged row with age, size, and purge verdict. */
  attachmentCandidates(
    unreferencedOlderThanMs?: number,
  ): Promise<readonly AttachmentRetention[]>;
  /**
   * Delete staged snapshots by ID. Fail-closed: sent or unknown IDs are
   * refused (returned, never thrown past the first), never force-deleted.
   */
  purgeAttachments(
    ids: readonly string[],
  ): Promise<{ readonly purged: number; readonly refused: readonly string[] }>;
  /** Remove orphaned bytes/sidecars with no live descriptor. Returns count. */
  sweepAttachmentOrphans(): Promise<{ readonly swept: number }>;
  sendTurn(
    sessionId: string,
    prompt: string,
    attachmentIds?: readonly string[],
    skillSelections?: readonly import('./provider-skills.js').SkillSelection[],
    observationRunId?:string,
  ): Promise<void>;
  stopTurn(sessionId: string): Promise<void>;
  decideApproval(approvalId: string, choiceId: string): Promise<void>;
  answerQuestion(id: string, answer: string): Promise<void>;
  modelCatalog(sessionId: string): Promise<ModelCatalogReport>;
  selectModel(
    sessionId: string,
    modelId: string,
  ): Promise<{
    readonly applied: boolean;
    readonly effectiveModelId: string | null;
    readonly note: string;
  }>;
  permissionState(sessionId: string | null): Promise<PermissionReport>;
  setPermission(
    sessionId: string,
    permission: ProductPermission,
  ): Promise<PermissionReport>;
  skillList(): Promise<SkillListReport>;
  skillInspect(skillId: string): Promise<SkillDetail>;
  setSkillEnabled(
    skillId: string,
    scope: string,
    enabled: boolean,
  ): Promise<void>;
  importSkill(path: string, name?: string): Promise<{ readonly id: string }>;
  runtimeStatus(): Promise<RuntimeStatusReport>;
  repairRuntime(): Promise<HostStatusReport>;
  museActivity(): Promise<void>;
  beginLogin(): Promise<LoginResult>;
  cancelLogin(): Promise<void>;
  authStatus(): Promise<AuthStatusReport>;
  signOut(): Promise<void>;
  getSettings(): Promise<AppPreferences>;
  setSettings(patch: PreferencesPatch): Promise<AppPreferences>;
  /** Local profile (per-device personalization; never auth proof). */
  getProfile(): Promise<LocalProfile>;
  /** Field-level profile patch; main re-validates and returns the saved profile. */
  setProfile(patch: ProfilePatch): Promise<LocalProfile>;
  /**
   * Main-owned image picker: validates, bounds, and stages the chosen
   * file. Returns a staged preview or a cancellation — never a path.
   */
  pickAvatarFile(): Promise<StagedAvatar | { readonly cancelled: true }>;
  /** Crop a staged avatar into a published 256x256 asset. */
  cropAvatarImage(req: AvatarCropRequest): Promise<AvatarCropResult>;
  /** Drop a staged avatar without publishing. */
  cancelAvatarStaging(req: { readonly stagedId: string }): Promise<void>;
  /** Bounded data-URL preview of a published app-owned avatar asset. */
  previewAvatarAsset(assetId: string): Promise<string>;
  /** Full-resolution staged source for the crop canvas (bounded ≤2048px). */
  stagedMediaSource(req: { readonly stagedId: string }): Promise<StagedMediaSource>;
  /** Publish renderer-composited crop output after main-side validation. */
  publishCroppedMedia(req: MediaPublishRequest): Promise<MediaPublishResult>;
  /** Bounded data-URL preview of a published app-owned banner asset. */
  previewBannerAsset(assetId: string): Promise<string>;
  openExternal(url: string): Promise<void>;
  observeConversationFile(conversationId:string,path:string,onSnapshot:(info:Awaited<ReturnType<PreloadApi['conversationFile']>>)=>void):()=>void;
  conversationFile(conversationId:string,path:string,action:'stat'|'preview'|'reveal'):Promise<{name:string;type:string;available:boolean;canPreview?:boolean;size?:number;sha256?:string;relativePath?:string;text?:string;truncated?:boolean;reason?:string}>;
  setConversationReasoning(conversationId:string,target:ProviderModel,selection:import('./reasoning.js').ReasoningSelection):Promise<ConversationEntry>;
  /** Native effective states (login-item readback, anti-suspend). Null fields hide. */
  getNativeState(): Promise<NativeStateReport>;
  /** User-initiated sign-in-launch toggle; resolves with the OS readback. */
  setLoginItem(want: boolean): Promise<SetLoginItemResult>;
  /** Request one OS banner for a unique agent event; main routes/dedupes. */
  emitNotification(req: NotifyEmitRequest): Promise<NotifyEmitResult>;
  /** Renderer work snapshot driving the main close guard and power owner. */
  reportWork(state: WorkReport): Promise<void>;
  /** Answer a pending Muse-styled close confirmation (UX4-02). */
  resolveClose(res: CloseResolve): Promise<void>;
  resolvePersistenceFlush(token: string, saved: boolean): Promise<void>;
  startupMark(phase: 'first-frame' | 'interactive'): Promise<void>;
  /** App-menu window commands (zoom/fullscreen/exit), closed action set.
   * 'zoom-set' carries a bounded factor (0.5–2.0). */
  windowChrome(action: WindowChromeAction, factor?: number): Promise<void>;
  /**
   * Profile-scoped LOCAL REVIEW brand overrides (beta.13.0 final): exact
   * official marks whose vendor terms require approval we do not hold live
   * under <userData>/brand-overrides/ — never inside the packaged app.
   * Renderer resolution order: override → packaged asset → neutral/text
   * fallback. Empty map when no overrides are installed.
   */
  brandOverrides(): Promise<Record<string, BrandOverrideInfo>>;
  onEvent(
    channel: BridgeEventChannel,
    listener: (payload: unknown) => void,
  ): () => void;
}

/** Native effective states behind genuine capability/readback (UX3-09). */
export interface NativeStateReport {
  readonly loginItemSupported: boolean;
  /** OS readback; null when unsupported or the OS call fails. */
  readonly loginItemEffective: boolean | null;
  readonly antiSuspendEffective:
    | 'inactive'
    | 'active-ac'
    | 'paused-battery'
    | 'unsupported';
  readonly powerSupported: boolean;
  /** True only where a real tray exists (Windows); the row hides elsewhere. */
  readonly traySupported: boolean;
  /** Display-only live-progress projection switch (MUXCODE_LIVE_PROGRESS env
   * readback; unset means on). OFF removes ONLY the status projection —
   * execution, receipts, approvals and answers are never gated by it. */
  readonly liveProgress?: boolean;
}

export interface SetLoginItemResult {
  readonly ok: boolean;
  /** OS readback after apply; null when unknown. Pref persists from this. */
  readonly effective: boolean | null;
}

export type NotifyCategory = 'approval' | 'completed' | 'failure';

export interface NotifyEmitRequest {
  readonly category: NotifyCategory;
  /** Stable conversation id (validated, ≤256 chars). */
  readonly conversationId: string;
  /** Unique event id; replays with a seen id never re-notify. */
  readonly eventId: string;
  /** Renderer snapshot: focused window already showing this conversation. */
  readonly focusedSameView: boolean;
  /** User-visible scope label (project/conversation name), never content. */
  readonly scopeLabel?: string;
}

export interface NotifyEmitResult {
  readonly shown: boolean;
  readonly reason?:
    | 'disabled-category'
    | 'duplicate'
    | 'suppressed-focused'
    | 'unsupported';
}

export interface WorkReport {
  readonly running: boolean;
  readonly approvalPending: boolean;
  readonly pendingSend: boolean;
  readonly visibleConversationId: string | null;
}

/**
 * Main asks the renderer to present the Muse-styled close confirmation
 * (UX4-02). Purpose-specific and window-scoped: carries only whether
 * active work is at stake. The renderer answers via close:resolve.
 */
export interface CloseConfirmRequest {
  readonly active: boolean;
}

export function isCloseConfirmRequest(v: unknown): v is CloseConfirmRequest {
  if (typeof v !== 'object' || v === null) return false;
  const keys = Object.keys(v);
  if (keys.length !== 1 || keys[0] !== 'active') return false;
  const active = (v as { active?: unknown }).active;
  return active === true || active === false;
}

/** Renderer answer to a close confirmation. True quits, false returns. */
export interface CloseResolve {
  readonly quit: boolean;
}

// ── Runtime readiness report (Zone C → renderer display data) ───────────────

export interface SystemCheckItem {
  readonly id: string;
  readonly label: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface RuntimeStatusReport {
  readonly museTransport?: 'active'|'suspending'|'suspended'|'waking'|'error';
  readonly checks: SystemCheckItem[];
  /** HostService lifecycle state: stopped | starting | ready | degraded | failed. */
  readonly hostState: string;
  /** Account diagnostics (proven-auth only, never self-asserted). */
  readonly auth: AuthStatusReport;
  readonly appVersion: string;
  readonly diagnosticsCode?: string;
  /** Validated release-support contact from reviewed build config. Optional:
   * absent on builds without the release-facts seam; 'unconfigured' means no
   * verified contact exists — never a renderer-supplied value. */
  readonly supportContact?: {
    readonly state: 'unconfigured' | 'invalid' | 'configured';
    readonly kind?: 'mailto' | 'https-url';
    readonly display?: string;
  };
  /** Compatibility field for static runtime reports. The installed Windows
   * controller publishes session status through observeAppUpdate. */
  readonly updateAvailability?: {
    readonly state: 'disabled' | string;
    readonly reason: string;
    readonly message: string;
  };
}

/** Engine prepare/repair outcome shown on the runtime screen. */
export interface HostStatusReport {
  readonly state: string;
  readonly detail: string;
  readonly diagnosticsCode?: string;
}

export interface LoginResult {
  /** True once a real device flow starts; false carries an honest code. */
  readonly started: boolean;
  readonly code: string;
  readonly message: string;
  /** Present when the official flow already emitted its user-visible challenge. */
  readonly challenge?: AuthChallenge;
  /** Structured diagnostics when started is false (absent otherwise). */
  readonly failure?: AuthFailureDetail;
}

/**
 * User-visible device-flow challenge from the official `muse login`.
 * The URL targets the official authorization page only (allowlisted);
 * the code is shown in the UI for the user to confirm in their browser.
 * Neither field is a credential: the official runtime keeps the granted
 * token in its own profile and the app never reads it.
 */
export interface AuthChallenge {
  readonly url: string;
  readonly userCode: string;
}

/**
 * Auth diagnostics states. Mirrors the domain auth machine
 * (@muse-code-desktop/domain/auth); duplicated here so the contracts
 * package gains no new dependency (workspace link churn).
 */
export type AuthState =
  | 'runtime-unavailable'
  | 'runtime-preparing'
  | 'unauthenticated'
  | 'login-pending'
  | 'authenticated'
  | 'login-expired'
  | 'login-failed';

export interface AuthStatusReport {
  readonly state: AuthState;
  readonly detail: string;
  /** True only after a host-proven success (never self-asserted). */
  readonly lastProven: boolean;
  /** Last terminal login failure (absent when no failure is on record). */
  readonly failure?: AuthFailureDetail;
  /** Login target actually used (distro + binary + routing mode). */
  readonly target?: AuthLoginTarget;
}

/**
 * Structured, user-visible auth-failure diagnostics. Every field is safe to
 * display: no tokens, cookies, passwords, auth files, or raw process output
 * — captured output is reduced to a redacted one-line summary by the domain
 * layer before it ever reaches this shape.
 */
export interface AuthFailureDetail {
  /** Stable machine code (never collapsed to a generic failure). */
  readonly code: string;
  /** Parser stage observed when the flow settled (idle|challenge|waiting|…). */
  readonly stage: string;
  /** Runtime label the flow targeted (native engine; reserved, rarely set). */
  readonly distro?: string;
  /** Muse binary reference used (when resolved). */
  readonly museBin?: string;
  /** How the target was chosen (native engine; reserved, rarely set). */
  readonly targetMode?: string;
  /** Official process exit code (null when never spawned / killed). */
  readonly exitCode?: number | null;
  /** True once the official binary printed a device challenge. */
  readonly challengeDetected: boolean;
  /** True when the official browser page was opened automatically. */
  readonly browserOpened?: boolean;
  /** Redacted one-line summary of trailing process output. */
  readonly stderrSummary?: string;
  /**
   * Runtime-enumeration evidence (reserved, rarely set):
   * process exit, detected output encoding, decoded count, parsed names.
   * Names are local system labels — never credentials or auth material.
   */
  readonly distroDiscovery?: DistroDiscoveryEvidence;
}

/** Safe, UI-displayable record of a runtime-listing attempt. */
export interface DistroDiscoveryEvidence {
  readonly exitCode: number | null;
  /** Detected management-output encoding (utf16le | utf8). */
  readonly encoding: string;
  readonly distroCount: number;
  readonly distros: readonly string[];
}

/** Login target surfaced for diagnostics (what was actually attempted). */
export interface AuthLoginTarget {
  readonly distro: string;
  readonly museBin: string;
  readonly mode: string;
}

/** Renderer-facing turn streaming pushed over 'turn:event'. Every text chunk
 * is host-authored (official item/delta frames); 'done' carries the final
 * accumulated text only after the host settles the turn. Approval prompts
 * are real host `approval/requested` frames relayed verbatim in shape
 * (never invented); answering one resolves the host's pending decision. */
export type TurnEvent =
  | {readonly type:'reasoning';readonly sessionId:string;readonly receipt:import('./reasoning.js').ReasoningReceipt}
  | { readonly type: 'tool'; readonly sessionId: string; readonly activity: import('./providers.js').ToolActivity }
  | { readonly type: 'eco'; readonly sessionId: string; readonly event: import('./providers.js').EcoTimelineEventPayload }
  | {
      readonly type: 'delta';
      readonly sessionId: string;
      readonly text: string;
    }
  | {
      readonly type: 'done';
      readonly sessionId: string;
      readonly turnId: string;
      readonly text: string;
    }
  | {
      readonly type: 'failed';
      readonly sessionId: string;
      readonly code: string;
      readonly message: string;
    }
  | {
      readonly type: 'stopped';
      readonly sessionId: string;
      readonly turnId: string;
    }
  | {
      readonly type: 'approval:requested';
      readonly sessionId: string;
      readonly approval: ApprovalPrompt;
    }
  | {
      readonly type: 'approval:resolved';
      readonly sessionId: string;
      readonly approvalId: string;
      readonly choiceId: string;
    };

/** One host approval choice, shown with the host's own label. */
export interface ApprovalChoiceView {
  readonly choiceId: string;
  readonly label: string;
  readonly decision: string;
  readonly scope: string;
  readonly rulePreview?: string;
}

/** Renderer-safe projection of an official approval request. */
export interface ApprovalPrompt {
  readonly approvalId: string;
  readonly sessionId: string;
  readonly toolName: string;
  readonly turnId: string;
  /** Human summary built main-side (command/path/url, never raw blobs). */
  readonly summary: string;
  readonly protectedWrite: boolean;
  readonly judgeEscalated: boolean;
  readonly choices: readonly ApprovalChoiceView[];
  /**
   * Host approval subject (MSP `shell | fileAccess | network | process |
   * tool`), forwarded so policy gates can classify before presenting —
   * never rendered raw. Absent on pre-subject hosts.
   */
  readonly subject?: {
    readonly kind?: string;
    readonly command?: string;
    readonly path?: string;
    readonly url?: string;
    readonly host?: string;
    readonly port?: number;
  };
}

/** Renderer-facing device-flow notifications pushed over 'auth:event'. */
export type AuthEvent =
  | { readonly type: 'challenge'; readonly challenge: AuthChallenge }
  | { readonly type: 'succeeded' }
  | {
      readonly type: 'failed';
      readonly code: string;
      readonly message: string;
      readonly failure?: AuthFailureDetail;
    }
  | { readonly type: 'cancelled' };
