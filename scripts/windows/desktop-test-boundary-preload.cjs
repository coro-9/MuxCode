'use strict';
// Explicit --require only; no production app import or native-addon execution.
const key=Symbol.for('muxcode.desktop-test-acquisition-boundary.v1');
if(!globalThis[key]){
 const fs=require('node:fs'),path=require('node:path'),url=require('node:url'),crypto=require('node:crypto');
 const file=process.env.MUXCODE_DESKTOP_TEST_POLICY;
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||path.basename(file)!=='test-boundary-policy.json'||/^(?:\\\\|\/\/)|^[a-z]:[\\/]+Users(?:[\\/]|$)/i.test(file))throw Error('Explicit physical task test policy required');
 for(let cursor=file;;cursor=path.dirname(cursor)){const s=fs.lstatSync(cursor);if(s.isSymbolicLink()||cursor===file&&(!s.isFile()||s.nlink!==1||s.size>65536))throw Error('Physical bounded test policy required');if(path.dirname(cursor)===cursor)break;}
 const raw=fs.readFileSync(file),policy=JSON.parse(raw.toString('utf8')),policyHash=crypto.createHash('sha256').update(raw).digest('hex');
 if(process.env.MUXCODE_DESKTOP_TEST_POLICY_SHA256!==policyHash)throw Error('Test policy hash mismatch');
 if(policy.policyFile!==file||policy.preload!==__filename||policy.writeRoot!==path.dirname(file))throw Error('Test policy identity mismatch');
 const required=[__filename,path.join(__dirname,'desktop-test-fs-boundary.cjs'),path.join(__dirname,'desktop-test-child-boundary.cjs'),policy.networkPreload];
 if(!Array.isArray(policy.controlPins)||policy.controlPins.length!==required.length)throw Error('Exact test control pins required');
 for(const p of required){const pin=policy.controlPins.find(x=>x.path===p);if(!pin||!/^[a-f0-9]{64}$/.test(pin.sha256))throw Error('Test control pin missing');for(let cursor=p;;cursor=path.dirname(cursor)){const s=fs.lstatSync(cursor);if(s.isSymbolicLink()||cursor===p&&(!s.isFile()||s.nlink!==1||s.size>2*1024*1024))throw Error('Physical bounded test control required');if(path.dirname(cursor)===cursor)break;}if(crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')!==pin.sha256)throw Error('Test control hash mismatch');}
 Object.defineProperty(policy,'authenticatedSha256',{value:policyHash});
 // Execute helper code only after all policy/control pins pass using pristine fs.
 const {installBoundary}=require('./desktop-test-fs-boundary.cjs');
 const {installChildBoundary}=require('./desktop-test-child-boundary.cjs');
 const violations=[];const boundary=installBoundary(policy,{onRefuse:reason=>violations.push(reason)});
 process.env.DISABLE_SYSTEM_FONTS_LOAD='1';
 delete process.env.NAPI_RS_NATIVE_LIBRARY_PATH;delete process.env.NAPI_RS_FORCE_WASI;
 const children=installChildBoundary(policy,boundary);
 // esbuild's synchronous worker explicitly clears execArgv. Reinsert only the
 // same reviewed preloads so worker-side fs/child calls have the same boundary.
 const workers=require('node:worker_threads'),NativeWorker=workers.Worker;
 workers.Worker=class extends NativeWorker{constructor(filename,opts={}){if(opts.eval||opts.env===workers.SHARE_ENV)boundary.refused('unreviewed worker mode');const target=filename instanceof URL?url.fileURLToPath(filename):filename;boundary.check(target,'read');if(!path.isAbsolute(target))boundary.refused('relative worker script');const execArgv=['--require',policy.preload,'--require',policy.networkPreload];if(opts.execArgv?.some(v=>!['--require','-r',policy.preload,policy.networkPreload].includes(v)))boundary.refused('unselected worker arguments');super(filename,{...opts,execArgv,env:children.validateEnvironment(opts.env||process.env)});}};
 require('node:module').syncBuiltinESMExports();
 const receipt={schema:1,scope:'CURATED_NODE_TEST_ACQUISITION_GUARD_NOT_OS_SANDBOX',policySha256:policyHash,fontAutoLoadDisabled:true};
 Object.defineProperty(globalThis,key,{value:Object.freeze(receipt),writable:false,configurable:false});
 process.on('exit',()=>{if(violations.length){process.stderr.write('DESKTOP_TEST_BOUNDARY_VIOLATIONS '+JSON.stringify({count:violations.length,reasons:[...new Set(violations)]})+'\n');process.exitCode=1;}});
}
module.exports=globalThis[key];
