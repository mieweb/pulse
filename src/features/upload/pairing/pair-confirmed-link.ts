import { addDestination } from '@/db/destinations';
import { checkCapabilities } from '@/features/upload/core/capabilities';
import { isTokenExpired, takesOver } from '@/features/upload/core/capability-token';
import { checkToken } from '@/features/upload/core/token-check';

import type { UploadDeepLink } from './deep-link';
import { rememberHandledLink } from './handled-links';
import { createSaveOrder, pairLink } from './pair-link';
import { reloadDestinationTokens } from './use-destinations';

// Links opened by the OS and links pasted in Endpoints share the same save order.
const order = createSaveOrder();

export async function pairConfirmedLink(
  link: UploadDeepLink,
  { signal, approvedReturn = null }: { signal?: AbortSignal; approvedReturn?: string | null } = {},
) {
  const turn = order.join();
  try {
    const result = await pairLink(link, {
      checkCapabilities: (server) => checkCapabilities(server, signal),
      checkToken: (asked) => checkToken({ ...asked, signal }),
      save: (paired, accepted) =>
        turn.save(() => {
          if (signal?.aborted) throw new Error('Cancelled');
          if (signal && isTokenExpired(paired.token, Date.now())) throw new Error('Expired link');
          const place = paired.place;
          return addDestination(
            paired,
            place && {
              ref: place.ref,
              label: place.label,
              app: place.app,
              returnUrl: place.returnUrl,
              nativeReturnUrl: accepted ? approvedReturn : null,
            },
            (stored) => takesOver({ token: paired.token, accepted }, stored, Date.now()),
          );
        }),
      remember: rememberHandledLink,
      returnApproved: !!approvedReturn,
    });
    if (result.ok) reloadDestinationTokens();
    return result;
  } finally {
    turn.leave();
  }
}
