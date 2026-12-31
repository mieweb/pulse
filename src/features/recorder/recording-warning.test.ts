import { expect, it, jest } from '@jest/globals';

import { queuedLessonAction, RecordingWarning } from './recording-warning';

jest.mock('react-native', () => ({
  Pressable: 'Pressable',
  Text: 'Text',
  StyleSheet: { create: (styles: unknown) => styles },
}));
jest.mock('@/components/glass-pill', () => ({ GlassPill: 'GlassPill' }));
jest.mock('@/constants/theme', () => ({ Spacing: { two: 8, three: 12 } }));

it.each<['review' | 'long', string]>([
  ['review', 'Keep it short'],
  ['long', 'Trim later'],
])('makes the %s warning tappable both during and after the take', (warning, title) => {
  const onPress = jest.fn();
  const render = (recording: boolean, queued: boolean) =>
    RecordingWarning({ recording, warning, queued, onPress }).props;
  const live = render(true, false);
  expect(live).toMatchObject({
    accessibilityRole: 'button',
    accessibilityLabel: `${title}. Why shorter?`,
    accessibilityHint: 'Play The shorter letter after recording stops',
  });
  live.onPress();
  const queued = render(true, true);
  expect(queued).toMatchObject({
    accessibilityLabel: 'Lesson queued after recording. Cancel',
    accessibilityState: { selected: true },
  });
  queued.onPress();
  const saved = render(false, false);
  expect(saved.accessibilityHint).toBe('Play The shorter letter');
  saved.onPress();
  expect(onPress).toHaveBeenCalledTimes(3);
});

it('defers the lesson through recording, saving, and another queued take', () => {
  const during = { leaving: false, recording: true, saved: false, ready: false };
  expect(queuedLessonAction(during)).toBe('wait');
  const next = { ...during, saved: true };
  expect(queuedLessonAction(next)).toBe('wait');
  const backgrounded = { ...next, recording: false };
  expect(queuedLessonAction(backgrounded)).toBe('wait');
  expect(queuedLessonAction({ ...backgrounded, ready: true })).toBe('play');
});

it('never covers Close or a failed save with a lesson', () => {
  const saved = { leaving: false, recording: false, saved: true, ready: true };
  expect(queuedLessonAction({ ...saved, leaving: true })).toBe('cancel');
  expect(queuedLessonAction({ ...saved, saved: false })).toBe('cancel');
});
