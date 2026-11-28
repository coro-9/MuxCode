import {spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
const base=resolve('scripts/muxboost/.build/pass-three-research');mkdirSync(base,{recursive:true});
const result=spawnSync(resolve('apps/desktop/provider-engines/codex/0.153.4/bin/codex.exe'),['app-server','generate-json-schema','--experimental','--out',resolve(base,'codex-schema')],{windowsHide:true,shell:false,encoding:'utf8',timeout:20000,env:{SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,CODEX_HOME:resolve(base,'empty-home')}});
if(result.status!==0)throw Error(result.stderr||'Schema generation failed');
for(const name of ['v2/ThreadStartParams.json','v2/ThreadResumeParams.json','v2/DynamicToolCallParams.json','v2/DynamicToolResponse.json','InitializeParams.json']){
 try{const o=JSON.parse(readFileSync(resolve(base,'codex-schema',name),'utf8')); console.log(name,JSON.stringify(o.properties??o));}catch{console.log(name,'not at expected path');}
}
