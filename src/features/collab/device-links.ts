import type { AppStateStatus } from 'react-native';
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
  allowBrowse: z.optional(z.boolean()),
  // A staged link may expire. Once we send a durable receipt the peer may
  // already be using this key, even if its own receipt never reached us.
  enrollment: z.optional(z.union([z.strictObject({ expires: z.int() }), z.literal('committed')])),
});
const record = z.strictObject({
  version: z.literal(1),
  devices: z.array(device),
  pending: z.optional(device),
});
type Device = z.infer<typeof device>;
type Store = { load(): unknown; save(value: z.infer<typeof record>): void; identity(): string };
type Snapshot = {
  devices: readonly { id: string; name: string; connected: boolean; allowBrowse: boolean }[];
  error: string | null;
};
type Pending = Key & {
  code: string;
  replacement?: Device;
  expires: number;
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
// Only fully committed, re-identified peers may exchange library requests.
export class DeviceLinks {
  private devices?: Device[];
  private library?: (id: string, data: string) => void;
  private cleanupPending = false;
  private pending?: Pending;
  private active = true;
  private unsubscribe?: () => void;
  private connections = new Map<
    string,
    'waiting' | 'open' | 'identified' | 'committed' | 'connected'
  >();
  private recoveryTimers = new Map<string, ReturnType<typeof setTimeout>>();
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

  onLibraryMessage(receive: (id: string, data: string) => void) {
    this.library = receive;
    return () => {
      if (this.library === receive) this.library = undefined;
    };
  }

  sendLibrary(id: string, data: string) {
    const peer = this.devices?.find((d) => d.id === id && !d.enrollment);
    if (!peer || this.connections.get(peer.channel) !== 'connected') throw new Error(invalid);
    this.net.send(peer.channel, 'library/1/' + data);
  }

  setBrowseAccess(id: string, allowBrowse: boolean) {
    const peer = this.devices?.find((d) => d.id === id && !d.enrollment);
    if (!this.devices || !peer) throw new Error(invalid);
    this.save(this.devices.map((d) => (d === peer ? { ...d, allowBrowse } : d)));
    this.publish();
  }

  private publish(error: string | null = this.snapshot.error) {
    this.snapshot = {
      devices: (this.devices ?? [])
        .filter((d) => !d.enrollment)
        .map(({ id, name, channel, allowBrowse }) => ({
          allowBrowse: allowBrowse === true,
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
        // The old preview's pending record has no deadline or commit protocol.
        const live = devices.filter(
          (d) => typeof d.enrollment !== 'object' || d.enrollment.expires > Date.now(),
        );
        if (pending || live.length !== devices.length)
          this.store.save({ version: 1, devices: live });
        this.devices = live;
      }
      if (this.cleanupPending) this.save(this.devices);
      this.unsubscribe ??= this.net.subscribe(this.receive);
      for (const peer of this.devices) {
        if (this.connections.has(peer.channel)) continue;
        this.connect(peer);
        if (typeof peer.enrollment === 'object') {
          const remaining = peer.enrollment.expires - Date.now();
          this.recoveryTimers.set(
            peer.channel,
            setTimeout(() => this.disconnect(peer.channel), remaining),
          );
        }
      }
      this.publish(null);
    } catch {
      this.publish(storageError);
    }
  };

  onAppStateChange = (state: AppStateStatus) => {
    // System alerts and Control Center briefly interrupt an otherwise live offer.
    if (state === 'active' || state === 'background') this.setActive(state === 'active');
  };

  setActive(active: boolean) {
    this.active = active;
    if (active) return this.start();
    if (this.pending) this.disconnect(this.pending.channel);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    for (const channel of this.connections.keys()) this.stop(channel);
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
      this.pending = { code, channel, secret, name, listen, expires, timer, resolve, reject };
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
    this.cleanupPending = false;
  }

  private cancelRecovery(channel: string) {
    clearTimeout(this.recoveryTimers.get(channel));
    this.recoveryTimers.delete(channel);
  }

  private stop(channel: string) {
    this.cancelRecovery(channel);
    if (this.connections.delete(channel)) this.net.stop(channel);
  }

  private rejectPending(channel: string, message = invalid) {
    const pending = this.pending;
    if (pending?.channel === channel) {
      this.pending = undefined;
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
  }

  private disconnect(channel: string, message = invalid) {
    const enrolling = this.pending?.channel === channel;
    this.rejectPending(channel, message);
    const peer = this.devices?.find((d) => d.channel === channel);
    // A lost final receipt is ambiguous. Retain the committed key so that
    // either side can finish the exchange when the apps next reconnect.
    if (peer?.enrollment !== 'committed') {
      if (
        (enrolling || peer?.enrollment) &&
        this.connections.has(channel) &&
        this.connections.get(channel) !== 'waiting'
      )
        this.notifyUnlink(channel);
      if (peer?.enrollment && this.devices) {
        const remaining = this.devices.filter((d) => d.channel !== channel);
        try {
          this.save(remaining);
        } catch {
          // Retry once now. If storage stays locked, keep the cancelled key out
          // of reconnects and all subsequent saves until cleanup succeeds.
          try {
            this.save(remaining);
          } catch {
            this.devices = remaining;
            this.cleanupPending = true;
          }
        }
      }
    }
    this.stop(channel);
    this.publish(this.cleanupPending ? storageError : this.snapshot.error);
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
    const state = this.connections.get(peer.channel);
    if (state === 'identified' || state === 'committed' || state === 'connected')
      this.notifyUnlink(peer.channel);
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
        if (state === 'connected') this.publish();
        this.net.send(channel, 'device/2/' + identifier.parse(this.store.identity()));
        return;
      }
      if (type !== 'message' || state === 'waiting') return;
      const pending = this.pending?.channel === channel ? this.pending : undefined;
      const saved = this.devices.find((d) => d.channel === channel);
      const peer = saved ?? pending?.replacement;
      if (state === 'connected' && saved && !saved.enrollment && data?.startsWith('library/1/')) {
        this.library?.(saved.id, data.slice('library/1/'.length));
        return;
      }
      if (data === 'unlink') {
        if (saved && state !== 'open') this.save(this.devices.filter((d) => d.channel !== channel));
        this.rejectPending(channel);
        this.stop(channel);
        return this.publish();
      }
      if (state === 'open') {
        const id = /^device\/2\/([a-f0-9]{32})$/.exec(data ?? '')?.[1];
        if (!id || id === this.store.identity() || (peer && peer.id !== id))
          return this.disconnect(channel);
        if (!peer) {
          if (!pending) return this.disconnect(channel);
          const previous = this.devices.find((d) => d.id === id);
          if (previous && !previous.enrollment)
            return this.disconnect(
              channel,
              'Already linked. Unlink the old connection on both devices first.',
            );
          const { name, secret, listen, expires } = pending;
          const candidate = { id, name, channel, secret, listen, enrollment: { expires } };
          // The peer may have completed the original link and reject this retry.
          // Keep its recoverable key until both sides accept the replacement.
          if (previous) pending.replacement = candidate;
          else this.save([...this.devices, candidate]);
        }
        this.connections.set(channel, 'identified');
        this.net.send(channel, 'ready');
      } else if (state === 'identified' && data === 'ready' && peer) {
        if (typeof peer.enrollment === 'object') {
          if (peer.enrollment.expires <= Date.now()) return this.disconnect(channel);
          const previous = this.devices.find((d) => d.id === peer.id);
          if (previous && !previous.enrollment) return this.disconnect(channel);
          this.save([
            ...this.devices.filter((d) => d !== previous),
            { ...peer, enrollment: 'committed' },
          ]);
          if (previous && previous.channel !== channel) this.stop(previous.channel);
          this.cancelRecovery(channel);
        }
        this.connections.set(channel, 'committed');
        this.net.send(channel, 'committed');
      } else if (state === 'committed' && data === 'committed' && saved) {
        if (saved.enrollment) {
          const { enrollment: _enrollment, ...confirmed } = saved;
          this.save(this.devices.map((d) => (d === saved ? confirmed : d)));
        }
        if (pending) {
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
