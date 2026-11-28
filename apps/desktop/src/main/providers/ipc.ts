import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import {
  isProviderId,
  sameProviderScope,
  type BundledSkillTarget,
  type ProviderEvent,
  type ProviderId,
  type ProviderConnection,
} from '@muse-code-desktop/shared-contracts';
import { ProviderCoordinator, ProviderFault } from './core.js';
import {MuseTurnInterrupted} from '../muse-interrupted.js';
import { ProviderUsage } from './usage.js';
import type { BundledSkillStore } from './bundled-skill-store.js';
import type { RuntimeRegistry } from './runtime-registry.js';
import type { Dialog, Shell } from 'electron';
import { startupMark } from '../startup-metrics.js';
import {commandsFor} from './commands.js';
export function registerProviderIpc(
  ipc: IpcMain,
  coordinator: ProviderCoordinator,
  valid: (event: IpcMainInvokeEvent) => boolean,
  emit: (e: ProviderEvent) => void,
  runtime?: { registry: RuntimeRegistry; dialog: Dialog; shell: Shell },
  skills?: BundledSkillStore,
  ready: Promise<void> = Promise.resolve(),
  canRestore: () => boolean = () => true,
): (() => void) & { clearVisibility: () => void; focus:(active:boolean)=>void } {
  const openedLogin=new Map<string,string>();
  // An admitted Connect may finish immediately or complete through a later device-login event.
  // Only a verified success may authorize a future launch. A pending attempt is never serialized.
  const pendingRestore = new Map<ProviderId, {waiting: boolean}>();
  function observeRestore(connection: ProviderConnection, returned = false): void {
    const id = connection.providerId;
    const attempt = pendingRestore.get(id);
    if (!attempt) return;
    if (connection.state === 'connected' && connection.authentication === 'signed-in' && connection.connectionEnabled === true && !connection.requiresSignIn) {
      pendingRestore.delete(id);
      runtime?.registry.setExplicitRestore(id,true);
    } else if (returned || attempt.waiting) {
      if (connection.state === 'connecting') attempt.waiting = true;
      else pendingRestore.delete(id);
    }
  }
  const off = coordinator.subscribe((e) => {
    if(e.type === 'connection') observeRestore(e.connection);
    if (e.type !== 'usage') emit(e);
    if(e.type==='connection'&&runtime&&e.connection.providerId!=='muse'&&e.connection.login){
      const c=e.connection,attempt=c.login!.attemptId;
      if(openedLogin.get(c.providerId)!==attempt){openedLogin.set(c.providerId,attempt);void runtime.registry.openLogin(c.providerId,attempt,runtime.shell).catch(()=>undefined);}
    }
  });
  const usage = new ProviderUsage(coordinator, (u) =>
    emit({ type: 'usage', usage: u }),
  );
  const handle = (name: string, fn: (...args: unknown[]) => unknown): void => {
    ipc.handle(name, async (event, ...args) => {
      if (!valid(event)) throw Error('IPC_SENDER');
      try {
        const result = await fn(...args);
        if (['provider:models','provider:skills','provider:usage'].includes(name) && isProviderId(args[0])) startupMark(args[0]+'-initial-'+name.slice(9)+'-settled');
        return result;
      } catch (e) {
        throw new Error(
          e instanceof ProviderFault||e instanceof MuseTurnInterrupted
            ? e.code + ': ' + e.message
            : 'The provider request failed.',
        );
      }
    });
  };
  const adapter = (id: unknown) => {
    if (!isProviderId(id)) throw new ProviderFault('invalid-input');
    return coordinator.adapter(id);
  };
  const restoring = new Map<import('@muse-code-desktop/shared-contracts').ProviderId, Promise<void>>();
  handle('provider:list', () => {
    for (const row of coordinator.list()) {
      const id = row.descriptor.id;
      if (restoring.has(id)) continue;
      const work = ready.then(() => {if(!canRestore())return;startupMark(id+'-verify-init-start');return coordinator.adapter(id).inspect();}).then(() => undefined).catch(() => undefined).finally(() => {
        startupMark(id+'-verify-init-settled');
        restoring.delete(id);
        emit({ type: 'connection', connection: coordinator.adapter(id).connection() });
      });
      restoring.set(id, work);
    }
    // The shell receives all three identities immediately. Each official account
    // check finishes independently; no conversation/native session is consulted.
    return coordinator.list().map(row => ({...row, connection: {...row.connection,
      restoring: restoring.has(row.descriptor.id) && row.connection.authentication === 'unknown' && row.connection.state !== 'error' && row.connection.state !== 'unsupported'}}));
  });
  handle('provider:connect', (id, mode) => {
    if (mode !== undefined && mode !== 'browser' && mode !== 'device')
      throw new ProviderFault('invalid-input');
    adapter(id);
    if(!isProviderId(id))throw new ProviderFault('invalid-input');
    const attempt = {waiting:false};
    return coordinator.connect(id,mode,()=>{
      if(id === 'muse' || !runtime) return;
      runtime.registry.setExplicitRestore(id,false);
      pendingRestore.set(id,attempt);
    }).then(connection=>{
      if(pendingRestore.get(id) === attempt) observeRestore(connection,true);
      return connection;
    },error=>{
      if(pendingRestore.get(id) === attempt) pendingRestore.delete(id);
      throw error;
    });
  });
  handle('provider:cancelConnect', async (id) => {
    const a = adapter(id);
    if(isProviderId(id)&&id!=='muse')runtime?.registry.setup?.cancel(id);
    if (!a.cancelConnect) throw new ProviderFault('unsupported');
    if(!isProviderId(id))throw new ProviderFault('invalid-input');
    pendingRestore.delete(id);
    try { runtime?.registry.setExplicitRestore(id,false); }
    finally { await coordinator.cancelConnect(id); }
  });
  const disconnectOrSignOut=async(id:unknown,signOut:boolean):Promise<void>=>{
    if (!isProviderId(id)) throw new ProviderFault('invalid-input');
    if(id!=='muse'&&runtime?.registry.setup?.isPreparing(id))throw new ProviderFault('busy','Cancel or finish runtime setup before changing this connection.');
    const busy=coordinator.hasWork(id);
    if(busy||signOut){
      if(!runtime)throw new ProviderFault('busy','A confirmation is required before this account action.');
      const scope=id==='codex'?'Signs out only the OpenAI account stored by MuxCode. Other Codex apps keep their own authentication.':id==='copilot'?'GitHub stores this account credential in the Windows credential manager. Signing out may also sign out Copilot CLI clients using the same credential. Disconnect keeps that credential.':id==='kimi'?'Signs out only the Kimi account stored by MuxCode in its private home. Other Kimi Code clients keep their own authentication.':id==='grok'?'Signs out only the xAI account stored by MuxCode in its private home. Other Grok clients keep their own authentication.':'Official Meta logout can also affect Muse clients using this account.';
      const r=await runtime.dialog.showMessageBox({type:'warning',title:'MuxCode',message:busy?'This provider has active work.':`Sign out of ${coordinator.adapter(id).descriptor.name}?`,detail:(busy?'Stop targets the original provider sessions. Meta Stop ends local observation; remote completion may continue. ':'')+(signOut?scope+' Browser SSO and website cookies are retained.':'Disconnect retains official authentication.'),buttons:busy?['Cancel / finish work',signOut?'Stop and sign out':'Stop and disconnect']:['Cancel','Sign out'],defaultId:0,cancelId:0});
      if(r.response!==1)return;
    }
    pendingRestore.delete(id);
    try { runtime?.registry.setExplicitRestore(id,false); }
    finally {
      if(busy) await coordinator.stopAndDisconnect(id,signOut);
      else if(signOut) await coordinator.signOut(id);
      else await coordinator.disconnect(id);
    }
  };
  handle('provider:disconnect',id=>disconnectOrSignOut(id,false));
  handle('provider:signOut',id=>disconnectOrSignOut(id,true));
  handle('provider:context',(id,sessionId)=>{if(!isProviderId(id)||typeof sessionId!=='string'||!sessionId||sessionId.length>256)throw new ProviderFault('invalid-input');return coordinator.context(id,sessionId);});
  handle('provider:setup',async(id,action)=>{
    if(!runtime?.registry.setup || !isProviderId(id) || id==='muse' || !['inspect','consent','cancel'].includes(String(action)))throw new ProviderFault('invalid-input');
    if(action==='cancel'){runtime.registry.setup.cancel(id);return;}
    if(coordinator.hasWork(id))throw new ProviderFault('busy');
    if(action==='inspect')await runtime.registry.setup.inspect(id);else await runtime.registry.setup.start(id);
  });
  handle('provider:models', (id, sessionId) => {
    if (
      sessionId !== undefined &&
      (typeof sessionId !== 'string' || sessionId.length > 256)
    )
      throw new ProviderFault('invalid-input');
    return adapter(id).models(sessionId as string | undefined);
  });
  handle('provider:usage', (id) => {
    adapter(id);
    return usage.read(
      id as import('@muse-code-desktop/shared-contracts').ProviderId,
    );
  });
  /**
   * MUX-04 bundled skills (codex/copilot only): manifest inventory plus
   * MuxCode-managed enablement. Muse keeps its existing skills:list path;
   * global skill stores are never touched (see BundledSkillStore).
   */
  const bundledTarget = (id: unknown): BundledSkillTarget => {
    if (id !== 'muse' && id !== 'codex' && id !== 'copilot' && id !== 'kimi' && id !== 'grok')
      throw new ProviderFault('invalid-input');
    return id;
  };
  const skillReport=async(id:BundledSkillTarget)=>{
    let stage='connection';
    try {
    if (!skills) throw new ProviderFault('unavailable');
    const a=adapter(id),scope=a.connection();
    stage='runtime-catalog';
    let report;
    try{report=await a.runtimeSkills?.();}
    catch(e){if(e instanceof ProviderFault&&e.code==='stale-binding')throw e;report={scope,skills:[],unavailable:'Runtime Skills could not be verified. MuxCode bundled enablement remains available.'};}
    if(!sameProviderScope(scope,a.connection()))throw new ProviderFault('stale-binding');
    stage='bundled-catalog';
    const bundled=a.bundledSkills?await a.bundledSkills():skills.list(id);
    if(!sameProviderScope(scope,a.connection()))throw new ProviderFault('stale-binding');
    const result={...bundled,runtime:report??{scope,skills:[],unavailable:'Provider/runtime Skills are not exposed by this connection.'}};
    stage='command-catalog';
    commandsFor(coordinator).learn(result);
    return result;
    } catch(error) {
      // Preserve the failure. Log only closed provider/stage/category metadata,
      // never raw errors, paths, catalog entries, credentials or request args.
      console.warn(JSON.stringify({event:'provider_skills_failure',providerId:id,stage,category:error instanceof ProviderFault?'provider-fault':'unexpected'}));
      throw error;
    }
  };
  for(const id of ['muse','codex','copilot','kimi','grok'] as const)commandsFor(coordinator).setRefresh(id,()=>skillReport(id));
  handle('provider:skills', (id) => skillReport(bundledTarget(id)));
  handle('provider:skillSet', async (id, skillId, enabled) => {
    if (typeof skillId !== 'string' || typeof enabled !== 'boolean')
      throw new ProviderFault('invalid-input');
    if (!skills) throw new ProviderFault('unavailable');
    const target=bundledTarget(id),a=adapter(target);
    commandsFor(coordinator).invalidate(target);
    if(skillId.startsWith(target+':runtime:')){
      if(!a.setRuntimeSkillEnabled)throw new ProviderFault('unsupported');
      await a.setRuntimeSkillEnabled(skillId,enabled);
    }else if(a.setBundledSkillEnabled)await a.setBundledSkillEnabled(skillId,enabled);else skills.setEnabled(target,skillId,enabled);
    emit({type:'skills-changed',scope:a.connection()});
    return skillReport(target);
  });
  handle('provider:usageVisible', (lease, visible) => {
    if (
      typeof lease !== 'string' ||
      lease.length > 128 ||
      typeof visible !== 'boolean'
    )
      throw new ProviderFault('invalid-input');
    usage.visible(lease, visible);
  });
  handle('provider:runtimePick', (id) => {
    if (!runtime || !isProviderId(id)) throw new ProviderFault('invalid-input');
    if(id!=='muse'&&runtime.registry.setup?.isPreparing(id))throw new ProviderFault('busy');
    return runtime.registry.pick(id, runtime.dialog, coordinator);
  });
  handle('provider:loginOpen', (id, attempt) => {
    if (
      !runtime ||
      !isProviderId(id) ||
      typeof attempt !== 'string' ||
      attempt.length > 128
    )
      throw new ProviderFault('invalid-input');
    return runtime.registry.openLogin(id, attempt, runtime.shell);
  });
  return Object.assign(
    () => {
      off();
      usage.dispose();
    },
    { clearVisibility: () => usage.clearVisibility(),focus:(active:boolean)=>usage.visible('main-window',active) },
  );
}
