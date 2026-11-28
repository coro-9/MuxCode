/** Copy already-sanitized diagnostics from an explicit, focused UI action. */
export async function copyDiagnosticsText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // The strict Electron permission handler denies the asynchronous API.
    // Document copy uses the existing focused user action, without a grant.
  }
  if (!document.hasFocus() || navigator.userActivation?.isActive === false) {
    throw new Error('Clipboard unavailable');
  }
  const focused = document.activeElement as HTMLElement | null;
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
  }
}
