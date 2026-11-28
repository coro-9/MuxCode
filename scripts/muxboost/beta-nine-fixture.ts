import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {blankRegistry,addProject,addConversation,validateRegistry,updateConversation,setDraft,type ProjectRegistry} from '@muse-code-desktop/domain/projects';
import {MuxBoostService} from '../../apps/desktop/src/main/muxboost/service.js';
import {MainLocalChat} from '../../apps/desktop/src/main/muxboost/main-chat.js';
import {assetRoot} from '../../apps/desktop/src/main/muxboost/owned-paths.js';
import {Artifacts} from '../../apps/desktop/src/main/muxboost/artifacts.js';
import {ModelDownloads} from '../../apps/desktop/src/main/muxboost/downloads.js';
import {LocalRuntime} from '../../apps/desktop/src/main/muxboost/runtime.js';
import type {LocalEvent} from '../../apps/desktop/src/muxboost/contracts.js';
export async function fixture(emit:(event:LocalEvent)=>void=()=>{}) {
 const root=resolve('scripts/muxboost/.build/beta9/fixture-'+randomUUID()),project=join(root,'project');await mkdir(project,{recursive:true});await writeFile(join(project,'hello.txt'),'before\n');await writeFile(join(project,'example.ts'),'export function greeting() { return "hello"; }\n');
 const p=addProject(blankRegistry(),project,'Review project');const c=addConversation(p.registry,p.project.id,'Cloud fixture');let registry:ProjectRegistry={...c.registry,conversations:[{...c.conversation,messages:[{id:'cloud-user',role:'user',text:'Cloud history stays here.',state:'sent',at:new Date().toISOString()}]}]};
 const registryFile=join(root,'registry.json');const save=async(r:ProjectRegistry)=>{registry=validateRegistry(r);await writeFile(registryFile,JSON.stringify(registry));};await save(registry);
 const deps={loadRegistry:async()=>registry,saveRegistry:save};
 const service=new MuxBoostService(join(root,'store'),async id=>{if(id!==p.project.id)throw Error('PROJECT_NOT_AUTHORIZED');return project;},false,emit);
 service.downloads.verify=async()=>false;service.artifacts.verify=async()=>true;service.runtime.unload=async()=>{};
 service.tools.list=async()=>({files:['hello.txt','example.ts'],truncated:false});
 const state={steps:[] as any[],answer:'Hello from High Performance.',slow:false,calls:0};
 const complete=async(_id:any,_gpu:any,_messages:any,options:any)=>{state.calls++;options.signal?.throwIfAborted();if(state.slow)await new Promise<void>((res,rej)=>{options.signal?.addEventListener('abort',()=>rej(Error('Cancelled')),{once:true});});const content=options.schema?JSON.stringify(state.steps.shift()??{tool:'answer',arguments:{}}):state.answer;options.onToken?.(content);return {choices:[{message:{content},finish_reason:'stop'}]};};
 service.runtime.complete=complete;
 await service.configure({master:true});
 for(const id of ['eco','high']as const)Object.assign(service.downloads.states[id],{state:'READY',verifiedAt:new Date().toISOString(),bytes:id==='high'?2679710688:688065920,totalBytes:id==='high'?2679710688:688065920});
 const main=new MainLocalChat(service,deps);
 const real=async()=>{const downloads=new ModelDownloads(assetRoot());await downloads.verify('high');if(downloads.states.high.state!=='READY')throw Error('Real High model not verified');const runtime=new LocalRuntime(join(root,'runtime'),new Artifacts(assetRoot()),downloads);(service as any).runtime=runtime;(service as any).downloads=downloads;await service.configure({localChat:{high:{gpu:false},ecoReviewer:{enabled:false,gpu:false}}});return runtime;};
 const simulated=()=>{service.runtime.complete=complete;service.runtime.unload=async()=>{};};
 return {root,project,projectId:p.project.id,cloudId:c.conversation.id,deps,service,main,state,real,simulated,registryFile};
}
