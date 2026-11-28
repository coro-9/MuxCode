import {existsSync, mkdirSync,statSync} from 'node:fs';
import {isAbsolute, join, delimiter, parse} from 'node:path';
import {ownedPath} from './owned-path.js';
import {subscriptionEnvironment} from './rpc.js';
import {ProviderFault} from './core.js';

export type PrivateProvider = 'codex' | 'copilot' | 'kimi' | 'grok';
export function assertCodexPrivateCompatibility(args:readonly string[]=[]):void{
  for(const required of ['skills.include_instructions=false','features.plugins=false','features.remote_plugin=false','features.skill_search=false','features.skill_mcp_dependency_install=false'])if(!args.some((a,i)=>a===required&&args[i-1]==='-c'))throw new ProviderFault('unsupported','OpenAI requires the verified private Skill quarantine policy.');
}
const HOME_DIR:Record<PrivateProvider,{root:string;home:string}>={
  codex:{root:'openai',home:'codex-home'},
  copilot:{root:'github',home:'copilot-home'},
  kimi:{root:'kimi',home:'kimi-home'},
  grok:{root:'xai',home:'grok-home'},
};
/**
 * Vendor-documented home variable for the official runtime. The directory is
 * the MuxCode-owned private home created under stateDir — never the user's
 * global provider home.
 */
export function privateHomeEnv(id:PrivateProvider,home:string):NodeJS.ProcessEnv{
  if(id==='codex')return {CODEX_HOME:home,CODEX_SQLITE_HOME:home};
  if(id==='copilot')return {COPILOT_HOME:home,COPILOT_CACHE_HOME:''};
  if(id==='kimi')return {KIMI_CODE_HOME:home,KIMI_DISABLE_TELEMETRY:'1',KIMI_CODE_NO_AUTO_UPDATE:'1'};
  return {GROK_HOME:home,GROK_DISABLE_AUTOUPDATER:'1',GROK_CLAUDE_SKILLS_ENABLED:'false',GROK_CURSOR_SKILLS_ENABLED:'false'};
}
/** Supported provider homes plus ordinary OS home/cache paths, scoped to this child only.
 * No import, PATH discovery, global auth file, or global process-name ownership. */
export function privateRuntimeOptions(stateDir:string,id:PrivateProvider,pwshPath?:string,source:NodeJS.ProcessEnv=process.env,trustedPathDirs:readonly string[]=[]):{cwd:string;env:NodeJS.ProcessEnv;home:string} {
  const scope=HOME_DIR[id];
  const root=ownedPath(stateDir,join(stateDir,'providers',scope.root));
  const dir=(...parts:string[]):string=>{const path=ownedPath(stateDir,join(root,...parts));mkdirSync(path,{recursive:true,mode:0o700});return path;};
  const profile=dir('profile'),home=dir(scope.home);
  const env=subscriptionEnvironment(source);
  for(const key of Object.keys(env))if(/^(HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|XDG_.*|PATH|PSModulePath|TEMP|TMP|NODE_DEBUG|RUST_LOG|RUST_BACKTRACE|OTEL_.*|KIMI_.*|GROK_.*|MOONSHOT_.*|XAI_.*)$/i.test(key))delete env[key];
  Object.assign(env,{HOME:profile,USERPROFILE:profile,HOMEDRIVE:parse(profile).root.replace(/[\\/]$/,''),HOMEPATH:profile.slice(parse(profile).root.length-1),APPDATA:dir('profile','AppData','Roaming'),LOCALAPPDATA:dir('profile','AppData','Local'),XDG_CONFIG_HOME:dir('profile','.config'),XDG_DATA_HOME:dir('profile','.local','share'),XDG_STATE_HOME:dir('profile','.local','state'),XDG_CACHE_HOME:dir('profile','.cache'),TEMP:dir('temp'),TMP:dir('temp')});
  // System tools, the app's portable shell, and explicitly resolved trusted
  // tool directories only. No global gh/provider/npm fallback: a bare user
  // PATH is never inherited, only the bounded directory list the caller
  // resolved through trustedToolDirs.
  const systemRoot=source.SystemRoot??source.SYSTEMROOT??'C:\\Windows';
  const dirs=[...(pwshPath?[parse(pwshPath).dir]:[]),join(systemRoot,'System32'),systemRoot,join(systemRoot,'System32','WindowsPowerShell','v1.0')];
  for(const dir of trustedPathDirs){
    try{if(!isAbsolute(dir)||dir.includes('\0')||!statSync(dir).isDirectory()||dirs.includes(dir))continue;}catch{continue;}
    dirs.push(dir);
  }
  env.PATH=dirs.join(delimiter);
  if(pwshPath)env.PSModulePath=join(parse(pwshPath).dir,'Modules');
  const providerEnv=privateHomeEnv(id,home);
  if(id==='copilot')providerEnv.COPILOT_CACHE_HOME=dir('cache');
  Object.assign(env,providerEnv);
  return {cwd:dir('control'),env,home};
}
/** Git Bash dirs the official Kimi runtime needs for its shell tool on Windows.
 * Existence-checked declared install locations only — never a PATH lookup. */
export function kimiShellDirs(programFiles?:string):string[]{
  const roots=[programFiles??process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter((v):v is string=>typeof v==='string'&&v.length>0);
  const dirs:string[]=[];
  for(const root of roots)for(const sub of ['Git\\bin','Git\\usr\\bin']){
    const dir=join(root,sub);
    try{if(existsSync(dir)&&statSync(dir).isDirectory()&&!dirs.includes(dir))dirs.push(dir);}catch{/* absent */}
  }
  return dirs;
}
