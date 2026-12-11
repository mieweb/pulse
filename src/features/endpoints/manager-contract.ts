/** Only display-safe metadata crosses the manager's UI boundary. */
export type ManagedEndpoint = {
  id: string;
  providerId: string;
  displayName: string;
  nickname: string | null;
  serviceUrl: string | null;
  authority: string | null;
  resourceId: string | null;
  enabled: boolean;
  status: 'link-only' | 'authorization-needed' | 'connected' | 'reconnect' | 'unavailable';
  permissions: readonly string[];
  lastCheckedAt: number | null;
  grantId: string | null;
  localOnly?: boolean;
};

export type EndpointProviderOption = {
  id: string;
  name: string;
  description: string;
  inputLabel?: string;
  inputPlaceholder?: string;
  unavailableReason?: string;
  canRevoke?: boolean;
  managesSession?: boolean;
  authorityDisplay?: string;
  resourceLabel?: string;
  permissionLabels?: Readonly<Record<string, string>>;
  removeDescription?: string;
  revokeLabel?: string;
  revokeDescription?: string;
};

export type ConnectionChoices = {
  resources: readonly { id: string; label: string; detail?: string }[];
  save(resourceId: string, signal: AbortSignal): Promise<ManagedEndpoint>;
  cancel?(): void;
  stillOwned?(): Promise<boolean>;
};

/** prepare() validates input locally. Only connect(), after consent, may contact the provider. */
export type ConnectionReview = {
  title: string;
  message: string;
  connect(signal: AbortSignal): Promise<ConnectionChoices>;
};

export type EndpointManagerService = {
  providers: readonly EndpointProviderOption[];
  list(): Promise<ManagedEndpoint[]>;
  sessionOwner?(providerId: string): Promise<boolean>;
  signIn?(providerId: string, signal: AbortSignal): Promise<void>;
  signOut?(providerId: string, signal: AbortSignal): Promise<void>;
  prepare(providerId: string, input: string, replacing?: ManagedEndpoint): ConnectionReview;
  check(endpoint: ManagedEndpoint, signal: AbortSignal): Promise<void>;
  rename(endpoint: ManagedEndpoint, nickname: string, signal: AbortSignal): Promise<void>;
  setEnabled(endpoint: ManagedEndpoint, enabled: boolean, signal: AbortSignal): Promise<void>;
  remove(endpoint: ManagedEndpoint, signal: AbortSignal): Promise<void>;
  revoke(
    endpoint: ManagedEndpoint,
    acknowledgedIds: readonly string[],
    signal: AbortSignal,
  ): Promise<void>;
};

/** Construct only with provider-approved, display-safe text. Transport errors stay private. */
export class EndpointManagerError extends Error {}
