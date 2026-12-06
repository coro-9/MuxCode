import { packagedDesktopParameter } from './plugins/desktop-native.js';
import { publisherOAuth } from './plugins/registration.js';
import { registerAutomaticUpdateIpc } from "./app-update-ipc.js";
import { createPublisherInstalledUpdateControllerAsync, type WindowsInstalledUpdateProvisioning } from './installed-update-runtime.js';
import { createAutomaticUpdateDriver, type AutomaticUpdateDriver } from './update-auto.js';
import { deriveInstalledUpdateProvisioningAsync } from './update-provisioning.js';
import { isAuthorityStartupPhase, type AuthorityStartupPhase } from './windows-protected-update-authority.js';
import { createManualUpdateDownloads, installedManualDownloads } from './manual-update.js';
import { MainInstalledUpdateBarrier } from './installed-update-barrier.js';
import {MessageFiles} from './message-files.js';
import {messageFileAction,exportResponseAction} from './message-file-actions.js';
import {registryCommit as messageFileCommit} from './providers/secure-ipc.js';
import {TrustedConversationAuthority} from './trusted-conversation-authority.js';
import {TrustedCrossFiles} from './trusted-cross-files.js';
import {conversationAuthorityIpc} from './trusted-conversation-ipc.js';
import {RetainedDisclosure} from './retained-disclosure.js';
import {nativeConversationSurface} from './native-conversation-surface.js';
import {observeMediaEscape} from './media-escape.js';
import {pdfService} from './pdf-service.js';
import { devWindowTitle,desktopAppVersion } from './dev-identity.js';
import { inspectReleaseFacts } from './release-facts.js';
import {registerPdfScheme} from './pdf-service.js';
registerPdfScheme();
import { quitNeedsConfirmation } from './quit-guard.js';
import { AttachmentStore } from './attachments.js';
import { PersonalAttachments } from './personal/attachments.js';
import { pickAttachmentFiles } from './attachment-picker.js';
// Zone C entry: BrowserWindow with locked-down webPreferences (campaign §9).
// No Node in the renderer; all privilege stays in main-process services.
//
// Launch order is load-bearing:
//   1. Squirrel installer events (handled + quit before anything else, so an
//      installer launch never boots a window or reopens the app);
//   2. single-instance lock (second launch focuses the running window);
//   3. services + one main window. Healthy launches open the main window
//      directly — there is no bootstrap/splash window in this codebase.

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  nativeImage,
  shell,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  Tray,
} from 'electron';
import { readFileSync, mkdirSync, existsSync, writeFileSync, copyFileSync } from 'node:fs';
import { homedir } from 'node:os';
import type { WebContents } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonStore } from '@muse-code-desktop/persistence';
import { isAllowedExternalUrl, isAllowedWebUrl, registerAuthHost } from '@muse-code-desktop/shared-contracts/safety';
import type {
  AppPreferences,
  AuthEvent,
  TurnEvent,
} from '@muse-code-desktop/shared-contracts';
import {
  defaultPreferences,
  validatePreferences,
} from '@muse-code-desktop/domain/preferences';
import {
  blankRegistry,
  validateRegistry,
  addProject,
  type ProjectRegistry,
} from '@muse-code-desktop/domain/projects';
import { openProjectRegistry } from './project-registry-store.js';
import {
  defaultProfile,
  migrateProfile,
  type LocalProfile,
} from '@muse-code-desktop/domain/profile';
import { sweepStagedAvatars } from './avatar-assets.js';
import { registerIpcHandlers, type NativeDeps } from './ipc.js';
import {terminalTasks} from './terminal-tasks.js';
import { ProviderCoordinator, ProviderFault } from './providers/core.js';
import { MuseProvider, ecoMcpServersForSession } from './providers/muse.js';
import { EcoBridge } from './providers/eco-bridge.js';
import { TrustedEcoExecutor } from './muxboost/eco-executor.js';
import { registerProviderIpc } from './providers/ipc.js';
import { PluginStore } from './plugins/store.js';
import { isPluginConnectorId, pluginModelTool } from '@muse-code-desktop/shared-contracts';
import { connectorWriteAllowed } from './personal/capability-admission.js';
import { registerPluginIpc } from './plugins/ipc.js';
import { LocalToolSetupManager } from './plugins/setup.js';
import { createElectronVault, createMemoryVault, loadElectronSafeStorage } from './plugins/vault.js';
import { createConnectorReadAccess } from './connector-tools.js';
import { RuntimeRegistry } from './providers/runtime-registry.js';
import { secureIpc } from './providers/secure-ipc.js';
import { PRODUCT_NAME, WINDOWS_APP_ID } from './identity.js';
import {
  chooseDataRoot,
  recordDataCompatibility,
} from './data-compatibility.js';
import { canonicalizeWindowsPath, classifyWindowsPath } from '@muse-code-desktop/path-mapper';
import { runCapture, resolveNativeMuseTarget, configureDevelopmentMuseRuntime } from './muse-target.js';
import { checkWindowsSandbox, nativeRestrictedServeArgs } from '@muse-code-desktop/runtime-manager';
import {MuseBundledSkills} from './providers/muse-bundled-skills.js';
import {resolveEcoMcpHelper} from './eco-helper.js';
import {INTERNAL_DEV_BUILD} from './dev-identity.js';
import {
  decideClose,
  migrateMuxCodeLoginItem,
  isTraySupported,
  noWork,
  notifyContent,
  routeNotify,
  shouldHideOnClose,
} from './native-settings.js';
import {
  chromeModeFor,
  chromeWindowOptions,
  paletteFor,
} from './window-chrome.js';
import { HostService, ecoSessionMcpServers } from './host-service.js';
import { ecoSessionCapabilitiesFromEnv } from './eco-tool-subset.js';
import {
  emitAdaptiveSavingsDecision,
  resolveAdaptiveEcoCapabilities,
  SAVINGS_BUNDLE_CAPABILITIES,
} from './savings-decision.js';
import { JevSavingsProvider } from './jev-savings-provider.js';
import { JevCredentials } from './jev-credentials.js';
import { registerJevIpc } from './jev-ipc.js';
import { conversationOperation } from './conversation-operation.js';
import { createCodexEcoToolsHost } from './codex-eco-tools.js';
import { createHash, randomUUID } from 'node:crypto';
import { AuthService } from './auth-service.js';
import {
  defaultSpawnUpdateExe,
  ensureInstalledPresentation,
  ensureInstalledPresentationAsync,
  handleSquirrelStartup,
} from './squirrel-startup.js';
import { restoreWindowState, saveWindowState } from './window-state.js';
import { ClosePersistence } from './close-persistence.js';
import { installTextContextMenu } from './text-context-menu.js';
import { startupMark, startupMetricsDirectory } from './startup-metrics.js';
import { registerMuxBoost } from './muxboost/ipc.js';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './muxbot/store.js';
import { MuxBotRunner } from './muxbot/runner.js';
import { MuxBotCoordinatorPort } from './muxbot/coordinator-port.js';
import { registerMuxBot, createMuxBotInvoker } from './muxbot/ipc.js';
import { providerFactsFromConnection } from './muxbot/catalog.js';
import { MuxCapabilityService } from './muxbot/capability.js';
import { BUILT_IN_TRADING_POLICY } from '../shared/built-in-trading-policy.js';
import type { MuxBotLocalPort } from './muxbot/invoker.js';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './personal/store.js';
import { PersonalAgentRuntime } from './personal/runtime.js';
import { createWorkspaceViewer } from './plugins/workspace-viewer.js';
import { isWorkspaceConnector } from '@muse-code-desktop/shared-contracts';
import { personalWorkspaceMail } from './plugins/workspace-policy.js';
import { createPersonalMailReader } from './personal/mail.js';
import { createPersonalWebTools } from './personal/web.js';
import { createPersonalLocalFiles } from './personal/local-files.js';
import { PersonalScheduler } from './personal/scheduler.js';
import { registerPersonal } from './personal/ipc.js';
import { StudioPersonalReports } from './personal/studio-reports.js';
import { PersonalFileWatches } from './personal/file-watch.js';
import { CodingPersonalNotices } from './personal/coding-notices.js';
import { PersonalChannels } from './personal/channels/runner.js';
import { personalProviderFacts } from './personal/catalog.js';
import { isPersonalProviderId } from '../personal/contracts.js';
import { CopilotMuxBoostTools, createCopilotSavingsResolver } from './muxboost/copilot-tools.js';
import { AcpMuxBoostTools } from './muxboost/acp-tools.js';
import { resolveWorkerScope } from './muxboost/provider-scope.js';
import { REVIEW_BUILD } from './muxboost/review-entitlement.js';
import { registerReviewGithub } from './muxboost/review-github.js';
import { registerInspect } from './muxboost/inspect.js';
import { offlinePortabilityProof } from './providers/offline-portability.js';

// 1. Squirrel install/update/uninstall launches quit here, before the lock,
//    before any window, before every service.
const portabilityArg = process.argv.find(arg => arg.startsWith('--muxcode-offline-portability='));
// Dev/qualification affordance: `--muxbot` boots the renderer straight into
// the isolated MuxBot mode (same UI transition as the mode switch; no
// sessions, jobs or providers are started by it). Default stays MuxCode.
const muxbotBootArg = process.argv.includes('--muxbot');
// Squirrel first-run launches belong to the install lifecycle; the automatic
// update check is suppressed for that launch only (the next normal launch
// performs it). This is a normal boot, not an installer event.
const squirrelFirstRun = process.argv.includes('--squirrel-firstrun');
const squirrelEvent = portabilityArg ? false : handleSquirrelStartup({
  argv: process.argv,
  platform: process.platform,
  execPath: process.execPath,
  spawnUpdateExe: defaultSpawnUpdateExe,
  migrateIdentity: () => {
    if (migrateMuxCodeLoginItem(app, process.platform) === 'attention')
      throw new Error('STARTUP_MIGRATION_ATTENTION');
  },
  quit: () => app.quit(),
});
if (portabilityArg) {
  if (REVIEW_BUILD) void offlinePortabilityProof(app, portabilityArg.slice('--muxcode-offline-portability='.length));
  else app.exit(1);
} else if (squirrelEvent) {
  // Nothing else in this module may run on an installer launch.
} else {
  try {
    const compatibility = chooseDataRoot(app.getPath('appData'));
    startupMark('data-root-selected');
    mkdirSync(compatibility.root, { recursive: true });
    app.setName(PRODUCT_NAME);
    app.setPath('userData', compatibility.root);
    app.setPath('sessionData', compatibility.root);
    startupMetricsDirectory(compatibility.root);
    if (process.platform === 'win32') app.setAppUserModelId(WINDOWS_APP_ID);
    if (!app.requestSingleInstanceLock()) app.quit();
    else {
      recordDataCompatibility(compatibility);
      startApp();
    }
  } catch {
    dialog.showErrorBox(
      'MuxCode data needs attention',
      'Saved app data could not be opened safely. Existing files were preserved. Resolve conflicting or inaccessible app data roots before trying again.',
    );
    app.quit();
  }
}

