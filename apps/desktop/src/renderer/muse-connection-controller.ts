import {runPostLoginPrepare} from './post-login-prepare.js';
import type {PreloadApi,AuthEvent,ProviderConnection} from '@muse-code-desktop/shared-contracts';
/** Live handles survive intentional transport parking, never lost authority. */
export function retainLegacyMuseBinding(connection:ProviderConnection):boolean{
  return connection.state==='connected'||connection.state==='connecting';
}
/** Persistent app-lifetime trigger. Presentation mounting never owns auth recovery. */
export function observeMuseConnection(api:PreloadApi,changed:()=>void):()=>void{
  let disposed=false,epoch=0,prepared=false,inflight:Promise<unknown>|null=null,rearmBudget=3;
  const prepare=():void=>{
    if(prepared||inflight||disposed)return;prepared=true;const captured=epoch;
    inflight=runPostLoginPrepare({terminal:'succeeded',getHostState:async()=>(await api.runtimeStatus()).hostState,repairHost:()=>api.repairRuntime(),isCancelled:()=>disposed||captured!==epoch,onHostReady:changed,onPrepareFailed:changed,repairFailedDetail:'The Muse runtime needs attention.'}).finally(()=>{inflight=null;if(!disposed)changed();});
  };
  const off=api.onEvent('auth:event',raw=>{
    const e=raw as AuthEvent;if(!e||disposed)return;
    if(e.type==='challenge'){epoch++;prepared=false;rearmBudget=3;}
    if(e.type==='cancelled'||e.type==='failed'){epoch++;prepared=false;rearmBudget=3;}
    if(e.type==='succeeded')prepare();
    changed();
  });
  const offProvider=api.onEvent('provider:event',raw=>{
    const e=raw as {type?:string;connection?:{providerId?:string;state?:string}};
    if(e.type!=='connection'||e.connection?.providerId!=='muse')return;
    // DEV-OBS-01: a proven-but-stopped host publishes 'attention' (provider:list
    // inspect, auth/host transitions). The mount-time authStatus() check can
    // resolve before auth init loads persisted proof, so this arm is what
    // actually restores cold-boot auto-connect. The pre-autosleep code
    // re-armed on EVERY such event — an unbounded retry storm on persistent
    // failure. Bound it per auth epoch; manual Reconnect stays the escape.
    // 'disconnected' never arms — owner Disconnect and missing proof stay
    // authoritative.
    if(e.connection.state==='attention'&&!inflight&&!disposed&&rearmBudget>0){rearmBudget--;prepared=false;prepare();}
    changed();
  });
  void api.authStatus().then(a=>{if(a.lastProven&&!disposed)prepare();}).catch(()=>undefined);
  return ()=>{disposed=true;epoch++;off();offProvider();};
}
