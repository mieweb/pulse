import { expect, it, jest } from '@jest/globals';
import type { ReactElement } from 'react';
import type { PressableProps } from 'react-native';

import { RibbonButton } from './editor-controls';

jest.mock('react-native', () => ({
  Pressable: 'Pressable',
  View: 'View',
  StyleSheet: { create: (styles: unknown) => styles },
}));
jest.mock('@/components/icon', () => ({ Icon: 'Icon' }));
jest.mock('@/features/tips/tip-callout', () => ({ CalloutAnchor: 'CalloutAnchor' }));
jest.mock('@/utils/haptics', () => ({ haptics: { tap: () => {} } }));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}) }));

it.each(['cards', 'tracks', 'snap'] as const)(
  '%s offers the same explanation by touch and assistive action, independently of activation',
  (id) => {
    const help = { open: null, show: jest.fn(), dismiss: jest.fn() };
    const onPress = jest.fn();
    const button: ReactElement<PressableProps> = RibbonButton({
      id,
      active: false,
      onPress,
      help,
      testID: id,
    });
    const pressEvent = {} as Parameters<NonNullable<PressableProps['onPress']>>[0];
    button.props.onLongPress?.(pressEvent);
    const [action] = button.props.accessibilityActions!;
    expect(action.label).toBe('Show help');
    const event = { nativeEvent: { actionName: action.name } };
    button.props.onAccessibilityAction?.(
      event as Parameters<NonNullable<PressableProps['onAccessibilityAction']>>[0],
    );
    expect(help.show.mock.calls).toEqual([[id], [id]]);
    expect(onPress).not.toHaveBeenCalled();
    button.props.onPress?.(pressEvent);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(help.dismiss).toHaveBeenCalledTimes(1);
  },
);
