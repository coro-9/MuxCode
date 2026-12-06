import type { AppUpdateState, ManualInstallerState } from '@muse-code-desktop/shared-contracts';
import { createGitHubHttpsTransport } from './github-update-https.js';
import { discoverGitHubUpdate, type DiscoveryContext } from './github-update-discovery.js';
import { GITHUB_UPDATE_SOURCE } from './publisher-update-config.js';
import { openManualObserver } from './manual-update-observation.js';
import { readInstallerBinding, saveVerifiedInstaller, type VerifiedInstaller } from './manual-update-download.js';

export interface ManualOffer { readonly installer: VerifiedInstaller; readonly validForMs: number }
interface ManualDownloadDeps {
  check(signal: AbortSignal): Promise<ManualOffer | null>;
  save(offer: ManualOffer, directory: string, signal: AbortSignal): Promise<string>;
}
export function installedManualDownloads(installedVersion: string, executable: string): ManualDownloadDeps {
  const source=GITHUB_UPDATE_SOURCE, transport=createGitHubHttpsTransport();
  const context=(signal:AbortSignal):DiscoveryContext=>({signal,current:()=>!signal.aborted,
    now:()=>{throw Error('protected-clock-required');},installedVersion,lastAcceptedVersion:installedVersion});
  async function check(signal:AbortSignal):Promise<ManualOffer|null> {
    if(!source) throw Error('manual-update-unconfigured');
    const observe=await openManualObserver(installedVersion,executable);
    const start=await observe(), ctx={...context(signal),lastAcceptedVersion:start.version,acceptedMetadataSha256:start.metadataSha256,
      currentTime:async()=>(await observe()).earliest};
    const result=await discoverGitHubUpdate(source,transport,ctx);
    if(!result.ok){
      if(result.reason==='version-not-advanced')return null;
      throw Error('manual-discovery-refused');
    }
    const claim={version:result.descriptor.version,expiresAt:result.descriptor.expiresAt,issuer:result.issuer,
      keyId:result.keyId,publicKeyPem:source.publisher.publicKeyPem,metadataSha256:result.metadataSha256};
    const confirm=async(hash:string)=>{
      const next=await observe({...claim,metadataSha256:hash});
      if(next.version!==start.version || next.metadataSha256!==start.metadataSha256 || next.earliest<start.earliest || next.latest>=claim.expiresAt || signal.aborted) throw Error('manual-security-state-changed');
      return next;
    };
    await confirm(claim.metadataSha256);
    const installer=await readInstallerBinding(source,transport,ctx,result);
    await confirm(installer.bindingSha256);
    const fresh=await confirm(claim.metadataSha256);
    return {installer,validForMs:Math.min(5*60_000,claim.expiresAt-fresh.latest)};
  }
  return {check,save:async (offer,directory,signal)=>{
    if(!source)throw Error('manual-update-unconfigured');
    return saveVerifiedInstaller(source,transport,context(signal),offer.installer,directory,
      async()=>(await check(signal))?.installer??null);
  }};
}

export function createManualUpdateDownloads(deps:ManualDownloadDeps) {
  let state:ManualInstallerState={state:'unavailable'}, offer:ManualOffer|null=null;
  let busy:Promise<void>|undefined, started=false;
  const cancellation=new AbortController(), listeners=new Set<(value:ManualInstallerState)=>void>();
  let timer:ReturnType<typeof setTimeout>|undefined;
  function publish(value:ManualInstallerState) {state=value;for(const listener of listeners){try{listener({...value});}catch{}}}
  function schedule(ms:number) {
    clearTimeout(timer);
    if(!cancellation.signal.aborted){timer=setTimeout(refresh,Math.max(1,ms));timer.unref();}
  }
  function refresh() {
    if(busy || cancellation.signal.aborted)return;
    offer=null;publish({state:'unavailable'});
    busy=(async()=>{
      try{
        const next=await deps.check(cancellation.signal);
        if(cancellation.signal.aborted)return;
        offer=next;
        publish(next?{state:'available',version:next.installer.version}:{state:'current'});
        schedule(next?.validForMs??30*60_000);
      }catch{if(!cancellation.signal.aborted)schedule(60_000);}
    })().finally(()=>{busy=undefined;});
  }
  return {
    begin(graceMs=0){if(!started){started=true;if(graceMs>0)schedule(graceMs);else refresh();}},
    automaticStatus(value:AppUpdateState){
      if(!started || busy || cancellation.signal.aborted)return;
      if(value.state==='current' && value.reason==='version-not-advanced'){
        clearTimeout(timer);offer=null;publish({state:'current'});schedule(30*60_000);
      }else if(!offer && (value.state==='blocked' || value.state==='disabled' ||
          (value.state==='checking' && value.reason==='authenticated-release-found') ||
          (value.state==='current' && value.reason==='update-prepared-for-normal-exit'))){
        clearTimeout(timer);refresh();
      }
    },
    state:()=>({...state}),
    subscribe(listener:(value:ManualInstallerState)=>void){listeners.add(listener);return()=>listeners.delete(listener);},
    async download(choose:()=>Promise<string|undefined>,reveal:(file:string)=>void,current:()=>boolean,lifetime:AbortSignal) {
      if(busy||!offer||state.state!=='available'||cancellation.signal.aborted||!current())return;
      clearTimeout(timer);const expected=offer;offer=null;
      const signal=AbortSignal.any([cancellation.signal,lifetime]);
      publish({state:'saving',version:expected.installer.version});
      busy=(async()=>{
        try{
          const directory=await choose();if(!directory || !current() || cancellation.signal.aborted)return;
          const fresh=await deps.check(signal);
          if(!fresh || fresh.installer.bindingSha256!==expected.installer.bindingSha256 || !current())throw Error('manual-offer-changed');
          const file=await deps.save(fresh,directory,signal);
          if(current()&&!cancellation.signal.aborted){reveal(file);publish({state:'saved',version:fresh.installer.version});}
        }catch{if(!cancellation.signal.aborted)publish({state:'failed',version:expected.installer.version});}
      })().finally(()=>{busy=undefined;if(state.state==='saving')publish({state:'unavailable'});schedule(state.state==='saved'?60_000:1000);});
      await busy;
    },
    dispose(){cancellation.abort();clearTimeout(timer);offer=null;listeners.clear();}
  };
}
export type ManualUpdateDownloads = ReturnType<typeof createManualUpdateDownloads>;
