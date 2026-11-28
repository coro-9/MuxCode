// Canonical outcome → screen-face feedback adapter, shared by every surface
// that mounts the approved V2 character. Callers pass the identity and
// outcome of their latest FINISHED unit of work (a Personal turn, a Studio
// invocation…) straight from runtime records. A brief ✓ / × is emitted only
// when that identity changes while mounted — never for history that was
// already finished on first observation, never for cancellations.

import * as React from 'react';
import type { CharacterFeedback } from './approved-v2/character-v2.mjs';

export interface FinishedOutcome {
  readonly key: string;
  readonly ok: boolean;
}

export function useOutcomeFeedback(outcome: FinishedOutcome | null): CharacterFeedback | undefined {
  const seen = React.useRef<string | null | undefined>(undefined);
  const [feedback, setFeedback] = React.useState<CharacterFeedback | undefined>(undefined);
  const key = outcome?.key ?? null;
  const ok = outcome?.ok ?? false;
  React.useEffect(() => {
    if (seen.current === undefined) {
      seen.current = key;
      return;
    }
    if (key === null || key === seen.current) return;
    seen.current = key;
    setFeedback({ kind: ok ? 'success' : 'failure', key: `outcome:${key}` });
  }, [key, ok]);
  return feedback;
}
