import { buildSync } from 'esbuild';
import { readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const root=resolve('.'),out=join(root,'apps/desktop/tmp/deliberate-validation');mkdirSync(out,{recursive:true});
const mode=process.argv[2]??'deliberate';
const sets={
  deliberate:/local-deliberation\.test\.ts$/,
  amplification:/local-(amplification|recovery|deliberation)\.test\.ts$/,
  raw:/local-(file-fidelity|native-fidelity|exact-edit|approval-modes)\.test\.ts$|approval-persistence\.test\.ts$|host-tools\.test\.ts$/,
  provider:/jev-|savings-decision|adaptive-savings|eco-tool-subset|copilot-tools|acp-followup|providers[\\/]/,
};
function walk(p){return readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(p,e.name)):[join(p,e.name)]);}
const files=walk(join(root,'apps/desktop/src')).filter(f=>/\.test\.tsx?$/.test(f)).filter(f=>mode==='full'||sets[mode].test(f));
const stub=join(out,'electron-stub.mjs');writeFileSync(stub,`const x=new Proxy(function(){},{get:()=>x,apply:()=>{throw Error('electron stub')}}); export const app=x,ipcMain=x,dialog=x,shell=x,BrowserWindow=x,nativeTheme=x,nativeImage=x,session=x,screen=x,Tray=x,Menu=x,powerMonitor=x,safeStorage=x,net=x,protocol=x;export default x;`);
const bundles=[];
for(const file of files){const target=join(out,file.slice(root.length+1).replace(/[\\/]/g,'_')+'.cjs');buildSync({entryPoints:[file],outfile:target,bundle:true,platform:'node',format:'cjs',jsx:'automatic',loader:{'.md':'text'},alias:{electron:stub},logLevel:'silent',define:{__MUXBOOST_REVIEW_BUILD__:'true',__MUXCODE_BUILD_CHANNEL__:'"review"',__MUXCODE_APP_VERSION__:'"0.1.0-beta.13.19-review"'}});bundles.push(target);}
console.log(JSON.stringify({mode,bundles:bundles.length,startedAt:new Date().toISOString()}));
const run=spawnSync(process.execPath,['--test','--test-concurrency=1',...bundles],{cwd:root,encoding:'utf8',maxBuffer:60*1024*1024,windowsHide:true});process.stdout.write(run.stdout??'');process.stderr.write(run.stderr??'');process.exitCode=run.status??1;
