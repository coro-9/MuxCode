// V2: native catalog verification at startup and dispatch, exact typed Skills, no model calls.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexProvider } from './codex.js';
import { FixturePeer, flush } from './fixtures.js';
import { BundledSkillStore } from './bundled-skill-store.js';
import { ProviderFault } from './core.js';
import type { RpcObject } from './rpc.js';
import { findBundledSkill } from '@muse-code-desktop/shared-contracts';
import { officialCodexConfig } from './codex-config.fixture.js';
import { capabilityDiscoveryPrompt } from '../muxbot/capability-prompt.js';
import { nativeInputContract } from '../muxbot/native-input.js';

function fixture() {
  // The real Skill catalog reads its private home during the handshake.
  const home = mkdtempSync(join(tmpdir(), 'codex-skills-'));
  const peer = new FixturePeer();
  peer.handlers.set('initialize', () => ({
    userAgent: 'muxcode/0.158.0 (Windows; x86_64) (muxcode; 0.1.0)',
    codexHome: home,
    platformFamily: 'windows',
    platformOs: 'windows',
  }));
  peer.handlers.set('account/read', () => ({
    account: {
      type: 'chatgpt',
      email: 'fixture@example.test',
      planType: 'plus',
    },
  }));
  peer.handlers.set('thread/start', () => ({
    thread: { id: 'thread' },
    model: 'dynamic',
    modelProvider: 'openai',
  }));
  peer.handlers.set('config/read', () => ({
    config: structuredClone(officialCodexConfig),
  }));
  peer.handlers.set('turn/start', () => ({ turn: { id: 't' } }));
  const store = new BundledSkillStore(home);
  peer.handlers.set('skills/extraRoots/set',()=>({}));
  peer.handlers.set('skills/list',()=>({data:[{skills:store.enabledIds('codex').map(name=>({name,path:store.enabledPath('codex',name),scope:'user',enabled:true,pluginId:null})),errors:[]}]}));
  const provider = new CodexProvider(async () => peer, 'fixture-connection', store, home);
  return { provider, peer, store };
}

const sink = () => ({
  delta: () => {},
  approval: () => {},
  resolved: () => {},
});

async function sendText(
  provider: CodexProvider,
  peer: FixturePeer,
  text: string,
): Promise<void> {
  await provider.inspect();
  await provider.create('C:\\fixture');
  const work = provider.send('thread', { text }, sink());
  await flush();
  peer.event('turn/completed', {
    threadId: 'thread',
    turn: { id: 't', status: 'completed' },
  });
  await work;
  peer.handlers.set('thread/unsubscribe', () => ({ status: 'unsubscribed' }));
  await provider.release('thread');
  await provider.dispose();
}

