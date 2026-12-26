import {
  addMember,
  displayName,
  grantsFor,
  identifier,
  key,
  lease,
  makeInvitation,
  owned,
  randomId,
  type parseInvitation,
  withoutMember,
  type Access,
  type Key,
  type Member,
} from './access';
import type { Command, PulseDocument } from './document';
import { Inventory } from './inventory';
import { RoomPresence } from './room-presence';
import type { NearbyTransport, NearbyEvent } from './nearby';
import type { originals } from './originals';
import {
  checkRecordSize,
  checkRevision,
  decode,
  encode,
  OversizedUpdateError,
  parseMessage,
  parsePairing,
  wire,
  type Message,
  type Pairing,
} from './protocol';
import { digest, maxSeedBytes, type BeatInput, type Manifest } from './replica';
import { cutBounds } from './editor-metadata';

export type RoomStore = {
  access(id: string): Access | null;
  save(access: Access): void;
  open(id: string): PulseDocument;
  join(id: string, seed: Uint8Array, validate: (m: Manifest) => void): PulseDocument;
  list(): string[];
  media: typeof originals;
};

type Link = {
  channel: string;
  name: string;
  role: 'owner' | 'editor' | 'host';
  listen: boolean;
  expires?: number;
};
type Invitation = ReturnType<typeof makeInvitation> & {
  role: Member['role'];
  identified?: boolean;
  claimed?: boolean;
  allowed?: () => boolean;
};
type Session = {
  access: Access;
  doc: PulseDocument;
  revision: Manifest;
  history: Set<string>;
  assets: Set<string>;
};
// Request one frame at a time. Stop accumulating at 1 MiB (plus at most
// one bounded record), even if a whole inventory page is missing.
const batchBytes = 1024 * 1024;
const batchRecords = 1024;
const streamIdleMs = 60_000;
type Download = {
  channel: string;
  id: string;
  offset: number;
  total?: number;
  transfer?: string;
  deadline?: number;
};
type Connection = {
  binary: boolean;
  sending?: { id: string; transfer: string };
  inventory: Inventory;
  incoming?: { ids: string[]; updates: Uint8Array[]; bytes: number };
  lastSent?: string;
};
export type LinkedSelection = { project: string; owner: string };
type Joining = ReturnType<typeof parseInvitation> & {
  selection?: LinkedSelection;
  name: string;
  expectedRole?: Member['role'];
  identified?: Extract<Pairing, { type: 'identified' }>;
  failures: number;
  resolve: () => void;
  reject: (error: Error) => void;
};

export type SharingState = {
  projects: readonly { id: string; title: string; owner: string }[];
  current: null | {
    id: string;
    owner: string;
    role: 'owner' | 'host' | 'editor';
    host: string | null;
    hosting: boolean;
    left: boolean;
    recovered?: boolean;
    ownerConnected: boolean;
    status: string;
    activity?: 'Hosting' | 'Offline' | 'Syncing' | 'Synced';
    // Count unique originals. Only the active file has a known byte length.
    download?: {
      total: number;
      completed: number;
      active?: { received: number; total: number };
    };
    peers: readonly {
      channel: string;
      name: string;
      role: 'host' | 'editor';
      connected: boolean;
    }[];
    revision: Manifest;
    canUndo: boolean;
    canRedo: boolean;
  };
  joining: boolean;
  error: string | null;
};

