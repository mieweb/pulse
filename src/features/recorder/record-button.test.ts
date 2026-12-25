import { describe, expect, it, jest } from '@jest/globals';
import type { AccessibilityActionEvent } from 'react-native';

import { recordButtonA11y } from './record-button';

// The button's module draws with Reanimated and RNGH; only its accessibility props are tested.
jest.mock('react-native', () => ({ StyleSheet: { create: <T>(styles: T) => styles } }));
jest.mock('react-native-gesture-handler', () => ({ GestureDetector: () => null }));
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: () => null } }));
jest.mock('@/components/icon', () => ({ Icon: 'Icon' }));
jest.mock('@/constants/theme', () => ({ Accent: '#f00', Opacity: { disabled: 0.4 } }));
jest.mock('@/constants/motion', () => ({ EaseOut: null, EaseOutCss: 'ease-out' }));
jest.mock('@/features/recorder/track-metrics', () => ({ RECORD_BUTTON_SIZE: 66 }));

const action = (actionName: string) =>
  ({ nativeEvent: { actionName } }) as AccessibilityActionEvent;

describe('recordButtonA11y', () => {
  const actions = () => ({ onPhoto: jest.fn(), onStart: jest.fn(), onStop: jest.fn() });

  it('offers a photo on activation and a separate hands-free video action', () => {
    const callbacks = actions();
    const props = recordButtonA11y({ isRecording: false, enabled: true, ...callbacks });
    expect(props).toMatchObject({
      accessible: true,
      accessibilityRole: 'button',
      accessibilityLabel: 'Take a photo',
      accessibilityState: { disabled: false },
      accessibilityActions: [{ name: 'activate' }, { name: 'recordVideo', label: 'Record video' }],
    });
    props.onAccessibilityAction(action('activate'));
    expect(callbacks.onPhoto).toHaveBeenCalledTimes(1);
    expect(callbacks.onStart).not.toHaveBeenCalled();
    props.onAccessibilityAction(action('recordVideo'));
    expect(callbacks.onStart).toHaveBeenCalledTimes(1);
    expect(callbacks.onPhoto).toHaveBeenCalledTimes(1);
    expect(callbacks.onStop).not.toHaveBeenCalled();
  });

  it('only stops while recording, even if a stale Record video action fires', () => {
    const callbacks = actions();
    const props = recordButtonA11y({ isRecording: true, enabled: true, ...callbacks });
    expect(props.accessibilityLabel).toBe('Stop recording');
    expect(props.accessibilityActions).toEqual([{ name: 'activate' }]);
    props.onAccessibilityAction(action('activate'));
    props.onAccessibilityAction(action('recordVideo'));
    expect(callbacks.onStop).toHaveBeenCalledTimes(1);
    expect(callbacks.onStart).not.toHaveBeenCalled();
    expect(callbacks.onPhoto).not.toHaveBeenCalled();
  });

  it('does nothing while the gestures are off (camera not ready, a drag, the mic question)', () => {
    const callbacks = actions();
    const props = recordButtonA11y({ isRecording: false, enabled: false, ...callbacks });
    expect(props.accessibilityState).toEqual({ disabled: true });
    props.onAccessibilityAction(action('activate'));
    props.onAccessibilityAction(action('recordVideo'));
    expect(callbacks.onPhoto).not.toHaveBeenCalled();
    expect(callbacks.onStart).not.toHaveBeenCalled();
  });

  it('ignores other actions', () => {
    const callbacks = actions();
    recordButtonA11y({ isRecording: false, enabled: true, ...callbacks }).onAccessibilityAction(
      action('magicTap'),
    );
    for (const fn of Object.values(callbacks)) expect(fn).not.toHaveBeenCalled();
  });
});
