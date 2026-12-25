import { beforeEach, expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';

import type { VoiceoverTake } from '@/db/schema';
import type { VoiceoverPart } from '@/core/media/voiceover-placement';
import type { DraftCaptions } from '@/features/transcription/use-draft-captions';
import { TranscriptConfirmation } from './transcript-confirmation';
import { draftWriteFailureVersion, flushDraftWrites, hasPendingDraftWrites } from './draft-writes';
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
    (update: T | ((previous: T) => T)) => {
      const next =
        typeof update === 'function'
          ? (update as (previous: T) => T)(mockSlots[slot] as T)
          : update;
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
jest.mock('@/features/recorder/sheet-stop-bar', () => ({
  useSheetStopBar: () => ({ insets: { top: 0, bottom: 0 }, stopBar: null }),
}));
jest.mock('@/components/primary-button', () => ({ PrimaryButton: 'PrimaryButton' }));
jest.mock('@/components/themed-text', () => ({ ThemedText: 'ThemedText' }));
jest.mock('./editor-controls', () => ({ CommandButton: 'CommandButton' }));
jest.mock('@/features/transcription/on-device-ai-sheet', () => ({
  OnDeviceAiSheet: 'OnDeviceAiSheet',
}));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}) }));
const mockRename = jest.fn<(draftId: string, takeId: string, name: string) => Promise<void>>();
jest.mock('@/db/voiceovers', () => ({
  renameVoiceoverTake: (draftId: string, takeId: string, name: string) =>
    mockRename(draftId, takeId, name),
}));
jest.mock('@/db/drafts', () => ({}));
jest.mock('@/db/captions', () => ({}));

const correct = jest.fn<(takeId: string, at: number) => void>();
const editCaption =
  jest.fn<(takeId: string, value: string, prior: string | null) => Promise<void>>();