// ESM has no __dirname: derive the packaged-main directory explicitly so
// preload and renderer paths resolve identically bundled or unpacked.
const here = dirname(fileURLToPath(import.meta.url));

let mainWindow: BrowserWindow | null = null;
let requestAppQuit: (() => void) | null = null;

/** Single process-lifetime tray (UX4-03): created on first hide-to-tray,
 * destroyed on real quit. Never duplicated across hide/show cycles. */
let tray: Tray | null = null;

/** Latest renderer work snapshot for the close guard (UX3-09). Null until
 * IPC registration; unknown snapshots ask instead of assuming idle. */
let closeGuard:
  | (() => {
      known: boolean;
      work: {
        running: boolean;
        approvalPending: boolean;
        pendingSend: boolean;
      };
    })
  | null = null;

/**
 * Muse-styled close confirmation (UX4-02). forceQuit bypasses the guard
 * after the renderer confirms quit (or Tray requests a real quit);
 * pendingCloseResolve answers the in-flight modal exactly once. A crashed
 * renderer clears the pending slot so close stays possible.
 */
let forceQuit = false;
let pendingCloseResolve: ((quit: boolean) => void) | null = null;

/** Last-resort native dialog: only when the renderer cannot present the
 * Muse modal (destroyed webContents). Never the product flow. */
function nativeCloseFallback(active: boolean): boolean {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    return !active;
  }
  if (mainWindow.webContents.isCrashed()) {
    // The save barrier cannot acknowledge a dead renderer. Recover the trusted
    // local UI by explicit choice, then let normal save/quit run; never treat a
    // renderer crash as permission to bypass persistence or stop host work.
    const recover = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning', buttons: ['Reload MuxCode', 'Keep open'], defaultId: 0, cancelId: 1,
      title: 'MuxCode', message: 'The window renderer stopped',
      detail: 'Reload the window to recover saved drafts and use the normal quit controls. Host work and saved history remain available; unsaved renderer changes may need recovery.',
    });
    if (recover === 0) mainWindow.webContents.reload();
    return false;
  }
  const choice = dialog.showMessageBoxSync(mainWindow, {
    type: 'question',
    buttons: active
      ? ['Return to MuxCode', 'Stop work and quit']
      : ['Quit', 'Cancel'],
    defaultId: active ? 0 : 1,
    cancelId: active ? 0 : 1,
    title: 'MuxCode',
    message: active ? 'Work is still active' : 'Quit MuxCode?',
    detail: active
      ? 'A response is running or waiting for approval. Returning keeps it alive; quitting stops it now. Projects, drafts, and history are kept either way.'
      : 'Projects, drafts, and history are kept.',
  });
  return active ? choice === 1 : choice === 0;
}

function emitToRenderer(
  channel: 'turn:event' | 'auth:event' | 'terminal:changed',
  payload: TurnEvent | AuthEvent | {conversationId:string},
): void {
  mainWindow?.webContents.send(channel, payload);
}

interface PrefsFile {
  readonly version: 1;
  readonly prefs: AppPreferences;
}

interface RegistryFile {
  readonly version: 1;
  readonly registry: ProjectRegistry;
}

