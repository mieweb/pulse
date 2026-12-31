import { expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';

import { CameraTools, FlipCameraButton, MicrophoneButton } from './camera-controls';
import { LensSelector } from './lens-selector';
import { PhotoVoiceControls, StillReview } from './recorder-actions';
import type { PhotoVoice } from './use-photo-narration';

jest.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'android', select: () => ({}) },
  StyleSheet: { create: (styles: unknown) => styles },
}));
jest.mock('@/components/icon', () => ({ Icon: 'Icon' }));
jest.mock('@/components/glass-pill', () => ({ GlassPill: 'GlassPill' }));
jest.mock('@/hooks/use-text-size-key', () => ({ useTextSizeKey: () => 1 }));
jest.mock('react-native-reanimated', () => ({ __esModule: true, default: { View: 'View' } }));
jest.mock('./recording-timer', () => ({ RecordingTimer: 'RecordingTimer' }));
jest.mock('./record-button', () => ({ CONTROLS_FADE: {} }));
jest.mock('@/utils/haptics', () => ({ haptics: { tap: jest.fn() } }));

type Control = {
  children?: ReactNode;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: { busy?: boolean; disabled?: boolean };
  onPress?: () => void;
};

function controlsIn(root: ReactNode) {
  const controls: Control[] = [];
  function visit(node: ReactNode) {
    if (!isValidElement<Control>(node)) return;
    // Follow each action down to its native Pressable.
    if (typeof node.type === 'function') {
      visit((node.type as (props: Control) => ReactNode)(node.props));
      return;
    }
    if (node.props.accessibilityLabel) controls.push(node.props);
    Children.forEach(node.props.children, visit);
  }
  Children.forEach(root, visit);
  return controls;
}

it('offers the mic and camera switch directly and keeps the rear settings in Tools', () => {
  const onToggleMute = jest.fn();
  const onFlip = jest.fn();
  const mic = { muted: false, callActive: false, screenTake: false, disabled: false, onToggleMute };
  const direct = controlsIn([MicrophoneButton(mic), FlipCameraButton({ disabled: false, onFlip })]);
  expect(direct).toMatchObject([
    { accessibilityLabel: 'Mute recording audio', disabled: false },
    { accessibilityLabel: 'Flip camera', disabled: false },
  ]);
  direct.forEach((control) => control.onPress?.());
  expect(onToggleMute).toHaveBeenCalledTimes(1);
  expect(onFlip).toHaveBeenCalledTimes(1);
  expect(controlsIn(MicrophoneButton({ ...mic, muted: true }))[0].accessibilityLabel).toBe(
    'Unmute recording audio',
  );

  const tools = {
    torch: false,
    recording: true,
    stabilization: 'standard' as const,
    onToggleTorch: jest.fn(),
    onCycleStabilization: jest.fn(),
  };
  expect(controlsIn(CameraTools({ ...tools, hasTorch: true }))).toMatchObject([
    { accessibilityLabel: 'Turn on flash', disabled: false },
    { accessibilityLabel: 'Stabilization: On', disabled: true },
  ]);
  expect(controlsIn(CameraTools({ ...tools, hasTorch: false }))).toHaveLength(1);
});

it('keeps the four-lens Android slot when flipping to a single front lens', () => {
  const selector = (zooms: number[]) =>
    LensSelector({
      presets: zooms.map((zoom) => ({ label: `${zoom}x`, zoom })),
      reservedPresetCount: 4,
      selected: '1x',
      onSelect: jest.fn(),
      disabled: false,
    });
  const rear = selector([0.6, 1, 3, 5]);
  const front = selector([1]);
  expect(rear.props.style).toContainEqual({ width: 192 });
  expect(front.props.style).toEqual(rear.props.style);
  expect(controlsIn(rear)).toHaveLength(4);
  expect(controlsIn(front)).toHaveLength(0);
});

it('locks both settings during capture and explains microphone locks outside a take', () => {
  const mic = {
    muted: false,
    callActive: false,
    screenTake: false,
    disabled: false,
    onToggleMute: jest.fn(),
  };
  const controls = controlsIn([
    MicrophoneButton({ ...mic, disabled: true }),
    FlipCameraButton({ disabled: true, onFlip: jest.fn() }),
    MicrophoneButton({ ...mic, callActive: true }),
    MicrophoneButton({ ...mic, screenTake: true }),
  ]);
  for (const control of controls) {
    expect(control).toMatchObject({ disabled: true, accessibilityState: { disabled: true } });
  }
  expect(controls.slice(2)).toMatchObject([
    { accessibilityLabel: 'Microphone unavailable during a call' },
    { accessibilityHint: 'The microphone is used by the screen recording' },
  ]);
});

it('keeps Close available alongside the saving status without offering another photo action', () => {
  const onClose = jest.fn();
  const controls = controlsIn(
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

it('offers Stop, the next photo and retry directly on the camera', () => {
  const handlers = {
    onStop: jest.fn(),
    onCancel: jest.fn(),
    onRetry: jest.fn(),
    onClose: jest.fn(),
  };
  const photo = { image: 'photo.jpg', startedAt: 0, retrySave: false };
  const controls = (voice: PhotoVoice, extras = {}) =>
    controlsIn(PhotoVoiceControls({ voice, ...handlers, ...extras }));
  expect(controls({ ...photo, phase: 'recording' })).toMatchObject([
    { accessibilityLabel: 'Stop recording narration', onPress: handlers.onStop },
    { accessibilityLabel: 'Discard narration and keep photo', onPress: handlers.onCancel },
  ]);
  const onPhoto = jest.fn();
  expect(controls({ ...photo, phase: 'saving' }, { onPhoto })).toMatchObject([
    { accessibilityLabel: 'Take a photo', onPress: onPhoto },
    { accessibilityLabel: 'Close recorder', onPress: handlers.onClose },
  ]);
  const onRetake = jest.fn();
  expect(controls({ ...photo, phase: 'saving' }, { onRetake })).toMatchObject([
    { accessibilityLabel: 'Retake', onPress: onRetake },
  ]);
  expect(controls({ ...photo, phase: 'failed', retrySave: true })).toMatchObject([
    { accessibilityLabel: 'Retry save', onPress: handlers.onRetry },
    { accessibilityLabel: 'Discard narration and keep photo', onPress: handlers.onCancel },
  ]);
});
