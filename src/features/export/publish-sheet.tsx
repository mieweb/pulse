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
  const active = useRef(false);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ destination?: string; message: string } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const cancel = () => {
    if (active.current) cancelClaim();
    active.current = false;
    close();
  };
  const publish = async () => {
    if (active.current || !targets.picked) return;
    active.current = true;
    setBusy(true);
    setError(null);
    try {
      const target = await targets.resolvePicked();
      if (!active.current || !mounted.current) return;
      if (!target)
        throw new Error(
          'This destination is unavailable. Reconnect it or choose another destination.',
        );
      await claim(target);
      if (active.current && mounted.current) close();
    } catch (cause) {
      if (active.current && mounted.current) {
        const message =
          cause instanceof Error ? cause.message : 'Couldn’t start publishing. Try again.';
        setError({ destination: targets.picked?.spokenName, message });
        AccessibilityInfo.announceForAccessibility(message);
      }
    } finally {
      active.current = false;
      if (mounted.current) setBusy(false);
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
