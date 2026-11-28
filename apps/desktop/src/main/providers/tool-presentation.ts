import {
  sanitizeToolActivity,
  type ToolActivity,
} from "@muse-code-desktop/shared-contracts";
import { createTwoFilesPatch } from 'diff';
import { ecoFileReceipt } from './eco-file-receipt.js';
import { museWriteReceipt } from './muse-write-receipt.js';
type Data = Record<string, any>;
type PlanStep = NonNullable<ToolActivity['plan']>[number];
type NativePlanStep = { readonly nativeId?: string; readonly text: string; readonly state: PlanStep['state'] };
type PlanIdentityState = { readonly steps: readonly (NativePlanStep & { readonly id: string })[]; nextId: number };
function planStepsForUpdate(raw: unknown, previous: PlanIdentityState | undefined): PlanIdentityState | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) return null;
  const steps: NativePlanStep[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const row = item as Data;
    if (typeof row.step !== 'string' || !row.step.trim() || row.step.length > 1000) return null;
    const state = row.status === 'inProgress' ? 'running' : row.status === 'pending' || row.status === 'completed' ? row.status : null;
    if (!state) return null;
    const nativeId = typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 200 ? row.id : undefined;
    steps.push({ ...(nativeId ? { nativeId } : {}), text: row.step.trim(), state });
  }

  const prior = previous?.steps ?? [];
  const ids: (string | undefined)[] = Array(steps.length).fill(undefined);
  const used = new Set<string>();
  let nextId = previous?.nextId ?? 1;
  // Use provider IDs when a future protocol version publishes them.
  for (let i = 0; i < steps.length; i++) {
    const nativeId = steps[i]!.nativeId;
    if (!nativeId || steps.filter((step) => step.nativeId === nativeId).length !== 1) continue;
    ids[i] = `native:${nativeId}`;
    used.add(ids[i]!);
  }
  for (let i = 0; i < steps.length; i++) {
    if (ids[i]) continue;
    const nativeId = steps[i]!.nativeId;
    const old = nativeId ? prior.filter((step) => step.nativeId === nativeId && !used.has(step.id)) : [];
    if (old.length === 1) { ids[i] = old[0]!.id; used.add(old[0]!.id); }
  }
  const content = (step: NativePlanStep) => step.text.replace(/\s+/g, ' ').trim();
  const matchUnique = (key: (step: NativePlanStep) => string) => {
    const oldGroups = new Map<string, typeof prior[number][]>();
    for (const step of prior) if (!used.has(step.id)) oldGroups.set(key(step), [...(oldGroups.get(key(step)) ?? []), step]);
    const newGroups = new Map<string, number[]>();
    for (let i = 0; i < steps.length; i++) if (!ids[i]) newGroups.set(key(steps[i]!), [...(newGroups.get(key(steps[i]!)) ?? []), i]);
    for (const [value, old] of oldGroups) {
      const fresh = newGroups.get(value);
      if (old.length !== 1 || fresh?.length !== 1) continue;
      const index = fresh[0]!;
      ids[index] = old[0]!.id;
      used.add(old[0]!.id);
    }
  };
  // A unique content match survives status changes and reorder. Duplicate
  // text is matched only when both content and status are unique.
  matchUnique(content);
  matchUnique((step) => `${content(step)}\u0000${step.state}`);
  const identified = steps.map((step, index) => {
    const id = ids[index] ?? `host:${nextId++}`;
    return { ...step, id };
  });
  return { steps: identified, nextId };
}
function stateOf(status: unknown): ToolActivity["state"] {
  if (status === "inProgress") return "running";
  if (status === "completed") return "completed";
  if (
    status === "failed" ||
    status === "timedOut" ||
    status === "rejected" ||
    status === "declined"
  )
    return "failed";
  if (status === "cancelled" || status === "interrupted") return "stopped";
  return "unknown";
}
/** Passive bounded snapshots. No RPC, filesystem, execution, or reasoning fields. */
export class ToolPresentation {
  private snapshots = new Map<string, ToolActivity>();
  private revisions = new Map<string, number>();
  private acpChanges = new Map<string, NonNullable<ToolActivity['changedFiles']>>();
  private readonly planIdentities = new Map<string, PlanIdentityState>();
  private publish(raw: ToolActivity): ToolActivity | null {
    if (this.snapshots.size >= 500 && !this.snapshots.has(raw.invocationId))
      return null;
    const previous = this.snapshots.get(raw.invocationId);
    if (previous?.state === 'stopped') return null;
    if (previous && previous.state !== "running" && raw.state === "running" && !raw.invocationId.startsWith('plan:'))
      return null;
    const defined = Object.fromEntries(
      Object.entries(raw).filter(([, value]) => value !== undefined),
    );
    const next = {
      ...raw,
      ...previous,
      ...defined,
      output: raw.appendOutput
        ? ((previous?.output ?? "") + (raw.output ?? "")).slice(-200000)
        : (raw.output ?? previous?.output),
    };
    this.snapshots.set(raw.invocationId, next);
    // Do not expose an incomplete streaming line that may contain a split secret.
    const output =
      next.state === "running" && next.output !== undefined
        ? next.output.slice(0, next.output.lastIndexOf("\n") + 1)
        : next.output;
    const wholeLines = (text: string | undefined): string | undefined => next.state === 'running' && text !== undefined ? text.slice(0, text.lastIndexOf('\n') + 1) : text;
    return sanitizeToolActivity({ ...next, output, stdout: wholeLines(next.stdout), stderr: wholeLines(next.stderr), appendOutput: false });
  }
  acp(update: Data): ToolActivity | null {
    if (typeof update.toolCallId !== 'string') return null;
    const id = update.toolCallId, old = this.snapshots.get(id);
    if (!old && this.snapshots.size >= 500) return null;
    const content: Data[] = Array.isArray(update.content) ? update.content.filter((c: unknown) => c && typeof c === 'object') : [];
    const diffs = content.filter(c => c.type === 'diff' && typeof c.path === 'string' && (c.oldText === null || typeof c.oldText === 'string') && typeof c.newText === 'string');
    const terminal = content.find(c => c.type === 'terminal');
    const texts = content.map(c => c.type === 'content' || c.content ? c.content : c).filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => c.text);
    const state: ToolActivity['state'] = update.status === 'completed' ? 'completed' : update.status === 'failed' ? 'failed' : update.status === 'cancelled' ? 'stopped' : update.status === 'pending' || update.status === 'in_progress' ? 'running' : old?.state ?? 'running';
    const kind: ToolActivity['kind'] = update.kind === 'execute' || terminal ? 'terminal' : update.kind === 'edit' || diffs.length ? 'diff' : update.kind === 'delete' || update.kind === 'move' ? 'files' : old?.kind ?? 'generic';
    const patch = diffs.length ? diffs.map(d => createTwoFilesPatch(d.path, d.path, (d.oldText ?? '').slice(0, 200000), d.newText.slice(0, 200000))).join('\n') : undefined;
    const applied = state === 'completed' && (patch !== undefined || !!old?.diff);
    const changes = diffs.length ? diffs.map(d => ({ path: d.path as string, kind: d.oldText === null ? 'added' as const : 'modified' as const })) : this.acpChanges.get(id);
    if (changes) this.acpChanges.set(id, changes);
    return this.publish({
      ...(old ?? { invocationId: id, kind, title: 'Tool', state }),
      invocationId: id, kind, state,
      title: typeof update.title === 'string' ? update.title : old?.title ?? (typeof update.kind === 'string' ? update.kind : 'Tool'),
      command: typeof terminal?.command === 'string' ? terminal.command : kind === 'terminal' && typeof update.title === 'string' ? update.title : old?.command,
      cwd: typeof terminal?.cwd === 'string' ? terminal.cwd : typeof update.locations?.[0]?.path === 'string' ? update.locations[0].path : old?.cwd,
      output: texts.length ? texts.join('\n') : typeof terminal?.output === 'string' ? terminal.output : typeof terminal?.text === 'string' ? terminal.text : old?.output,
      stdout: typeof terminal?.stdout === 'string' ? terminal.stdout : old?.stdout,
      stderr: typeof terminal?.stderr === 'string' ? terminal.stderr : old?.stderr,
      exitCode: typeof terminal?.exitCode === 'number' ? terminal.exitCode : typeof terminal?.exitStatus?.exitCode === 'number' ? terminal.exitStatus.exitCode : old?.exitCode,
      diff: patch ?? old?.diff,
      diffState: applied ? 'applied' : patch ? 'proposed' : old?.diffState,
      changedFiles: applied ? changes : undefined,
      files: applied ? changes?.map(c => c.path) : old?.files,
      error: state === 'failed' && typeof update.rawOutput === 'string' ? update.rawOutput : old?.error,
      provenance: 'host-event', incomplete: state === 'running',
      truncated: diffs.some(d => (d.oldText?.length ?? 0) > 200000 || d.newText.length > 200000),
    });
  }
  codex(method: string, params: Data): ToolActivity | null {
    if (method === 'turn/plan/updated' && typeof params.turnId === 'string') {
      const plan = planStepsForUpdate(params.plan, this.planIdentities.get(params.turnId));
      if (!plan) return null;
      this.planIdentities.set(params.turnId, plan);
      return this.publish({invocationId:`plan:${params.turnId}`,kind:'generic',title:'Plan',state:plan.steps.every((step)=>step.state==='completed')?'completed':'running',plan:plan.steps});
    }
    if (
      method === "item/commandExecution/outputDelta" &&
      typeof params.itemId === "string" &&
      typeof params.delta === "string"
    ) {
      const old = this.snapshots.get(params.itemId);
      if (!old || old.state !== "running") return null;
      return this.publish({ ...old, output: params.delta, appendOutput: true });
    }
    if (!["item/started", "item/completed"].includes(method)) return null;
    const item = params.item;
    if (!item || typeof item.id !== "string") return null;
    const state = method === "item/started" ? "running" : stateOf(item.status);
    if (item.type === "commandExecution")
      return this.publish({
        invocationId: item.id,
        kind: "terminal",
        title: "Terminal",
        state,
        command: item.command,
        cwd: item.cwd,
        output: item.aggregatedOutput,
        exitCode: item.exitCode,
        durationMs: item.durationMs,
        outcome: item.status === 'timedOut' ? 'timed-out' : ['rejected','declined'].includes(item.status) ? 'denied' : ['cancelled','interrupted'].includes(item.status) ? 'cancelled' : typeof item.exitCode === 'number' ? item.exitCode === 0 ? 'succeeded' : 'failed' : undefined,
      });
    if (item.type === "fileChange") {
      const changes = Array.isArray(item.changes)
        ? item.changes.filter((c: Data) => c && typeof c.path === "string")
        : [];
      return this.publish({
        invocationId: item.id,
        kind: "diff",
        title: state === "completed" ? "File changes" : "File change",
        state,
        diff: changes
          .map((c: Data) =>
            typeof c.diff === "string" ? c.path + "\n" + c.diff : "",
          )
          .filter(Boolean)
          .join("\n"),
        files:
          state === "completed" ? changes.map((c: Data) => c.path) : undefined,
        diffState: state === 'completed' ? 'applied' : 'proposed',
        changedFiles: state === 'completed' ? changes.map((c:Data) => ({path:c.path,kind:c.kind?.type==='add'?'added':c.kind?.type==='delete'?'deleted':c.kind?.move_path?'renamed':'modified',from:c.kind?.move_path})) : undefined,
      });
    }
    if (
      [
        "mcpToolCall",
        "dynamicToolCall",
        "webSearch",
        "imageGeneration",
        "collabAgentToolCall",
      ].includes(item.type)
    )
      return this.publish({
        invocationId: item.id,
        kind: "generic",
        title: typeof item.tool === "string" ? item.tool : item.type,
        state,
        error: state === "failed" ? "The tool failed." : undefined,
        sources: item.type === 'mcpToolCall' && Array.isArray(item.result?.content) ? item.result.content.filter((c:Data)=>c.type==='resource_link'&&typeof c.uri==='string').map((c:Data,i:number)=>({id:`${item.id}:${i}`,url:c.uri,title:c.name})) : undefined,
      });
    return null;
  }
  copilot(type: string, data: Data): ToolActivity | null {
    if (typeof data.toolCallId !== "string") return null;
    const id = data.toolCallId,
      old = this.snapshots.get(id);
    if (type === "tool.execution_start") {
      const shell =
        !!data.shellToolInfo && typeof data.shellToolInfo === "object";
      return this.publish({
        invocationId: id,
        kind: shell ? "terminal" : "generic",
        title: typeof data.toolName === "string" ? data.toolName : "Tool",
        state: "running",
        command: shell
          ? (data.shellToolInfo.displayCommand ?? data.arguments?.command)
          : undefined,
      });
    }
    if (type === "tool.execution_partial_result" && old?.state === "running")
      return this.publish({
        ...old,
        output: data.partialOutput,
        appendOutput: true,
      });
    if (type !== "tool.execution_complete") return null;
    const result = data.result ?? {},
      contents = Array.isArray(result.contents) ? result.contents : [];
    const shell = contents.find(
      (c: Data) => c && ["shell_exit", "terminal"].includes(c.type),
    );
    const output =
      result.detailedContent ??
      result.content ??
      shell?.outputPreview ??
      shell?.text;
    return this.publish({
      ...(old ?? { invocationId: id, kind: "generic", title: "Tool" }),
      kind: shell ? "terminal" : (old?.kind ?? "generic"),
      state:
        data.success === true
          ? "completed"
          : data.success === false
            ? "failed"
            : "unknown",
      output: typeof output === "string" ? output : undefined,
      exitCode: shell?.exitCode,
      cwd: shell?.cwd,
      error:
        data.success === false
          ? typeof data.error?.message === "string"
            ? data.error.message
            : "The tool failed."
          : undefined,
    });
  }
  muse(item: Data): ToolActivity | null {
    if (item.kind !== "toolCall" || typeof item.itemId !== "string")
      return null;
    const id = item.callId ?? item.itemId;
    if (typeof item.revision === "number") {
      if (item.revision <= (this.revisions.get(id) ?? -1)) return null;
      this.revisions.set(id, item.revision);
    }
    const state = stateOf(item.status);
    // Only a structured result on a real completed tool item can nominate outputs.
    // MAIN independently checks authorized root, before/after change, bytes and run.
    const ecoFile = state === 'completed' && item.truncated !== true ? ecoFileReceipt(item.tool,item.visibleOutput) : null;
    const nativeWrite = museWriteReceipt(item), candidate=nativeWrite??ecoFile;
    let outputFiles:readonly string[]|undefined = candidate ? [candidate.path] : undefined;
    if(!outputFiles&&['completed','failed','stopped'].includes(state)&&typeof item.visibleOutput==='string'&&item.visibleOutput.length<=64000)try{const result=JSON.parse(item.visibleOutput),manifest=result?.muxcodeFiles;if(manifest?.version===1&&Array.isArray(manifest.paths)&&manifest.paths.length<=16&&manifest.paths.every((p:unknown)=>typeof p==='string'&&p.length>0&&p.length<=512))outputFiles=[...new Set(manifest.paths as string[])];}catch{/* Ordinary tool text stays ordinary text. */}
    let sources: ToolActivity["sources"] | undefined;
    if (state === "completed" && typeof item.visibleOutput === "string" && item.visibleOutput.trim().startsWith("{")) {
      try {
        const parsed = JSON.parse(item.visibleOutput) as { results?: unknown } | null;
        if (Array.isArray(parsed?.results)) {
          const out: { id: string; url: string; title?: string }[] = [];
          const seen = new Set<string>();
          for (const [i, r] of parsed.results.entries()) {
            const url = typeof (r as { url?: unknown } | null)?.url === "string" ? (r as { url: string }).url : null;
            if (!url || seen.has(url) || !/^https?:\/\//i.test(url)) continue;
            try { if (!new URL(url).hostname) continue; } catch { continue; }
            seen.add(url);
            const title = typeof (r as { title?: unknown }).title === "string" && (r as { title: string }).title.trim() ? (r as { title: string }).title.trim() : undefined;
            out.push({ id: `${id}:${i}`, url, ...(title ? { title } : {}) });
          }
          if (out.length > 0) sources = out;
        }
      } catch {
        // Non-JSON tool output: no structured sources.
      }
    }
    return this.publish({
      invocationId: id,
      kind: "generic",
      title: typeof item.tool === "string" ? item.tool : "Tool",
      state,
      output: item.visibleOutput,
      files: outputFiles,
      filePurpose: outputFiles?'output':undefined,
      fileDigests: candidate ? [candidate] : undefined,
      ...(sources ? { sources } : {}),
      truncated: item.truncated === true,
      error: item.failureReason,
    });
  }
}
