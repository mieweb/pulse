import { parseInvitation, type Member } from './access';
import type { PulseDocument } from './document';
import type { NearbyTransport } from './nearby';
import { Room, type LinkedSelection, type RoomStore, type SharingState } from './room';

// Membership belongs to the installation, not the screen showing the project.
// Each document has one live writer, even while another timeline is on screen.
export class RoomFamily {
  private readonly projects = new Map<string, Room>();
  private readonly channels = new Map<string, Room>();
  private readonly listeners = new Set<() => void>();
  private selected?: Room;
  private pending?: Room;
  private active = true;
  private unsubscribe?: () => void;
  private timer?: ReturnType<typeof setInterval>;
  private libraryError: string | null = null;
  private snapshot: SharingState = { projects: [], current: null, joining: false, error: null };

  constructor(
    private readonly net: NearbyTransport,
    private readonly store: RoomStore,
    private readonly now = () => Date.now(),
  ) {}

  get available() {
    return this.net.available;
  }
  rooms = () => [...this.projects.values()];
  // Before Pulse saved an explicit preference, a device could have used
  // different names in different projects. Never guess between identities.
  membershipName = () => {
    let name = '';
    for (const room of this.projects.values()) {
      const local = room.localDisplayName?.trim();
      if (!local) continue;
      if (name && name !== local) return '';
      name = local;
    }
    return name;
  };
  get = (id: string) => this.projects.get(id);
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish = () => {
    const selected = this.selected?.getSnapshot();
    const projects: SharingState['projects'][number][] = [];
    for (const room of this.projects.values()) {
      const { current } = room.getSnapshot();
      if (current)
        projects.push({ id: current.id, title: current.revision.title, owner: current.owner });
    }
    this.snapshot = {
      projects,
      current: selected?.current ?? null,
      error: selected?.error ?? this.libraryError,
      joining: !!this.pending,
    };
    this.listeners.forEach((listener) => listener());
  };

  private create() {
    // A link can open a project before the first library scan finishes. Install
    // one listener before starting any channels, including first-time joins.
    if (!this.unsubscribe) {
      this.unsubscribe = this.net.subscribe((event) =>
        this.channels.get(event.channel)?.receive(event),
      );
      this.timer = setInterval(() => {
        for (const room of this.projects.values()) room.tick();
        this.pending?.tick();
      }, 5000);
    }
    // Native channels are process-wide. Never let a bad invitation or a colliding
    // route replace another project's connection or receive its frames.
    const room: Room = new Room(
      {
        start: (channel, secret, listen, media) => {
          const prior = this.channels.get(channel);
          if (prior && prior !== room) throw new Error('This connection is already in use.');
          this.net.start(channel, secret, listen, media);
          this.channels.set(channel, room);
        },
        stop: (channel) => {
          if (this.channels.get(channel) !== room) return;
          this.channels.delete(channel);
          this.net.stop(channel);
        },
        send: (channel, data) => {
          if (this.channels.get(channel) === room) this.net.send(channel, data);
        },
        receiveMedia: (channel, ...args) => {
          if (this.channels.get(channel) !== room || !this.net.receiveMedia) throw new Error();
          this.net.receiveMedia(channel, ...args);
        },
        sendMedia: (channel, ...args) => {
          if (this.channels.get(channel) !== room || !this.net.sendMedia) throw new Error();
          this.net.sendMedia(channel, ...args);
        },
      },
      this.store,
      this.now,
    );
    if (!this.active) room.setActive(false);
    return room;
  }

  private remember(room: Room) {
    const current = room.getSnapshot().current;
    if (!current || this.projects.has(current.id)) throw new Error('This Pulse is already open.');
    this.projects.set(current.id, room);
    room.subscribe(this.publish);
    return room;
  }

  private restore(id: string) {
    const loaded = this.get(id);
    if (loaded?.getSnapshot().current) return loaded;
    const access = this.store.access(id);
    if (!access) return;
    if (access.id !== id) throw new Error('The saved permissions belong to another Pulse.');
    const room = loaded ?? this.create();
    try {
      room.restore(access);
      return loaded ?? this.remember(room);
    } catch (error) {
      if (!loaded) room.dispose();
      throw error;
    }
  }

  start = async () => {
    if (!this.available) return;
    let damaged = false;
    try {
      for (const id of this.store.list()) {
        try {
          this.restore(id);
        } catch {
          damaged = true;
        }
      }
    } catch {
      damaged = true;
    }
    this.libraryError = damaged
      ? 'Some shared projects could not be opened. Their files have been retained.'
      : null;
    this.publish();
  };
  dispose() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    clearInterval(this.timer);
    this.pending?.dispose();
    this.pending = undefined;
    for (const room of this.projects.values()) room.dispose();
    this.projects.clear();
    this.selected = undefined;
    this.channels.clear();
    this.publish();
  }
  setActive = (active: boolean) => {
    if (active === this.active) return;
    this.active = active;
    for (const room of this.projects.values()) room.setActive(active);
    this.pending?.setActive(active);
  };
  open = async (id: string) => {
    const room = this.restore(id);
    if (!room) throw new Error('This device cannot open that shared Pulse.');
    this.selected = room;
    this.publish();
  };
  useNew = (doc: PulseDocument, select = true) => {
    if (this.get(doc.revision.id)) throw new Error('This Pulse is already open.');
    const room = this.create();
    room.useNew(doc);
    this.remember(room);
    if (select) this.selected = room;
    this.publish();
  };
  join = (
    code: string,
    display: string,
    expectedRole?: Member['role'],
    selection?: LinkedSelection,
  ) => {
    if (selection && this.pending) throw new Error('Another Pulse is already joining.');
    const token = parseInvitation(code, this.now());
    if (this.channels.has(token.channel)) throw new Error('Use this invitation on another device.');
    this.cancelJoin();
    const room = this.create();
    const attempt = room.join(token, display, expectedRole, selection);
    this.pending = room;
    this.publish();
    return attempt
      .then(() => {
        if (this.pending === room) this.selected = this.remember(room);
      })
      .finally(() => {
        if (this.pending === room) this.pending = undefined;
        const project = room.getSnapshot().current;
        if (!project || this.get(project.id) !== room) room.dispose();
        this.publish();
      });
  };
  cancelJoin = (reason?: string, channel?: string) => this.pending?.cancelJoin(reason, channel);

  private selectedRoom() {
    if (!this.selected) throw new Error('Open a shared Pulse first.');
    return this.selected;
  }
  setHosting = async (hosting: boolean) => this.selectedRoom().setHosting(hosting);
  invite = async (role: Member['role']) => this.selectedRoom().invite(role);
  revoke = async (channel: string) => this.selectedRoom().revoke(channel);
  endSharing = async () => this.selectedRoom().endSharing();
  leave = async () => this.selectedRoom().leave();
  edit = (...args: Parameters<Room['edit']>) => this.selectedRoom().edit(...args);
  mediaUri = (assetId: string) => this.selected?.mediaUri(assetId) ?? null;
}