type ButtonProps = {
  label?: string;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  value?: string;
  onChangeText?: (text: string) => void;
  onPress?: () => void;
  disabled?: boolean;
  children?: ReactNode;
};
function sheet(
  words: string[],
  preferredTakeId?: string,
  name: string | null = null,
  parts?: VoiceoverPart[],
  takeIds?: readonly string[],
  overrides?: Partial<VoiceoverTake>,
) {
  const take: VoiceoverTake & { parts?: VoiceoverPart[] } = {
    id: 'take',
    draftId: 'draft',
    sequence: 4,
    muted: false,
    recordingId: null,
    name,
    parts,
    filename: 'voice.caf',
    startMs: 0,
    trimStartMs: 0,
    trimEndMs: 3000,
    playbackRate: 1,
    pictureAnchor: null,
    durationMs: 3000,
    recordStartMs: 0,
    createdAt: 0,
    replacedSequence: null,
    replacedTrimEndMs: null,
    transcriptStatus: null,
    transcriptModel: null,
    transcriptWords: null,
    captionEdit: words.length
      ? JSON.stringify({
          file: 'voice.caf',
          words: words.map((text, i) => ({ text, t0: i * 100, t1: i * 100 + 50 })),
        })
      : null,
    ...overrides,
  };
  const buttons = new Map<string, ButtonProps>();
  function visit(node: ReactNode) {
    if (!isValidElement<ButtonProps>(node)) return;
    if (node.type === TranscriptConfirmation) {
      visit(TranscriptConfirmation(node.props as Parameters<typeof TranscriptConfirmation>[0]));
      return;
    }
    if (typeof node.props.children === 'string') buttons.set(node.props.children, node.props);
    if (node.props.label) buttons.set(node.props.label, node.props);
    if (node.props.accessibilityLabel) buttons.set(node.props.accessibilityLabel, node.props);
    if (node.props.accessibilityRole === 'alert') buttons.set('alert', node.props);
    Children.forEach(node.props.children, visit);
  }
  do {
    mockChanged = false;
    mockSlot = 0;
    buttons.clear();
    visit(
      VoiceoverTranscriptSheet({
        takes: (takeIds ?? (preferredTakeId ? ['take', 'overlap'] : ['take'])).map((id) =>
          id === take.id ? take : { ...take, id, sequence: 7, name: null },
        ),
        preferredTakeId,
        position: 0,
        totalMs: 3000,
        captions: {
          model: take.transcriptModel ? { id: take.transcriptModel } : null,
        } as DraftCaptions,
        onEditCaption: editCaption,
        onClose: () => {},
        onCorrect: correct,
      }),
    );
  } while (mockChanged);
  return (name: string) => buttons.get(name)!;
}
async function finishSave() {
  await flushDraftWrites();
  // The sheet handles the result after the barrier releases its pending write.
  await new Promise<void>((done) => setImmediate(done));
}
beforeEach(() => {
  mockSlots = [];
  correct.mockClear();
  editCaption.mockReset().mockResolvedValue(undefined);
  mockRename.mockReset().mockResolvedValue(undefined);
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

it('uses saved take numbers across gaps in the selector', () => {
  const first = sheet([], 'take');
  expect(first('Rename Take 4').label).toBe('Take 4');
  first('Next take').onPress!();
  expect(sheet([], 'take')('Rename Take 7').label).toBe('Take 7');
});

it('orders surviving narration words by their current beats and retakes from the right fragment', () => {
  const parts = [
    { startMs: 100, trimStartMs: 2000, trimEndMs: 2600, playbackRate: 1 },
    { startMs: 1800, trimStartMs: 0, trimEndMs: 600, playbackRate: 1 },
  ];
  const controls = () => sheet(['opening', 'cut', 'closing'], undefined, null, parts);
  controls()('Retake from word').onPress!();
  expect(correct).toHaveBeenLastCalledWith('take', 100);
  controls()('Next word').onPress!();
  controls()('Retake from word').onPress!();
  expect(correct).toHaveBeenLastCalledWith('take', 1800);
  expect(controls()('Next word').disabled).toBe(true);
});

it('allows renaming a single take before choosing a speech model and clearing its name', async () => {
  const first = sheet([]);
  expect(first('Choose speech model')).toBeDefined();
  first('Rename Take 4').onPress!();
  let field = sheet([])('Take name');
  expect(field.value).toBe('Take 4');
  field.onChangeText!('Résumé 🎤');
  sheet([])('Save name').onPress!();
  await finishSave();
  expect(mockRename).toHaveBeenCalledWith('draft', 'take', 'Résumé 🎤');

  const renamed = () => sheet([], undefined, 'Résumé 🎤');
  expect(renamed()('Rename Résumé 🎤').label).toBe('Résumé 🎤');
  renamed()('Rename Résumé 🎤').onPress!();
  field = renamed()('Take name');
  expect(field.value).toBe('Résumé 🎤');
  field.onChangeText!('');
  renamed()('Save name').onPress!();
  await finishSave();
  expect(mockRename).toHaveBeenLastCalledWith('draft', 'take', '');
  expect(sheet([])('Rename Take 4').label).toBe('Take 4');
});

it('keeps the entered name and preserves unrelated Undo history when a rename is rejected', async () => {
  const failures = draftWriteFailureVersion('draft');
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    mockRename.mockRejectedValueOnce(new Error('The draft is uploading.'));
    sheet([])('Rename Take 4').onPress!();
    sheet([])('Take name').onChangeText!('Narration intro');
    sheet([])('Save name').onPress!();
    expect(hasPendingDraftWrites('draft')).toBe(true);
    await finishSave();
    const form = sheet([]);
    expect(form('alert').children).toBe('The draft is uploading.');
    expect(form('Take name').value).toBe('Narration intro');
    expect(form('Save name').disabled).toBe(false);
    expect(draftWriteFailureVersion('draft')).toBe(failures);
    expect(hasPendingDraftWrites('draft')).toBe(false);
    form('Save name').onPress!();
    await finishSave();
    expect(mockRename).toHaveBeenCalledTimes(2);
  } finally {
    warn.mockRestore();
  }
});

const liveSheet = (ids: string[], preferred = 'overlap') =>
  sheet(['first', 'second'], preferred, null, undefined, ids);

it('confirms removal of only the chosen take’s recognized words and allows cancellation', async () => {
  const stored = {
    transcriptModel: 'speech',
    transcriptStatus: 'done',
    transcriptWords: JSON.stringify([{ text: 'hello', t0: 0, t1: 50 }]),
    captionEdit: null,
  } as const;
  const controls = (overrides?: Partial<VoiceoverTake>) =>
    sheet([], 'overlap', null, undefined, ['take', 'overlap'], { ...stored, ...overrides });
  controls()('Delete transcript').onPress!();
  expect(
    controls()('Delete all transcript words for Take 7? Your recording stays in the Pulse.'),
  ).toBeDefined();
  controls()('Cancel').onPress!();
  expect(editCaption).not.toHaveBeenCalled();
  expect(controls()('hello')).toBeDefined();
  controls()('Delete transcript').onPress!();
  controls()('Delete transcript').onPress!();
  await finishSave();
  const empty = JSON.stringify({ file: 'voice.caf', words: [] });
  expect(editCaption).toHaveBeenCalledTimes(1);
  expect(editCaption).toHaveBeenCalledWith('overlap', empty, null);
  const cleared = controls({ captionEdit: empty });
  expect(cleared('Transcript deleted from this take.')).toBeDefined();
  expect(cleared('Restore original words')).toBeDefined();
  expect(cleared('Delete transcript')).toBeUndefined();
});

it('keeps a failed deletion open with its error and closes after a successful retry', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const controls = () => sheet(['first']);
    const confirm = 'Delete all transcript words for Take 4? Your recording stays in the Pulse.';
    editCaption.mockRejectedValueOnce(new Error('This draft is uploading.'));
    controls()('Delete transcript').onPress!();
    controls()('Delete transcript').onPress!();
    await finishSave();
    const form = controls();
    expect(form(confirm)).toBeDefined();
    expect(form('alert').children).toBe('This draft is uploading.');
    expect(form('Delete transcript').disabled).toBe(false);
    form('Delete transcript').onPress!();
    await finishSave();
    expect(controls()(confirm)).toBeUndefined();
    expect(controls()('alert')).toBeUndefined();
    expect(editCaption).toHaveBeenCalledTimes(2);
    expect(editCaption.mock.calls[1]).toEqual(editCaption.mock.calls[0]);
  } finally {
    warn.mockRestore();
  }
});

