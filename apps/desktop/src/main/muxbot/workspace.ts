// MuxBot workspace accessor (contract §17/§24). Resolves a project's
// workspaceRef + a bot's workspaceBinding to ONE canonical bounded root and
// serves the Files panel. All reads go through the same scope machinery as
// MU-1 (inside(), projectPath()): no junction escape, no secret files, no
// absolute or cross-project paths. Read-only: MuxBot V1 never writes.

import { lstat, readdir, realpath } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { inside, projectPath } from '../muxboost/owned-paths.js';
import type { MuxBotProject, MuxBotWorkspaceRef, MuxBotAssignment } from '../../muxbot/contracts.js';
import { MuxBotValidationError } from '../../muxbot/contracts.js';

export interface WorkspaceResolver {
  /** Registry lookup: authorized local project id → canonical path. */
  readonly projectPathFor: (registryProjectId: string) => Promise<string>;
}

export interface ResolvedWorkspace {
  /** Canonical absolute root already bound by the bot's workspace scope. */
  readonly root: string;
  readonly label: string;
  readonly registryProjectId: string;
  readonly binding: MuxBotAssignment['workspaceBinding'] | { readonly kind: 'project' };
}

export async function resolveBotWorkspace(
  project: MuxBotProject,
  bot: MuxBotAssignment | null,
  resolver: WorkspaceResolver,
): Promise<ResolvedWorkspace> {
  const ref = project.workspaceRef;
  if (ref === null)
    throw new MuxBotValidationError('workspace-unavailable', 'This environment has no allowed workspace. Pick one in the environment settings.');
  return resolveWorkspace(ref, bot?.workspaceBinding ?? { kind: 'project' }, resolver);
}

export async function resolveWorkspace(
  ref: MuxBotWorkspaceRef,
  binding: MuxBotAssignment['workspaceBinding'] | { readonly kind: 'project' },
  resolver: WorkspaceResolver,
): Promise<ResolvedWorkspace> {
  const windowsPath = await resolver.projectPathFor(ref.projectId);
  if (!isAbsolute(windowsPath)) throw new MuxBotValidationError('workspace-unavailable', 'Workspace path is not usable.');
  const canonicalRoot = await realpath(windowsPath).catch(() => null);
  if (canonicalRoot === null) throw new MuxBotValidationError('workspace-unavailable', 'Workspace folder is missing.');
  let root = canonicalRoot;
  if (binding.kind === 'subdir') {
    const sub = resolve(canonicalRoot, binding.path);
    if (!inside(canonicalRoot, sub))
      throw new MuxBotValidationError('workspace-unavailable', 'The bot workspace binding escapes the project.');
    const real = await realpath(sub).catch(() => null);
    if (real === null || !inside(canonicalRoot, real))
      throw new MuxBotValidationError('workspace-unavailable', 'The bot workspace binding is not a real folder inside the project.');
    const info = await lstat(real).catch(() => null);
    if (info === null || !info.isDirectory())
      throw new MuxBotValidationError('workspace-unavailable', 'The bot workspace binding is not a folder.');
    root = real;
  }
  return { root, label: ref.label, registryProjectId: ref.projectId, binding };
}

export interface MuxBotFileEntry {
  readonly name: string;
  readonly kind: 'file' | 'directory';
  readonly size: number;
}

const FILES_MAX_ENTRIES = 500;
const FILES_MAX_BYTES = 256 * 1024;
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'out', 'build', 'coverage', '__pycache__']);

/** Bounded directory listing inside the resolved root. relPath '' = root. */
export async function listWorkspaceDir(
  root: string,
  relPath: string,
): Promise<{ entries: MuxBotFileEntry[]; truncated: boolean }> {
  const { absolute } = await projectPath(root, relPath === '' ? '.' : relPath);
  const info = await lstat(absolute);
  if (!info.isDirectory()) throw new MuxBotValidationError('invalid-input', 'Not a folder.');
  const names = await readdir(absolute, { withFileTypes: true });
  const entries: MuxBotFileEntry[] = [];
  let truncated = false;
  for (const entry of names) {
    if (entries.length >= FILES_MAX_ENTRIES) { truncated = true; break; }
    if (entry.name.startsWith('.')) continue;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    if (!entry.isDirectory() && !entry.isFile()) continue;
    const size = entry.isFile()
      ? (await lstat(resolve(absolute, entry.name)).catch(() => null))?.size ?? 0
      : 0;
    entries.push({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file', size });
  }
  entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1);
  return { entries, truncated };
}

/** Bounded UTF-8 text read; secret/binary paths denied by projectPath(). */
export async function readWorkspaceFile(
  root: string,
  relPath: string,
): Promise<{ text: string; truncated: boolean; totalBytes: number }> {
  const { absolute } = await projectPath(root, relPath);
  const info = await lstat(absolute);
  if (!info.isFile()) throw new MuxBotValidationError('invalid-input', 'Not a file.');
  const totalBytes = info.size;
  const truncated = totalBytes > FILES_MAX_BYTES;
  const stream = createReadStream(absolute, { end: FILES_MAX_BYTES });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = chunk as Buffer;
    chunks.push(buf);
    size += buf.length;
    if (size > FILES_MAX_BYTES) break;
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));
  return { text, truncated, totalBytes };
}
