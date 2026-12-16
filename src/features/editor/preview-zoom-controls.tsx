import { useState } from 'react';
import { AccessibilityInfo, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Opacity } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { CommandButton } from './editor-controls';
import {
  boundPreviewTransform,
  MAX_PREVIEW_SCALE,
  PREVIEW_FIT,
  type PreviewTransform,
  zoomPreview,
} from './preview-zoom-geometry';

type Size = { width: number; height: number };
const percent = new Intl.NumberFormat(undefined, { style: 'percent' });

// Each arrow moves the viewing position, so the picture moves the opposite way.
const directions = [
  { label: 'Look left', icon: 'arrow.left', dx: 1, dy: 0 },
  { label: 'Look up', icon: 'arrow.up', dx: 0, dy: 1 },
  { label: 'Look down', icon: 'arrow.down', dx: 0, dy: -1 },
  { label: 'Look right', icon: 'arrow.right', dx: -1, dy: 0 },
] as const;

export function PreviewZoomControls({
  transform,
  viewport,
  picture,
  onChange,
  tintColor,
}: {
  transform: PreviewTransform;
  viewport: Size;
  picture: Size;
  onChange: (next: PreviewTransform) => void;
  tintColor?: string;
}) {
  const [open, setOpen] = useState(false);
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const close = () => setOpen(false);
  const changeZoom = (scale: number) => {
    const center = { x: viewport.width / 2, y: viewport.height / 2 };
    const next = zoomPreview(transform, scale, center, center, viewport, picture);
    onChange(next);
    AccessibilityInfo.announceForAccessibility(percent.format(next.scale));
  };
  const fitted = transform.scale === PREVIEW_FIT.scale;

  return (
    <>
      <CommandButton
        icon="magnifyingglass"
        tintColor={tintColor}
        label="Preview zoom"
        testID="editor.previewZoom"
        onPress={() => setOpen(true)}
      />
      {open && (
        <Modal
          transparent
          visible
          animationType="fade"
          onRequestClose={close}
          statusBarTranslucent
          navigationBarTranslucent>
          <View style={styles.modal} accessibilityViewIsModal onAccessibilityEscape={close}>
            <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
            <View
              style={[
                styles.panel,
                {
                  backgroundColor: theme.card,
                  borderColor: theme.border,
                  paddingBottom: Math.max(8, insets.bottom),
                  paddingHorizontal: Math.max(12, insets.left, insets.right),
                },
              ]}>
              <ThemedText type="headline" accessibilityRole="header">
                Preview zoom · {percent.format(transform.scale)}
              </ThemedText>
              <View style={styles.row}>
                <CommandButton
                  icon="minus"
                  label="Zoom out"
                  disabled={fitted}
                  onPress={() => changeZoom(transform.scale - 0.5)}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Fit preview"
                  accessibilityState={{ disabled: fitted }}
                  disabled={fitted}
                  onPress={() => changeZoom(PREVIEW_FIT.scale)}
                  style={({ pressed }) => [
                    styles.textButton,
                    { opacity: fitted ? Opacity.disabled : pressed ? Opacity.pressedGlyph : 1 },
                  ]}>
                  <ThemedText type="subheadlineEmphasized">Fit</ThemedText>
                </Pressable>
                <CommandButton
                  icon="plus"
                  label="Zoom in"
                  disabled={transform.scale >= MAX_PREVIEW_SCALE}
                  onPress={() => changeZoom(transform.scale + 0.5)}
                />
              </View>
              <View style={[styles.row, styles.directions]}>
                {directions.map(({ label, icon, dx, dy }) => {
                  const next = boundPreviewTransform(
                    {
                      scale: transform.scale,
                      x: transform.x + (dx * viewport.width) / 4,
                      y: transform.y + (dy * viewport.height) / 4,
                    },
                    viewport,
                    picture,
                  );
                  return (
                    <CommandButton
                      key={label}
                      icon={icon}
                      label={label}
                      disabled={next.x === transform.x && next.y === transform.y}
                      onPress={() => onChange(next)}
                    />
                  );
                })}
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={close}
                style={({ pressed }) => [
                  styles.textButton,
                  { backgroundColor: theme.text, opacity: pressed ? Opacity.pressed : 1 },
                ]}>
                <ThemedText type="subheadlineEmphasized" style={{ color: theme.background }}>
                  Done
                </ThemedText>
              </Pressable>
            </View>
          </View>
        </Modal>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  modal: { flex: 1, justifyContent: 'flex-end' },
  panel: { alignItems: 'center', gap: 4, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  directions: { direction: 'ltr' }, // Left and right refer to positions in the picture.
  textButton: {
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: 22,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
