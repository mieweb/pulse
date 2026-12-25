import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

import { BottomActionSheet } from '@/components/bottom-action-sheet';

import { PrimaryButton } from '@/components/primary-button';
import type { UploadTarget, UploadTargets } from '@/features/upload/core/target-provider';

type PublishAction = 'reply' | 'publish';

/** Opening the sheet only selects a server. The second tap authorizes the transfer. */
export function PublishSheet({
  targets,
  claim,
  cancelClaim,
  close,
}: {
  targets: UploadTargets;
  claim: (target: UploadTarget) => Promise<void>;
  cancelClaim: () => void;
  close: () => void;
}) {
  const phase = useRef<'idle' | 'resolving' | 'claiming' | 'dismissed'>('idle');
  const mounted = useRef(true);
  const [action, setAction] = useState<PublishAction | null>(null);
  const busy = action !== null;
  const canPostReply = targets.picked?.canPostReply;
  const publishLabel = canPostReply ? 'Publish separately' : 'Publish';
  const [error, setError] = useState<{ destination?: string; message: string } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const dismissed = () => !mounted.current || phase.current === 'dismissed';
  const cancel = () => {
    if (dismissed()) return;
    const claiming = phase.current === 'claiming';
    phase.current = 'dismissed';
    // Resolving a link only reads the selection. A recovered upload may own the draft.
    if (claiming) cancelClaim();
    close();
  };
  const publish = async (intent: PublishAction) => {
    if (phase.current !== 'idle' || !targets.picked) return;
    phase.current = 'resolving';
    setAction(intent);
    setError(null);
    try {
      const target = await targets.resolvePicked();
      if (dismissed()) return;
      if (!target)
        throw new Error(
          'This destination is unavailable. Reconnect it or choose another destination.',
        );
      phase.current = 'claiming';
      await claim(intent === 'reply' ? { ...target, postReply: true } : target);
      if (!dismissed()) {
        phase.current = 'dismissed';
        close();
      }
    } catch (cause) {
      if (!dismissed()) {
        const message =
          cause instanceof Error ? cause.message : 'Couldn’t start publishing. Try again.';
        setError({ destination: targets.picked?.spokenName, message });
        AccessibilityInfo.announceForAccessibility(message);
      }
    } finally {
      if (!dismissed()) {
        phase.current = 'idle';
        setAction(null);
      }
    }
  };
  return (
    <BottomActionSheet onClose={cancel}>
      {targets.picker?.(
        busy,
        error && error.destination === targets.picked?.spokenName ? error.message : null,
      )}
      {canPostReply && (
        <PrimaryButton
          label={action === 'reply' ? 'Preparing reply…' : 'Post reply'}
          icon="arrowshape.turn.up.left.fill"
          busy={action === 'reply'}
          disabled={busy}
          accessibilityHint="Anyone with the original video’s link can watch this reply."
          onPress={() => void publish('reply')}
          testID="export.postReply"
        />
      )}
      <PrimaryButton
        label={action === 'publish' ? 'Preparing upload…' : publishLabel}
        variant={canPostReply ? 'card' : 'filled'}
        icon="icloud.and.arrow.up"
        busy={action === 'publish'}
        disabled={busy || !targets.picked}
        accessibilityLabel={
          targets.picked ? `${publishLabel} to ${targets.picked.spokenName}` : publishLabel
        }
        onPress={() => void publish('publish')}
        testID="export.confirmPublish"
      />
      <PrimaryButton variant="card" label="Cancel" onPress={cancel} testID="export.cancelPublish" />
    </BottomActionSheet>
  );
}
