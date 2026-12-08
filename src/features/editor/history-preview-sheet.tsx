import { useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import type { ScreenCapturePort } from '@/features/recorder/contract';
import { useSheetStopBar } from '@/features/recorder/sheet-stop-bar';
import { useTheme } from '@/hooks/use-theme';

import { CommandButton } from './editor-controls';
import type { HistoryDirection, HistoryPreviewRow } from './history-preview';

export function HistoryButtons({
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onOpen,
}: {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onOpen: (direction: HistoryDirection) => void;
}) {
  return (
    <>
      <CommandButton
        icon="arrow.uturn.backward"
        label="Undo"
        accessibilityHint="Hold to see undo history"
        onPress={onUndo}
        onLongPress={() => onOpen('undo')}
        disabled={!canUndo}
        testID="editor.undo"
      />
      <CommandButton
        icon="clock.arrow.circlepath"
        label="Edit history"
        onPress={() => onOpen(canUndo ? 'undo' : 'redo')}
        disabled={!canUndo && !canRedo}
        testID="editor.history"
      />
      <CommandButton
        icon="arrow.uturn.forward"
        label="Redo"
        accessibilityHint="Hold to see redo history"
        onPress={onRedo}
        onLongPress={() => onOpen('redo')}
        disabled={!canRedo}
        testID="editor.redo"
      />
    </>
  );
}

const directions = { undo: 'Undo history', redo: 'Redo history' } as const;

type SheetProps = {
  direction: HistoryDirection;
  onDirection: (direction: HistoryDirection) => void;
  rows: readonly HistoryPreviewRow[];
  onJump: (atMs: number) => void;
  onClose: () => void;
  screenCapture?: ScreenCapturePort;
};

export function HistoryPreviewSheet({
  direction,
  onDirection,
  rows,
  onJump,
  onClose,
  screenCapture,
}: SheetProps) {
  const { insets, stopBar } = useSheetStopBar(screenCapture);
  const theme = useTheme();
  const list = useRef<ScrollView>(null);
  const scroll = useRef({ offset: 0, content: 0, height: 0 });
  const [canPageUp, setCanPageUp] = useState(false);
  const [canPageDown, setCanPageDown] = useState(false);
  const paged = canPageUp || canPageDown;

  function measure(change: Partial<typeof scroll.current>) {
    const { offset, content, height } = Object.assign(scroll.current, change);
    const scrollable = height > 0 && content - height > 1;
    setCanPageUp(scrollable && offset > 1);
    setCanPageDown(scrollable && content - height - offset > 1);
  }

  // Page by the measured viewport so wrapped rows, large text and the recording Stop bar
  // can all change how much fits without leaving any part of the list out of thumb reach.
  function pageBy(direction: number) {
    const { offset, content, height } = scroll.current;
    const y = Math.max(0, Math.min(content - height, offset + direction * height));
    list.current?.scrollTo({ y, animated: false });
  }

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.backdrop} accessibilityViewIsModal onAccessibilityEscape={onClose}>
        <View style={styles.lowerHalf}>
          <View
            style={[
              styles.sheet,
              {
                backgroundColor: theme.background,
                paddingBottom: Math.max(Spacing.two, insets.bottom),
                paddingLeft: Math.max(Spacing.three, insets.left),
                paddingRight: Math.max(Spacing.three, insets.right),
              },
            ]}>
            <View
              accessibilityRole="tablist"
              style={[styles.tabs, { backgroundColor: theme.backgroundElement }]}>
              {(['undo', 'redo'] as const).map((value) => {
                const selected = direction === value;
                return (
                  <Pressable
                    key={value}
                    accessibilityRole="tab"
                    accessibilityLabel={directions[value]}
                    accessibilityState={{ selected }}
                    testID={`editor.history.${value}`}
                    onPress={() => {
                      list.current?.scrollTo({ y: 0, animated: false });
                      onDirection(value);
                    }}
                    style={[styles.tab, selected && { backgroundColor: theme.text }]}>
                    <ThemedText
                      type="subheadlineEmphasized"
                      style={[styles.tabText, { color: selected ? theme.background : theme.text }]}>
                      {directions[value]}
                    </ThemedText>
                  </Pressable>
                );
              })}
            </View>
            <ScrollView
              ref={list}
              style={styles.list}
              onLayout={({ nativeEvent }) => measure({ height: nativeEvent.layout.height })}
              onContentSizeChange={(_, content) => measure({ content })}
              onScroll={({ nativeEvent }) => measure({ offset: nativeEvent.contentOffset.y })}
              scrollEventThrottle={16}>
              {rows.length === 0 && (
                <ThemedText style={styles.empty} themeColor="textSecondary">
                  Nothing to {direction}.
                </ThemedText>
              )}
              {rows.map(({ key, title, location, atMs }, index) => {
                const step = index + 1;
                const label = step === 1 ? `Next ${direction} · ${title}` : `${step}. ${title}`;
                const detail = atMs === null ? location : `Jump to ${location}`;
                return (
                  <Pressable
                    key={key}
                    accessible
                    accessibilityRole={atMs === null ? 'text' : 'button'}
                    accessibilityLabel={`${label}, ${detail}`}
                    disabled={atMs === null}
                    onPress={atMs === null ? undefined : () => onJump(atMs)}
                    testID={`editor.history.step.${step}`}
                    style={({ pressed }) => [
                      styles.row,
                      {
                        borderColor: theme.border,
                        backgroundColor: pressed ? theme.backgroundSelected : undefined,
                      },
                    ]}>
                    <ThemedText type="headline">{label}</ThemedText>
                    <ThemedText type="subheadline" themeColor="textSecondary">
                      {detail}
                    </ThemedText>
                  </Pressable>
                );
              })}
            </ScrollView>
            <View style={styles.footer}>
              {paged && (
                <CommandButton
                  icon="chevron.up"
                  label="Previous history steps"
                  onPress={() => pageBy(-1)}
                  disabled={!canPageUp}
                />
              )}
              <PrimaryButton
                label="Close"
                accessibilityLabel="Close history"
                variant="card"
                onPress={onClose}
                style={paged ? styles.centerClose : styles.fullClose}
                testID="editor.history.close"
              />
              {paged && (
                <CommandButton
                  icon="chevron.down"
                  label="More history steps"
                  onPress={() => pageBy(1)}
                  disabled={!canPageDown}
                />
              )}
            </View>
          </View>
          {stopBar}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.45)' },
  lowerHalf: { maxHeight: '50%' },
  sheet: {
    flexShrink: 1,
    paddingTop: Spacing.two,
    borderTopLeftRadius: Radius.card,
    borderTopRightRadius: Radius.card,
    gap: Spacing.one,
  },
  tabs: { flexDirection: 'row', borderRadius: Radius.row, padding: Spacing.half },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
    borderRadius: Radius.row,
    paddingHorizontal: Spacing.one,
  },
  tabText: { textAlign: 'center' },
  list: { flexGrow: 0, flexShrink: 1 },
  row: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  empty: { textAlign: 'center', paddingVertical: Spacing.three },
  fullClose: { flex: 1 },
  centerClose: { minWidth: 100 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
  },
});
