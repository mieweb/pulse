import type { EndpointConnection } from '@/core/types/endpoint';
import { serverBaseUrl } from '@/features/upload/pairing/deep-link';

/** Neither the upload token nor a ticket/check-in identifies a reusable account. */
export function pulseVaultRegistration(
  raw: string,
  checked: number | null,
): EndpointConnection | null {
  const serviceUrl = serverBaseUrl(raw);
  if (!serviceUrl) return null;
  return {
    providerId: 'pulsevault',
    serviceUrl,
    authority: '',
    ownerId: '',
    resourceId: '',
    displayName: serviceUrl,
    status: 'link-only',
    permissions: [],
    lastCheckedAt: checked,
  };
}
