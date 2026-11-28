import { ProviderFault } from './core.js';

export function cancelled(): ProviderFault { return new ProviderFault('cancelled', 'The turn was stopped.'); }
export function checkAbort(signal: AbortSignal): void { if (signal.aborted) throw cancelled(); }

/** Settle Stop/deadlines even when an awaited implementation ignores abort. */
export async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: () => void = () => undefined;
  const stop = new Promise<never>((_, reject) => {
    onAbort = () => reject(cancelled());
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([work, stop]); }
  finally { signal.removeEventListener('abort', onAbort); }
}
