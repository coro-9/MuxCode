// Builds the fixed Repair28 qualification component. Never installs or executes it.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import cp from 'node:child_process';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';
const script=fileURLToPath(import.meta.url),windows=path.dirname(script),repo=path.resolve(windows,'../..'),own=path.join(windows,'repair-qualification');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function need(value,code){if(!value)throw Error(code);}
function physical(file){for(let at=path.resolve(file);;at=path.dirname(at)){need(!fs.lstatSync(at).isSymbolicLink(),'REPAIR_BUILD_REPARSE');if(at===path.dirname(at))break;}}
function fileRow(file){physical(file);const st=fs.statSync(file);need(st.isFile(),'REPAIR_BUILD_REGULAR_FILE');const bytes=fs.readFileSync(file);return {path:path.resolve(file),bytes:bytes.length,sha256:sha(bytes)};}
const write=(file,value)=>fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',{flag:'wx'});
need(process.platform==='win32'&&process.argv.length===4&&process.argv[2]==='--output','REPAIR_BUILD_ARGUMENTS');
const out=path.resolve(process.argv[3]);need(path.isAbsolute(process.argv[3])&&out===process.argv[3]&&!fs.existsSync(out),'REPAIR_BUILD_FRESH_ABSOLUTE_OUTPUT');physical(path.dirname(out));
const compiler='C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
const coreNames=['UpdateTrustedTime.cs','UpdateProtectedState.cs','UpdateAuthorityChannel.cs','UpdateReleaseAuthority.cs','UpdateProtectedLedger.cs','UpdateOperationJournal.cs','UpdateStandardUserProcess.cs','UpdateAuthorityHost.cs'];
const ownNames=['RepairAuditLease.cs','RepairDataLease.cs','RepairJournal.cs','RepairOperator.cs','RepairProcess.cs','WindowsProcessOwnership.cs','DebugOwnershipScope.cs'];
const nativeSources=[...coreNames.map(name=>path.join(windows,name)),...ownNames.map(name=>path.join(own,name))];
const handlesPath=path.join(repo,'apps/desktop/src/main/windows-update-handles.ts'),clients=['RepairClient.mjs','RestoreStage.ps1'];
const runtimeRequire=createRequire(path.join(repo,'package.json')),esbuildEntry=runtimeRequire.resolve('esbuild'),esbuildPackage=runtimeRequire.resolve('esbuild/package.json'),esbuildBinary=runtimeRequire.resolve('@esbuild/win32-x64/esbuild.exe');
const inputs=[script,compiler,process.execPath,esbuildEntry,esbuildPackage,esbuildBinary,...nativeSources,handlesPath,...clients.map(name=>path.join(own,name))].map(fileRow);
const handles=fs.readFileSync(handlesPath,'utf8'),marker='String.raw'+String.fromCharCode(96),begin=handles.indexOf(marker),end=handles.lastIndexOf(String.fromCharCode(96)+';');need(begin>=0&&end>begin&&handles.indexOf(marker,begin+marker.length)<0,'REPAIR_BUILD_HANDLE_LITERAL');
fs.mkdirSync(out);fs.mkdirSync(path.join(out,'temp'));fs.mkdirSync(path.join(out,'tmp'));write(path.join(out,'BUILD_STARTED.json'),{schema:1,scope:'REPAIR28_QUALIFICATION_MACRO_OFF',productionActivation:false});
const embedded=path.join(out,'UpdateHandles.cs');write(embedded,handles.slice(begin+marker.length,end));
const executable=path.join(out,'RepairOperator.exe'),args=['/nologo','/target:exe','/platform:x64','/main:MuxCode.Campaign2Repair.RepairEntry','/r:System.Security.dll','/r:System.Core.dll','/r:System.Web.Extensions.dll','/r:System.ServiceProcess.dll','/r:System.Management.dll','/out:'+executable,...nativeSources,embedded];
const native=cp.spawnSync(compiler,args,{shell:false,windowsHide:true,encoding:'utf8',timeout:30000,maxBuffer:1048576,env:{SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',TEMP:path.join(out,'temp'),TMP:path.join(out,'tmp')}});
write(path.join(out,'COMPILER.txt'),(native.stdout??'')+(native.stderr??''));need(native.status===0&&!native.error&&fs.existsSync(executable),'REPAIR_BUILD_COMPILE_REFUSED');
const loaded=new Map(),plugin={name:'record-exact-build-inputs',setup(build){build.onLoad({filter:/\.(?:[cm]?js|ts|json)$/},args=>{const relative=path.relative(repo,args.path);need(relative!==''&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative),'REPAIR_BUNDLE_OUTSIDE_REPOSITORY');physical(args.path);const bytes=fs.readFileSync(args.path),row={path:path.resolve(args.path),bytes:bytes.length,sha256:sha(bytes)},previous=loaded.get(row.path);need(!previous||previous.bytes===row.bytes&&previous.sha256===row.sha256,'REPAIR_BUNDLE_INPUT_CHANGED_BETWEEN_OUTPUTS');loaded.set(row.path,row);return {contents:bytes,loader:args.path.endsWith('.ts')?'ts':args.path.endsWith('.json')?'json':'js'};});}};
const previousBinary=process.env.ESBUILD_BINARY_PATH;process.env.ESBUILD_BINARY_PATH=esbuildBinary;
try{const {build}=runtimeRequire('esbuild');for(const [entry,name]of [[path.join(own,'RepairValidator.ts'),'repair-validator.cjs'],[path.join(windows,'update-authority-validator.ts'),'audit-validator.cjs']]){const result=await build({absWorkingDir:repo,entryPoints:[entry],outfile:path.join(out,name),bundle:true,metafile:true,platform:'node',format:'cjs',plugins:[plugin]});write(path.join(out,name+'.inputs.json'),result.metafile);}}
finally{if(previousBinary===undefined)delete process.env.ESBUILD_BINARY_PATH;else process.env.ESBUILD_BINARY_PATH=previousBinary;}
for(const name of clients)fs.copyFileSync(path.join(own,name),path.join(out,name),fs.constants.COPYFILE_EXCL);
for(const row of [...inputs,...loaded.values()]){const current=fileRow(row.path);need(current.bytes===row.bytes&&current.sha256===row.sha256,'REPAIR_BUILD_INPUT_CHANGED');}
const outputs=['RepairOperator.exe','repair-validator.cjs','audit-validator.cjs',...clients].map(name=>fileRow(path.join(out,name)));
write(path.join(out,'BUILD.json'),{schema:1,status:'REPAIR_QUALIFICATION_BUILD_PASS_NOT_INSTALLED',scope:'FIXED_REPAIR28_QA25_ONLY',compilerDefines:[],faultHooksIncluded:false,inputs,bundleInputs:[...loaded.values()].sort((a,b)=>a.path.localeCompare(b.path)),embeddedNativeSha256:sha(fs.readFileSync(embedded)),outputs,nativeEntryExecuted:false,serviceInstalled:false,accountModified:false,productionActivation:false,electronBuilt:false});
console.log(JSON.stringify({status:'REPAIR_QUALIFICATION_BUILD_PASS_NOT_INSTALLED',out,outputs}));
