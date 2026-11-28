import { CoalescedRead } from '../../shared/coalesced-read.js';
// MuxBot IPC surface (contract §08). Every handler goes through guardedIpc
// (sender/main-frame + channel allowlist enforced upstream) and re-validates
// its payload here. The renderer never receives raw paths it didn't
// authorize, provider tokens, or a generic invoke.

import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { isPersistenceError } from '@muse-code-desktop/persistence';
import type { ProviderCoordinator } from '../providers/core.js';
import { resolveReasoning, type ReasoningSelection } from '@muse-code-desktop/shared-contracts';
import { MuxBotStore } from './store.js';
import { MuxBotRunner } from './runner.js';
import { BotInvoker, type MuxBotLocalPort } from './invoker.js';
import { MuxBotCoordinatorPort } from './coordinator-port.js';
import { buildCatalog, catalogFingerprint } from './catalog.js';
import { listWorkspaceDir, readWorkspaceFile, resolveBotWorkspace, type WorkspaceResolver } from './workspace.js';
import { compileRoute, type RouteInput } from './route.js';
import {
  MUXBOT_TOOLS,
  MuxBotValidationError,
  mbId,
  mbObject,
  validateTaskRequest,
  type MuxBotEvent,
  type MuxBotRoutePreview,
} from '../../muxbot/contracts.js';
import {
  BUILT_IN_TRADING_ERROR_CODE,
  BUILT_IN_TRADING_POLICY,
  BUILT_IN_TRADING_UNAVAILABLE_MESSAGE,
  isBuiltInTradingBot,
  isBuiltInTradingOffice,
  isBuiltInTradingProject,
  isBuiltInTradingTaskRequest,
  isReservedTradingWorkspaceToolId,
  type BuiltInTradingPolicy,
} from '../../shared/built-in-trading-policy.js';

export interface MuxBotIpcDeps {
  readonly validSender?: (event: IpcMainInvokeEvent) => boolean;
  readonly store: MuxBotStore;
  readonly runner: MuxBotRunner;
  readonly invoker: BotInvoker;
  readonly coordinator: MuxBotCoordinatorPort | null;
  readonly coordinatorAvailable?: () => Promise<boolean>;
  readonly onCoordinatorChange?: (listener: () => void) => () => void;
  readonly providers: ProviderCoordinator;
  readonly workspace: WorkspaceResolver;
  readonly localStatus: () => Promise<{ readonly ok: boolean; readonly reason: string | null }>;
  readonly workspaces: () => Promise<readonly { readonly projectId: string; readonly label: string; readonly windowsPath: string }[]>;
  readonly emit: (event: MuxBotEvent) => void;
  readonly builtInTradingPolicy?: BuiltInTradingPolicy;
}

function toError(e: unknown): { code: string; message: string } {
  if (e instanceof MuxBotValidationError) return { code: e.code, message: e.message };
  if (isPersistenceError(e)) return { code: 'persistence', message: e.message.slice(0, 500) };
  if (e instanceof Error) {
    const code = /^[a-z][a-z0-9-]{1,40}$/.test(e.message) ? e.message : 'internal';
    return { code, message: e.message.slice(0, 500) };
  }
  return { code: 'internal', message: 'MuxBot operation failed.' };
}

/** Every handler resolves to { ok:true, value } | { ok:false, error } so
 * structured MuxBot failures reach the renderer intact. */
function wrap<T>(fn: () => Promise<T> | T): Promise<{ ok: true; value: T } | { ok: false; error: { code: string; message: string } }> {
  return Promise.resolve()
    .then(fn)
    .then((value) => ({ ok: true as const, value }))
    .catch((e) => ({ ok: false as const, error: toError(e) }));
}

