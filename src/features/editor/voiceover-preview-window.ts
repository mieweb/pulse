import type { PreviewStatus } from '@mieweb/pulse-editor';

/** Give a native take a temporary end frame. The editor keeps the full draft's geometry. */
export function voiceoverPreviewWindow(showCount: (count?: number) => void) {
  let generation = 0;
  let requested: number | undefined;
  let shown: number | undefined;
  let restoring = false;
  return {
    async start(count: number | undefined, fullCount: number, begin: () => Promise<number>) {
      if (count === undefined && !restoring) return begin();
      const attempt = ++generation;
      const deadline = Date.now() + 5000;
      let lastRefusal: unknown;
      while (generation === attempt && Date.now() < deadline) {
        // A fast retake can arrive while the preceding shortened composition is being
        // replaced. Wait for the complete picture before selecting the next end frame.
        if (restoring && shown === fullCount) restoring = false;
        if (!restoring && requested !== count) {
          requested = count;
          showCount(count);
        }
        if (!restoring && shown === (count ?? fullCount)) {
          try {
            return await begin();
          } catch (error) {
            // Both engines can report the new clip count before the layer displays its
            // first frame. This refusal occurs before a native recording starts.
            if (!String(error).includes('Wait for the preview to finish loading')) throw error;
            lastRefusal = error;
          }
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 16));
      }
      throw lastRefusal ?? new Error('The preview could not start the take. Tap Retry.');
    },
    status(status: PreviewStatus, fullCount: number) {
      if (status.ready && !status.error) shown = status.clipStartsMs.length;
      if (requested !== undefined) return true;
      if (restoring && !status.error) {
        if (status.clipStartsMs.length !== fullCount) return true;
        if (status.ready) restoring = false;
      }
      return false;
    },
    close() {
      generation++;
      if (requested === undefined) return;
      requested = undefined;
      restoring = true;
      showCount(undefined);
    },
  };
}
