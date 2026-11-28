import type { ToolActivity, ProviderId } from "./providers.js";
import { redactSecrets } from "./safety.js";
export interface OwnedToolActivity extends ToolActivity {
  readonly providerId: ProviderId;
  readonly conversationId: string;
  readonly runId: string;
  readonly generation: number;
}
export function safeToolText(value: unknown, max = 20000): string | undefined {
  return typeof value === "string"
    ? redactSecrets(value)
        .replace(
          /(?:gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})/g,
          "[redacted]",
        )
        .replace(
          /((?:access[_-]?token|refresh[_-]?token|password|client[_-]?secret|api[_-]?key)["']?\s*[=:]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,
          "$1[redacted]",
        )
        .slice(0, max)
    : undefined;
}
export function sanitizeToolActivity(value: unknown): ToolActivity | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.invocationId !== "string" ||
    !v.invocationId ||
    v.invocationId.length > 256 ||
    !["terminal", "diff", "files", "generic"].includes(String(v.kind)) ||
    !["running", "completed", "failed", "stopped", "unknown"].includes(
      String(v.state),
    ) ||
    typeof v.title !== "string"
  )
    return null;
  return {
    invocationId: v.invocationId,
    kind: v.kind as ToolActivity["kind"],
    state: v.state as ToolActivity["state"],
    title: safeToolText(v.title, 256)!,
    command: safeToolText(v.command),
    cwd: safeToolText(v.cwd, 4096),
    output: safeToolText(v.output),
    appendOutput: v.appendOutput === true,
    exitCode:
      typeof v.exitCode === "number" && Number.isSafeInteger(v.exitCode)
        ? v.exitCode
        : v.exitCode === null ? null : undefined,
    stdout: safeToolText(v.stdout),
    stderr: safeToolText(v.stderr),
    durationMs: typeof v.durationMs === 'number' && Number.isFinite(v.durationMs) && v.durationMs >= 0 ? v.durationMs : undefined,
    outcome: ['succeeded','failed','timed-out','cancelled','denied','unavailable'].includes(String(v.outcome)) ? v.outcome as ToolActivity['outcome'] : undefined,
    truncated: v.truncated === true || [v.output,v.stdout,v.stderr,v.diff].some(s => typeof s === 'string' && s.length > 20000),
    incomplete: v.incomplete === true,
    provenance: v.provenance === 'host-event' ? 'host-event' : 'provider-result',
    filePurpose: v.filePurpose==='output'?'output':v.filePurpose==='reference'?'reference':undefined,
    // An invalid declared proof stays an empty requirement, never an absent
    // proof that could fall back to legacy path-only registration.
    fileDigests: v.fileDigests===undefined ? undefined : Array.isArray(v.fileDigests)&&v.fileDigests.length<=16&&v.fileDigests.every(d=>d&&typeof d.path==='string'&&d.path.length>0&&d.path.length<=512&&!/[\x00-\x1f]/.test(d.path)&&safeToolText(d.path,512)===d.path&&typeof d.sha256==='string'&&/^[a-f0-9]{64}$/.test(d.sha256)) ? v.fileDigests.map(d=>({path:d.path,sha256:d.sha256})) : [],
    diffState: ['proposed','applied','read-only'].includes(String(v.diffState)) ? v.diffState as ToolActivity['diffState'] : 'read-only',
    changedFiles: Array.isArray(v.changedFiles) ? v.changedFiles.filter(f => f && typeof f.path === 'string' && ['added','modified','deleted','renamed'].includes(f.kind)).slice(0,100).map(f => ({path:safeToolText(f.path,4096)!,kind:f.kind,from:safeToolText(f.from,4096),added:Number.isSafeInteger(f.added)&&f.added>=0?f.added:undefined,removed:Number.isSafeInteger(f.removed)&&f.removed>=0?f.removed:undefined})) : undefined,
    progress: v.progress && typeof v.progress === 'object' && Number.isSafeInteger((v.progress as any).completed) && Number.isSafeInteger((v.progress as any).total) && (v.progress as any).total > 0 && (v.progress as any).completed >= 0 && (v.progress as any).completed <= (v.progress as any).total && typeof (v.progress as any).scope === 'string' ? {completed:(v.progress as any).completed,total:(v.progress as any).total,scope:safeToolText((v.progress as any).scope,256)!} : undefined,
    plan: Array.isArray(v.plan) ? v.plan.filter(p => p && typeof p.text === 'string' && ['pending','running','completed'].includes(p.state)).slice(0,50).map(p => ({...(typeof p.id === 'string' && p.id.length > 0 && p.id.length <= 256 ? {id:safeToolText(p.id,256)!} : {}),text:safeToolText(p.text,1000)!,state:p.state})) : undefined,
    diff: safeToolText(v.diff),
    files: Array.isArray(v.files)
      ? v.files
          .filter((p): p is string => typeof p === "string")
          .slice(0, 100)
          .map((p) => safeToolText(p, 4096)!)
      : undefined,
    error: safeToolText(v.error, 2000),
    sources: Array.isArray(v.sources) ? v.sources.filter(s=>s&&typeof s.id==='string'&&typeof s.url==='string'&&s.url.length<=4096&&/^https?:\/\//i.test(s.url)).slice(0,30).map(s=>({id:safeToolText(s.id,256)!,url:s.url,title:safeToolText(s.title,256)})) : undefined,
  };
}
export function sanitizeOwnedTools(
  value: unknown,
): readonly OwnedToolActivity[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: OwnedToolActivity[] = [];
  for (const v of value.slice(-500)) {
    const activity = sanitizeToolActivity(v);
    if (
      activity &&
      ["muse", "codex", "copilot", "kimi", "grok"].includes(v.providerId) &&
      typeof v.conversationId === "string" &&
      v.conversationId.length <= 256 &&
      typeof v.runId === "string" &&
      v.runId.length <= 256 &&
      Number.isSafeInteger(v.generation) &&
      v.generation >= 0
    )
      out.push({
        ...activity,
        providerId: v.providerId,
        conversationId: v.conversationId,
        runId: v.runId,
        generation: v.generation,
      });
  }
  return out;
}
