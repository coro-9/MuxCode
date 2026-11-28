// Explicit unpackaged DEV entrypoint. Does not change installed shortcuts or kill processes.
const {app,session}=require('electron'),fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {verifyBuild,writeAtomic,isMainRuntimeWindow,hash}=require('./manifest.cjs');
const specFile=process.argv[2],spec=JSON.parse(fs.readFileSync(specFile,'utf8')),checked=verifyBuild(spec.root,spec.output);
if(fs.realpathSync(process.execPath).toLowerCase()!==fs.realpathSync(spec.electron).toLowerCase()||hash(process.execPath)!==spec.electronSha256)throw Error('DEV_EXECUTABLE_IDENTITY_MISMATCH');
const expectedElectron=JSON.parse(fs.readFileSync(path.join(spec.root,'package.json'),'utf8')).devDependencies.electron;
if(app.isPackaged||process.versions.electron!==expectedElectron||checked.manifestSha256!==spec.manifestSha256)throw Error('DEV_LAUNCH_IDENTITY_MISMATCH');
const log=path.join(path.dirname(specFile),'RUNTIME_IDENTITY.json');
if(spec.profile==='primary'){
 const {chooseDataRoot}=require(path.join(checked.out,'main/data-root.cjs'));
 require('./profile.cjs').configurePrimaryProfile(app,chooseDataRoot);
}
if(spec.profile==='isolated'){
 const p=spec.profileRoot;for(const n of ['appdata','local','home','temp'])fs.mkdirSync(path.join(p,n),{recursive:true});
 for(const k of Object.keys(process.env))if(/TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIAL|^(MUXCODE_|MUSE_|META_|CODEX_|OPENAI_|COPILOT_|GH_|GITHUB_|ANTHROPIC_|GOOGLE_|AWS_|AZURE_|KIMI_|GROK_|XAI_|MOONSHOT_|XDG_|OTEL_|NODE_OPTIONS$)/i.test(k))delete process.env[k];
 Object.assign(process.env,{APPDATA:path.join(p,'appdata'),LOCALAPPDATA:path.join(p,'local'),HOME:path.join(p,'home'),USERPROFILE:path.join(p,'home'),TEMP:path.join(p,'temp'),TMP:path.join(p,'temp')});
 process.env.HOMEDRIVE=path.parse(process.env.USERPROFILE).root.slice(0,-1);process.env.HOMEPATH=process.env.USERPROFILE.slice(2);
 for(const [key,dir]of [['appData','appdata'],['home','home'],['temp','temp']])app.setPath(key,path.join(p,dir));
 for(const key of ['userData','sessionData'])app.setPath(key,path.join(p,'appdata','MuxCode'));
}
if(spec.network==='offline'){
 const record=kind=>fs.appendFileSync(path.join(path.dirname(specFile),'OFFLINE_DENIALS.jsonl'),JSON.stringify({kind})+'\n');
 const deny=kind=>()=>{record(kind);throw Error('DEV_OFFLINE '+kind);};
 globalThis.fetch=async()=>deny('fetch')();
 for(const name of ['node:http','node:https'])for(const method of ['request','get'])require(name)[method]=deny(name+'.'+method);
 for(const method of ['connect','createConnection'])require('node:net')[method]=deny('net.'+method);
 require('node:tls').connect=deny('tls.connect');
 for(const method of ['fetch','request'])require('electron').net[method]=deny('electron.net.'+method);
 for(const method of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])require('node:child_process')[method]=deny('child_process.'+method);
 require('node:module').syncBuiltinESMExports();
 app.whenReady().then(()=>session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,done)=>{record('chromium-network');done({cancel:true});}));
}
app.setAppPath(checked.app);
app.on('browser-window-created',(_event,win)=>win.webContents.once('did-finish-load',()=>{if(!isMainRuntimeWindow(checked.out,win))return;writeAtomic(log,{pid:process.pid,executable:process.execPath,appPath:app.getAppPath(),main:path.join(checked.out,'main/index.js'),preload:win.webContents.getLastWebPreferences().preload??null,preloadObservation:typeof win.webContents.getLastWebPreferences().preload==='string'?'observed':'not-exposed-by-installed-electron',expectedPreload:path.join(checked.out,'preload/preload.cjs'),renderer:win.webContents.getURL(),title:win.getTitle(),electron:process.versions.electron,isPackaged:app.isPackaged,manifestSha256:checked.manifestSha256,network:spec.network,paths:Object.fromEntries(['appData','userData','sessionData','home','temp'].map(k=>[k,app.getPath(k)]))});}));
module.exports=import(pathToFileURL(path.join(checked.out,'main/index.js')).href).catch(e=>{fs.writeFileSync(path.join(path.dirname(specFile),'LAUNCH_FAILURE.txt'),String(e));app.exit(1);});
