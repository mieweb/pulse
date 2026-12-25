import { expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';

import { StillReview } from './recorder-actions';

jest.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View',
  Platform: { select: () => ({}) },
  StyleSheet: { create: (styles: unknown) => styles },
}));
jest.mock('@/components/icon', () => ({ Icon: 'Icon' }));
jest.mock('@/components/glass-pill', () => ({ GlassPill: 'GlassPill' }));
jest.mock('@/hooks/use-text-size-key', () => ({ useTextSizeKey: () => 1 }));

type Control = {
  children?: ReactNode;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: { busy?: boolean; disabled?: boolean };
  onPress?: () => void;
};

it('keeps Close available alongside the saving status without offering another photo action', () => {
  const onClose = jest.fn();
  const controls: Control[] = [];
  function visit(node: ReactNode) {
    if (!isValidElement<Control>(node)) return;
    // Render the review's action button down to its native Pressable.
    if (typeof node.type === 'function') {
      visit((node.type as (props: Control) => ReactNode)(node.props));
      return;
    }
    if (node.props.accessibilityLabel) controls.push(node.props);
    Children.forEach(node.props.children, visit);
  }
  visit(
    StillReview({
      saving: true,
      onClose,
      onDone: jest.fn(),
      onNarrate: jest.fn(),
      onRetake: jest.fn(),
    }),
  );
  expect(controls).toMatchObject([
    { accessibilityLabel: 'Saving photo', accessibilityState: { busy: true } },
    {
      accessibilityLabel: 'Close recorder',
      accessibilityRole: 'button',
      accessibilityState: { disabled: false },
      disabled: false,
      onPress: onClose,
    },
  ]);
});
