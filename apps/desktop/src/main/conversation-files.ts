import {createHash} from 'node:crypto';
import {stat,open} from 'node:fs/promises';
import {isAbsolute,relative,basename,extname,resolve} from 'node:path';
import type {ProjectRegistry} from '@muse-code-desktop/domain/projects';
import {projectPath,owned,inside} from './muxboost/owned-paths.js';
import {redactSecrets} from '@muse-code-desktop/shared-contracts/safety';
export async function conversationFile(reg:ProjectRegistry,conversationId:string,path:string,action:'stat'|'preview'|'reveal',reveal:(path:string)=>void,excludedRoots:readonly string[]=[],check:()=>void=()=>{}):Promise<{name:string;type:string;available:boolean;canPreview?:boolean;size?:number;sha256?:string;relativePath?:string;text?:string;truncated?:boolean;reason?:string}> {
  // MAIN supplies the captured view authority; every awaited boundary must
  // revalidate it before starting another protected effect or returning bytes.
  check();
  const unavailable={name:basename(path),type:extname(path).slice(1)||'file',available:false};
  const conversation=reg.conversations.find(c=>c.id===conversationId),project=reg.projects.find(p=>p.id===conversation?.projectId);
  if(!project)return {...unavailable,reason:'The owning project is unavailable.'};
  try {
    const rel=isAbsolute(path)?relative(project.windowsPath,path):path;
    if(rel.replace(/\\/g,'/').split('/').some(s=>s.startsWith('.')||/(?:judge|credential|secret|token|password)/i.test(s)))throw Error('Protected file.');
    const checked=await projectPath(project.windowsPath,rel);check();
    await owned(checked.root,checked.absolute);check();
    if(excludedRoots.some(root=>inside(root,checked.absolute)))throw Error('Private application material requires a scoped grant.');
    const info=await stat(checked.absolute);check();if(!info.isFile()||info.nlink>1)throw Error('Unavailable file.');
    const canPreview=/\.(?:txt|md|json|csv|ts|tsx|js|jsx|py|ps1|html|css|yml|yaml|toml|xml|log|diff|rs|go|java|c|h|cpp|r|pl|pro)$/i.test(checked.relative);
    if(action==='reveal')reveal(checked.absolute);
    let text:string|undefined,truncated:boolean|undefined,sha256:string|undefined;
    if(action==='preview'){
      if(!canPreview)throw Error('A text preview is unavailable for this type.');
      const file=await open(checked.absolute,'r');try{
        check();const current=await file.stat();check();await owned(checked.root,checked.absolute);check();
        if(current.ino!==info.ino||current.dev!==info.dev||!current.isFile()||current.nlink>1)throw Error('File changed.');
        const bytes=Buffer.alloc(Math.min(64000,current.size));const read=await file.read(bytes,0,bytes.length,0);check();const content=bytes.subarray(0,read.bytesRead);
        if(content.includes(0))throw Error('Binary file.');
        const decoded=new TextDecoder('utf-8',{fatal:true}).decode(content);
        const after=await file.stat();check();await owned(checked.root,checked.absolute);check();
        if(after.size!==current.size||after.mtimeMs!==current.mtimeMs)throw Error('File changed.');
        text=redactSecrets(decoded);truncated=current.size>read.bytesRead;
        if(!truncated)sha256=createHash('sha256').update(content).digest('hex');
      }finally{await file.close();}
    }
    check();return {...unavailable,name:basename(checked.relative),available:true,canPreview,size:info.size,sha256,relativePath:checked.relative,text,truncated};
  }catch{check();return {...unavailable,reason:'File is missing, protected, or outside the owning project.'};}
}
