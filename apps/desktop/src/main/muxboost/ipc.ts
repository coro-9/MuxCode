import { join } from 'node:path';
import {requireConversationOperation} from '../conversation-operation.js';
import { randomUUID } from 'node:crypto';
import { MainLocalChat, type LocalRegistry } from './main-chat.js';
import { MODEL_PINS } from './pins.js';
import type { IpcMain } from "electron";
import type {
  AssistRequest,
  LocalEvent,
  MemoryCategory,
  ModelId,
} from "../../muxboost/contracts.js";
import { assetRoot } from "./owned-paths.js";
import { MuxBoostService } from "./service.js";
import { isLocalApprovalPolicy } from "./local-action-authority.js";
import { isLocalSkillSlug } from "./local-skills.js";
import { localPolicyToProduct } from "../providers/approval-modes.js";
import { ecoSessionPreferences } from '../../muxboost/eco-admission.js';
import { EcoLeaseHost,type EcoLease } from '../eco-revocation.js';
import { isLocalConversation, localAvailability } from "../../muxboost/chat-backend.js";
import { updateConversation } from "@muse-code-desktop/domain/projects";
import { textArg } from "./tools.js";

/**
 * Beta.12.1 canonical MU-1 persistence: the product mode lives with the
 * conversation record, not in the in-memory authority map. Call AFTER the
 * authority accepted the policy. Legacy 'readonly' (and anything
 * unmappable) leaves stored mode untouched — never Ask. Only local rows
 * are ever written; provider/Meta rows are ignored. Returns true when the
 * registry was updated.
 */
export async function persistLocalApprovalMode(
  registry: LocalRegistry,
  conversationId: string,
  policy: unknown,
): Promise<boolean> {
  const product = localPolicyToProduct(policy);
  if (product === null) return false;
  const reg = await registry.loadRegistry();
  const entry = reg.conversations.find((c) => c.id === conversationId);
  if (!entry || !isLocalConversation(entry) || entry.approvalMode === product) return false;
  await registry.saveRegistry(updateConversation(reg, conversationId, { approvalMode: product }));
  return true;
}

/** Renderer-supplied skill selection: at most 5 known slugs, else none. */
function cleanSkillSlugs(skills: unknown): string[] | undefined {
  if (!Array.isArray(skills)) return undefined;
  const slugs = skills.filter(isLocalSkillSlug).slice(0, 5);
  return slugs.length ? slugs : undefined;
}
import type {
  TurnAssistRequest,
  VisibleTurn,
  VisibleTurnRequest,
} from "../../muxboost/pass2-contracts.js";

