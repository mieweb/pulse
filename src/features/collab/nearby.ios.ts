import { type NativeModule, requireOptionalNativeModule } from 'expo';
import type { NearbyEvent, NearbyTransport } from './nearby';

export type { NearbyEvent, NearbyTransport } from './nearby';

declare class NativeNearby extends NativeModule<{ onNearby(event: NearbyEvent): void }> {
  start(channel: string, secret: string, listen: boolean): void;
  stop(channel: string): void;
  send(channel: string, data: string): void;
  hashFile(uri: string): Promise<string>;
}

const native = requireOptionalNativeModule<NativeNearby>('PulseNearby');

function transport() {
  if (!native) throw new Error('Rebuild Pulse to enable nearby editing.');
  return native;
}

export const nearby: NearbyTransport = {
  available: !!native,
  start: (channel, secret, listen) => transport().start(channel, secret, listen),
  stop: (channel) => native?.stop(channel),
  send: (channel, data) => transport().send(channel, data),
  subscribe(handler) {
    const subscription = native?.addListener('onNearby', handler);
    return () => subscription?.remove();
  },
};

export async function hashFile(uri: string): Promise<string> {
  return transport().hashFile(uri);
}
