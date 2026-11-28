// Read-only git history inspection for MU-1 Host tools (beta.12).
// Dependency-free: only node builtins (fs, zlib, path, crypto). No shell,
// no git binary, no network, no third-party git library. Reads a project's
// own .git directory through node fs; never writes.
//
// License note: beta.11 used isomorphic-git 1.42.2 (MIT), whose shipped
// bundle embeds an LGPL-3.0-or-later-marked path utility copied from
// @zenfs/core — inconsistent with our permissive-only notices. That
// dependency is removed in beta.12; this reader replaces the git_log /
// git_file_at surface it provided.
//
// Scope: loose objects plus packed-refs. Repositories whose HEAD chain
// lives only inside packfiles report GIT_NOT_AVAILABLE (honest
// unavailability, never a fabricated history).

import fs from "node:fs";
import { inflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import { isAbsolute, resolve, join } from "node:path";
import { inside } from "./owned-paths.js";
import { redactSecrets } from "./safety.js";

export interface GitLogEntry {
  readonly oid: string;
  readonly message: string;
  readonly author: string;
  readonly date: string;
}

const BLOCKED = new Set(["..", ".", ".git", ".codex", ".ssh", ".aws", ".azure"]);

export function validateGitPath(path: unknown): string {
  if (typeof path !== "string" || !path || path.length > 512 || isAbsolute(path) || /[\x00-\x1f:]/.test(path))
    throw new Error("GIT_PATH_DENIED");
  const parts = path.replace(/\\/g, "/").split("/");
  if (parts.some((p) => !p || BLOCKED.has(p.toLowerCase())))
    throw new Error("GIT_PATH_DENIED");
  if (/(^|\/)(\.env(?:\..*)?|\.(?:npmrc|pypirc|netrc)|credentials(?:\..*)?|(?:auth|secrets|client_secrets)\.json|id_rsa|id_ed25519|[^/]+\.(?:pem|key|p12|pfx))$/i.test(parts.join('/')))
    throw new Error("GIT_SECRET_PATH_DENIED");
  return path.replace(/\\/g, "/");
}

/** Never let a repository redirect object/ref reads through a junction,
 * gitdir file, alternates path or object symlink outside its own .git. */
async function scopedGitFs(root: string, externalSignal?: AbortSignal) {
  const gitdir = join(await fs.promises.realpath(root), '.git');
  const info = await fs.promises.lstat(gitdir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('GIT_PATH_DENIED');
  const signal = AbortSignal.any([AbortSignal.timeout(10000), ...(externalSignal ? [externalSignal] : [])]);
  let readBytes = 0;
  const check = async (path: string) => {
    signal.throwIfAborted();
    if (typeof path !== 'string' || !inside(gitdir, resolve(path))) throw Error('GIT_PATH_DENIED');
    const actual = await fs.promises.realpath(path);
    if (!inside(gitdir, actual)) throw Error('GIT_PATH_DENIED');
    const stat = await fs.promises.stat(actual);
    if (stat.isFile() && (stat.nlink > 1 || stat.size > 100_000_000)) throw Error('GIT_FILE_LIMIT');
    signal.throwIfAborted();
    return actual;
  };
  const denied = async () => { throw Error('GIT_WRITE_DENIED'); };
  return { promises: {
    readFile: async (path: string, options?: any) => {
      const actual = await check(path);
      readBytes += (await fs.promises.stat(actual)).size;
      if (readBytes > 128_000_000) throw Error('GIT_READ_LIMIT');
      return fs.promises.readFile(actual, { ...(typeof options === 'string' ? {encoding:options} : options), signal });
    },
    stat: async (path: string) => fs.promises.stat(await check(path)),
    lstat: async (path: string) => fs.promises.lstat(await check(path)),
    readdir: async (path: string) => {
      const entries = await fs.promises.readdir(await check(path));
      if (entries.length > 10000) throw Error('GIT_READ_LIMIT');
      return entries;
    },
    readlink: async (path: string) => { await check(path); throw Error('GIT_PATH_DENIED'); },
    writeFile:denied, mkdir:denied, rmdir:denied, unlink:denied, symlink:denied,
  }};
}

function gitError(e: unknown): Error {
  if (e instanceof Error && /^GIT_[A-Z_]+$/.test(e.message)) return e;
  if ((e as Error)?.name === 'AbortError' || (e as Error)?.name === 'TimeoutError') return new Error('GIT_READ_CANCELLED_OR_TIMEOUT');
  const code = (e as { code?: string })?.code;
  // Missing repo / missing ref / missing object are all "not available";
  // anything else is a bounded read failure. Host paths never leak.
  if (code === "ENOENT" || code === "NotFoundError" || code === "BranchNotFoundError" || code === "CommitNotFoundError" || code === "ObjectTypeError")
    return new Error("GIT_NOT_AVAILABLE");
  return new Error("GIT_READ_FAILED");
}

type ScopedFs = Awaited<ReturnType<typeof scopedGitFs>>;

async function readBytes(scoped: ScopedFs, externalSignal: AbortSignal | undefined, path: string, cap: number): Promise<Buffer> {
  (externalSignal)?.throwIfAborted();
  const raw = await scoped.promises.readFile(path);
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as unknown as Uint8Array);
  if (bytes.length > cap) throw Error("GIT_FILE_LIMIT");
  return bytes;
}

function parseObject(bytes: Buffer): { type: string; body: Buffer } {
  const nul = bytes.indexOf(0);
  if (nul < 0 || nul > 64) throw Error("GIT_READ_FAILED");
  const header = bytes.subarray(0, nul).toString("ascii");
  const m = /^(blob|tree|commit|tag) (\d+)$/.exec(header);
  if (!m) throw Error("GIT_READ_FAILED");
  const body = bytes.subarray(nul + 1);
  if (body.length !== Number(m[2])) throw Error("GIT_READ_FAILED");
  return { type: m[1], body };
}

/** Loose object only; packed objects report honest unavailability. */
async function readLooseObject(
  scoped: ScopedFs,
  signal: AbortSignal | undefined,
  gitdir: string,
  oid: string,
): Promise<{ type: string; body: Buffer }> {
  if (!/^[0-9a-f]{40}$/.test(oid)) throw Error("GIT_READ_FAILED");
  const path = join(gitdir, "objects", oid.slice(0, 2), oid.slice(2));
  let compressed: Buffer;
  try {
    compressed = await readBytes(scoped, signal, path, 32_000_000);
  } catch (e) {
    // Cancellation/timeout keeps its meaning; it must never degrade into
    // "unavailable" (the top-level gitError maps it back explicitly).
    if (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError")) throw e;
    if (e instanceof Error && /^GIT_[A-Z_]+$/.test(e.message)) throw e;
    // Missing loose object (packed history, shallow graft, corrupt store):
    // unavailable, never fabricated.
    throw Error("GIT_NOT_AVAILABLE");
  }
  let raw: Buffer;
  try {
    raw = inflateSync(compressed);
  } catch {
    throw Error("GIT_READ_FAILED");
  }
  if (raw.length > 32_000_000) throw Error("GIT_FILE_LIMIT");
  return parseObject(raw);
}

function splitCommit(body: Buffer): { parents: string[]; tree: string; authorName: string; authorEmail: string; timestamp: number; message: string } {
  const text = body.toString("utf8");
  const split = text.indexOf("\n\n");
  if (split < 0) throw Error("GIT_READ_FAILED");
  const parents: string[] = [];
  let tree = "", authorName = "", authorEmail = "", timestamp = NaN;
  for (const line of text.slice(0, split).split("\n")) {
    if (line.startsWith("tree ")) tree = line.slice(5).trim();
    else if (line.startsWith("parent ")) parents.push(line.slice(7).trim());
    else if (line.startsWith("author ")) {
      const m = /^author (.*) <(.*)> (\d+) ([+-]\d{4})$/.exec(line);
      if (!m) throw Error("GIT_READ_FAILED");
      authorName = m[1];
      authorEmail = m[2];
      timestamp = Number(m[3]);
    }
  }
  if (!/^[0-9a-f]{40}$/.test(tree) || !parents.every((p) => /^[0-9a-f]{40}$/.test(p)) || !Number.isFinite(timestamp))
    throw Error("GIT_READ_FAILED");
  return { parents, tree, authorName, authorEmail, timestamp, message: text.slice(split + 2) };
}

async function resolveHeadCommit(
  scoped: ScopedFs,
  signal: AbortSignal | undefined,
  gitdir: string,
): Promise<string> {
  let head: string;
  try {
    head = (await readBytes(scoped, signal, join(gitdir, "HEAD"), 1024)).toString("utf8").trim();
  } catch (e) {
    if (e instanceof Error && /^GIT_[A-Z_]+$/.test(e.message)) throw e;
    throw Error("GIT_NOT_AVAILABLE");
  }
  const ref = /^ref: ([A-Za-z0-9_.][A-Za-z0-9_./-]{0,255})$/.exec(head)?.[1];
  if (!ref) {
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    throw Error("GIT_NOT_AVAILABLE");
  }
  if (ref.includes("..") || ref.split("/").some((s) => s === "" || s === "." || s === "..")) throw Error("GIT_PATH_DENIED");
  try {
    const sha = (await readBytes(scoped, signal, join(gitdir, ref), 128)).toString("ascii").trim();
    if (/^[0-9a-f]{40}$/.test(sha)) return sha;
  } catch (e) {
    if (e instanceof Error && /^GIT_(PATH_DENIED|FILE_LIMIT|READ_CANCELLED_OR_TIMEOUT)$/.test(e.message)) throw e;
    // Fall through to packed-refs.
  }
  try {
    const packed = (await readBytes(scoped, signal, join(gitdir, "packed-refs"), 8_000_000)).toString("ascii");
    for (const line of packed.split("\n")) {
      if (line.startsWith("#") || line.startsWith("^")) continue;
      const m = /^([0-9a-f]{40}) (\S+)$/.exec(line.trim());
      if (m && m[2] === ref) return m[1];
    }
  } catch (e) {
    if (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError")) throw e;
    if (e instanceof Error && /^GIT_[A-Z_]+$/.test(e.message)) throw e;
    throw Error("GIT_NOT_AVAILABLE");
  }
  throw Error("GIT_NOT_AVAILABLE");
}

/** Tree entries: "<mode> <name>\\0<20-byte sha>". Symlinks/submodules refused. */
function findInTree(body: Buffer, name: string): { mode: string; oid: string } | null {
  let i = 0;
  while (i < body.length) {
    const space = body.indexOf(0x20, i);
    const nul = body.indexOf(0, space + 1);
    if (space < 0 || nul < 0 || nul + 21 > body.length) throw Error("GIT_READ_FAILED");
    const mode = body.subarray(i, space).toString("ascii");
    const entryName = body.subarray(space + 1, nul).toString("utf8");
    const oid = body.subarray(nul + 1, nul + 21).toString("hex");
    if (!/^[0-9a-f]{40}$/.test(oid) || !/^(100644|100755|40000|120000|160000)$/.test(mode))
      throw Error("GIT_READ_FAILED");
    if (entryName === name) return { mode, oid };
    i = nul + 21;
  }
  return null;
}

/** Most recent commits, newest first. Bounded; never throws Host paths. */
export async function gitLogEntries(
  root: string,
  limit: number,
  signal?: AbortSignal,
): Promise<{ entries: GitLogEntry[]; truncated: boolean }> {
  try {
    const scoped = await scopedGitFs(root, signal);
    const gitdir = join(await fs.promises.realpath(root), ".git");
    let oid = await resolveHeadCommit(scoped, signal, gitdir);
    const entries: GitLogEntry[] = [];
    const seen = new Set<string>();
    // First-parent walk: the linear history git_log reports.
    for (let n = 0; n < limit + 1; n++) {
      if (seen.has(oid)) break;
      seen.add(oid);
      signal?.throwIfAborted();
      const obj = await readLooseObject(scoped, signal, gitdir, oid);
      if (obj.type !== "commit") throw Error("GIT_READ_FAILED");
      const c = splitCommit(obj.body);
      entries.push({
        oid,
        message: redactSecrets(c.message.trim()).slice(0, 500),
        author: redactSecrets(`${c.authorName} <${c.authorEmail}>`).slice(0, 160),
        date: new Date(c.timestamp * 1000).toISOString(),
      });
      if (c.parents.length === 0) break;
      oid = c.parents[0];
    }
    const truncated = entries.length > limit;
    return { entries: entries.slice(0, limit), truncated };
  } catch (e) {
    throw gitError(e);
  }
}

/** File content at HEAD. Same text bounds as Host reads; binary refused. */
export async function gitFileAtHead(
  root: string,
  relPath: string,
  maxBytes = 32768,
  signal?: AbortSignal,
): Promise<{ path: string; oid: string; text: string; truncated: boolean; hash: string }> {
  const rel = validateGitPath(relPath);
  if (!inside(root, resolve(root, rel))) throw new Error("GIT_PATH_DENIED");
  try {
    const scoped = await scopedGitFs(root, signal);
    const gitdir = join(await fs.promises.realpath(root), ".git");
    const head = await resolveHeadCommit(scoped, signal, gitdir);
    const commitObj = await readLooseObject(scoped, signal, gitdir, head);
    if (commitObj.type !== "commit") throw Error("GIT_READ_FAILED");
    let treeOid = splitCommit(commitObj.body).tree;
    const parts = rel.split("/");
    let blobOid = "";
    for (let depth = 0; depth < parts.length; depth++) {
      signal?.throwIfAborted();
      const treeObj = await readLooseObject(scoped, signal, gitdir, treeOid);
      if (treeObj.type !== "tree") throw Error("GIT_READ_FAILED");
      const found = findInTree(treeObj.body, parts[depth]);
      if (!found) throw Error("GIT_NOT_AVAILABLE");
      if (depth === parts.length - 1) {
        // Symlinked blobs and submodules never disclose through history reads.
        if (found.mode !== "100644" && found.mode !== "100755") throw Error("GIT_PATH_DENIED");
        blobOid = found.oid;
      } else {
        if (found.mode !== "40000") throw Error("GIT_NOT_AVAILABLE");
        treeOid = found.oid;
      }
    }
    const blobObj = await readLooseObject(scoped, signal, gitdir, blobOid);
    if (blobObj.type !== "blob") throw Error("GIT_READ_FAILED");
    const bytes = blobObj.body;
    if (bytes.length === 0 || bytes.includes(0) || bytes.length > maxBytes * 4)
      throw new Error("GIT_BINARY_OR_OVERSIZE");
    let text: string;
    try {
      text = redactSecrets(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new Error("GIT_BINARY_OR_OVERSIZE");
    }
    if (Buffer.byteLength(text) > maxBytes) {
      const sliced = text.slice(0, maxBytes);
      return { path: rel, oid: blobOid, text: sliced, truncated: true, hash: createHash("sha256").update(sliced).digest("hex") };
    }
    return { path: rel, oid: blobOid, text, truncated: false, hash: createHash("sha256").update(text).digest("hex") };
  } catch (e) {
    if (e instanceof Error && /^(GIT_[A-Z_]+)$/.test(e.message)) throw e;
    throw gitError(e);
  }
}
