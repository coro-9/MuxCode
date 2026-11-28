'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const digest=v=>crypto.createHash('sha256').update(v).digest('hex');
function chain(file){const out=[];for(let p=file;;p=path.dirname(p)){out.unshift(p);if(path.dirname(p)===p)return out;}}
function physical(file,directory,systemHardlink=false){for(const p of chain(file)){const s=fs.lstatSync(p);if(s.isSymbolicLink()||(p===file&&!directory?!s.isFile()||s.nlink!==1&&!systemHardlink:!s.isDirectory()))throw Error('Physical test input required');}}

function localPath(p){
 if(typeof p!=='string'||! /^[a-z]:\\/i.test(p)||path.resolve(p)!==p||p.includes('/')||/[\x00-\x1f<>"|?*]/.test(p)||p.slice(2).includes(':')||/^[a-z]:\\Users(?:\\|$)/i.test(p))throw Error('Canonical local non-owner path required');
 for(const part of p.slice(3).split('\\'))if(part&&( /[. ]$|~/.test(part)||/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part)))throw Error('Ambiguous local path refused');
 return p;
}
function sameStat(a,b,file){return['dev','ino','mode','nlink',...(file?['size','ctimeNs','mtimeNs']:[])].every(k=>a[k]===b[k]);}
function boundedManifest(file){
 const pins=[];
 for(const p of chain(file)){
  const s=fs.lstatSync(p,{bigint:true});
  if(s.isSymbolicLink()||(p===file?(!s.isFile()||s.nlink!==1n):!s.isDirectory()))throw Error('Physical single-link selected tool manifest required');
  pins.push({path:p,stat:s});
 }
 const initial=pins[pins.length-1].stat;
 if(initial.size>65536n)throw Error('Bounded selected tool manifest required');
 const stable=fd=>{
  if(!sameStat(initial,fs.fstatSync(fd,{bigint:true}),true))throw Error('Selected tool manifest descriptor changed');
  for(const pin of pins)if(!sameStat(pin.stat,fs.lstatSync(pin.path,{bigint:true}),pin.path===file))throw Error('Selected tool manifest path changed');
 };
 const fd=fs.openSync(file,'r');
 try{
  const snapshot=()=>{
   stable(fd);const bytes=Buffer.alloc(Number(initial.size));let offset=0;
   while(offset<bytes.length){const n=fs.readSync(fd,bytes,offset,Math.min(16384,bytes.length-offset),offset);if(n===0)throw Error('Selected tool manifest short read');offset+=n;}
   stable(fd);return bytes;
  };
  const bytes=snapshot(),confirmation=snapshot();
  if(!bytes.equals(confirmation))throw Error('Selected tool manifest content changed');
  return bytes;
 }finally{fs.closeSync(fd);}
}

function makePolicy(candidateRoot,runRoot,toolsFile,options={}){
 for(const p of[candidateRoot,runRoot,toolsFile])localPath(p);
 const preload=path.join(__dirname,'desktop-test-boundary-preload.cjs'),expectedNetworkPreload=path.join(candidateRoot,'scripts','windows','desktop-test-network-guard.cjs');
 const networkPreload=options.networkPreload===undefined?expectedNetworkPreload:localPath(options.networkPreload);
 if(networkPreload!==expectedNetworkPreload)throw Error('Network preload must be the selected candidate control');
 const systemRoot=localPath(process.env.SystemRoot||'C:\\Windows');
 physical(candidateRoot,true);physical(runRoot,true);
 const toolBytes=boundedManifest(toolsFile),manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(toolBytes).replace(/^\uFEFF/,''));
 if(manifest.schema!==1||!Array.isArray(manifest.tools)||manifest.tools.length<1||manifest.tools.length>12)throw Error('Selected tool manifest required');
 // Validate every selected tool name before any tool filesystem acquisition.
 for(const t of manifest.tools){if(!t||!/^[a-f0-9]{64}$/.test(t.sha256)||!['node','python','git','where','cmd','powershell','taskkill','esbuild','ripgrep','bash'].includes(t.kind))throw Error('Invalid selected public tool');localPath(t.path);}
 if(new Set(manifest.tools.map(t=>t.kind)).size!==manifest.tools.length)throw Error('Unique selected tool kinds required');
 const fixtureEnvironment={},nativeMetadata=[],nativeReadRoots=[],nativeReadFiles=[];
 const selectedPython=manifest.tools.find(t=>t.kind==='python');if(selectedPython)fixtureEnvironment.MUXCODE_ECO_PYTHON_EXE=selectedPython.path;
 const rg=manifest.tools.find(t=>t.kind==='ripgrep');
 if(rg){
  const suffix=path.join('tools','ripgrep-15.2.0','ripgrep-15.2.0-x86_64-pc-windows-msvc','rg.exe');
  const root=path.dirname(path.dirname(path.dirname(path.dirname(rg.path))));
  if(path.join(root,suffix)!==rg.path)throw Error('Selected ripgrep layout required');
  fixtureEnvironment.MUXCODE_TEST_RIPGREP_BUNDLE_ROOT=root;nativeReadRoots.push(path.join(root,'tools','ripgrep-15.2.0'));nativeMetadata.push(root,path.join(root,'tools'));
  nativeReadFiles.push(path.join(root,'runtimes','archives','ripgrep-15.2.0-x86_64-pc-windows-msvc.zip'));
 }
 const bash=manifest.tools.find(t=>t.kind==='bash');
 if(bash){
  const root=path.dirname(path.dirname(path.dirname(bash.path))),expected=['git-bash.exe','cmd/git.exe','usr/bin/msys-2.0.dll','usr/bin/uname.exe','usr/bin/cygpath.exe'];
  if(path.join(root,'usr','bin','bash.exe')!==bash.path||!Array.isArray(bash.supportFiles)||bash.supportFiles.length!==expected.length)throw Error('Selected Git Bash layout required');
  for(let i=0;i<expected.length;i++){const t=bash.supportFiles[i];if(!t||t.path!==path.join(root,expected[i])||!/^[a-f0-9]{64}$/.test(t.sha256)||t.kind!==(i===1?'git':'bash-support'))throw Error('Exact Git Bash support pins required');localPath(t.path);}
  fixtureEnvironment.KIMI_SHELL_PATH=bash.path;nativeMetadata.push(root,...bash.supportFiles.map(t=>t.path));
 }
 const tools=manifest.tools.map(t=>{const systemHardlink=['where','cmd','powershell','taskkill'].includes(t.kind)&&t.path.toLowerCase()===path.join(systemRoot,'System32',...(t.kind==='powershell'?['WindowsPowerShell','v1.0','powershell.exe']:[t.kind+'.exe'])).toLowerCase();const gitHardlink=t.kind==='git'&&t.hardlinkAllowance?.links===2&&t.hardlinkAllowance.path===t.path&&t.hardlinkAllowance.sha256===t.sha256;physical(t.path,false,systemHardlink||gitHardlink);if(fs.lstatSync(t.path).nlink!==1&&fs.lstatSync(t.path).nlink!==2)throw Error('Unexpected selected tool links');return{...t,systemServicingHardlinks:systemHardlink,reviewedGitHardlinks:gitHardlink};});
 if(tools.filter(t=>t.kind==='node').length!==1)throw Error('One selected Node required');
 const readRoots=[...['apps/desktop/src','apps/desktop/assets','apps/desktop/node_modules','node_modules','packages','scripts','assets'].map(p=>path.join(candidateRoot,p)),...nativeReadRoots];
 const readFiles=['package.json','package-lock.json','tsconfig.base.json','apps/desktop/package.json','apps/desktop/tsconfig.json','brand/official/MuxCode_Official_Logo_v1_SOURCE.png',"THIRD_PARTY_NOTICES.md","apps/desktop/scripts/build.mjs","apps/desktop/scripts/emit-dist.mjs","apps/desktop/scripts/verify-bundle.mjs","apps/desktop/dist/main/index.js"].map(p=>path.join(candidateRoot,p));
 readFiles.push(preload,path.join(__dirname,'desktop-test-fs-boundary.cjs'),path.join(__dirname,'desktop-test-child-boundary.cjs'),networkPreload,...tools.map(t=>t.path),...nativeReadFiles);
 const metadataOnly=new Set(nativeMetadata);for(const p of[...readRoots,...readFiles,...nativeMetadata,runRoot])for(let d=path.dirname(p);;d=path.dirname(d)){metadataOnly.add(d);if(path.dirname(d)===d)break;}
 const nodeEval=[
  'process.stdout.write("LOCAL_TEST_OUTPUT\\n");',
  "const fs=require('fs'),a=fs.readFileSync('a.ts','utf8');if(!a.includes('A2 actual'))process.exit(2);process.stdout.write('REAL_CHILD_PROGRESS\\n');setTimeout(()=>{process.stdout.write('REAL_CHILD_END\\n')},150)",
  'setInterval(()=>{},1000)'
 ];
 const profile=path.join(runRoot,'private-profile'),baseEnvironment={HOME:path.join(profile,'home'),USERPROFILE:path.join(profile,'home'),APPDATA:path.join(profile,'appdata'),LOCALAPPDATA:path.join(profile,'local'),TEMP:path.join(profile,'temp'),TMP:path.join(profile,'temp'),SystemRoot:systemRoot,WINDIR:systemRoot,ComSpec:path.join(systemRoot,'System32','cmd.exe'),...fixtureEnvironment};
 const toolSearchPath=[...new Set([...tools.filter(t=>['node','python','git'].includes(t.kind)).map(t=>path.dirname(t.path)),path.join(systemRoot,'System32'),systemRoot,path.join(systemRoot,'System32','WindowsPowerShell','v1.0')])].join(path.delimiter);
 const policyFile=path.join(runRoot,'test-boundary-policy.json'),controlFiles=[preload,path.join(__dirname,'desktop-test-fs-boundary.cjs'),path.join(__dirname,'desktop-test-child-boundary.cjs'),networkPreload];
 const controlPins=controlFiles.map(file=>{physical(file,false);return{path:file,sha256:digest(fs.readFileSync(file))};});
 const policy={schema:1,candidateRoot,writeRoot:runRoot,policyFile,preload,networkPreload,readRoots,readFiles,metadataOnly:[...metadataOnly],forbiddenRoots:[],protectedFiles:[policyFile,...controlFiles],controlPins,systemRoot,baseEnvironment,fixtureEnvironment,toolSearchPath,tools,nodeEvalSha256:nodeEval.map(digest),toolManifestSha256:digest(toolBytes),scope:'TRUSTED_CURATED_DESKTOP_TESTS_NOT_OS_SANDBOX'};
 fs.writeFileSync(policyFile,JSON.stringify(policy,null,2)+'\n',{flag:'wx'});return{policyFile,sha256:digest(fs.readFileSync(policyFile)),preload,tools:tools.length,fixtureEnvironment};
}
module.exports={makePolicy};if(require.main===module){const [candidateRoot,runRoot,toolsFile]=process.argv.slice(2);process.stdout.write(JSON.stringify(makePolicy(candidateRoot,runRoot,toolsFile)));}
