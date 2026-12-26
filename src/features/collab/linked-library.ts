import * as z from 'zod/v4-mini';

import { cleanDisplayText } from '@/utils/display-text';
import { identifier, parseInvitation, randomId } from './access';
import { deviceLinks, type DeviceLinks } from './device-links';
import { sharing } from './sharing';

const item = z.strictObject({
  id: identifier,
  title: z.string().check(z.maxLength(240)),
  lastModified: z.int().check(z.gte(0), z.lte(8_640_000_000_000_000)),
});
type Item = z.infer<typeof item>;
const request = { request: identifier };
const message = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list'), ...request }),
  z.strictObject({ type: z.literal('pull'), ...request, project: identifier }),
  z.strictObject({ type: z.literal('cancel'), ...request }),
  z.strictObject({ type: z.literal('changed') }),
  z.strictObject({ type: z.literal('denied'), ...request }),
  z.strictObject({ type: z.literal('failed'), ...request }),
  z.strictObject({
    type: z.literal('page'),
    ...request,
    items: z.array(item).check(z.maxLength(100)),
    more: z.boolean(),
  }),
  z.strictObject({ type: z.literal('join'), ...request, code: z.string().check(z.maxLength(180)) }),
]);
type Message = z.infer<typeof message>;
type Projects = Pick<
  typeof sharing,
  | 'ownedPulses'
  | 'offerLinked'
  | 'joinLinked'
  | 'existingLinked'
  | 'cancelInvitation'
  | 'cancelJoin'
>;
type Pull = {
  request: string;
  project: string;
  code?: string;
  timer: ReturnType<typeof setTimeout>;
};
type Pending = {
  request: string;
  receive(frame: Message): void;
  fail(reason: string): void;
};
const handoffLifetime = 60_000;
const unavailable = 'Couldn’t open this Pulse. Refresh the list and try again.';
const offline = 'Connection lost. Keep Pulse open and update both devices if needed.';
const denied =
  'On the other device, open + → Browse devices, choose this device, then tap Manage access → Allow browsing.';

// The authenticated connection supplies the peer identity. Never accept it from a request.
// The device channel carries only the catalog and a short-lived project handoff. All edits,
// history and recordings continue over that project's own authenticated channels.
export class LinkedLibrary {
  private listeners = new Set<(id: string) => void>();
  private pending = new Map<string, Pending>();
  private offers = new Map<string, Pull>();
  private viewers = new Map<string, boolean>();

  constructor(
    private links: DeviceLinks,
    private projects: Projects,
  ) {}

  start() {
    const unlisten = this.links.onLibraryMessage(this.receive);
    const unsubscribe = this.links.subscribe(() => {
      for (const [id, granted] of this.viewers) {
        const peer = this.peer(id);
        if (!peer || peer.allowBrowse !== granted) {
          this.withdraw(id);
          if (peer) {
            this.viewers.set(id, peer.allowBrowse);
            this.send(id, { type: 'changed' });
          } else this.viewers.delete(id);
        }
      }
      for (const [id, pending] of this.pending) if (!this.peer(id)) pending.fail(offline);
    });
    return () => {
      unlisten();
      unsubscribe();
      for (const id of this.offers.keys()) this.withdraw(id);
      for (const pending of this.pending.values()) pending.fail(offline);
      this.viewers.clear();
    };
  }

  private peer(id: string) {
    return this.links.getSnapshot().devices.find((peer) => peer.id === id && peer.connected);
  }

