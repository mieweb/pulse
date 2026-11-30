import type {
  EndpointConnection,
  EndpointGrant,
  EndpointRecord,
  EndpointStatus,
  PendingDetach,
} from '@/core/types/endpoint';
import { EndpointManagerError, type EndpointProviderOption } from './manager-contract';

export type ResourceChoices = {
  resources: { id: string; label: string; detail?: string }[];
  /** The verified resource to journal before attaching it remotely. */
  attachment?(id: string): EndpointConnection & { remoteGrantId: string };
  stillOwned?(): Promise<boolean>;
  cancel?(): void;
  select(id: string, signal: AbortSignal, attachId?: string): Promise<EndpointConnection>;
};

/** prepare is local. The manager shows the authority and asks before calling connect. */
export type EndpointProvider = {
  option: EndpointProviderOption;
  prepare?(
    input: string,
    replacing?: EndpointRecord,
    replacingGrant?: EndpointGrant | null,
  ): {
    title: string;
    message: string;
    connect(signal: AbortSignal): Promise<ResourceChoices>;
  };
  check?(
    record: EndpointRecord,
    grant: EndpointGrant | null,
    signal: AbortSignal,
  ): Promise<EndpointConnection>;
  currentOwner?(): Promise<string | null>;
  authority?: string;
  signIn?(signal: AbortSignal): Promise<void>;
  signOut?(signal: AbortSignal): Promise<void>;
  detach?(pending: PendingDetach, signal: AbortSignal): Promise<void>;
  /** Forget local bindings for an earlier build configuration, after checking installation ownership. */
  recoverLocalDetach?(pending: PendingDetach, signal: AbortSignal): Promise<boolean>;
  revoke?(grant: EndpointGrant, signal: AbortSignal): Promise<void>;
};

export class AccessCheckError extends EndpointManagerError {
  constructor(
    message: string,
    readonly status: EndpointStatus,
  ) {
    super(message);
  }
}

export function ensureActive(signal: AbortSignal) {
  if (signal.aborted) throw new EndpointManagerError('Connection cancelled.');
}
