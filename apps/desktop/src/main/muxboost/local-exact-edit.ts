import { formatPatch, structuredPatch } from 'diff';
import type { LocalActionRequest } from '../../muxboost/local-action-contracts.js';
import { validateLocalAction } from './local-action-authority.js';
import { shaText } from './owned-paths.js';
import { keys, object, type RepoTools } from './tools.js';

export interface LocalExactEdit {
  relativePath: string;
  expectedOldText: string;
  replacementText: string;
  expectedOldHash?: string;
  reason: string;
}

/** A closed, unique-span intent. The existing Host action law owns text limits. */
export function validateLocalExactEdit(value: unknown): LocalExactEdit {
  const v = object(value);
  keys(v, ['relativePath', 'expectedOldText', 'replacementText', 'expectedOldHash', 'reason']);
  for (const text of [v.expectedOldText, v.replacementText]) {
    validateLocalAction({ action: 'WRITE_FILE', relativePath: v.relativePath, content: text, expectedOldHash: v.expectedOldHash, reason: v.reason });
    if (Buffer.from(text as string, 'utf8').toString('utf8') !== text) throw Error('ACTION_UTF8_REQUIRED');
  }
  if (v.expectedOldText === '') throw Error('ACTION_EMPTY_MATCH');
  return structuredClone(v) as unknown as LocalExactEdit;
}

/** Translate explicit replacement intent into the existing hash-bound patch action.
 * This prepares no write: approval, path/link policy and atomic commit remain in
 * MuxBoostLocalActionAuthority. The captured hash fences every subsequent race. */
export async function prepareLocalExactEdit(tools: RepoTools, projectId: string, value: unknown): Promise<LocalActionRequest> {
  const edit = validateLocalExactEdit(value);
  const source = await tools.readText(projectId, edit.relativePath);
  if (shaText(source.text) !== source.hash) throw Error('ACTION_UTF8_REQUIRED');
  validateLocalAction({ action: 'WRITE_FILE', relativePath: edit.relativePath, content: source.text, reason: edit.reason });
  if (edit.expectedOldHash !== undefined && edit.expectedOldHash !== source.hash) throw Error('ACTION_STALE_BASE');
  const start = source.text.indexOf(edit.expectedOldText);
  if (start < 0) throw Error('ACTION_TEXT_NOT_FOUND');
  // Include overlapping matches. No implicit first match or replace-all mode.
  if (source.text.indexOf(edit.expectedOldText, start + 1) !== -1) throw Error('ACTION_AMBIGUOUS_MATCH');
  const next = source.text.slice(0, start) + edit.replacementText + source.text.slice(start + edit.expectedOldText.length);
  validateLocalAction({ action: 'WRITE_FILE', relativePath: edit.relativePath, content: next, reason: edit.reason });
  if (next === source.text) throw Error('ACTION_NO_CHANGE');
  const path = edit.relativePath.replace(/\\/g, '/');
  const patch = structuredPatch('a/' + path, 'b/' + path, source.text, next, undefined, undefined, { context: 3, timeout: 100, maxEditLength: 4000 });
  if (!patch) throw Error('ACTION_DIFF_LIMIT');
  return validateLocalAction({ action: 'APPLY_PATCH', relativePath: edit.relativePath, expectedOldHash: source.hash, patch: formatPatch(patch), reason: edit.reason });
}
