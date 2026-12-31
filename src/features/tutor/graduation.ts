import type { LessonId } from './lessons-data';

type Question = {
  prompt: string;
  options: string[];
  answer: number;
  lesson: LessonId;
};

export const questions: Question[] = [
  {
    prompt: 'Which opening earns another five seconds?',
    options: [
      '“Here’s an upload update.”',
      '“Will this upload survive losing Wi-Fi?”',
      '“Yesterday I was fixing a bug.”',
    ],
    answer: 1,
    lesson: 'hook',
  },
  {
    prompt: 'What goes first in a feature announcement?',
    options: ['The feature working', 'The problem that started it', 'The implementation'],
    answer: 0,
    lesson: 'baby',
  },
  {
    prompt: 'How do you prove search loads faster?',
    options: ['Explain the improvement', 'Show the new code', 'Play both searches side by side'],
    answer: 2,
    lesson: 'show',
  },
  {
    prompt: 'You can cut 45 seconds to 15. Whose time do you spend?',
    options: ['Everyone’s, watching the long version', 'Yours, editing it once'],
    answer: 1,
    lesson: 'brevity',
  },
];

export type Graduation =
  { step: 'confirm' | 'reconfirm' | 'passed' } | { step: 'question' | 'review'; index: number };

export function answerQuestion(index: number, choice: number): Graduation {
  if (choice !== questions[index].answer) return { step: 'review', index };
  if (index + 1 === questions.length) return { step: 'passed' };
  return { step: 'question', index: index + 1 };
}

export const pauseDuration = 30 * 24 * 60 * 60 * 1000;

export function activePause(value: string | null | undefined, now: number): number | null {
  const until = Number(value);
  return Number.isSafeInteger(until) && until > now && until <= 8.64e15 ? until : null;
}
