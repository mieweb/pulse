/** Access to configure an endpoint. The separate enabled flag is a local preference. */
export type EndpointStatus =
  'link-only' | 'authorization-needed' | 'connected' | 'reconnect' | 'unavailable';

export interface EndpointIdentity {
  providerId: string;
  /** Full normalized base URL with its port and path prefix, or '' for a social provider. */
  serviceUrl: string;
  /** Authority that verified the identity. */
  authority: string;
  /** Provider's local or signed-in owner, or '' for an unverified registration. */
  ownerId: string;
  /** Stable provider resource ID, or '' for a server saved without account access. */
  resourceId: string;
}

/** Non-secret adapter result. The resource name and permissions come from the provider. */
export interface EndpointConnection extends EndpointIdentity {
  displayName: string;
  status: EndpointStatus;
  permissions: string[];
  lastCheckedAt: number | null;
  remoteGrantId?: string | null;
}

export interface EndpointRecord extends Omit<EndpointConnection, 'remoteGrantId'> {
  id: string;
  nickname: string | null;
  enabled: boolean;
  grantId: string | null;
}

export interface EndpointGrant {
  id: string;
  providerId: string;
  authority: string;
  ownerId: string;
  remoteGrantId: string;
}

export interface PendingDetach extends EndpointIdentity {
  id: string;
  /** Prior versions journalled 'attach' before creating a new resource binding. */
  kind: 'select' | 'attach' | 'detach';
  remoteGrantId: string;
}
