import { useLayoutEffect, useRef, type RefObject } from 'react';

export function textareaHeight(line: number, padding: number, border: number, scroll: number): {height: number; overflow: 'auto' | 'hidden'} {
  const min = line + padding + border, max = 4 * line + padding + border;
  return {height: Math.max(min, Math.min(scroll + border, max)), overflow: scroll + border > max + 1 ? 'auto' : 'hidden'};
}
/** One measured editor, no global state or polling. A width/font change can
 * reflow text without a keystroke. Own-height notifications are ignored. */
export function useChatTextarea(ref: RefObject<HTMLTextAreaElement>, value: string): void {
  const measureNow = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    let fingerprint = '', frame = 0;
    const measure = (force = false): void => {
      const css = getComputedStyle(el);
      const next = [el.clientWidth, css.fontSize, css.lineHeight, css.paddingTop, css.paddingBottom].join(':');
      if (!force && next === fingerprint) return;
      fingerprint = next;
      const line = parseFloat(css.lineHeight) || parseFloat(css.fontSize) * 1.5;
      const padding = parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
      const border = parseFloat(css.borderTopWidth) + parseFloat(css.borderBottomWidth);
      const scrollTop = el.scrollTop;
      el.style.height = '0px';
      const size = textareaHeight(line, padding, border, el.scrollHeight);
      el.style.height = size.height + 'px'; el.style.overflowY = size.overflow;
      el.scrollTop = scrollTop;
    };
    measure(true);
    measureNow.current = () => measure(true);
    const schedule = (): void => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => measure()); };
    const observer = new ResizeObserver(schedule); observer.observe(el);
    window.addEventListener('resize', schedule);
    document.fonts?.addEventListener('loadingdone', schedule);
    return () => { measureNow.current = () => {}; observer.disconnect(); cancelAnimationFrame(frame); window.removeEventListener('resize', schedule); document.fonts?.removeEventListener('loadingdone', schedule); };
  }, [ref]);
  useLayoutEffect(() => { measureNow.current(); }, [value]);
}
