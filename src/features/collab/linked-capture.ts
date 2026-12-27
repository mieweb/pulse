import * as z from 'zod/v4-mini';

import { isLanEndpoint } from '../desktop-remote/invitation';
import { identifier, randomId } from './access';
import { deviceLinks, type DeviceLinks } from './device-links';
import { readPrivateRecord, savePrivateRecord } from './private-record';

const credential = z.strictObject({
  host: z.string(),
  port: z.int(),
  pin: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
  token: z.string().check(z.regex(/^[A-Za-z0-9_-]{24,256}$/)),
});
const message = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('available'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('ready'), request: identifier, grant: credential }),
  z.strictObject({ type: z.literal('unavailable'), request: identifier, error: z.string() }),
]);
type Grant = z.infer<typeof credential>;
type Mac = { id: string; link: string; name: string; connected: boolean; enabled: boolean };
const offline = 'Open Pulse Desktop on the same local network and try again.';
const paused = 'Turn on Remote recording for this device in My Devices on your Mac.';

// A cached link ID is only for showing an offline Mac. Every session requires
// a fresh announcement and response on that same confirmed personal channel.
export class LinkedCapture {
  private known = new Set<string>();
  private live = new Map<string, boolean>();
  private snapshot: readonly Mac[] = [];
  private listeners = new Set<() => void>();
  private pending?: { link: string; request: string; finish(grant?: Grant, error?: string): void };

  constructor(private links: DeviceLinks) {}

  start() {
    try {
      this.known = new Set(z.array(identifier).parse(readPrivateRecord('mac-displays') ?? []));
    } catch {
      // A fresh announcement reconstructs the optional display cache.
    }
    const unlisten = this.links.onDisplayMessage(this.receive);
    const unsubscribe = this.links.subscribe(this.sync);
    this.sync();
    return () => {
      unlisten();
      unsubscribe();
      this.live.clear();
      this.pending?.finish();
      this.sync();
    };
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private sync = () => {
    const next: Mac[] = [];
    for (const { id, name, connected } of this.links.getSnapshot().devices) {
      const link = this.links.linkId(id);
      if (!link || !this.known.has(link)) continue;
      if (!connected) this.live.delete(link);
      next.push({
        id,
        link,
        name,
        connected: connected && this.live.has(link),
        enabled: this.live.get(link) !== false,
      });
    }
    for (const previous of this.snapshot) {
      if (!next.some((mac) => mac.link === previous.link)) {
        this.live.delete(previous.link);
        this.known.delete(previous.link);
        this.saveCache();
      }
    }
    this.snapshot = next;
    const pending = this.pending;
    if (pending) {
      const mac = next.find((d) => d.link === pending.link);
      if (!mac?.connected || !mac.enabled)
        pending.finish(undefined, mac?.connected ? paused : offline);
    }
    this.listeners.forEach((fn) => fn());
  };

  private saveCache() {
    try {
      savePrivateRecord('mac-displays', [...this.known]);
    } catch {
      // Only the offline label depends on this cache.
    }
  }

  private receive = (id: string, text: string) => {
    if (text.length > 1024) return;
    const link = this.links.linkId(id);
    if (!link) return;
    let frame: z.infer<typeof message>;
    try {
      frame = message.parse(JSON.parse(text));
    } catch {
      return;
    }
    if (frame.type === 'available') {
      if (!this.known.has(link)) {
        this.known.add(link);
        this.saveCache();
      }
      this.live.set(link, frame.enabled);
      this.sync();
      return;
    }
    const pending = this.pending;
    if (pending?.link !== link || pending.request !== frame.request || !this.live.get(link)) return;
    if (frame.type === 'unavailable') return pending.finish(undefined, frame.error);
    if (!isLanEndpoint(frame.grant.host, frame.grant.port)) return pending.finish();
    pending.finish(frame.grant);
  };

  async request(id: string): Promise<Grant> {
    const mac = this.snapshot.find((d) => d.id === id);
    if (!mac?.connected) throw new Error(offline);
    if (!mac.enabled) throw new Error(paused);
    if (this.pending) throw new Error('Another Mac connection is in progress.');
    const request = randomId();
    return new Promise((resolve, reject) => {
      const finish = (grant?: Grant, error = offline) => {
        clearTimeout(timer);
        this.pending = undefined;
        if (grant) resolve(grant);
        else reject(new Error(error));
      };
      const timer = setTimeout(() => finish(), 12_000);
      this.pending = { link: mac.link, request, finish };
      try {
        this.links.sendDisplay(id, { type: 'connect', request });
      } catch {
        finish();
      }
    });
  }
}

export const linkedCapture = new LinkedCapture(deviceLinks);
