'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');
const guard=path.join(__dirname,'desktop-test-network-guard.cjs');
function run(body){
 const env={};for(const key of['SystemRoot','WINDIR','SystemDrive','ComSpec','PATH','PATHEXT','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];
 const prefix=`const assert=require('node:assert/strict');const guard=${JSON.stringify(guard)};const refused=/DESKTOP_TEST_NONLOOPBACK_NETWORK_REFUSED/;`;
 const result=cp.spawnSync(process.execPath,['-e',prefix+body],{env,windowsHide:true,timeout:10000,encoding:'utf8',maxBuffer:1024*1024});
 assert.equal(result.status,0,(result.stdout||'')+(result.stderr||'')+String(result.error||''));
}
test('TCP denies external/default/named-pipe targets before delegate; explicit loopback delegates',()=>run(`
 const net=require('node:net');let connects=0,listens=0;
 net.Socket.prototype.connect=function(){connects++;return this;};net.Server.prototype.listen=function(){listens++;return this;};
 require(guard);
 for(const host of['192.0.2.1','localhost','::1','0.0.0.0',undefined]){
  assert.throws(()=>new net.Socket().connect({port:80,host}),refused);
  assert.throws(()=>new net.Server().listen({port:0,host}),refused);
 }
 assert.throws(()=>new net.Socket().connect('test-pipe'),refused);
 assert.throws(()=>new net.Socket().connect({port:80,host:'127.0.0.1',path:'test-pipe'}),refused);
 assert.throws(()=>new net.Socket().connect({port:80,get host(){throw Error('getter invoked');}}),refused);
 assert.equal(connects,0);assert.equal(listens,0);
 new net.Socket().connect({port:80,host:'127.0.0.1'});new net.Server().listen(0,'127.0.0.1');
 assert.equal(connects,1);assert.equal(listens,1);
`));
test('HTTP/HTTPS/HTTP2 deny external URL and host overrides before any original API',()=>run(`
 let calls=0;for(const name of['node:http','node:https'])for(const key of['request','get'])require(name)[key]=()=>{calls++;};
 require('node:http2').connect=()=>{calls++;};require(guard);
 for(const name of['node:http','node:https'])for(const key of['request','get']){
  const fn=require(name)[key];assert.throws(()=>fn('http://192.0.2.1/'),refused);
  assert.throws(()=>fn('http://127.0.0.1/',{hostname:'192.0.2.1'}),refused);
  assert.throws(()=>fn({host:'192.0.2.1',port:80}),refused);
  assert.throws(()=>fn({host:'127.0.0.1',socketPath:'test-pipe'}),refused);
 }
 assert.throws(()=>require('node:http2').connect('https://192.0.2.1'),refused);assert.equal(calls,0);
 require('node:http').get('http://127.0.0.1/');require('node:https').request({hostname:'127.0.0.1'});require('node:http2').connect('http://127.0.0.1');assert.equal(calls,3);
`));
test('fetch and WebSocket reject external addresses before underlying API',()=>run(`
 (async()=>{let calls=0;globalThis.fetch=async()=>{calls++;return 'local';};globalThis.WebSocket=class{constructor(){calls++;}};require(guard);
 await assert.rejects(fetch('http://192.0.2.1'),refused);await assert.rejects(fetch({url:'https://example.invalid'}),refused);assert.throws(()=>new WebSocket('ws://192.0.2.1'),refused);assert.equal(calls,0);
 assert.equal(await fetch('http://127.0.0.1/'),'local');new WebSocket('ws://127.0.0.1');assert.equal(calls,2);
 })().catch(e=>{console.error(e);process.exitCode=1;});
`));
test('DNS/UDP entrypoints are replaced without sending a packet; ESM exports agree',()=>run(`
 (async()=>{const dns=require('node:dns'),udp=require('node:dgram');let calls=0;
 for(const target of[dns,dns.promises,dns.Resolver.prototype,dns.promises.Resolver.prototype])for(const name of Object.getOwnPropertyNames(target))if(/^(lookup|resolve|reverse)/.test(name)&&typeof target[name]==='function')target[name]=()=>{calls++;};
 udp.createSocket=()=>{calls++;};require(guard);
 assert.throws(()=>dns.lookup('example.invalid',()=>{}),refused);assert.throws(()=>dns.promises.resolve4('example.invalid'),refused);await assert.rejects(dns.promises.lookup('example.invalid'),refused);
 assert.deepEqual(await dns.promises.lookup('127.0.0.1'),{address:'127.0.0.1',family:4});
 assert.deepEqual(await new Promise(resolve=>dns.lookup('127.0.0.1',{all:true},(error,value)=>{assert.equal(error,null);resolve(value);})),[{address:'127.0.0.1',family:4}]);
 assert.throws(()=>new dns.Resolver().resolve4('example.invalid',()=>{}),refused);assert.throws(()=>new dns.promises.Resolver().resolve4('example.invalid'),refused);
 assert.throws(()=>udp.createSocket('udp4'),refused);assert.equal(calls,0);
 const esm=await import('node:dns');assert.equal(esm.lookup,dns.lookup);
 })().catch(e=>{console.error(e);process.exitCode=1;});
`));
test('real HTTP and fetch loopback fixtures succeed; redirect external destination denied before socket delegate',()=>run(`
 (async()=>{const net=require('node:net'),original=net.Socket.prototype.connect;let externalDelegateCalls=0,localDelegateCalls=0;
 net.Socket.prototype.connect=function(...args){let a=Array.isArray(args[0])?args[0]:args;let host=typeof a[0]==='object'?a[0].host:a[1];if(host!=='127.0.0.1'){externalDelegateCalls++;throw Error('TEST_EXTERNAL_CANARY');}localDelegateCalls++;return original.apply(this,args);};
 require(guard);const http=require('node:http');const server=http.createServer((req,res)=>{if(req.url==='/redirect'){res.writeHead(302,{location:'http://192.0.2.1/'});res.end();}else res.end('tiny loopback bytes');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
 try{const received=await new Promise((resolve,reject)=>http.get(base,res=>{let body='';res.setEncoding('utf8');res.on('data',x=>body+=x);res.on('end',()=>resolve(body));}).on('error',reject));assert.equal(received,'tiny loopback bytes');
 assert.equal(await(await fetch(base)).text(),'tiny loopback bytes');
 await assert.rejects(fetch(base+'/redirect'),e=>refused.test(String(e.cause||e)));assert.equal(externalDelegateCalls,0);assert(localDelegateCalls>=2);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 })().catch(e=>{console.error(e);process.exitCode=1;});
`));
test('preload installation is idempotent with an immutable scope marker',()=>run(`
 const a=require(guard),b=require(guard);assert.strictEqual(a,b);assert.equal(a.scope,'NODE_IPV4_LOOPBACK_ONLY');assert(Object.isFrozen(a));
`));
test('explicit hostname pin refuses external/mixed/bad-family callback outputs before Node receives addresses',()=>run(`
 const net=require('node:net');let seen=[];net.Socket.prototype.connect=function(options){options.lookup(options.host,{all:true},(error,address)=>seen.push({error,address}));return this;};require(guard);
 for(const result of[['192.0.2.1',4],['127.0.0.1',6],[[{address:'127.0.0.1',family:4},{address:'192.0.2.1',family:4}]],[[{address:'192.0.2.1',family:4}]],[[{address:'127.0.0.1',family:6}]]]){
  new net.Socket().connect({port:80,host:'validated.example',lookup:(_host,_opts,cb)=>cb(null,...result)});
  const last=seen.at(-1);assert.match(String(last.error),refused);assert.equal(last.address,undefined);
 }
 assert.throws(()=>new net.Socket().connect({port:80,host:'192.0.2.1',lookup:()=>{throw Error('must not invoke');}}),refused);
 let count=0;new net.Socket().connect({port:80,host:'validated.example',lookup:(_h,_o,cb)=>{cb(null,[{address:'127.0.0.1',family:4}]);cb(null,[{address:'192.0.2.1',family:4}]);count++;}});
 assert.equal(count,1);assert.equal(seen.length,6);assert.deepEqual(seen.at(-1).address,[{address:'127.0.0.1',family:4}]);
`));
test('real pinned loopback fixture preserves logical HTTP Host without DNS or external connect',()=>run(`
 (async()=>{const net=require('node:net'),original=net.Socket.prototype.connect;let externalDelegateCalls=0;
 net.Socket.prototype.connect=function(...args){let a=Array.isArray(args[0])?args[0]:args;const o=a[0];if(o.host!=='127.0.0.1'){
  assert.equal(o.host,'validated.example');assert.equal(typeof o.lookup,'function');const lookup=o.lookup;
  a=[{...o,lookup:(name,opts,cb)=>lookup(name,opts,(error,address,family)=>{if(error)return cb(error);const valid=Array.isArray(address)?address.length===1&&address[0].address==='127.0.0.1'&&address[0].family===4:address==='127.0.0.1'&&family===4;if(!valid){externalDelegateCalls++;throw Error('TEST_EXTERNAL_CANARY');}cb(null,address,family);})},...a.slice(1)];
 }return original.apply(this,a);};require(guard);const http=require('node:http');let seenHost;const server=http.createServer((req,res)=>{seenHost=req.headers.host;res.end('pinned loopback');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
 try{const body=await new Promise((resolve,reject)=>http.get({hostname:'validated.example',port,headers:{Host:'validated.example:'+port},lookup:(_name,opts,cb)=>opts.all?cb(null,[{address:'127.0.0.1',family:4}]):cb(null,'127.0.0.1',4)},res=>{let text='';res.on('data',x=>text+=x);res.on('end',()=>resolve(text));}).on('error',reject));assert.equal(body,'pinned loopback');assert.equal(seenHost,'validated.example:'+port);assert.equal(externalDelegateCalls,0);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 })().catch(e=>{console.error(e);process.exitCode=1;});
`));
