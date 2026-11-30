import { expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';

import { HistoryButtons } from './history-buttons';

jest.mock('react-native', () => ({
  Pressable: 'Pressable',
  View: 'View',
  Platform: { select: () => ({}) },
  StyleSheet: { create: (styles: unknown) => styles },
}));
jest.mock('@/components/icon', () => ({ Icon: 'Icon' }));

type Button = {
  accessibilityLabel: string;
  accessibilityRole: string;
  accessibilityState: { disabled: boolean };
  disabled: boolean;
  onPress: () => void;
  children?: ReactNode;
};

function recorderButtons(canUndo: boolean, canRedo: boolean, disabled: boolean) {
  const actions = { Undo: jest.fn(), Redo: jest.fn() };
  const buttons: Button[] = [];
  function visit(node: ReactNode) {
    if (!isValidElement<Button>(node)) return;
    if (node.props.accessibilityRole === 'button') buttons.push(node.props);
    Children.forEach(node.props.children, visit);
  }
  visit(HistoryButtons({ canUndo, canRedo, disabled, onUndo: actions.Undo, onRedo: actions.Redo }));
  return buttons.map((button) => {
    expect(button.onPress).toBe(actions[button.accessibilityLabel as keyof typeof actions]);
    expect(button.accessibilityState.disabled).toBe(button.disabled);
    return [button.accessibilityLabel, button.disabled];
  });
}

it('only offers Redo after an undo, including when Undo reaches the beginning', () => {
  expect(recorderButtons(false, false, false)).toEqual([['Undo', true]]);
  expect(recorderButtons(true, false, false)).toEqual([['Undo', false]]);
  expect(recorderButtons(true, true, false)).toEqual([
    ['Undo', false],
    ['Redo', false],
  ]);
  expect(recorderButtons(false, true, false)).toEqual([
    ['Undo', true],
    ['Redo', false],
  ]);
});

it('keeps both actions disabled and discoverable while a take is saving', () => {
  expect(recorderButtons(true, true, true)).toEqual([
    ['Undo', true],
    ['Redo', true],
  ]);
});
