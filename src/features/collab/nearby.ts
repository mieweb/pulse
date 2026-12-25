// Metro picks nearby.native.ts on iOS and Android. Other builds never fall back to plaintext transport.
export type NearbyEvent = {
  channel: string;
  type: 'open' | 'close' | 'message' | 'error';
  data?: string;
};

export type NearbyTransport = {
  available: boolean;
  start(channel: string, secret: string, listen: boolean): void;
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

export async function hashFile(_uri: string): Promise<string> {
  return unavailable();
}
