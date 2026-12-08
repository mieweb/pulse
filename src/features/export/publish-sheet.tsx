import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Modal, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/primary-button';
import { Radius, Spacing } from '@/constants/theme';
import type { UploadTarget, UploadTargets } from '@/features/upload/core/target-provider';
import { useTheme } from '@/hooks/use-theme';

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
  const theme = useTheme();
  const insets = useSafeAreaInsets();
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
    <Modal
      transparent
      animationType="fade"
      onRequestClose={cancel}
      supportedOrientations={['portrait', 'landscape']}>
      <View
        style={[styles.backdrop, { paddingTop: insets.top }]}
        accessibilityViewIsModal
        onAccessibilityEscape={cancel}>
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.background, paddingBottom: insets.bottom + Spacing.two },
          ]}>
          {targets.picker?.(
            busy,
            error && error.destination === targets.picked?.spokenName ? error.message : null,
          )}
          <PrimaryButton
            label={busy ? 'Preparing upload…' : 'Publish'}
            icon="icloud.and.arrow.up"
            busy={busy}
            disabled={busy || !targets.picked}
            accessibilityLabel={
              targets.picked ? `Publish to ${targets.picked.spokenName}` : 'Publish'
            }
            onPress={() => void publish()}
            testID="export.confirmPublish"
          />
          <PrimaryButton
            variant="card"
            label="Cancel"
            onPress={cancel}
            testID="export.cancelPublish"
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.4)' },
  sheet: {
    maxHeight: '100%',
    flexShrink: 1,
    borderTopLeftRadius: Radius.card,
    borderTopRightRadius: Radius.card,
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.three,
  },
});
