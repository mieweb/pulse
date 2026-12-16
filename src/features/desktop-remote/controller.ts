import type { ClipAnchor } from '@/core/clip-anchor';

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
export type PairedDesktop = DesktopAddress & {
  token: string;
  draft: string | null;
  take: RemoteTake | null;
  preferPhoneMic?: boolean;
};
export type RemoteAction =
  'pair' | 'preview' | 'probe' | 'heartbeat' | 'start' | 'stop' | 'clip' | 'ack' | 'disconnect';

export type RemotePorts = {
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
  exists(id: string): Promise<boolean>;
  importClip(file: string, take: RemoteTake): Promise<AudioWarning | void>;
  removeTemp(file: string): void;
  startNarration(id: string): Promise<void>;
  stopNarration(id: string): Promise<void> | void;
  markVideoStart(id: string): Promise<void> | void;
  clearNarration(id: string): Promise<void> | void;
};

type Phase =
  | 'loading'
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
    const macAudio = session?.token === this.state.session?.token ? this.state.macAudio : undefined;
    this.state = { phase, message, session, added, macAudio };
    this.listeners.forEach((fn) => fn());
  }
  load() {
    return (this.loaded ??= this.ports.load().then(
      (session) =>
        this.publish(
          session?.take ? 'pending' : session ? 'reconnecting' : 'unpaired',
          '',
          session,
        ),
      (error) => {
        this.loaded = undefined;
        this.publish('unavailable', messageOf(error));
      },
    ));
  }
  private async persist(session: PairedDesktop | null) {
    // A rediscovered address can be saved just as the user chooses Forget.
    // Keep Keychain changes ordered so the last action wins.
    const write = this.writes.then(() => this.ports.save(session));
    this.writes = write.catch(() => {});
    await write;
    this.publish(this.state.phase, this.state.message, session);
  }
  private send(action: RemoteAction, take?: string, phoneMic = false) {
    const s = this.state.session;
    if (!s) throw new Error('Open the pairing code on your Mac.');
    return this.ports.request(s, action, s.token, take, phoneMic);
  }
  // A preview never arms the shutter, renews a recording lease or starts discovery.
  async preview() {
    const { session, phase } = this.state;
    if (!this.active || !session || !['ready', 'recording', 'starting'].includes(phase))
      return null;
    const frame = await this.send('preview');
    if (
      !this.active ||
      session.token !== this.state.session?.token ||
      !['ready', 'recording', 'starting'].includes(this.state.phase)
    )
      return null;
    return frame;
  }
  async pair(invite: DesktopInvite) {
    if (this.state.phase !== 'unpaired') return;
    this.cancelPair = false;
    this.publish('pairing', 'Approve this iPhone on the Mac.');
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
      if (this.state.phase === 'pairing') this.cancelPair = true;
      this.release();
      if (this.state.phase === 'ready') this.publish('reconnecting');
      return;
    }
    return this.heartbeat();
  }

  // A Bonjour response is only an address hint. Never change the pin, send a
  // shutter command to a new address, or remember a move before a pinned reply.
  private async ping(session: PairedDesktop) {
    const check = async (address: DesktopAddress) => {
      // If Stop was lost, reconnecting for transfer must never renew the
      // recording watchdog. Only an active remote may send a heartbeat.
      const action = this.state.phase === 'pending' ? 'probe' : 'heartbeat';
      const raw = await this.ports.request(address, action, session.token);
      const status = JSON.parse(raw);
      if (status?.revoked !== true && status?.ok !== true) throw new Error('Invalid Mac status.');
      return status;
    };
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
        await this.persist(moved);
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
    try {
      const status = await this.ping(session);
      if (!this.active || this.state.session?.token !== session.token) return;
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
      if (this.state.phase === 'reconnecting') this.publish('ready');
      const currentTake = this.state.session?.take;
      if (currentTake && currentTake.id === status.readyTakeId) {
        // The desktop's Stop and recording watchdog both finalize the Mac take.
        this.release();
      }
    } catch {
      if (this.active && this.state.session?.token === session.token) {
        this.release();
        if (this.state.phase === 'ready' || this.state.phase === 'reconnecting')
          this.publish(
            'reconnecting',
            'Open Pulse Desktop on the same local network. Check that the iPhone remote is enabled on the Mac.',
          );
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
      if (phoneMic) {
        this.audioStart = this.ports.startNarration(take.id);
        await this.audioStart;
        if (this.released) void this.stopAudio(take.id).catch(() => {});
      }
      // If the press ended while preparing local storage/audio, no Start left the phone.
      if (this.released) {
        if (phoneMic) {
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
      if (!take.imported && !(await this.ports.exists(take.id))) {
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
      // Remember the commit before acknowledgement. Undoing this clip afterwards is respected.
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
      const notified =
        previous === 'revoked' ||
        (await this.send('disconnect').then(
          () => true,
          () => false,
        ));
      if (s.take?.phoneMic) await this.ports.clearNarration(s.take.id);
      await this.persist(null);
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
