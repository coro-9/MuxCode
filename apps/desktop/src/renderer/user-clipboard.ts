/** Copy verbatim text chosen by an explicit user action; this is not a sanitizer. */
export async function copyUserText(text: string): Promise<void> {
  const active = () => document.hasFocus() && navigator.userActivation?.isActive === true;
  if (!active()) throw new Error('Clipboard unavailable');
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Electron denies the async permission. Keep the document fallback
    // inside the same focused user activation, without granting permission.
  }
  if (!active()) throw new Error('Clipboard unavailable');
  const focused = document.activeElement as HTMLElement | null;
  const control = focused as HTMLInputElement | HTMLTextAreaElement | null;
  const start = control?.selectionStart, end = control?.selectionEnd;
  const direction = control?.selectionDirection;
  const selection = window.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange())
    : [];
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.dir = 'ltr';
  field.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  field.setAttribute('aria-hidden', 'true');
  document.body.append(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
  } finally {
    field.remove();
    focused?.focus({ preventScroll: true });
    if (selection) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
    if (typeof start === 'number' && typeof end === 'number' && typeof control?.setSelectionRange === 'function') {
      control.setSelectionRange(start, end, direction ?? undefined);
    }
  }
}
