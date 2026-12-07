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

function controls(stillId?: string) {
  const press = jest.fn<() => undefined>();
  const release = jest.fn<(cancel?: boolean) => undefined>();
  const owner = voiceoverRecordingActions();
  const render = (phase: VoiceoverPhase, undoBusy = false) =>
    owner.forVoiceover({ phase, undoBusy, press, release, stillId });
  return { press, release, resetHold: owner.resetHold, render };
}

describe('voiceover recording controls', () => {
  it('offers standard Start activation without touch-down/up recording handlers', () => {
    const { render, press, release } = controls();
    const { toggle, hold } = render('ready');
    expect(toggle).toMatchObject({
      disabled: false,
      accessibilityRole: 'button',
      accessibilityLabel: 'Start recording voiceover',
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

  it.each(['starting', 'recording'] as const)('keeps Stop reachable during %s', (phase) => {
    const { render, press, release } = controls();
    const { toggle, hold } = render(phase, true);
    expect(toggle).toMatchObject({
      disabled: false,
      accessibilityLabel: 'Stop recording voiceover',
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

it.each([1, 2])('renders push-to-talk and tap recording on a still at font scale %s', (scale) => {
  mockFontScale = scale;
  const { press, release } = controls('picture');
  const voiceover = {
    phase: 'ready',
    stillId: 'picture',
    takes: [],
    press,
    release,
  } as unknown as Parameters<typeof VoiceoverControls>[0]['voiceover'];
  const ids: string[] = [];
  const labels: string[] = [];
  function visit(node: ReactNode) {
    if (typeof node === 'string') labels.push(node);
    if (!isValidElement<{ children?: ReactNode; testID?: string }>(node)) return;
    if (node.props.testID) ids.push(node.props.testID);
    Children.forEach(node.props.children, visit);
  }
  visit(VoiceoverControls({ voiceover, onDone: jest.fn(), onTranscript: jest.fn() }));
  expect(ids).toEqual(expect.arrayContaining(['voiceover.record', 'voiceover.toggle']));
  expect(labels).toContain(scale === 1 ? 'Hold to record' : 'Hold');
  expect(labels).toContain('Start');
});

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
  expect(live.toggle.accessibilityLabel).toBe('Stop recording voiceover');
  hold.onTouchEnd();
  hold.onTouchCancel();
  expect(press).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenLastCalledWith();
});
