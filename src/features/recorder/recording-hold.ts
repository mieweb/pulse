import style from './recorder-style.json';

/** Camera Control and the locked recorder use the original hardware threshold. */
export const RECORD_HOLD_MS = style.holdMilliseconds;
/** Allow a slightly longer photo tap before the on-screen shutter starts video. */
export const TOUCH_HOLD_MS = 320;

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
