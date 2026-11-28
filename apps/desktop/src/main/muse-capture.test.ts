import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import type {spawn} from 'node:child_process';
import {runCapture} from './muse-target.js';
test('a fast native exit does not validate until stdout and stderr have drained',async()=>{
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
  let resolved=false;const result=runCapture('D:/synthetic/muse.exe',['--version'],1000,(()=>child) as unknown as typeof spawn).then(r=>{resolved=true;return r;});
  child.emit('exit',0);await Promise.resolve();assert.equal(resolved,false);
  child.stdout.write(Buffer.from('Muse Code 1.4.9 (1.4.9-R6297.1)'));child.stdout.end();child.stderr.end();child.emit('close',0);
  assert.deepEqual(await result,{exitCode:0,output:'Muse Code 1.4.9 (1.4.9-R6297.1)',spawnError:false});
});
test('native spawn refusal stays a truthful failure without waiting for close',async()=>{
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
  const result=runCapture('D:/synthetic/missing.exe',[],1000,(()=>child) as unknown as typeof spawn);child.emit('error',Error('refused'));
  assert.deepEqual(await result,{exitCode:null,output:'',spawnError:true});
});
