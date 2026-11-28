'use strict';
// Opt-in engineering adapter for a separately authorized packaging attempt.
// Does not invoke packaging by itself; never modifies vendor or maker bytes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const VENDOR='76359cd4b0349a83337b941332ad042c90351c2bb0a4628307740324c97984cc';
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function need(v){if(!v)throw Error('SQUIRREL_DIAGNOSTIC_CONFIGURATION_REFUSED');}
function physical(p,directory=false){need(typeof p==='string'&&path.isAbsolute(p)&&path.resolve(p)===p);for(let at=p;;at=path.dirname(at)){const s=fs.lstatSync(at);need(!s.isSymbolicLink()&&(at!==p||directory?s.isDirectory():s.isFile()&&s.nlink===1));if(at===path.dirname(at))break;}return p;}
function childOf(root,p){const r=path.relative(root,p);return r&&!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep);}
function prepare(c,exe,args,opts={}){
 need(process.platform==='win32'&&c?.schema===1&&c.mode==='execute'&&c.vendorSha256===VENDOR);
 physical(c.vendor);physical(c.host);physical(c.outputRoot,true);need(path.resolve(exe).toLowerCase()===c.vendor.toLowerCase()&&hash(c.vendor)===VENDOR&&hash(c.host)===c.hostSha256);
 need(Array.isArray(args)&&args.length>=2&&args.length<=32&&args[0]==='--releasify'&&args.every(a=>typeof a==='string'&&a.length<=4096&&!/[\0\r\n]/.test(a)));
 // Preserve exact non-secret maker arguments. Legacy signing parameters may
 // contain a PFX passphrase; this diagnostic must refuse them before recording.
 need(!args.some(a=>/signwithparams|certificatepassword|password|passphrase/i.test(a)));
 const working=physical(path.resolve(opts.cwd??process.cwd()),true);need(!opts.shell&&(!opts.stdio||opts.stdio==='pipe'));
 const env=c.environment,allowed=new Set(['SystemRoot','WINDIR','PATH','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP']);
 need(env&&Object.keys(env).every(k=>allowed.has(k)&&typeof env[k]==='string'));
 for(const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP']){need(childOf(c.outputRoot,env[key]));physical(env[key],true);}
 need(env.SystemRoot===process.env.SystemRoot&&env.WINDIR===process.env.SystemRoot&&typeof env.PATH==='string');
 need(Array.isArray(c.pins)&&c.pins.length>0&&c.pins.length<=64);for(const pin of c.pins){physical(pin.path);need(hash(pin.path)===pin.sha256);}
 const releaseAt=args.indexOf('--releaseDir');need(releaseAt>0&&releaseAt+1<args.length);const destination=physical(args[releaseAt+1],true);
 const id=crypto.randomUUID(),specFile=path.join(c.outputRoot,id+'.invocation.json');
 const spec={schema:1,mode:'execute',vendor:c.vendor,vendorSha256:VENDOR,cwd:working,destination,args:[...args],pins:c.pins,reportFile:path.join(c.outputRoot,id+'.result.json'),firstFile:path.join(c.outputRoot,id+'.first-io.json')};
 const fd=fs.openSync(specFile,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(spec,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 return{exe:c.host,args:[specFile],options:{...opts,cwd:working,env:{...env},shell:false,windowsHide:true},specFile};
}
function install(c,processModule=cp){let intercepted=false;const original=processModule.spawn;processModule.spawn=function(exe,args,opts){if(typeof exe!=='string'||path.resolve(exe).toLowerCase()!==c.vendor.toLowerCase())return original.call(this,exe,args,opts);need(!intercepted);intercepted=true;const call=prepare(c,exe,args,opts);return original.call(this,call.exe,call.args,call.options);};return()=>{processModule.spawn=original;};}
module.exports={prepare,install,VENDOR};
if(process.env.MUXCODE_SQUIRREL_DIAGNOSTIC_CONFIG){const file=physical(process.env.MUXCODE_SQUIRREL_DIAGNOSTIC_CONFIG);need(fs.statSync(file).size<=65536&&hash(file)===process.env.MUXCODE_SQUIRREL_DIAGNOSTIC_CONFIG_SHA256);install(JSON.parse(fs.readFileSync(file,'utf8')));}
