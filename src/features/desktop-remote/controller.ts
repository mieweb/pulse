import type { ClipAnchor } from '@/core/clip-anchor';
import type { LinkedCapture } from '@/features/collab/linked-capture';

import { isLanEndpoint, type DesktopAddress, type DesktopInvite } from './invitation';

export type MacAudio = 'microphone' | 'system' | 'off';
export type AudioWarning = 'missing' | 'silent' | 'quiet' | 'unchecked';
const macSource = (value: unknown): MacAudio | undefined =>
  value === 'microphone' || value === 'system' || value === 'off' ? value : undefined;

export type RemoteTake = {
  id: string;
  draft: string;
  imported: boolean;
  phoneMic: boolean;
  macAudio?: MacAudio;
  audioWarning?: AudioWarning;
  /** Frozen when + opens the Mac. Earlier and standalone takes append as before. */
  anchor?: ClipAnchor;
};
type Target = {
  draft: string | null;
  take: RemoteTake | null;
  preferPhoneMic?: boolean;
};
type Grant = DesktopAddress & { token: string };
export type MacDevice = ReturnType<LinkedCapture['getSnapshot']>[number];
type LinkedMac = Pick<MacDevice, 'id' | 'name' | 'link'>;
export type LinkedSession = Target & { linked: LinkedMac };
export type PairedDesktop = (Grant & Target & { linked?: never }) | LinkedSession;
type LinkedPorts = Pick<LinkedCapture, 'getSnapshot' | 'subscribe' | 'request'> & {
  loadPending(): Promise<LinkedSession | null>;
  savePending(session: LinkedSession | null): Promise<void>;
};

function identity(session: PairedDesktop | null) {
  return session?.linked ? session.linked.link : session?.token;
}
export type RemoteAction =
  'pair' | 'preview' | 'probe' | 'heartbeat' | 'start' | 'stop' | 'clip' | 'ack' | 'disconnect';

export type RemotePorts = {
  linked?: LinkedPorts;
  request(
    address: DesktopAddress,
    action: RemoteAction,
    credential: string,
    take?: string,
    phoneMic?: boolean,
  ): Promise<string>;
  discover(pin: string): Promise<{ host: string; port: number } | null>;
  load(): Promise<PairedDesktop | null>;
  save(session: PairedDesktop | null): Promise<void>;
  id(): string;
  ensureDraft(draft: string | null): Promise<string>;
  wasImported(id: string): Promise<boolean>;
  importClip(file: string, take: RemoteTake): Promise<AudioWarning | void>;
  removeTemp(file: string): void;
  startNarration(id: string): Promise<void>;
  stopNarration(id: string): Promise<void> | void;
  markVideoStart(id: string): Promise<void> | void;
  clearNarration(id: string): Promise<void> | void;
};

type Phase =
  | 'loading'
  | 'choosing'
  | 'unavailable'
  | 'unpaired'
  | 'pairing'
  | 'reconnecting'
  | 'revoked'
  | 'ready'
  | 'starting'
  | 'recording'
  | 'saving'
  | 'pending'
  | 'disconnecting';
type Snapshot = {
  phase: Phase;
  message: string;
  session: PairedDesktop | null;
  added?: RemoteTake;
  macAudio?: MacAudio;
};
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Connection interrupted.';

export class RemoteController {
  private state: Snapshot = { phase: 'loading', message: '', session: null };
  private listeners = new Set<() => void>();
  private loaded?: Promise<void>;
  private paired: PairedDesktop | null = null;
  private grant?: Grant;
  private generation = 0;
  private unsubscribe?: () => void;
  private writes = Promise.resolve();
  private released = false;
  private audioStart?: Promise<void>;
  private audioStop?: Promise<void>;
  private cancelPair = false;
  private pinging = false;
  private active = false;
  constructor(private ports: RemotePorts) {}
  snapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private publish(phase: Phase, message = '', session = this.state.session, added?: RemoteTake) {
    if (session?.linked) {
      if (!this.active && (phase === 'ready' || phase === 'pending')) this.dropGrant();
      if (phase === 'ready' && !this.grant) phase = 'reconnecting';
    }
    const macAudio =
      identity(session) === identity(this.state.session) ? this.state.macAudio : undefined;
    this.state = { phase, message, session, added, macAudio };
    this.listeners.forEach((fn) => fn());
  }
  load() {
    return (this.loaded ??= Promise.all([this.ports.load(), this.ports.linked?.loadPending()]).then(
      ([paired, pending]) => {
        this.paired = paired;
        const session = paired?.take ? paired : pending?.take ? pending : paired;
        this.publish(
          session?.take ? 'pending' : session ? 'reconnecting' : 'unpaired',
          '',
          session,
        );
      },
      (error) => {
        this.loaded = undefined;
        this.publish('unavailable', messageOf(error));
      },
    ));
  }

