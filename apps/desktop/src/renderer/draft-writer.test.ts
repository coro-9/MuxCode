import { it } from "node:test";
import assert from "node:assert/strict";
import { DraftWriter, TranscriptWriter } from "./draft-writer.js";
import {setDraft,blankRegistry,addConversation} from '@muse-code-desktop/domain/projects';
import {PROJECTLESS_PROJECT_ID} from '@muse-code-desktop/domain/registry-views';
const pause = () => new Promise((r) => setTimeout(r, 30));
it('selected content revision lets a fresh writer persist and clear a restored draft',async()=>{
 const made=addConversation(blankRegistry(),PROJECTLESS_PROJECT_ID),id=made.conversation.id;
 let disk=setDraft(made.registry,id,'saved before restart',90);
 const writer=new DraftWriter({},async(owner,text,revision)=>{disk=setDraft(disk,owner,text,revision);},()=>{},60000);
 writer.observeRevision(id,disk.draftRevisions?.[id]??0);writer.edit(id,'new after restart');await writer.flushAll();
 assert.equal(disk.drafts[id],'new after restart');assert.equal(disk.draftRevisions?.[id],91);
 writer.edit(id,'');await writer.flushAll();assert.equal(disk.drafts[id],'');
 disk=setDraft(disk,id,'late stale text',91);assert.equal(disk.drafts[id],'');
});
it('an edit made before content hydration can be rebased without losing its owner fence',async()=>{
 const writes:unknown[]=[];const writer=new DraftWriter({},async(...args)=>{writes.push(args);},()=>{},60000,()=> 'selected-owner-epoch');
 writer.edit('hydration-race','new local text');writer.observeRevision('hydration-race',200);writer.edit('hydration-race','new local text');await writer.flushAll();
 assert.deepEqual(writes,[['hydration-race','new local text',201,'selected-owner-epoch']]);
});
it("cancels a queued old debounce when Send or Cut clears; close waits for the empty write", async () => {
  const writes: unknown[] = [];
  const w = new DraftWriter(
    { a: 5 },
    async (...x) => {
      writes.push(x);
    },
    () => {},
    10,
  );
  w.edit("a", "old");
  w.edit("a", "");
  await w.flushAll();
  await pause();
  assert.deepEqual(writes, [["a", "", 7]]);
});
it("switch flush writes the outgoing owner while incoming typing remains independent", async () => {
  const writes: unknown[] = [];
  const w = new DraftWriter(
    {},
    async (...x) => {
      writes.push(x);
    },
    () => {},
    1000,
  );
  w.edit("switch-a", "A");
  await w.flush("switch-a");
  w.edit("switch-b", "B");
  await w.flushAll();
  assert.deepEqual(writes, [
    ["switch-a", "A", 1],
    ["switch-b", "B", 1],
  ]);
});
it("out of order in-flight writes carry monotonic durable revisions", async () => {
  const callbacks: Array<() => void> = [],
    writes: Array<[string, string, number, string?]> = [];
  const w = new DraftWriter(
    {},
    (...x) =>
      new Promise<void>((resolve) => {
        callbacks.push(() => {
          writes.push(x);
          resolve();
        });
      }),
    () => {},
    1000,
  );
  w.edit("order-a", "old");
  const old = w.flush("order-a");
  w.edit("order-a", "");
  const close = w.flushAll();
  callbacks[1]();
  callbacks[0]();
  await Promise.all([old, close]);
  assert.deepEqual(writes, [
    ["order-a", "", 2],
    ["order-a", "old", 1],
  ]);
});
it("failed newest write is retained for close retry and no older failure replaces it", async () => {
  let fail = true;
  const writes: string[] = [];
  const w = new DraftWriter(
    {},
    async (_id, text) => {
      if (fail) throw Error();
      writes.push(text);
    },
    () => {},
    1000,
  );
  w.edit("a", "saved");
  await assert.rejects(w.flushAll());
  w.edit("a", "");
  await pause();
  fail = false;
  await w.flushAll();
  assert.deepEqual(writes, [""]);
});
it("deleting a conversation cancels queued saves and fences a failing in-flight write", async () => {
  let reject!: (error: Error) => void;
  const w = new DraftWriter(
    {},
    () =>
      new Promise<void>((_r, j) => {
        reject = j;
      }),
    () => {},
    1000,
  );
  w.edit("a", "old");
  const active = w.flush("a");
  w.edit("a", "newer");
  w.discard("a");
  reject(Error("CONVERSATION_UNKNOWN"));
  await active;
  await w.flushAll();
});
it("overlapping Shell remount from stale snapshot cannot reuse the outgoing draft revision", async () => {
  const writes: Array<[string, string, number, string?]> = [];
  let release!: () => void;
  const old = new DraftWriter(
    { remount: 5 },
    async (...row) => {
      await new Promise<void>((r) => {
        release = r;
      });
      writes.push(row);
    },
    () => {},
    1000,
  );
  old.edit("remount", "old");
  const saving = old.flush("remount");
  const next = new DraftWriter(
    { remount: 5 },
    async (...row) => {
      writes.push(row);
    },
    () => {},
    1000,
  );
  next.edit("remount", "");
  await next.flushAll();
  release();
  await saving;
  assert.deepEqual(writes, [
    ["remount", "", 7],
    ["remount", "old", 6],
  ]);
});
it("failed transcript save blocks close even after a successful clear, and retries durable history", async () => {
  let fail = true,
    saved = false;
  const writer = new TranscriptWriter(() => {});
  await writer.write("history", async () => {
    if (fail) throw Error("disk unavailable");
    saved = true;
  });
  await assert.rejects(writer.flushAll(), /history could not/);
  assert.equal(saved, false);
  fail = false;
  await writer.flushAll();
  assert.equal(saved, true);
});
it("draft save failures flag only their owning conversation (F03)", async () => {
  const flagged: string[] = [];
  const w = new DraftWriter(
    {},
    async (id) => {
      if (id === "bad") throw Error("disk");
    },
    (id) => flagged.push(id),
    10,
  );
  w.edit("good", "fine");
  w.edit("bad", "broken");
  await pause();
  await pause();
  assert.deepEqual(flagged, ["bad"]);
});
it("transcript failures report the owning conversation ids only (F03)", async () => {
  const reports: string[][] = [];
  const w = new TranscriptWriter((ids) => reports.push([...ids]));
  await w.write("good", async () => {});
  await w.write("bad", async () => {
    throw Error("disk");
  });
  assert.deepEqual(reports.at(-1), ["bad"]);
});
it("retiring transcript writer cannot replay old failed history after a newer remount save", async () => {
  let oldRetry = false;
  const a = new TranscriptWriter(() => {}),
    b = new TranscriptWriter(() => {});
  await a.write("overlap-history", async () => {
    if (oldRetry) throw Error("old history replay");
    throw Error("initial disk failure");
  });
  await b.write("overlap-history", async () => {});
  oldRetry = true;
  await a.flushAll();
});

it('authority epoch stays attached to a delayed draft across selection changes',async()=>{
 let epoch='A-before',seen:unknown[]=[];
 const writer=new DraftWriter({},async(...args)=>{seen=args;},()=>{},60000,()=>epoch);
 writer.edit('A','kept draft');epoch='A-after-navigation';await writer.flushAll();
 assert.deepEqual(seen,['A','kept draft',1,'A-before']);
});
