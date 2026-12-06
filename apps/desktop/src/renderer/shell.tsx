import { copyUserText } from './user-clipboard.js';
import {MessageFileCard} from './message-file-card.js';
import {localOriginalAcceptance,ownsDraftFile,useAttachmentIntakeState,type LocalOriginalRequest} from './attachment-intake-state.js';
import {DraftAttachmentHandoffTray,useDraftAttachmentHandoff} from './draft-attachment-handoff.js';
import {retainLegacyMuseBinding} from './muse-connection-controller.js';
import {turnFailureMessage} from './provider-turn.js';
import { muxBoostCopy } from './muxboost/strings.js';
import { BidiText } from './bidi.js';
import { FolderDraftNavigation, type FolderDraftRequest } from './folder-draft-navigation.js';
import { CodingNoticeRecipient } from './coding-notice-recipient.js';
import { CodingTaskProgress, latestCodingTaskPlan } from './coding-task-progress.js';
// Chat shell: sidebar (projects/conversations/profile), transcript,
// composer, approval cards, details drawer. Owns the conversation runtime:
// bindings (conversation → live host session), drafts, transcripts, and
// per-session panels. Registry mutations go through the bridge and update
// the local snapshot from returned entities (single-instance app: no
// external writers to reconcile).

import * as React from 'react';
import { RichResponse } from './rich-response.js';
import {reasoningFor,type ReasoningSelection,type ScopedReasoningSelection,type ReasoningReceipt} from '@muse-code-desktop/shared-contracts';
import {isLocalConversation,localAvailability,isCloudBackend,type ChatBackendId} from '../muxboost/chat-backend.js';
import type {LocalMessage,LocalThread,LocalEvent} from '../muxboost/contracts.js';
import {useMuxBoost} from './muxboost/page.js';
import {localTurns as baseLocalTurns,LocalTurnTools,VerificationDetails,localTools} from './muxboost/local-turn.js';
import {LocalApprovalCard} from './muxboost/local-approval.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { prepareProviderSend } from './muxboost/send-assist.js';
import { AssistRow } from './muxboost/assist-row.js';
import type { TurnAssistResult } from '../muxboost/pass2-contracts.js';
import { DraftWriter, TranscriptWriter, registerDraftWriter } from './draft-writer.js';
import { ToolTimeline, mergeToolActivity, projectTurnActivity, type OwnedToolActivity } from './tool-timeline.js';
import { LiveStatus, extractToolReceiptFacts, liveProgressEnabled, type LiveSignals } from './live-progress.js';
import { byPinnedRecent } from '@muse-code-desktop/domain/registry-views';
import {
  isPathFailureCode,
  sameProviderScope,
} from '@muse-code-desktop/shared-contracts';
import type {
  ProviderConnection,
  ProviderDescriptor,
  ProviderId,
  ProviderModel,
  ProviderSessionBinding,
  ProviderEvent,
  ProviderApprovalRequest,
  ProviderSkillsReport,
} from '@muse-code-desktop/shared-contracts';
import { classifyBundledSkills } from './skill-ownership.js';
import {useNativeSkills,useMuseSkills,nativeSkillsState,museSkillsState,skillsConnectionKey} from './skill-catalog-state.js';
import {providerSkillCatalog,skillApplies,type ScopedProviderSkill} from '@muse-code-desktop/shared-contracts';
import type {ProviderSkillsMenuRow} from './provider-skills-menu.js';
import {
  PROVIDER_DISPLAY,
  connectedProviders,
  resolveFavorites,
  selectionLabel,
  type PickerProvider,
} from './provider-model-menu.js';
import {
  loadFavorites,
  saveFavorites,
  toggleFavorite,
  type ModelFavorite,
} from './model-favorites.js';
import type { ProviderPickerView } from './composer.js';
import { planModelSelection } from './provider-switch.js';
import { providerTurnReceiver } from './provider-turn.js';
import { ProviderUsageView } from './provider-usage-view.js';
import {ProfileAllowances,ConversationContext} from './provider-telemetry.js';
import type {
  ApprovalPrompt,
  AppPreferences,
  AttachmentDescriptor,
  AuthStatusReport,
  ChatMessage,
  ConversationEntry,
  LocalProfile,
  NativeStateReport,
  NotifyCategory,
  PreloadApi,
  ProductPermission,
  ProjectEntry,
  RegistrySnapshot,
  RuntimeStatusReport,
  SkillListReport,
} from '@muse-code-desktop/shared-contracts';
import { isCloseConfirmRequest, isProviderId, PROVIDER_IDS } from '@muse-code-desktop/shared-contracts';
import {
  PASTE_MAX_BYTES_LOCAL,
  classifyPaste,
  resolvePostSendDraft,
  undoInsertIndex,
} from './paste-intake.js';
import {
  Composer,
  selectedLocalSkillSlugs,
  type LocalSkillRow,
  type ChipImagePreview,
} from './composer.js';
import type { en } from './locales/en.js';
import {
  CloseConfirm,
  ModelPanel,
  PathFailureActions,
  PermissionPanel,
  RecoveryPanel,
  SettingsView,
  SkillsPanel,
  UsagePanel,
  type SettingsSection,
} from './panels.js';
import { AccountMenu, AvatarView, ProfileEditor } from './profile.js';
import { conversationOpenRoute } from './chat-open.js';
import { ProfileFrame } from './frames.js';
import { defaultProfile } from '@muse-code-desktop/domain/profile';
import {
  Button,
  Dialog,
  Drawer,
  Icon,
  IconButton,
  Menu,
  MenuTrigger,
  OverlayLayer,
  type IconName,
} from './primitives.js';
import { pickResumeStrip } from '@muse-code-desktop/domain/activity';
import {
  formatRunDuration,
  groupRunSegments,
  type RunSegment,
} from '@muse-code-desktop/domain/run-timeline';
import { validateSettingsDeepLink } from './settings-registry.js';
import {
  AddProjectDialog,
  ConfirmDialog,
  IdentityPicker,
  ProjectGlyph,
  RenameDialog,
  RevealLabel,
  UndoToast,
} from './panels.js';
import {
  findProjectByPath,
  orderedProjects,
  searchAllConversations,
  visibleConversations,
} from '@muse-code-desktop/domain/registry-views';
import {
  PROJECTLESS_PROJECT_ID,
  isProjectlessConversation,
} from '@muse-code-desktop/domain/registry-views';
import {
  DISCLOSURE_BASE,
  disclosureShown,
} from './disclosure.js';
import { ChatDisclosure, ModeSelector } from './sidebar-controls.js';
import { MuxBotScene } from './muxbot.js';
import { conversationViewState } from './chat-view-state.js';
import {
  activeDraftIdentity,
  resolveComposerSelection,
  type ProviderIdentity,
} from './composer-identity.js';
import { AppMenuBar, type CommandRegistry } from './app-menus.js';
import { ManualUpdateControl, useAppUpdate } from './app-update-menu.js';
import {CommandPalette,CurrentChatFind,shortcutCommand} from './productivity.js';
import { PluginsGallery } from './plugins.js';
import { InspectWorkspace } from './inspect-workspace.js';
import { usePersonalMuxBot } from './personal/state.js';
import { HelpSurface, type HelpView } from './help.js';
import {AttachmentPreview} from './attachment-preview.js';
import {LiveCodingProvider,LiveCodingStream} from './live-coding.js';
import { TerminalPanel, flattenWork } from './terminal-panel.js';
import {
  hasCommittedMessages,
  providerDisplayName,
} from './draft-chat.js';
import type {
  ProjectColorToken,
  ProjectIconId,
} from '@muse-code-desktop/shared-contracts';

import {ResponseActions,retryEligibility} from './response-actions.js';
import type {ResponseOrigin,ResponseRating,CommandSnapshot,ProviderCommand} from '@muse-code-desktop/shared-contracts';
type T = typeof en;

interface Turn {
  readonly localOnlyHistory?: 'legacy';
  readonly attachmentReceipts?:ChatMessage['attachmentReceipts'];
  readonly reasoningReceipt?:ReasoningReceipt;
  readonly localMessage?: LocalMessage;
  readonly responseOrigin?: ResponseOrigin;
  readonly work?: readonly OwnedToolActivity[];
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'status';
  readonly text: string;
  readonly state: string;
  /** ISO event time for honest run spans (W07); absent on pre-stamp turns. */
  readonly at?: string;
}

interface SessionFailure {
  readonly code: string;
  readonly message: string;
  readonly action: string;
  readonly correlationId: string;
  readonly distro?: string;
  readonly runtimePath?: string;
}

interface Binding {
  readonly sessionId: string;
  readonly provider?: ProviderSessionBinding;
  readonly hostSessionId?: string;
  readonly distro?: string;
  readonly runtimePath?: string;
  readonly windowsPath: string;
}

/** Application mode (beta.13.12): MuxCode workbench or the isolated MuxBot
 * mode. UI-only — switching never sends, opens sessions, or runs tools. */
export type AppMode = 'muxcode' | 'muxbot';

export interface ShellProps {
  readonly onConnections?: () => void;
  /** Current application mode; 'muxbot' renders the isolated MuxBot scene
   * in place of the workbench while every state hook stays mounted. */
  readonly appMode?: AppMode;
  /** Requests a mode switch from the brand selector. Pure UI transition. */
  readonly onModeChange?: (mode: AppMode) => void;
  readonly api: () => PreloadApi;
  readonly t: T;
  readonly dir: 'ltr' | 'rtl';
  readonly prefs: AppPreferences;
  readonly savePrefs: (patch: Partial<AppPreferences>) => Promise<void>;
  readonly initialSnap: RegistrySnapshot;
  readonly initialProjectId: string | null;
  /** Startup-restored conversation (UX3 §22); opens state only, never sends. */
  readonly initialConversationId?: string | null;
  readonly runtime: RuntimeStatusReport | null;
  readonly refreshStatus: () => Promise<void>;
  readonly auth: AuthStatusReport | null;
  readonly appVersion: string;
  readonly onSignOut: () => Promise<void>;
  readonly onBounceToSignin: (code: string) => void;
}

/**
 * Seed in-memory turns from saved bridge messages (startup restore and
 * offline viewing). Local only: no host session opens and nothing sends.
 */
export function seedTurnsFromMessages(
  messages: readonly {
    localOnlyHistory?: 'legacy';
    attachmentReceipts?:ChatMessage['attachmentReceipts'];
    id?: string;
    responseOrigin?: ResponseOrigin;
    reasoningReceipt?:ReasoningReceipt;
    work?: readonly OwnedToolActivity[];
    role: string;
    text: string;
    state: string;
    at: string;
  }[],
): Turn[] {
  return messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m, i) => ({
      id: m.id ?? `h${i}`,
      ...(m.localOnlyHistory ? {localOnlyHistory: m.localOnlyHistory} : {}),
      work: m.work,
      attachmentReceipts:m.attachmentReceipts,
      responseOrigin: m.responseOrigin,
      reasoningReceipt:m.reasoningReceipt,
      role: m.role as 'user' | 'assistant',
      text: m.text,
      state: m.state,
      at: m.at,
    }));
}

/**
 * Persist turns to bridge messages. Storage truncates past 20k chars with
 * an explicit marker stating how much was omitted (Q01); the live
 * transcript keeps the complete in-memory text.
 */
export function toChatMessages(turns: Turn[]): ChatMessage[] {
  const at = new Date().toISOString();
  return turns
    .filter((x) => x.role !== 'status' || x.state === 'completed')
    .map((x) => {
      const text =
        x.text.length > 20_000
          ? `${x.text.slice(0, 20_000)}\n\n…[truncated for storage: ${(x.text.length - 20_000).toLocaleString()} more characters]`
          : x.text;
      return { id: x.id, role: x.role, text, state: x.state, at: x.at ?? at, work: x.work, responseOrigin:x.responseOrigin,reasoningReceipt:x.reasoningReceipt,attachmentReceipts:x.attachmentReceipts };
    });
}

/** Integrated title band (V2 §12): painted by the app only while the
 * native Window Controls Overlay is visible. Draggable empty space only;
 * native minimize/maximize/close stay native in the overlay area. */
export function TitleBand({
  crumb,
  menus,
}: {
  crumb: string | null;
  menus?: React.ReactNode;
}): React.ReactElement | null {
  const [overlay, setOverlay] = useState(false);
  const [windowsControls, setWindowsControls] = useState(false);
  useEffect(() => {
    setWindowsControls(/^Win/.test(navigator.platform));
    const wco = (
      navigator as unknown as {
        windowControlsOverlay?: { visible: boolean };
      }
    ).windowControlsOverlay;
    setOverlay(wco?.visible === true);
  }, []);
  if (!overlay) {
    // Menus remain available when file:// does not expose the overlay API.
    // Windows still needs room for its native caption controls in RTL.
    if (menus !== undefined) {
      return <div role="banner" className={`titleband titleband-plain${windowsControls ? ' titleband-windows' : ''}`}>{menus}</div>;
    }
    return null;
  }
  return (
    <div role="banner" className={`titleband${windowsControls ? ' titleband-windows' : ''}`}>
      <span className="titleband-crumb">MuxCode</span>
      {menus}
    </div>
  );
}

function localTurns(thread: LocalThread) {
  return baseLocalTurns(thread).map(turn => ({ ...turn, localOnlyHistory: turn.localMessage.localOnlyHistory, attachmentReceipts: turn.localMessage.attachmentReceipts }));
}

