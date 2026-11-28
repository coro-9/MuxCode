import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewEntitlement, REVIEW_EXPIRES_AT} from './muxboost/review-entitlement.js';
import {devWindowTitle} from './dev-identity.js';

test('internal DEV is available offline in unpackaged Electron after review expiry',()=>{
  assert.deepEqual(reviewEntitlement(false,false,Date.parse('2026-10-11'),true),{entitled:true,source:'development-test',expiresAt:null,offlineUntil:null,status:'active'});
});
test('an internal DEV artifact cannot unlock a packaged application',()=>{
  for(const review of [true,false])assert.deepEqual(reviewEntitlement(true,review,0,true),{entitled:false,source:'none',expiresAt:null,offlineUntil:null,status:'unconfigured'});
});
test('the review deadline and before/after behavior are unchanged',()=>{
  assert.equal(REVIEW_EXPIRES_AT,'2026-10-01T00:00:00Z');
  const end=Date.parse(REVIEW_EXPIRES_AT);
  for(const packaged of [true,false]){
    assert.equal(reviewEntitlement(packaged,true,end-1,false).status,'active');
    assert.equal(reviewEntitlement(packaged,true,end,false).status,'expired');
    assert.equal(reviewEntitlement(packaged,true,NaN,false).entitled,false);
  }
});
test('ordinary packaged production remains unconfigured',()=>assert.equal(reviewEntitlement(true,false,0,false).entitled,false));
test('ordinary unbundled developer behavior is retained',()=>assert.equal(reviewEntitlement(false,false,0,false).source,'development-test'));
test('DEV title identifies the actual app path; release title stays unchanged',()=>{
  assert.equal(devWindowTitle('D:/sample workspace/apps/desktop',false,true),'MuxCode DEV — D:/sample workspace/apps/desktop');
  assert.equal(devWindowTitle('ignored',true,true),'MuxCode');
  assert.equal(devWindowTitle('ignored',false,false),'MuxCode');
});
