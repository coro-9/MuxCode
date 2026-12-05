import {conversationOperation,checkOperationProject} from '../conversation-operation.js';
import { randomUUID } from "node:crypto";
import {mkdir,open} from 'node:fs/promises';
import {renameSync} from 'node:fs';
import {dirname} from 'node:path';
import type {
  LocalThread,
  MemoryCategory,
  MemoryItem,
  Source,
} from "../../muxboost/contracts.js";
import { atomicJson, readJson, removeOwned, shaText, owned } from "./owned-paths.js";
import { object, textArg } from "./tools.js";
import { MODEL_PINS } from "./pins.js";
import { redactSecrets } from "./safety.js";

const categories: MemoryCategory[] = [
  "FACT",
  "DECISION",
  "USER_REQUIREMENT",
  "CURRENT_STATE",
  "OPEN_QUESTION",
];
export function validateMemoryItem(value: unknown): MemoryItem {
  const v = object(value);
  for (const k of [
    "id",
    "projectId",
    "conversationId",
    "text",
    "createdAt",
    "updatedAt",
  ])
    textArg(v[k], k === "text" ? 1500 : 200);
  if (
    !categories.includes(v.category as MemoryCategory) ||
    v.origin !== "visible-evidence" ||
    !Array.isArray(v.sources) ||
    !v.sources.length ||
    v.sources.length > 8
  )
    throw new Error("SOURCED_MEMORY_REQUIRED");
  for (const raw of v.sources) {
    const source = object(raw);
    if (typeof source.hash !== "string" || !/^[a-f0-9]{64}$/.test(source.hash))
      throw new Error("MEMORY_FINGERPRINT_REQUIRED");
    if (source.path !== undefined) {
      textArg(source.path, 512);
      if (
        !Number.isInteger(source.lineStart) ||
        !Number.isInteger(source.lineEnd) ||
        Number(source.lineStart) < 1 ||
        Number(source.lineEnd) < Number(source.lineStart)
      )
        throw new Error("MEMORY_RANGE");
    } else textArg(source.messageId, 200);
  }
  return v as unknown as MemoryItem;
}
export class LocalMemory {
  error?: string;
  constructor(readonly root: string) {}
  async items(): Promise<MemoryItem[]> {
    try {
      const value = object(await readJson(this.root, "memory/session.json"));
      if (
        value.version !== 1 ||
        !Array.isArray(value.items) ||
        value.items.length > 500
      )
        throw new Error("MEMORY_SCHEMA");
      const items = value.items.map(validateMemoryItem);
      this.error = undefined;
      return items;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        this.error = undefined;
        return [];
      }
      this.error =
        "Local memory is corrupt. Clear MuxBoost memory to reset it; conversations are unaffected.";
      return [];
    }
  }
  async snapshot(
    projectId: string,
    conversationId?: string,
  ): Promise<MemoryItem[]> {
    return (await this.items()).filter(
      (x) => x.providerContextVersion === 1 && x.projectId === projectId && x.conversationId === conversationId && !x.resolvedAt,
    );
  }
  async addEvidence(input: {
    projectId: string;
    conversationId: string;
    category: MemoryCategory;
    text: string;
    sources: MemoryItem["sources"];
    origin: "visible-evidence";
  }): Promise<MemoryItem> {
    checkOperationProject(input.projectId);await conversationOperation()?.durable?.();
    const items = await this.items();
    if (this.error) throw new Error(this.error);
    const now = new Date().toISOString();
    const item = validateMemoryItem({
      ...input,
      providerContextVersion: 1,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
    });
    if (redactSecrets(item.text) !== item.text)
      throw new Error("SECRET_MEMORY_DENIED");
    const existing = items.find(
      (x) =>
        x.providerContextVersion === 1 && x.projectId === item.projectId &&
        x.conversationId === item.conversationId &&
        x.category === item.category &&
        x.text === item.text,
    );
    if (existing) return existing;
    if (items.length >= 500) throw new Error("MEMORY_LIMIT");
    conversationOperation()?.check();
    await atomicJson(this.root, "memory/session.json", {
      version: 1,
      items: [...items, item],
    });
    return item;
  }
  async clear(): Promise<void> {
    await removeOwned(this.root, "memory");
    this.error = undefined;
  }
}
export interface FileSummary {
  projectId: string;
  source: Source;
  summary: string;
  schema: 1;
  model: string;
  generatedAt: string;
}
export class SummaryCache {
  constructor(
    readonly root: string,
    readonly profile: "eco" | "high" = "eco",
  ) {}
  get identity(): string {
    return `${this.profile}:${MODEL_PINS[this.profile].revision}:${MODEL_PINS[this.profile].sha256}`;
  }
  key(projectId: string, source: Source): string {
    return shaText(
      JSON.stringify([
        projectId,
        conversationOperation()?.owner??null,
        source.path,
        source.hash,
        source.lineStart,
        source.lineEnd,
        // Older cached summaries incorporated a task whose connector origin was unrecorded.
        2,
        this.identity,
      ]),
    );
  }
  async get(projectId: string, source: Source): Promise<FileSummary | null> {
    try {
      const item = (await readJson(
        this.root,
        `cache/summaries/${this.key(projectId, source)}.json`,
      )) as FileSummary;
      return item.schema === 1 &&
        item.model === this.identity &&
        item.projectId === projectId &&
        item.source?.hash === source.hash &&
        item.source?.path === source.path &&
        typeof item.summary === "string" &&
        item.summary.length <= 2000
        ? item
        : null;
    } catch {
      return null;
    }
  }
  async put(
    projectId: string,
    source: Source,
    summary: string,
  ): Promise<FileSummary> {
    const value: FileSummary = {
      projectId,
      source,
      summary: redactSecrets(summary).slice(0, 2000),
      schema: 1,
      model: this.identity,
      generatedAt: new Date().toISOString(),
    };
    checkOperationProject(projectId);conversationOperation()?.check();
    await atomicJson(
      this.root,
      `cache/summaries/${this.key(projectId, source)}.json`,
      value,
    );
    return value;
  }
}
export class LocalChats {
  constructor(readonly root: string) {}
  private path(projectId: string | null, threadId?: string): string {
    if (threadId) {
      if (!/^[a-zA-Z0-9-]{1,128}$/.test(threadId)) throw Error("LOCAL_THREAD_ID");
      return `conversations/threads/${threadId}.json`;
    }
    return "conversations/" + shaText(projectId ?? "no-project") + ".json";
  }
  async load(projectId: string | null, threadId?: string): Promise<LocalThread> {
    try {
      const t = object(await readJson(this.root, this.path(projectId, threadId),12_000_000));
      if (
        typeof t.id !== "string" ||
        t.projectId !== projectId || (threadId !== undefined && t.id !== threadId) ||
        !Array.isArray(t.messages) ||
        t.messages.length > 200
      )
        throw Error("CHAT_SCHEMA");
      const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
      const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/i.test(v);
      // An unreadable idempotency index must never turn an accepted request into a new run.
      if(t.submissionHistory!==undefined&&(!Array.isArray(t.submissionHistory)||t.submissionHistory.length>4096||t.submissionHistory.some((s:any)=>!uuid(s?.id)||!uuid(s?.messageId)||!hash(s?.requestSha256))||new Set(t.submissionHistory.map((s:any)=>s.id)).size!==t.submissionHistory.length))throw Error('CHAT_SUBMISSIONS');
      const cursor=t.submissionCursor as any;
      if(cursor!==undefined&&(!cursor||Object.keys(cursor).some(k=>!['generation','nextSequence','nextId'].includes(k))||!uuid(cursor.generation)||!uuid(cursor.nextId)||!Number.isSafeInteger(cursor.nextSequence)||cursor.nextSequence<1))throw Error('CHAT_SUBMISSION_CURSOR');
      const pending=t.pendingOriginalReservation as any;
      if(pending!==undefined&&(!pending||!uuid(pending.messageId)||!uuid(pending.submissionId)||!Array.isArray(pending.attachmentIds)||pending.attachmentIds.length>32||!pending.attachmentIds.every(uuid)||new Set(pending.attachmentIds).size!==pending.attachmentIds.length))throw Error('CHAT_RESERVATION');
      for (const raw of t.messages) {
        const m = object(raw);
        if (!["user", "assistant", "status"].includes(String(m.role)))
          throw Error("CHAT_ROLE");
        textArg(m.id, 200);
        textArg(m.text, 24000);
        textArg(m.at, 100);
        const s=m.originalSubmission as any,receipts=m.attachmentReceipts as any;
        // A missing/rewound fence must not downgrade a sequenced acceptance to
        // legacy admission, even when optional receipt fields are damaged.
        if(s&&(s.generation!==undefined||s.sequence!==undefined)&&(!cursor||s.generation===cursor.generation&&Number.isSafeInteger(s.sequence)&&s.sequence>=cursor.nextSequence))throw Error('CHAT_SUBMISSION_CURSOR');
        const submissionValid=s&&m.role==='user'&&uuid(s.id)&&s.owner===t.id&&s.projectId===projectId&&uuid(s.authorityEpoch)&&s.messageId===m.id&&hash(s.requestSha256)&&typeof s.acceptedAt==='string'&&Number.isFinite(Date.parse(s.acceptedAt))&&Array.isArray(s.attachmentIds)&&s.attachmentIds.length<=32&&s.attachmentIds.every(uuid)&&new Set(s.attachmentIds).size===s.attachmentIds.length&&(s.pendingRegistryCleanup===undefined||typeof s.pendingRegistryCleanup==='boolean');
        const fenceValid=s&&(s.generation===undefined&&s.sequence===undefined||uuid(s.generation)&&Number.isSafeInteger(s.sequence)&&s.sequence>=1);
        if(!submissionValid||!fenceValid){delete m.originalSubmission;delete m.attachmentReceipts;}
        else if(!Array.isArray(receipts)||receipts.length>32||new Set(receipts.map((r:any)=>r?.id)).size!==receipts.length||receipts.some((r:any)=>!uuid(r?.id)||!uuid(r.runId)||r.direction!=='inbound'||r.owner!==t.id||r.conversationId!==t.id||r.projectId!==projectId||r.submissionId!==s.id||r.messageId!==m.id||r.authorityEpoch!==s.authorityEpoch||!s.attachmentIds.includes(r.id)||!hash(r.sha256)||!Number.isSafeInteger(r.bytes)||r.bytes<0||r.bytes>8*1024*1024||typeof r.name!=='string'||!r.name||r.name.length>512||/[\x00-\x1f]/.test(r.name)||typeof r.originalName!=='string'||r.originalName.length>512||r.extraction!=='text-extracted')){
          // Keep the text, but never hydrate a partially valid success/receipt set.
          delete m.originalSubmission;delete m.attachmentReceipts;
        }
        // Optional local details must not make an otherwise valid older transcript unrenderable.
        const verification=m.verification as any;
        const resultValid=(r:any)=>r && ['PASS','NEEDS_REVISION'].includes(r.status) && Number.isFinite(r.durationMs) && Number.isInteger(r.checksPassed) && Array.isArray(r.issues) && r.issues.length<=12 && r.issues.every((i:any)=>typeof i?.code==='string'&&typeof i?.message==='string'&&(i.evidence===undefined||typeof i.evidence==='string'));
        if(verification && (!resultValid(verification.initial)||!resultValid(verification.final)||!verification.critic||!Array.isArray(verification.critic.issues)||verification.critic.issues.length>4||!Number.isFinite(verification.critic.durationMs)||verification.critic.issues.some((i:any)=>typeof i?.type!=='string'||typeof i?.message!=='string')))delete m.verification;
        if(m.toolEvents!==undefined && (!Array.isArray(m.toolEvents)||m.toolEvents.length>30||m.toolEvents.some((e:any)=>e?.type!=='tool'||typeof e.tool!=='string'||typeof e.detail!=='string'||!['running','complete','error'].includes(e.status))))delete m.toolEvents;
        if(m.actionResults!==undefined && (!Array.isArray(m.actionResults)||m.actionResults.length>3||m.actionResults.some((r:any)=>!r?.binding||typeof r.binding.toolInvocationId!=="string"||typeof r.binding.relativePath!=="string"||!['OK','FAILED','DENIED','CANCELLED'].includes(r.status)||!Array.isArray(r.filesChanged)||r.filesChanged.length>1||r.filesChanged.some((f:any)=>typeof f?.path!=="string"||typeof f.newHash!=="string"||!Number.isInteger(f.added)||!Number.isInteger(f.removed))||(r.diff!==undefined&&typeof r.diff!=="string"))))delete m.actionResults;
      }
      if (t.providerContextVersion !== 1) {
        for (const message of t.messages) object(message).localOnlyHistory = 'legacy';
        t.providerContextVersion = 1;
      }
      return t as unknown as LocalThread;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT")
        return { id: threadId ?? randomUUID(), projectId, messages: [], providerContextVersion: 1 };
      throw new Error(
        "Local chat storage is unreadable; it has been preserved.",
      );
    }
  }
  async save(thread: LocalThread, independent = false, check?:()=>void): Promise<void> {
    // Preserve the existing 200-message retention. Only new optional action diffs age out.
    const messages=structuredClone(thread.messages.slice(-200));
    for(const m of messages.slice(0,-12))if(m.actionResults)for(const r of m.actionResults)delete r.diff;
    const value={
      ...thread,
      providerContextVersion: 1,
      messages,
    },path=this.path(thread.projectId, independent ? thread.id : undefined);
    if(!check){await atomicJson(this.root,path,value);return;}
    // No async gap between the final authority check and the publish rename.
    // A flushed temp interrupted before this point is not an accepted transcript.
    check();const target=await owned(this.root,path);check();await mkdir(dirname(target),{recursive:true});check();
    const temp=await owned(this.root,path+'.tmp');check();const file=await open(temp,'w',0o600);
    try{check();await file.writeFile(JSON.stringify(value,null,2));check();await file.sync();}finally{await file.close();}
    check();renameSync(temp,target);
  }
}
