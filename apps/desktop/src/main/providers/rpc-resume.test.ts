import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StdioPeer } from './rpc.js';
import { ProviderFault } from './core.js';
import { CopilotProvider } from './copilot.js';

const childSource = `
const framing=process.argv[2];let buffer=Buffer.alloc(0);
function respond(request){
 let result;
 if(request.method==='connect')result={ok:true,version:'1.0.83',protocolVersion:3};
 else if(request.method==='auth.getStatus')result={isAuthenticated:true,authType:'user',host:'https://github.com',login:'synthetic-review'};
 else if(request.method==='models.list')result={models:[]};
 else if(request.method==='session.detach')result={success:true};
 else if(request.method==='runtime.shutdown')result={};
 const reply={jsonrpc:'2.0',id:request.id,...(result?{result}:{error:request.params?.error??{code:-32603,message:'Session not found: synthetic-session'}})};
 const body=Buffer.from(JSON.stringify(reply));
 process.stdout.write(framing==='lsp'?Buffer.concat([Buffer.from('Content-Length: '+body.length+'\\r\\n\\r\\n'),body]):Buffer.concat([body,Buffer.from('\\n')]));
}
process.stdin.on('data',chunk=>{buffer=Buffer.concat([buffer,chunk]);for(;;){
 let body;
 if(framing==='lsp'){
  const end=buffer.indexOf('\\r\\n\\r\\n');if(end<0)return;
  const length=Number(/Content-Length: (\\d+)/i.exec(buffer.subarray(0,end).toString())[1]);if(buffer.length<end+4+length)return;
  body=buffer.subarray(end+4,end+4+length);buffer=buffer.subarray(end+4+length);
 }else{const end=buffer.indexOf(10);if(end<0)return;body=buffer.subarray(0,end);buffer=buffer.subarray(end+1);}
 respond(JSON.parse(body));
}});
process.stdin.on('end',()=>process.exit(0));
`;

async function withPeer(framing: 'lsp' | 'jsonl', run: (peer: StdioPeer) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'mux-rpc-resume-'));
  const script = join(dir, 'fixture.cjs');
  writeFileSync(script, childSource);
  const peer = new StdioPeer(process.execPath, [script, framing], framing, {cwd: dir});
  try { await run(peer); }
  finally { await peer.close(); unlinkSync(script); rmdirSync(dir); }
}

test('real LSP peer preserves only explicit session.resume missing/expired classifications', async () => {
  await withPeer('lsp', async peer => {
    for (const message of ['Session not found: synthetic-session', 'Session expired', 'Unknown session', 'No such session']) {
      await assert.rejects(peer.call('session.resume', {error: {code: -32603, message}}), (error: unknown) => {
        assert.ok(error instanceof ProviderFault);
        assert.equal(error.code, 'session-unresumable');
        assert.equal(error.message, 'This GitHub session can’t be resumed. Start a new chat.');
        assert.ok(!error.message.includes('synthetic-session'));
        return true;
      });
    }
    // The dead-session error can surface on the post-resume verification
    // calls too (installed Chat 4 died with generic transport because only
    // session.resume was classified): the whole session-open family keeps
    // its typed meaning; session.create is never a resume.
    for (const method of ['session.resume', 'session.model.getCurrent', 'session.metadata.activity', 'session.queue.pendingItems']) {
      await assert.rejects(peer.call(method, {error: {code: -32603, message: 'Session not found: synthetic-session'}}), (error: unknown) => {
        assert.ok(error instanceof ProviderFault);
        assert.equal(error.code, 'session-unresumable');
        assert.equal(error.message, 'This GitHub session can’t be resumed. Start a new chat.');
        return true;
      });
    }
    for (const [method, message] of [
      ['session.resume', 'Tool artifact not found'],
      ['session.resume', 'Request failed. Session not found. Authorization: synthetic-secret'],
      ['session.resume', 'Invalid session state: work is active'],
      ['session.create', 'Session not found: synthetic-session'],
      ['session.metadata.activity', 'Tool artifact not found'],
    ]) {
      await assert.rejects(peer.call(method, {error: {code: -32603, message}}), (error: unknown) => {
        assert.ok(error instanceof ProviderFault);
        assert.equal(error.code, 'transport');
        assert.equal(error.message, 'transport');
        return true;
      });
    }
  });
});

test('JSONL provider errors retain generic sanitization', async () => {
  await withPeer('jsonl', async peer => {
    await assert.rejects(peer.call('session.resume', {error: {code: -32603, message: 'Session not found: synthetic-session'}}),
      (error: unknown) => error instanceof ProviderFault && error.code === 'transport' && error.message === 'transport');
  });
});

test('production Copilot adapter receives the typed fault through the actual LSP process boundary', async () => {
  await withPeer('lsp', async peer => {
    const provider = new CopilotProvider(async () => peer, 'synthetic-connection');
    await provider.inspect();
    await assert.rejects(provider.resume('synthetic-session', 'C:/synthetic', 'fixture-model'),
      (error: unknown) => error instanceof ProviderFault && error.code === 'session-unresumable');
    assert.equal(provider.connection().state, 'connected');
    await provider.dispose();
  });
});
