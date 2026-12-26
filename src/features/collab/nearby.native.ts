import { type NativeModule, requireOptionalNativeModule } from 'expo';
import { separateChannels } from './nearby-scope';
import type { MediaArgs, NearbyEvent, NearbyTransport } from './nearby';

export type { NearbyEvent, NearbyTransport } from './nearby';

declare class NativeNearby extends NativeModule<{ onNearby(event: NearbyEvent): void }> {
  start(channel: string, secret: string, listen: boolean): void;
  startWithPresence?(channel: string, secret: string, listen: boolean): void;
  startMedia?(channel: string, secret: string, listen: boolean): void;
  receiveMedia?(...args: MediaArgs): void;
  sendMedia?(...args: [...MediaArgs, expires: string]): void;
  stop(channel: string): void;
  send(channel: string, data: string): void;
  hashFile(uri: string): Promise<string>;
}

const native = requireOptionalNativeModule<NativeNearby>('PulseNearby');

function transport() {
  if (!native) throw new Error('Rebuild Pulse to enable nearby editing.');
  return native;
}

const raw: NearbyTransport = {
  available: !!native,
  start(channel, secret, listen, media) {
    const module = transport();
    if (media && module.startMedia && module.receiveMedia && module.sendMedia) {
      if (module.startWithPresence) module.startWithPresence(channel, secret, listen);
      else module.startMedia(channel, secret, listen);
    } else module.start(channel, secret, listen);
  },
  receiveMedia: (...args) => transport().receiveMedia!(...args),
  sendMedia: (...args) => transport().sendMedia!(...args),
  stop: (channel) => native?.stop(channel),
  send: (channel, data) => transport().send(channel, data),
  subscribe(handler) {
    const subscription = native?.addListener('onNearby', handler);
    return () => subscription?.remove();
  },
};

export const { nearby, deviceNearby } = separateChannels(raw);

export async function hashFile(uri: string): Promise<string> {
  return transport().hashFile(uri);
}