function model(value: unknown): ModelId {
  if (value !== "eco" && value !== "high")
    throw Error("INVALID_MUXBOOST_MODEL");
  return value;
}
function project(value: unknown): string | null {
  return value === null ? null : textArg(value, 200);
}
/** Register against the existing sender/main-frame guard; initialization is on first MuxBoost use only. */
export function registerMuxBoost(
  ipc: IpcMain,
  deps: {
    registry?: LocalRegistry;
    messageFiles?: import('../message-files.js').MessageFiles;
    jevCredentials?: import('../jev-savings-provider.js').JevCredentialExecutor;
    isPackaged: boolean;
    bundledAssetsRoot?: string;
    resolveProject: (id: string) => Promise<string>;
    visibleConversation?: (
      projectId: string,
      conversationId: string,
    ) => Promise<void>;
    visibleTurn?: (request: VisibleTurnRequest) => Promise<VisibleTurn>;
    emit: (event: LocalEvent) => void;
  },
): { hasUpdateWork: () => boolean; dispose: () => Promise<void>; killOnExit: () => void; workerEnabled:()=>Promise<boolean>; delegated:(task:unknown,signal:AbortSignal)=>ReturnType<MuxBoostService["delegated"]>; muxbotTurn:(projectId:string|null,text:string,threadId:string,signal:AbortSignal,policy:import("./local-action-authority.js").LocalApprovalPolicy,scopeDir?:string|null,eco?:boolean)=>Promise<import("../../muxboost/contracts.js").LocalThread>; reviewTools:()=>MuxBoostService["tools"]; reviewEnabled:()=>Promise<boolean>; inspectEnabled:()=>Promise<boolean>; inspectTurn:(projectId:string|null,text:string,signal?:AbortSignal)=>Promise<string>; inspectLocalReady:()=>Promise<string|null>; inspectSource:(conversationId:string)=>Promise<{projectId:string|null;title:string;providerLabel:string;modelId:string|null;messages:readonly {role:'user'|'assistant';text:string}[]}>;
    localBinding:(owner:string)=>Promise<import('../trusted-cross-files.js').CrossDestination>;
    ecoActions:()=>import("./local-action-authority.js").MuxBoostLocalActionAuthority;
    ecoEnabled:()=>Promise<boolean>;
    ecoLive:()=>boolean;
    ecoLease:()=>Promise<EcoLease|null>;
    ecoSessionPrefs:()=>Promise<{enabled:boolean;adaptiveSavings:boolean}>;
    setConnectorHost:(host:import("../connector-tools.js").ConnectorReadAccess|undefined)=>void } {
  let instance: MuxBoostService | undefined;
  const ecoLeases = new EcoLeaseHost(() => instance?.ecoToolsEnabled() === true);
  let connectorHost: import("../connector-tools.js").ConnectorReadAccess | undefined;
  const service = (): MuxBoostService => {
    const svc = (instance ??= new MuxBoostService(
      assetRoot(),
      deps.resolveProject,
      deps.isPackaged,
      event => { if(event.type === 'status') ecoLeases.refresh(); deps.emit(event); },
      deps.visibleConversation,
      deps.visibleTurn,
      deps.bundledAssetsRoot,
      undefined,
      deps.jevCredentials,
    ));
    svc.setConnectorHost(connectorHost);
    return svc;
  };
  let chat: MainLocalChat | undefined;
  const mainChat = () => {
    if (!deps.registry) throw Error('LOCAL_REGISTRY_UNAVAILABLE');
    return chat ??= new MainLocalChat(service(), deps.registry, deps.messageFiles);
  };
  deps.messageFiles?.bindLocalThreads((projectId,id)=>service().chats.load(projectId,id));
  ipc.handle("muxboost:importLocalChats", () => mainChat().importLegacy());
  ipc.handle("muxboost:newLocalConversation", (_e, id, draft) =>
    mainChat().create(
      project(id),
      draft === undefined || draft === null ? undefined : textArg(draft, 100_000),
    ));
  /**
   * beta.13.1 (F06): provider-neutral conversation metadata. The registry
   * stores navigation rows only — for local chats the transcript authority
   * is LocalChats, for provider chats it is registry.messages. One resolver
   * reads the correct store per backend so pickers never show 0 for a local
   * chat that has a real transcript. Read-only; no transcript duplication.
   */
  ipc.handle("muxboost:conversationMeta", async (_e, ids) => {
    if (!deps.registry) return {};
    const list = Array.isArray(ids) ? ids.slice(0, 500).map((i) => textArg(i, 128)) : [];
    const reg = await deps.registry.loadRegistry();
    const out: Record<string, { messageCount: number }> = {};
    for (const id of list) {
      const c = reg.conversations.find((x) => x.id === id);
      if (!c) continue;
      if (isLocalConversation(c)) {
        const thread = await service().chats.load(
          c.projectId === 'muxboost-no-project' ? null : c.projectId,
          c.id,
        );
        out[id] = {
          messageCount: thread.messages.filter(
            (m) => m.role === 'user' || m.role === 'assistant',
          ).length,
        };
      } else {
        out[id] = {
          messageCount: c.messages.filter(
            (m) => m.role === 'user' || m.role === 'assistant',
          ).length,
        };
      }
    }
    return out;
  });
  ipc.handle("muxboost:openLocalConversation", (_e, id) => mainChat().open(textArg(id,128),true));
  ipc.handle("muxboost:sendLocalConversation", (_e, id, text, skills, submission, authority) => mainChat().send(textArg(id,128),textArg(text,12000),cleanSkillSlugs(skills),submission,authority));
  ipc.handle("muxboost:localSkills", () => service().localSkillsState());
  ipc.handle("muxboost:setLocalSkill", (_e, slug, enabled) => service().setLocalSkillEnabled(textArg(slug,64), enabled === true));
  ipc.handle("muxboost:stopLocalConversation", async (_e, id) => {
    await mainChat().stop(textArg(id,128));
  });
  ipc.handle("muxboost:snapshot", async () => ({...await service().snapshot(), diagnostics: {
    models: Object.fromEntries((["eco","high"] as const).map(id=>[id,{path:join(service().root,'models',id,'model.gguf'),sha256:MODEL_PINS[id].sha256}])),
    importWarnings: chat?.importWarnings ?? [],
  }}));
  ipc.handle("muxboost:decideLocalAction", (_e, binding: unknown, choice: unknown) => service().actions.decide(binding, choice));
  ipc.handle("muxboost:localApprovalPolicy", (_e, id: unknown) => service().actions.policyOf(textArg(id, 128)));
  ipc.handle("muxboost:setLocalApprovalPolicy", async (_e, id: unknown, policy: unknown) => {
    const conversationId = textArg(id, 128);
    if (!isLocalApprovalPolicy(policy)) throw Error("INVALID_LOCAL_APPROVAL_POLICY");
    service().actions.setPolicy(conversationId, policy);
    if (deps.registry) {
      await persistLocalApprovalMode(deps.registry, conversationId, policy);
    }
    return service().actions.policyOf(conversationId);
  });
  ipc.handle("muxboost:prepareTurn", (_e, request: unknown) =>
    service().prepareTurn(request as TurnAssistRequest),
  );
  ipc.handle("muxboost:cancelAssist", (_e, generation: unknown) =>
    instance?.cancelAssist(textArg(generation, 200)),
  );
  ipc.handle("muxboost:refreshVisibleTurn", (_e, request: unknown) =>
    service().refreshVisibleTurn(request as VisibleTurnRequest),
  );
  ipc.handle("muxboost:configure", (_e, patch: unknown) =>
    service().configure(patch),
  );
  ipc.handle("muxboost:download", (_e, id: unknown) =>
    service().download(model(id)),
  );
  ipc.handle("muxboost:cancelDownload", (_e, id: unknown) =>
    service().cancelDownload(model(id)),
  );
  ipc.handle("muxboost:remove", (_e, id: unknown) =>
    service().remove(model(id)),
  );
  ipc.handle("muxboost:setupTools", () => service().setupTools());
  ipc.handle("muxboost:load", (_e, id: unknown) => service().load(model(id)));
  ipc.handle("muxboost:unload", (_e, id: unknown) =>
    service().unload(model(id)),
  );
  ipc.handle("muxboost:benchmark", (_e, id: unknown) =>
    service().benchmark(model(id)),
  );
  ipc.handle("muxboost:stop", () => instance?.stop());
  // The project-only legacy API resolves to the exact MAIN-selected registered local thread.
  function legacyOwner(projectId:string|null){const scope=requireConversationOperation();if(scope.project!==projectId||!scope.owner)throw Error('LOCAL_CONVERSATION_OWNERSHIP');return scope.owner;}
  ipc.handle("muxboost:thread", (_e, id: unknown) =>
    mainChat().open(legacyOwner(project(id))),
  );
  ipc.handle("muxboost:chat", (_e, id: unknown, text: unknown) =>
    mainChat().send(legacyOwner(project(id)),textArg(text,3000)),
  );
  ipc.handle("muxboost:assist", (_e, request: unknown) =>
    service().assist({...request as AssistRequest,conversationId:legacyOwner((request as AssistRequest)?.projectId)}),
  );
  ipc.handle("muxboost:preview", (_e, id: unknown, task: unknown) =>
    service().preview(textArg(id,200),textArg(task,1500),legacyOwner(textArg(id,200))),
  );
  ipc.handle(
    "muxboost:remember",
    (_e, id: unknown, messageId: unknown, category: unknown) =>
      service().remember(
        textArg(id, 200),
        textArg(messageId, 200),
        category as MemoryCategory,
        legacyOwner(textArg(id,200)),
      ),
  );
  ipc.handle("muxboost:clearCache", () => service().clearCache());
  ipc.handle("muxboost:clearMemory", () => service().clearMemory());
  return {
    localBinding:async owner=>{await mainChat().owner(owner);const snapshot=await service().snapshot();return {providerId:'muxboost-local',sessionId:'local:'+owner,modelId:'high',generation:service().runtime.admissionGeneration,modelSha256:MODEL_PINS.high.sha256,configuration:snapshot.preferences.localChat,entitlement:snapshot.entitlement} as import('../trusted-cross-files.js').CrossDestination;},
    reviewTools:()=>service().tools,
    inspectEnabled:async()=>{const s=await service().snapshot();return s.entitlement.entitled&&s.preferences.master;},
    reviewEnabled:async()=>{const s=await service().snapshot();return s.entitlement.entitled&&s.preferences.master&&!s.busy;},
    // Inspect (beta.12.5): one isolated read-only MU-1 reviewer turn. The
    // thread policy is forced to 'readonly' BEFORE the run so the tool loop
    // can never offer a mutating tool; the thread file is kept under
    // conversations/threads/inspect-* for audit, never in the registry.
    inspectTurn: async (projectId, text, signal) => {
      signal?.throwIfAborted();
      const threadId = 'inspect-' + randomUUID();
      service().actions.setPolicy(threadId, 'readonly');
      const thread = await service().chat(projectId, textArg(text, 120_000), threadId, signal);
      signal?.throwIfAborted();
      const last = [...thread.messages].reverse().find(m => m.role === 'assistant' && m.text.trim().length > 0);
      if (!last) throw Error('INSPECT_NO_RESPONSE');
      return last.text;
    },
    inspectLocalReady: () => service().availability(),
    // Registry-scoped transcript authority: local convs read their LocalChats
    // thread file (transcript authority), provider convs read registry rows.
    inspectSource: async (conversationId) => {
      if (!deps.registry) throw Error('LOCAL_REGISTRY_UNAVAILABLE');
      const conv = (await deps.registry.loadRegistry()).conversations.find(c => c.id === conversationId);
      if (!conv) throw Error('CONVERSATION_NOT_AUTHORIZED');
      const projectId =
        conv.projectId === 'muxboost-no-project' || conv.projectId === 'no-project'
          ? null
          : (conv.projectId ?? null);
      if (isLocalConversation(conv)) {
        const thread = await mainChat().open(conv.id);
        return {
          projectId,
          title: conv.legacyContext ? 'Coding chat' : conv.title,
          providerLabel: 'MU-1',
          modelId: 'high',
          messages: thread.messages
            .filter(m => !m.localOnlyHistory && (m.role === 'user' || m.role === 'assistant'))
            .map((m, i) => ({ id: m.id ?? `m${i}`, role: m.role as 'user' | 'assistant', text: m.text, at: m.at ?? '' })),
        };
      }
      const rows = conv.messages;
      const providerLabel = typeof conv.provider?.providerId === 'string' ? conv.provider.providerId : 'provider';
      const modelId = typeof conv.provider?.modelId === 'string' ? conv.provider.modelId : null;
      return {
        projectId,
        title: conv.legacyContext ? 'Coding chat' : conv.title,
        providerLabel,
        modelId,
        messages: rows
          .filter(m => !m.localOnlyHistory && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.state !== 'cancelled')
          .map((m, i) => ({ id: m.id ?? `m${i}`, role: m.role as 'user' | 'assistant', text: m.text as string, at: m.at ?? '' })),
      };
    },
    hasUpdateWork: () => instance?.hasUpdateWork() ?? false,
    workerEnabled:()=>service().workerEnabled(),
    delegated:(task,signal)=>service().delegated(task,signal),
    // MuxBot local engine (V1): one MU-1 turn per invocation on its own
    // muxbot-* thread, through the SAME Host action authority + policies.
    // The approval policy is bound to the thread BEFORE the run, exactly
    // like inspectTurn — never mid-flight.
    muxbotTurn: (projectId: string | null, text: string, threadId: string, signal: AbortSignal, policy: import("./local-action-authority.js").LocalApprovalPolicy, scopeDir?: string | null, eco?: boolean) => {
      const svc = service();
      svc.actions.setPolicy(threadId, policy);
      return eco
        ? svc.personalEcoChat(projectId, text, threadId, signal, scopeDir ?? null)
        : svc.chat(projectId, text, threadId, signal, undefined, scopeDir ?? null);
    },
    // beta.13.3 Meta→Eco bridge: the SHARED mutation authority (same
    // approval cards/policies as MU-1 local actions) and the canonical
    // Eco ON/OFF control (existing preferences.eco.enabled, loaded prefs).
    ecoActions: () => service().actions,
    ecoLive: () => service().ecoToolsEnabled(),
    ecoLease: async () => { await service().snapshot(); return ecoLeases.grant(); },
    ecoEnabled: async () => ecoSessionPreferences(await service().snapshot()).enabled && service().ecoToolsEnabled(),
    // Single snapshot read for the session-open gate: Eco ON/OFF plus the
    // Adaptive Savings toggle (V0; OFF by default, Eco-only meaning).
    ecoSessionPrefs: async () => {
      const prefs = ecoSessionPreferences(await service().snapshot());
      return service().ecoToolsEnabled() ? prefs : { enabled: false, adaptiveSavings: false };
    },
    // Canonical connector read access for MU-1's native belt — the same
    // bounded plugin store every provider surface binds to.
    setConnectorHost: (host) => {
      connectorHost = host;
      instance?.setConnectorHost(host);
    },
    dispose: async () => {
      ecoLeases.dispose();
      await instance?.dispose();
    },
    killOnExit: () => { ecoLeases.dispose(); instance?.runtime.killOnExit(); },
  };
}
