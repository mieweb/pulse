import { expect, it, jest } from '@jest/globals';

import { RecordingHold, type ShutterSource } from './recording-hold';

it.each<[ShutterSource, ShutterSource]>([
  ['touch', 'hardware'],
  ['hardware', 'touch'],
])('only the %s hold that started the take can finish it', async (first, other) => {
  const hold = new RecordingHold();
  const start = jest.fn();
  const finish = jest.fn();

  await hold.begin(first, null, start);
  await hold.begin(other, null, start);
  hold.end(other, finish);
  expect(start).toHaveBeenCalledTimes(1);
  expect(finish).not.toHaveBeenCalled();
  hold.end(first, finish);
  hold.end(first, finish);
  expect(finish).toHaveBeenCalledTimes(1);
});

it('drops a released hardware press even if focus arrives during the next hardware hold', async () => {
  const hold = new RecordingHold();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const start = jest.fn();
  const finish = jest.fn();
  const cancelled = hold.begin('hardware', () => first.promise, start);
  hold.end('hardware', finish);
  const held = hold.begin('hardware', () => second.promise, start);

  first.resolve();
  await cancelled;
  expect(start).not.toHaveBeenCalled();
  second.resolve();
  await held;
  expect(start).toHaveBeenCalledTimes(1);
  hold.end('hardware', finish);
  expect(finish).toHaveBeenCalledTimes(2);
});
