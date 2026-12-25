import { expect, it } from '@jest/globals';
import { parse } from 'yaml';

import { Replica, beat, seedReplica } from './replica.fixture';

function peers() {
  const seed = seedReplica().save();
  return [Replica.open(seed), Replica.open(seed), Replica.open(seed)];
}

const order = (device: Replica) => device.beats.map((b) => b.id).join('');

function sync(devices: Replica[]) {
  const updates = devices.flatMap((device) => device.pending);
  devices.forEach((device, i) => device.receive(...(i % 2 ? updates : [...updates].reverse())));
}

it('undoing the winning move leaves the other editor’s move in effect, including on reopen', () => {
  const devices = peers();
  const [one, two, mac] = devices;
  one.placeAfter('B', null);
  two.placeAfter('B', 'E');
  sync(devices);
  const firstWon = order(mac) === 'BACDE';
  const winner = firstWon ? one : two;
  winner.undo();
  sync(devices);
  for (const device of devices) {
    expect(order(Replica.open(device.save()))).toBe(firstWon ? 'ACDEB' : 'BACDE');
  }
  winner.redo();
  sync(devices);
  for (const device of devices)
    expect(order(Replica.open(device.save()))).toBe(firstWon ? 'BACDE' : 'ACDEB');
});

it('an offline Undo cannot replace a concurrent move with the original position', () => {
  const devices = peers();
  const [one, two] = devices;
  one.placeAfter('B', null);
  two.placeAfter('B', 'E');
  one.undo();
  sync(devices);
  for (const device of devices) expect(order(device)).toBe('ACDEB');
});

it('undoing a winning rename keeps the other title for both beats and projects', () => {
  for (const project of [false, true]) {
    const devices = peers();
    const [one, two, mac] = devices;
    const title = (d: Replica) => (project ? parse(d.save().yaml).title : d.beat('B').title);
    const rename = (d: Replica, value: string) =>
      project ? d.renameProject(value) : d.rename('B', value);
    rename(one, 'Arrival');
    rename(two, 'Departure');
    sync(devices);
    const firstWon = title(mac) === 'Arrival';
    (firstWon ? one : two).undo();
    sync(devices);
    for (const d of devices)
      expect(title(Replica.open(d.save()))).toBe(firstWon ? 'Departure' : 'Arrival');
  }
});

it('undoing one of two concurrent deletions leaves the other deletion intact', () => {
  const devices = peers();
  const [one, two] = devices;
  one.remove('B');
  two.remove('B');
  sync(devices);
  one.undo();
  sync(devices);
  for (const device of devices) expect(order(device)).toBe('ACDE');
  two.undo();
  sync(devices);
  for (const device of devices) expect(order(device)).toBe('ABCDE');
});

it('undoing an insertion leaves no orphan placement after a remote move', () => {
  const devices = peers();
  const [one, two] = devices;
  one.insertAfter(beat('F'), 'A');
  sync(devices);
  two.placeAfter('F', 'C');
  sync(devices);
  one.undo();
  sync(devices);
  for (const device of devices) {
    const reopened = Replica.open(device.save());
    expect(order(reopened)).toBe('ABCDE');
    expect(reopened.beat('F').assetId).toBe('asset-F');
  }
});
