import * as z from 'zod/v4-mini';

import { identifier, key, memberSchema, validOfferName, type Key } from './access';
import { deviceNearby, type NearbyEvent, type NearbyTransport } from './nearby';
import { ownerId, readPrivateRecord, savePrivateRecord } from './private-record';

const lifetime = 120_000;
const invalid = 'Couldn’t link these devices. Try again on both devices.';
const storageError = 'Couldn’t open your device links. Unlock this device and try again.';
const device = z.strictObject({
  id: identifier,
  name: z.string().check(z.refine(validOfferName)),
  channel: identifier,
  secret: memberSchema.shape.secret,
  listen: z.boolean(),
});
const record = z.strictObject({
  version: z.literal(1),
  devices: z.array(device),
  pending: z.optional(device),
});
type Device = z.infer<typeof device>;
type Store = { load(): unknown; save(value: z.infer<typeof record>): void; identity(): string };
type Snapshot = {
  devices: readonly { id: string; name: string; connected: boolean }[];
  error: string | null;
};
type Pending = Key & {
  code: string;
  peer?: Device;
  name: string;
  listen: boolean;
  timer: ReturnType<typeof setTimeout>;
  resolve(): void;
  reject(error: Error): void;
};

export function makeDeviceInvitation() {
  const { channel, secret } = key();
  return `pulsecam://device#1.${channel}.${secret}.${Date.now() + lifetime}`;
}

export function parseDeviceInvitation(code: string) {
  const match = /^pulsecam:\/\/device#1\.([a-f0-9]{32})\.([a-f0-9]{64})\.(\d{13})$/.exec(code);
  const expires = Number(match?.[3]);
  const now = Date.now();
  if (!match || expires <= now || expires > now + lifetime + 60_000) throw new Error(invalid);
  return { channel: match[1], secret: match[2], expires };
}

// Each side starts the authenticated Nearby channel only after local confirmation.
// This protocol has no project, media, capture or model commands.
export class DeviceLinks {
  private devices?: Device[];
  private pending?: Pending;
  private active = true;
  private unsubscribe?: () => void;
  private connections = new Map<string, 'waiting' | 'open' | 'identified' | 'connected'>();
  private listeners = new Set<() => void>();
  private snapshot: Snapshot = { devices: [], error: null };

  constructor(
    private net: NearbyTransport,
    private store: Store,
  ) {}

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(error: string | null = this.snapshot.error) {
    this.snapshot = {
      devices: (this.devices ?? []).map(({ id, name, channel }) => ({
        id,
        name,
        connected: this.connections.get(channel) === 'connected',
      })),
      error,
    };
    this.listeners.forEach((listener) => listener());
  }

  start = () => {
    if (!this.active || !this.net.available) return;
    try {
      if (!this.devices) {
        const saved = this.store.load();
        const { devices, pending } =
          saved === null ? { devices: [], pending: undefined } : record.parse(saved);
        if (
          new Set(devices.map((d) => d.channel)).size !== devices.length ||
          new Set(devices.map((d) => d.id)).size !== devices.length
        )
          throw new Error();
        // A killed app may have staged credentials but never received the peer's receipt.
        if (pending) this.store.save({ version: 1, devices });
        this.devices = devices;
      }
      this.unsubscribe ??= this.net.subscribe(this.receive);
      for (const peer of this.devices) {
        if (!this.connections.has(peer.channel)) this.connect(peer);
      }
      this.publish(null);
    } catch {
      this.publish(storageError);
    }
  };

  setActive(active: boolean) {
    this.active = active;
    if (active) return this.start();
    if (this.pending) this.disconnect(this.pending.channel);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    for (const channel of this.connections.keys()) this.net.stop(channel);
    this.connections.clear();
    this.publish();
  }

  private connect(peer: Key & { listen: boolean }) {
    this.net.start(peer.channel, peer.secret, peer.listen);
    this.connections.set(peer.channel, 'waiting');
  }

