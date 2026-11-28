import {it} from 'node:test';
import assert from 'node:assert/strict';
import {acpClassifyError} from './acp.js';

it('an explicit 403 remains an entitlement error when upstream text also asks for authentication',()=>{
 for(const message of ['Authentication required: subscription required','Unauthorized: eligible membership required','Sign in with an eligible subscription']){
  assert.equal(acpClassifyError('session/prompt',{code:403,message}),'entitlement-required');
 }
});

it('explicit authentication and method status retain precedence over contradictory message hints',()=>{
 assert.equal(acpClassifyError('session/prompt',{code:401,message:'Subscription required'}),'auth-required');
 assert.equal(acpClassifyError('session/prompt',{code:-32601,message:'Authentication required: 403 membership required'}),'method-not-found');
});

it('existing message fallback and method-scoped session labels remain unchanged',()=>{
 assert.equal(acpClassifyError('session/prompt',{code:-32000,message:'Authentication required'}),'auth-required');
 assert.equal(acpClassifyError('session/prompt',{code:-32000,message:'Subscription required'}),'entitlement-required');
 assert.equal(acpClassifyError('session/resume',{code:-32602,message:'Unknown session'}),'session-unresumable');
 assert.equal(acpClassifyError('session/set_mode',{code:-32602,message:'Unknown session'}),'invalid-input');
 assert.equal(acpClassifyError('session/prompt',{code:-32000,message:'SYNTHETIC_OPAQUE_UPSTREAM_DETAIL'}),undefined);
});
