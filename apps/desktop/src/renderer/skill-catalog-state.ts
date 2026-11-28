import {useEffect,useSyncExternalStore} from 'react';
import type {PreloadApi,ProviderConnection,ProviderEvent,ProviderId,ProviderSkillsReport,SkillListReport} from '@muse-code-desktop/shared-contracts';

export interface SkillStateSnapshot<T>{readonly report:T|null;readonly error:string|null;readonly busy:string|null;}
/** One renderer mirror of main-owned enablement. A later refresh/mutation fences
 * every earlier response. Composer and Settings subscribe to this same object. */
export class SkillState<T>{
  private value:SkillStateSnapshot<T>={report:null,error:null,busy:null};
  private epoch=0;
  private operation=0;
  scopeKey:string|null=null;
  private readonly listeners=new Set<()=>void>();
  constructor(private readonly load:()=>Promise<T>){}
  readonly snapshot=():SkillStateSnapshot<T>=>this.value;
  readonly subscribe=(fn:()=>void):(()=>void)=>{this.listeners.add(fn);return ()=>this.listeners.delete(fn);};
  private update(patch:Partial<SkillStateSnapshot<T>>):void{this.value={...this.value,...patch};for(const fn of this.listeners)fn();}
  clear():void{this.epoch++;this.operation++;this.update({report:null,error:null,busy:null});}
  bindScope(key:string):void{if(this.scopeKey!==key){this.scopeKey=key;this.clear();}}
  async refresh():Promise<void>{const epoch=++this.epoch;try{const report=await this.load();if(epoch===this.epoch)this.update({report,error:null});}catch(e){if(epoch===this.epoch)this.update({report:null,error:e instanceof Error?e.message:'Skills could not be loaded.'});}}
  async mutate(id:string,write:()=>Promise<unknown>):Promise<boolean>{
    if(this.value.busy!==null)return false;
    const operation=++this.operation;
    this.epoch++;this.update({busy:id,error:null});
    try{await write();if(operation!==this.operation)return false;await this.refresh();return operation===this.operation;}
    catch(e){if(operation===this.operation){await this.refresh();if(operation===this.operation)this.update({error:e instanceof Error?e.message:'The Skill could not be changed.'});}return false;}
    finally{if(operation===this.operation)this.update({busy:null});}
  }
}
const nativeStates=new WeakMap<PreloadApi,Map<ProviderId,SkillState<ProviderSkillsReport>>>();
const museStates=new WeakMap<PreloadApi,SkillState<SkillListReport>>();
export function nativeSkillsState(api:PreloadApi,id:ProviderId):SkillState<ProviderSkillsReport>{
  let map=nativeStates.get(api);if(!map){map=new Map();nativeStates.set(api,map);}let state=map.get(id);
  if(!state){state=new SkillState(()=>api.providerSkills(id));map.set(id,state);}return state;
}
export function museSkillsState(api:PreloadApi):SkillState<SkillListReport>{let state=museStates.get(api);if(!state){state=new SkillState(()=>api.skillList());museStates.set(api,state);}return state;}
export function skillsConnectionKey(connection:(Partial<Omit<ProviderConnection,'state'>>&{state:string})|undefined):string{return connection?JSON.stringify([connection.providerId,connection.connectionId,connection.runtimeId,connection.generation,connection.accountId,connection.state]):'unavailable';}
export function useNativeSkills(api:PreloadApi,id:ProviderId,active:boolean,scopeKey='unspecified'):SkillStateSnapshot<ProviderSkillsReport>{
  const state=nativeSkillsState(api,id),snapshot=useSyncExternalStore(state.subscribe,state.snapshot,state.snapshot);
  useEffect(()=>{
    state.bindScope(scopeKey);
    if(!active){state.clear();return;}
    void state.refresh();
    return api.onEvent?.('provider:event',raw=>{
      const e=raw as ProviderEvent;
      if(e.type==='skills-changed'&&e.scope.providerId===id)void state.refresh();
      if(e.type==='connection'&&e.connection.providerId===id){state.bindScope(skillsConnectionKey(e.connection));if(e.connection.state==='connected')void state.refresh();}
    });
  },[api,id,active,state,scopeKey]);
  return active&&state.scopeKey===scopeKey?snapshot:{report:null,error:null,busy:null};
}
export function useMuseSkills(api:PreloadApi,active:boolean,scopeKey='unspecified'):SkillStateSnapshot<SkillListReport>{
  const state=museSkillsState(api),snapshot=useSyncExternalStore(state.subscribe,state.snapshot,state.snapshot);
  useEffect(()=>{
    state.bindScope(scopeKey);if(!active){state.clear();return;}
    void state.refresh();
    return api.onEvent?.('provider:event',raw=>{const e=raw as ProviderEvent;if(e.type==='connection'&&e.connection.providerId==='muse'){state.bindScope(skillsConnectionKey(e.connection));if(e.connection.state==='connected')void state.refresh();}});
  },[api,state,active,scopeKey]);
  return active&&state.scopeKey===scopeKey?snapshot:{report:null,error:null,busy:null};
}
