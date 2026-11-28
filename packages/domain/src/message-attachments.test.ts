import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cleanMessageAttachments} from '@muse-code-desktop/shared-contracts';
import {blankRegistry,addConversation,updateConversation,validateRegistry} from './projects.js';
const receipt={name:'تقرير with spaces.pdf',bytes:620,sha256:'a'.repeat(64)};
test('message file receipt survives storage reload after composer IDs are consumed',()=>{
 const c=addConversation(blankRegistry(),'no-project','QA files');
 const saved=updateConversation(c.registry,c.conversation.id,{attachments:[],messages:[{id:'qa-user',role:'user',text:'Read the file',state:'sent',at:new Date().toISOString(),attachmentReceipts:[receipt]}]});
 const reopened=validateRegistry(JSON.parse(JSON.stringify(saved)));
 const conversation=reopened.conversations[0];assert.ok(conversation);const message=conversation.messages[0];assert.ok(message);
 assert.deepEqual(message.attachmentReceipts,[receipt]);
 assert.deepEqual(conversation.attachments,[]);
});
test('receipt metadata is bounded and cannot carry file paths, IDs or byte authority',()=>{
 assert.deepEqual(cleanMessageAttachments([{...receipt,id:'not-an-access-grant',path:'C:/secret'}]),[receipt]);
 for(const bad of [{...receipt,bytes:-1},{...receipt,sha256:'invalid'},{...receipt,name:'bad\nname'}])assert.equal(cleanMessageAttachments([bad]),undefined);
 assert.equal(cleanMessageAttachments(Array(150).fill(receipt))?.length,100);
});
