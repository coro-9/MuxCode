import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {resolveEcoMcpHelper} from './eco-helper.js';

function fixture() {
  const root=mkdtempSync(join(tmpdir(),'eco-output-')),main=join(root,'dist-dev','main');
  mkdirSync(main,{recursive:true});
  writeFileSync(join(main,'index.js'),'current main');
  writeFileSync(join(main,'eco-mcp-server.js'),'current helper');
  const manifest=()=>writeFileSync(join(main,'..','DEV_BUILD_MANIFEST.json'),JSON.stringify({channel:'internal-dev',packaged:false,
    build:['index.js','eco-mcp-server.js'].map(name=>{const b=readFileSync(join(main,name));return{path:'main/'+name,bytes:b.length,sha256:createHash('sha256').update(b).digest('hex')};})}));
  return{root,main,manifest,close:()=>rmSync(root,{recursive:true,force:true})};
}
test('DEV helper matches both MAIN and helper manifest rows; packaged output stays sibling-bound',()=>{
  const f=fixture();try{assert.equal(resolveEcoMcpHelper(f.main),join(f.main,'eco-mcp-server.js'));
    f.manifest();assert.equal(resolveEcoMcpHelper(f.main,true),join(f.main,'eco-mcp-server.js'));
  }finally{f.close();}
});
test('missing matching helper never falls back to another dist',()=>{
  const f=fixture();try{const old=join(f.root,'dist','main');mkdirSync(old,{recursive:true});writeFileSync(join(old,'eco-mcp-server.js'),'stale');
    rmSync(join(f.main,'eco-mcp-server.js'));assert.throws(()=>resolveEcoMcpHelper(f.main),/ECO_HELPER_IDENTITY_UNAVAILABLE/);
  }finally{f.close();}
});
test('DEV missing manifest and either changed artifact fail closed',()=>{
  const f=fixture();try{assert.throws(()=>resolveEcoMcpHelper(f.main,true),/IDENTITY/);f.manifest();
    writeFileSync(join(f.main,'eco-mcp-server.js'),'different helper');assert.throws(()=>resolveEcoMcpHelper(f.main,true),/IDENTITY/);
    f.manifest();writeFileSync(join(f.main,'index.js'),'different main');assert.throws(()=>resolveEcoMcpHelper(f.main,true),/IDENTITY/);
  }finally{f.close();}
});
