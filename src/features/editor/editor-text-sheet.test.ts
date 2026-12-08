import { beforeEach, expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';

import { saveProjectDetails, setBeatTitle } from '@/db/drafts';
import { EditorTextSheet, type EditorTextField } from './editor-text-sheet';

// Drive the actual form handlers across renders without bringing up a native keyboard.
let mockSlots: unknown[] = [];
let mockSlot = 0;
function mockState<T>(initial: T | (() => T)) {
  const slot = mockSlot++;
  if (!(slot in mockSlots)) {
    mockSlots[slot] = typeof initial === 'function' ? (initial as () => T)() : initial;
  }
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
}));
jest.mock('react-native', () => ({
  Keyboard: { dismiss: () => {} },
  StyleSheet: { create: (styles: unknown) => styles },
  KeyboardAvoidingView: 'KeyboardAvoidingView',
  Modal: 'Modal',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
jest.mock('@/db/drafts', () => ({ saveProjectDetails: jest.fn(), setBeatTitle: jest.fn() }));
jest.mock('@/components/icon', () => ({ Icon: 'Icon' }));
jest.mock('@/components/primary-button', () => ({ PrimaryButton: 'PrimaryButton' }));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}) }));
jest.mock('@/features/recorder/sheet-stop-bar', () => ({
  useSheetStopBar: () => ({ insets: { top: 0, bottom: 0 }, stopBar: null }),
}));

const project = {
  kind: 'project-details',
  draftId: 'draft',
  focus: 'title',
  name: '  Trip  ',
  fallback: 'Untitled',
  description: '  From narration.  ',
  generated: true,
  beats: [
    { segmentId: 'ordinary', label: '7', title: '  Imported beat  ' },
    { segmentId: 'constructor', label: '3', title: 'River' },
  ],
} satisfies EditorTextField;
const close = jest.fn();
type Control = {
  accessibilityLabel?: string;
  testID?: string;
  accessibilityRole?: string;
  label?: string;
  value?: string;
  onChangeText?: (value: string) => void;
  onPress?: () => void | Promise<void>;
  ref?: (input: { focus(): void }) => void;
  children?: ReactNode;
};
function render(focus: 'title' | 'description' = 'title', beats = project.beats) {
  mockSlot = 0;
  const modal = EditorTextSheet({
    field: { ...project, focus, beats },
    needsSpeechModel: false,
    onClose: close,
  });
  const controls = new Map<string, Control>();
  const visibleText: string[] = [];
  function visit(node: ReactNode) {
    if (typeof node === 'string') visibleText.push(node);
    if (!isValidElement<Control>(node)) return;
    const key = node.props.accessibilityLabel ?? node.props.label ?? node.props.accessibilityRole;
    if (key) controls.set(key, node.props);
    if (node.props.testID) controls.set(node.props.testID, node.props);
    Children.forEach(node.props.children, visit);
  }
  visit(modal);
  return {
    visibleText,
    control: (name: string) => {
      const result = controls.get(name);
      if (!result) throw new Error(`Missing control: ${name}`);
      return result;
    },
    show: () => modal.props.onShow(),
  };
}

beforeEach(() => {
  mockSlots = [];
  jest.clearAllMocks();
});

it.each(['title', 'description'] as const)('opens with the requested %s field focused', (focus) => {
  const { control, show } = render(focus);
  const focused = jest.fn();
  for (const name of [
    'Project title',
    'Description',
    'editor.project-details.beat.ordinary',
    'editor.project-details.beat.constructor',
  ]) {
    control(name).ref!({ focus: () => focused(name) });
  }
  show();
  expect(focused.mock.calls).toEqual([[focus === 'title' ? 'Project title' : 'Description']]);
});

it('saves only the edited beat by ID and leaves imported whitespace and generated wording intact', async () => {
  const { control } = render('description');
  expect(control('editor.project-details.beat.constructor').value).toBe('River');
  control('editor.project-details.beat.constructor').onChangeText!('Downstream');
  await render('description').control('Save').onPress!();
  expect(jest.mocked(saveProjectDetails).mock.calls).toEqual([
    ['draft', { beatTitles: [{ segmentId: 'constructor', title: 'Downstream' }] }],
  ]);
  expect(setBeatTitle).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

it.each(['title', 'description'] as const)(
  'keeps each numbered label visible when opened from %s',
  (focus) => {
    const beats = [...project.beats].reverse();
    const sheet = () => render(focus, beats);
    const numbered = () => sheet().visibleText.filter((label) => /^Beat \d+$/.test(label));
    const input = () => sheet().control('editor.project-details.beat.constructor');
    expect(numbered()).toEqual(['Beat 3', 'Beat 7']);
    expect(input().value).toBe('River');
    for (const value of ['Crossing', '']) {
      input().onChangeText!(value);
      expect(input().accessibilityLabel).toBe('Beat 3 title');
      expect(input().value).toBe(value);
      expect(numbered()).toEqual(['Beat 3', 'Beat 7']);
    }
  },
);

it('keeps generated wording explicitly when the checkbox is selected', async () => {
  render().control('checkbox').onPress!();
  await render().control('Save').onPress!();
  expect(saveProjectDetails).toHaveBeenCalledWith('draft', {
    description: project.description,
    beatTitles: [],
  });
});

it('discards every field on Cancel', async () => {
  const { control } = render();
  control('Project title').onChangeText!('Replacement name');
  control('Description').onChangeText!('Replacement description');
  control('editor.project-details.beat.ordinary').onChangeText!('');
  await render().control('Cancel').onPress!();
  expect(close).toHaveBeenCalledTimes(1);
  expect(saveProjectDetails).not.toHaveBeenCalled();
  expect(setBeatTitle).not.toHaveBeenCalled();
});