// Transport connections are replaceable. Disk is the only source for the inventory and receipts.
// Every direct editor/host pair has a distinct credential, provisioned by the project owner.
export class Room {
  readonly presence = new RoomPresence(
    (channel, frame) => this.send(channel, frame),
    () => this.now(),
  );
  private session?: Session;
  private invitations = new Map<string, Invitation>();
  private joining?: Joining;
  private links = new Map<string, Link>();
  private connected = new Map<string, Connection>();
  private download?: Download;
  private nextProgressAt = 0;
  private unavailable = new Map<string, Set<string>>();
  private active = true;
  private renewal = 0;
  private snapshot: Omit<SharingState, 'projects'> = { current: null, joining: false, error: null };
  private listeners = new Set<() => void>();
  private retryAt?: number;
  private serial = Promise.resolve();
  constructor(
    private readonly net: Pick<
      NearbyTransport,
      'start' | 'stop' | 'send' | 'sendMedia' | 'receiveMedia'
    >,
    private readonly store: RoomStore,
    private readonly now = () => Date.now(),
  ) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  /** A rebuild can identify this member's own replay cursor without publishing a credential. */
  get localWriterId() {
    const { access } = this.require();
    if (access.legacyWriterId) return access.legacyWriterId;
    return access.self
      ? digest('writer/' + access.id + '/' + access.self.channel).slice(0, 32)
      : access.id;
  }
  /** Persist an existing editor's random ID before publishing its first checkpoint.
   * Changing the writer would also break Undo for deletions already in the room. */
  rememberWriter(writerId: string) {
    if (writerId === this.localWriterId) return;
    const session = this.require();
    if (session.access.legacyWriterId || session.access.left)
      throw new Error('The editor does not match the saved membership.');
    const access = { ...session.access, legacyWriterId: identifier.parse(writerId) };
    this.store.save(access);
    session.access = access;
  }
  get localDisplayName() {
    const access = this.session?.access;
    return access?.self?.name ?? access?.owner.name;
  }
  // Finish a disk commit or media hash before consuming this project's next frame.
  // A busy project must never block another project's transport.
  receive(event: NearbyEvent) {
    this.serial = this.serial
      .then(() => this.onEvent(event))
      .catch(() => this.failLink(event.channel));
  }
  dispose() {
    this.listeners.clear();
    this.setActive(false);
    this.cancelJoin();
  }
  private activeDownload() {
    const transfer = this.download;
    if (transfer && this.session?.assets.has(transfer.id) && this.authorized(transfer.channel))
      return { received: transfer.offset, total: transfer.total ?? 0 };
  }
  private notify(current: SharingState['current'], error = this.snapshot.error) {
    this.snapshot = { current, error, joining: !!this.joining };
    this.listeners.forEach((listener) => listener());
  }
  private publish(error: string | null = this.snapshot.error) {
    const s = this.session;
    let current: SharingState['current'] = null;
    if (s) {
      const { access, revision, doc } = s;
      const role = access.self?.role ?? 'owner';
      const connected = [...this.links.values()].filter((l) => this.authorized(l.channel));
      const host =
        connected.find((l) => l.role === 'owner') ?? connected.find((l) => l.role === 'host');
      const missing = [...s.assets].filter((id) => !this.store.media.has(access.id, id)).length;
      const waiting = revision.pending.length;
      const ready = connected.every((l) => {
        const peer = this.connected.get(l.channel)!;
        return (
          !peer.incoming &&
          peer.inventory.complete &&
          revision.history.every((id) => peer.inventory.ids.has(id))
        );
      });
      const syncing = waiting > 0 || !ready;
      const status = doc.recovered
        ? 'Recovered previous revision · Read only'
        : access.left
          ? 'Saved on this device · Sharing ended'
          : !connected.length
            ? access.hosting && this.active
              ? 'Hosting · Waiting for a nearby device'
              : 'Saved on this device · Waiting for a host'
            : syncing
              ? 'Saved on this device · Syncing edits'
              : missing
                ? `Edits synced · Waiting for ${missing} recording${missing === 1 ? '' : 's'}`
                : 'Edits synced with connected devices';
      current = {
        id: access.id,
        owner: access.owner.name,
        role,
        hosting: access.hosting,
        left: access.left,
        recovered: doc.recovered,
        ownerConnected: connected.some((l) => l.role === 'owner'),
        status,
        download:
          missing && !access.left
            ? {
                total: s.assets.size,
                completed: s.assets.size - missing,
                active: this.activeDownload(),
              }
            : undefined,
        activity: !connected.length
          ? access.hosting && this.active
            ? 'Hosting'
            : 'Offline'
          : syncing || missing
            ? 'Syncing'
            : 'Synced',
        host:
          access.hosting && this.active
            ? (access.self?.name ?? access.owner.name + '’s device')
            : (host?.name ?? null),
        peers: (access.self
          ? access.grants
              .filter((g) => g.expires > this.now())
              .map((g) => ({
                channel: g.channel,
                name: g.name,
                role: access.self?.role === 'host' ? ('editor' as const) : ('host' as const),
              }))
          : access.members
        ).map(({ channel, name, role }) => ({
          channel,
          name,
          role,
          connected: this.authorized(channel),
        })),
        revision,
        canUndo: doc.canUndo,
        canRedo: doc.canRedo,
      };
    }
    this.notify(current, error);
  }
  private resetLinks() {
    this.presence.reset(!this.active);
    for (const id of [...this.links.keys(), ...this.invitations.keys()]) this.net.stop(id);
    this.links.clear();
    this.connected.clear();
    this.invitations.clear();
    this.unavailable.clear();
    this.download = undefined;
    this.retryAt = undefined;
  }
  setActive = (active: boolean) => {
    this.active = active;
    if (!active) {
      // Keep outstanding invite credentials in memory while the owner is in the share sheet.
      const pending = new Map([...this.invitations].filter(([, v]) => !v.claimed));
      this.resetLinks();
      this.invitations = pending;
      if (this.joining) this.net.stop(this.joining.channel);
    } else {
      this.tick();
      this.configure();
      for (const invite of this.invitations.values()) this.reconnect(invite, true);
      if (this.joining) this.reconnect(this.joining, false);
    }
    this.publish();
  };
  private reconnect(k: Key, listen: boolean) {
    try {
      this.net.start(k.channel, k.secret, listen, this.links.has(k.channel));
    } catch {
      this.failLink(k.channel);
    }
  }
  private configure() {
    const a = this.session?.access;
    const wanted = new Map<string, Link & { secret: string }>();
    if (a && !a.left && this.active) {
      if (a.self) {
        wanted.set(a.self.channel, {
          ...a.self,
          role: 'owner',
          name: a.owner.name + '’s device',
          listen: false,
        });
        if (a.self.role === 'editor' || a.hosting) {
          for (const grant of a.grants) {
            if (grant.expires <= this.now()) continue;
            const listen = a.self.role === 'host';
            wanted.set(grant.channel, { ...grant, role: listen ? 'editor' : 'host', listen });
          }
        }
      } else if (a.hosting) {
        for (const member of a.members) wanted.set(member.channel, { ...member, listen: true });
      }
    }
    for (const channel of this.links.keys()) {
      if (!wanted.has(channel)) {
        this.net.stop(channel);
        this.links.delete(channel);
        this.disconnected(channel);
      }
    }
    for (const [channel, link] of wanted) {
      const start = !this.links.has(channel);
      this.links.set(channel, link);
      if (start) this.reconnect(link, link.listen);
    }
  }
  private disconnected(channel: string) {
    this.connected.delete(channel);
    this.presence.close(channel);
    this.unavailable.delete(channel);
    if (this.download?.channel === channel) this.download = undefined;
  }
  private retireLink(channel: string) {
    this.net.stop(channel);
    this.disconnected(channel);
    if (this.links.delete(channel)) this.retryAt = this.now() + 5000;
  }
  private failLink(channel: string) {
    if (this.joining?.channel === channel)
      return this.cancelJoin('Couldn’t join. Check the invitation and local network access.');
    this.retireLink(channel);
    if (this.invitations.delete(channel))
      return this.publish('This invitation has stopped working. Send a new invitation.');
    this.publish(
      'Sync paused on one connection. Check your network and available storage. Pulse will retry.',
    );
  }
  private activate(access: Access, doc: PulseDocument) {
    // Recovery is a view of a previous revision, never an instruction to write over
    // either file, send older data to peers or change the device's real membership.
    if (doc.recovered)
      access = { ...access, left: true, hosting: false, grants: [], members: [], pairs: [] };
    const revision = doc.revision;
    const assets = new Set(checkRevision(revision, access.id, access.owner));
    this.resetLinks();
    this.session = { access, doc, revision, history: new Set(revision.history), assets };
    this.configure();
    this.publish(null);
  }
  useNew = (doc: PulseDocument) => {
    const { id, owner } = doc.revision;
    if (!owner) throw new Error('The owner is missing.');
    const access = owned(id, owner);
    this.store.save(access);
    this.activate(access, doc);
  };
  restore(access: Access) {
    this.activate(access, this.store.open(access.id));
  }
  atHistory(history: readonly string[]): Manifest {
    return this.require().doc.atHistory(history);
  }
  planRestore(input: BeatInput, previous?: string, next?: string) {
    return this.require().doc.planRestore(input, previous, next);
  }
  earlierDeletions() {
    const { access, doc } = this.require();
    if (!this.active || access.left || access.self)
      throw new Error('Only the active owner can review earlier deletions.');
    return doc.earlierDeletions();
  }
  private require() {
    if (!this.session) throw new Error('Open a shared Pulse first.');
    if (this.session.doc.recovered) throw new Error('The recovered revision is read-only.');
    return this.session;
  }
  private replaceAccess(
    access: Access,
    departure?: { type: 'leave' | 'removed'; channels: string[] },
  ) {
    // A departure permanently detaches the recipient. Persist first and send
    // on the old channels before configure retires them. An unreachable peer
    // cannot roll back the saved permission or block closing the other links.
    const session = this.require();
    this.store.save(access);
    session.access = access;
    if (departure) {
      for (const channel of departure.channels) {
        try {
          this.send(channel, { type: departure.type });
        } catch {
          // The saved permission still applies on the next connection.
        }
      }
    }
    if (access.left) this.resetLinks();
    else {
      if (!access.hosting) {
        for (const channel of this.invitations.keys()) this.net.stop(channel);
        this.invitations.clear();
      }
      this.configure();
      // Revoking a source detaches its callbacks. An already connected peer
      // can resume the partial without waiting for a close event or another edit.
      this.fetchMedia();
    }
    this.publish(null);
  }
  setHosting = async (hosting: boolean) => {
    const { access } = this.require();
    if (access.left || access.self?.role === 'editor')
      throw new Error('Only an owner device can host.');
    this.replaceAccess({ ...access, hosting });
  };
  invite = async (role: Member['role'], allowed?: () => boolean) => {
    const { access, doc, revision } = this.require();
    if (access.self || !access.hosting || !this.active)
      throw new Error('Start hosting on the owner’s device first.');
    if (doc.update(revision.history[0]).length > maxSeedBytes)
      throw new Error('This project’s initial edit data is too large to share.');
    const invite = { ...makeInvitation(this.now()), role, allowed };
    this.net.start(invite.channel, invite.secret, true);
    this.invitations.set(invite.channel, invite);
    return invite.code;
  };
  cancelInvitation(code: string) {
    for (const [channel, invite] of this.invitations) {
      if (invite.code !== code || invite.claimed) continue;
      this.invitations.delete(channel);
      this.net.stop(channel);
      break;
    }
  }
  join = (
    token: ReturnType<typeof parseInvitation>,
    display: string,
    expectedRole?: Member['role'],
    selection?: LinkedSelection,
  ) => {
    const name = displayName(display);
    return new Promise<void>((resolve, reject) => {
      this.joining = { ...token, name, expectedRole, selection, failures: 0, resolve, reject };
      this.publish(null);
      if (this.active) this.reconnect(token, false);
    });
  };
  cancelJoin = (reason = 'Joining was cancelled.', channel?: string) => {
    const pending = this.joining;
    if (!pending || (channel && pending.channel !== channel)) return;
    this.joining = undefined;
    this.net.stop(pending.channel);
    pending.reject(new Error(reason));
    this.publish();
  };
  private pair(channel: string, frame: Pairing) {
    const pending = this.joining;
    if (pending?.channel === channel) {
      if (pending.expires <= this.now()) throw new Error();
      if (frame.type === 'identified') {
        if (pending.expectedRole && frame.role !== pending.expectedRole) throw new Error();
        if (pending.selection && pending.selection.project !== frame.project) throw new Error();
        if (pending.identified) {
          if (
            pending.identified.project !== frame.project ||
            pending.identified.role !== frame.role
          )
            throw new Error();
          return;
        }
      } else if (
        frame.type !== 'welcome' ||
        frame.project !== pending.identified?.project ||
        (pending.selection && frame.owner.id !== pending.selection.owner) ||
        frame.member.role !== pending.identified.role ||
        frame.member.name !== pending.name
      )
        throw new Error();
      // Check before claiming a private link or nearby offer, and again before saving access.
      if (this.store.access(frame.project))
        return this.cancelJoin('This Pulse is already on this device. Open it from your library.');
      if (frame.type === 'identified') {
        pending.identified = frame;
        return this.net.send(channel, wire({ type: 'join', name: pending.name }));
      }
      const doc = this.store.join(frame.project, decode(frame.seed), (m) =>
        checkRevision(m, frame.project, frame.owner),
      );
      const access = {
        ...owned(frame.project, frame.owner),
        self: frame.member,
        hosting: frame.member.role === 'host',
      };
      this.store.save(access);
      this.net.send(channel, wire({ type: 'accepted' }));
      this.joining = undefined;
      this.net.stop(channel);
      this.activate(access, doc);
      pending.resolve();
      return;
    }
    const invite = this.invitations.get(channel);
    if (!invite || invite.expires <= this.now()) return;
    if (frame.type === 'accepted' && invite.claimed) {
      this.net.stop(channel);
      this.invitations.delete(channel);
      return;
    }
    if (invite.claimed) return;
    // The permission may have changed since discovery or even since identification.
    if (invite.allowed && !invite.allowed()) return this.cancelInvitation(invite.code);
    // Older guests send a claim immediately. Return the challenge without issuing
    // a credential or consuming the invitation until this connection identifies.
    if (frame.type === 'identify' || (frame.type === 'join' && !invite.identified)) {
      invite.identified = frame.type === 'identify';
      const project = this.require().access.id;
      return this.net.send(channel, wire({ type: 'identified', project, role: invite.role }));
    }
    if (frame.type !== 'join') return;
    const { access, doc, revision } = this.require();
    const member = { ...key(), role: invite.role, name: displayName(frame.name) };
    const welcome = wire({
      type: 'welcome',
      member,
      owner: access.owner,
      project: access.id,
      seed: encode(doc.update(revision.history[0])),
    });
    invite.claimed = true;
    this.replaceAccess(addMember(access, member));
    this.net.send(channel, welcome);
    this.refreshRoutes();
  }
  private refreshRoutes() {
    const a = this.session?.access;
    if (!a || a.self || a.left) return;
    for (const channel of this.connected.keys()) this.routes(channel);
    this.renewal = this.now() + lease / 4;
  }
  private routes(channel: string) {
    const a = this.require().access;
    if (!a.self) this.send(channel, { type: 'routes', grants: grantsFor(a, channel, this.now()) });
  }
  revoke = async (channel: string) => {
    this.remove(channel);
  };
  private remove(channel: string) {
    const { access } = this.require();
    const next = withoutMember(access, channel);
    this.replaceAccess(next, { type: 'removed', channels: [channel] });
    this.refreshRoutes();
  }
  endSharing = async () => {
    const { access } = this.require();
    if (access.self) throw new Error('Only the owner can end sharing.');
    if (access.left) return;
    this.replaceAccess(
      { ...access, left: true, hosting: false, members: [], pairs: [], grants: [] },
      { type: 'removed', channels: access.members.map((member) => member.channel) },
    );
  };
  leave = async () => {
    const { access } = this.require();
    if (access.left) return;
    if (!access.self) throw new Error('Stop hosting or remove a device from Sharing.');
    this.detach(access.self.channel);
  };
  private detach(notifyOwner?: string) {
    const { access } = this.require();
    this.replaceAccess(
      {
        ...access,
        hosting: false,
        left: true,
        grants: [],
        self: access.self ? { ...access.self, ...key() } : null,
      },
      notifyOwner ? { type: 'leave', channels: [notifyOwner] } : undefined,
    );
  }
  tick() {
    const time = this.now();
    for (const [id, token] of this.invitations)
      if (token.expires <= time) {
        this.net.stop(id);
        this.invitations.delete(id);
      }
    if (this.joining && this.joining.expires <= time)
      this.cancelJoin('Invitation expired. Request a new one.');
    if (!this.active) return;
    // A responsive TCP link can still have a stalled application on the far end.
    if (this.download?.deadline !== undefined && this.download.deadline <= time) {
      this.retireLink(this.download.channel);
      this.fetchMedia();
      this.publish();
    }
    if (
      (this.retryAt !== undefined && this.retryAt <= time) ||
      [...this.links.values()].some((l) => l.expires && l.expires <= time)
    ) {
      this.retryAt = undefined;
      this.configure();
      this.fetchMedia();
      this.publish();
    }
    if (this.renewal <= time) this.refreshRoutes();
    this.presence.tick();
  }
  // The cleanup timer may run late, especially after the app has been suspended.
  private authorized(channel: string) {
    const link = this.links.get(channel);
    return (
      !!link &&
      this.connected.has(channel) &&
      (link.expires === undefined || link.expires > this.now())
    );
  }
  private send(channel: string, message: Message) {
    if (this.authorized(channel))
      this.net.send(channel, wire({ project: this.require().access.id, message }));
  }
  private offer(channel: string) {
    const frame = this.connected.get(channel)?.inventory.offer(this.require().revision.history);
    if (frame) this.send(channel, frame);
  }
  private announce(except?: string) {
    for (const channel of this.connected.keys()) if (channel !== except) this.offer(channel);
  }
  private commit(command: Command, media: string[] = [], sender?: Link['role']) {
    const s = this.require();
    try {
      s.doc.commit(
        command,
        media,
        (revision) => {
          // Editors may receive the owner's opt-in through an authorized Mac.
          // The owner's own document never accepts a remote opt-in.
          if (
            command[0] === 'receive' &&
            !s.revision.activity &&
            revision.activity &&
            (!s.access.self || (sender !== 'owner' && sender !== 'host'))
          )
            throw new Error('Only the owner can enable shared history.');
          checkRevision(revision, s.access.id, s.access.owner);
        },
        (bytes) => checkRecordSize(bytes, command[0] === 'applyEditor'),
      );
      s.revision = s.doc.revision;
      s.history = new Set(s.revision.history);
      s.assets = new Set(checkRevision(s.revision, s.access.id, s.access.owner));
      // A native stream continues independently of JS. Retire the socket if
      // the revision drops its asset so no further bytes can be queued.
      for (const [channel, peer] of this.connected) {
        if (
          (peer.sending && !s.assets.has(peer.sending.id)) ||
          (this.download?.channel === channel && peer.binary && !s.assets.has(this.download.id))
        ) {
          this.retireLink(channel);
        }
      }
    } catch (error) {
      // A failed write poisons the mutable session. A size rejection happens
      // before any disk write, so an unchanged reopen can keep its live links.
      try {
        const doc = this.store.open(s.access.id);
        if (
          error instanceof OversizedUpdateError &&
          !doc.recovered &&
          doc.revision.revision === s.revision.revision
        )
          s.doc = doc;
        else this.activate(s.access, doc);
      } catch {
        this.resetLinks();
        this.session = undefined;
      }
      if (error instanceof OversizedUpdateError) {
        // The editor sync pass owns its error. Undo can restore the exact old
        // draft, clearing that error without issuing another room command.
        this.publish(command[0] === 'applyEditor' ? null : error.message);
      } else this.publish('Couldn’t save the change. Check the local copy before retrying.');
      throw error;
    }
  }
  edit = (
    command: Exclude<Command, ['receive' | 'acknowledge' | 'compact', ...unknown[]]>,
    media: string[] = [],
  ) => {
    const { revision, access } = this.require();
    if (access.left) throw new Error('You left this project. Make a local draft to edit it.');
    if (command[0] === 'enableHistory') {
      if (access.self) throw new Error('Only the owner can enable shared history.');
      if (revision.activity) throw new Error('This Pulse already shares its history.');
    }
    if (command[0] === 'trim') {
      const beat = revision.beats.find((b) => b.id === command[1]);
      if (!beat) throw new Error('The beat is no longer in this Pulse.');
      const bounds = cutBounds(beat.editor, beat.sourceDurationMs);
      if (
        bounds.locked ||
        command[2] < bounds.startMs ||
        command[3] > bounds.endMs ||
        command[2] >= command[3]
      )
        throw new Error('Choose a range within the editable part of this recording.');
    }
    this.commit(command, media);
    this.announce();
    this.fetchMedia();
    this.publish(null);
  };
  mediaUri = (assetId: string) => {
    const s = this.session;
    return s?.assets.has(assetId) && this.store.media.has(s.access.id, assetId)
      ? this.store.media.uri(s.access.id, assetId)
      : null;
  };
  private async onEvent(event: NearbyEvent) {
    const { channel, type, data } = event;
    if (!this.active) return;
    if (this.invitations.has(channel) || this.joining?.channel === channel) {
      if (type === 'open') {
        const invite = this.invitations.get(channel);
        if (invite) invite.identified = false;
        if (this.joining?.channel === channel) {
          this.joining.identified = undefined;
          this.net.send(channel, wire({ type: 'identify' }));
        }
      }
      if (type === 'message' && data) this.pair(channel, parsePairing(data));
      // The native browser retries across interfaces. A temporary failure during
      // discovery (including the local network prompt) must not consume the code.
      if (type === 'error' && this.joining?.channel === channel && ++this.joining.failures >= 5)
        this.failLink(channel);
      return;
    }
    const link = this.links.get(channel);
    if (!link || (link.expires && link.expires <= this.now())) return;
    if (type === 'close' || type === 'error') {
      this.disconnected(channel);
      this.fetchMedia();
      this.publish(
        // A suspended phone is normal. A working Mac connection is enough to sync.
        type === 'error' && link.listen && !this.connected.size
          ? 'Hosting interrupted. Check Local Network access.'
          : null,
      );
      return;
    }
    const { access } = this.require();
    if (type === 'open') {
      this.disconnected(channel);
      this.connected.set(channel, { inventory: new Inventory(), binary: event.binary === '1' });
      this.routes(channel);
      this.offer(channel);
      if (event.presence === '1') this.presence.open(link, access);
      this.publish(null);
      return;
    }
    const peer = this.connected.get(channel);
    if (!peer) return;
    if (type === 'sent') {
      if (peer.sending && peer.sending.transfer === event.transfer) peer.sending = undefined;
      return;
    }
    if (type === 'progress' || type === 'received') {
      const download = this.download;
      if (
        !download?.transfer ||
        download.transfer !== event.transfer ||
        download.channel !== channel ||
        !download.total
      )
        return;
      const offset = Number(event.offset);
      if (!Number.isSafeInteger(offset) || offset < download.offset || offset > download.total)
        throw new Error('Invalid recording offset.');
      download.offset = offset;
      if (type === 'progress') {
        download.deadline = this.now() + streamIdleMs;
        return this.reportProgress();
      }
      download.deadline = undefined; // Local verification isn't a network stall.
      if (offset !== download.total) throw new Error('Incomplete recording transfer.');
      const current = () => this.isCurrent(download);
      await this.store.media.finish(access.id, download.id, download.total, current);
      if (current()) {
        this.recordingReady(download);
        this.fetchMedia();
        this.publish();
      }
      return;
    }
    if (type === 'message' && data) {
      const message = parseMessage(access.id, data);
      if (message) await this.handle(link, message);
    }
  }
  private async handle(link: Link, frame: Message) {
    const { channel } = link;
    const peer = this.connected.get(channel)!;
    const s = this.require();
    const { access } = s;
    switch (frame.type) {
      case 'presence':
        this.presence.receive(channel, frame);
        return;
      case 'routes': {
        const self = access.self;
        if (
          !self ||
          self.channel !== channel ||
          frame.grants.some(
            (g) =>
              (self.role === 'editor' ? g.editor : g.host) !== channel ||
              g.expires > this.now() + lease + 60_000,
          )
        )
          throw new Error();
        this.replaceAccess({ ...access, grants: frame.grants });
        break;
      }
      case 'leave':
        if (!access.self) this.remove(channel);
        break;
      case 'removed':
        if (access.self?.channel === channel) this.detach();
        break;
      case 'have': {
        peer.inventory.accept(frame);
        // If a receipt was lost the next authenticated inventory proves the other device
        // reopened those exact bytes. Never acknowledge a sequence number or an entire batch.
        this.applyReceipts(peer);
        this.fetchRecord(channel, peer);
        break;
      }
      case 'pageRead':
        peer.inventory.resume(frame.offset);
        this.offer(channel);
        return;
      case 'want':
        if (!s.history.has(frame.id)) throw new Error();
        peer.lastSent = frame.id;
        this.send(channel, { type: 'record', id: frame.id, bytes: encode(s.doc.update(frame.id)) });
        return;
      case 'record': {
        const batch = peer.incoming;
        if (!batch || batch.ids[batch.updates.length] !== frame.id) throw new Error();
        const bytes = decode(frame.bytes);
        if (digest(bytes) !== frame.id) throw new Error();
        batch.updates.push(bytes);
        batch.bytes += bytes.byteLength;
        const next = batch.ids[batch.updates.length];
        if (next && batch.bytes < batchBytes) {
          this.send(channel, { type: 'want', id: next });
          return;
        }
        // A concurrent host can have supplied some records in the meantime.
        // Only a successful publication may advance the page or send receipts.
        const missing = batch.updates.filter((_, i) => !s.history.has(batch.ids[i]));
        if (missing.length) {
          this.commit(['receive', ...missing], [], link.role);
          this.announce(channel);
        }
        peer.incoming = undefined;
        for (const id of batch.ids.slice(0, batch.updates.length))
          this.send(channel, { type: 'saved', id });
        this.fetchRecord(channel, peer);
        break;
      }
      case 'saved':
        if (!s.history.has(frame.id)) throw new Error();
        peer.inventory.ids.add(frame.id);
        // Requests and receipts are ordered. The last requested ID ends a
        // burst, but only explicitly proven IDs may leave the durable outbox.
        if (peer.lastSent && frame.id !== peer.lastSent) return;
        peer.lastSent = undefined;
        this.applyReceipts(peer);
        break;
      case 'streamInfo': {
        if (!peer.binary) throw new Error('Media protocol not negotiated.');
        const total = s.assets.has(frame.id) && this.store.media.size(access.id, frame.id);
        this.send(
          channel,
          total ? { type: 'streamSize', id: frame.id, total } : { type: 'absent', id: frame.id },
        );
        return;
      }
      case 'streamSize': {
        const download = this.download;
        if (
          !peer.binary ||
          download?.channel !== channel ||
          download.id !== frame.id ||
          download.total
        )
          throw new Error('Unexpected recording size.');
        if (!s.assets.has(frame.id)) {
          this.download = undefined;
          break;
        }
        download.deadline = undefined;
        const current = () => this.isCurrent(download);
        const part = await this.store.media.prepare(access.id, frame.id, frame.total, current);
        if (!current()) return;
        if (!part) {
          this.recordingReady(download);
          break;
        }
        if (!this.net.receiveMedia) throw new Error('Missing native receiver.');
        const transfer = randomId();
        download.offset = part.offset;
        download.total = frame.total;
        download.transfer = transfer;
        download.deadline = this.now() + streamIdleMs;
        // Install the bounded native writer before the peer can send any bytes.
        this.net.receiveMedia(
          channel,
          transfer,
          part.uri,
          String(part.offset),
          String(frame.total),
        );
        this.send(channel, { type: 'streamRead', id: frame.id, transfer, offset: part.offset });
        this.reportProgress();
        return;
      }
      case 'streamRead': {
        // Recheck access and the referenced asset at the actual start of the stream.
        if (!peer.binary || !this.net.sendMedia || peer.sending || !s.assets.has(frame.id))
          throw new Error('Unexpected recording request.');
        const total = this.store.media.size(access.id, frame.id);
        if (frame.offset >= total) throw new Error('Invalid recording offset.');
        peer.sending = { id: frame.id, transfer: frame.transfer };
        this.net.sendMedia(
          channel,
          frame.transfer,
          this.store.media.uri(access.id, frame.id),
          String(frame.offset),
          String(total),
          String(link.expires ?? 0),
        );
        return;
      }
      case 'read': {
        if (peer.binary) throw new Error('Expected binary media.');
        const part = s.assets.has(frame.id)
          ? this.store.media.read(access.id, frame.id, frame.offset)
          : null;
        this.send(
          channel,
          part
            ? {
                type: 'chunk',
                id: frame.id,
                offset: frame.offset,
                total: part.total,
                bytes: encode(part.bytes),
              }
            : { type: 'absent', id: frame.id },
        );
        return;
      }
      case 'absent':
        if (this.download?.channel !== channel || this.download.id !== frame.id) return;
        if (this.download.transfer) throw new Error('Recording stream interrupted.');
        this.download = undefined;
        if (!this.unavailable.has(channel)) this.unavailable.set(channel, new Set());
        this.unavailable.get(channel)!.add(frame.id);
        break;
      case 'available':
        this.unavailable.get(channel)?.delete(frame.id);
        break;
      case 'chunk': {
        if (peer.binary) throw new Error('Expected binary media.');
        const transfer = this.download;
        if (
          !transfer ||
          transfer.channel !== channel ||
          transfer.id !== frame.id ||
          transfer.offset !== frame.offset ||
          (transfer.total !== undefined && transfer.total !== frame.total)
        )
          throw new Error();
        if (!s.assets.has(frame.id)) {
          this.download = undefined;
          break;
        }
        const done = await this.store.media.write(
          access.id,
          frame.id,
          frame.offset,
          frame.total,
          decode(frame.bytes),
        );
        if (this.session !== s || this.download !== transfer) return;
        if (!done) {
          this.download = {
            ...transfer,
            offset: this.store.media.offset(access.id, frame.id),
            total: frame.total,
          };
          this.send(channel, { type: 'read', id: frame.id, offset: this.download.offset });
          // The probe may resume a saved prefix. Report that offset immediately, then
          // update only the byte counters without rescanning files or projecting edits.
          const now = this.now();
          if (transfer.total === undefined || now >= this.nextProgressAt) {
            this.nextProgressAt = now + 200;
            this.reportProgress();
          }
          return;
        }
        this.recordingReady(transfer);
        break;
      }
    }
    this.fetchMedia();
    this.publish();
  }
  private isCurrent(download: Download) {
    return (
      this.download === download &&
      this.authorized(download.channel) &&
      !!this.session?.assets.has(download.id)
    );
  }
  private reportProgress() {
    const { current } = this.snapshot;
    if (current?.download)
      this.notify({ ...current, download: { ...current.download, active: this.activeDownload() } });
  }
  private recordingReady(download: Download) {
    this.download = undefined;
    // Sync the verified original before advertising it to another peer. No new edit.
    this.commit(['acknowledge', []], ['media/' + download.id]);
    for (const other of this.connected.keys())
      if (other !== download.channel) this.send(other, { type: 'available', id: download.id });
  }
  private applyReceipts(peer: Connection) {
    const persisted = this.require().revision.pending.filter((id) => peer.inventory.ids.has(id));
    if (persisted.length) this.commit(['acknowledge', persisted]);
  }
  private fetchRecord(channel: string, peer: Connection) {
    if (peer.incoming || !this.authorized(channel)) return;
    const { history } = this.require();
    const ids: string[] = [];
    for (const id of peer.inventory.ids) {
      if (history.has(id)) continue;
      ids.push(id);
      if (ids.length === batchRecords) break;
    }
    if (ids.length) {
      peer.incoming = { ids, updates: [], bytes: 0 };
      this.send(channel, { type: 'want', id: ids[0] });
      return;
    }
    const receipt = peer.inventory.finishPage();
    if (receipt) this.send(channel, receipt);
  }
  private fetchMedia() {
    const session = this.session;
    if (!session || this.download) return;
    for (const id of session.assets) {
      if (this.store.media.has(session.access.id, id)) continue;
      for (const [channel, peer] of this.connected) {
        if (
          !this.authorized(channel) ||
          !peer.inventory.complete ||
          peer.incoming ||
          this.unavailable.get(channel)?.has(id)
        )
          continue;
        // Learn the size even after a crash between the final write and publication.
        this.download = {
          id,
          offset: 0,
          channel,
          deadline: peer.binary ? this.now() + streamIdleMs : undefined,
        };
        this.send(
          channel,
          peer.binary ? { type: 'streamInfo', id } : { type: 'read', id, offset: 0 },
        );
        return;
      }
    }
  }
}
