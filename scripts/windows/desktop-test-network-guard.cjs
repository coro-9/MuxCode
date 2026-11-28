'use strict';
// Test preload only. Intercepts Node network APIs; this is not an OS firewall.
// IPv4 loopback TCP fixtures and successfully bound same-process Eco pipes only.
// No DNS packets, UDP, arbitrary local pipes or remote pipe connections.
const key=Symbol.for('muxcode.desktop-test-network-guard.v1');
if(!globalThis[key]){
 const refused=()=>{throw Error('DESKTOP_TEST_NONLOOPBACK_NETWORK_REFUSED');};
 const host=value=>value==='127.0.0.1';
 function data(options){
  if(!options||typeof options!=='object'||Array.isArray(options))return refused();
  const descriptors=Object.getOwnPropertyDescriptors(options);
  for(const name of Reflect.ownKeys(descriptors))if(!Object.hasOwn(descriptors[name],'value'))return refused();
  return Object.defineProperties({},descriptors);
 }
 function pinnedOptions(options){
  if(typeof options.lookup!=='function')return refused();
  const original=options.lookup,descriptors=Object.getOwnPropertyDescriptors(options);
  descriptors.lookup={enumerable:true,configurable:true,writable:true,value:function(name,opts,callback){
   let settled=false;
   return original.call(this,name,opts,(error,address,family)=>{
    if(settled)return;settled=true;if(error)return callback(error);
    let result;
    try{
     if(Array.isArray(address)){
      if(address.length!==1)return refused();
      const item=Object.getOwnPropertyDescriptor(address,'0');
      if(!item||!Object.hasOwn(item,'value'))return refused();
      const row=data(item.value);if(!host(row.address)||row.family!==4)return refused();
      result=[{address:'127.0.0.1',family:4}];
     }else{if(!host(address)||family!==4)return refused();result='127.0.0.1';}
    }catch(e){return callback(e);}
    return Array.isArray(result)?callback(null,result):callback(null,result,4);
   });
  }};
  return Object.defineProperties({},descriptors);
 }
 function allowedHost(value,options){return host(value)||(typeof value==='string'&&value.length>0&&net.isIP(value)===0&&typeof options.lookup==='function');}
 function tcp(args,allowPinned=false){
  if(Array.isArray(args[0]))args=args[0];
  if(args[0]&&typeof args[0]==='object'){
   let options=data(args[0]);
   if(!(allowPinned?allowedHost(options.host,options):host(options.host))||['path','fd','handle','socket'].some(k=>options[k]!==undefined&&options[k]!==null))return refused();
   if(!Number.isInteger(Number(options.port))||Number(options.port)<0||Number(options.port)>65535)return refused();
   if(!host(options.host))options=pinnedOptions(options);
   return [options,...args.slice(1)];
  }
  if((typeof args[0]!=='number'&&typeof args[0]!=='string')||!/^[0-9]+$/.test(String(args[0]))||Number(args[0])>65535||!host(args[1]))return refused();
  return args;
 }
 const net=require('node:net'),connect=net.Socket.prototype.connect,listen=net.Server.prototype.listen,close=net.Server.prototype.close;
 const address=net.Server.prototype.address,isListening=Object.getOwnPropertyDescriptor(net.Server.prototype,'listening').get,errorMonitor=require('node:events').errorMonitor;
 const pipeOwners=new Map(),serverPipes=new WeakMap();
 const pipePrefix='\\\\.\\pipe\\muxcode-eco-'+process.pid+'-';
 function ownPipe(name){return process.platform==='win32'&&typeof name==='string'&&name.startsWith(pipePrefix)&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(name.slice(pipePrefix.length));}
 function pipeCall(args){
  let values=args;
  if(Array.isArray(args[0])){
   if(args.length!==1)return refused();
   const descriptors=Object.getOwnPropertyDescriptors(args[0]),length=descriptors.length?.value;
   if(!Number.isInteger(length)||length<1||length>2)return refused();
   for(const key of Reflect.ownKeys(descriptors)){
    const d=descriptors[key];if(!Object.hasOwn(d,'value'))return refused();
    if(typeof key==='symbol'){if(key.description!=='normalizedArgs'||d.value!==true)return refused();}
    else if(!['0','1','length'].includes(key))return refused();
   }
   values=Array.from({length},(_,i)=>descriptors[String(i)]?.value);
  }
  const first=values[0];let endpoint;
  if(typeof first==='string'&&!/^[0-9]+$/.test(first))endpoint=first;
  else if(first&&typeof first==='object'){
   const options=data(first);
   if(!Object.hasOwn(options,'path')||options.path===undefined||options.path===null)return null;
   if(![Object.prototype,null].includes(Object.getPrototypeOf(first))||Reflect.ownKeys(options).length!==1)return refused();
   endpoint=options.path;
  }else return null;
  if(values.length>2||values.length===2&&values[1]!==undefined&&values[1]!==null&&typeof values[1]!=='function'||!ownPipe(endpoint))return refused();
  return{endpoint,args:[{path:endpoint},...(typeof values[1]==='function'?[values[1]]:[])]};
 }
 function releasePipe(record){
  if(pipeOwners.get(record.endpoint)===record)pipeOwners.delete(record.endpoint);
  if(serverPipes.get(record.server)===record)serverPipes.delete(record.server);
  record.state='closed';record.server.removeListener('listening',record.listening);record.server.removeListener('close',record.closed);record.server.removeListener(errorMonitor,record.failed);
 }
 function connectionArgs(args){
  const call=pipeCall(args);if(!call)return tcp(args,true);
  const record=pipeOwners.get(call.endpoint);
  if(!record||record.state!=='live'||!isListening.call(record.server)||address.call(record.server)!==call.endpoint)return refused();
  return call.args;
 }
 net.Socket.prototype.connect=function(...args){return connect.apply(this,connectionArgs(args));};
 // createConnection constructs Socket(options) before calling Socket.connect.
 // Validate here as well so fd/handle/accessor options never reach construction.
 for(const key of['connect','createConnection']){const original=net[key];net[key]=function(...args){return original.apply(this,connectionArgs(args));};
 };
 net.Server.prototype.listen=function(...args){
  const call=pipeCall(args);if(!call)return listen.apply(this,tcp(args));
  if(!(this instanceof net.Server)||serverPipes.has(this)||pipeOwners.has(call.endpoint))return refused();
  const record={server:this,endpoint:call.endpoint,state:'pending'};
  record.listening=()=>{if(pipeOwners.get(record.endpoint)===record&&isListening.call(this)&&address.call(this)===record.endpoint)record.state='live';else releasePipe(record);};
  record.closed=()=>releasePipe(record);record.failed=()=>releasePipe(record);
  pipeOwners.set(record.endpoint,record);serverPipes.set(this,record);
  this.prependOnceListener('listening',record.listening);this.once('close',record.closed);this.on(errorMonitor,record.failed);
  try{return listen.apply(this,call.args);}catch(error){releasePipe(record);throw error;}
 };
 net.Server.prototype.close=function(...args){const record=serverPipes.get(this);if(record)releasePipe(record);return close.apply(this,args);};
 function url(value,protocols){let parsed;try{parsed=new URL(value);}catch{return refused();}if(!protocols.includes(parsed.protocol)||!host(parsed.hostname))return refused();return parsed;}
 function requestArgs(args){
  const first=args[0];
  if(typeof first==='string'||first instanceof URL){url(first,['http:','https:']);if(args[1]&&typeof args[1]==='object'){const options=data(args[1]);for(const k of['hostname','host'])if(options[k]!==undefined&&!host(options[k]))return refused();if(options.socketPath!==undefined)return refused();return[first,options,...args.slice(2)];}return args;}
  let options=data(first);if(!allowedHost(options.hostname??options.host,options)||options.socketPath!==undefined)return refused();for(const k of['hostname','host'])if(options[k]!==undefined&&!allowedHost(options[k],options))return refused();if(!host(options.hostname??options.host))options=pinnedOptions(options);return[options,...args.slice(1)];
 }
 for(const name of['node:http','node:https']){const m=require(name);for(const k of['request','get']){const original=m[k];m[k]=function(...args){return original.apply(this,requestArgs(args));};}}
 const h2=require('node:http2'),h2connect=h2.connect;h2.connect=function(authority,...rest){url(authority,['http:','https:']);return h2connect.call(this,authority,...rest);};
 const dns=require('node:dns');for(const target of[dns,dns.promises,dns.Resolver.prototype,dns.promises.Resolver.prototype])for(const name of Object.getOwnPropertyNames(target))if(/^(lookup|resolve|reverse)/.test(name)&&typeof target[name]==='function')target[name]=refused;
 // Node's server.listen invokes lookup even for a numeric address. Return the
 // literal locally without reaching any resolver; every other name is refused.
 function literalLookup(address,options){if(!host(address))return refused();if(options&&typeof options==='object')options=data(options);const family=typeof options==='number'?options:options?.family;if(family!==undefined&&family!==0&&family!==4)return refused();return options?.all?[{address:'127.0.0.1',family:4}]:{address:'127.0.0.1',family:4};}
 dns.lookup=function(address,options,callback){if(typeof options==='function'){callback=options;options=undefined;}const result=literalLookup(address,options);if(typeof callback!=='function')throw new TypeError('DNS callback required');process.nextTick(()=>Array.isArray(result)?callback(null,result):callback(null,result.address,result.family));};
 dns.promises.lookup=async function(address,options){return literalLookup(address,options);};
 const udp=require('node:dgram');udp.createSocket=refused;for(const name of['bind','connect','send','send6','addMembership','addSourceSpecificMembership'])if(typeof udp.Socket.prototype[name]==='function')udp.Socket.prototype[name]=refused;
 if(typeof globalThis.fetch==='function'){const original=globalThis.fetch;globalThis.fetch=async function(resource,...rest){url(typeof resource==='string'||resource instanceof URL?resource:resource?.url,['http:','https:']);return original.call(this,resource,...rest);};}
 if(typeof globalThis.WebSocket==='function'){const Original=globalThis.WebSocket;globalThis.WebSocket=class extends Original{constructor(address,...rest){url(address,['ws:','wss:']);super(address,...rest);}};}
 require('node:module').syncBuiltinESMExports();
 Object.defineProperty(globalThis,key,{value:Object.freeze({scope:'NODE_IPV4_LOOPBACK_ONLY',localPipeScope:'PROCESS_OWNED_ECO_WINDOWS_PIPES',host:'127.0.0.1',dns:false,udp:false}),configurable:false,writable:false});
}
module.exports=globalThis[key];