it('requires a fresh review when the words change before deletion', () => {
  sheet(['first'])('Delete transcript').onPress!();
  sheet(['changed'])('Delete transcript').onPress!();
  const updated = sheet(['changed']);
  expect(updated('alert').children).toBe('The transcript changed. Review its words again.');
  expect(updated('changed')).toBeDefined();
  expect(editCaption).not.toHaveBeenCalled();
});

it('dismisses the delete confirmation when Undo removes the reviewed take', () => {
  liveSheet(['take', 'overlap'])('Delete transcript').onPress!();
  const remaining = liveSheet(['take']);
  expect(remaining('Cancel')).toBeUndefined();
  expect(remaining('Rename Take 4')).toBeDefined();
  expect(editCaption).not.toHaveBeenCalled();
});

it('keeps a valid selection and moves to a surviving take when Undo removes the selected take', () => {
  liveSheet(['take', 'overlap'])('Next word').onPress!();
  liveSheet(['take', 'overlap'], 'take')('Retake from word').onPress!();
  expect(correct).toHaveBeenLastCalledWith('overlap', 1000);
  const remaining = liveSheet(['take']);
  expect(remaining('Rename Take 4')).toBeDefined();
  remaining('Retake from word').onPress!();
  expect(correct).toHaveBeenLastCalledWith('take', 0);
  expect(remaining('Previous word').disabled).toBe(true);
  // Restoring the removed take does not steal a still valid selection.
  expect(liveSheet(['take', 'overlap'])('Rename Take 4')).toBeDefined();
});

it.each(['word', 'name'] as const)('dismisses the removed take’s unsaved %s input', (kind) => {
  const form = liveSheet(['take', 'overlap']);
  form(kind === 'word' ? 'Edit word' : 'Rename Take 7').onPress!();
  const input = kind === 'word' ? 'Narration word' : 'Take name';
  liveSheet(['take', 'overlap'])(input).onChangeText!('belongs to the removed take');
  const survivor = liveSheet(['take']);
  expect(survivor(input)).toBeUndefined();
  expect(survivor('Done').disabled).toBe(false);
  survivor('Retake from word').onPress!();
  expect(correct).toHaveBeenLastCalledWith('take', 0);
  expect(mockRename).not.toHaveBeenCalled();
});

it('shows the empty state when all takes disappear and selects a newly available take', () => {
  liveSheet(['take', 'overlap'])('Rename Take 7').onPress!();
  const empty = liveSheet([]);
  expect(empty('Record a take to see its transcript.')).toBeDefined();
  expect(empty('Take name')).toBeUndefined();
  expect(empty('Done').disabled).toBe(false);
  const restored = liveSheet(['take']);
  restored('Retake from word').onPress!();
  expect(correct).toHaveBeenLastCalledWith('take', 0);
});

it.each(['success', 'failure'] as const)(
  'ignores late %s from a save for a removed take',
  async (outcome) => {
    let finish!: () => void;
    mockRename.mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = () => (outcome === 'success' ? resolve() : reject(new Error('Removed take')));
        }),
    );
    const both = () => liveSheet(['take', 'overlap']);
    both()('Rename Take 7').onPress!();
    both()('Take name').onChangeText!('old name');
    both()('Save name').onPress!();
    await Promise.resolve();
    const survivor = () => liveSheet(['take']);
    expect(survivor()('Rename Take 4').disabled).toBe(false);
    survivor()('Rename Take 4').onPress!();
    survivor()('Take name').onChangeText!('new name');
    finish();
    await finishSave();
    const editing = survivor();
    expect(editing('Take name').value).toBe('new name');
    expect(editing('alert')).toBeUndefined();
    expect(mockRename).toHaveBeenCalledTimes(1);
    expect(mockRename).toHaveBeenCalledWith('draft', 'overlap', 'old name');
  },
);
