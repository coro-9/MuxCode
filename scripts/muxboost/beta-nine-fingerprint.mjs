import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const out='scripts/muxboost/.build/beta9';
const baseline=JSON.parse(await readFile(out+'/baseline.json','utf8'));
const changes=[];
for(const [path,hash] of Object.entries(baseline)){
 let current;try{current=sha(await readFile(path));}catch{current='MISSING';}
 if(current!==hash)changes.push({path,before:hash,after:current});
}
changes.sort((a,b)=>a.path.localeCompare(b.path));
const listed=execFileSync('rg',['--files','apps/desktop/src','apps/desktop/assets','apps/desktop/scripts','packages','scripts/windows','-g','!**/dist/**','-g','!**/node_modules/**','-g','!**/.build/**','-g','!**/out/**'],{encoding:'utf8'}).trim().split(/\r?\n/).map(s=>s.replaceAll('\\','/'));
const paths=[...new Set([...listed,'package.json','package-lock.json','tsconfig.base.json','apps/desktop/package.json','apps/desktop/tsconfig.json','apps/desktop/forge.config.js','scripts/build-packages.mjs'])].sort();
const manifest=[];
for(const path of paths)manifest.push({path,sha256:sha(await readFile(path))});
const fingerprint=sha(manifest.map(f=>f.path+'\0'+f.sha256+'\n').join(''));
const brand=Object.entries(baseline).filter(([p])=>p.startsWith('apps/desktop/assets/')&&(/brand\/|icon|logo/.test(p))).map(([path,before])=>({path,before,unchanged:!changes.some(c=>c.path===path)}));
await writeFile(out+'/source-manifest.json',JSON.stringify({algorithm:'SHA256(sorted POSIX-relative path + NUL + file SHA256 + LF)',files:manifest,sourceFingerprint:fingerprint},null,2));
await writeFile(out+'/baseline-comparison.json',JSON.stringify({changes,brand},null,2));
console.log(JSON.stringify({sourceFingerprint:fingerprint,fileCount:manifest.length,changedPaths:changes.map(c=>c.path),brand},null,2));