function startApp(): void {
  if(!app.isPackaged)configureDevelopmentMuseRuntime(join(app.getAppPath(),'..','..','.dev','MUSE_RUNTIME_SELECTION.json'));
  app.on('second-instance', () => {
    if (mainWindow) {
      // A hidden (background-mode) window must come back, not stay hidden.
      if (!mainWindow.isVisible()) mainWindow.show();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // Canonical composition root: service singletons live here so bundlers
  // keep them (previously tree-shaken for lack of importers).
  const hostService = new HostService();
  // Restricted native lanes: extra `muse serve` processes spawned with
  // --disable-shell --disable-write AND an app-owned HOME whose settings.json
  // pins `run.toolset` to the role's allowed native catalog. The toolset is
  // a host-lifetime construction parameter (nothing on the session wire can
  // narrow it), so each distinct toolset gets its own lazily-spawned host.
  // Role-scoped MuxBot sessions (Trading researcher/reviewer) open ONLY on
  // a lane matching their compiled nativeToolset; all are stopped on quit.
  const restrictedMuseLanes = new Map<string, { host: HostService; starting: Promise<HostService> | null; home: string }>();
  const materializeRestrictedMuseHome = (home: string, toolset: readonly string[]): void => {
    // App-owned HOME → config = <home>/.config/muse, data = <home>/.local/
    // share/muse. The settings file is the supported surface that narrows
    // the native tool catalog for every session this host serves.
    const cfg = join(home, '.config', 'muse');
    mkdirSync(cfg, { recursive: true });
    writeFileSync(join(cfg, 'settings.json'), JSON.stringify({ schema_version: 1, run: { toolset: [...toolset] } }), 'utf8');
    // Provider auth: the host reads credentials from its own config root —
    // copy the user's auth.json (same-machine file copy; never logged,
    // never leaves the machine). Refresh on every spawn so re-login lands.
    const realCfg = process.env.XDG_CONFIG_HOME
      ? join(process.env.XDG_CONFIG_HOME, 'muse')
      : join(homedir(), '.config', 'muse');
    const auth = join(realCfg, 'auth.json');
    if (existsSync(auth)) copyFileSync(auth, join(cfg, 'auth.json'));
  };
  const userData = app.getPath('userData');
  const authService = new AuthService({
    stateDir: userData,
    emit: (event: AuthEvent) => emitToRenderer('auth:event', event),
    openBrowser: async (url: string) => {
      // Double-gated: domain allowlist (exact official host) + shell gate.
      if (!isAllowedExternalUrl(url)) return;
      await shell.openExternal(url);
    },
  });

  // Durable startup state: versioned prefs + project registry in the
  // established userData location (never moved). Atomic writes, corrupt
  // files quarantined with defaults — never deleted projects.
  const prefsStore = new JsonStore<PrefsFile>(
    join(userData, 'preferences.json'),
    {
      version: 1,
      prefs: defaultPreferences(),
    },
  );
  const loadPrefs = async (): Promise<AppPreferences> => {
    try {
      return validatePreferences((await prefsStore.load()).data.prefs);
    } catch {
      return defaultPreferences();
    }
  };
  let updateDataRevision = 0;
  let updatePersistencePending = 0;
  const savePrefs = async (prefs: AppPreferences): Promise<void> => {
    updateDataRevision++; updatePersistencePending++;
    try { await prefsStore.save({ version: 1, prefs: validatePreferences(prefs) }); }
    finally { updatePersistencePending--; }
  };
  const registryStore = new JsonStore<RegistryFile>(
    join(userData, 'projects.json'),
    {
      version: 1,
      registry: blankRegistry(),
    },
  );
  const registryAccess = openProjectRegistry(registryStore);
  const loadRegistry = async (): Promise<ProjectRegistry> => (await registryAccess).loadRegistry();
  const saveRegistry = async (reg: ProjectRegistry): Promise<void> => {
    updateDataRevision++; updatePersistencePending++;
    try { await (await registryAccess).saveRegistry(reg); }
    finally { updatePersistencePending--; }
  };

  // Local profile: versioned non-secret personalization in its own file,
  // following the existing atomic-write pattern. Corrupt profile data
  // recovers this section only — auth, projects, and prefs are untouched.
  const profileStore = new JsonStore<{ version: 1; profile: LocalProfile }>(
    join(userData, 'profile.json'),
    { version: 1, profile: defaultProfile() },
  );
  const loadProfile = async (): Promise<LocalProfile> => {
    try {
      return migrateProfile((await profileStore.load()).data.profile);
    } catch {
      return defaultProfile();
    }
  };
  const saveProfile = async (profile: LocalProfile): Promise<void> => {
    await profileStore.save({ version: 1, profile: migrateProfile(profile) });
  };
  // App-owned avatar/banner assets; cancelled staging temps are eligible for
  // bounded cleanup at startup (never the user's original files).
  const avatarDir = join(userData, 'avatars');
  const bannerDir = join(userData, 'banners');
  try {
    sweepStagedAvatars(avatarDir);
    sweepStagedAvatars(bannerDir);
  } catch {
    // Best-effort sweep; staging still works regardless.
  }

  app
    .whenReady()
    .then(() => {
      startupMark('electron-ready');
      // One app-owned anti-suspend blocker id (§26); created/released only
      // here so renders and tool events can never leak one per event.
      let antiSuspendId: number | null = null;
      const nativeDeps: NativeDeps = {
        platform: process.platform,
        app,
        showNotification: (title, body, silent) => {
          try {
            const note = new Notification({
              title,
              body,
              silent,
              // MUX-03 official logo v1, 48px notification asset.
              icon: join(app.getAppPath(), 'assets', 'muxcode-notification-48.png'),
            });
            note.on('click', () => {
              // Safe fallback: focus the existing window. Conversation
              // routing stays renderer-side (no new session, no injection).
              if (mainWindow !== null && !mainWindow.isDestroyed()) {
                if (mainWindow.isMinimized()) mainWindow.restore();
                mainWindow.focus();
              }
            });
            note.show();
          } catch {
            // 'Request submitted to Windows' is never claimed: a throw
            // here means no banner exists.
          }
        },
        powerSupported:
          process.platform === 'win32' ||
          process.platform === 'darwin' ||
          process.platform === 'linux',
        readAcPower: () => {
          // Unknown means null — never assume AC (§26).
          try {
            const onBattery: unknown = powerMonitor.onBatteryPower;
            if (onBattery === true) return false;
            if (onBattery === false) return true;
            return null;
          } catch {
            return null;
          }
        },
        setAntiSuspend: (want) => {
          try {
            if (want && antiSuspendId === null) {
              // prevent-app-suspension only: the screen may still turn off.
              antiSuspendId = powerSaveBlocker.start('prevent-app-suspension');
            } else if (!want && antiSuspendId !== null) {
              powerSaveBlocker.stop(antiSuspendId);
              antiSuspendId = null;
            }
          } catch {
            antiSuspendId = null;
          }
        },
      };
      const providers = new ProviderCoordinator();
      // Lazily bring a restricted native host up per toolset key. Same
      // exe/sandbox decision as the main host plus --disable-shell
      // --disable-write; the app-owned HOME pins settings.run.toolset to
      // the role's allowed native catalog. A failed start is a hard fault
      // — never a silent fallback to the unrestricted host.
      const ensureRestrictedMuseHost = (toolset: readonly string[]): Promise<HostService> => {
        const key = [...toolset].sort().join(' ');
        let lane = restrictedMuseLanes.get(key);
        if (lane === undefined) {
          const host = new HostService();
          // Every restricted-host session is MuxBot-owned: forward approval
          // facts straight into the adapter turn sink (never the renderer).
          host.setApprovalSink({
            requested: (sessionId, approval) => providers.adapter('muse').approvalRequested?.(sessionId, approval),
            resolved: (sessionId, approvalId) => providers.adapter('muse').approvalResolved?.(sessionId, approvalId),
          });
          // Allocate the catalog's home once. Map size may grow before a
          // stopped lane restarts; recomputing it would reuse another lane's
          // mutable settings/auth directory and cross native-tool catalogs.
          lane = { host, starting: null, home: join(userData, 'muse-restricted', `lane-${restrictedMuseLanes.size + 1}`) };
          restrictedMuseLanes.set(key, lane);
        }
        if (lane.host.getStatus().state === 'ready') return Promise.resolve(lane.host);
        if (lane.starting === null) {
          const home = lane.home;
          const attempt = (async () => {
            materializeRestrictedMuseHome(home, toolset);
            const native = await resolveNativeMuseTarget();
            if (!native) throw new Error('NATIVE_NOT_INSTALLED');
            const serve = nativeRestrictedServeArgs(native.museExe, checkWindowsSandbox(native.museExe));
            const status = await lane.host.start({
              exe: serve.exe,
              args: serve.args,
              museHome: home,
              workspace: userData,
              distro: undefined,
            });
            if (status.state !== 'ready') throw new Error(`RESTRICTED_HOST_NOT_READY:${status.diagnosticsCode ?? status.state}`);
            return lane.host;
          })();
          lane.starting = attempt;
          // Clear only after the attempt settles so concurrent role sessions
          // share ONE spawn; a failure retries cleanly on the next call.
          const clearStarting = () => { if (lane !== undefined && lane.starting === attempt) lane.starting = null; };
          // Observe both outcomes without creating an unhandled rejecting
          // finally-promise. The original startup failure still reaches its
          // caller and never substitutes the unrestricted host.
          void attempt.then(clearStarting, clearStarting);
        }
        return lane.starting;
      };
      const museProvider = new MuseProvider(
        hostService,
        authService,
        async (windowsPath) => {
          // Native transport: the canonical Windows path goes to the host
          // directly. Drive-absolute inputs only; anything else fails closed.
          if (classifyWindowsPath(windowsPath) !== 'drive') {
            throw new Error('SESSION_PROJECT_UNSUPPORTED');
          }
          return canonicalizeWindowsPath(windowsPath);
        },
        'muse-native',
        {
          ensure: ensureRestrictedMuseHost,
          hosts: () => [...restrictedMuseLanes.values()].map((l) => l.host),
        },
      );
      // MUX-04 connected-provider repair: the Meta provider connection
      // conjoins host readiness with auth proof, but legacy auth/host
      // transitions previously fanned out nowhere — a login through any
      // other entry point left every provider-neutral surface stale.
      // Re-evaluating here publishes one authoritative connection event
      // (through the coordinator's scoped fan-out) that Connections,
      // the picker, Skills, Usage, and Diagnostics all share.
      museProvider.configureAutoSleep(5,()=>providers.hasWork('muse'));
      let sleepPreferenceSaved = false;
      void loadPrefs().then(p=>{if(!sleepPreferenceSaved)museProvider.configureAutoSleep(p.museAutoSleepMinutes??5);});
      powerMonitor.on('resume',()=>hostService.idleActivity());
      authService.onChange(() => museProvider.changed());
      hostService.onStatusChange(() => museProvider.changed());
      const runtimes = new RuntimeRegistry(userData, join(app.getAppPath(),'assets'), id=>providers.hasWork(id)||providers.adapter(id).connection().state==='connecting', app.isPackaged?join(process.resourcesPath,'provider-engines'):join(app.getAppPath(),'provider-engines'));
      museProvider.configureSkills(new MuseBundledSkills(runtimes.skills,userData,async()=>{
        if(museProvider.connection().state!=='connected')throw new ProviderFault('unavailable','Meta Skill activation cannot be verified until Meta is connected.');
        const native=await resolveNativeMuseTarget();
        if(!native)throw new ProviderFault('unavailable','The native Meta Skill runtime is unavailable.');
        return native;
      },runCapture));
      museProvider.restoreIntent(runtimes.intent('muse'));
      providers.register(museProvider);
      providers.register(runtimes.codex);
      providers.register(runtimes.copilot);
      providers.register(runtimes.kimi);
      providers.register(runtimes.grok);
      providers.subscribe(e=>{if(e.type==='connection' && e.connection.connectionEnabled!==undefined)runtimes.rememberIntent(e.connection.providerId,e.connection.connectionEnabled,e.connection.requiresSignIn,e.connection.pendingLogoutAccountId);});
      const validSender = (
        event: import('electron').IpcMainInvokeEvent,
      ): boolean =>
        mainWindow !== null &&
        !mainWindow.isDestroyed() &&
        event.sender === mainWindow.webContents &&
        event.senderFrame === mainWindow.webContents.mainFrame;
      let releaseStartup!: () => void;
      let providerShutdown = false;
      let updateBarrier: MainInstalledUpdateBarrier | undefined;
      let updateDriver: AutomaticUpdateDriver | undefined;
      const manualDownloads=createManualUpdateDownloads(installedManualDownloads(desktopAppVersion(app.getVersion(),app.isPackaged),process.execPath));
      let updateProvisioning: Promise<WindowsInstalledUpdateProvisioning | null> | undefined;
      const updateControllerFactory = async () => {
        let lastAuthorityPhase: AuthorityStartupPhase | undefined;
        updateProvisioning = deriveInstalledUpdateProvisioningAsync({
          platform: process.platform, execPath: process.execPath, isPackaged: app.isPackaged,
          version: desktopAppVersion(app.getVersion(), app.isPackaged),
          powershellExecutable: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
          systemRoot: process.env.SystemRoot ?? 'C:\\Windows',
          reportPhase: phase => {
            lastAuthorityPhase = isAuthorityStartupPhase(phase) ? phase : undefined;
            startupMark('update-provisioning-' + phase);
          },
        }).catch(() => null);
        const provisioned = await updateProvisioning;
        startupMark(provisioned ? 'update-provisioning-ready' : 'update-provisioning-refused');
        // This is the sole controller for this automatic pass. A retry follows
        // a refused read before staging and needs a fresh native dispatch binding.
        return createPublisherInstalledUpdateControllerAsync(provisioned, updateBarrier, {},
          phase => startupMark('update-controller-' + phase), lastAuthorityPhase);
      };
      // Construction has no effects. Only startBackground begins this one pass;
      // renderer leases can neither initialize native capabilities nor poison
      // initialization before the full application is ready.
      updateDriver = createAutomaticUpdateDriver({ controller: updateControllerFactory,
        running: () => updateBarrier?.actionable() === true });
      updateDriver.subscribe(state => {
        startupMark('update-state-' + state.state + ('reason' in state ? '-' + state.reason : ''));
        manualDownloads.automaticStatus(state);
      });
      let startupFallback: ReturnType<typeof setTimeout> | undefined;
      const startupReady = new Promise<void>(resolve => { releaseStartup = resolve; });
      const baseGuardedIpc = secureIpc(ipcMain, validSender, async channel => {
        if ((channel.startsWith('provider:') && channel !== 'provider:list') || ['auth:status','runtime:status'].includes(channel)) {
          await startupReady;
          if (providerShutdown) throw new Error('MuxCode is closing.');
        }
      }, { enterIpc: channel => updateBarrier?.enterIpc(channel) ?? (() => {}) });
      const conversationAuthority = new TrustedConversationAuthority(loadRegistry,
        nativeConversationSurface(() => mainWindow, () => persistence.flush()), e=>validSender(e as import('electron').IpcMainInvokeEvent));
      const crossFileStore=new AttachmentStore(bytes=>!nativeImage.createFromBuffer(Buffer.from(bytes)).isEmpty(),pdfService.read);crossFileStore.init(join(userData,'attachments'));
      const crossFiles=new TrustedCrossFiles(conversationAuthority,loadRegistry,()=>crossFileStore,
        async(owner,session)=>{
          if(session==='local:'+owner)return muxBoost.localBinding(owner);
          const service=ipcApi.getProviderConversations();
          try{if(service)return service.disclosureDestination(owner,session);}catch{/* The legacy Host has a separate MAIN session registry. */}
          return ipcApi.getLegacyBinding(owner,session);
        },()=>Date.now(),new RetainedDisclosure(userData));
      const messageFiles=new MessageFiles({load:loadRegistry,save:saveRegistry,store:crossFileStore,commit:work=>messageFileCommit(baseGuardedIpc,'conv:update',work)});
      const guardedIpc = conversationAuthorityIpc(baseGuardedIpc, conversationAuthority, {load:loadRegistry,save:saveRegistry,crossFiles,messageFiles,fileAction:(e,r,check)=>messageFileAction(messageFiles,e,r,check),responseExport:(e,owner,messageId,check)=>exportResponseAction(messageFiles,e,owner,messageId,check)});
      let backgroundStarted = false;
      const startBackground = (): void => {
        if (backgroundStarted || providerShutdown) return;
        backgroundStarted = true;
        releaseStartup();
        startupMark('provider-restore-start');
        void authService.init().finally(() => startupMark('meta-init-settled')).catch(() => undefined);
        // Native installed identity rules/readback remain intact; no synchronous
        // PowerShell child can freeze first paint or the interactive shell.
        setImmediate(() => { try { migrateMuxCodeLoginItem(app, process.platform); } catch {} });
        void ensureInstalledPresentationAsync(process.execPath, process.platform).finally(() => startupMark('installed-presentation-settled')).catch(() => undefined);
        // Personal capability summaries run on a lazily-spawned restricted
        // Muse/Codex host — a cold lane measured over 4 minutes inside the
        // turn path. Warm the pooled session in background so the first
        // connector read answers in seconds. Best-effort; errors swallowed.
        // The warm is keyed to the provider 'connected' event (the create is
        // auth-gated) and is naturally idempotent — the pool binds once.
        setImmediate(() => { void personalRuntime.warmCapabilitySummaries().catch(() => undefined); });
        // Automatic update: exactly one authenticated GitHub check per launch,
        // scheduled only after startup is ready. A Squirrel first-run launch
        // belongs to the install lifecycle and skips it; the next normal
        // launch performs it. A rate-limited index can retry once after
        // GitHub's reset time within this pass.
        setImmediate(() => {
          try {
            if (squirrelFirstRun) return;
            if (app.isPackaged && process.platform==='win32') manualDownloads.begin(30_000);
            updateDriver?.begin();
          } catch { /* Update scheduling never affects application startup. */ }
        });
        providers.subscribe((e) => {
          if (e.type === 'connection' && e.connection.state === 'connected')
            void personalRuntime.warmCapabilitySummaries().catch(() => undefined);
        });
      };
      registerAutomaticUpdateIpc(guardedIpc, validSender, updateDriver);
      let manualSequence=0;
      manualDownloads.subscribe(state=>{
        manualSequence++;
        if(mainWindow && !mainWindow.isDestroyed())mainWindow.webContents.mainFrame.send('app-update:manual-changed',{sequence:manualSequence,state});
      });
      guardedIpc.handle('app-update:manual-status',(event,...args:unknown[])=>{
        if(args.length || !validSender(event))throw Error('UPDATE_REQUEST');
        return {sequence:manualSequence,state:manualDownloads.state()};
      });
      guardedIpc.handle('app-update:download-installer',async(event,...args:unknown[])=>{
        if(args.length || !validSender(event) || !mainWindow || providerShutdown)throw Error('UPDATE_REQUEST');
        const parent=mainWindow,lifetime=new AbortController(),stop=()=>lifetime.abort();
        const current=()=>!lifetime.signal.aborted && !providerShutdown && !parent.isDestroyed() && validSender(event);
        event.sender.once('did-start-navigation',stop);event.sender.once('destroyed',stop);
        try{
          await manualDownloads.download(async()=>{
            const choice=await dialog.showOpenDialog(parent,{title:'Save the verified MuxCode installer',defaultPath:app.getPath('downloads'),
              properties:['openDirectory','createDirectory']});
            return !choice.canceled && choice.filePaths.length===1?choice.filePaths[0]:undefined;
          },file=>shell.showItemInFolder(file),current,lifetime.signal);
        }finally{event.sender.removeListener('did-start-navigation',stop);event.sender.removeListener('destroyed',stop);}
      });
      guardedIpc.handle('startup:mark', (_event, phase: unknown) => {
        if (!['first-frame','interactive'].includes(String(phase))) throw new Error('IPC_ARG: startup');
        startupMark('renderer-' + phase);
        if (phase === 'interactive') startBackground();
      });
      // App-menu window commands (beta.12.4): closed action set, sender is
      // already validated by guardedIpc. Zoom stays within a sane range.
      guardedIpc.handle('window:chrome', (_event, action: unknown, factor: unknown) => {
        if (mainWindow === null || mainWindow.isDestroyed()) return;
        const wc = mainWindow.webContents;
        switch (action) {
          case 'zoom-in':
            wc.setZoomLevel(Math.min(4, wc.getZoomLevel() + 0.5));
            break;
          case 'zoom-out':
            wc.setZoomLevel(Math.max(-4, wc.getZoomLevel() - 0.5));
            break;
          case 'zoom-reset':
            wc.setZoomLevel(0);
            break;
          // Appearance > Interface scale: writes the SAME canonical
          // webContents zoom factor the View > Zoom commands adjust.
          case 'zoom-set':
            if (typeof factor !== 'number' || !Number.isFinite(factor)) throw new Error('IPC_ARG: factor');
            wc.setZoomFactor(Math.min(2, Math.max(0.5, factor)));
            break;
          case 'toggle-fullscreen':
            mainWindow.setFullScreen(!mainWindow.isFullScreen());
            break;
          case 'close':
            mainWindow.close();
            break;
          case 'quit':
            if (!requestAppQuit) throw new Error('WINDOW_NOT_READY');
            requestAppQuit();
            break;
          default:
            throw new Error('IPC_ARG: action');
        }
      });
      // Eco availability resolves lazily: muxBoost boots after IPC
      // registration, so these bindings are assigned below and read per
      // session. Absent/false means plain sessions, never broken ones.
      let resolveEcoMcpScript: () => string = () => '';
      let acquireEcoLease: () => Promise<import('./eco-revocation.js').EcoLease|null> = async () => null;
      let ecoSessionPrefs: () => Promise<{
        enabled: boolean;
        adaptiveSavings: boolean;
      }> = async () => ({ enabled: false, adaptiveSavings: false });
      // CORE-004: customer decision credentials share the protected OS vault
      // abstraction, with a separate root and no provider-token/env fallback.
      const jevOwnerId = randomUUID(); // local OS-profile owner, never renderer-supplied
      const jevCredentials = new JevCredentials({
        ownerId: jevOwnerId,
        onAuthorityRevoke: listener => conversationAuthority.onRevoke(listener),
        prepareVault: async () => {
          if (process.platform !== 'win32') throw new Error('VAULT_UNAVAILABLE');
          return createElectronVault({
            root: join(userData, 'jev-decision'),
            safeStorage: await loadElectronSafeStorage(),
            fs: await import('node:fs/promises'),
            path: await import('node:path'),
          });
        },
      });
      registerJevIpc(guardedIpc, { credentials: jevCredentials, ownerId: jevOwnerId, validSender });
      const jevProvider = new JevSavingsProvider({ withCredential: jevCredentials.withCredential });
      const jevSavingsProvider = (): JevSavingsProvider => jevProvider;
      // Release-support facts: read once from reviewed build configuration
      // (apps/desktop/package.json `config`). Absent → honest unconfigured.
      const appManifest = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'));
      const releaseFacts = inspectReleaseFacts(appManifest);
      const ipcApi = registerIpcHandlers(
        guardedIpc,
        dialog,
        shell,
        hostService,
        authService,
        desktopAppVersion(app.getVersion(),app.isPackaged),
        releaseFacts,
        (channel, payload) => emitToRenderer(channel, payload),
        { stateDir: userData },
        { loadPrefs, savePrefs },
        { loadRegistry, saveRegistry },
        { loadProfile, saveProfile, avatarDir, bannerDir },
        { onPrefsSaved: prefs => {applyChromeTheme();sleepPreferenceSaved=true;museProvider.configureAutoSleep(prefs.museAutoSleepMinutes ?? 5);} },
        nativeDeps,
        providers,
        {
          serversFor: async (
            projectRoot: string,
            signal?: { initialRequest?: string },
          ) => {
            const operation = conversationOperation();
            operation?.check();
            // Same session-open deterministic capability policy as the
            // provider path (eco-tool-subset.ts): structured signals only,
            // ALL6 on any uncertainty, zero-tool ON forbidden. Adaptive
            // Savings (V0) optionally supplies the narrowing signal via
            // ONE bounded pre-session decision — a single call before the
            // primary session exists, never an extra primary-model round.
            const prefs = await ecoSessionPrefs();
            operation?.check();
            const resolution = await resolveAdaptiveEcoCapabilities({
              ecoEnabled: prefs.enabled,
              adaptiveEnabled: prefs.adaptiveSavings,
              envSignal: ecoSessionCapabilitiesFromEnv(),
              provider: prefs.adaptiveSavings ? jevSavingsProvider() : null,
              input: signal,
            });
            operation?.check();
            if (resolution.decision !== null) {
              const requestText = (signal?.initialRequest ?? '').trim();
              emitAdaptiveSavingsDecision({
                adaptiveSavingsEnabled: prefs.adaptiveSavings,
                decision: resolution.decision,
                resolvedCapabilities:
                  SAVINGS_BUNDLE_CAPABILITIES[resolution.decision.bundle],
                ...(requestText !== ''
                  ? {
                      promptSha256: createHash('sha256')
                        .update(requestText, 'utf8')
                        .digest('hex'),
                      promptBytes: Buffer.byteLength(requestText, 'utf8'),
                    }
                  : {}),
              });
            }
            if (resolution.suppressEcoServer) return null;
            const lease=await acquireEcoLease();operation?.check();if(!lease)return null;
            const bound = ecoMcpServersForSession(
              prefs.enabled,
              projectRoot,
              resolveEcoMcpScript(),
              { explicitCapabilities: resolution.explicitCapabilities, lease },
            );
            return bound === null ? null : bound.servers;
          },
        },
        conversationAuthority,
      );
      // Local plugin connectors (beta.11): OS-vault credentials, approval-gated writes.
      // Session-only vault until safeStorage loads; the upgrade path is async
      // and never blocks first paint. plugin:vault reports persistence honestly.
      // emitPersonalCatalog is assigned once Personal IPC exists — connector
      // status changes (connect/probe/verify) must refresh the per-bot
      // Connected apps view, or a recovered connector stays unusable.
      let emitPersonalCatalog: () => void = () => {};
      const pluginStore = new PluginStore(
        join(userData, 'muxboost'),
        createMemoryVault(),
        (event) => {
          mainWindow?.webContents.send('plugin:event', event);
          emitPersonalCatalog();
        },
        fetch,
        'session',
        undefined,
        undefined,
        (url) => shell.openExternal(url),
        undefined,
        { isPackaged: app.isPackaged, publisherClients: publisherOAuth(appManifest.config?.publisherOAuth),
          googleWorkspaceAccess: appManifest.config?.googleWorkspaceAccess,
          desktopParameter: packagedDesktopParameter(app.isPackaged, app.getAppPath(), appManifest.version, appManifest.config?.publisherOAuth?.googleDesktopClientId) },
      );
      // Only unpackaged DEV builds expose developer provider setup. MAIN's
      // IPC gate rejects those manual controls in packaged customer builds.
      const pluginSetup = new LocalToolSetupManager({
        detect: (id, refresh) => pluginStore.localDetection(id, refresh),
      });
      registerPluginIpc(guardedIpc, pluginStore, validSender, {
        setup: pluginSetup,
        workspaceView: createWorkspaceViewer(pluginStore, async options => {
          const parent = mainWindow;
          if (!parent || parent.isDestroyed() || !parent.isVisible()) throw Error('PLUGIN_VIEW_UNAVAILABLE');
          return (await dialog.showMessageBox(parent, options)).response;
        }, () => mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isFocused()),
        openExternal: (url) => shell.openExternal(url),
      });
      const muxBoost = registerMuxBoost(guardedIpc, {
        jevCredentials: jevCredentials.withCredential,
        registry: {loadRegistry, saveRegistry},
        messageFiles,
        isPackaged: app.isPackaged,
        // DEV builds use the same integrity-verified resources as packaged builds.
        bundledAssetsRoot: join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'muxboost-assets'),
        resolveProject: async id => {
          const project = (await loadRegistry()).projects.find(p => p.id === id);
          if (!project) throw new Error('PROJECT_NOT_AUTHORIZED');
          return project.windowsPath;
        },
          visibleConversation: async (projectId, conversationId) => {
          const conversation = (await loadRegistry()).conversations.find(c => c.id === conversationId && c.projectId === projectId);
            if (!conversation) throw new Error('CONVERSATION_NOT_AUTHORIZED');
          },
          visibleTurn: async request => {
            const conversation = (await loadRegistry()).conversations.find(c => c.id === request.conversationId && c.projectId === request.projectId);
            const messages = conversation?.messages ?? [];
            const userIndex = messages.findIndex(m => m.id === request.userMessageId && m.role === 'user');
            const assistantIndex = messages.findIndex(m => m.id === request.assistantMessageId && m.role === 'assistant' && m.state === 'completed');
            if (userIndex < 0 || assistantIndex <= userIndex || messages[userIndex].localOnlyHistory || messages[assistantIndex].localOnlyHistory || messages.slice(userIndex + 1, assistantIndex).some(m => m.role === 'user')) throw new Error('VISIBLE_TURN_NOT_COMPLETED');
            return {projectId:request.projectId,conversationId:request.conversationId,user:{id:request.userMessageId,text:messages[userIndex].text},assistant:{id:request.assistantMessageId,text:messages[assistantIndex].text}};
          },
        emit: event => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('muxboost:event', event);
            if (event.type === 'status') {
              mainWindow.webContents.send('personal:event', {type: 'catalog'});
              mainWindow.webContents.send('personal:event', {type: 'list'});
              mainWindow.webContents.send('muxbot:event', {type: 'catalog'});
            }
          }
        },
      });
      // MuxBot V1: top-level app mode backed by the canonical persistence,
      // provider coordinator, MU-1 local engine, and the optional bounded
      // Jev coordinator port — no new auth, no second runtime.
      const muxBotCoordinator = new MuxBotCoordinatorPort({ withCredential: jevCredentials.withCredential });
      const muxBotStore: MuxBotStore = new MuxBotStore(
        new JsonStore<{ version: 1; data: MuxBotData }>(join(userData, 'muxbot.json'), { version: 1, data: MUXBOT_BLANK }),
        {
          workspaceExists: async (id: string): Promise<boolean> =>
            (await loadRegistry()).projects.some(p => p.id === id && p.archivedAt === null),
          jobActive: (pid: string): boolean => muxBotRunner.jobActiveFor(pid),
          // Normalized public auth facts — assignment is fail-closed: provider
          // seats only bind while a signed-in subscription identity is proven.
          providerFacts: (providerId: string) => {
            try {
              return providerFactsFromConnection(providerId, providers.adapter(providerId as never).connection());
            } catch {
              return null;
            }
          },
          coordinatorAvailable: () => jevCredentials.available(),
          coordinatorConfigured: () => jevCredentials.configured,
          onCoordinatorChange: listener => jevCredentials.onChange(listener),
          builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
        },
      );
      const muxBotLocal: MuxBotLocalPort = {
        ready: async () => {
          const reason = await muxBoost.inspectLocalReady();
          return reason === null ? { ok: true, reason: null } : { ok: false, reason };
        },
        turn: (projectId, text, threadId, signal, policy, scopeDir, eco) => muxBoost.muxbotTurn(projectId, text, threadId, signal, policy, scopeDir, eco),
        approvals: () => muxBoost.ecoActions().approvals(),
        decide: (binding, choice) => muxBoost.ecoActions().decide(binding, choice),
      };
      // ONE invoker instance: live cancel/decide routing shares its map.
      const muxBotInvoker = createMuxBotInvoker(providers, muxBotLocal, BUILT_IN_TRADING_POLICY);
      // Mux Capability & Assistance layer (generic): the capability service
      // resolves worker needs L0→L4; built-in Trading is quarantined at the
      // host composition boundary.
      const muxCapability = new MuxCapabilityService({
        store: muxBotStore,
        emit: (projectId, payload, ids) => muxBotStore.emitActivity(projectId, 'capability', 'decision', payload, ids ?? {}),
        builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
      });
      const muxBotRunner: MuxBotRunner = new MuxBotRunner({
        store: muxBotStore,
        invoker: muxBotInvoker,
        coordinator: muxBotCoordinator,
        capability: muxCapability,
        builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
        workspace: {
          projectPathFor: async id => {
            const project = (await loadRegistry()).projects.find(p => p.id === id && p.archivedAt === null);
            if (!project) throw new Error('PROJECT_NOT_AUTHORIZED');
            return project.windowsPath;
          },
        },
        emit: event => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('muxbot:event', event); },
      });
      registerMuxBot(guardedIpc, {
        validSender,
        coordinatorAvailable: () => jevCredentials.available(),
        onCoordinatorChange: listener => jevCredentials.onChange(listener),
        store: muxBotStore,
        runner: muxBotRunner,
        invoker: muxBotInvoker,
        coordinator: muxBotCoordinator,
        providers,
        builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
        workspace: {
          projectPathFor: async id => {
            const project = (await loadRegistry()).projects.find(p => p.id === id && p.archivedAt === null);
            if (!project) throw new Error('PROJECT_NOT_AUTHORIZED');
            return project.windowsPath;
          },
        },
        localStatus: muxBotLocal.ready,
        workspaces: async () =>
          (await loadRegistry()).projects
            .filter(p => p.archivedAt === null)
            .map(p => ({ projectId: p.id, label: p.label, windowsPath: p.windowsPath })),
        emit: event => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('muxbot:event', event); },
      });
      // ── Personal MuxBot (V1): a THIRD isolated namespace. Dedicated
      // personal-muxbot.json store + personal:* channels + the thin
      // PersonalAgentRuntime. Provider engines go through the canonical
      // coordinator with the same fail-closed proofs as Studio; MU-1 shares
      // the MuxBoost local port + Host approvals. Nothing here writes to
      // projects.json (normal chats) or muxbot.json (Studio).
      const personalStore = new PersonalStore(
        new JsonStore<{ version: 1; data: PersonalData }>(join(userData, 'personal-muxbot.json'), { version: 1, data: PERSONAL_BLANK }),
        {
          workspaceExists: async (id: string): Promise<boolean> =>
            (await loadRegistry()).projects.some(p => p.id === id && p.archivedAt === null),
          providerFacts: (providerId: string) =>
            isPersonalProviderId(providerId) ? personalProviderFacts(providers, providerId) : Promise.resolve(null),
        },
      );
      // Main-initiated notifications (window may be hidden): the SAME
      // prefs-aware router/content as renderer-initiated ones — private by
      // default, deduped, never carrying prompt or file content.
      const personalSeenNotify = new Set<string>();
      const personalNotify = (kind: 'approval' | 'completed' | 'failure', botName: string, detail: string): void => {
        void (async () => {
          const prefs = await loadPrefs();
          const eventId = `personal:${kind}:${botName}:${detail.slice(0, 80)}:${Math.floor(Date.now() / 60_000)}`;
          const verdict = routeNotify(
            { category: kind, conversationId: `personal-${botName}`, focusedSameView: false },
            {
              approval: prefs.notifications.approval,
              completed: prefs.notifications.completed,
              failure: prefs.notifications.failure,
              suppressWhenFocused: prefs.notifySuppressWhenFocused,
              sound: prefs.notifySound,
              privat: prefs.notifyPrivate,
            },
            personalSeenNotify,
            eventId,
          );
          if (verdict.kind === 'drop') return;
          personalSeenNotify.add(eventId);
          if (personalSeenNotify.size > 500) {
            const oldest = personalSeenNotify.values().next();
            if (!oldest.done) personalSeenNotify.delete(oldest.value);
          }
          const content = notifyContent(kind, prefs.notifyPrivate, `MuxBot · ${botName}`);
          try { nativeDeps.showNotification(content.title, content.body, !prefs.notifySound); } catch { /* unsupported */ }
        })();
      };
      const personalAttachmentStore = new AttachmentStore(bytes => !nativeImage.createFromBuffer(Buffer.from(bytes)).isEmpty(),pdfService.read);
      personalAttachmentStore.init(join(userData, 'attachments'));
      const personalAttachments = new PersonalAttachments(personalAttachmentStore, providers);
      const personalRuntime = new PersonalAgentRuntime({
        attachments: personalAttachments,
        store: personalStore,
        providers,
        local: muxBotLocal,
        localReady: muxBotLocal.ready,
        projectPathFor: async id => {
          const project = (await loadRegistry()).projects.find(p => p.id === id && p.archivedAt === null);
          if (!project) throw new Error('PROJECT_NOT_AUTHORIZED');
          return project.windowsPath;
        },
        sandboxRoot: join(userData, 'personal-muxbot'),
        emit: event => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('personal:event', event); },
        notify: personalNotify,
        // Per-bot Eco decision for provider sessions: the bot's own useEco
        // flag AND the global MuxBoost gate must both pass — per-bot OFF is
        // enforced here regardless of the licensing toggle's reachability,
        // and per-bot ON can never exceed the global entitlement. Personal
        // Eco children never carry the generic connector-discovery surface
        // (connectorTools:'none') — connector grants are brokered per-bot by
        // the host capability lane, and every Eco child approval asks.
        ecoServersFor: async (bot, projectPath) => {
          if (bot.useEco !== true) return null;
          if (!(await muxBoost.ecoEnabled().catch(() => false))) return null;
          const script = resolveEcoMcpScript();
          if (script === '') return null;
          const lease=await muxBoost.ecoLease();if(!lease)return null;
          return ecoSessionMcpServers(projectPath, script, {
            lease,
            conversationId: `personal-${bot.id}`,
            approvalMode: bot.permissionPolicy === 'scoped-auto' ? 'auto' : 'ask',
            connectorTools: 'none',
          });
        },
        builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
        resolveReportContext: (botId,ref) => studioReports.studioReportContext({botId,messageId:ref.messageId,expected:ref}),
        capabilities: {
          googleLocalView: true,
          mail: personalWorkspaceMail(createPersonalMailReader(pluginStore)),
          web: createPersonalWebTools({}),
          files: createPersonalLocalFiles({
            roots: () => personalStore.config().files.roots,
            enabledFlag: () => personalStore.config().files.enabled,
          }),
          webEnabled: () => personalStore.config().web.enabled,
          connectors: {
            status: async (connectorId: string) => {
              const s = (await pluginStore.list()).find((x) => x.id === connectorId);
              return { connected: s !== undefined && (s.status === 'connected' || s.status === 'ready'), account: isWorkspaceConnector(connectorId) ? null : s?.accountLabel ?? null };
            },
            readTool: (connectorId: string, tool: string, args: Record<string, unknown>) => pluginStore.readTool(connectorId, tool, args),
            // Personal approval IS the authority for the mutation — stage +
            // resolve the same plugin write card in-process so every write
            // still passes through PluginStore arg/scope/bound validation.
            // The per-bot permission tier is re-enforced HERE at the trusted
            // execution boundary: admission denial is the UX layer, this is
            // the enforcement layer — a read-only bot cannot reach a mutation
            // through any other entry point.
            writeTool: async (botId: string, connectorId: string, tool: string, summary: string, args: Record<string, unknown>) => {
              const { bot } = await personalStore.detail(botId);
              const toolDef = isPluginConnectorId(connectorId) ? pluginModelTool(connectorId, tool) : undefined;
              if (!connectorWriteAllowed(bot, connectorId, tool, toolDef?.readOnly))
                throw new Error('CONNECTOR_PERMISSION_REQUIRED');
              const card = await pluginStore.requestWrite(connectorId, tool, summary, args);
              return pluginStore.decide(card.approvalId, 'approve');
            },
          },
        },
      });
      const personalWatches = new PersonalFileWatches({store: personalStore,
        runFollowUp: (turnId, context) => personalRuntime.run(turnId, context),
        cancelFollowUp: (botId, turnId) => personalRuntime.cancel(botId, turnId),
        emit: event => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('personal:event', event); },
      });
      const personalScheduler = new PersonalScheduler({
        watches: personalWatches,
        store: personalStore,
        runtime: personalRuntime,
        emit: event => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('personal:event', event); },
      });
      // External channels (Telegram/WhatsApp) — ONE owner, same Personal
      // runtime, OS vault for tokens. Until initialization finishes, credential
      // access must fail closed rather than mistake a session-only vault for
      // an empty installation and replace the persisted device identity.
      let personalVaultInner: ReturnType<typeof createMemoryVault> = {
        async store() { throw new Error('VAULT_NOT_READY'); },
        async retrieve() { throw new Error('VAULT_NOT_READY'); },
        async remove() { throw new Error('VAULT_NOT_READY'); },
      };
      const personalVault = {
        store: (k: string, s: string) => personalVaultInner.store(k, s),
        retrieve: (k: string) => personalVaultInner.retrieve(k),
        remove: (k: string) => personalVaultInner.remove(k),
      };
      // Customer-owned bot, polled on this Windows computer. Historical shared
      // relay code/bindings are retained; production never resumes that route.
      registerAuthHost('t.me'); // official Telegram deep-link/chat host
      const telegramOpen = async (url: string): Promise<void> => {
        let u: URL;
        try {
          u = new URL(url);
        } catch {
          return;
        }
        const host = u.hostname.toLowerCase();
        if (u.protocol !== 'https:' || host !== 't.me' || u.port || u.username || u.password) return;
        await shell.openExternal(url);
      };
      const personalChannels = new PersonalChannels({
        store: personalStore,
        runtime: personalRuntime,
        vault: personalVault,
        prepareVault: async () => {
          const fs = await import('node:fs/promises');
          const path = await import('node:path');
          personalVaultInner = createElectronVault({
            root: join(userData, 'personal-channels'),
            safeStorage: await loadElectronSafeStorage(),
            fs,
            path,
          });
        },
        relayUrl: () => null,
        openExternal: telegramOpen,
        onEvent: () => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('personal:event', { type: 'config' });
        },
      });
      const studioReports = new StudioPersonalReports({personal: personalStore, studio: muxBotStore,
        builtInTradingPolicy: BUILT_IN_TRADING_POLICY,
        emit: event => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('personal:event', event); },
      });
      const codingConversations = ipcApi.getProviderConversations();
      const codingNotices = codingConversations ? new CodingPersonalNotices({personal: personalStore, providers, conversations: codingConversations,
        emit: event => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('personal:event', event); },
      }) : undefined;
      const personalIpc = registerPersonal(guardedIpc, {
        codingNotices,
        watches: personalWatches,
        pickWatchFile: async () => {
          const picked = await dialog.showOpenDialog({title: 'Choose a file for change notices', properties: ['openFile', 'dontAddToRecent'], filters: [{name: 'Text and source files', extensions: ['txt', 'md', 'ts', 'tsx', 'js', 'jsx', 'py', 'json', 'csv', 'log']}]});
          return picked.canceled ? null : picked.filePaths[0] ?? null;
        },
        studioReports,
        attachments: personalAttachments,
        pickAttachments: () => pickAttachmentFiles(dialog),
        store: personalStore,
        runtime: personalRuntime,
        scheduler: personalScheduler,
        channels: personalChannels,
        providers,
        localStatus: muxBotLocal.ready,
        workspaces: async () =>
          (await loadRegistry()).projects
            .filter(p => p.archivedAt === null)
            .map(p => ({ projectId: p.id, label: p.label })),
        connectors: async () =>
          (await pluginStore.list()).map(s => ({
            id: s.id,
            name: s.name,
            kind: s.kind,
            status: s.status,
            connected: s.status === 'connected' || s.status === 'ready',
            ...(s.attention !== undefined ? { attention: s.attention } : {}),
            ...(s.writeTools.length > 0 ? { writable: true } : {}),
          })),
        emit: event => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('personal:event', event); },
      });
      // Debounced: probe start/stop fire back-to-back plugin events.
      let pluginCatalogTimer: ReturnType<typeof setTimeout> | null = null;
      emitPersonalCatalog = () => {
        if (pluginCatalogTimer !== null) return;
        pluginCatalogTimer = setTimeout(() => {
          pluginCatalogTimer = null;
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('personal:event', { type: 'catalog' });
        }, 250);
      };
      personalScheduler.start();
      studioReports.start();
      codingNotices?.start();
      void personalChannels.start().catch(() => {
        // A failed persistent-vault restore must not mint a session-only identity.
      });
      const normalMuxBoostBridge = new CopilotMuxBoostTools({
        enabled: () => muxBoost.workerEnabled(),
        // GitHub Adaptive Savings (V0): the SAME bounded pre-session Jev
        // decision as the Muse/Codex paths, mapped onto the existing
        // read-only muxboost_* bridge surface. Exposure only — the bridge
        // stays read-only; GitHub mutates/tests through native tools.
        adaptiveTools: createCopilotSavingsResolver({
          ecoSessionPrefs: () => muxBoost.ecoSessionPrefs(),
          jev: jevSavingsProvider,
          envSignal: () => ecoSessionCapabilitiesFromEnv(),
        }),
        resolve: async context => resolveWorkerScope(await loadRegistry(), context),
        execute: (task, signal) => muxBoost.delegated(task, signal),
      }, false, pluginStore);
      runtimes.copilot.configureMuxBoost(normalMuxBoostBridge);
      // ACP providers (Kimi Code / Grok Build): the SAME accepted Adaptive
      // Savings hook — bounded pre-turn Jev decision + delegated read-only
      // worker -> grounded source-cited supplement appended to the prompt.
      // ACP has no client-registered tool surface; the hook is the
      // supplement only, fail-open by contract.
      for (const acpProvider of [runtimes.kimi, runtimes.grok] as const)
        acpProvider.configureMuxBoost(new AcpMuxBoostTools({
          enabled: () => muxBoost.workerEnabled(),
          adaptiveTools: createCopilotSavingsResolver({
            ecoSessionPrefs: () => muxBoost.ecoSessionPrefs(),
            jev: jevSavingsProvider,
            envSignal: () => ecoSessionCapabilitiesFromEnv(),
          }),
          resolve: async context => resolveWorkerScope(await loadRegistry(), context),
          execute: (task, signal) => muxBoost.delegated(task, signal),
        }, acpProvider.descriptor.id));
      if (REVIEW_BUILD) registerReviewGithub(guardedIpc, {provider:runtimes.copilot,normalBridge:normalMuxBoostBridge,tools:()=>muxBoost.reviewTools(),enabled:()=>muxBoost.reviewEnabled(),busy:()=>providers.hasWork()});
      registerInspect(guardedIpc, {
        providers,
        authority:{
          capture:(e,target)=>target.conversationId?conversationAuthority.assert(e as any,target.conversationId):conversationAuthority.project(e as any,target.projectId),
          check:(e,proof)=>{const selected=conversationAuthority.current(e as any);if(selected!==proof)throw Error('INSPECT_OWNER_CHANGED');conversationAuthority.fence(selected);},
          share:(e,proof,detail)=>{if(conversationAuthority.current(e as any)!==proof)throw Error('INSPECT_OWNER_CHANGED');return conversationAuthority.confirm(e as any,'Share this evidence for one review?',detail);},
          onRevoke:listener=>conversationAuthority.onRevoke(listener),
        },
        localTurn: (projectId, text, signal) => muxBoost.inspectTurn(projectId, text, signal),
        localReady: () => muxBoost.inspectLocalReady(),
        localDestination: owner=>muxBoost.localBinding(owner),
        tools: () => muxBoost.reviewTools(),
        conversationSource: id => muxBoost.inspectSource(id),
        resolveProject: async id => {
          const project = (await loadRegistry()).projects.find(p => p.id === id);
          if (!project) throw new Error('PROJECT_NOT_AUTHORIZED');
          return project.windowsPath;
        },
        enabled: () => muxBoost.inspectEnabled(),
        busy: () => providers.hasWork(),
        isPackaged: () => app.isPackaged,
        scratchDir: join(userData, 'inspect-workspace'),
        excludedRoots:[userData],
      });
      closeGuard = () => {
        const state = ipcApi.getWork();
        return {
          known: state.known || providers.hasWork(),
          work: {
            ...state.work,
            running: state.work.running || providers.hasWork(),
          },
        };
      };
      museProvider.configureRuntimePreparation(()=>ipcApi.prepareMuseRuntime());
      const stopProviderIpc = registerProviderIpc(
        guardedIpc,
        providers,
        validSender,
        (event) => mainWindow?.webContents.send('provider:event', event),
        { registry: runtimes, dialog, shell },
        runtimes.skills,
        startupReady,
        () => !providerShutdown,
      );
      // Canonical provider-neutral connector surface: every tool-capable
      // provider runtime binds to this ONE bounded store — MU-1's native
      // connector_read belt tool included.
      muxBoost.setConnectorHost(createConnectorReadAccess(pluginStore));
      // beta.13.3 Meta→Eco bridge (trusted Host executor + parent-bound
      // lifecycle). The worker safety boundary is preserved: the Eco model
      // worker itself gains no filesystem/process/VS Code authority — only
      // this Host executor acts, enforcing project roots, the shared
      // approval policy, allowlisted operations/args, timeouts, output
      // caps, generation/run ownership, cancellation, and protected paths.
      // VSCODE_OPEN reuses the existing vscode plugin connector (official
      // code CLI); no second VS Code system. No raw shell anywhere.
      {
        const resolveEcoProject = async (id: string): Promise<string> => {
          const project = (await loadRegistry()).projects.find(p => p.id === id);
          if (!project) throw new Error('PROJECT_NOT_AUTHORIZED');
          return project.windowsPath;
        };
        const executor = new TrustedEcoExecutor({
          resolveProject: resolveEcoProject,
          actions: muxBoost.ecoActions(),
          vscode: {
            openProject: async (projectPath) => {
              await pluginStore.localAction('vscode', 'open_project', { path: projectPath });
              return { opened: true as const };
            },
            openFile: async (projectPath, relativePath, line) => {
              const location = join(projectPath, relativePath) + (line !== undefined ? `:${line}` : '');
              await pluginStore.localAction('vscode', 'open_file', { location });
              return { opened: true as const };
            },
          },
        });
        // Shared product-approval → local-authority mapping for both seams.
        const ecoApprovalPolicyFor = async (
          conversationId: string,
        ): Promise<'ask' | 'auto' | 'full' | 'readonly'> => {
          const conv = (await loadRegistry()).conversations.find(c => c.id === conversationId);
          const mode = conv?.approvalMode ?? 'ask';
          return mode === 'scoped-auto' ? 'auto' : mode === 'full' ? 'full' : 'ask';
        };
        providers.configureEcoBridge(new EcoBridge(
          {
            ecoEnabled: () => muxBoost.ecoEnabled(),
            currentGeneration: () => museProvider.connection().generation,
            approvalPolicyFor: ecoApprovalPolicyFor,
            onEcoEvent: (event) => providers.emitEcoEvent(event),
          },
          executor,
        ));
        // Native Muse Eco path: the SAME Eco ON/OFF control, exposed as an
        // official session-scoped MCP server (TrustedEcoExecutor reader) on
        // native sessions. The provider-neutral coordinator hook above stays.
        ecoSessionPrefs = () => muxBoost.ecoSessionPrefs();
        acquireEcoLease = () => muxBoost.ecoLease();
        resolveEcoMcpScript = (): string => resolveEcoMcpHelper(here, INTERNAL_DEV_BUILD);
        museProvider.configureEcoMcp({
          lease: () => muxBoost.ecoLease(),
          isEnabled: () => muxBoost.ecoEnabled(),
          serverScript: resolveEcoMcpScript,
          // Explicit capability signal channel (MUXCODE_ECO_SESSION_CAPABILITIES,
          // closed vocabulary). Ordinary sessions carry no signal => ALL6.
          sessionCapabilities: () => ecoSessionCapabilitiesFromEnv(),
        });
        // OpenAI Codex Adaptive Savings bridge: the SAME bounded Jev
        // decision + capability policy + trusted executor, exposed through
        // the official thread/start.dynamicTools surface (experimental API
        // opt-in declared at initialize) instead of a session MCP server.
        // item/tool/call requests are structured RPC — no prose parsing.
        runtimes.codex.configureEcoTools(
          createCodexEcoToolsHost({
            ecoLive: () => muxBoost.ecoLive(),
            ecoSessionPrefs: () => ecoSessionPrefs(),
            jev: jevSavingsProvider,
            envSignal: () => ecoSessionCapabilitiesFromEnv(),
            vscode: {
              openProject: async (projectPath) => {
                await pluginStore.localAction('vscode', 'open_project', { path: projectPath });
                return { opened: true as const };
              },
              openFile: async (projectPath, relativePath, line) => {
                const location = join(projectPath, relativePath) + (line !== undefined ? `:${line}` : '');
                await pluginStore.localAction('vscode', 'open_file', { location });
                return { opened: true as const };
              },
            },
            onEvent: (event) => {
              try {
                process.stderr.write(JSON.stringify(event) + '\n');
              } catch {
                /* Telemetry never blocks the bridge. */
              }
            },
            connectors: pluginStore,
          }),
        );
      }
      void (async () => {
        try {
          const { mkdir, writeFile, readFile, unlink } = await import('node:fs/promises');
          const path = await import('node:path');
          const safeStorage = await loadElectronSafeStorage();
          pluginStore.upgradeVault(
            createElectronVault({
              root: join(userData, 'muxboost'),
              safeStorage,
              fs: { mkdir, writeFile, readFile, unlink },
              path,
            }),
            'os',
          );
        } catch {
          // Session vault stays; plugin:vault keeps reporting non-persistent.
        }
      })();
      let quitReady = false,
        disposing = false;
      const persistence = new ClosePersistence(token => {
        if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isCrashed()) throw new Error('RENDERER_UNAVAILABLE');
        mainWindow.webContents.send('persistence:flush', { token });
      });
      updateBarrier = new MainInstalledUpdateBarrier({
        actionable: () => backgroundStarted && !disposing && !!mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isCrashed(),
        work: () => {
          const state = ipcApi.getWork();
          return {
            known: state.known && backgroundStarted && !!mainWindow && !mainWindow.isDestroyed(),
            running: state.work.running || providers.hasWork() || hostService.hasWork() ||
              [...restrictedMuseLanes.values()].some(lane => lane.host.hasWork()) ||
              muxBoost.hasUpdateWork() || muxBotRunner.hasUpdateWork() || personalRuntime.hasUpdateWork() ||
              personalScheduler.hasUpdateWork() || personalChannels.hasUpdateWork(),
            approvalPending: state.work.approvalPending,
            pendingSend: state.work.pendingSend,
            stopping: false, // Owned stopping operations remain admitted until their final settlement.
            persistencePending: updatePersistencePending > 0,
          };
        },
        dataRevision: () => updateDataRevision,
        flush: async () => { await persistence.flush(); await personalStore.flushIfLagging(); },
        requestQuit: () => { if (!requestAppQuit) throw Error('UPDATE_QUIT_UNAVAILABLE'); requestAppQuit(); },
        resume: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('persistence:resume', {}); },
      });
      guardedIpc.handle('persistence:flushed', (_event, token: unknown, saved: unknown) => persistence.resolve(token, saved));
      app.on('before-quit', (event) => {
        if (quitReady || (!forceQuit && mainWindow !== null)) return;
        event.preventDefault();
        if (disposing) return;
        disposing = true;
        clearTimeout(startupFallback);
        void (async()=>{
          // ── PHASE A (beta.13.1 F02): PREPARE/SETTLE ──
          // Block new provider work, then settle every pending renderer
          // draft/transcript/registry write. NOTHING irreversible happens in
          // this phase — a failure aborts the quit with a fully usable app
          // (MuxBoost, providers, and local services all still alive).
          providerShutdown = true;
          if(mainWindow && !mainWindow.isDestroyed()) await persistence.flush();
          // Provider completion/failure callbacks may update their own draft
          // or transcript while the first barrier ran; serialize one more
          // still-abortable barrier before any service is touched.
          if(mainWindow && !mainWindow.isDestroyed()) await persistence.flush();
          // ── PHASE B: COMMIT SHUTDOWN ──
          updateBarrier?.validateShutdown();
          let automaticApplySafe = true;
          // Past this point the app terminates even if a step fails — a
          // half-dead live window is never a permitted end state.
          try {
            // Personal MuxBot first: abort live turns, release provider
            // sessions, stop the scheduler — while the coordinator is still
            // able to release bindings cleanly.
            hostService.disposeAutoSleep();
            jevCredentials.dispose();
            personalScheduler.stop();
            studioReports.dispose();
            codingNotices?.dispose();
            await personalChannels.dispose().catch(() => { automaticApplySafe = false; });
            personalIpc.dispose();
            // MuxBot/Trading durable settlement BEFORE provider teardown:
            // durable shutdown causes land first, then live provider turns
            // are cancelled while the runtimes still answer, then every
            // waiting-approval/RESEARCHING row settles terminal. Bounded —
            // an unresponsive provider can never hold the quit open.
            await muxBotRunner.shutdown({ timeoutMs: 8000 }).catch(() => { automaticApplySafe = false; });
            await personalRuntime.dispose().catch(() => { automaticApplySafe = false; });
            await personalStore.flushIfLagging().catch(() => { automaticApplySafe = false; });
            await muxBoost.dispose().catch(() => { automaticApplySafe = false; muxBoost.killOnExit(); });
            for (const lane of restrictedMuseLanes.values()) await lane.host.stop().catch(() => { automaticApplySafe = false; });
            await runtimes.setup?.dispose();await providers.dispose();
            await hostService.stop().catch(() => { automaticApplySafe = false; });
            // Late disposal callbacks get a final serialized persistence
            // barrier. Its failure cannot resurrect a usable app — services
            // are already disposed — so it never aborts the quit.
            if(mainWindow && !mainWindow.isDestroyed()) await persistence.flush().catch(() => { automaticApplySafe = false; });
            else automaticApplySafe = false;
          } catch {
            automaticApplySafe = false;
            // Disposal failure still terminates: the alternative is a live
            // window over dead services.
          }
          // Apply only after successful service settlement and the final
          // persistence barrier. The helper still waits for this process exit.
          // A failed close preserves the prepared package for a later launch.
          if (automaticApplySafe && updateProvisioning) {
            try { await (await updateProvisioning)?.asynchronous?.settleForShutdown(); }
            catch { automaticApplySafe = false; }
          }
          if (automaticApplySafe && updatePersistencePending === 0) {
            // Manual and automatic updates share the final saved/settled gate.
            // A late manual revalidation failure suppresses both apply paths.
            try { updateBarrier?.commitShutdown(); } catch { automaticApplySafe = false; }
            if (automaticApplySafe) {
              try { updateDriver?.exitApplyCommit()?.(); } catch { /* Quit still proceeds. */ }
            }
          }
        })()
          .then(() => {
            stopProviderIpc();
            quitReady = true;
            app.quit();
          })
          .catch(() => {
            // Phase A aborted: nothing was disposed, so the app is fully
            // usable — MU-1 chat and Cross-Review keep working.
            disposing = false;
            providerShutdown = false;
            updateBarrier?.abort();
            if (!backgroundStarted) { startupFallback = setTimeout(startBackground, 5000); startupFallback.unref(); }
            forceQuit = false;
            mainWindow?.webContents.send('persistence:resume', {});
            dialog.showErrorBox(
              'MuxCode could not finish closing',
              'Saved drafts or owned runtimes need attention. Return to MuxCode, retry saving if shown, and try quitting again.',
            );
          });
      });
      // Answer to the Muse-styled close modal (UX4-02): window-scoped,
      // boolean-only, single pending request. Stale answers (no pending
      // modal) are absorbed, never acted on.
      ipcMain.handle('close:resolve', async (event, res: unknown) => {
        if (!validSender(event)) {
          throw new Error('IPC_SENDER');
        }
        if (
          typeof res !== 'object' ||
          res === null ||
          typeof (res as { quit?: unknown }).quit !== 'boolean'
        ) {
          throw new Error('IPC_ARG: res');
        }
        const answer = pendingCloseResolve;
        pendingCloseResolve = null;
        if (answer !== null) {
          answer((res as { quit: boolean }).quit);
        }
      });
      app.on('will-quit', () => {
        updateDriver?.dispose();
        manualDownloads.dispose();
        terminalTasks.dispose();
        muxBoost.killOnExit();
        try {
          if (antiSuspendId !== null) {
            powerSaveBlocker.stop(antiSuspendId);
            antiSuspendId = null;
          }
        } catch {
          antiSuspendId = null;
        }
        // Real quit destroys the tray: no orphan GUI process stays behind.
        try {
          tray?.destroy();
        } catch {
          // Best-effort teardown; quit proceeds regardless.
        }
        tray = null;
      });
      createWindow(userData);
      mainWindow?.webContents.on('did-start-navigation', (_event, _url, _place, isMainFrame) => { if(isMainFrame) { conversationAuthority.close(); jevCredentials.cancelTests(); } });
      mainWindow?.webContents.on('render-process-gone', () => { conversationAuthority.close(); jevCredentials.cancelTests(); });
      mainWindow?.on('closed', () => { conversationAuthority.close(); jevCredentials.cancelTests(); });
      mainWindow?.on('hide', stopProviderIpc.clearVisibility);
      mainWindow?.on('focus',()=>stopProviderIpc.focus(true));
      mainWindow?.on('blur',()=>stopProviderIpc.focus(false));
      stopProviderIpc.focus(mainWindow?.isFocused()??false);
      mainWindow?.webContents.on('render-process-gone',stopProviderIpc.clearVisibility);
      mainWindow?.webContents.on('did-start-loading',stopProviderIpc.clearVisibility);
      // First-run/onboarding also reports interactive; fallback only if renderer
      // reporting fails, so provider recovery remains possible without it.
      startupFallback = setTimeout(startBackground, 5000);
      startupFallback.unref();
    })
    .catch((err: unknown) => {
      dialog.showErrorBox('MuxCode failed to start', String(err));
    });
}

