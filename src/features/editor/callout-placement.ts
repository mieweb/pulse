import type { Aim } from './callout-controls';
import { calloutSourceWindow, type CalloutAnchor } from './callout-timing';
import { loadFrameRate } from './use-frame-rates';

type Save = (window: NonNullable<ReturnType<typeof calloutSourceWindow>>, point: Aim) => void;

/** The currently confirmed tap may change while several taps await one source probe. */
export class CalloutPlacement {
  private confirmation = 0;
  private anchor: CalloutAnchor | null = null;

  constructor(private readonly showAim: (point: Aim) => void) {}

  setAnchor(anchor: CalloutAnchor | null) {
    this.confirmation++;
    this.anchor = anchor;
  }

  isActive(anchor: CalloutAnchor) {
    return this.anchor === anchor;
  }

  changeAim(point: Aim) {
    this.confirmation++;
    this.showAim(point);
  }

  async confirm(point: Aim, frameMs: number, save: Save, anchor = this.anchor) {
    if (
      !anchor ||
      !this.anchor ||
      anchor.clip.id !== this.anchor.clip.id ||
      anchor.clip.sourceKey !== this.anchor.clip.sourceKey
    )
      return;
    const confirmation = ++this.confirmation;
    if (!(frameMs > 0)) {
      this.showAim(point);
      frameMs = 1000 / (await loadFrameRate(anchor.clip.uri));
      if (this.confirmation !== confirmation) return;
    }
    const window = calloutSourceWindow(anchor, frameMs);
    if (window) save(window, point);
  }
}