  get hasPairing() {
    return !!this.paired;
  }

  // QR trust and My Devices are independent. Never replace a pending take's
  // destination or retry it against a different link, even to the same Mac.
  select(source: 'auto' | 'qr' | 'choose' | LinkedMac) {
    if (
      this.state.session?.take ||
      !['ready', 'reconnecting', 'unpaired', 'revoked', 'choosing'].includes(this.state.phase)
    )
      return;
    this.dropGrant();
    if (source === 'auto') {
      const devices = this.ports.linked?.getSnapshot() ?? [];
      const live = devices.filter((peer) => peer.connected && peer.enabled);
      const choices = live.length ? live : devices;
      source =
        !choices.length || (this.paired && !live.length)
          ? 'qr'
          : choices.length === 1 && !this.paired
            ? choices[0]
            : 'choose';
    }
    if (source === 'choose') return this.publish('choosing', '', null);
    if (source === 'qr') {
      this.publish(this.paired ? 'reconnecting' : 'unpaired', '', this.paired);
    } else {
      const { id, name, link } = source;
      const previous = this.state.session;
      const session =
        previous?.linked?.link === link
          ? previous
          : { linked: { id, name, link }, draft: null, take: null };
      this.publish('reconnecting', '', session);
    }
    if (this.active) void this.heartbeat();
  }

  private dropGrant() {
    this.grant = undefined;
    this.generation++;
  }

  private linkError(mac: LinkedMac) {
    const peer = this.ports.linked
      ?.getSnapshot()
      .find((p) => p.id === mac.id && p.link === mac.link);
    if (!peer) return 'This link is unavailable. Check My Devices on both devices.';
    if (!peer.connected) return 'Open Pulse Desktop on the same local network.';
    if (!peer.enabled) return 'Turn on Remote recording for this device in My Devices on the Mac.';
  }

  private linksChanged = () => {
    const mac = this.state.session?.linked;
    if (!mac) return;
    const error = this.linkError(mac);
    if (!error) {
      if (!this.grant) void this.heartbeat();
      return;
    }
    this.dropGrant();
    this.release();
    if (this.state.phase === 'ready' || this.state.phase === 'reconnecting')
      this.publish('reconnecting', error);
    else if (this.state.phase === 'pending') this.publish('pending', error);
  };