export function Shell(props: ShellProps): React.ReactElement {
  const { api, t } = props;
  const muxCopy = React.useMemo(() => muxBoostCopy(t), [t]);
  const local = useMuxBoost();
  const [localThreads,setLocalThreads]=useState<Record<string,LocalThread>>({});
  const localRun=useRef<{id:string;events:Extract<LocalEvent,{type:'tool'}>[]}|null>(null);
  const localSubmitClaim = useRef<object | null>(null);
  // Keep an uncertain retry id across navigation. Only a changed explicit
  // request or a confirmed durable acceptance starts a new submission.
  const localSubmissions = useRef<Record<string, { key: string; id: string; generation: string; sequence: number }>>({});
  const [snap, setSnap] = useState<RegistrySnapshot>(props.initialSnap);
  const snapRef = useRef(snap);
  const snapshotEpoch = useRef(0);
  snapRef.current = snap;
  const [projectId, setProjectId] = useState<string | null>(
    props.initialProjectId,
  );
  const [convId, setConvId] = useState<string | null>(
    props.initialConversationId ?? null,
  );
  const [turnsByConv, setTurnsByConv] = useState<
    Readonly<Record<string, Turn[]>>
  >(() => {
    const restored = props.initialConversationId ?? null;
    if (restored === null) {
      return {};
    }
    const found = props.initialSnap.conversations.find(
      (c) => c.id === restored,
    );
    if (found === undefined || found.messages.length === 0) {
      return {};
    }
    return { [restored]: seedTurnsFromMessages(found.messages) };
  });
  const [bindings, setBindings] = useState<Readonly<Record<string, Binding>>>(
    {},
  );
  const [runningConv, setRunningConv] = useState<string | null>(null);
  const [busyConvs, setBusyConvs] = useState<Readonly<Record<string, boolean>>>(
    {},
  );
  const [failures, setFailures] = useState<
    Readonly<Record<string, SessionFailure>>
  >({});
  // Seeded from the boot snapshot so the resume strip and inbox see saved
  // drafts on first render; later edits and per-open hydration win locally.
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>(
    props.initialSnap.drafts,
  );
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  // F03: save failures are owner-bound — a failed write flags only the
  // conversation it belongs to, never whichever chat happens to be open.
  const [draftErrorIds, setDraftErrorIds] = useState<ReadonlySet<string>>(new Set());
  const [historyErrorIds, setHistoryErrorIds] = useState<ReadonlySet<string>>(new Set());
  const transcriptWriter = useRef<TranscriptWriter | null>(null);
  if (!transcriptWriter.current) transcriptWriter.current = new TranscriptWriter((ids) => setHistoryErrorIds(new Set(ids)));
  useEffect(() => registerDraftWriter(transcriptWriter.current!), []);
  const draftWriter = useRef<DraftWriter | null>(null);
  if (!draftWriter.current) draftWriter.current = new DraftWriter(props.initialSnap.draftRevisions ?? {},
    (id, text, revision, epoch) => api().updateConversation(id, { draft: text, draftRevision: revision }, epoch).then(() => {
      setDraftErrorIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }),
    (id) => setDraftErrorIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    }),300,id=>api().conversationWriteEpoch(id));
  useEffect(() => registerDraftWriter(draftWriter.current!), []);
  const [approvals, setApprovals] = useState<
    Readonly<Record<string, ApprovalPrompt>>
  >({});
  // Native effective states for Settings (UX3-09 readback). Null until the
  // bridge reports; rows hide their readback lines until then.
  const [nativeState, setNativeState] = useState<NativeStateReport | null>(
    null,
  );
  /** One OS banner request; main routes, dedupes, and redacts (UX3 §25). */
  function requestNotify(
    category: NotifyCategory,
    conversationId: string,
    eventId: string,
  ): void {
    const bridge = api() as Partial<PreloadApi>;
    if (typeof bridge.emitNotification !== 'function') {
      return;
    }
    const { convId: visible, snap: s } = liveRef.current;
    let focusedSameView = false;
    try {
      focusedSameView = document.hasFocus() && visible === conversationId;
    } catch {
      focusedSameView = false;
    }
    const c = s.conversations.find((x) => x.id === conversationId) ?? null;
    const p =
      c !== null
        ? (s.projects.find((x) => x.id === c.projectId) ?? null)
        : null;
    const scope =
      c === null ? null : p !== null ? `${p.label} — ${c.title}` : c.title;
    void bridge.emitNotification!({
      category,
      conversationId,
      eventId,
      focusedSameView,
      scopeLabel: scope ?? undefined,
    }).catch(() => undefined);
  }
  // Live mirror for event handlers mounted once (approval lane): they read
  // current visibility/prefs without going stale.
  const liveRef = useRef({
    convId,
    prefs: props.prefs,
    snap: props.initialSnap,
  });
  liveRef.current = { convId, prefs: props.prefs, snap };
  // Muse-styled close confirmation (UX4-02): main asks via close:confirm,
  // the modal answers via close:resolve. Null means no pending request.
  const [closeConfirm, setCloseConfirm] = useState<{ active: boolean } | null>(
    null,
  );
  useEffect(() => {
    const bridge = api() as Partial<PreloadApi>;
    if (typeof bridge.onEvent !== 'function') {
      return;
    }
    return bridge.onEvent('close:confirm', (payload: unknown) => {
      if (isCloseConfirmRequest(payload)) {
        setCloseConfirm({ active: payload.active });
      }
    });
  }, [api]);
  function answerClose(quit: boolean): void {
    setCloseConfirm(null);
    const bridge = api() as Partial<PreloadApi>;
    if (typeof bridge.resolveClose !== 'function') {
      return;
    }
    void bridge.resolveClose({ quit }).catch(() => undefined);
  }
  const closeModal = closeConfirm !== null && (
    <CloseConfirm
      t={props.t}
      active={closeConfirm.active}
      onReturn={() => answerClose(false)}
      onQuit={() => answerClose(true)}
    />
  );
  const [search, setSearch] = useState('');
  const [savedSearch, setSavedSearch] = useState<{query:string;ids:readonly string[]}|null>(null);
  const [searchBusy,setSearchBusy]=useState(false);
  const [searchError,setSearchError]=useState('');
  // SearchDialog owns the transient query view; opening never touches the
  // host session, projects, or drafts (V2 §16).
  const [searchOpen, setSearchOpen] = useState(false);
  const [paletteOpen,setPaletteOpen]=useState(false);
  const [findOwner,setFindOwner]=useState<string|null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [ratingBusy,setRatingBusy]=useState<string|null>(null);
  const [responseActionError,setResponseActionError]=useState<string|null>(null);
  const [retryConfirm,setRetryConfirm]=useState<{conversationId:string;messageId:string;ownerKey:string}|null>(null);
  const [commandSnapshot,setCommandSnapshot]=useState<CommandSnapshot|null>(null);
  const [commandErrors,setCommandErrors]=useState<Readonly<Record<string,string>>>({});
  const commandBusy=useRef(false);
  const commandOwnerKey=useRef('');
  // Routes: chat is the primary surface; settings replaces conversation
  // navigation while host owners (approval lane, catalog/skill loads below)
  // stay mounted at this level, so streams continue through route changes.
  const [route, setRouteState] = useState<
    | { name: 'chat' }
    | { name: 'projects' }
    | { name: 'plugins' }
    | { name: 'inspect' }
    | { name: 'settings'; section: SettingsSection; returnKey: string }
  >({ name: 'chat' });
  const appUpdate = useAppUpdate(props.appMode + ':' + route.name);
  // Personal MuxBot state lives at shell level so its rail/list and live
  // events stay warm across routes (Studio is a separate app mode).
  const personal = usePersonalMuxBot();
  // Sidebar visibility (View > Toggle Sidebar) and the optional read-only
  // terminal panel — hidden by default, toggled via View menu or Ctrl+`.
  const [sidebarHidden, setSidebarHidden] = useState(false);
  // beta.13.6: compact icon-rail collapse (independent of the full hide
  // above). beta.13.12: the single bounded Recent Chats list is a visible-row
  // count (4 base / +3 per Show more); no separate older subsection.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [chatVisible, setChatVisible] = useState(DISCLOSURE_BASE);
  // Help menu surfaces (beta.12.5): which Help dialog is open, if any.
  const [helpView, setHelpView] = useState<HelpView | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalChat,setTerminalChat]=useState(false);
  const liveCodingEnabled=props.prefs.liveCodingEnabled??props.prefs.chatStyle==='terminal';
  const terminalStyle=liveCodingEnabled&&!terminalChat;
  const liveViewScroll=useRef<Record<string,number>>({});
  // Font changes never change the selected Chat/Live Coding presentation.
  useEffect(() => {
    if (route.name !== 'settings') {
      return;
    }
    const bridge = api() as Partial<PreloadApi>;
    if (typeof bridge.getNativeState !== 'function') {
      return;
    }
    let live = true;
    bridge.getNativeState!()
      .then((s) => {
        if (live) setNativeState(s);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [route, api]);
  // Renderer work snapshot for the main close guard and power owner
  // (UX3-09). Reports on every transition; unknown (never reported) makes
  // main ask rather than assume idle.
  useEffect(() => {
    const bridge = api() as Partial<PreloadApi>;
    if (typeof bridge.reportWork !== 'function') {
      return;
    }
    void bridge.reportWork!({
      running: runningConv !== null,
      approvalPending: Object.keys(approvals).length > 0,
      pendingSend: sendingRef.current,
      visibleConversationId: convId,
    }).catch(() => undefined);
  }, [runningConv, approvals, convId, api]);
  const [profileOpen, setProfileOpen] = useState(false);
  const profileAnchorRef = useRef<HTMLButtonElement>(null);
  // Local profile (UX3 §§08-09): per-device personalization loaded once at
  // shell mount. Never auth proof: the connected indicator below reads only
  // auth state, and quota never derives from this data (M07/M10/P12).
  const [profile, setProfile] = useState<LocalProfile>(() => defaultProfile());
  const [assetUrl, setAssetUrl] = useState<string | null>(null);
  const [bannerUrl, setBannerUrl] = useState<string | null>(null);
  const [profileEditor, setProfileEditor] = useState<{ origin: string } | null>(
    null,
  );
  useEffect(() => {
    let live = true;
    const bridge = api() as Partial<PreloadApi>;
    if (typeof bridge.getProfile !== 'function') return;
    bridge.getProfile!()
      .then((p) => {
        if (live) setProfile(p);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api]);
  useEffect(() => {
    const av = profile.avatar;
    if (av.kind !== 'asset') {
      setAssetUrl(null);
      return;
    }
    let live = true;
    const bridge = api() as Partial<PreloadApi>;
    if (typeof bridge.previewAvatarAsset !== 'function') return;
    bridge.previewAvatarAsset!(av.assetId)
      .then((u) => {
        if (live) setAssetUrl(u);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api, profile]);
  // Custom banner raster preview (CR-03): bounded data URL from main, never
  // a file path. Missing/corrupt assets degrade to the preset art.
  useEffect(() => {
    const b = profile.bannerAssetId;
    if (typeof b !== 'string' || b === '') {
      setBannerUrl(null);
      return;
    }
    let live = true;
    const bridge = api() as Partial<PreloadApi>;
    if (typeof bridge.previewBannerAsset !== 'function') return;
    bridge
      .previewBannerAsset(b)
      .then((u) => {
        if (live) setBannerUrl(u);
      })
      .catch(() => {
        if (live) setBannerUrl(null);
      });
    return () => {
      live = false;
    };
  }, [api, profile]);
  const profileConnected = props.auth?.state === 'authenticated';
  // Startup restore (UX3 §22) seeds into turnsByConv below: saved history
  // only, no host session, nothing sends.
  const [kebabOpen, setKebabOpen] = useState(false);
  const kebabWrapRef = useRef<HTMLSpanElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const threadContentRef = useRef<HTMLDivElement>(null);
  const scrollTops = useRef<Record<string, number>>({});
  const restorePending = useRef<string | null>(null);
  // beta.13.12 §03/§17: bounded-layout guard. The main column reports its
  // visible-box signature plus any horizontal overflow (a containment
  // defect — vertical scrolling is legal, sideways clipping is not).
  const convRoot = useRef<HTMLElement | null>(null);
  const [visibleOverflow, setVisibleOverflow] = useState<{
    key: string;
    width: number;
    height: number;
    xOverflow: number;
  } | null>(null);
  useLayoutEffect(() => {
    const root = convRoot.current;
    if (root === null || typeof ResizeObserver === 'undefined') {
      return;
    }
    const measure = (): void => {
      const r = root.getBoundingClientRect();
      setVisibleOverflow({
        key: `${Math.round(r.width)}x${Math.round(r.height)}`,
        width: r.width,
        height: r.height,
        xOverflow: Math.max(0, root.scrollWidth - root.clientWidth),
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    measure();
    return () => observer.disconnect();
  }, []);
  // ── Project organization (§09) ──
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>(
    () => props.initialProjectId ? { [props.initialProjectId]: true } : {},
  );
  // Per-project conversation disclosure counts (same 4/+3 law as the
  // global list; each project tracks its own count independently).
  const [projectChatVisible, setProjectChatVisible] = useState<
    Readonly<Record<string, number>>
  >({});
  const [archiveView, setArchiveView] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Readonly<Record<string, boolean>>>(
    {},
  );
  const [addDialog, setAddDialog] = useState<{
    path: string;
    defaultLabel: string;
    folderRequest?: FolderDraftRequest;
  } | null>(null);
  const [folderNavigation] = useState(() => new FolderDraftNavigation());
  const [renameDlg, setRenameDlg] = useState<{
    kind: 'project' | 'conv';
    id: string;
    text: string;
    origin: string;
    busy?:boolean;
    error?:string;
  } | null>(null);
  const [removeDlg, setRemoveDlg] = useState<{
    id: string;
    origin: string;
  } | null>(null);
  const [deleteDlg, setDeleteDlg] = useState<{
    id: string;
    origin: string;
  } | null>(null);
  const [identityDlg, setIdentityDlg] = useState<{
    id: string;
    label: string;
    iconId: ProjectIconId;
    colorToken: ProjectColorToken;
    origin: string;
  } | null>(null);
  const projAnchors = useRef<Record<string, HTMLElement | null>>({});
  const rowAnchors = useRef<Record<string, HTMLElement | null>>({});
  const [undo, setUndo] = useState<{ message: string; run: () => void } | null>(
    null,
  );
  const [projMenu, setProjMenu] = useState<{
    id: string;
    anchor: HTMLElement | null;
  } | null>(null);
  const [rowMenu, setRowMenu] = useState<{
    id: string;
    anchor: HTMLElement | null;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ── Product completion (§04): activity inbox, focus mode, recovery ──
  const [focusMode, setFocusMode] = useState(false);
  // beta.13.2: Activity sidebar control + inbox removed (sidebar cleanup).
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  // ── Missing-folder (§09): per-conversation offline viewing (history +
  // drafts, no session). Session-local: never persisted, never the default.
  const [offlineConvs, setOfflineConvs] = useState<
    Readonly<Record<string, boolean>>
  >({});
  // ── Composer paste intake (§11) ──
  const [descriptors, setDescriptors] = useState<
    Readonly<Record<string, AttachmentDescriptor>>
  >({});
  const [missingChips, setMissingChips] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const intake = useAttachmentIntakeState(convId);
  const pendingAttachmentUndo = useRef(new Set<string>());
  const staging = intake.pending > 0, stagedNote = intake.note, failedPaste = intake.failed, oversized = intake.oversized;
  // Sidebar section menus (§09): Select lives inside the ellipsis menus;
  // checkboxes appear only while selection mode is active.
  const [projectsMenuOpen, setProjectsMenuOpen] = useState(false);
  const [chatsMenuOpen, setChatsMenuOpen] = useState(false);
  const projectsMenuAnchor = useRef<HTMLElement | null>(null);
  const chatsMenuAnchor = useRef<HTMLElement | null>(null);
  const [chipErrors, setChipErrors] = useState<Readonly<Record<string, string>>>({});
  const [imagePreviews, setImagePreviews] = useState<
    Readonly<Record<string, ChipImagePreview | null>>
  >({});
  const [previewOpen, setPreviewOpen] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const pastedImageCount = useRef(0);
  const [effectiveModel, setEffectiveModel] = useState<string | null>(null);
  const [modelPending, setModelPending] = useState<string | null>(null);
  const [reasoningPending,setReasoningPending]=useState<string|null>(null);
  const reasoningLock=useRef(false);
  const [reasoningErrors,setReasoningErrors]=useState<Readonly<Record<string,string>>>({});
  const modelSelectionLock=useRef(false);
  // beta.12.9: a New Chat issued while a model commit is in flight is never
  // dropped silently — it replays the moment the lock releases.
  const pendingNewChatRef = useRef<(() => void) | null>(null);
  const selectionContext=useRef({convId,projectId,busy:false});
  const [modelErrors, setModelErrors] = useState<Readonly<Record<string, string>>>({});
  // MUX-04 hierarchical picker: live connections + live per-provider
  // catalogs + provider-scoped favorites. Disconnected providers never
  // contribute selectable models.
  const [providerRows, setProviderRows] = useState<
    readonly {
      readonly descriptor: ProviderDescriptor;
      readonly connection: ProviderConnection;
    }[]
  >([]);
  // Live mirror for the catalog retry fence (same pattern as bindingsRef):
  // async retry flows re-check connection generation after awaits.
  const providerRowsRef = useRef(providerRows);
  providerRowsRef.current = providerRows;
  const [providerCatalogs, setProviderCatalogs] = useState<
    Record<ProviderId, { state: 'idle' | 'loading' | 'ready' | 'empty' | 'error'; models: ProviderModel[]; error: string | null }>
  >({
    muse: { state: 'idle', models: [], error: null },
    codex: { state: 'idle', models: [], error: null },
    copilot: { state: 'idle', models: [], error: null },
    kimi: { state: 'idle', models: [], error: null },
    grok: { state: 'idle', models: [], error: null },
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerProvider, setPickerProvider] = useState<ChatBackendId | null>(null);
  const [favorites, setFavorites] = useState<ModelFavorite[]>(() =>
    loadFavorites(
      typeof localStorage !== 'undefined' ? localStorage : undefined,
    ),
  );
  const [switchConfirm, setSwitchConfirm] = useState<{
    readonly target: ProviderModel | {providerId:'muxboost-local';modelId:'high'};
    readonly sameProvider: boolean;
    readonly conversationId:string|null;
    readonly projectId:string|null;
  } | null>(null);
  /**
   * Ephemeral draft chat: a blank page with no persisted conversation row,
   * no provider session, and no sidebar entry. Provider/model switches
   * mutate draft state only; first Send commits exactly one conversation.
   */
  interface EphemeralDraft {
    readonly intakeId: string;
    readonly reasoning?:ScopedReasoningSelection;
    readonly providerId: ChatBackendId;
    readonly modelId: string;
    /** Optional project context bound at commit; null = projectless. */
    readonly projectId: string | null;
    readonly files: readonly DraftPendingFile[];
    /** Retry reuses the already-committed row instead of creating another. */
    readonly committedId?: string;
    /** Unified draft approval mode (all four backends). Committed on first Send. */
    readonly approval?: ProductPermission;
  }
  interface DraftPendingFile {
    readonly name: string;
    readonly path?: string;
    readonly file?: File;
    readonly descriptor?:AttachmentDescriptor;
  }
  const [draftChat, setDraftChat] = useState<EphemeralDraft | null>(null);
  const draftChatRef = useRef(draftChat);
  draftChatRef.current = draftChat;
  const draftHandoffs = useDraftAttachmentHandoff<DraftPendingFile>(convId);
  const draftHandoff = draftHandoffs.visible;
  const [draftText, setEphemeralDraftText] = useState('');
  const draftTextRef = useRef(draftText);
  draftTextRef.current = draftText;
  const [draftCommitOwner, setDraftCommitOwner] = useState<string | null>(null);
  const [draftPreview,setDraftPreview]=useState<AttachmentDescriptor|null>(null);
  const pendingDraftSendRef = useRef<{ ownerId: string; text: string } | null>(null);
  const [perm, setPerm] = useState<ProductPermission>('ask');
  const [providerPerm, setProviderPerm] = useState<ProductPermission | 'unknown'>('unknown');
  /** Draft-committed approval applied once the first binding appears. */
  const pendingApprovalRef = useRef<Record<string, ProductPermission>>({});
  const [permMenuOpen, setPermMenuOpen] = useState(false);
  const [confirmFull, setConfirmFull] = useState(false);
  // beta.12.9: the draft composer's Full Access goes through the same
  // confirmation dialog — never applies silently.
  const [draftConfirmFull, setDraftConfirmFull] = useState(false);
  const museSkillSnapshot=useMuseSkills(api(),providerRows.some(r=>r.descriptor.id==='muse'&&r.connection.state==='connected'),skillsConnectionKey(providerRows.find(r=>r.descriptor.id==='muse')?.connection));
  const skills=museSkillSnapshot.report;
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [localSkillRows, setLocalSkillRows] = useState<LocalSkillRow[]>([]);
  const [localSkillBusy, setLocalSkillBusy] = useState<string | null>(null);
  const [localSkillError, setLocalSkillError] = useState<string | null>(null);
  const selectedSkillRefs=useRef<Record<string,readonly (import('@muse-code-desktop/shared-contracts').SkillSelection&{marker:string})[]>>({});
  const modelAnchorRef = useRef<HTMLSpanElement>(null);
  const permAnchorRef = useRef<HTMLSpanElement>(null);
  const skillAnchorRef = useRef<HTMLSpanElement>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [exportNote, setExportNote] = useState(false);
  // Conversation-open dedup is per conversation; openGen fences stale
  // completions so a resolving older open never re-points the selection.
  const openingConvs = useRef<Set<string>>(new Set());
  const openGen = useRef(0);
  const [conversationHydration, setConversationHydration] = useState<{
    id: string; phase: 'pending' | 'error'; message?: string;
  } | null>(null);
  const hydrationRequest = useRef<{ id: string; cancel: () => void } | null>(null);
  const hydrationMounted = useRef(true);
  function cancelConversationHydration(): void {
    const request = hydrationRequest.current;
    hydrationRequest.current = null;
    request?.cancel();
    if (hydrationMounted.current) setConversationHydration(null);
  }
  function setRoute(next: typeof route): void {
    folderNavigation.cancel();
    setAddDialog(active => active?.folderRequest ? null : active);
    cancelConversationHydration();
    setRouteState(next);
  }
  useLayoutEffect(() => {
    hydrationMounted.current = true;
    return () => {
      hydrationMounted.current = false;
      folderNavigation.cancel();
      cancelConversationHydration();
    };
  }, []);
  useLayoutEffect(() => {
    cancelConversationHydration();
  }, [convId, props.appMode]);
  const museBindingEpoch=useRef(0);
  const [attachmentOpenGeneration,setAttachmentOpenGeneration]=useState(0);
  const sendingRef = useRef(false);
  const pendingLocalAssist = useRef<{ controller: AbortController; conversationId: string } | null>(null);
  const [localAssistPreparing, setLocalAssistPreparing] = useState(false);
  const [turnAssists, setTurnAssists] = useState<Record<string, TurnAssistResult>>({});
  useEffect(() => { if (pendingLocalAssist.current && pendingLocalAssist.current.conversationId !== convId) pendingLocalAssist.current.controller.abort(); }, [convId]);
  useEffect(() => () => pendingLocalAssist.current?.controller.abort(), []);
  // Live mirror: async flows re-read bindings after awaits (state closures
  // would otherwise see the pre-await snapshot and resend into the void).
  const bindingsRef = useRef(bindings);
  const providerRuns = useRef<Record<string, string>>({});
  // beta.13.4: Eco timeline diagnostics per legacy conversation.
  // Record-only: transcript, drafts, and message ordering are never touched.
  const ecoEventsRef = useRef<Record<string, unknown[]>>({});
  const [providerApprovals, setProviderApprovals] = useState<
    Record<
      string,
      {
        binding: ProviderSessionBinding;
        runId: string;
        approval: ProviderApprovalRequest;
        busy?: boolean;
        error?: string;
      }
    >
  >({});
  bindingsRef.current = bindings;

  const project = snap.projects.find((p) => p.id === projectId) ?? null;
  const conv = snap.conversations.find((c) => c.id === convId) ?? null;
  // Transcript authority: the conversation's own projectId — never the
  // sidebar's selected project. A committed chat renders its history even
  // while another project is active (beta.12.4 project-context decoupling).
  const convProject =
    conv !== null && !isProjectlessConversation(conv)
      ? (snap.projects.find((p) => p.id === conv.projectId) ?? null)
      : null;
  const isLocal = isLocalConversation(conv);
  const codingProviderId=(conv?.provider as {providerId?:unknown}|undefined)?.providerId;
  const codingNoticeEligible=Boolean(conv&&convProject&&!isLocal&&typeof codingProviderId==='string'&&codingProviderId!=='muse'&&codingProviderId!=='muxboost-local');
  // F03 (beta.13.2): an ephemeral draft owns composer identity ONLY while it
  // is the visible composer (conv === null mirrors the draft render guard).
  // A lingering draft can outlive navigation into a committed conversation;
  // it must never repaint a committed chat's provider/model identity,
  // allowance context, or skill surface.
  const activeDraft = activeDraftIdentity({ hasCommitted: conv !== null, draft: draftChat });
  // beta.13.6: ONE authoritative "draft composer is the visible surface"
  // derivation for every sidebar active indicator — same guard as the draft
  // render below (lingering drafts can outlive navigation into a committed
  // conversation and must not claim the New Chat indicator there).
  const draftView = draftChat !== null && conv === null;
  const localComposer = isLocal || activeDraft?.providerId === 'muxboost-local';
  useEffect(() => {
    let current = true;
    if (localComposer && local.api) {
      void local.api.localSkills().then(rows => { if(current){setLocalSkillRows(rows);setLocalSkillError(null);} }, error => { if(current)setLocalSkillError(error instanceof Error ? error.message : t.skillsUnavailableForProvider); });
    }
    return () => { current = false; };
  }, [localComposer, local.api, skillPickerOpen]);
  async function toggleLocalSkill(slug: string): Promise<void> {
    const skill = localSkillRows.find(s => s.slug === slug);
    if (!local.api || !skill || localSkillBusy) return;
    setLocalSkillBusy(slug);
    try { await local.api.setLocalSkill(slug, !skill.enabled);setLocalSkillRows(await local.api.localSkills());setLocalSkillError(null); }
    catch(error) { setLocalSkillError(error instanceof Error ? error.message : t.skillsUnavailableForProvider); }
    finally { setLocalSkillBusy(null); }
  }
  function useLocalSkill(slug: string): void {
    if (!localSkillRows.some(s => s.slug === slug && s.enabled)) return;
    const current = activeDraft?.providerId === 'muxboost-local' ? draftText : convId ? draftsRef.current[convId] ?? '' : '';
    const next = selectedLocalSkillSlugs(current, localSkillRows).includes(slug) ? current : `${current}${current && !current.endsWith(' ') ? ' ' : ''}$${slug} `;
    if (activeDraft?.providerId === 'muxboost-local') setEphemeralDraftText(next);
    else if (isLocal && convId) setDraftText(convId, next);
    setSkillPickerOpen(false);
  }
  // New Chat projectless conversations (no Project entry) render the
  // normal chat shell: general chat works, project tools stay unavailable.
  const isProjectless = conv !== null && isProjectlessConversation(conv);
  /** First staged chip that can never send (failed/unsupported): blocks send with its reason. */
  const blockedChip = conv
    ? chipIds(conv.id)
        .map((cid) => descriptors[cid])
        .find(
          (d) =>
            d !== undefined && d.status !== undefined && d.status !== 'ready',
        )
    : undefined;
  const binding = convId ? bindings[convId] : undefined;
  const turns = convId ? (turnsByConv[convId] ?? []) : [];
  const codingPlan = convId && binding?.provider?.providerId === 'codex'
    ? latestCodingTaskPlan(turns, convId, binding.provider.generation)
    : null;
  const failure = convId ? failures[convId] : undefined;
  // Unresumable upstream session (§03): recoverable state, never
  // Connected-but-broken. Transcript stays readable; one click drafts anew.
  const unresumableFailure =
    failure && /session-unresumable|can’t be resumed|can't be resumed/i.test(`${failure.code} ${failure.message}`)
      ? failure
      : null;
  const busy = convId ? (busyConvs[convId] ?? false) : false;
  // Explicit hydration state (beta.12.4): a committed conversation is
  // never rendered as blank while its transcript/session is still
  // resolving, and a resume failure keeps the transcript visible.
  const convViewState = conv !== null
    ? conversationViewState({
        local: isLocal,
        hasPersistedMessages: conv.messages.length > 0,
        hasTurns: turnsByConv[conv.id] !== undefined,
        threadLoaded: convId !== null && localThreads[conv.id] !== undefined,
        sessionReady: isLocal ? localThreads[conv.id] !== undefined : binding !== undefined,
        busy,
        failed: failure !== undefined,
        offline: convId !== null && offlineConvs[conv.id] === true,
      })
    : null;
  selectionContext.current={convId,projectId,busy};

  // Ephemeral draft commit: after commitDraftAndSend creates+opens the one
  // conversation and state settles, run the normal submit path exactly once.
  useEffect(()=>{
    if (pendingDraftSendRef.current === null || draftChat !== null) return;
    if (convId === null || convId !== pendingDraftSendRef.current.ownerId) return;
    const submittedText = pendingDraftSendRef.current.text;
    pendingDraftSendRef.current = null;
    void submitComposer(submittedText);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[convId, draftChat, bindings, localThreads, turnsByConv]);

  useEffect(()=>{
    if(!window.muxBoost?.importLocalChats)return;
    let closed=false;
    void window.muxBoost.importLocalChats().then(()=>api().listRecent()).then(next=>{if(!closed)setSnap(next);}).catch(()=>setNotice('Some local history could not be loaded. See MuxBoost diagnostics.'));
    return()=>{closed=true;};
  },[]);
  useEffect(()=>{if(isLocal&&convId&&!localThreads[convId]&&!openingConvs.current.has(convId))void openConversation(convId,undefined,undefined,{navigate:false});},[convId,isLocal,local.api]);
  useEffect(()=>local.api?.onEvent(event=>{
    const run=localRun.current;
    if(!run||event.conversationId!==run.id||event.type!=='tool')return;
    run.events=[...run.events,event].slice(-30);
    setTurnsByConv(prev=>({...prev,[run.id]:(prev[run.id]??[]).map(turn=>turn.id===run.id+'-local-working'?{...turn,localMessage:{id:turn.id,role:'status',text:'',at:turn.at??new Date().toISOString(),toolEvents:run.events}}:turn)}));
  }),[local.api]);

  // ── Registry helpers (bridge → local snapshot) ──────────────────────────

  function upsertConversation(c: ConversationEntry): void {
    snapshotEpoch.current++;
    setSnap((prev) => ({
      ...prev,
      conversations: prev.conversations.some((x) => x.id === c.id)
        ? prev.conversations.map((x) => (x.id === c.id ? c : x))
        : [...prev.conversations, c],
      drafts: { ...prev.drafts },
    }));
  }

  function upsertProject(p: ProjectEntry): void {
    snapshotEpoch.current++;
    setSnap((prev) => ({
      ...prev,
      projects: prev.projects.some((x) => x.id === p.id)
        ? prev.projects.map((x) => (x.id === p.id ? p : x))
        : [...prev.projects, p],
      drafts: { ...prev.drafts },
    }));
  }

  // ── Undoable metadata actions (§09: 10-second undo, host turns excluded) ──

  function showUndo(message: string, run: () => void): void {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({ message, run });
    undoTimer.current = setTimeout(() => setUndo(null), 10_000);
  }

  /** Re-focus a sidebar row after it moves (pin/archive reorder). */
  function refocusRow(rowId: string): void {
    if (typeof document === 'undefined') return;
    setTimeout(() => {
      const el = document.querySelector(`[data-row-id="${rowId}"]`);
      if (el instanceof HTMLElement) el.focus({ preventScroll: true });
    }, 0);
  }

  async function refresh(): Promise<void> {
    const epoch = snapshotEpoch.current;
    try {
      const next = await api().listRecent();
      if (epoch !== snapshotEpoch.current) return;
      setSnap(next);
      // Drop bindings for conversations that no longer exist.
      setBindings((prev) => {
        const ids = new Set(next.conversations.map((c) => c.id));
        const kept: Record<string, Binding> = {};
        for (const [k, v] of Object.entries(prev)) if (ids.has(k)) kept[k] = v;
        return kept;
      });
    } catch {
      // Snapshot stays; the next mutation surfaces the error.
    }
  }

  // ── Projects ────────────────────────────────────────────────────────────

  async function switchProject(id: string | null): Promise<void> {
    folderNavigation.cancel();
    cancelConversationHydration();
    try{const selection=await folderNavigation.after(() => api().trustedNewDraft(id));if(!selection)return;id=selection.projectId;}catch(error){setNotice(error instanceof Error?error.message:'Could not open the project.');return;}
    openGen.current++;
    setAttachmentOpenGeneration(openGen.current);
    setRoute({ name: 'projects' });
    setProjectId(id);
    setConvId(null);
    setDraftChat(null);
    setExpanded(prev => id ? { ...prev, [id]: true } : prev);
    setProfileOpen(false);
    setSelectMode(false);
    setSelected({});
    try {
      await props.savePrefs({ lastProjectId: id });
    } catch {
      // Prefs write failure is non-fatal to the switch.
    }
  }

  function basenameOf(windowsPath: string): string {
    const segs = windowsPath.split(/[\\/]+/).filter((s) => s.length > 0);
    return segs[segs.length - 1] ?? windowsPath;
  }

  function currentFolderDraft(request: FolderDraftRequest) {
    const draft = draftChatRef.current;
    return folderNavigation.current(request) && draft?.intakeId === request.intakeId &&
      !draft.committedId && !draft.files.length && !modelSelectionLock.current && !sendingRef.current ? draft : null;
  }

  async function openPickedProject(getProject: (changed: () => void) => Promise<string>, request?: FolderDraftRequest): Promise<void> {
    if (!request) return switchProject(await getProject(() => {}));
    await folderNavigation.retarget(request, () => currentFolderDraft(request), async changed => {
      const id = await getProject(changed);
      if (!currentFolderDraft(request)) return null;
      const selection = await api().trustedNewDraft(id);
      if (!selection) return null;
      changed();
      if (selection.projectId !== id) throw Error('The selected project changed.');
      return id;
    }, (id, draft) => applyDraft(id, draft, draft), async id => {
      const restored = await api().trustedNewDraft(id);
      if (!restored || restored.projectId !== id) throw Error('Could not restore the draft’s project selection.');
      setAttachmentOpenGeneration(n => n + 1);
    });
  }

  async function addProjectFlow(draftIntakeId?: string): Promise<void> {
    folderNavigation.cancel();
    const request = draftIntakeId === undefined ? undefined : folderNavigation.begin(draftIntakeId);
    try {
      const picked = await folderNavigation.after(() => request && !currentFolderDraft(request) ? Promise.resolve(null) : api().pickFolder());
      // Cancel creates no registry record and keeps selection/draft.
      if (!picked || (request && !currentFolderDraft(request))) return;
      const existing = findProjectByPath(snapRef.current, picked);
      if (existing) {
        // Existing entry focuses instead of duplicating; rename is separate.
        setNotice(t.duplicateProject);
        await openPickedProject(async () => existing.id, request);
        return;
      }
      setAddDialog({ path: picked, defaultLabel: basenameOf(picked), folderRequest: request });
    } catch (err) {
      setFailures((prev) => ({
        ...prev,
        [convId ?? 'home']: {
          code: 'PROJECT_ADD_FAILED',
          message: err instanceof Error ? err.message : t.newSessionFailed,
          action: t.chooseProject,
          correlationId: 'n/a',
        },
      }));
    }
  }

  async function createProject(spec: {
    label: string;
    iconId: ProjectIconId;
    colorToken: ProjectColorToken;
  }): Promise<void> {
    if (!addDialog) return;
    const path = addDialog.path;
    try {
      await openPickedProject(async changed => {
        const entry = await api().addProject(path, spec.label);
        changed(); // MAIN selects a newly registered project before replying.
        try {
          upsertProject(await api().updateProject(entry.id, {iconId: spec.iconId, colorToken: spec.colorToken}));
        } catch { upsertProject(entry); }
        await refresh();
        return entry.id;
      }, addDialog.folderRequest);
      setAddDialog(active => active === addDialog ? null : active);
    } catch (err) {
      setAddDialog(active => active === addDialog ? null : active);
      setFailures((prev) => ({
        ...prev,
        [convId ?? 'home']: {
          code: 'PROJECT_ADD_FAILED',
          message: err instanceof Error ? err.message : t.newSessionFailed,
          action: t.chooseProject,
          correlationId: 'n/a',
        },
      }));
    }
  }

  /** Active work requires return/stop before destructive metadata cleanup. */
  function projectHasRunning(id: string): boolean {
    if (runningConv === null) return false;
    return snap.conversations.some(
      (c) => c.id === runningConv && c.projectId === id,
    );
  }

  // Sidebar metadata actions are explicit navigation to their target. Use the
  // same MAIN transaction as opening that target; never bypass its owner guard.
  async function selectProjectAction(id:string):Promise<void>{if(selectionContext.current.projectId!==id)await switchProject(id);}
  async function selectConversationAction(id:string):Promise<void>{if(selectionContext.current.convId!==id)await openConversation(id);}

  async function removeProjectFlow(id: string): Promise<void> {
    try {
      await selectProjectAction(id);
      const removedIds = new Set(snapRef.current.conversations.filter(c => c.projectId === id).map(c => c.id));
      await api().removeProject(id);
      snapshotEpoch.current++;
      for (const c of snapRef.current.conversations) if (c.projectId === id) {draftWriter.current!.discard(c.id);transcriptWriter.current!.discard(c.id);}
      await refresh();
      setSnap((prev) => ({
        ...prev,
        projects: prev.projects.filter((p) => p.id !== id),
        conversations: prev.conversations.filter((c) => c.projectId !== id),
      }));
      setConvId(current => current !== null && removedIds.has(current) ? null : current);
      setDraftChat(current => current?.projectId === id ? null : current);
      if (projectId === id||selectionContext.current.projectId===id) await switchProject(null);
      setRemoveDlg(null);
    } catch {
      // Removal failure leaves the project in place; nothing deleted.
      setRemoveDlg(null);
    }
  }

  async function saveRename(text: string): Promise<void> {
    if (!renameDlg||renameDlg.busy) return;
    const { kind, id } = renameDlg;
    setRenameDlg(current=>current?.id===id?{...current,busy:true,error:undefined}:current);
    try {
      if (kind === 'project') {
        await selectProjectAction(id);
        upsertProject(await api().updateProject(id, { label: text }));
      } else {
        await selectConversationAction(id);
        upsertConversation(await api().updateConversation(id, { title: text }));
      }
      refocusRow(`${kind}-${id}`);
    } catch {
      setRenameDlg(current=>current?.id===id&&current.kind===kind?{...current,busy:false,error:props.dir==='rtl'?'تعذر حفظ الاسم. حاول مجددًا.':'Could not save the name. Try again.'}:current);
      return;
    }
    setRenameDlg(null);
  }

  async function saveIdentity(): Promise<void> {
    if (!identityDlg) return;
    const { id, label, iconId, colorToken } = identityDlg;
    try {
      await selectProjectAction(id);
      upsertProject(await api().updateProject(id, { label: label.trim(), iconId, colorToken }));
      refocusRow(`project-${id}`);
    } catch {
      // Identity failure: the old glyph stays.
    }
    setIdentityDlg(null);
  }

  async function deleteConvFlow(id: string): Promise<void> {
    if (id === runningConv) return;
    try {
      await selectConversationAction(id);
      await api().deleteConversation(id);
      snapshotEpoch.current++;
      draftWriter.current!.discard(id);
      transcriptWriter.current!.discard(id);
      if (convId === id) setConvId(null);
      await refresh();
    } catch {
      // Deletion failure: the conversation stays with its draft.
    }
    setDeleteDlg(null);
  }

  // ── Paste staging (§11): transactional intake, durable staging ──

  function chipIds(id: string): string[] {
    return [
      ...(snapRef.current.conversations.find((c) => c.id === id)?.attachments ??
        []),
    ];
  }

  /** Local descriptors are independent of provider/session readiness. */
  async function hydrateChips(
    id: string,
    attachments: readonly string[],
  ): Promise<void> {
    const hydrationGen=openGen.current;
    const current=()=>selectionContext.current.convId===id&&openGen.current===hydrationGen;
    if(!current())return;
    await attachmentContext.current;
    if(!current())return;
    for (const aid of attachments) {
      try {
        if(!current())return;
        const d = await api().statTextAttachment(aid);
        if(!current())return;
        setDescriptors((prev) => ({ ...prev, [aid]: d }));
        setMissingChips((prev) => {
          if (!(aid in prev)) return prev;
          const next = { ...prev };
          delete next[aid];
          return next;
        });
      } catch {
        if(!current()||!chipIds(id).includes(aid))continue;
        // Missing bytes surface on the chip; content is never implied.
        setMissingChips((prev) => ({ ...prev, [aid]: true }));
      }
    }
  }

  // Run after selection commits, including offline/error history and startup.
  // The reactive open generation also covers reopening the same conversation;
  // hydrateChips still acknowledges the main owner and rejects stale results.
  const attachmentContext=useRef<ReturnType<PreloadApi['attachmentView']>>(Promise.resolve(null));
  const attachmentContextKey=useRef('');
  const attachmentDraftScope=useRef<{ownerId:string;generation:number}|null>(null);
  function openAttachmentContext(kind:'conversation'|'draft'|'closed',id:string|null,project:string|null,generation:number){const key=kind+':'+(id??'')+':'+generation;if(key!==attachmentContextKey.current){attachmentContextKey.current=key;const retained=kind==='draft'&&attachmentDraftScope.current?.generation===generation?attachmentDraftScope.current.ownerId:id;attachmentContext.current=api().attachmentView(kind,retained,project).then(v=>{if(v?.kind==='draft'&&attachmentContextKey.current===key)attachmentDraftScope.current={ownerId:v.ownerId,generation};return v;}).catch(error=>{if(attachmentContextKey.current===key)attachmentContextKey.current='';throw error;});}return attachmentContext.current;}
  useLayoutEffect(()=>{const kind=route.name!=='chat'?'closed':draftChat&&!convId?'draft':convId?'conversation':'closed';void openAttachmentContext(kind,convId,draftChat&&!convId?draftChat.projectId:projectId,attachmentOpenGeneration).catch(()=>null);setDraftPreview(null);},[convId,attachmentOpenGeneration,route.name]);
  // Cosmetic navigation keeps MAIN's selected owner and bounded disclosure lifetime.
  // Native context transitions and explicit revocation remain MAIN authority decisions.
  async function previewDraftFile(file: DraftPendingFile, _index: number) {
    const draftOwner = draftChatRef.current;
    if (!draftOwner) return;
    const contextKey = attachmentContextKey.current;
    const current = () => attachmentContextKey.current === contextKey && ownsDraftFile(draftChatRef.current, draftOwner.intakeId, file);
    try {
      const scope = await attachmentContext.current;
      if (!current()) return;
      if (!scope || scope.kind !== 'draft') throw Error('ATTACH_OWNER');
      let descriptor = file.descriptor;
      if (!descriptor || descriptor.ownerId !== scope.ownerId) {
        if (file.path) descriptor = await api().stageFileAttachment(scope.ownerId, file.path);
        else if (file.file) {
          if (file.file.size > 32 * 1024 * 1024) throw Error('ATTACH_TOO_LARGE');
          const url = await readFileAsDataUrl(file.file);
          if (!current()) return;
          descriptor = await api().stageBytesAttachment(scope.ownerId, file.name, url.split(',', 2)[1] ?? '');
        } else return;
        if (!current()) {
          await api().removeTextAttachment(descriptor.id).catch(() => undefined);
          return;
        }
        const staged = descriptor;
        setDraftChat(old => ownsDraftFile(old, draftOwner.intakeId, file) ? { ...old!, files: old!.files.map(f => f === file ? { ...f, descriptor: staged } : f) } : old);
      }
      if (current()) setDraftPreview(descriptor);
    } catch (error) {
      if (current()) setOwnedError(setChipErrors, null, error instanceof Error ? error.message : t.pasteFailed);
    }
  }
  useLayoutEffect(()=>{const y=liveViewScroll.current[(convId??'draft')+':'+terminalStyle];if(y!==undefined&&timelineRef.current)timelineRef.current.scrollTop=y;},[terminalStyle,convId]);
  const attachmentHydrationKey=React.useMemo(()=>(conv?.attachments??[]).join('\0'),[conv?.attachments]);
  useEffect(()=>{
    if(convId&&attachmentHydrationKey)void hydrateChips(convId,chipIds(convId)).catch(()=>undefined);
  },[convId,attachmentHydrationKey,attachmentOpenGeneration,route.name]);

  async function stagePastedText(
    ownerId: string,
    text: string,
    caret: number,
  ): Promise<void> {
    const decision = classifyPaste(
      text,
      props.prefs.pasteThreshold,
      PASTE_MAX_BYTES_LOCAL,
    );
    if (decision.kind === 'inline') return;
    if (decision.kind === 'oversized') {
      intake.setOversized(ownerId, { chars: decision.chars, bytes: decision.bytes, text });
      return;
    }
    const writeEpoch = api().conversationWriteEpoch(ownerId);
    const finishStaging = intake.begin(ownerId);
    setOwnedError(setChipErrors, ownerId, null);
    try {
      if (!writeEpoch) throw Error('CONVERSATION_EPOCH_STALE');
      const n = chipIds(ownerId).length + 1;
      const descriptor = await api().stageTextAttachment(
        ownerId,
        text,
        `Pasted text ${String(n).padStart(2, '0')}.txt`,
      );
      upsertConversation(
        await api().updateConversation(ownerId, {
          attachments: [...chipIds(ownerId), descriptor.id],
        }, writeEpoch),
      );
      setDescriptors((prev) => ({ ...prev, [descriptor.id]: descriptor }));
      intake.setNote(ownerId, {
        chars: descriptor.charCount,
        bytes: descriptor.byteCount,
        caret,
        id: descriptor.id,
        text,
      });
    } catch {
      // Staging failure keeps the exact payload in the recovery buffer;
      // the draft is untouched and nothing is implied about the store.
      intake.setFailed(ownerId, {
        chars: decision.chars,
        bytes: decision.bytes,
        text,
        caret,
      });
    } finally {
      finishStaging();
    }
  }

  function electronPathOf(f: File): string | null {
    const p = (f as unknown as { path?: unknown }).path;
    return typeof p === 'string' && p !== '' ? p : null;
  }

  function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () =>
        reject(new Error(`"${file.name}": could not read the file`));
      reader.onload = () => {
        if (typeof reader.result === 'string') resolve(reader.result);
        else reject(new Error(`"${file.name}": could not read the file`));
      };
      reader.readAsDataURL(file);
    });
  }

  function nextPastedImageName(mime: string): string {
    pastedImageCount.current += 1;
    const ext =
      (mime.split('/', 2)[1] ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .slice(0, 8) || 'png';
    return `Pasted image ${pastedImageCount.current}.${ext}`;
  }

  /** Stage dropped/clipboard files: disk paths stage in main; bare blobs ride base64. */
  async function stageFiles(
    ownerId: string,
    files: readonly File[],
  ): Promise<void> {
    const staged: AttachmentDescriptor[] = [];
    const failures: string[] = [];
    const writeEpoch = api().conversationWriteEpoch(ownerId);
    const finishStaging = intake.begin(ownerId);
    setOwnedError(setChipErrors, ownerId, null);
    try {
      if (!writeEpoch) throw Error('CONVERSATION_EPOCH_STALE');
      for (const f of files) {
        try {
          const diskPath = electronPathOf(f);
          if (diskPath !== null) {
            staged.push(
              await api().stageFileAttachment(
                ownerId,
                diskPath,
                f.name || undefined,
              ),
            );
          } else {
            if (f.size > 32 * 1024 * 1024) {
              throw new Error(
                `"${f.name}": exceeds the 32 MiB bridge staging cap`,
              );
            }
            const dataUrl = await readFileAsDataUrl(f);
            const base64 = dataUrl.split(',', 2)[1] ?? '';
            const name = f.name !== '' ? f.name : nextPastedImageName(f.type);
            staged.push(
              await api().stageBytesAttachment(ownerId, name, base64),
            );
          }
        } catch (err) {
          failures.push(err instanceof Error ? err.message : t.pasteFailed);
        }
      }
      if (staged.length > 0) {
        upsertConversation(
          await api().updateConversation(ownerId, {
            attachments: [...chipIds(ownerId), ...staged.map((s) => s.id)],
          }, writeEpoch),
        );
        setDescriptors((prev) => {
          const next = { ...prev };
          for (const s of staged) next[s.id] = s;
          return next;
        });
      }
      if (failures.length > 0) setOwnedError(setChipErrors, ownerId, failures.join('\n'));
    } catch (error) {
      setOwnedError(setChipErrors, ownerId, error instanceof Error ? error.message : t.pasteFailed);
    } finally {
      finishStaging();
    }
  }

  /** Attach via the open-file picker; selection is the consent. */
  async function attachViaPicker(): Promise<void> {
    if (!convId) return;
    const ownerId = convId, contextKey = attachmentContextKey.current, writeEpoch = api().conversationWriteEpoch(convId);
    const current = () => selectionContext.current.convId === ownerId && attachmentContextKey.current === contextKey;
    let paths: readonly string[];
    try {
      await attachmentContext.current;
      if (!current() || !writeEpoch) return;
      paths = await api().pickFilesForAttachment();
    } catch {
      setOwnedError(setChipErrors, ownerId, t.pasteFailed);
      return;
    }
    if (paths.length === 0 || !current()) return;
    const staged: AttachmentDescriptor[] = [];
    const failures: string[] = [];
    const finishStaging = intake.begin(ownerId);
    setOwnedError(setChipErrors, ownerId, null);
    try {
      for (const p of paths) {
        try {
          if (!current()) return;
          staged.push(await api().stageFileAttachment(ownerId, p));
        } catch (err) {
          failures.push(err instanceof Error ? err.message : t.pasteFailed);
        }
      }
      if (staged.length > 0) {
        upsertConversation(
          await api().updateConversation(ownerId, {
            attachments: [...chipIds(ownerId), ...staged.map((s) => s.id)],
          }, writeEpoch),
        );
        setDescriptors((prev) => {
          const next = { ...prev };
          for (const s of staged) next[s.id] = s;
          return next;
        });
      }
      if (failures.length > 0) setOwnedError(setChipErrors, ownerId, failures.join('\n'));
    } catch (error) {
      setOwnedError(setChipErrors, ownerId, error instanceof Error ? error.message : t.pasteFailed);
    } finally {
      finishStaging();
    }
  }

  async function toggleChipPreview(id: string): Promise<void> {
    if (previewOpen[id] === true) {
      setPreviewOpen((prev) => ({ ...prev, [id]: false }));
      return;
    }
    // Open only once the preview resolves: a failed fetch opens too, so
    // the chip explains the missing preview instead of implying one.
    try {
      const preview = await api().previewAttachmentImage(id,convId??'');
      setImagePreviews((prev) => ({ ...prev, [id]: preview }));
    } catch {
      setImagePreviews((prev) => ({ ...prev, [id]: null }));
    }
    setPreviewOpen((prev) => ({ ...prev, [id]: true }));
  }

  async function onComposerPaste(
    e: React.ClipboardEvent<HTMLTextAreaElement>,
  ): Promise<void> {
    if (!convId) return;
    // Local chat stages dropped/pasted files through the same
    // conversation-scoped store; .txt reaches MU-1, images stay out.
    if(isLocal){
      const viaLocalFiles=Array.from(e.clipboardData?.files??[]);
      if(viaLocalFiles.length>0){e.preventDefault();await stageFiles(convId,viaLocalFiles);}
      return;
    }
    const viaFiles = Array.from(e.clipboardData?.files ?? []);
    const viaItems: File[] = [];
    for (const item of Array.from(e.clipboardData?.items ?? [])) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f && !viaFiles.includes(f)) viaItems.push(f);
      }
    }
    if (viaFiles.length + viaItems.length > 0) {
      e.preventDefault();
      await stageFiles(convId, [...viaFiles, ...viaItems]);
      return;
    }
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (text === '') return;
    const decision = classifyPaste(
      text,
      props.prefs.pasteThreshold,
      PASTE_MAX_BYTES_LOCAL,
    );
    if (decision.kind === 'inline') return; // default path proceeds untouched
    e.preventDefault();
    const target = e.target as HTMLTextAreaElement | null;
    await stagePastedText(convId, text, target?.selectionStart ?? draft.length);
  }

  async function onComposerDrop(files: readonly File[]): Promise<void> {
    if (!convId || files.length === 0) return;
    await stageFiles(convId, files);
  }

  async function removeChip(id: string, ownerId = convId, writeEpoch = ownerId ? api().conversationWriteEpoch(ownerId) : undefined): Promise<boolean> {
    if (!ownerId || !writeEpoch) return false;
    const ids = chipIds(ownerId).filter((x) => x !== id);
    try {
      upsertConversation(
        await api().updateConversation(ownerId, { attachments: ids }, writeEpoch),
      );
    } catch {
      setOwnedError(setChipErrors, ownerId, t.attachmentRemoveFailed);
      return false;
    }
    try {
      await api().removeTextAttachment(id);
    } catch {
      // Bytes already gone: the ref removal above is what matters.
    }
    setDescriptors((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setMissingChips((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setImagePreviews((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setPreviewOpen((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    intake.clearFileNote(ownerId, [id]);
    setOwnedError(setChipErrors, ownerId, null);
    return true;
  }

  /** Undo a staged chip: exact staged bytes back at the captured caret. */
  async function undoStagedChip(): Promise<void> {
    if (!stagedNote || !convId) return;
    const ownerId = convId, { id, caret } = stagedNote;
    const writeEpoch = api().conversationWriteEpoch(ownerId);
    if (!writeEpoch || pendingAttachmentUndo.current.has(id)) return;
    pendingAttachmentUndo.current.add(id);
    try {
      const back = await api().readTextAttachment(id);
      if (!await removeChip(id, ownerId, writeEpoch)) return;
      intake.clearFileNote(ownerId, [id]);
      const currentDraft = draftsRef.current[ownerId] ?? '';
      const at = undoInsertIndex(caret, currentDraft.length);
      setDraftText(ownerId, currentDraft.slice(0, at) + back + currentDraft.slice(at));
    } catch {
      setOwnedError(setChipErrors, ownerId, t.pasteFailed);
    } finally {
      pendingAttachmentUndo.current.delete(id);
    }
  }

  function insertFailedInline(): void {
    if (!failedPaste || !convId) return;
    const at = undoInsertIndex(failedPaste.caret, draft.length);
    setDraftText(
      convId,
      draft.slice(0, at) + failedPaste.text + draft.slice(at),
    );
    intake.setFailed(convId, null);
  }

  async function copyString(text: string, onDone: () => void): Promise<void> {
    try {
      await copyUserText(text);
      onDone();
    } catch {
      // Keep the buffer and panel available for retry or manual copy.
      setNotice(t.clipboardUnavailable);
    }
  }

  async function bulkArchiveSelected(): Promise<void> {
    const ids = Object.keys(selected).filter((k) => selected[k] === true);
    // Never include an invisible active run.
    const safe = ids.filter((id) => id !== runningConv);
    if (safe.length === 0) return;
    try {
      await api().bulkArchiveConversations(safe, true);
      await refresh();
      setSelectMode(false);
      setSelected({});
      showUndo(t.toastArchived, () => {
        void (async () => {
          try {
            await api().bulkArchiveConversations(safe, false);
            await refresh();
          } catch {
            // Undo failure: items stay archived; nothing hidden silently.
          }
        })();
      });
    } catch {
      // Bulk failure: selection stays so the user can retry; nothing hidden.
    }
  }

  // ── Routes ────────────────────────────────────────────────────────────

  /**
   * Canonical model selection lives in the composer picker (MUX-04 §04):
   * a legacy Models deep-link lands back in the workspace with the draft
   * intact and focus in the message box — never a competing models page.
   */
  function openComposerPicker(): void {
    setProfileOpen(false);
    setKebabOpen(false);
    if (timelineRef.current !== null && convId !== null) {
      scrollTops.current[convId] = timelineRef.current.scrollTop;
      restorePending.current = convId;
    }
    setRoute({ name: 'chat' });
    if (typeof document !== 'undefined') {
      document
        .getElementById('composer-input')
        ?.focus({ preventScroll: true });
    }
  }

  function openSettings(section: SettingsSection, returnKey: string): void {
    if (section === 'models') {
      openComposerPicker();
      return;
    }
    if (section === 'plugins') {
      // Plugins live in the main-screen gallery (beta.12.4); settings
      // deep-links redirect there instead of opening a settings page.
      setProfileOpen(false);
      setKebabOpen(false);
      setRoute({ name: 'plugins' });
      return;
    }
    const valid = validateSettingsDeepLink(section);
    setProfileOpen(false);
    setKebabOpen(false);
    // The settings route unmounts the timeline: persist its scroll position.
    if (timelineRef.current !== null && convId !== null) {
      scrollTops.current[convId] = timelineRef.current.scrollTop;
      restorePending.current = convId;
    }
    setRoute({ name: 'settings', section: valid ?? 'general', returnKey });
  }

  function closeSettings(): void {
    const key = route.name === 'settings' ? route.returnKey : 'profile-trigger';
    setRoute({ name: 'chat' });
    // Return focus to the settings entry point; composer as fallback.
    if (typeof document !== 'undefined') {
      const trigger = document.querySelector(`[data-trigger-key="${key}"]`);
      if (trigger instanceof HTMLElement) {
        trigger.focus({ preventScroll: true });
      } else {
        document
          .getElementById('composer-input')
          ?.focus({ preventScroll: true });
      }
    }
  }

  // ── Conversations ───────────────────────────────────────────────────────

  /**
   * Ephemeral New Chat: opens a blank draft page immediately. Nothing is
   * persisted (no conversation row, no provider session, no sidebar entry)
   * until the first Send commits exactly one conversation. The draft keeps
   * the current backend when it can serve general chat, else MU-1 local.
   * An explicit target (cross-provider modal confirm) selects that backend.
   */
  /** Release the model-selection lock, then run a queued New Chat (if any). */
  function releaseModelLock(): void {
    modelSelectionLock.current = false;
    const pending = pendingNewChatRef.current;
    pendingNewChatRef.current = null;
    pending?.();
  }

  async function openDraft(ownerProjectId: string | null, target?: { providerId: ChatBackendId; modelId: string }): Promise<void> {

    // beta.12.9 P0: a draft is pure UI state — a running/busy conversation or
    // an in-flight hydration must never silently swallow the command (the old
    // early-return left the user on the projectless home whose only action is
    // Add Project, reading as "New Chat routed to Create Project").
    folderNavigation.cancel();
    if (modelSelectionLock.current) {
      pendingNewChatRef.current = () => openDraft(ownerProjectId, target);
      return;
    }
    cancelConversationHydration();
    try {
      const selection = await folderNavigation.after(() => api().trustedNewDraft(ownerProjectId));
      if (selection) applyDraft(selection.projectId, target);
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not change the trusted conversation.'); }
  }

  function applyDraft(ownerProjectId: string | null, target?: {providerId: ChatBackendId; modelId: string}, folderDraft?: EphemeralDraft): void {
    setNotice(null);
    cancelConversationHydration();
    // Supersede any in-flight conversation open: a stale hydration must
    // never re-point selection back to a committed row over this draft.
    openGen.current++;
    setAttachmentOpenGeneration(openGen.current);
    try { void draftWriter.current!.flushAll(); } catch { /* selection survives */ }
    // A superseded first-send must never fire into the new draft.
    pendingDraftSendRef.current = null;
    setOwnedError(setModelErrors, null, null);
    setSwitchConfirm(null);
    setPickerOpen(false);
    setPickerProvider(null);
    // beta.13.6: New Chat is an authoritative navigation — a Create Project
    // surface or dialog can never remain as stale state over the draft.
    setAddDialog(null);
    const keep = target ?? currentDraftBackend();
    // Cross-provider drafts keep the product-level draft selection (never
    // provider-private state). Every FRESH draft starts at the global
    // default permission (Settings > Permissions); only an explicit-target
    // re-entry (cross-provider confirm mid-setup) preserves the in-flight
    // draft's own per-chat choice so it is never silently downgraded.
    const approval = folderDraft ? 'ask' : (target !== undefined ? draftChat?.approval : undefined) ?? props.prefs.defaultPermission;
    setDraftChat({ intakeId: crypto.randomUUID(), providerId: keep.providerId, modelId: keep.modelId,
      projectId: ownerProjectId, files: [], approval, reasoning: folderDraft?.reasoning });
    if (!folderDraft) setEphemeralDraftText('');
    else setOwnedError(setChipErrors, null, null);
    setProjectId(ownerProjectId);
    setRoute({ name: 'chat' });
    setConvId(null);
  }

  /** Backend the next draft keeps: current conversation backend, else MU-1 when ready, else Meta. */
  function currentDraftBackend(): { providerId: ChatBackendId; modelId: string } {
    if (isLocal) return { providerId: 'muxboost-local', modelId: 'high' };
    if (localAvailability(local.snapshot, muxCopy) === null) return { providerId: 'muxboost-local', modelId: 'high' };
    const pid = currentProviderId() ?? 'muse';
    const rawProvider = conv?.provider as { providerId?: unknown; modelId?: unknown } | undefined;
    const rawModel = rawProvider?.modelId;
    const mid = binding?.provider?.modelId ?? (typeof rawModel === 'string' ? rawModel : undefined) ?? effectiveModel;
    if (typeof mid === 'string' && resolvePickerTarget(pid, mid)) return { providerId: pid, modelId: mid };
    return { providerId: 'muse', modelId: typeof mid === 'string' ? mid : '' };
  }

  function startGlobalChat(): void {
    openDraft(null);
  }

  function startProjectChat(ownerProjectId: string): void {
    if (!snapRef.current.projects.some(p => p.id === ownerProjectId)) return;
    setExpanded(prev => ({ ...prev, [ownerProjectId]: true }));
    openDraft(ownerProjectId);
  }

  /**
   * Commit the draft's single conversation (create + open). Idempotent per
   * draft via committedId: a failed first send reuses the same row on retry
   * instead of spawning another empty chat.
   * beta.13.1 (F01): the accepted text is persisted as the conversation's
   * draft inside the SAME create call — the committed row is durable truth
   * before any provider/session binding can fail.
   */
  async function commitDraftConversation(draft?: string, onCommitted?: (id: string) => void): Promise<ConversationEntry> {
    const d = draftChat;
    if (!d) throw Error('No draft chat.');
    const draftSelection = openGen.current;
    if (d.committedId) {
      const existing = snap.conversations.find((c) => c.id === d.committedId);
      if (existing) {
        onCommitted?.(existing.id);
        setProjectId(d.projectId);
        await openConversation(existing.id, existing, undefined, { expectedDraft: d.intakeId, expectedOpenGeneration: draftSelection });
        return existing;
      }
    }
    const projectRef = d.projectId ?? PROJECTLESS_PROJECT_ID;
    let c: ConversationEntry;
    if (d.providerId === 'muxboost-local') {
      if (!local.api) throw Error('Local backend is unavailable.');
      c = await local.api.newLocalConversation(d.projectId, draft);
    } else if (d.providerId === 'muse') {
      c = await api().addConversation(projectRef, undefined, draft);
    } else {
      const target = d.modelId ? resolvePickerTarget(d.providerId, d.modelId) : null;
      const live = providerRowsRef.current.find((r) => r.descriptor.id === d.providerId)?.connection;
      if (!target || !live || live.state !== 'connected' || !sameProviderScope(live, target)) {
        throw Error(t.modelUnavailable ?? 'Selected model is unavailable.');
      }
      c = await api().providerConversationNew(projectRef, target, draft);
    }
    onCommitted?.(c.id);
    draftHandoffs.begin(c.id, d.intakeId, d.files);
    setDraftChat(current => current?.intakeId === d.intakeId ? { ...current, committedId: c.id } : current);
    upsertConversation(c);
    if (draftChatRef.current?.intakeId !== d.intakeId || openGen.current !== draftSelection) {
      draftHandoffs.fail(c.id, d.intakeId, 'File preparation paused. Open this chat and retry.');
      throw Error('File preparation paused. Open this chat and retry.');
    }
    const selectedIds = d.files.flatMap(file => file.descriptor ? [file.descriptor.id] : []);
    if (selectedIds.length) {
      await attachmentContext.current;
      const adopted = await api().commitDraftAttachments(c.id, selectedIds);
      c = { ...c, attachments: adopted };
      upsertConversation(c);
    }
    if (draftChatRef.current?.intakeId !== d.intakeId || openGen.current !== draftSelection) throw Error('File preparation paused. Open this chat and retry.');
    setProjectId(d.projectId);
    await openConversation(c.id, c, d.providerId === 'muse' && d.modelId ? d.modelId : undefined, { expectedDraft: d.intakeId, expectedOpenGeneration: draftSelection });
    return c;
  }

  /** Keep original inputs visible until every staged ID belongs to the committed row. */
  async function stageDraftFiles(id: string, token: string, files: readonly DraftPendingFile[]): Promise<void> {
    const writeEpoch = api().conversationWriteEpoch(id);
    const contextKey = attachmentContextKey.current;
    const current = () => selectionContext.current.convId === id && attachmentContextKey.current === contextKey && api().conversationWriteEpoch(id) === writeEpoch;
    await attachmentContext.current;
    if (!writeEpoch || !current()) throw Error('File preparation paused. Open this chat and retry.');
    for (const f of files) {
      if (!current()) throw Error('File preparation paused. Open this chat and retry.');
      if (f.descriptor && chipIds(id).includes(f.descriptor.id)) continue;
      let descriptor = f.descriptor?.ownerId === id ? f.descriptor : undefined;
      if (!descriptor) {
        const path = f.path ?? (f.file ? electronPathOf(f.file) : null);
        if (path) descriptor = await api().stageFileAttachment(id, path, f.name);
        else if (f.file) {
          if (f.file.size > 32 * 1024 * 1024) throw Error(`"${f.name}": exceeds the 32 MiB bridge staging cap`);
          const dataUrl = await readFileAsDataUrl(f.file);
          if (!current()) throw Error('File preparation paused. Open this chat and retry.');
          descriptor = await api().stageBytesAttachment(id, f.name, dataUrl.split(',', 2)[1] ?? '');
        } else throw Error(`"${f.name}": original file is unavailable`);
        // If navigation interrupts the registry write, retry reuses these exact bytes.
        draftHandoffs.replace(id, token, f, { ...f, descriptor });
      }
      if (!current()) throw Error('File preparation paused. Open this chat and retry.');
      upsertConversation(await api().updateConversation(id, { attachments: [...new Set([...chipIds(id), descriptor.id])] }, writeEpoch));
      const stagedDescriptor = descriptor;
      setDescriptors(prev => ({ ...prev, [stagedDescriptor.id]: stagedDescriptor }));
    }
  }

  async function retryDraftFiles(id: string): Promise<void> {
    if (selectionContext.current.convId !== id) return;
    const handoff = draftHandoffs.retry(id);
    if (!handoff) return;
    try {
      await stageDraftFiles(id, handoff.token, handoff.files);
      draftHandoffs.finish(id, handoff.token);
      setDraftChat(current => current?.intakeId === handoff.token && current.committedId === id ? null : current);
    } catch (error) {
      draftHandoffs.fail(id, handoff.token, error instanceof Error ? error.message : t.pasteFailed);
    }
  }

  async function removePendingDraftFile(id: string, token: string, file: DraftPendingFile): Promise<void> {
    const current = draftHandoffs.get(id);
    if (selectionContext.current.convId !== id || current?.token !== token || !current.files.includes(file)) return;
    // Claim this owner's handoff so retry and remove cannot act on the same input.
    const handoff = draftHandoffs.retry(id);
    if (!handoff) return;
    try {
      const attachmentId = file.descriptor?.id;
      if (attachmentId && chipIds(id).includes(attachmentId)) {
        if (!await removeChip(attachmentId, id)) throw Error(t.attachmentRemoveFailed);
      } else if (attachmentId) {
        // Only the current owner can dispose an unregistered snapshot. A stale
        // scope leaves unreferenced bytes subject to normal attachment retention.
        await api().removeTextAttachment(attachmentId).catch(() => undefined);
      }
      draftHandoffs.remove(id, token, file);
      const remaining = draftHandoffs.get(id)?.files ?? [];
      if (remaining.every(item => item.descriptor && chipIds(id).includes(item.descriptor.id))) {
        draftHandoffs.finish(id, token);
        setDraftChat(old => old?.intakeId === token && old.committedId === id ? null : old);
      }
      setModelErrors(previous => {
        if (!handoff.error || previous[id] !== handoff.error) return previous;
        const next = { ...previous };
        delete next[id];
        return next;
      });
    } catch (error) {
      draftHandoffs.fail(id, token, error instanceof Error ? error.message : t.attachmentRemoveFailed);
    }
  }

  /** First Send: commit exactly one conversation, then run the normal send. */
  async function commitDraftAndSend(): Promise<void> {
    if(reasoningLock.current)return;
    const d = draftChat;
    if (!d || sendingRef.current || runningConv || modelSelectionLock.current) return;
    const text = draftText;
    if (!text.trim() && d.files.length === 0) return;
    modelSelectionLock.current = true;
    setDraftCommitOwner(d.intakeId);
    let committedOwner: string | null = d.committedId ?? null;
    try {
      folderNavigation.cancel();
      const c = await folderNavigation.after(() => commitDraftConversation(text, id => { committedOwner = id; }));
      committedOwner = c.id;
      if(d.providerId!=='muxboost-local'){
        const target=providerCatalogs[d.providerId].models.find(m=>m.modelId===d.modelId);
        if(d.reasoning&&!target)throw Error('The draft reasoning model is unavailable.');
        if(target){const selection=reasoningFor(d.reasoning,target,target.modelId)??{mode:'providerDefault' as const};if(d.reasoning||target.reasoning?.status==='supported'&&target.reasoning.reset!=='unavailable')upsertConversation(await api().setConversationReasoning(c.id,target,selection));}
      }
      // First Send commits the draft approval mode with the conversation.
      const draftApproval = d.approval ?? 'ask';
      if (d.providerId === 'muxboost-local') {
        if (!local.api) throw Error('Local backend is unavailable.');
        await local.api.setLocalApprovalPolicy(c.id, draftApproval === 'scoped-auto' ? 'auto' : draftApproval === 'full' ? 'full' : 'ask');
        await local.action(async () => {});
      } else if (draftApproval !== 'ask') {
        // Muse/provider bindings appear on open; the binding effect
        // applies this once and clears it. Same-provider model switch
        // never touches it (selectModel preserves adapter/Host modes).
        pendingApprovalRef.current[c.id] = draftApproval;
      }
      await stageDraftFiles(c.id, d.intakeId, draftHandoffs.get(c.id)?.files ?? d.files);
      draftHandoffs.finish(c.id, d.intakeId);
      const stillOwnsDraft = draftChatRef.current?.intakeId === d.intakeId;
      // Edits made during creation belong to the next draft; the original
      // first-Send snapshot, not newly typed text, is submitted below.
      if (stillOwnsDraft && draftTextRef.current !== text && draftsRef.current[c.id] === text) setDraftText(c.id, draftTextRef.current);
      setDraftChat(current => current?.intakeId === d.intakeId ? null : current);
      if (stillOwnsDraft) setEphemeralDraftText('');
      // The pending-send effect runs the normal submit once state settles.
      if (stillOwnsDraft && selectionContext.current.convId === c.id) pendingDraftSendRef.current = { ownerId: c.id, text };
    } catch (err) {
      const message = err instanceof Error ? err.message : t.turnFailed;
      if (committedOwner) draftHandoffs.fail(committedOwner, d.intakeId, message);
      setOwnedError(setModelErrors, committedOwner, message);
    } finally {
      setDraftCommitOwner(current => current === d.intakeId ? null : current);
      releaseModelLock();
    }
  }

  function seedTurnsFromHistory(c: ConversationEntry): Turn[] {
    return seedTurnsFromMessages(c.messages);
  }

  async function openConversation(
    id: string,
    known?: ConversationEntry,
    selectedModel?:string,
    opts?: { navigate?: boolean; expectedDraft?: string; expectedOpenGeneration?: number },
  ): Promise<void> {
    if (opts?.expectedDraft && draftChatRef.current?.intakeId !== opts.expectedDraft) return;
    if (opts?.expectedOpenGeneration !== undefined && openGen.current !== opts.expectedOpenGeneration) return;
    // Cover the first authority await, separately from provider/session binding.
    // A background refresh must not supersede a user's pending selection.
    if (hydrationRequest.current?.id === id || (opts?.navigate === false && hydrationRequest.current)) return;
    if (opts?.navigate !== false) folderNavigation.cancel();
    cancelConversationHydration();
    const gen = ++openGen.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abandon!: () => void;
    const abandoned = new Promise<null>(resolve => { abandon = () => resolve(null); });
    const request = { id, cancel: () => { clearTimeout(timer); abandon(); } };
    hydrationRequest.current = request;
    const current = () => hydrationMounted.current && hydrationRequest.current === request && openGen.current === gen;
    setConversationHydration({ id, phase: 'pending' });
    let c:ConversationEntry;
    try {
      // MAIN drains operations for up to 5s, but flush/load/IPC have no overall
      // deadline. Allow 30s for local navigation, then offer explicit retry.
      // This abandons only this renderer wait: it never cancels IPC or grants
      // consent. Promise.race also observes any later rejection of the reply.
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Opening the conversation timed out. Any native permission request still needs your decision. Retry when ready.')), 30_000);
      });
      const content = await Promise.race([folderNavigation.after(() => current() ? api().trustedConversation(id, opts?.navigate !== false) : Promise.resolve(null)), deadline, abandoned]);
      if (!current()) return;
      if (opts?.expectedDraft && draftChatRef.current?.intakeId !== opts.expectedDraft) return;
      if (!content && opts?.navigate === false) { setConversationHydration(null); return; }
      // Fail closed before mutating keyed state. A null/malformed reply is not
      // an authorized empty conversation and cannot redirect this request.
      if (!content?.conversation || content.conversation.id !== id || content.selection?.conversationId !== id ||
          content.selection.projectId !== (isProjectlessConversation(content.conversation) ? null : content.conversation.projectId) ||
          typeof content.selection.epoch !== 'string' || typeof content.conversation.title !== 'string' ||
          !Array.isArray(content.conversation.messages) || !content.conversation.messages.every(m => m && typeof m.text === 'string' && typeof m.role === 'string') ||
          !Array.isArray(content.conversation.attachments) || typeof content.draft !== 'string' || !Number.isSafeInteger(content.draftRevision)) {
        throw Error('The conversation could not be loaded with a valid selection. Retry opening it.');
      }
      if(opts?.navigate!==false)setNotice(null);
      id=content.conversation.id;c=content.conversation;
      upsertConversation(c);
      draftWriter.current!.observeRevision(id, content.draftRevision);
      // A background/repeated open can resolve after a local edit. Hydrate only
      // an unseen conversation; this mounted writer owns newer local drafts.
      if (!Object.hasOwn(draftsRef.current, id)) {
        draftsRef.current={...draftsRef.current,[id]:content.draft};
        setDrafts(prev=>Object.hasOwn(prev,id)?prev:{...prev,[id]:content.draft});
      } else if (draftsRef.current[id] !== content.draft) {
        // An edit may predate this content reply. Rebase it above MAIN's
        // durable revision, retaining the normal owner/epoch write fence.
        draftWriter.current!.edit(id, draftsRef.current[id] ?? '');
      }
      setTurnsByConv(prev=>({...prev,[id]:prev[id]?.some(x=>x.state==='running'||x.state==='streaming')?prev[id]:seedTurnsFromHistory(c)}));
      setConversationHydration(null);
    } catch (error) {
      if (current()) setConversationHydration({ id, phase: 'error', message: error instanceof Error ? error.message : 'Native conversation selection failed. Retry opening the conversation.' });
      return;
    } finally {
      clearTimeout(timer);
      if (hydrationRequest.current === request) {
        hydrationRequest.current = null;
        if (hydrationMounted.current) setConversationHydration(state => state?.phase === 'pending' ? null : state);
      }
    }
    // Canonical navigation (beta.12.7): opening a committed conversation is a
    // route transition — from Plugins, Cross-Review, or any other main-shell
    // route the sidebar stays visible, so the row click must land on the chat
    // transcript. Internal hydration/binding re-opens pass navigate:false so
    // a background settle can never yank the user off a route they chose.
    if (opts?.navigate !== false) setRoute(conversationOpenRoute(route));
    // Generation fence (beta.12.4): the newest selection always wins. A
    // resolving older open may still write per-conversation keyed state
    // (bindings/threads/turns are keyed by id and cannot clobber another
    // row), but it must never re-point the active selection or global
    // model state.
    setAttachmentOpenGeneration(gen);
    void openAttachmentContext('conversation',id,isProjectlessConversation(c)?null:c.projectId,gen).catch(()=>null);
    const previousId = selectionContext.current.convId;
    // Persist the outgoing conversation's scroll; arm a one-shot restore.
    if (timelineRef.current !== null && previousId !== null && previousId !== id) {
      scrollTops.current[previousId] = timelineRef.current.scrollTop;
    }
    restorePending.current = id;
    // Selection + transcript are synchronous: the row never waits on its
    // provider/session binding, and the project context follows the
    // conversation's own projectId — a committed chat can never fall back
    // to a Create-Project surface because a different project is active.
    setConvId(id);
    setProjectId(isProjectlessConversation(c) ? null : c.projectId);
    setBusyConvs((prev) => ({ ...prev, [id]: true }));
    setFailures((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    // Best-effort startup restore point (UX3 §22); never sends.
    void props.savePrefs({ lastConversationId: id }).catch(() => undefined);
    if (c.messages.length > 0) {
      setTurnsByConv((prev) =>
        prev[id] !== undefined
          ? prev
          : { ...prev, [id]: seedTurnsFromHistory(c) },
      );
    }
    if (!Object.hasOwn(draftsRef.current, id) && Object.hasOwn(snapRef.current.drafts, id)) {
      setDrafts((prev) => ({ ...prev, [id]: snapRef.current.drafts[id] ?? '' }));
    }
    // Session hydration dedup is PER-CONVERSATION: another open for this id
    // already in flight keeps hydrating while selection stays live.
    if (openingConvs.current.has(id)) return;
    openingConvs.current.add(id);
    try {
      if (previousId && previousId !== id) await draftWriter.current!.flush(previousId);
      if (gen !== openGen.current) return;
      if (isLocalConversation(c)) {
        if(!local.api)throw Error('Local backend is unavailable.');
        const localEpoch = api().conversationWriteEpoch(id);
        const thread=await local.api.openLocalConversation(id);
        if (gen !== openGen.current || selectionContext.current.convId !== id || api().conversationWriteEpoch(id) !== localEpoch || !snapRef.current.conversations.some(row => row.id === id)) return;
        if (thread.id !== id) throw Error('Local history owner could not be confirmed.');
        setLocalThreads(prev=>({...prev,[id]:thread}));
        if(localRun.current?.id!==id)setTurnsByConv(prev=>({...prev,[id]:localTurns(thread)}));
        if(gen===openGen.current)setEffectiveModel('high');
        // Reopen can finish a previous durable receipt's registry cleanup.
        // Fresh MAIN pending state wins; old history alone never consumes chips.
        snapshotEpoch.current++;
        await refresh();
        return;
      }
      // Offline viewing (§09): history + drafts only, never a host call.
      if (offlineConvs[id] === true) return;
      if (bindingsRef.current[id]) return;
      if (c.provider !== undefined) {
        const b = await api().providerConversationOpen(id);
        setBindings((prev) => ({
          ...prev,
          [id]: {
            sessionId: b.sessionId,
            provider: b,
            windowsPath: b.projectPath,
          },
        }));
        return;
      }
      const museEpoch=museBindingEpoch.current;
      const result = await api().resumeSession(id);
      if(museEpoch!==museBindingEpoch.current)return;
      if (result.ok) {
        if(selectedModel){const selected=await api().selectModel(result.sessionId,selectedModel);if(!selected.applied)throw new Error(selected.note||t.modelRejected);if(gen===openGen.current)setEffectiveModel(selected.effectiveModelId);}
        if(museEpoch!==museBindingEpoch.current)return;
        setBindings((prev) => ({
          ...prev,
          [id]: {
            sessionId: result.sessionId,
            hostSessionId: result.hostSessionId,
            distro: result.distro,
            runtimePath: result.runtimePath,
            windowsPath: result.windowsPath,
          },
        }));
        const epoch = snapshotEpoch.current;
        const fresh = await api()
          .listRecent()
          .catch(() => null);
        if (fresh && epoch === snapshotEpoch.current) setSnap(fresh);
      } else {
        setFailures((prev) => ({
          ...prev,
          [id]: {
            code: result.code,
            message: result.message,
            action: result.action,
            correlationId: result.correlationId,
            distro: result.distro,
            runtimePath: result.runtimePath,
          },
        }));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      // Empty legacy recovery (beta.12): the dead empty row was pruned
      // main-side. Migrate to an ephemeral draft for the same backend —
      // no generic-transport dead end, no history loss (zero messages).
      if (/empty-legacy-pruned|fresh draft was started/i.test(message)) {
        try {
          setSnap(await api().listRecent());
        } catch {
          /* Stale snapshot keeps the pruned row until the next refresh. */
        }
        setFailures((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        const owner = (
          (known ?? snap.conversations.find((x) => x.id === id))?.provider as
            | { providerId?: unknown; modelId?: unknown }
            | undefined
        );
        const pid = owner?.providerId;
        const mid = typeof owner?.modelId === 'string' ? owner.modelId : '';
        if (isProviderId(pid) && pid !== 'muse') {
          setConvId(null);
          openDraft(isProjectlessConversation(known ?? conv) ? null : (known ?? conv)?.projectId ?? null, { providerId: pid, modelId: mid });
          setNotice(t.emptyLegacyMigrated);
        } else {
          setFailures((prev) => ({
            ...prev,
            [id]: {
              code: 'PROVIDER_CONNECTION',
              message,
              action: 'Open Connections or start a new conversation.',
              correlationId: id,
            },
          }));
        }
      } else {
        setFailures((prev) => ({
          ...prev,
          [id]: {
            code: 'PROVIDER_CONNECTION',
            message:
              error instanceof Error
                ? error.message
                : 'The provider connection needs attention.',
            action: 'Open Connections or start a new conversation.',
            correlationId: id,
          },
        }));
      }
    } finally {
      openingConvs.current.delete(id);
      setBusyConvs((prev) => ({ ...prev, [id]: false }));
    }
  }

  const openConversationRef=useRef(openConversation);
  openConversationRef.current=openConversation;
  useEffect(()=>{
    // A saved startup destination is a navigation request, never a disclosure
    // grant. Hydrate through the same MAIN selection transaction as a row click.
    if(props.initialConversationId&&props.appMode!=='muxbot')void openConversationRef.current(props.initialConversationId);
  },[]);
  const previousAppMode=useRef(props.appMode);
  useEffect(()=>{
    const previous=previousAppMode.current;previousAppMode.current=props.appMode;
    if(props.appMode==='muxbot'){folderNavigation.cancel();void folderNavigation.after(() => api().suspendConversationAuthority()).catch(()=>undefined);return;}
    if(previous!=='muxbot')return;
    // Returning is a real navigation. Re-establish the current selection via
    // MAIN's existing transaction; revoked disclosure grants are never copied.
    setNotice(null);
    if(convId)void openConversationRef.current(convId);
    else if(draftChat)void folderNavigation.after(() => api().trustedNewDraft(draftChat.projectId)).then(selection=>{if(selection)setAttachmentOpenGeneration(n=>n+1);}).catch(error=>setNotice(String(error)));
  },[props.appMode]);
  const codingNoticeOpenRef=useRef<(conversationId:string,projectId:string)=>void>(()=>{});
  codingNoticeOpenRef.current=(conversationId,sourceProjectId)=>{
    const target=snapRef.current.conversations.find(c=>c.id===conversationId);
    if(!target||isProjectlessConversation(target)||target.projectId!==sourceProjectId)return;
    props.onModeChange?.('muxcode');
    void openConversationRef.current(conversationId);
  };

  useEffect(()=>{
    const onOpen=(event:Event):void=>{
      const detail=(event as CustomEvent<unknown>).detail;
      if(!detail||typeof detail!=='object'||!('conversationId' in detail)||typeof detail.conversationId!=='string'||detail.conversationId.length===0||detail.conversationId.length>256||!('projectId' in detail)||typeof detail.projectId!=='string'||detail.projectId.length===0||detail.projectId.length>256)return;
      codingNoticeOpenRef.current(detail.conversationId,detail.projectId);
    };
    window.addEventListener('muxcode:coding-notice-open',onOpen);
    return()=>window.removeEventListener('muxcode:coding-notice-open',onOpen);
  },[]);

  async function toggleConvFlag(
    id: string,
    flag: 'pinned' | 'archived',
  ): Promise<void> {
    const c = snap.conversations.find((x) => x.id === id);
    if (!c) return;
    const prev = c[flag];
    try {
      await selectConversationAction(id);
      upsertConversation(
        await api().updateConversation(id, { [flag]: !c[flag] }),
      );
      refocusRow(`conv-${id}`);
      const revert = (): void => {
        void (async () => {
          try {
            await selectConversationAction(id);
            upsertConversation(
              await api().updateConversation(id, { [flag]: prev }),
            );
            await refresh();
          } catch {
            // Undo failure: the flag stays; nothing hidden silently.
          }
        })();
      };
      showUndo(
        flag === 'archived'
          ? !prev
            ? t.toastArchived
            : t.toastUnarchived
          : t.toastPinChange,
        revert,
      );
    } catch {
      // Flag failure: state unchanged.
    }
  }

  async function toggleProjectFlag(id: string, flag: 'pinned'): Promise<void> {
    const p = snap.projects.find((x) => x.id === id);
    if (!p) return;
    const prev = p[flag];
    try {
      await selectProjectAction(id);
      upsertProject(await api().updateProject(id, { [flag]: !p[flag] }));
      refocusRow(`project-${id}`);
      showUndo(t.toastPinChange, () => {
        void (async () => {
          try {
            await selectProjectAction(id);
            upsertProject(await api().updateProject(id, { [flag]: prev }));
            await refresh();
          } catch {
            // Undo failure: the flag stays.
          }
        })();
      });
    } catch {
      // Flag failure: state unchanged.
    }
  }

  async function archiveProjectFlow(id: string): Promise<void> {
    try {
      await selectProjectAction(id);
      const entry = await api().updateProject(id, {
        archivedAt: new Date().toISOString(),
      });
      // Main validates archivedAt as timestamp-or-null; refresh for truth.
      upsertProject(entry);
      await refresh();
      if (projectId === id||selectionContext.current.projectId===id) await switchProject(null);
      showUndo(t.toastArchived, () => {
        void (async () => {
          try {
            await selectProjectAction(id);
            upsertProject(await api().updateProject(id, { archivedAt: null }));
            await refresh();
          } catch {
            // Undo failure: the project stays archived with its data.
          }
        })();
      });
    } catch {
      // Archive failure: the project stays active.
    }
  }

  async function unarchiveProjectFlow(id: string): Promise<void> {
    try {
      await selectProjectAction(id);
      upsertProject(await api().updateProject(id, { archivedAt: null }));
      await refresh();
      refocusRow(`project-${id}`);
    } catch {
      // Unarchive failure: the project stays archived with its data.
    }
  }

  function setDraftText(id: string, text: string): void {
    draftsRef.current = { ...draftsRef.current, [id]: text };
    setDrafts((prev) => ({ ...prev, [id]: text }));
    draftWriter.current!.edit(id, text);
  }

  async function persistTranscript(id: string, turns: Turn[], runId?:string): Promise<void> {
    const epoch=api().conversationWriteEpoch(id);
    await transcriptWriter.current!.write(id, async () => {
      if(runId){await api().saveConversationRun(runId,toChatMessages(turns).filter(m=>m.id==='t'+runId||m.id==='t'+runId+'-a'));return;}
      upsertConversation(
        await api().updateConversation(id, { messages: toChatMessages(turns) },epoch),
      );
    });
  }

  // ── Turns ───────────────────────────────────────────────────────────────

  function patchTurn(id: string, aid: string, patch: Partial<Turn>): void {
    setTurnsByConv((prev) => ({
      ...prev,
      [id]: (prev[id] ?? []).map((x) =>
        x.id === aid ? { ...x, ...patch } : x,
      ),
    }));
  }

  async function sendLocal(prompt:string):Promise<void> {
    const id=convId,bridge=local.api;
    if(!id||!bridge||!isLocal||runningConv||sendingRef.current||modelSelectionLock.current)return;
    // Only identifiers cross this route. MAIN verifies/extracts originals and
    // records durable acceptance independently of the inference outcome.
    const stagedIds=chipIds(id);
    if(!prompt.trim()&&stagedIds.length===0)return;
    if(prompt.length>3000){setOwnedError(setModelErrors, id, 'Local messages support up to 3,000 characters.');return;}
    const reason=localAvailability(local.snapshot, muxCopy);if(reason){setOwnedError(setModelErrors, id, reason);return;}
    const authorityEpoch = api().conversationWriteEpoch(id);
    if (!authorityEpoch) { setOwnedError(setModelErrors, id, 'Open this conversation again before sending. Your draft and original files were kept.'); return; }
    const project = snapRef.current.conversations.find(row => row.id === id)?.projectId;
    const receiptProject = project === PROJECTLESS_PROJECT_ID || project === 'muxboost-no-project' ? null : project ?? null;
    // Claim before awaiting draft/skill preparation so repeated Enter cannot
    // send twice or consume attachments added while this request is running.
    const claim = {}, contextKey = attachmentContextKey.current;
    const request = { id, events: [] as Extract<LocalEvent,{type:'tool'}>[] };
    localSubmitClaim.current = claim; sendingRef.current = true;
    const current = () => localSubmitClaim.current === claim && selectionContext.current.convId === id && attachmentContextKey.current === contextKey && api().conversationWriteEpoch(id) === authorityEpoch && snapRef.current.conversations.some(row => row.id === id);
    let submission: LocalOriginalRequest | undefined;
    const applyThread = (thread: LocalThread) => {
      if (!current() || !submission) return false;
      if (thread.id !== id) throw Error('Local submission owner could not be confirmed. Your draft and original files were kept.');
      setLocalThreads(prev=>({...prev,[id]:thread}));
      setTurnsByConv(prev=>({...prev,[id]:localTurns(thread)}));
      const accepted = localOriginalAcceptance(thread, id, receiptProject, prompt, submission);
      if (!accepted) return false;
      // Invalidate older listRecent replies before removing these exact IDs.
      snapshotEpoch.current++;
      setDraftText(id, resolvePostSendDraft(prompt, draftsRef.current[id] ?? '', 'accepted'));
      setSnap(prev=>({...prev,conversations:prev.conversations.map(row=>row.id===id?{...row,attachments:row.attachments.filter(fileId=>!accepted.acceptedIds.includes(fileId))}:row)}));
      intake.clearFileNote(id, accepted.acceptedIds);
      if (localSubmissions.current[id]?.id === submission.id) delete localSubmissions.current[id];
      if (stagedIds.some(fileId => !accepted.acceptedIds.includes(fileId))) setOwnedError(setChipErrors, id,
        'Some originals were not accepted for text input and remain attached. MU-1 does not read images.');
      if (accepted.inference === 'unconfirmed') setOwnedError(setModelErrors, id,
        'Your submitted message and accepted originals are saved. Inference completion is unconfirmed; reopening does not rerun it.');
      return true;
    };
    try {
    await draftWriter.current!.flush(id);
    if (!current()) return;
    setOwnedError(setChipErrors, id, null);
      const skillSlugs=selectedLocalSkillSlugs(prompt,await bridge.localSkills());
      if (!current() || !stagedIds.every(fileId => chipIds(id).includes(fileId))) return;
      const key = JSON.stringify([prompt, stagedIds, skillSlugs]);
      const retained = localSubmissions.current[id];
      let identity = retained?.key === key ? retained : undefined;
      if (!identity) {
        const opened = await bridge.openLocalConversation(id);
        if (!current() || !stagedIds.every(fileId => chipIds(id).includes(fileId))) return;
        const cursor = opened.submissionCursor;
        if (opened.id !== id || opened.projectId !== receiptProject || !cursor) throw Error('Local submission ticket is unavailable. Open this conversation again. Your draft and original files were kept.');
        identity = { key, id: cursor.nextId, generation: cursor.generation, sequence: cursor.nextSequence };
      }
      localSubmissions.current[id] = identity;
      submission = { id: identity.id, generation: identity.generation, sequence: identity.sequence, attachmentIds: stagedIds, authorityEpoch };
      localRun.current=request;setRunningConv(id);setOwnedError(setModelErrors, id, null);
      const at=new Date().toISOString();
      setTurnsByConv(prev=>({...prev,[id]:[...(prev[id]??[]),{id:id+'-local-working',role:'status',state:'running',text:'Working…',at}]}));
      const thread=await bridge.sendLocalConversation(id,prompt,skillSlugs,submission);
      if (!current()) return;
      if (!applyThread(thread)) setOwnedError(setModelErrors, id, 'Local submission could not be confirmed. Your draft and original files were kept.');
      await refresh();
    } catch(error) {
      if (!current()) return;
      setOwnedError(setModelErrors, id, error instanceof Error?error.message:'Local turn failed.');
      // MAIN may have accepted originals before inference or its reply failed.
      // Reopening is a read/recovery operation and never starts another inference.
      try { const thread=await bridge.openLocalConversation(id); if (current()) applyThread(thread); } catch {}
    } finally {
      if (localSubmitClaim.current === claim) { localSubmitClaim.current=null; sendingRef.current=false; if(localRun.current===request)localRun.current=null; setRunningConv(currentOwner=>currentOwner===id?null:currentOwner); }
    }
  }

  async function send(prompt: string): Promise<void> {
    if(isLocal){await sendLocal(prompt);return;}
    if (!convId||modelSelectionLock.current||reasoningLock.current) return;
    const id = convId;
    const cached = bindingsRef.current[id];
    const live =
      cached ??
      (await (async () => {
        // openConversation is async-stateful; re-read live state after it settles.
        await openConversation(id,undefined,undefined,{navigate:false});
        return waitForBinding(id);
      })());
    if (!live) return;
    const bindingNow: Binding = live;
    const snapshot = prompt;
    const selectedRefs=selectedSkillRefs.current[id]?.filter(s=>snapshot.includes(s.marker))??[];
    if(selectedRefs.some(s=>!skillMenuProviders.some(p=>p.providerId===s.providerId&&p.canUse&&p.skills.some(k=>k.skillId===s.skillId&&k.enabled)))){
      setOwnedError(setModelErrors, id, 'A selected Skill is unavailable for this model. Remove its marker or select an eligible model before sending.');return;
    }
    const stagedIds = chipIds(id);
    if (!snapshot.trim() && stagedIds.length === 0) return;
    if (runningConv || sendingRef.current) return;
    // Claim the send before any await: chip expansion is async and a second
    // Enter/double-click during it must not duplicate the submission.
    sendingRef.current = true;
    try{await draftWriter.current!.flush(id);}catch{setOwnedError(setModelErrors,id,'The draft could not be saved. Retry before sending.');sendingRef.current=false;return;}
    // Staged chips resolve main-side into real input parts: re-stat every
    // chip, block on missing or non-ready, and pre-check the turn budget
    // before claiming the send. Staged content is never silently dropped.
    let descs: AttachmentDescriptor[] = [];
    if (stagedIds.length > 0) {
      for (const cid of stagedIds) {
        try {
          const d = await api().statTextAttachment(cid);
          descs.push(d);
          setDescriptors((prev) => ({ ...prev, [cid]: d }));
        } catch {
          setMissingChips((prev) => ({ ...prev, [cid]: true }));
          setOwnedError(setChipErrors, id, t.chipMissingBlocks);
          sendingRef.current = false;
          return;
        }
      }
      for (const d of descs) {
        if (d.status !== undefined && d.status !== 'ready') {
          setOwnedError(setChipErrors, id,
            `"${d.displayName}": ${d.reason ?? t.chipMissingBlocks}`,
          );
          sendingRef.current = false;
          return;
        }
      }
      try {
        const budget = await api().attachmentBudget(stagedIds);
        if (budget.over) {
          setOwnedError(setChipErrors, id, budget.over);
          sendingRef.current = false;
          return;
        }
      } catch (err) {
        setOwnedError(setChipErrors, id, err instanceof Error ? err.message : t.chipMissingBlocks);
        sendingRef.current = false;
        return;
      }
    }
    // Human text stays separate from file receipts and provider payload context.
    const text = snapshot.trim();
    const runId=crypto.randomUUID();
    const uid = `t${runId}`;
    const aid = `${uid}-a`;
    // One optional local preparation stage for Meta legacy and native provider sends.
    // No transcript/draft mutation happens until preparation settles and its owner still matches.
    if (window.muxBoost?.prepareTurn) {
      const controller = new AbortController();
      pendingLocalAssist.current = { controller, conversationId: id };
      setLocalAssistPreparing(true);
      setRunningConv(id);
      const stillCurrent = (): boolean => {
        const latest = bindingsRef.current[id];
        return selectionContext.current.convId === id && latest?.sessionId === bindingNow.sessionId &&
          latest?.provider?.providerId === bindingNow.provider?.providerId && latest?.provider?.generation === bindingNow.provider?.generation && latest?.provider?.modelId === bindingNow.provider?.modelId;
      };
      const result = await prepareProviderSend(window.muxBoost, {projectId:snapRef.current.conversations.find(c=>c.id===id)?.projectId??projectId??'',conversationId:id,generation:runId,taskOriginal:snapshot,providerTarget:bindingNow.provider?.providerId??'muse'}, controller.signal, stillCurrent);
      if (pendingLocalAssist.current?.controller === controller) pendingLocalAssist.current = null;
      setLocalAssistPreparing(false);
      if (result.status === 'cancelled' || !stillCurrent()) { setRunningConv(null); sendingRef.current = false; return; }
      if (result.status !== 'off') setTurnAssists(prev => ({...Object.fromEntries(Object.entries(prev).slice(-99)),[uid]:result}));
    }
    const responseOrigin:ResponseOrigin={providerId:bindingNow.provider?.providerId??'muse',modelId:bindingNow.provider?.modelId??effectiveModel??'',userMessageId:uid,runId,replaySafety:'unknown',hadAttachments:stagedIds.length>0};
    let usedToolsOrApproval=false;
    // Event-time stamps for honest run spans (W07); durations derive from
    // these, never from timers.
    const sentAt = new Date().toISOString();
    setTurnsByConv((prev) => ({
      ...prev,
      [id]: [
        ...(prev[id] ?? []),
        { id: uid, role: 'user' as const, text, state: 'sent', at: sentAt,attachmentReceipts:descs.map(d=>({name:d.displayName,bytes:d.byteCount,sha256:d.sha256})) },
        {
          id: aid,
          role: 'status' as const,
          text: t.thinking,
          state: 'running',
          at: sentAt,
          responseOrigin,
        },
      ],
    }));
    setRunningConv(id);
    providerRuns.current[id] = runId;
    let filesAccepted=false;
    const sendOutcome:{value:'pending'|'done'|'stopped'|'failed'}={value:'pending'};
    const receive = (payload: unknown): void => {
      // Native events already pass the exact run/session/generation receiver.
      // Its global terminal observer may clear providerRuns before this listener.
      if ((!bindingNow.provider&&providerRuns.current[id]!==runId) || !isTurnEvent(payload) || payload.sessionId !== bindingNow.sessionId)
        return;
      if(payload.type==='approval:requested')usedToolsOrApproval=true;
      if(['done','stopped','failed'].includes(payload.type)&&providerRuns.current[id]===runId)delete providerRuns.current[id];
      if (payload.type === 'eco') {
        // beta.13.4: Eco timeline diagnostics (reachability + delegation
        // trail). Record-only for qualification evidence: transcript,
        // drafts, chips, and message ordering are never touched here.
        const trail = ecoEventsRef.current[id] ?? [];
        trail.push((payload as { event?: unknown }).event ?? payload);
        ecoEventsRef.current[id] = trail.slice(-64);
      } else if (payload.type === 'reasoning') {
        setTurnsByConv(prev=>({...prev,[id]:(prev[id]??[]).map(x=>x.id===aid?{...x,reasoningReceipt:payload.receipt}:x)}));
      } else if (payload.type === 'tool') {
        usedToolsOrApproval=true;
        const event: OwnedToolActivity = { ...payload.activity, providerId: bindingNow.provider?.providerId ?? 'muse', conversationId: id, runId, generation: bindingNow.provider?.generation ?? 0 };
        setTurnsByConv(prev => ({ ...prev, [id]: (prev[id] ?? []).map(x => x.id === aid ? {...x, work: mergeToolActivity(x.work ?? [], event)} : x) }));
      } else if (payload.type === 'delta') {
        setTurnsByConv((prev) => ({
          ...prev,
          [id]: (prev[id] ?? []).map((x) =>
            x.id === aid
              ? {
                  ...x,
                  role: 'assistant' as const,
                  text: (x.state === 'running' ? '' : x.text) + payload.text,
                  state: 'streaming',
                }
              : x,
          ),
        }));
      } else if (payload.type === 'done') {
        sendOutcome.value='done';
        unsubscribe();
        const final = payload.text || t.turnFailed;
        const endedAt = new Date().toISOString();
        setTurnsByConv((prev) => {
          const next = (prev[id] ?? []).map((x) =>
            x.id === aid
              ? {
                  ...x,
                  role: 'assistant' as const,
                  text: final,
                  state: 'completed' as const,
                  // Presentation is not a complete execution audit. Unknown runs
                  // require explicit confirmation; known tool runs cannot retry.
                  responseOrigin:{...responseOrigin,replaySafety:usedToolsOrApproval?'tools-or-approval' as const:'unknown' as const},
                  at: endedAt,
                }
              : x,
          );
          void persistTranscript(id, next,runId).then(() => window.muxBoost?.refreshVisibleTurn?.({projectId:snapRef.current.conversations.find(c=>c.id===id)?.projectId??'',conversationId:id,userMessageId:uid,assistantMessageId:aid})).catch(() => undefined);
          return { ...prev, [id]: next };
        });
        setRunningConv(null);
        sendingRef.current = false;
        requestNotify('completed', id, `turn-done:${aid}`);
        // UsagePanel remounts on turn-count change (keyed below) and refetches.
      } else if (payload.type === 'stopped') {
        sendOutcome.value='stopped';
        if(!filesAccepted)setTurnsByConv(prev=>({...prev,[id]:(prev[id]??[]).filter(m=>m.id!==uid)}));
        if(!filesAccepted)setDraftText(id,resolvePostSendDraft(snapshot,draftsRef.current[id]??'','rejected'));
        unsubscribe();
        patchTurn(id, aid, {
          role: 'assistant',
          state: 'stopped',
          text: t.stopped,
          at: new Date().toISOString(),
        });
        setTurnsByConv((prev) => {
          const next = prev[id] ?? [];
          void persistTranscript(id, next,runId);
          return prev;
        });
        setRunningConv(null);
        sendingRef.current = false;
      } else if (payload.type === 'failed') {
        setProviderApprovals(prev=>Object.fromEntries(Object.entries(prev).filter(([,p])=>p.runId!==runId)));
        sendOutcome.value='failed';
        if(!filesAccepted)setTurnsByConv(prev=>({...prev,[id]:(prev[id]??[]).filter(m=>m.id!==uid)}));
        setDraftText(id,resolvePostSendDraft(snapshot,draftsRef.current[id]??'','rejected'));
        unsubscribe();
        if (
          payload.code === 'AUTH_SESSION_EXPIRED' ||
          payload.code === 'AUTH_SIGNIN_REQUIRED'
        ) {
          setRunningConv(null);
          sendingRef.current = false;
          props.onBounceToSignin(payload.code);
          return;
        }
        patchTurn(id, aid, {
          text: payload.message || t.turnFailed,
          role: 'assistant',
          state: 'failed',
          at: new Date().toISOString(),
        });
        setTurnsByConv((prev) => {
          const next = prev[id] ?? [];
          void persistTranscript(id, next,runId);
          return prev;
        });
        setRunningConv(null);
        sendingRef.current = false;
        requestNotify('failure', id, `turn-failed:${aid}`);
      }
    };
    const unsubscribeFiles=api().onEvent('files:event',payload=>{
      const event=payload as {type?:string;owner?:string;runId?:string;ids?:string[];messageId?:string;receipts?:ChatMessage['attachmentReceipts']};
      if(event.owner!==id||event.runId!==runId)return;
      if(event.type==='accepted'){
        // Invalidate snapshots requested before this durable MAIN transition.
        // Otherwise a late listRecent reply can resurrect already-sent chips.
        snapshotEpoch.current++;
        filesAccepted=true;setDraftText(id,resolvePostSendDraft(snapshot,draftsRef.current[id]??'','accepted'));
        setSnap(prev=>({...prev,conversations:prev.conversations.map(c=>c.id===id?{...c,attachments:c.attachments.filter(x=>!stagedIds.includes(x))}:c)}));intake.clearFileNote(id,stagedIds);
      }else if(event.type==='recovered'){
        snapshotEpoch.current++;
        setSnap(prev=>({...prev,conversations:prev.conversations.map(c=>c.id===id?{...c,attachments:[...new Set([...c.attachments,...stagedIds])]}:c)}));
      }
      if(event.receipts&&event.messageId)setTurnsByConv(prev=>({...prev,[id]:(prev[id]??[]).map(m=>m.id===event.messageId?{...m,attachmentReceipts:event.type==='accepted'?event.receipts:[...(m.attachmentReceipts??[]).filter(r=>!event.receipts!.some(n=>n.id===r.id)),...event.receipts!]}:m)}));
    });
    const unsubscribe = bindingNow.provider
      ? api().onEvent(
          'provider:event',
          providerTurnReceiver(bindingNow.provider, runId, receive,()=>{usedToolsOrApproval=true;}),
        )
      : api().onEvent('turn:event', receive);
    try {
      if (bindingNow.provider)
        await api().providerSend(
          id,
          bindingNow.sessionId,
          runId,
          snapshot,
          stagedIds,
          selectedSkillRefs.current[id]?.filter(s=>s.providerId===bindingNow.provider?.providerId&&snapshot.includes(s.marker)),
        );
      else
        await api().sendTurn(
          bindingNow.sessionId,
          snapshot,
          stagedIds.length > 0 ? stagedIds : undefined,
          selectedSkillRefs.current[id]?.filter(s=>s.providerId==='muse'&&snapshot.includes(s.marker)),
          runId,
        );
    } catch (err) {
      unsubscribe();
      if(sendOutcome.value!=='pending')return;
      if(!filesAccepted)setTurnsByConv(prev=>({...prev,[id]:(prev[id]??[]).filter(m=>m.id!==uid)}));
      setProviderApprovals(prev=>Object.fromEntries(Object.entries(prev).filter(([,p])=>p.runId!==runId)));
      unsubscribe();
      if(providerRuns.current[id]&&providerRuns.current[id]!==runId)return;
      if(providerRuns.current[id]===runId)delete providerRuns.current[id];
      const failure:Partial<Turn>={text:turnFailureMessage(err,t.turnFailed),role:filesAccepted?'assistant':'status',state:'failed',at:new Date().toISOString()};
      setTurnsByConv(prev=>{
        const next=(prev[id]??[]).map(turn=>turn.id===aid?{...turn,...failure}:turn);
        // Invocation rejection can win the race with a terminal event. An
        // admitted run still owns only its exact two append-only messages.
        if(filesAccepted)void persistTranscript(id,next,runId);
        return{...prev,[id]:next};
      });
      // Pre-accept failure restores the snapshot; staged chips are kept.
      const restoredDraft = resolvePostSendDraft(
        snapshot,
        draftsRef.current[id] ?? '',
        'rejected',
      );
      setDraftText(id, restoredDraft);
      setRunningConv(null);
      sendingRef.current = false;
    } finally {unsubscribeFiles();}
  }

  function waitForBinding(id: string): Promise<Binding | null> {
    return new Promise((resolve) => {
      let tries = 0;
      const tick = (): void => {
        const b = bindingsRef.current[id];
        if (b) {
          resolve(b);
          return;
        }
        tries += 1;
        if (tries > 100) {
          resolve(null);
          return;
        }
        setTimeout(tick, 50);
      };
      tick();
    });
  }

  function stopActiveTurn(): void {
    if (localRun.current && local.api) {const lid=localRun.current.id;void local.api.stopLocalConversation(lid).then(()=>local.action(async()=>{})).catch(()=>setOwnedError(setModelErrors, lid, 'Could not stop local work.'));return;}
    if (pendingLocalAssist.current) { pendingLocalAssist.current.controller.abort(); return; }
    const owner = runningConv ?? convId;
    const b = owner ? bindings[owner] : undefined;
    if (!b) return;
    if (b.provider && owner) {
      void api()
        .providerStop(owner, b.sessionId)
        .catch(() => setOwnedError(setChipErrors, owner, 'The provider did not acknowledge stop.'));
      return;
    }
    api()
      .stopTurn(b.sessionId)
      .catch(() => undefined);
  }

  async function rateAssistant(messageId:string,rating:ResponseRating|null):Promise<void>{
    if(!convId||ratingBusy)return;const id=convId;setRatingBusy(messageId);setResponseActionError(null);
    try{await transcriptWriter.current!.flushAll();upsertConversation(await api().rateResponse(id,messageId,rating));}
    catch{if(selectionContext.current.convId===id)setResponseActionError('The local rating could not be saved. Try again.');}
    finally{setRatingBusy(null);}
  }
  async function regenerateResponse(messageId:string,confirmedOwner?:string):Promise<void>{
    const provider=currentProviderId();if(!convId||provider===null)return;
    const messages=turnsByConv[convId]??[],message=messages.find(m=>m.id===messageId);if(!message)return;
    const eligibility=retryEligibility(message,messages,provider,bindingsRef.current[convId]?.provider?.modelId??effectiveModel,!!runningConv||sendingRef.current||modelSelectionLock.current||commandBusy.current);
    if(!eligibility.allowed||!eligibility.prompt){setResponseActionError(eligibility.reason);return;}
    if(chipIds(convId).length){setResponseActionError('Remove the staged attachments before retrying. Your draft and attachments are preserved.');return;}
    if(!confirmedOwner){setRetryConfirm({conversationId:convId,messageId,ownerKey:commandOwnerKey.current});return;}
    if(confirmedOwner!==commandOwnerKey.current)return;
    // Explicit new submission only: no history truncation, old approval reuse,
    // hidden branch, native rollback, or automatic replay of tools.
    await send(eligibility.prompt);
  }

  // Global approval lane: one subscription fans host prompts out to cards.
  // A late response for another conversation never renders here — cards are
  // keyed by approval id and filtered to the active conversation's session.
  useEffect(() => {
    const unsubscribe = api().onEvent('turn:event', (payload: unknown) => {
      if (!isTurnEvent(payload)) return;
      if (payload.type === 'approval:requested') {
        setApprovals((prev) => ({
          ...prev,
          [payload.approval.approvalId]: payload.approval,
        }));
        const entry = Object.entries(bindingsRef.current).find(
          ([, b]) => b.sessionId === payload.sessionId,
        );
        if (entry !== undefined) {
          requestNotify(
            'approval',
            entry[0],
            `approval:${payload.approval.approvalId}`,
          );
        }
      } else if (payload.type === 'approval:resolved') {
        setApprovals((prev) => {
          const next = { ...prev };
          delete next[payload.approvalId];
          return next;
        });
      }
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeApprovals = Object.values(approvals).filter(
    (a) => convId !== null && bindings[convId]?.sessionId === a.sessionId,
  );

  // Live-progress signal only: real pending cards across all three lanes
  // (host turn:event approvals, provider approvals, local approvals). Display
  // count — deciding still happens on the cards themselves.
  const liveApprovalCount =
    activeApprovals.length +
    Object.values(providerApprovals).filter((p) => p.binding.sessionId === binding?.sessionId).length +
    (isLocal && runningConv === convId
      ? (local.snapshot?.localApprovals?.filter((c) => c.binding.localConversationId === convId).length ?? 0)
      : 0);

  // Activity inbox (§04): local facts only — approvals by session binding,
  // failed runs, the live turn, unsent drafts. Badge honors the §08 scope.
  // beta.13.2: the Activity inbox/sidebar badge were removed per the sidebar
  // cleanup — approvals and failures surface in their owning conversations.
  const recoveryCount =
    Object.keys(failures).length +
    (props.runtime !== null && props.runtime.hostState !== 'ready' && !['suspending','suspended','waking'].includes(props.runtime.museTransport??'') ? 1 : 0);

  // Resume strip (§04): three most recent unfinished local items.
  const orderedByRecency = [...snap.conversations]
    .sort(byPinnedRecent)
    .map((c) => c.id);
  const resumeIds = pickResumeStrip(
    orderedByRecency,
    Object.keys(failures),
    Object.entries(drafts)
      .filter(([, v]) => v.trim() !== '')
      .map(([k]) => k),
  );

  // Timeline scroll: saved per conversation, restored once when returning
  // (drafts persist in state; scroll needs the DOM node back with content).
  function saveTimelineScroll(): void {
    
    const el = timelineRef.current;
    if (el !== null && convId !== null) {
      scrollTops.current[convId] = el.scrollTop;
    }
  }

  // Reading-centered follow mode (V2 §31): new content keeps the bottom in
  // view only while the reader is already there; scrolling up pins the
  // anchor until Jump-to-latest is invoked. No timers, no forced jumps.
  const [stick, setStick] = useState(true);
  const stickRef = useRef(true);
  function onTimelineScroll(): void {
    
    saveTimelineScroll();
    const el = timelineRef.current;
    if (el === null) {
      return;
    }
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    stickRef.current = nearBottom;
    setStick(nearBottom);
  }
  function scrollToLatest(): void {
    const el = timelineRef.current;
    if (el !== null) {
      el.scrollTop = el.scrollHeight;
      stickRef.current = true;
      setStick(true);
    }
  }

  useEffect(() => {
    if (route.name !== 'chat' || convId === null || restorePending.current !== convId) {
      return;
    }
    const el = timelineRef.current;
    if (el !== null) {
      const saved = scrollTops.current[convId];
      if (saved !== undefined) {
        el.scrollTop = saved;
      } else el.scrollTop = el.scrollHeight;
      restorePending.current = null;
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      stickRef.current = nearBottom;
      setStick(nearBottom);
    }
    // Runs when the conversation or its content settles; streaming appends
    // must never yank the user's scroll position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId, turns.length, route.name]);

  // Follow only while the reader is already at the end (V2 §31).
  useLayoutEffect(() => {
    const el = timelineRef.current;
    if (el !== null && stickRef.current) {
      el.scrollTop = el.scrollHeight;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turns]);
  useEffect(() => {
    const content = threadContentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const viewport = timelineRef.current;
      if (viewport && stickRef.current && viewport.offsetParent!==null) viewport.scrollTop = viewport.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [convId]);



  async function decide(approvalId: string, choiceId: string): Promise<void> {
    try {
      await api().decideApproval(approvalId, choiceId);
    } catch {
      // Unknown/stale approvals clear via the resolved event or timeout.
    }
  }
  // MUX-04 provider identity for the open conversation. Provider-run state
  // (history, draft, attachments, approvals, run binding) is keyed by
  // conversation ID, so a new conversation can never inherit it.
  function currentProviderId(): ProviderId | null {
    if(isLocal)return null;
    const fromConv =
      conv?.provider !== undefined
        ? (conv.provider as { providerId?: unknown }).providerId
        : undefined;
    if (isProviderId(fromConv)) {
      return fromConv;
    }
    const fromBinding = binding?.provider?.providerId;
    if (isProviderId(fromBinding)) {
      return fromBinding;
    }
    return 'muse';
  }

  /**
   * Canonical current-provider selector for the compact profile allowance
   * (beta.12.8 §1): committed conversation provider first, then ephemeral
   * draft provider, then the in-flight composer/picker selection, otherwise
   * none — never whichever provider refreshed last. MU-1 local contexts and
   * providerless states yield null, so the profile menu shows no cloud
   * allowance block there.
   */
  function allowanceProviderId(): ProviderId | null {
    const isProvider = (v: unknown): v is ProviderId => isProviderId(v);
    // beta.13.1 (F09): a committed conversation owns its allowance context
    // outright — the in-flight picker/draft selection can NEVER supply a
    // cloud allowance onto it. Local/MU-1 rows have no cloud allowance at
    // all: return null BEFORE any fallback.
    if (conv !== null) {
      if (isLocal || conv.localBackend !== undefined) return null;
      const fromConv = (conv.provider as { providerId?: unknown } | undefined)
        ?.providerId;
      if (isProvider(fromConv)) return fromConv;
      const fromBinding = binding?.provider?.providerId;
      if (isProvider(fromBinding)) return fromBinding;
      return 'muse'; // host-session rows are Meta by construction
    }
    if (activeDraft !== null) {
      if (activeDraft.providerId === 'muxboost-local') return null;
      if (isProvider(activeDraft.providerId)) return activeDraft.providerId;
    }
    if (pickerProvider !== null && isProvider(pickerProvider))
      return pickerProvider;
    return null;
  }

  function resolvePickerTarget(
    providerId: ProviderId,
    modelId: string,
  ): ProviderModel | null {
    const cat = providerCatalogs[providerId];
    if (cat.state !== 'ready') return null;
    return cat.models.find((m) => m.modelId === modelId) ?? null;
  }

  function pickerKey(providerId: ProviderId, modelId: string): string {
    return `${providerId}\n${modelId}`;
  }

  /**
   * Visible conversation ownership follows the provider. Model changes inside
   * that provider update its existing session; cross-provider selection creates
   * one isolated conversation and leaves draft/attachments with their owner.
   */
  async function selectPickerModel(
    providerId: ChatBackendId,
    modelId: string,
  ): Promise<void> {
    // Ephemeral draft: provider/model switches mutate draft state only.
    // No modal, no rows, no sessions — first Send commits exactly one chat.
    // F03: only the VISIBLE draft may consume the pick — a stale draft must
    // not shadow a committed conversation's provider/model controls.
    if (activeDraft) {
      await applyDraftSelection(providerId, modelId);
      return;
    }
    if(localRun.current?.id===convId||modelSelectionLock.current||openingConvs.current.size>0||busy||selectionContext.current.convId!==convId||selectionContext.current.projectId!==projectId||convId&&providerRuns.current[convId])return;
    // Local registry rows hold navigation metadata; LocalThread owns their
    // transcript. Both local and cloud committed content require confirmation.
    const committedMessages = hasCommittedMessages(
      isLocal && convId ? localThreads[convId] : conv,
    );
    if(!isCloudBackend(providerId)) {
      if(modelId!=='high'||localAvailability(local.snapshot, muxCopy)!==null||!local.api)return;
      if(isLocal){setPickerOpen(false);setPickerProvider(null);return;}
      // Committed cross-backend switch needs confirmation only after a
      // committed message; empty rows switch immediately without nagging.
      if(conv && committedMessages){
        setPickerOpen(false);setPickerProvider(null);setSwitchConfirm({target:{providerId:'muxboost-local',modelId:'high'},sameProvider:false,conversationId:convId,projectId});return;
      }
      await startProviderConversation({providerId:'muxboost-local',modelId:'high'});return;
    }
    const target = resolvePickerTarget(providerId, modelId);
    const sameProvider = providerId === currentProviderId();
    const plan = planModelSelection({
      targetResolvable: target !== null,
      selectionInFlight: modelPending !== null||modelSelectionLock.current,
      museSameSession:
        !isLocal && providerId === 'muse' &&
        conv?.provider === undefined &&
        binding !== undefined &&
        binding.provider === undefined,
      alreadyOnModel:
        sameProvider &&
        (binding?.provider?.modelId??effectiveModel??conv?.provider?.modelId)===modelId,
      hasProject: projectId !== null,
      hasConversation: conv !== null,
      hasCommittedMessages: committedMessages,
      hasUnsentMaterial:
        convId !== null &&
        ((drafts[convId] ?? '').trim() !== '' ||
          chipIds(convId).length > 0),
      sameProvider,
    });
    if (plan.action === 'noop' || plan.action === 'dismiss') {
      setPickerOpen(false);
      setPickerProvider(null);
      return;
    }
    if (plan.action === 'apply-model') {
      if (target === null) return;
      await chooseModel(modelId,target);
      setPickerOpen(false);
      setPickerProvider(null);
      return;
    }
    if (target === null) return;
    if (plan.action === 'confirm') {
      setPickerOpen(false);
      setPickerProvider(null);
      setSwitchConfirm({ target, sameProvider: plan.sameProvider,conversationId:convId,projectId });
      return;
    }
    // A provider selection without committed messages opens an ephemeral
    // draft. Optional project context never grants permission to persist a row.
    await startProviderConversation(target);
  }

  /**
   * Draft provider/model switch: validate global connection truth, then
   * mutate draft state. Connection state is global per provider account —
   * never derived from the (absent) current conversation.
   */
  async function applyDraftSelection(
    providerId: ChatBackendId,
    modelId: string,
  ): Promise<void> {
    const d = draftChat;
    if (!d || modelSelectionLock.current || openingConvs.current.size > 0 || busy) return;
    if (!isCloudBackend(providerId)) {
      if (modelId !== 'high' || localAvailability(local.snapshot, muxCopy) !== null || !local.api) return;
    } else {
      const target = resolvePickerTarget(providerId, modelId);
      const live = providerRowsRef.current.find((r) => r.descriptor.id === providerId)?.connection;
      if (!target || !live || live.state !== 'connected' || !sameProviderScope(live, target)) return;
    }
    setDraftChat({ ...d, providerId, modelId });
    setPickerOpen(false);
    setPickerProvider(null);
  }

  async function startProviderConversation(
    target: ProviderModel | {providerId:'muxboost-local';modelId:'high'},
  ): Promise<void> {
    if(target.providerId==='muxboost-local') {
      if(!local.api||modelSelectionLock.current||openingConvs.current.size>0||runningConv||busy)return;
      openDraft(convProject?.id ?? (draftView ? draftChat.projectId : null) ?? null, {providerId:'muxboost-local',modelId:'high'});
      setSkillPickerOpen(false);
      return;
    }
    if (modelPending !== null||modelSelectionLock.current||openingConvs.current.size>0||selectionContext.current.busy||selectionContext.current.convId!==convId||selectionContext.current.projectId!==projectId) return;
    const live=providerRowsRef.current.find(r=>r.descriptor.id===target.providerId)?.connection;
    if(!live||live.state!=='connected'||!sameProviderScope(live,target))return;
    openDraft(convProject?.id ?? (draftView ? draftChat.projectId : null) ?? null, {providerId:target.providerId,modelId:target.modelId});
    setSkillPickerOpen(false);
  }

  function togglePickerFavorite(
    providerId: ProviderId,
    modelId: string,
  ): void {
    setFavorites((prev) => {
      const next = toggleFavorite(prev, providerId, modelId);
      saveFavorites(
        typeof localStorage !== 'undefined' ? localStorage : undefined,
        next,
      );
      return next;
    });
  }

  async function loadProviderCatalog(
    id: ProviderId,
    sessionHint?: string,
  ): Promise<void> {
    // Retry re-runs the canonical catalog request with the same neutral
    // hint as the initial load. The generation fence drops late results
    // when the connection moved on meanwhile (disconnect/reconnect),
    // so a stale reply can never overwrite a newer generation.
    const scope = providerRowsRef.current.find(
      (r) => r.descriptor.id === id,
    )?.connection;
    const generation = scope?.generation;
    const connectionId = scope?.connectionId;
    const fresh = (): boolean => {
      const now = providerRowsRef.current.find(
        (r) => r.descriptor.id === id,
      )?.connection;
      return (
        now?.generation === generation && now?.connectionId === connectionId
      );
    };
    setProviderCatalogs((prev) => ({
      ...prev,
      [id]: { state: 'loading', models: [], error: null },
    }));
    try {
      const rows = await api().providerModels(id, sessionHint);
      if (!fresh()) return;
      const models = [...rows];
      setProviderCatalogs((prev) => ({
        ...prev,
        [id]:
          models.length === 0
            ? { state: 'empty', models, error: null }
            : { state: 'ready', models, error: null },
      }));
    } catch (err) {
      if (!fresh()) return;
      setProviderCatalogs((prev) => ({
        ...prev,
        [id]: {
          state: 'error',
          models: [],
          error: err instanceof Error ? err.message : t.turnFailed,
        },
      }));
    }
  }
  async function decideProvider(key: string, choice: string): Promise<void> {
    const request = providerApprovals[key];
    if (!request || request.busy) return;
    const owner = Object.entries(bindingsRef.current).find(
      ([, b]) => b.provider?.sessionId === request.binding.sessionId,
    )?.[0];
    if (!owner) return;
    setProviderApprovals((prev) => ({
      ...prev,
      [key]: { ...request, busy: true, error: undefined },
    }));
    try {
      await api().providerDecide(owner, request.binding.sessionId, key, choice);
    } catch {
      setProviderApprovals((prev) =>
        prev[key]
          ? {
              ...prev,
              [key]: {
                ...prev[key],
                busy: false,
                error: 'The provider could not confirm this decision.',
              },
            }
          : prev,
      );
    }
  }
  useEffect(
    () =>
      api().onEvent('provider:event', (raw) => {
        const e = raw as ProviderEvent;
        if (!e) return;
        if (e.type === 'connection') {
          const lostMuse=e.connection.providerId==='muse'&&!retainLegacyMuseBinding(e.connection);
          if(lostMuse)museBindingEpoch.current++;
          setBindings((prev) =>
            Object.fromEntries(
              Object.entries(prev).filter(
                ([, b]) =>
                  (!b.provider&&!lostMuse) ||
                  (b.provider!==undefined&&(
                  b.provider.providerId !== e.connection.providerId ||
                  sameProviderScope(b.provider, e.connection))),
              ),
            ),
          );
          return;
        }
        if (!('binding' in e)) return;
        const owner = Object.entries(bindingsRef.current).find(
          ([, b]) =>
            b.provider?.sessionId === e.binding.sessionId &&
            sameProviderScope(b.provider, e.binding),
        )?.[0];
        if (!owner || providerRuns.current[owner] !== e.runId) return;
        if (e.type === 'approval') {
          setProviderApprovals((prev) => ({
            ...prev,
            [e.approval.id]: {
              binding: e.binding,
              runId: e.runId,
              approval: e.approval,
            },
          }));
          requestNotify('approval', owner, e.approval.id);
        } else if (e.type === 'approval-resolved')
          setProviderApprovals((prev) => {
            const next = { ...prev };
            delete next[e.approvalId];
            return next;
          });
        else if (e.type === 'completed' || e.type === 'failed') {
          delete providerRuns.current[owner];
          setProviderApprovals((prev) =>
            Object.fromEntries(
              Object.entries(prev).filter(([, p]) => p.runId !== e.runId),
            ),
          );
        }
      }),
    [],
  );

  // ── Copy / export (clipboard: CSP forbids blob downloads) ────────────────

  async function copyText(text: string, key: string): Promise<boolean> {
    try {
      await copyUserText(text);
      setCopiedId(key);
      setTimeout(() => setCopiedId((cur) => (cur === key ? null : cur)), 1500);
      return true;
    } catch {
      setNotice(t.clipboardUnavailable);
      return false;
    }
  }

  function transcriptMarkdown(): string {
    const title = conv?.title ?? 'conversation';
    const lines = [`# ${title}`, ''];
    for (const m of turns) {
      if (m.role === 'status' && m.state !== 'completed') continue;
      lines.push(
        m.role === 'user'
          ? `## You`
          : m.role === 'assistant'
            ? `## Muse`
            : `> ${m.text}`,
      );
      if (m.role !== 'status') lines.push('', m.text, '');
    }
    return lines.join('\n');
  }

  function transcriptText(): string {
    return turns
      .filter((m) => m.role !== 'status' || m.state === 'completed')
      .map((m) => `[${m.role}] ${m.text}`)
      .join('\n\n');
  }

  async function exportConversation(format: 'md' | 'txt'): Promise<void> {
    if (!await copyText(
      format === 'md' ? transcriptMarkdown() : transcriptText(),
      'export',
    )) return;
    setExportNote(true);
    setTimeout(() => setExportNote(false), 2000);
  }

  // ── Usage / models / permissions / skills state ─────────────────────────
  // UsagePanel remounts per turn-count (key below), so snapshots refresh
  // after relevant activity without burning model turns on a timer.

  useEffect(() => {
    if (!binding) {
      setEffectiveModel(null);
      return;
    }
    if (binding.provider) {
      setEffectiveModel(binding.provider.modelId);
      setProviderPerm('unknown');
      let cancelled = false;
      // The UI effective mode is the adapter's reported native-session
      // mode. A draft-committed mode is applied once, then cleared.
      const pending = convId ? pendingApprovalRef.current[convId] : undefined;
      if (pending && convId) delete pendingApprovalRef.current[convId];
      const work = pending && convId
        ? api().providerApprovalSet(convId, binding.sessionId, pending)
        : api().providerApprovalGet(convId ?? '', binding.sessionId);
      work.then(
        (r) => {
          if (!cancelled) setProviderPerm(r.effectiveMode);
        },
        () => undefined,
      );
      return () => {
        cancelled = true;
      };
    }
    let cancelled = false;
    api()
      .modelCatalog(binding.sessionId)
      .then(
        (c) => {
          if (!cancelled) setEffectiveModel(c.effectiveModelId);
        },
        () => {
          if (!cancelled) setEffectiveModel(null);
        },
      );
    {
      const pending = convId ? pendingApprovalRef.current[convId] : undefined;
      if (pending && convId) delete pendingApprovalRef.current[convId];
      const work = pending
        ? api().setPermission(binding.sessionId, pending)
        : api().permissionState(binding.sessionId);
      work.then(
        (r) => {
          if (!cancelled) setPerm(r.requested);
        },
        () => undefined,
      );
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [binding?.sessionId]);

  async function applyPerm(p: ProductPermission): Promise<void> {
    if (!binding || !convId) return;
    if (p === 'full' && !confirmFull) {
      setConfirmFull(true);
      return;
    }
    try {
      if (binding.provider) {
        const r = await api().providerApprovalSet(convId, binding.sessionId, p);
        setProviderPerm(r.effectiveMode);
      } else {
        const r = await api().setPermission(binding.sessionId, p);
        setPerm(r.requested);
      }
      setConfirmFull(false);
    } catch {
      setNotice('This provider could not confirm the requested approval mode.');
      // Rejected changes never appear active: state only updates on success.
    }
  }

  async function chooseModel(modelId: string,target?:ProviderModel): Promise<void> {
    if (!binding || !convId || modelPending !== null||modelSelectionLock.current||busy||selectionContext.current.convId!==convId||providerRuns.current[convId]) return;
    modelSelectionLock.current=true;
    const previous = effectiveModel;
    setModelPending(modelId);
    setOwnedError(setModelErrors, convId, null);
    try {
      if(binding.provider){
        if(!target||target.providerId!==binding.provider.providerId||!sameProviderScope(target,binding.provider))throw new Error(t.modelRejected);
        const result=await api().providerConversationModel(convId,binding.sessionId,target);
        if(result.conversation.id!==convId||result.binding.sessionId!==binding.sessionId||!sameProviderScope(result.binding,binding.provider))throw new Error(t.modelRejected);
        const currentConnection=providerRowsRef.current.find(p=>p.descriptor.id===binding.provider!.providerId)?.connection,currentBinding=bindingsRef.current[convId];
        if(!currentConnection||currentConnection.state!=='connected'||!sameProviderScope(currentConnection,binding.provider)||!currentBinding?.provider||currentBinding.sessionId!==binding.sessionId||!sameProviderScope(currentBinding.provider,binding.provider))return;
        const updated={...binding,provider:result.binding};
        bindingsRef.current={...bindingsRef.current,[convId]:updated};setBindings(prev=>({...prev,[convId]:updated}));upsertConversation(result.conversation);
        if(selectionContext.current.convId===convId)setEffectiveModel(result.binding.modelId);
        return;
      }
      const r = await api().selectModel(binding.sessionId, modelId);
      if(selectionContext.current.convId!==convId)return;
      setEffectiveModel(r.effectiveModelId);
      if (!r.applied) {
        setEffectiveModel(previous);
        setOwnedError(setModelErrors, convId,
          r.note !== '' ? `${t.modelRejected} ${r.note}` : t.modelRejected,
        );
      }
    } catch (err) {
      if(binding.provider&&bindingsRef.current[convId]?.sessionId===binding.sessionId){
        const remaining={...bindingsRef.current};delete remaining[convId];bindingsRef.current=remaining;
        setBindings(prev=>{const next={...prev};delete next[convId];return next;});
      }
      if(selectionContext.current.convId!==convId)return;
      setEffectiveModel(previous);
      setOwnedError(setModelErrors, convId,
        err instanceof Error
          ? `${t.modelRejected} ${err.message}`
          : t.modelRejected,
      );
    } finally {
      setModelPending(null);
      releaseModelLock();
    }
  }

  // ── Render ──────────────────────────────────────────────────────────────

  // MUX-04 live provider connections: mount + connection events. The picker
  // derives "connected" ONLY from this state — never from cached models.
  // Connected-provider repair: legacy auth completions arrive as
  // auth:event (no provider:event), and externally completed logins surface
  // through the app-level auth/runtime props (focus-polled). All three
  // re-read; a revision guard rejects older snapshots so a stale response
  // can never undo a newer login/logout.
  const providerRevision = useRef(0);
  const latestProviderConnections=useRef(new Map<ProviderId,ProviderConnection>());
  useEffect(() => {
    let cancelled = false;
    async function read(): Promise<void> {
      const revision = ++providerRevision.current;
      try {
        const rows = await api().providerList();
        if (!cancelled && revision === providerRevision.current)
          setProviderRows(rows.map(r=>({...r,connection:latestProviderConnections.current.get(r.descriptor.id)??r.connection})));
      } catch {
        // Keep last known rows; the picker falls back to its zero state.
      }
    }
    void read();
    const offProvider = api().onEvent('provider:event', (raw) => {
      const e=raw as ProviderEvent;
      if(e.type==='connection'){
        latestProviderConnections.current.set(e.connection.providerId,e.connection);
        setProviderRows(prev=>prev.map(r=>r.descriptor.id===e.connection.providerId?{...r,connection:e.connection}:r));
      }
    });
    const offAuth = api().onEvent('auth:event', () => {
      void read();
    });
    return () => {
      cancelled = true;
      offProvider();
      offAuth();
    };
    // Single app-lifetime subscription; refreshes arrive via events.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // External official-runtime changes (login outside this UI) surface via
  // the focus-polled auth/runtime props: re-read the authoritative
  // snapshot when the underlying proof actually changes.
  const authProofKey = props.auth?.lastProven === true ? 'proven' : 'unproven';
  const hostStateKey = props.runtime?.hostState ?? 'unknown';
  useEffect(() => {
    const revision = ++providerRevision.current;
    void api()
      .providerList()
      .then(
        (rows) => {
          if (revision === providerRevision.current)
            setProviderRows(rows.map(r=>({...r,connection:latestProviderConnections.current.get(r.descriptor.id)??r.connection})));
        },
        () => undefined,
      );
    // Keyed by proof material only; the revision guard fences races.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authProofKey, hostStateKey]);

  const connectedIdsKey = providerRows
    .filter((r) => r.connection.state === 'connected')
    .map((r) => r.descriptor.id)
    .sort()
    .join(',');
  // beta.13.1 (F06): authoritative per-backend conversation metadata for the
  // Cross-Review source picker — local counts come from LocalChats, provider
  // counts from registry.messages. Fetched only while the inspect route is
  // visible; the registry length remains the fallback.
  const [convMeta, setConvMeta] = useState<Readonly<Record<string, { messageCount: number }>>>({});
  useEffect(() => {
    if (route.name !== 'inspect' || !local.api) return;
    let cancelled = false;
    const ids = snap.conversations.filter((c) => !c.archived).slice(0, 200).map((c) => c.id);
    void local.api.conversationMeta(ids).then(
      (meta) => { if (!cancelled) setConvMeta(meta); },
      () => undefined,
    );
    return () => { cancelled = true; };
  }, [route.name, snap.conversations, local.api]);
  const restoredBindingAttempts = useRef(new Set<string>());
  useEffect(() => {
    if (!convId || bindings[convId] || openingConvs.current.size > 0 || busy) return;
    const c = snap.conversations.find(x => x.id === convId);
    if (!c||isLocalConversation(c)||props.appMode==='muxbot') return;
    const row = providerRows.find(r => r.descriptor.id === (c.provider?.providerId??'muse'));
    if (row?.connection.state !== 'connected') return;
    const key = JSON.stringify([convId, row.connection.runtimeId, row.connection.generation]);
    if (restoredBindingAttempts.current.has(key)) return;
    restoredBindingAttempts.current.add(key);
    void openConversation(convId,undefined,undefined,{navigate:false});
  }, [convId, connectedIdsKey, providerRows, busy,props.appMode]);
  // Provider-neutral catalog hint: the open conversation's legacy session
  // id when present. Binding-kind shaped (legacy vs provider-scoped), never
  // provider-specific: adapters that need no session ignore it, and the
  // Muse adapter validates any hint against live host sessions. Keyed into
  // the effect so opening a conversation re-resolves pending catalogs.
  const catalogSessionHint =
    binding !== undefined && binding.provider === undefined
      ? binding.sessionId
      : undefined;
  const catalogConnectionKey=JSON.stringify(providerRows.map(r=>[r.descriptor.id,r.connection.state,r.connection.connectionId,r.connection.accountId,r.connection.runtimeId,r.connection.generation,r.connection.version]));

  // MUX-04 live per-provider catalogs for connected providers only, from each
  // provider's real catalog path. Disconnected providers reset to idle (never
  // requested) so stale cached models can never leak into the selectable UI
  // and 'empty' keeps exactly one meaning: an authoritative zero-model reply.
  useEffect(() => {
    let cancelled = false;
    const connected = providerRows
      .filter((r) => r.connection.state === 'connected')
      .map((r) => r.descriptor.id);
    setProviderCatalogs((prev) => {
      const next = { ...prev };
      for (const id of PROVIDER_IDS) {
        next[id] =
          connected.indexOf(id) >= 0
            ? { ...next[id] }
            : { state: 'idle' as const, models: [], error: null };
      }
      return next;
    });
    for (const id of connected) {
      setProviderCatalogs((prev) => ({
        ...prev,
        [id]: prev[id].state==='ready'&&prev[id].models.every(m=>{const c=providerRows.find(r=>r.descriptor.id===id)?.connection;return !!c&&sameProviderScope(m,c);})?prev[id]:{ state: 'loading' as const, models: [], error: null },
      }));
      void (async () => {
        try {
          const rows = await api().providerModels(id, catalogSessionHint);
          if (cancelled) return;
          const models = [...rows];
          setProviderCatalogs((prev) => ({
            ...prev,
            [id]:
              models.length === 0
                ? { state: 'empty' as const, models, error: null }
                : { state: 'ready' as const, models, error: null },
          }));
        } catch (err) {
          if (cancelled) return;
          setProviderCatalogs((prev) => ({
            ...prev,
            [id]: {
              state: 'error' as const,
              models: [],
              error: err instanceof Error ? err.message : t.turnFailed,
            },
          }));
        }
      })();
    }
    return () => {
      cancelled = true;
    };
    // Keyed by connected-set + session hint; t is stable per locale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogConnectionKey, catalogSessionHint]);

  const [skillQuery, setSkillQuery] = useState('');
  const codexSkillSnapshot=useNativeSkills(api(),'codex',providerRows.some(r=>r.descriptor.id==='codex'&&r.connection.state==='connected'),skillsConnectionKey(providerRows.find(r=>r.descriptor.id==='codex')?.connection));
  const metaBundledSnapshot=useNativeSkills(api(),'muse',providerRows.some(r=>r.descriptor.id==='muse'&&r.connection.state==='connected'),skillsConnectionKey(providerRows.find(r=>r.descriptor.id==='muse')?.connection));
  const copilotSkillSnapshot=useNativeSkills(api(),'copilot',providerRows.some(r=>r.descriptor.id==='copilot'&&r.connection.state==='connected'),skillsConnectionKey(providerRows.find(r=>r.descriptor.id==='copilot')?.connection));
  const kimiSkillSnapshot=useNativeSkills(api(),'kimi',providerRows.some(r=>r.descriptor.id==='kimi'&&r.connection.state==='connected'),skillsConnectionKey(providerRows.find(r=>r.descriptor.id==='kimi')?.connection));
  const grokSkillSnapshot=useNativeSkills(api(),'grok',providerRows.some(r=>r.descriptor.id==='grok'&&r.connection.state==='connected'),skillsConnectionKey(providerRows.find(r=>r.descriptor.id==='grok')?.connection));
  const codexSkills=codexSkillSnapshot.report,copilotSkills=copilotSkillSnapshot.report;
  const kimiSkills=kimiSkillSnapshot.report,grokSkills=grokSkillSnapshot.report;
  const bundledSkillsError=codexSkillSnapshot.error??copilotSkillSnapshot.error??kimiSkillSnapshot.error??grokSkillSnapshot.error;
  const skillSnapshotFor=(id:ProviderId)=>id==='codex'?codexSkillSnapshot:id==='copilot'?copilotSkillSnapshot:id==='kimi'?kimiSkillSnapshot:id==='grok'?grokSkillSnapshot:metaBundledSnapshot;
  const skillReportFor=(id:ProviderId)=>skillSnapshotFor(id).report;
  const contextProviderId = currentProviderId();
  const connectedNow = (id: ProviderId): boolean =>
    providerRows.some(
      (r) => r.descriptor.id === id && r.connection.state === 'connected',
    );
  const museSkillsOn = connectedNow('muse') && contextProviderId === 'muse';
  const providerSkillsOn = contextProviderId !== null && contextProviderId !== 'muse' && connectedNow(contextProviderId);
  const skillsForComposer = museSkillsOn || providerSkillsOn;
  // Provider-switch isolation: leaving a conversation closes the skills
  // picker and clears its query, so one provider's selections can never
  // transfer into the next run context. Draft-embedded skill mentions
  // live in per-conversation draft text, so a new conversation starts
  // with none by construction.
  useEffect(() => {
    setSkillPickerOpen(false);
    setSkillQuery('');
  }, [convId,contextProviderId,effectiveModel,binding?.provider?.modelId]);
  function filterRows(
    rows: readonly { id: string; description: string | null; source: string }[],
  ): { id: string; description: string | null; source: string }[] {
    const q = skillQuery.trim().toLowerCase();
    return rows
      .filter((s) => q === '' || s.id.toLowerCase().includes(q))
      .slice(0, 8);
  }
  const activeBundled =
    contextProviderId !== null && contextProviderId !== 'muse' ? skillReportFor(contextProviderId) : null;
  const bundledUsable = classifyBundledSkills(activeBundled);
  const skillRows = museSkillsOn
    ? filterRows(
        (skills?.skills ?? []).map((s) => ({
          id: s.id,
          description: s.description ?? null,
          source: s.source,
        })),
      )
    : providerSkillsOn
      ? filterRows(
          bundledUsable.map((s) => ({
            id: s.id,
            description: s.description,
            source: s.source,
          })),
        )
      : [];
  const skillsEmptyNote = !skillsForComposer
    ? t.skillsEmptyForProvider
    : museSkillsOn || bundledUsable.length > 0
      ? null
      : t.skillsEmptyForProvider;

  // MUX-04 picker view: connected providers only, live catalogs, favorites.
  const pickerProviders: PickerProvider[] = PROVIDER_IDS.map((id) => {
    const row = providerRows.find((r) => r.descriptor.id === id);
    const cat = providerCatalogs[id];
    return {
      id,
      connected: row?.connection.state === 'connected',
      catalog:
        cat.state === 'loading' || cat.state === 'idle'
          ? { kind: 'loading' as const }
          : cat.state === 'error'
            ? { kind: 'error' as const, message: cat.error }
            : cat.state === 'empty'
              ? { kind: 'empty' as const }
              : {
                  kind: 'ready' as const,
                  models: cat.models.map((m) => ({
                    modelId: m.modelId,
                    label: m.displayName,
                  })),
                },
    };
  });
  const pickerConnected = connectedProviders(pickerProviders);
  const favoriteIdSet = new Set(
    favorites.map((f) => `${f.providerId}\n${f.modelId}`),
  );
  const thinkingCurrent=pickerCurrentSelection();
  const thinkingTarget=thinkingCurrent&&thinkingCurrent.providerId!=='muxboost-local'?providerCatalogs[thinkingCurrent.providerId].models.find(m=>m.modelId===thinkingCurrent.modelId):undefined;
  const thinkingOwner=JSON.stringify([activeDraft?'draft':convId,activeDraft?draftChat?.projectId:projectId,thinkingCurrent?.providerId,thinkingCurrent?.modelId,thinkingTarget?.connectionId,thinkingTarget?.runtimeId,thinkingTarget?.generation]);
  const thinkingSelection=thinkingTarget?reasoningFor(activeDraft?draftChat?.reasoning:conv?.reasoning,thinkingTarget,thinkingTarget.modelId):undefined;
  async function commitThinking(selection:ReasoningSelection):Promise<void>{
    if(!thinkingTarget||reasoningLock.current||modelSelectionLock.current)return;
    const target=thinkingTarget,owner=thinkingOwner,id=activeDraft?null:convId,draftOwner=activeDraft?draftChat:null;
    reasoningLock.current=true;setReasoningPending(owner);setReasoningErrors(prev=>({...prev,[owner]:''}));
    try{
      if(draftOwner){
        const scoped:ScopedReasoningSelection={providerId:target.providerId,connectionId:target.connectionId,accountId:target.accountId,runtimeId:target.runtimeId,generation:target.generation,modelId:target.modelId,selection};
        setDraftChat(current=>current===draftOwner?{...current,reasoning:scoped}:current);
      }else if(id){upsertConversation(await api().setConversationReasoning(id,target,selection));}
    }catch(error){setReasoningErrors(prev=>({...prev,[owner]:error instanceof Error?error.message:'Thinking setting could not be saved.'}));}
    finally{reasoningLock.current=false;setReasoningPending(null);}
  }
  const pickerView: ProviderPickerView = {
    reasoning:{owner:thinkingOwner,unconfigured:!activeDraft&&!thinkingSelection,capability:thinkingCurrent?.providerId==='muxboost-local'?{status:'unknown',options:[],defaultNativeValue:null,appliesTo:'nextTurn',source:'localRuntime',runtimeVersion:'current GGUF runtime',reset:'unavailable',reason:'Model-managed. This GGUF runtime does not expose a verified native thinking control.'}:thinkingTarget?.reasoning,selection:thinkingSelection??{mode:'providerDefault'},pending:reasoningPending===thinkingOwner,error:reasoningErrors[thinkingOwner],onCommit:selection=>{void commitThinking(selection);}},
    connected: [...pickerConnected.map((p) => ({
      id: p.id,
      name: PROVIDER_DISPLAY[p.id],
    })), ...(localAvailability(local.snapshot, muxCopy)===null?[{id:'muxboost-local' as const,name:muxCopy.picker}]:[])],
    favorites: resolveFavorites(favorites, pickerProviders).map((f) => ({
      providerId: f.providerId,
      modelId: f.modelId,
      label: f.label,
      providerName: f.providerName,
    })),
    catalogs: {
      muse: toPickerCatalog('muse'),
      codex: toPickerCatalog('codex'),
      copilot: toPickerCatalog('copilot'),
      kimi: toPickerCatalog('kimi'),
      grok: toPickerCatalog('grok'),
      'muxboost-local':{state:'ready',models:[{modelId:'high',label:'MU-1',favorite:false}],error:null},
    },
    current: pickerCurrentSelection(),
  };
  const skillMenuProviders:ProviderSkillsMenuRow[]=PROVIDER_IDS.flatMap(id=>{
    if(!connectedNow(id)||providerCatalogs[id].state!=='ready'||!providerCatalogs[id].models.length)return [];
    const selected=pickerView.current?.providerId===id?pickerView.current:null;
    const model=selected&&providerCatalogs[id].models.some(m=>m.modelId===selected.modelId)?selected:null;
    const snapshot=skillSnapshotFor(id);
    const rows:readonly ScopedProviderSkill[]=id==='muse'?[...(skills?.skills??[]).map(s=>({skillId:s.id,providerId:'muse' as const,source:'provider-runtime' as const,displayName:s.id,description:s.description,enabled:s.enabled===true,providerWide:true,toggleSupported:s.enabled!==null,sourceLabel:s.source})),...providerSkillCatalog(metaBundledSnapshot.report)]:providerSkillCatalog(skillReportFor(id));
    const applicable=rows.filter(s=>s.providerId===id&&(s.providerWide||skillApplies(s,id,model?.modelId??null)));
    if(!applicable.length)return [];
    return [{providerId:id,name:PROVIDER_DISPLAY[id],modelLabel:model?.label??null,canUse:!!model&&id===contextProviderId,skills:applicable,runtimeNote:id==='muse'?skills?.unavailable??null:skillReportFor(id)?.runtime?.unavailable??null,busy:snapshot.busy,error:snapshot.error}];
  });
  function toggleScopedSkill(skill:ScopedProviderSkill):void{
    if(!skillMenuProviders.some(p=>p.providerId===skill.providerId&&p.skills.some(s=>s.skillId===skill.skillId)))return;
    if(skill.providerId==='muse'&&skill.source==='provider-runtime'){
      const native=skills?.skills.find(s=>s.id===skill.skillId);if(!native)return;
      void museSkillsState(api()).mutate(skill.skillId,()=>api().setSkillEnabled(native.id,native.scope||'user',!skill.enabled));
    }else void nativeSkillsState(api(),skill.providerId).mutate(skill.skillId,()=>api().setProviderSkillEnabled(skill.providerId,skill.skillId,!skill.enabled));
  }
  function useScopedSkill(skill:ScopedProviderSkill):void{
    const owner=skillMenuProviders.find(p=>p.providerId===contextProviderId&&p.canUse);
    if(!convId||!owner?.skills.some(s=>s.skillId===skill.skillId&&s.enabled)||skill.providerId!==contextProviderId)return;
    const scope=providerRows.find(r=>r.descriptor.id===skill.providerId)?.connection;if(!scope)return;
    if(skill.providerId!=='muse'||skill.source==='muxcode-bundled')selectedSkillRefs.current[convId]=[...(selectedSkillRefs.current[convId]??[]).filter(s=>s.providerId===skill.providerId&&s.skillId!==skill.skillId),{skillId:skill.skillId,providerId:skill.providerId,scope,marker:(contextProviderId==='muse'?'/':'$')+skill.displayName}];
    const sep=draft===''||draft.endsWith(' ')?'':' ';
    // Preserve canonical Skills that share a name with a local slash shortcut.
    const paletteCommand=visibleCommands?.commands.find(c=>c.commandId===`${skill.providerId}:skill:${skill.skillId}`);
    const invocation=contextProviderId==='muse'&&paletteCommand?.name.startsWith('skill:')?'/'+paletteCommand.name:(contextProviderId==='muse'?'/':'$')+skill.displayName;
    setDraftText(convId,draft+sep+invocation+' ');setSkillPickerOpen(false);
  }
  const commandConnection=providerRows.find(r=>r.descriptor.id===contextProviderId)?.connection;
  const commandModel=binding?.provider?.modelId??effectiveModel;
  const commandKey=JSON.stringify([convId,binding?.sessionId,contextProviderId,commandModel,commandConnection?.connectionId,commandConnection?.runtimeId,commandConnection?.accountId,commandConnection?.generation,commandConnection?.state]);
  commandOwnerKey.current=commandKey;
  const commandSkillRevision=JSON.stringify([skills?.fetchedAt,metaBundledSnapshot.report?.fetchedAt,codexSkills?.fetchedAt,copilotSkills?.fetchedAt,kimiSkills?.fetchedAt,grokSkills?.fetchedAt]);
  useEffect(()=>{
    let cancelled=false;setCommandSnapshot(null);setOwnedError(setCommandErrors, convId, null);setRetryConfirm(null);setResponseActionError(null);
    if(convId&&binding?.sessionId&&commandConnection?.state==='connected'&&typeof api().providerCommandSnapshot==='function'){
      void api().providerCommandSnapshot(convId,binding.sessionId).then(snapshot=>{if(!cancelled)setCommandSnapshot(snapshot);},()=>{if(!cancelled)setOwnedError(setCommandErrors, convId, 'Commands are preparing for this provider session.');});
    }
    return()=>{cancelled=true;};
  },[commandKey,commandSkillRevision]);
  const visibleCommands=commandSnapshot&&commandConnection&&sameProviderScope(commandSnapshot.context,commandConnection)&&commandSnapshot.context.conversationId===convId&&commandSnapshot.context.sessionId===binding?.sessionId&&commandSnapshot.context.modelId===commandModel?commandSnapshot:null;
  async function resolveSlash(command:ProviderCommand,argumentsText:string,mode:'insert'|'execute'):Promise<void>{
    const snapshot=visibleCommands,id=convId,savedDraft=id?draftsRef.current[id]??'':'';
    if(!snapshot||!id||commandBusy.current||runningConv||sendingRef.current||modelSelectionLock.current)return;
    commandBusy.current=true;setOwnedError(setCommandErrors, id, null);
    try{
      const result=await api().resolveProviderCommand({context:snapshot.context,revision:snapshot.revision,commandId:command.commandId,arguments:argumentsText,mode});
      const current=bindingsRef.current[id];
      if(commandOwnerKey.current!==commandKey||modelSelectionLock.current||selectionContext.current.convId!==id||current?.sessionId!==snapshot.context.sessionId||current.provider&&(!sameProviderScope(current.provider,snapshot.context)||current.provider.modelId!==snapshot.context.modelId))return;
      if(result.kind==='local'){
        if((draftsRef.current[id]??'')===savedDraft)setDraftText(id,'');
        if(result.action==='model'){setPickerProvider(contextProviderId);setPickerOpen(true);}
        else if(result.action==='skills')setSkillPickerOpen(true);
        else if(result.action==='usage'){openSettings('usage','profile-trigger');void api().providerUsage(snapshot.context.providerId).catch(()=>undefined);}
        else setDetailsOpen(true);
      }else{
        if(result.kind==='skill'&&result.selection)selectedSkillRefs.current[id]=[...(selectedSkillRefs.current[id]??[]).filter(s=>s.providerId===result.selection!.providerId&&s.skillId!==result.selection!.skillId),{...result.selection,marker:result.marker}];
        if(mode==='insert'){
          if((draftsRef.current[id]??'')===savedDraft)setDraftText(id,result.text);
          requestAnimationFrame(()=>{if(commandOwnerKey.current===commandKey)document.getElementById('composer-input')?.focus();});
        }else await send(result.text);
      }
    }catch{
      if(commandOwnerKey.current===commandKey){
        setOwnedError(setCommandErrors, id, 'The command is unavailable or its inventory changed. Select it again from the current list.');
        // Refresh metadata only. Never retry dispatch automatically.
        try{const fresh=await api().providerCommandSnapshot(id,snapshot.context.sessionId);if(commandOwnerKey.current===commandKey)setCommandSnapshot(fresh);}catch{if(commandOwnerKey.current===commandKey)setCommandSnapshot(null);}
      }
    }
    finally{commandBusy.current=false;}
  }
  async function submitComposer(submittedText?:string):Promise<void>{
    if(commandBusy.current || (convId && draftHandoffs.get(convId)))return;
    const text=submittedText??(convId?draftsRef.current[convId]??'':'');
    if(isLocal){await sendLocal(text);return;}
    if(!text.startsWith('/')){await send(text);return;}
    const match=/^\/([a-z0-9_][a-z0-9:_-]*)(?:\s+([\s\S]*))?$/i.exec(text);
    const command=match&&visibleCommands?.commands.find(c=>c.name===match[1]||c.commandId===`${contextProviderId}:skill:${match[1]}`);
    if(!command){setOwnedError(setCommandErrors, convId, 'This slash command is not supported in the current provider session. Select a listed command.');return;}
    await resolveSlash(command,match?.[2]??'','execute');
  }
  function toPickerCatalog(id: ProviderId): ProviderPickerView['catalogs'][ProviderId] {
    const cat = providerCatalogs[id];
    return {
      state: cat.state,
      models: cat.models.map((m) => ({
        modelId: m.modelId,
        label: m.displayName,
        favorite: favoriteIdSet.has(`${id}\n${m.modelId}`),
      })),
      error: cat.error,
    };
  }
  function pickerCurrentSelection(): ProviderPickerView['current'] {
    // F03: ONLY the visible draft may supply the composer identity. While a
    // committed conversation is shown, a lingering draft is dormant state —
    // the trigger label/mark must come from the conversation's own
    // binding/record, never from draft or picker state.
    return resolveComposerSelection({
      activeDraft,
      isLocal,
      bindingProvider: binding?.provider,
      convProvider: conv?.provider as ProviderIdentity | undefined,
      hasBinding: binding !== undefined,
      effectiveModel,
      labelOf: (sel) => selectionLabel(sel, pickerProviders),
    });
  }
  // Unified three-mode approval menu (beta.12): the SAME labels, order,
  // dimensions, and interaction for Meta, OpenAI, GitHub, and MU-1.
  // MU-1 policy is Host-enforced per conversation (ask default). Legacy
  // pre-beta.12 'readonly' rows keep their enforcement and show a legacy
  // row so they can leave it; new rows only ever offer the three modes.
  // Beta.12.1 hydration order: the persisted conversation record seeds the
  // menu before the Host snapshot arrives (open hydrates the authority and
  // refreshes the snapshot). Nothing here writes: only main persists.
  // The record stores product vocabulary; map it to Host policy vocabulary.
  const persistedLocalPolicy = (() => {
    const stored = snap.conversations.find((c) => c.id === convId)?.approvalMode;
    return stored === 'scoped-auto' ? 'auto' : stored === 'full' ? 'full' : 'ask';
  })();
  const localApprovalPolicy = isLocal && convId
    ? (local.snapshot?.localApproval?.[convId] ?? persistedLocalPolicy)
    : 'ask';
  const permOptions = [
    ...(binding?.provider && providerPerm === 'unknown' ? [{ id: 'unknown', title: 'Unknown / Unconfirmed', hint: 'Choose a supported mode before sending.' }] : []),
    { id: 'ask' as const, title: t.permAsk, hint: t.permAskHint },
    { id: 'scoped-auto' as const, title: t.permAuto, hint: t.permAutoHint },
    { id: 'full' as const, title: t.permFull, hint: t.permFullHint },
    ...(localApprovalPolicy === 'readonly'
      ? [{ id: 'readonly' as const, title: t.permReadOnly, hint: t.permReadOnlyHint }]
      : []),
  ];
  /** Host local policy → unified product mode for the shared menu. */
  const localProductPerm: ProductPermission | 'readonly' =
    localApprovalPolicy === 'auto' ? 'scoped-auto'
    : localApprovalPolicy === 'full' ? 'full'
    : localApprovalPolicy === 'readonly' ? 'readonly'
    : 'ask';

  async function applyLocalPerm(p: string): Promise<void> {
    if (!local.api || !convId) return;
    if (p !== 'ask' && p !== 'auto' && p !== 'full' && p !== 'readonly') return;
    try {
      await local.api.setLocalApprovalPolicy(convId, p);
      await local.action(async () => {});
      setConfirmFull(false);
    } catch {
      // Policy change failed: menu keeps showing the Host-reported policy.
    }
  }

  const draft = convId ? (drafts[convId] ?? '') : '';
  const running = runningConv !== null;
  const otherRunning = runningConv !== null && runningConv !== convId;

  // ── Sidebar view model (§09) ──
  const query = search.trim().toLowerCase();
  const activeProjects = orderedProjects(snap);
  const archivedProjects = orderedProjects(snap, true).filter(
    (p) => p.archivedAt !== null,
  );
  const archivedConvs = snap.conversations.filter((c) => c.archived);
  // Header archive badge: shown only for a useful nonzero count (4A).
  const archiveCount = archivedProjects.length + archivedConvs.length;
  const searchConvHits =
    query === '' ? [] : savedSearch?.query===query ? snap.conversations.filter(c=>savedSearch.ids.includes(c.id)&&(archiveView||!c.archived)) : searchAllConversations(snap, query, archiveView);
  const searchProjHits =
    query === ''
      ? []
      : snap.projects.filter(
          (p) =>
            p.label.toLowerCase().includes(query) ||
            p.windowsPath.toLowerCase().includes(query),
        );
  // Dialog rows: stable IDs with owner captions; filtering stays the exact
  // registry-view logic above, only the presentation moved (V2 §16).
  const searchConvRows = searchConvHits.map((c) => ({
    id: c.id,
    title: c.title,
    archived: c.archived,
    owner: snap.projects.find((p) => p.id === c.projectId)?.label ?? '',
  }));
  const recentProjects = activeProjects.slice(0, 5);
  const recentConvRows = [...snap.conversations]
    .sort(byPinnedRecent)
    .slice(0, 5)
    .map((c) => ({
      id: c.id,
      title: c.title,
      archived: c.archived,
      owner: snap.projects.find((p) => p.id === c.projectId)?.label ?? '',
    }));
  // beta.13.12 Recent Chats law: top-level (projectless, unarchived) chats in
  // the authoritative pinned+recent order — at most 4 visible rows; every
  // remaining chat stays reachable behind the Show more (+3) control.
  const topLevelConvs = [...snap.conversations]
    .filter((c) => isProjectlessConversation(c) && !c.archived)
    .sort(byPinnedRecent);
  // One continuous list: first 4 rows, each Show more reveals +3 until the
  // end, Show less restores the base window (beta.13.12 §05).
  const shownChats = disclosureShown(chatVisible, topLevelConvs.length);
  const visibleChats = topLevelConvs.slice(0, shownChats);
  const selectedCount = Object.values(selected).filter(
    (v) => v === true,
  ).length;

  async function openSearchResult(id: string): Promise<void> {
    // Stale results must not open the wrong session: re-resolve first.
    const epoch = snapshotEpoch.current;
    const fresh = await api()
      .listRecent()
      .catch(() => null);
    if (epoch !== snapshotEpoch.current) { setNotice(t.staleResult); return; }
    if (fresh) setSnap(fresh);
    const found = (fresh ?? snap).conversations.find((c) => c.id === id);
    if (!found) {
      setNotice(t.staleResult);
      return;
    }
    // Projectless conversations never select a project: opening one
    // clears the project context instead of adopting a sentinel.
    if (isProjectlessConversation(found)) {
      if (projectId !== null) await switchProject(null);
    } else if (found.projectId !== projectId) {
      await switchProject(found.projectId);
    }
    await openConversation(id);
  }

  function onRailKey(e: React.KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('#overlay-layer')) {
      return;
    }
    if (e.key === 'Escape' && selectMode) {
      e.stopPropagation();
      setSelectMode(false);
      setSelected({});
    }
  }

  // ── Canonical command registry (beta.12.4) ───────────────────────────
  // Both sidebar controls must recover every state that hides its lists.
  // Merely changing collapse while hidden/focused leaves the rail invisible.
  const sidebarClosed = sidebarHidden || sidebarCollapsed || focusMode;
  function revealSidebar(): void {
    setSidebarHidden(false);
    setSidebarCollapsed(false);
    setFocusMode(false);
  }
  // Menus and keyboard shortcuts both execute these entries, so a visible
  // command always does exactly what its shortcut does. Declared before the
  // settings early-return: hooks must run on every route.
  const commands: CommandRegistry = {
    'command-palette':{id:'command-palette',label:'Command palette',hint:'Ctrl+Shift+P',enabled:true,run:()=>setPaletteOpen(true)},
    'search':{id:'search',label:'Search projects and chats',hint:'Ctrl+K',enabled:true,run:()=>setSearchOpen(true)},
    'current-find':{id:'current-find',label:'Find in current chat',hint:'Ctrl+F',enabled:!!convId&&route.name==='chat'&&props.appMode!=='muxbot',run:()=>setFindOwner(convId)},
    'focus-mode':{id:'focus-mode',label:'Toggle focus mode',hint:'Ctrl+Shift+F',enabled:true,run:()=>setFocusMode(v=>!v)},
    'thinking':{id:'thinking',label:'Model and Thinking',enabled:route.name==='chat'&&props.appMode!=='muxbot',run:()=>setPickerOpen(true)},
    'project-chat':{id:'project-chat',label:'New chat in current project',enabled:!!project,run:()=>{if(project)startProjectChat(project.id);}},
    'stop':{id:'stop',label:'Stop active turn',enabled:!!runningConv&&runningConv===convId,run:stopActiveTurn},
    'mode-muxcode':{id:'mode-muxcode',label:'Switch to MuxCode',enabled:!!props.onModeChange,run:()=>props.onModeChange?.('muxcode')},
    'mode-muxbot':{id:'mode-muxbot',label:'Switch to MuxBot',enabled:!!props.onModeChange,run:()=>props.onModeChange?.('muxbot')},
    'new-chat': { id: 'new-chat', label: t.newChat, hint: 'Ctrl+N', enabled: true, run: () => { setRoute({ name: 'chat' }); startGlobalChat(); } },
    'new-project': { id: 'new-project', label: t.menuNewProject, enabled: true, run: () => { setRoute({ name: 'chat' }); void addProjectFlow(); } },
    'open-project': { id: 'open-project', label: t.menuOpenProject, enabled: true, run: () => { setRoute({ name: 'chat' }); void addProjectFlow(); } },
    'open-recent': { id: 'open-recent', label: t.menuOpenRecent, enabled: snap.projects.length > 0, run: () => { const first = snap.projects[0]; if (first) void switchProject(first.id); } },
    'close-project': { id: 'close-project', label: t.menuCloseProject, enabled: project !== null, run: () => { void switchProject(null); } },
    'exit': { id: 'exit', label: t.menuExit, enabled: true, run: () => { void api().windowChrome('quit'); } },
    'toggle-sidebar': { id: 'toggle-sidebar', label: t.menuToggleSidebar, hint: 'Ctrl+B', enabled: true, run: () => { if (sidebarClosed) revealSidebar(); else setSidebarHidden(true); } },
    'terminal': { id: 'terminal', label: t.menuTerminal, hint: 'Ctrl+`', enabled: true, run: () => setTerminalOpen((v) => !v) },
    'inspect': { id: 'inspect', label: t.menuInspect, enabled: true, run: () => { setRoute({ name: 'inspect' }); props.onModeChange?.('muxcode'); } },
    'zoom-in': { id: 'zoom-in', label: t.menuZoomIn, hint: 'Ctrl+=', enabled: true, run: () => { void api().windowChrome('zoom-in'); } },
    'zoom-out': { id: 'zoom-out', label: t.menuZoomOut, hint: 'Ctrl+-', enabled: true, run: () => { void api().windowChrome('zoom-out'); } },
    'zoom-reset': { id: 'zoom-reset', label: t.menuZoomReset, hint: 'Ctrl+0', enabled: true, run: () => { void api().windowChrome('zoom-reset'); } },
    'fullscreen': { id: 'fullscreen', label: t.menuFullScreen, hint: 'F11', enabled: true, run: () => { void api().windowChrome('toggle-fullscreen'); } },
    'plugins': { id: 'plugins', label: t.plugins, enabled: true, run: () => { setRoute({ name: 'plugins' }); props.onModeChange?.('muxcode'); } },
    'skills': { id: 'skills', label: t.skills, enabled: true, run: () => openSettings('skills', 'menu-tools') },
    'connections': { id: 'connections', label: t.connections, enabled: props.onConnections !== undefined, run: () => { props.onConnections?.(); } },
    'runtime': { id: 'runtime', label: t.runtimeDiagnostics, enabled: true, run: () => openSettings('runtime', 'menu-tools') },
    'settings': { id: 'settings', label: t.settings, enabled: true, run: () => openSettings('general', 'menu-tools') },
    'help-docs': { id: 'help-docs', label: t.helpDocs, enabled: true, run: () => setHelpView('docs') },
    'help-shortcuts': { id: 'help-shortcuts', label: t.helpShortcuts, hint: 'F1', enabled: true, run: () => setHelpView('shortcuts') },
    'help-whatsnew': { id: 'help-whatsnew', label: t.helpWhatsNew, enabled: true, run: () => setHelpView('whatsnew') },
    'help-bug': { id: 'help-bug', label: t.helpReportBug, enabled: true, run: () => setHelpView('bug') },
    'help-about': { id: 'help-about', label: t.helpAbout, enabled: true, run: () => setHelpView('about') },
  };
  const commandsRef = useRef(commands);
  commandsRef.current = commands;
  // Menu keyboard shortcuts dispatch through the same registry entries as
  // the visible menu items — one command implementation per command.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return;
      const target = e.target as HTMLElement | null;
      const inField =
        target !== null &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if(document.querySelector('[role=dialog][aria-modal=true]'))return;
      const id=shortcutCommand(e);
      if (id === undefined) return;
      // Never steal text-field keys except the panel toggles and New Chat
      // (Ctrl+N is not a text-editing chord).
      if (inField && !['terminal','toggle-sidebar','new-chat','command-palette','search'].includes(id)) return;
      e.preventDefault();
      const cmd = (commandsRef.current as Record<string, { enabled: boolean; run(): void } | undefined>)[id];
      if (cmd?.enabled) cmd.run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const menuBar = (
    <>
    <AppMenuBar
      update={appUpdate}
      t={t}
      registry={commands}
      recents={snap.projects.map((p) => ({ id: p.id, label: p.label }))}
      onOpenRecent={(id) => {
        setRoute({ name: 'chat' });
        void switchProject(id);
      }}
    /><ManualUpdateControl t={t}/></>
  );
  const productivitySurface=<>{paletteOpen&&<CommandPalette commands={Object.values(commands)} onClose={()=>setPaletteOpen(false)}/>} {findOwner&&findOwner===convId&&route.name==='chat'&&props.appMode!=='muxbot'&&<CurrentChatFind owner={findOwner} messages={turns.map(x=>({id:x.id,text:[x.text,...(x.work??[]).map(w=>[w.title,w.command,w.output,w.stdout,w.stderr].filter(Boolean).join('\n'))].join('\n')}))} onClose={()=>{setFindOwner(null);document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus();}}/>}</>;

  // Shared overlay surfaces (beta.13.12 §14): one implementation rendered
  // identically in the MuxCode workbench, the MuxBot scene, and the
  // Settings surface — Help, Account menu, Profile editor, close confirm.
  const helpSurface = helpView !== null && (
    <HelpSurface
      t={t}
      view={helpView}
      appVersion={props.appVersion}
      supportContact={props.runtime?.supportContact}
      update={appUpdate.state}
      diagnostics={[
        `MuxCode ${props.appVersion ?? 'dev'}`,
        `Platform: Windows`,
        `Host: ${props.runtime?.hostState ?? 'unknown'}`,
        `Auth: ${props.auth?.state ?? 'unknown'}`,
        `Providers: ${providerRows.map((r) => `${r.descriptor.id}=${r.connection.state}`).join(', ') || 'none'}`,
        `MU-1: ${localAvailability(local.snapshot, muxCopy) ?? 'ready'}`,
        `Route: ${route.name}`,
        `Mode: ${props.appMode ?? 'muxcode'}`,
        `Time: ${new Date().toISOString()}`,
      ].join('\n')}
      onClose={() => setHelpView(null)}
    />
  );
  const accountMenuNode = profileOpen && (
    <AccountMenu
      providerNeutral
      quota={<ProfileAllowances api={api} connection={(()=>{const pid=allowanceProviderId();return pid===null?undefined:providerRows.find(r=>r.descriptor.id===pid)?.connection;})()} modelId={(()=>{const pid=allowanceProviderId();if(pid===null)return undefined;const bp=binding?.provider;if(bp?.providerId===pid)return bp.modelId;const cm=(conv?.provider as {modelId?:unknown}|undefined)?.modelId;if(typeof cm==='string'&&cm!=='')return cm;if(activeDraft?.providerId===pid)return activeDraft.modelId;return undefined;})()} t={t} rtl={props.dir==='rtl'}/>}
      t={t}
      profile={profile}
      assetUrl={assetUrl}
      connected={profileConnected}
      current={{
        label: t.usageCurrent,
        trailing: t.quotaUnknown,
        value: null,
      }}
      weekly={{
        label: t.usageWeekly,
        trailing: t.quotaUnknown,
        value: null,
      }}
      anchorEl={profileAnchorRef.current}
      triggerKey="profile-trigger"
      onOpenUsage={() => openSettings('usage', 'profile-trigger')}
      onOpenSettings={() => openSettings('general', 'profile-trigger')}
      onOpenAccount={() => {
        setProfileOpen(false);
        setProfileEditor({ origin: 'profile-trigger' });
      }}
      onSignOut={() => {
        setProfileOpen(false);
        void props.onSignOut();
      }}
      onSignIn={() => {
        setProfileOpen(false);
        props.onBounceToSignin('AUTH_SIGNIN_REQUIRED');
      }}
      onClose={() => setProfileOpen(false)}
    />
  );
  const profileEditorNode = profileEditor !== null && (
    <ProfileEditor
      t={t}
      triggerKey={profileEditor.origin}
      initial={profile}
      assetUrl={assetUrl}
      bannerUrl={bannerUrl}
      onPickFile={async () => {
        const r = await api().pickAvatarFile();
        return 'cancelled' in r ? null : r;
      }}
      onStagedSource={async (stagedId) =>
        api().stagedMediaSource({ stagedId })
      }
      onPublish={async (req) => api().publishCroppedMedia(req)}
      onCancelStaged={(stagedId) => {
        void api()
          .cancelAvatarStaging({ stagedId })
          .catch(() => undefined);
      }}
      onSave={async (patch) => {
        const saved = await api().setProfile(patch);
        setProfile(saved);
      }}
      onCancel={() => setProfileEditor(null)}
    />
  );
  // HD-01/03: the rail-collapse toggle renders inside .conv-head on chat
  // routes; on other routes it keeps its own .conv-top band.
  const sidebarToggleNode = (
    <span
      data-trigger-key="sidebar-collapse-trigger"
      style={{ display: 'inline-flex' }}
    >
      <IconButton
        icon={sidebarClosed ? 'sidebar-expand' : 'sidebar-collapse'}
        iconSize={22}
        iconStrokeWidth={1.25}
        label={sidebarClosed ? t.expandSidebar : t.collapseSidebar}
        aria-pressed={sidebarClosed}
        onClick={() => { if (sidebarClosed) revealSidebar(); else setSidebarCollapsed(true); }}
      />
    </span>
  );

  if (route.name === 'settings') {
    const settingsCrumb = project !== null ? project.label : null;
    return (
      <div className="shell" dir={props.dir}>
        <TitleBand crumb={settingsCrumb} menus={menuBar} />
        <div className="shell-body">
          <SettingsView
            api={api}
            t={t}
            prefs={props.prefs}
            onPrefs={props.savePrefs}
            section={route.section}
            onSection={(s) =>
              setRoute({
                name: 'settings',
                section: s,
                returnKey: route.returnKey,
              })
            }
            onClose={closeSettings}
            runtime={props.runtime}
            auth={props.auth}
            sessionId={conv?.provider ? null : (binding?.sessionId ?? null)}
            providerId={
              isLocal ? 'muxboost-local' : binding?.provider?.providerId ??
              (conv?.provider
                ? typeof conv.provider.providerId === 'string'
                  ? conv.provider.providerId
                  : 'unknown'
                : 'muse')
            }
            connections={providerRows}
            projects={snap.projects}
            onProjectAction={() => {
              closeSettings();
              void addProjectFlow();
            }}
            onSignOut={() => {
              closeSettings();
              void props.onSignOut();
            }}
            onSignIn={() => {
              closeSettings();
              props.onBounceToSignin('AUTH_SIGNIN_REQUIRED');
            }}
            appVersion={props.appVersion}
            hostMeta={
              binding?.distro && binding.runtimePath
                ? { distro: binding.distro, runtimePath: binding.runtimePath }
                : null
            }
            onEnterFocus={() => {
              closeSettings();
              setFocusMode(true);
            }}
            onEditProfile={() => {
              closeSettings();
              setProfileEditor({ origin: 'settings-account' });
            }}
            native={nativeState ?? undefined}
          />
        </div>
        {helpSurface}{productivitySurface}
        {closeModal}
      </div>
    );
  }

  // beta.13.12 §11-§16: MuxBot is an isolated application mode rendered by
  // the SAME mounted Shell — every hook above stays live, so route,
  // conversation, drafts, provider/model, focus and rail state are preserved
  // verbatim on the round-trip. This branch is presentational only: it wires
  // no send/session/tool paths, and the switch itself never initiates
  // inference, session creation, or approvals.
  if (props.appMode === 'muxbot') {
    return (
      <MuxBotScene
        t={t}
        dir={props.dir}
        menus={menuBar}
        profile={profile}
        assetUrl={assetUrl}
        profileAnchorRef={profileAnchorRef}
        profileOpen={profileOpen}
        onProfileToggle={() => setProfileOpen((v) => !v)}
        accountMenu={accountMenuNode}
        profileEditor={profileEditorNode}
        helpSurface={<>{helpSurface}{productivitySurface}</>}
        closeModal={closeModal}
        codeRunning={runningConv !== null}
        approvalPending={Object.keys(approvals).length > 0}
        onModeChange={props.onModeChange}
        sidebarCollapsed={sidebarCollapsed}
        sidebarHidden={sidebarHidden}
        personal={personal}
        onOpenGeneralSettings={() => openSettings('general', 'pm-connect-trigger')}
        onOpenPlugins={() => {
          // Account connect/reconnect lives on the MuxCode Plugins page —
          // switch modes and route there in one step.
          setRoute({ name: 'plugins' });
          props.onModeChange?.('muxcode');
        }}
      />
    );
  }

  const terminalSurface=liveCodingEnabled&&convId?<button className="terminal-view-toggle" type="button" aria-pressed={terminalStyle} onClick={()=>{if(timelineRef.current)liveViewScroll.current[(convId??'draft')+':'+terminalStyle]=timelineRef.current.scrollTop;setTerminalChat(v=>!v);}}>{terminalStyle?t.showChat:t.showTerminal}</button>:null;
  const titleCrumb =
    project !== null
      ? conv !== null
        ? `${project?.label??'Local'} — ${conv.title}`
        : project.label
      : null;
  return (
    <div className={focusMode ? 'shell focus' : 'shell'} dir={props.dir}>
      <TitleBand crumb={titleCrumb} menus={menuBar} />
      {closeModal}
      {draftPreview&&<AttachmentPreview file={draftPreview} triggerKey={'draft-preview-'+Math.max(0,draftChat?.files.findIndex(f=>f.descriptor?.id===draftPreview.id)??0)} rtl={props.dir==='rtl'} onClose={()=>setDraftPreview(null)}/>}
      <div className="shell-body">
        <nav
          className={sidebarHidden ? 'rail scroll-quiet rail-hidden' : sidebarCollapsed ? 'rail scroll-quiet rail-collapsed' : 'rail scroll-quiet'}
          aria-label={t.conversations}
          aria-hidden={sidebarHidden}
          onKeyDown={onRailKey}
        >
          <div className="brand">
            <ModeSelector mode="muxcode" onChange={props.onModeChange} />
            <span style={{ flex: 1 }} />
            <span
              data-trigger-key="archive-trigger"
              style={{ display: 'inline-flex' }}
            >
              <button
                className={archiveView ? 'archive-btn active' : 'archive-btn'}
                aria-label={
                  archiveCount > 0
                    ? `${t.archive} (${archiveCount})`
                    : t.archive
                }
                aria-expanded={archiveView}
                title={t.archive}
                onClick={() => setArchiveView((v) => !v)}
              >
                <Icon name="archive" />
                {archiveCount > 0 ? (
                  <span className="archive-badge" aria-hidden="true">
                    {archiveCount}
                  </span>
                ) : null}
              </button>
            </span>
            <span
              data-trigger-key="search-trigger"
              style={{ display: 'inline-flex' }}
            >
              <IconButton
                icon="search"
                label={t.searchProjects}
                aria-expanded={searchOpen}
                aria-haspopup="dialog"
                onClick={() => setSearchOpen(true)}
              />
            </span>
          </div>
          {/* Fixed primary navigation (beta.12.4): these four rows always
            * lead the rail in this exact order; dynamic project and chat
            * lists render below them. */}
          <div className="rail-nav" role="navigation" aria-label={t.mainNav}>
            <button
              className={
                route.name === 'chat' && draftView && draftChat.projectId === null ? 'rail-nav-item active' : 'rail-nav-item'
              }
              data-nav="new-chat"
              aria-current={route.name === 'chat' && draftView && draftChat.projectId === null ? 'page' : undefined}
              title={sidebarCollapsed ? t.newChat : undefined}
              onClick={() => {
                setRoute({ name: 'chat' });
                startGlobalChat();
              }}
            >
              <Icon name="message-square-plus" />
              <span className="nav-label">{t.newChat}</span>
            </button>
            <button
              className={
                route.name === 'projects' ? 'rail-nav-item active' : 'rail-nav-item'
              }
              data-nav="projects"
              aria-current={route.name === 'projects' ? 'page' : undefined}
              title={sidebarCollapsed ? t.projects : undefined}
              onClick={() => setRoute({ name: 'projects' })}
            >
              <Icon name="folder" />
              <span className="nav-label">{t.projects}</span>
            </button>
            <button
              className={
                route.name === 'plugins' ? 'rail-nav-item active' : 'rail-nav-item'
              }
              data-nav="plugins"
              aria-current={route.name === 'plugins' ? 'page' : undefined}
              title={sidebarCollapsed ? t.plugins : undefined}
              onClick={() => setRoute({ name: 'plugins' })}
            >
              <Icon name="cable" />
              <span className="nav-label">{t.plugins}</span>
            </button>
            <button
              className={
                route.name === 'inspect' ? 'rail-nav-item active' : 'rail-nav-item'
              }
              data-nav="inspect"
              aria-current={route.name === 'inspect' ? 'page' : undefined}
              title={sidebarCollapsed ? t.navInspect : undefined}
              onClick={() => setRoute({ name: 'inspect' })}
            >
              <Icon name="search-check" />
              <span className="nav-label">{t.navInspect}</span>
            </button>
            {/* MuxBot product entry (UI-correction): exactly ONE sidebar
              * entry opens the MuxBot app mode — Personal + Studio live
              * inside it behind the mode switch. Never a per-bot row, never
              * a separate Personal top-level page. */}
            <button
              className="rail-nav-item"
              data-nav="muxbot"
              title={sidebarCollapsed ? t.appMuxBot : undefined}
              onClick={() => props.onModeChange?.('muxbot')}
            >
              <Icon name="bot" />
              <span className="nav-label">{t.appMuxBot}</span>
            </button>
          </div>
          <div className="rail-middle scroll-quiet">
          {otherRunning && (
            <p className="muted small" role="status">
              ● {t.streaming}…
            </p>
          )}
          {recoveryCount > 0 && (
            <span
              data-trigger-key="recovery-trigger"
              style={{ display: 'inline-flex' }}
            >
              <button
                className="recovery-dot"
                aria-label={`${t.recovery} · ${recoveryCount}`}
                title={t.recovery}
                onClick={() => setRecoveryOpen(true)}
              >
                {t.recovery} · {recoveryCount}
              </button>
            </span>
          )}

          <div className="sidebar-actions rail-chats-head">
            <div className="section-head">
              <span style={{ display: 'inline-flex' }}>
                <IconButton
                  icon="message-square-plus"
                  label={t.newChat}
                  onClick={() => {
                    startGlobalChat();
                  }}
                />
              </span>
              <span className="section-title">{t.recentChats}</span>
              <span
                ref={(el) => {
                  chatsMenuAnchor.current = el?.querySelector('button') ?? null;
                }}
                style={{ display: 'inline-flex' }}
              >
                <MenuTrigger
                  triggerKey="chats-menu"
                  expanded={chatsMenuOpen}
                  onToggle={() => setChatsMenuOpen((v) => !v)}
                  icon="kebab"
                  label={t.chatActions}
                />
              </span>
            </div>
          </div>
          {chatsMenuOpen && (
            <Menu
              id="header-menu"
              triggerKey="chats-menu"
              anchorEl={chatsMenuAnchor.current}
              label={t.chatActions}
              onClose={() => setChatsMenuOpen(false)}
              items={[
                {
                  key: 'select',
                  label: t.selectChats,
                  icon: 'check',
                  onSelect: () => {
                    setChatsMenuOpen(false);
                    setSelected({});
                    setSelectMode(true);
                  },
                },
              ]}
            />
          )}
          {topLevelConvs.length > 0 && (
            <section className="rail-chats" aria-label="Chats">
              <ul className="conv-list" id="recent-chat-list">
                {visibleChats.map((c) => (
                  <ConvRow
                    key={c.id}
                    t={t}
                    conv={c}
                    active={c.id === convId}
                    running={c.id === runningConv}
                    selectMode={selectMode}
                    checked={selected[c.id] === true}
                    rowAnchors={rowAnchors}
                    rowMenuOpen={rowMenu?.id === c.id}
                    onToggleCheck={() => setSelected((prev) => ({ ...prev, [c.id]: !prev[c.id] }))}
                    onOpen={() => { setProjectId(null); void openConversation(c.id); }}
                    onToggleMenu={() => setRowMenu((cur) => cur?.id === c.id ? null : { id: c.id, anchor: null })}
                    onCloseMenu={() => setRowMenu(null)}
                    onRename={() => { setRowMenu(null); setRenameDlg({ kind: 'conv', id: c.id, text: c.title, origin: 'convmenu-' + c.id }); }}
                    onToggleFlag={(flag) => { setRowMenu(null); void toggleConvFlag(c.id, flag); }}
                    onExport={(format) => { setRowMenu(null); void openConversation(c.id).then(() => exportConversation(format)); }}
                    onDelete={() => { setRowMenu(null); setDeleteDlg({ id: c.id, origin: 'convmenu-' + c.id }); }}
                  />
                ))}
              </ul>
              <ChatDisclosure total={topLevelConvs.length} visible={chatVisible}
                controls="recent-chat-list" moreLabel={t.showMore} lessLabel={t.showLess}
                onChange={setChatVisible} />
            </section>
          )}
          <div className="rail-projects">
          <div className="sidebar-actions">
            <div className="section-head">
              <span className="section-title">{t.projects}</span>
              <span
                ref={(el) => {
                  projectsMenuAnchor.current = el?.querySelector('button') ?? null;
                }}
                style={{ display: 'inline-flex' }}
              >
                <MenuTrigger
                  triggerKey="projects-menu"
                  expanded={projectsMenuOpen}
                  onToggle={() => setProjectsMenuOpen((v) => !v)}
                  icon="kebab"
                  label={t.projectActions}
                />
              </span>
            </div>
          </div>
          {projectsMenuOpen && (
            <Menu
              id="header-menu"
              triggerKey="projects-menu"
              anchorEl={projectsMenuAnchor.current}
              label={t.projectActions}
              onClose={() => setProjectsMenuOpen(false)}
              items={[
                {
                  key: 'select',
                  label: t.selectProjects,
                  icon: 'check',
                  onSelect: () => {
                    setProjectsMenuOpen(false);
                    setSelected({});
                    setSelectMode(true);
                  },
                },
                {
                  key: 'add',
                  label: t.addProject,
                  icon: 'plus',
                  onSelect: () => {
                    setProjectsMenuOpen(false);
                    void addProjectFlow();
                  },
                },
              ]}
            />
          )}
          {selectMode && (
            <div className="bulk-bar" role="toolbar" aria-label={t.selectItems}>
              <span className="muted small">
                {selectedCount} {t.selectedItems}
              </span>
              <span style={{ flex: 1 }} />
              <Button
                small
                disabled={selectedCount === 0}
                onClick={() => {
                  void bulkArchiveSelected();
                }}
              >
                {t.bulkArchive}
              </Button>
              <Button
                small
                variant="ghost"
                onClick={() => {
                  setSelectMode(false);
                  setSelected({});
                }}
              >
                {t.cancel}
              </Button>
            </div>
          )}
          {
            <div className="proj-groups">
              {activeProjects.length === 0 && (
                <div className="empty-projects">
                  <p className="muted small">{t.noProject}</p>
                  <Button
                    small
                    onClick={() => {
                      void addProjectFlow();
                    }}
                  >
                    {t.addProject}
                  </Button>
                </div>
              )}
              {activeProjects.map((p) => {
                // beta.13.6: the active project row derives from the surface
                // actually on screen — a visible draft activates only its own
                // project (projectless draft: none), otherwise the selection.
                const isOpen = route.name === 'chat' && draftView ? p.id === draftChat.projectId : p.id === projectId;
                const isExp = expanded[p.id] === true;
                const convs = visibleConversations(snap, p.id);
                const pVis = disclosureShown(
                  projectChatVisible[p.id] ?? DISCLOSURE_BASE,
                  convs.length,
                );
                const shown = convs.slice(0, pVis);
                return (
                  <section key={p.id} className="proj-group" data-project-id={p.id} aria-label={p.label}>
                    <div className={isOpen ? 'proj-row active' : 'proj-row'}>
                      <IconButton
                        icon={isExp ? 'chevron-down' : 'chevron-back'}
                        flipRtl
                        label={`${isExp ? t.showLess : t.showMore}: ${p.label}`}
                        aria-expanded={isExp}
                        aria-controls={`project-chats-${p.id}`}
                        onClick={() =>
                          setExpanded((prev) => ({ ...prev, [p.id]: !isExp }))
                        }
                      />
                      <button
                        className="proj-name"
                        data-row-id={`project-${p.id}`}
                        title={p.windowsPath}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          projAnchors.current[p.id]?.focus();
                          setProjMenu({ id: p.id, anchor: null });
                        }}
                        onClick={() => {
                          void switchProject(p.id);
                          setExpanded((prev) => ({ ...prev, [p.id]: true }));
                        }}
                      >
                        <ProjectGlyph
                          iconId={p.iconId}
                          colorToken={p.colorToken}
                        />
                        <RevealLabel
                          text={`${p.pinned ? '★ ' : ''}${p.label}`}
                        />
                      </button>
                      <IconButton icon="plus" label={`${t.newChat}: ${p.label}`}
                        onClick={() => startProjectChat(p.id)} />
                      <span
                        ref={(el) => {
                          projAnchors.current[p.id] =
                            el?.querySelector('button') ?? null;
                        }}
                      >
                        <MenuTrigger
                          triggerKey={`projmenu-${p.id}`}
                          expanded={projMenu?.id === p.id}
                          onToggle={() =>
                            setProjMenu((cur) =>
                              cur?.id === p.id
                                ? null
                                : { id: p.id, anchor: null },
                            )
                          }
                          icon="kebab"
                          label={`${t.projectActions}: ${p.label}`}
                        />
                      </span>
                    </div>
                    {projMenu?.id === p.id && (
                      <ProjectMenu
                        t={t}
                        project={p}
                        anchorEl={projAnchors.current[p.id] ?? null}
                        onClose={() => setProjMenu(null)}
                        onNewChat={() => {
                          setProjMenu(null);
                          startProjectChat(p.id);
                        }}
                        onRename={() => {
                          setProjMenu(null);
                          setRenameDlg({
                            kind: 'project',
                            id: p.id,
                            text: p.label,
                            origin: `projmenu-${p.id}`,
                          });
                        }}
                        onIdentity={() => {
                          setProjMenu(null);
                          setIdentityDlg({
                            id: p.id,
                            label: p.label,
                            iconId: p.iconId,
                            colorToken: p.colorToken,
                            origin: `projmenu-${p.id}`,
                          });
                        }}
                        onTogglePin={() => {
                          setProjMenu(null);
                          void toggleProjectFlag(p.id, 'pinned');
                        }}
                        onArchive={() => {
                          setProjMenu(null);
                          void archiveProjectFlow(p.id);
                        }}
                        onRemove={() => {
                          setProjMenu(null);
                          setRemoveDlg({
                            id: p.id,
                            origin: `projmenu-${p.id}`,
                          });
                        }}
                      />
                    )}
                    {isExp && (
                      <>
                        <ul className="conv-list" id={`project-chats-${p.id}`}>
                          {shown.map((c) => (
                            <ConvRow
                              key={c.id}
                              t={t}
                              conv={c}
                              active={c.id === convId}
                              running={c.id === runningConv}
                              selectMode={selectMode}
                              checked={selected[c.id] === true}
                              rowAnchors={rowAnchors}
                              rowMenuOpen={rowMenu?.id === c.id}
                              onToggleCheck={() =>
                                setSelected((prev) => ({
                                  ...prev,
                                  [c.id]: !(prev[c.id] === true),
                                }))
                              }
                              onOpen={() => {
                                void openConversation(c.id);
                              }}
                              onToggleMenu={() =>
                                setRowMenu((cur) =>
                                  cur?.id === c.id
                                    ? null
                                    : { id: c.id, anchor: null },
                                )
                              }
                              onCloseMenu={() => setRowMenu(null)}
                              onRename={() => {
                                setRowMenu(null);
                                setRenameDlg({
                                  kind: 'conv',
                                  id: c.id,
                                  text: c.title,
                                  origin: `convmenu-${c.id}`,
                                });
                              }}
                              onToggleFlag={(flag) => {
                                setRowMenu(null);
                                void toggleConvFlag(c.id, flag);
                              }}
                              onExport={(format) => {
                                setRowMenu(null);
                                void openConversation(c.id).then(() =>
                                  exportConversation(format),
                                );
                              }}
                              onDelete={() => {
                                setRowMenu(null);
                                setDeleteDlg({
                                  id: c.id,
                                  origin: `convmenu-${c.id}`,
                                });
                              }}
                            />
                          ))}
                        </ul>
                        {convs.length === 0 && (
                          <p className="muted small">{t.emptyConversations}</p>
                        )}
                        <ChatDisclosure total={convs.length} visible={pVis}
                          controls={`project-chats-${p.id}`} moreLabel={t.showMore} lessLabel={t.showLess}
                          onChange={visible => setProjectChatVisible(prev => ({ ...prev, [p.id]: visible }))} />
                      </>
                    )}
                  </section>
                );
              })}
              {archiveView && (
                <div className="archive-view">
                  {archivedProjects.map((p) => (
                    <div key={p.id} className="proj-row">
                      <ProjectGlyph
                        iconId={p.iconId}
                        colorToken={p.colorToken}
                      />
                      <span className="proj-label">{p.label}</span>
                      <span style={{ flex: 1 }} />
                      <Button
                        small
                        variant="ghost"
                        onClick={() => {
                          void unarchiveProjectFlow(p.id);
                        }}
                      >
                        {t.unarchive}
                      </Button>
                    </div>
                  ))}
                  {archivedConvs.map((c) => {
                    const owner = snap.projects.find(
                      (p) => p.id === c.projectId,
                    );
                    return (
                      <div key={c.id} className="proj-row">
                        <span className="proj-label">
                          {owner ? `${owner.label} — ` : ''}
                          {c.title}
                        </span>
                        <span style={{ flex: 1 }} />
                        <Button
                          small
                          variant="ghost"
                          onClick={() => {
                            void toggleConvFlag(c.id, 'archived');
                          }}
                        >
                          {t.unarchive}
                        </Button>
                      </div>
                    );
                  })}
                  {archivedProjects.length === 0 &&
                    archivedConvs.length === 0 && (
                      <p className="muted small">{t.noResults}</p>
                    )}
                </div>
              )}
            </div>
          }
          </div>
          </div>
          {searchOpen && (
            <SearchDialog
              t={t}
              query={search}
              onQuery={q=>{setSearch(q);setSavedSearch(null);setSearchError('');}}
              savedTextBusy={searchBusy}
              savedTextError={searchError}
              onSearchSavedText={()=>{const q=search.trim().toLowerCase();if(!q||searchBusy)return;setSearchBusy(true);setSearchError('');void api().searchConversationMetadata(q).then(rows=>setSavedSearch({query:q,ids:rows.map(c=>c.id)})).catch(e=>setSearchError(savedSearchError(e))).finally(()=>setSearchBusy(false));}}
              projectHits={searchProjHits}
              convHits={searchConvRows}
              recentProjects={recentProjects}
              recentConvs={recentConvRows}
              onOpenProject={(id) => {
                setSearchOpen(false);
                setSearch('');
                void switchProject(id);
              }}
              onOpenConv={(id) => {
                setSearchOpen(false);
                setSearch('');
                void openSearchResult(id);
              }}
              onNewChat={() => {
                setSearchOpen(false);
                setSearch('');
                startGlobalChat();
              }}
              onAddProject={() => {
                setSearchOpen(false);
                setSearch('');
                void addProjectFlow();
              }}
              onClose={() => {
                setSearchOpen(false);
                setSearch('');
              }}
              triggerKey="search-trigger"
            />
          )}
          {helpSurface}{productivitySurface}
          {notice && (
            <p role="status" className="small">
              {notice}
            </p>
          )}
          {undo && (
            <UndoToast
              message={undo.message}
              undoLabel={t.undo}
              onUndo={() => {
                const run = undo.run;
                setUndo(null);
                run();
              }}
            />
          )}
          {addDialog && (
            <AddProjectDialog
              folderPath={addDialog.path}
              defaultLabel={addDialog.defaultLabel}
              t={t}
              triggerKey="add-project-trigger"
              onSave={(spec) => {
                void createProject(spec);
              }}
              onCancel={() => {folderNavigation.cancel();setAddDialog(null);}}
            />
          )}
          {renameDlg && (
            <RenameDialog
              title={t.rename}
              label={renameDlg.kind === 'project' ? t.displayName : t.rename}
              initial={renameDlg.text}
              saveLabel={t.save}
              cancelLabel={t.cancel}
              triggerKey={renameDlg.origin}
              error={renameDlg.error}
              busy={renameDlg.busy}
              onSave={(text) => {
                void saveRename(text);
              }}
              onCancel={() => setRenameDlg(null)}
            />
          )}
          {retryConfirm&&retryConfirm.conversationId===convId&&retryConfirm.ownerKey===commandKey&&(
            <ConfirmDialog title="Retry this response?" body="This sends the original request again in the same conversation. The previous run may have changed files; tools may run again and current approval settings still apply. MuxCode will keep the earlier response." confirmLabel="Send again" cancelLabel={t.cancel} triggerKey="composer-input" confirmDisabled={running||modelSelectionLock.current||!!(convId&&chipIds(convId).length)} onCancel={()=>setRetryConfirm(null)} onConfirm={()=>{const confirmed=retryConfirm;setRetryConfirm(null);void regenerateResponse(confirmed.messageId,confirmed.ownerKey);}} />
          )}
          {removeDlg &&
            (() => {
              const target = snap.projects.find((p) => p.id === removeDlg.id);
              const blocked = projectHasRunning(removeDlg.id);
              return (
                <ConfirmDialog
                  title={t.removeFromApp}
                  body={t.removeProjectBody}
                  confirmLabel={t.removeFromApp}
                  cancelLabel={t.cancel}
                  danger
                  confirmDisabled={blocked}
                  triggerKey={removeDlg.origin}
                  onConfirm={() => {
                    void removeProjectFlow(removeDlg.id);
                  }}
                  onCancel={() => setRemoveDlg(null)}
                >
                  {target && (
                    <p className="muted">
                      {target.label} ·{' '}
                      <span className="mono">{target.windowsPath}</span>
                    </p>
                  )}
                  {blocked && (
                    <>
                      <p role="alert" className="muted">
                        {t.activeRunBlocks}
                      </p>
                      <div className="row">
                        <Button small onClick={stopActiveTurn}>
                          {t.stop}
                        </Button>
                      </div>
                    </>
                  )}
                </ConfirmDialog>
              );
            })()}
          {deleteDlg &&
            (() => {
              const target = snap.conversations.find(
                (c) => c.id === deleteDlg.id,
              );
              const blocked = deleteDlg.id === runningConv;
              return (
                <ConfirmDialog
                  title={t.deleteLocalTitle}
                  body={t.deleteLocalBody}
                  confirmLabel={t.deleteLocalAction}
                  cancelLabel={t.cancel}
                  danger
                  confirmDisabled={blocked}
                  triggerKey={deleteDlg.origin}
                  onConfirm={() => {
                    void deleteConvFlow(deleteDlg.id);
                  }}
                  onCancel={() => setDeleteDlg(null)}
                >
                  {target && <p className="muted">{target.title}</p>}
                  {blocked && (
                    <>
                      <p role="alert" className="muted">
                        {t.activeRunBlocks}
                      </p>
                      <div className="row">
                        <Button small onClick={stopActiveTurn}>
                          {t.stop}
                        </Button>
                      </div>
                    </>
                  )}
                </ConfirmDialog>
              );
            })()}
          {identityDlg && (
            <Dialog
              title={props.dir === 'rtl' ? 'تعديل المشروع' : 'Edit project'}
              triggerKey={identityDlg.origin}
              onCancel={() => setIdentityDlg(null)}
            >
              <label className="field-label">
                {t.displayName}
                <input
                  value={identityDlg.label}
                  maxLength={256}
                  onChange={(e) => {
                    const label = e.currentTarget.value;
                    setIdentityDlg((prev) => prev && { ...prev, label });
                  }}
                />
              </label>
              <p className="muted project-folder-path">
                {t.folderLabel}: <span className="mono">
                  {snap.projects.find((p) => p.id === identityDlg.id)?.windowsPath}
                </span>
              </p>
              <IdentityPicker
                iconId={identityDlg.iconId}
                colorToken={identityDlg.colorToken}
                previewLabel={identityDlg.label}
                t={t}
                onIcon={(iconId) =>
                  setIdentityDlg((prev) => prev && { ...prev, iconId })
                }
                onColor={(colorToken) =>
                  setIdentityDlg((prev) => prev && { ...prev, colorToken })
                }
              />
              <div className="dialog-actions">
                <Button variant="ghost" onClick={() => setIdentityDlg(null)}>
                  {t.cancel}
                </Button>
                <Button
                  variant="primary"
                  disabled={identityDlg.label.trim() === ''}
                  onClick={() => {
                    void saveIdentity();
                  }}
                >
                  {t.save}
                </Button>
              </div>
            </Dialog>
          )}
          {/* Account identity occupies the single fixed footer row. */}
          <div className="rail-footer">
          <span data-trigger-key="profile-trigger" className="profile-trigger">
            <button
              ref={profileAnchorRef}
              className="profile-footer"
              onClick={() => setProfileOpen((v) => !v)}
              aria-label={sidebarCollapsed ? `${profile.displayName ?? t.accountFallback} — ${t.profile}` : undefined}
              aria-expanded={profileOpen}
              aria-haspopup="menu"
            >
              <ProfileFrame
                frame={profile.frameStyle}
                accent={profile.accentId}
                size={24}
              >
                <AvatarView
                  avatar={profile.avatar}
                  displayName={profile.displayName}
                  assetUrl={assetUrl}
                  size={24}
                />
              </ProfileFrame>
              <span className="profile-id">
                <strong>{profile.displayName ?? t.accountFallback}</strong>
              </span>
              <span className="profile-more"><Icon name="kebab" /></span>
            </button>
          </span>
          </div>
          {accountMenuNode}
          {profileEditorNode}
          {recoveryOpen && (
            <Drawer
              title={t.recovery}
              triggerKey="recovery-trigger"
              onClose={() => setRecoveryOpen(false)}
            >
              <RecoveryPanel
                api={api}
                t={t}
                runtime={props.runtime}
                auth={props.auth}
                sessionFailures={Object.fromEntries(
                  Object.entries(failures).map(([id, f]) => [
                    id,
                    { code: f.code, message: f.message },
                  ]),
                )}
                onOpenSettings={(s) => {
                  setRecoveryOpen(false);
                  openSettings(s, 'recovery-trigger');
                }}
              />
            </Drawer>
          )}
        </nav>

        <section
          role="main"
          ref={convRoot}
          className={`center route-${route.name}`}
          data-overflow={visibleOverflow === null ? undefined : `${visibleOverflow.key}:${visibleOverflow.xOverflow}`}
        >
          {conversationHydration && (
            <div className="offline-bar small">
              {conversationHydration.phase === 'pending' ? (
                <>
                  <p role="status" aria-live="polite" aria-busy="true" data-state="conversation-opening">
                    Opening conversation. If a native permission request is open, it still needs your decision.
                  </p>
                  <button data-action="cancel-conversation-open" onClick={cancelConversationHydration}>Stop waiting</button>
                </>
              ) : (
                <>
                  <p role="alert" data-state="conversation-open-error">{conversationHydration.message}</p>
                  <button data-action="retry-conversation-open" onClick={() => { void openConversation(conversationHydration.id); }}>Retry opening conversation</button>
                  <button onClick={cancelConversationHydration}>Dismiss</button>
                </>
              )}
            </div>
          )}
          {/* beta.13.12 §07: the rail-collapse toggle moved from the sidebar
            * brand to the main-content header — one expand control that stays
            * reachable in every route and in collapsed mode. Exact pinned
            * Tabler Outline pair at the requested 1.25 stroke. HD-01/03: on
            * chat routes the toggle lives INSIDE .conv-head so the redundant
            * toggle-only row disappears. */}
          {route.name === 'chat' &&
          (conv !== null || draftChat !== null) ? null : (
            <div className="conv-top">{sidebarToggleNode}</div>
          )}
          {route.name === 'projects' && <div className="empty-home">
            <h2>{project?.label ?? t.projects}</h2>
            {project && <p className="muted">{project.windowsPath}</p>}
            <div className="row">
              <Button onClick={() => void addProjectFlow()}>{t.addProject}</Button>
              {project && <Button onClick={() => startProjectChat(project.id)}>{t.newChat}</Button>}
            </div>
          </div>}
          {route.name === 'plugins' && <PluginsGallery api={api} t={t} />}
          {route.name === 'inspect' && (
            <InspectWorkspace
              t={t}
              api={local.api ?? null}
              projects={snap.projects.map((p) => ({ id: p.id, label: p.label, path: p.windowsPath }))}
              providers={[
                {
                  id: 'muxboost-local' as const,
                  label: 'MU-1',
                  shortLabel: 'MU-1',
                  connected: localAvailability(local.snapshot, muxCopy) === null,
                  reason: localAvailability(local.snapshot, muxCopy),
                  models: [{ modelId: 'high', displayName: 'MU-1 High', isDefault: true }],
                },
                ...providerRows.map((r) => ({
                  id: r.descriptor.id,
                  label: providerDisplayName(r.descriptor.id),
                  shortLabel: r.descriptor.id === 'codex' ? 'OpenAI' : r.descriptor.id === 'muse' ? 'Meta' : r.descriptor.id === 'copilot' ? 'GitHub' : r.descriptor.id === 'kimi' ? 'Kimi' : 'xAI',
                  connected: r.connection.state === 'connected',
                  reason: null as string | null,
                  models: providerCatalogs[r.descriptor.id]?.models ?? [],
                })),
              ]}
              conversations={snap.conversations
                .filter((c) => !c.archived)
                .slice(0, 200)
                .map((c) => {
                  // beta.12.8 §11: source card/picker metadata — provider,
                  // model, last activity, message count. No transcript bodies.
                  const cprov = c.localBackend !== undefined
                    ? 'muxboost-local'
                    : (c.provider as { providerId?: unknown } | undefined)?.providerId;
                  const cmodel = c.localBackend?.modelId
                    ?? (c.provider as { modelId?: unknown } | undefined)?.modelId;
                  return {
                    id: c.id,
                    title: c.title,
                    projectLabel: snap.projects.find((p) => p.id === c.projectId)?.label ?? '',
                    providerLabel: cprov === 'muxboost-local'
                      ? 'MU-1'
                      : isProviderId(cprov)
                        ? providerDisplayName(cprov)
                        : undefined,
                    modelLabel: typeof cmodel === 'string' ? cmodel : undefined,
                    at: c.lastActivityAt ?? c.updatedAt ?? c.createdAt,
                    messageCount: convMeta[c.id]?.messageCount ?? c.messages.length,
                  };
                })}
              activeConversationId={conv?.id ?? null}
              activeProjectId={project?.id ?? null}
              onOpenConversation={id => { void openConversation(id); }}
              onPickFiles={() => api().pickFilesForAttachment()}
              onSendFeedback={(targetConvId, text) => {
                setDraftText(targetConvId, text);
                setRoute({ name: 'chat' });
                void openConversation(targetConvId);
              }}
            />
          )}
          {route.name === 'chat' && (<>
          {focusMode && (
            <div className="row focus-exit">
              <span className="muted small" aria-hidden="true">
                {project?.label ?? t.noProjectShort}
              </span>
              <span style={{ flex: 1 }} />
              <button
                className="exit-focus-btn"
                onClick={() => setFocusMode(false)}
                title={t.focusHint}
                aria-label={t.exitFocus}
              >
                <Icon name="minimize" />
                <span>{t.exitFocus}</span>
              </button>
            </div>
          )}
          {conv !== null && (
            <header
              className="conv-head"
              title={
                binding?.runtimePath
                  ? `${convProject?.label??'Local'} — ${conv.title}\n${binding.runtimePath}`
                  : `${convProject?.label??'Local'} — ${conv.title}`
              }
            >
              {sidebarToggleNode}
              <h1 className="conv-title conv-title-center">{conv.title}</h1>
              <span style={{ flex: 1 }} />
              {codingNoticeEligible&&<CodingNoticeRecipient conversationId={conv.id} rtl={props.dir==='rtl'}/>}
              <IconButton
                icon="focus"
                label={focusMode ? t.exitFocus : t.focusMode}
                aria-pressed={focusMode}
                title={t.focusHint}
                onClick={() => setFocusMode((v) => !v)}
              />
              <span ref={kebabWrapRef} style={{ display: 'inline-flex' }}>
                <MenuTrigger
                  triggerKey="conv-actions"
                  expanded={kebabOpen}
                  onToggle={() => setKebabOpen((v) => !v)}
                  icon="kebab"
                  label={t.conversationActions}
                />
              </span>
              <IconButton
                icon="info"
                label={t.details}
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((v) => !v)}
              />
            </header>
          )}
          {conv === null && convId === null && !project && !draftChat && (
            <div className="empty-home">
              <h1>{t.emptyShellTitle}</h1>
              <p>{t.emptyShellHint}</p>
              <div className="row">
                <button
                  onClick={() => {
                    void addProjectFlow();
                  }}
                >
                  {t.addProject}
                </button>
                <span
                  data-trigger-key="home-settings-trigger"
                  style={{ display: 'inline-flex' }}
                >
                  <button
                    onClick={() =>
                      openSettings('general', 'home-settings-trigger')
                    }
                  >
                    {t.settings}
                  </button>
                </span>
              </div>
              {resumeIds.length > 0 && (
                <div className="resume-strip" aria-label={t.resumeTitle}>
                  <p className="muted">{t.resumeTitle}</p>
                  <ul>
                    {resumeIds.map((id) => {
                      const target = snap.conversations.find(
                        (c) => c.id === id,
                      );
                      if (!target) return null;
                      const owner = snap.projects.find(
                        (p) => p.id === target.projectId,
                      );
                      return (
                        <li key={id}>
                          <button
                            onClick={() => {
                              void openSearchResult(id);
                            }}
                          >
                            <strong>{target.title}</strong>
                            <span className="muted">
                              {owner?.label ?? ''}
                              {failures[id] ? ` · ${t.activityFailed}` : ''}
                              {(drafts[id] ?? '').trim() !== ''
                                ? ` · ${t.activityDraft}`
                                : ''}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {failure && (
                <div role="alert" className="error notice">
                  <Icon name="alert" />
                  <div className="notice-body">
                    <p>
                      <strong>{failure.code==='HOST_INTERRUPTED_WORK_PENDING'?'Muse recovery needed':failure.code}</strong>
                    </p>
                    <p>{failure.message}</p>
                  </div>
                </div>
              )}
            </div>
          )}
          {convId !== null && conv === null && !draftChat && (
            <div className="empty-home" data-state="conv-unavailable">
              <h2>{t.conversationUnavailable}</h2>
              <p className="muted">{t.conversationUnavailableHint}</p>
              <div className="row">
                <button
                  onClick={() => {
                    setConvId(null);
                  }}
                >
                  {t.back}
                </button>
              </div>
            </div>
          )}
          {project && conv === null && convId === null && !draftChat && (
            <div className="empty-home">
              <h2>{project.label}</h2>
              <p className="muted">{t.emptyConvHint}</p>
              <div className="row">
                <button
                  disabled={busy}
                  onClick={() => {
                    startProjectChat(project.id);
                  }}
                >
                  {t.newChat}
                </button>
              </div>
            </div>
          )}
          {draftChat && !conv && (
            <>
              <header className="conv-head">
                {sidebarToggleNode}
                <h1 className="conv-title conv-title-center">
                  {t.newChat}
                </h1>
                <span style={{ flex: 1 }} />
                <span className="muted small">
                  {draftChat.providerId === 'muxboost-local' ? 'MU-1' : providerDisplayName(draftChat.providerId)}
                  {draftChat.projectId ? ` · ${snap.projects.find((p) => p.id === draftChat.projectId)?.label ?? ''}` : ''}
                </span>
                <IconButton
                  icon="focus"
                  label={focusMode ? t.exitFocus : t.focusMode}
                  aria-pressed={focusMode}
                  title={t.focusHint}
                  onClick={() => setFocusMode((v) => !v)}
                />
              </header>
              {terminalSurface}
              <div
                
                ref={timelineRef}
                className="timeline scroll-quiet"
                role="log"
                aria-live="polite"
                aria-label="conversation"
              >
                <div className="thread-content">
                  <p className="thread-empty">{draftChat.projectId ? t.emptyConvHint : t.emptyConvHintProjectless}</p>
                </div>
              </div>
              {draftChat.files.length > 0 && (
                <ul className="draft-files" aria-label={t.draftFilesLabel}>
                  {draftChat.files.map((f, i) => (
                    <li key={`${f.name}-${i}`}>
                      <Icon name="paperclip" />
                      <div className="draft-file-info">
                        <button type="button" title={f.name} id={'draft-preview-'+i} data-trigger-key={'draft-preview-'+i} disabled={draftCommitOwner === draftChat.intakeId} onClick={()=>void previewDraftFile(f,i)}>{f.name}</button>
                        <small>
                          <bdi>{f.name.includes('.') ? f.name.split('.').at(-1)?.toUpperCase() : (props.dir === 'rtl' ? 'ملف' : 'File')}</bdi>
                          {' · '}{f.descriptor?.status&&f.descriptor.status!=='ready'||/\.pptx$/i.test(f.name)?(props.dir==='rtl'?'غير مدعوم — أزله لإرسال البقية':'Unsupported · remove to send others'):(props.dir === 'rtl' ? 'محدد' : 'Selected')}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="draft-file-remove"
                        aria-label={`${t.remove} ${f.name}`}
                        disabled={draftCommitOwner === draftChat.intakeId}
                        onClick={() => {
                          const d = draftChat;
                          if(d){if(f.descriptor)void api().removeTextAttachment(f.descriptor.id).catch(()=>{});setDraftChat({...d,files:d.files.filter((_,j)=>j!==i)});setDraftPreview(null);setOwnedError(setChipErrors,null,null);}
                        }}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <Composer
                t={t}
                commands={null}
                onCommandSelect={() => {}}
                context={null}
                draft={draftText}
                sendReady={draftCommitOwner !== draftChat.intakeId && !running && !busy && (draftText.trim() !== '' || draftChat.files.length > 0)}
                sendReason={null}
                running={running}
                sendKey={props.prefs.sendKey}
                chips={[]}
                staging={draftCommitOwner === draftChat.intakeId}
                stagedNote={null}
                chipError={chipErrors[''] ?? null}
                onChipErrorDismiss={()=>setOwnedError(setChipErrors,null,null)}
                failedPaste={null}
                oversized={null}
                picker={pickerView}
                pickerOpen={pickerOpen}
                pickerProvider={pickerProvider}
                pickerPendingId={modelPending}
                pickerError={modelErrors[''] ?? null}
                permOptions={permOptions}
                permRequested={draftChat.approval ?? 'ask'}
                permMenuOpen={permMenuOpen}
                permEnabled
                permDisabledReason={null}
                permInfo={undefined}
                skillOpen={skillPickerOpen}
                activeSkillCount={draftChat.providerId === 'muxboost-local' ? selectedLocalSkillSlugs(draftText,localSkillRows).length : skillMenuProviders.find(p=>p.providerId===draftChat.providerId)?.skills.filter(s=>s.enabled&&(draftText.match(draftChat.providerId==='muse'?/\/[a-z][a-z0-9-]*/gi:/\$[a-z][a-z0-9-]*/gi)??[]).some(m=>m.slice(1)===s.displayName)).length??0}
                skillRows={skillRows}
                skillProviders={skillMenuProviders}
                localSkills={draftChat.providerId === 'muxboost-local' ? localSkillRows : undefined}
                localSkillBusy={localSkillBusy}
                localSkillError={localSkillError}
                onLocalSkillToggle={slug=>{void toggleLocalSkill(slug);}}
                onLocalSkillSelect={useLocalSkill}
                onScopedSkillToggle={toggleScopedSkill}
                onScopedSkillSelect={useScopedSkill}
                skillQuery={skillQuery}
                skillsUnavailable={null}
                skillsEmptyNote={skillsEmptyNote}
                skillsEnabled={draftChat.providerId === 'muxboost-local' ? local.api != null : skillMenuProviders.length>0}
                skillsDisabledReason={draftChat.providerId === 'muxboost-local' ? t.skillsLocalNote : t.skillsUnavailableForProvider}
                confirmFull={draftConfirmFull}
                onDraft={text=>{setEphemeralDraftText(text);if(draftChat.providerId==='muse')void api().museActivity().catch(()=>undefined);}}
                onSend={() => {
                  void commitDraftAndSend();
                }}
                onStop={() => {}}
                onPaste={(e) => {
                  const files = Array.from(e.clipboardData?.files ?? []);
                  if (files.length > 0 && draftChat) {
                    e.preventDefault();
                    if (modelSelectionLock.current) return;
                    folderNavigation.cancel();
                    const d = draftChat;
                    setDraftChat({ ...d, files: [...d.files, ...files.map((f) => ({ name: f.name, file: f }))] });
                  }
                }}
                onAttach={() => {
                  void (async () => {
                    const d = draftChat;
                    if (!d || modelSelectionLock.current) return;
                    folderNavigation.cancel();
                    await folderNavigation.settled();
                    const contextKey = attachmentContextKey.current;
                    try {
                      await attachmentContext.current;
                      if (draftChatRef.current?.intakeId !== d.intakeId || attachmentContextKey.current !== contextKey) return;
                      const paths = await api().pickFilesForAttachment();
                      if (attachmentContextKey.current !== contextKey) return;
                      if (paths.length > 0) setDraftChat(current => current?.intakeId === d.intakeId ? { ...current, files: [...current.files, ...paths.map((p) => ({ name: basenameOf(p), path: p }))] } : current);
                    } catch {
                      // Picker cancelled: draft unchanged.
                    }
                  })();
                }}
                onFolderDrop={() => setOwnedError(setChipErrors, null, t.folderAttachmentHint)}
                onOpenFolder={draftChat.files.length || draftChat.committedId ? undefined : () => void addProjectFlow(draftChat.intakeId)}
                onDropFiles={(files) => {
                  const d = draftChat;
                  if (d && !modelSelectionLock.current && files.length > 0) {
                    folderNavigation.cancel();
                    setDraftChat({ ...d, files: [...d.files, ...files.map((f) => ({ name: f.name, file: f }))] });
                  }
                }}
                onChipRemove={() => {}}
                onChipPreview={() => {}}
                onStagedUndo={() => {
                  const d = draftChat;
                  if (d) setDraftChat({ ...d, files: [] });
                }}
                onPasteInline={() => {}}
                onPasteRetry={() => {}}
                onFailedCopy={() => {}}
                onFailedDiscard={() => {}}
                onOversizedCopy={() => {}}
                onOversizedDiscard={() => {}}
                onPickerToggle={() => {
                  setPickerProvider(null);
                  setPickerOpen((v) => !v);
                }}
                onPickerOpenProvider={(id) => setPickerProvider(id)}
                onPickerSelect={(providerId, modelId) => {
                  void selectPickerModel(providerId, modelId);
                }}
                onPickerFavorite={(providerId, modelId) => {
                  if(isCloudBackend(providerId))togglePickerFavorite(providerId, modelId);
                }}
                onPickerConnections={() => {
                  setPickerOpen(false);
                  props.onConnections?.();
                }}
                onPickerRetry={(id) => {
                  if(isCloudBackend(id))void loadProviderCatalog(id, catalogSessionHint);
                }}
                onPermToggle={() => setPermMenuOpen((v) => !v)}
                onPermChange={p => {
                  if (p === 'full') {
                    setPermMenuOpen(false);
                    setDraftConfirmFull(true);
                    return;
                  }
                  if (p === 'ask' || p === 'scoped-auto') setDraftChat({...draftChat,approval:p});
                  setPermMenuOpen(false);
                }}
                onSkillToggle={() => {
                  if (draftChat.providerId === 'muxboost-local' ? local.api != null : skillMenuProviders.length>0) setSkillPickerOpen((v) => !v);
                }}
                onSkillQuery={setSkillQuery}
                onSkillSelect={(id) => {
                  const d = draftChat;
                  if (d) {
                    const sigil = d.providerId === 'muse' ? '/' : '$';
                    const sep = draftText === '' || draftText.endsWith(' ') ? '' : ' ';
                    setEphemeralDraftText(`${draftText}${sep}${sigil}${id} `);
                  }
                  setSkillPickerOpen(false);
                }}
                onSkillClose={() => setSkillPickerOpen(false)}
                onManageSkills={() => {
                  setSkillPickerOpen(false);
                  openSettings('skills', 'skill-trigger');
                }}
                onConfirmFull={() => {
                  setDraftChat({...draftChat,approval:'full'});
                  setDraftConfirmFull(false);
                }}
                onCancelFull={() => setDraftConfirmFull(false)}
                sendKeyHint={
                  props.prefs.sendKeyLegacyReview ? t.sendKeyLegacyHint : null
                }
                onDismissSendKeyHint={() => {
                  void props.savePrefs({ sendKeyLegacyReview: false });
                }}
                modelAnchorRef={modelAnchorRef}
                permAnchorRef={permAnchorRef}
                skillAnchorRef={skillAnchorRef}
              />
            </>
          )}
          {conv !== null && (
            <>
              {kebabOpen && (
                <ConvActionsMenu
                  t={t}
                  conv={conv}
                  anchorEl={
                    kebabWrapRef.current?.querySelector('button') ??
                    kebabWrapRef.current
                  }
                  onClose={() => setKebabOpen(false)}
                  onRename={(title) =>
                    setRenameDlg({
                      kind: 'conv',
                      id: conv.id,
                      text: title,
                      origin: 'conv-actions',
                    })
                  }
                  onToggleFlag={(flag) => {
                    void toggleConvFlag(conv.id, flag);
                  }}
                  onExport={(format) => {
                    void exportConversation(format);
                  }}
                  onDelete={() =>
                    setDeleteDlg({ id: conv.id, origin: 'conv-actions' })
                  }
                />
              )}
              {exportNote && <p role="status">{t.exportDone}</p>}
              {busy && <p role="status">{t.openingSession}</p>}
              {failure && (
                <div role="alert" className="error notice">
                  <Icon name="alert" />
                  <div className="notice-body">
                    <p>
                      <strong>{failure.code==='HOST_INTERRUPTED_WORK_PENDING'?'Muse recovery needed':failure.code}</strong>
                    </p>
                    <p>{failure.message}</p>
                    <p>{failure.action}</p>
                    <details>
                      <summary>{t.details}</summary>
                      <p>
                        {t.correlationId}: {failure.correlationId}
                      </p>
                      {failure.distro && (
                        <p>
                          {t.distroLabel}: {failure.distro}
                        </p>
                      )}
                      {failure.runtimePath && (
                        <p>
                          {t.hostPathLabel}: <code>{failure.runtimePath}</code>
                        </p>
                      )}
                    </details>
                    {isPathFailureCode(failure.code) && convProject ? (
                      <PathFailureActions
                        api={api}
                        t={t}
                        projectId={convProject.id}
                        onRetry={() => {
                          void openConversation(conv.id);
                        }}
                        onLocated={() => {
                          void openConversation(conv.id);
                        }}
                        onKeepOffline={() => {
                          setOfflineConvs((prev) => ({
                            ...prev,
                            [conv.id]: true,
                          }));
                          void openConversation(conv.id);
                        }}
                      />
                    ) : failure.code==='HOST_INTERRUPTED_WORK_PENDING' ? (
                      <button onClick={()=>openSettings('account','session-recovery')}>Open Connections</button>
                    ) : (
                      <div className="row">
                        <button
                          disabled={busy}
                          onClick={() => {
                            void openConversation(conv.id);
                          }}
                        >
                          {t.retry}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
              {unresumableFailure && conv && (
                <div role="alert" className="notice">
                  <Icon name="info" />
                  <div className="notice-body">
                    <p>
                      <strong>{t.sessionUnresumableTitle}</strong>
                    </p>
                    <p>{t.sessionUnresumableBody}</p>
                    <div className="row">
                      <button
                        disabled={busy}
                        onClick={() => {
                          const raw = conv.provider as { providerId?: unknown; modelId?: unknown } | undefined;
                          openDraft(
                            convProject?.id ?? null,
                            isProviderId(raw?.providerId) && raw.providerId !== 'muse'
                              ? { providerId: raw.providerId, modelId: typeof raw?.modelId === 'string' ? raw.modelId : '' }
                              : undefined,
                          );
                        }}
                      >
                        {t.sessionUnresumableStart}
                      </button>
                    </div>
                  </div>
                </div>
              )}
              {convId !== null && offlineConvs[convId] === true && (
                <div role="status" className="offline-bar notice">
                  <Icon name="info" />
                  <div className="notice-body">
                    <p className="muted">{t.offlineNote}</p>
                    <div className="row">
                      <button
                        disabled={busy}
                        onClick={() => {
                          if (convId === null) return;
                          const id = convId;
                          setOfflineConvs((prev) => {
                            const next = { ...prev };
                            delete next[id];
                            return next;
                          });
                          void openConversation(id);
                        }}
                      >
                        {t.reconnect}
                      </button>
                    </div>
                  </div>
                </div>
              )}
              {convViewState === 'loading-transcript' && (
                <div className="timeline" data-state="loading-transcript" role="status" aria-label={t.openingSession}>
                  <div className="thread-content">
                    <p className="thread-empty">{t.openingSession}</p>
                  </div>
                </div>
              )}
              {convViewState === 'transcript-error' && (
                <div className="timeline" data-state="transcript-error">
                  <div className="thread-content">
                    <div role="alert" className="error notice">
                      <Icon name="alert" />
                      <div className="notice-body">
                        <p>{t.transcriptLoadFailed}</p>
                        <div className="row">
                          <button disabled={busy} onClick={() => { void openConversation(conv.id); }}>
                            {t.retry}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
              {convViewState !== 'loading-transcript' && convViewState !== 'transcript-error' && (
              <>
              {terminalSurface}
              <div 
                ref={timelineRef}
                className="timeline scroll-quiet"
                role="log"
                aria-live="polite"
                aria-label="conversation"
                onScroll={onTimelineScroll}
              >
                <LiveCodingProvider conversationId={convId??''} enabled={liveCodingEnabled} readiness={attachmentOpenGeneration}><div ref={threadContentRef} className="thread-content">
                {turns.some(turn => turn.localOnlyHistory) && <p role="note" className="muted">{t.legacyChatContext}</p>}
                {turns.length === 0 && <p className="thread-empty">Ask about your project.</p>}
                {groupRunSegments(turns).map((seg, i, all) => (
                  <MemoRunSection
                    key={`${convId}:${seg.userTurnId ?? `preamble-${i}`}`}
                    t={t}
                    segment={seg}
                    turnNumber={i + 1}
                    liveApprovals={i === all.length - 1 ? liveApprovalCount : 0}
                    liveCoding={terminalStyle}
                    rtl={props.dir==='rtl'}
                    renderRevision={`${copiedId}:${ratingBusy}:${JSON.stringify(conv?.responseRatings)}:${running}:${binding?.provider?.modelId??effectiveModel}:${Object.keys(turnAssists).length}`}
                    defaultOpen={
                      seg.state === 'running' || i === all.length - 1
                    }
                    renderEntry={(entry) => (
                      <React.Fragment>
                      {entry.localMessage&&<LocalTurnTools message={entry.localMessage} active={entry.state==='running'}/>}
                      <MessageArticle
                        t={t}
                        turn={entry}
                        copiedKey={copiedId}
                        onCopy={(text, key) => {
                          void copyText(text, key);
                        }}
                        responseActions={contextProviderId!==null&&entry.role==='assistant'&&entry.state==='completed'?<ResponseActions rtl={props.dir==='rtl'}
                          onExportResponse={convId?()=>api().exportResponse(convId,entry.id):undefined}
                          rating={conv?.responseRatings?.[entry.id]}
                          busy={ratingBusy!==null||running}
                          onRate={rating=>void rateAssistant(entry.id,rating)}
                          retryReason={retryEligibility(entry,turns,contextProviderId,binding?.provider?.modelId??effectiveModel,running).reason}
                          onRegenerate={retryEligibility(entry,turns,contextProviderId,binding?.provider?.modelId??effectiveModel,running).allowed?()=>void regenerateResponse(entry.id):undefined}
                        />:undefined}
                      />
                      {entry.localMessage&&<VerificationDetails value={entry.localMessage.verification}/>}
                      {!!entry.attachmentReceipts?.length&&convId&&<ul className="message-attachment-receipts" aria-label={props.dir==='rtl'?'ملفات هذه الرسالة':'Files in this message'}>{entry.attachmentReceipts.map((file,i)=><MessageFileCard key={file.id??file.sha256+':'+i} file={file} owner={convId} messageId={entry.id} rtl={props.dir==='rtl'}/>)}</ul>}
                      {entry.role === 'user' && <AssistRow result={turnAssists[entry.id]} onCopy={text=>void copyText(text,`${entry.id}-local-assist`)} />}
                      </React.Fragment>
                    )}
                  />
                ))}
                {localAssistPreparing && <p className="muted" role="status">MuxBoost preparing local context…</p>}
                </div></LiveCodingProvider>
              </div>
              </>
              )}
              {!stick && turns.length > 0 && (
                <button className="jump-latest" onClick={scrollToLatest}>
                  {t.jumpToLatest}
                </button>
              )}
              {activeApprovals.map((a) => (
                <div key={a.approvalId} className="approval-card" role="alert">
                  <p>
                    <strong>{t.approvalTitle}</strong> ·{' '}
                    <span className="mono">{a.toolName}</span>
                  </p>
                  <p className={a.subject?.command ? 'mono approval-detail' : undefined} tabIndex={a.subject?.command ? 0 : undefined}>
                    {a.subject?.command ?? a.summary}
                  </p>
                  {a.subject?.command && a.subject.command.length >= 500 && <p className="muted">This command preview may be incomplete.</p>}
                  {(a.protectedWrite || a.judgeEscalated) && (
                    <p className="muted">
                      {a.protectedWrite ? 'protected-write' : ''}{' '}
                      {a.judgeEscalated ? 'judge-escalated' : ''}
                    </p>
                  )}
                  <div className="row">
                    {a.choices.map((c) => (
                      <button
                        key={c.choiceId}
                        onClick={() => {
                          void decide(a.approvalId, c.choiceId);
                        }}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {Object.values(providerApprovals)
                .filter((p) => p.binding.sessionId === binding?.sessionId)
                .map((p) => (
                  <section
                    className="approval-card"
                    key={p.approval.id}
                    aria-label={p.approval.title}
                  >
                    <strong>{p.approval.title}</strong>
                    <p className="mono approval-detail" tabIndex={0} aria-label="Requested command or file change">{p.approval.detail}</p>
                    <div className="row">
                      {p.approval.choices.map((c) => (
                        <button
                          key={c.id}
                          disabled={p.busy}
                          onClick={() =>
                            void decideProvider(p.approval.id, c.id)
                          }
                        >
                          {c.label}
                        </button>
                      ))}
                    </div>
                    {p.busy && (
                      <p role="status">Waiting for provider confirmation…</p>
                    )}
                    {p.error && <p role="alert">{p.error}</p>}
                  </section>
                ))}
              {convId !== null && draftErrorIds.has(convId) && <p role="alert" className="draft-save-error">Draft could not be saved. <button onClick={() => void draftWriter.current!.flushAll().then(() => setDraftErrorIds(new Set()), () => {})}>Retry save</button></p>}
              {responseActionError&&<p role="alert" className="draft-save-error">{responseActionError}</p>}
              {convId !== null && commandErrors[convId] && <p role="alert" className="draft-save-error">{commandErrors[convId]}</p>}
              {convId !== null && historyErrorIds.has(convId) && <p role="alert" className="draft-save-error">Conversation history could not be saved. <button onClick={() => void transcriptWriter.current!.flushAll().catch(() => {})}>Retry save</button></p>}
              {isLocal && runningConv===convId && local.snapshot?.localApprovals?.filter(card=>card.binding.localConversationId===convId).map(card=><LocalApprovalCard key={card.binding.approvalId} card={card} projectLabel={convProject?.label} decide={async(binding,choice)=>{await local.api!.decideLocalAction(binding,choice);await local.action(async()=>{});}}/>)}
              {isLocal && localAvailability(local.snapshot, muxCopy) && <p className="muted" role="status">{localAvailability(local.snapshot, muxCopy)} <button onClick={()=>openSettings('muxboost','model-trigger')}>{t.settings}</button></p>}
              {codingPlan && <CodingTaskProgress steps={codingPlan.steps} turnState={codingPlan.turnState} />}
              <DraftAttachmentHandoffTray handoff={draftHandoff} label={t.draftFilesLabel} removeLabel={t.remove} rtl={props.dir === 'rtl'} onRetry={() => { if (convId) void retryDraftFiles(convId); }} onRemove={(token, file) => { if (convId) void removePendingDraftFile(convId, token, file); }} />
              <Composer
                commands={visibleCommands}
                onCommandSelect={command=>void resolveSlash(command,'','insert')}
                context={isLocal ? null : <ConversationContext api={api} connection={providerRows.find(r=>r.descriptor.id===currentProviderId())?.connection} sessionId={binding?.sessionId} modelId={binding?.provider?.modelId??effectiveModel??''} revision={turns.length} rtl={props.dir==='rtl'}/>}
                t={t}
                draft={draft}
                sendReady={
                  !draftHandoff &&
                  (isLocal ? localAvailability(local.snapshot, muxCopy)===null : binding != null) &&
                  !running &&
                  (convId === null || offlineConvs[convId] !== true) &&
                  blockedChip === undefined &&
                  (draft.trim() !== '' ||
                    (conv ? chipIds(conv.id).length > 0 : false))
                }
                sendReason={
                  convId !== null && offlineConvs[convId] === true
                    ? t.offlineNote
                    : isLocal
                      ? localAvailability(local.snapshot, muxCopy) ??
                        (blockedChip
                          ? `"${blockedChip.displayName}": ${blockedChip.reason ?? t.chipMissingBlocks}`
                          : null)
                      : binding != null
                        ? blockedChip
                          ? `"${blockedChip.displayName}": ${blockedChip.reason ?? t.chipMissingBlocks}`
                          : null
                        : busy
                          ? t.openingSession
                          : failure != null
                            ? t.sessionUnavailableRetry
                            : t.chooseProjectToSend
                }
                running={running}
                sendKey={props.prefs.sendKey}
                chips={
                  conv
                    ? chipIds(conv.id).filter(cid => !draftHandoff?.files.some(file => file.descriptor?.id === cid)).map((cid) => ({
                        descriptor: descriptors[cid] ?? {
                          id: cid,
                          ownerId: conv.id,
                          displayName: missingChips[cid] ? (props.dir === 'rtl' ? 'مرفق غير متاح' : 'Unavailable attachment') : (props.dir === 'rtl' ? 'جارٍ تحميل المرفق…' : 'Loading attachment…'),
                          byteCount: 0,
                          charCount: 0,
                          sha256: '',
                          createdAt: '',
                        },
                        loading: !descriptors[cid] && !missingChips[cid],
                        missing: missingChips[cid] === true,
                        previewOpen: previewOpen[cid] === true,
                        preview: imagePreviews[cid] ?? null,
                      }))
                    : []
                }
                staging={staging || draftHandoff?.busy === true}
                stagedNote={
                  stagedNote
                    ? { chars: stagedNote.chars, bytes: stagedNote.bytes }
                    : null
                }
                chipError={chipErrors[convId ?? ''] ?? null}
                onChipErrorDismiss={()=>setOwnedError(setChipErrors,convId,null)}
                failedPaste={
                  failedPaste
                    ? { chars: failedPaste.chars, bytes: failedPaste.bytes }
                    : null
                }
                oversized={
                  oversized
                    ? { chars: oversized.chars, bytes: oversized.bytes }
                    : null
                }
                picker={pickerView}
                pickerOpen={pickerOpen}
                pickerProvider={pickerProvider}
                pickerPendingId={modelPending}
                pickerError={modelErrors[convId ?? ''] ?? null}
                permOptions={permOptions}
                permRequested={isLocal ? localProductPerm : binding?.provider ? providerPerm : perm}
                permMenuOpen={permMenuOpen}
                permEnabled={
                  isLocal
                    ? (local.api != null && convId != null)
                    : (binding != null)
                }
                permDisabledReason={
                  isLocal ? t.permLocalNote
                  : t.permProviderNote
                }
                permInfo={undefined}
                skillOpen={skillPickerOpen}
                activeSkillCount={isLocal ? selectedLocalSkillSlugs(draft,localSkillRows).length : skillMenuProviders.find(p=>p.providerId===contextProviderId)?.skills.filter(s=>s.enabled&&(draft.match(contextProviderId==='muse'?/\/[a-z][a-z0-9-]*/gi:/\$[a-z][a-z0-9-]*/gi)??[]).some(m=>m.slice(1)===s.displayName)).length??0}
                skillRows={skillRows}
                skillProviders={skillMenuProviders}
                localSkills={isLocal ? localSkillRows : undefined}
                localSkillBusy={localSkillBusy}
                localSkillError={localSkillError}
                onLocalSkillToggle={slug=>{void toggleLocalSkill(slug);}}
                onLocalSkillSelect={useLocalSkill}
                onScopedSkillToggle={toggleScopedSkill}
                onScopedSkillSelect={useScopedSkill}
                skillQuery={skillQuery}
                skillsUnavailable={
                  museSkillsOn
                    ? (skills?.unavailable ?? null)
                    : bundledSkillsError
                }
                skillsEmptyNote={skillsEmptyNote}
                skillsEnabled={isLocal ? local.api != null : skillMenuProviders.length>0}
                skillsDisabledReason={isLocal ? t.skillsLocalNote : t.skillsUnavailableForProvider}
                confirmFull={confirmFull}
                onDraft={(text) => {
                  if(!isLocal && currentProviderId()==='muse')void api().museActivity().catch(()=>undefined);
                  if (convId) setDraftText(convId, text);
                }}
                onSend={() => {
                  if (convId) void submitComposer();
                }}
                onStop={stopActiveTurn}
                onPaste={(e) => {
                  void onComposerPaste(e);
                }}
                onAttach={() => {
                  const ownerId = convId, contextKey = attachmentContextKey.current;
                  const current = () => selectionContext.current.convId === ownerId && attachmentContextKey.current === contextKey;
                  void (async()=>{try{
                    await attachmentContext.current;
                    if (!current()) return;
                    const action=await api().attachmentAction();
                    if (!current()) return;
                    if(action==='local')await attachViaPicker();
                    if(action==='revoke'){await api().revokeCrossConversationFiles();if(current())setNotice(props.dir==='rtl'?'تم إلغاء إذن الملفات.':'Cross-conversation file access revoked.');}
                    if(action==='cross'){
                      if(!convId||!binding?.sessionId&&!isLocalConversation(conv!))throw Error(props.dir==='rtl'?'افتح محادثة متصلة أولاً.':'Open a ready conversation first.');
                      const grant=await api().selectCrossConversationFiles(isLocalConversation(conv!)?'local:'+convId:binding!.sessionId);
                      if(grant&&current())setNotice((props.dir==='rtl'?'تم التحقق من الملفات المحددة محلياً. تُراجع مشاركة الملفات مع النموذج بشكل منفصل؛ وقد يبقى السياق الذي تمت مشاركته سابقاً لدى المستلم: ':'Selected files verified locally. Model sharing is checked separately; earlier shared context may remain with its recipient: ')+grant.files.map(f=>f.name).join(', '));
                    }
                  }catch(error){setOwnedError(setChipErrors,ownerId,error instanceof Error?error.message:'File selection failed.');}})();
                }}
                onFolderDrop={() => setOwnedError(setChipErrors, convId, t.folderAttachmentHint)}
                onOpenFolder={() => void addProjectFlow()}
                onDropFiles={(files) => {
                  void onComposerDrop(files);
                }}
                onChipRemove={(cid) => {
                  void removeChip(cid);
                }}
                onChipPreview={(cid) => {
                  void toggleChipPreview(cid);
                }}
                onStagedUndo={() => {
                  void undoStagedChip();
                }}
                onPasteInline={insertFailedInline}
                onPasteRetry={() => {
                  if (failedPaste && convId) {
                    const f = failedPaste;
                    intake.setFailed(convId, null);
                    void stagePastedText(convId, f.text, f.caret);
                  }
                }}
                onFailedCopy={() => {
                  if (failedPaste && convId)
                    void copyString(failedPaste.text, () =>
                      intake.setFailed(convId, null, failedPaste),
                    );
                }}
                onFailedDiscard={() => { if (convId) intake.setFailed(convId, null); }}
                onOversizedCopy={() => {
                  if (oversized)
                    void copyString(oversized.text, () => undefined);
                }}
                onOversizedDiscard={() => { if (convId) intake.setOversized(convId, null); }}
                onPickerToggle={() => {
                  setPickerProvider(null);
                  setPickerOpen((v) => !v);
                }}
                onPickerOpenProvider={(id) => setPickerProvider(id)}
                onPickerSelect={(providerId, modelId) => {
                  void selectPickerModel(providerId, modelId);
                }}
                onPickerFavorite={(providerId, modelId) => {
                  if(isCloudBackend(providerId))togglePickerFavorite(providerId, modelId);
                }}
                onPickerConnections={() => {
                  setPickerOpen(false);
                  props.onConnections?.();
                }}
                onPickerRetry={(id) => {
                  if(isCloudBackend(id))void loadProviderCatalog(id, catalogSessionHint);
                }}
                onPermToggle={() => setPermMenuOpen((v) => !v)}
                onPermChange={(p) => {
                  setPermMenuOpen(false);
                  // beta.12.9: Full Access — local or provider — always
                  // confirms through the shared dialog before applying.
                  if (p === 'full' && !confirmFull) {
                    setConfirmFull(true);
                    return;
                  }
                  if (isLocal) void applyLocalPerm(p);
                  else void applyPerm(p as ProductPermission);
                }}
                onSkillToggle={() => {
                  if (isLocal ? local.api != null : skillMenuProviders.length>0) setSkillPickerOpen((v) => !v);
                }}
                onSkillQuery={setSkillQuery}
                onSkillSelect={(id) => {
                  if (convId) {
                    // Muse keeps slash-insertion; Codex/Copilot selections
                    // become $mentions that the owning dispatch boundary
                    // resolves against enabled skills at send time.
                    const sigil = contextProviderId === 'muse' ? '/' : '$';
                    const sep =
                      draft === '' || draft.endsWith(' ') ? '' : ' ';
                    setDraftText(convId, `${draft}${sep}${sigil}${id} `);
                  }
                  setSkillPickerOpen(false);
                }}
                onSkillClose={() => setSkillPickerOpen(false)}
                onManageSkills={() => {
                  setSkillPickerOpen(false);
                  openSettings('skills', 'skill-trigger');
                }}
                onConfirmFull={() => {
                  if (isLocal) void applyLocalPerm('full');
                  else void applyPerm('full');
                }}
                onCancelFull={() => setConfirmFull(false)}
                sendKeyHint={
                  props.prefs.sendKeyLegacyReview ? t.sendKeyLegacyHint : null
                }
                onDismissSendKeyHint={() => {
                  void props.savePrefs({ sendKeyLegacyReview: false });
                }}
                modelAnchorRef={modelAnchorRef}
                permAnchorRef={permAnchorRef}
                skillAnchorRef={skillAnchorRef}
              />
              {switchConfirm && (
                <ConfirmDialog
                  title={t.switchChatTitle}
                  body={t.switchChatBody
                    .replace('{current}', providerDisplayName(isLocal ? 'muxboost-local' : (currentProviderId() ?? 'muse')))
                    .replace('{target}', providerDisplayName(isCloudBackend(switchConfirm.target.providerId) ? switchConfirm.target.providerId : 'muxboost-local'))}
                  confirmLabel={t.switchChatStart}
                  cancelLabel={t.switchChatCancel}
                  triggerKey="model-trigger"
                  onConfirm={() => {
                    const {target,conversationId,projectId:originProject}=switchConfirm;
                    if(conversationId!==selectionContext.current.convId||originProject!==selectionContext.current.projectId||selectionContext.current.busy){setSwitchConfirm(null);return;}
                    // Start New Chat opens ONE ephemeral draft with the
                    // target backend selected. Nothing is persisted until
                    // first Send; no provider-private state transfers.
                    const pid = target.providerId;
                    openDraft(convProject?.id ?? (draftView ? draftChat.projectId : null) ?? null, isCloudBackend(pid)
                      ? { providerId: pid, modelId: (target as ProviderModel).modelId }
                      : { providerId: 'muxboost-local', modelId: 'high' });
                  }}
                  onCancel={() => setSwitchConfirm(null)}
                />
              )}
            </>
          )}
          </>)}

          {terminalOpen && (
            <TerminalPanel
              t={t}
              activities={flattenWork(turns)}
              onClose={() => setTerminalOpen(false)}
            />
          )}
        </section>

        {detailsOpen && project && conv && (
          <aside className="inspector scroll-quiet" aria-label={t.details}>
            <div className="row">
              <h2>{t.details}</h2>
              <button onClick={() => setDetailsOpen(false)}>{t.close}</button>
            </div>
            {binding?.provider && (
              <ProviderUsageView
                api={api}
                providerId={binding.provider.providerId}
                rtl={props.prefs.language === 'ar'}
              />
            )}
            {binding && !binding.provider && (
              <UsagePanel
                key={`${binding.sessionId}:${turns.length}`}
                api={api}
                t={t}
                sessionId={binding.sessionId}
                timeFormat={props.prefs.timeFormat}
              />
            )}
            {binding && !binding.provider && (
              <PermissionPanel api={api} t={t} sessionId={binding.sessionId} />
            )}
            {binding && !binding.provider && (
              <section className="panel" aria-label={t.runtimeDiagnostics}>
                <h3>{t.runtimeDiagnostics}</h3>
                <p>
                  {t.distroLabel}: {binding.distro}
                </p>
                <p className="mono small">{binding.runtimePath}</p>
                <p className="muted mono small">
                  host: {binding.hostSessionId}
                </p>
              </section>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

/** Project row menu: one contextual menu per project (rename, identity,
 * pin, archive, remove). Exported for direct render tests. */
export function ProjectMenu({
  t,
  project,
  anchorEl,
  onClose,
  onNewChat,
  onRename,
  onIdentity,
  onTogglePin,
  onArchive,
  onRemove,
}: {
  t: T;
  project: {
    readonly id: string;
    readonly label: string;
    readonly pinned: boolean;
  };
  anchorEl: HTMLElement | null;
  onClose: () => void;
  onNewChat: () => void;
  onRename: () => void;
  onIdentity: () => void;
  onTogglePin: () => void;
  onArchive: () => void;
  onRemove: () => void;
}): React.ReactElement {
  return (
    <Menu
      id="context-menu"
      triggerKey={`projmenu-${project.id}`}
      anchorEl={anchorEl}
      label={project.label}
      onClose={onClose}
      items={[
        { key: 'new', label: t.newChat, icon: 'plus', onSelect: onNewChat },
        { key: 'rename', label: t.rename, icon: 'message', onSelect: onRename },
        {
          key: 'identity',
          label: `${t.iconChoice} / ${t.colorChoice}`,
          icon: 'command',
          onSelect: onIdentity,
        },
        {
          key: 'pin',
          label: project.pinned ? t.unpin : t.pin,
          icon: 'pin',
          onSelect: onTogglePin,
        },
        {
          key: 'archive',
          label: t.archive,
          icon: 'archive',
          onSelect: onArchive,
        },
        {
          key: 'remove',
          label: t.removeFromApp,
          icon: 'x',
          danger: true,
          onSelect: onRemove,
        },
      ]}
    />
  );
}

/** One conversation row: checkbox (bulk mode), title, running state, menu.
 * Exported for direct render tests. */
export function ConvRow({
  t,
  conv,
  active,
  running,
  selectMode,
  checked,
  rowAnchors,
  rowMenuOpen,
  onToggleCheck,
  onOpen,
  onToggleMenu,
  onCloseMenu,
  onRename,
  onToggleFlag,
  onExport,
  onDelete,
}: {
  t: T;
  conv: {
    readonly localBackend?: ConversationEntry['localBackend'];
    readonly id: string;
    readonly title: string;
    readonly pinned: boolean;
    readonly archived: boolean;
  };
  active: boolean;
  running: boolean;
  selectMode: boolean;
  checked: boolean;
  rowAnchors: React.MutableRefObject<Record<string, HTMLElement | null>>;
  rowMenuOpen: boolean;
  onToggleCheck: () => void;
  onOpen: () => void;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onRename: (title: string) => void;
  onToggleFlag: (flag: 'pinned' | 'archived') => void;
  onExport: (format: 'md' | 'txt') => void;
  onDelete: () => void;
}): React.ReactElement {
  return (
    <li className={active ? 'active' : ''}>
      {selectMode && (
        <input
          type="checkbox"
          checked={checked}
          aria-label={conv.title}
          onChange={onToggleCheck}
        />
      )}
      <button
        className="conv-row"
        data-row-id={`conv-${conv.id}`}
        title={conv.title}
        onClick={onOpen}
        onContextMenu={(event) => {
          event.preventDefault();
          rowAnchors.current[conv.id]?.focus();
          if (!rowMenuOpen) onToggleMenu();
        }}
      >
        <span className="conv-glyph" aria-hidden="true">
          <Icon name={conv.pinned ? 'pin' : isLocalConversation(conv) ? 'cpu' : 'message'} size={14} />
        </span>
        <span className="conv-title">{conv.title}</span>
        {running && (
          <span className="run-dot" role="status" aria-label={t.streaming} />
        )}
      </button>
      <span
        ref={(el) => {
          rowAnchors.current[conv.id] = el?.querySelector('button') ?? null;
        }}
      >
        <MenuTrigger
          triggerKey={`convmenu-${conv.id}`}
          expanded={rowMenuOpen}
          onToggle={onToggleMenu}
          icon="kebab"
          label={t.conversationActions}
        />
      </span>
      {rowMenuOpen && (
        <ConvActionsMenu
          t={t}
          conv={conv}
          anchorEl={rowAnchors.current[conv.id] ?? null}
          triggerKey={`convmenu-${conv.id}`}
          onClose={onCloseMenu}
          onRename={onRename}
          onToggleFlag={onToggleFlag}
          onExport={onExport}
          onDelete={onDelete}
        />
      )}
    </li>
  );
}

/** Conversation header actions in one kebab menu (never eight text buttons).
 * Exported for direct render tests; handlers stay owned by Shell. */
export function ConvActionsMenu({
  t,
  conv,
  anchorEl,
  onClose,
  onRename,
  onToggleFlag,
  onExport,
  onDetails,
  onDelete,
  triggerKey,
}: {
  t: T;
  conv: {
    readonly localBackend?: ConversationEntry['localBackend'];
    readonly id: string;
    readonly title: string;
    readonly pinned: boolean;
    readonly archived: boolean;
  };
  anchorEl: HTMLElement | null;
  onClose: () => void;
  onRename: (title: string) => void;
  onToggleFlag: (flag: 'pinned' | 'archived') => void;
  onExport: (format: 'md' | 'txt') => void;
  onDetails?: () => void;
  onDelete?: () => void;
  triggerKey?: string;
}): React.ReactElement {
  return (
    <Menu
      id="header-menu"
      triggerKey={triggerKey ?? 'conv-actions'}
      anchorEl={anchorEl}
      label={t.conversationActions}
      onClose={onClose}
      items={[
        {
          key: 'rename',
          label: t.rename,
          icon: 'message',
          onSelect: () => onRename(conv.title),
        },
        {
          key: 'pin',
          label: conv.pinned ? t.unpin : t.pin,
          icon: 'pin',
          onSelect: () => onToggleFlag('pinned'),
        },
        {
          key: 'archive',
          label: conv.archived ? t.unarchive : t.archive,
          icon: 'archive',
          onSelect: () => onToggleFlag('archived'),
        },
        {
          key: 'copy-md',
          label: t.copyAsMarkdown,
          onSelect: () => onExport('md'),
        },
        {
          key: 'copy-txt',
          label: t.copyAsText,
          onSelect: () => onExport('txt'),
        },
        ...(onDetails !== undefined
          ? [
              {
                key: 'details',
                label: t.details,
                icon: 'info' as const,
                onSelect: onDetails,
              },
            ]
          : []),
        ...(onDelete !== undefined
          ? [
              {
                key: 'delete',
                label: t.deleteLocalAction,
                icon: 'x' as const,
                danger: true,
                onSelect: onDelete,
              },
            ]
          : []),
      ]}
    />
  );
}

/** One conversation turn as render input (matches the Shell Turn shape). */
export interface ArticleTurn {
  readonly attachmentReceipts?:ChatMessage['attachmentReceipts'];
  readonly bodyHidden?:boolean;
  readonly reasoningReceipt?:ReasoningReceipt;
  readonly localMessage?: LocalMessage;
  readonly responseOrigin?: ResponseOrigin;
  readonly work?: readonly OwnedToolActivity[];
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'status';
  readonly text: string;
  readonly state: string;
  readonly at?: string;
}

/** Terminal states are never headlined; they stay in the accessible title. */
const QUIET_STATES: ReadonlySet<string> = new Set(['completed', 'sent', 'streaming', 'running']);

/** Display cap mirrors the shared-contracts truncation policy (safety.ts):
 * over-long transcripts truncate with the same marker instead of growing
 * the DOM without bound. Escaping is React's job (text children only). */
export const ARTICLE_TEXT_LIMIT = 200_000;
export function truncateArticleText(text: string): string {
  return text.length > ARTICLE_TEXT_LIMIT
    ? text.slice(0, ARTICLE_TEXT_LIMIT) + '\n\n…[truncated]'
    : text;
}

/** Split display text into prose/code spans on fenced blocks (pure,
 * byte-preserving: concatenation of the parts equals the input). */
export function splitArticleFences(
  text: string,
): ReadonlyArray<{ code: boolean; text: string }> {
  const out: Array<{ code: boolean; text: string }> = [];
  for (let i = 0; i < text.length; ) {
    const start = text.indexOf('```', i);
    if (start === -1) {
      out.push({ code: false, text: text.slice(i) });
      break;
    }
    if (start > i) {
      out.push({ code: false, text: text.slice(i, start) });
    }
    const end = text.indexOf('```', start + 3);
    if (end === -1) {
      // Unterminated fence (e.g. mid-stream): prose, never a code surface.
      out.push({ code: false, text: text.slice(start) });
      break;
    }
    out.push({ code: true, text: text.slice(start, end + 3) });
    i = end + 3;
  }
  return out.filter((p) => p.text !== '');
}

/** Parse one complete fenced span into an optional language label and the
 * exact fenced body (fence lines excluded from code copy). */
export function parseArticleFence(fence: string): {
  lang: string;
  body: string;
} {
  const lines = fence.split('\n');
  const lang = (lines[0] ?? '').replace(/^```/, '').trim() || 'code';
  const bodyLines = lines.slice(1);
  if (
    bodyLines.length > 0 &&
    (bodyLines[bodyLines.length - 1] ?? '').trim() === '```'
  ) {
    bodyLines.pop();
  }
  return { lang, body: bodyLines.join('\n') };
}

/** One turn as a reading-column article (V2 §19/§20). USER renders as a
 * small soft bubble at the logical end; ASSISTANT renders as flat
 * proportional prose with contained code surfaces. Text always renders
 * verbatim as React text children — no reserialization, no innerHTML. */
/**
 * One run section (UX3 10A+B/W02/W06): similar work gathers into a single
 * Thinking/Working status row with an expandable tool timeline. Collapse
 * hides transient status entries ONLY — user prompts, assistant answers,
 * failures, and approval cards always render (W08/W10). Spans come from
 * event timestamps; the header never simulates progress (W04/W07).
 */
export function RunSection<E extends ArticleTurn>({
  t,
  segment,
  turnNumber,
  defaultOpen,
  renderEntry,
  renderRevision: _renderRevision,
  liveApprovals = 0,
  liveCoding=false,rtl=false,
}: {
  t: T;
  segment: RunSegment<E>;
  turnNumber?: number;
  defaultOpen: boolean;
  renderEntry: (entry: E) => React.ReactNode;
  renderRevision?: string | null;
  /** Count of real pending approval cards for this conversation's session —
   * host + provider + local lanes summed by the caller (display only). */
  liveApprovals?: number;
  liveCoding?:boolean;rtl?:boolean;
}): React.ReactElement {
  const work = segment.entries.flatMap(e => projectTurnActivity(e.work ?? [], e.state));
  const localWork = segment.entries.flatMap(e => (e.localMessage ? localTools(e.localMessage) : []));
  const liveWork = work.length + localWork.length === 0 ? [] : [...work, ...localWork];
  const duration = formatRunDuration(segment.durationMs);
  const active = segment.state === 'running';
  const user = segment.entries.filter(e => e.role === 'user');
  const replies = segment.entries.filter(e => e.role === 'assistant' || (e.role === 'status' && (['failed','stopped'].includes(e.state) || e.localMessage || e.responseOrigin)));
  const runningWork = [...liveWork].reverse().find(w => w.state === 'running');
  const completedCount = liveWork.filter(w => w.state === 'completed').length;
  const runningFacts = runningWork ? extractToolReceiptFacts(runningWork, runningWork.invocationId) : null;
  const totalSources = liveWork.reduce((acc, w) => acc + (w.sources?.length ?? extractToolReceiptFacts(w, w.invocationId).sources.length), 0);
  const liveSignals: LiveSignals = {
    active,
    streamingText: replies.some(e => e.state === 'streaming' && e.text.trim().length > 0),
    toolTitle: runningWork?.title ?? null,
    toolDetail: runningWork
      ? runningFacts?.query
        ? `"${runningFacts.query}"`
        : runningWork.command
          ? runningWork.command.slice(0, 60)
          : runningWork.files?.[0] ?? null
      : completedCount > 0
        ? `${completedCount} ${completedCount === 1 ? 'step' : 'steps'} completed${totalSources > 0 ? ` · ${totalSources} ${totalSources === 1 ? 'source' : 'sources'}` : ''}`
        : null,
    toolsSeen: liveWork.length,
    toolsCompleted: completedCount,
    sourcesFound: totalSources,
    approvalPending: liveApprovals > 0,
  };
  return (
    <section
      className="run-section"
      data-run-state={segment.state}
      aria-label={turnNumber === undefined ? undefined : `${rtl ? 'جولة المحادثة' : 'Conversation turn'} ${turnNumber}`}
    >
      {user.map(e => <React.Fragment key={e.id}>{renderEntry(e)}</React.Fragment>)}
      <div className="assistant-run">
        <LiveStatus signals={liveSignals} t={t} />
        {!liveCoding&&work.length > 0 ? <ToolTimeline events={work} active={active} duration={duration}/> : !liveCoding&&active && !liveProgressEnabled() ? <div className="run-working" role="status"><span aria-hidden="true">◌</span> {t.working}</div> : null}
        {replies.map(e => <React.Fragment key={e.id}>{!e.localMessage?<LiveCodingStream enabled={liveCoding} runId={e.responseOrigin?.runId} rtl={rtl} responseText={e.text} renderResponse={(hideBody)=>e.role==='status'&&e.state==='running'?null:renderEntry({...e,bodyHidden:hideBody})}/>:renderEntry(e)}</React.Fragment>)}
        {(segment.durationMs!==null||work.some(w=>w.durationMs!==undefined))&&<details className="run-timing"><summary>{t.timingDetails}</summary><p>Turn elapsed: {duration??'not reported'}. {work.filter(w=>w.durationMs!==undefined).length} tool durations reported. Tool intervals may overlap; they are not added to turn time.</p>{work.filter(w=>w.durationMs!==undefined).slice(0,100).map(w=><p key={w.invocationId}>{w.title}: {formatRunDuration(w.durationMs!)}</p>)}</details>}
      </div>
    </section>
  );
}
const MemoRunSection = React.memo(RunSection, (a,b) => a.turnNumber===b.turnNumber && a.liveCoding===b.liveCoding && a.rtl===b.rtl && a.t===b.t && a.renderRevision===b.renderRevision && a.liveApprovals===b.liveApprovals && a.segment.state===b.segment.state && a.segment.entries.length===b.segment.entries.length && a.segment.entries.every((e,i)=>e===b.segment.entries[i]));

export function MessageArticle({
  t,
  turn,
  copiedKey,
  onCopy,
  onRetry,
  responseActions,
}: {
  t: T;
  turn: ArticleTurn;
  copiedKey: string | null;
  onCopy: (text: string, key: string) => void;
  /** Existing turn-retry action; offered only on failed turns. */
  onRetry?: () => void;
  responseActions?: React.ReactNode;
}): React.ReactElement {
  const showState = !QUIET_STATES.has(turn.state);
  const footed =
    showState ||
    copiedKey === turn.id ||
    (turn.state === 'failed' && onRetry !== undefined);
  if (turn.role === 'status') {
    return (
      <article className="msg status" data-turn-id={turn.id}>
        <p className="msg-status" dir="auto">
          {truncateArticleText(turn.text)}
        </p>
      </article>
    );
  }
  if (turn.role === 'user') {
    return (
      <article className="msg user" data-turn-id={turn.id}>
        <div className="user-bubble">
          <BidiText text={truncateArticleText(turn.text)}/>
        </div>
        <div className={footed ? 'msg-foot show' : 'msg-foot'}>
          {showState && (
            <span className="msg-state" title={turn.state}>
              {turn.state}
            </span>
          )}
          <button
            className="msg-copy"
            aria-label={t.copyMessage}
            title={t.copyMessage}
            onClick={() => onCopy(turn.text, turn.id)}
          >
            <Icon name={copiedKey === turn.id ? 'check' : 'copy'} size={14} />
          </button>
          {turn.state === 'failed' && onRetry !== undefined && (
            <button type="button" className="msg-retry" onClick={onRetry}>
              {t.retry}
            </button>
          )}
        </div>
      </article>
    );
  }
  // Streaming caret (W09): a static bar on the live paragraph — presence,
  // never progress. No fake percentages, no animated theatrics.
  const streaming = turn.state === 'streaming';
  return (
    <article
      className={streaming ? 'msg assistant streaming' : 'msg assistant'}
      data-turn-id={turn.id}
      tabIndex={responseActions === undefined ? undefined : 0}
    >
      {!turn.bodyHidden&&<RichResponse text={turn.text} messageId={turn.id} streaming={streaming} sources={turn.work?.flatMap(w=>w.sources??extractToolReceiptFacts(w,w.invocationId).sources.map(s=>({id:s.id,url:s.url,...(s.title?{title:s.title}:{})} )))}/>}
      {turn.reasoningReceipt&&<details className="reasoning-receipt"><summary>Thinking request · {turn.reasoningReceipt.sentNativeValue??'Provider default'}</summary><p>{turn.reasoningReceipt.modelId} · {turn.reasoningReceipt.acknowledged?'Request acknowledged':'Submission not acknowledged'} · this turn</p><p>Requested: {turn.reasoningReceipt.requested.mode==='native'?turn.reasoningReceipt.requested.nativeValue:'Provider default'}. Sent: {turn.reasoningReceipt.sentNativeValue??'per-turn override omitted'}. Effective: {turn.reasoningReceipt.effectiveNativeValue??'not reported'}.</p></details>}
      <div className={footed ? 'msg-foot show' : 'msg-foot'}>
        {showState && (
          <span className="msg-state" title={turn.state}>
            {turn.state}
          </span>
        )}
        <button
          className="msg-copy"
          aria-label={t.copyMessage}
          title={t.copyMessage}
          onClick={() => onCopy(turn.text, turn.id)}
        >
          <Icon name={copiedKey === turn.id ? 'check' : 'copy'} size={14} />
        </button>
        {responseActions}
        {turn.state === 'failed' && onRetry !== undefined && (
          <button type="button" className="msg-retry" onClick={onRetry}>
            {t.retry}
          </button>
        )}
      </div>
    </article>
  );
}

/** Conversation hit prepared by Shell: stable ID plus an owner caption. */
export interface SearchConvHit {
  readonly id: string;
  readonly title: string;
  readonly archived: boolean;
  readonly owner: string;
}

/** Pure keyboard mapping for the search dialog list (unit-tested without a
 * DOM; the component below only wires its result to focus/selection). */
export function moveSearchActive(
  active: number,
  count: number,
  key: string,
): number {
  if (count <= 0) {
    return -1;
  }
  if (key === 'ArrowDown') {
    return active < 0 ? 0 : (active + 1) % count;
  }
  if (key === 'ArrowUp') {
    return active < 0 ? count - 1 : (active - 1 + count) % count;
  }
  if (key === 'Home') {
    return 0;
  }
  if (key === 'End') {
    return count - 1;
  }
  return active;
}

/** Native cancellation is an ordinary dismissal; other failures stay visible. */
export function savedSearchError(error: unknown): string {
  const message = String(error);
  return /\bNATIVE_SEARCH_CANCELLED$/.test(message) ? '' : message;
}

/** Project/conversation finder dialog (V2 §16). Exported for render tests;
 * navigation stays owned by Shell callbacks carrying stable registry IDs.
 * Searching alone never creates, opens, or sends on a host session. */
export function SearchDialog({
  onSearchSavedText,
  savedTextBusy=false,
  savedTextError='',
  t,
  query,
  onQuery,
  projectHits,
  convHits,
  recentProjects,
  recentConvs,
  onOpenProject,
  onOpenConv,
  onNewChat,
  onAddProject,
  onClose,
  triggerKey,
}: {
  t: T;
  query: string;
  onQuery: (q: string) => void;
  onSearchSavedText?:()=>void;
  savedTextBusy?:boolean;
  savedTextError?:string;
  projectHits: readonly ProjectEntry[];
  convHits: readonly SearchConvHit[];
  recentProjects: readonly ProjectEntry[];
  recentConvs: readonly SearchConvHit[];
  onOpenProject: (id: string) => void;
  onOpenConv: (id: string) => void;
  onNewChat: () => void;
  onAddProject: () => void;
  onClose: () => void;
  triggerKey: string;
}): React.ReactElement {
  interface Row {
    readonly kind: 'project' | 'conv';
    readonly id: string;
    readonly title: string;
    readonly sub: string;
  }
  const trimmed = query.trim();
  const rows: readonly Row[] =
    trimmed === ''
      ? [
          ...recentProjects.map(
            (p): Row => ({
              kind: 'project',
              id: p.id,
              title: p.label,
              sub: p.windowsPath,
            }),
          ),
          ...recentConvs.map(
            (c): Row => ({
              kind: 'conv',
              id: c.id,
              title: c.title,
              sub: c.archived ? `${c.owner} · ${t.archive}` : c.owner,
            }),
          ),
        ]
      : [
          ...projectHits.map(
            (p): Row => ({
              kind: 'project',
              id: p.id,
              title: p.label,
              sub: p.windowsPath,
            }),
          ),
          ...convHits.map(
            (c): Row => ({
              kind: 'conv',
              id: c.id,
              title: c.title,
              sub: c.archived ? `${c.owner} · ${t.archive}` : c.owner,
            }),
          ),
        ];
  const [active, setActive] = useState(-1);
  useEffect(() => {
    setActive(-1);
  }, [query]);
  const clamped =
    rows.length === 0 ? -1 : Math.min(Math.max(active, -1), rows.length - 1);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  // A disabled search button loses focus while the native authorization is
  // open. Return focus to the query when it settles, so Escape works again.
  useEffect(() => {
    if (!savedTextBusy) searchInputRef.current?.focus();
  }, [savedTextBusy]);

  // Active result scrolls into view without moving page scroll.
  useEffect(() => {
    if (clamped < 0 || typeof document === 'undefined') {
      return;
    }
    const el = document.getElementById(`search-opt-${clamped}`);
    if (el !== null && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [clamped]);

  // Outside pointerdown dismisses this transient view; the underlying click
  // must not fall through to Send or project switching, so dismissal runs
  // on pointerdown capture before any click dispatches.
  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      const pop = panelRef.current;
      const target = e.target as Node | null;
      const trigger =
        typeof document !== 'undefined'
          ? document.querySelector(`[data-trigger-key="${triggerKey}"]`)
          : null;
      if (
        pop !== null &&
        target !== null &&
        !pop.contains(target) &&
        !(trigger instanceof Node && trigger.contains(target))
      ) {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [onClose, triggerKey]);

  // Focus returns to the search trigger when it still exists.
  useEffect(() => {
    return () => {
      const trigger =
        typeof document !== 'undefined'
          ? document.querySelector(`[data-trigger-key="${triggerKey}"]`)
          : null;
      if (trigger instanceof HTMLElement && document.contains(trigger)) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, [triggerKey]);

  function openRow(row: Row): void {
    if (row.kind === 'project') {
      onOpenProject(row.id);
    } else {
      onOpenConv(row.id);
    }
  }

  function onKey(e: React.KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    // Row buttons keep native Enter/Space; list keys live on the input.
    if ((e.target as HTMLElement | null)?.tagName !== 'INPUT') {
      return;
    }
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if (
      e.key === 'ArrowDown' ||
      e.key === 'ArrowUp' ||
      e.key === 'Home' ||
      e.key === 'End'
    ) {
      e.preventDefault();
      setActive(moveSearchActive(clamped, rows.length, e.key));
    } else if (e.key === 'Enter') {
      const row = rows[clamped];
      if (row !== undefined) {
        e.preventDefault();
        openRow(row);
      }
    }
  }

  const emptyQuery = trimmed === '';
  const projRows = rows
    .map((row, i) => ({ row, i }))
    .filter(({ row }) => row.kind === 'project');
  const convRows = rows
    .map((row, i) => ({ row, i }))
    .filter(({ row }) => row.kind === 'conv');
  function group(
    label: string,
    items: ReadonlyArray<{ row: Row; i: number }>,
  ): React.ReactElement | null {
    if (items.length === 0) {
      return null;
    }
    return (
      <div key={label}>
        <p className="search-group-label">{label}</p>
        <ul
          role="listbox"
          aria-label={label}
          style={{ listStyle: 'none', margin: 0, padding: 0 }}
        >
          {items.map(({ row, i }) => (
            <li
              key={`${row.kind}:${row.id}`}
              role="option"
              id={`search-opt-${i}`}
              aria-selected={i === clamped}
            >
              <button
                className="search-row"
                data-active={i === clamped}
                tabIndex={-1}
                title={row.title}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onClick={() => openRow(row)}
              >
                <span className="conv-glyph" aria-hidden="true">
                  <Icon
                    name={row.kind === 'project' ? 'folder' : 'message'}
                    size={14}
                  />
                </span>
                <span className="search-row-main">{row.title}</span>
                <span className="search-row-sub">{row.sub}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <OverlayLayer>
      <div
        ref={panelRef}
        role="dialog"
        aria-label={t.searchProjects}
        className="search-dialog"
        onKeyDown={onKey}
      >
        <div className="search-dialog-bar">
          <Icon name="search" />
          <input
            className="search-dialog-input"
            ref={searchInputRef}
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls="search-listbox"
            aria-activedescendant={
              clamped >= 0 ? `search-opt-${clamped}` : undefined
            }
            aria-label={t.searchProjects}
            autoFocus
            value={query}
            placeholder={t.searchProjects}
            onChange={(e) => onQuery(e.target.value)}
          />
          <span className="search-dialog-hint" aria-hidden="true">
            Esc
          </span>
        </div>
        {onSearchSavedText && <div className="search-empty-actions">
          <Button small disabled={!trimmed||savedTextBusy} onClick={onSearchSavedText}>{t.searchSavedText}</Button>
          <span role="status">{savedTextError||t.searchSavedTextHint}</span>
        </div>}
        <div className="search-dialog-results" id="search-listbox">
          {rows.length === 0 ? (
            <div className="search-empty">
              <p role="status">{emptyQuery ? t.noProject : t.noResults}</p>
              {!emptyQuery && (
                <div className="search-empty-actions">
                  <Button small onClick={onNewChat}>
                    {t.newChat}
                  </Button>
                  <Button small onClick={onAddProject}>
                    {t.addProject}
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <>
              {group(t.projects, projRows)}
              {group(t.conversations, convRows)}
            </>
          )}
        </div>
      </div>
    </OverlayLayer>
  );
}

/**
 * beta.13.1 (F03): conversation-scoped errors. Every banner state is a map
 * keyed by owner — a committed conversation id, or '' for the ephemeral
 * draft surface. Late async results update only their own owner; switching
 * chats can never show one chat's failure on another.
 */
function setOwnedError(
  set: React.Dispatch<React.SetStateAction<Readonly<Record<string, string>>>>,
  owner: string | null,
  text: string | null,
): void {
  set((prev) => {
    const key = owner ?? '';
    if (text === null ? !(key in prev) : prev[key] === text) return prev;
    const next = { ...prev };
    if (text === null) delete next[key];
    else next[key] = text;
    return next;
  });
}

function isTurnEvent(payload: unknown): payload is
  | {type:'reasoning';sessionId:string;receipt:ReasoningReceipt}
  | { type: 'tool'; sessionId: string; activity: import('@muse-code-desktop/shared-contracts').ToolActivity }
  | { type: 'delta'; sessionId: string; text: string }
  | { type: 'done'; sessionId: string; turnId: string; text: string }
  | { type: 'failed'; sessionId: string; code: string; message: string }
  | { type: 'stopped'; sessionId: string; turnId: string }
  | { type: 'eco'; sessionId: string; event: unknown }
  | { type: 'approval:requested'; sessionId: string; approval: ApprovalPrompt }
  | {
      type: 'approval:resolved';
      sessionId: string;
      approvalId: string;
      choiceId: string;
    } {
  if (typeof payload !== 'object' || payload === null) return false;
  const t = (payload as { type?: unknown }).type;
  return (
    t === 'reasoning' ||
    t === 'tool' ||
    t === 'delta' ||
    t === 'done' ||
    t === 'failed' ||
    t === 'stopped' ||
    t === 'eco' ||
    t === 'approval:requested' ||
    t === 'approval:resolved'
  );
}

