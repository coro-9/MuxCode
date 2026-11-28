import { extractSkillMentions } from '@muse-code-desktop/shared-contracts';

/** Host/provider data embedded in prompt text is not a user Skill selection.
 * JSON Unicode escapes retain every key/value while preventing the provider's
 * text preflight from mistaking schema keywords or literal values for Skills.
 * Never use this on direct user objectives or standing instructions. */
export function promptJson(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw Error('PROMPT_DATA_NOT_JSON_SERIALIZABLE');
  return json.replace(/\$/g, '\\u0024');
}

/** Ordinary evidence stays readable; Skill-shaped data is a lossless JSON
 * string literal. Bound the rendered form, including escaping and the excerpt
 * notice, so mandatory packet budgets remain real byte budgets. */
export function promptEvidenceText(text: string, maxBytes = Infinity): string {
  const encoded = extractSkillMentions(text).length > 0;
  const render = (value: string) => encoded ? `JSON-encoded data: ${promptJson(value)}` : value;
  const whole = render(text);
  if (Buffer.byteLength(whole, 'utf8') <= maxBytes) return whole;
  const suffix = '\n[bounded excerpt; consult the complete packet]';
  if (Buffer.byteLength(render(suffix), 'utf8') > maxBytes) return '';
  const chars = [...text];
  let low = 0, high = chars.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(render(chars.slice(0, middle).join('') + suffix), 'utf8') <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return render(chars.slice(0, low).join('') + suffix);
}
