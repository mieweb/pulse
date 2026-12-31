import type { IconName } from '@/components/icon';

export type Shot = {
  seconds: number;
  icon: IconName;
  headline: string;
  caption: string;
  image?: 'paused' | 'resumed' | 'preview';
  uploadPercent?: number;
  beats?: string[];
};

type Lesson = { title: string; shots: Shot[] };

const drop: Shot = {
  seconds: 4,
  icon: 'pause.fill',
  headline: 'Wi-Fi off · Paused',
  caption: 'Watch what happens when the connection drops.',
  uploadPercent: 62,
};

const resume: Shot = {
  seconds: 4,
  icon: 'icloud.and.arrow.up',
  headline: 'Wi-Fi back · Resuming',
  caption: 'The upload picks up where it left off.',
  uploadPercent: 79,
};

const done: Shot = {
  seconds: 3,
  icon: 'checkmark.circle.fill',
  headline: 'Upload complete',
  caption: 'You never have to start over.',
  uploadPercent: 100,
};

// Keep each example independently playable. The introduction reuses the same upload beats.
export const lessons = {
  intro: {
    title: 'What makes a great Pulse?',
    shots: [
      {
        seconds: 5,
        icon: 'text.bubble',
        headline: 'The long way',
        caption: '“Yesterday I was working on the upload code, and I noticed…”',
        uploadPercent: 62,
      },
      {
        seconds: 4,
        icon: 'scissors',
        headline: 'Where’s the baby?',
        caption: 'Cut the backstory. Start with the result.',
      },
      drop,
      resume,
      done,
    ],
  },
  hook: {
    title: 'What’s a hook?',
    shots: [
      {
        seconds: 2,
        icon: 'text.bubble',
        headline: '“An upload update”',
        caption: 'Give me a reason to keep watching.',
      },
      { ...drop, seconds: 3, caption: '“Will this upload survive losing Wi-Fi?”' },
    ],
  },
  titleCard: {
    title: 'Choose a title card',
    shots: [
      {
        seconds: 5,
        icon: 'pause.fill',
        headline: 'Will the upload resume?',
        caption: 'At 62% the upload stalls. Will it start over when Wi-Fi comes back?',
        image: 'paused',
      },
      {
        seconds: 5,
        icon: 'film',
        headline: 'Show the answer',
        caption:
          'In Title card, pause at 79%. Tap “Use this frame as title card” to show the upload resumed.',
        image: 'resumed',
      },
      {
        seconds: 5,
        icon: 'photo.on.rectangle',
        headline: 'Prefer a screenshot?',
        caption:
          'Tap “Choose photo” and pick a screenshot. Confirm with “Use this photo as title card”.',
        beats: ['Choose photo', 'Use this photo'],
      },
      {
        seconds: 5,
        icon: 'link',
        headline: 'The preview shows 79%',
        caption:
          'The MP4 carries the picture. Anyone with the preview link can see it. Press Play to hear the opening question.',
        image: 'preview',
      },
    ],
  },
  baby: {
    title: 'The baby before the birth',
    shots: [
      {
        seconds: 4,
        icon: 'text.bubble',
        headline: '“First, we rewrote the code…”',
        caption: 'That’s the birth. Where’s the baby?',
        beats: ['How', 'Result'],
      },
      {
        seconds: 4,
        icon: 'checkmark.circle.fill',
        headline: '“Uploads now resume.”',
        caption: 'Tell me about the baby before you tell me about the birth.',
        beats: ['Result', 'How'],
      },
    ],
  },
  show: {
    title: 'I’m from Missouri. Show me, don’t tell me.',
    shots: [
      { ...drop, seconds: 3, caption: 'Don’t just say it works. Cut the connection.' },
      { ...resume, seconds: 3, caption: 'Turn Wi-Fi back on. See the progress climb?' },
    ],
  },
  brevity: {
    title: 'The shorter letter',
    shots: [
      {
        seconds: 5,
        icon: 'doc.text',
        headline: '“If I’d had more time, I’d have written a shorter letter.”',
        caption: 'A 45-second explanation, watched ten times, costs 7½ minutes.',
      },
      {
        seconds: 5,
        icon: 'scissors',
        headline: 'Cut it to 15 seconds.',
        caption: 'Spend a minute editing. Give five minutes back to your viewers.',
        beats: ['Hook', 'Proof', 'Done'],
      },
    ],
  },
  capture: {
    title: 'Does this need to move?',
    shots: [
      {
        seconds: 2,
        icon: 'camera.fill',
        headline: 'Tap for a photo',
        caption: 'A photo or screenshot can prove it in one frame.',
      },
      {
        seconds: 3,
        icon: 'video.fill',
        headline: 'Hold for video',
        caption: 'Show the change as you speak. Or tap More → Record video.',
      },
    ],
  },
  beat: {
    title: 'One idea per beat',
    shots: [
      {
        seconds: 2,
        icon: 'film',
        headline: 'Three ideas in one take?',
        caption: 'Give each idea its own beat.',
        beats: ['Problem + Fix + Proof'],
      },
      {
        seconds: 3,
        icon: 'rectangle.split.3x1',
        headline: 'Now you can move one.',
        caption: 'Capture in any order. Lead with the proof.',
        beats: ['Proof', 'Problem', 'Fix'],
      },
    ],
  },
  find: {
    title: 'Find the hook after recording',
    shots: [
      {
        seconds: 5,
        icon: 'play.fill',
        headline: 'Watch for the payoff.',
        caption: 'Which few seconds would you show a friend?',
        beats: ['Context', 'Steps', 'Result'],
      },
      {
        seconds: 5,
        icon: 'arrow.left.to.line',
        headline: 'Make that your hook.',
        caption: 'Choose the beat or a few seconds of it. Move it to the front.',
        beats: ['Result', 'Context', 'Steps'],
      },
    ],
  },
  trim: {
    title: 'Cut a long beat',
    shots: [
      {
        seconds: 4,
        icon: 'film',
        headline: 'A 16-second take',
        caption: 'Spot the moment the change happens.',
        beats: ['Wait', 'Change', 'Wait'],
      },
      {
        seconds: 4,
        icon: 'scissors',
        headline: 'Keep the 4-second change.',
        caption: 'Trim the wait off both ends. Play it back.',
        beats: ['Change'],
      },
    ],
  },
  quick: {
    title: 'Make a Pulse without editing',
    shots: [
      {
        seconds: 4,
        icon: 'icloud.and.arrow.up',
        headline: '“Will it start over?”',
        caption: 'Start with your hook. Now show the proof.',
        uploadPercent: 62,
      },
      drop,
      resume,
      { ...done, caption: '15 seconds. Beautiful. Ship it.' },
    ],
  },
} satisfies Record<string, Lesson>;

export type LessonId = keyof typeof lessons;
export const lessonIds = Object.keys(lessons) as LessonId[];

export function lessonDuration(id: LessonId) {
  return lessons[id].shots.reduce((total, shot) => total + shot.seconds, 0);
}

/** Keep the last example on screen when playback finishes. */
export function lessonFrame(id: LessonId, elapsed: number) {
  const { shots } = lessons[id];
  let index = 0;
  let start = 0;
  while (index < shots.length - 1 && elapsed >= start + shots[index].seconds) {
    start += shots[index].seconds;
    index++;
  }
  const shot = shots[index];
  return {
    index,
    shot,
    previous: index === 0 ? null : start - shots[index - 1].seconds,
    next: index === shots.length - 1 ? null : start + shot.seconds,
  };
}