  async link(code: string, name: string, listen: boolean): Promise<void> {
    const { channel, secret, expires } = parseDeviceInvitation(code);
    this.start();
    if (
      !this.active ||
      !this.devices ||
      this.snapshot.error ||
      this.pending ||
      !validOfferName(name) ||
      this.connections.has(channel)
    )
      throw new Error(invalid);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.disconnect(channel), expires - Date.now());
      this.pending = { code, channel, secret, name, listen, timer, resolve, reject };
      try {
        this.connect(this.pending);
      } catch {
        this.disconnect(channel);
      }
    });
  }

  cancelLink(code: string) {
    if (this.pending?.code === code) this.disconnect(this.pending.channel);
  }

  private save(devices: Device[]) {
    this.store.save({ version: 1, devices });
    this.devices = devices;
  }

  private disconnect(channel: string, message = invalid) {
    const pending = this.pending;
    if (pending?.channel === channel) {
      this.pending = undefined;
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
      if (this.connections.has(channel) && this.connections.get(channel) !== 'waiting')
        this.notifyUnlink(channel);
      if (pending.peer && this.devices) {
        try {
          this.save(this.devices);
        } catch {
          this.publish(storageError);
        }
      }
    }
    if (this.connections.delete(channel)) this.net.stop(channel);
    this.publish();
  }

  private notifyUnlink(channel: string) {
    try {
      this.net.send(channel, 'unlink');
    } catch {
      // The other device may already be offline. Local removal is authoritative.
    }
  }

  unlink(id: string) {
    const peer = this.devices?.find((d) => d.id === id);
    if (!peer || !this.devices) return;
    this.save(this.devices.filter((d) => d.id !== id));
    if (this.connections.get(peer.channel) === 'connected') this.notifyUnlink(peer.channel);
    this.disconnect(peer.channel);
  }

  private receive = ({ channel, type, data }: NearbyEvent) => {
    const state = this.connections.get(channel);
    if (!state || !this.devices) return;
    try {
      if (type === 'close' || type === 'error') {
        // Native Nearby rediscovers the peer after a dropped connection.
        this.connections.set(channel, 'waiting');
        this.publish();
        return;
      }
      if (type === 'open') {
        this.connections.set(channel, 'open');
        this.net.send(channel, 'device/1/' + identifier.parse(this.store.identity()));
        return;
      }
      if (type !== 'message' || state === 'waiting') return;
      const pending = this.pending?.channel === channel ? this.pending : undefined;
      const saved = this.devices.find((d) => d.channel === channel);
      if (data === 'unlink') {
        if (saved && state !== 'open') this.save(this.devices.filter((d) => d.channel !== channel));
        return this.disconnect(channel);
      }
      if (state === 'open') {
        const id = /^device\/1\/([a-f0-9]{32})$/.exec(data ?? '')?.[1];
        const expected = saved ?? pending?.peer;
        if (!id || id === this.store.identity() || (expected && expected.id !== id))
          return this.disconnect(channel);
        if (!expected) {
          if (!pending) return this.disconnect(channel);
          if (this.devices.some((d) => d.id === id))
            return this.disconnect(
              channel,
              'Already linked. Unlink the old connection on both devices first.',
            );
          const { name, secret, listen } = pending;
          const peer = { id, name, channel, secret, listen };
          this.store.save({ version: 1, devices: this.devices, pending: peer });
          pending.peer = peer;
        }
        this.connections.set(channel, 'identified');
        this.net.send(channel, 'ready');
      } else if (state === 'identified' && data === 'ready') {
        if (pending) {
          if (!pending.peer) return this.disconnect(channel);
          this.save([...this.devices, pending.peer]);
          this.pending = undefined;
          clearTimeout(pending.timer);
          pending.resolve();
        }
        this.connections.set(channel, 'connected');
        this.publish();
      } else this.disconnect(channel);
    } catch {
      this.disconnect(channel);
      this.publish(storageError);
    }
  };
}

export const deviceLinks = new DeviceLinks(deviceNearby, {
  load: () => readPrivateRecord('devices'),
  save: (value) => savePrivateRecord('devices', value),
  identity: ownerId,
});
