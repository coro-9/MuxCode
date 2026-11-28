import { resolveTestRunnerExe, spawnProcessRunner } from './eco-executor.js';
import type { RepoTools } from './tools.js';
/** Host-owned argv; canonical installed-runtime resolver/process executor. No model shell or args. */
export async function runLocalPythonTests(tools:RepoTools,projectId:string,signal:AbortSignal,current:()=>boolean){
  signal.throwIfAborted();if(!current())throw Error('LOCAL_AMPLIFICATION_STALE');
  // Canonical project inventory checks authorization before resolving a process cwd.
  await tools.list(projectId,1,signal);
  const cwd=await tools.resolveProject(projectId);
  const result=await spawnProcessRunner(resolveTestRunnerExe('python'),['-m','unittest','discover','-v'],{cwd,signal,timeoutMs:30000,capBytes:10000});
  signal.throwIfAborted();if(!current())throw Error('LOCAL_AMPLIFICATION_STALE');
  return {status:result.exitCode===0&&!result.timedOut?'OK':'FAILED',...result};
}
/** Syntax checking uses fixed Host argv and bounded authorized project paths. */
export async function runLocalPythonCompile(tools:RepoTools,projectId:string,signal:AbortSignal,current:()=>boolean){
  signal.throwIfAborted();if(!current())throw Error('LOCAL_AMPLIFICATION_STALE');
  const inventory=await tools.list(projectId,32,signal,['*.py','!*/**']);
  const files=inventory.files.filter(p=>/^[\w.-]+\.py$/.test(p)).slice(0,16);
  if(!files.length)throw Error('NO_PYTHON_SOURCES');
  for(const path of files)await tools.readText(projectId,path);
  signal.throwIfAborted();if(!current())throw Error('LOCAL_AMPLIFICATION_STALE');
  const result=await spawnProcessRunner(resolveTestRunnerExe('python'),['-m','py_compile',...files.map(p=>'./'+p)],{cwd:await tools.resolveProject(projectId),signal,timeoutMs:30000,capBytes:10000});
  signal.throwIfAborted();if(!current())throw Error('LOCAL_AMPLIFICATION_STALE');
  return {status:result.exitCode===0&&!result.timedOut?'OK':'FAILED',...result};
}
