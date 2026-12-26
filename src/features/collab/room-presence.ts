import { equalityDeep } from 'lib0/function';
import type { Access } from './access';
import { roomFocus, type Message, type RoomFocus } from './protocol';
import { digest } from './replica';

export type { RoomFocus } from './protocol';
type Frame = Extract<Message, { type: 'presence' }>;
type Identity = { id: string; name: string };
type Peer = Identity & { focus: RoomFocus };
type Event = Identity & { action: string; at: number };
export type PresenceSnapshot = { peers: readonly Peer[]; events: readonly Event[] };
type Route = {
  peer: Identity;
  acceptsRelay: boolean;
  sendRelay: boolean;
  seen: Map<string, { seq: number; at: number }>;
};

const expiry = 15_000;
const recent = 5 * 60_000;
const maxRelayedPeers = 128;
const actions: Partial<Record<RoomFocus['activity'], string>> = {
  trimming: 'started trimming',
  captions: 'started editing captions',
  editing: 'started editing',
};

// A membership has different transport credentials on owner and Mac routes. Both
// hosts know the original member ID. Only a project-specific alias goes on the wire.
const alias = (project: string, member: string) => digest(project + ':' + member).slice(0, 32);

/** Live editor state is independent of the document, transfer progress and access list. */
export class RoomPresence {
  private routes = new Map<string, Route>();
  private latest = new Map<string, { peer: Peer; seq: number }>();
  private departures = new Map<string, number>();
  private listeners = new Set<() => void>();
  private snapshot: PresenceSnapshot = { peers: [], events: [] };
  private self?: string;
  private local: RoomFocus | null = null;
  private sequence = 0;
  private eventId = 0;
  private nextSend = 0;
  private trailing?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly send: (channel: string, frame: Frame) => void,
    private readonly now: () => number,
  ) {}

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private deliver(channel: string, frame: Frame) {
    try {
      this.send(channel, frame);
    } catch {
      // A missed position is replaced by the next sample. Never interrupt edit sync.
    }
  }

  setLocal = (focus: RoomFocus | null) => {
    const next = focus && roomFocus.safeParse(focus).data;
    if (next === undefined || equalityDeep(this.local, next)) return;
    const changedActivity = next?.activity !== this.local?.activity;
    this.local = next;
    if (!this.routes.size) return;
    const wait = this.nextSend - this.now();
    if (changedActivity || wait <= 0) this.broadcast();
    else this.trailing ??= setTimeout(() => this.broadcast(), wait);
  };

  private broadcast(only?: string) {
    if (!only) {
      clearTimeout(this.trailing);
      this.trailing = undefined;
    }
    this.nextSend = this.now() + 200;
    // Order samples from the same installation over parallel owner/Mac paths.
    // Receivers always use their own clock for expiry.
    this.sequence = Math.max(this.now(), this.sequence + 1);
    const frame: Frame = { type: 'presence', seq: this.sequence, focus: this.local };
    for (const channel of this.routes.keys())
      if (!only || channel === only) this.deliver(channel, frame);
  }

  open(
    { channel, role, name }: { channel: string; role: 'owner' | 'host' | 'editor'; name: string },
    access: Access,
  ) {
    const localRole = access.self?.role ?? 'owner';
    this.self = alias(access.id, access.self?.channel ?? access.owner.id);
    const grant = access.grants.find((g) => g.channel === channel);
    const member = role === 'owner' ? access.owner.id : (grant?.[role] ?? channel);
    const peer = {
      id: alias(access.id, member),
      name: role === 'owner' ? access.owner.name : name,
    };
    this.routes.set(channel, {
      peer,
      acceptsRelay: role === 'owner' || (role === 'host' && localRole === 'editor'),
      sendRelay: localRole === 'owner' || (localRole === 'host' && role === 'editor'),
      seen: new Map(),
    });
    if (this.local) this.broadcast(channel);
  }

  // Relay direct samples exactly once. Editors cannot supply a name or another
  // editor's identity. A linked Mac can relay even while its editor is closed.
  private relay(source: string, origin: NonNullable<Frame['origin']>, frame: Frame) {
    for (const [channel, route] of this.routes)
      if (route.sendRelay && channel !== source) this.deliver(channel, { ...frame, origin });
  }

  private depart(id: string, seq: number) {
    if (seq <= (this.departures.get(id) ?? -1)) return;
    // Keep the sequence after removing the marker. A copy of its last sample
    // can arrive on a slower route, even after the first connection closes.
    this.departures.delete(id);
    this.departures.set(id, seq);
    // Bound the retained IDs even if a relay keeps introducing new names.
    if (this.departures.size > maxRelayedPeers * this.routes.size)
      this.departures.delete(this.departures.keys().next().value!);
    for (const route of this.routes.values()) {
      const seen = route.seen.get(id);
      if (seen && seen.seq <= seq) route.seen.delete(id);
    }
  }

  receive(channel: string, frame: Frame) {
    const route = this.routes.get(channel);
    if (!route || (frame.origin && !route.acceptsRelay)) return;
    const { id, name } = frame.origin ?? route.peer;
    if (id === this.self || (frame.origin && id === route.peer.id)) return;
    const prior = route.seen.get(id);
    if (frame.focus) {
      if (frame.origin?.routeClosed || (prior && frame.seq <= prior.seq)) return;
      if (frame.seq <= (this.departures.get(id) ?? -1)) return;
      if (frame.origin && !prior && route.seen.size >= maxRelayedPeers) return;
      route.seen.set(id, { seq: frame.seq, at: this.now() });
      // A lagging secondary route keeps a person connected without moving their
      // marker backwards if the faster path drops.
      if ((this.latest.get(id)?.seq ?? -1) < frame.seq)
        this.latest.set(id, { peer: { id, name, focus: frame.focus }, seq: frame.seq });
    } else if (frame.origin?.routeClosed) {
      // A relay lost contact. Another connection can still carry this editor.
      if (prior && prior.seq <= frame.seq) route.seen.delete(id);
    } else this.depart(id, frame.seq);
    if (!frame.origin) this.relay(channel, route.peer, frame);
    this.publish();
  }

  close(channel: string) {
    const route = this.routes.get(channel);
    if (!route) return;
    this.routes.delete(channel);
    const direct = route.seen.get(route.peer.id);
    if (direct) {
      const origin = { ...route.peer, routeClosed: true as const };
      this.relay(channel, origin, { type: 'presence', seq: direct.seq, focus: null });
    }
    this.publish();
  }

  reset(keepLocal: boolean) {
    this.routes.clear();
    this.latest.clear();
    this.departures.clear();
    clearTimeout(this.trailing);
    this.trailing = undefined;
    if (!keepLocal) this.local = null;
    if (!this.snapshot.peers.length && !this.snapshot.events.length) return;
    this.snapshot = { peers: [], events: [] };
    this.listeners.forEach((listener) => listener());
  }

  // RoomFamily supplies a five-second tick, including when the position is stationary.
  tick() {
    if (this.local && this.routes.size && this.nextSend <= this.now()) this.broadcast();
    const cutoff = this.now() - expiry;
    for (const route of this.routes.values())
      for (const [id, state] of route.seen) if (state.at <= cutoff) route.seen.delete(id);
    this.publish();
  }

  private publish() {
    const now = this.now();
    const current = new Set<string>();
    for (const route of this.routes.values()) for (const id of route.seen.keys()) current.add(id);
    for (const id of this.latest.keys()) if (!current.has(id)) this.latest.delete(id);
    const peers = [...this.latest.values()].map((entry) => entry.peer);
    const events = this.snapshot.events.filter((event) => event.at > now - recent);
    if (events.length === this.snapshot.events.length && equalityDeep(peers, this.snapshot.peers))
      return;
    const record = (name: string, action: string) =>
      events.unshift({ id: String(++this.eventId), name, action, at: now });
    const previous = new Map(this.snapshot.peers.map((peer) => [peer.id, peer]));
    for (const { id, name } of this.snapshot.peers) if (!current.has(id)) record(name, 'left');
    for (const { id, name, focus } of peers) {
      const prior = previous.get(id);
      if (!prior) record(name, 'joined');
      else if (prior.focus.activity !== focus.activity) {
        const action = actions[focus.activity];
        if (action) record(name, action);
      }
    }
    this.snapshot = { peers, events: events.slice(0, 20) };
    this.listeners.forEach((listener) => listener());
  }
}
