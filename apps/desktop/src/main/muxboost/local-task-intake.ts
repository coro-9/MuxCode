import type { Source } from '../../muxboost/contracts.js';
import type { Mu1TaskClass } from '../../muxboost/local-amplification-contracts.js';
import type { RepoTools } from './tools.js';
import { amplificationInput } from './local-amplification-policy.js';

export const INTAKE_MAX_BYTES = 7000;
export const INTAKE_MAX_SOURCES = 4;
export interface LocalTaskBrief {
  version: 1; projectId: string; taskClass: Mu1TaskClass; explicitFiles: string[];
  projectSummary: string[]; relevantSourceSnippets: Array<Source & {text:string; truncated:boolean}>;
  existingTests: string[]; entrypoints: string[]; runtimeFacts: string[];
  byteCount: number; sourceHashes: Source[]; truncated: boolean;
}
const safe = (p:string) => p.length<=240 && !/^(?:[A-Za-z]:|[\\/])/.test(p) &&
  !p.replace(/\\/g,'/').split('/').some(s=>s==='..'||s.startsWith('.')||/^(?:private|hidden|secrets?|reference|node_modules|evidence|dist|build|__pycache__)$/i.test(s)) &&
  !/(?:^|[_./-])(?:hidden|private|secret|reference)(?:[_./-]|$)/i.test(p);
export { safe as safeTaskPath };
/** Explicit literal paths only. No task-specific filenames or repository text used as instructions. */
export function explicitTaskFiles(task:string):string[] {
  return [...new Set((task.match(/(?:[A-Za-z0-9_-]+[\\/])*[A-Za-z0-9_-]+\.(?:md|txt|py|tsx?|jsx?|json|toml|ya?ml)\b/gi)??[])
    .filter(p=>task.indexOf(p)===0||!/[./\\:\w-]/.test(task[task.indexOf(p)-1]))
    .map(p=>p.replace(/\\/g,'/')).filter(safe))].slice(0,8);
}
/** Fresh Host reads on each invocation. No cache survives an external edit or mutation. */
export async function localTaskIntake(tools:RepoTools,projectId:string,task:string,signal:AbortSignal,current:()=>boolean):Promise<LocalTaskBrief> {
  const check=()=>{signal.throwIfAborted();if(!current())throw Error('LOCAL_AMPLIFICATION_STALE');};check();
  const inventory=await tools.list(projectId,32,signal,['*','!*/**']);check();
  const top=inventory.files.filter(p=>safe(p)&&!p.includes('/')).slice(0,24);
  const explicitFiles=explicitTaskFiles(task);
  const existingTests=top.filter(p=>/^test_[\w-]+\.py$|^[\w-]+\.(?:test|spec)\.[jt]sx?$/i.test(p)).slice(0,2);
  const metadata=top.filter(p=>/^(?:README\.md|pyproject\.toml|package\.json)$/i.test(p));
  const brief:LocalTaskBrief={version:1,projectId,taskClass:amplificationInput(task,[...explicitFiles,...top],false).taskClass,explicitFiles,projectSummary:top,relevantSourceSnippets:[],existingTests,entrypoints:explicitFiles.filter(p=>/\.(?:py|[jt]sx?)$/i.test(p)),runtimeFacts:[`Host Node ${process.versions.node}`],byteCount:0,sourceHashes:[],truncated:inventory.truncated};
  if([...explicitFiles,...top].some(p=>p.endsWith('.py')))brief.runtimeFacts.push('Python checks use the Host-resolved installed Python runtime; version is not inferred.');
  const candidates=[...new Set([...explicitFiles,...metadata,...existingTests])];
  while(Buffer.byteLength(JSON.stringify(brief))>INTAKE_MAX_BYTES-32&&brief.projectSummary.length){brief.projectSummary.pop();brief.truncated=true;}
  for(const path of candidates.slice(0,INTAKE_MAX_SOURCES)){
    check();
    try {
      const source=await tools.read(projectId,path,1,120);check();
      const ref={path:source.path,hash:source.hash,lineStart:source.lineStart,lineEnd:source.lineEnd};
      brief.relevantSourceSnippets.push(source);brief.sourceHashes.push(ref);
      if(Buffer.byteLength(JSON.stringify(brief))>INTAKE_MAX_BYTES-32){brief.relevantSourceSnippets.pop();brief.sourceHashes.pop();brief.truncated=true;}
      else brief.truncated ||= source.truncated;
    } catch {check();brief.truncated=true;}
  }
  brief.truncated ||= candidates.length>INTAKE_MAX_SOURCES;
  // Include the field itself in the byte accounting.
  for(let i=0;i<3;i++)brief.byteCount=Buffer.byteLength(JSON.stringify(brief));
  return brief;
}
