// Metro picks nearby.native.ts on iOS and Android. Other builds never fall back to plaintext transport.
export type NearbyEvent = {
  channel: string;
  type: 'open' | 'close' | 'message' | 'error' | 'progress' | 'received' | 'sent';
  data?: string;
  binary?: '1';
  presence?: '1';
  transfer?: string;
  offset?: string;
};

// Only commands and progress cross the Expo / Mac helper boundary. File URLs
// are local and never appear on the wire. Offsets are decimal strings in both bridges.
export type MediaArgs = [
  channel: string,
  transfer: string,
  uri: string,
  offset: string,
  total: string,
];
export type NearbyTransport = {
  available: boolean;
  start(channel: string, secret: string, listen: boolean, media?: boolean): void;
  receiveMedia?(...args: MediaArgs): void;
  sendMedia?(...args: [...MediaArgs, expires: string]): void;
  stop(channel: string): void;
  send(channel: string, data: string): void;
  subscribe(handler: (event: NearbyEvent) => void): () => void;
};

function unavailable(): never {
  throw new Error('Nearby editing is unavailable in this build.');
}

export const nearby: NearbyTransport = {
  available: false,
  start: unavailable,
  stop() {},
  send: unavailable,
  subscribe: () => () => {},
};

export const deviceNearby = nearby;

export async function hashFile(_uri: string): Promise<string> {
  return unavailable();
}
