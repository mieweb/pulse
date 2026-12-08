import { beforeEach, expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';

import { ButtonPair } from '@/components/button-pair';
import type { BeatTranscriptEdit, TranscriptCutRequest } from '@/db/drafts';
import type { Segment } from '@/db/schema';
import type { ScreenCapturePort } from '@/features/recorder/contract';
import { TranscriptConfirmation } from './transcript-confirmation';
import { TranscriptEditorSheet, type TranscriptSource } from './transcript-editor-sheet';
import { TranscriptModeSwitch } from './transcript-toolbar';
import { TranscriptWordForm } from './transcript-word-form';

// Drive the sheet across taps with React elements and retained hook state. Native gestures,
// keyboard presentation, and layout are exercised in the simulator.
let mockSlots: unknown[] = [];
let mockSlot = 0;
function mockState<T>(initial: T | (() => T)) {
  const slot = mockSlot++;
  if (!(slot in mockSlots))
    mockSlots[slot] = typeof initial === 'function' ? (initial as () => T)() : initial;
  return [
    mockSlots[slot] as T,
    (next: T | ((previous: T) => T)) => {
      mockSlots[slot] =
        typeof next === 'function' ? (next as (previous: T) => T)(mockSlots[slot] as T) : next;
    },
  ] as const;
}
jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useState: mockState,
  useRef: (initial: unknown) => mockState(() => ({ current: initial }))[0],
  useEffect: () => {},
}));
jest.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (options: { ios: unknown }) => options.ios },
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
  Keyboard: { dismiss: () => {} },
  I18nManager: { isRTL: false },
  StyleSheet: { create: (styles: unknown) => styles },
  Modal: 'Modal',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  View: 'View',
  TextInput: 'TextInput',
  KeyboardAvoidingView: 'KeyboardAvoidingView',
}));
jest.mock('@/features/recorder/sheet-stop-bar', () => ({
  useSheetStopBar: (port?: ScreenCapturePort) => ({
    insets: { top: 0, bottom: 0 },
    stopBar: port
      ? jest.requireActual<typeof import('react')>('react').createElement('MockStopBar', {
          accessibilityLabel: 'Stop recording',
        })
      : null,
  }),
}));
jest.mock('react-native-reanimated', () => ({ ScrollView: 'ScrollView' }));
jest.mock('react-native-gesture-handler', () => ({
  GestureDetector: 'GestureDetector',
  GestureHandlerRootView: 'GestureHandlerRootView',
}));
jest.mock('@mieweb/pulse-editor', () => ({}), { virtual: true });
jest.mock('@/features/transcription/audio-pause-analysis', () => ({}));
jest.mock('@/db/client', () => ({}));
jest.mock('@/components/icon', () => ({ Icon: 'Icon' }));
jest.mock('@/components/themed-text', () => ({ ThemedText: 'ThemedText' }));
jest.mock('@/components/primary-button', () => ({ PrimaryButton: 'PrimaryButton' }));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}) }));
jest.mock('./editor-controls', () => ({ CommandButton: 'CommandButton' }));
jest.mock('./use-transcript-drag', () => ({
  useTranscriptDrag: () => ({
    cancel: () => {},
    consumePress: () => false,
    isActive: () => false,
  }),
}));

const words = [
  { text: 'lost', t0: 100, t1: 150 },
  { text: 'noise', t0: 200, t1: 250 },
];
const source: TranscriptSource = {
  segment: {
    id: 'clip',
    originalFilename: 'clip.mp4',
    durationMs: 4000,
    captionEdit: null,
  } as Segment,
  sourceKey: 'reviewed clip',
  uri: 'file://clip.mp4',
  label: 'Beat 1',
  words,
  hasTranscript: true,
  fps: 30,
  transcript: { file: 'clip.mp4', model: 'model', words: JSON.stringify(words) },
};
let reviewedSource: TranscriptSource;
const onEdit = jest
  .fn<(edits: BeatTranscriptEdit[]) => Promise<void>>()
  .mockResolvedValue(undefined);
const onApply = jest
  .fn<(cuts: TranscriptCutRequest[]) => Promise<void>>()
  .mockResolvedValue(undefined);
const onClose = jest.fn();
type Control = {
  label?: string;
  accessibilityLabel?: string;
  testID?: string;
  disabled?: boolean;
  selected?: boolean;
  value?: string;
  onPress?: () => void;
  onChangeText?: (text: string) => void;
  children?: ReactNode;
  accessibilityState?: { checked?: boolean; selected?: boolean };
  accessibilityElementsHidden?: boolean;
};
function render(screenCapture?: ScreenCapturePort) {
  mockSlot = 0;
  const controls = new Map<string, Control>();
  function visit(node: ReactNode) {
    if (!isValidElement<Control>(node)) return;
    if (node.props.accessibilityElementsHidden) return;
    if (
      node.type === TranscriptModeSwitch ||
      node.type === TranscriptConfirmation ||
      node.type === TranscriptWordForm ||
      node.type === ButtonPair
    ) {
      const component = node.type as (props: unknown) => ReactNode;
      visit(component(node.props));
      return;
    }
    const props = node.props;
    for (const key of [props.label, props.testID, props.accessibilityLabel]) {
      if (key) controls.set(key, props);
    }
    Children.forEach(props.children, visit);
  }
  visit(
    TranscriptEditorSheet({
      sources: [reviewedSource],
      initialClipId: 'clip',
      screenCapture,
      onEdit,
      onApply,
      onClose,
      onPreview: () => {},
      onStopPreview: () => {},
    }),
  );
  return controls;
}
function press(label: string) {
  const control = render().get(label);
  expect(control?.onPress).toBeDefined();
  expect(control?.disabled).not.toBe(true);
  control!.onPress!();
}
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => {
  mockSlots = [];
  reviewedSource = source;
  jest.clearAllMocks();
});