export function registerMuxBot(ipc: IpcMain, deps: MuxBotIpcDeps): { dispose: () => void } {
  const { store, runner } = deps;
  const currentSender = (event: IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    return () => !deps.validSender || (event.senderFrame === frame && deps.validSender(event));
  };
  const quarantined = (deps.builtInTradingPolicy ?? BUILT_IN_TRADING_POLICY).enabled === false;
  const denyTrading = (): never => {
    throw new MuxBotValidationError(BUILT_IN_TRADING_ERROR_CODE, BUILT_IN_TRADING_UNAVAILABLE_MESSAGE);
  };

  // Lifecycle event fan-out: any store mutation refreshes list/detail.
  const unsubscribe = store.onChange(() => deps.emit({ type: 'list' }));

  // Live catalog: provider events trigger a rebuild; the 'catalog' event
  // fires only when normalized facts actually change (debounced).
  let catalogPrint: string | null = null;
  let catalogTimer: ReturnType<typeof setTimeout> | null = null;
  const catalogRead = new CoalescedRead(async () => buildCatalog({
      providers: deps.providers,
      localStatus: deps.localStatus,
      coordinatorConfigured: deps.coordinatorAvailable ? await deps.coordinatorAvailable() : deps.coordinator !== null,
      workspaces: deps.workspaces,
    }), (c) => {
      const fp = catalogFingerprint(c);
      if (fp !== catalogPrint) { catalogPrint = fp; deps.emit({type: 'catalog'}); }
    });
  const buildMuxBotCatalog = () => catalogRead.read();
  const refreshCatalog = (): void => {
    catalogRead.invalidate();
    if (catalogTimer !== null) return;
    catalogTimer = setTimeout(() => {
      catalogTimer = null;
      void buildMuxBotCatalog().catch(() => undefined);
    }, 250);
  };
  const unsubProviders = deps.providers.subscribe(event => {
    if (event.type === 'connection') refreshCatalog();
  });
  const unsubCoordinator = deps.onCoordinatorChange?.(refreshCatalog);

  // PIR-H02 recovery trigger: once the bounded deferred tiers are spent, the
  // next UI read commits current memory if disk lags — a settled Stop
  // converges without the user repeating it. One bounded attempt per read.
  ipc.handle('muxbot:list', () => {
    void store.flushIfLagging();
    return wrap(() => store.listProjects());
  });
  ipc.handle('muxbot:detail', (_e, projectId: unknown) => {
    void store.flushIfLagging();
    return wrap(() => store.openProject(mbId(projectId, 'projectId')));
  });
  ipc.handle('muxbot:createProject', (_e, input: unknown) => wrap(() => store.createProject(input)));
  ipc.handle('muxbot:selectProject', (_e, projectId: unknown) =>
    wrap(() => store.selectProject(projectId === null ? null : mbId(projectId, 'projectId'))));
  ipc.handle('muxbot:updateProject', (_e, input: unknown) => wrap(() => store.updateProject(input)));
  ipc.handle('muxbot:deleteProject', (_e, input: unknown) => wrap(() => store.deleteProject(input)));

  ipc.handle('muxbot:createOffice', (_e, input: unknown) => wrap(() => store.createOffice(input)));
  ipc.handle('muxbot:updateOffice', (_e, input: unknown) => wrap(() => store.updateOffice(input)));
  ipc.handle('muxbot:moveOffice', (_e, input: unknown) => wrap(() => store.moveOffice(input)));
  ipc.handle('muxbot:deleteOffice', (_e, input: unknown) => wrap(() => store.deleteOffice(input)));

  const validateEffort = async (input: unknown) => {
    const v = mbObject(input, 'bot');
    if (quarantined) {
      if (v.tradingRole !== undefined && v.tradingRole !== null) denyTrading();
      const detail = await store.projectDetail(mbId(v.projectId, 'projectId'));
      if (isBuiltInTradingProject(detail.project)) denyTrading();
      if (v.officeId !== undefined && isBuiltInTradingOffice(detail.offices.find((o) => o.id === v.officeId))) denyTrading();
      if (v.botId !== undefined && isBuiltInTradingBot(detail.bots.find((b) => b.id === v.botId))) denyTrading();
    }
    if (v.reasoning !== undefined && v.engineKind === 'provider') {
      const catalog = await buildMuxBotCatalog();
      const model = catalog.providers.find(p => p.providerId === v.providerId)?.models.find(m => m.modelId === v.modelId && m.connectionId === v.connectionId && m.accountId === v.accountId);
      resolveReasoning(model?.reasoning, v.reasoning as ReasoningSelection);
    }
  };
  ipc.handle('muxbot:assignBot', (event, input: unknown) => { const current = currentSender(event), value = structuredClone(input); return wrap(async () => { await validateEffort(value); return store.assignBot(value, current); }); });
  ipc.handle('muxbot:updateBot', (event, input: unknown) => { const current = currentSender(event), value = structuredClone(input); return wrap(async () => { await validateEffort(value); return store.updateBot(value, current); }); });
  ipc.handle('muxbot:moveBot', (event, input: unknown) => { const current = currentSender(event), value = structuredClone(input); return wrap(() => store.moveBot(value, current)); });
  ipc.handle('muxbot:removeBot', (_e, input: unknown) => wrap(() => store.removeBot(input)));

  ipc.handle('muxbot:catalog', () =>
    wrap(async () => {
      const c = await buildMuxBotCatalog();
      catalogPrint = catalogFingerprint(c);
      return c;
    }));

  ipc.handle('muxbot:taskPreview', (_e, input: unknown) =>
    wrap(async (): Promise<MuxBotRoutePreview> => {
      const request = validateTaskRequest(input);
      const detail = await store.projectDetail(request.projectId);
      if (quarantined && (isBuiltInTradingProject(detail.project) || isBuiltInTradingTaskRequest(request, detail.project, detail.offices, detail.bots))) {
        denyTrading();
      }
      const compiled = compileRoute({ project: detail.project, offices: detail.offices, bots: detail.bots, links: detail.links }, request);
      if (
        quarantined &&
        compiled.steps.some(
          (s) =>
            (s.botId !== null && isBuiltInTradingBot(detail.bots.find((b) => b.id === s.botId))) ||
            isBuiltInTradingOffice(detail.offices.find((o) => o.id === s.officeId)),
        )
      ) {
        denyTrading();
      }
      const botName = (id: string | null) => detail.bots.find((b) => b.id === id)?.name ?? null;
      const officeName = (id: string) => detail.offices.find((o) => o.id === id)?.name ?? '—';
      return {
        ok: compiled.ok,
        error: compiled.error?.message ?? null,
        steps: compiled.steps.map((s) => ({
          kind: s.kind,
          stage: s.stage,
          role: s.role,
          botId: s.botId,
          botName: botName(s.botId),
          officeId: s.officeId,
          officeName: officeName(s.officeId),
          usageSource: null,
        })),
        participantCount: new Set(compiled.steps.map((s) => s.botId).filter((x) => x !== null)).size,
        invocationCount: compiled.steps.filter((s) => s.kind === 'invoke').length,
        jevCount: compiled.steps.filter((s) => s.kind === 'jev-choice').length,
      };
    }));

  ipc.handle('muxbot:taskStart', (_e, input: unknown) =>
    wrap(async () => {
      const request = validateTaskRequest(input);
      return runner.start(request);
    }));
  ipc.handle('muxbot:taskControl', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'control');
      const projectId = mbId(v.projectId, 'projectId');
      const jobId = mbId(v.jobId, 'jobId');
      switch (v.action) {
        case 'pause':
          return runner.pause(projectId, jobId);
        case 'resume':
          return runner.resume(projectId, jobId);
        case 'cancel':
          return runner.cancel(projectId, jobId);
        default:
          throw new MuxBotValidationError('invalid-input', 'Unknown task action.');
      }
    }));
  ipc.handle('muxbot:taskResolve', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'resolve');
      return runner.resolveChoice(mbId(v.projectId, 'projectId'), mbId(v.jobId, 'jobId'), mbId(v.optionId, 'optionId'));
    }));
  // Bot Run/Stop (Pass-04 §05): 'stop' flips the seat's live availability
  // AND cancels only its in-flight invocation — the job continues around it.
  ipc.handle('muxbot:botControl', (event, input: unknown) => {
    const current = currentSender(event), value = structuredClone(input);
    return wrap(async () => {
      const v = mbObject(value, 'control');
      const projectId = mbId(v.projectId, 'projectId');
      const botId = mbId(v.botId, 'botId');
      if (quarantined) {
        const detail = await store.projectDetail(projectId);
        const bot = detail.bots.find((b) => b.id === botId);
        if (isBuiltInTradingProject(detail.project) || isBuiltInTradingBot(bot)) denyTrading();
      }
      if (!current()) throw new MuxBotValidationError('permission-denied', 'The request owner is no longer current.');
      if (v.action === 'stop') {
        await runner.stopBot(projectId, botId);
        return store.updateBot({ projectId, botId, enabled: false }, current);
      }
      if (v.action === 'run') return store.updateBot({ projectId, botId, enabled: true }, current);
      throw new MuxBotValidationError('invalid-input', 'Unknown bot action.');
    }); });
  // Office Run/Stop (Pass-05 §09): 'stop' flips office.enabled live AND
  // cancels only the in-flight invocation inside it — the Studio continues.
  ipc.handle('muxbot:officeControl', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'control');
      const projectId = mbId(v.projectId, 'projectId');
      const officeId = mbId(v.officeId, 'officeId');
      if (quarantined) {
        const detail = await store.projectDetail(projectId);
        const office = detail.offices.find((o) => o.id === officeId);
        if (isBuiltInTradingProject(detail.project) || isBuiltInTradingOffice(office)) denyTrading();
      }
      if (v.action === 'stop') {
        await runner.stopOffice(projectId, officeId);
        return store.updateOffice({ projectId, officeId, enabled: false });
      }
      if (v.action === 'run') return store.updateOffice({ projectId, officeId, enabled: true });
      throw new MuxBotValidationError('invalid-input', 'Unknown office action.');
    }));
  // Directed Work→Work handoff links (Pass-05 §12); the store validates
  // self/duplicate/cycle before persisting.
  ipc.handle('muxbot:linkCreate', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'link');
      return store.linkCreate({
        projectId: mbId(v.projectId, 'projectId'),
        fromOfficeId: mbId(v.fromOfficeId, 'fromOfficeId'),
        toOfficeId: mbId(v.toOfficeId, 'toOfficeId'),
        enabled: v.enabled === undefined ? undefined : v.enabled === true,
      });
    }));
  ipc.handle('muxbot:linkUpdate', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'link');
      return store.linkUpdate({
        projectId: mbId(v.projectId, 'projectId'),
        linkId: mbId(v.linkId, 'linkId'),
        enabled: v.enabled === true,
      });
    }));
  ipc.handle('muxbot:linkDelete', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'link');
      return store.linkDelete({ projectId: mbId(v.projectId, 'projectId'), linkId: mbId(v.linkId, 'linkId') });
    }));
  ipc.handle('muxbot:artifactPut', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'artifact');
      return store.artifactPut({
        projectId: mbId(v.projectId, 'projectId'),
        name: v.name,
        content: v.content,
      });
    }));
  ipc.handle('muxbot:artifactDelete', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'artifact');
      return store.artifactDelete({ projectId: mbId(v.projectId, 'projectId'), artifactId: mbId(v.artifactId, 'artifactId') });
    }));
  ipc.handle('muxbot:decide', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'decide');
      const choice = typeof v.choice === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v.choice) ? v.choice : null;
      if (choice === null) throw new MuxBotValidationError('invalid-input', 'choice');
      await runner.decide(
        mbId(v.projectId, 'projectId'),
        mbId(v.jobId, 'jobId'),
        mbId(v.invocationId, 'invocationId'),
        mbId(v.approvalId, 'approvalId'),
        choice,
      );
      return { decided: true };
    }));
  ipc.handle('muxbot:jobDetail', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'job');
      return store.getJob(mbId(v.projectId, 'projectId'), mbId(v.jobId, 'jobId'));
    }));
  ipc.handle('muxbot:jobPin', (_e, input: unknown) => wrap(() => store.jobPin(input)));
  ipc.handle('muxbot:activity', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'activity');
      return store.listActivity(
        mbId(v.projectId, 'projectId'),
        v.jobId === undefined || v.jobId === null ? undefined : mbId(v.jobId, 'jobId'),
      );
    }));
  ipc.handle('muxbot:usage', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'usage');
      return store.listUsage(
        mbId(v.projectId, 'projectId'),
        v.jobId === undefined || v.jobId === null ? undefined : mbId(v.jobId, 'jobId'),
      );
    }));

  ipc.handle('muxbot:tools', (_e, projectId: unknown) =>
    wrap(async () => {
      const detail = await store.projectDetail(mbId(projectId, 'projectId'));
      if (quarantined && isBuiltInTradingProject(detail.project)) return [];
      const enabled = new Set(detail.project.enabledToolIds);
      const hasWorkspace = detail.project.workspaceRef !== null;
      return MUXBOT_TOOLS.filter((t) => !quarantined || !isReservedTradingWorkspaceToolId(t.id)).map((t) => ({
        ...t,
        enabled: enabled.has(t.id),
        available: t.implemented && (!t.needsWorkspace || hasWorkspace),
      }));
    }));

  // Bounded workspace file reads for the Files panel (scope machinery is
  // the same as MU-1's: inside() + projectPath() — no secrets, no links).
  const workspaceRoot = async (projectId: string): Promise<string> => {
    const detail = await store.projectDetail(projectId);
    if (quarantined && isBuiltInTradingProject(detail.project)) denyTrading();
    const resolved = await resolveBotWorkspace(detail.project, null, deps.workspace);
    return resolved.root;
  };
  ipc.handle('muxbot:filesList', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'files');
      const root = await workspaceRoot(mbId(v.projectId, 'projectId'));
      const dir = v.dir === undefined || v.dir === null || v.dir === '' ? '' : String(v.dir);
      if (dir.length > 512) throw new MuxBotValidationError('invalid-input', 'dir');
      return listWorkspaceDir(root, dir);
    }));
  ipc.handle('muxbot:filesRead', (_e, input: unknown) =>
    wrap(async () => {
      const v = mbObject(input, 'files');
      const root = await workspaceRoot(mbId(v.projectId, 'projectId'));
      const path = typeof v.path === 'string' && v.path.length <= 512 ? v.path : null;
      if (path === null) throw new MuxBotValidationError('invalid-input', 'path');
      return readWorkspaceFile(root, path);
    }));

  return {
    dispose: () => {
      unsubscribe();
      unsubProviders();
      unsubCoordinator?.();
      catalogRead.dispose();
      if (catalogTimer !== null) clearTimeout(catalogTimer);
    },
  };
}

export function createMuxBotInvoker(
  providers: ProviderCoordinator,
  local: MuxBotLocalPort | null,
  builtInTradingPolicy: BuiltInTradingPolicy = BUILT_IN_TRADING_POLICY,
): BotInvoker {
  return new BotInvoker({ providers, local, builtInTradingPolicy });
}
