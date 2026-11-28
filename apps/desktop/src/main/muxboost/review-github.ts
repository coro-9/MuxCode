import {requireConversationOperation,finalConversationDispatch} from '../conversation-operation.js';
import { randomUUID } from "node:crypto";
import { readdir, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { IpcMain } from "electron";
import type { CopilotProvider } from "../providers/copilot.js";
import { CopilotMuxBoostTools } from "./copilot-tools.js";
import { DelegatedWorker } from "./worker.js";
import type { RepoTools } from "./tools.js";
import { object, keys, textArg } from "./tools.js";
import { REVIEW_BUILD, reviewEntitlement } from "./review-entitlement.js";

export const GITHUB_REVIEW_PROMPT = "Use muxboost_read to read muxboost-smoke.txt lines 1 through 4. Report its exact marker and cite the file. Do not modify files, execute commands, delegate, or access any other file. If the tool is unavailable, say so.";
/** Inert until the human prepares then explicitly consents. Uses the existing connected adapter only. */
export function registerReviewGithub(ipc: Pick<IpcMain,"handle">, deps: {
  provider: CopilotProvider; normalBridge: CopilotMuxBoostTools; tools: ()=>RepoTools;
  enabled: ()=>Promise<boolean>; busy: ()=>boolean;
}) {
  let running=false;
  let prepared: {consentId:string;projectId:string;projectPath:string;hash:string;modelId?:string;createdAt:number;owner:string|null;check:()=>void;connection:string}|undefined;
  const gate=async()=>{if(!REVIEW_BUILD||!reviewEntitlement(true).entitled||!await deps.enabled()||deps.busy()||running)throw Error("REVIEW_BRIDGE_UNAVAILABLE");if(deps.provider.connection().state!=="connected")throw Error("GITHUB_MUST_ALREADY_BE_CONNECTED");};
  const inspect=async(projectId:string)=>{
    const tools=deps.tools(),projectPath=await realpath(await tools.resolveProject(projectId));
    const files=await readdir(projectPath,{withFileTypes:true});
    if(files.length!==1||files[0].name!=="muxboost-smoke.txt"||!files[0].isFile()||files[0].isSymbolicLink())throw Error("USE_DISPOSABLE_DIRECTORY_WITH_ONLY_MUXBOOST_SMOKE_TXT");
    const source=await tools.read(projectId,"muxboost-smoke.txt",1,4);
    if(source.text.length>256)throw Error("REVIEW_MARKER_TOO_LARGE");
    return {projectPath,hash:source.hash};
  };
  ipc.handle("muxboost:githubReviewPrepare",async(_e,id:unknown,model:unknown)=>{
    await gate();const projectId=textArg(id,200),snapshot=await inspect(projectId);
    const modelId=model===undefined||model===null?undefined:textArg(model,200);
    const operation=requireConversationOperation();operation.check();
    prepared={consentId:randomUUID(),projectId,...snapshot,modelId,createdAt:Date.now(),owner:operation.owner,check:operation.check,connection:JSON.stringify(deps.provider.connection())};
    return {consentId:prepared.consentId,projectId,modelId,prompt:GITHUB_REVIEW_PROMPT,providerTurns:1,notice:"This submits ONE harmless GitHub Copilot turn and may consume provider usage. Only the read-only MuxBoost marker tool is accepted. No project mutation is authorized."};
  });
  ipc.handle("muxboost:githubReviewRun",async(_e,value:unknown)=>{
    const v=object(value);keys(v,["consentId","consent"]);
    await gate();const p=prepared;
    if(!p||v.consentId!==p.consentId||v.consent!=="RUN_ONE_READ_ONLY_COPILOT_TURN"||Date.now()-p.createdAt>300000)throw Error("REVIEW_CONSENT_REQUIRED");
    const operation=requireConversationOperation();p.check();if(operation.owner!==p.owner||JSON.stringify(deps.provider.connection())!==p.connection)throw Error("REVIEW_SCOPE_CHANGED");
    prepared=undefined;running=true;
    let session:Awaited<ReturnType<CopilotProvider["create"]>>|undefined,timer:ReturnType<typeof setTimeout>|undefined;
    let permissionRequested=false;
    const controller=new AbortController(),started=performance.now();
    const before=deps.provider.connection();
    const worker=new DelegatedWorker(deps.tools(),async()=>{throw Error("REVIEW_READ_ONLY");});
    const bridge=new CopilotMuxBoostTools({
      enabled:async()=>!controller.signal.aborted && reviewEntitlement(true).entitled && await deps.enabled(),
      resolve:async context=>{
        if(!session||context.providerId!=="copilot"||context.sessionId!==session.id||resolve(context.projectPath).toLowerCase()!==p.projectPath.toLowerCase())throw Error("REVIEW_SESSION_SCOPE");
        return {projectId:p.projectId,conversationId:"review-"+session.id};
      },
      execute:async(task,signal)=>{
        if(task.operation!=="READ"||task.profile!=="DETERMINISTIC"||task.inputs.path!=="muxboost-smoke.txt"||(task.inputs.lineStart??1)!==1||(task.inputs.lineEnd??4)>4)throw Error("REVIEW_READ_ONLY");
        return worker.execute(task,AbortSignal.any([signal,controller.signal]));
      },
    },true);
    try {
      const now=await inspect(p.projectId);if(now.projectPath!==p.projectPath||now.hash!==p.hash)throw Error("REVIEW_PROJECT_CHANGED");
      deps.provider.configureMuxBoost(bridge);
      session=await deps.provider.create(p.projectPath,p.modelId);
      timer=setTimeout(()=>{controller.abort();if(session)void deps.provider.cancel(session.id);},60000);
      p.check();if(JSON.stringify(deps.provider.connection())!==p.connection)throw Error('REVIEW_CONNECTION_CHANGED');
      const destination={...deps.provider.connection(),sessionId:session.id,modelId:session.modelId};
      if(!await operation.confirm('Run one read-only Copilot marker diagnostic?',JSON.stringify(destination)+'\nProject: '+p.projectId+'\nFile: muxboost-smoke.txt\nSHA-256: '+p.hash+'\nMay consume provider usage.'))throw Error('REVIEW_NATIVE_CANCELLED');
      const final=await inspect(p.projectId);p.check();if(final.hash!==p.hash||JSON.stringify(deps.provider.connection())!==p.connection)throw Error('REVIEW_SCOPE_CHANGED');
      await finalConversationDispatch(destination);
      const response=await deps.provider.send(session.id,{text:GITHUB_REVIEW_PROMPT},{delta:()=>{},resolved:()=>{},approval:()=>{permissionRequested=true;controller.abort();if(session)void deps.provider.cancel(session.id);}});
      const after=await inspect(p.projectId),connection=deps.provider.connection();
      const marker=(await deps.tools().readText(p.projectId,"muxboost-smoke.txt")).text.trim();
      return {status:controller.signal.aborted?"CANCELLED":"COMPLETE",durationMs:performance.now()-started,sessionId:session.id,trace:bridge.diagnostics(),markerMatched:!!marker&&response.text.includes(marker),projectUnchanged:after.hash===p.hash,connectionUnchanged:connection.state===before.state&&connection.generation===before.generation,permissionRequested};
    } catch {throw Error("REVIEW_BRIDGE_FAILED_NO_RETRY");}
    finally {clearTimeout(timer);controller.abort();deps.provider.configureMuxBoost(deps.normalBridge);if(session)await deps.provider.release(session.id);running=false;}
  });
}
