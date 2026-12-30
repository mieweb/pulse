import { expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';

import { BeatBadge } from './beat-badge';

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  StyleSheet: { create: (styles: unknown) => styles },
}));

function visibleText(node: ReactNode): string[] {
  if (typeof node === 'string') return [node];
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  return Children.toArray(node.props.children).flatMap(visibleText);
}

it.each([
  { cards: false, title: 'Morning light', expected: ['Morning light'] },
  { cards: true, title: 'Morning light', expected: ['7', 'Morning light'] },
  { cards: false, title: null, expected: ['7'] },
  { cards: true, title: null, expected: ['7'] },
])('labels tiles with cards=$cards and title=$title', ({ cards, title, expected }) => {
  expect(visibleText(BeatBadge({ label: '7', title, cards }))).toEqual(expected);
});

it('marks the hook and long beats even when a title replaces the number in Tracks', () => {
  expect(
    visibleText(BeatBadge({ label: '2', title: 'Proof', cue: { hook: true, warning: null } })),
  ).toEqual(['★ ', 'Proof']);
  expect(
    visibleText(
      BeatBadge({ label: '2', title: null, cards: true, cue: { hook: false, warning: 'long' } }),
    ),
  ).toEqual(['! ', '2']);
});
