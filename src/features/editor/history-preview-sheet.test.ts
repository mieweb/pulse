import { expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';

import { CommandButton } from './editor-controls';
import { HistoryButtons, HistoryPreviewSheet } from './history-preview-sheet';

jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => [initial, jest.fn()],
}));
jest.mock('react-native', () => ({
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Modal: 'Modal',
  View: 'View',
  Platform: { select: () => ({}) },
  StyleSheet: { create: (styles: unknown) => styles },
}));
jest.mock('@/features/tips/tip-callout', () => ({ CalloutAnchor: 'CalloutAnchor' }));
jest.mock('@/components/icon', () => ({ Icon: 'Icon' }));
jest.mock('@/components/primary-button', () => ({ PrimaryButton: 'PrimaryButton' }));
jest.mock('@/components/themed-text', () => ({ ThemedText: 'ThemedText' }));
jest.mock('@/utils/haptics', () => ({ haptics: {} }));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}) }));
jest.mock('@/features/recorder/sheet-stop-bar', () => ({
  useSheetStopBar: () => ({ insets: { bottom: 0, left: 0, right: 0 }, stopBar: null }),
}));

type Control = {
  testID?: string;
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  accessibilityState?: { selected?: boolean };
  children?: ReactNode;
};

function controls(root: ReactNode) {
  const byId = new Map<string, Control>();
  function visit(node: ReactNode) {
    if (!isValidElement<Control>(node)) return;
    if (node.type === CommandButton) {
      visit(CommandButton(node.props as Parameters<typeof CommandButton>[0]));
      return;
    }
    if (node.props.testID) byId.set(node.props.testID, node.props);
    Children.forEach(node.props.children, visit);
  }
  visit(root);
  return (id: string) => {
    const control = byId.get(`editor.${id}`);
    if (!control) throw new Error(`Missing control: ${id}`);
    return control;
  };
}

it('binds long presses to the matching history and short presses to single-step replay', () => {
  const actions = { onUndo: jest.fn(), onRedo: jest.fn(), onOpen: jest.fn() };
  const control = controls(HistoryButtons({ canUndo: true, canRedo: true, ...actions }));
  control('undo').onLongPress!();
  control('redo').onLongPress!();
  control('history').onPress!();
  expect(actions.onOpen.mock.calls).toEqual([['undo'], ['redo'], ['undo']]);
  expect(actions.onUndo).not.toHaveBeenCalled();
  expect(actions.onRedo).not.toHaveBeenCalled();
  expect(control('undo').onPress).toBe(actions.onUndo);
  expect(control('redo').onPress).toBe(actions.onRedo);

  const redoOnly = controls(HistoryButtons({ canUndo: false, canRedo: true, ...actions }));
  expect(redoOnly('undo').disabled).toBe(true);
  redoOnly('history').onPress!();
  expect(actions.onOpen).toHaveBeenLastCalledWith('redo');
});

it('only sends the selected timeline offset, including zero, and leaves global rows read-only', () => {
  const onJump = jest.fn();
  const onDirection = jest.fn();
  const onClose = jest.fn();
  const control = controls(
    HistoryPreviewSheet({
      direction: 'undo',
      rows: [
        { key: 'a', title: 'Move captions', location: 'Entire draft', atMs: null },
        { key: 'b', title: 'Edit captions', location: 'Beat 1 · 0:00.0', atMs: 0 },
      ],
      onJump,
      onClose,
      onDirection,
    }),
  );
  expect(control('history.undo').accessibilityState?.selected).toBe(true);
  expect(control('history.step.1').disabled).toBe(true);
  expect(control('history.step.1').onPress).toBeUndefined();
  control('history.redo').onPress!();
  expect(onDirection).toHaveBeenCalledWith('redo');
  expect(onJump).not.toHaveBeenCalled();
  control('history.step.2').onPress!();
  expect(onJump.mock.calls).toEqual([[0]]);
  control('history.close').onPress!();
  expect(onClose).toHaveBeenCalledTimes(1);
});