it('clears caption selections on entering Cut video and requires an explicit cut review', async () => {
  const firstWord = 'Beat 1, word 1: lost';
  expect(render().get('Captions')?.selected).toBe(true);
  press(firstWord);
  press('Cut video');
  expect(render().get(firstWord)?.accessibilityState?.checked).toBe(false);
  expect(render().get('Review cuts')?.disabled).toBe(true);
  expect(onApply).not.toHaveBeenCalled();
  press(firstWord);
  expect(render().get('Review cuts')?.disabled).toBe(false);
  press('Review cuts');
  press('Cancel');
  expect(onApply).not.toHaveBeenCalled();
  press('Review cuts');
  press('Cut video');
  await settled();
  expect(onApply).toHaveBeenCalledTimes(1);
  expect(onApply.mock.calls[0][0][0].ranges).toEqual([{ startMs: 1000, endMs: 1500 }]);
  expect(onEdit).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('corrects and hides displayed captions in sequence while Cut video retains the recorded words', async () => {
  press('Beat 1, word 1: lost');
  press('Edit word');
  expect(render().get('Save')?.disabled).toBe(true);
  render().get('Caption text')!.onChangeText!('last');
  press('Save');
  await settled();
  expect(onEdit.mock.calls).toHaveLength(1);
  const [correction] = onEdit.mock.calls[0][0];
  expect(correction).toMatchObject({
    clipId: 'clip',
    captionKey: null,
    transcript: source.transcript,
  });
  expect(correction.words).toEqual([
    { text: 'last', t0: 100, t1: 150, start: true },
    { text: 'noise', t0: 200, t1: 250 },
  ]);
  expect(render().get('Beat 1, word 1: last')).toBeDefined();
  press('Beat 1, word 2: noise');
  press('Hide words');
  await settled();
  const [hidden] = onEdit.mock.calls[1][0];
  expect(hidden.captionKey).toBe(JSON.stringify({ file: 'clip.mp4', words: correction.words }));
  expect(hidden.words).toEqual([correction.words[0]]);
  expect(render().has('Beat 1, word 2: noise')).toBe(false);
  expect(onClose).not.toHaveBeenCalled();
  press('Cut video');
  expect(render().has('Beat 1, word 1: lost')).toBe(true);
  expect(render().has('Beat 1, word 2: noise')).toBe(true);
  expect(onApply).not.toHaveBeenCalled();
});

it('can correct and hide rounded zero-duration caption words while footage selection requires a duration', async () => {
  const recognized = [
    { text: 'brief', t0: 100, t1: 101 },
    { text: 'echo', t0: 200, t1: 200 },
  ];
  reviewedSource = {
    ...source,
    words: recognized,
    transcript: { file: 'clip.mp4', model: 'model', words: JSON.stringify(recognized) },
  };
  press('Beat 1, word 1: brief');
  press('Edit word');
  render().get('Caption text')!.onChangeText!('one two three');
  press('Save');
  await settled();

  press('Beat 1, word 1: one');
  press('Edit word');
  render().get('Caption text')!.onChangeText!('first');
  press('Save');
  await settled();
  press('Beat 1, word 3: three');
  press('Hide words');
  await settled();
  expect(onEdit.mock.lastCall![0][0].words).toEqual([
    { text: 'first', t0: 100, t1: 100, start: true },
    { text: 'two', t0: 100, t1: 101 },
    recognized[1],
  ]);

  press('Cut video');
  expect(render().has('Beat 1, word 1: brief')).toBe(true);
  expect(render().has('Beat 1, word 2: echo')).toBe(false);
});

it('moves to the preceding visible word with one button press after hiding the end of a caption', async () => {
  press('Beat 1, word 2: noise');
  press('Edit word');
  render().get('Caption text')!.onChangeText!('noise from glasses');
  press('Save');
  await settled();
  press('Beat 1, word 3: from');
  press('Beat 1, word 4: glasses');
  press('Hide words');
  await settled();

  press('Selection tools');
  expect(render().get('noise')?.accessibilityState?.checked).toBe(false);
  expect(render().get('Next transcript item')?.disabled).toBe(true);
  press('Previous transcript item');
  expect(render().get('lost')?.accessibilityState?.checked).toBe(false);
  expect(render().get('Previous transcript item')?.disabled).toBe(true);
});

it('keeps a live screen recording’s Stop available in word editing and both confirmations', () => {
  const port = {} as ScreenCapturePort;
  const stop = () => render(port).get('Stop recording');
  expect(stop()).toBeDefined();
  press('Beat 1, word 1: lost');
  press('Edit word');
  expect(stop()).toBeDefined();
  press('Cancel');
  press('Delete transcript');
  expect(stop()).toBeDefined();
  press('Cancel');
  press('Cut video');
  press('Beat 1, word 1: lost');
  press('Review cuts');
  expect(stop()).toBeDefined();
});
