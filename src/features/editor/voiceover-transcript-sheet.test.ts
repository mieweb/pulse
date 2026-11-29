import { beforeEach, expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';

import type { VoiceoverTake } from '@/db/schema';
import type { DraftCaptions } from '@/features/transcription/use-draft-captions';
import { VoiceoverTranscriptSheet } from './voiceover-transcript-sheet';

// The project tests without a native renderer. Drive the sheet's buttons across live take
// updates, retaining React state and finishing any render-time state adjustment before a tap.
let mockSlots: unknown[];
let mockSlot = 0;
let mockChanged = false;
function mockState<T>(initial: T | (() => T)) {
  const slot = mockSlot++;
  if (!(slot in mockSlots))
    mockSlots[slot] = typeof initial === 'function' ? (initial as () => T)() : initial;
  return [
    mockSlots[slot] as T,
    (next: T) => {
      mockChanged = mockChanged || mockSlots[slot] !== next;
      mockSlots[slot] = next;
    },
  ] as const;
}
jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useState: mockState,
  useRef: (value: unknown) => mockState(() => ({ current: value }))[0],
  useEffect: () => {},
}));
jest.mock('react-native', () => ({
  I18nManager: { isRTL: false },
  StyleSheet: { create: (value: unknown) => value },
  KeyboardAvoidingView: 'KeyboardAvoidingView',
  Modal: 'Modal',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
jest.mock('@/components/primary-button', () => ({ PrimaryButton: 'PrimaryButton' }));
jest.mock('./editor-controls', () => ({ CommandButton: 'CommandButton' }));
jest.mock('@/features/transcription/on-device-ai-sheet', () => ({
  OnDeviceAiSheet: 'OnDeviceAiSheet',
}));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}) }));
jest.mock('@/db/voiceovers', () => ({}));
jest.mock('./draft-writes', () => ({}));
jest.mock('@/db/captions', () => ({}));

const correct = jest.fn<(takeId: string, at: number) => void>();
type ButtonProps = {
  label?: string;
  onPress?: () => void;
  disabled?: boolean;
  children?: ReactNode;
};
function sheet(words: string[], preferredTakeId?: string) {
  const take = {
    id: 'take',
    filename: 'voice.caf',
    startMs: 0,
    trimStartMs: 0,
    trimEndMs: 3000,
    playbackRate: 1,
    captionEdit: JSON.stringify({
      file: 'voice.caf',
      words: words.map((text, i) => ({ text, t0: i * 100, t1: i * 100 + 50 })),
    }),
  } as VoiceoverTake;
  const buttons = new Map<string, ButtonProps>();
  function visit(node: ReactNode) {
    if (!isValidElement<ButtonProps>(node)) return;
    if (node.props.label) buttons.set(node.props.label, node.props);
    Children.forEach(node.props.children, visit);
  }
  do {
    mockChanged = false;
    mockSlot = 0;
    buttons.clear();
    visit(
      VoiceoverTranscriptSheet({
        takes: preferredTakeId ? [take, { ...take, id: 'overlap' }] : [take],
        preferredTakeId,
        position: 0,
        totalMs: 3000,
        captions: { model: null } as DraftCaptions,
        onClose: () => {},
        onCorrect: correct,
      }),
    );
  } while (mockChanged);
  return (name: string) => buttons.get(name)!;
}
beforeEach(() => {
  mockSlots = [];
  correct.mockClear();
});

it('moves Previous from the displayed word after deleting the selected final word', () => {
  const words = ['one', 'two', 'three'];
  sheet(words)('Next word').onPress!();
  sheet(words)('Next word').onPress!();
  const remaining = words.slice(0, 2);
  const button = sheet(remaining);
  expect(button('Next word').disabled).toBe(true);
  button('Previous word').onPress!();
  sheet(remaining)('Retake from word').onPress!();
  expect(correct).toHaveBeenCalledWith('take', 0);
  expect(sheet(remaining)('Previous word').disabled).toBe(true);
});

it('keeps the surviving selection when deleted words are restored', () => {
  const words = ['one', 'two', 'three'];
  sheet(words)('Next word').onPress!();
  sheet(words)('Next word').onPress!();
  sheet(words.slice(0, 2));
  expect(sheet(words.slice(0, 1))('Previous word').disabled).toBe(true);
  sheet(words)('Retake from word').onPress!();
  expect(correct).toHaveBeenCalledWith('take', 0);
});

it('opens the explicitly selected narration take when a second take overlaps the playhead', () => {
  const button = sheet(['first'], 'take');
  expect(button('Previous take').disabled).toBe(true);
  button('Retake from word').onPress!();
  expect(correct).toHaveBeenCalledWith('take', 0);
});
