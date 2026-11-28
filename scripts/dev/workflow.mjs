// Repository-local internal DEV only: existing compilers/assets, no npm install, engine acquisition or packaging.
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';import {spawnSync,spawn} from 'node:child_process';
import {buildPdfAssets}from './pdf-assets.mjs';
const root=fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..')),app=path.join(root,'apps/desktop'),req=createRequire(path.join(root,'package.json'));
const {inventory,writeAtomic,verifyBuild,verifyEngines,hash}=req('./scripts/dev/manifest.cjs');
const {resolveNetworkMode}=req('./scripts/dev/profile.cjs');
const action=process.argv[2],args=process.argv.slice(3),packages=['shared-contracts','path-mapper','persistence','msp-client','runtime-manager','domain','fake-msp-host','mux-relay'];
const runId=new Date().toISOString().replace(/[:.]/g,'-')+'-'+process.pid,logs=path.join(root,'.dev/logs',runId);fs.mkdirSync(logs,{recursive:true});
function run(label,argv,cwd=root,env=process.env){const r=spawnSync(process.execPath,argv,{cwd,env,encoding:'utf8',timeout:180000,windowsHide:true,maxBuffer:20*1024*1024});fs.writeFileSync(path.join(logs,label+'.log'),(r.stdout??'')+(r.stderr??''));console.log(`${label}: ${r.status===0?'PASS':'FAIL'} (${logs})`);if(r.status!==0)throw Error(`${label} failed: ${r.error?.message??r.status}; raw output preserved`);}
function libs(){run('packages',[req.resolve('typescript/bin/tsc'),'--build',...packages.map(p=>path.join(root,'packages',p))]);}
function typecheck(){libs();run('typecheck',[req.resolve('typescript/bin/tsc'),'--noEmit','-p',path.join(app,'tsconfig.json')]);}
async function test(){
 const esbuild=req('esbuild'),scratch=path.join(logs,'test-state');fs.mkdirSync(scratch,{recursive:true});
 const suites=['main/dev-readiness.test.ts','renderer/personal/overlay-scope.test.tsx','renderer/primitives.test.tsx','renderer/overlay.test.ts','renderer/personal/page.test.tsx','renderer/draft-writer.test.ts','main/personal/report-context.test.ts','main/muxbot/trading-quarantine.test.ts','main/personal/trading-quarantine.test.ts','renderer/muxbot/trading-quarantine.test.tsx','main/trading-quarantine-composition.test.ts','main/campaign03-closeout.test.ts','main/attachment-ownership.test.ts','main/attachment-picker.test.ts','renderer/campaign03-presentation.test.tsx','main/live-coding.test.ts','renderer/live-coding.test.tsx','main/post-opencode.test.ts','main/orphan-reclaim.test.ts','renderer/post-opencode.test.tsx'];
 const env={...process.env,APPDATA:path.join(scratch,'appdata'),LOCALAPPDATA:path.join(scratch,'local'),USERPROFILE:path.join(scratch,'home'),HOME:path.join(scratch,'home'),TEMP:path.join(scratch,'temp'),TMP:path.join(scratch,'temp')};
 for(const k of Object.keys(env))if(/TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIAL|^(CODEX_|OPENAI_|MUSE_|META_|GH_|GITHUB_|COPILOT_|KIMI_|GROK_|XAI_|XDG_|NODE_OPTIONS$)/i.test(k))delete env[k];
 for(const p of [env.APPDATA,env.LOCALAPPDATA,env.USERPROFILE,env.TEMP])fs.mkdirSync(p,{recursive:true});
 for(const [i,suite]of suites.entries()){const output=path.join(logs,`suite-${i}.cjs`);await esbuild.build({entryPoints:[path.join(app,'src',suite)],outfile:output,bundle:true,platform:'node',format:'cjs',jsx:'automatic',logLevel:'silent'});run(`suite-${i}`,[ '--test',output],root,env);}
 run('manifest-tests',['--test',path.join(root,'scripts/dev/manifest.test.cjs')],root,env);
 writeAtomic(path.join(logs,'TEST_SUITES.json'),{suites,scope:'Focused DEV policy/overlay/drafts/report-context regression set, not broad qualification'});
}
async function build(stageOutput){
 const staged=stageOutput!==undefined;if(staged&&(!path.isAbsolute(stageOutput)||fs.existsSync(stageOutput)))throw Error('Stage requires a fresh absolute output directory');
 libs();const esbuild=req('esbuild'),pending=staged?path.resolve(stageOutput):path.join(app,'dist-dev.pending-'+runId);fs.mkdirSync(pending,{recursive:true});
 const version=JSON.parse(fs.readFileSync(path.join(app,'package.json'),'utf8')).version;
 const define={__MUXCODE_INTERNAL_DEV_BUILD__:'true',__MUXBOOST_REVIEW_BUILD__:'false',__MUXCODE_BUILD_CHANNEL__:'"internal-dev"',__MUXCODE_APP_VERSION__:JSON.stringify(version)};
 await esbuild.build({entryPoints:[path.join(app,'src/main/data-compatibility.ts')],outfile:path.join(pending,'main/data-root.cjs'),bundle:true,platform:'node',format:'cjs',logLevel:'silent'});
 for(const [entry,out,format]of [['main/index.ts','main/index.js','esm'],['main/eco-mcp-server.ts','main/eco-mcp-server.js','esm'],['preload/preload.ts','preload/preload.cjs','cjs']])await esbuild.build({entryPoints:[path.join(app,'src',entry)],outfile:path.join(pending,out),bundle:true,platform:'node',format,external:['electron','pdfjs-dist','pdfjs-dist/*'],loader:{'.md':'text'},define,...(format==='esm'?{banner:{js:"import {createRequire as __muxRequire} from 'node:module';const require=__muxRequire(import.meta.url);"}}:{}),logLevel:'silent'});
 await esbuild.build({entryPoints:[path.join(app,'src/renderer/app.tsx')],outdir:path.join(pending,'renderer'),bundle:true,platform:'browser',format:'esm',splitting:true,chunkNames:'chunks/[name]-[hash]',jsx:'automatic',logLevel:'silent'});
 for(const f of ['index.html','typography.css','tokens.css','primitives.css','styles.css','thread.css','wave1-visual.css','personal/personal.css','muxbot/approved-v2/character-v2.css']){fs.mkdirSync(path.dirname(path.join(pending,'renderer',f)),{recursive:true});fs.copyFileSync(path.join(app,'src/renderer',f),path.join(pending,'renderer',f));}
 fs.cpSync(path.join(app,'assets/fonts'),path.join(pending,'renderer/fonts'),{recursive:true});
 fs.cpSync(path.join(app,'src/renderer/brand'),path.join(pending,'renderer/brand'),{recursive:true});
 await buildPdfAssets(app,pending,esbuild);
 // Staged outputs may live outside the application's package scope. Electron
 // 33's Node runtime needs this explicit scope for the bundled ESM entrypoints.
 writeAtomic(path.join(pending,'package.json'),{type:'module'});
 const sourceInputs=['apps/desktop/src','apps/desktop/assets','apps/desktop/scripts','scripts/build-packages.mjs','apps/desktop/package.json','apps/desktop/tsconfig.json','scripts/dev','package.json','package-lock.json','tsconfig.base.json',...packages.flatMap(p=>[`packages/${p}/src`,`packages/${p}/package.json`,`packages/${p}/tsconfig.json`]),'packages/run-identity'];
 const source=inventory(root,sourceInputs);
 const manifest={channel:'internal-dev',packaged:false,version,node:process.version,typescript:req('typescript/package.json').version,esbuild:req('esbuild/package.json').version,sourceInputs,source,build:inventory(pending,['package.json','main','preload','renderer','pdf'])};
 writeAtomic(path.join(pending,'DEV_BUILD_MANIFEST.json'),manifest);
 if(staged){writeAtomic(path.join(logs,'BUILD_IDENTITY.json'),{staged:true,output:pending,manifestSha256:hash(path.join(pending,'DEV_BUILD_MANIFEST.json')),files:manifest.build.length});console.log('DEV staged; active dist-dev unchanged: '+pending);return;}
 const output=path.join(app,'dist-dev');if(fs.existsSync(output))fs.renameSync(output,output+'.previous-'+runId);fs.renameSync(pending,output);
 const checked=verifyBuild(root);writeAtomic(path.join(logs,'BUILD_IDENTITY.json'),{manifestSha256:checked.manifestSha256,output,files:manifest.build.length});console.log('DEV build PASS; normal dist/release outputs retained.');
}
function launch(){
 const opts=Object.fromEntries(args.map(a=>{const m=/^--(electron|profile|profile-root|network|output)=(.+)$/.exec(a);if(!m)throw Error('Unknown launch option '+a);return[m[1],m[2]];}));
 if((opts.profile==='primary')===!!opts['profile-root']||opts.profile&&opts.profile!=='primary')throw Error('Choose exactly --profile=primary OR --profile-root=<fresh absolute directory>');
 if(opts.network&&!['offline','enabled'].includes(opts.network))throw Error('Network must be offline or enabled');
 if(opts.output&&!path.isAbsolute(opts.output))throw Error('Staged output must be absolute');
 const checked=verifyBuild(root,opts.output),engines=verifyEngines(app);
 const exe=opts.electron??path.join(root,'node_modules/electron/dist/electron.exe');if(!path.isAbsolute(exe)||!fs.existsSync(exe))throw Error('Provide --electron=<existing pinned Electron executable>; no download attempted');
 if(opts['profile-root']){const p=path.resolve(opts['profile-root']);if(!path.isAbsolute(opts['profile-root'])||fs.existsSync(p))throw Error('Isolated profile root must be a fresh absolute directory');opts['profile-root']=p;fs.mkdirSync(p,{recursive:true});}
 const spec={root,app,output:checked.out,manifestSha256:checked.manifestSha256,electron:fs.realpathSync(exe),electronSha256:hash(exe),engines,profile:opts.profile??'isolated',profileRoot:opts['profile-root']??null,network:resolveNetworkMode(opts.profile??'isolated',opts.network)};
 const file=path.join(logs,'LAUNCH_SPEC.json');writeAtomic(file,spec);console.log(JSON.stringify(spec,null,2));
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;
 // Detached launch: the child is its own process-group leader and this
 // wrapper exits immediately (dead parent → no Devin ancestor). stdio lands
 // on real file handles — inheriting a dead console pipe makes console.warn
 // throw EPIPE, which pops an uncaught-exception dialog and blocks quit.
 const child=spawn(exe,[path.join(root,'scripts/dev/launch.mjs'),file],{cwd:root,env,stdio:['ignore',fs.openSync(path.join(logs,'electron.stdout.log'),'a'),fs.openSync(path.join(logs,'electron.stderr.log'),'a')],windowsHide:true,detached:true});
 child.unref();
 child.on('error',e=>{console.error(e.message);process.exitCode=1;});
 console.log('DEV Electron PID '+child.pid+' dispatched detached; exact launch record '+file);
}
try{if(action==='typecheck')typecheck();else if(action==='test')await test();else if(action==='build')await build();else if(action==='stage'){if(args.length!==1||!args[0].startsWith('--output='))throw Error('stage --output=<fresh absolute directory>');await build(args[0].slice(9));}else if(action==='verify'){typecheck();await test();await build();}else if(action==='launch')launch();else throw Error('Use build | typecheck | test | verify | launch');}catch(e){fs.writeFileSync(path.join(logs,'FAILURE.txt'),String(e));console.error(String(e));process.exitCode=1;}
