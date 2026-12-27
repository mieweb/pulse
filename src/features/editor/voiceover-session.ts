import type { VoiceoverTake } from '@mieweb/pulse-editor';

export type VoiceoverPhase = 'preparing' | 'ready' | 'starting' | 'recording' | 'saving' | 'failed';

/** Release shows Saving while native start, stop or the durable write may still be pending. */
export type VoiceoverFailure = {
  stage: 'prepare' | 'start' | 'stop' | 'save' | 'interrupt';
  cause: unknown;
  recordStartMs?: number;
};

type Ports = {
  prepare: () => Promise<void>;
  start: () => Promise<void | number>;
  stop: () => Promise<VoiceoverTake>;
  cancel: () => void;
  save: (take: VoiceoverTake, recordStartMs: number) => Promise<void>;
  discard?: (take: VoiceoverTake) => void;
  changed: (phase: VoiceoverPhase, failure?: VoiceoverFailure) => void;
};

/**
 * Serializes a hold/release, including a release before native start answers. Saving owns the
 * workflow until the take is durable; a failed save can be retried without recording again.
 * An interruption invalidates a pending start/stop, so it cannot commit a canceled take.
 */
export class VoiceoverSession {
  phase: VoiceoverPhase = 'preparing';
  private generation = 0;
  private held = false;
  private startTask: Promise<void> | null = null;
  private finishTask: Promise<void> | null = null;
  private recordStartMs = 0;
  private unsaved: { take: VoiceoverTake; recordStartMs: number } | null = null;
  private prepared = false;

  constructor(private readonly ports: Ports) {}

  private change(phase: VoiceoverPhase, failure?: VoiceoverFailure) {
    this.phase = phase;
    this.ports.changed(phase, failure);
  }

  private fail(stage: VoiceoverFailure['stage'], cause: unknown) {
    const recordStartMs =
      stage === 'prepare' || stage === 'interrupt' ? undefined : this.recordStartMs;
    this.change('failed', { stage, cause, recordStartMs });
  }

  async prepare(previousStart?: Promise<void> | null) {
    const generation = ++this.generation;
    this.change('preparing');
    try {
      if (previousStart) {
        // Let the canceled native recorder release its input before arming the next take.
        await previousStart;
        if (generation !== this.generation) return;
      }
      await this.ports.prepare();
      if (generation === this.generation) {
        this.prepared = true;
        this.change('ready');
      }
    } catch (error) {
      if (generation === this.generation) this.fail('prepare', error);
    }
  }

  press(recordStartMs: number) {
    if (this.phase !== 'ready' || this.finishTask) return;
    // Keep the visible retry position separate from native sample-aligned audio placement.
    this.recordStartMs = recordStartMs;
    this.held = true;
    const generation = this.generation;
    this.change('starting');
    this.startTask = this.ports.start().then(
      () => {
        if (generation === this.generation && this.held) this.change('recording');
      },
      (error) => {
        if (generation === this.generation) {
          this.held = false;
          this.fail('start', error);
        }
      },
    );
  }

  cancelTake() {
    if (this.phase !== 'starting' && this.phase !== 'recording') return;
    this.cancel();
    return this.prepare(this.startTask);
  }

  release(): Promise<void> {
    this.held = false;
    if (this.finishTask) return this.finishTask;
    if (this.phase !== 'starting' && this.phase !== 'recording') return Promise.resolve();
    const generation = this.generation;
    const recordStartMs = this.recordStartMs;
    this.change('saving');
    const task = (async () => {
      await this.startTask;
      if (generation !== this.generation || this.phase === 'failed') return;
      try {
        const take = await this.ports.stop();
        if (generation !== this.generation) {
          this.ports.discard?.(take);
          return;
        }
        this.unsaved = { take, recordStartMs };
        await this.save(generation);
      } catch (error) {
        if (generation === this.generation) this.fail(this.unsaved ? 'save' : 'stop', error);
      }
    })();
    this.finishTask = task;
    void task.finally(() => {
      if (this.finishTask === task) this.finishTask = null;
    });
    return task;
  }

  private async save(generation: number) {
    const pending = this.unsaved;
    if (!pending || generation !== this.generation) return;
    await this.ports.save(pending.take, pending.recordStartMs);
    if (this.unsaved === pending) this.unsaved = null;
    if (generation === this.generation) {
      if (!this.prepared) {
        await this.ports.prepare();
        if (generation !== this.generation) return;
        this.prepared = true;
      }
      if (generation === this.generation) this.change('ready');
    }
  }

  get canRetrySave() {
    return this.unsaved != null;
  }

  /** Leaving the panel would cancel a recording or discard an unsaved file. */
  get hasUnfinishedTake() {
    return this.held || this.finishTask !== null || this.canRetrySave;
  }

  retry(): Promise<void> {
    if (this.phase !== 'failed') return this.finishTask ?? Promise.resolve();
    const generation = this.generation;
    const pending = this.finishTask;
    this.change('saving');
    const task = (async () => {
      try {
        // An interrupted finish may still commit successfully. Wait before deciding whether
        // its original file needs another write; disposal must wait for this retry as well.
        await pending;
        if (generation !== this.generation || this.phase !== 'saving') return;
        if (this.unsaved) await this.save(generation);
        else await this.prepare();
      } catch (error) {
        // A successful retry clears the file before rearming an interrupted microphone.
        if (generation === this.generation) this.fail(this.unsaved ? 'save' : 'prepare', error);
      }
    })();
    this.finishTask = task;
    void task.finally(() => {
      if (this.finishTask === task) this.finishTask = null;
    });
    return task;
  }

  cancel() {
    this.generation++;
    this.held = false;
    this.prepared = false;
    this.ports.cancel();
  }

  interrupt(error: unknown) {
    this.cancel();
    this.fail('interrupt', error);
  }

  /** Final exit discards a failed, unsaved take; an interruption keeps it available to retry. */
  dispose() {
    this.cancel();
    const discard = () => {
      if (this.unsaved) this.ports.discard?.(this.unsaved.take);
      this.unsaved = null;
    };
    if (this.finishTask) void this.finishTask.then(discard);
    else discard();
  }
}

/**
 * Whether the app leaving the `active` state cancels Voiceover. The microphone permission dialog
 * takes the app out of `active` while the microphone is still preparing: iOS reports `inactive`,
 * and Android, whose AppState has no `inactive`, reports `background`. No take exists then, so
 * the answer may finish. Real backgrounding during preparation is still caught: by this on iOS,
 * and on Android by the engine, which opens the microphone only once the activity resumes and
 * releases it (with a status error) when the activity pauses.
 */
export function appStateInterrupts(state: string, phase: VoiceoverPhase, os: string): boolean {
  if (state === 'active') return false;
  if (phase !== 'preparing') return true;
  return state !== 'inactive' && os !== 'android';
}
