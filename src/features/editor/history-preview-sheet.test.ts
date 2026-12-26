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
  accessibilityLabel?: string;
  testID?: string;
  label?: string;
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
      onRestore: jest.fn(),
      restoreDisabled: false,
      hasRedo: false,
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

it('offers a named Restore button for the selected deletion without jumping or replaying other steps', () => {
  const onRestore = jest.fn();
  const onJump = jest.fn();
  const sheet = (restoreDisabled: boolean) =>
    controls(
      HistoryPreviewSheet({
        direction: 'undo',
        rows: [
          { key: 'a', title: 'Edit speed', location: 'Beat 1', atMs: 0 },
          {
            key: 'b',
            title: 'Delete clip',
            location: 'Interview absent from this timeline',
            atMs: null,
            restore: { name: 'Interview', receiptId: 'deleted-b' },
          },
        ],
        onRestore,
        restoreDisabled,
        hasRedo: true,
        onJump,
        onClose: jest.fn(),
        onDirection: jest.fn(),
      }),
    );
  const control = sheet(false);
  expect(control('history.restore.2').label).toBe('Restore Interview');
  control('history.restore.2').onPress!();
  expect(onRestore.mock.calls).toEqual([['deleted-b']]);
  expect(onJump).not.toHaveBeenCalled();
  expect(sheet(true)('history.restore.2').disabled).toBe(true);
});

it('opens shared history with empty personal stacks and lets a collaborator restore a beat', () => {
  const onOpen = jest.fn();
  const control = controls(
    HistoryButtons({
      hasSharedHistory: true,
      canUndo: false,
      canRedo: false,
      onUndo: jest.fn(),
      onRedo: jest.fn(),
      onOpen,
    }),
  );
  expect(control('history').disabled).toBe(false);
  expect(control('undo').disabled).toBe(true);
  expect(control('redo').disabled).toBe(true);
  control('history').onPress!();
  expect(onOpen).toHaveBeenCalledWith('shared');
  const onRestore = jest.fn();
  const sheet = controls(
    HistoryPreviewSheet({
      direction: 'shared',
      hasSharedHistory: true,
      onDirection: onOpen,
      onClose: jest.fn(),
      onRestore,
      onJump: jest.fn(),
      restoreDisabled: false,
      hasRedo: false,
      rows: [
        {
          key: 'prior:1',
          title: 'Delete beat',
          location: 'Before sharing',
          atMs: null,
          restore: { name: 'Intro', receiptId: 'prior:1' },
        },
      ],
    }),
  );
  expect(sheet('history.shared').accessibilityState?.selected).toBe(true);
  sheet('history.restore.1').onPress!();
  expect(onRestore).toHaveBeenCalledWith('prior:1');
  sheet('history.undo').onPress!();
  expect(onOpen).toHaveBeenLastCalledWith('undo');
});

it('identifies an offline document as Timeline history with separate replay tabs', () => {
  const sheet = controls(
    HistoryPreviewSheet({
      direction: 'shared',
      hasSharedHistory: true,
      personalDocument: true,
      onDirection: jest.fn(),
      onClose: jest.fn(),
      onRestore: jest.fn(),
      onJump: jest.fn(),
      restoreDisabled: false,
      hasRedo: false,
      rows: [],
    }),
  );
  expect(sheet('history.shared').accessibilityLabel).toBe('Timeline history');
  expect(sheet('history.undo').accessibilityLabel).toBe('Undo history');
  expect(sheet('history.redo').accessibilityLabel).toBe('Redo history');
});