describe('codex skill dispatch boundary', () => {
  it('host capability schemas reach turn/start as text without selecting a native Skill', async () => {
    const { provider, peer } = fixture();
    const entries = ['public-http-read', 'json-parse', 'deterministic-math'].map(capabilityId => ({ capabilityId, lane: 'mux-native', ...nativeInputContract(capabilityId) }));
    const text = capabilityDiscoveryPrompt(entries);
    await sendText(provider, peer, text);
    const wire = peer.calls.find(c => c.method === 'turn/start')?.params.input;
    assert.equal(wire?.length, 1, 'schema keywords never create typed Skill control items');
    assert.equal(wire?.[0].type, 'text');
    assert.equal(wire?.[0].text, text);
    const snapshot = text.split('\n').find(line => line.startsWith('Authorized capability snapshot: '))!;
    assert.deepEqual(JSON.parse(snapshot.slice('Authorized capability snapshot: '.length)), entries);
  });
  it('changes bundled selection on an existing thread without pretending unsubscribe unloads it',async()=>{
    const {provider,peer,store}=fixture();await provider.inspect();await provider.create('C:\\fixture');
    store.setEnabled('codex','codex-repo-map',true);
    const work=provider.send('thread',{text:'$codex-repo-map'},sink());await flush();
    assert.equal(peer.calls.some(c=>c.method==='thread/unsubscribe'||c.method==='thread/resume'),false);
    assert.equal(peer.calls.filter(c=>c.method==='skills/extraRoots/set').length,2);
    assert.equal(peer.calls.find(c=>c.method==='turn/start')?.params.input[1]?.path,store.enabledPath('codex','codex-repo-map'));
    peer.event('turn/completed',{threadId:'thread',turn:{id:'t',status:'completed'}});await work;
    store.setEnabled('codex','codex-repo-map',false);
    await assert.rejects(provider.send('thread',{text:'$codex-repo-map'},sink()),/Select an enabled|unbound Skill/);
    assert.equal(peer.calls.filter(c=>c.method==='turn/start').length,1);await provider.dispose();
  });
  it('leaves the default turn path untouched without mentions', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    await provider.create('C:\\fixture');
    const work = provider.send('thread', { text: 'plain turn' }, sink());
    await flush();
    const turn = peer.calls.find((c) => c.method === 'turn/start');
    const skillsProbe = peer.calls.find((c) => c.method === 'skills/list');
    assert.ok(skillsProbe, 'private catalog is verified even before a plain turn');
    const input = (turn?.params as { input: unknown[] }).input;
    assert.equal(input.length, 1, 'text item only');
    peer.event('turn/completed', {
      threadId: 'thread',
      turn: { id: 't', status: 'completed' },
    });
    await work;
    await provider.dispose();
  });

  it('injects explicit skill items for enabled mentions after a probe', async () => {
    const { provider, peer, store } = fixture();
    store.setEnabled('codex', 'codex-repo-map', true);
    let listed = 0;
    peer.handlers.set('skills/list', () => {
      listed++;
      return {data:[{skills:store.enabledIds('codex').map(name=>({name,path:store.enabledPath('codex',name),scope:'user',enabled:true,pluginId:null})),errors:[]}]};
    });
    const captured: RpcObject[] = [];
    peer.handlers.set('turn/start', (p) => {
      captured.push(p);
      return { turn: { id: 't' } };
    });
    await sendText(provider, peer, 'map it $codex-repo-map please');
    assert.equal(listed, 2, 'verified at initialization and immediately before dispatch');
    const first = captured[0];
    const items = (first?.input ?? []) as {
      type: string;
      name?: string;
      path?: string;
    }[];
    assert.equal(items.length, 2, 'text + skill items');
    assert.equal(items[1]?.type, 'skill');
    assert.equal(items[1]?.name, 'codex-repo-map');
    const staged = readFileSync(String(items[1]?.path), 'utf8');
    assert.equal(
      staged,
      findBundledSkill('codex-repo-map')?.skmd,
      'staged bytes are the manifest definition',
    );
  });

  it('never dispatches disabled or unknown mentions', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    await provider.create('C:\\fixture');
    await assert.rejects(provider.send(
      'thread',
      { text: 'about $codex-repo-map and $nonsense' },
      sink(),
    ),/Select an enabled|unbound Skill/);
    assert.equal(
      peer.calls.some((c) => c.method === 'skills/list'),
      true,
      'catalog still verified; disabled Skills never become native input',
    );
    assert.equal(peer.calls.some(c=>c.method==='turn/start'),false,'unbound native syntax cannot trigger implicit upstream Skill lookup');
    await provider.dispose();
  });

  it('fails startup before auth or turn when private catalog verification is unsupported',async()=>{
    const {provider,peer}=fixture();peer.handlers.set('skills/list',()=>{throw new ProviderFault('unsupported');});
    await provider.inspect();assert.equal(provider.connection().state,'unsupported');
    assert.equal(peer.calls.some(c=>['account/read','account/login/start','turn/start'].includes(c.method)),false);
    await provider.dispose();
  });

  it('valid private Skill home still requires explicit account proof before execution', async () => {
    const { provider, peer } = fixture();
    peer.handlers.set('account/read', () => ({ account: null }));
    try {
      await provider.inspect();
      assert.equal(provider.connection().authentication, 'signed-out');
      await assert.rejects(provider.create('C:\\fixture'), /auth-required/);
      assert.equal(peer.calls.some(c => c.method === 'thread/start' || c.method === 'turn/start'), false);
      assert.equal(peer.calls.some(c => c.method === 'account/login/start'), false);
    } finally { await provider.dispose(); }
  });

});
