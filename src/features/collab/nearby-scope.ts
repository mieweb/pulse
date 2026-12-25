import type { NearbyTransport } from './nearby';

// A native channel has a single owner. A pasted project invitation must never
// replace a device link or get its frames, and vice versa.
export function separateChannels(net: NearbyTransport) {
  const owners = new Map<string, NearbyTransport>();
  function scope(): NearbyTransport {
    const owns = (channel: string) => owners.get(channel) === scoped;
    const scoped: NearbyTransport = {
      available: net.available,
      start(channel, ...args) {
        if (owners.has(channel) && !owns(channel)) throw new Error('Connection already in use.');
        net.start(channel, ...args);
        owners.set(channel, scoped);
      },
      stop(channel) {
        if (!owns(channel)) return;
        owners.delete(channel);
        net.stop(channel);
      },
      send(channel, data) {
        if (owns(channel)) net.send(channel, data);
      },
      subscribe: (handler) =>
        net.subscribe((event) => {
          if (owns(event.channel)) handler(event);
        }),
    };
    return scoped;
  }
  const nearby = scope();
  // Only project channels support file transfer.
  nearby.receiveMedia = (channel, ...args) => {
    if (owners.get(channel) !== nearby || !net.receiveMedia) throw new Error();
    net.receiveMedia(channel, ...args);
  };
  nearby.sendMedia = (channel, ...args) => {
    if (owners.get(channel) !== nearby || !net.sendMedia) throw new Error();
    net.sendMedia(channel, ...args);
  };
  return { nearby, deviceNearby: scope() };
}
