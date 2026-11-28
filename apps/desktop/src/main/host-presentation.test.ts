import { it } from "node:test";
import assert from "node:assert/strict";
import { HostService } from "./host-service.js";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

function readyHost(): HostService {
  const host = new HostService(), raw = host as any;
  // Presentation tests still cross the real ready-transport and 1.4.9
  // approval-confirmation fences before their synthetic session sends.
  raw.status = { state: 'ready', museVersion: '1.4.9' };
  raw.connection = {
    command: async (method: string, params: { sessionId: string; mode: string }) => {
      assert.equal(method, 'session/setApprovalMode');
      assert.equal(params.sessionId, 'native');
      assert.equal(params.mode, 'onRequest');
      return { status: 'accepted', applyOutcome: 'completed', effectiveMode: { mode: 'onRequest', source: 'session' } };
    },
  };
  return host;
}

it('strict Muse boundary drains native completed items and excludes wrong-turn or truncated authority', async () => {
  const { TurnHandle } = await import(pathToFileURL(resolve('node_modules/@muse-code/sdk/dist/src/facade/turn-handle.js')).href);
  const items = [
    { itemId: 'progress', turnId: 't', kind: 'agentMessage', revision: 2, status: 'completed', text: 'Checking.' },
    { itemId: 'final', turnId: 't', kind: 'agentMessage', revision: 2, status: 'completed', text: '{"muxResult":{"contractId":"trading.quant","version":1,"scopeId":"i"},"payload":{"analysis":"WAIT","intent":null}}' },
    { itemId: 'wrong', turnId: 'old', kind: 'agentMessage', revision: 2, status: 'completed', text: 'FOREIGN' },
    { itemId: 'partial', turnId: 't', kind: 'agentMessage', revision: 1, status: 'inProgress', text: 'PARTIAL' },
  ];
  const turn = new TurnHandle('t', () => items);
  turn.settleCompleted({ sessionId: 'native', turnId: 't', terminal: 'completed' });
  const host = readyHost();
  (host as any).sessions.set('local', { hostSessionId: 'native', session: { sendUserTurn: async () => turn, fold: { items: new Map() } } });
  const result = await host.sendTurn('local', 'fixture', () => {}, undefined, undefined, undefined, undefined, true);
  assert.equal(result.nativeSessionId, 'native');
  assert.deepEqual(result.completedAgentItems?.map(item => item.itemId), ['progress', 'final']);
  assert.equal(result.completedAgentItems?.[1].text, items[1].text);
  assert.equal(turn.liveStreamCount, 0);
});

it('strict Muse boundary rejects completed terminal belonging to another native turn', async () => {
  const host = readyHost();
  const turn = { turnId: 't', completed: Promise.resolve({ kind: 'completed', params: { sessionId: 'native', turnId: 'foreign', terminal: 'completed' } }), async *items() {}, async *deltas() {} };
  (host as any).sessions.set('local', { hostSessionId: 'native', session: { sendUserTurn: async () => turn, fold: { items: new Map() } } });
  await assert.rejects(host.sendTurn('local', 'fixture', () => {}, undefined, undefined, undefined, undefined, true), /HOST_TURN_RESULT_IDENTITY_INVALID/);
});
it("the actual pinned SDK drains every final tool revision before a tool-only turn settles", async () => {
  const { TurnHandle } = await import(
    pathToFileURL(
      resolve("node_modules/@muse-code/sdk/dist/src/facade/turn-handle.js"),
    ).href
  );
  const backlog = Array.from({ length: 80 }, (_, i) => ({
    itemId: "tool-" + i,
    callId: "call-" + i,
    turnId: "t",
    kind: "toolCall",
    tool: "fixture",
    revision: 2,
    status: "completed",
    visibleOutput: "safe",
  }));
  const turn = new TurnHandle("t", () => backlog);
  turn.settleCompleted({
    sessionId: "native",
    turnId: "t",
    terminal: "completed",
  });
  const host = readyHost(),
    raw = host as any,
    work: any[] = [];
  raw.sessions.set("local", {
    hostSessionId: "native",
    session: { sendUserTurn: async () => turn, fold: { items: new Map() } },
  });
  await host.sendTurn(
    "local",
    "fixture",
    () => {},
    undefined,
    (a) => work.push(a),
  );
  assert.equal(work.length, 80);
  assert(work.every((x) => x.state === "completed"));
  assert.equal(turn.liveStreamCount, 0);
});
it("Meta answer projection excludes summary and raw reasoning fields at the HostService boundary", async () => {
  const host = readyHost(),
    raw = host as any,
    text: string[] = [],
    work: any[] = [];
  const items = new Map<string, any>([
    ["answer", { kind: "agentMessage", turnId: "t" }],
    ["hidden", { kind: "reasoning", turnId: "t" }],
    ["wrong", { kind: "agentMessage", turnId: "old" }],
  ]);
  const turn = {
    turnId: "t",
    completed: Promise.resolve({ kind: "completed", params: {} }),
    async *items() {
      yield {
        kind: "toolCall",
        itemId: "tool",
        callId: "tool",
        turnId: "t",
        revision: 1,
        tool: "fixture",
        status: "completed",
        visibleOutput: "public tool output",
      };
    },
    async *deltas() {
      for (const [itemId, field, delta] of [
        ["hidden", "summary.0", "HIDDEN_SUMMARY"],
        ["hidden", "text", "HIDDEN_REASONING"],
        ["answer", "summary.1", "HIDDEN_FIELD"],
        ["wrong", "text", "WRONG_TURN"],
        ["answer", "text", "Visible answer"],
      ])
        yield { itemId, field, delta };
    },
  };
  raw.sessions.set("local", {
    hostSessionId: "native",
    session: { sendUserTurn: async () => turn, fold: { items } },
  });
  const result = await host.sendTurn(
    "local",
    "synthetic",
    (d) => text.push(d),
    undefined,
    (a) => work.push(a),
  );
  assert.equal(result.text, "Visible answer");
  assert.deepEqual(text, ["Visible answer"]);
  assert.equal(work.length, 1);
  assert(!JSON.stringify({ result, text, work }).includes("HIDDEN"));
});

import {withConversationOperation} from './conversation-operation.js';
it('PP5 real Host final dispatch preserves exact review input; ordinary presentation remains enabled',async()=>{const h=readyHost(),wire:any[]=[],observed:any[]=[];let sequence=0;const empty=async function*(){};const session={fold:{items:new Map()},sendUserTurn:async(p:any)=>{wire.push(p);const turnId='t'+(++sequence);return{turnId,completed:Promise.resolve({kind:'completed',params:{terminal:'completed'}}),items:empty,deltas:empty};}};(h as any).sessions.set('s',{session,hostSessionId:'native',requestedPermission:null});h.modelCatalog=async()=>({effectiveModelId:'synthetic-model'} as any);const op:any={owner:'A',project:'P',route:'muxboost:inspectRun',check:()=>{},confirm:async()=>false,dispatch:async(_d:any,c:any)=>{observed.push(c.payload);return 'synthetic-receipt';}};await withConversationOperation(op,()=>h.sendTurn('s','Exact review $skill',()=>{},undefined,undefined,undefined,undefined,false,true));assert.deepEqual(wire[0].input,[{type:'text',text:'Exact review $skill'}]);assert.deepEqual(observed[0],wire[0].input);await h.sendTurn('s','ordinary prompt',()=>{});assert.ok(wire[1].input[0].text.includes('ordinary prompt'));assert.notEqual(wire[1].input[0].text,'ordinary prompt');});
