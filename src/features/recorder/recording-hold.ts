import style from './recorder-style.json';

/** Both the touch and hardware shutters recognize a hold after this long. */
export const RECORD_HOLD_MS = style.holdMilliseconds;

export type ShutterSource = 'touch' | 'hardware';

/** A release can arrive while the recorder is still acquiring audio focus. */
export class RecordingHold {
  private press: { source: ShutterSource } | null = null;

  async begin(
    source: ShutterSource,
    acquireFocus: (() => Promise<void>) | null,
    start: () => void,
  ) {
    if (this.press) return;
    const press = { source };
    this.press = press;
    if (acquireFocus) await acquireFocus();
    if (this.press === press) start();
  }

  end(source: ShutterSource, finish: () => void) {
    if (this.press?.source !== source) return;
    this.press = null;
    finish();
  }
}