/** Explicit close prefs from the prefs file (sync, best-effort). */
function readClosePrefs(userData: string): {
  behavior: 'ask' | 'quit';
  closeToTray: boolean;
} {
  try {
    const raw = readFileSync(join(userData, 'preferences.json'), 'utf8');
    const prefs = (
      JSON.parse(raw) as {
        prefs?: { windowCloseBehavior?: unknown; closeToTray?: unknown };
      }
    ).prefs;
    return {
      behavior: prefs?.windowCloseBehavior === 'quit' ? 'quit' : 'ask',
      closeToTray: prefs?.closeToTray === true,
    };
  } catch {
    return { behavior: 'ask', closeToTray: false };
  }
}

/** Already persisted app theme (settings-store owned). Sync read,
 * validated, best-effort; unknown means follow the OS. */
function readSavedTheme(userData: string): unknown {
  try {
    const raw = readFileSync(join(userData, 'preferences.json'), 'utf8');
    return (JSON.parse(raw) as { prefs?: { theme?: unknown } }).prefs?.theme;
  } catch {
    return undefined;
  }
}

function osDark(): boolean {
  try {
    return nativeTheme.shouldUseDarkColors;
  } catch {
    return false;
  }
}

/** First-paint background from saved theme (or OS theme for System) so the
 * saved Light mode never flashes dark. Sync read, validated, best-effort. */
