import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {createReadStream} from "node:fs";
import {readFile,readdir,writeFile,stat} from "node:fs/promises";
import {createHash} from "node:crypto";
import {join,resolve,relative,normalize} from "node:path";
import {Artifacts} from "../../apps/desktop/src/main/muxboost/artifacts.js";
import {ARTIFACT_PINS} from "../../apps/desktop/src/main/muxboost/pins.js";
import {shaFile} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
const require=createRequire(import.meta.url),asar=require("@electron/asar"),yauzl=require("yauzl");
const candidate=resolve("apps/desktop/out/muxcode-beta8-review-20260911-pass5"),app=join(candidate,"MuxCode-win32-x64"),resources=join(app,"resources"),archive=join(resources,"app.asar"),out=resolve("scripts/muxboost/.build/pass-five");
const checks:Record<string,boolean>={};
const check=(name:string,ok:boolean)=>{assert.ok(ok,name);checks[name]=true;};
async function walk(dir:string):Promise<string[]>{const paths:string[]=[];for(const e of await readdir(dir,{withFileTypes:true})){assert.ok(!e.isSymbolicLink(),"No packaged symlinks");if(e.isDirectory())paths.push(...await walk(join(dir,e.name)));else paths.push(join(dir,e.name));}return paths;}
const entries:string[]=asar.listPackage(archive),extract=(p:string)=>asar.extractFile(archive,normalize(p));
check("exact package version",JSON.parse(extract("package.json")).version==="0.1.0-beta.8-review");
const metadata=JSON.parse(extract("dist/muxboost-build.json"));check("explicit review metadata expiry",metadata.channel==="review"&&metadata.reviewEntitlement.expiresAt==="2026-10-01T00:00:00Z");
for(const p of ["main/index.js","preload/preload.cjs","renderer/app.js"]){check("package equals final build "+p,extract("dist/"+p).equals(await readFile(join("apps/desktop/dist",p))));}
const filePaths=await walk(resources);
const forbidden=/(?:^|[\\/])(?:models|conversations|\.codex|\.copilot|\.ssh|IndexedDB|Local Storage|auth\.json|preferences\.json|\.env)(?:$|[\\/])|\.(?:gguf|safetensors|ggml)$|vibevoice/i;
check("no weights/voice/provider-user-data paths",![...entries,...filePaths.map(p=>relative(resources,p))].some(p=>forbidden.test(p)));
check("asar has only application files",entries.filter(p=>p.split(/[\\/]/).filter(Boolean).length===1).every(p=>["assets","dist","forge.config.js","package.json","RUNTIME_SKILLS.md"].includes(p.replace(/^[\\/]/,""))));
const assets=join(resources,"muxboost-assets"),artifacts=new Artifacts(assets),fallback=new Artifacts(join(out,"missing-local-assets"),assets);
for(const id of Object.keys(ARTIFACT_PINS) as Array<keyof typeof ARTIFACT_PINS>){check("pinned asset "+id,await artifacts.verify(id));check("bundled fallback "+id,(await fallback.executable(id)).startsWith(assets));}
check("third-party notices and BSD license",(await readFile(join(assets,"THIRD_PARTY_NOTICES.md"),"utf8")).includes("8.0.3")&&(await readFile(join(assets,"LICENSE-jsdiff.txt"),"utf8")).includes("BSD 3-Clause"));
const made=await walk(join(candidate,"make")),setup=made.find(p=>p.endsWith("Setup-x64.exe")),nupkg=made.find(p=>p.endsWith("-full.nupkg"));assert.ok(setup&&nupkg,"Installer and full nupkg required");
const expected=new Map<string,string>();expected.set("lib/net45/resources/app.asar",await shaFile(archive));expected.set("lib/net45/muxcode.exe",await shaFile(join(app,"muxcode.exe")));
for(const p of await walk(assets))expected.set("lib/net45/resources/muxboost-assets/"+relative(assets,p).replace(/\\/g,"/").toLowerCase(),await shaFile(p));
let nupkgFiles=0;
await new Promise<void>((accept,reject)=>yauzl.open(nupkg,{lazyEntries:true},(error:any,zip:any)=>{
  if(error)return reject(error);zip.on("error",reject);zip.once("end",()=>expected.size?reject(Error("Nupkg missing expected assets")):accept());
  zip.on("entry",(entry:any)=>{
    const key=decodeURIComponent(entry.fileName).replace(/\\/g,"/").toLowerCase();nupkgFiles++;
    if(forbidden.test(key)){zip.close();reject(Error("Excluded data in nupkg"));return;}
    const hash=expected.get(key);
    if(!hash){zip.readEntry();return;}
    zip.openReadStream(entry,(e:any,stream:any)=>{if(e)return reject(e);const h=createHash("sha256");stream.on("error",reject);stream.on("data",(b:Buffer)=>h.update(b));stream.once("end",()=>{if(h.digest("hex")!==hash){zip.close();reject(Error("Nupkg hash mismatch: "+key));return;}expected.delete(key);zip.readEntry();});});
  });zip.readEntry();
}));
check("nupkg app/exe/all MuxBoost files match and no excluded data",true);
const hashes=[];
for(const [name,path] of [["Setup",setup],["MuxCode.exe",join(app,"muxcode.exe")],["app.asar",archive],["nupkg",nupkg]])hashes.push({name,path,bytes:(await stat(path)).size,sha256:await shaFile(path)});
await writeFile(join(out,"package-check.json"),JSON.stringify({version:metadata.version,checks,nupkgFiles,hashes},null,2));console.log(JSON.stringify({checks:Object.keys(checks).length,nupkgFiles,hashes}));
