import type { AppStateStatus } from 'react-native';
import * as z from 'zod/v4-mini';

import { identifier, key, memberSchema, validOfferName, type Key } from './access';
import { deviceAgreement, type DeviceAgreement } from './device-agreement';
import { deviceNearby, type NearbyEvent, type NearbyTransport } from './nearby';
import { ownerId, readPrivateRecord, savePrivateRecord } from './private-record';

const lifetime = 120_000;
const invalid = 'Couldn’t link these devices. Try again on both devices.';
const storageError = 'Couldn’t open your device links. Unlock this device and try again.';
// An extension of the private library channel. Earlier library clients safely ignore it.
const circlePrefix = 'library/1/circle/1/';
// Keep extensions under library/1 so older peers can ignore unknown frames.
const displayPrefix = 'display/1/';
const publicKey = memberSchema.shape.secret;
const contact = z.strictObject({
  id: identifier,
  name: z.string().check(z.refine(validOfferName)),
  publicKey,
});
const circleMessage = z.union([
  z.strictObject({ publicKey: z.nullable(publicKey) }),
  z.strictObject({ introduce: contact }),
]);
const device = z.strictObject({
  id: identifier,
  name: z.string().check(z.refine(validOfferName)),
  channel: identifier,
  secret: memberSchema.shape.secret,
  listen: z.boolean(),
  allowBrowse: z.optional(z.boolean()),
  // Only the Mac writes this switch. A fresh personal link enables its remote.
  allowRemote: z.optional(z.boolean()),
  // Older links never consented to introductions. Only share confirmed contacts.
  circle: z.optional(z.boolean()),
  publicKey: z.optional(publicKey),
  via: z.optional(identifier),
  // A staged link may expire. Once we send a durable receipt the peer may
  // already be using this key, even if its own receipt never reached us.
  enrollment: z.optional(z.union([z.strictObject({ expires: z.int() }), z.literal('committed')])),
});
const record = z.strictObject({
  version: z.literal(1),
  devices: z.array(device),
  privateKey: z.optional(memberSchema.shape.secret),
  blocked: z.optional(z.array(identifier)),
  pending: z.optional(device),
});
type Device = z.infer<typeof device>;
type Store = { load(): unknown; save(value: z.infer<typeof record>): void; identity(): string };
type Snapshot = {
  devices: readonly {
    id: string;
    name: string;
    connected: boolean;
    allowBrowse: boolean;
    allowRemote?: boolean;
  }[];
  error: string | null;
  needsSetup?: boolean;
};
type Pending = Key & {
  code: string;
  replacement?: Device;
  expires: number;
  name: string;
  listen: boolean;
  timer: ReturnType<typeof setTimeout>;
  resolve(id: string): void;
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
  private display?: (id: string, data: string) => void;
  private privateKey?: string;
  private blocked: string[] = [];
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
    private agreement: DeviceAgreement | undefined = deviceAgreement,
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

  onDisplayMessage(receive: (id: string, data: string) => void) {
    this.display = receive;
    return () => {
      if (this.display === receive) this.display = undefined;
    };
  }

  // Scope the recorder and pending take to this enrollment, never a display name
  // or a device ID that could be linked again after removal.
  linkId(id: string) {
    return this.devices?.find((d) => d.id === id && !d.enrollment)?.channel;
  }

  sendDisplay(id: string, frame: unknown) {
    this.sendLibrary(id, displayPrefix + JSON.stringify(frame));
  }

  setRemoteAccess(id: string, allowRemote: boolean) {
    const peer = this.devices?.find((d) => d.id === id && !d.enrollment);
    if (!peer) throw new Error(invalid);
    this.updatePeer(peer, { ...peer, allowRemote });
    this.publish();
  }

  sendLibrary(id: string, data: string) {
    const peer = this.devices?.find((d) => d.id === id && !d.enrollment);
    if (!peer || this.connections.get(peer.channel) !== 'connected') throw new Error(invalid);
    this.net.send(peer.channel, 'library/1/' + data);
  }

  setBrowseAccess(id: string, allowBrowse: boolean) {
    const peer = this.devices?.find((d) => d.id === id && !d.enrollment);
    if (!this.devices || !peer) throw new Error(invalid);
    // On older links the per-device switch grants browsing only. Introducing other
    // devices requires the separate, visible Connect my devices action.
    const next = { ...peer, allowBrowse };
    this.updatePeer(peer, next);
    this.publish();
    this.announce(next);
  }

  // A single, visible opt-in for older installations. Never undo a previous Stop browsing.
  enableExisting() {
    if (!this.devices) return;
    try {
      this.save(
        this.devices.map((peer) =>
          peer.enrollment || peer.circle
            ? peer
            : { ...peer, circle: true, allowBrowse: peer.allowBrowse ?? true },
        ),
      );
      this.publish();
      for (const peer of this.devices) this.announce(peer);
    } catch {
      this.publish(storageError);
    }
  }

  // Delete provisional links with their sponsor. Completed links have their own independent
  // trust relationship. A removed ID stays blocked until an in-person comparison succeeds.
  private updatePeer(peer: Device, next?: Device) {
    const removed = this.devices!.filter(
      (d) => d.via === peer.id && (!next?.allowBrowse || !next.publicKey),
    );
    const rest = this.devices!.filter((d) => !removed.includes(d));
    this.save(
      next ? rest.map((d) => (d === peer ? next : d)) : rest.filter((d) => d !== peer),
      next ? this.blocked : [...new Set([...this.blocked, peer.id])],
    );
    for (const d of removed) this.stop(d.channel);
  }

  private sendCircle(peer: Device, frame: z.infer<typeof circleMessage>) {
    if (this.connections.get(peer.channel) !== 'connected') return;
    try {
      this.net.send(peer.channel, circlePrefix + JSON.stringify(frame));
    } catch {
      // A dropped introduction is retried when the authenticated connection reopens.
    }
  }

  private announce(peer: Device) {
    if (
      !this.agreement ||
      !peer.circle ||
      peer.enrollment ||
      this.connections.get(peer.channel) !== 'connected'
    )
      return;
    if (!this.privateKey) this.save(this.devices!, this.blocked, key().secret);
    this.sendCircle(peer, {
      publicKey: peer.allowBrowse ? this.agreement.publicKey(this.privateKey!) : null,
    });
  }

  private circle(peer: Device, text: string) {
    if (!this.agreement || !peer.circle || !this.privateKey || !this.devices || text.length > 1024)
      return;
    let frame: z.infer<typeof circleMessage>;
    try {
      frame = circleMessage.parse(JSON.parse(text));
    } catch {
      return;
    }
    if ('publicKey' in frame) {
      const publicKey = frame.publicKey ?? undefined;
      if (publicKey && peer.publicKey && publicKey !== peer.publicKey) return;
      const sender = { ...peer, publicKey };
      if (publicKey !== peer.publicKey) {
        this.updatePeer(peer, sender);
        // The first announcement may have arrived before the other end enabled its old link.
        if (publicKey) this.announce(sender);
      }
      if (!sender.allowBrowse || !publicKey) return;
      // Each side learns only the other's public contact. An offline peer gets the same
      // introduction on its next authenticated reconnect. Never forward a channel key.
      for (const other of this.devices) {
        if (
          other.id === sender.id ||
          !other.circle ||
          !other.publicKey ||
          other.enrollment ||
          !other.allowBrowse
        )
          continue;
        this.sendCircle(sender, {
          introduce: { id: other.id, name: other.name, publicKey: other.publicKey },
        });
        this.sendCircle(other, { introduce: { id: sender.id, name: sender.name, publicKey } });
      }
      return;
    }
    const { id, name, publicKey } = frame.introduce;
    const local = this.store.identity();
    if (
      !peer.allowBrowse ||
      !peer.publicKey ||
      id === local ||
      this.blocked.includes(id) ||
      this.devices.some((d) => d.id === id || d.publicKey === publicKey) ||
      this.devices.filter((d) => d.via).length >= 32
    )
      return;
    let pair: Key;
    try {
      pair = this.agreement.pair(this.privateKey, local, publicKey, id);
    } catch {
      return;
    }
    if (this.connections.has(pair.channel) || this.devices.some((d) => d.channel === pair.channel))
      return;
    // Both endpoints derive the same dedicated credential. A referral alone never permits
    // browsing. The new peer still has to prove possession and finish the receipt handshake.
    const next = {
      ...pair,
      id,
      name,
      publicKey,
      listen: local < id,
      allowBrowse: true,
      circle: true,
      via: peer.id,
      enrollment: { expires: Date.now() + 24 * 60 * 60_000 },
    };
    this.save([...this.devices, next]);
    this.start();
  }

  private publish(error: string | null = this.snapshot.error) {
    this.snapshot = {
      devices: (this.devices ?? [])
        .filter((d) => !d.enrollment)
        .map(({ id, name, channel, allowBrowse, allowRemote }) => ({
          allowBrowse: allowBrowse === true,
          ...(allowRemote !== undefined && { allowRemote }),
          id,
          name,
          connected: this.connections.get(channel) === 'connected',
        })),
      error,
      ...((this.devices ?? []).some((d) => !d.enrollment && !d.circle && d.allowBrowse !== false)
        ? { needsSetup: true }
        : {}),
    };
    this.listeners.forEach((listener) => listener());
  }

  start = () => {
    if (!this.active || !this.net.available) return;
    try {
      if (!this.devices) {
        const saved = this.store.load();
        const parsed = record.parse(saved === null ? { version: 1, devices: [] } : saved);
        const { devices, pending } = parsed;
        this.privateKey = parsed.privateKey;
        this.blocked = parsed.blocked ?? [];
        if (
          new Set(devices.map((d) => d.channel)).size !== devices.length ||
          new Set(devices.map((d) => d.id)).size !== devices.length
        )
          throw new Error();
        // The old preview's pending record has no deadline or commit protocol.
        this.cleanupPending = !!pending;
        this.devices = devices;
      }
      // Suspension cancels cleanup timers. Expire uncommitted introductions before
      // reopening their native channels, including on a warm resume.
      const expired = this.devices.filter(
        (d) => typeof d.enrollment === 'object' && d.enrollment.expires <= Date.now(),
      );
      if (this.cleanupPending || expired.length) {
        this.save(this.devices.filter((d) => !expired.includes(d)));
        for (const peer of expired) this.stop(peer.channel);
      }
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

  async link(code: string, name: string, listen: boolean): Promise<string> {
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

  private save(devices: Device[], blocked = this.blocked, privateKey = this.privateKey) {
    this.store.save({
      version: 1,
      devices,
      ...(privateKey && { privateKey }),
      ...(blocked.length && { blocked }),
    });
    this.blocked = blocked;
    this.privateKey = privateKey;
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
    this.updatePeer(peer);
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
        if (data.startsWith(circlePrefix)) this.circle(saved, data.slice(circlePrefix.length));
        else if (data.startsWith('library/1/' + displayPrefix))
          this.display?.(saved.id, data.slice('library/1/'.length + displayPrefix.length));
        else this.library?.(saved.id, data.slice('library/1/'.length));
        return;
      }
      if (data === 'unlink') {
        if (saved && state !== 'open') {
          if (saved.enrollment) this.save(this.devices.filter((d) => d !== saved));
          else this.updatePeer(saved);
        }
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
          const candidate = {
            id,
            name,
            channel,
            secret,
            listen,
            allowBrowse: true,
            circle: true,
            enrollment: { expires },
          };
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
          // The other endpoint can keep this link as soon as it receives our durable
          // receipt. Losing the last reply must not leave recovery tied to the sponsor.
          const { via: _via, ...independent } = peer;
          this.save([
            ...this.devices.filter((d) => d !== previous),
            { ...independent, enrollment: 'committed' },
          ]);
          if (previous && previous.channel !== channel) this.stop(previous.channel);
          this.cancelRecovery(channel);
        }
        this.connections.set(channel, 'committed');
        this.net.send(channel, 'committed');
      } else if (state === 'committed' && data === 'committed' && saved) {
        const { enrollment: _enrollment, via: _via, ...confirmed } = saved;
        if (saved.enrollment) {
          this.save(
            this.devices.map((d) => (d === saved ? confirmed : d)),
            this.blocked.filter((id) => id !== saved.id),
          );
        }
        if (pending) {
          this.pending = undefined;
          clearTimeout(pending.timer);
          pending.resolve(saved.id);
        }
        this.connections.set(channel, 'connected');
        this.publish();
        this.announce(confirmed);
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
