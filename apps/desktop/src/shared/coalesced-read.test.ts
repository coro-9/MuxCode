import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CoalescedRead} from './coalesced-read.js';
test('100 concurrent reads and reentrant invalidations produce two serial builds and publish only the current revision', async () => {
  let builds=0, release!:()=>void; const values:number[]=[];
  const read=new CoalescedRead(async()=>{const n=++builds;if(n===1)await new Promise<void>(r=>release=r);return n;},v=>values.push(v));
  const requests=Array.from({length:100},()=>read.read()); await Promise.resolve();
  for(let i=0;i<100;i++){read.invalidate();requests.push(read.read());}
  assert.equal(builds,1);release();assert.deepEqual(new Set(await Promise.all(requests)),new Set([2]));
  assert.equal(builds,2);assert.deepEqual(values,[2]);read.dispose();
});
test('failed build recovers and disposal prevents late publication',async()=>{
  let fail=true, release!:()=>void, published=0;
  const read=new CoalescedRead(async()=>{if(fail)throw Error('offline');await new Promise<void>(r=>release=r);return 1;},()=>published++);
  await assert.rejects(read.read(),/offline/);fail=false;const next=read.read();await Promise.resolve();read.dispose();release();await assert.rejects(next,/disposed/);assert.equal(published,0);
});