  subscribe = (listener: (id: string) => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private send(id: string, frame: Message) {
    try {
      this.links.sendLibrary(id, JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  private withdraw(id: string) {
    const offer = this.offers.get(id);
    if (!offer) return;
    this.offers.delete(id);
    clearTimeout(offer.timer);
    if (offer.code) this.projects.cancelInvitation(offer.project, offer.code);
  }

  private async offer(id: string, request: string, project: string) {
    this.withdraw(id);
    const deadline = Date.now() + handoffLifetime;
    const offer: Pull = {
      request,
      project,
      timer: setTimeout(() => this.withdraw(id), handoffLifetime),
    };
    this.offers.set(id, offer);
    // A suspended JS timer cannot extend the window for a project claim.
    const valid = () =>
      Date.now() < deadline && this.offers.get(id) === offer && !!this.peer(id)?.allowBrowse;
    try {
      const code = await this.projects.offerLinked(project, valid);
      if (!valid()) return this.projects.cancelInvitation(project, code);
      offer.code = code;
      if (!this.send(id, { type: 'join', request, code })) this.withdraw(id);
    } catch {
      if (!valid()) return;
      this.withdraw(id);
      this.send(id, { type: 'failed', request });
    }
  }

  private receive = (id: string, data: string) => {
    const peer = this.peer(id);
    if (!peer || data.length > 160_000) return;
    let frame: Message;
    try {
      frame = message.parse(JSON.parse(data));
    } catch {
      return;
    }
    if (frame.type === 'changed') {
      this.pending.get(id)?.fail('Browsing access changed. Refresh the list.');
      this.listeners.forEach((listener) => listener(id));
      return;
    }
    const { request } = frame;
    if (frame.type === 'cancel') {
      if (this.offers.get(id)?.request === request) this.withdraw(id);
      return;
    }
    if (frame.type === 'list' || frame.type === 'pull') {
      this.viewers.set(id, peer.allowBrowse);
      if (!peer.allowBrowse) return this.send(id, { type: 'denied', request });
      if (frame.type === 'pull') return void this.offer(id, request, frame.project);
      try {
        const items = this.projects.ownedPulses();
        for (let i = 0; i === 0 || i < items.length; i += 100) {
          if (
            !this.send(id, {
              type: 'page',
              request,
              items: items.slice(i, i + 100),
              more: i + 100 < items.length,
            })
          )
            break;
        }
      } catch {
        this.send(id, { type: 'failed', request });
      }
      return;
    }
    const pending = this.pending.get(id);
    if (pending?.request !== request) return;
    if (frame.type === 'denied') pending.fail(denied);
    else if (frame.type === 'failed') pending.fail(unavailable);
    else pending.receive(frame);
  };

  cancel(id: string) {
    this.pending.get(id)?.fail('Cancelled.');
  }

  private request<T>(
    id: string,
    project: string | undefined,
    receive: (frame: Message, done: (value: T) => void, fail: Pending['fail']) => void,
    onCancel?: () => void,
  ) {
    this.cancel(id);
    const request = randomId();
    return new Promise<T>((resolve, reject) => {
      const finish = () => {
        if (this.pending.get(id)?.request !== request) return false;
        this.pending.delete(id);
        clearTimeout(timer);
        return true;
      };
      const fail = (reason: string) => {
        if (!finish()) return;
        if (project) {
          this.send(id, { type: 'cancel', request });
          onCancel?.();
        }
        reject(new Error(reason));
      };
      const timer = setTimeout(() => fail(offline), project ? handoffLifetime : 12_000);
      this.pending.set(id, {
        request,
        fail,
        receive: (frame) =>
          receive(
            frame,
            (value) => {
              if (finish()) resolve(value);
            },
            fail,
          ),
      });
      if (!this.send(id, project ? { type: 'pull', request, project } : { type: 'list', request }))
        fail(offline);
    });
  }

  browse(id: string) {
    const items: Item[] = [];
    const seen = new Set<string>();
    return this.request<readonly Item[]>(id, undefined, (frame, done, fail) => {
      if (frame.type !== 'page' || items.length + frame.items.length > 100_000)
        return fail(unavailable);
      for (const item of frame.items) {
        if (seen.has(item.id)) return fail(unavailable);
        seen.add(item.id);
        items.push({ ...item, title: cleanDisplayText(item.title, 120) ?? '' });
      }
      if (!frame.more) done(items);
    });
  }

  async pull(id: string, project: string) {
    if (this.projects.existingLinked(project, id)) return project;
    let channel: string | undefined;
    return this.request<string>(
      id,
      project,
      (frame, done, fail) => {
        if (frame.type !== 'join' || channel) return fail(unavailable);
        try {
          const token = parseInvitation(frame.code, Date.now());
          const joined = this.projects.joinLinked(frame.code, project, id);
          // Only cancel a join we actually started. A busy room family rejects synchronously.
          channel = token.channel;
          void joined.then(
            () => done(project),
            () => fail(unavailable),
          );
        } catch {
          fail(unavailable);
        }
      },
      () => {
        if (channel) this.projects.cancelJoin(channel);
      },
    );
  }
}

export const linkedLibrary = new LinkedLibrary(deviceLinks, sharing);
