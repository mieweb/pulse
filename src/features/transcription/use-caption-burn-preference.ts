import { useState } from 'react';

import { setBurnCaptions } from '@/db/callouts';
import { trackDraftWrite } from '@/features/editor/draft-writes';
import { useToast } from '@/features/toast/toast-provider';
import { userMessage } from '@/utils/user-message';

export const CAPTION_BURN_LABEL = 'Burn captions into video';
export const CAPTION_BURN_HINT = 'Captions stay visible in the exported video.';

/** Editor and Export read the same draft column. Hold a tap's value until the live row catches
 * up, and include its write in the barrier used when leaving the editor for Export. */
export function useCaptionBurnPreference(draftId: string, stored: boolean | undefined) {
  const { showToast } = useToast();
  const [pending, setPending] = useState<{ draftId: string; enabled: boolean } | null>(null);
  const saving = pending?.draftId === draftId && pending.enabled !== stored;
  if (pending && !saving) setPending(null);
  const enabled = saving ? pending.enabled : (stored ?? false);

  const toggle = async () => {
    if (saving || stored === undefined) return;
    const edit = { draftId, enabled: !stored };
    setPending(edit);
    try {
      await trackDraftWrite(draftId, setBurnCaptions(draftId, edit.enabled));
    } catch (error) {
      setPending((current) => (current === edit ? null : current));
      showToast({
        kind: 'error',
        title: 'Couldn’t save caption setting',
        message: userMessage(error, 'Try again.', 'captions'),
      });
    }
  };
  return { enabled, saving, toggle };
}
