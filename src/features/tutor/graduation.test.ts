import { describe, expect, it, jest } from '@jest/globals';

import { getSetting } from '@/db/settings';

import { activePause, answerQuestion, questions } from './graduation';
import { lessonDuration, lessonFrame, lessonIds, lessons } from './lessons-data';
import { setTutorPaused } from './use-tutor';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('@/utils/storage-root', () => ({ customDocumentsPath: () => null }));
jest.mock('expo-sqlite', () => jest.requireActual('@/test-support/expo-sqlite-node'));
jest.mock('@/db/client', () => {
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
  const conn = new SQLiteDatabase(':memory:');
  conn.execSync('CREATE TABLE settings (key TEXT PRIMARY KEY NOT NULL, value TEXT)');
  return { db: drizzle(conn as never) };
});

describe('offline lessons', () => {
  it('keeps the examples playable with the intended times, in seconds', () => {
    expect(Object.fromEntries(lessonIds.map((id) => [id, lessonDuration(id)]))).toEqual({
      intro: 20,
      hook: 5,
      titleCard: 20,
      baby: 8,
      show: 6,
      brevity: 10,
      capture: 5,
      beat: 5,
      find: 10,
      trim: 8,
      quick: 15,
    });
    for (const id of lessonIds) {
      expect(lessons[id].shots.length).toBeGreaterThan(1);
      for (const shot of lessons[id].shots) {
        expect(shot.seconds).toBeGreaterThan(0);
        expect(shot.caption.trim()).not.toBe('');
      }
    }
  });

  it('steps through the same examples as playback and holds the last frame until Replay', () => {
    for (const id of lessonIds) {
      let elapsed = 0;
      let previous = null;
      const shots = lessons[id].shots;
      for (const [index, shot] of shots.entries()) {
        const frame = lessonFrame(id, elapsed);
        expect(frame).toMatchObject({ index, previous, shot });
        expect(lessonFrame(id, elapsed + shot.seconds - 1).index).toEqual(index);
        previous = elapsed;
        elapsed += shot.seconds;
        expect(frame.next).toBe(index === shots.length - 1 ? null : elapsed);
      }
      expect(lessonFrame(id, elapsed).shot).toBe(shots[shots.length - 1]);
    }
  });
});

describe('graduation', () => {
  it('retries each miss on the same principle and offers the pause only after all four answers', () => {
    expect(questions.map((question) => question.lesson)).toEqual([
      'hook',
      'baby',
      'show',
      'brevity',
    ]);
    for (const [index, correct] of [1, 0, 2, 1].entries()) {
      questions[index].options.forEach((_, choice) => {
        if (choice !== correct) {
          expect(answerQuestion(index, choice)).toEqual({ step: 'review', index });
        }
      });
      expect(answerQuestion(index, correct)).toEqual(
        index === 3 ? { step: 'passed' } : { step: 'question', index: index + 1 },
      );
    }
  });

  it('stores a fixed expiry across launches and allows immediate early resumption', async () => {
    const now = Date.UTC(2026, 11, 29);
    const expiry = Date.UTC(2027, 0, 28);
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const key = 'tutor.pausedUntil';
      expect(activePause(await getSetting(key), now)).toBeNull();
      await setTutorPaused(true);
      const saved = await getSetting(key);
      expect(activePause(saved, now)).toBe(expiry);
      expect(activePause(saved, expiry - 1)).toBe(expiry);
      expect(activePause(saved, expiry)).toBeNull();
      expect(activePause(saved, expiry + 1)).toBeNull();
      await setTutorPaused(false);
      expect(activePause(await getSetting(key), now)).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it.each([undefined, null, '', 'bad', 'Infinity', '9007199254740991'])(
    'ignores an unusable pause value %s',
    (value) => {
      expect(activePause(value, Date.now())).toBeNull();
    },
  );
});
