import { expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';

import { CameraTools, FlipCameraButton, MicrophoneButton } from './camera-controls';
import { LensSelector } from './lens-selector';
import { PhotoVoiceControls } from './recorder-actions';
import type { PhotoVoice } from './use-photo-narration';
import { emptyPhotoHistory, addPhotoEdit } from './photo-beat';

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
  testID?: string;
  onPressIn?: () => void;
  onTouchEnd?: () => void;
  onTouchCancel?: () => void;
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
    if (node.props.accessibilityLabel || node.props.testID === 'recorder.voice.hold')
      controls.push(node.props);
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

function photoReview(
  voice: Partial<PhotoVoice> = {},
  options: { onPhoto?: () => void; onRetake?: () => void } = {},
) {
  const narration = {
    press: jest.fn(),
    release: jest.fn(async () => {}),
    retry: jest.fn(),
    done: jest.fn(async () => true),
    undo: jest.fn(),
    redo: jest.fn(),
    draw: jest.fn(),
    endDrawing: jest.fn(),
    addMark: jest.fn(),
    retake: jest.fn(),
    cancelRetake: jest.fn(),
    leaveFailure: jest.fn(),
    pending: () => true,
    finalize: async () => false,
  };
  const onClose = jest.fn();
  const tree = PhotoVoiceControls({
    voice: {
      image: 'photo.jpg',
      history: emptyPhotoHistory,
      startedAt: null,
      replacing: false,
      phase: 'ready',
      ...voice,
    },
    narration,
    onClose,
    ...options,
  });
  const buttons = controlsIn(tree);
  const button = (label: string) => buttons.find((b) => b.accessibilityLabel === label);
  return { narration, button, onClose, buttons };
}

it('records on touch-down and pauses on release or touch cancellation without saving the beat', () => {
  const { buttons, narration } = photoReview();
  const hold = buttons.find((b) => b.testID === 'recorder.voice.hold');
  hold?.onPressIn?.();
  expect(narration.press).toHaveBeenCalledWith('hold');
  expect(narration.release).not.toHaveBeenCalled();
  hold?.onTouchEnd?.();
  expect(narration.release).toHaveBeenCalledWith('hold');
  hold?.onPressIn?.();
  hold?.onTouchCancel?.();
  expect(narration.release).toHaveBeenCalledTimes(2);
  expect(narration.done).not.toHaveBeenCalled();
});

it('offers the accessible tap alternative, beat history, Draw, and Done without a timeline', () => {
  const { button, narration } = photoReview();
  expect(button('Undo on this photo')?.accessibilityState?.disabled).toBe(true);
  expect(button('Redo on this photo')?.accessibilityState?.disabled).toBe(true);
  expect(button('Retry last thought')?.accessibilityState?.disabled).toBe(true);
  button('Start recording thought')?.onPress?.();
  expect(narration.press).toHaveBeenCalledWith('tap');
  button('Draw on photo')?.onPress?.();
  expect(narration.draw).toHaveBeenCalledTimes(1);
  button('Save photo and return to camera')?.onPress?.();
  expect(narration.done).toHaveBeenCalledTimes(1);
  const active = photoReview({ phase: 'recording', input: 'tap' });
  active.button('Stop recording thought')?.onPress?.();
  expect(active.narration.release).toHaveBeenCalledWith('tap');
  expect(active.button('Save photo and return to camera')?.accessibilityState?.disabled).toBe(true);
  const recorded = photoReview({
    history: addPhotoEdit(emptyPhotoHistory, {
      kind: 'voice',
      take: { uri: 'speech.m4a', durationMs: 1200 },
      replace: false,
    }),
  });
  expect(recorded.button('Retry last thought')?.onPress).toBe(recorded.narration.retry);
  expect(recorded.button('Undo on this photo')?.onPress).toBe(recorded.narration.undo);
});

it('offers the next shot during saving and differentiates a save retry from a new recording', () => {
  const onPhoto = jest.fn();
  const saving = photoReview({ phase: 'saving' }, { onPhoto });
  expect(saving.button('Take a photo')?.onPress).toBe(onPhoto);
  expect(saving.button('Close recorder')?.onPress).toBe(saving.onClose);
  const onRetake = jest.fn();
  expect(photoReview({ phase: 'saving' }, { onRetake }).button('Retake')?.onPress).toBe(onRetake);
  const failure = photoReview({ phase: 'failed', saved: { draftId: 'draft', clipId: 'clip' } });
  failure.button('Retry save')?.onPress?.();
  expect(failure.narration.done).toHaveBeenCalledTimes(1);
  expect(failure.narration.press).not.toHaveBeenCalled();
  expect(failure.button('Keep photo only')?.onPress).toBe(failure.narration.leaveFailure);
});