  private async persist(session: PairedDesktop | null, previous?: PairedDesktop) {
    // A rediscovered address can be saved just as the user chooses Forget.
    // Keep secure storage changes ordered so the last action wins.
    const personal = session ? !!session.linked : !!this.state.session?.linked;
    const write = this.writes.then(() =>
      personal
        ? this.ports.linked!.savePending(session?.linked && session.take ? session : null)
        : this.ports.save(session),
    );
    this.writes = write.catch(() => {});
    await write;
    if (!personal) this.paired = session;
    // Saving a changed QR address may race a switch to a personal Mac.
    if (previous && this.state.session !== previous) return;
    this.publish(this.state.phase, this.state.message, session);
  }
  private async send(action: RemoteAction, take?: string, phoneMic = false) {
    const s = this.state.session;
    if (!s) throw new Error('Open the pairing code on your Mac.');
    if (s.linked) {
      const error = this.linkError(s.linked);
      if (error || !this.grant) throw new Error(error ?? 'Reconnecting to your Mac…');
      return this.ports.request(this.grant, action, this.grant.token, take, phoneMic);
    }
    return this.ports.request(s, action, s.token, take, phoneMic);
  }
  // A preview never arms the shutter, renews a recording lease or starts discovery.
  async preview() {
    const { session, phase } = this.state;
    if (!this.active || !session || !['ready', 'recording', 'starting'].includes(phase))
      return null;
    const generation = this.generation;
    const frame = await this.send('preview');
    if (
      !this.active ||
      generation !== this.generation ||
      identity(session) !== identity(this.state.session) ||
      !['ready', 'recording', 'starting'].includes(this.state.phase)
    )
      return null;
    return frame;
  }
  async pair(invite: DesktopInvite) {
    if (this.state.phase !== 'unpaired') return;
    this.cancelPair = false;
    this.publish('pairing', 'Approve this phone on the Mac.');
    try {
      const { invite: secret, ...address } = invite;
      const raw = await this.ports.request(address, 'pair', secret);
      const { token, version } = JSON.parse(raw);
      if (version !== undefined && version !== 1)
        throw new Error('Update Pulse to pair with this Mac.');
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{24,256}$/.test(token))
        throw new Error('Invalid pairing response.');
      const session = { ...address, token, draft: null, take: null };
      try {
        if (!this.cancelPair) await this.persist(session);
        if (!this.cancelPair) {
          this.publish('ready');
          return;
        }
        if (this.state.session) await this.persist(null);
      } finally {
        if (this.cancelPair || this.state.session !== session)
          await this.ports.request(address, 'disconnect', token).catch(() => {});
      }
      this.publish('unpaired');
    } catch (error) {
      this.publish('unpaired', this.cancelPair ? '' : messageOf(error));
    }
  }
  setActive(active: boolean) {
    this.active = active;
    if (!active) {
      this.unsubscribe?.();
      this.unsubscribe = undefined;
      if (this.state.phase === 'pairing') this.cancelPair = true;
      this.release();
      if (this.state.phase === 'ready') this.publish('reconnecting');
      // A Stop and an in-flight import may still need the active grant.
      if (!['starting', 'saving'].includes(this.state.phase)) this.dropGrant();
      return;
    }
    this.unsubscribe ??= this.ports.linked?.subscribe(this.linksChanged);
    return this.heartbeat();
  }

  private async ping(session: PairedDesktop) {
    // A retry must never renew the recording watchdog, even if the user
    // presses Retry while we're waiting for the private channel's reply.
    const action = this.state.phase === 'pending' ? 'probe' : 'heartbeat';
    const check = async (address: Grant) => {
      const raw = await this.ports.request(address, action, address.token);
      const status = JSON.parse(raw);
      if (status?.revoked !== true && status?.ok !== true) throw new Error('Invalid Mac status.');
      return status;
    };
    if (session.linked) {
      const reason = this.linkError(session.linked);
      if (reason) throw new Error(reason);
      if (!this.grant) {
        if (this.state.phase === 'starting' || this.state.phase === 'recording') return;
        const generation = this.generation;
        const grant = await this.ports.linked!.request(session.linked.id);
        if (
          !this.active ||
          generation !== this.generation ||
          this.state.session !== session ||
          this.linkError(session.linked)
        )
          return;
        this.grant = grant;
      }
      return check(this.grant);
    }
    // For a QR pairing, Bonjour is only an address hint. Keep the original
    // pin and remember a move only after an authenticated reply.
    try {
      return await check(session);
    } catch (error) {
      if (
        this.state.session !== session ||
        !this.active ||
        !['ready', 'reconnecting', 'pending'].includes(this.state.phase)
      )
        throw error;
      if (this.state.phase === 'ready') this.publish('reconnecting');
      const found = await this.ports.discover(session.pin);
      if (
        !found ||
        !isLanEndpoint(found.host, found.port) ||
        (found.host === session.host && found.port === session.port) ||
        !this.active ||
        this.state.session !== session ||
        !['reconnecting', 'pending'].includes(this.state.phase)
      )
        throw error;
      const moved = { ...session, host: found.host, port: found.port };
      const status = await check(moved);
      if (
        status.ok === true &&
        this.active &&
        this.state.session === session &&
        ['reconnecting', 'pending'].includes(this.state.phase)
      ) {
        await this.persist(moved, session);
      }
      return status;
    }
  }

  async heartbeat() {
    const { session, phase } = this.state;
    if (
      this.pinging ||
      !this.active ||
      !session ||
      !['ready', 'reconnecting', 'pending', 'starting', 'recording'].includes(phase)
    )
      return;
    this.pinging = true;
    const generation = this.generation;
    const opening = session.linked && !this.grant;
    try {
      const status = await this.ping(session);
      if (
        !status ||
        !this.active ||
        generation !== this.generation ||
        identity(this.state.session) !== identity(session)
      )
        return;
      if (session.linked && status.revoked === true) throw new Error('Reconnecting to your Mac…');
      if (status.revoked === true) {
        this.release();
        if (['ready', 'reconnecting', 'pending'].includes(this.state.phase))
          this.publish('revoked');
        return;
      }
      const macAudio = macSource(status.audioSource);
      if (this.state.macAudio !== macAudio) {
        this.state = { ...this.state, macAudio };
        this.listeners.forEach((fn) => fn());
      }
      if (opening && this.state.phase === 'pending' && session.take)
        this.publish('pending', 'Mac connected. Retry the transfer to finish.');
      if (this.state.phase === 'reconnecting') {
        // Discard may have happened while offline. The Mac can still be holding
        // that transfer, but we have no local project or narration to restore.
        if (session.linked && status.readyTakeId && !session.take) {
          this.publish('pending');
          return;
        }
        this.publish('ready');
      }
      const currentTake = this.state.session?.take;
      if (currentTake && currentTake.id === status.readyTakeId) {
        // The desktop's Stop and recording watchdog both finalize the Mac take.
        this.release();
      }
    } catch (error) {
      if (
        this.active &&
        generation === this.generation &&
        identity(this.state.session) === identity(session)
      ) {
        this.release();
        if (session.linked) this.dropGrant();
        if (this.state.phase === 'ready' || this.state.phase === 'reconnecting')
          this.publish(
            'reconnecting',
            session.linked
              ? messageOf(error)
              : 'Open Pulse Desktop on the same local network. Check that remote control is enabled on the Mac.',
          );
        else if (session.linked && this.state.phase === 'pending')
          this.publish('pending', messageOf(error));
      }
    } finally {
      this.pinging = false;
    }
  }
  private stopAudio(id: string) {
    // A short hold may be released while AVAudioRecorder is still opening.
    return (this.audioStop ??= Promise.resolve(this.audioStart).then(() =>
      this.ports.stopNarration(id),
    ));
  }
  async start(draft: string | null, phoneMic = false, anchor?: ClipAnchor) {
    const s = this.state.session;
    if (!s || !this.active || this.state.phase !== 'ready') return;
    if (s.linked && (!this.grant || this.linkError(s.linked))) {
      this.publish('reconnecting');
      return;
    }
    this.released = false;
    this.audioStart = undefined;
    this.audioStop = undefined;
    this.publish('starting');
    let mayBeRecording = false;
    try {
      const id = await this.ports.ensureDraft(draft);
      const take: RemoteTake = {
        id: this.ports.id(),
        draft: id,
        imported: false,
        phoneMic,
        anchor,
        macAudio: phoneMic ? undefined : this.state.macAudio,
      };
      // A one-off insertion must not redirect future standalone remote takes.
      const target = anchor ? s : { ...s, draft: id };
      const started = { ...target, preferPhoneMic: phoneMic, take };
      await this.persist(started);
      if (phoneMic && !this.released) {
        this.audioStart = this.ports.startNarration(take.id);
        await this.audioStart;
        if (this.released) void this.stopAudio(take.id).catch(() => {});
      }
      // If the press ended while preparing local storage/audio, no Start left the phone.
      if (this.released) {
        if (this.audioStart) {
          await this.stopAudio(take.id);
          await this.ports.clearNarration(take.id);
        }
        await this.persist(target);
        this.publish('ready', 'Released before recording started.');
        return;
      }
      mayBeRecording = true;
      const reply = JSON.parse(await this.send('start', take.id, phoneMic));
      if (typeof reply.refused === 'string') {
        mayBeRecording = false;
        throw new Error(reply.refused);
      }
      if (reply.ok !== true) throw new Error('The Mac did not confirm the recording.');
      if (phoneMic) await this.ports.markVideoStart(take.id);
      // The Mac can change inputs between the last heartbeat and the shutter.
      const actual = macSource(reply.audioSource);
      if (!phoneMic && actual && actual !== take.macAudio) {
        await this.persist({ ...started, take: { ...take, macAudio: actual } });
      }
      this.publish('recording');
      if (this.released) this.release();
    } catch (error) {
      // The peer may have started before its reply was lost. Stop sending heartbeats for a
      // failed start and explicitly stop this ID; the desktop also has a lost-controller timer.
      const take = this.state.session?.take;
      if (!take) {
        this.publish('ready', messageOf(error));
        return;
      }
      this.publish('saving', 'Stopping desktop capture…');
      if (take.phoneMic) await this.stopAudio(take.id).catch(() => {});
      if (mayBeRecording) {
        await this.send('stop', take.id).catch(() => {});
        this.publish('pending', messageOf(error));
      } else {
        try {
          if (take.phoneMic) await this.ports.clearNarration(take.id);
          await this.persist({ ...s, draft: take.anchor ? s.draft : take.draft, take: null });
          this.publish('ready', messageOf(error));
        } catch (cleanupError) {
          this.publish('pending', messageOf(cleanupError));
        }
      }
    }
  }
  release() {
    if (this.state.phase === 'starting') {
      this.released = true;
      const take = this.state.session?.take;
      if (take?.phoneMic && this.audioStart) void this.stopAudio(take.id).catch(() => {});
    }
    if (this.state.phase === 'recording') {
      const take = this.state.session?.take;
      if (take?.phoneMic) void this.stopAudio(take.id).catch(() => {});
      void this.finish();
    }
  }
  async finish() {
    const s = this.state.session;
    const take = s?.take;
    if (!s || !take || !['recording', 'pending'].includes(this.state.phase)) return;
    this.publish('saving', 'Finishing desktop clip…');
    try {
      let completed = take;
      if (!take.imported && !(await this.ports.wasImported(take.id))) {
        await Promise.all([
          this.send('stop', take.id),
          take.phoneMic ? this.stopAudio(take.id) : undefined,
        ]);
        this.publish('saving', 'Adding clip to project…');
        const file = await this.send('clip', take.id);
        try {
          const audioWarning = await this.ports.importClip(file, take);
          if (audioWarning) completed = { ...take, audioWarning };
        } finally {
          this.ports.removeTemp(file);
        }
      }
      // The SQLite receipt already protects Undo if this Keychain write fails.
      if (!take.imported) await this.persist({ ...s, take: { ...completed, imported: true } });
      if (take.phoneMic) await this.ports.clearNarration(take.id);
      await this.send('ack', take.id);
      await this.persist({ ...s, take: null });
      this.publish('ready', 'Clip added to project.', this.state.session, completed);
    } catch (error) {
      this.publish('pending', messageOf(error));
    }
  }
  async forget() {
    const s = this.state.session;
    if (!s || !['ready', 'pending', 'revoked', 'reconnecting'].includes(this.state.phase)) return;
    const previous = this.state.phase;
    this.publish('disconnecting');
    try {
      // For a linked Mac, disconnect drops this link's transfer record only.
      // The personal link and any independent QR pairing remain intact.
      const notified =
        previous === 'revoked' ||
        (await this.send('disconnect').then(
          () => true,
          () => false,
        ));
      if (s.take?.phoneMic) await this.ports.clearNarration(s.take.id);
      await this.persist(null);
      if (s.linked) {
        this.dropGrant();
        this.publish('choosing', '', null);
        return;
      }
      this.publish(
        'unpaired',
        notified
          ? ''
          : 'The Mac was offline. Choose Forget iPhone on the Mac before pairing again.',
      );
    } catch (error) {
      this.publish(previous, messageOf(error));
    }
  }
}
