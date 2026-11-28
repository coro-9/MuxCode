import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, fstatSync, linkSync, lstatSync, openSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { applyPatch, parsePatch, structuredPatch, formatPatch } from "diff";
import type { LocalActionApproval, LocalActionBinding, LocalActionRequest, LocalActionResult, LocalActionScope } from "../../muxboost/local-action-contracts.js";
import { inside, shaText } from "./owned-paths.js";
import { redactSecrets } from "./safety.js";
import { keys, object, textArg } from "./tools.js";

export const LOCAL_ACTION_LIMITS = { fileBytes: 32768, patchBytes: 65536, lines: 2000, files: 1, mutationsPerTurn: 3 } as const;
const blocked = /^(?:\..*|node_modules|models?|runtimes?|provider-engines|credentials?|secrets?|appdata|windows|program files(?: \(x86\))?)$/i;
const extensions = new Set(".ts .tsx .js .jsx .mjs .cjs .py .rs .go .java .cs .c .cpp .h .hpp .css .scss .html .md .txt .json .yaml .yml .toml .xml .csv".split(" "));
function content(value: unknown, max: number): string {
  if (typeof value !== "string" || Buffer.byteLength(value) > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\u2028\u2029]/.test(value) || value.split("\n").length > LOCAL_ACTION_LIMITS.lines || redactSecrets(value) !== value) throw Error("ACTION_TEXT_DENIED");
  return value;
}
export function validateLocalAction(value: unknown): LocalActionRequest {
  const v = object(value);
  if (v.action !== "WRITE_FILE" && v.action !== "APPLY_PATCH") throw Error("ACTION_NOT_SUPPORTED");
  keys(v, ["action", "relativePath", "expectedOldHash", "reason", v.action === "WRITE_FILE" ? "content" : "patch"]);
  textArg(v.relativePath, 240); textArg(v.reason, 500);
  content(v.reason, 1000);
  if (v.expectedOldHash !== undefined && (typeof v.expectedOldHash !== "string" || !/^[a-f0-9]{64}$/.test(v.expectedOldHash))) throw Error("ACTION_HASH_REQUIRED");
  if (v.action === "APPLY_PATCH" && v.expectedOldHash === undefined) throw Error("ACTION_HASH_REQUIRED");
  content(v.action === "WRITE_FILE" ? v.content : v.patch, v.action === "WRITE_FILE" ? LOCAL_ACTION_LIMITS.fileBytes : LOCAL_ACTION_LIMITS.patchBytes);
  return structuredClone(v) as LocalActionRequest;
}
/** All ancestors are checked, including the authorized root. No junctions, symlinks or hardlinks. */
function noLinks(path: string): void {
  for (let p = path; ; p = dirname(p)) {
    try { if (lstatSync(p).isSymbolicLink()) throw Error("ACTION_LINK_DENIED"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    if (dirname(p) === p) break;
  }
}
function targetPath(root: string, path: string, excludedRoots: string[]): string {
  const parts = path.replace(/\\/g, "/").split("/");
  if (isAbsolute(path) || parts.some(p => !/^[A-Za-z0-9_@()+ .-]+$/.test(p) || p === "." || p === ".." || /[. ]$/.test(p) || blocked.test(p) || /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(p)) || !extensions.has(extname(path).toLowerCase()) || /^(?:auth|secrets|credentials|client_secrets)(?:\.|$)/i.test(parts.at(-1)!)) throw Error("ACTION_PATH_DENIED");
  if (root.replace(/\\/g, "/").split("/").some(p => /^(?:\.git|\.codex|\.ssh|\.aws|\.azure|node_modules|models?|runtimes?|provider-engines|credentials?|secrets?|appdata|windows|program files(?: \(x86\))?)$/i.test(p))) throw Error("ACTION_PROTECTED_ROOT");
  const target = resolve(root, ...parts);
  if (!inside(root, target) || excludedRoots.some(p => inside(p, target))) throw Error("ACTION_PATH_DENIED");
  noLinks(target);
  if (realpathSync(root).toLowerCase() !== resolve(root).toLowerCase() || !inside(root, realpathSync(dirname(target)))) throw Error("ACTION_LINK_DENIED");
  return target;
}
function snapshot(path: string): { text: string; hash: string | null } {
  if (!existsSync(path)) return { text: "", hash: null };
  const fd = openSync(path, "r");
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > LOCAL_ACTION_LIMITS.fileBytes) throw Error("ACTION_FILE_DENIED");
    const bytes = Buffer.alloc(LOCAL_ACTION_LIMITS.fileBytes + 1);
    let size = 0, n: number;
    while ((n = readSync(fd, bytes, size, bytes.length - size, null)) > 0) size += n;
    const text = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(bytes.subarray(0, size));
    content(text, LOCAL_ACTION_LIMITS.fileBytes);
    return { text, hash: shaText(text) };
  } finally { closeSync(fd); }
}
function patchText(old: string, request: Extract<LocalActionRequest,{action:"APPLY_PATCH"}>): string {
  // Mandatory hashes plus exact hunk positions disable fuzzy/offset patching.
  const patches = parsePatch(request.patch);
  const p = patches[0];
  const name = request.relativePath.replace(/\\/g, "/");
  if (patches.length !== 1 || !p || p.oldFileName !== "a/" + name || p.newFileName !== "b/" + name || !p.hunks.length || p.hunks.length > 40 || /GIT binary patch|^Binary files|^rename |^new file mode|^deleted file mode/m.test(request.patch)) throw Error("ACTION_PATCH_DENIED");
  const lines = old.split("\n"); let end = 0, delta = 0;
  for (const h of p.hunks) {
    const start = h.oldStart - (h.oldLines ? 1 : 0);
    const newStart = h.newStart - (h.newLines ? 1 : 0);
    if (start < end || start < 0 || start > lines.length || newStart !== start + delta) throw Error("ACTION_PATCH_POSITION");
    let i = start;
    for (const line of h.lines) if (line[0] === " " || line[0] === "-") {
      if (lines[i++] !== line.slice(1)) throw Error("ACTION_PATCH_CONTEXT");
    }
    if (i - start !== h.oldLines) throw Error("ACTION_PATCH_CONTEXT");
    end = i; delta += h.newLines - h.oldLines;
  }
  const result = applyPatch(old, p, { fuzzFactor: 0, autoConvertLineEndings: false });
  if (result === false) throw Error("ACTION_PATCH_CONTEXT");
  return content(result, LOCAL_ACTION_LIMITS.fileBytes);
}
type Pending = { card: LocalActionApproval; settle: (choice: "approve" | "deny" | "cancel") => void; current: () => boolean };

