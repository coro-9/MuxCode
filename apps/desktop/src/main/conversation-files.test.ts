import {it} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {conversationFile} from './conversation-files.js';
import {blankRegistry,addProject,addConversation} from '@muse-code-desktop/domain/projects';
it('file cards use the owning registered root and reject missing/protected/outside paths',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mux-file-card-'));await writeFile(join(root,'sample.txt'),'Hello');
  let reg=addProject(blankRegistry(),root,'Fixture').registry;const p=reg.projects[0];reg=addConversation(reg,p.id,'Fixture').registry;const c=reg.conversations[0];
  let revealed='';const reveal=(path:string)=>{revealed=path;};
  const info=await conversationFile(reg,c.id,'sample.txt','preview',reveal);assert.equal(info.available,true);assert.equal(info.text,'Hello');assert.equal(info.size,5);
  await conversationFile(reg,c.id,'sample.txt','reveal',reveal);assert.equal(revealed,join(root,'sample.txt'));
  for(const path of ['../escape.txt','.env','hidden-judge.txt','missing.txt'])assert.equal((await conversationFile(reg,c.id,path,'preview',reveal)).available,false);
  assert.equal((await conversationFile(reg,'wrong','sample.txt','preview',reveal)).available,false);
});
