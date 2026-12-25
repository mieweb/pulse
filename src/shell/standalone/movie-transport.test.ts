import { expect, it, jest } from '@jest/globals';
import { movieTransport } from './movie-transport';

function movie(playing = false) {
  const player = {
    currentTime: 0,
    duration: 12,
    playing,
    pause() {
      this.playing = false;
    },
    play() {
      this.playing = true;
    },
  };
  const hold = jest.fn();
  let time = 0;
  const ctl = movieTransport(
    player,
    {
      get: () => time,
      set: (value) => {
        time = value;
      },
    },
    hold,
  );
  return { player, ctl, hold };
}

it.each([true, false])('scrubs a stream and restores the previous play state (%s)', (playing) => {
  const { ctl, player } = movie(playing);
  ctl.update(1.2);
  ctl.beginPreviewScrub();
  expect(player.playing).toBe(false);
  ctl.update(1.3);
  expect(ctl.getPlayheadMs()).toBe(1200);
  expect(ctl.jumpPreviewTo(9999)).toBe(false);
  ctl.endPreviewScrub(4521);
  expect(player.currentTime).toBe(4.521);
  expect(ctl.getPlayheadMs()).toBe(4521);
  expect(player.playing).toBe(playing);
  ctl.beginPreviewScrub();
  ctl.endPreviewScrub(12000);
  expect(player.playing).toBe(false);
});

it.each([true, false])('ends temporary fast playback in the previous state (%s)', (playing) => {
  const { ctl, player, hold } = movie(playing);
  ctl.startHold();
  expect(player.playing).toBe(true);
  expect(ctl.jumpPreviewTo(4040)).toBe(false);
  ctl.endHold();
  expect(player.playing).toBe(playing);
  expect(hold.mock.calls).toEqual([[true], [false]]);
});

it('a blur cancels a pending resume and invalid or out-of-range jumps stay bounded', () => {
  const { ctl, player } = movie(true);
  ctl.beginPreviewScrub();
  ctl.pause();
  ctl.endPreviewScrub(1100);
  expect(player.currentTime).toBe(0);
  expect(player.playing).toBe(false);
  expect(ctl.jumpPreviewTo(NaN)).toBe(false);
  expect(ctl.jumpPreviewTo(13000)).toBe(true);
  expect(ctl.getPlayheadMs()).toBe(12000);
  expect(ctl.jumpPreviewTo(-70)).toBe(true);
  expect(player.currentTime).toBe(0);
});

it('freezes the paused frame between clock ticks and honors a seek still in flight', () => {
  const { ctl, player } = movie();
  ctl.update(1.97);
  player.currentTime = 2.033;
  expect(ctl.replyTimeMs()).toBe(2033);
  ctl.jumpPreviewTo(4800);
  player.currentTime = 2.033;
  ctl.update(player.currentTime);
  expect(ctl.replyTimeMs()).toBe(4800);
  expect(ctl.getPlayheadMs()).toBe(4800);
  ctl.playbackStarted();
  player.currentTime = 5.25;
  expect(ctl.replyTimeMs()).toBe(5250);
});
