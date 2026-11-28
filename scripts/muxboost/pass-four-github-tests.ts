import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Artifacts} from '../../apps/desktop/src/main/muxboost/artifacts.js';
import {RepoTools} from '../../apps/desktop/src/main/muxboost/tools.js';
import {assetRoot} from '../../apps/desktop/src/main/muxboost/owned-paths.js';
import {DelegatedWorker} from '../../apps/desktop/src/main/muxboost/worker.js';
import {PROVIDER_TOOLS,type ProviderWorkerHost} from '../../apps/desktop/src/main/muxboost/provider-tools.js';
import {CopilotMuxBoostTools} from '../../apps/desktop/src/main/muxboost/copilot-tools.js';
import {CopilotProvider} from '../../apps/desktop/src/main/providers/copilot.js';
import {FixturePeer,flush} from '../../apps/desktop/src/main/providers/fixtures.js';
import {prepareCopilotLiveSmoke} from './copilot-live-smoke.js';
const root=resolve('scripts/muxboost/.build/pass-four/github-'+randomUUID()),project=join(root,'project');
await mkdir(project,{recursive:true});await mkdir(join(project,'.git'));
await writeFile(join(project,'sample.ts'),'export class BridgeFixture {\n read() { return "BRIDGE_ONLY"; }\n}\n');
const tools=new RepoTools(new Artifacts(assetRoot()),async()=>project);
const scope={projectId:'p',conversationId:'visible-conversation'};
test('reviewer smoke preparation is inert; consent enforced and production denied',async()=>{
  let sends=0;const provider={configureMuxBoost:()=>{},connection:()=>({connected:true}),create:async()=>({id:'one'}),send:async()=>{sends++;return {text:'fixture only',stopped:false};},release:async()=>{},cancel:async()=>{}} as any;
  const host={enabled:async()=>true} as any;
  assert.throws(()=>prepareCopilotLiveSmoke({provider,host,restoreBridge:new CopilotMuxBoostTools(host),projectPath:project,modelId:'unchanged',development:false}));
  const smoke=prepareCopilotLiveSmoke({provider,host,restoreBridge:new CopilotMuxBoostTools(host),projectPath:project,modelId:'unchanged',development:true});assert.equal(sends,0);
  await assert.rejects(smoke.run('wrong' as any));assert.equal(sends,0);
  await smoke.run('RUN_ONE_READ_ONLY_COPILOT_TURN');assert.equal(sends,1);await assert.rejects(smoke.run('RUN_ONE_READ_ONLY_COPILOT_TURN'));
});
test('diagnostic policy restricts tools only in explicit reviewer mode',async()=>{
  const host={enabled:async()=>true} as any;
  assert.equal(new CopilotMuxBoostTools(host).diagnosticSessionOptions(),undefined);
  assert.deepEqual(new CopilotMuxBoostTools(host,true).diagnosticSessionOptions()?.availableTools,PROVIDER_TOOLS.map(t=>t.name));
});
test('reviewer allowlist reaches official create/resume; local tool latency is trace-safe',async()=>{
  const f=copilotFixture(),bridge=new CopilotMuxBoostTools(f.host,true);f.provider.configureMuxBoost(bridge);
  try {
    await f.provider.inspect();const s=await f.provider.create(project);await f.provider.resume('smoke-resume',project,s.modelId);
    for(const c of f.peer.calls.filter(c=>['session.create','session.resume'].includes(c.method)))assert.deepEqual(c.params.availableTools,PROVIDER_TOOLS.map(t=>t.name));
    for(let n=0;n<3;n++)await bridge.respond({requestId:'r'+n,toolCallId:'tc'+n,toolName:'muxboost_read',arguments:{path:'sample.ts',lineStart:1,lineEnd:3}},{providerId:'copilot',sessionId:s.id,turnId:'t',projectPath:project},f.peer,{delta:()=>{},approval:()=>{},resolved:()=>{}},new AbortController().signal,()=>true,true);
    const traces=bridge.diagnostics();assert.equal(traces.length,3);assert.ok(traces.every(t=>t.status==='OK'&&t.sourceCount===1&&t.durationMs>=0));await writeFile(resolve('scripts/muxboost/.build/pass-four/bridge-performance.json'),JSON.stringify(traces,null,2));
  } finally {await f.provider.dispose();}
});
test('uncertain result delivery never submits a second response',async()=>{
  const f=copilotFixture(),bridge=new CopilotMuxBoostTools(f.host);f.peer.handlers.set('session.tools.handlePendingToolCall',()=>{throw Error('transport uncertain');});
  await bridge.respond({requestId:'r',toolCallId:'tc',toolName:'muxboost_read',arguments:{path:'sample.ts'}},{providerId:'copilot',sessionId:'same',turnId:'t',projectPath:project},f.peer,{delta:()=>{},approval:()=>{},resolved:()=>{}},new AbortController().signal,()=>true,true);
  assert.equal(f.peer.calls.filter(c=>c.method==='session.tools.handlePendingToolCall').length,1);assert.equal(bridge.diagnostics().at(-1)?.status,'DELIVERY_UNCERTAIN');await f.provider.dispose();
});
test('worker failure keeps same peer usable and diagnostic trace contains metadata only',async()=>{
  const f=copilotFixture(true,async()=>{throw Error('private token must not appear');});const bridge=new CopilotMuxBoostTools(f.host);f.provider.configureMuxBoost(bridge);
  try {
    await f.provider.inspect();const s=await f.provider.create(project);
    const work=f.provider.send(s.id,{text:'fixture'},{delta:()=>{},approval:()=>{},resolved:()=>{}});await flush();
    f.event(s.id,'root',null,'user.message',{messageId:'sent'});f.event(s.id,'tool','root','external_tool.requested',{requestId:'r',toolCallId:'tc',toolName:'muxboost_read',arguments:{path:'sample.ts',lineStart:1,lineEnd:3}});
    await until(()=>f.peer.calls.some(c=>c.method==='session.tools.handlePendingToolCall'));
    assert.deepEqual(Object.keys(bridge.diagnostics()[0]).sort(),['durationMs','sourceCount','status','taskId','toolName']);assert.ok(!JSON.stringify(bridge.diagnostics()).includes('private token'));
    f.event(s.id,'idle','root','session.idle',{});await work;assert.ok((await f.provider.models()).length===0);assert.ok(!f.peer.calls.some(c=>/login|logout/.test(c.method)));
  } finally {await f.provider.dispose();}
});
function copilotFixture(
  enabled = true,
  execute?: ProviderWorkerHost["execute"],
) {
  const peer = new FixturePeer();
  let calls = 0;
  for (const [method, fn] of Object.entries({
    connect: () => ({ ok: true, version: "1.0.83", protocolVersion: 3 }),
    "auth.getStatus": () => ({
      isAuthenticated: true,
      authType: "user",
      login: "synthetic-fixture",
      host: "https://github.com",
    }),
    "models.list": () => ({ models: [] }),
    "session.create": (p: any) => ({ sessionId: p.sessionId }),
    "session.resume": (p: any) => ({ sessionId: p.sessionId }),
    "session.detach": () => ({ success: true }),
    "session.model.getCurrent": () => ({ modelId: "fixture-model" }),
    "session.metadata.activity": () => ({ hasActiveWork: false }),
    "session.queue.pendingItems": () => ({ items: [], steeringMessages: [] }),
    "session.send": () => ({ messageId: "sent" }),
    "session.abort": () => ({ success: true }),
    "session.tools.handlePendingToolCall": () => ({ success: true }),
  }))
    peer.handlers.set(method, fn);
  const host: ProviderWorkerHost = {
    enabled: async () => enabled,
    resolve: async (c) => {
      assert.equal(c.projectPath, project);
      return scope;
    },
    execute: async (t, s) => {
      calls++;
      return execute
        ? execute(t, s)
        : new DelegatedWorker(tools, async () => assert.fail()).execute(t, s);
    },
  };
  const provider = new CopilotProvider(async () => peer, "fixture");
  provider.configureMuxBoost(new CopilotMuxBoostTools(host));
  const event = (
    sessionId: string,
    id: string,
    parentId: string | null,
    type: string,
    data: object,
  ) =>
    peer.event("session.event", {
      sessionId,
      event: { id, parentId, type, data },
    });
  return {
    peer,
    provider,
    event,
    host,
    calls: () => calls,
    setEnabled: (v: boolean) => (enabled = v),
  };
}
async function until(check: () => boolean) {
  const end = Date.now() + 4000;
  while (!check()) {
    if (Date.now() > end) throw Error("fixture timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}
test("GH-MB-01/09 exact SDK declarations register on both create and resume; permissions remain per tool", async () => {
  const f = copilotFixture();
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project);
    await f.provider.resume("resumed", project, s.modelId);
    for (const c of f.peer.calls.filter((c) =>
      ["session.create", "session.resume"].includes(c.method),
    )) {
      assert.deepEqual(
        c.params.tools.map((t: any) => t.name),
        PROVIDER_TOOLS.map((t) => t.name),
      );
      assert.ok(
        c.params.tools.every(
          (t: any) => t.skipPermission === true && !t.overridesBuiltInTool,
        ),
      );
      assert.equal(c.params.requestPermission, true);
    }
    assert.ok(!f.peer.calls.some((c) => /login|logout|send/.test(c.method)));
  } finally {
    await f.provider.dispose();
  }
});
test("GH-MB-02/04/05/06/10 official tool event returns to same session without another provider turn or auth call", async () => {
  const f = copilotFixture();
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project),
      activities: any[] = [];
    const work = f.provider.send(
      s.id,
      { text: "fixture request" },
      {
        delta: () => {},
        approval: () => {},
        resolved: () => {},
        activity: (a) => activities.push(a),
      },
    );
    await flush();
    f.event(s.id, "root", null, "user.message", { messageId: "sent" });
    f.event(s.id, "tool", "root", "external_tool.requested", {
      requestId: "request",
      toolCallId: "call",
      toolName: "muxboost_read",
      arguments: { path: "sample.ts", lineStart: 2, lineEnd: 3 },
    });
    await until(() =>
      f.peer.calls.some(
        (c) => c.method === "session.tools.handlePendingToolCall",
      ),
    );
    const reply = f.peer.calls.find(
      (c) => c.method === "session.tools.handlePendingToolCall",
    )!;
    assert.equal(reply.params.sessionId, s.id);
    assert.equal(JSON.parse(reply.params.result).status, "OK");
    assert.equal(f.calls(), 1);
    assert.equal(
      f.peer.calls.filter((c) => c.method === "session.create").length,
      1,
    );
    assert.equal(
      f.peer.calls.filter((c) => c.method === "session.send").length,
      1,
    );
    assert.ok(!f.peer.calls.some((c) => /login|logout/.test(c.method)));
    assert.ok(
      activities.some(
        (a) => a.title === "MuxBoost · read" && a.state === "completed",
      ),
    );
    f.event(s.id, "idle", "root", "session.idle", {});
    await work;
  } finally {
    await f.provider.dispose();
  }
});
test("GH-MB-03 invalid arguments return a bounded failure without invoking the worker", async () => {
  const f = copilotFixture();
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project);
    const work = f.provider.send(
      s.id,
      { text: "fixture" },
      { delta: () => {}, approval: () => {}, resolved: () => {} },
    );
    await flush();
    f.event(s.id, "root", null, "user.message", { messageId: "sent" });
    f.event(s.id, "bad", "root", "external_tool.requested", {
      requestId: "bad",
      toolCallId: "bad",
      toolName: "muxboost_read",
      arguments: { path: "sample.ts", command: "whoami" },
    });
    await until(() =>
      f.peer.calls.some(
        (c) => c.method === "session.tools.handlePendingToolCall",
      ),
    );
    assert.equal(f.calls(), 0);
    assert.ok(f.peer.calls.at(-1)?.params.error);
    f.event(s.id, "idle", "root", "session.idle", {});
    await work;
  } finally {
    await f.provider.dispose();
  }
});
test("GH native completion cannot replace MuxBoost timeline title or bounded status", async () => {
  const f = copilotFixture();
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project),
      activities: any[] = [];
    f.peer.handlers.set('session.tools.handlePendingToolCall',()=>{
      f.event(s.id,'external-done','request','external_tool.completed',{requestId:'r',toolCallId:'call'});
      return {success:true};
    });
    const work = f.provider.send(
      s.id,
      { text: "fixture" },
      {
        delta: () => {},
        approval: () => {},
        resolved: () => {},
        activity: (a) => activities.push(a),
      },
    );
    await flush();
    f.event(s.id, "root", null, "user.message", { messageId: "sent" });
    f.event(s.id, "start", "root", "tool.execution_start", {
      toolCallId: "call",
      toolName: "muxboost_read",
    });
    f.event(s.id, "request", "start", "external_tool.requested", {
      requestId: "r",
      toolCallId: "call",
      toolName: "muxboost_read",
      arguments: { path: "sample.ts" },
    });
    await until(() => activities.some((a) => a.state === "completed"));
    f.event(s.id, "done", "request", "tool.execution_complete", {
      toolCallId: "call",
      success: true,
      result: { content: "provider raw completion" },
    });
    assert.equal(activities.at(-1).title, "MuxBoost · read");
    assert.match(activities.at(-1).output, /sources/);
    assert.ok(!activities.some((a) => a.output === "provider raw completion"));
    f.event(s.id, "idle", "done", "session.idle", {});
    await work;
  } finally {
    await f.provider.dispose();
  }
});
test("GH-MB-07 Off omits declarations and stale old-chain tool calls cannot enter a new turn", async () => {
  const f = copilotFixture(false);
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project);
    assert.equal(
      f.peer.calls.find((c) => c.method === "session.create")?.params.tools,
      undefined,
    );
    const work = f.provider.send(
      s.id,
      { text: "fixture" },
      { delta: () => {}, approval: () => {}, resolved: () => {} },
    );
    await flush();
    f.event(s.id, "old", "old-parent", "external_tool.requested", {
      requestId: "old",
      toolCallId: "old",
      toolName: "muxboost_read",
      arguments: { path: "sample.ts" },
    });
    f.event(s.id, "root", null, "user.message", { messageId: "sent" });
    f.event(s.id, "idle", "root", "session.idle", {});
    await work;
    assert.equal(f.calls(), 0);
  } finally {
    await f.provider.dispose();
  }
});
test("GH Stop aborts a local worker and fences late results", async () => {
  let release!: (r: any) => void, localSignal: AbortSignal | undefined;
  const f = copilotFixture(true, async (t, s) => {
    localSignal = s;
    return new Promise((r) => (release = r));
  });
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project);
    const work = f.provider.send(
      s.id,
      { text: "fixture" },
      { delta: () => {}, approval: () => {}, resolved: () => {} },
    );
    await flush();
    f.event(s.id, "root", null, "user.message", { messageId: "sent" });
    f.event(s.id, "tool", "root", "external_tool.requested", {
      requestId: "r",
      toolCallId: "c",
      toolName: "muxboost_read",
      arguments: { path: "sample.ts" },
    });
    await until(() => !!localSignal);
    await f.provider.cancel(s.id);
    assert.equal(localSignal?.aborted, true);
    release({ status: "OK", summary: "late", sources: [] });
    await flush();
    assert.equal(
      f.peer.calls.filter(
        (c) => c.method === "session.tools.handlePendingToolCall",
      ).length,
      0,
    );
    f.event(s.id, "idle", "root", "session.idle", { aborted: true });
    await work;
  } finally {
    await f.provider.dispose();
  }
});