function startupBackground(userData: string): string {
  return paletteFor(chromeModeFor(readSavedTheme(userData), osDark()))
    .background;
}

/** Window-chrome presentation owner (V2 §12 exception). Re-reads the
 * persisted theme and repaints overlay colors + background only. Never
 * touches services, bounds, IPC, or lifecycle. Unsupported overlay calls
 * are swallowed so native controls always survive. */
let chromeUserData: string | null = null;
function applyChromeTheme(): void {
  // MUX-03: single official tray mark; theme repaints keep chrome colors
  // only, the tray image stays the official asset.
  if (tray && !tray.isDestroyed())
    tray.setImage(
      join(app.getAppPath(), 'assets', 'muxcode-tray-32.png'),
    );
  if (
    chromeUserData === null ||
    mainWindow === null ||
    mainWindow.isDestroyed()
  ) {
    return;
  }
  const p = paletteFor(chromeModeFor(readSavedTheme(chromeUserData), osDark()));
  try {
    mainWindow.setBackgroundColor(p.background);
    mainWindow.setTitleBarOverlay({
      color: p.overlay,
      symbolColor: p.symbol,
      height: 38,
    });
  } catch {
    // Overlay unsupported here: the native frame stays authoritative.
  }
}

function createWindow(userData: string): void {
  startupMark('window-create');
  const bounds = restoreWindowState();
  chromeUserData = userData;
  // Window-chrome exception (V2 §12): hidden titlebar + native overlay on
  // Windows only; every other platform keeps the reliable native frame.
  // Security options, bounds spread, and lifecycle below are untouched.
  // Custom File/View/Tools menus (beta.12.4): the default application menu
  // is removed so its hidden accelerators (F11, Ctrl+R, …) can never race
  // or duplicate the renderer's canonical command registry.
  Menu.setApplicationMenu(null);
  const chromeOpts = chromeWindowOptions(
    process.platform,
    chromeModeFor(readSavedTheme(userData), osDark()),
  );
  const windowTitle = devWindowTitle(app.getAppPath(), app.isPackaged);
  mainWindow = new BrowserWindow({
    ...bounds,
    ...(chromeOpts ?? {}),
    minWidth: 960,
    minHeight: 640,
    title: windowTitle,
    backgroundColor: startupBackground(userData),
    icon: join(app.getAppPath(), 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
      preload: join(here, '../preload/preload.cjs'),
    },
  });

  mainWindow.on('page-title-updated', event => { event.preventDefault(); mainWindow?.setTitle(windowTitle); });
  installTextContextMenu(mainWindow);
  observeMediaEscape(mainWindow.webContents);
  mainWindow.webContents.once('dom-ready', () => startupMark('renderer-dom-ready'));
  mainWindow.once('ready-to-show', () => {
    startupMark('window-first-frame');
    // The detached Windows launcher can start with a hidden show state.
    // A normal launch promises a usable window; tray hiding is a later user action.
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
  mainWindow
    .loadFile(join(here, '../renderer/index.html'), muxbotBootArg ? { hash: 'mode=muxbot' } : undefined)
    .catch((err: unknown) => {
      dialog.showErrorBox('MuxCode failed to start', String(err));
    });

  // Deny navigation outside packaged pages; deny window.open; deny permissions.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // A crashed renderer cannot answer the Muse modal: release the pending
  // slot so a later close falls back instead of hanging forever.
  mainWindow.webContents.on('render-process-gone', () => {
    const wasPending = pendingCloseResolve !== null;
    pendingCloseResolve = null;
    if (wasPending) requestCloseConfirm(true);
  });
  mainWindow.webContents.session.setPermissionRequestHandler(
    (
      _wc: WebContents,
      _permission: string,
      callback: (permissionGranted: boolean) => void,
    ): void => callback(false),
  );

  // Shared modal request for the X path and Tray Quit with active work:
  // shows the existing window if needed, then asks once via the Muse
  // modal. Repeat requests while one is pending are absorbed.
  function requestCloseConfirm(active: boolean): void {
    if (pendingCloseResolve !== null) {
      return;
    }
    const wc = mainWindow?.webContents ?? null;
    if (
      mainWindow === null ||
      mainWindow.isDestroyed() ||
      wc === null ||
      wc.isDestroyed() || wc.isCrashed()
    ) {
      if (nativeCloseFallback(active)) {
        forceQuit = true;
        app.quit();
      }
      return;
    }
    pendingCloseResolve = (quit: boolean) => {
      pendingCloseResolve = null;
      if (quit && mainWindow !== null && !mainWindow.isDestroyed()) {
        // app.quit re-enters the close handler with forceQuit set, so
        // before-quit cleanup (blocker, tray) runs exactly once.
        forceQuit = true;
        app.quit();
      }
    };
    wc.send('close:confirm', { active });
  }

  function showMainWindow(): void {
    if (mainWindow === null || mainWindow.isDestroyed()) {
      return;
    }
    // One window only: never create a second when the existing one is
    // merely hidden or minimized.
    if (!mainWindow.isVisible()) {
      mainWindow.show();
    }
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
  }

  // Tray Quit: idle takes the real quit path; active work restores the
  // window and asks through the same safe modal (never silent).
  function trayQuit(): void {
    const active = quitNeedsConfirmation(closeGuard);
    if (!active) {
      forceQuit = true;
      app.quit();
      return;
    }
    showMainWindow();
    requestCloseConfirm(true);
  }
  requestAppQuit = trayQuit;

  // One tray icon for the process lifetime (UX4-03): created on first
  // hide, destroyed on real quit. Cycles never duplicate it.
  function ensureTray(): void {
    if (tray !== null || !isTraySupported(process.platform)) {
      return;
    }
    try {
      // MUX-03 official logo v1 tray asset (single dark-tile mark; the
      // light monogram stays legible on both light and dark taskbars).
      const created = new Tray(
        join(app.getAppPath(), 'assets', 'muxcode-tray-32.png'),
      );
      created.setToolTip('MuxCode');
      created.setContextMenu(
        Menu.buildFromTemplate([
          { label: 'Open MuxCode', click: () => showMainWindow() },
          { label: 'Quit MuxCode', click: () => trayQuit() },
        ]),
      );
      created.on('click', () => showMainWindow());
      created.on('double-click', () => showMainWindow());
      tray = created;
    } catch {
      tray = null;
    }
  }

  mainWindow.on('close', (event) => {
    if (mainWindow) saveWindowState(mainWindow.getBounds());
    // Work-aware close (§24 + UX4-02/03): background mode hides to tray
    // (host, tasks, auth, drafts untouched — nothing stops, so nothing
    // needs confirming); otherwise the Muse modal owns presentation and
    // this handler owns semantics. Unknown snapshots ask — idle is never
    // assumed. Reads stay synchronous from the validated prefs file.
    if (forceQuit) {
      return;
    }
    const closePrefs = readClosePrefs(userData);
    if (
      shouldHideOnClose({
        closeToTray: closePrefs.closeToTray,
        traySupported: isTraySupported(process.platform),
        forceQuit,
      })
    ) {
      event.preventDefault();
      ensureTray();
      mainWindow?.hide();
      return;
    }
    let decision = decideClose(closePrefs.behavior, noWork());
    try {
      const snap = closeGuard?.();
      decision =
        snap !== undefined && snap.known
          ? decideClose(closePrefs.behavior, snap.work)
          : { kind: 'confirm-quit' as const };
    } catch {
      decision = { kind: 'confirm-quit' as const };
    }
    if (decision.kind === 'allow') {
      event.preventDefault();
      forceQuit = true;
      app.quit();
      return;
    }
    event.preventDefault();
    requestCloseConfirm(decision.kind === 'active-choice');
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    requestAppQuit = null;
    chromeUserData = null;
    nativeTheme.removeListener('updated', applyChromeTheme);
  });
  // OS theme changes repaint the overlay under the existing native-theme
  // path; in-app Light/Dark/System switches arrive via the settings:set
  // hook below (same channel, same payload — no new IPC).
  nativeTheme.on('updated', applyChromeTheme);
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

export function isAllowedExternal(url: string): boolean {
  return isAllowedExternalUrl(url);
}
