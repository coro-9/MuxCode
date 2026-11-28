import { useEffect } from 'react';
import type { PreloadApi } from '@muse-code-desktop/shared-contracts';
/** Poll leases belong to a mounted, visible view and survive window hide/show. */
export function useProviderVisibility(api: () => PreloadApi): void {
  useEffect(() => {
    const lease = crypto.randomUUID();
    const change = () => {
      void api()
        .providerUsageVisible(lease, document.visibilityState === 'visible')
        .catch(() => undefined);
    };
    change();
    document.addEventListener('visibilitychange', change);
    return () => {
      document.removeEventListener('visibilitychange', change);
      void api()
        .providerUsageVisible(lease, false)
        .catch(() => undefined);
    };
  }, []);
}