/**
 * Session/conversation-scoped MU-1 approval policy (Host-enforced,
 * unified beta.12 menu).
 * - 'ask' (default): APPLY_PATCH/WRITE_FILE raise the canonical Approval Card.
 * - 'auto' (Approve for me): MuxCode auto-approves eligible edits after
 *   FULL Host validation (same path/scope/hash/credential checks); new-file
 *   creation still raises the card. No card for eligible auto-approvals;
 *   the Tool Timeline records 'Approved by MuxCode'.
 * - 'full' (Full Access): no ordinary approval prompts for the supported
 *   actions after FULL Host validation; still no credential-store access,
 *   no path escape, no cross-account scope, no admin privilege.
 * - 'readonly' (legacy-retained): mutation requests are denied without a
 *   card; the tool loop omits mutation tools entirely.
 * No policy bypasses mandatory Host mutation safety.
 */
export type LocalApprovalPolicy = "ask" | "auto" | "full" | "readonly";
export function isLocalApprovalPolicy(v: unknown): v is LocalApprovalPolicy {
  return v === "ask" || v === "auto" || v === "full" || v === "readonly";
}

/** The only project mutation executor for standalone High. No provider imports, shell or executable input. */
export class MuxBoostLocalActionAuthority {
  private pending = new Map<string, Pending>();
  private policies = new Map<string, LocalApprovalPolicy>();
  constructor(readonly resolveProject: (id: string) => Promise<string>, readonly excludedRoots: string[], readonly changed: () => void = () => {}) {}
  approvals(): LocalActionApproval[] { return [...this.pending.values()].map(p => structuredClone(p.card)); }
  /** Session-scoped policy; unknown conversations default to 'ask'. */
  policyOf(conversationId: string): LocalApprovalPolicy {
    return this.policies.get(conversationId) ?? "ask";
  }
  setPolicy(conversationId: string, policy: LocalApprovalPolicy): void {
    if (policy === "ask") this.policies.delete(conversationId);
    else this.policies.set(conversationId, policy);
    if (policy === "readonly") {
      for (const pending of [...this.pending.values()]) {
        if (pending.card.binding.localConversationId === conversationId) pending.settle("cancel");
      }
    }
    this.changed();
  }
  policiesSnapshot(): Record<string, LocalApprovalPolicy> {
    return Object.fromEntries(this.policies);
  }
  decide(value: unknown, choice: unknown): void {
    const b = object(value);
    const pending = this.pending.get(String(b.approvalId));
    if (!pending || !pending.current() || (choice !== "approve" && choice !== "deny") || Object.keys(b).length !== Object.keys(pending.card.binding).length || Object.entries(pending.card.binding).some(([k,v]) => b[k] !== v)) throw Error("ACTION_APPROVAL_STALE_OR_INVALID");
    this.pending.delete(pending.card.binding.approvalId);
    pending.settle(choice); this.changed();
  }
  async request(value: unknown, scope: LocalActionScope, signal: AbortSignal, current: () => boolean): Promise<LocalActionResult> {
    const raw = object(value);
    const binding: LocalActionBinding = { ...scope, toolInvocationId: randomUUID(), approvalId: randomUUID(), action: raw.action as LocalActionBinding["action"], relativePath: typeof raw.relativePath === "string" ? raw.relativePath.slice(0,240) : "", requestHash: shaText(JSON.stringify(raw)) };
    const result: LocalActionResult = { binding, status: "FAILED", filesChanged: [] };
    const live = () => !signal.aborted && current();
    // Read-only policy blocks mutations before validation or cards.
    if (this.policyOf(scope.localConversationId) === "readonly") {
      result.status = "DENIED";
      result.error = "READONLY_POLICY";
      return result;
    }
    // Narrowed authority root for MuxBot subdir bindings: the canonical
    // scopeRoot must be a real directory inside the resolved project.
    const projectRoot = resolve(await this.resolveProject(scope.projectId));
    const narrowedRoot = (): string => {
      if (typeof scope.scopeRoot !== "string" || scope.scopeRoot === "") return projectRoot;
      const real = realpathSync(scope.scopeRoot);
      if (!inside(projectRoot, real)) throw Error("ACTION_PATH_DENIED");
      if (!statSync(real).isDirectory()) throw Error("ACTION_PATH_DENIED");
      return real;
    };
    try {
      if (!live()) throw Error("ACTION_CANCELLED");
      const request = validateLocalAction(value);
      const root = narrowedRoot();
      if (!live()) throw Error("ACTION_CANCELLED");
      const target = targetPath(root, request.relativePath, this.excludedRoots);
      const old = snapshot(target);
      if ((request.expectedOldHash !== undefined && request.expectedOldHash !== old.hash) || (request.action === "APPLY_PATCH" && old.hash === null)) throw Error("ACTION_STALE_BASE");
      const next = request.action === "WRITE_FILE" ? request.content : patchText(old.text, request);
      if (old.hash !== null && old.text === next) throw Error("ACTION_NO_CHANGE");
      const diff = structuredPatch("a/" + request.relativePath, "b/" + request.relativePath, old.text, next, undefined, undefined, { context: 3, timeout: 100, maxEditLength: 4000 });
      if (!diff) throw Error("ACTION_DIFF_LIMIT");
      const added = diff.hunks.reduce((n,h) => n + h.lines.filter(l => l[0] === "+").length, 0);
      const removed = diff.hunks.reduce((n,h) => n + h.lines.filter(l => l[0] === "-").length, 0);
      const card: LocalActionApproval = { binding, reason: request.reason, diff: formatPatch(diff), oldHash: old.hash, newHash: shaText(next), added, removed, createsFile: old.hash === null };
      // Unified modes: Approve-for-me auto-approves eligible edits (new
      // files still card); Full Access auto-approves all supported actions.
      // Auto-approval happens ONLY after the full validation above and the
      // commit below re-runs every scope/path/hash check identically.
      const autoPolicy = this.policyOf(scope.localConversationId);
      let approvedBy: "user" | "muxcode" = "user";
      let choice: "approve" | "deny" | "cancel";
      if ((autoPolicy === "auto" && !card.createsFile) || autoPolicy === "full") {
        if (!live()) { result.status = "CANCELLED"; return result; }
        choice = "approve";
        approvedBy = "muxcode";
      } else {
        choice = await new Promise<"approve" | "deny" | "cancel">((settle) => {
          const finish: Pending["settle"] = c => { clearTimeout(timer); signal.removeEventListener("abort", cancel); this.pending.delete(binding.approvalId); settle(c); };
          const cancel = () => { finish("cancel"); this.changed(); };
          const timer = setTimeout(cancel, 600000);
          this.pending.set(binding.approvalId, { card, current: live, settle: finish });
          signal.addEventListener("abort", cancel, { once: true });
          if (!live()) cancel();
          this.changed();
        });
      }
      if (choice === "cancel" || !live()) { result.status = "CANCELLED"; return result; }
      if (choice === "deny") { result.status = "DENIED"; return result; }
      if (this.policyOf(scope.localConversationId) === "readonly") { result.status = "DENIED"; result.error = "READONLY_POLICY"; return result; }
      if (resolve(await this.resolveProject(scope.projectId)) !== projectRoot || narrowedRoot() !== root || !live()) throw Error("ACTION_SCOPE_CHANGED");
      if (this.policyOf(scope.localConversationId) === "readonly") { result.status = "DENIED"; result.error = "READONLY_POLICY"; return result; }
      // Bounded synchronous commit: no async gap between final scope/path/hash checks and replacement.
      targetPath(root, request.relativePath, this.excludedRoots);
      if (snapshot(target).hash !== old.hash) throw Error("ACTION_STALE_BASE");
      const temp = join(dirname(target), ".muxboost-" + randomUUID() + ".tmp");
      let fd: number | undefined;
      try {
        fd = openSync(temp, "wx", 0o600); writeFileSync(fd, next, "utf8"); fsyncSync(fd); closeSync(fd); fd = undefined;
        targetPath(root, request.relativePath, this.excludedRoots);
        if (!live() || snapshot(target).hash !== old.hash) throw Error("ACTION_STALE_BASE");
        if (old.hash === null) { linkSync(temp, target); unlinkSync(temp); }
        else renameSync(temp, target);
        result.filesChanged = [{ path: request.relativePath.replace(/\\/g,"/"), oldHash: old.hash, newHash: card.newHash, added, removed }];
        result.diff = card.diff;
        if (snapshot(target).hash !== card.newHash) throw Error("ACTION_POST_WRITE_CHANGED");
        result.status = "OK";
        result.approvedBy = approvedBy;
      } finally { if (fd !== undefined) closeSync(fd); if (existsSync(temp)) unlinkSync(temp); }
    } catch (e) {
      result.status = live() ? "FAILED" : "CANCELLED";
      const message = (e as Error).message;
      result.error = /^ACTION_[A-Z_]+$/.test(message) ? message : "ACTION_VALIDATION_OR_IO_FAILED";
    }
    return result;
  }
}
