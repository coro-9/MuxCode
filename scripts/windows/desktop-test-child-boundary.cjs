'use strict';
// Fixed source-audited child profiles for the curated desktop suite.
const path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
// Authenticate the complete production inspection program before prepending
// a test-only stdin filter. The child cannot inspect account profiles, request
// signatures or query a parent process, even if its caller changes stdin.
const aclPrograms=new Map([
 ['9e138a15dbc1697ec19ed4067ef60904bd7682efc3539bb88e91eebcdfd9cd0b','one'],
 ['f71d0b7d256e0e56395007a8ece09775102ee188580f57a21c249db834d9b0ad','batch'],
]);
function fixtureInspection(args,refuse){
 if(args.length!==5||args[0]!=='-NoLogo'||args[1]!=='-NoProfile'||args[2]!=='-NonInteractive'||args[3]!=='-EncodedCommand'||args[4].length>8192)return refuse('inspection argv');
 const bytes=Buffer.from(args[4],'base64');
 const mode=aclPrograms.get(crypto.createHash('sha256').update(bytes).digest('hex'));
 if(!mode||bytes.toString('base64')!==args[4])return refuse('inspection program');
 const filter=String.raw`
$ErrorActionPreference='Stop'
$buffer=[char[]]::new(8193)
$count=[Console]::In.ReadBlock($buffer,0,$buffer.Length)
if($count -lt 1 -or $count -gt 8192){throw 'fixture request'}
$inputValue=[string]::new($buffer,0,$count)|ConvertFrom-Json
$items=if($batchMode){$inputValue.requests}else{$inputValue}
if(@($items).Count -lt 1 -or @($items).Count -gt 4){throw 'fixture count'}
$pattern='\A'+[regex]::Escape([IO.Path]::Combine($env:TEMP,'mux-inspection-'))+'[a-zA-Z0-9]{6}(?:\\(?:file|directory(?:\\inner)?|authority\\bin\\UpdateAuthorityHost\.exe))?\z'
$checked=@(foreach($item in $items){
 if($item.file -isnot [string] -or $item.file -cnotmatch $pattern -or $item.signature -isnot [bool] -or $item.signature -or $item.parent -isnot [bool] -or $item.parent){throw 'fixture scope'}
 for($p=$item.file;$p;$p=[IO.Path]::GetDirectoryName($p)){
  try {if([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint){throw 'fixture link'}}
  catch [IO.DirectoryNotFoundException]{} catch [IO.FileNotFoundException]{}
 }
 @{file=$item.file;signature=$false;parent=$false;pid=0}
})
$clean=if($batchMode){@{requests=$checked;pid=0}}else{$checked[0]}
[Console]::SetIn([IO.StringReader]::new((ConvertTo-Json -InputObject $clean -Depth 4 -Compress)))
`;
 const program='$batchMode=$'+(mode==='batch'?'true':'false')+'\n'+filter+'\n'+bytes.toString('utf16le');
 return [...args.slice(0,4),Buffer.from(program,'utf16le').toString('base64')];
}
function createChildBoundary(policy,boundary,options={}){
 const io=options.fs||require('./desktop-test-fs-boundary.cjs').original,entry=options.entry||process.argv[1]||'',preload=policy.preload,policyFile=policy.policyFile,netPreload=policy.networkPreload;
 if(!Array.isArray(policy.tools)||!preload||!policyFile||!netPreload)throw Error('Child policy requires exact preloads and tools');
 const reject=reason=>boundary.refused('child '+reason),same=(a,b)=>a.toLowerCase()===b.toLowerCase(),hashFile=p=>{const fd=io.openSync(p,'r'),h=crypto.createHash('sha256'),buf=Buffer.alloc(256*1024);try{for(;;){const n=io.readSync(fd,buf,0,buf.length,null);if(!n)break;h.update(buf.subarray(0,n));}return h.digest('hex');}finally{io.closeSync(fd);}};
 const verified=new Map(),tools=policy.tools.map(t=>{if(!t||!path.isAbsolute(t.path)||!/^[a-f0-9]{64}$/.test(t.sha256))throw Error('Pinned child identity required');return{...t,path:path.resolve(t.path)};});
 function pin(tool,p=tool.path,forceHash=false){for(let cursor=path.dirname(p);;cursor=path.dirname(cursor)){const a=io.lstatSync(cursor);if(a.isSymbolicLink()||!a.isDirectory())reject('linked executable ancestor');if(path.dirname(cursor)===cursor)break;}const s=io.lstatSync(p);const systemHardlink=tool.systemServicingHardlinks===true&&same(p,tool.path)&&s.nlink===2&&['where','cmd','powershell','taskkill'].includes(tool.kind)&&same(p,path.join(policy.systemRoot,'System32',...(tool.kind==='powershell'?['WindowsPowerShell','v1.0','powershell.exe']:[tool.kind+'.exe'])));const gitHardlink=s.nlink===2&&same(p,tool.path)&&tool.kind==='git'&&tool.hardlinkAllowance?.links===2&&same(tool.hardlinkAllowance.path,tool.path)&&tool.hardlinkAllowance.sha256===tool.sha256;if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1&&!systemHardlink&&!gitHardlink)reject('physical executable');const key=[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.nlink].join(':'),prior=verified.get(p);if(forceHash||prior!==key){if(hashFile(p)!==tool.sha256)reject('executable hash');verified.set(p,key);}return p;}
 const entryIs=name=>['main-'+name+'.test.ts.test.cjs','main-providers-'+name+'.test.ts.test.cjs'].includes(path.basename(entry));
 const nativeEntries=Object.freeze({'muxboost-local-deliberation':'main-muxboost-local-deliberation.test.ts.test.cjs','muxboost-local-recovery':'main-muxboost-local-recovery.test.ts.test.cjs','muxboost-eco-executor':'main-muxboost-eco-executor.test.ts.test.cjs','eco-mcp-tools':'main-eco-mcp-tools.test.ts.test.cjs','muxboost-acp-followup':'main-muxboost-acp-followup.test.ts.test.cjs','kimi-shell':'main-providers-kimi-shell.test.ts.test.cjs','plugins-local':'main-plugins-local.test.ts.test.cjs'});
 const nativeEntryIs=name=>path.basename(entry)===nativeEntries[name];
 const pythonCase=()=>nativeEntryIs('muxboost-local-deliberation')||nativeEntryIs('muxboost-local-recovery');
 const osArgv=['-NoProfile','-NonInteractive','-Command','Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,BuildNumber | ConvertTo-Json -Compress'];
 const bashArgv=['--noprofile','--norc','-c','/usr/bin/uname.exe -s && /cmd/git.exe --version && /usr/bin/cygpath.exe -w /'];
 const rgArgv=['--no-config','--glob','!**/{build,out,target}/**','--glob','!models/**','--glob','!**/MuxBoost/**','--json','--sort','path','--max-count','10','--max-columns','400','--max-filesize','1M','--glob','!**/node_modules/**','--glob','!**/.git/**','--glob','!evidence/**','--glob','!**/dist/**','--glob','!**/.build/**','--','Read|config|report|VALUE','.'];
 const exact=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
 function dataObject(value,label){if(!value||![Object.prototype,null].includes(Object.getPrototypeOf(value))&&!(label==='environment'&&value===process.env))return reject(label+' shape');const out={};for(const k of Reflect.ownKeys(value)){const d=Object.getOwnPropertyDescriptor(value,k);if(typeof k!=='string'||!d||!Object.hasOwn(d,'value'))return reject(label+' accessor');Object.defineProperty(out,k,{value:d.value,enumerable:true,writable:true,configurable:true});}return out;}
 function stringArgs(value){if(!Array.isArray(value))return reject('argv shape');const out=[];for(const k of Reflect.ownKeys(value)){if(k==='length')continue;if(typeof k!=='string'||!/^(?:0|[1-9][0-9]*)$/.test(k)||Number(k)>=value.length)return reject('argv keys');}for(let i=0;i<value.length;i++){const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d||!Object.hasOwn(d,'value')||typeof d.value!=='string'||d.value.includes('\0'))return reject('argv item');out.push(d.value);}return out;}
 function selected(command){if(typeof command!=='string'||command.includes('\0'))return reject('command shape');const absolute=path.isAbsolute(command)?path.resolve(command):null;
  // VDET-12 retains its genuine shell:false OS rejection of one inert CMD file.
  if(process.platform==='win32'&&nativeEntryIs('plugins-local')&&absolute&&command===absolute&&path.basename(command)==='probe.cmd'&&boundary.within(boundary.writeRoot,command)){
   boundary.check(command,'read');const tool={kind:'negative-cmd',path:command,sha256:crypto.createHash('sha256').update('@echo off\r\nexit 1\r\n').digest('hex')};pin(tool,command,true);return{tool,command};
  }
  let tool=tools.find(t=>absolute?same(t.path,absolute):(t.names||[]).some(n=>same(n,command)));if(tool){pin(tool);return{tool,command:tool.path};}
  // zero-setup-runtime creates two physical byte-identical copies of selected Node.
  if(absolute&&boundary.within(boundary.writeRoot,absolute)){boundary.check(absolute,'read');const node=tools.find(t=>t.kind==='node');if(node){pin(node,absolute);return{tool:node,command:absolute};}}
  return reject('unselected executable');
 }
 const validateEnvironment=env=>{const value={...(policy.baseEnvironment||{}),...env};for(const key of Object.keys(value)){if(/^(?:HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|XDG_.+|CODEX_HOME|CODEX_SQLITE_HOME|COPILOT_HOME|COPILOT_CACHE_HOME|KIMI_CODE_HOME|GROK_HOME)$/i.test(key)&&value[key])boundary.check(value[key],'write');if(/^(?:NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|PYTHONUSERBASE)$/i.test(key))delete value[key];}if(policy.toolSearchPath){for(const k of Object.keys(value))if(k.toLowerCase()==='path')delete value[k];value.PATH=policy.toolSearchPath;}value.MUXCODE_DESKTOP_TEST_POLICY=policyFile;if(policy.authenticatedSha256)value.MUXCODE_DESKTOP_TEST_POLICY_SHA256=policy.authenticatedSha256;value.DISABLE_SYSTEM_FONTS_LOAD='1';value.PYTHONNOUSERSITE='1';return value;};
 function nodeArgs(args){
  const out=[...args];
  if(nativeEntryIs('muxboost-eco-executor')&&exact(out,['--no-such-muxcode-flag']))return out;
  // A nested child may already carry the exact guard. Strip only exact duplicate preloads.
  for(let i=0;i<out.length;i++)if(['--require','-r'].includes(out[i])){if(![preload,netPreload].some(p=>same(p,String(out[i+1]))))return reject('foreign preload');out.splice(i,2);i--;}
  if(out.length===1&&['--version','-v'].includes(out[0]))return ['--require',preload,'--require',netPreload,...out];
  if(['-e','--eval'].includes(out[0])){if(out.length!==2||!(policy.nodeEvalSha256||[]).includes(crypto.createHash('sha256').update(String(out[1])).digest('hex')))return reject('unselected inline script');}
  else {let at=0;while(at<out.length&&out[at].startsWith('-')){if(!['--test','--test-concurrency=1','--test-reporter=tap'].includes(out[at]))return reject('unselected Node option');at++;}const script=out[at];if(!script||!path.isAbsolute(script))return reject('script must be absolute');boundary.check(script,'read');if(!/\.(?:cjs|mjs|js)$/.test(script))return reject('script type');}
  return ['--require',preload,'--require',netPreload,...out];
 }
 function nativeOptions(next,opts,allowDetached=false){
  const allowed=['cwd','env','windowsHide','shell','stdio','signal','encoding','timeout','maxBuffer','detached','windowsVerbatimArguments','killSignal'];
  if(Object.keys(opts).some(k=>!allowed.includes(k))||opts.input!==undefined||opts.shell!==undefined&&opts.shell!==false||opts.detached!==undefined&&opts.detached!==false&&!(allowDetached&&opts.detached===true)||opts.windowsVerbatimArguments!==undefined&&opts.windowsVerbatimArguments!==false)return reject('native options');
  if(opts.windowsHide!==undefined&&typeof opts.windowsHide!=='boolean'||opts.encoding!==undefined&&!['utf8','utf-8'].includes(opts.encoding)||opts.timeout!==undefined&&(!Number.isFinite(opts.timeout)||opts.timeout<1||opts.timeout>30000)||opts.maxBuffer!==undefined&&(!Number.isSafeInteger(opts.maxBuffer)||opts.maxBuffer<1||opts.maxBuffer>1048576)||opts.killSignal!==undefined&&opts.killSignal!=='SIGTERM')return reject('native output bounds');
  if(opts.signal!==undefined&&!(opts.signal instanceof AbortSignal))return reject('native signal');
  if(opts.stdio!==undefined&&opts.stdio!=='pipe'&&(!Array.isArray(opts.stdio)||!exact(stringArgs(opts.stdio),['ignore','pipe','pipe'])))return reject('native stdio');
  next.cwd=next.cwd??policy.baseEnvironment?.TEMP;
  if(typeof next.cwd!=='string'||!boundary.within(boundary.writeRoot,next.cwd))return reject('native cwd outside task');
  const cwd=boundary.check(next.cwd,'write');if(cwd!==next.cwd)return reject('native cwd alias');
  for(let p=cwd;;p=path.dirname(p)){const st=io.lstatSync(p);if(st.isSymbolicLink()||!st.isDirectory())return reject('native cwd physical');if(path.dirname(p)===p)break;}
  // Native interpreters receive only the task policy environment, never caller startup/config overrides.
  next.env=validateEnvironment({});return cwd;
 }
 function physicalNativeTree(root){let count=0;function walk(p){boundary.check(p,'read');const s=io.lstatSync(p);if(s.isSymbolicLink()||s.isFile()&&s.nlink!==1)return reject('native fixture alias');if(++count>512)return reject('native fixture count');if(s.isDirectory()){for(const name of io.readdirSync(p))walk(path.join(p,name));}else if(!s.isFile()||s.size>4*1024*1024)return reject('native fixture file');}walk(root);}
 function prepare(command,args=[],opts={}){
  args=stringArgs(args);opts=dataObject(opts,'options');if(opts.env!==undefined)opts.env=dataObject(opts.env,'environment');
  if(opts.shell)return reject('argv or shell');
  const s=selected(command),kind=s.tool.kind;let argv=[...args];const next={...opts,env:validateEnvironment(opts.env||process.env),windowsHide:true,shell:false};
  if(next.cwd!==undefined&&next.cwd!==null){
   if(typeof next.cwd!=='string'||!next.cwd)return reject('cwd shape');
   const requested=path.resolve(next.cwd),directory=boundary.check(next.cwd,'meta');
   if(!same(requested,directory))return reject('linked cwd');
   const ancestors=[];for(let p=directory;;p=path.dirname(p)){ancestors.unshift(p);if(path.dirname(p)===p)break;}
   for(const p of ancestors){const s=io.lstatSync(p);if(s.isSymbolicLink()||!s.isDirectory())return reject('physical cwd directory');}
   next.cwd=directory;
  }
  if(kind==='node'){if(nativeEntryIs('muxboost-eco-executor')&&exact(argv,['--no-such-muxcode-flag']))nativeOptions(next,opts);argv=nodeArgs(argv);}
  else if(kind==='esbuild'){if(argv.length<1||argv.length>2||argv[0]!=='--service=0.24.2'||argv.length===2&&argv[1]!=='--ping')return reject('esbuild arguments');}
  else if(kind==='where'){if((pythonCase()||nativeEntryIs('muxboost-eco-executor'))&&exact(argv,['python.exe']))nativeOptions(next,opts);else if(!entryIs('grok-toolchain')||argv.length!==1||!['python.exe','node.exe','git.exe'].includes(argv[0].toLowerCase()))return reject('where arguments');}
  else if(kind==='git'){if(!entryIs('grok-toolchain')||argv.length!==1||argv[0]!=='--version')return reject('git arguments');}
  else if(kind==='cmd'){if(!entryIs('grok-toolchain')||JSON.stringify(argv)!==JSON.stringify(['/d','/c','npm --version']))return reject('cmd arguments');}
  else if(kind==='python'){
   // Eco's default lookup probes identity only; compilation/test execution stays in the two existing fixture entries.
   if(nativeEntryIs('muxboost-eco-executor')){
    if(!exact(argv,['--version']))return reject('python probe arguments');
    nativeOptions(next,opts);argv=['-I','-B',...argv];
   }
   else if(pythonCase()){
    const cwd=nativeOptions(next,opts),version=exact(argv,['--version']),compile=argv.length>=3&&argv.length<=18&&argv[0]==='-m'&&argv[1]==='py_compile'&&argv.slice(2).every(p=>/^\.\/[A-Za-z_][A-Za-z0-9_]*\.py$/.test(p));
    if(!version&&!compile&&!exact(argv,['-m','unittest','discover','-v']))return reject('python fixture arguments');
    if(!version){physicalNativeTree(cwd);if(compile)for(const p of argv.slice(2)){const target=boundary.check(path.join(cwd,p),'read');if(!io.lstatSync(target).isFile())return reject('python compile input');}}
    argv=['-I','-B',...argv];
   }
   else if(entryIs('grok-toolchain')&&(JSON.stringify(argv)===JSON.stringify(['--version'])||JSON.stringify(argv)===JSON.stringify(['-c','print("GROK_PYTHON_OK")'])))argv=['-I','-B',...argv];
   else if(entryIs('installed-icon')&&argv[0]==='-B'&&argv[1]===path.join(policy.candidateRoot,'scripts','icon','verify-installed-appico.py')){const inputs=argv.slice(2);if(inputs[0]==='--stale16')inputs.shift();if(inputs.length!==2)return reject('icon arguments');boundary.check(inputs[0],'read');boundary.check(inputs[1],'write');argv=['-I',...argv];}
   else return reject('python arguments');
  }else if(kind==='powershell'){
   if(entry===path.join(policy.writeRoot,'main-windows-update-inspection-async.test.ts.test.cjs')){
    if(Object.keys(opts).some(key=>!['encoding','timeout','maxBuffer','windowsHide','shell','env','stdio','input','cwd'].includes(key))||
       (opts.cwd!==undefined&&opts.cwd!==null)||opts.stdio!==undefined&&!exact(opts.stdio,['pipe','pipe','pipe'])||
       !Number.isInteger(opts.timeout)||opts.timeout<1||opts.timeout>30000||!Number.isInteger(opts.maxBuffer)||
       opts.maxBuffer<1||opts.maxBuffer>1048576||opts.encoding!==undefined&&!['utf8','buffer'].includes(opts.encoding))return reject('inspection options');
    const scratch=boundary.check(policy.baseEnvironment.TEMP,'write');
    next.env={SystemRoot:policy.systemRoot,WINDIR:policy.systemRoot,PATH:path.join(policy.systemRoot,'System32'),
     PSModulePath:path.join(path.dirname(s.command),'Modules'),PSModuleAnalysisCachePath:'NUL',TEMP:scratch,TMP:scratch};
    next.cwd=scratch;
    return{command:s.command,args:fixtureInspection(argv,reject),options:next};
   }
   if(nativeEntryIs('eco-mcp-tools')&&exact(argv,osArgv)){nativeOptions(next,opts);return{command:s.command,args:argv,options:next};}
   const iconScriptArgv=['-NoProfile','-NonInteractive','-Command','& ([scriptblock]::Create([Console]::In.ReadToEnd()))'];
   if(!entryIs('installed-icon')||JSON.stringify(argv)!==JSON.stringify(iconScriptArgv)||typeof opts.input!=='string'||!opts.input.includes('function Get-ItemProperty {')||!opts.input.includes('function Set-ItemProperty {'))return reject('unselected PowerShell script');
   // This profile trusts the sealed installed-icon test/template; its only filesystem root must be a task fixture.
   const match=/\$root=\[IO.Path\]::GetFullPath\('((?:[^']|'')*)'\)/.exec(opts.input);if(!match)return reject('icon root missing');boundary.check(match[1].replaceAll("''","'"),'write');
  }else if(kind==='ripgrep'){
   if(!nativeEntryIs('muxboost-acp-followup')||!exact(argv,rgArgv))return reject('ripgrep fixture arguments');
   physicalNativeTree(nativeOptions(next,opts));
  }else if(kind==='bash'){
   if(!nativeEntryIs('kimi-shell')||!exact(argv,['--noprofile','--norc','--version'])&&!exact(argv,bashArgv))return reject('Git Bash fixture arguments');
   nativeOptions(next,opts);
   if(!Array.isArray(s.tool.supportFiles)||s.tool.supportFiles.length!==5)return reject('Git Bash layout pins');
   for(const t of s.tool.supportFiles)pin(t);
   const root=path.resolve(path.dirname(s.command),'../..');next.env.PATH=path.join(root,'usr','bin');next.env.GIT_CONFIG_NOSYSTEM='1';next.env.GIT_CONFIG_GLOBAL='NUL';
  }else if(kind==='negative-cmd'){
   if(!nativeEntryIs('plugins-local')||!exact(argv,[command]))return reject('negative CMD arguments');nativeOptions(next,opts,true);
  }else if(kind==='taskkill')return reject('taskkill requires fresh descendant ownership; default denied');
  else return reject('unknown native kind');
  return{command:s.command,args:argv,options:next};
 }
 return{prepare,selected,validateEnvironment};
}
function installChildBoundary(policy,boundary,options={}){const b=createChildBoundary(policy,boundary,options);for(const name of ['spawn','spawnSync','execFile','execFileSync']){const original=cp[name];cp[name]=function(command,args,opts,callback){if(!Array.isArray(args)){callback=opts;opts=args;args=[];}if(typeof opts==='function'){callback=opts;opts={};}const p=b.prepare(command,args,opts||{});return original.call(this,p.command,p.args,p.options,...(callback?[callback]:[]));};}for(const name of ['exec','execSync'])cp[name]=()=>boundary.refused('arbitrary shell child');const originalFork=cp.fork;cp.fork=function(modulePath,args=[],opts={}){if(!Array.isArray(args)){opts=args||{};args=[];}const p=b.prepare(opts.execPath??process.execPath,[modulePath,...args],opts);return originalFork.call(this,modulePath,args,{...p.options,execPath:p.command,execArgv:['--require',policy.preload,'--require',policy.networkPreload]});};require('node:module').syncBuiltinESMExports();return b;}
module.exports={createChildBoundary,installChildBoundary};
