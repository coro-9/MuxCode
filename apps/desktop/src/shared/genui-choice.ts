import { GENUI_LIMITS, parseGenUIViewFence } from './genui-view.js';

/** Host-bound identity for a selected inert answer from one validated view. */
export interface ChoiceDraftSource {
  readonly messageId: string;
  readonly viewId: string;
  readonly blockId: string;
  readonly optionIds: readonly string[];
  readonly botRevision: number;
}

/** Recompute the exact composer text from the persisted assistant response.
 * The source is a proposal only; option actionText is copied as inert text. */
export function validateChoiceDraft(messageText: string, source: ChoiceDraftSource, expectedBotRevision: number): string | null {
  try {
    if (typeof messageText !== 'string' || !source || typeof source !== 'object' || Array.isArray(source) ||
      !Number.isSafeInteger(expectedBotRevision) || expectedBotRevision < 0 || source.botRevision !== expectedBotRevision ||
      typeof source.messageId !== 'string' || source.messageId.length < 1 || source.messageId.length > 200 ||
      typeof source.viewId !== 'string' || source.viewId.length < 1 || source.viewId.length > 420 ||
      typeof source.blockId !== 'string' || source.blockId.length < 1 || source.blockId.length > 80 ||
      !Array.isArray(source.optionIds) || source.optionIds.length < 1 || source.optionIds.length > GENUI_LIMITS.maxChoiceOptions ||
      source.optionIds.some(id => typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(id)) ||
      new Set(source.optionIds).size !== source.optionIds.length) return null;
    const parsed = parseGenUIViewFence(messageText);
    if (parsed.state !== 'valid' || source.viewId !== `${source.messageId}:${parsed.spec.id}`) return null;
    const block = parsed.spec.blocks.find(candidate => candidate.id === source.blockId);
    if (!block || block.type !== 'choice') return null;
    if ((block.mode === 'single' && source.optionIds.length !== 1) || source.optionIds.length > block.options.length) return null;
    const selectedIds = new Set(source.optionIds);
    if (source.optionIds.some(id => !block.options.some(option => option.id === id))) return null;
    const selected = block.options.filter(option => selectedIds.has(option.id));
    if (selected.length !== source.optionIds.length) return null;
    const heading = block.mode === 'single' ? 'Selected answer:' : 'Selected answers:';
    return `${block.prompt}\n\n${heading}\n${selected.map(option => `- ${option.label}${option.actionText ? ` — ${option.actionText}` : ''}`).join('\n')}`;
  } catch { return null; }
}
