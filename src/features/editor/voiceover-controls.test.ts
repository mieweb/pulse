import { describe, expect, it, jest } from '@jest/globals';

import { Children, isValidElement, type ReactNode } from 'react';

import { VoiceoverControls, voiceoverRecordingActions } from './voiceover-controls';
import type { VoiceoverPhase } from './voiceover-session';

let mockFontScale = 1;
jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useState: (initial: unknown) => [typeof initial === 'function' ? initial() : initial, jest.fn()],
  useEffect: () => {},
}));
jest.mock('react-native', () => ({
  I18nManager: { isRTL: false },
  useWindowDimensions: () => ({ width: 390, fontScale: mockFontScale }),
  Pressable: 'Pressable',
  View: 'View',
  Text: 'Text',
  ScrollView: 'ScrollView',
  Platform: { OS: 'ios' },
  StyleSheet: { create: <T>(styles: T) => styles },
}));
jest.mock('./editor-controls', () => ({ CommandButton: () => null }));
jest.mock('@/components/icon', () => ({ Icon: () => null }));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}) }));
jest.mock('@/constants/theme', () => ({ Accent: '#f00' }));

function controls(stillId?: string, extendBeat = !!stillId) {
  const press = jest.fn<() => undefined>();
  const release = jest.fn<(cancel?: boolean) => undefined>();
  const owner = voiceoverRecordingActions();
  const render = (phase: VoiceoverPhase, mixBusy = false) =>
    owner.forVoiceover({ phase, mixBusy, press, release, stillId }, extendBeat);
  return { press, release, resetHold: owner.resetHold, render };
}

