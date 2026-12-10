import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

import { BottomActionSheet } from '@/components/bottom-action-sheet';

import { PrimaryButton } from '@/components/primary-button';
import type { UploadTarget, UploadTargets } from '@/features/upload/core/target-provider';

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
  const [busy, setBusy] = useState(false);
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
  const publish = async () => {
    if (phase.current !== 'idle' || !targets.picked) return;
    phase.current = 'resolving';
    setBusy(true);
    setError(null);
    try {
      const target = await targets.resolvePicked();
      if (dismissed()) return;
      if (!target)
        throw new Error(
          'This destination is unavailable. Reconnect it or choose another destination.',
        );
      phase.current = 'claiming';
      await claim(target);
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
        setBusy(false);
      }
    }
  };
  return (
    <BottomActionSheet onClose={cancel}>
      {targets.picker?.(
        busy,
        error && error.destination === targets.picked?.spokenName ? error.message : null,
      )}
      <PrimaryButton
        label={busy ? 'Preparing upload…' : 'Publish'}
        icon="icloud.and.arrow.up"
        busy={busy}
        disabled={busy || !targets.picked}
        accessibilityLabel={targets.picked ? `Publish to ${targets.picked.spokenName}` : 'Publish'}
        onPress={() => void publish()}
        testID="export.confirmPublish"
      />
      <PrimaryButton variant="card" label="Cancel" onPress={cancel} testID="export.cancelPublish" />
    </BottomActionSheet>
  );
}