describe('voiceover recording controls', () => {
  it('offers standard Start activation without touch-down/up recording handlers', () => {
    const { render, press, release } = controls();
    const { toggle, hold } = render('ready');
    expect(toggle).toMatchObject({
      disabled: false,
      accessibilityRole: 'button',
      accessibilityLabel: 'Start recording narration',
      accessibilityState: { disabled: false, busy: false },
    });
    expect(toggle).not.toHaveProperty('onPressIn');
    expect(toggle).not.toHaveProperty('onPressOut');
    expect(toggle).not.toHaveProperty('onTouchEnd');
    expect(hold).toMatchObject({
      accessible: false,
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
    toggle.onPress();
    expect(press).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
  });

  it('can cancel an Extend video take while its end frame is being prepared', () => {
    const { render, release } = controls(undefined, true);
    const { toggle } = render('starting');
    expect(toggle.accessibilityLabel).toBe('Cancel microphone startup');
    toggle.onPress();
    expect(release).toHaveBeenCalledWith(true);
  });

  it.each(['starting', 'recording'] as const)('keeps Stop reachable during %s', (phase) => {
    const { render, press, release } = controls();
    const { toggle, hold } = render(phase, true);
    expect(toggle).toMatchObject({
      disabled: false,
      accessibilityLabel: 'Stop recording narration',
      accessibilityState: { disabled: false, busy: false },
    });
    expect(hold.disabled).toBe(false);
    toggle.onPress();
    expect(release).toHaveBeenCalledTimes(1);
    expect(press).not.toHaveBeenCalled();
  });

  it.each(['preparing', 'saving', 'failed'] as const)('blocks Start during %s', (phase) => {
    const { render, press, release } = controls();
    const { toggle, hold } = render(phase);
    expect(toggle.disabled).toBe(true);
    expect(toggle.accessibilityState.disabled).toBe(true);
    expect(toggle.accessibilityState.busy).toBe(phase !== 'failed');
    expect(hold.disabled).toBe(true);
    toggle.onPress();
    hold.onPressIn();
    hold.onTouchEnd();
    expect(press).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it('blocks both start methods while Undo is in progress', () => {
    const { render, press } = controls();
    const { toggle, hold } = render('ready', true);
    expect(toggle.accessibilityState.disabled).toBe(true);
    expect(hold.disabled).toBe(true);
    toggle.onPress();
    hold.onPressIn();
    expect(press).not.toHaveBeenCalled();
  });

  it('saves a hold on actual release once, with no delayed Pressability callback', () => {
    const { render, press, release } = controls();
    const first = render('ready').hold;
    first.onPressIn();
    expect(render('recording').hold.disabled).toBe(false);
    first.onTouchEnd();
    first.onTouchCancel();
    expect(release).toHaveBeenCalledTimes(1);
    const second = render('ready').hold;
    second.onPressIn();
    expect(press).toHaveBeenCalledTimes(2);
    // An old onPressOut may arrive after a new take starts; neither take registers it.
    expect(first).not.toHaveProperty('onPressOut');
    expect(second).not.toHaveProperty('onPressOut');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('does not let raw hold-release callbacks stop a recording started with Start', () => {
    const { render, press, release } = controls();
    const ready = render('ready');
    ready.toggle.onPress();
    ready.hold.onTouchEnd();
    ready.hold.onTouchCancel();
    const recording = render('recording');
    recording.hold.onPressIn();
    recording.hold.onTouchEnd();
    expect(press).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    recording.toggle.onPress();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('lets Start replace interrupted hold ownership before a late raw release', () => {
    const { render, press, release } = controls();
    const old = render('ready').hold;
    old.onPressIn();
    render('failed');
    render('ready').toggle.onPress();
    old.onTouchCancel();
    expect(release).not.toHaveBeenCalled();
    expect(press).toHaveBeenCalledTimes(2);
  });

  it('does not let interrupted hold ownership block a new hold after Retry', () => {
    const { render, press } = controls();
    render('ready').hold.onPressIn();
    render('failed');
    render('ready').hold.onPressIn();
    expect(press).toHaveBeenCalledTimes(2);
  });

  it('clears an interrupted hold even when its view never sends touch-cancel', () => {
    const { render, resetHold, press, release } = controls();
    const old = render('ready').hold;
    old.onPressIn();
    resetHold();
    old.onTouchEnd();
    expect(release).not.toHaveBeenCalled();
    const next = render('ready').hold;
    next.onPressIn();
    next.onTouchEnd();
    expect(press).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('lets Stop finish a physical hold without saving again when the finger lifts', () => {
    const { render, release } = controls();
    const hold = render('ready').hold;
    hold.onPressIn();
    render('starting').toggle.onPress();
    hold.onTouchEnd();
    expect(release).toHaveBeenCalledTimes(1);
  });
});

type ControlProps = {
  children?: ReactNode;
  testID?: string;
  accessibilityRole?: string;
  accessibilityState?: { checked?: boolean; disabled?: boolean };
  accessibilityValue?: { text: string };
  disabled?: boolean;
  onPress?: () => void;
};

function panel(phase: VoiceoverPhase, extendBeat: boolean, muted?: boolean, error?: string) {
  const onMuteTake = jest.fn();
  const onToggleExtendBeat = jest.fn();
  const onDone = jest.fn();
  const { press, release } = controls('picture');
  const voiceover = {
    phase,
    error,
    stillId: extendBeat ? 'picture' : undefined,
    takes:
      muted == null
        ? []
        : [
            { id: 'one', muted: false },
            { id: 'two', muted },
          ],
    selectedTakeId: muted == null ? undefined : 'two',
    press,
    release,
    busy: ['starting', 'recording', 'saving'].includes(phase),
  } as unknown as Parameters<typeof VoiceoverControls>[0]['voiceover'];
  const rows: string[][] = [];
  const buttons = new Map<string, ControlProps>();
  const labels: string[] = [];
  function visit(node: ReactNode, row: string[]) {
    if (typeof node === 'string') labels.push(node);
    if (!isValidElement<ControlProps>(node)) return;
    if (typeof node.type === 'function') {
      visit((node.type as (props: ControlProps) => ReactNode)(node.props), row);
      return;
    }
    if (node.type === 'View') {
      row = [];
      rows.push(row);
    }
    if (node.props.testID) {
      row.push(node.props.testID);
      buttons.set(node.props.testID, node.props);
    }
    Children.forEach(node.props.children, (child) => visit(child, row));
  }
  visit(
    VoiceoverControls({
      voiceover,
      extendBeat,
      onToggleExtendBeat,
      onMuteTake,
      onDone,
      onTranscript: jest.fn(),
    }),
    [],
  );
  return { rows, buttons, labels, onDone, onToggleExtendBeat, onMuteTake };
}

it.each([1, 2])(
  'offers both timing choices and keeps Done beside Start at font scale %s',
  (scale) => {
    mockFontScale = scale;
    for (const extend of [false, true]) {
      const { rows, buttons, labels, onToggleExtendBeat, onDone } = panel('ready', extend);
      expect(buttons.has('voiceover.mute.voiceover')).toBe(false);
      expect(buttons.has('voiceover.mute.source')).toBe(false);
      expect(rows).toContainEqual(['voiceover.thisBeat', 'voiceover.acrossBeats']);
      expect(rows).toContainEqual(['voiceover.record', 'voiceover.toggle', 'voiceover.done']);
      expect(labels).toContain(scale === 1 ? 'Hold to record' : 'Hold');
      expect(labels).toEqual(
        expect.arrayContaining(['Start', 'Done', 'This beat', 'Across beats']),
      );
      for (const id of ['voiceover.thisBeat', 'voiceover.acrossBeats']) {
        const choice = buttons.get(id);
        const selected = (id === 'voiceover.thisBeat') === extend;
        expect(choice).toMatchObject({
          accessibilityRole: 'radio',
          accessibilityState: { checked: selected, disabled: false },
        });
        onToggleExtendBeat.mockClear();
        choice?.onPress?.();
        expect(onToggleExtendBeat).toHaveBeenCalledTimes(selected ? 0 : 1);
      }
      buttons.get('voiceover.done')?.onPress?.();
      expect(onDone).toHaveBeenCalledTimes(1);
    }
  },
);

it.each([1, 2])(
  'explains temporary preview silence only during recording at font scale %s',
  (scale) => {
    mockFontScale = scale;
    const status = 'Preview audio temporarily muted';
    for (const extend of [false, true]) {
      const { buttons, labels } = panel('recording', extend);
      expect(labels.join(' ')).toContain('Recording…');
      expect(labels.join(' ')).toContain(status);
      expect(buttons.get('voiceover.toggle')).toMatchObject({
        accessibilityLabel: 'Stop recording narration',
        accessibilityValue: { text: status },
        disabled: false,
      });
      for (const phase of ['preparing', 'starting', 'ready', 'saving', 'failed'] as const) {
        const idle = panel(phase, extend);
        expect(idle.labels.join(' ')).not.toContain(status);
        expect(idle.buttons.get('voiceover.toggle')?.accessibilityValue).toBeUndefined();
      }
    }
  },
);

it.each([1, 2])('only offers Fit to beat when recording across beats at font scale %s', (scale) => {
  mockFontScale = scale;
  expect(panel('ready', false).buttons.has('voiceover.fit')).toBe(true);
  expect(panel('ready', true).buttons.has('voiceover.fit')).toBe(false);
});

it.each(['starting', 'recording', 'saving'] as const)(
  'locks the current choice during %s',
  (phase) => {
    const { buttons } = panel(phase, true);
    expect(buttons.get('voiceover.thisBeat')?.disabled).toBe(true);
    expect(buttons.get('voiceover.acrossBeats')?.disabled).toBe(true);
    expect(buttons.get('voiceover.done')?.disabled).toBe(true);
  },
);

it.each([1, 2])(
  'shows and describes the failure beside Retry and Done at font scale %s',
  (scale) => {
    mockFontScale = scale;
    const error = 'The preview is still finding your spot. Wait a moment, then tap Retry.';
    const { buttons, labels, rows } = panel('failed', true, undefined, error);
    expect(labels).toEqual(expect.arrayContaining(['Retry', 'Done', error]));
    expect(rows).toContainEqual(['voiceover.retry', 'voiceover.done']);
    expect(buttons.get('voiceover.retry')).toMatchObject({
      accessibilityRole: 'button',
      accessibilityHint: error,
    });
    expect(buttons.get('voiceover.done')?.disabled).toBe(false);
  },
);

it('cancels a pending still start on tap and finishes a live hold on release', () => {
  const { render, press, release } = controls('picture');
  render('ready').toggle.onPress();
  const starting = render('starting');
  expect(starting.toggle.accessibilityLabel).toBe('Cancel microphone startup');
  starting.toggle.onPress();
  expect(release).toHaveBeenLastCalledWith(true);
  const hold = render('ready').hold;
  hold.onPressIn();
  const live = render('recording');
  expect(live.toggle.accessibilityLabel).toBe('Stop recording narration');
  hold.onTouchEnd();
  hold.onTouchCancel();
  expect(press).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenLastCalledWith();
});

it('offers a labeled action for just the selected take and disables it while recording', () => {
  mockFontScale = 1;
  for (const muted of [false, true]) {
    const { buttons, labels, onMuteTake } = panel('ready', false, muted);
    expect(labels).toContain(muted ? 'Unmute take' : 'Mute take');
    buttons.get('voiceover.selectedMute')?.onPress?.();
    expect(onMuteTake).toHaveBeenCalledWith('two');
  }
  expect(panel('recording', false, true).buttons.get('voiceover.selectedMute')?.disabled).toBe(
    true,
  );
  expect(panel('ready', false).buttons.has('voiceover.selectedMute')).toBe(false);
});
